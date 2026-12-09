import { useMemo, useState } from 'react'
import { Check, FileText, Link, MoreHorizontal, Pause, Pencil, RefreshCw, Search, Sparkles, Trash2, Upload, X } from 'lucide-react'
import type { Article, ArticleCard, Secrets } from '../../shared/articles'
import { engineNames, type Settings } from '../../shared/settings'
import { studyReady, type EngineStatus } from '../../shared/study'
import type { Progress } from './ArticlePage'
import { StudySteps, studyEngine, studyPercent } from './StudySteps'
import { displayCombo } from './shortcuts'

type Filter = 'all' | 'ready' | 'studying' | 'waiting'
type Props = {
  articles: Article[]
  cards: Record<string, ArticleCard>
  progress: Record<string, Progress>
  settings: Settings
  secrets: Secrets
  engines: EngineStatus[]
  onOpen: (id: string) => void
  onImportPdf: () => void
  onImportUrl: (url: string, format: 'pdf' | 'html') => Promise<boolean>
  onStudy: (id: string) => void
  onPause: (id: string) => void
  onRetry: (id: string) => void
  onReparse: (id: string) => void
  onRestudy: (id: string) => void
  onRename: (id: string, title: string) => void
  onRemove: (id: string) => void
  onSettings: (section: 'ai' | 'parsing') => void
}

const clip = (text: string, n: number) => text.length > n ? `${text.slice(0, n)}…` : text
const relative = (at?: number) => {
  if (!at) return '—'
  const minutes = Math.round((Date.now() - at) / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.round(hours / 24)
  if (days === 1) return '昨天'
  if (days < 7) return `${days} 天前`
  return new Date(at).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })
}
const date = (at: number) => new Date(at).toDateString() === new Date().toDateString() ? '今天' : new Date(at).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })
const readable = (a: Article) => a.status === 'ready' && studyReady(a.study)
const studying = (a: Article) => a.status === 'ready' && ['queued', 'reading', 'translating'].includes(a.study?.status ?? '')
const order = (a: Article) => ({ reading: 0, translating: 0, queued: 1, failed: 2, paused: 3, stale: 4, idle: 5, done: 9 } as Record<string, number>)[a.study?.status ?? 'idle'] ?? 5

function Status({ article }: { article: Article }) {
  if (article.status === 'failed') return <span className="status bad"><i />解析失败</span>
  if (article.status !== 'ready') return <span className="status run"><i />解析中</span>
  const s = article.study?.status
  if (studyReady(article.study)) return <span className="status ok"><i />可阅读{article.study?.issues ? ` · ${article.study.issues} 块未译` : ''}</span>
  if (s === 'reading' || s === 'translating') return <span className="status run"><i />学习中 {studyPercent(article)}%</span>
  if (s === 'queued') return <span className="status run"><i />排队学习</span>
  if (s === 'failed') return <span className="status bad"><i />学习中断</span>
  return <span className="status wait"><i />待学习</span>
}

function Cover({ card, title }: { card?: ArticleCard; title: string }) {
  return <div className="cover">{card?.image ? <img src={card.image} alt="" loading="lazy" /> : <span className="cover-letter">{title.trim().slice(0, 1).toUpperCase()}</span>}</div>
}

