import { useEffect, useRef, useState } from 'react'
import { FileText, Folder, FolderOpen, Home, Library, MessagesSquare, PanelLeft, Pencil, Plus, Search, X } from 'lucide-react'
import type { Article } from '../../shared/articles'
import type { ChatSummary } from '../../shared/chat'
import type { Project } from '../../shared/projects'
import { libraryWorkspace, tabKey, type TabBucket, type WorkspaceTab } from '../../shared/workspaces'

export function WorkspaceSidebar({ active, projects, onSelect, onNew, onEdit }: {
  active: string; projects: Project[]; onSelect: (id: string) => void; onNew: () => void; onEdit: (project: Project) => void
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState(false)
  return <section className="workspace-sidebar" aria-label="工作区">
    <header><strong>工作区</strong><button title="搜索工作区" aria-label="搜索工作区" aria-expanded={filter} onClick={() => { setFilter(!filter); setQuery('') }}><Search size={14} /></button>
      <button aria-label="新建项目" title="新建项目" onClick={onNew}><Plus size={16} /></button></header>
    {filter && <input className="workspace-search" aria-label="筛选工作区" placeholder="查找项目…" autoFocus value={query} onChange={(event) => setQuery(event.target.value)} />}
    <nav className="workspace-list" aria-label="工作区列表">
      <button className="workspace-row" aria-current={active === libraryWorkspace ? 'page' : undefined} onClick={() => onSelect(libraryWorkspace)}><Library size={16} /><span>全部文库</span></button>
      {projects.filter((project) => !query.trim() || project.id === active || project.name.toLowerCase().includes(query.trim().toLowerCase())).map((project) => <div className="workspace-entry" key={project.id}>
        <button className="workspace-row" title={project.name} aria-current={active === project.id ? 'page' : undefined} onClick={() => onSelect(project.id)}>
          {active === project.id ? <FolderOpen size={16} /> : <Folder size={16} />}<span>{project.name}</span><small>{project.articleIds.length}</small>
        </button>
        <button className="workspace-edit" title={`编辑 ${project.name}`} aria-label={`编辑 ${project.name}`} onClick={() => onEdit(project)}><Pencil size={13} /></button>
      </div>)}
      {!projects.length && <p>还没有项目，点 + 创建。</p>}
    </nav>
  </section>
}

export function WorkspaceTabs({ scope, title, bucket, articles, chats, sidebar, showSidebar, onFocus, onClose, onMove, onOpen, onNewChat }: {
  scope: string; title: string; bucket: TabBucket; articles: Article[]; chats: ChatSummary[]; sidebar: boolean; showSidebar: () => void
  onFocus: (key: string | null) => void; onClose: (key: string) => void; onMove: (from: string, to: string) => void
  onOpen: (tab: WorkspaceTab) => void; onNewChat: () => void
}) {
  const [picker, setPicker] = useState(false)
  const [query, setQuery] = useState('')
  const [dragging, setDragging] = useState<string | null>(null)
  const row = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    row.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [bucket.active, scope])
  useEffect(() => {
    if (!picker) return
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target) && !trigger.current?.contains(event.target)) setPicker(false)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setPicker(false); trigger.current?.focus() } }
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape) }
  }, [picker])
  const label = (tab: WorkspaceTab) => tab.kind === 'article' ? articles.find((item) => item.id === tab.id)?.title ?? '文章' : chats.find((item) => item.id === tab.id)?.title ?? '对话'
  const needle = query.trim().toLowerCase()
  const choices: WorkspaceTab[] = [...articles.filter((article) => article.status === 'ready').map((article): WorkspaceTab => ({ kind: 'article', id: article.id })), ...chats.map((chat): WorkspaceTab => ({ kind: 'chat', id: chat.id }))]
    .filter((item) => label(item).toLowerCase().includes(needle))
  const pick = (tab: WorkspaceTab) => { onOpen(tab); setPicker(false); trigger.current?.focus() }
  return <header className={`workspace-chrome${sidebar ? '' : ' sidebar-hidden'}`}>
    {!sidebar && <button className="workspace-toggle" title="显示左栏" aria-label="显示左栏" onClick={showSidebar}><PanelLeft size={15} /></button>}
    <div className="workspace-tab-scroll" role="tablist" aria-label={`${title}标签`} ref={row} onKeyDown={(event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Delete'].includes(event.key)) return
      if (!(event.target instanceof Element) || event.target.getAttribute('role') !== 'tab') return
      const keys = [null, ...bucket.tabs.map(tabKey)]
      const index = keys.indexOf(bucket.active)
      if (event.key === 'Delete' && bucket.active) { event.preventDefault(); onClose(bucket.active) }
      else if (event.key !== 'Delete') {
        event.preventDefault()
        onFocus(event.key === 'Home' ? null : event.key === 'End' ? keys.at(-1) ?? null : keys[(index + keys.length + (event.key === 'ArrowLeft' ? -1 : 1)) % keys.length])
      }
      requestAnimationFrame(() => row.current?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.focus())
    }}>
      <div className={`workspace-tab pinned${bucket.active === null ? ' active' : ''}`}><button role="tab" aria-selected={bucket.active === null} tabIndex={bucket.active === null ? 0 : -1} title={title} onClick={() => onFocus(null)}><Home size={14} /><span>{title}</span></button></div>
      {bucket.tabs.map((tab) => {
        const key = tabKey(tab), name = label(tab)
        return <div className={`workspace-tab${bucket.active === key ? ' active' : ''}${dragging === key ? ' dragging' : ''}`} key={key} draggable
          onDragStart={(e) => { e.dataTransfer.setData('application/x-margin-tab', key); e.dataTransfer.effectAllowed = 'move'; setDragging(key) }} onDragEnd={() => setDragging(null)}
          onDragOver={(e) => { if (dragging) { e.preventDefault(); e.dataTransfer.dropEffect = 'move' } }} onDrop={(e) => { if (dragging) { e.preventDefault(); onMove(dragging, key); setDragging(null) } }}>
          <button role="tab" aria-selected={bucket.active === key} tabIndex={bucket.active === key ? 0 : -1} title={name} onClick={() => onFocus(key)}>
            {tab.kind === 'article' ? <FileText size={14} /> : <MessagesSquare size={14} />}<span>{name}</span>
          </button>
          <button className="workspace-close" title={`关闭 ${name}`} aria-label={`关闭 ${name}`} onClick={() => { onClose(key); requestAnimationFrame(() => row.current?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.focus()) }}><X size={13} /></button>
        </div>
      })}
    </div>
    <div className="workspace-create">
      <button ref={trigger} className="workspace-plus" title="新建标签" aria-label="新建标签" aria-expanded={picker} onClick={() => { setQuery(''); setPicker(!picker) }}><Plus size={17} /></button>
      {picker && <div className="workspace-menu" ref={menu} role="region" aria-label="新建标签">
        <label><Search size={14} /><input autoFocus placeholder="搜索工作区文章或对话…" aria-label="搜索可打开的标签" value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && choices.length) pick(choices[0]) }} /></label>
        <button className="workspace-menu-new" onClick={() => { setPicker(false); onNewChat() }}><MessagesSquare size={15} />新建 Agent 对话</button>
        <div className="workspace-choices">
          {choices.map((item) => <button key={tabKey(item)} title={label(item)} onClick={() => pick(item)}>
            {item.kind === 'article' ? <FileText size={14} /> : <MessagesSquare size={14} />}<span>{label(item)}</span>{bucket.tabs.some((tab) => tabKey(tab) === tabKey(item)) && <small>已打开</small>}
          </button>)}
          {!choices.length && <p>{needle ? '没有匹配的内容' : '此工作区还没有可打开的文章或对话。'}</p>}
        </div>
      </div>}
    </div>
  </header>
}
