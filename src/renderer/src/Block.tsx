import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Bot, MessagesSquare, Pencil, Plus, Trash2 } from 'lucide-react'
import type { ArticleNote, Mark } from '../../shared/articles'
import type { Block } from '../../shared/blocks'
import type { TranslationView } from '../../shared/settings'
import { applyMarks, renderBlock, renderTranslation } from './render'

type Props = {
  block: Block; articleId: string; assets: Record<string, string>; marks: Mark[]; notes: ArticleNote[]
  composing: boolean; collapsed: boolean; busy: ReadonlySet<string>
  /** Translated text, if any; `pending` shows a placeholder while the article is being translated. */
  translation?: string; view: TranslationView; pending: boolean
  onCompose: (block: string | null) => void
  onSave: (block: string, body: string, noteId?: string) => Promise<boolean>
  onDelete: (note: ArticleNote) => void
  onExplain: (note: ArticleNote) => void
  onContinue: (note: ArticleNote) => void
}

// Blocks that keep the full page width in side-by-side mode; only their caption is translated.
const wide = new Set<Block['kind']>(['figure', 'table', 'math', 'code', 'refs'])

export const BlockView = memo(function BlockView({ block, articleId, assets, marks, notes, composing, collapsed, busy, translation, view, pending, onCompose, onSave, onDelete, onExplain, onContinue }: Props) {
  const body = useRef<HTMLDivElement>(null)
  const html = useMemo(() => renderBlock(block, articleId, assets), [block, articleId, assets])
  const translated = useMemo(() => translation ? renderTranslation(block, translation) : '', [block, translation])
  const pair = view === 'parallel' && !wide.has(block.kind) && !block.meta && Boolean(translation || pending)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [expanded, setExpanded] = useState(false)
  useLayoutEffect(() => {
    const element = body.current
    if (!element) return
    element.innerHTML = html
    applyMarks(element, marks)
  }, [html, marks, pair]) // the body element is re-created when switching to/from side-by-side
  const open = composing || editing !== null
  const close = () => { setEditing(null); setDraft(''); onCompose(null) }
  const submit = async () => { if (draft.trim() && await onSave(block.id, draft, editing ?? undefined)) close() }
  const showNotes = !collapsed || expanded || open
  const showTranslation = view !== 'original' && (translated || (pending && view === 'parallel' && !wide.has(block.kind) && !block.meta))
  const only = view === 'translation' && translated && !wide.has(block.kind)
  const original = <div ref={body} className={`body ${block.kind}${block.meta ? ' meta' : ''}`} hidden={Boolean(only)} />
  const trans = showTranslation ? (block.kind === 'heading'
    ? <div className={`trans heading-trans depth-${block.depth ?? 1}`} lang="zh" dangerouslySetInnerHTML={{ __html: translated || '…' }} />
    : <div className={`trans ${block.kind}${translated ? '' : ' waiting'}`} lang="zh" dangerouslySetInnerHTML={{ __html: translated || '<p>翻译中…</p>' }} />) : null
  return (
    <section className={`block kind-${block.kind}${block.kind === 'heading' ? ` depth-${block.depth ?? 1}` : ''}${pair ? ' pair' : ''}${only ? ' only-trans' : ''}${view === 'translation' && translated && wide.has(block.kind) ? ' hide-cap' : ''}`} id={block.id} data-block={block.id}>
      {pair ? <div className="pair-row">{original}{trans}</div> : <>{original}{trans}</>}
      {notes.length > 0 && collapsed && !open && (
        <button className="notes-toggle" onClick={() => setExpanded(!expanded)}>{expanded ? '收起笔记' : `${notes.length} 条笔记`}</button>
      )}
      {showNotes && notes.map((note) => editing === note.id ? null : (
        <div className="note" key={note.id}>
          {note.body && <p>{note.body}</p>}
          {note.answer && <div className="answer"><Bot size={13} /><p>{note.answer}</p></div>}
          <div className="note-actions">
            <button title="编辑" onClick={() => { setEditing(note.id); setDraft(note.body) }}><Pencil size={13} /></button>
            <button title="删除" onClick={() => onDelete(note)}><Trash2 size={13} /></button>
            {/^@agent\b/i.test(note.body) && <button disabled={busy.has(note.id)} onClick={() => onExplain(note)}>{busy.has(note.id) ? '讲解中…' : note.answer ? '重新讲解' : '讲解'}</button>}
            {note.answer && <button title="带着这一段和问答开始新对话" onClick={() => onContinue(note)}><MessagesSquare size={13} />在对话中继续</button>}
          </div>
        </div>
      ))}
      {open ? (
        <div className="editor">
          <textarea autoFocus value={draft} maxLength={20000} placeholder="写下感悟，或用 @agent 开头请它讲解这一段（⌘↩ 保存）" onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit(); if (e.key === 'Escape') close() }} />
          <div><button className="primary" disabled={!draft.trim()} onClick={() => void submit()}>保存</button><button onClick={close}>取消</button></div>
        </div>
      ) : <button className="add-note" title="在这一段下写笔记" onClick={() => onCompose(block.id)}><Plus size={15} /></button>}
    </section>
  )
})
