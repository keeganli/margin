import { memo, useMemo } from 'react'
import { AlertCircle, BookOpenText, Brain, Copy, FileSearch, ListTree, Loader2, NotebookPen, RotateCcw, Search, Sigma, StickyNote } from 'lucide-react'
import { messageParts, type ChatMessage, type Part, type Source, type ToolPart } from '../../../shared/chat'
import { unpackAnswer, answerMarkdown } from '../../../shared/workflows'
import { plainAnswer, renderMessage } from '../render'

const tools: Record<string, { icon: typeof Search; verb: string }> = {
  outline: { icon: ListTree, verb: '看目录' },
  read: { icon: BookOpenText, verb: '读' },
  search: { icon: Search, verb: '搜索' },
  find: { icon: Sigma, verb: '查找' },
  read_notes: { icon: StickyNote, verb: '看笔记' },
}

const seconds = (ms?: number) => ms === undefined ? '' : ms < 1000 ? '<1s' : `${Math.round(ms / 1000)}s`
const kilo = (n: number) => n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)

function toolTarget(part: ToolPart): string {
  const args = part.args ?? {}
  const paper = typeof args.paper === 'string' ? args.paper : ''
  if (part.name === 'search' && typeof args.query === 'string') return `${paper} “${args.query.slice(0, 40)}”`
  if (part.name === 'find') return `${paper} ${({ equation: '公式', figure: '图', table: '表' } as Record<string, string>)[String(args.kind)] ?? ''} (${String(args.number ?? '')})`
  return paper
}

function Tool({ part, pdfArticles, onOpenSource, onOpenPdf }: { part: ToolPart; pdfArticles: ReadonlySet<string>; onOpenSource: (source: Source) => void; onOpenPdf: (source: Source) => void }) {
  const meta = tools[part.name] ?? { icon: FileSearch, verb: part.name }
  const Icon = meta.icon
  const pages = [...new Map((part.sources ?? []).filter((source) => source.page && pdfArticles.has(source.ref.articleId)).map((source) => [source.page, source])).values()].slice(0, 6)
  return <details className={`ac-tool ${part.state}`}>
    <summary>
      {part.state === 'running' ? <Loader2 size={13} className="spin" /> : part.state === 'error' ? <AlertCircle size={13} /> : <Icon size={13} />}
      <span className="ac-tool-verb">{meta.verb}</span>
      <span className="ac-tool-target">{toolTarget(part)}</span>
      {part.summary && <span className="ac-tool-result">{part.name === 'read' ? part.summary : part.summary.replace(/^.*? · /, '')}</span>}
      {part.state === 'error' && <span className="ac-tool-result">{part.error}</span>}
    </summary>
    <div className="ac-tool-body">
      {!!part.sources?.length && <div className="ac-tool-sources">{part.sources.slice(0, 24).map((source) =>
        <button key={source.id} type="button" className="chip" title="定位到阅读器原文" onClick={() => onOpenSource(source)}>{source.label}{source.page ? ` · p.${source.page}` : ''}</button>)}
        {part.sources.length > 24 && <span className="ac-muted">另 {part.sources.length - 24} 块</span>}
      </div>}
      {!!pages.length && <div className="ac-tool-sources">{pages.map((source) => <button key={source.id} type="button" className="chip" onClick={() => onOpenPdf(source)}>PDF 第 {source.page} 页</button>)}</div>}
      {!part.sources?.length && part.output && <pre className="ac-tool-output">{part.output.slice(0, 1500)}{part.output.length > 1500 ? '…' : ''}</pre>}
    </div>
  </details>
}

const Text = memo(function Text({ text, labels }: { text: string; labels: ReadonlyMap<string, string> }) {
  return <div className="md" dangerouslySetInnerHTML={{ __html: renderMessage(text, labels) }} />
})

export function Assistant({ message, turn, labels, last, pdfArticles, onOpenSource, onOpenPdf, onRegenerate, onSaveNote }: {
  message: ChatMessage; turn?: ChatMessage; labels: ReadonlyMap<string, string>; last: boolean; pdfArticles: ReadonlySet<string>
  onOpenSource: (source: Source) => void; onOpenPdf: (source: Source) => void; onRegenerate: () => void; onSaveNote: () => void
}) {
  const legacyCard = !message.parts && turn?.workflow && turn.workflow !== 'ask' ? unpackAnswer(message.content, new Set(turn.sources?.map((row) => row.id))) : undefined
  const parts: Part[] = useMemo(() => legacyCard ? [{ type: 'text', text: answerMarkdown(message.content, new Set(turn?.sources?.map((row) => row.id))) }] : messageParts(message), [message, legacyCard, turn])
  const meta = message.meta
  const thinkingLive = message.pending && parts.at(-1)?.type === 'reasoning'
  return <div className="ac-msg ac-assistant">
    {message.modelLabel && <div className="ac-model">{message.modelLabel}</div>}
    {parts.map((part, i) => {
      if (part.type === 'reasoning') {
        const live = thinkingLive && i === parts.length - 1
        return <details key={i} className="ac-think" open={live || undefined}>
          <summary><Brain size={13} />{live ? '思考中…' : `思考${part.ms !== undefined ? ` ${seconds(part.ms)}` : '过程'}`}</summary>
          <div>{part.text}</div>
        </details>
      }
      if (part.type === 'tool') return <Tool key={part.id} part={part} pdfArticles={pdfArticles} onOpenSource={onOpenSource} onOpenPdf={onOpenPdf} />
      return <Text key={i} text={part.text} labels={labels} />
    })}
    {message.pending && !parts.some((part) => part.type === 'text') && !thinkingLive && <div className="ac-status"><span className="ac-dots"><i /><i /><i /></span>{message.activity ?? '等待模型…'}</div>}
    {message.error && <div className="ac-error"><AlertCircle size={13} />{message.error}{last && <button type="button" onClick={onRegenerate}>重试</button>}</div>}
    {!message.pending && <div className="ac-foot">
      {meta && <span className="ac-meta" title={meta.usage ? `输入 ${meta.usage.input.toLocaleString()} token，输出 ${meta.usage.output.toLocaleString()} token${meta.usage.cached ? `，其中 ${meta.usage.cached.toLocaleString()} 命中缓存` : ''}` : undefined}>
        {[meta.steps > 1 ? `${meta.steps} 步` : '', meta.usage ? `输入 ${kilo(meta.usage.input)}${meta.usage.cached ? `（缓存 ${kilo(meta.usage.cached)}）` : ''} · 输出 ${kilo(meta.usage.output)}` : '', seconds(meta.ms),
          meta.stopped === 'limit' ? '已达读取上限' : '', meta.noTools ? '未使用工具' : ''].filter(Boolean).join(' · ')}
      </span>}
      <span className="ac-actions">
        {message.content && <button type="button" title="复制" onClick={() => void navigator.clipboard.writeText(plainAnswer(message.content))}><Copy size={13} /></button>}
        {message.content && <button type="button" title="存为笔记：保存到引用的段落下" onClick={onSaveNote}><NotebookPen size={13} /></button>}
        {last && <button type="button" title="重新生成" onClick={onRegenerate}><RotateCcw size={13} /></button>}
      </span>
    </div>}
  </div>
}
