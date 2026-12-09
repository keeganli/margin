import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ArticleNote } from '../shared/articles'
import type { Block } from '../shared/blocks'
import type { Settings } from '../shared/settings'
import type { Anchor, Thread, ThreadEvent, ThreadMessage } from '../shared/study'
import { EngineFatal, type Engines, type Message, type NativeRef } from './engines'
import { certifyRemap, sectionAt } from './note-evidence'
import type { Study } from './study'
import { threadOpening } from './study/prompts'

type StoredThread = Thread & { native?: NativeRef }
type Stored = { version: 1; threads: StoredThread[] }
export type ThreadHost = {
  blocks(id: string): Block[]
  folder(id: string): string
  exists(id: string): boolean
  studied(id: string): boolean
  /** 0.3.x notes still in the article index, removed once threads.json exists. */
  legacyNotes(id: string): ArticleNote[]
  clearLegacyNotes(id: string): void
}
const write = (file: string, data: string) => { writeFileSync(`${file}.tmp`, data, { mode: 0o600 }); renameSync(`${file}.tmp`, file) }
const publicThread = ({ native: _native, ...thread }: StoredThread): Thread => thread
const clean = (text: unknown) => {
  if (typeof text !== 'string' || !text.trim() || text.length > 20_000) throw new Error('请输入内容（最多 20,000 字）。')
  return text.trim()
}

export function fromLegacy(note: ArticleNote): StoredThread {
  const at = Date.now()
  const body = note.body.replace(/^@agent\b\s*/i, '').trim()
  const messages: ThreadMessage[] = []
  if (body) messages.push({ id: randomUUID(), role: 'user', text: body, at })
  if (note.answer) messages.push({ id: randomUUID(), role: 'assistant', text: note.answer, at, state: 'done', meta: { engine: 'deepseek', model: '0.3.x', effort: '', ms: 0, legacy: true } })
  return { id: note.id, anchor: note.block ? { block: note.block } : null, created: at, updated: at, messages, ...(note.uncertain || !note.block ? { uncertain: true } : {}) }
}

/**
 * Groups a thread into exchanges: consecutive user messages are asked together, and the first exchange
 * carries the anchor. Failed or empty answers are left out of what the model sees.
 */
export function exchanges(thread: Thread, opening: (question: string) => string): { history: Message[]; pending: string | null } {
  const history: Message[] = []
  let users: string[] = [], first = true
  for (const message of thread.messages) {
    if (message.role === 'user') { users.push(message.text); continue }
    if (!message.text.trim() || message.state === 'error') continue
    if (users.length) { history.push({ role: 'user', content: first ? opening(users.join('\n\n')) : users.join('\n\n') }); first = false; users = [] }
    else if (first) { history.push({ role: 'user', content: opening('（保存的讲解）') }); first = false }
    history.push({ role: 'assistant', content: message.text })
  }
  return { history, pending: users.length ? (first ? opening(users.join('\n\n')) : users.join('\n\n')) : null }
}

export class Threads {
  private readonly running = new Map<string, AbortController>()
  private readonly host: ThreadHost
  private readonly study: Study
  private readonly engines: Engines
  private readonly settings: () => Settings['ai']
  private readonly emit: (event: ThreadEvent) => void
  constructor(host: ThreadHost, study: Study, engines: Engines, settings: () => Settings['ai'], emit: (event: ThreadEvent) => void) {
    this.host = host; this.study = study; this.engines = engines; this.settings = settings; this.emit = emit
  }
  private file(id: string) { return join(this.host.folder(id), 'threads.json') }
  private load(id: string): StoredThread[] {
    const file = this.file(id)
    if (existsSync(file)) {
      try { return (JSON.parse(readFileSync(file, 'utf8')) as Stored).threads ?? [] } catch { return [] }
    }
    return this.host.legacyNotes(id).map(fromLegacy)
  }
  private save(id: string, threads: StoredThread[]): void {
    if (!this.host.exists(id)) return
    write(this.file(id), JSON.stringify({ version: 1, threads } satisfies Stored))
    this.host.clearLegacyNotes(id)
  }
  private update(id: string, threadId: string, change: (thread: StoredThread) => StoredThread | null): StoredThread | null {
    const threads = this.load(id)
    const at = threads.findIndex((row) => row.id === threadId)
    if (at < 0) throw new Error('找不到这条批注。')
    const next = change(threads[at])
    if (next) threads[at] = next; else threads.splice(at, 1)
    this.save(id, threads)
    return next
  }
  list(id: string): Thread[] { return this.load(id).map(publicThread) }
  all(id: string): StoredThread[] { return this.load(id) }

