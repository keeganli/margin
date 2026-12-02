import type { AgentEvent, Source, ToolPart } from '../../shared/chat'
import { ToolsRejected, type LlmMessage, type StepResult, type ToolCall, type ToolSpec, type Usage } from '../deepseek'
import { ToolError, type ToolResult } from './tools'

export const maxSteps = 8
export const turnTimeoutMs = 300_000

type Delta = { content?: string; reasoning?: string }
export type AgentInput = {
  messages: LlmMessage[]
  tools?: ToolSpec[]
  /** One model request. Must throw `ToolsRejected` when the endpoint refuses tools. */
  step: (messages: LlmMessage[], tools: ToolSpec[] | undefined, signal: AbortSignal, onDelta: (delta: Delta) => void, toolChoice?: 'auto' | 'none') => Promise<StepResult>
  execute: (name: string, args: string) => ToolResult
  /** Turns tool hits into clickable sources. */
  sources?: (result: ToolResult) => Source[]
  emit: (event: AgentEvent) => void
  signal: AbortSignal
  maxSteps?: number
}
/** `usage` sums every step (billing); `lastInput` is the final request's size (context occupancy). */
export type AgentResult = { steps: number; usage?: Usage; lastInput?: number; firstTextMs?: number; stopped?: 'limit'; noTools?: boolean }

const parseArgs = (raw: string): Record<string, unknown> => {
  try { const value = JSON.parse(raw || '{}'); return value && typeof value === 'object' && !Array.isArray(value) ? value : {} } catch { return {} }
}

/**
 * The agent loop: ask the model, run the read-only tools it calls, feed the results back, repeat until it
 * answers. Modelled on pi-agent-core's turn/tool events; every step streams through `emit`.
 */
export async function runAgent(input: AgentInput): Promise<AgentResult> {
  const limit = input.maxSteps ?? maxSteps
  const messages = [...input.messages]
  let tools = input.tools?.length ? input.tools : undefined
  let noTools = !tools
  let usage: Usage | undefined
  let lastInput: number | undefined
  const started = Date.now()
  let firstTextMs: number | undefined
  for (let step = 1; ; step++) {
    input.signal.throwIfAborted()
    const last = step >= limit
    if (last && tools) messages.push({ role: 'user', content: '[应用提示] 本轮读取次数已用完。请根据已经读到的内容直接回答，并说明还有哪些没能核对。' })
    const onDelta = (delta: Delta) => {
      if (delta.reasoning) input.emit({ type: 'reasoning', delta: delta.reasoning })
      if (delta.content) {
        firstTextMs ??= Date.now() - started
        input.emit({ type: 'text', delta: delta.content })
      }
    }
    input.emit({ type: 'status', label: step === 1 ? '等待模型…' : '继续思考…' })
    let result: StepResult
    try {
      // The last step keeps the tool list (history contains tool calls) but forbids new calls.
      result = await input.step(messages, tools, input.signal, onDelta, last ? 'none' : 'auto')
    } catch (error) {
      if (!(error instanceof ToolsRejected) || !tools) throw error
      // The endpoint does not take tools: answer from the papers already in context.
      tools = undefined; noTools = true
      result = await input.step(messages, undefined, input.signal, onDelta)
    }
    if (result.usage) lastInput = result.usage.input
    if (result.usage) usage = { input: (usage?.input ?? 0) + result.usage.input, output: (usage?.output ?? 0) + result.usage.output, ...((usage?.cached ?? 0) + (result.usage.cached ?? 0) ? { cached: (usage?.cached ?? 0) + (result.usage.cached ?? 0) } : {}) }
    const calls = last || !tools ? [] : result.toolCalls
    if (!calls.length) return { steps: step, usage, lastInput, firstTextMs, ...(last && result.toolCalls.length ? { stopped: 'limit' as const } : {}), ...(noTools ? { noTools } : {}) }
    messages.push({ role: 'assistant', content: result.content, ...(result.reasoning ? { reasoning_content: result.reasoning } : {}), tool_calls: calls })
    for (const call of calls) messages.push({ role: 'tool', tool_call_id: call.id, content: runCall(input, call) })
  }
}

function runCall(input: AgentInput, call: ToolCall): string {
  const base: ToolPart = { type: 'tool', id: call.id, name: call.function.name, args: parseArgs(call.function.arguments), state: 'running' }
  input.emit({ type: 'tool', part: base })
  try {
    const result = input.execute(call.function.name, call.function.arguments)
    input.emit({ type: 'tool', part: { ...base, state: 'done', summary: result.summary, output: result.output, sources: input.sources?.(result).slice(0, 40) } })
    return result.output
  } catch (error) {
    const message = error instanceof ToolError ? error.message : '工具执行失败。'
    input.emit({ type: 'tool', part: { ...base, state: 'error', error: message } })
    return `错误：${message}`
  }
}
