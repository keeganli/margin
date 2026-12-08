import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { ChevronRight, Copy, CornerDownLeft, Maximize2, MessageSquareText, Pencil, RotateCcw, Square, Trash2, X } from 'lucide-react'
import type { Block } from '../../shared/blocks'
import { effortLabel, engineNames } from '../../shared/settings'
import type { Anchor, Thread, ThreadMessage } from '../../shared/study'
import { api, errorText } from './api'
import { renderAnswer, renderBlock, renderTranslation } from './render'
import { placeCards } from '../../shared/margin-layout'

export type Draft = { anchor: Anchor | null }
type Props = {
  articleId: string
  threads: Thread[]
  blocks: Block[]
  /** The element that holds both the article and the margin; anchor offsets are measured against it. */
  container: RefObject<HTMLElement | null>
  /** Changes whenever the article layout may have moved (view, translations, fonts). */
  layoutKey: unknown
  active: string | null
  onActive: (id: string | null) => void
  draft: Draft | null
  onDraft: (draft: Draft | null) => void
  onThreads: (update: (threads: Thread[]) => Thread[]) => void
  onJump: (blockId: string) => void
  efforts: string[]
  effort: string
  onEffort: (effort: string) => void
  onError: (message: string) => void
  /** Opens a thread in the centred reading window. */
  onExpand: (threadId: string) => void
}

const clip = (text: string, n: number) => text.length > n ? `${text.slice(0, n)}…` : text
const time = (at: number) => {
  const d = new Date(at), now = new Date()
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}
const upsert = (thread: Thread) => (rows: Thread[]) => rows.some((row) => row.id === thread.id) ? rows.map((row) => row.id === thread.id ? thread : row) : [...rows, thread]

/** Short names for block anchors in answers: the section number, else a clipped section title. */
function useLabels(blocks: Block[]) {
  const labels = useMemo(() => {
    const map = new Map<string, string>()
    let section = ''
    for (const block of blocks) {
      if (block.kind === 'heading') section = /^\s*([A-Z]?\d+(?:\.\d+)*)/.exec(block.text)?.[1] ?? clip(block.text, 12)
      map.set(block.id, section || '原文')
    }
    return map
  }, [blocks])
  return useCallback((id: string) => labels.get(id), [labels])
}

