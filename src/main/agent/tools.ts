import { blockSource, type Block } from '../../shared/blocks'
import type { ArticleNote } from '../../shared/articles'
import { estimateTokens } from '../../shared/paper-reading'
import type { ToolSpec } from '../deepseek'

/** A paper the chat may read, addressed by the model as `P1`, `P2`… instead of its 64-character ID. */
export type PaperRef = { alias: string; id: string; title: string; blocks: Block[]; notes: () => ArticleNote[] }
export type ToolHit = { articleId: string; blockId: string }
export type ToolResult = { output: string; summary: string; hits: ToolHit[] }
export class ToolError extends Error {}

const blockId = /^b-[a-z0-9]{1,8}(?:-\d{1,5})?$/
export const anchorPattern = /\b(P\d{1,2}):(b-[a-z0-9]{1,8}(?:-\d{1,5})?)\b/g
export const anchor = (paper: PaperRef, block: Block) => `[${paper.alias}:${block.id}]`
const readLimit = 6000
const clip = (text: string, n: number) => text.length > n ? `${text.slice(0, n)}…` : text

export type Section = { block: Block; title: string; depth: number; start: number; end: number }
export function sections(blocks: Block[]): Section[] {
  const heads = blocks.flatMap((block, start) => block.kind === 'heading' ? [{ block, title: block.text, depth: block.depth ?? 1, start }] : [])
  return heads.map((head, i) => {
    const next = heads.slice(i + 1).find((row) => row.depth <= head.depth)
    return { ...head, end: next?.start ?? blocks.length }
  })
}
const sectionAt = (all: Section[], index: number) => all.filter((row) => row.start <= index && index < row.end).at(-1)

/** One block as the model sees it: anchor, page and source text. */
export function formatBlock(paper: PaperRef, block: Block): string {
  if (block.kind === 'heading') return `${'#'.repeat(Math.min(6, (block.depth ?? 1) + 1))} ${block.text} ${anchor(paper, block)}`
  const page = block.page === undefined ? '' : ` p.${block.page + 1}`
  return `${anchor(paper, block)}${page} ${blockSource(block)}`
}

export const paperText = (paper: PaperRef) => paper.blocks.map((block) => formatBlock(paper, block)).join('\n\n')
export const paperTokens = (paper: PaperRef) => estimateTokens(paperText(paper))

/** Outline + abstract, used when a paper does not fit the context window. */
export function paperDigest(paper: PaperRef): string {
  const outline = outlineLines(paper, 0, 80)
  const abstractHead = paper.blocks.findIndex((block) => block.kind === 'heading' && /^(?:abstract|摘要)$/i.test(block.text.trim()))
  const abstract = (abstractHead >= 0 ? paper.blocks.slice(abstractHead + 1, abstractHead + 4).filter((block) => block.kind !== 'heading') : paper.blocks.filter((block) => block.kind === 'text' && !block.meta).slice(0, 2))
    .map((block) => formatBlock(paper, block)).join('\n\n')
  return `### 目录\n${outline.join('\n')}\n\n### 摘要\n${abstract || '（未识别到摘要）'}`
}

function outlineLines(paper: PaperRef, from: number, count: number): string[] {
  return sections(paper.blocks).slice(from, from + count).map((row) => `${'  '.repeat(Math.max(0, row.depth - 1))}- ${clip(row.title, 90)} [${paper.alias}:${row.block.id}] · ${row.end - row.start - 1} 块`)
}

