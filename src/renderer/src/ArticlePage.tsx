import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpenText, Download, FileQuestion, MessageSquare, PanelLeft, Search, Sparkles } from 'lucide-react'
import type { Article, ArticleContent, Translations } from '../../shared/articles'
import { buildBlocks } from '../../shared/blocks'
import type { ReadingAnchor, ReadingPosition } from '../../shared/reading-position'
import type { Settings, TranslationView } from '../../shared/settings'
import { studyReady, type EngineStatus, type StudyNotes, type Thread } from '../../shared/study'
import { api, errorText } from './api'
import { GeneralPanel, Margin, ThreadDialog, type Draft } from './Margin'
import { Reader, type ReaderHandle } from './Reader'
import { QuickBar } from './QuickBar'
import { StudySteps, studyEngine, studyPercent } from './StudySteps'
import { displayCombo } from './shortcuts'

export const views: [TranslationView, string][] = [['original', '原文'], ['bilingual', '双语'], ['parallel', '对照'], ['translation', '译文']]
const clip = (text: string, n: number) => text.length > n ? `${text.slice(0, n)}…` : text
export type Progress = { ratio: number; section?: string; at: number }
export type ArticlePageHandle = { find(): void }

type Props = {
  article: Article
  settings: Settings
  engines: EngineStatus[]
  sidebar: boolean
  initialScroll?: ReadingPosition
  onScroll: (position: ReadingAnchor, progress: Progress) => void
  onSettings: (next: Settings) => void
  onToggleSidebar: () => void
  onHome: () => void
  onError: (message: string) => void
  handle: React.MutableRefObject<ArticlePageHandle | null>
  dark: boolean
}

/** Shown instead of the reader until the AI study has finished. */
function StudyGate({ article, onHome, onError }: { article: Article; onHome: () => void; onError: (message: string) => void }) {
  const study = article.study
  const running = study?.status === 'queued' || study?.status === 'reading' || study?.status === 'translating'
  return (
    <div className="gate"><div className="gate-card">
      <h2>{article.title}</h2>
      <p className="meta">{running ? `${studyEngine(article) || 'AI'} 正在学习。学完才能打开：译文前后一致，批注提问时 AI 也已经读过全文。`
        : study?.status === 'failed' ? `学习中断：${study.detail ?? '未知原因'}` : study?.status === 'stale' ? '重新解析后需要重新学习。' : '这篇文章还没有 AI 学习。点「AI 学习」后，AI 会先通读全文，再逐段翻译。'}</p>
      <StudySteps article={article} />
      <div className="bar-track"><i style={{ width: `${studyPercent(article)}%` }} /></div>
      {study?.current && running && <p className="meta">{study.status === 'reading' ? '正在通读全文' : `正在翻译「${clip(study.current, 40)}」`}{study.detail ? ` · ${study.detail}` : ''}</p>}
      <div className="gate-actions">
        <button className="btn" onClick={onHome}>回到文库</button>
        {running ? <button className="btn ghost" onClick={() => api.pauseStudy(article.id).catch((e) => onError(errorText(e)))}>暂停学习</button>
          : article.status === 'ready' && <button className="btn accent" onClick={() => api.startStudy(article.id).catch((e) => onError(errorText(e)))}><Sparkles size={14} />{study?.status === 'failed' || study?.status === 'paused' ? '继续学习' : 'AI 学习'}</button>}
      </div>
    </div></div>
  )
}

