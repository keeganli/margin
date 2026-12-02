import { tokenHubBaseUrl, tokenHubModelPattern, type Settings } from '../shared/settings'
import { expertPrompt } from '../shared/paper-agent'

export type ModelMessage = { role: 'system' | 'user' | 'assistant'; content: string }
type Fetch = typeof fetch
let http: Fetch = (...args) => fetch(...args)
export function useFetch(implementation: Fetch): void { http = implementation }

const maxOutput = 200_000

function request(settings: Settings['model'], key: string, messages: ModelMessage[], stream: boolean, signal?: AbortSignal) {
  const tokenHub = settings.backend === 'tokenhub'
  if (!key) throw new Error(`请先在设置 → 模型中填写 ${tokenHub ? 'TokenHub' : 'DeepSeek'} API Key。`)
  return http(`${tokenHub ? tokenHubBaseUrl : settings.baseUrl}/chat/completions`, {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: stream ? 'text/event-stream' : 'application/json' },
    body: JSON.stringify({
      model: tokenHub ? settings.tokenHubModel : settings.model, messages, stream,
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
  onDelta: (delta: { content?: string; reasoning?: string }) => void): Promise<{ content: string; reasoning: string }> {
  const response = await request(settings, key, messages, true, signal)
  if (!response.ok || !response.body) throw await failure(response)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = '', content = '', reasoning = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += value
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') return { content, reasoning }
        let chunk: { choices?: { delta?: { content?: string | null; reasoning_content?: string | null } }[] }
        try { chunk = JSON.parse(data) } catch { continue }
        const delta = chunk.choices?.[0]?.delta
        const piece = { content: delta?.content ?? undefined, reasoning: delta?.reasoning_content ?? undefined }
        if (!piece.content && !piece.reasoning) continue
        content += piece.content ?? ''; reasoning += piece.reasoning ?? ''
        if (content.length + reasoning.length > maxOutput) throw new Error('回答过长，已停止。')
        onDelta(piece)
      }
    }
  } finally { reader.releaseLock() }
  return { content, reasoning }
}

export async function complete(settings: Settings['model'], key: string, messages: ModelMessage[], signal = AbortSignal.timeout(180_000)): Promise<string> {
  const response = await request(settings, key, messages, false, signal)
  if (!response.ok) throw await failure(response, settings.backend === 'tokenhub' ? 'TokenHub' : 'DeepSeek')
  const data = await response.json() as { choices?: { message?: { content?: string } }[] }
  const answer = data.choices?.[0]?.message?.content?.trim()
  if (!answer) throw new Error('模型没有返回内容。')
  return answer.slice(0, maxOutput)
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

export const systemPrompt = expertPrompt