export function Home({ articles, cards, progress, settings, secrets, engines, onOpen, onImportPdf, onImportUrl, onStudy, onPause, onRetry, onReparse, onRestudy, onRename, onRemove, onSettings }: Props) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [url, setUrl] = useState<{ value: string; format: 'pdf' | 'html' } | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const [rename, setRename] = useState<{ id: string; value: string } | null>(null)
  const engine = engines.find((row) => row.id === settings.ai.engine)
  const needle = query.trim().toLowerCase()
  const match = (a: Article) => !needle || a.title.toLowerCase().includes(needle) || (cards[a.id]?.authors ?? '').toLowerCase().includes(needle)
  const continueReading = useMemo(() => {
    const done = articles.filter(readable)
    const read = done.filter((a) => progress[a.id]).sort((a, b) => progress[b.id].at - progress[a.id].at)
    const fresh = done.filter((a) => !progress[a.id]).sort((a, b) => (b.study?.finishedAt ?? 0) - (a.study?.finishedAt ?? 0))
    return [...read, ...fresh].slice(0, 2)
  }, [articles, progress])
  // A top-up keeps an article readable, but its progress and pause control still belong here.
  const learning = articles.filter((a) => !readable(a) || studying(a)).filter(match).sort((a, b) => order(a) - order(b) || b.created - a.created)
  const counts = { all: articles.length, ready: articles.filter(readable).length, studying: articles.filter(studying).length, waiting: articles.filter((a) => !readable(a) && !studying(a)).length }
  const listed = articles.filter(match).filter((a) => filter === 'all' || (filter === 'ready' ? readable(a) : filter === 'studying' ? studying(a) : !readable(a) && !studying(a)))
  const submitUrl = async () => { if (url?.value.trim() && await onImportUrl(url.value.trim(), url.format)) setUrl(null) }

  const actions = (a: Article, key: string) => menu === key && (
    <div className="row-menu" onMouseLeave={() => setMenu(null)}>
      <button onClick={() => { setRename({ id: a.id, value: a.title }); setMenu(null) }}><Pencil size={13} />重命名</button>
      {readable(a) && (a.study?.issues ?? 0) > 0 && <button onClick={() => { setMenu(null); onStudy(a.id) }}><Sparkles size={13} />补译 {a.study!.issues} 块</button>}
      {a.status === 'ready' && a.study && a.study.status !== 'idle' && <button onClick={() => { setMenu(null); onRestudy(a.id) }}><Sparkles size={13} />重新 AI 学习</button>}
      {a.status === 'ready' && <button disabled={a.reparsing} onClick={() => { setMenu(null); onReparse(a.id) }}><RefreshCw size={13} />重新解析</button>}
      <button className="danger" onClick={() => { setMenu(null); onRemove(a.id) }}><Trash2 size={13} />删除</button>
    </div>
  )
  const titleOf = (a: Article) => rename?.id === a.id
    ? <input className="rename" autoFocus value={rename.value} onClick={(e) => e.stopPropagation()} onChange={(e) => setRename({ id: a.id, value: e.target.value })}
      onBlur={() => { if (rename.value.trim() && rename.value !== a.title) onRename(a.id, rename.value); setRename(null) }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRename(null) }} />
    : <span className="t">{a.title}</span>

  const learnAction = (a: Article) => {
    if (a.status === 'failed') return <button className="btn small" onClick={() => onRetry(a.id)}>重新解析</button>
    if (a.status !== 'ready') return <span className="meta">等待解析完成</span>
    const s = a.study?.status
    if (s === 'reading' || s === 'translating' || s === 'queued') return <button className="btn ghost small" onClick={() => onPause(a.id)}><Pause size={13} />{s === 'queued' ? '移出队列' : '暂停'}</button>
    if (s === 'failed' || s === 'paused') return <button className="btn small" onClick={() => onStudy(a.id)}>{a.study?.total ? `从第 ${Math.min(a.study.done + 1, a.study.total)} 段继续` : '继续学习'}</button>
    return <button className="btn accent small" disabled={!engine?.available} title={engine?.available ? undefined : '请先在设置中配置 AI 引擎'} onClick={() => onStudy(a.id)}><Sparkles size={13} />AI 学习</button>
  }
  const learnDetail = (a: Article) => {
    const s = a.study
    if (a.status === 'failed') return <span className="meta bad">{a.detail ?? '解析失败'}</span>
    if (a.status !== 'ready') return <span className="meta">{a.detail ?? 'MinerU 解析中'}</span>
    if (s?.status === 'reading' || s?.status === 'translating') return <span className="engine">{studyEngine(a)}</span>
    if (s?.status === 'queued') return <span className="meta">排队中 · 一次学习一篇</span>
    if (s?.status === 'failed') return <span className="meta bad">{s.detail ?? '学习中断'}</span>
    if (s?.status === 'paused') return <span className="meta">已暂停{s.total ? ` · 已译 ${s.done}/${s.total} 段` : ''}</span>
    if (s?.status === 'stale') return <span className="meta">重新解析后需要重新学习</span>
    return <span className="meta">已解析{cards[a.id]?.authors ? ` · ${clip(cards[a.id]!.authors!, 40)}` : ''}</span>
  }

  if (!articles.length) return (
    <div className="home"><div className="home-inner onboarding">
      <h1 className="hero">读论文，让 AI 先读一遍。</h1>
      <p className="lead">导入 PDF 后点「AI 学习」。AI 从头到尾通读、按上下文逐段翻译；读完后可以在任意一段旁批注提问。</p>
      <div className="card setup">
        <div><h5>① 解析 · MinerU</h5><p>把 PDF 转成可阅读的正文。</p>
          {secrets.mineru ? <span className="ok"><Check size={14} />已配置</span> : <button className="btn small accent" onClick={() => onSettings('parsing')}>填写 API Key</button>}</div>
        <div><h5>② AI 引擎</h5><p>{engine?.available ? `${engineNames[engine.id]} · ${engine.detail}` : engines.filter((e) => e.available).length ? `已检测到：${engines.filter((e) => e.available).map((e) => engineNames[e.id]).join('、')}` : '本机 Codex、Pi，或 DeepSeek、TokenHub API。'}</p>
          {engine?.available ? <span className="ok"><Check size={14} />{engineNames[engine.id]}</span> : <button className="btn small accent" onClick={() => onSettings('ai')}>选择引擎</button>}</div>
        <div><h5>③ 导入第一篇</h5><p>本地 PDF 或公开链接。</p><button className="btn small" disabled={!secrets.mineru} onClick={onImportPdf}><Upload size={13} />导入 PDF</button></div>
      </div>
      <div className="drop-zone">把 PDF 拖到这里</div>
    </div></div>
  )

  return (
    <div className="home"><div className="home-inner">
      <header className="home-head">
        <h1>文库</h1>
        <span className="sub">{articles.length} 篇{counts.studying ? ` · ${counts.studying} 篇在学习` : ''}</span>
        <span className="spacer" />
        <label className="search"><Search size={14} /><input value={query} placeholder="搜索标题、作者" onChange={(e) => setQuery(e.target.value)} />{query ? <button onClick={() => setQuery('')}><X size={12} /></button> : <kbd>{displayCombo(settings.shortcuts.palette)}</kbd>}</label>
        <div className="url-anchor">
          <button className="btn" onClick={() => setUrl(url ? null : { value: '', format: 'pdf' })}><Link size={14} />链接</button>
          {url && <form className="url-pop" onSubmit={(e) => { e.preventDefault(); void submitUrl() }}>
            <input autoFocus value={url.value} placeholder="https://…" onChange={(e) => setUrl({ ...url, value: e.target.value })} onKeyDown={(e) => e.key === 'Escape' && setUrl(null)} />
            <select value={url.format} onChange={(e) => setUrl({ ...url, format: e.target.value as 'pdf' | 'html' })}><option value="pdf">PDF</option><option value="html">网页</option></select>
            <button className="btn accent small" disabled={!url.value.trim()}>解析</button>
          </form>}
        </div>
        <button className="btn primary" onClick={onImportPdf}><Upload size={14} />导入 PDF</button>
      </header>

      {continueReading.length > 0 && !needle && <>
        <div className="section-title"><h2>继续阅读</h2></div>
        <div className={`continue n${continueReading.length}`}>
          {continueReading.map((a, i) => {
            const p = progress[a.id], card = cards[a.id]
            return <div key={a.id} className={`card read-card${i ? ' compact' : ''}`} onClick={() => onOpen(a.id)}>
              <Cover card={card} title={a.title} />
              <div className="read-main">
                <h3>{a.title}</h3>
                {card?.authors && <div className="authors">{clip(card.authors, 90)}</div>}
                <div className="where">{p?.section ? <span>读到 <b>{clip(p.section, 30)}</b></span> : <span>还没开始读</span>}{card?.threads ? <span>{card.threads} 条批注</span> : null}</div>
                <div className="bar-track"><i style={{ width: `${Math.round((p?.ratio ?? 0) * 100)}%` }} /></div>
                {i === 0 && card?.lastQuestion && <p className="last-note">“{clip(card.lastQuestion.text, 60)}”{card.lastQuestion.answered ? ' · AI 已回复' : ''}</p>}
                <div className="card-foot"><button className={`btn small${i ? '' : ' accent'}`}>{p ? '继续阅读' : '开始阅读'}</button><span className="meta">{p ? relative(p.at) : `学完于 ${relative(a.study?.finishedAt)}`}</span></div>
              </div>
            </div>
          })}
        </div>
      </>}

      {learning.length > 0 && <>
        <div className="section-title"><h2>AI 学习</h2><span className="count">一次学习一篇，其余排队{engine ? ` · ${engineNames[engine.id]}` : ''}</span>
          {!engine?.available && <button className="link" onClick={() => onSettings('ai')}>配置 AI 引擎</button>}</div>
        <div className="card studying">
          {learning.map((a) => (
            <div key={a.id} className="study-row">
              <div className="study-title" onClick={() => a.status === 'ready' && onOpen(a.id)}><h4>{titleOf(a)}</h4>{learnDetail(a)}</div>
              <div>
                <StudySteps article={a} />
                {(a.study?.status === 'reading' || a.study?.status === 'translating') && <>
                  <div className="bar-track"><i style={{ width: `${studyPercent(a)}%` }} /></div>
                  <div className="sub-progress">{a.study.status === 'reading' ? '正在通读全文' : `第 ${a.study.done + 1} / ${a.study.total} 段 · 正在翻译「${clip(a.study.current ?? '', 36)}」`}{a.study.detail ? ` · ${a.study.detail}` : ''}</div>
                </>}
              </div>
              <div className="row-end">{learnAction(a)}<button className="more" onClick={() => setMenu(menu === `l:${a.id}` ? null : `l:${a.id}`)}><MoreHorizontal size={15} /></button>{actions(a, `l:${a.id}`)}</div>
            </div>
          ))}
        </div>
      </>}

      <div className="section-title"><h2>全部文献</h2>
        <div className="right">{([['all', '全部'], ['ready', '可阅读'], ['studying', '学习中'], ['waiting', '待学习']] as [Filter, string][]).map(([key, label]) => (
          <button key={key} className={`chip${filter === key ? ' on' : ''}`} onClick={() => setFilter(key)}>{label} {counts[key]}</button>))}</div></div>
      <div className="card library">
        <div className="lib-row head"><span>标题</span><span>最近阅读</span><span>导入</span><span>批注</span><span>状态</span><span /></div>
        {listed.map((a) => (
          <div key={a.id} className="lib-row" onClick={() => onOpen(a.id)}>
            <div className="lib-title"><FileText size={14} /><div>{titleOf(a)}{cards[a.id]?.authors && <div className="a">{clip(cards[a.id]!.authors!, 80)}</div>}</div></div>
            <span className="meta">{relative(progress[a.id]?.at)}</span>
            <span className="meta">{date(a.created)}</span>
            <span className="meta">{cards[a.id]?.threads || '—'}</span>
            <Status article={a} />
            <div className="row-end" onClick={(e) => e.stopPropagation()}><button className="more" onClick={() => setMenu(menu === a.id ? null : a.id)}><MoreHorizontal size={15} /></button>{actions(a, a.id)}</div>
          </div>
        ))}
        {!listed.length && <p className="empty">没有匹配的文献</p>}
      </div>
      <p className="drop-hint">把 PDF 拖进窗口即可导入 · 导入后先解析，点「AI 学习」后才翻译</p>
    </div></div>
  )
}
