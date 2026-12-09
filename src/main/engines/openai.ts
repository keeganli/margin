import { deepseekEfforts, tokenHubBaseUrl, tokenHubModelPattern, tokenhubEfforts, type Settings } from '../../shared/settings'
import type { EngineStatus, Usage } from '../../shared/study'
import { EngineFatal, imageData, type Engine, type Message, type TurnInput, type TurnResult } from './types'

type Fetch = typeof fetch
let http: Fetch = (...args) => fetch(...args)
export function useFetch(implementation: Fetch): void { http = implementation }

const maxOutput = 400_000
type RawUsage = { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }
export const usageOf = (raw?: RawUsage | null): Usage | undefined => {
  if (!raw || typeof raw.prompt_tokens !== 'number') return undefined
  const cached = raw.prompt_cache_hit_tokens ?? raw.prompt_tokens_details?.cached_tokens
  return { input: raw.prompt_tokens, output: raw.completion_tokens ?? 0, ...(cached ? { cached } : {}) }
}

export type ChatEndpoint = {
  provider: 'DeepSeek' | 'TokenHub'
  url: string
  key: string
  model: string
  /** Extra body fields, e.g. thinking switches. */
  extra: Record<string, unknown>
}
type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string | Part[] }

async function failure(response: Response, provider: string): Promise<Error> {
  let detail = ''
  try { detail = ((await response.json()) as { error?: { message?: string } }).error?.message ?? '' } catch { /* not JSON */ }
  const hint = response.status === 401 ? 'API Key 无效。' : response.status === 402 ? '账户余额不足。' : response.status === 429 ? '请求过于频繁，请稍后重试。' : ''
  const message = `${provider} 请求失败（HTTP ${response.status}）。${hint}${detail ? ` ${detail.replace(/sk-[\w-]+/g, '***').slice(0, 200)}` : ''}`
  return [400, 401, 402, 403, 404, 413, 422].includes(response.status) ? new EngineFatal(message) : new Error(message)
}

