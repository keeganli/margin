import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, BookOpen, Brain, Copy, Cpu, FileText, Hash, NotebookPen, Plus, RotateCcw, Square, StickyNote, X } from 'lucide-react'
import type { Article, ArticleNote } from '../../shared/articles'
import type { Block } from '../../shared/blocks'
import { maxRefs, sameRef, type Chat, type ChatMessage, type Reference, type Source } from '../../shared/chat'
import { answerMarkdown, minArticles, streamingText, unpackAnswer, workflows, type Workflow } from '../../shared/workflows'
import { chatModelLabel, selectedChatModel, type ChatModelId, type Settings } from '../../shared/settings'
import { thinkingOptions, type AgentThinking, type ContextPreview, type TurnOptions } from '../../shared/paper-agent'
import { api } from './api'
import { agentIntent } from '../../shared/agent-intent'
import { renderMessage } from './render'
import { researchPartner } from '../../shared/research-partner'
import type { PartnerPreferences, Project } from '../../shared/projects'
import { PartnerPanel } from './PartnerPanel'

export type Draft = { text: string; refs: Reference[]; workflow?: Workflow; thinking?: AgentThinking; modelId?: ChatModelId; tokenHubModel?: string; paperId?: string; focusBlockId?: string; paperEnabled?: boolean }
export type ArticleIndex = { blocks: Block[]; notes: ArticleNote[] }
type Option = { key: string; icon: 'article' | 'block' | 'note'; title: string; detail?: string; ref: Reference; drill?: string }
type Props = {
  chat: Chat
  articles: Article[]
  scopedArticleIds?: string[]
  project?: Project
  partner: PartnerPreferences
  onSavePartner: (next: PartnerPreferences) => Promise<unknown>
  onRemember: (text: string) => Promise<unknown>
  model: Settings['model']
  configuredModels: readonly ChatModelId[]
  tokenHubModels: readonly string[]
  onModelSettings: () => void
  /** Article whose sections and notes are offered first in the @ menu. */
  contextArticle: string | null
  draft: Draft
  docked?: boolean
  onDraft: (draft: Draft) => void
  loadIndex: (articleId: string) => Promise<ArticleIndex | null>
  describe: (ref: Reference) => string
  onSend: (text: string, refs: Reference[], workflow?: Workflow, options?: TurnOptions) => void
  onStop: () => void
  onRegenerate: () => void
  onOpenSource: (source: Source) => void
  onOpenPdf: (source: Source) => void
  onSaveNote: (message: ChatMessage, sources: Source[]) => void
}

const clip = (text: string, n: number) => text.length > n ? `${text.slice(0, n)}…` : text
const icons = { article: FileText, block: Hash, note: StickyNote }

