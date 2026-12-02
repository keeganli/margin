import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Check, FileText, Hash, X } from 'lucide-react'
import type { Article } from '../../../shared/articles'
import { paperAlias, type Chat, type ChatMessage, type Reference, type Source } from '../../../shared/chat'
import { selectedChatModel, type ChatModelId, type Settings } from '../../../shared/settings'
import type { TurnOptions } from '../../../shared/paper-agent'
import { templates } from '../../../shared/workflows'
import { researchPartner } from '../../../shared/research-partner'
import { Assistant } from './Assistant'
import { Composer, type ArticleIndex, type Draft } from './Composer'

export type { ArticleIndex, Draft }

type Props = {
  chat: Chat
  articles: Article[]
  scopedArticleIds?: string[]
  model: Settings['model']
  configuredModels: readonly ChatModelId[]
  tokenHubModels: readonly string[]
  onModelSettings: () => void
  /** Article open in the reader next to this chat, offered first in the @ menu. */
  contextArticle: string | null
  draft: Draft
  docked?: boolean
  onDraft: (draft: Draft) => void
  loadIndex: (articleId: string) => Promise<ArticleIndex | null>
  describe: (ref: Reference) => string
  onSend: (text: string, refs: Reference[], options?: TurnOptions) => void
  onSetPapers: (paperIds: string[]) => void
  onStop: () => void
  onRegenerate: () => void
  onOpenSource: (source: Source) => void
  onOpenPdf: (source: Source) => void
  onSaveNote: (message: ChatMessage) => void
}