const string = (description: string) => ({ type: 'string', description })
const paperArg = string('论文代号，如 P1')
export const toolSpecs: ToolSpec[] = [
  { type: 'function', function: { name: 'outline', description: '列出论文的章节目录，每项带锚点和块数。', parameters: { type: 'object', properties: { paper: paperArg, page: { type: 'integer', description: '页码，从 1 开始，每页 60 项' } }, required: ['paper'] } } },
  { type: 'function', function: { name: 'read', description: '从某个块开始读连续原文。from 是章节标题的锚点时读完整个章节（含小节）；内容过长时返回 cursor，可再传 cursor 接着读。', parameters: { type: 'object', properties: { paper: paperArg, from: string('起始块，如 b-3f2a 或 P1:b-3f2a'), cursor: string('上次 read 返回的续读位置') }, required: ['paper'] } } },
  { type: 'function', function: { name: 'search', description: '在论文正文中按关键词搜索，返回命中的块和所在章节。英文论文优先用英文术语。', parameters: { type: 'object', properties: { paper: paperArg, query: string('关键词，可多个，空格分隔'), limit: { type: 'integer', description: '最多返回几条，默认 8，最多 15' } }, required: ['paper', 'query'] } } },
  { type: 'function', function: { name: 'find', description: '按编号查公式、图或表，返回该块及前后上下文。', parameters: { type: 'object', properties: { paper: paperArg, kind: { type: 'string', enum: ['equation', 'figure', 'table'] }, number: string('编号，如 3、2.1、A1') }, required: ['paper', 'kind', 'number'] } } },
  { type: 'function', function: { name: 'read_notes', description: '读取用户在这篇论文上写的笔记。笔记是用户的想法，不是论文内容。', parameters: { type: 'object', properties: { paper: paperArg }, required: ['paper'] } } },
]

function paperOf(papers: PaperRef[], value: unknown): PaperRef {
  const alias = typeof value === 'string' ? value.trim().toUpperCase() : ''
  const paper = papers.find((row) => row.alias === alias)
  if (!paper) throw new ToolError(`没有论文 ${clip(String(value ?? ''), 20)}。本对话可读：${papers.map((row) => row.alias).join('、') || '无'}。`)
  return paper
}
function indexOf(paper: PaperRef, value: unknown): number {
  const raw = typeof value === 'string' ? value.trim().replace(/^\[|\]$/g, '').replace(/^P\d{1,2}:/i, '') : ''
  if (!blockId.test(raw)) throw new ToolError(`块 ${clip(String(value ?? ''), 30)} 格式不对，应为 b-xxxx。`)
  const index = paper.blocks.findIndex((block) => block.id === raw)
  if (index < 0) throw new ToolError(`${paper.alias} 中没有块 ${raw}。可先用 outline 或 search 找锚点。`)
  return index
}

function read(paper: PaperRef, args: Record<string, unknown>): ToolResult {
  const all = sections(paper.blocks)
  let start = 0, end = paper.blocks.length
  if (typeof args.cursor === 'string' && args.cursor) {
    const [from, until] = args.cursor.split('~')
    start = indexOf(paper, from)
    end = until && until !== 'end' ? indexOf(paper, until) : paper.blocks.length
  } else if (args.from !== undefined) {
    start = indexOf(paper, args.from)
    const head = all.find((row) => row.start === start)
    end = head ? head.end : paper.blocks.length
  }
  const lines: string[] = [], hits: ToolHit[] = []
  let tokens = 0, i = start
  for (; i < end; i++) {
    const line = formatBlock(paper, paper.blocks[i])
    const cost = estimateTokens(line)
    if (lines.length && tokens + cost > readLimit) break
    lines.push(cost > readLimit * 1.5 ? `${line.slice(0, readLimit * 3)}…[块过长，已截断]` : line)
    hits.push({ articleId: paper.id, blockId: paper.blocks[i].id })
    tokens += cost
  }
  const section = sectionAt(all, start)
  const more = i < end ? `\n\n[未读完。继续读请调用 read，cursor="${paper.blocks[i].id}~${end < paper.blocks.length ? paper.blocks[end].id : 'end'}"]` : '\n\n[已读到范围末尾]'
  return { output: `${paper.alias} · ${section?.title ?? '文首'}\n\n${lines.join('\n\n')}${more}`, summary: `${clip(section?.title ?? '文首', 40)} · ${hits.length} 块${i < end ? '（未完）' : ''}`, hits }
}