  private anchor(id: string, anchor: Anchor | null): Anchor | null {
    if (anchor === null) return null
    const blocks = this.host.blocks(id)
    const block = blocks.find((row) => row.id === anchor?.block)
    if (!block) throw new Error('这段原文已无法定位。')
    const offsets = Number.isSafeInteger(anchor.start) && Number.isSafeInteger(anchor.end) && anchor.start! >= 0 && anchor.end! > anchor.start! && anchor.end! <= 2_000_000
    const quote = typeof anchor.quote === 'string' && anchor.quote.trim() ? anchor.quote.trim().slice(0, 2000) : undefined
    return { block: block.id, ...(offsets ? { start: anchor.start, end: anchor.end } : {}), ...(quote ? { quote } : {}) }
  }

  create(id: string, anchor: Anchor | null, text: string, ask: boolean): Thread {
    const at = Date.now()
    const thread: StoredThread = { id: randomUUID(), anchor: this.anchor(id, anchor), created: at, updated: at, messages: [{ id: randomUUID(), role: 'user', text: clean(text), at }] }
    if (ask) this.requireStudy(id)
    this.save(id, [...this.load(id), thread])
    return ask ? this.ask(id, thread.id) : publicThread(thread)
  }
  reply(id: string, threadId: string, text: string, ask: boolean, effort?: string): Thread {
    if (ask) this.requireStudy(id)
    this.busy(id, threadId)
    const body = clean(text)
    const thread = this.update(id, threadId, (row) => ({ ...row, updated: Date.now(), messages: [...row.messages, { id: randomUUID(), role: 'user', text: body, at: Date.now() }] }))!
    return ask ? this.ask(id, thread.id, effort) : publicThread(thread)
  }
  edit(id: string, threadId: string, text: string): Thread {
    const body = clean(text)
    return publicThread(this.update(id, threadId, (row) => {
      if (row.messages.some((m) => m.role === 'assistant')) throw new Error('已有 AI 回复的批注不能修改，可以继续追问或删除。')
      return { ...row, updated: Date.now(), messages: [{ ...row.messages[0], text: body }] }
    })!)
  }
  delete(id: string, threadId: string): void {
    this.running.get(`${id}:${threadId}`)?.abort()
    this.update(id, threadId, () => null)
  }
  stop(id: string, threadId: string): void { this.running.get(`${id}:${threadId}`)?.abort() }
  stopAll(): void { for (const controller of this.running.values()) controller.abort() }
  regenerate(id: string, threadId: string, effort?: string): Thread {
    this.busy(id, threadId)
    this.update(id, threadId, (row) => {
      const last = row.messages.at(-1)
      if (last?.role !== 'assistant') throw new Error('没有可以重新回答的回复。')
      // The engine's own copy already holds the old answer; fork again from the study instead.
      return { ...row, native: undefined, messages: row.messages.slice(0, -1) }
    })
    return this.ask(id, threadId, effort)
  }

  private requireStudy(id: string) { if (!this.host.studied(id)) throw new Error('完成 AI 学习后才能问 AI。') }
  private busy(id: string, threadId: string) { if (this.running.has(`${id}:${threadId}`)) throw new Error('AI 正在回答这条批注。') }

  /** Asks the AI to answer the thread's pending user messages. Returns at once; the answer streams as events. */
  ask(id: string, threadId: string, effort?: string): Thread {
    this.requireStudy(id)
    this.busy(id, threadId)
    const session = this.study.session(id)
    // Snapshot the transcript now: a restart during the answer must not leave the thread without the paper.
    const transcript = this.study.transcript(id)
    if (!session) throw new Error('找不到这篇文章的学习记录，请重新 AI 学习。')
    const threads = this.load(id)
    const thread = threads.find((row) => row.id === threadId)
    if (!thread) throw new Error('找不到这条批注。')
    const blocks = this.host.blocks(id)
    const index = thread.anchor ? blocks.findIndex((b) => b.id === thread.anchor!.block) : -1
    const opening = (question: string) => threadOpening(question, thread.anchor && index >= 0 ? { block: thread.anchor.block, section: sectionAt(blocks, index), quote: thread.anchor.quote } : undefined)
    const { history, pending } = exchanges(thread, opening)
    if (!pending) throw new Error('请先写下问题。')
    const reply: ThreadMessage = { id: randomUUID(), role: 'assistant', text: '', reasoning: '', at: Date.now(), state: 'streaming' }
    const started = this.update(id, threadId, (row) => ({ ...row, updated: Date.now(), messages: [...row.messages, reply] }))!
    const controller = new AbortController()
    const key = `${id}:${threadId}`
    this.running.set(key, controller)
    void this.answer(id, threadId, reply, session, transcript, history, pending, thread.native, effort, controller.signal).finally(() => this.running.delete(key))
    return publicThread(started)
  }

