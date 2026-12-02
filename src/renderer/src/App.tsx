import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Download, FileText, Languages, Pause, Play, Library, Link, ListTree, Maximize2, MessageSquareText, MessagesSquare, NotebookPen, PanelRight, Pencil, Plus, RefreshCw, Search, Settings as SettingsIcon, Trash2, Upload, X, PanelLeft } from 'lucide-react'
import 'katex/dist/katex.min.css'
import type { Article, ArticleContent, ArticleNote, Secrets, Translations } from '../../shared/articles'
import { buildBlocks, pdfPage } from '../../shared/blocks'
import { translationPercent } from '../../shared/translate'
import type { ReadingPosition } from '../../shared/reading-position'
import { rememberStop, returnStop, type ReadingStop } from '../../shared/reading-history'
import { applyEvent, type Chat, type ChatEvent, type ChatMessage, type ChatSummary, type Reference, type Source } from '../../shared/chat'
import type { Project, ProjectInput } from '../../shared/projects'
import { answerMarkdown, templates } from '../../shared/workflows'
import type { TurnOptions } from '../../shared/paper-agent'
import { closeTab, emptyBucket, focusTab, libraryWorkspace, moveTab, normalizeLayout, openTab, pruneLayout, tabKey, type WorkspaceLayout, type WorkspaceTab } from '../../shared/workspaces'
import { chatModelIds, type Settings as Prefs, type SidebarTab, type TokenHubCatalog, type TranslationView } from '../../shared/settings'
import { api, errorText } from './api'
import { plainAnswer } from './render'
import { ChatView, type ArticleIndex, type Draft } from './chat/ChatView'
import { Palette, type Command } from './Palette'
import { QuickBar } from './QuickBar'
import { ProjectEditor, ProjectHome } from './Projects'
import { Reader, type ReaderHandle } from './Reader'
import { SettingsPage } from './Settings'
import { displayCombo, matchShortcut } from './shortcuts'
import { applyAppearance } from './theme'
import { WorkspaceSidebar, WorkspaceTabs } from './WorkspaceChrome'

type View = { type: 'home' } | { type: 'project'; id: string } | { type: 'article'; id: string } | { type: 'chat'; id: string } | { type: 'settings' }
type Rename = { kind: 'article' | 'chat'; id: string; value: string }
const statusText: Record<Article['status'], string> = { queued: '排队中', uploading: '上传中', parsing: '解析中', downloading: '下载结果', ready: '', failed: '失败' }
const emptyDraft: Draft = { text: '', refs: [] }
const views: [TranslationView, string][] = [['original', '原文'], ['bilingual', '双语'], ['parallel', '对照'], ['translation', '译文']]
const clip = (text: string, n: number) => text.length > n ? `${text.slice(0, n)}…` : text
const layoutKey = 'margin.workspace.v1'
const PdfPreview = lazy(() => import('./PdfPreview'))
const scrollKey = 'margin.reader-scroll.v1'
function localValue(key: string): unknown { try { return JSON.parse(localStorage.getItem(key) ?? 'null') } catch { return null } }
function saveLocal(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* reading remains available without local storage */ } }
function catalog(projects: Project[], articles: Article[], chats: ChatSummary[]) {
  const projectsById = new Set(projects.map((project) => project.id))
  const known = new Set(articles.map((article) => article.id))
  const library = new Set(articles.map((article) => `article:${article.id}`))
  const result = new Map([[libraryWorkspace, library], ...projects.map((project): [string, Set<string>] => [project.id, new Set(project.articleIds.filter((id) => known.has(id)).map((id) => `article:${id}`))])])
  for (const chat of chats) result.get(chat.projectId && projectsById.has(chat.projectId) ? chat.projectId : libraryWorkspace)?.add(`chat:${chat.id}`)
  return result
}

