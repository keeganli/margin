import type { Chat, ChatEvent, ChatInput, ChatSummary, Reference, Source } from './chat'
import type { Settings } from './settings'
import type { PartnerPreferences, Project, ProjectInput } from './projects'
import type { TurnOptions } from './paper-agent'

/** Background translation progress, stored with the article entry. */
export type TranslationState = { status: 'running' | 'done' | 'failed' | 'stopped'; done: number; total: number; detail?: string; target: string }
export type ArticleStatus = 'queued' | 'uploading' | 'parsing' | 'downloading' | 'ready' | 'failed'
export type Article = {
  id: string; title: string; source: 'pdf' | 'url'; format?: 'pdf' | 'html'; url?: string; created: number
  status: ArticleStatus; detail?: string
  /** True while a re-parse runs on an article that is still readable. */
  reparsing?: boolean
  translation?: TranslationState
}
/** Highlight and text colours are stored as names so each theme can render its own shade. */
export const markColors = ['yellow', 'green', 'blue', 'pink', 'purple', 'red'] as const
export type MarkColor = typeof markColors[number]
export type MarkKind = 'bold' | 'underline' | 'highlight' | 'color'
export type Mark = { id: string; block: string; start: number; end: number; kind: MarkKind; color?: MarkColor; text?: string }
export type NoteEvidence = { section?: string; page?: number; excerpt: string; recorded?: boolean }
export type ArticleNote = { id: string; block: string; body: string; answer?: string; evidence?: NoteEvidence; uncertain?: boolean; saveKey?: string }
export type OriginalSource = { kind: 'local'; length: number } | { kind: 'url' } | { kind: 'missing' }
/** One item of MinerU's `content_list.json` (V1); kept loosely typed because fields vary by backend. */
export type ContentItem = Record<string, unknown> & { type: string }
export type ArticleContent = {
  markdown: string; assets: Record<string, string>; contentList?: ContentItem[]
  notes: ArticleNote[]; marks: Mark[]
}
export type Secrets = { mineru: boolean; deepseek: boolean; tokenhub: boolean; translate: boolean }
/** Block id → translated markdown (formulas restored). */
export type Translations = Record<string, string>

export interface MarginAPI {
  projects(): Promise<Project[]>
  saveProject(input: ProjectInput, id?: string): Promise<Project>
  partner(): Promise<PartnerPreferences>
  savePartner(input: PartnerPreferences): Promise<PartnerPreferences>
  rememberProject(threadId: string, text: string): Promise<Project>
  deleteProject(id: string): Promise<void>

  list(): Promise<Article[]>
  importPdf(): Promise<Article | null>
  importUrl(url: string, format: 'pdf' | 'html'): Promise<Article>
  retry(id: string): Promise<void>
  reparse(id: string): Promise<void>
  rename(id: string, title: string): Promise<void>
  remove(id: string): Promise<void>
  read(id: string): Promise<ArticleContent>
  sourceBlock(source: Source): Promise<string | undefined>
  originalSource(id: string): Promise<OriginalSource>
  originalPdfRange(id: string, begin: number, end: number): Promise<Uint8Array>
  copyOriginalUrl(id: string): Promise<void>
  saveAgentAnswer(source: Source, answer: string): Promise<ArticleNote>
  saveNote(id: string, block: string, body: string, noteId?: string): Promise<ArticleNote>
  deleteNote(id: string, noteId: string): Promise<void>
  explain(id: string, noteId: string): Promise<ArticleNote>
  mark(id: string, mark: Omit<Mark, 'id'>): Promise<Mark[]>
  unmark(id: string, block: string, start: number, end: number): Promise<Mark[]>
  exportMarkdown(id: string): Promise<boolean>
  exportAllNotes(): Promise<boolean>
  translation(id: string): Promise<Translations>
  translate(id: string, restart?: boolean): Promise<void>
  cancelTranslation(id: string): Promise<void>

  version(): Promise<string>
  settings(): Promise<Settings>
  saveSettings(settings: Settings): Promise<Settings>
  secrets(): Promise<Secrets>
  setSecret(service: keyof Secrets, value: string): Promise<void>
  tokenHubModels(): Promise<string[]>
  testModel(provider?: Settings['model']['backend'], value?: string): Promise<string>
  piAgentPath(): Promise<string>
  choosePiExecutable(reset?: boolean): Promise<string | null>
  testMineru(): Promise<string>
  testTranslation(): Promise<string>
  dataPath(): Promise<string>
  revealData(): Promise<void>
  clearCache(): Promise<void>
  /** Writes a blank config template. Resolves false if the user cancels. */
  exportConfig(): Promise<boolean>
  /** Reads a config file the user picks. Resolves null if cancelled. */
  importConfig(): Promise<{ file: string; applied: string[]; warnings: string[] } | null>

  chats(): Promise<ChatSummary[]>
  chat(id: string): Promise<Chat>
  createChat(input?: ChatInput): Promise<Chat>
  renameChat(id: string, title: string): Promise<void>
  deleteChat(id: string): Promise<void>
  send(id: string, content: string, refs: Reference[], options?: TurnOptions): Promise<Chat>
  setChatPapers(id: string, paperIds: string[]): Promise<Chat>
  regenerate(id: string): Promise<Chat>
  stop(id: string): Promise<void>
  onChatEvent(listener: (event: ChatEvent) => void): () => void
}
