import { blockSource, type Block } from '../shared/blocks'
import type { ChatMessage, Reference, Source } from '../shared/chat'
import { estimateTokens, type ReadingReceipt } from '../shared/paper-reading'
import type { ModelMessage } from './deepseek'
import type { Resolved } from './articles'
import { initialIndices, neighboringIndices, numberedBlocks, numberedRequests, outlinePageSize, paperSections, refersBack, sectionOutline, wantsPaperMaterial, wireTokens, type ReadingAction } from './paper-reading'
import { overviewEvidence } from './overview-evidence'

export const boundedWire = (wire: ModelMessage[], limit: number): ModelMessage[] => {
  let i = 1
  let total = wireTokens(wire)
  while (total > limit && i < wire.length - 1) {
    total -= wireTokens([wire[i++]])
    while (i < wire.length - 1 && wire[i].role === 'assistant') total -= wireTokens([wire[i++]])
  }
  return i === 1 ? wire : [wire[0], ...wire.slice(i)]
}

export function documentTurn(input: {
  id: string; title: string; revision: string; blocks: Block[]; missingPages: number[]; missingAssets: number; pagesKnown: boolean;
  history: ChatMessage[]; last: ChatMessage; budget: number; paperBudget: number; overview: boolean; focusBlockId?: string; forceLookup?: boolean;
  resolve: (ref: Reference) => Resolved; wire: (navigation: string) => ModelMessage[]; baseWire: (navigation: string) => ModelMessage[]
}) {
  const { blocks, last } = input
  const sections = paperSections(blocks)
  let page = 1
  const pages = Math.max(1, Math.ceil(sections.length / outlinePageSize))
  const navigation = () => `解析目录（${page}/${pages}，只供导航）：${JSON.stringify(sectionOutline(sections, page))}`
  const nav = navigation()
  const base = last.sources ?? []
  const receipt: ReadingReceipt = { title: input.title, revision: input.revision, mode: 'sections', totalBlocks: blocks.length,
    sources: [], requestedSourceIds: [], missingPages: input.missingPages, missingAssets: input.missingAssets, pagesKnown: input.pagesKnown,
    inputChars: 0, inputTokens: 0, extraCalls: 0, plannerTokens: 0, notices: [] }
  let nextId = input.history.flatMap((row) => row.sources ?? []).reduce((max, row) => Math.max(max, Number(row.id.slice(1)) || 0), 0)
  const indices = new Map<string, number>(blocks.map((b, i) => [b.id, i]))
  const known = new Map<string, Source>(); let used = 0
  const exactPinned = new Set(base.flatMap((source) => source.ref.kind === 'block' && source.ref.articleId === input.id && source.location && source.location === input.resolve(source.ref).location ? [source.ref.blockId] : []))
  const update = () => {
    receipt.sources = [...known.values()].sort((a, b) => indices.get(blockId(a))! - indices.get(blockId(b))!)
    last.sources = [...base, ...receipt.sources]
    last.reading = receipt
  }
  const blockId = (source: Source) => source.ref.kind === 'block' ? source.ref.blockId : ''
  const sourceAt = (index: number): Source | undefined => {
    const block = blocks[index]
    if (!block || !blockSource(block).trim()) return
    const ref = { kind: 'block' as const, articleId: input.id, blockId: block.id }
    const source = input.resolve(ref)
    if (source.location && !source.truncated) return { id: `S${++nextId}`, ref, label: source.label, location: source.location, ...(block.page === undefined ? {} : { page: block.page + 1 }) }
  }
  const cost = (source: Source) => estimateTokens(input.resolve(source.ref).text) + estimateTokens(source.label) + 32
  // Keep space for the latest question, instructions and a short continuation while paging long papers.
  const free = (navigation: string) => Math.max(0, Math.min(input.paperBudget, input.budget - wireTokens(input.baseWire(navigation)) - 640))
  last.sources = base
  const capacity = free('')
  const toolCapacity = free(nav)
  const add = (index: number, limit: number) => {
    const block = blocks[index]
    if (!block || known.has(block.id) || exactPinned.has(block.id)) return 'already'
    const source = sourceAt(index)
    if (!source) return 'skipped'
    const size = cost(source)
    if (size + used > limit) return 'limit'
    known.set(block.id, source); used += size
    return 'added'
  }
  const localNotes: string[] = []
  const done = () => ({ receipt, localNotes, navigation: '', maySupplement: false, resume: false, read: (_action: ReadingAction) => '' })
  if (input.focusBlockId) {
    const focus = indices.get(input.focusBlockId)
    if (focus !== undefined) {
      const section = sections.find((row) => focus >= row.start && focus < row.end)
      for (const i of section ? neighboringIndices(section, focus) : [focus]) add(i, Math.min(capacity, 2400))
    } else localNotes.push('原定位段落已失效，未扩展阅读范围。')
    receipt.mode = 'nearby'; update()
    return done()
  }
  const numbered = numberedRequests(last.content)
  for (const { kind, number } of numbered) if (!numberedBlocks(blocks, kind, number).length) {
    localNotes.push(`解析正文未找到${kind === 'math' ? '公式' : kind === 'figure' ? '图' : '表'} ${number}；不能据此断言论文没写。`)
  }
  const completeCost = blocks.reduce((total, b) => total + estimateTokens(blockSource(b)) + 110, 0)
  if (blocks.length && blocks.length <= 750 && completeCost <= capacity) {
    for (let i = 0; i < blocks.length; i++) add(i, capacity)
    if (known.size + exactPinned.size >= blocks.filter((block) => blockSource(block).trim()).length) {
      receipt.mode = 'full'; update()
      if (wireTokens(input.wire('')) <= input.budget) return done()
    }
    known.clear(); used = 0; receipt.mode = 'sections'; update()
  }
  let cursor: { section: typeof sections[number]; next: number } | undefined
  if (/^(?:请)?(?:继续读|接着读|再读下去)|^continue reading/i.test(last.content.trim())) {
    const prior = input.history.findLast((row) => row !== last && row.reading?.revision === input.revision && row.options?.paperId === input.id)?.reading?.next
    const section = sections.find((row) => row.id === prior?.section)
    if (prior && section && prior.block >= section.start && prior.block < section.end) cursor = { section, next: prior.block }
  }
  const priorQuestions = refersBack(last.content) ? input.history.filter((row) => row !== last && row.role === 'user' && row.options?.paperId === input.id).slice(-3).reverse() : []
  const query = [last.content, ...priorQuestions.map((row) => row.content.slice(0, 240))].join('\n')
  const seeded = initialIndices(input.id, blocks, query, input.overview)
  const seedCapacity = Math.floor(capacity * 0.7)
  if (!cursor) {
    for (const { kind, number } of numbered) {
      const matches = numberedBlocks(blocks, kind, number)
      if (matches.length && !matches.some((i) => ['added', 'already'].includes(add(i, capacity)))) {
        localNotes.push(`编号 ${number} 在解析正文中存在，但未纳入本轮输入预算。`)
      }
    }
    // Deictic follow-ups can keep a small verified formula neighborhood, not the previous full payload.
    if (!numbered.length && !input.overview && priorQuestions.length) {
      const prior = priorQuestions.find((row) => row.reading?.revision === input.revision)
      const priorSources = prior?.reading?.sources.filter((row) => !prior.reading?.requestedSourceIds || prior.reading.requestedSourceIds.includes(row.id)) ?? []
      const formulae = priorSources.flatMap((row) => {
        const i = indices.get(blockId(row))
        return i !== undefined && blocks[i].kind === 'math' && row.location === input.resolve(row.ref).location ? [i] : []
      }).slice(0, 2)
      for (const i of formulae) {
        const section = sections.find((row) => i >= row.start && i < row.end)
        if (section) for (const neighbor of neighboringIndices(section, i).slice(0, 3)) add(neighbor, Math.floor(capacity * 0.34))
      }
    }
    for (const i of seeded) add(i, seedCapacity)
  }
  const matched = known.size > 0 || exactPinned.size > 0
  const maySupplement = toolCapacity > 640 && !cursor && !input.overview && !numbered.length && (!!input.forceLookup || (!matched && wantsPaperMaterial(last.content)))
  // Try early and late sections first. Keep most of the budget for the context relevant to the question.
  if (!cursor) {
    const coverage = overviewEvidence(input.id, blocks, [], 8).flatMap((ref) => ref.kind === 'block' ? [indices.get(ref.blockId)!] : [])
    const byEdge = Array.from({ length: coverage.length }, (_, i) => i % 2 === 0 ? coverage[i / 2] : coverage[coverage.length - 1 - Math.floor(i / 2)])
    const cap = maySupplement ? Math.floor(toolCapacity * 0.58) : input.overview || !matched ? capacity : Math.min(capacity, used + Math.floor(capacity * 0.26))
    for (const i of byEdge) add(i, cap)
  }
  update()
  const read = (action: ReadingAction): string => {
    if (action.tool === 'find') {
      const matches = numberedBlocks(blocks, action.kind, action.number)
      if (!matches.length) return '解析正文未找到此编号；不能据此断言论文没写。'
      for (const i of matches) for (const index of [i, i - 1, i + 1]) add(index, toolCapacity)
      update(); return `检索到编号 ${action.number}；仅已附上的原文可引用。`
    }
    if (action.tool === 'section') {
      const section = sections.find((row) => row.id === action.id)
      if (!section) return '目录中没有该小节 ID。'
      cursor = { section, next: section.start }
    }
    if (action.tool === 'section' || action.tool === 'continue') {
      if (!cursor || cursor.next >= cursor.section.end) return '没有待续读的小节。'
      const start = cursor.next
      const cap = Math.min(capacity, used + Math.max(900, Math.floor(capacity / 2)))
      const unsent: number[] = []
      while (cursor.next < cursor.section.end && cursor.next - start < 24) {
        const result = add(cursor.next, cap)
        if (result === 'limit') {
          if (cursor.next > start) break
          const block = blocks[cursor.next]
          if (estimateTokens(blockSource(block)) + 110 > capacity - used) unsent.push(cursor.next + 1)
          else if (add(cursor.next, capacity) === 'limit') unsent.push(cursor.next + 1)
        }
        cursor.next++
      }
      receipt.next = cursor.next < cursor.section.end ? { section: cursor.section.id, block: cursor.next } : undefined
      update()
      return `${cursor.section.title}：解析块 ${start + 1}–${cursor.next}${unsent.length ? `；块 ${unsent.join('、')} 超预算，未发送` : ''}${cursor.next < cursor.section.end ? '；可继续读' : '；到节末'}`
    }
    if (action.tool === 'outline') {
      if (action.page > pages) return '目录没有该页。'
      page = action.page
      return `已翻到目录第 ${page} 页；可按小节 ID 读取。`
    }
    return ''
  }
  return { receipt, localNotes, get navigation() { return navigation() }, maySupplement, resume: Boolean(cursor), read }
}