function Composer({ placeholder, autoFocus, efforts, effort, onEffort, onSubmit, onCancel, canAsk = true }: {
  placeholder: string; autoFocus?: boolean; efforts: string[]; effort: string; onEffort: (value: string) => void
  onSubmit: (text: string, ask: boolean) => Promise<boolean>; onCancel?: () => void; canAsk?: boolean
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => { const el = box.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(220, el.scrollHeight)}px` } }, [text])
  const submit = async (ask: boolean) => {
    if (!text.trim() || busy) return
    setBusy(true)
    if (await onSubmit(text, ask)) setText('')
    setBusy(false)
  }
  return (
    <div className="composer" onClick={(e) => e.stopPropagation()}>
      <textarea ref={box} rows={1} autoFocus={autoFocus} value={text} maxLength={20000} placeholder={placeholder} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(canAsk) }
          if (e.key === 'Escape') onCancel?.()
        }} />
      <div className="composer-row">
        {canAsk && efforts.length > 1 && <select className="effort" title="思考程度" value={effort} onChange={(e) => onEffort(e.target.value)}>
          {efforts.map((value) => <option key={value} value={value}>思考 · {effortLabel(value)}</option>)}</select>}
        <span className="spacer" />
        {onCancel && <button className="ghost" onClick={onCancel}>取消</button>}
        <button className="ghost" disabled={!text.trim() || busy} onClick={() => void submit(false)} title="只保存为笔记，不问 AI">仅保存</button>
        {canAsk && <button className="ask" disabled={!text.trim() || busy} onClick={() => void submit(true)}>问 AI <kbd>⌘↩</kbd></button>}
      </div>
    </div>
  )
}

const Answer = memo(function Answer({ message, label, onJump }: { message: ThreadMessage; label: (id: string) => string | undefined; onJump: (id: string) => void }) {
  const html = useMemo(() => message.text ? renderAnswer(message.text, label) : '', [message.text, label])
  const thinking = message.state === 'streaming' && !message.text
  return (
    <div className="msg ai">
      <span className="avatar ai">M</span>
      <div className="msg-main">
        <div className="who">Margin<span>{message.meta ? `${engineNames[message.meta.engine]}${message.meta.legacy ? ' · 旧版讲解' : ` · ${effortLabel(message.meta.effort)}`}${message.meta.ms ? ` · ${Math.round(message.meta.ms / 1000)} 秒` : ''}` : ''}</span></div>
        {message.reasoning && <details className="reasoning"><summary><ChevronRight size={12} />{message.state === 'streaming' && !message.text ? '思考中…' : '查看思考过程'}</summary><div>{message.reasoning}</div></details>}
        {thinking && !message.reasoning && <p className="thinking">正在思考…</p>}
        {html && <div className="answer md" onClick={(e) => { const id = (e.target as HTMLElement).closest<HTMLElement>('.cite')?.dataset.block; if (id) onJump(id) }} dangerouslySetInnerHTML={{ __html: html }} />}
        {message.state === 'stopped' && <p className="muted">已停止</p>}
        {message.state === 'error' && <p className="error-text">{message.error ?? '回答失败。'}</p>}
      </div>
    </div>
  )
})

function ThreadCard({ thread, active, label, efforts, effort, onEffort, onActivate, onJump, onThreads, articleId, onError, measure, onExpand }: {
  thread: Thread; active: boolean; label: (id: string) => string | undefined; efforts: string[]; effort: string; onEffort: (value: string) => void
  onActivate: () => void; onJump: (id: string) => void; onThreads: Props['onThreads']; articleId: string; onError: (message: string) => void; measure?: (el: HTMLElement | null) => void
  /** Absent inside the popup itself. */
  onExpand?: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState('')
  const asked = thread.messages.some((m) => m.role === 'assistant')
  const streaming = thread.messages.some((m) => m.state === 'streaming')
  const last = thread.messages.at(-1)
  const call = (task: Promise<Thread | void | boolean>) => task.then((result) => { if (result && typeof result === 'object') onThreads(upsert(result)) }).catch((e) => onError(errorText(e)))
  const remove = () => api.deleteThread(articleId, thread.id).then((removed) => { if (removed) onThreads((rows) => rows.filter((row) => row.id !== thread.id)) }).catch((e) => onError(errorText(e)))
  const first = thread.messages.find((m) => m.role === 'user')
  const lastAnswer = [...thread.messages].reverse().find((m) => m.role === 'assistant')
  return (
    <div ref={measure} className={`thread${active ? ' active' : ''}${thread.uncertain ? ' uncertain' : ''}`} onClick={() => { if (!active) onActivate() }}
      onDoubleClick={(e) => { if (onExpand && !(e.target as HTMLElement).closest('textarea, button, .answer, .note-text')) onExpand() }}>
      {onExpand && <button className="expand" title="在中间的窗口里查看（双击卡片也可以）" aria-label="展开查看" onClick={(e) => { e.stopPropagation(); onExpand() }}><Maximize2 size={12} /></button>}
      {thread.anchor?.quote && <div className="quote" onClick={(e) => { e.stopPropagation(); onJump(thread.anchor!.block) }}>{clip(thread.anchor.quote, 160)}</div>}
      {thread.uncertain && <p className="muted">重新解析后无法确认原文位置</p>}
      {onExpand ? <>
        {/* On the reading page a card shows the questions only; the answer opens in the centred window. */}
        {(active ? thread.messages.filter((m) => m.role === 'user') : first ? [first] : []).map((message) => (
          <div className="question" key={message.id}>
            {editing && !asked && message === first ? <textarea className="edit" autoFocus value={editText} onClick={(e) => e.stopPropagation()} onChange={(e) => setEditText(e.target.value)} onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(false)
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && editText.trim()) { setEditing(false); call(api.editThread(articleId, thread.id, editText)) }
            }} /> : <p className={active ? 'note-text' : 'thread-preview'}>{active ? message.text : clip(message.text, 140)}</p>}
          </div>))}
        {!active && thread.messages.filter((m) => m.role === 'user').length > 1 && <p className="muted">另有 {thread.messages.filter((m) => m.role === 'user').length - 1} 条追问</p>}
        {lastAnswer && <button className={`answer-state ${lastAnswer.state ?? 'done'}`} onClick={(e) => { e.stopPropagation(); onExpand() }}>
          <MessageSquareText size={12} />{lastAnswer.state === 'streaming' ? '正在回答…' : lastAnswer.state === 'error' ? '回答失败 · 查看' : lastAnswer.state === 'stopped' ? '已停止 · 查看' : 'AI 已回复 · 查看回答'}
        </button>}
        {active && <div className="thread-tools">
          {streaming ? <button onClick={(e) => { e.stopPropagation(); call(api.stopThread(articleId, thread.id)) }}><Square size={12} />停止</button> : <>
            {!asked && <button className="ask-inline" onClick={(e) => { e.stopPropagation(); call(api.askThread(articleId, thread.id, effort)); onExpand() }}>问 AI</button>}
            {asked && <button onClick={(e) => { e.stopPropagation(); onExpand() }}>继续追问</button>}
            {!asked && <button title="编辑" onClick={(e) => { e.stopPropagation(); setEditText(first?.text ?? ''); setEditing(true) }}><Pencil size={12} /></button>}
          </>}
          <span className="spacer" />
          <button title="删除批注" onClick={(e) => { e.stopPropagation(); remove() }}><Trash2 size={12} /></button>
        </div>}
      </> : !active ? <>
        {first && <p className="thread-preview">{clip(first.text, 140)}</p>}
        {lastAnswer && <p className="thread-preview ai">{lastAnswer.state === 'streaming' ? '正在回答…' : lastAnswer.state === 'error' ? '回答失败' : clip(lastAnswer.text.replace(/\[b-[^\]]+\]/g, ''), 120)}</p>}
        {thread.messages.length > 2 && <p className="muted">共 {thread.messages.length} 条</p>}
      </> : <>
        {thread.messages.map((message) => message.role === 'user'
          ? <div className="msg me" key={message.id}><span className="avatar me">我</span><div className="msg-main"><div className="who">我<span>{time(message.at)}</span></div>
            {editing && !asked ? <textarea className="edit" autoFocus value={editText} onChange={(e) => setEditText(e.target.value)} onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(false)
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && editText.trim()) { setEditing(false); call(api.editThread(articleId, thread.id, editText)) }
            }} /> : <p className="note-text">{message.text}</p>}</div></div>
          : <Answer key={message.id} message={message} label={label} onJump={onJump} />)}
        <div className="thread-tools">
          {streaming ? <button onClick={() => call(api.stopThread(articleId, thread.id))}><Square size={12} />停止</button> : <>
            {!asked && <button className="ask-inline" onClick={() => call(api.askThread(articleId, thread.id, effort))}>问 AI</button>}
            {last?.role === 'assistant' && <button title="重新回答" onClick={() => call(api.regenerate(articleId, thread.id, effort))}><RotateCcw size={12} /></button>}
            {last?.role === 'assistant' && last.text && <button title="复制回答" onClick={() => void navigator.clipboard.writeText(last.text.replace(/\s?\[b-[^\]]+\]/g, ''))}><Copy size={12} /></button>}
            {!asked && <button title="编辑" onClick={() => { setEditText(first?.text ?? ''); setEditing(true) }}><Pencil size={12} /></button>}
          </>}
          <span className="spacer" />
          <button title="删除批注" onClick={remove}><Trash2 size={12} /></button>
        </div>
        {!streaming && <Composer placeholder={asked ? '追问…' : '补充笔记，或直接问 AI…'} efforts={efforts} effort={effort} onEffort={onEffort}
          onSubmit={async (text, ask) => { try { onThreads(upsert(await api.reply(articleId, thread.id, text, ask, effort))); return true } catch (e) { onError(errorText(e)); return false } }} />}
      </>}
    </div>
  )
}

export function Margin({ articleId, threads, blocks, container, layoutKey, active, onActive, draft, onDraft, onThreads, onJump, efforts, effort, onEffort, onError, onExpand }: Props) {
  const index = useMemo(() => new Map(blocks.map((block, i) => [block.id, i])), [blocks])
  const label = useLabels(blocks)
  const anchored = useMemo(() => threads.filter((t) => t.anchor && index.has(t.anchor.block)).sort((a, b) => index.get(a.anchor!.block)! - index.get(b.anchor!.block)! || a.created - b.created), [threads, index])
  const lost = threads.filter((t) => t.anchor && !index.has(t.anchor.block))
  const items = useMemo(() => {
    const rows: { key: string; block: string; thread?: Thread }[] = anchored.map((thread) => ({ key: thread.id, block: thread.anchor!.block, thread }))
    if (draft?.anchor && index.has(draft.anchor.block)) {
      const at = rows.findIndex((row) => index.get(row.block)! > index.get(draft.anchor!.block)!)
      rows.splice(at < 0 ? rows.length : at, 0, { key: 'draft', block: draft.anchor.block })
    }
    return rows
  }, [anchored, draft, index])
  const cards = useRef(new Map<string, HTMLElement>())
  const [tops, setTops] = useState<number[]>([])
  const activeKey = draft?.anchor ? 'draft' : active

  const layout = useCallback(() => {
    const root = container.current
    if (!root) return
    const base = root.getBoundingClientRect().top
    const desired = items.map((row) => { const el = document.getElementById(row.block); return el ? el.getBoundingClientRect().top - base : 0 })
    const heights = items.map((row) => cards.current.get(row.key)?.offsetHeight ?? 80)
    const next = placeCards(desired, heights, items.findIndex((row) => row.key === activeKey))
    setTops((prev) => prev.length === next.length && prev.every((v, i) => Math.abs(v - next[i]) < 1) ? prev : next)
  }, [container, items, activeKey])
  useLayoutEffect(layout, [layout, layoutKey, threads])
  useEffect(() => {
    const root = container.current
    if (!root) return
    const observer = new ResizeObserver(() => layout())
    observer.observe(root)
    for (const el of cards.current.values()) observer.observe(el)
    return () => observer.disconnect()
  }, [container, layout, items])
  const measure = (key: string) => (el: HTMLElement | null) => { if (el) cards.current.set(key, el); else cards.current.delete(key) }
  const create = async (anchor: Anchor | null, text: string, ask: boolean) => {
    try { const thread = await api.createThread(articleId, anchor, text, ask); onThreads(upsert(thread)); onDraft(null); onActive(thread.id); if (ask) onExpand(thread.id); return true }
    catch (e) { onError(errorText(e)); return false }
  }

  return (
    <div className="margin" onClick={() => onActive(null)}>
      {items.map((row, i) => (
        <div key={row.key} className="slot" style={{ top: tops[i] ?? 0 }} onClick={(e) => e.stopPropagation()}>
          {row.thread
            ? <ThreadCard thread={row.thread} active={active === row.key} label={label} efforts={efforts} effort={effort} onEffort={onEffort} measure={measure(row.key)}
              onActivate={() => { onDraft(null); onActive(row.key) }} onJump={onJump} onThreads={onThreads} articleId={articleId} onError={onError} onExpand={() => onExpand(row.key)} />
            : <div ref={measure('draft')} className="thread active draft">
              {draft?.anchor?.quote && <div className="quote">{clip(draft.anchor.quote, 160)}</div>}
              <Composer autoFocus placeholder="写下想法，或直接问 AI…" efforts={efforts} effort={effort} onEffort={onEffort}
                onSubmit={(text, ask) => create(draft!.anchor, text, ask)} onCancel={() => onDraft(null)} />
            </div>}
        </div>
      ))}
      {lost.length > 0 && <div className="margin-lost" onClick={(e) => e.stopPropagation()}>
        <h4>未能确认原文位置的批注</h4>
        {lost.map((thread) => <ThreadCard key={thread.id} thread={thread} active={active === thread.id} label={label} efforts={efforts} effort={effort} onEffort={onEffort}
          onActivate={() => onActive(thread.id)} onJump={onJump} onThreads={onThreads} articleId={articleId} onError={onError} onExpand={() => onExpand(thread.id)} />)}
      </div>}
    </div>
  )
}

/** Questions about the whole article, opened from the toolbar; they have no anchor in the text. */
export function GeneralPanel({ articleId, threads, blocks, active, onActive, onThreads, onJump, efforts, effort, onEffort, onError, onExpand, onClose }: Pick<Props, 'articleId' | 'threads' | 'blocks' | 'active' | 'onActive' | 'onThreads' | 'onJump' | 'efforts' | 'effort' | 'onEffort' | 'onError' | 'onExpand'> & { onClose: () => void }) {
  const general = threads.filter((t) => !t.anchor)
  const label = useLabels(blocks)
  const create = async (text: string, ask: boolean) => {
    try { const thread = await api.createThread(articleId, null, text, ask); onThreads(upsert(thread)); onActive(thread.id); if (ask) onExpand(thread.id); return true }
    catch (e) { onError(errorText(e)); return false }
  }
  return (
    <div className="general-panel">
      <header><strong>关于全文</strong><span className="meta">{general.length ? `${general.length} 条` : '不针对某一段的问题'}</span><button className="icon" title="关闭" onClick={onClose}><X size={14} /></button></header>
      <div className="general-list">
        {general.map((thread) => <ThreadCard key={thread.id} thread={thread} active={active === thread.id} label={label} efforts={efforts} effort={effort} onEffort={onEffort}
          onActivate={() => onActive(thread.id)} onJump={onJump} onThreads={onThreads} articleId={articleId} onError={onError} onExpand={() => onExpand(thread.id)} />)}
        <div className="thread draft"><Composer autoFocus={!general.length} placeholder="关于整篇论文的问题，例如：这篇论文的核心贡献是什么？" efforts={efforts} effort={effort} onEffort={onEffort} onSubmit={create} /></div>
      </div>
    </div>
  )
}

/**
 * One thread in a centred window: the anchored paragraph and its translation for context, then the whole
 * exchange at reading size. It stays live while an answer streams, because it renders from the same state.
 */
export function ThreadDialog({ thread, blocks, translations, articleId, efforts, effort, onEffort, onThreads, onJump, onError, onClose }: {
  thread: Thread; blocks: Block[]; translations: Record<string, string>; articleId: string; efforts: string[]; effort: string
  onEffort: (value: string) => void; onThreads: Props['onThreads']; onJump: (id: string) => void; onError: (message: string) => void; onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const label = useLabels(blocks)
  useEffect(() => { dialog.current?.showModal(); body.current?.focus() }, [])
  const index = thread.anchor ? blocks.findIndex((b) => b.id === thread.anchor!.block) : -1
  const block = index >= 0 ? blocks[index] : undefined
  let section: string | undefined
  for (let i = index; i >= 0; i--) if (blocks[i].kind === 'heading') { section = blocks[i].text; break }
  const jump = (id: string) => { onClose(); setTimeout(() => onJump(id)) }
  // Figures and tables show their caption only: the dialog is for reading the exchange, not the figure.
  const sourceHtml = useMemo(() => !block ? '' : block.kind === 'figure' || block.kind === 'table' ? renderTranslation(block, block.caption ?? block.text) : renderBlock(block, articleId, {}), [block, articleId])
  const transHtml = useMemo(() => block && translations[block.id] ? renderTranslation(block, translations[block.id]) : '', [block, translations])
  return (
    <dialog ref={dialog} className="thread-dialog" onClose={onClose} onClick={(e) => { if (e.target === dialog.current) onClose() }}>
      <header>
        <div className="where"><strong>{thread.anchor ? section ?? '批注' : '关于全文'}</strong>{block && <span className="meta">{label(block.id)}</span>}</div>
        {block && <button className="tbtn" onClick={() => jump(block.id)}><CornerDownLeft size={13} />回到原文</button>}
        <button className="icon" title="关闭 (Esc)" onClick={onClose}><X size={15} /></button>
      </header>
      <div className="dialog-body" ref={body} tabIndex={-1}>
        {block && <section className="context">
          {thread.anchor?.quote && <p className="context-quote"><mark>{clip(thread.anchor.quote, 400)}</mark></p>}
          <div className="context-source" dangerouslySetInnerHTML={{ __html: sourceHtml }} />
          {translations[block.id] && <div className="context-trans" dangerouslySetInnerHTML={{ __html: transHtml }} />}
        </section>}
        {thread.uncertain && <p className="muted">重新解析后无法确认原文位置</p>}
        <ThreadCard thread={{ ...thread, anchor: thread.anchor ? { block: thread.anchor.block } : null }} active label={label} efforts={efforts} effort={effort} onEffort={onEffort}
          onActivate={() => {}} onJump={jump} onThreads={onThreads} articleId={articleId} onError={onError} />
      </div>
    </dialog>
  )
}
