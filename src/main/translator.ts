import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { TranslationState, Translations } from '../shared/articles'
import type { Block } from '../shared/blocks'
import type { Settings } from '../shared/settings'
import { partMatches, planTranslation, prompt, split, translationBudget, units, unmask, type TranslationPart } from '../shared/translate'
import { TranslationRate } from './translation-rate'

type Fetch = typeof fetch
type Stored = { target: string; items: Record<string, { h: string; t: string }> }
export type TranslatorHost = {
  blocks(id: string): Block[]
  folder(id: string): string
  exists(id: string): boolean
  setTranslation(id: string, state: TranslationState | undefined): void
  state(id: string): TranslationState | undefined
}
class Fatal extends Error {}
class Temporary extends Error {}
class TooLong extends Error {}
type Result = (part: TranslationPart, text: string | null, failure?: string) => void
const retryAfter = (header: string | null, fallback: number) => {
  if (!header) return fallback
  const seconds = Number(header)
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now()
  return Number.isFinite(ms) ? Math.max(fallback, ms) : fallback
}

/** Background translation of article blocks with an OpenAI-compatible translation model (Hy-MT3). */
export class Translator {
  private readonly running = new Map<string, AbortController>()
  private readonly host: TranslatorHost
  private readonly config: () => Settings['translation']
  private readonly key: () => string
  private readonly http: Fetch
  private readonly rate = new TranslationRate()
  private readonly wait: typeof delay
  private closing = false
  constructor(host: TranslatorHost, config: () => Settings['translation'], key: () => string, http: Fetch, wait = delay) {
    this.host = host; this.config = config; this.key = key; this.http = http; this.wait = wait
  }

  busy(id: string): boolean { return this.running.has(id) }
  stop(id: string): void { this.running.get(id)?.abort() }
  stopAll(): void { this.closing = true; for (const controller of this.running.values()) controller.abort() }

  /** Current translations for blocks whose source text is unchanged. */
  read(id: string): Translations {
    const stored = this.load(id)
    const target = this.config().target
    if (stored.target !== target) return {}
    const current = new Map(units(this.host.blocks(id)).map((u) => [u.id, u.hash]))
    return Object.fromEntries(Object.entries(stored.items).filter(([blockId, item]) => current.get(blockId) === item.h).map(([blockId, item]) => [blockId, item.t]))
  }

  /** Starts (or resumes) translating; `restart` discards existing translations first. */
  start(id: string, restart = false): void {
    if (this.closing || this.running.has(id) || !this.host.exists(id)) return
    const previous = this.host.state(id)
    if (!this.key()) { this.host.setTranslation(id, { status: 'failed', done: previous?.done ?? 0, total: previous?.total ?? 0, target: this.config().target, detail: '未配置翻译 API Key。' }); return }
    if (restart) this.save(id, { target: this.config().target, items: {} })
    const controller = new AbortController()
    this.running.set(id, controller)
    void this.run(id, controller.signal).catch((error: unknown) => {
      if (this.closing || !this.host.exists(id)) return
      const previous = this.host.state(id)
      const message = controller.signal.aborted ? '已停止。' : error instanceof Error ? (error.message === 'fetch failed' || /net::/.test(error.message) ? '无法直连翻译服务，请检查网络和翻译 Base URL。' : error.message.slice(0, 300)) : '翻译失败。'
      this.host.setTranslation(id, { status: controller.signal.aborted ? 'stopped' : 'failed', done: previous?.done ?? 0, total: previous?.total ?? 0, target: this.config().target, detail: message })
    }).finally(() => this.running.delete(id))
  }

  private async run(id: string, signal: AbortSignal): Promise<void> {
    const config = this.config()
    let stored = this.load(id)
    if (stored.target !== config.target) stored = { target: config.target, items: {} }
    const all = units(this.host.blocks(id))
    const pending = all.filter((u) => stored.items[u.id]?.h !== u.hash)
    let done = all.length - pending.length
    const report = () => this.host.setTranslation(id, { status: 'running', done, total: all.length, target: config.target })
    report()
    const { rows, batches: queue } = planTranslation(pending, config.target)
    const remaining = new Map(rows.map((row) => [row.unit.id, { row, count: row.parts.length, texts: [] as string[], failure: '' }]))
    const failures = new Map<string, number>()
    const addFailure = (reason: string) => failures.set(reason, (failures.get(reason) ?? 0) + 1)
    const workers = new AbortController()
    const taskSignal = AbortSignal.any([signal, workers.signal])
    let fatal: unknown
    const result: Result = (part, text, failure) => {
      taskSignal.throwIfAborted()
      const state = remaining.get(part.unit.id)!
      if (text !== null) state.texts[part.index] = text
      else state.failure ||= failure ?? '译文未通过校验'
      if (--state.count !== 0) return
      remaining.delete(part.unit.id)
      if (state.failure) { addFailure(state.failure); return }
      const joined = state.row.parts.map((piece) => piece.prefix + state.texts[piece.index]).join('').trim()
      const restored = unmask(joined, state.row.math)
      if (!restored) { addFailure('译文未通过公式校验'); return }
      stored.items[part.unit.id] = { h: part.unit.hash, t: restored }
      done++
    }
    const worker = async () => {
      while (queue.length && !taskSignal.aborted) {
        const before = done
        try {
          await this.translateBatch(queue.shift()!, config, taskSignal, result)
        } catch (error) {
          if (!taskSignal.aborted) { fatal = error; workers.abort() }
        } finally {
          if (done > before && this.host.exists(id)) { this.save(id, stored); report() }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(config.concurrency, Math.max(1, queue.length)) }, worker))
    signal.throwIfAborted()
    if (fatal) throw fatal
    const detail = [...failures].map(([reason, count]) => `${count} 段：${reason}`).join('；')
    this.host.setTranslation(id, failures.size
      ? { status: 'failed', done, total: all.length, target: config.target, detail }
      : { status: 'done', done, total: all.length, target: config.target })
  }