export function ChatView({ chat, articles, scopedArticleIds, project, partner, onSavePartner, onRemember, model, configuredModels, tokenHubModels, onModelSettings, contextArticle: preferredArticle, draft, docked, onDraft, loadIndex, describe, onSend, onStop, onRegenerate, onOpenSource, onOpenPdf, onSaveNote }: Props) {
  const input = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLDivElement>(null)
  const scopeDialog = useRef<HTMLDialogElement>(null)
  const scopeSearch = useRef<HTMLInputElement>(null)
  const scopeButton = useRef<HTMLButtonElement>(null)
  const [paperQuery, setPaperQuery] = useState('')
  const followLatest = useRef(true)
  const composing = useRef(false)
  const [panel, setPanel] = useState<'actions' | 'scope' | 'model' | null>(null)
  const [expandedRefs, setExpandedRefs] = useState(false)
  const [modelQuery, setModelQuery] = useState('')
  const [mention, setMention] = useState<{ query: string; start: number; active: number } | null>(null)
  const [index, setIndex] = useState<Record<string, ArticleIndex | null>>({})
  const [preview, setPreview] = useState<{ draft: Draft; value: ContextPreview } | null>(null)
  const [previewFailed, setPreviewFailed] = useState<Draft | null>(null)
  const busy = chat.messages.some((m) => m.pending)
  const sourcesById = useMemo(() => new Map(chat.messages.flatMap((m) => m.sources ?? []).map((s) => [s.id, s])), [chat.messages])
  const ready = articles.filter((a) => a.status === 'ready' && (!scopedArticleIds || scopedArticleIds.includes(a.id)))
  const contextArticle = ready.some((article) => article.id === preferredArticle) ? preferredArticle : null
  const mode = draft.workflow ?? 'ask'
  const researchPapers = ready.filter((article) => !scopedArticleIds || scopedArticleIds.includes(article.id))
  const filteredPapers = researchPapers.filter((article) => article.title.toLowerCase().includes(paperQuery.trim().toLowerCase()))
  const priorTurn = chat.messages.findLast((row) => row.role === 'user')?.options
  const priorScope = chat.messages.findLast((row) => row.role === 'user' && agentIntent(row.content) !== 'greeting')?.options
  const modelId = draft.modelId ?? priorTurn?.modelId ?? selectedChatModel(model)
  const modelOverride = draft.modelId ?? priorTurn?.modelId ?? (configuredModels.includes(modelId) ? modelId : undefined)
  const tokenHubModel = modelId === 'tokenhub' ? (draft.modelId ? draft.tokenHubModel : priorTurn?.tokenHubModel) ?? model.tokenHubModel : undefined
  const currentModelLabel = tokenHubModel ? `TokenHub · ${tokenHubModel}` : chatModelLabel(model, modelId)
  const tokenHubChoices = [...new Set([model.tokenHubModel, ...(tokenHubModel ? [tokenHubModel] : []), ...tokenHubModels])]
  const matchesModel = (label: string) => label.toLowerCase().includes(modelQuery.trim().toLowerCase())
  const defaultThinking = model.thinking ? model.effort : 'off'
  const implicitPaper = priorScope?.paperId ?? contextArticle
  const manualEvidence = draft.paperEnabled === false || (draft.paperEnabled === undefined && priorScope?.manualEvidence)
  const automatic = !manualEvidence && researchPapers.some((article) => article.id === implicitPaper) && !draft.refs.some((ref) => ref.kind === 'quote') ? implicitPaper : null
  const pdfArticles = new Set(researchPapers.filter((paper) => paper.source === 'pdf').map((paper) => paper.id))
  const paperId = researchPapers.some((article) => article.id === draft.paperId) ? draft.paperId : automatic ?? undefined
  const focusBlockId = paperId ? draft.focusBlockId ?? (draft.paperEnabled === undefined && priorScope?.paperId === paperId ? priorScope.focusBlockId : undefined) : undefined
  const turnOptions: TurnOptions = { thinking: modelId === 'tokenhub' ? undefined : draft.thinking, paperId, focusBlockId, manualEvidence: manualEvidence ? true : undefined, modelId: modelOverride, tokenHubModel }
  const context = busy ? preview?.value ?? null : preview?.draft === draft ? preview.value : null
  useEffect(() => {
    if (busy) return
    let active = true
    const timer = setTimeout(() => {
      api.previewChat(chat.id, draft.text, draft.refs, draft.workflow, turnOptions)
        .then((value) => { if (active) setPreview({ draft, value }) }).catch(() => { if (active) setPreviewFailed(draft) })
    }, 240)
    return () => { active = false; clearTimeout(timer) }
  }, [chat.id, chat.messages.length, draft, busy, model, modelId, modelOverride, tokenHubModel, paperId, focusBlockId, manualEvidence, partner, project?.memory, articles.find((article) => article.id === paperId)?.reparsing])
  const intent = agentIntent(draft.text)
  const enoughSources = intent === 'greeting' || new Set(draft.refs.map((ref) => ref.articleId)).size >= minArticles(mode)
  const turnByMessage = useMemo(() => {
    const turns = new Map<string, ChatMessage>()
    let user: ChatMessage | undefined
    for (const message of chat.messages) {
      if (message.role === 'user') user = message
      else if (user) turns.set(message.id, user)
    }
    return turns
  }, [chat.messages])

  // Remember the scroll intent before React grows the transcript or shrinks its viewport.
  useLayoutEffect(() => {
    const element = list.current
    if (!element) return
    const anchor = () => { if (followLatest.current) element.scrollTop = element.scrollHeight }
    const observer = new ResizeObserver(anchor)
    observer.observe(element)
    if (element.firstElementChild) observer.observe(element.firstElementChild)
    followLatest.current = true
    anchor()
    input.current?.focus()
    return () => observer.disconnect()
  }, [chat.id])
  useLayoutEffect(() => {
    if (panel !== 'scope') return
    const dialog = scopeDialog.current
    dialog?.showModal()
    scopeSearch.current?.focus()
    return () => dialog?.close()
  }, [panel])
  useEffect(() => {
    if (!panel || panel === 'scope') return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !composer.current?.contains(event.target)) setPanel(null)
    }
    window.addEventListener('pointerdown', dismiss)
    return () => window.removeEventListener('pointerdown', dismiss)
  }, [panel])

  const wanted = useMemo(() => {
    if (!mention) return []
    const [title] = mention.query.split('#')
    const target = mention.query.includes('#') ? ready.find((a) => a.title.toLowerCase().includes(title.toLowerCase())) : null
    return [...new Set([contextArticle, target?.id].filter((id): id is string => Boolean(id)))]
  }, [mention, contextArticle, ready])
  useEffect(() => {
    for (const id of wanted) if (!(id in index)) void loadIndex(id).then((value) => setIndex((current) => ({ ...current, [id]: value })))
  }, [wanted, index, loadIndex])

  const options = useMemo<Option[]>(() => {
    if (!mention) return []
    const query = mention.query.toLowerCase()
    const blockOptions = (articleId: string, needle: string, limit: number): Option[] => (index[articleId]?.blocks ?? [])
      .filter((b) => !b.meta && b.text && b.text.toLowerCase().includes(needle))
      .slice(0, limit).map((b) => ({ key: `b:${articleId}:${b.id}`, icon: 'block', title: clip(b.text, 70), detail: b.kind === 'heading' ? '章节' : b.kind === 'figure' ? '图' : b.kind === 'table' ? '表' : '段落', ref: { kind: 'block', articleId, blockId: b.id } }))
    if (query.includes('#')) {
      const [title, rest] = query.split('#')
      const target = ready.find((a) => a.title.toLowerCase().includes(title))
      return target ? blockOptions(target.id, rest, 40) : []
    }
    const out: Option[] = ready.filter((a) => a.title.toLowerCase().includes(query)).slice(0, 8)
      .map((a) => ({ key: `a:${a.id}`, icon: 'article', title: a.title, detail: a.id === contextArticle ? '当前文章 · 整篇' : '整篇', ref: { kind: 'article', articleId: a.id }, drill: a.title }))
    if (contextArticle && index[contextArticle]) {
      out.push(...(index[contextArticle]!.notes).filter((n) => `${n.body} ${n.answer ?? ''}`.toLowerCase().includes(query)).slice(0, 5)
        .map((n): Option => ({ key: `n:${n.id}`, icon: 'note', title: clip(n.body, 70), detail: '我的笔记', ref: { kind: 'note', articleId: contextArticle, noteId: n.id } })))
      if (query) out.push(...blockOptions(contextArticle, query, 8))
      else out.push(...(index[contextArticle]!.blocks).filter((b) => b.kind === 'heading').slice(0, 8)
        .map((b): Option => ({ key: `b:${contextArticle}:${b.id}`, icon: 'block', title: b.text, detail: '章节', ref: { kind: 'block', articleId: contextArticle, blockId: b.id } })))
    }
    return out
  }, [mention, ready, index, contextArticle])

  const detect = (text: string, caret: number) => {
    const match = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))
    if (match) setPanel(null)
    setMention(match ? { query: match[2], start: caret - match[2].length - 1, active: 0 } : null)
  }
  const replaceMention = (replacement: string) => {
    if (!mention || !input.current) return draft.text
    const caret = input.current.selectionStart
    return draft.text.slice(0, mention.start) + replacement + draft.text.slice(caret)
  }
  const choose = (option: Option) => {
    const refs = draft.refs.some((r) => sameRef(r, option.ref)) || draft.refs.length >= maxRefs ? draft.refs : [...draft.refs, option.ref]
    onDraft({ ...draft, text: replaceMention(''), refs })
    setMention(null)
    input.current?.focus()
  }
  const drill = (option: Option) => {
    if (!option.drill) return
    const text = replaceMention(`@${option.drill}#`)
    onDraft({ ...draft, text })
    const caret = (mention?.start ?? 0) + option.drill.length + 2
    setTimeout(() => { input.current?.setSelectionRange(caret, caret); setMention({ query: `${option.drill}#`, start: mention?.start ?? 0, active: 0 }) })
  }
  const addReference = () => {
    const caret = input.current?.selectionStart ?? draft.text.length
    const before = draft.text.slice(0, caret)
    const marker = before && !/\s$/.test(before) ? ' @' : '@'
    if (draft.text.length + marker.length > 40000 || draft.refs.length >= maxRefs) return
    const text = before + marker + draft.text.slice(caret)
    setPanel(null)
    onDraft({ ...draft, text })
    detect(text, caret + marker.length)
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(caret + marker.length, caret + marker.length)
    })
  }
  const send = () => {
    if (composing.current || !draft.text.trim() || busy || !enoughSources) return
    followLatest.current = true
    if (list.current) list.current.scrollTop = list.current.scrollHeight
    onSend(draft.text, draft.refs, mode, turnOptions)
    setPanel(null)
    setMention(null)
    setExpandedRefs(false)
  }
  const closeScope = (focusComposer = false) => {
    setPanel(null)
    requestAnimationFrame(() => (focusComposer ? input.current : scopeButton.current)?.focus())
  }
  const choosePaper = (id?: string) => {
    if (busy) return
    onDraft({ ...draft, paperId: id, paperEnabled: Boolean(id), focusBlockId: undefined })
    closeScope(true)
  }
  const chooseModel = (id: ChatModelId, hubId?: string) => {
    onDraft({ ...draft, modelId: id, tokenHubModel: hubId })
    setPanel(null)
    input.current?.focus()
  }
  const onKey = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (mention && event.key === 'Escape') { event.preventDefault(); setMention(null); return }
    if (mention && options.length) {
      const option = options[Math.min(mention.active, options.length - 1)]
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setMention({ ...mention, active: (mention.active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length }); return }
      if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); choose(option); return }
      if (event.key === 'ArrowRight' && option.drill) { event.preventDefault(); drill(option); return }
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send() }
  }
  const onListClick = (event: React.MouseEvent) => {
    const id = (event.target as HTMLElement).closest<HTMLElement>('.cite')?.dataset.source
    const source = id ? sourcesById.get(id) : undefined
    if (source) onOpenSource(source)
  }
  const lastAssistant = [...chat.messages].reverse().find((m) => m.role === 'assistant')

  return (
    <div className={`chat${docked ? ' docked' : ''}`}>
      <PartnerPanel key={project?.id ?? 'library'} project={project} preferences={partner} onSave={onSavePartner} onRemember={onRemember} />
      <div className="messages" ref={list} onClick={onListClick} onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
        followLatest.current = scrollHeight - scrollTop - clientHeight < 32
      }}>
        <div className="message-column">
        {!chat.messages.length && <div className="chat-empty">
          <div className="expert-icon"><BookOpen size={22} /></div><h2>{researchPartner.name}</h2>
          <p>从方法、公式或证据问起。回答会区分原文、推断与尚未报告的细节。</p>
          <p className="hint">选一篇论文就能问「讲解文章」，也可以用 <kbd>@</kbd> 手动引用。可点开搭档名称，了解并授权整篇阅读。</p>
          {paperId && <button type="button" className="overview-starter" onClick={() => { onDraft({ ...draft, text: '讲解文章', workflow: 'ask' }); input.current?.focus() }}>讲解文章</button>}
        </div>}
        {chat.messages.map((message) => message.role === 'user' ? (
          <div className="msg user" key={message.id}>
            {(() => {
              const automatic = new Set(message.reading?.sources.map((source) => source.id))
              const visible = message.sources?.filter((source) => !automatic.has(source.id)) ?? []
              return visible.length > 0 && <div className="chips">{visible.map((s) => <button key={s.id} className="chip" title={s.truncated ? '本轮只发送了节选，点击查看原文' : '打开来源'} onClick={() => onOpenSource(s)}><b>{s.id}</b>{s.label}{s.truncated ? ' · 节选' : ''}</button>)}</div>
            })()}
            <div className="text">{message.content}</div>
          </div>
        ) : (() => {
          const turn = turnByMessage.get(message.id)
          const turnIds = new Set((turn?.sources ?? []).map((source) => source.id))
          const structured = Boolean(turn?.workflow && turn.workflow !== 'ask')
          const result = structured ? message.pending ? { text: streamingText(message.content), card: undefined } : unpackAnswer(message.content, turnIds) : { text: message.content, card: undefined }
          return <div className="msg assistant" key={message.id}>
            {message.modelLabel && <div className="model-label">{message.modelLabel}</div>}
            {message.pending && message.activity && <div role="status" className="research-trace">{message.activity}</div>}
            {turn?.reading && <details className="research-trace reading-receipt">
              <summary>{message.error ? '阅读请求未完成' : turn.reading.inputTokens ? (turn.reading.mode === 'full' ? '已发送整篇解析正文' : `${turn.reading.mode === 'nearby' ? '已发送同节邻近原文' : '已发送正文节选'} · ${turn.reading.requestedSourceIds?.length ?? turn.reading.sources.length} 个补充块`) : '补读记录 · 最终请求未发出'}</summary>
              <p>{turn.reading.title} · 解析版本 {turn.reading.revision.slice(0, 8)} · {turn.reading.totalBlocks} 个解析块</p>
              <p>{turn.reading.inputTokens.toLocaleString('zh-CN')} 估算输入 token · 补读 {turn.reading.extraCalls} 次{turn.reading.plannerTokens > 0 ? `（额外约 ${turn.reading.plannerTokens.toLocaleString('zh-CN')} token）` : ''}{turn.reading.firstTextMs !== undefined ? ` · 首字 ${(turn.reading.firstTextMs / 1000).toFixed(1)} 秒` : ''}</p>
              <p>仅发送解析文字和图表的可用文字，未发送原 PDF 图像。{turn.reading.missingAssets ? ` 本地有 ${turn.reading.missingAssets} 个图块缺少图像。` : ''}{turn.reading.missingPages.length ? ` 解析块未覆盖页：${turn.reading.missingPages.join('、')}。` : !turn.reading.pagesKnown ? '解析未提供页码。' : ''}</p>
              {!!turn.reading.notices.length && <ul>{turn.reading.notices.map((notice, index) => <li key={index}>{notice}</li>)}</ul>}
              <div className="chips">{turn.reading.sources.filter((source) => !turn.reading?.requestedSourceIds || turn.reading.requestedSourceIds.includes(source.id)).map((source) => <span key={source.id} className="receipt-source"><button type="button" className="chip" title="定位到阅读器原文" onClick={() => onOpenSource(source)}><b>{source.id}</b>{source.label}</button>{source.page && pdfArticles.has(source.ref.articleId) ? <button type="button" className="chip" onClick={() => onOpenPdf(source)}>PDF 第 {source.page} 页</button> : null}</span>)}</div>
            </details>}
            {!!message.researchSteps?.length && <details className="research-trace"><summary>查证过程</summary><ul>{message.researchSteps.map((label) => <li key={label}>{label}</li>)}</ul></details>}
            {message.reasoning && !turn?.options?.paperId && (
              <details className="reasoning" open={message.pending && !message.content}>
                <summary><Brain size={13} />思考过程</summary>
                <div>{message.reasoning}</div>
              </details>
            )}
            {result.text && <div className="md" dangerouslySetInnerHTML={{ __html: renderMessage(result.text, new Set(sourcesById.keys())) }} />}
            {result.card && <section className="answer-card" aria-label={result.card.title}>
              <header><span>{workflows[turn?.workflow ?? 'ask'].label}</span><strong>{result.card.title}</strong></header>
              {result.card.sections.map((part, i) => <section key={i}>
                <h4>{part.label}</h4><div className="md" dangerouslySetInnerHTML={{ __html: renderMessage(part.markdown, turnIds) }} />
                {!!part.sources.length && <div className="card-cites">{[...new Set(part.sources)].map((id) => <button className="cite" key={id} type="button" data-source={id}>{id}</button>)}</div>}
              </section>)}
            </section>}
            {message.pending && !message.content && !message.reasoning && <div className="typing"><span /><span /><span /></div>}
            {message.error && <div className="msg-error">{message.error}</div>}
            {!message.pending && (
              <div className="msg-actions">
                {message.content && <button title="复制" onClick={() => void navigator.clipboard.writeText(structured ? answerMarkdown(message.content, turnIds) : message.content)}><Copy size={13} /></button>}
                {message.content && <button title="存为笔记：保存到引用的段落下" onClick={() => onSaveNote(message, chat.messages.flatMap((m) => m.sources ?? []))}><NotebookPen size={13} /></button>}
                {message.id === lastAssistant?.id && <button title="重新生成" onClick={onRegenerate}><RotateCcw size={13} /></button>}
              </div>
            )}
          </div>
        })())}
        </div>
      </div>
      <div className="composer" ref={composer} onKeyDown={(event) => {
        if (event.key === 'Escape' && panel) { setPanel(null); input.current?.focus() }
      }}>
        <div className="composer-frame">
          <textarea ref={input} rows={1} value={draft.text} maxLength={40000} placeholder="问论文，或用 @ 添加引用…"
            aria-label="消息" onChange={(e) => { onDraft({ ...draft, text: e.target.value }); if (!composing.current) detect(e.target.value, e.target.selectionStart) }}
            onCompositionStart={() => { composing.current = true; setMention(null) }}
            onCompositionEnd={(e) => { composing.current = false; detect(e.currentTarget.value, e.currentTarget.selectionStart) }}
            onKeyDown={onKey} onClick={(e) => { setPanel(null); detect(draft.text, e.currentTarget.selectionStart) }} onBlur={() => setMention(null)} />
          <div className="composer-toolbar">
            <button type="button" className="composer-add" aria-label="引用与回答设置" aria-expanded={panel === 'actions'} onClick={() => { setMention(null); setPanel(panel === 'actions' ? null : 'actions') }}><Plus size={17} /></button>
            <button ref={scopeButton} type="button" className="composer-scope" aria-label="证据范围" aria-haspopup="dialog" aria-expanded={panel === 'scope'} onClick={() => { setMention(null); setPaperQuery(''); setPanel('scope') }}>
              <BookOpen size={13} /><span>{intent === 'greeting' ? '不附论文' : focusBlockId ? '选段及同节上下文' : paperId ? researchPapers.find((article) => article.id === paperId)?.title : '仅手动引用'}</span>
            </button>
            <button type="button" className="composer-model" aria-label={`切换模型：${currentModelLabel}`} aria-expanded={panel === 'model'} title={currentModelLabel} disabled={busy} onClick={() => { setMention(null); setModelQuery(''); setPanel(panel === 'model' ? null : 'model') }}><Cpu size={13} /><span>{currentModelLabel}</span></button>
            {busy ? <button className="send stop" title="停止" onClick={onStop}><Square size={14} /></button>
              : <button className="send" title="发送" disabled={!draft.text.trim() || !enoughSources} onClick={send}><ArrowUp size={16} /></button>}
          </div>
        </div>
        {paperId && !focusBlockId && !partner.wholePaperConsent && !busy && intent !== 'greeting' && <p className="chat-disclosure">目前只按问题发送节选。开启整篇阅读后，所选模型服务商可能收到整篇解析文字；可在搭档面板授权。</p>}
        {panel === 'model' && <div className="composer-panel composer-model-panel" role="group" aria-label="已配置模型">
          {configuredModels.length === 0 && <p>尚未配置聊天模型。</p>}
          {configuredModels.includes('tokenhub') && tokenHubChoices.length > 5 && <input type="search" value={modelQuery} placeholder="搜索模型…" aria-label="搜索模型" onChange={(event) => setModelQuery(event.target.value)} />}
          {configuredModels.filter((id) => id !== 'tokenhub' && matchesModel(chatModelLabel(model, id))).map((id) => <button type="button" key={id} className="composer-model-option" aria-pressed={id === modelId} onClick={() => chooseModel(id)}>{chatModelLabel(model, id)}</button>)}
          {configuredModels.includes('tokenhub') && tokenHubChoices.filter((id) => matchesModel(`TokenHub · ${id}`)).map((id) => <button type="button" key={`hub:${id}`} className="composer-model-option" aria-pressed={id === tokenHubModel} onClick={() => chooseModel('tokenhub', id)}>TokenHub · {id}</button>)}
          <button type="button" className="composer-model-option" onClick={() => { setPanel(null); onModelSettings() }}>配置模型…</button>
        </div>}
        {panel === 'actions' && <div className="composer-panel">
          <button type="button" className="composer-reference-action" disabled={draft.refs.length >= maxRefs} onClick={addReference}><Plus size={13} />添加引用 <kbd>@</kbd></button>
          {modelId !== 'tokenhub' && <label title="请求的思考强度；实际能力由模型决定。">思考强度<select aria-label="思考强度" value={draft.thinking ?? 'default'} onChange={(e) => onDraft({ ...draft, thinking: e.target.value as AgentThinking })}>
            {Object.entries(thinkingOptions).map(([id, label]) => <option key={id} value={id}>{id === 'default' ? `思考 ${thinkingOptions[defaultThinking]}（默认）` : `思考 ${label}`}</option>)}
          </select></label>}
          <label>回答模式<select aria-label="回答模式" value={mode} onChange={(e) => {
            const workflow = e.target.value as Workflow
            const text = !draft.text.trim() || draft.text === workflows[mode].prompt ? workflows[workflow].prompt : draft.text
            onDraft({ ...draft, text, workflow }); setPanel(null); input.current?.focus()
          }}>{Object.entries(workflows).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}</select></label>
        </div>}
        {!enoughSources && <p className="composer-meta">{mode === 'compare' ? '用 @ 引用至少两篇文章' : '请先添加引用'}</p>}
        {mention && (
          <div className="mentions" role="listbox">
            {options.length ? options.map((option, i) => {
              const Icon = icons[option.icon]
              return (
                <button key={option.key} role="option" aria-selected={i === mention.active} className={i === mention.active ? 'on' : ''}
                  onMouseDown={(e) => e.preventDefault()} onClick={() => choose(option)} onMouseEnter={() => setMention({ ...mention, active: i })}>
                  <Icon size={13} /><span className="t">{option.title}</span><small>{option.detail}</small>
                  {option.drill && <span className="drill" title="选择其中的段落 (→)" onClick={(e) => { e.stopPropagation(); drill(option) }}><BookOpen size={12} />段落</span>}
                </button>
              )
            }) : <p className="empty">{ready.length ? '没有匹配项' : '文库里还没有可引用的文章'}</p>}
          </div>
        )}
        {!!draft.refs.length && (
          <div className="chips composer-refs">{draft.refs.slice(0, expandedRefs ? draft.refs.length : 2).map((ref, i) => (
            <span className="chip" key={i}><span title={describe(ref)}>{describe(ref)}</span><button title="移除引用" onClick={() => onDraft({ ...draft, refs: draft.refs.filter((_, j) => j !== i) })}><X size={11} /></button></span>))}
            {draft.refs.length > 2 && <button className="chip" aria-expanded={expandedRefs} onClick={() => setExpandedRefs(!expandedRefs)}>{expandedRefs ? '收起引用' : `另有 ${draft.refs.length - 2} 条引用`}</button>}
          </div>
        )}
      </div>
      {panel === 'scope' && <dialog ref={scopeDialog} className="paper-picker" aria-label="选择论文"
        onCancel={(event) => { event.preventDefault(); closeScope() }} onClick={(event) => { if (event.target === event.currentTarget) closeScope() }}>
        <div className="paper-picker-shell">
          <header>
            <div><h2>选择论文</h2><p>{scopedArticleIds ? '从当前项目选择一篇论文作为聊天上下文。' : '从文库选择一篇论文作为聊天上下文。'}</p></div>
            <button type="button" title="关闭" aria-label="关闭论文选择" onClick={() => closeScope()}><X size={18} /></button>
          </header>
          <input ref={scopeSearch} type="search" aria-label="搜索论文标题" placeholder="搜索论文标题…" value={paperQuery} onChange={(event) => setPaperQuery(event.target.value)} />
          <button type="button" className="paper-choice paper-manual" aria-pressed={!paperId} disabled={busy} onClick={() => choosePaper()}>
            <Hash size={16} /><span>仅手动引用</span>{!paperId && <small>当前</small>}
          </button>
          <div className="paper-picker-list" role="group" aria-label="可选论文">
            {filteredPapers.map((article) => <button type="button" className="paper-choice" key={article.id} aria-pressed={article.id === paperId && !focusBlockId} disabled={busy} onClick={() => choosePaper(article.id)}>
              <FileText size={16} /><span>{article.title}</span>{article.id === paperId && <small>{focusBlockId ? '切到论文范围' : '当前'}</small>}
            </button>)}
            {!filteredPapers.length && <p className="paper-picker-empty">{researchPapers.length ? '没有匹配的论文。' : '这里还没有已解析的论文。'}</p>}
          </div>
          <footer>
            <p title="计入初始提示、引用和最近历史。不含尚未执行的工具结果，不是 token 或剩余容量。">{busy ? '回答生成中，完成后可以切换论文。' : intent === 'greeting' ? '快速问候，不发送论文或历史。' : context?.local ? '本地提示，不联网。' : context ? `上下文约 ${context.chars.toLocaleString('zh-CN')} 字符 · 最近 ${context.historyTurns} 轮` : previewFailed === draft ? '上下文暂无法估算。' : '计算上下文…'}</p>
            {paperId && intent !== 'greeting' && !busy && <>
              <p>{context?.reading === 'full' ? '预算允许，本轮将发送整篇解析正文。' : context?.reading === 'nearby' ? '本轮附上选段与同小节相邻原文，不扩到整篇。' : context?.reading === 'sections' ? (context.maySupplement ? '先附正文节选；本地未定位时再补读。' : '直接附上相关原文和少量其他章节的节选。') : context?.added.length ? `本轮初始附上 ${context.added.length} 段原文。` : '按问题附上相关原文。'}</p>
              {context?.budget !== undefined && <p>估算输入 {context.tokens?.toLocaleString('zh-CN')} / {context.budget.toLocaleString('zh-CN')} token，不含后续补读。</p>}
              {!focusBlockId && !partner.wholePaperConsent && <p>整篇阅读未授权。可在「Margin 研究搭档」面板了解发送范围并开启。</p>}
            </>}
          </footer>
        </div>
      </dialog>}
    </div>
  )
}
