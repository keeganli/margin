import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Translations } from '../../shared/articles'
import type { Block } from '../../shared/blocks'
import type { EngineId, Settings } from '../../shared/settings'
import { addUsage, type StudyNotes, type StudyState } from '../../shared/study'
import { units } from '../../shared/translate'
import { EngineFatal, type Engines, type Message, type NativeRef, type TurnResult } from '../engines'
import { parseNotes, parseTranslation, type Problem } from './parse'
import { estimateTokens, paperText, segments, type Segment } from './plan'
import { fillMessage, readMessage, repairMessage, repairNotesMessage, studyPromptVersion, systemPrompt, translateMessage } from './prompts'

/** The study session: Margin's canonical, append-only transcript. Threads fork from its end. */
export type Session = {
  version: 1
  promptVersion: number
  target: string
  system: string
  engine: EngineId
  model: string
  messages: Message[]
  native?: NativeRef
}
type Plan = { segments: Segment[]; position: number; notes: StudyNotes | null; issues: Problem[] }
type Stored = { target: string; items: Record<string, { h: string; t: string }> }

export type StudyHost = {
  blocks(id: string): Block[]
  title(id: string): string
  folder(id: string): string
  exists(id: string): boolean
  /** Figure images of the article (absolute paths), in reading order. */
  figures(id: string): { block: string; caption: string; path: string }[]
  state(id: string): StudyState | undefined
  setState(id: string, state: StudyState | undefined): void
}

const write = (file: string, data: string) => { writeFileSync(`${file}.tmp`, data, { mode: 0o600 }); renameSync(`${file}.tmp`, file) }
const read = <T>(file: string): T | null => { try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as T : null } catch { return null } }
/**
 * Figure budget for the read-through. Each image costs ~1K tokens and stays in every later request, and
 * inline images count toward request-size limits (DeepSeek: 48 MiB including base64), so oversized files are
 * skipped and the total is capped. The model is told which figures were left out.
 */
export const figureBudget = { count: 80, fileBytes: 6 * 1024 * 1024, totalBytes: 24 * 1024 * 1024 }
export function pickFigures<T extends { path: string }>(figures: T[], size: (path: string) => number = (path) => statSync(path).size) {
  const kept: T[] = [], skipped: T[] = []
  let total = 0
  for (const figure of figures) {
    let bytes = Infinity
    try { bytes = size(figure.path) } catch { /* missing file */ }
    if (bytes > figureBudget.fileBytes || total + bytes > figureBudget.totalBytes || kept.length >= figureBudget.count) { skipped.push(figure); continue }
    kept.push(figure); total += bytes
  }
  return { kept, skipped }
}
const aborted = (error: unknown) => error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
/** Room left for the answer and later annotation threads, on top of the paper and its translation. */
const windowLimit = 900_000

export class Study {
  private readonly queue: string[] = []
  private running?: { id: string; controller: AbortController; reason?: 'pause' | 'shutdown' | 'restart' }
  private readonly host: StudyHost
  private readonly engines: Engines
  private readonly settings: () => Settings['ai']
  private readonly wait: typeof delay
  constructor(host: StudyHost, engines: Engines, settings: () => Settings['ai'], wait = delay) {
    this.host = host; this.engines = engines; this.settings = settings; this.wait = wait
  }

  private file(id: string, name: string) { return join(this.host.folder(id), name) }
  session(id: string): Session | null { return read<Session>(this.file(id, 'session.json')) }
  /** The study transcript with figure names resolved to files, as engines take it. */
  transcript(id: string): Message[] { return this.resolve(id, this.session(id)?.messages ?? []) }
  private resolve(id: string, messages: Message[]): Message[] {
    const dir = join(this.host.folder(id), 'images')
    return messages.map((m) => m.images?.length ? { ...m, images: m.images.map((name) => join(dir, basename(name))) } : m)
  }
  private plan(id: string): Plan | null { return read<Plan>(this.file(id, 'study.json')) }
  notes(id: string): StudyNotes | null { return this.plan(id)?.notes ?? null }
  /** Current translations for blocks whose source text is unchanged. */
  translations(id: string): Translations {
    const stored = read<Stored>(this.file(id, 'translation.json'))
    if (!stored?.items) return {}
    const current = new Map(units(this.host.blocks(id)).map((u) => [u.id, u.hash]))
    return Object.fromEntries(Object.entries(stored.items).filter(([blockId, item]) => current.get(blockId) === item.h).map(([blockId, item]) => [blockId, item.t]))
  }
  busy(id: string) { return this.running?.id === id || this.queue.includes(id) }