  private async translateBatch(batch: TranslationPart[], config: Settings['translation'], signal: AbortSignal, emit: Result, splitOnce = false): Promise<void> {
    const ask = () => this.request(prompt(batch.map((part) => part.text), config.target), config, signal)
    let retry: TranslationPart[] = []
    let oversized = false
    try {
      const answer = await ask()
      const pieces = batch.length === 1 ? [answer.trim()] : split(answer, batch.length)
      if (!pieces) retry = batch
      else batch.forEach((part, index) => {
        if (partMatches(part.text, pieces[index])) emit(part, pieces[index])
        else retry.push(part)
      })
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof Fatal) throw error
      if (error instanceof TooLong && batch.length > 1) { retry = batch; oversized = true }
      else { for (const part of batch) emit(part, null, error instanceof Error ? error.message : '翻译请求失败'); return }
    }
    if (!retry.length) return
    if (batch.length === 1) {
      const [part] = batch
      try {
        const answer = (await ask()).trim()
        emit(part, partMatches(part.text, answer) ? answer : null, '译文未通过公式或格式校验')
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof Fatal) throw error
        emit(part, null, error instanceof Error ? error.message : '翻译请求失败')
      }
    } else if (retry.length < batch.length) await this.translateBatch(retry, config, signal, emit, splitOnce)
    else if (splitOnce && !oversized) {
      // A model that repeatedly drops separators should not spend 2N−1 requests on a full split tree.
      for (const part of retry) await this.translateBatch([part], config, signal, emit, true)
    } else {
      const mid = Math.ceil(retry.length / 2)
      await this.translateBatch(retry.slice(0, mid), config, signal, emit, true)
      await this.translateBatch(retry.slice(mid), config, signal, emit, true)
    }
  }

  private async request(content: string, config: Settings['translation'], signal: AbortSignal): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      await this.rate.take(signal)
      const timeout = AbortSignal.timeout(180_000)
      let response: Response | undefined
      let failure: Temporary
      try {
        response = await this.http(`${config.baseUrl}/chat/completions`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, timeout]),
          headers: { Authorization: `Bearer ${this.key()}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: config.model, messages: [{ role: 'user', content }], max_tokens: translationBudget.maxOutput, stream: false }),
        })
        if (response.status === 401 || response.status === 403) throw new Fatal(`翻译服务拒绝了 API Key（HTTP ${response.status}）。`)
        if (response.status === 404) throw new Fatal('翻译服务找不到模型或地址（HTTP 404）。请检查设置中的 Base URL 和模型。')
        if (response.status === 429 || response.status === 408 || response.status >= 500) throw new Temporary(`翻译服务暂不可用（HTTP ${response.status}）`)
        if (!response.ok) {
          const detail = response.status === 400 ? await response.text() : ''
          if (response.status === 413 || /context_length_exceeded|maximum context length|input.{0,40}(?:too long|token limit)/i.test(detail)) throw new TooLong('原文超出服务的 token 上限')
          throw new Fatal(`翻译请求被拒绝（HTTP ${response.status}）。`)
        }
        const data = await response.json() as { choices?: { finish_reason?: string; message?: { content?: string } }[] }
        const choice = data?.choices?.[0]
        if (choice?.finish_reason === 'length') throw new TooLong('译文达到输出 token 上限')
        const answer = choice?.message?.content
        if (typeof answer !== 'string' || !answer.trim()) throw new Temporary('翻译服务没有返回内容')
        return answer.slice(0, 60_000)
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof Fatal || error instanceof TooLong) throw error
        failure = error instanceof Temporary ? error : new Temporary(timeout.aborted || (error as Error)?.name === 'TimeoutError' ? '翻译请求超时' : '翻译连接中断或返回异常')
      } finally { if (response?.body && !response.bodyUsed) void response.body.cancel().catch(() => {}) }
      const backoff = 1000 * 2 ** attempt
      const pause = retryAfter(response?.headers.get('Retry-After') ?? null, backoff)
      if (response?.status === 429) this.rate.pause(Math.min(pause, 120_000))
      if (attempt >= 3 || pause > 120_000) throw failure
      await this.wait(pause, undefined, { signal })
    }
  }

  private file(id: string) { return join(this.host.folder(id), 'translation.json') }
  private load(id: string): Stored {
    const file = this.file(id)
    if (!existsSync(file)) return { target: this.config().target, items: {} }
    try { return JSON.parse(readFileSync(file, 'utf8')) as Stored } catch { return { target: this.config().target, items: {} } }
  }
  private save(id: string, stored: Stored): void {
    if (!this.host.exists(id)) return
    const file = this.file(id)
    writeFileSync(`${file}.tmp`, JSON.stringify(stored), { mode: 0o600 })
    renameSync(`${file}.tmp`, file)
  }
}