const stop = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were', 'into', 'its', 'our', 'their', 'what', 'how', 'why', '论文', '文章', '作者', '什么', '怎么', '这个', '一下'])
function terms(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z0-9][a-z0-9_-]+|\p{Script=Han}+/gu) ?? []
  return words.flatMap((word) => /\p{Script=Han}/u.test(word) ? (word.length === 1 ? [word] : Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2))) : [word]).filter((term) => !stop.has(term))
}

/** BM25 over the paper's blocks; headings of the enclosing section count towards a block's text. */
function search(paper: PaperRef, args: Record<string, unknown>): ToolResult {
  const query = typeof args.query === 'string' ? args.query.slice(0, 300) : ''
  const wanted = [...new Set(terms(query))].slice(0, 24)
  if (!wanted.length) throw new ToolError('query 为空。')
  const limit = Math.min(15, Math.max(1, Math.round(Number(args.limit) || 8)))
  const all = sections(paper.blocks)
  const docs = paper.blocks.map((block, index) => block.kind === 'heading' || block.kind === 'refs' ? null : { index, words: terms(`${blockSource(block)} ${sectionAt(all, index)?.title ?? ''}`) })
  const live = docs.filter((doc): doc is { index: number; words: string[] } => Boolean(doc?.words.length))
  const average = live.reduce((n, doc) => n + doc.words.length, 0) / Math.max(1, live.length)
  const frequency = new Map(wanted.map((term) => [term, live.filter((doc) => doc.words.includes(term)).length]))
  const ranked = live.map((doc) => {
    let score = 0
    for (const term of wanted) {
      const tf = doc.words.filter((word) => word === term).length
      if (!tf) continue
      const df = frequency.get(term) ?? 0
      score += Math.log(1 + (live.length - df + 0.5) / (df + 0.5)) * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * doc.words.length / average))
    }
    return { index: doc.index, score }
  }).filter((row) => row.score > 0).sort((a, b) => b.score - a.score).slice(0, limit)
  if (!ranked.length) return { output: `${paper.alias} 中没有找到与“${clip(query, 60)}”相关的块。可换同义词、英文术语，或用 outline 看目录。`, summary: `“${clip(query, 30)}” · 无结果`, hits: [] }
  const lines = ranked.map(({ index }) => {
    const block = paper.blocks[index]
    const page = block.page === undefined ? '' : ` p.${block.page + 1}`
    return `${anchor(paper, block)}${page} §${clip(sectionAt(all, index)?.title ?? '文首', 50)}\n${clip(blockSource(block).replace(/\s+/g, ' '), 400)}`
  })
  return { output: `${paper.alias} 搜索“${clip(query, 60)}”，共 ${ranked.length} 条（按相关度）。需要上下文时用 read 从锚点读。\n\n${lines.join('\n\n')}`, summary: `“${clip(query, 30)}” · ${ranked.length} 处`, hits: ranked.map(({ index }) => ({ articleId: paper.id, blockId: paper.blocks[index].id })) }
}

function label(block: Block): string | undefined {
  const text = block.caption ?? blockSource(block)
  const named = /(?:equation|eq\.?|figure|fig\.?|table|tab\.?|公式|式|图|表)\s*[（(]?\s*([a-z]?\d+(?:[.\-]\d+)*[a-z]?)\s*[）)]?/i.exec(text)
  const tagged = block.kind === 'math' ? /\\tag\{([^{}]{1,12})\}|\((\d+(?:\.\d+)*[a-z]?)\)\s*(?:\$+)?\s*$/.exec(text) : null
  return (tagged?.[1] ?? tagged?.[2] ?? named?.[1])?.toLowerCase()
}

