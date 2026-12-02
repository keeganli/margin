import { forwardRef, lazy, Suspense, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Baseline, Bold, ChevronDown, ChevronUp, Copy, Eraser, FileText, Highlighter, Link, MessageSquarePlus, MessageSquareText, Quote, Underline, X } from 'lucide-react'
import { markColors, type Article, type ArticleContent, type ArticleNote, type MarkColor, type MarkKind, type Mark, type Translations } from '../../shared/articles'
import { blockSource, pdfPage, type Block } from '../../shared/blocks'
import type { Reference } from '../../shared/chat'
import type { TranslationView } from '../../shared/settings'
import { units } from '../../shared/translate'
import { api, errorText } from './api'
import { BlockView } from './Block'
import { Lightbox, type Gallery } from './Lightbox'
import { useReadingPosition } from './useReadingPosition'
import type { ReadingAnchor, ReadingPosition } from '../../shared/reading-position'

type Pending = { block: string; start: number; end: number; text: string; x: number; y: number; markable: boolean }
type Menu = { x: number; y: number; selection: Pending | null; block: string | null }
export type ReaderHandle = { find(): void; position(): ReadingAnchor | undefined; restore(anchor: ReadingAnchor): void; scrollTo(blockId: string): boolean }
type Props = {
  articleId: string
  article: Article
  initialScroll?: ReadingPosition
  onScrollPosition?: (anchor: ReadingAnchor) => void
  content: ArticleContent
  blocks: Block[]
  notesCollapsed: boolean
  translations: Translations
  view: TranslationView
  translating: boolean
  onChange: (update: (content: ArticleContent) => ArticleContent) => void
  onQuote: (ref: Reference, ask: boolean) => void
  onContinue: (note: ArticleNote) => void
  onError: (message: string) => void
}

const emptyMarks: Mark[] = [], emptyNotes: ArticleNote[] = []
function groupBy<T extends { block: string }>(rows: T[]) {
  const map = new Map<string, T[]>()
  for (const row of rows) map.set(row.block, [...(map.get(row.block) ?? []), row])
  return map
}
/** Titles such as product names often come back unchanged; showing them twice adds nothing. */
const sameText = (block: Block, translation?: string) => Boolean(translation) &&
  translation!.replace(/\s+/g, ' ').trim() === (block.kind === 'heading' ? block.text : block.kind === 'figure' || block.kind === 'table' ? block.caption ?? '' : block.md).replace(/\s+/g, ' ').trim()
const colorNames: Record<MarkColor, string> = { yellow: '黄', green: '绿', blue: '蓝', pink: '粉', purple: '紫', red: '红' }
const highlights = typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : null
const PdfPreview = lazy(() => import('./PdfPreview'))

