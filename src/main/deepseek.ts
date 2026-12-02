import { tokenHubBaseUrl, tokenHubModelPattern, type Settings } from '../shared/settings'
import { researchPartner } from '../shared/research-partner'

export type ModelMessage = { role: 'system' | 'user' | 'assistant'; content: string }
type Fetch = typeof fetch
let http: Fetch = (...args) => fetch(...args)
export function useFetch(implementation: Fetch): void { http = implementation }

const maxOutput = 200_000

export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
export type ToolSpec = { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }
/** OpenAI-compatible chat message, including tool calls and the reasoning that must accompany them. */
export type LlmMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; reasoning_content?: string; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }
export type Usage = { input: number; output: number; cached?: number }
export type StepResult = { content: string; reasoning: string; toolCalls: ToolCall[]; usage?: Usage }
/** Thrown when the endpoint rejects a request that carried tools, so the caller can retry without them. */
export class ToolsRejected extends Error {}

function request(settings: Settings['model'], key: string, messages: LlmMessage[], stream: boolean, signal?: AbortSignal, maxTokens?: number, tools?: ToolSpec[], toolChoice: 'auto' | 'none' = 'auto') {
  const tokenHub = settings.backend === 'tokenhub'
  if (!key) throw new Error(`请先在设置 → 模型中填写 ${tokenHub ? 'TokenHub' : 'DeepSeek'} API Key。`)
  return http(`${tokenHub ? tokenHubBaseUrl : settings.baseUrl}/chat/completions`, {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: stream ? 'text/event-stream' : 'application/json' },
    body: JSON.stringify({
      model: tokenHub ? settings.tokenHubModel : settings.model, messages, stream,
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(tools?.length ? { tools, tool_choice: toolChoice } : {}),
      ...(stream && !tokenHub ? { stream_options: { include_usage: true } } : {}),
      ...(tokenHub ? {} : { thinking: { type: settings.thinking ? 'enabled' : 'disabled' }, ...(settings.thinking ? { reasoning_effort: settings.effort } : {}) }),
    }),
  })
}

async function failure(response: Response, provider = 'DeepSeek'): Promise<Error> {
  let detail = ''
  try { detail = ((await response.json()) as { error?: { message?: string } }).error?.message ?? '' } catch { /* not JSON */ }
  const hint = response.status === 401 ? 'API Key 无效。' : response.status === 402 ? '账户余额不足。' : response.status === 429 ? '请求过于频繁，请稍后重试。' : ''
  return new Error(`${provider} 请求失败（HTTP ${response.status}）。${hint}${detail ? ` ${detail.replace(/sk-[\w-]+/g, '***').slice(0, 200)}` : ''}`)
}

type RawUsage = { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }
const usageOf = (raw?: RawUsage | null): Usage | undefined => raw && typeof raw.prompt_tokens === 'number'
  ? { input: raw.prompt_tokens, output: raw.completion_tokens ?? 0, ...((raw.prompt_cache_hit_tokens ?? raw.prompt_tokens_details?.cached_tokens) ? { cached: raw.prompt_cache_hit_tokens ?? raw.prompt_tokens_details?.cached_tokens } : {}) }
  : undefined
type RawToolCall = { index?: number; id?: string; function?: { name?: string; arguments?: unknown } }
// Some endpoints omit call IDs or send arguments as an object; IDs must stay unique across a whole turn.
const callId = (id: string | undefined, i: number) => id || `call_${Date.now().toString(36)}_${i}`
const argText = (value: unknown) => typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value)
type Completion = { choices?: { message?: { content?: unknown; reasoning_content?: unknown; tool_calls?: RawToolCall[] } }[]; usage?: RawUsage } | null

/**
 * One streamed model step. Calls `onDelta` for content and reasoning chunks and assembles tool calls,
 * whose arguments arrive split across chunks by `index`.
 */