function find(paper: PaperRef, args: Record<string, unknown>): ToolResult {
  const kind = args.kind === 'equation' ? 'math' : args.kind === 'figure' || args.kind === 'table' ? args.kind : undefined
  const number = typeof args.number === 'string' || typeof args.number === 'number' ? String(args.number).trim().replace(/^[（(]|[）)]$/g, '').toLowerCase() : ''
  if (!kind || !number) throw new ToolError('kind 应为 equation、figure 或 table，number 不能为空。')
  const name = { math: '公式', figure: '图', table: '表' }[kind]
  const matches = paper.blocks.flatMap((block, i) => block.kind === kind && label(block) === number ? [i] : []).slice(0, 3)
  if (!matches.length) return { output: `${paper.alias} 中没有找到${name} (${number})。解析文本可能缺失该${name}或编号没有被识别；可用 search 搜正文中的“(${number})”或相关术语。`, summary: `${name} (${number}) · 未找到`, hits: [] }
  const picked = new Set<number>()
  for (const i of matches) for (let j = Math.max(0, i - 2); j <= Math.min(paper.blocks.length - 1, i + 2); j++) picked.add(j)
  const ordered = [...picked].sort((a, b) => a - b)
  const all = sections(paper.blocks)
  const first = paper.blocks[matches[0]]
  return { output: `${paper.alias} ${name} (${number})，§${sectionAt(all, matches[0])?.title ?? '文首'}，含前后各 2 块：\n\n${ordered.map((i) => formatBlock(paper, paper.blocks[i])).join('\n\n')}`,
    summary: `${name} (${number})${first.page === undefined ? '' : ` · 第 ${first.page + 1} 页`}`, hits: ordered.map((i) => ({ articleId: paper.id, blockId: paper.blocks[i].id })) }
}

function notes(paper: PaperRef): ToolResult {
  const rows = paper.notes().filter((note) => note.body.trim() || note.answer)
  if (!rows.length) return { output: `用户还没有在 ${paper.alias} 上写笔记。`, summary: '无笔记', hits: [] }
  const byId = new Map(paper.blocks.map((block) => [block.id, block]))
  const lines = rows.slice(0, 40).map((note) => {
    const block = note.uncertain ? undefined : byId.get(note.block)
    return `${block ? anchor(paper, block) : '[位置未确认]'} 用户笔记：${clip(note.body, 1200)}${note.answer ? `\n此前的 AI 讲解（不是论文内容）：${clip(note.answer, 600)}` : ''}`
  })
  return { output: `${paper.alias} 的用户笔记 ${rows.length} 条：\n\n${lines.join('\n\n')}`, summary: `${rows.length} 条笔记`, hits: [] }
}

/** Runs one read-only tool. Invalid input becomes a `ToolError` whose message is returned to the model. */
export function runTool(papers: PaperRef[], name: string, raw: string): ToolResult {
  let args: Record<string, unknown>
  try { args = raw.trim() ? JSON.parse(raw) : {} } catch { throw new ToolError('参数不是合法 JSON。') }
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new ToolError('参数应为 JSON 对象。')
  const paper = paperOf(papers, args.paper)
  if (name === 'outline') {
    const page = Math.max(1, Math.round(Number(args.page) || 1))
    const total = sections(paper.blocks).length
    const lines = outlineLines(paper, (page - 1) * 60, 60)
    const more = page * 60 < total ? `\n\n[还有 ${total - page * 60} 项，用 page=${page + 1} 翻页]` : ''
    return { output: `${paper.alias}《${clip(paper.title, 80)}》目录 第 ${page} 页，共 ${total} 节：\n${lines.join('\n') || '（没有识别到章节标题）'}${more}`, summary: `目录 · ${total} 节`, hits: [] }
  }
  if (name === 'read') return read(paper, args)
  if (name === 'search') return search(paper, args)
  if (name === 'find') return find(paper, args)
  if (name === 'read_notes') return notes(paper)
  throw new ToolError(`没有工具 ${clip(name, 30)}。`)
}
