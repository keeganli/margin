import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MessageSquare, Plus, Sparkles } from 'lucide-react'
import type { Mark } from '../../shared/articles'
import type { Block } from '../../shared/blocks'
import type { TranslationView } from '../../shared/settings'
import { applyMarks, renderBlock, renderTranslation } from './render'

type Props = {
  block: Block; articleId: string; assets: Record<string, string>; marks: Mark[]
  translation?: string; view: TranslationView
  /** AI section guide, shown under headings. */
  guide?: string; guidesCollapsed: boolean
  /** Annotation threads anchored here; shown as a marker when the margin is closed. */
  threads: number; marginOpen: boolean
  onAnnotate: (block: string) => void
  onShowThreads: (block: string) => void
}

// Blocks that keep the full page width in side-by-side mode; only their caption is translated.
const wide = new Set<Block['kind']>(['figure', 'table', 'math', 'code', 'refs'])

export const BlockView = memo(function BlockView({ block, articleId, assets, marks, translation, view, guide, guidesCollapsed, threads, marginOpen, onAnnotate, onShowThreads }: Props) {
  const body = useRef<HTMLDivElement>(null)
  const html = useMemo(() => renderBlock(block, articleId, assets), [block, articleId, assets])
  const translated = useMemo(() => translation ? renderTranslation(block, translation) : '', [block, translation])
  const pair = view === 'parallel' && !wide.has(block.kind) && !block.meta && Boolean(translation)
  const [guideOpen, setGuideOpen] = useState<boolean | null>(null)
  useLayoutEffect(() => {
    const element = body.current
    if (!element) return
    element.innerHTML = html
    applyMarks(element, marks)
  }, [html, marks, pair]) // the body element is re-created when switching to/from side-by-side

  const showTranslation = view !== 'original' && Boolean(translated)
  const only = view === 'translation' && translated && !wide.has(block.kind)
  const original = <div ref={body} className={`body ${block.kind}${block.meta ? ' meta' : ''}`} hidden={Boolean(only)} />
  const trans = showTranslation ? (block.kind === 'heading'
    ? <div className={`trans heading-trans depth-${block.depth ?? 1}`} lang="zh" dangerouslySetInnerHTML={{ __html: translated }} />
    : <div className={`trans ${block.kind}`} lang="zh" dangerouslySetInnerHTML={{ __html: translated }} />) : null
  const open = guideOpen ?? !guidesCollapsed
  return (
    <section className={`block kind-${block.kind}${block.kind === 'heading' ? ` depth-${block.depth ?? 1}` : ''}${pair ? ' pair' : ''}${only ? ' only-trans' : ''}${view === 'translation' && translated && wide.has(block.kind) ? ' hide-cap' : ''}`} id={block.id} data-block={block.id}>
      {pair ? <div className="pair-row">{original}{trans}</div> : <>{original}{trans}</>}
      {guide && (open
        ? <aside className="guide"><span className="guide-tag"><Sparkles size={11} />AI 导读</span><p>{guide}</p><button onClick={() => setGuideOpen(false)}>收起</button></aside>
        : <button className="guide-pill" onClick={() => setGuideOpen(true)}><Sparkles size={11} />AI 导读</button>)}
      <button className="add-note" title="在这一段批注" aria-label="在这一段批注" onClick={() => onAnnotate(block.id)}><Plus size={15} /></button>
      {threads > 0 && !marginOpen && <button className="thread-marker" title={`${threads} 条批注`} onClick={() => onShowThreads(block.id)}><MessageSquare size={13} />{threads > 1 ? threads : ''}</button>}
    </section>
  )
})