  private async answer(id: string, threadId: string, reply: ThreadMessage, session: NonNullable<ReturnType<Study['session']>>, transcript: Message[], history: Message[], pending: string,
    native: NativeRef | undefined, effort: string | undefined, signal: AbortSignal): Promise<void> {
    const began = Date.now()
    let text = '', reasoning = '', meta: ThreadMessage['meta']
    const finish = (patch: Partial<ThreadMessage>, nextNative?: NativeRef | null) => {
      if (!this.host.exists(id)) return
      try {
        const thread = this.update(id, threadId, (row) => ({
          ...row, updated: Date.now(), ...(nextNative === null ? { native: undefined } : nextNative ? { native: nextNative } : {}),
          messages: row.messages.map((m) => m.id === reply.id ? { ...m, text, reasoning: reasoning || undefined, ...patch, ...(meta ? { meta } : {}) } : m),
        }))
        if (thread) this.emit({ type: 'done', articleId: id, thread: publicThread(thread) })
      } catch { /* the thread was deleted while answering */ }
    }
    try {
      const engineId = this.settings().engine
      // Keep the study's model on the study's engine, so the thread can fork the study session; image
      // support then follows that model too.
      const options = await this.engines.options(engineId, effort, engineId === session.engine ? session.model : undefined)
      meta = { engine: engineId, model: options.model, effort: options.effort, ms: 0 }
      const result = await this.engines.get(engineId).turn({
        system: session.system, history: [...transcript, ...history], user: pending, native, parent: session.native, parentLength: session.messages.length, options,
        io: {
          signal,
          onText: (delta) => { text += delta; this.emit({ type: 'delta', articleId: id, threadId, messageId: reply.id, text: delta }) },
          onReasoning: (delta) => { reasoning += delta; this.emit({ type: 'delta', articleId: id, threadId, messageId: reply.id, reasoning: delta }) },
        },
      })
      text = result.text; reasoning = result.reasoning || reasoning
      meta = { ...meta, ms: Date.now() - began, ...(result.usage ? { usage: result.usage } : {}) }
      finish({ state: 'done' }, result.native ?? null)
    } catch (error) {
      if (meta) meta = { ...meta, ms: Date.now() - began }
      const stopped = signal.aborted
      // A failed or stopped turn may have left a partial exchange in the engine's copy: fork again next time.
      finish(stopped ? { state: 'stopped' } : { state: 'error', error: error instanceof EngineFatal || error instanceof Error ? error.message.slice(0, 400) : '回答失败。' }, null)
    }
  }

  /** The study was redone: keep every message but drop engine sessions, so threads fork the new study. */
  forgetSessions(id: string): void {
    const threads = this.load(id)
    if (threads.some((thread) => thread.native)) this.save(id, threads.map(({ native: _native, ...thread }) => thread))
  }

  /** After a re-parse: move anchors whose block is certainly the same, flag the rest. */
  remap(id: string, before: Block[], after: Block[]): void {
    const file = this.file(id)
    const threads = this.load(id)
    if (!threads.length) return
    const moved = threads.map((thread) => {
      if (!thread.anchor || thread.uncertain) return { ...thread, native: undefined }
      const old = before.find((b) => b.id === thread.anchor!.block)
      const match = certifyRemap(old, before, after)
      const sameText = match && old && match.text === old.text
      return { ...thread, native: undefined, anchor: match ? { block: match.id, ...(sameText ? { start: thread.anchor.start, end: thread.anchor.end } : {}), ...(thread.anchor.quote ? { quote: thread.anchor.quote } : {}) } : thread.anchor, ...(match ? {} : { uncertain: true }) }
    })
    if (existsSync(file) || moved.length) this.save(id, moved)
  }
}
