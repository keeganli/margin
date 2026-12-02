import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, AtSign, BookOpen, Cpu, FileText, Hash, Slash, Square, StickyNote, X } from 'lucide-react'
import type { Article, ArticleNote } from '../../../shared/articles'
import type { Block } from '../../../shared/blocks'
import { maxRefs, sameRef, type Reference } from '../../../shared/chat'
import { templates } from '../../../shared/workflows'
import { chatModelLabel, type ChatModelId, type Settings } from '../../../shared/settings'
import { thinkingOptions, type AgentThinking } from '../../../shared/paper-agent'
import { mac } from '../api'

export type Draft = { text: string; refs: Reference[]; thinking?: AgentThinking; modelId?: ChatModelId; tokenHubModel?: string }
export type ArticleIndex = { blocks: Block[]; notes: ArticleNote[] }
type Option = { key: string; icon: 'article' | 'block' | 'note'; title: string; detail?: string; ref: Reference; drill?: string }
const icons = { article: FileText, block: Hash, note: StickyNote }
const clip = (text: string, n: number) => text.length > n ? `${text.slice(0, n)}…` : text
const efforts: AgentThinking[] = ['default', 'off', 'low', 'high', 'max']
const kilo = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)

export function Composer({ draft, onDraft, busy, docked, ready, contextArticle, paper, onPickPaper, context, loadIndex, describe, model, modelId, tokenHubModel, configuredModels, tokenHubModels, onModel, onModelSettings, onSend, onStop, focusKey }: {
  draft: Draft; onDraft: (draft: Draft) => void; busy: boolean; docked?: boolean
  /** The paper this chat reads, shown above the input. */
  paper?: Article; onPickPaper: () => void
  /** Tokens in the last request and the window size, shown as occupancy. */
  context: { used: number; window: number }
  /** Papers that can be referenced with @. */
  ready: Article[]
  /** Paper whose sections and notes come first in the @ menu. */
  contextArticle: string | null
  loadIndex: (articleId: string) => Promise<ArticleIndex | null>
  describe: (ref: Reference) => string
  model: Settings['model']; modelId: ChatModelId; tokenHubModel?: string
  configuredModels: readonly ChatModelId[]; tokenHubModels: readonly string[]
  onModel: (id: ChatModelId, hub?: string) => void; onModelSettings: () => void
  onSend: () => void; onStop: () => void; focusKey: string
}) {
  const input = useRef<HTMLTextAreaElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const [menu, setMenu] = useState<{ kind: '@' | '/'; query: string; start: number; active: number } | null>(null)
  const [panel, setPanel] = useState<'model' | null>(null)
  const [modelQuery, setModelQuery] = useState('')
  const [index, setIndex] = useState<Record<string, ArticleIndex | null>>({})
  useEffect(() => { input.current?.focus() }, [focusKey])
  useEffect(() => {
    if (!panel) return
    const dismiss = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) setPanel(null) }
    window.addEventListener('pointerdown', dismiss)
    return () => window.removeEventListener('pointerdown', dismiss)
  }, [panel])

  const mentionTarget = useMemo(() => {
    if (menu?.kind !== '@' || !menu.query.includes('#')) return null
    const [title] = menu.query.split('#')
    return ready.find((a) => a.title.toLowerCase().includes(title.toLowerCase())) ?? null
  }, [menu, ready])
  useEffect(() => {
    if (menu?.kind !== '@') return
    for (const id of [contextArticle, mentionTarget?.id]) if (id && !(id in index)) void loadIndex(id).then((value) => setIndex((current) => ({ ...current, [id]: value })))
  }, [menu, contextArticle, mentionTarget, index, loadIndex])

  const options = useMemo<Option[]>(() => {
    if (menu?.kind !== '@') return []
    const query = menu.query.toLowerCase()
    const blockOptions = (articleId: string, needle: string, limit: number): Option[] => (index[articleId]?.blocks ?? [])
      .filter((b) => !b.meta && b.text && b.text.toLowerCase().includes(needle))
      .slice(0, limit).map((b) => ({ key: `b:${articleId}:${b.id}`, icon: 'block', title: clip(b.text, 70), detail: b.kind === 'heading' ? '章节' : b.kind === 'figure' ? '图' : b.kind === 'table' ? '表' : b.kind === 'math' ? '公式' : '段落', ref: { kind: 'block', articleId, blockId: b.id } }))
    if (query.includes('#')) return mentionTarget ? blockOptions(mentionTarget.id, query.split('#')[1] ?? '', 40) : []
    const out: Option[] = ready.filter((a) => a.title.toLowerCase().includes(query)).slice(0, 6)
      .map((a) => ({ key: `a:${a.id}`, icon: 'article', title: a.title, detail: '整篇', ref: { kind: 'article', articleId: a.id }, drill: a.title }))
    const local = contextArticle ? index[contextArticle] : null
    if (contextArticle && local) {
      out.push(...local.notes.filter((n) => `${n.body} ${n.answer ?? ''}`.toLowerCase().includes(query)).slice(0, 4)
        .map((n): Option => ({ key: `n:${n.id}`, icon: 'note', title: clip(n.body, 70), detail: '我的笔记', ref: { kind: 'note', articleId: contextArticle, noteId: n.id } })))
      if (query) out.push(...blockOptions(contextArticle, query, 8))
      else out.push(...local.blocks.filter((b) => b.kind === 'heading').slice(0, 8)
        .map((b): Option => ({ key: `b:${contextArticle}:${b.id}`, icon: 'block', title: b.text, detail: '章节', ref: { kind: 'block', articleId: contextArticle, blockId: b.id } })))
    }
    return out
  }, [menu, ready, index, contextArticle, mentionTarget])
  const commands = useMemo(() => menu?.kind === '/' ? templates.filter((row) => row.command.includes(menu.query) || row.label.includes(menu.query)) : [], [menu])
  const count = menu?.kind === '@' ? options.length : commands.length

  const detect = (text: string, caret: number) => {
    const before = text.slice(0, caret)
    const at = /(^|\s)@([^\s@]*)$/.exec(before)
    const slash = /(?:^|\n)\/([^\s/]*)$/.exec(before)
    if (at) setMenu({ kind: '@', query: at[2], start: caret - at[2].length - 1, active: 0 })
    else if (slash) setMenu({ kind: '/', query: slash[1], start: caret - slash[1].length - 1, active: 0 })
    else setMenu(null)
  }
  const replace = (replacement: string) => {
    if (!menu || !input.current) return draft.text
    return draft.text.slice(0, menu.start) + replacement + draft.text.slice(input.current.selectionStart)
  }
  const choose = (option: Option) => {
    const refs = draft.refs.some((r) => sameRef(r, option.ref)) || draft.refs.length >= maxRefs ? draft.refs : [...draft.refs, option.ref]
    onDraft({ ...draft, text: replace(''), refs })
    setMenu(null); input.current?.focus()
  }
  const drill = (option: Option) => {
    if (!option.drill || !menu) return
    const text = replace(`@${option.drill}#`)
    const caret = menu.start + option.drill.length + 2
    onDraft({ ...draft, text })
    setTimeout(() => { input.current?.setSelectionRange(caret, caret); setMenu({ kind: '@', query: `${option.drill}#`, start: menu.start, active: 0 }) })
  }
  const command = (row: typeof templates[number]) => {
    const text = replace(row.text)
    onDraft({ ...draft, text })
    setMenu(null)
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(text.length, text.length) })
  }
  const insert = (marker: '@' | '/') => {
    const el = input.current
    const caret = el?.selectionStart ?? draft.text.length
    const before = draft.text.slice(0, caret)
    const prefix = marker === '/' ? (before && !before.endsWith('\n') ? '\n' : '') : (before && !/\s$/.test(before) ? ' ' : '')
    const text = before + prefix + marker + draft.text.slice(caret)
    const next = caret + prefix.length + 1
    onDraft({ ...draft, text }); detect(text, next)
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(next, next) })
  }
  const submit = () => {
    if (composing.current || !draft.text.trim() || busy) return
    setMenu(null); setPanel(null); onSend()
  }
  const onKey = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === '.' && (event.metaKey || event.ctrlKey) && busy) { event.preventDefault(); onStop(); return }
    if (menu && event.key === 'Escape') { event.preventDefault(); setMenu(null); return }
    if (menu && count) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setMenu({ ...menu, active: (menu.active + (event.key === 'ArrowDown' ? 1 : -1) + count) % count }); return }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        if (menu.kind === '@') choose(options[Math.min(menu.active, count - 1)]); else command(commands[Math.min(menu.active, count - 1)])
        return
      }
      if (event.key === 'ArrowRight' && menu.kind === '@' && options[menu.active]?.drill) { event.preventDefault(); drill(options[menu.active]); return }
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit() }
  }

  const label = tokenHubModel ? `TokenHub · ${tokenHubModel}` : chatModelLabel(model, modelId)
  const hubChoices = [...new Set([model.tokenHubModel, ...(tokenHubModel ? [tokenHubModel] : []), ...tokenHubModels])]
  const matches = (text: string) => text.toLowerCase().includes(modelQuery.trim().toLowerCase())
  const defaultThinking = model.thinking ? model.effort : 'off'

  return <div className={`ac-composer${docked ? ' docked' : ''}`} ref={root}>
    {menu && (count > 0 || menu.kind === '@') && <div className="ac-menu" role="listbox">
      {menu.kind === '/' ? commands.map((row, i) => <button key={row.command} type="button" role="option" aria-selected={i === menu.active} className={i === menu.active ? 'on' : ''}
        onMouseDown={(e) => e.preventDefault()} onClick={() => command(row)} onMouseEnter={() => setMenu({ ...menu, active: i })}>
        <Slash size={13} /><span className="t">/{row.command}</span><small>{row.label}</small>
      </button>) : options.length ? options.map((option, i) => {
        const Icon = icons[option.icon]
        return <button key={option.key} type="button" role="option" aria-selected={i === menu.active} className={i === menu.active ? 'on' : ''}
          onMouseDown={(e) => e.preventDefault()} onClick={() => choose(option)} onMouseEnter={() => setMenu({ ...menu, active: i })}>
          <Icon size={13} /><span className="t">{option.title}</span><small>{option.detail}</small>
          {option.drill && <span className="drill" title="选择其中的段落 (→)" onClick={(e) => { e.stopPropagation(); drill(option) }}><BookOpen size={12} />段落</span>}
        </button>
      }) : <p className="empty">{ready.length ? '没有匹配项' : '还没有可引用的文章'}</p>}
    </div>}
    {panel === 'model' && <div className="ac-menu ac-model-menu" role="group" aria-label="选择模型和思考强度">
      <div className="ac-model-list">
        {configuredModels.includes('tokenhub') && hubChoices.length > 5 && <input type="search" value={modelQuery} placeholder="搜索模型…" aria-label="搜索模型" onChange={(e) => setModelQuery(e.target.value)} />}
        {configuredModels.filter((id) => id !== 'tokenhub' && matches(chatModelLabel(model, id))).map((id) => <button type="button" key={id} aria-pressed={id === modelId && !tokenHubModel} onClick={() => { onModel(id); setPanel(null) }}>{chatModelLabel(model, id)}</button>)}
        {configuredModels.includes('tokenhub') && hubChoices.filter((id) => matches(`TokenHub · ${id}`)).map((id) => <button type="button" key={`hub:${id}`} aria-pressed={id === tokenHubModel} onClick={() => { onModel('tokenhub', id); setPanel(null) }}>TokenHub · {id}</button>)}
        {!configuredModels.length && <p className="empty">尚未配置聊天模型。</p>}
      </div>
      {modelId !== 'tokenhub'
        ? <div className="ac-effort">
          <div className="ac-effort-head"><span>思考</span><b>{(draft.thinking ?? 'default') === 'default' ? `默认：${thinkingOptions[defaultThinking]}` : thinkingOptions[draft.thinking ?? 'default']}</b></div>
          <input type="range" min={0} max={efforts.length - 1} step={1} aria-label="思考强度" value={efforts.indexOf(draft.thinking ?? 'default')}
            onChange={(e) => onDraft({ ...draft, thinking: efforts[Number(e.target.value)] })} />
          <div className="ac-effort-scale"><span>默认</span><span>关闭</span><span>低</span><span>高</span><span>最高</span></div>
          <p className="ac-effort-note">请求值，实际能力取决于模型。</p>
        </div>
        : <p className="ac-effort-note">TokenHub 的思考由模型决定。</p>}
      <button type="button" className="ac-menu-link" onClick={() => { setPanel(null); onModelSettings() }}>配置模型…</button>
    </div>}
    <div className="ac-frame">
      {!!draft.refs.length && <div className="ac-refs">
        {draft.refs.map((ref, i) =>
          <span className="chip" key={i}><span title={describe(ref)}>{describe(ref)}</span><button type="button" title="移除引用" onClick={() => onDraft({ ...draft, refs: draft.refs.filter((_, j) => j !== i) })}><X size={11} /></button></span>)}
      </div>}
      <textarea ref={input} rows={1} value={draft.text} maxLength={40000} placeholder="问论文，@ 引用段落，/ 用模板…" aria-label="消息"
        onChange={(e) => { onDraft({ ...draft, text: e.target.value }); if (!composing.current) detect(e.target.value, e.target.selectionStart) }}
        onCompositionStart={() => { composing.current = true; setMenu(null) }}
        onCompositionEnd={(e) => { composing.current = false; detect(e.currentTarget.value, e.currentTarget.selectionStart) }}
        onKeyDown={onKey} onClick={(e) => { setPanel(null); detect(draft.text, e.currentTarget.selectionStart) }} onBlur={() => setMenu(null)} />
      <div className="ac-toolbar">
        <button type="button" className="ac-tool-btn" title="引用段落、章节或笔记 (@)" disabled={draft.refs.length >= maxRefs} onClick={() => insert('@')}><AtSign size={15} /></button>
        <button type="button" className="ac-tool-btn" title="提问模板 (/)" onClick={() => insert('/')}><Slash size={15} /></button>
        {paper
          ? <button type="button" className="ac-paper-chip" title="换一篇论文" disabled={busy} onClick={onPickPaper}><FileText size={13} /><span>{paper.title}</span></button>
          : <button type="button" className="ac-paper-add" disabled={busy} onClick={onPickPaper}><FileText size={13} />选择论文</button>}
        <div className="ac-controls">
          <div className="ac-control-row">
            <span className="ac-context" title={`上一轮请求约 ${context.used.toLocaleString('zh-CN')} token，窗口 ${context.window.toLocaleString('zh-CN')} token`}>
              {`${kilo(context.used)} / ${kilo(context.window)}`}<i style={{ width: `${Math.min(100, (context.used / context.window) * 100)}%` }} />
            </span>
            <button type="button" className="ac-model-btn" title={label} aria-expanded={panel === 'model'} disabled={busy} onClick={() => { setMenu(null); setModelQuery(''); setPanel(panel ? null : 'model') }}><Cpu size={13} /><span>{label}</span></button>
          </div>
        </div>
        {busy ? <button type="button" className="ac-send stop" title={`停止 (${mac ? '⌘' : 'Ctrl'}+.)`} onClick={onStop}><Square size={13} /></button>
          : <button type="button" className="ac-send" title="发送 (Enter)" disabled={!draft.text.trim()} onClick={submit}><ArrowUp size={16} /></button>}
      </div>
    </div>
  </div>
}