  start(id: string): void {
    if (!this.host.exists(id) || this.busy(id)) return
    const state = this.host.state(id)
    // A finished study can still be topped up when some blocks never got a usable translation.
    if (state?.status === 'done' && !state.issues) return
    this.host.setState(id, { ...(state ?? { done: 0, total: 0 }), status: 'queued', detail: undefined })
    // Old sessions were written with an earlier prompt; topping them up still works on the same transcript.
    this.queue.push(id)
    void this.pump()
  }
  pause(id: string): void {
    const at = this.queue.indexOf(id)
    if (at >= 0) { this.queue.splice(at, 1); const state = this.host.state(id); this.host.setState(id, { ...(state ?? { done: 0, total: 0 }), status: 'paused' }) }
    if (this.running?.id === id) { this.running.reason = 'pause'; this.running.controller.abort() }
  }
  /** Studies that were running or queued when the app quit continue in the same order. */
  resumeAll(ids: string[]): void { for (const id of ids) this.start(id) }
  stopAll(): void { this.queue.length = 0; if (this.running) { this.running.reason = 'shutdown'; this.running.controller.abort() } }
  /** The text changed (re-parse): keep the old session for reference and require a new study. */
  stale(id: string, revision: string): void {
    this.pause(id)
    for (const name of ['session.json', 'study.json']) {
      const file = this.file(id, name)
      if (existsSync(file)) renameSync(file, this.file(id, name.replace('.json', `.${revision}.json`)))
    }
    rmSync(this.file(id, 'translation.json'), { force: true })
    if (this.host.state(id)) this.host.setState(id, { status: 'stale', done: 0, total: 0 })
  }
  /**
   * Throws away the study and studies the article again. The old files move into a fresh `reset-*` folder.
   * A marker names that folder first, so a reset interrupted between moves is completed on the next run
   * instead of resuming from a mix of old and new files. A running study is restarted once it has stopped.
   */
  restart(id: string): void {
    const at = this.queue.indexOf(id)
    if (at >= 0) this.queue.splice(at, 1)
    if (this.running?.id === id) { this.running.reason = 'restart'; this.running.controller.abort(); return }
    this.reset(id)
    this.host.setState(id, { status: 'idle', done: 0, total: 0 })
    this.start(id)
  }
  private reset(id: string): void {
    const marker = this.file(id, 'reset.json')
    const target = read<{ dir: string }>(marker)?.dir ?? `reset-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
    write(marker, JSON.stringify({ dir: target }))
    mkdirSync(this.file(id, target), { recursive: true, mode: 0o700 })
    for (const name of ['study.json', 'session.json', 'translation.json']) {
      const file = this.file(id, name)
      if (existsSync(file)) renameSync(file, join(this.file(id, target), name))
    }
    rmSync(marker, { force: true })
  }
  forget(id: string): void { const at = this.queue.indexOf(id); if (at >= 0) this.queue.splice(at, 1); if (this.running?.id === id) { this.running.reason = 'pause'; this.running.controller.abort() } }

  private async pump(): Promise<void> {
    if (this.running) return
    const id = this.queue.shift()
    if (!id) return
    const controller = new AbortController()
    const running: NonNullable<Study['running']> = { id, controller }
    this.running = running
    try { await this.run(id, controller.signal) }
    catch (error) {
      const reason = running.reason
      if (this.host.exists(id) && reason !== 'restart') {
        const state = this.host.state(id) ?? { status: 'failed', done: 0, total: 0 }
        if (reason === 'pause') this.host.setState(id, { ...state, status: 'paused', detail: undefined })
        else if (reason !== 'shutdown') this.host.setState(id, { ...state, status: 'failed', detail: error instanceof Error ? error.message.slice(0, 300) : '学习失败。' })
      }
    } finally {
      this.running = undefined
    }
    // A restart asked for while this run was going happens now that it has stopped writing files.
    if (running.reason === 'restart' && this.host.exists(id)) this.restart(id)
    else void this.pump()
  }

  private async run(id: string, signal: AbortSignal): Promise<void> {
    if (existsSync(this.file(id, 'reset.json'))) this.reset(id)
    const ai = this.settings()
    const engineId = ai.engine
    const engine = this.engines.get(engineId)
    const options = await this.engines.options(engineId)
    const blocks = this.host.blocks(id)
    const sources = new Map(units(blocks).map((unit) => [unit.id, unit.source]))
    let session = this.session(id)
    let plan = this.plan(id)
    if (!session || !plan) {
      const paper = paperText(this.host.title(id), blocks)
      // The transcript holds the paper, each block's source again in its translation request, the
      // translations, the read-through notes and ~1K tokens per figure.
      if (estimateTokens(paper) * 3.4 + (options.images ? this.host.figures(id).length * 1100 : 0) > windowLimit) throw new EngineFatal('论文篇幅超出模型上下文窗口，暂不支持学习。')
      session = { version: 1, promptVersion: studyPromptVersion, target: ai.target, system: systemPrompt(ai.target), engine: engineId, model: options.model, messages: [] }
      plan = { segments: segments(blocks), position: 0, notes: null, issues: [] }
    }
    // Switching engine or model continues from the transcript; the new engine rebuilds its own session.
    session.engine = engineId; session.model = options.model
    const stored: Stored = read<Stored>(this.file(id, 'translation.json')) ?? { target: session.target, items: {} }
    const hashes = new Map(units(blocks).map((unit) => [unit.id, unit.hash]))
    const previous = this.host.state(id)
    let state: StudyState = {
      status: plan.notes || session.messages.length ? 'translating' : 'reading', done: plan.position, total: plan.segments.length,
      engine: engineId, model: options.model, effort: options.effort, startedAt: previous?.startedAt ?? Date.now(), usage: previous?.usage, issues: plan.issues.length,
      // A top-up of a finished study keeps it readable.
      ...(previous?.finishedAt ? { finishedAt: previous.finishedAt } : {}),
    }
    const publish = (patch: Partial<StudyState>) => { state = { ...state, ...patch }; if (this.host.exists(id)) this.host.setState(id, state) }
    const save = () => {
      if (!this.host.exists(id)) throw new DOMException('文章已删除。', 'AbortError')
      write(this.file(id, 'session.json'), JSON.stringify(session))
      write(this.file(id, 'study.json'), JSON.stringify(plan))
      write(this.file(id, 'translation.json'), JSON.stringify(stored))
    }
    /** One appended exchange. A trailing unanswered user message (interrupted run) is replaced, not duplicated. */
    const ask = async (user: string, images: string[] = []): Promise<TurnResult> => {
      if (session!.messages.at(-1)?.role === 'user') session!.messages.pop()
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted()
        try {
          const result = await engine.turn({ system: session!.system, history: this.resolve(id, session!.messages), user, images, native: session!.native, options, io: { signal, onText: () => {}, onReasoning: () => {} } })
          // A turn that finished after a pause is discarded, so the transcript only holds what was saved.
          signal.throwIfAborted()
          // Figures are stored by file name so the transcript survives a moved data folder.
          session!.messages.push({ role: 'user', content: user, ...(images.length ? { images: images.map((path) => basename(path)) } : {}) }, { role: 'assistant', content: result.text })
          session!.native = result.native ?? session!.native
          publish({ usage: addUsage(state.usage, result.usage) })
          return result
        } catch (error) {
          if (signal.aborted || aborted(error) || error instanceof EngineFatal || attempt >= 3) throw error
          publish({ detail: `请求失败，${2 ** attempt} 秒后重试：${error instanceof Error ? error.message.slice(0, 120) : ''}` })
          await this.wait(1000 * 2 ** attempt, undefined, { signal })
          publish({ detail: undefined })
        }
      }
    }
    publish({})
    // Files are only written after the read-through, so a missing plan file means it has not happened yet.
    if (!plan.notes) {
      publish({ status: 'reading', current: '通读全文' })
      const headings = new Set(blocks.filter((b) => b.kind === 'heading').map((b) => b.id))
      const ids = new Set(blocks.map((b) => b.id))
      const { kept: figures, skipped } = options.images ? pickFigures(this.host.figures(id)) : { kept: [], skipped: [] }
      let result = await ask(readMessage(paperText(this.host.title(id), blocks), figures, skipped), figures.map((f) => f.path))
      plan.notes = parseNotes(result.text, headings, ids)
      if (!plan.notes) { result = await ask(repairNotesMessage); plan.notes = parseNotes(result.text, headings, ids) }
      plan.notes ??= { thread: '', sections: [], glossary: [], symbols: [] }
      save()
    }
    publish({ status: 'translating' })
    const translate = async (user: string, wanted: Map<string, string>) => {
      let { ok, problems } = parseTranslation((await ask(user)).text, wanted)
      if (problems.length) {
        const retry = new Map(problems.map((p) => [p.id, wanted.get(p.id)!]))
        const fixed = parseTranslation((await ask(repairMessage(problems, retry))).text, retry)
        ok = new Map([...ok, ...fixed.ok]); problems = fixed.problems
      }
      for (const [blockId, text] of ok) stored.items[blockId] = { h: hashes.get(blockId)!, t: text }
      plan.issues = [...plan.issues.filter((p) => !wanted.has(p.id)), ...problems]
    }
    for (let k = plan.position; k < plan.segments.length; k++) {
      const segment = plan.segments[k]
      publish({ current: segment.title, done: k })
      const wanted = new Map(segment.ids.filter((blockId) => sources.has(blockId)).map((blockId) => [blockId, sources.get(blockId)!]))
      await translate(translateMessage(k + 1, plan.segments.length, segment.title, [...wanted]), wanted)
      plan.position = k + 1
      save()
      publish({ done: k + 1, issues: plan.issues.length })
    }
    // One last pass for every block still without a translation, in batches the model can keep straight.
    const missing = units(blocks).filter((unit) => !stored.items[unit.id] || stored.items[unit.id].h !== unit.hash).map((unit) => unit.id)
    for (let i = 0; i < missing.length; i += 8) {
      const wanted = new Map(missing.slice(i, i + 8).map((blockId) => [blockId, sources.get(blockId)!]))
      publish({ current: `补译 ${Math.min(i + 8, missing.length)} / ${missing.length} 块` })
      await translate(fillMessage([...wanted]), wanted)
      save()
      publish({ issues: plan.issues.length })
    }
    publish({ status: 'done', current: undefined, detail: undefined, finishedAt: Date.now(), done: plan.segments.length, issues: plan.issues.length })
  }
}
