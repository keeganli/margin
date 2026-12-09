import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FileText, Library, Settings as SettingsIcon, X } from 'lucide-react'
import 'katex/dist/katex.min.css'
import type { Article, ArticleCard, Secrets } from '../../shared/articles'
import type { ReadingPosition } from '../../shared/reading-position'
import type { EngineStatus } from '../../shared/study'
import { closeTab, emptyBucket, focusTab, libraryWorkspace, moveTab, normalizeLayout, openTab, pruneLayout, tabKey, type WorkspaceLayout } from '../../shared/workspaces'
import type { Settings as Prefs } from '../../shared/settings'
import { api, errorText, mac } from './api'
import { ArticlePage, views, type ArticlePageHandle, type Progress } from './ArticlePage'
import { Home } from './Home'
import { Palette, type Command } from './Palette'
import { SettingsPage, type Section } from './Settings'
import { matchShortcut } from './shortcuts'
import { applyAppearance } from './theme'

const layoutKey = 'margin.tabs.v2'
const scrollKey = 'margin.reader-scroll.v2'
const progressKey = 'margin.progress.v1'
const clip = (text: string, n: number) => text.length > n ? `${text.slice(0, n)}…` : text
function localValue(key: string): unknown { try { return JSON.parse(localStorage.getItem(key) ?? 'null') } catch { return null } }
function saveLocal(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* optional */ } }
const record = <T,>(value: unknown): Record<string, T> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, T> : {}

