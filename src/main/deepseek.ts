import { tokenHubBaseUrl, tokenHubModelPattern, type Settings } from '../shared/settings'
import { researchPartner } from '../shared/research-partner'

export type ModelMessage = { role: 'system' | 'user' | 'assistant'; content: string }
type Fetch = typeof fetch
let http: Fetch = (...args) => fetch(...args)
export function useFetch(implementation: Fetch): void { http = implementation }

const maxOutput = 200_000

function request(settings: Settings['model'], key: string, messages: ModelMessage[], stream: boolean, signal?: AbortSignal, maxTokens?: number) {
  const tokenHub = settings.backend === 'tokenhub'
  if (!key) throw new Error(`请先在设置 → 模型中填写 ${tokenHub ? 'TokenHub' : 'DeepSeek'} API Key。`)
  return http(`${tokenHub ? tokenHubBaseUrl : settings.baseUrl}/chat/completions`, {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: stream ? 'text/event-stream' : 'application/json' },
    body: JSON.stringify({
      model: tokenHub ? settings.tokenHubModel : settings.model, messages, stream,
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(tokenHub ? {} : { thinking: { type: settings.thinking ? 'enabled' : 'disabled' }, ...(settings.thinking ? { reasoning_effort: settings.effort } : {}) }),
    }),
  })
}

async function failure(response: Response, provider = 'DeepSeek'): Promise<Error> {
  let detail = ''
  if (provider === 'DeepSeek') {
    try { detail = ((await response.json()) as { error?: { message?: string } }).error?.message ?? '' } catch { /* not JSON */ }
  } else { await response.body?.cancel().catch(() => {}) }
  const hint = response.status === 401 ? 'API Key 无效。' : response.status === 402 ? '账户余额不足。' : response.status === 429 ? '请求过于频繁，请稍后重试。' : ''
  return new Error(`${provider} 请求失败（HTTP ${response.status}）。${hint}${detail ? ` ${detail.slice(0, 200)}` : ''}`)
}

/** Streams a chat completion; calls `onDelta` for every content / reasoning chunk. */
export async function stream(settings: Settings['model'], key: string, messages: ModelMessage[], signal: AbortSignal,
  onDelta: (delta: { content?: string; reasoning?: string }) => void, maxTokens?: number): Promise<{ content: string; reasoning: string }> {
  const tokenHub = settings.backend === 'tokenhub'
  const provider = tokenHub ? 'TokenHub' : 'DeepSeek'
  const response = await request(settings, key, messages, true, signal, maxTokens)
  if (!response.ok || !response.body) throw await failure(response, provider)
  // Some models respond to stream:true with JSON. Use that response as-is; do not submit twice.
  if (tokenHub && /^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
    return { content: await completionText(response), reasoning: '' }
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = '', content = '', reasoning = ''
  const result = () => {
    signal.throwIfAborted()
    if (tokenHub && !content.trim()) throw new Error('TokenHub 没有返回流式回答正文。请测试连接或更换支持聊天的模型。')
    return { content, reasoning }
  }
  const consume = (line: string) => {
    if (!line.startsWith('data:')) return false
    const data = line.slice(5).trim()
    if (data === '[DONE]') return true
    let chunk: { error?: unknown; choices?: { delta?: { content?: unknown; reasoning_content?: unknown } }[] } | null
    try { chunk = JSON.parse(data) } catch { return false }
    if (chunk?.error) throw new Error(`${provider} 在生成时返回错误。`)
    const delta = chunk?.choices?.[0]?.delta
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
      if (done) { consume(buffer.trim()); return result() }
      buffer += value
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (consume(line)) return result()
      }
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function complete(settings: Settings['model'], key: string, messages: ModelMessage[], signal = AbortSignal.timeout(180_000)): Promise<string> {
  const response = await request(settings, key, messages, false, signal)
  if (!response.ok) throw await failure(response, settings.backend === 'tokenhub' ? 'TokenHub' : 'DeepSeek')
  return completionText(response)
}

async function completionText(response: Response): Promise<string> {
  const data = await response.json() as { choices?: { message?: { content?: unknown } }[] } | null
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
