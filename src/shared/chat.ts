import type { Workflow } from './workflows'
import type { TurnOptions } from './paper-agent'
import type { ReadingReceipt } from './paper-reading'
import type { researchPartner, ResearchRun } from './research-partner'

/** What a chat message can cite. Resolved to text in the main process when the message is sent. */
export type Reference =
  | { kind: 'article'; articleId: string }
  | { kind: 'block'; articleId: string; blockId: string }
  | { kind: 'quote'; articleId: string; blockId: string; text: string }
  | { kind: 'note'; articleId: string; noteId: string }

/** A reference as resolved at send time: label shown in the UI, `[S1]` id used in citations. */
export type Source = { id: string; ref: Reference; label: string; truncated?: boolean; location?: string; page?: number }

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
  created: number
  refs?: Reference[]
  sources?: Source[]
  workflow?: Workflow
  options?: TurnOptions
  modelLabel?: string
  researchRun?: ResearchRun
  reading?: ReadingReceipt
  researchSteps?: string[]
  activity?: string
  reasoning?: string
  error?: string
  /** True while the assistant reply is still streaming. */
  pending?: boolean
}
export type ChatSummary = { id: string; botId: typeof researchPartner.id; title: string; updated: number; articleId?: string; projectId?: string }
export type ChatInput = { articleId?: string; projectId?: string; refs?: Reference[]; seed?: Pick<ChatMessage, 'role' | 'content'>[] }
export type Chat = ChatSummary & { messages: ChatMessage[] }

export type ChatEvent =
  | { chatId: string; messageId: string; type: 'delta'; content?: string; reasoning?: string }
  | { chatId: string; messageId: string; type: 'progress'; label: string }
  | { chatId: string; messageId: string; type: 'done'; message: ChatMessage; user?: ChatMessage }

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
