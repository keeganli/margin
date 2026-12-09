import type { Settings, EngineId } from './settings'
import type { Anchor, EngineStatus, StudyNotes, StudyState, Thread, ThreadEvent } from './study'

export type ArticleStatus = 'queued' | 'uploading' | 'parsing' | 'downloading' | 'ready' | 'failed'
export type Article = {
  id: string; title: string; source: 'pdf' | 'url'; format?: 'pdf' | 'html'; url?: string; created: number
  status: ArticleStatus; detail?: string
  /** True while a re-parse runs on an article that is still readable. */
  reparsing?: boolean
  study?: StudyState
}
/** Highlight and text colours are stored as names so each theme can render its own shade. */
export const markColors = ['yellow', 'green', 'blue', 'pink', 'purple', 'red'] as const
export type MarkColor = typeof markColors[number]
export type MarkKind = 'bold' | 'underline' | 'highlight' | 'color'
export type Mark = { id: string; block: string; start: number; end: number; kind: MarkKind; color?: MarkColor; text?: string }
/** 0.3.x paragraph note; read once and converted into a thread. */
export type NoteEvidence = { section?: string; page?: number; excerpt: string; recorded?: boolean }
export type ArticleNote = { id: string; block: string; body: string; answer?: string; evidence?: NoteEvidence; uncertain?: boolean; saveKey?: string }
export type OriginalSource = { kind: 'local'; length: number } | { kind: 'url' } | { kind: 'missing' }
/** One item of MinerU's `content_list.json` (V1); kept loosely typed because fields vary by backend. */
export type ContentItem = Record<string, unknown> & { type: string }
export type ArticleContent = { markdown: string; assets: Record<string, string>; contentList?: ContentItem[]; marks: Mark[] }
export type Secrets = { mineru: boolean; deepseek: boolean; tokenhub: boolean }
/** Block id → translated markdown (formulas restored). */
export type Translations = Record<string, string>
/** What the library home shows for a readable article. */
export type ArticleCard = { id: string; authors?: string; image?: string; threads: number; lastQuestion?: { text: string; answered: boolean } }

export interface MarginAPI {
  list(): Promise<Article[]>
  cards(): Promise<ArticleCard[]>
  importPdf(): Promise<Article | null>
  importPath(path: string): Promise<Article | null>
  importUrl(url: string, format: 'pdf' | 'html'): Promise<Article>
  retry(id: string): Promise<void>
  reparse(id: string): Promise<void>
  rename(id: string, title: string): Promise<void>
  remove(id: string): Promise<void>
  read(id: string): Promise<ArticleContent>
  originalSource(id: string): Promise<OriginalSource>
  originalPdfRange(id: string, begin: number, end: number): Promise<Uint8Array>
  copyOriginalUrl(id: string): Promise<void>
  mark(id: string, mark: Omit<Mark, 'id'>): Promise<Mark[]>
  unmark(id: string, block: string, start: number, end: number): Promise<Mark[]>
  exportMarkdown(id: string): Promise<boolean>
  exportAllNotes(): Promise<boolean>
  translation(id: string): Promise<Translations>
  studyNotes(id: string): Promise<StudyNotes | null>
  startStudy(id: string): Promise<void>
  pauseStudy(id: string): Promise<void>
  restartStudy(id: string): Promise<boolean>
  threads(id: string): Promise<Thread[]>
  createThread(id: string, anchor: Anchor | null, text: string, ask: boolean): Promise<Thread>
  reply(id: string, threadId: string, text: string, ask: boolean, effort?: string): Promise<Thread>
  askThread(id: string, threadId: string, effort?: string): Promise<Thread>
  editThread(id: string, threadId: string, text: string): Promise<Thread>
  deleteThread(id: string, threadId: string): Promise<boolean>
  regenerate(id: string, threadId: string, effort?: string): Promise<Thread>
  stopThread(id: string, threadId: string): Promise<void>
  onThreadEvent(listener: (event: ThreadEvent) => void): () => void
  engines(refresh?: boolean): Promise<EngineStatus[]>
  chooseExecutable(engine: Extract<EngineId, 'codex' | 'pi'>, reset?: boolean): Promise<string | null>
  testEngine(engine: EngineId): Promise<string>
  tokenHubModels(): Promise<string[]>
  version(): Promise<string>
  settings(): Promise<Settings>
  saveSettings(settings: Settings): Promise<Settings>
  secrets(): Promise<Secrets>
  setSecret(service: keyof Secrets, value: string): Promise<void>
  testMineru(): Promise<string>
  dataPath(): Promise<string>
  revealData(): Promise<void>
  clearCache(): Promise<void>
  /** Writes a blank config template. Resolves false if the user cancels. */
  exportConfig(): Promise<boolean>
  /** Reads a config file the user picks. Resolves null if cancelled. */
  importConfig(): Promise<{ file: string; applied: string[]; warnings: string[] } | null>
  /** Local path of a file dropped onto the window. */
  pathForFile(file: File): string
}
