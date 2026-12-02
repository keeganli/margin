import type { Workflow } from './workflows'
import type { TurnOptions } from './paper-agent'
import type { researchPartner, ResearchRun } from './research-partner'

/** What a chat message can cite. Resolved to text in the main process when the message is sent. */
export type Reference =
  | { kind: 'article'; articleId: string }
  | { kind: 'block'; articleId: string; blockId: string }
  | { kind: 'quote'; articleId: string; blockId: string; text: string }
  | { kind: 'note'; articleId: string; noteId: string }

/** A reference as resolved at send time: label shown in the UI, `[S1]` id used in citations. */
export type Source = { id: string; ref: Reference; label: string; truncated?: boolean; location?: string; page?: number }

export const toolNames = ['outline', 'read', 'search', 'find', 'read_notes'] as const
export type ToolName = typeof toolNames[number]
/** One read-only tool call made by the agent. `output` is exactly what the model saw, kept for later turns. */
export type ToolPart = {
  type: 'tool'; id: string; name: ToolName | string; args: Record<string, unknown>
  state: 'running' | 'done' | 'error'
  /** One-line description for the UI, e.g. "3.2 Item-Block Pyramid · 9 段". */
  summary?: string
  /** Blocks the tool returned, for jumping back to the reader. */
  sources?: Source[]
  output?: string
  error?: string
}
/** Assistant output in the order the model produced it, across every step of the agent loop. */
export type Part =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string; ms?: number }
  | ToolPart
export type AssistantMeta = {
  provider: 'deepseek' | 'tokenhub' | 'pi'
  model: string
  steps: number
  ms: number
  firstTextMs?: number
  usage?: { input: number; output: number; cached?: number }
  /** Tokens in the last request: reported by the provider, else estimated before sending. */
  contextTokens?: number
  /** Why the loop ended without a natural answer. */
  stopped?: 'user' | 'limit' | 'error'
  /** The model could not call tools, so papers were sent inline only. */
  noTools?: boolean
}

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  /** Final answer text (assistant) or the question (user). Kept alongside `parts` for copy, export and old chats. */
  content: string
  created: number
  refs?: Reference[]
  sources?: Source[]
  /** Legacy structured workflows (v0.2.7 and earlier). */
  workflow?: Workflow
  options?: TurnOptions
  modelLabel?: string
  researchRun?: ResearchRun
  parts?: Part[]
  meta?: AssistantMeta
  /** Short live status such as "等待模型…". */
  activity?: string
  /** Legacy single reasoning string. */
  reasoning?: string
  error?: string
  /** True while the assistant reply is still streaming. */
  pending?: boolean
}
/**
 * `paperIds` are the papers the agent reads in this chat. `paperSlots` lists every paper the chat has ever
 * read, in order, so the model's aliases (P1 = paperSlots[0]) stay stable when papers are removed.
 */
export type ChatSummary = { id: string; botId: typeof researchPartner.id; title: string; updated: number; articleId?: string; projectId?: string; paperIds?: string[]; paperSlots?: string[]
  /** Messages before this index are not sent to the model: a paper was removed, so earlier answers and tool output about it are stale. */
  forgetBefore?: number }
export type ChatInput = { articleId?: string; projectId?: string; paperIds?: string[]; refs?: Reference[]; seed?: Pick<ChatMessage, 'role' | 'content'>[] }
export type Chat = ChatSummary & { messages: ChatMessage[] }

/** What the agent loop reports while it works. */
export type AgentEvent =
  | { type: 'text' | 'reasoning'; delta: string }
  | { type: 'tool'; part: ToolPart }
  | { type: 'status'; label: string }
export type ChatEvent =
  | (AgentEvent & { chatId: string; messageId: string })
  | { chatId: string; messageId: string; type: 'done'; message: ChatMessage; user?: ChatMessage }

/** Applies a streaming event to an assistant message. Shared by the main process and the renderer. */
export function applyEvent(message: ChatMessage, event: AgentEvent | Extract<ChatEvent, { type: 'done' }>): ChatMessage {
  if (event.type === 'done') return event.message
  if (event.type === 'status') return { ...message, activity: event.label }
  const parts = [...(message.parts ?? [])]
  if (event.type === 'tool') {
    const index = parts.findIndex((part) => part.type === 'tool' && part.id === event.part.id)
    if (index >= 0) parts[index] = event.part
    else parts.push(event.part)
    return { ...message, parts, activity: undefined }
  }
  const last = parts.at(-1)
  if (last && last.type === event.type) parts[parts.length - 1] = { ...last, text: last.text + event.delta }
  else parts.push({ type: event.type, text: event.delta })
  return { ...message, parts, activity: undefined, ...(event.type === 'text' ? { content: message.content + event.delta } : {}) }
}

export const paperAlias = (chat: Pick<ChatSummary, 'paperSlots'>, articleId: string) => {
  const index = chat.paperSlots?.indexOf(articleId) ?? -1
  return index < 0 ? undefined : `P${index + 1}`
}
export const aliasPaper = (chat: Pick<ChatSummary, 'paperSlots'>, alias: string) => {
  const match = /^P(\d{1,2})$/.exec(alias)
  return match ? chat.paperSlots?.[Number(match[1]) - 1] : undefined
}
/** Citation anchors the model writes, e.g. [P1:b-3f2a]. */
export const anchorRegex = /\[(P\d{1,2}:b-[a-z0-9]{1,8}(?:-\d{1,5})?(?:\s*[,，;；]\s*P\d{1,2}:b-[a-z0-9]{1,8}(?:-\d{1,5})?)*)\]/g

/** Parts for display, converting chats saved before v0.2.8. */
export function messageParts(message: ChatMessage): Part[] {
  if (message.parts) return message.parts
  return [...(message.reasoning ? [{ type: 'reasoning' as const, text: message.reasoning }] : []), ...(message.content ? [{ type: 'text' as const, text: message.content }] : [])]
}

export const maxRefs = 12

export function validReference(ref: unknown): ref is Reference {
  if (!ref || typeof ref !== 'object') return false
  const r = ref as Record<string, unknown>
  const id = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
  const block = (v: unknown) => typeof v === 'string' && /^b-[a-z0-9]{1,8}(?:-\d{1,5})?$/.test(v)
  if (!id(r.articleId)) return false
  if (r.kind === 'article') return true
  if (r.kind === 'block') return block(r.blockId)
  if (r.kind === 'quote') return block(r.blockId) && typeof r.text === 'string' && r.text.trim().length > 0 && r.text.length <= 8000
  if (r.kind === 'note') return typeof r.noteId === 'string' && /^[0-9a-f-]{36}$/.test(r.noteId)
  return false
}

export const sameRef = (a: Reference, b: Reference) => JSON.stringify(a) === JSON.stringify(b)
