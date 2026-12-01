import { useEffect, useRef, useState } from 'react'
import { FileText, FolderOpen, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import type { Article } from '../../shared/articles'
import type { Project, ProjectInput } from '../../shared/projects'
import { errorText } from './api'

export function ProjectHome({ project, articles, onOpen, onEdit, onDelete }: {
  project: Project; articles: Article[]; onOpen: (id: string) => void; onEdit: () => void; onDelete: () => void
}) {
  return <section className="project-home">
    <div className="project-heading"><FolderOpen size={24} /><h1>{project.name}</h1></div>
    <p className="project-meta">{articles.length} 篇文章 · 同一篇可以加入多个项目，笔记仍保存在原文章中。</p>
    <div className="project-actions">
      <button onClick={onEdit}><Pencil size={14} />编辑项目</button>
      <button onClick={onDelete}><Trash2 size={14} />删除项目</button>
    </div>
    <div className="project-papers">{articles.map((article) => (
      <button key={article.id} disabled={article.status !== 'ready'} onClick={() => onOpen(article.id)}>
        <FileText size={16} /><span>{article.title}</span><small>{article.status === 'ready' ? '打开' : article.status === 'failed' ? '解析失败' : '等待解析'}</small>
      </button>
    ))}</div>
    {!articles.length && <button className="project-add" onClick={onEdit}><Plus size={14} />从文库添加文章</button>}
  </section>
}

export function ProjectEditor({ project, articles, onClose, onSave }: {
  project?: Project; articles: Article[]; onClose: () => void; onSave: (input: ProjectInput, id?: string) => Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(project?.name ?? '')
  const [selected, setSelected] = useState(() => new Set(project?.articleIds ?? []))
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { dialog.current?.showModal() }, [])
  const rows = articles.filter((article) => article.title.toLowerCase().includes(query.trim().toLowerCase()))
  return <dialog ref={dialog} aria-labelledby="project-editor-title" className="project-editor" onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}>
    <form onSubmit={async (event) => {
      event.preventDefault(); if (busy) return
      setBusy(true); setError('')
      try { await onSave({ name, articleIds: [...selected] }, project?.id) }
      catch (e) { setError(errorText(e)); setBusy(false) }
    }}>
      <h2 id="project-editor-title">{project ? '编辑项目' : '新建项目'}</h2>
      <label>项目名称<input autoFocus required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label className="project-search"><Search size={14} /><input aria-label="搜索文库文章" placeholder="搜索文库文章" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <div className="project-pick" role="group" aria-label="选择项目文章">{rows.map((article) => (
        <label key={article.id}><input type="checkbox" checked={selected.has(article.id)} onChange={(event) => {
          const checked = event.target.checked
          setSelected((before) => { const next = new Set(before); if (checked) next.add(article.id); else next.delete(article.id); return next })
        }} /><span>{article.title}</span></label>
      ))}{!rows.length && <p>{query ? '没有匹配的文章' : '文库还没有文章，可先创建空项目。'}</p>}</div>
      {error && <p role="alert">{error}</p>}
      <footer><span>已选 {selected.size} 篇</span><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" disabled={busy || !name.trim()}>{busy ? '保存中…' : '保存'}</button></footer>
    </form>
  </dialog>
}