/** Streams one chat completion. Some endpoints answer `stream: true` with plain JSON; that is accepted as-is. */
export async function streamChat(endpoint: ChatEndpoint, messages: ChatMessage[], io: TurnInput['io']): Promise<TurnResult & { status?: number }> {
  if (!endpoint.key) throw new EngineFatal(`请先在设置 → AI 引擎中填写 ${endpoint.provider} API Key。`)
  const response = await http(`${endpoint.url}/chat/completions`, {
    method: 'POST', redirect: 'error', signal: io.signal,
    headers: { Authorization: `Bearer ${endpoint.key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ model: endpoint.model, messages, stream: true, ...(endpoint.provider === 'DeepSeek' ? { stream_options: { include_usage: true } } : {}), ...endpoint.extra }),
  })
  if (!response.ok || !response.body) throw Object.assign(await failure(response, endpoint.provider), { status: response.status })
  if (/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
    const data = await response.json() as { choices?: { message?: { content?: unknown; reasoning_content?: unknown } }[]; usage?: RawUsage } | null
    const message = data?.choices?.[0]?.message
    const text = typeof message?.content === 'string' ? message.content.slice(0, maxOutput) : ''
    const reasoning = typeof message?.reasoning_content === 'string' ? message.reasoning_content.slice(0, maxOutput) : ''
    if (reasoning) io.onReasoning(reasoning)
    if (text) io.onText(text)
    return { text, reasoning, usage: usageOf(data?.usage) }
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = '', text = '', reasoning = '', usage: Usage | undefined
  const consume = (line: string) => {
    if (!line.startsWith('data:')) return false
    const data = line.slice(5).trim()
    if (data === '[DONE]') return true
    let chunk: { error?: unknown; usage?: RawUsage; choices?: { delta?: { content?: unknown; reasoning_content?: unknown } }[] } | null
    try { chunk = JSON.parse(data) } catch { return false }
    if (chunk?.error) throw new Error(`${endpoint.provider} 在生成时返回错误。`)
    usage = usageOf(chunk?.usage) ?? usage
    const delta = chunk?.choices?.[0]?.delta
    const piece = typeof delta?.content === 'string' ? delta.content : ''
    const thought = typeof delta?.reasoning_content === 'string' ? delta.reasoning_content : ''
    if (!piece && !thought) return false
    text += piece; reasoning += thought
    if (text.length + reasoning.length > maxOutput) throw new EngineFatal('回答过长，已停止。')
    if (thought) io.onReasoning(thought)
    if (piece) io.onText(piece)
    return false
  }
  try {
    while (true) {
      const { value, done } = await reader.read()
      io.signal.throwIfAborted()
      if (done) { consume(buffer.trim()); break }
      buffer += value
      let newline: number, finished = false
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (consume(line)) { finished = true; break }
      }
      if (finished) break
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  io.signal.throwIfAborted()
  if (!text.trim()) throw new Error(`${endpoint.provider} 没有返回正文。`)
  return { text, reasoning, usage }
}

/** Figures go with their user message as data URLs (DeepSeek vision format); models without vision get text only. */
function chatMessage(message: Message, images: boolean): ChatMessage {
  const files = images && message.role === 'user' ? (message.images ?? []).flatMap((path) => imageData(path) ?? []) : []
  if (!files.length) return { role: message.role, content: message.content }
  return { role: message.role, content: [{ type: 'text', text: message.content }, ...files.map((file): Part => ({ type: 'image_url', image_url: { url: `data:${file.mimeType};base64,${file.data}` } }))] }
}
const messagesOf = (input: TurnInput): ChatMessage[] => [{ role: 'system', content: input.system },
  ...[...input.history, { role: 'user' as const, content: input.user, images: input.images }].map((m) => chatMessage(m, input.options.images === true))]

/** DeepSeek's thinking switch and effort. `off` disables thinking. */
export const deepseekExtra = (effort: string): Record<string, unknown> => effort === 'off'
  ? { thinking: { type: 'disabled' } }
  : { thinking: { type: 'enabled' }, reasoning_effort: (deepseekEfforts as readonly string[]).includes(effort) ? effort : 'max' }

export class DeepSeekEngine implements Engine {
  readonly id = 'deepseek' as const
  private readonly config: () => Settings['ai']['deepseek']
  private readonly key: () => string
  constructor(config: () => Settings['ai']['deepseek'], key: () => string) { this.config = config; this.key = key }
  async status(): Promise<EngineStatus> {
    const configured = Boolean(this.key())
    return {
      id: this.id, available: configured, detail: configured ? `已配置 API Key · ${this.config().baseUrl}` : '未填写 API Key',
      models: ['deepseek-flash', 'deepseek-v4-pro'].map((id) => ({ id, label: id, efforts: [...deepseekEfforts], isDefault: id === 'deepseek-flash', images: id === 'deepseek-flash' })),
    }
  }
  turn(input: TurnInput): Promise<TurnResult> {
    const config = this.config()
    return streamChat({ provider: 'DeepSeek', url: config.baseUrl, key: this.key(), model: input.options.model, extra: deepseekExtra(input.options.effort) }, messagesOf(input), input.io)
  }
}

/** TokenHub model families take thinking differently; a model that rejects the field is retried without it. */
export class TokenHubEngine implements Engine {
  readonly id = 'tokenhub' as const
  private readonly key: () => string
  private readonly config: () => Settings['ai']['tokenhub']
  private readonly noThinking = new Set<string>()
  private catalog: string[] = []
  constructor(config: () => Settings['ai']['tokenhub'], key: () => string) { this.config = config; this.key = key }
  async models(signal = AbortSignal.timeout(15_000)): Promise<string[]> {
    const key = this.key()
    if (!key) throw new Error('请先填写 TokenHub API Key。')
    const response = await http(`${tokenHubBaseUrl}/models`, { method: 'GET', redirect: 'error', signal, headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } })
    if (!response.ok) throw await failure(response, 'TokenHub')
    const data = (await response.json()) as { data?: { id?: unknown }[] } | null
    if (!Array.isArray(data?.data)) throw new Error('TokenHub 返回了无法识别的模型目录。')
    const models = new Set<string>()
    for (const row of data.data) {
      if (typeof row?.id === 'string' && tokenHubModelPattern.test(row.id)) models.add(row.id)
      if (models.size >= 500) break
    }
    this.catalog = [...models].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    return this.catalog
  }
  async status(refresh = false): Promise<EngineStatus> {
    const configured = Boolean(this.key())
    if (configured && (refresh || !this.catalog.length)) await this.models().catch(() => {})
    const ids = [...new Set([this.config().model, ...this.catalog])]
    return {
      id: this.id, available: configured, detail: configured ? `已配置 API Key${this.catalog.length ? ` · ${this.catalog.length} 个模型` : ''}` : '未填写 API Key',
      models: ids.map((id) => ({ id, label: id, efforts: this.noThinking.has(id) ? ['default'] : [...tokenhubEfforts], isDefault: id === this.config().model })),
    }
  }
  async turn(input: TurnInput): Promise<TurnResult> {
    const { model, effort } = input.options
    const thinking = effort !== 'default' && !this.noThinking.has(model)
    const extra = !thinking ? {} : effort === 'off' ? { thinking: { type: 'disabled' } } : { thinking: { type: 'enabled', reasoning_effort: effort === 'high' ? 'high' : 'max' } }
    const endpoint = (body: Record<string, unknown>): Parameters<typeof streamChat>[0] => ({ provider: 'TokenHub', url: tokenHubBaseUrl, key: this.key(), model, extra: body })
    try {
      return await streamChat(endpoint(extra), messagesOf(input), input.io)
    } catch (error) {
      if (!thinking || (error as { status?: number }).status !== 400) throw error
      this.noThinking.add(model)
      return streamChat(endpoint({}), messagesOf(input), input.io)
    }
  }
}
