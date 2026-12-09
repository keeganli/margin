import type { EngineId } from './settings'

export type Usage = { input: number; output: number; cached?: number }
export const addUsage = (a: Usage | undefined, b: Usage | undefined): Usage | undefined => {
  if (!a) return b
  if (!b) return a
  const cached = (a.cached ?? 0) + (b.cached ?? 0)
  return { input: a.input + b.input, output: a.output + b.output, ...(cached ? { cached } : {}) }
}

/**
 * AI study of one article: a read-through, then section-by-section translation, all in one session the
 * annotation threads later fork from. `done` / `total` count translation segments.
 */
export type StudyStatus = 'idle' | 'queued' | 'reading' | 'translating' | 'done' | 'paused' | 'failed' | 'stale'
export type StudyState = {
  status: StudyStatus
  done: number
  total: number
  /** Title of the segment being worked on. */
  current?: string
  detail?: string
  engine?: EngineId
  model?: string
  effort?: string
  startedAt?: number
  finishedAt?: number
  usage?: Usage
  /** Blocks whose translation never passed validation; they show the original only. */
  issues?: number
}
/** Readable once a study has finished, also while it is topping up missing blocks afterwards. */
export const studyReady = (study?: StudyState) => study?.status === 'done' || (Boolean(study?.finishedAt) && study?.status !== 'stale')
export const studyActive = (study?: StudyState) => study?.status === 'queued' || study?.status === 'reading' || study?.status === 'translating'

/** What the read-through produces. Section guides are shown under headings. */
export type StudyNotes = {
  thread: string
  sections: { id: string; guide: string }[]
  glossary: { term: string; translation: string; note?: string }[]
  symbols: { symbol: string; meaning: string; block?: string }[]
}

/** `images`: the model accepts image input, so the study can show it the paper's figures. */
export type EngineModel = { id: string; label: string; efforts: string[]; isDefault?: boolean; images?: boolean }
export type EngineStatus = {
  id: EngineId
  available: boolean
  /** One line for the settings card: version and login, or why it cannot be used. */
  detail: string
  version?: string
  path?: string
  models: EngineModel[]
}

/** Where a thread is attached. `null` anchor means the whole article. Offsets follow the mark rules. */
export type Anchor = { block: string; start?: number; end?: number; quote?: string }
export type ThreadMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  reasoning?: string
  at: number
  state?: 'streaming' | 'done' | 'error' | 'stopped'
  error?: string
  meta?: { engine: EngineId; model: string; effort: string; ms: number; usage?: Usage; legacy?: boolean }
}
export type Thread = {
  id: string
  anchor: Anchor | null
  created: number
  updated: number
  messages: ThreadMessage[]
  /** The re-parse could not certify where this thread belongs. */
  uncertain?: boolean
}
export type ThreadEvent =
  | { type: 'delta'; articleId: string; threadId: string; messageId: string; text?: string; reasoning?: string }
  | { type: 'done'; articleId: string; thread: Thread }

/** Block anchors as the model writes them in answers, e.g. `[b-3f2a]` or `[b-3f2a, b-9c01]`. */
export const anchorPattern = /\[(b-[a-z0-9]{1,8}(?:-\d{1,5})?(?:\s*[,，;；]\s*b-[a-z0-9]{1,8}(?:-\d{1,5})?)*)\]/g
export const threadAsked = (thread: Thread) => thread.messages.some((message) => message.role === 'assistant')