export function App() {
  const [settings, setSettings] = useState<Prefs | null>(null)
  const [secrets, setSecrets] = useState<Secrets>({ mineru: false, deepseek: false, tokenhub: false, translate: false })
  const [tokenHubCatalog, setTokenHubCatalog] = useState<TokenHubCatalog>({ models: [], loading: false })
  const [tokenHubRefresh, setTokenHubRefresh] = useState(0)
  const refreshTokenHub = useCallback(() => setTokenHubRefresh((value) => value + 1), [])
  useEffect(() => {
    if (!secrets.tokenhub) { setTokenHubCatalog({ models: [], loading: false }); return }
    let active = true
    setTokenHubCatalog({ models: [], loading: true })
    void api.tokenHubModels().then((models) => {
      if (active) setTokenHubCatalog({ models, loading: false })
    }, (error: unknown) => {
      if (active) setTokenHubCatalog({ models: [], loading: false, error: errorText(error) })
    })
    return () => { active = false }
  }, [secrets.tokenhub, tokenHubRefresh])
  const [articles, setArticles] = useState<Article[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [layout, setLayout] = useState<WorkspaceLayout>(() => normalizeLayout(localValue(layoutKey)))
  const [catalogReady, setCatalogReady] = useState(false)
  const workspace = layout.active
  const projectId = workspace === libraryWorkspace ? null : workspace
  const bucket = layout.buckets[workspace] ?? emptyBucket
  const selectedTab = bucket.tabs.find((row) => tabKey(row) === bucket.active)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<'appearance' | 'model' | 'manual'>('appearance')
  const [projectEditor, setProjectEditor] = useState<{ project?: Project } | null>(null)
  const [chatList, setChatList] = useState<ChatSummary[]>([])
  const [chats, setChats] = useState<Record<string, Chat>>({})
  const view = useMemo<View>(() => settingsOpen ? { type: 'settings' } : selectedTab ? { type: selectedTab.kind, id: selectedTab.id } : projectId ? { type: 'project', id: projectId } : { type: 'home' }, [settingsOpen, selectedTab, projectId])
  const articleId = catalogReady && view.type === 'article' ? view.id : null
  const [loaded, setLoaded] = useState<{ id: string; content: ArticleContent } | null>(null)
  const content = loaded && loaded.id === articleId ? loaded.content : null
  const updateLoaded = useCallback((id: string, update: (value: ArticleContent) => ArticleContent) => setLoaded((previous) => {
    return previous?.id === id ? { id, content: update(previous.content) } : previous
  }), [])
  const [translations, setTranslations] = useState<Translations>({})
  const [dock, setDock] = useState<{ open: boolean; chatId: string | null }>({ open: false, chatId: null })
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [tab, setTab] = useState<SidebarTab>('library')
  const [sidebar, setSidebar] = useState(true)
  const [configRevision, setConfigRevision] = useState(0)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [evidencePdf, setEvidencePdf] = useState<{ id: string; page: number; length: number } | null>(null)
  const [toast, setToast] = useState('')
  const [urlForm, setUrlForm] = useState<{ url: string; format: 'pdf' | 'html' } | null>(null)
  const [palette, setPalette] = useState(false)
  const [rename, setRename] = useState<Rename | null>(null)
  const [scrollTarget, setScrollTarget] = useState<({ id: string; block?: string; from?: ReadingStop } | { id: string; back: ReadingStop } ) | null>(null)
  const [history, setHistory] = useState<ReadingStop[]>([])
  const sourceRequest = useRef(0)
  const [prefersDark, setPrefersDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  const reader = useRef<ReaderHandle>(null)
  const panelScroll = useRef<Record<string, ReadingPosition> | null>(null)
  if (panelScroll.current === null) { const value = localValue(scrollKey); panelScroll.current = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, ReadingPosition> : {} }
  const scrollTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const saveScroll = useCallback((key: string, position: ReadingPosition) => {
    panelScroll.current![key] = position
    clearTimeout(scrollTimer.current)
    scrollTimer.current = setTimeout(() => saveLocal(scrollKey, panelScroll.current), 220)
  }, [])
  const currentArticle = useRef<string | null>(null)
  const indexCache = useRef(new Map<string, ArticleIndex | null>())
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const fail = useCallback((e: unknown) => setError(errorText(e)), [])
  const run = useCallback((task: () => Promise<unknown>) => { setError(''); task().catch(fail) }, [fail])
  const notify = useCallback((text: string) => { setToast(text); setTimeout(() => setToast((t) => t === text ? '' : t), 2600) }, [])
  const refresh = useCallback(() => api.list().then(setArticles).catch(fail), [fail])
  const refreshChats = useCallback(() => api.chats().then(setChatList).catch(fail), [fail])

  useEffect(() => {
    void api.settings().then(setSettings).catch(fail)
    void api.secrets().then(setSecrets).catch(fail)
    void Promise.all([api.projects(), api.list(), api.chats()]).then(([p, a, c]) => {
      setProjects(p); setArticles(a); setChatList(c); setLayout((before) => pruneLayout(before, catalog(p, a, c))); setCatalogReady(true)
    }).catch((error) => { fail(error); setCatalogReady(true) })
  }, [fail])
  useEffect(() => { if (catalogReady) saveLocal(layoutKey, layout) }, [layout, catalogReady])
  useEffect(() => {
    const flush = () => { clearTimeout(scrollTimer.current); saveLocal(scrollKey, panelScroll.current) }
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  }, [])
  // Appearance follows settings and, for the "system" theme, the OS dark-mode switch.
  useEffect(() => {
    if (!settings) return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => { applyAppearance(settings, media.matches); setPrefersDark(media.matches) }
    apply(); media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [settings])
  const working = articles.some((a) => (a.status !== 'ready' && a.status !== 'failed') || a.reparsing || a.translation?.status === 'running')
  useEffect(() => {
    if (!working) return
    const timer = setInterval(() => void refresh(), 3000)
    return () => clearInterval(timer)
  }, [working, refresh])

  // Streaming replies arrive as events; patch the cached chat in place.
  useEffect(() => api.onChatEvent((event: ChatEvent) => {
    setChats((all) => {
      const chat = all[event.chatId]
      if (!chat) return all
      const messages = chat.messages.map((m) => {
        if (event.type === 'done' && event.user?.id === m.id) return event.user
        return m.id === event.messageId ? applyEvent(m, event) : m
      })
      if (event.type === 'done') {
        if (event.user && !messages.some((m) => m.id === event.user?.id)) messages.push(event.user)
        if (!messages.some((m) => m.id === event.messageId)) messages.push(event.message)
      }
      return { ...all, [event.chatId]: { ...chat, messages } }
    })
    if (event.type === 'done') void refreshChats()
  }), [refreshChats])

  const active = articles.find((a) => a.id === articleId) ?? null
  const project = projects.find((row) => row.id === projectId)
  const scopedChats = chatList.filter((chat) => projectId ? chat.projectId === projectId : !projects.some((row) => row.id === chat.projectId))
  const projectArticles = (project?.articleIds ?? []).flatMap((id) => articles.filter((article) => article.id === id))
  // Pull new translations for the open article as background progress advances.
  const translated = active?.translation?.done
  useEffect(() => {
    if (!articleId || active?.status !== 'ready') { setTranslations({}); return }
    let current = true
    api.translation(articleId).then((value) => { if (current) setTranslations(value) }).catch(() => {})
    return () => { current = false }
  }, [articleId, active?.status, translated, active?.translation?.status, active?.translation?.target, content?.markdown])
  const blocks = useMemo(() => content ? buildBlocks(content) : [], [content?.markdown, content?.contentList]) // eslint-disable-line react-hooks/exhaustive-deps
  const blockMap = useMemo(() => new Map(blocks.map((b) => [b.id, b])), [blocks])
  useEffect(() => { if (articleId && content) indexCache.current.set(articleId, { blocks, notes: content.notes }) }, [articleId, content, blocks])

  const openWorkspaceTab = useCallback((item: WorkspaceTab, scope = workspace) => {
    setSettingsOpen(false)
    setLayout((before) => openTab(before, scope, item))
  }, [workspace])
  const articleScope = useCallback((id: string) => project && !project.articleIds.includes(id) ? libraryWorkspace : workspace, [project, workspace])
  const openArticle = useCallback((id: string) => {
    const scope = articleScope(id)
    sourceRequest.current++
    if (scope !== workspace) setDock({ open: false, chatId: null })
    setScrollTarget(null)
    openWorkspaceTab({ kind: 'article', id }, scope)
  }, [workspace, articleScope, openWorkspaceTab])
  const startStop = useCallback((): ReadingStop | undefined => {
    const anchor = reader.current?.position()
    return articleId && anchor ? { workspace, articleId, anchor } : undefined
  }, [articleId, workspace])
  const jumpBlock = (block: string) => {
    sourceRequest.current++
    setError('')
    if (articleId) setScrollTarget({ id: articleId, block, from: startStop() })
  }
  const returnToReading = () => {
    sourceRequest.current++
    const { stop, remaining } = returnStop(history, (row) => articles.some((a) => a.id === row.articleId && a.status === 'ready'))
    setHistory(remaining)
    if (!stop) { setError('刚才阅读的文章已不可用。'); return }
    const scope = projects.some((p) => p.id === stop.workspace && p.articleIds.includes(stop.articleId)) ? stop.workspace : libraryWorkspace
    if (scope !== workspace) setDock({ open: false, chatId: null })
    setError('')
    setScrollTarget({ id: stop.articleId, back: stop })
    openWorkspaceTab({ kind: 'article', id: stop.articleId }, scope)
  }
  useLayoutEffect(() => { sourceRequest.current++ }, [view.type, articleId, view.type === 'chat' ? view.id : null, workspace])
  const showWorkspace = useCallback((id: string) => {
    setSettingsOpen(false); setScrollTarget(null); setTab('library'); setQuery('')
    setLayout((before) => ({ ...before, active: id }))
    if (id !== workspace) setDock({ open: false, chatId: null })
  }, [workspace])
  const focusWorkspaceTab = (key: string | null) => { setSettingsOpen(false); setScrollTarget(null); setLayout((before) => focusTab(before, workspace, key)) }
  const closeWorkspaceTab = (key: string) => {
    if (bucket.active === key) setScrollTarget(null)
    setLayout((before) => closeTab(before, workspace, key))
  }
  const defaultTab = settings?.reading.defaultTab ?? 'toc'
  useEffect(() => {
    currentArticle.current = articleId
    if (!articleId) return
    let current = true
    setTab(defaultTab); setTranslations({})
    api.read(articleId).then((data) => { if (current) setLoaded({ id: articleId, content: data }) }).catch((error) => { if (current) fail(error) })
    return () => { current = false }
  }, [articleId, workspace, defaultTab, fail])
  const saveProject = async (input: ProjectInput, id?: string) => {
    const saved = await api.saveProject(input, id)
    const next = await api.projects(); setProjects(next); setProjectEditor(null)
    setLayout((before) => pruneLayout(before, catalog(next, articles, chatList)))
    showWorkspace(saved.id)
  }
  const deleteProject = (id: string) => run(async () => {
    await api.deleteProject(id)
    const next = await api.projects(); setProjects(next)
    setLayout((before) => pruneLayout(before, catalog(next, articles, chatList)))
  })
  useLayoutEffect(() => {
    if (!scrollTarget || !content || scrollTarget.id !== articleId || !reader.current) return
    if ('back' in scrollTarget) {
      reader.current.restore(scrollTarget.back.anchor)
    } else if (scrollTarget.block && !reader.current.scrollTo(scrollTarget.block)) {
      setError('来源段落已失效，未跳转到其他段落。')
    } else {
      setHistory((previous) => rememberStop(previous, scrollTarget.from))
    }
    setScrollTarget(null)
  }, [scrollTarget, content, articleId])
  // Re-parse finished: reload the open article so the new layout and re-anchored notes show.
  const reparsing = active?.reparsing
  const previous = useRef({ id: articleId, reparsing })
  useEffect(() => {
    if (previous.current.id === articleId && previous.current.reparsing && !reparsing && articleId && active?.status === 'ready') {
      indexCache.current.delete(articleId)
      api.read(articleId).then((data) => { if (currentArticle.current === articleId) setLoaded({ id: articleId, content: data }) }).catch(fail)
    }
    previous.current = { id: articleId, reparsing }
  }, [reparsing, articleId, active?.status, fail])

  const loadChat = useCallback(async (id: string) => {
    const chat = await api.chat(id)
    setChats((all) => ({ ...all, [id]: chat }))
    return chat
  }, [])
  const openChat = useCallback((id: string) => openWorkspaceTab({ kind: 'chat', id }), [openWorkspaceTab])
  const activeChatId = catalogReady && view.type === 'chat' ? view.id : null
  const activeChatCached = Boolean(activeChatId && chats[activeChatId])
  useEffect(() => { if (activeChatId && !activeChatCached) void loadChat(activeChatId).catch(fail) }, [activeChatId, activeChatCached, loadChat, fail])
  const newChat = useCallback(async (input?: Parameters<typeof api.createChat>[0]) => {
    const chat = await api.createChat({ projectId: projectId ?? undefined, ...input })
    setChats((all) => ({ ...all, [chat.id]: chat }))
    const { messages: _messages, ...summary } = chat
    setChatList((rows) => [summary, ...rows.filter((row) => row.id !== chat.id)])
    return chat
  }, [projectId])
  /** Reuse only the docked conversation in this workspace, or the latest about this article. */
  const ensureDock = useCallback(async () => {
    if (dock.chatId && chats[dock.chatId] && scopedChats.some((c) => c.id === dock.chatId)) { setDock({ open: true, chatId: dock.chatId }); return dock.chatId }
    const existing = scopedChats.find((c) => c.articleId === articleId)
    const chat = existing ? await loadChat(existing.id) : await newChat({ articleId: articleId ?? undefined })
    setDock({ open: true, chatId: chat.id })
    return chat.id
  }, [dock.chatId, chats, scopedChats, articleId, loadChat, newChat])
  const toggleDock = useCallback(() => {
    if (dock.open) setDock({ ...dock, open: false })
    else run(ensureDock)
  }, [dock, run, ensureDock])

  const setDraft = useCallback((chatId: string, draft: Draft) => setDrafts((all) => ({ ...all, [chatId]: draft })), [])
  const addRef = useCallback((chatId: string, ref: Reference) => setDrafts((all) => {
    const draft = all[chatId] ?? emptyDraft
    if (draft.refs.some((r) => JSON.stringify(r) === JSON.stringify(ref))) return all
    return { ...all, [chatId]: { ...draft, refs: [...draft.refs, ref] } }
  }), [])
  const setChatPapers = useCallback(async (chatId: string, paperIds: string[]) => {
    const updated = await api.setChatPapers(chatId, paperIds)
    setChats((all) => ({ ...all, [chatId]: updated }))
    const { messages: _messages, ...summary } = updated
    setChatList((rows) => rows.map((row) => row.id === chatId ? summary : row))
  }, [])
  /** A chat reads one paper. Quoting into an empty chat sets its paper; quoting elsewhere only adds the quote. */
  const includePaper = useCallback(async (chatId: string, articleId: string) => {
    const chat = chats[chatId] ?? await api.chat(chatId)
    if (!(chat.paperIds ?? []).length) await setChatPapers(chatId, [articleId])
  }, [chats, setChatPapers])
  const onQuote = useCallback((ref: Reference, ask: boolean) => run(async () => {
    if (!ask) { const chatId = await ensureDock(); addRef(chatId, ref); await includePaper(chatId, ref.articleId); return }
    const chat = await newChat({ articleId: ref.articleId })
    setDraft(chat.id, { text: templates.find((row) => row.command === '讲透')!.text, refs: [ref] })
    setDock({ open: true, chatId: chat.id })
  }), [run, ensureDock, addRef, includePaper, newChat, setDraft])
  const onContinue = useCallback((note: ArticleNote) => run(async () => {
    if (!articleId || !note.answer) return
    const chat = await newChat({ articleId, refs: [{ kind: 'block', articleId, blockId: note.block }], seed: [
      { role: 'user', content: note.body.replace(/^@agent\b/i, '').trim() || '请解释这一段。' }, { role: 'assistant', content: note.answer }] })
    setDock({ open: true, chatId: chat.id })
  }), [run, articleId, newChat])

  // Events can arrive before the IPC reply; keep whatever already streamed in.
  const acceptReply = (chat: Chat) => setChats((all) => ({ ...all, [chat.id]: { ...chat, messages: chat.messages.map((message) => {
    const arrived = all[chat.id]?.messages.find((row) => row.id === message.id)
    return message.pending && arrived && (!arrived.pending || (arrived.parts?.length ?? 0) > (message.parts?.length ?? 0)) ? arrived : message
  }) } }))
  const send = (chatId: string, text: string, refs: Reference[], options?: TurnOptions) => run(async () => {
    const draft = drafts[chatId]
    setDraft(chatId, { ...emptyDraft, thinking: options?.thinking, modelId: draft?.modelId, tokenHubModel: draft?.tokenHubModel })
    try { acceptReply(await api.send(chatId, text, refs, options)) } catch (error) { setDraft(chatId, draft ?? { ...emptyDraft, text, refs }); throw error }
    void refreshChats()
  })
  const regenerate = (chatId: string) => run(async () => { acceptReply(await api.regenerate(chatId)) })
  const loadIndex = useCallback(async (id: string): Promise<ArticleIndex | null> => {
    if (indexCache.current.has(id)) return indexCache.current.get(id)!
    try {
      const data = await api.read(id)
      const value = { blocks: buildBlocks(data), notes: data.notes }
      indexCache.current.set(id, value)
      return value
    } catch { indexCache.current.set(id, null); return null }
  }, [])
  const describe = useCallback((ref: Reference) => {
    const title = articles.find((a) => a.id === ref.articleId)?.title ?? '文章'
    if (ref.kind === 'article') return `${clip(title, 24)} · 整篇`
    if (ref.kind === 'quote') return `“${clip(ref.text.replace(/\s+/g, ' '), 24)}”`
    const index = indexCache.current.get(ref.articleId)
    if (ref.kind === 'note') return `笔记：${clip(index?.notes.find((n) => n.id === ref.noteId)?.body ?? '', 20)}`
    return `${clip(title, 14)} · ${clip(index?.blocks.find((b) => b.id === ref.blockId)?.text ?? '段落', 22)}`
  }, [articles])
  const openSource = useCallback((source: Source, fromChat?: string) => run(async () => {
    const { articleId: id } = source.ref
    const request = ++sourceRequest.current
    const from = startStop()
    let block: string | undefined
    try { block = await api.sourceBlock(source) } catch (error) { if (request === sourceRequest.current) throw error; return }
    if (request !== sourceRequest.current) return
    const scope = articleScope(id)
    if (scope !== workspace) setDock({ open: false, chatId: null })
    else if (fromChat) setDock({ open: true, chatId: fromChat })
    // Whole-article sources can return too, but do not invent a paragraph target.
    if (block || from?.articleId !== id) setScrollTarget({ id, block, from })
    openWorkspaceTab({ kind: 'article', id }, scope)
  }), [run, startStop, articleScope, workspace, openWorkspaceTab])
  const openEvidencePdf = (source: Source) => run(async () => {
    const id = source.ref.articleId
    const block = await api.sourceBlock(source)
    indexCache.current.delete(id)
    const [indexed, original] = await Promise.all([loadIndex(id), api.originalSource(id)])
    const page = pdfPage(indexed?.blocks.find((row) => row.id === block))
    if (original.kind !== 'local' || page === undefined) throw new Error('此来源没有可核对的本地 PDF 页。')
    setEvidencePdf({ id, page, length: original.length })
  })
  const saveAnswer = useCallback((message: ChatMessage, chat: Chat) => run(async () => {
    const position = chat.messages.findIndex((m) => m.id === message.id)
    const history = chat.messages.slice(0, position)
    const asked = [...history].reverse().find((m) => m.role === 'user')?.sources ?? []
    const priorSources = new Map(history.flatMap((row) => row.role === 'user' ? row.sources ?? [] : []).map((row) => [row.id, row]))
    const output = plainAnswer(answerMarkdown(message.content, new Set(asked.map((row) => row.id))))
    const ids = new Set([...output.matchAll(/\[(S\d+)\]/g)].map((match) => match[1]))
    // Agent answers usually cite several blocks; the note goes under the first one cited.
    const cited = message.sources ?? []
    const candidates = cited.length ? [cited[0]] : ids.size ? [...ids].map((id) => priorSources.get(id)) : asked
    if (candidates.length > 1) throw new Error('回答涉及多个出处，不能存为单一段落的笔记。可以复制回答，或针对单一出处再提问。')
    const [source] = candidates
    if (!source || source.ref.kind === 'article') throw new Error('这轮回答没有可确认的段落出处。请先引用一个具体段落或摘录。')
    const note = await api.saveAgentAnswer(source, output.slice(0, 20000))
    indexCache.current.delete(source.ref.articleId)
    updateLoaded(source.ref.articleId, (c) => c.notes.some((row) => row.id === note.id) ? c : { ...c, notes: [...c.notes, note] })
    notify('已存为笔记')
  }), [run, notify, updateLoaded])

  const settingsRevision = useRef(0)
  const settingsWrites = useRef<Promise<void>>(Promise.resolve())
  const updateSettings = useCallback((next: Prefs) => {
    const revision = ++settingsRevision.current
    setSettings(next)
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      settingsWrites.current = settingsWrites.current.then(async () => {
        if (revision !== settingsRevision.current) return
        try {
          const saved = await api.saveSettings(next)
          if (revision === settingsRevision.current) setSettings(saved)
        } catch (error) {
          if (revision === settingsRevision.current) fail(error)
        }
      })
    }, 300)
  }, [fail])
  const setView2 = (mode: TranslationView) => { if (settings) updateSettings({ ...settings, reading: { ...settings.reading, view: mode } }) }
  const startTranslation = (id: string, restart = false) => run(async () => { await api.translate(id, restart); await refresh() })
  const importPdf = useCallback(() => run(async () => { const a = await api.importPdf(); await refresh(); if (a) { showWorkspace(libraryWorkspace); setSidebar(true) } }), [run, refresh, showWorkspace])
  const importUrl = () => run(async () => {
    if (!urlForm) return
    await api.importUrl(urlForm.url, urlForm.format); setUrlForm(null); await refresh()
    showWorkspace(libraryWorkspace); setSidebar(true)
  })
  const createAndOpenChat = useCallback(() => run(async () => {
    const chat = await newChat(view.type === 'article' ? { articleId: view.id } : undefined)
    setLayout((before) => {
      const next = openTab(before, workspace, { kind: 'chat', id: chat.id })
      return before.active === workspace ? next : { ...next, active: before.active }
    })
    setSettingsOpen(false)
    setTab('chats')
  }), [run, newChat, view, workspace])
  const removeArticle = (id: string) => run(async () => {
    await api.remove(id)
    const [list, nextProjects] = await Promise.all([api.list(), api.projects()]); setArticles(list); setProjects(nextProjects)
    setLayout((before) => pruneLayout(before, catalog(nextProjects, list, chatList)))
    indexCache.current.delete(id)
  })
  const removeChat = (id: string) => run(async () => {
    await api.deleteChat(id)
    const list = await api.chats(); setChatList(list)
    if (!list.some((c) => c.id === id)) {
      setChats(({ [id]: _removed, ...rest }) => rest)
      setLayout((before) => pruneLayout(before, catalog(projects, articles, list)))
      if (dock.chatId === id) setDock({ open: false, chatId: null })
    }
  })
  const commitRename = () => {
    if (!rename) return
    const { kind, id, value } = rename
    setRename(null)
    if (!value.trim()) return
    run(async () => { if (kind === 'article') { await api.rename(id, value); await refresh() } else { await api.renameChat(id, value); await refreshChats(); if (chats[id]) await loadChat(id) } })
  }

  // Global shortcuts (configurable in Settings → 快捷键).
  useEffect(() => {
    if (!settings) return
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement).closest?.('.kbd-field, dialog[open]')) return
      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'Tab') {
        event.preventDefault()
        const keys = [null, ...bucket.tabs.map(tabKey)]
        const i = keys.indexOf(bucket.active)
        focusWorkspaceTab(keys[(i + keys.length + (event.shiftKey ? -1 : 1)) % keys.length])
        return
      }
      const action = matchShortcut(event, settings.shortcuts)
      if (!action) return
      event.preventDefault()
      if (action === 'palette') setPalette((open) => !open)
      if (action === 'find' && view.type === 'article' && content) reader.current?.find()
      if (action === 'newChat') createAndOpenChat()
      if (action === 'toggleDock' && view.type === 'article') toggleDock()
      if (action === 'settings') setSettingsOpen((open) => !open)
      if (action === 'importPdf') importPdf()
      if (action === 'toggleSidebar') setSidebar((open) => !open)
      if (action === 'cycleView') setView2(views[(views.findIndex(([v]) => v === settings.reading.view) + 1) % views.length][0])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settings, view, content, createAndOpenChat, toggleDock, importPdf, workspace, bucket]) // eslint-disable-line react-hooks/exhaustive-deps

  const commands = useMemo<Command[]>(() => {
    if (!settings) return []
    const key = (action: keyof Prefs['shortcuts']) => displayCombo(settings.shortcuts[action])
    const theme = (value: Prefs['appearance']['theme'], label: string): Command => ({ id: `theme:${value}`, group: '外观', title: `主题：${label}`, run: () => updateSettings({ ...settings, appearance: { ...settings.appearance, theme: value } }) })
    const list: Command[] = [
      { id: 'project', group: '项目', title: '新建项目', run: () => setProjectEditor({}) },
      { id: 'import', group: '文章', title: '导入 PDF', hint: key('importPdf'), run: importPdf },
      { id: 'url', group: '文章', title: '从链接导入', run: () => setUrlForm({ url: '', format: 'pdf' }) },
      { id: 'chat', group: '对话', title: '新建对话', hint: key('newChat'), run: createAndOpenChat },
      { id: 'settings', group: '应用', title: '打开设置', hint: key('settings'), run: () => setSettingsOpen(true) },
      { id: 'manual', group: '应用', title: '用户手册', run: () => { setSettingsSection('manual'); setSettingsOpen(true) } },
      { id: 'sidebar', group: '应用', title: '显示 / 隐藏左栏', hint: key('toggleSidebar'), run: () => setSidebar((open) => !open) },
      theme('system', '跟随系统'), theme('light', '浅色'), theme('dark', '深色'), theme('sepia', '护眼'),
      { id: 'notes', group: '数据', title: '导出全部笔记', run: () => run(api.exportAllNotes) },
    ]
    if (view.type === 'article' && articleId) list.unshift(
      { id: 'find', group: '当前文章', title: '在文章中查找', hint: key('find'), run: () => reader.current?.find() },
      { id: 'dock', group: '当前文章', title: '显示 / 隐藏侧边对话', hint: key('toggleDock'), run: toggleDock },
      { id: 'export', group: '当前文章', title: '导出 Markdown（含笔记）', run: () => run(() => api.exportMarkdown(articleId)) },
      { id: 'reparse', group: '当前文章', title: '重新解析', run: () => run(async () => { await api.reparse(articleId); await refresh() }) },
      { id: 'translate', group: '当前文章', title: '翻译 / 继续翻译', run: () => startTranslation(articleId) },
      { id: 'retranslate', group: '当前文章', title: '重新翻译全文', run: () => startTranslation(articleId, true) },
      ...views.map(([mode, label]): Command => ({ id: `view:${mode}`, group: '阅读视图', title: `显示：${label}`, hint: key('cycleView'), run: () => setView2(mode) })),
    )
    for (const a of articles) if (a.status === 'ready') list.push({ id: `a:${a.id}`, group: '打开文章', title: a.title, run: () => void openArticle(a.id) })
    for (const c of scopedChats) list.push({ id: `c:${c.id}`, group: '打开对话', title: c.title, run: () => openChat(c.id) })
    return list
  }, [settings, view, articleId, articles, chatList, projectId, projects, importPdf, createAndOpenChat, toggleDock, updateSettings, run, refresh, openArticle, openChat])

  const needle = query.trim().toLowerCase()
  const toc = blocks.filter((b) => b.kind === 'heading' && b.text.toLowerCase().includes(needle))
  const noteRows = (content?.notes ?? []).filter((n) => `${n.body} ${n.answer ?? ''} ${blockMap.get(n.block)?.text ?? ''}`.toLowerCase().includes(needle))
  const shelf = (project ? projectArticles : articles).filter((a) => a.title.toLowerCase().includes(needle))
  const chatRows = scopedChats.filter((c) => c.title.toLowerCase().includes(needle))
  const dockChat = dock.chatId ? chats[dock.chatId] : undefined
  const mainChat = view.type === 'chat' ? chats[view.id] : undefined
  const showDock = view.type === 'article' && dock.open && dockChat && (projectId ? dockChat.projectId === projectId : !projects.some((row) => row.id === dockChat.projectId))
  const title = view.type === 'settings' ? '设置' : view.type === 'chat' ? mainChat?.title ?? '对话' : view.type === 'article' ? active?.title ?? '' : view.type === 'project' ? project?.name ?? '项目' : 'Margin'

  const ts = active?.translation
  const translationBadge = !active || active.status !== 'ready' ? null : ts?.status === 'running'
    ? <button className="trans-badge running" title="暂停翻译" onClick={() => run(() => api.cancelTranslation(active.id))}><Pause size={13} />翻译中 {translationPercent(ts)}%</button>
    : ts && (ts.status === 'done' || ts.status === 'failed')
      ? <span className="trans-badge" title={`目标语言：${ts.target}`}><Languages size={13} />已译 {translationPercent(ts)}%</span>
      : <button className="trans-badge" title={secrets.translate ? (ts ? '继续翻译' : '开始翻译') : '请先在设置 → 翻译中填写 API Key'}
          onClick={() => secrets.translate ? startTranslation(active.id) : setSettingsOpen(true)}><Play size={13} />{ts ? `继续翻译 ${translationPercent(ts)}%` : '翻译'}</button>
  const renameInput = (kind: Rename['kind'], id: string) => rename?.kind === kind && rename.id === id ? (
    <input className="rename" autoFocus value={rename.value} onChange={(e) => setRename({ ...rename, value: e.target.value })}
      onBlur={commitRename} onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setRename(null) }} />
  ) : null
  const chatView = (chat: Chat, docked: boolean) => (
    <ChatView key={chat.id} chat={chat} articles={articles} scopedArticleIds={chat.projectId ? projects.find((row) => row.id === chat.projectId)?.articleIds ?? [] : undefined}
      contextArticle={docked ? articleId : chat.articleId ?? articleId}
      model={settings!.model} tokenHubModels={tokenHubCatalog.models} configuredModels={chatModelIds.filter((id) => id === 'pi' ? settings!.model.piEnabled : id === 'tokenhub' ? secrets.tokenhub : secrets.deepseek)}
      onModelSettings={() => { setSettingsSection('model'); setSettingsOpen(true) }} draft={drafts[chat.id] ?? emptyDraft} docked={docked}
      onDraft={(draft) => setDraft(chat.id, draft)} loadIndex={loadIndex} describe={describe}
      onSend={(text, refs, options) => send(chat.id, text, refs, options)} onSetPapers={(ids) => run(() => setChatPapers(chat.id, ids))} onStop={() => run(() => api.stop(chat.id))} onRegenerate={() => regenerate(chat.id)}
      onOpenSource={(source) => openSource(source, docked ? undefined : chat.id)} onOpenPdf={openEvidencePdf} onSaveNote={(message) => saveAnswer(message, chat)} />
  )

  if (!settings || !catalogReady) return <div className="boot" />
  return (
    <div className={`app${sidebar ? '' : ' no-side'}${showDock ? ' with-dock' : ''}`}>
      {evidencePdf && <Suspense fallback={null}><PdfPreview articleId={evidencePdf.id} initialPage={evidencePdf.page} length={evidencePdf.length} onClose={() => setEvidencePdf(null)} /></Suspense>}
      {sidebar && (
        <aside className="side">
          <div className="drag"><button type="button" className="side-hide" title={`隐藏左栏（${displayCombo(settings!.shortcuts.toggleSidebar)}）`} aria-label="隐藏左栏" onClick={() => setSidebar(false)}><PanelLeft size={15} /></button></div>
          <WorkspaceSidebar active={workspace} projects={projects} onSelect={showWorkspace} onNew={() => setProjectEditor({})} onEdit={(project) => setProjectEditor({ project })} />
          <div className="workspace-context-label">{project ? '项目内容' : '文库内容'}</div>
          <nav className="tabs">
            <button className={tab === 'toc' ? 'on' : ''} disabled={!content} onClick={() => setTab('toc')} title="目录"><ListTree size={14} />目录</button>
            <button className={tab === 'notes' ? 'on' : ''} disabled={!content} onClick={() => setTab('notes')} title="批注"><MessageSquareText size={14} />批注</button>
            <button className={tab === 'library' ? 'on' : ''} onClick={() => setTab('library')} title="文库"><Library size={14} />文库</button>
            <button className={tab === 'chats' ? 'on' : ''} onClick={() => setTab('chats')} title="对话"><MessagesSquare size={14} />对话</button>
          </nav>
          <label className="search"><Search size={13} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索" />{query && <button onClick={() => setQuery('')}><X size={12} /></button>}</label>
          <div className="list">
            {tab === 'toc' && content && (toc.length ? toc.map((b) => <button key={b.id} className={`row depth-${b.depth ?? 1}`} style={{ paddingLeft: 10 + ((b.depth ?? 1) - 1) * 12 }} onClick={() => jumpBlock(b.id)}>{b.text}</button>) : <p className="empty">没有目录项</p>)}
            {tab === 'notes' && content && (noteRows.length ? noteRows.map((n) => (
              <button key={n.id} className="row note-row" onClick={() => n.uncertain ? setError('这条笔记的来源段落已失效，未跳转到其他段落。') : jumpBlock(n.block)}><small>{n.uncertain || !blockMap.has(n.block) ? '原文位置未确认' : clip(blockMap.get(n.block)?.text ?? '', 40)}</small>{clip(n.body || n.answer || '', 120)}</button>)) : <p className="empty">还没有批注</p>)}
            {tab === 'library' && (shelf.length ? shelf.map((a) => (
              <div key={a.id} className={`row lib${a.id === articleId && view.type === 'article' ? ' on' : ''}`}>
                {renameInput('article', a.id) ?? <button className="lib-open" disabled={a.status !== 'ready'} onClick={() => void openArticle(a.id)} onDoubleClick={() => setRename({ kind: 'article', id: a.id, value: a.title })}><FileText size={13} /><span>{a.title}</span></button>}
                <div className="row-actions">
                  <button title="重命名" onClick={() => setRename({ kind: 'article', id: a.id, value: a.title })}><Pencil size={12} /></button>
                  {a.status === 'ready' && <button title="重新解析" disabled={a.reparsing} onClick={() => run(async () => { await api.reparse(a.id); await refresh() })}><RefreshCw size={12} /></button>}
                  {!project && <button title="从文库删除" onClick={() => removeArticle(a.id)}><Trash2 size={12} /></button>}
                </div>
                {a.status === 'ready' && a.translation && a.translation.status !== 'done' && !a.detail && <small>{a.translation.status === 'running' ? '翻译中' : a.translation.status === 'stopped' ? '翻译已暂停' : '已译'} {translationPercent(a.translation)}%</small>}
                {(a.status !== 'ready' || a.detail) && <small className={a.status}>{statusText[a.status]} {a.detail ?? ''}{a.status === 'failed' && <> <button className="link" onClick={() => run(async () => { await api.retry(a.id); await refresh() })}>重试</button></>}</small>}
              </div>)) : <p className="empty">{project && !projectArticles.length ? '这个项目还没有文章' : articles.length ? '没有匹配的文章' : '导入 PDF 或链接开始阅读'}</p>)}
            {tab === 'chats' && <>
              <button className="row new-chat" onClick={createAndOpenChat}><Plus size={13} />新建对话</button>
              {chatRows.length ? chatRows.map((c) => (
                <div key={c.id} className={`row lib${(view.type === 'chat' && view.id === c.id) || (showDock && dock.chatId === c.id) ? ' on' : ''}`}>
                  {renameInput('chat', c.id) ?? <button className="lib-open" onClick={() => openChat(c.id)} onDoubleClick={() => setRename({ kind: 'chat', id: c.id, value: c.title })}><MessagesSquare size={13} /><span>{c.title}</span></button>}
                  <div className="row-actions">
                    <button title="重命名" onClick={() => setRename({ kind: 'chat', id: c.id, value: c.title })}><Pencil size={12} /></button>
                    <button title="删除" onClick={() => removeChat(c.id)}><Trash2 size={12} /></button>
                  </div>
                  {c.articleId && <small>{clip(articles.find((a) => a.id === c.articleId)?.title ?? '', 30)}</small>}
                </div>)) : <p className="empty">{chatList.length ? '没有匹配的对话' : '还没有对话'}</p>}
            </>}
          </div>
        </aside>
      )}
      <main className="main">
        <WorkspaceTabs key={workspace} scope={workspace} title={project?.name ?? '全部文库'} bucket={bucket} articles={project ? projectArticles : articles} chats={scopedChats} sidebar={sidebar}
          showSidebar={() => setSidebar(true)} onFocus={focusWorkspaceTab} onClose={closeWorkspaceTab} onMove={(from, to) => setLayout((before) => moveTab(before, workspace, from, to))}
          onOpen={(item) => item.kind === 'article' ? openArticle(item.id) : openChat(item.id)} onNewChat={createAndOpenChat} />
        <header className="bar workspace-tools">
          <strong className="title">{title}</strong>
          {history.length > 0 && <button className="tool-text" title="返回刚才的位置" aria-label="返回刚才的位置" onClick={returnToReading}><ArrowLeft size={14} />返回刚才的位置</button>}
          {view.type === 'article' && content && <>
            <div className="segmented view-switch" role="group" aria-label="阅读视图">{views.map(([mode, label]) => (
              <button key={mode} className={settings.reading.view === mode ? 'on' : ''} title={`${label}（${displayCombo(settings.shortcuts.cycleView)} 切换）`} onClick={() => setView2(mode)}>{label}</button>))}</div>
            {translationBadge}
            <button title={`查找 (${displayCombo(settings.shortcuts.find)})`} onClick={() => reader.current?.find()}><Search size={14} /></button>
            <button title="导出 Markdown（含笔记）" onClick={() => run(() => api.exportMarkdown(articleId!))}><Download size={14} /></button>
            <button title={`侧边对话 (${displayCombo(settings.shortcuts.toggleDock)})`} className={dock.open ? 'on' : ''} onClick={toggleDock}><PanelRight size={14} /></button>
          </>}
          {mainChat && bucket.tabs.some((item) => item.kind === 'article') && <button title="在文章旁打开此对话" aria-label="在文章旁打开此对话" onClick={() => {
            const article = [...bucket.tabs].reverse().find((item) => item.kind === 'article')
            if (article) { focusWorkspaceTab(tabKey(article)); setDock({ open: true, chatId: mainChat.id }) }
          }}><PanelRight size={14} /></button>}
          <button className="tool-text" aria-label="导入 PDF" onClick={importPdf} title={`导入 PDF (${displayCombo(settings.shortcuts.importPdf)})`}><Upload size={14} />导入 PDF</button>
          <button className="tool-text" title="从链接导入" aria-label="从链接导入" onClick={() => setUrlForm(urlForm ? null : { url: '', format: 'pdf' })}><Link size={14} />链接</button>
          <button title={`新建对话 (${displayCombo(settings.shortcuts.newChat)})`} onClick={createAndOpenChat}><MessagesSquare size={14} /></button>
          <button title={`设置 (${displayCombo(settings.shortcuts.settings)})`} className={view.type === 'settings' ? 'on' : ''} onClick={() => setSettingsOpen((open) => !open)}><SettingsIcon size={14} /></button>
        </header>
        {urlForm && (
          <form className="urlform" onSubmit={(e) => { e.preventDefault(); importUrl() }}>
            <input autoFocus value={urlForm.url} onChange={(e) => setUrlForm({ ...urlForm, url: e.target.value })} placeholder="https://…" onKeyDown={(e) => e.key === 'Escape' && setUrlForm(null)} />
            <select value={urlForm.format} onChange={(e) => setUrlForm({ ...urlForm, format: e.target.value as 'pdf' | 'html' })}><option value="pdf">PDF</option><option value="html">网页</option></select>
            <button className="primary" disabled={!urlForm.url.trim()}>解析</button>
            <button type="button" onClick={() => setUrlForm(null)}><X size={14} /></button>
          </form>
        )}
        {error && <div className="error" role="alert"><span>{error}</span><button onClick={() => setError('')}><X size={13} /></button></div>}
        {view.type === 'home' && (
          <div className="blank"><NotebookPen size={28} /><p>从文库选择文章，或导入 PDF / 链接。</p>
            <p className="hint">{secrets.mineru ? `${displayCombo(settings.shortcuts.palette)} 打开命令栏` : '导入前请先在设置 → 解析中填写 MinerU API Key。'}</p></div>
        )}
        {view.type === 'project' && project && <ProjectHome project={project} articles={projectArticles}
          onOpen={(id) => void openArticle(id)} onEdit={() => setProjectEditor({ project })} onDelete={() => deleteProject(project.id)} />}
        {view.type === 'article' && !content && <div className="blank"><p>{active ? (active.status === 'ready' ? '加载中…' : `${statusText[active.status]} ${active.detail ?? ''}`) : ''}</p></div>}
        {view.type === 'article' && content && articleId && active && (
          <Reader key={`${workspace}:${articleId}`} ref={reader} articleId={articleId} article={active} initialScroll={panelScroll.current![`${workspace}:${articleId}`]}
            onScrollPosition={(offset) => saveScroll(`${workspace}:${articleId}`, offset)} content={content} blocks={blocks} notesCollapsed={settings.reading.notesCollapsed}
            translations={translations} view={settings.reading.view} translating={ts?.status === 'running'}
            onChange={(update) => updateLoaded(articleId, update)} onQuote={onQuote} onContinue={onContinue} onError={setError} />
        )}
        {view.type === 'article' && content && <QuickBar settings={settings} onChange={updateSettings}
          dark={settings.appearance.theme === 'dark' || (settings.appearance.theme === 'system' && prefersDark)} />}
        {view.type === 'chat' && (mainChat ? <div className="chat-stage">
          {chatView(mainChat, false)}
          <QuickBar surface="chat" settings={settings} onChange={updateSettings}
            dark={settings.appearance.theme === 'dark' || (settings.appearance.theme === 'system' && prefersDark)} />
        </div> : <div className="blank"><p>加载中…</p></div>)}
        {view.type === 'settings' && <SettingsPage key={settingsSection} initialSection={settingsSection} revision={configRevision} onConfigImported={() => { void api.settings().then(setSettings).catch(fail); void api.secrets().then(setSecrets).catch(fail); setConfigRevision((n) => n + 1) }} settings={settings} secrets={secrets} tokenHubCatalog={tokenHubCatalog} onRefreshTokenHub={refreshTokenHub} onChange={updateSettings} onSecrets={(service) => {
          void api.secrets().then((next) => {
            setSecrets(next)
            if (service === 'tokenhub') refreshTokenHub()
          }).catch(fail)
        }} onError={setError} />}
        {toast && <div className="toast">{toast}</div>}
      </main>
      {showDock && (
        <aside className="dock">
          <div className="dock-head">
            <select value={dock.chatId ?? ''} onChange={(e) => run(async () => { await loadChat(e.target.value); setDock({ open: true, chatId: e.target.value }) })}>
              {(scopedChats.some((c) => c.id === dockChat.id) ? scopedChats : [dockChat, ...scopedChats]).map((c) => <option key={c.id} value={c.id}>{clip(c.title, 40)}</option>)}
            </select>
            <button title="新建对话" onClick={() => run(async () => { const chat = await newChat({ articleId: articleId ?? undefined }); setDock({ open: true, chatId: chat.id }) })}><Plus size={14} /></button>
            <button title="在主区域打开" onClick={() => { openChat(dockChat.id); setDock({ ...dock, open: false }) }}><Maximize2 size={13} /></button>
            <button title="关闭" onClick={() => setDock({ ...dock, open: false })}><X size={14} /></button>
          </div>
          {chatView(dockChat, true)}
        </aside>
      )}
      {palette && <Palette commands={commands} onClose={() => setPalette(false)} />}
      {projectEditor && <ProjectEditor project={projectEditor.project} articles={articles} onClose={() => setProjectEditor(null)} onSave={saveProject} />}
    </div>
  )
}