export function ArticlePage({ article, settings, engines, sidebar, initialScroll, onScroll, onSettings, onToggleSidebar, onHome, onError, handle, dark }: Props) {
  const ready = article.status === 'ready' && studyReady(article.study)
  const [content, setContent] = useState<ArticleContent | null>(null)
  const [translations, setTranslations] = useState<Translations>({})
  const [notes, setNotes] = useState<StudyNotes | null>(null)
  const [threads, setThreads] = useState<Thread[]>([])
  const [tab, setTab] = useState(settings.reading.defaultTab)
  const [active, setActive] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [current, setCurrent] = useState<string | null>(null)
  const [general, setGeneral] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const reader = useRef<ReaderHandle>(null)
  const grid = useRef<HTMLDivElement>(null)
  const id = article.id
  useEffect(() => {
    if (!ready) return
    let live = true
    setContent(null)
    Promise.all([api.read(id), api.translation(id), api.studyNotes(id), api.threads(id)]).then(([c, t, n, th]) => {
      if (!live) return
      setContent(c); setTranslations(t); setNotes(n); setThreads(th)
    }).catch((e) => { if (live) onError(errorText(e)) })
    return () => { live = false }
  }, [id, ready, onError])
  // A top-up writes new translations; pull them in when it finishes.
  const finished = article.study?.status === 'done' ? article.study.finishedAt : undefined
  useEffect(() => { if (ready && finished) api.translation(id).then(setTranslations).catch(() => {}) }, [id, ready, finished])
  // Streamed answers arrive as events for any thread of this article.
  useEffect(() => api.onThreadEvent((event) => {
    if (event.articleId !== id) return
    if (event.type === 'done') { setThreads((rows) => rows.some((r) => r.id === event.thread.id) ? rows.map((r) => r.id === event.thread.id ? event.thread : r) : rows); return }
    setThreads((rows) => rows.map((thread) => thread.id !== event.threadId ? thread : {
      ...thread, messages: thread.messages.map((m) => m.id !== event.messageId ? m : { ...m, text: m.text + (event.text ?? ''), reasoning: (m.reasoning ?? '') + (event.reasoning ?? '') }),
    }))
  }), [id])
  const blocks = useMemo(() => content ? buildBlocks(content) : [], [content?.markdown, content?.contentList]) // eslint-disable-line react-hooks/exhaustive-deps
  const guides = useMemo(() => Object.fromEntries((notes?.sections ?? []).map((s) => [s.id, s.guide])), [notes])
  const headings = useMemo(() => blocks.filter((b) => b.kind === 'heading'), [blocks])
  const sectionOf = useMemo(() => {
    const map = new Map<string, string>()
    let heading = ''
    for (const block of blocks) { if (block.kind === 'heading') heading = block.id; map.set(block.id, heading) }
    return map
  }, [blocks])
  const perSection = useMemo(() => {
    const map = new Map<string, number>()
    for (const thread of threads) if (thread.anchor) { const h = sectionOf.get(thread.anchor.block); if (h) map.set(h, (map.get(h) ?? 0) + 1) }
    return map
  }, [threads, sectionOf])
  const engine = settings.ai.engine
  const status = engines.find((row) => row.id === engine)
  const model = status?.models.find((row) => row.id === (engine === article.study?.engine ? article.study?.model : settings.ai[engine].model)) ?? status?.models.find((row) => row.isDefault) ?? status?.models[0]
  const efforts = model?.efforts ?? []
  const [effort, setEffort] = useState('')
  const chosenEffort = efforts.includes(effort) ? effort : efforts.includes(settings.ai[engine].effort) ? settings.ai[engine].effort : efforts.at(-1) ?? ''
  const marginOpen = settings.reading.marginOpen
  const setReading = (patch: Partial<Settings['reading']>) => onSettings({ ...settings, reading: { ...settings.reading, ...patch } })
  const jump = useCallback((block: string) => { if (!reader.current?.scrollTo(block)) onError('这段原文已无法定位。') }, [onError])
  const activate = useCallback((threadId: string | null) => { setActive(threadId); if (threadId) setDraft(null) }, [])
  handle.current = { find: () => reader.current?.find() }

  if (!ready) return <StudyGate article={article} onHome={onHome} onError={onError} />
  const currentHeading = current ? sectionOf.get(current) : undefined
  return (
    <div className={`article-page${sidebar ? '' : ' no-side'}`}>
      {sidebar && <aside className="side">
        <div className="seg">
          <button className={tab === 'toc' ? 'on' : ''} onClick={() => setTab('toc')}>目录</button>
          <button className={tab === 'notes' ? 'on' : ''} onClick={() => setTab('notes')}>批注{threads.length ? ` ${threads.length}` : ''}</button>
        </div>
        <div className="side-list">
          {tab === 'toc' && (headings.length ? headings.map((b) => (
            <button key={b.id} className={`toc-row depth-${Math.min(4, b.depth ?? 1)}${b.id === currentHeading ? ' on' : ''}`} onClick={() => jump(b.id)}>
              <span>{b.text}</span>{perSection.get(b.id) ? <small>{perSection.get(b.id)}</small> : null}
            </button>)) : <p className="empty">没有目录项</p>)}
          {tab === 'notes' && (threads.length ? threads.map((thread) => (
            <button key={thread.id} className={`note-row${active === thread.id ? ' on' : ''}`} onClick={() => { activate(thread.id); if (thread.anchor) { if (!marginOpen) setReading({ marginOpen: true }); jump(thread.anchor.block) } else setGeneral(true) }}>
              <small>{thread.anchor ? clip(thread.anchor.quote ?? blocks.find((b) => b.id === thread.anchor!.block)?.text ?? '原文位置未确认', 40) : '关于全文'}</small>
              <span>{clip(thread.messages.find((m) => m.role === 'user')?.text ?? thread.messages[0]?.text ?? '', 90)}</span>
              {thread.messages.some((m) => m.role === 'assistant') && <i className="answered">AI 已回复</i>}
            </button>)) : <p className="empty">选中文字或点段落旁的 +，即可批注、问 AI</p>)}
        </div>
      </aside>}
      <div className={`stage${marginOpen ? ' margin-open' : ''}`}>
        <div className="toolbar">
          <button className="icon" title={`左栏 (${displayCombo(settings.shortcuts.toggleSidebar)})`} onClick={onToggleSidebar}><PanelLeft size={15} /></button>
          <strong className="title">{article.title}</strong>
          <div className="segmented" role="group" aria-label="阅读视图">{views.map(([mode, label]) => (
            <button key={mode} className={settings.reading.view === mode ? 'on' : ''} title={`${label}（${displayCombo(settings.shortcuts.cycleView)} 切换）`} onClick={() => setReading({ view: mode })}>{label}</button>))}</div>
          {(article.study?.issues ?? 0) > 0 && (article.study?.status === 'done' || article.study?.status === 'failed') && <button className="tbtn warn" title="这些块的译文没有通过检查，只显示原文。补译只处理这些块，期间可以照常阅读。"
            onClick={() => api.startStudy(id).catch((e) => onError(errorText(e)))}><Sparkles size={14} />{article.study!.issues} 块未译 · 补译</button>}
          {['queued', 'reading', 'translating'].includes(article.study?.status ?? '') && <span className="tbtn busy"><Sparkles size={14} />{article.study?.current ?? '补译中'}…</span>}
          <button className={`tbtn${settings.reading.guidesCollapsed ? '' : ' on'}`} title="显示 / 收起各节 AI 导读" onClick={() => setReading({ guidesCollapsed: !settings.reading.guidesCollapsed })}><BookOpenText size={15} />导读</button>
          <button className="icon" title={`查找 (${displayCombo(settings.shortcuts.find)})`} onClick={() => reader.current?.find()}><Search size={15} /></button>
          <button className="icon" title="导出 Markdown（含译文和批注）" onClick={() => api.exportMarkdown(id).catch((e) => onError(errorText(e)))}><Download size={15} /></button>
          <button className={`tbtn${general ? ' on' : ''}`} title="关于整篇论文提问" onClick={() => setGeneral(!general)}><FileQuestion size={15} />全文提问{threads.some((t) => !t.anchor) ? ` ${threads.filter((t) => !t.anchor).length}` : ''}</button>
          <button className={`tbtn${marginOpen ? ' on' : ''}`} title={`批注栏 (${displayCombo(settings.shortcuts.toggleMargin)})`} onClick={() => setReading({ marginOpen: !marginOpen })}><MessageSquare size={15} />批注</button>
        </div>
        {!content ? <div className="blank"><p>加载中…</p></div> : (
          <Reader ref={reader} key={id} articleId={id} article={article} initialScroll={initialScroll} content={content} blocks={blocks}
            onScrollPosition={(anchor) => {
              setCurrent(anchor.blockId)
              const heading = anchor.blockId ? blocks.find((b) => b.id === sectionOf.get(anchor.blockId!)) : undefined
              onScroll(anchor, { ratio: anchor.ratio, section: heading?.text, at: Date.now() })
            }}
            translations={translations} view={settings.reading.view} guides={guides} guidesCollapsed={settings.reading.guidesCollapsed}
            threads={threads} activeThread={active} marginOpen={marginOpen} grid={grid}
            onAnnotate={(anchor) => { if (!marginOpen) setReading({ marginOpen: true }); setActive(null); setDraft({ anchor }) }}
            onShowThreads={(block) => { setReading({ marginOpen: true }); const first = threads.find((t) => t.anchor?.block === block); if (first) activate(first.id) }}
            onChange={(update) => setContent((c) => c ? update(c) : c)} onError={onError}
            margin={<Margin articleId={id} threads={threads} blocks={blocks} container={grid} layoutKey={[settings.reading.view, translations, settings.reading.guidesCollapsed, settings.appearance]}
              active={active} onActive={activate} draft={draft} onDraft={setDraft} onThreads={setThreads} onJump={jump}
              efforts={efforts} effort={chosenEffort} onEffort={setEffort} onError={onError} onExpand={(threadId) => { activate(threadId); setExpanded(threadId) }} />} />
        )}
        {general && content && <GeneralPanel articleId={id} threads={threads} blocks={blocks} active={active} onActive={activate} onThreads={setThreads} onJump={jump}
          efforts={efforts} effort={chosenEffort} onEffort={setEffort} onError={onError} onExpand={(threadId) => { activate(threadId); setExpanded(threadId) }} onClose={() => setGeneral(false)} />}
        {expanded && threads.find((t) => t.id === expanded) && <ThreadDialog thread={threads.find((t) => t.id === expanded)!} blocks={blocks} translations={translations} articleId={id}
          efforts={efforts} effort={chosenEffort} onEffort={setEffort} onThreads={setThreads} onJump={jump} onError={onError} onClose={() => setExpanded(null)} />}
        {content && <QuickBar settings={settings} onChange={onSettings} dark={dark} />}
      </div>
    </div>
  )
}
