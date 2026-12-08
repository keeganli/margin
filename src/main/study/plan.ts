import { blockSource, type Block } from '../../shared/blocks'
import { units, type Unit } from '../../shared/translate'

/** Rough token count: one per CJK character, about one per 3.5 other characters. */
export const estimateTokens = (text: string) => {
  const cjk = text.match(/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/g)?.length ?? 0
  return cjk + Math.ceil((text.length - cjk) / 3.5)
}

/**
 * Translation segments. A segment is one section (cut at depth 1–2 headings); long sections are cut again
 * at block boundaries, and tiny ones join the next. Codex adds ~13.5K tokens of fixed overhead per turn, so
 * fewer, larger segments are faster there; tune these after measuring real papers.
 */
export const segmentTarget = 2500
export const segmentMin = 300
export type Segment = { title: string; ids: string[]; tokens: number }

export function segments(blocks: Block[]): Segment[] {
  const translatable = new Map(units(blocks).map((unit) => [unit.id, unit]))
  const out: Segment[] = []
  let title = '开头', current: Segment | null = null
  const close = () => { if (current?.ids.length) out.push(current); current = null }
  for (const block of blocks) {
    if (block.kind === 'heading') {
      if ((block.depth ?? 1) <= 2 || (current && current.tokens >= segmentTarget * 0.6)) { close(); title = block.text.trim() || title }
    }
    const unit: Unit | undefined = translatable.get(block.id)
    if (!unit) continue
    const cost = estimateTokens(unit.source)
    if (current && current.tokens + cost > segmentTarget && current.ids.length) { close() }
    current ??= { title, ids: [], tokens: 0 }
    current.ids.push(unit.id); current.tokens += cost
  }
  close()
  // Merge small segments forward (or into the previous one at the end).
  const merged: Segment[] = []
  for (let i = 0; i < out.length; i++) {
    const row = out[i]
    const next = out[i + 1]
    if (row.tokens < segmentMin && next && row.tokens + next.tokens <= segmentTarget * 1.3) { out[i + 1] = { title: row.title, ids: [...row.ids, ...next.ids], tokens: row.tokens + next.tokens }; continue }
    const last = merged.at(-1)
    if (row.tokens < segmentMin && last && !next && last.tokens + row.tokens <= segmentTarget * 1.3) { last.ids.push(...row.ids); last.tokens += row.tokens; continue }
    merged.push(row)
  }
  return merged
}

/** The paper as the model reads it: every block behind its anchor. Figures appear by caption only. */
export function paperText(title: string, blocks: Block[]): string {
  const lines = blocks.map((block) => {
    if (block.kind === 'heading') return `[${block.id}] ${'#'.repeat(Math.min(6, Math.max(1, block.depth ?? 1)))} ${block.text}`
    if (block.kind === 'math') return `[${block.id}] ${block.md.trim().startsWith('$$') ? block.md.trim() : `$$\n${block.md.trim()}\n$$`}`
    return `[${block.id}] ${blockSource(block)}`
  })
  return `# ${title}\n\n${lines.join('\n\n')}`
}
