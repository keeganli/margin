import { blockSource, type Block } from '../shared/blocks'
import type { Reference } from '../shared/chat'

type Section = 'abstract' | 'background' | 'methods' | 'results' | 'limits' | 'conclusion' | 'other'
function sectionFor(title: string): Section {
  if (/limitation|future work|threats to validity|局限|不足|未来工作/i.test(title)) return 'limits'
  if (/abstract|summary|摘要/i.test(title)) return 'abstract'
  if (/result|finding|evaluation|ablation|performance|benchmark|结果|评估|消融|性能|效果/i.test(title)) return 'results'
  if (/method|approach|architecture|algorithm|procedure|implementation|materials|study design|experimental setup|方法|算法|模型结构|实验设置|实验设计|材料|技术路线/i.test(title)) return 'methods'
  if (/conclusion|discussion|concluding|结论|总结|讨论/i.test(title)) return 'conclusion'
  if (/introduction|background|motivation|problem statement|引言|背景|研究问题|绪论/i.test(title)) return 'background'
  return 'other'
}

/** Select attributable raw evidence across the paper instead of searching for the words “explain paper”. */
export function overviewEvidence(id: string, blocks: Block[], pins: Reference[], limit: number): Reference[] {
  if (limit <= 0) return []
  const pinned = new Set(pins.flatMap((ref) => ref.articleId === id && (ref.kind === 'block' || ref.kind === 'quote') ? [ref.blockId] : []))
  const buckets = new Map<Section, Block[]>()
  const rows: Block[] = []
  let section: Section = 'other'
  for (const block of blocks) {
    if (block.kind === 'heading') { const next = sectionFor(block.text); if (next !== 'other' || (block.depth ?? 1) <= 2) section = next; continue }
    if (block.meta || pinned.has(block.id) || ['refs', 'footnote', 'code'].includes(block.kind) || !blockSource(block).trim()) continue
    rows.push(block)
    const bucket = buckets.get(section) ?? []; bucket.push(block); buckets.set(section, bucket)
  }
  const first = (section: Section) => buckets.get(section)?.[0]
  const second = (section: Section) => buckets.get(section)?.slice(1).find((block) => block.kind === 'text' || block.kind === 'list')
  const resultVisual = buckets.get('results')?.find((block) => block.kind === 'table' || block.kind === 'figure')
  const selected = new Map<string, Block>()
  const add = (block?: Block) => { if (block && selected.size < limit) selected.set(block.id, block) }
  for (const item of [first('abstract'), first('methods'), first('results'), first('limits') ?? first('conclusion'), first('background'), resultVisual ?? second('results'), second('methods'), first('conclusion')]) add(item)
  const fallback = [rows[0], rows[Math.floor(rows.length / 3)], rows[Math.floor(rows.length * 2 / 3)], rows.at(-1)]
  for (const item of fallback) add(item)
  const order = new Map(rows.map((block, i) => [block.id, i]))
  return [...selected.values()].sort((a, b) => order.get(a.id)! - order.get(b.id)!).map((block) => ({ kind: 'block', articleId: id, blockId: block.id }))
}
