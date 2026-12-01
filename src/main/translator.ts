import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { TranslationState, Translations } from '../shared/articles'
import type { Block } from '../shared/blocks'
import type { Settings } from '../shared/settings'
import { batches, mask, prompt, split, units, unmask, type Unit } from '../shared/translate'

type Fetch = typeof fetch
type Stored = { target: string; items: Record<string, { h: string; t: string }> }
export type TranslatorHost = {
  blocks(id: string): Block[]
  folder(id: string): string
  exists(id: string): boolean
  setTranslation(id: string, state: TranslationState | undefined): void
  state(id: string): TranslationState | undefined
}
const batchChars = 3000

class Fatal extends Error {}

/** Background translation of article blocks with an OpenAI-compatible translation model (Hy-MT3). */
export class Translator {
  private readonly running = new Map<string, AbortController>()
  private readonly host: TranslatorHost
  private readonly config: () => Settings['translation']
  private readonly key: () => string
  private readonly http: Fetch
  constructor(host: TranslatorHost, config: () => Settings['translation'], key: () => string, http: Fetch) {
    this.host = host; this.config = config; this.key = key; this.http = http
  }

  busy(id: string): boolean { return this.running.has(id) }
  stop(id: string): void { this.running.get(id)?.abort() }
  stopAll(): void { for (const controller of this.running.values()) controller.abort() }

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
    if (this.running.has(id) || !this.host.exists(id)) return
    if (!this.key()) { this.host.setTranslation(id, { status: 'failed', done: 0, total: 0, target: this.config().target, detail: '未配置翻译 API Key。' }); return }
    if (restart) this.save(id, { target: this.config().target, items: {} })
    const controller = new AbortController()
    this.running.set(id, controller)
    void this.run(id, controller.signal).catch((error: unknown) => {
      if (!this.host.exists(id)) return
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
    const queue = batches(pending, batchChars)
    let failures = 0
    const worker = async () => {
      while (queue.length && !signal.aborted) {
        const batch = queue.shift()!
        let result: Map<string, string>
        try { result = await this.translateBatch(batch, config, signal) } catch (error) {
          if (error instanceof Fatal || signal.aborted) throw error
          failures += batch.length
          continue
        }
        // Re-read before writing so concurrent workers never drop each other's results.
        const latest = this.load(id)
        stored = latest.target === config.target ? latest : { target: config.target, items: {} }
        for (const unit of batch) { const text = result.get(unit.id); if (text) stored.items[unit.id] = { h: unit.hash, t: text } }
        this.save(id, stored)
        done += result.size
        failures += batch.length - result.size
        report()
      }
    }
    await Promise.all(Array.from({ length: Math.min(config.concurrency, Math.max(1, queue.length)) }, worker))
    if (signal.aborted) throw new Error('已停止。')
    this.host.setTranslation(id, failures
      ? { status: 'failed', done, total: all.length, target: config.target, detail: `${failures} 段翻译失败，可点击继续翻译重试。` }
      : { status: 'done', done, total: all.length, target: config.target })
  }

  /** Translates a batch in one request; falls back to one request per unit if the answer cannot be split. */
  private async translateBatch(batch: Unit[], config: Settings['translation'], signal: AbortSignal): Promise<Map<string, string>> {
    const masked = batch.map((unit) => mask(unit.source))
    const out = new Map<string, string>()
    if (batch.length > 1) {
      const parts = split(await this.request(prompt(masked.map((m) => m.text), config.target), config, signal), batch.length)
      if (parts) {
        parts.forEach((part, i) => { const text = unmask(part, masked[i].math); if (text) out.set(batch[i].id, text) })
        if (out.size === batch.length) return out
      }
    }
    for (const [i, unit] of batch.entries()) {
      if (out.has(unit.id)) continue
      const answer = await this.request(prompt([masked[i].text], config.target), config, signal)
      const text = unmask(answer.trim(), masked[i].math)
      if (text) out.set(unit.id, text)
    }
    return out
  }

  private async request(content: string, config: Settings['translation'], signal: AbortSignal): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      const response = await this.http(`${config.baseUrl}/chat/completions`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
        headers: { Authorization: `Bearer ${this.key()}`, 'Content-Type': 'application/json' },
        // Hy-MT3 has no default system prompt; the instruction goes in the user turn.
        body: JSON.stringify({ model: config.model, messages: [{ role: 'user', content }], stream: false }),
      })
      if (response.status === 401 || response.status === 403) throw new Fatal(`翻译服务拒绝了 API Key（HTTP ${response.status}）。`)
      if (response.status === 404) throw new Fatal(`翻译服务找不到模型或地址（HTTP 404）。请检查设置中的 Base URL 和模型。`)
      if ((response.status === 429 || response.status >= 500) && attempt < 4) { await delay(2000 * 2 ** attempt, undefined, { signal }); continue }
      if (!response.ok) throw new Error(`翻译请求失败（HTTP ${response.status}）。`)
      const data = await response.json() as { choices?: { message?: { content?: string } }[] }
      const answer = data.choices?.[0]?.message?.content
      if (typeof answer !== 'string' || !answer.trim()) throw new Error('翻译服务没有返回内容。')
      return answer.slice(0, 60_000)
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