export const Reader = forwardRef<ReaderHandle, Props>(function Reader({ articleId, article, initialScroll, onScrollPosition, content, blocks, notesCollapsed, translations, view, translating, onChange, onQuote, onContinue, onError }, ref) {
  const scroller = useRef<HTMLDivElement>(null)
  const [activeBlock, setActiveBlock] = useState<string | null>(null)
  const reading = useReadingPosition(scroller, initialScroll, (anchor) => { setActiveBlock(anchor.blockId); onScrollPosition?.(anchor) })
  useLayoutEffect(() => { reading.reflow() }, [blocks, view, translations, notesCollapsed])
  const [pdf, setPdf] = useState<{ page: number; length: number } | null>(null)
  const [sourceBusy, setSourceBusy] = useState(false)
  const [sourceCopied, setSourceCopied] = useState(false)
  const ids = useMemo(() => new Map(blocks.map((block) => [block.id, block])), [blocks])
  const pageAt = (block?: Block) => article.format === 'html' ? undefined : pdfPage(block)
  const currentPage = pageAt(activeBlock ? ids.get(activeBlock) : blocks[0])
  const openOriginal = async (page?: number) => {
    setSourceBusy(true)
    try {
      const source = await api.originalSource(articleId)
      if (source.kind === 'url') { await api.copyOriginalUrl(articleId); setSourceCopied(true) }
      else if (source.kind === 'missing') onError('找不到原始 PDF 的本地副本。')
      else if (page === undefined) onError('这一段没有可靠的 PDF 页码，未猜测页数。')
      else setPdf({ page, length: source.length })
    } catch (error) { onError(errorText(error)) }
    finally { setSourceBusy(false) }
  }
  const [pending, setPending] = useState<Pending | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [lastColor, setLastColor] = useState<{ highlight: MarkColor; text: MarkColor }>({ highlight: 'yellow', text: 'red' })
  const [compose, setCompose] = useState<string | null>(null)
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const [find, setFind] = useState<{ query: string; index: number; count: number } | null>(null)
  const findInput = useRef<HTMLInputElement>(null)
  const matches = useRef<Range[]>([])
  const [gallery, setGallery] = useState<Gallery | null>(null)
  const translatable = useMemo(() => new Set(units(blocks).map((u) => u.id)), [blocks])
  const marksBy = useMemo(() => groupBy(content.marks), [content.marks])
  const damagedBlock = useMemo(() => blocks.find((block) => blockSource(block).includes('\uFFFD')), [blocks])

  // Size figures from their pixel size relative to a full-width figure (~950 px in MinerU crops), so
  // small inline graphics stay small and large figures fill the page without being upscaled.
  useEffect(() => {
    const root = scroller.current
    if (!root) return
    const fit = (image: HTMLImageElement) => {
      if (!image.naturalWidth || !image.closest('.fig')) return
      const page = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page')) || 760
      const scale = Math.min(1.2, Math.max(0.5, page / 950))
      image.style.width = `${Math.max(48, Math.round(image.naturalWidth * scale))}px`
    }
    const onLoad = (event: Event) => { if (event.target instanceof HTMLImageElement) fit(event.target) }
    root.addEventListener('load', onLoad, true)
    root.querySelectorAll<HTMLImageElement>('.fig img').forEach((image) => { if (image.complete) fit(image) })
    return () => root.removeEventListener('load', onLoad, true)
  }, [blocks, view])
  const onClick = (event: React.MouseEvent) => {
    const image = (event.target as HTMLElement).closest<HTMLImageElement>('.fig img, .body img')
    if (!image || window.getSelection()?.toString()) return
    const figure = image.closest('figure') ?? image.parentElement!
    const images = [...figure.querySelectorAll<HTMLImageElement>('img')]
    setGallery({
      images: images.map((img) => ({ src: img.src, label: img.closest('.panel')?.querySelector('.panel-label')?.textContent ?? undefined })),
      index: Math.max(0, images.indexOf(image)),
      caption: view === 'translation' && figure.closest('.block')?.querySelector('.trans') ? undefined : figure.querySelector('figcaption')?.textContent ?? undefined,
      translation: view === 'original' ? undefined : figure.closest('.block')?.querySelector(':scope > .trans')?.textContent ?? undefined,
    })
  }
  const notesBy = useMemo(() => groupBy(content.notes.filter((note) => !note.uncertain)), [content.notes])
  const unplaced = content.notes.filter((note) => note.uncertain || !ids.has(note.block))

  const scrollTo = (blockId: string) => {
    const root = scroller.current
    const element = root && reading.elementFor(root, blockId)
    if (!element) return false
    reading.restore({ blockId, offset: 0, ratio: 0 }, true)
    element.classList.remove('flash'); void element.offsetWidth; element.classList.add('flash')
    return true
  }
  useImperativeHandle(ref, () => ({
    find: () => { setFind((f) => f ?? { query: window.getSelection()?.toString().trim().slice(0, 100) ?? '', index: 0, count: 0 }); setTimeout(() => findInput.current?.select()) },
    scrollTo, position: reading.capture, restore: reading.restore,
  }))
  useEffect(() => { setPending(null); setMenu(null); setCompose(null); setFind(null) }, [articleId])

  // In-article search with the CSS Custom Highlight API: no DOM changes, so marks and selection offsets stay intact.
  useEffect(() => {
    highlights?.delete('find'); highlights?.delete('find-current')
    matches.current = []
    const needle = find?.query.trim().toLowerCase()
    const root = scroller.current?.querySelector('article')
    if (!needle || !root) { if (find && find.count) setFind({ ...find, count: 0, index: 0 }); return }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (node) => node.parentElement?.closest('.body:not([hidden]), .note, .trans') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT })
    for (let node = walker.nextNode(); node && matches.current.length < 2000; node = walker.nextNode()) {
      const text = (node.textContent ?? '').toLowerCase()
      for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
        const range = new Range(); range.setStart(node, at); range.setEnd(node, at + needle.length); matches.current.push(range)
      }
    }
    if (highlights && matches.current.length) highlights.set('find', new Highlight(...matches.current))
    if (find && find.count !== matches.current.length) setFind({ ...find, count: matches.current.length, index: Math.min(find.index, Math.max(0, matches.current.length - 1)) })
    return () => { highlights?.delete('find'); highlights?.delete('find-current') }
  }, [find?.query, content, blocks, view, translations]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const range = matches.current[find?.index ?? -1]
    highlights?.delete('find-current')
    if (!range || !find) return
    highlights?.set('find-current', new Highlight(range))
    const box = range.getBoundingClientRect(), view = scroller.current!.getBoundingClientRect()
    if (box.top < view.top + 60 || box.bottom > view.bottom - 60) scroller.current!.scrollTop += box.top - view.top - view.height / 3
  }, [find?.index, find?.count]) // eslint-disable-line react-hooks/exhaustive-deps
  const step = (delta: number) => setFind((f) => f && f.count ? { ...f, index: (f.index + delta + f.count) % f.count } : f)

  /** The current selection if it lies inside one block; offsets are only valid (`markable`) inside the original text. */
  const readSelection = (): Pending | null => {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null
    const range = selection.getRangeAt(0)
    const element = (node: Node) => node instanceof Element ? node : node.parentElement
    const section = element(range.startContainer)?.closest<HTMLElement>('[data-block]')
    if (!section || section !== element(range.endContainer)?.closest('[data-block]') || element(range.startContainer)?.closest('.note, .editor')) return null
    const text = range.toString().slice(0, 8000)
    if (!text.trim()) return null
    const rect = range.getBoundingClientRect()
    const base = { block: section.dataset.block!, text, x: rect.left + rect.width / 2, y: rect.top }
    const body = element(range.startContainer)?.closest<HTMLElement>('[data-block] .body')
    if (!body || body !== element(range.endContainer)?.closest('[data-block] .body')) return { ...base, start: 0, end: 0, markable: false }
    const measure = (node: Node, offset: number) => { const r = document.createRange(); r.selectNodeContents(body); r.setEnd(node, offset); return r.toString().length }
    const start = measure(range.startContainer, range.startOffset), end = measure(range.endContainer, range.endOffset)
    return end > start ? { ...base, start, end, markable: true } : { ...base, start: 0, end: 0, markable: false }
  }
  const onSelect = () => { if (!menu) setPending(readSelection()) }
  const onContextMenu = (event: React.MouseEvent) => {
    const section = (event.target as HTMLElement).closest<HTMLElement>('[data-block]')
    if ((event.target as HTMLElement).closest('textarea, input, .note')) return
    event.preventDefault()
    const selection = readSelection()
    setPending(null)
    // Keep the menu inside the window.
    const x = Math.min(event.clientX, window.innerWidth - 280), y = Math.min(event.clientY, window.innerHeight - (selection?.markable ? 360 : 200))
    setMenu({ x, y, selection, block: selection?.block ?? section?.dataset.block ?? null })
  }
  useEffect(() => {
    if (!menu) return
    const close = (event: Event) => { if (!(event.target instanceof Element && event.target.closest('.ctx'))) setMenu(null) }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(null) }
    window.addEventListener('mousedown', close, true); window.addEventListener('keydown', onKey); window.addEventListener('blur', () => setMenu(null), { once: true })
    return () => { window.removeEventListener('mousedown', close, true); window.removeEventListener('keydown', onKey) }
  }, [menu])
  const done = () => { setPending(null); setMenu(null); window.getSelection()?.removeAllRanges() }
  const attempt = (task: () => Promise<void>) => { task().catch((e) => onError(errorText(e))) }
  const applyMark = (target: Pending | null, kind: MarkKind, color?: MarkColor) => {
    if (!target?.markable) return
    const { block, start, end, text } = target
    if (color) setLastColor(kind === 'color' ? { ...lastColor, text: color } : { ...lastColor, highlight: color })
    done()
    attempt(async () => { const marks = await api.mark(articleId, { block, start, end, kind, text, ...(color ? { color } : {}) }); onChange((c) => ({ ...c, marks })) })
  }
  const clearMarks = (target: Pending | null) => {
    if (!target?.markable) return
    const { block, start, end } = target
    done()
    attempt(async () => { const marks = await api.unmark(articleId, block, start, end); onChange((c) => ({ ...c, marks })) })
  }
  const overlaps = (target: Pending | null) => Boolean(target?.markable && (marksBy.get(target.block) ?? []).some((m) => m.start < target.end && m.end > target.start))
  const quote = (target: Pending, ask: boolean) => {
    const equation = ask && blocks.some((block) => block.id === target.block && block.kind === 'math')
    onQuote(equation ? { kind: 'block', articleId, blockId: target.block } : { kind: 'quote', articleId, blockId: target.block, text: target.text }, ask)
    done()
  }
  const blockText = (id: string) => document.getElementById(id)?.querySelector('.body')?.textContent?.trim() ?? ''

  const explain = useCallback((note: ArticleNote) => {
    setBusy((s) => new Set(s).add(note.id))
    api.explain(articleId, note.id)
      .then((updated) => onChange((c) => ({ ...c, notes: c.notes.map((n) => n.id === updated.id ? updated : n) })))
      .catch((e) => onError(errorText(e)))
      .finally(() => setBusy((s) => { const next = new Set(s); next.delete(note.id); return next }))
  }, [articleId, onChange, onError])
  const save = useCallback(async (block: string, body: string, noteId?: string) => {
    try {
      const note = await api.saveNote(articleId, block, body, noteId)
      onChange((c) => ({ ...c, notes: c.notes.some((n) => n.id === note.id) ? c.notes.map((n) => n.id === note.id ? note : n) : [...c.notes, note] }))
      if (/^@agent\b/i.test(note.body) && note.answer === undefined) explain(note)
      return true
    } catch (e) { onError(errorText(e)); return false }
  }, [articleId, onChange, onError, explain])
  const remove = useCallback((note: ArticleNote) => {
    if (!window.confirm('删除这条笔记？')) return
    api.deleteNote(articleId, note.id).then(() => onChange((c) => ({ ...c, notes: c.notes.filter((n) => n.id !== note.id) }))).catch((e) => onError(errorText(e)))
  }, [articleId, onChange, onError])

  return (
    <div className="reader">
      <div className="reader-source">
        {article.source === 'url' ? <>
          {currentPage !== undefined && <span>原 PDF 第 {currentPage} 页（文件页序）</span>}
          <button disabled={sourceBusy} onClick={() => void openOriginal()}><Link size={13} />复制来源链接</button>
          {sourceCopied && <span role="status">已复制</span>}
        </> : <>
          <button disabled={sourceBusy} onClick={() => void openOriginal(currentPage)}><FileText size={13} />{currentPage === undefined ? '原 PDF · 无可靠页码' : `原 PDF 第 ${currentPage} 页`}</button>
          {currentPage !== undefined && <span>文件页序</span>}
        </>}
      </div>
      {damagedBlock && <div className="parsed-note" role="status"><span>解析原文含替代字符「�」，公式或符号请对照原 PDF。</span><button onClick={() => scrollTo(damagedBlock.id)}>定位首处</button></div>}
      {find && (
        <div className="findbar" role="search">
          <input ref={findInput} autoFocus value={find.query} placeholder="在文章中查找" onChange={(e) => setFind({ query: e.target.value, index: 0, count: find.count })}
            onKeyDown={(e) => { if (e.key === 'Enter') step(e.shiftKey ? -1 : 1); if (e.key === 'Escape') setFind(null) }} />
          <span className="count">{find.query.trim() ? (find.count ? `${find.index + 1} / ${find.count}` : '无结果') : ''}</span>
          <button title="上一个 (⇧↩)" disabled={!find.count} onClick={() => step(-1)}><ChevronUp size={14} /></button>
          <button title="下一个 (↩)" disabled={!find.count} onClick={() => step(1)}><ChevronDown size={14} /></button>
          <button title="关闭 (Esc)" onClick={() => setFind(null)}><X size={14} /></button>
        </div>
      )}
      <div className="reading" ref={scroller} onMouseUp={() => setTimeout(onSelect)} onKeyUp={onSelect} onClick={onClick} onContextMenu={onContextMenu} onScroll={() => { reading.scroll(); if (pending) setPending(null); if (menu) setMenu(null) }}>
        <article className={`view-${view}`}>{blocks.map((b) => (
          <BlockView key={b.id} block={b} articleId={articleId} assets={content.assets}
            marks={marksBy.get(b.id) ?? emptyMarks} notes={notesBy.get(b.id) ?? emptyNotes}
            composing={compose === b.id} collapsed={notesCollapsed} busy={busy}
            translation={sameText(b, translations[b.id]) ? undefined : translations[b.id]} view={view} pending={translating && translatable.has(b.id) && !translations[b.id]}
            onCompose={setCompose} onSave={save} onDelete={remove} onExplain={explain} onContinue={onContinue} />))}
        </article>
        {unplaced.length > 0 && <section className="unplaced-notes" aria-label="未定位笔记">
          <h3>未能确认原文位置的笔记</h3>
          {unplaced.map((note) => <div className="note" key={note.id}>
            {note.evidence?.excerpt && <details><summary>查看保存的摘录</summary><blockquote>{note.evidence.excerpt}</blockquote></details>}
            {note.body && <p>{note.body}</p>}
            {note.answer && <div className="answer"><strong>AI 回答</strong><p>{note.answer}</p></div>}
            <button onClick={() => remove(note)}>删除笔记</button>
          </div>)}
        </section>}
      </div>
      {pdf && <Suspense fallback={<div className="toast" role="status">正在加载 PDF 预览…</div>}>
        <PdfPreview articleId={articleId} initialPage={pdf.page} length={pdf.length} onClose={() => setPdf(null)} />
      </Suspense>}
      {gallery && <Lightbox gallery={gallery} onClose={() => setGallery(null)} />}
      {pending && !menu && (
        <div className="float" style={{ left: pending.x, top: pending.y }} onMouseDown={(e) => e.preventDefault()}>
          {pending.markable && <>
            <button title="加粗" onClick={() => applyMark(pending, 'bold')}><Bold size={14} /></button>
            <button title="划线" onClick={() => applyMark(pending, 'underline')}><Underline size={14} /></button>
            <button title="高亮（右键可选颜色）" onClick={() => applyMark(pending, 'highlight', lastColor.highlight)}><Highlighter size={14} /><i className={`dot hl-${lastColor.highlight}`} /></button>
            {overlaps(pending) && <button title="清除选区内的标记" onClick={() => clearMarks(pending)}><Eraser size={14} /></button>}
            <span className="sep" />
          </>}
          <button title="在这一段写笔记" onClick={() => { setCompose(pending.block); done() }}><MessageSquareText size={14} /></button>
          <button title="引用到对话（附同节相邻原文）" onClick={() => quote(pending, false)}><Quote size={14} /></button>
          <button title="问 Agent" onClick={() => quote(pending, true)}><MessageSquarePlus size={14} /></button>
        </div>
      )}
      {menu && (
        <div className="ctx" role="menu" style={{ left: menu.x, top: menu.y }} onMouseDown={(e) => e.preventDefault()}>
          {menu.selection ? <>
            <button role="menuitem" onClick={() => { void navigator.clipboard.writeText(menu.selection!.text); done() }}><Copy size={14} />复制<kbd>⌘C</kbd></button>
            {menu.selection.markable && <>
              <hr />
              <button role="menuitem" onClick={() => applyMark(menu.selection, 'bold')}><Bold size={14} />加粗</button>
              <button role="menuitem" onClick={() => applyMark(menu.selection, 'underline')}><Underline size={14} />划线</button>
              <div className="ctx-colors"><span><Highlighter size={14} />高亮</span>{markColors.map((color) => (
                <button key={color} role="menuitem" title={`高亮：${colorNames[color]}`} className={`swatch hl-${color}`} onClick={() => applyMark(menu.selection, 'highlight', color)} />))}</div>
              <div className="ctx-colors"><span><Baseline size={14} />文字颜色</span>{markColors.map((color) => (
                <button key={color} role="menuitem" title={`文字：${colorNames[color]}`} className={`swatch tc tc-${color}`} onClick={() => applyMark(menu.selection, 'color', color)}>A</button>))}</div>
              {overlaps(menu.selection) && <button role="menuitem" onClick={() => clearMarks(menu.selection)}><Eraser size={14} />清除标记</button>}
            </>}
            <hr />
            <button role="menuitem" onClick={() => { setCompose(menu.selection!.block); done() }}><MessageSquareText size={14} />写笔记</button>
            <button role="menuitem" onClick={() => quote(menu.selection!, false)}><Quote size={14} />引用到对话</button>
            <button role="menuitem" onClick={() => quote(menu.selection!, true)}><MessageSquarePlus size={14} />问 Agent</button>
          </> : menu.block ? <>
            <button role="menuitem" onClick={() => { setCompose(menu.block); done() }}><MessageSquareText size={14} />在这一段写笔记</button>
            <button role="menuitem" onClick={() => { onQuote({ kind: 'block', articleId, blockId: menu.block! }, false); done() }}><Quote size={14} />引用这一段及同节上下文</button>
            <button role="menuitem" onClick={() => { onQuote({ kind: 'block', articleId, blockId: menu.block! }, true); done() }}><MessageSquarePlus size={14} />带同节上下文提问</button>
            <hr />
            <button role="menuitem" onClick={() => { void navigator.clipboard.writeText(blockText(menu.block!)); done() }}><Copy size={14} />复制这一段</button>
          </> : <p className="empty">选中文字后右键可加粗、划线、高亮</p>}
          {menu.block && (article.url || pageAt(ids.get(menu.block)) !== undefined) && <>
            <hr /><button role="menuitem" disabled={sourceBusy} onClick={() => { setMenu(null); void openOriginal(pageAt(ids.get(menu.block!))) }}>
              <FileText size={14} />{article.url ? '复制来源链接' : `原 PDF 第 ${pageAt(ids.get(menu.block))} 页`}
            </button>
          </>}
        </div>
      )}
    </div>
  )
})