function PaperPicker({ papers, selected, scoped, onClose, onSave }: { papers: Article[]; selected: string[]; scoped: boolean; onClose: () => void; onSave: (ids: string[]) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  useLayoutEffect(() => { dialog.current?.showModal() }, [])
  const shown = papers.filter((paper) => paper.title.toLowerCase().includes(query.trim().toLowerCase()))
  return <dialog ref={dialog} className="paper-picker" aria-label="选择论文" onCancel={(event) => { event.preventDefault(); onClose() }} onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <div className="paper-picker-shell">
      <header>
        <div><h2>本对话读哪篇论文</h2><p>{scoped ? '从当前项目选择。' : '从文库选择。'}一个对话只读一篇，换论文等于新的讨论。能放进上下文的论文整篇发送给模型，其余由模型按需读取。</p></div>
        <button type="button" title="关闭" aria-label="关闭" onClick={onClose}><X size={18} /></button>
      </header>
      <input type="search" autoFocus aria-label="搜索论文标题" placeholder="搜索论文标题…" value={query} onChange={(event) => setQuery(event.target.value)} />
      <div className="paper-picker-list" role="group" aria-label="可选论文">
        <button type="button" className="paper-choice" aria-pressed={!selected.length} onClick={() => onSave([])}><Hash size={16} /><span>不读论文</span></button>
        {shown.map((paper) => <button type="button" className="paper-choice" key={paper.id} aria-pressed={selected.includes(paper.id)} onClick={() => onSave([paper.id])}>
          {selected.includes(paper.id) ? <Check size={16} /> : <FileText size={16} />}<span>{paper.title}</span>
        </button>)}
        {!shown.length && <p className="paper-picker-empty">{papers.length ? '没有匹配的论文。' : '这里还没有已解析的论文。'}</p>}
      </div>
    </div>
  </dialog>
}

export function ChatView(props: Props) {
  const { chat, articles, scopedArticleIds, draft, docked, model, configuredModels } = props
  const list = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  const [picking, setPicking] = useState(false)
  const busy = chat.messages.some((m) => m.pending)
  const ready = useMemo(() => articles.filter((a) => a.status === 'ready' && (!scopedArticleIds || scopedArticleIds.includes(a.id))), [articles, scopedArticleIds])
  const byId = useMemo(() => new Map(articles.map((a) => [a.id, a])), [articles])
  const papers = (chat.paperIds ?? []).filter((id) => ready.some((a) => a.id === id))
  const pdfArticles = useMemo(() => new Set(ready.filter((paper) => paper.source === 'pdf').map((paper) => paper.id)), [ready])
  const contextArticle = props.contextArticle && ready.some((a) => a.id === props.contextArticle) ? props.contextArticle : papers[0] ?? null

  const priorTurn = chat.messages.findLast((row) => row.role === 'user')?.options
  const modelId = draft.modelId ?? priorTurn?.modelId ?? selectedChatModel(model)
  const modelOverride = draft.modelId ?? priorTurn?.modelId ?? (configuredModels.includes(modelId) ? modelId : undefined)
  const tokenHubModel = modelId === 'tokenhub' ? (draft.modelId ? draft.tokenHubModel : priorTurn?.tokenHubModel) ?? model.tokenHubModel : undefined

  // Every source in the chat by ID, for citation clicks; per-message chip labels number anchors in order.
  const sources = useMemo(() => {
    const all = new Map<string, Source>()
    for (const message of chat.messages) {
      for (const source of message.sources ?? []) all.set(source.id, source)
      for (const part of message.parts ?? []) if (part.type === 'tool') for (const source of part.sources ?? []) if (!all.has(source.id)) all.set(source.id, source)
    }
    return all
  }, [chat.messages])
  const turns = useMemo(() => {
    const result = new Map<string, ChatMessage>()
    let user: ChatMessage | undefined
    for (const message of chat.messages) { if (message.role === 'user') user = message; else if (user) result.set(message.id, user) }
    return result
  }, [chat.messages])
  const labelsFor = (message: ChatMessage, turn?: ChatMessage) => {
    const labels = new Map<string, string>()
    for (const source of turn?.sources ?? []) labels.set(source.id, source.id)
    let n = 0
    for (const source of message.sources ?? []) if (source.id.includes(':')) labels.set(source.id, String(++n))
    return labels
  }

  useLayoutEffect(() => {
    const element = list.current
    if (!element) return
    const anchor = () => { if (followLatest.current) element.scrollTop = element.scrollHeight }
    const observer = new ResizeObserver(anchor)
    observer.observe(element)
    if (element.firstElementChild) observer.observe(element.firstElementChild)
    followLatest.current = true
    anchor()
    return () => observer.disconnect()
  }, [chat.id])

  const send = () => {
    followLatest.current = true
    props.onSend(draft.text, draft.refs, { thinking: modelId === 'tokenhub' ? undefined : draft.thinking, modelId: modelOverride, tokenHubModel })
  }
  const onListClick = (event: React.MouseEvent) => {
    const id = (event.target as HTMLElement).closest<HTMLElement>('.cite')?.dataset.source
    const source = id ? sources.get(id) : undefined
    if (source) props.onOpenSource(source)
  }
  const lastAssistant = chat.messages.findLast((m) => m.role === 'assistant')

  return <div className={`chat ac${docked ? ' docked' : ''}`}>
    <div className="messages ac-scroll" ref={list} onClick={onListClick} onScroll={(event) => {
      const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
      followLatest.current = scrollHeight - scrollTop - clientHeight < 32
    }}>
      <div className="message-column">
        {!chat.messages.length && <div className="chat-empty">
          <div className="expert-icon"><BookOpen size={22} /></div><h2>{researchPartner.name}</h2>
          <p>{papers.length ? '论文已就绪。直接问方法、公式、实验或它对你项目的意义，我会自己翻阅原文并标出出处。' : '先在下方选一篇论文，或者直接问一般问题。'}</p>
          {papers.length > 0 && <div className="ac-starters">{templates.filter((row) => (papers.length > 1 ? ['全貌', '对比', '质疑'] : ['全貌', '质疑']).includes(row.command)).map((row) =>
            <button type="button" key={row.command} onClick={() => props.onDraft({ ...draft, text: row.text })}>{row.label}</button>)}</div>}
          <p className="hint"><kbd>@</kbd> 引用段落或笔记，<kbd>/</kbd> 用提问模板，<kbd>Enter</kbd> 发送，<kbd>Shift</kbd>+<kbd>Enter</kbd> 换行。</p>
        </div>}
        {chat.messages.map((message) => message.role === 'user'
          ? <div className="ac-msg ac-user" key={message.id}>
            {!!message.sources?.length && <div className="chips">{message.sources.map((s) => <button type="button" key={s.id} className="chip" title={s.truncated ? '只发送了节选，点击查看原文' : '打开来源'} onClick={() => props.onOpenSource(s)}><b>{s.id}</b>{s.label}{s.truncated ? ' · 节选' : ''}</button>)}</div>}
            <div className="text">{message.content}</div>
          </div>
          : <Assistant key={message.id} message={message} turn={turns.get(message.id)} labels={labelsFor(message, turns.get(message.id))} last={message.id === lastAssistant?.id}
            pdfArticles={pdfArticles} onOpenSource={props.onOpenSource} onOpenPdf={props.onOpenPdf} onRegenerate={props.onRegenerate} onSaveNote={() => props.onSaveNote(message)} />)}
      </div>
    </div>
    <Composer draft={draft} onDraft={props.onDraft} busy={busy} docked={docked} ready={ready} contextArticle={contextArticle} paper={papers[0] ? byId.get(papers[0]) : undefined} onPickPaper={() => setPicking(true)} context={{ used: chat.messages.findLast((m) => m.role === 'assistant' && m.meta)?.meta?.contextTokens ?? 0, window: model.contextWindow }} loadIndex={props.loadIndex} describe={props.describe}
      model={model} modelId={modelId} tokenHubModel={tokenHubModel} configuredModels={configuredModels} tokenHubModels={props.tokenHubModels}
      onModel={(id, hub) => props.onDraft({ ...draft, modelId: id, tokenHubModel: hub })} onModelSettings={props.onModelSettings} onSend={send} onStop={props.onStop} focusKey={chat.id} />
    {picking && <PaperPicker papers={ready} selected={papers} scoped={Boolean(scopedArticleIds)} onClose={() => setPicking(false)} onSave={(ids) => { setPicking(false); if (ids.join() !== papers.join()) props.onSetPapers(ids) }} />}
  </div>
}
