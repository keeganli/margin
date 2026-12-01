import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, BookOpen, Brain, Copy, Cpu, FileText, Hash, NotebookPen, RotateCcw, Square, StickyNote, X } from 'lucide-react'
import type { Article, ArticleNote } from '../../shared/articles'
import type { Block } from '../../shared/blocks'
import { maxRefs, sameRef, type Chat, type ChatMessage, type Reference, type Source } from '../../shared/chat'
import { answerMarkdown, minArticles, streamingText, unpackAnswer, workflows, type Workflow } from '../../shared/workflows'
import { thinkingOptions, type AgentThinking, type ContextPreview, type TurnOptions } from '../../shared/paper-agent'
import { api } from './api'
import { agentIntent, verificationRequested } from '../../shared/agent-intent'
import { renderMessage } from './render'

export type Draft = { text: string; refs: Reference[]; workflow?: Workflow; thinking?: AgentThinking; paperId?: string; paperEnabled?: boolean }
export type ArticleIndex = { blocks: Block[]; notes: ArticleNote[] }
type Option = { key: string; icon: 'article' | 'block' | 'note'; title: string; detail?: string; ref: Reference; drill?: string }
type Props = {
  chat: Chat
  articles: Article[]
  scopedArticleIds?: string[]
  backend: string
  defaultThinking: AgentThinking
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
  onSaveNote: (message: ChatMessage, sources: Source[]) => void
}

const clip = (text: string, n: number) => text.length > n ? `${text.slice(0, n)}…` : text
const icons = { article: FileText, block: Hash, note: StickyNote }