export async function streamStep(settings: Settings['model'], key: string, messages: LlmMessage[], signal: AbortSignal,
  onDelta: (delta: { content?: string; reasoning?: string }) => void, options: { tools?: ToolSpec[]; toolChoice?: 'auto' | 'none'; maxTokens?: number } = {}): Promise<StepResult> {
  const tokenHub = settings.backend === 'tokenhub'
  const provider = tokenHub ? 'TokenHub' : 'DeepSeek'
  const response = await request(settings, key, messages, true, signal, options.maxTokens, options.tools, options.toolChoice)
  if (!response.ok || !response.body) {
    const error = await failure(response, provider)
    if (options.tools?.length && options.toolChoice !== 'none' && (response.status === 400 || response.status === 422)) throw new ToolsRejected(error.message)
    throw error
  }
  // Some models respond to stream:true with JSON. Use that response as-is; do not submit twice.
  if (/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
    const data = await response.json() as Completion
    const message = data?.choices?.[0]?.message
    const content = typeof message?.content === 'string' ? message.content.slice(0, maxOutput) : ''
    const reasoning = typeof message?.reasoning_content === 'string' ? message.reasoning_content.slice(0, maxOutput) : ''
    if (reasoning) onDelta({ reasoning })
    if (content) onDelta({ content })
    return { content, reasoning, toolCalls: (message?.tool_calls ?? []).flatMap((call, i) => call.function?.name ? [{ id: callId(call.id, i), type: 'function' as const, function: { name: call.function.name, arguments: argText(call.function.arguments) } }] : []), usage: usageOf(data?.usage) }
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = '', content = '', reasoning = '', usage: Usage | undefined
  const calls: { id: string; name: string; arguments: string }[] = []
  const consume = (line: string) => {
    if (!line.startsWith('data:')) return false
    const data = line.slice(5).trim()
    if (data === '[DONE]') return true
    let chunk: { error?: unknown; usage?: RawUsage; choices?: { delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: RawToolCall[] } }[] } | null
    try { chunk = JSON.parse(data) } catch { return false }
    if (chunk?.error) throw new Error(`${provider} 在生成时返回错误。`)
    usage = usageOf(chunk?.usage) ?? usage
    const delta = chunk?.choices?.[0]?.delta
    for (const call of delta?.tool_calls ?? []) {
      const index = typeof call.index === 'number' ? call.index : calls.length
      const row = calls[index] ??= { id: '', name: '', arguments: '' }
      if (call.id) row.id = call.id
      if (call.function?.name) row.name += call.function.name
      if (call.function?.arguments) row.arguments += argText(call.function.arguments)
      if (row.arguments.length > 20_000) throw new Error('工具参数过长，已停止。')
    }
    const piece = { content: typeof delta?.content === 'string' ? delta.content : undefined, reasoning: typeof delta?.reasoning_content === 'string' ? delta.reasoning_content : undefined }
    if (!piece.content && !piece.reasoning) return false
    content += piece.content ?? ''; reasoning += piece.reasoning ?? ''
    if (content.length + reasoning.length > maxOutput) throw new Error('回答过长，已停止。')
    onDelta(piece)
    return false
  }
  try {
    while (true) {
      const { value, done } = await reader.read()
      signal.throwIfAborted()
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
  signal.throwIfAborted()
  return { content, reasoning, usage, toolCalls: calls.filter((call) => call.name).map((call, i) => ({ id: callId(call.id, i), type: 'function' as const, function: { name: call.name, arguments: call.arguments } })) }
}

/** Streams a plain chat completion (no tools); calls `onDelta` for every content / reasoning chunk. */
export async function stream(settings: Settings['model'], key: string, messages: ModelMessage[], signal: AbortSignal,
  onDelta: (delta: { content?: string; reasoning?: string }) => void, maxTokens?: number): Promise<{ content: string; reasoning: string }> {
  const result = await streamStep(settings, key, messages, signal, onDelta, { maxTokens })
  if (settings.backend === 'tokenhub' && !result.content.trim()) throw new Error('TokenHub 没有返回回答正文。请测试连接或更换支持聊天的模型。')
  return { content: result.content, reasoning: result.reasoning }
}

export async function complete(settings: Settings['model'], key: string, messages: ModelMessage[], signal = AbortSignal.timeout(180_000)): Promise<string> {
  const response = await request(settings, key, messages, false, signal)
  if (!response.ok) throw await failure(response, settings.backend === 'tokenhub' ? 'TokenHub' : 'DeepSeek')
  return completionText(response)
}

async function completionText(response: Response): Promise<string> {
  const data = await response.json() as Completion
  const content = data?.choices?.[0]?.message?.content
  if (typeof content !== 'string' || !content.trim()) throw new Error('模型没有返回内容。')
  return content.trim().slice(0, maxOutput)
}

export async function listTokenHubModels(key: string, signal = AbortSignal.timeout(15_000)): Promise<string[]> {
  if (!key) throw new Error('请先填写 TokenHub 聊天 API Key。')
  const response = await http(`${tokenHubBaseUrl}/models`, {
    method: 'GET', redirect: 'error', signal,
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
  })
  if (!response.ok) throw await failure(response, 'TokenHub')
  const data = (await response.json()) as { data?: { id?: unknown }[] } | null
  if (!Array.isArray(data?.data)) throw new Error('TokenHub 返回了无法识别的模型目录。')
  const models = new Set<string>()
  for (const row of data.data) {
    if (typeof row?.id === 'string' && tokenHubModelPattern.test(row.id)) models.add(row.id)
    if (models.size >= 500) break
  }
  return [...models].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
}

export const systemPrompt = researchPartner.prompt