export function App() {
  const [settings, setSettings] = useState<Prefs | null>(null)
  const [secrets, setSecrets] = useState<Secrets>({ mineru: false, deepseek: false, tokenhub: false })
  const [articles, setArticles] = useState<Article[]>([])
  const [cards, setCards] = useState<Record<string, ArticleCard>>({})
  const [engines, setEngines] = useState<EngineStatus[]>([])
  const [layout, setLayout] = useState<WorkspaceLayout>(() => normalizeLayout(localValue(layoutKey)))
  const [loaded, setLoaded] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState<Section | null>(null)
  const [sidebar, setSidebar] = useState(true)
  const [palette, setPalette] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [dragging, setDragging] = useState(false)
  const [prefersDark, setPrefersDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  const [progress, setProgress] = useState<Record<string, Progress>>(() => record<Progress>(localValue(progressKey)))
  const scrolls = useRef<Record<string, ReadingPosition>>(record<ReadingPosition>(localValue(scrollKey)))
  const page = useRef<ArticlePageHandle | null>(null)
  const timers = useRef<{ scroll?: ReturnType<typeof setTimeout>; save?: ReturnType<typeof setTimeout> }>({})
  const bucket = layout.buckets[libraryWorkspace] ?? emptyBucket
  const activeId = loaded && !settingsOpen ? bucket.tabs.find((tab) => tabKey(tab) === bucket.active)?.id ?? null : null
  const active = articles.find((a) => a.id === activeId) ?? null

  const fail = useCallback((e: unknown) => setError(errorText(e)), [])
  const run = useCallback((task: () => Promise<unknown>) => { setError(''); task().catch(fail) }, [fail])
  const notify = useCallback((text: string) => { setToast(text); setTimeout(() => setToast((t) => t === text ? '' : t), 2600) }, [])
  const refresh = useCallback(async () => {
    const list = await api.list()
    setArticles(list)
    return list
  }, [])
  const refreshCards = useCallback(() => api.cards().then((rows) => setCards(Object.fromEntries(rows.map((row) => [row.id, row])))).catch(() => {}), [])
  const refreshEngines = useCallback((force = false) => api.engines(force).then(setEngines).catch(fail), [fail])

  useEffect(() => {
    void api.settings().then(setSettings).catch(fail)
    void api.secrets().then(setSecrets).catch(fail)
    void refreshEngines()
    void refresh().then((list) => {
      setLayout((before) => pruneLayout(before, new Map([[libraryWorkspace, new Set(list.map((a) => `article:${a.id}`))]])))
      setLoaded(true)
    }).catch((e) => { fail(e); setLoaded(true) })
    void refreshCards()
  }, [fail, refresh, refreshCards, refreshEngines])
  useEffect(() => { if (loaded) saveLocal(layoutKey, layout) }, [layout, loaded])
  useEffect(() => { saveLocal(progressKey, progress) }, [progress])
  useEffect(() => {
    const flush = () => { clearTimeout(timers.current.scroll); saveLocal(scrollKey, scrolls.current) }
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  }, [])
  useEffect(() => {
    if (!settings) return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => { applyAppearance(settings, media.matches); setPrefersDark(media.matches) }
    apply(); media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [settings])
  // Parsing and study run in the main process; poll while anything is moving.
  const working = articles.some((a) => (a.status !== 'ready' && a.status !== 'failed') || a.reparsing || ['queued', 'reading', 'translating'].includes(a.study?.status ?? ''))
  const signature = articles.map((a) => `${a.id}:${a.status}:${a.study?.status}`).join(',')
  useEffect(() => {
    if (!working) return
    const timer = setInterval(() => void refresh().catch(() => {}), 1500)
    return () => clearInterval(timer)
  }, [working, refresh])
  useEffect(() => { void refreshCards() }, [signature, refreshCards])

  const open = useCallback((id: string) => { setSettingsOpen(null); setLayout((before) => openTab(before, libraryWorkspace, { kind: 'article', id })) }, [])
  const home = useCallback(() => { setSettingsOpen(null); setLayout((before) => focusTab(before, libraryWorkspace, null)) }, [])
  const close = (key: string) => setLayout((before) => closeTab(before, libraryWorkspace, key))
  const importPdf = useCallback(() => run(async () => { if (await api.importPdf()) { await refresh(); home() } }), [run, refresh, home])
  const importUrl = async (url: string, format: 'pdf' | 'html') => {
    try { await api.importUrl(url, format); await refresh(); return true } catch (e) { fail(e); return false }
  }
  const remove = (id: string) => run(async () => {
    await api.remove(id)
    const list = await refresh()
    setLayout((before) => pruneLayout(before, new Map([[libraryWorkspace, new Set(list.map((a) => `article:${a.id}`))]])))
  })
  const study = (id: string) => run(async () => { await api.startStudy(id); await refresh() })
  const pause = (id: string) => run(async () => { await api.pauseStudy(id); await refresh() })

  const settingsRevision = useRef(0)
  const settingsWrites = useRef<Promise<void>>(Promise.resolve())
  const updateSettings = useCallback((next: Prefs) => {
    const revision = ++settingsRevision.current
    setSettings(next)
    clearTimeout(timers.current.save)
    timers.current.save = setTimeout(() => {
      settingsWrites.current = settingsWrites.current.then(async () => {
        if (revision !== settingsRevision.current) return
        try { const saved = await api.saveSettings(next); if (revision === settingsRevision.current) setSettings(saved) } catch (e) { if (revision === settingsRevision.current) fail(e) }
      })
    }, 300)
  }, [fail])
  const onScroll = useCallback((id: string, position: ReadingPosition, row: Progress) => {
    scrolls.current[id] = position
    clearTimeout(timers.current.scroll)
    timers.current.scroll = setTimeout(() => { saveLocal(scrollKey, scrolls.current); setProgress((all) => ({ ...all, [id]: row })) }, 400)
  }, [])

  // Drop a PDF anywhere on the window to import it.
  useEffect(() => {
    const over = (event: DragEvent) => { if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); setDragging(true) } }
    const leave = (event: DragEvent) => { if (!event.relatedTarget) setDragging(false) }
    const drop = (event: DragEvent) => {
      event.preventDefault(); setDragging(false)
      const files = [...(event.dataTransfer?.files ?? [])].filter((file) => /\.pdf$/i.test(file.name))
      if (!files.length) { if (event.dataTransfer?.files.length) setError('只能导入 PDF 文件。'); return }
      run(async () => { for (const file of files) await api.importPath(api.pathForFile(file)); await refresh(); home() })
    }
    window.addEventListener('dragover', over); window.addEventListener('dragleave', leave); window.addEventListener('drop', drop)
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop) }
  }, [run, refresh, home])

  useEffect(() => {
    if (!settings) return
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement).closest?.('.kbd-field, dialog[open]')) return
      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'Tab') {
        event.preventDefault()
        const keys = [null, ...bucket.tabs.map(tabKey)]
        const i = keys.indexOf(bucket.active)
        setSettingsOpen(null)
        setLayout((before) => focusTab(before, libraryWorkspace, keys[(i + keys.length + (event.shiftKey ? -1 : 1)) % keys.length]))
        return
      }
      const action = matchShortcut(event, settings.shortcuts)
      if (!action) return
      event.preventDefault()
      if (action === 'palette') setPalette((value) => !value)
      if (action === 'find' && active) page.current?.find()
      if (action === 'settings') setSettingsOpen((value) => value ? null : 'appearance')
      if (action === 'importPdf') importPdf()
      if (action === 'toggleSidebar') setSidebar((value) => !value)
      if (action === 'toggleMargin') updateSettings({ ...settings, reading: { ...settings.reading, marginOpen: !settings.reading.marginOpen } })
      if (action === 'cycleView') updateSettings({ ...settings, reading: { ...settings.reading, view: views[(views.findIndex(([v]) => v === settings.reading.view) + 1) % views.length][0] } })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settings, bucket, active, importPdf, updateSettings])

  const commands = useMemo<Command[]>(() => [
    { id: 'home', title: '文库', group: '前往', run: home },
    { id: 'import', title: '导入 PDF', group: '操作', run: importPdf },
    { id: 'settings', title: '设置', group: '前往', run: () => setSettingsOpen('appearance') },
    { id: 'engine', title: 'AI 引擎设置', group: '前往', run: () => setSettingsOpen('ai') },
    { id: 'export', title: '导出全部批注', group: '操作', run: () => run(async () => { if (await api.exportAllNotes()) notify('已导出批注') }) },
    ...articles.map((a) => ({ id: a.id, title: a.title, group: a.study?.finishedAt ? '打开文章' : '查看学习进度', run: () => open(a.id) })),
  ], [articles, home, importPdf, open, run, notify])

  if (!settings) return <div className="boot" />
  const dark = settings.appearance.theme === 'dark' || (settings.appearance.theme === 'system' && prefersDark)
  return (
    <div className={`app${mac ? ' mac' : ''}`}>
      <div className="titlebar">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={!activeId && !settingsOpen} className={`tab pinned${!activeId && !settingsOpen ? ' on' : ''}`} onClick={home}><Library size={14} />文库</button>
          {bucket.tabs.map((tab) => {
            const a = articles.find((row) => row.id === tab.id)
            const key = tabKey(tab)
            return <div key={key} className={`tab${activeId === tab.id ? ' on' : ''}`} draggable onDragStart={(e) => e.dataTransfer.setData('text/margin-tab', key)}
              onDragOver={(e) => { if (e.dataTransfer.types.includes('text/margin-tab')) e.preventDefault() }}
              onDrop={(e) => { const from = e.dataTransfer.getData('text/margin-tab'); if (from) { e.preventDefault(); e.stopPropagation(); setLayout((before) => moveTab(before, libraryWorkspace, from, key)) } }}>
              <button role="tab" aria-selected={activeId === tab.id} onClick={() => open(tab.id)}><FileText size={13} /><span>{clip(a?.title ?? '文章', 36)}</span></button>
              <button className="x" title="关闭" onClick={() => close(key)}><X size={12} /></button>
            </div>
          })}
        </div>
        <button className={`icon${settingsOpen ? ' on' : ''}`} title="设置" onClick={() => setSettingsOpen(settingsOpen ? null : 'appearance')}><SettingsIcon size={15} /></button>
      </div>
      {error && <div className="error" role="alert"><span>{error}</span><button onClick={() => setError('')}><X size={13} /></button></div>}
      <main className="main">
        {settingsOpen ? <SettingsPage key={settingsOpen} initialSection={settingsOpen} settings={settings} secrets={secrets} engines={engines} onRefreshEngines={refreshEngines}
          onChange={updateSettings} onSecrets={() => { void api.secrets().then(setSecrets).catch(fail); void refreshEngines() }} onError={setError}
          onConfigImported={() => { void api.settings().then(setSettings).catch(fail); void api.secrets().then(setSecrets).catch(fail); void refreshEngines(true) }} />
          : active ? <>
            <ArticlePage key={active.id} article={active} settings={settings} engines={engines} sidebar={sidebar} handle={page} dark={dark}
              initialScroll={scrolls.current[active.id]} onScroll={(position, row) => onScroll(active.id, position, row)}
              onSettings={updateSettings} onToggleSidebar={() => setSidebar((v) => !v)} onHome={home} onError={setError} />
          </>
          : <Home articles={articles} cards={cards} progress={progress} settings={settings} secrets={secrets} engines={engines}
            onOpen={open} onImportPdf={importPdf} onImportUrl={importUrl} onStudy={study} onPause={pause}
            onRetry={(id) => run(async () => { await api.retry(id); await refresh() })} onReparse={(id) => run(async () => { await api.reparse(id); await refresh() })} onRestudy={(id) => run(async () => { await api.restartStudy(id); await refresh() })}
            onRename={(id, title) => run(async () => { await api.rename(id, title); await refresh() })} onRemove={remove} onSettings={(section) => setSettingsOpen(section)} />}
        {toast && <div className="toast">{toast}</div>}
        {dragging && <div className="drop-overlay"><div>松开即可导入 PDF</div></div>}
      </main>
      {palette && <Palette commands={commands} onClose={() => setPalette(false)} />}
    </div>
  )
}