export function ChatView({ chat, articles, scopedArticleIds, backend, defaultThinking, onModelSettings, contextArticle: preferredArticle, draft, docked, onDraft, loadIndex, describe, onSend, onStop, onRegenerate, onOpenSource, onSaveNote }: Props) {
  const input = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [mention, setMention] = useState<{ query: string; start: number; active: number } | null>(null)
  const [index, setIndex] = useState<Record<string, ArticleIndex | null>>({})
  const [preview, setPreview] = useState<{ draft: Draft; value: ContextPreview } | null>(null)
  const [previewFailed, setPreviewFailed] = useState<Draft | null>(null)
  const busy = chat.messages.some((m) => m.pending)
  const sourcesById = useMemo(() => new Map(chat.messages.flatMap((m) => m.sources ?? []).map((s) => [s.id, s])), [chat.messages])
  const [includeLibrary, setIncludeLibrary] = useState(false)
  const ready = articles.filter((a) => a.status === 'ready' && (includeLibrary || !scopedArticleIds || scopedArticleIds.includes(a.id)))
  const contextArticle = ready.some((article) => article.id === preferredArticle) ? preferredArticle : null
  const mode = draft.workflow ?? 'ask'
  const researchPapers = ready.filter((article) => !scopedArticleIds || scopedArticleIds.includes(article.id))
  const priorBinding = [...chat.messages].reverse().find((row) => row.role === 'user')?.options?.paperId
  const implicitPaper = priorBinding ?? contextArticle
  const automatic = draft.paperEnabled !== false && researchPapers.some((article) => article.id === implicitPaper) && !draft.refs.some((ref) => ref.kind === 'quote') ? implicitPaper : null
  const paperId = researchPapers.some((article) => article.id === draft.paperId) ? draft.paperId : automatic ?? undefined
  const context = busy ? preview?.value ?? null : preview?.draft === draft ? preview.value : null
  useEffect(() => {
    if (busy) return
    let active = true
    const timer = setTimeout(() => {
      api.previewChat(chat.id, draft.text, draft.refs, draft.workflow, { thinking: draft.thinking, paperId })
        .then((value) => { if (active) setPreview({ draft, value }) }).catch(() => { if (active) setPreviewFailed(draft) })
    }, 240)
    return () => { active = false; clearTimeout(timer) }
  }, [chat.id, chat.messages.length, draft, busy, backend, paperId, articles.find((article) => article.id === paperId)?.reparsing])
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

  // Keep the newest message in view while it streams, unless the user scrolled up.
  const last = chat.messages.at(-1)
  useEffect(() => {
    const element = list.current
    if (element && element.scrollHeight - element.scrollTop - element.clientHeight < 160) element.scrollTop = element.scrollHeight
  }, [last?.content, last?.reasoning, chat.messages.length])
  useEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight; input.current?.focus() }, [chat.id])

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
  const send = () => {
    if (!draft.text.trim() || busy || !enoughSources) return
    onSend(draft.text, draft.refs, mode, { thinking: draft.thinking, paperId })
    setMention(null)
  }
  const onKey = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (mention && options.length) {
      const option = options[Math.min(mention.active, options.length - 1)]
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setMention({ ...mention, active: (mention.active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length }); return }
      if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); choose(option); return }
      if (event.key === 'ArrowRight' && option.drill) { event.preventDefault(); drill(option); return }
      if (event.key === 'Escape') { event.preventDefault(); setMention(null); return }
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
      <div className="messages" ref={list} onClick={onListClick}>
        {!chat.messages.length && <div className="chat-empty">
          <div className="expert-icon"><BookOpen size={22} /></div><h2>论文研究导师</h2>
          <p>从方法、公式或证据问起。回答会区分原文、推断与尚未报告的细节。</p>
          <p className="hint">选一篇论文就能问「讲解文章」，也可以用 <kbd>@</kbd> 手动引用。明确说「核对原文」才会使用查证工具。</p>
          {paperId && <button type="button" className="overview-starter" onClick={() => { onDraft({ ...draft, text: '讲解文章', workflow: 'ask' }); input.current?.focus() }}>讲解文章</button>}
        </div>}
        {chat.messages.map((message) => message.role === 'user' ? (
          <div className="msg user" key={message.id}>
            {!!message.sources?.length && <div className="chips">{message.sources.map((s) => (
              <button key={s.id} className="chip" title={s.truncated ? '本轮只发送了节选，点击查看原文' : '打开来源'} onClick={() => onOpenSource(s)}><b>{s.id}</b>{s.label}{s.truncated ? ' · 节选' : ''}</button>))}</div>}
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
      <div className="composer">
        <div className="composer-frame">
        <textarea ref={input} rows={docked ? 2 : 3} value={draft.text} maxLength={40000} placeholder="问一个论文细节，或输入 @ 添加引用…"
          aria-label="消息" onChange={(e) => { onDraft({ ...draft, text: e.target.value }); detect(e.target.value, e.target.selectionStart) }}
          onKeyDown={onKey} onClick={(e) => detect(draft.text, e.currentTarget.selectionStart)} onBlur={() => setTimeout(() => setMention(null), 150)} />
        <div className="workflow-controls composer-toolbar">
          <button className="composer-model" title="打开模型设置" onClick={onModelSettings}><Cpu size={13} /><span>{backend}</span></button>
          <label className="composer-thinking" title="请求的思考强度；实际能力由模型决定。"><Brain size={14} /><select aria-label="思考强度" value={draft.thinking ?? 'default'} onChange={(e) => onDraft({ ...draft, thinking: e.target.value as AgentThinking })}>
            {Object.entries(thinkingOptions).map(([id, label]) => <option key={id} value={id}>{id === 'default' ? `思考 ${thinkingOptions[defaultThinking]}（默认）` : `思考 ${label}`}</option>)}
          </select></label>
          <label className="composer-workflow"> <select aria-label="Agent 工作流" value={mode} onChange={(e) => {
            const workflow = e.target.value as Workflow
            const text = !draft.text.trim() || draft.text === workflows[mode].prompt ? workflows[workflow].prompt : draft.text
            onDraft({ ...draft, text, workflow }); input.current?.focus()
          }}>{Object.entries(workflows).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}</select></label>
          <span className="composer-spacer" />
          {busy ? <button className="send stop" title="停止" onClick={onStop}><Square size={14} /></button>
            : <button className="send" title="发送" disabled={!draft.text.trim() || !enoughSources} onClick={send}><ArrowUp size={16} /></button>}
        </div>
        </div>
        <div className="compose-scope context-line">
          <span title="计入初始提示、引用和最近历史。不含尚未执行的工具结果，不是 token 或剩余容量。">{intent === 'greeting' ? '快速问候，不发送论文或历史' : context?.local ? '本地提示，不联网' : context ? `上下文约 ${context.chars.toLocaleString('zh-CN')} 字符 · 最近 ${context.historyTurns} 轮` : previewFailed === draft ? '上下文暂无法估算' : '计算上下文…'}</span>
          {!!scopedArticleIds && <label><input type="checkbox" checked={includeLibrary} onChange={(e) => setIncludeLibrary(e.target.checked)} />可引用全库</label>}
        </div>
        {!enoughSources && <p className="compose-scope">{mode === 'compare' ? '用 @ 引用至少两篇文章。' : '请用 @ 或在文章里选中原文添加来源。'}</p>}
        {!!researchPapers.length && <div className="paper-context-controls">
          <label><BookOpen size={13} />论文上下文 <select aria-label="论文上下文" disabled={busy} value={paperId ?? ''} onChange={(event) => onDraft({ ...draft, paperId: event.target.value || undefined, paperEnabled: Boolean(event.target.value) })}>
            <option value="">仅手动引用</option>{researchPapers.map((article) => <option key={article.id} value={article.id}>{article.title}</option>)}
          </select></label>
          {paperId && intent !== 'greeting' && <p>{verificationRequested(draft.text) ? '本轮会调用只读工具核对这篇论文。' : (context?.added.length ?? 0) > 0 ? `本轮附上 ${context!.added.length} 段原文，与问题一起发送。` : '按问题附上相关原文，不会在聊天前分析整篇论文。'}</p>}
        </div>}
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
          <div className="chips">{draft.refs.map((ref, i) => (
            <span className="chip" key={i}>{describe(ref)}<button title="移除" onClick={() => onDraft({ ...draft, refs: draft.refs.filter((_, j) => j !== i) })}><X size={11} /></button></span>))}</div>
        )}
      </div>
    </div>
  )
}
