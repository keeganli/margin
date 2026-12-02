import { blockSource, type Block } from '../shared/blocks'
import type { Reference } from '../shared/chat'

const stop = new Set(['the', 'what', 'how', 'are', 'and', 'was', 'why', 'this', 'does', 'for', 'with', '这些', '具体', '怎么', '什么', '为何', '一下', '为什么', '论文', '文章', '作者', '请问', '这个', '哪些'])
function terms(query: string): string[] {
  const words = query.toLowerCase().match(/[a-z0-9][a-z0-9_-]{1,}|\p{Script=Han}+/gu) ?? []
  const tokens = words.flatMap((word) => /\p{Script=Han}/u.test(word) ? Array.from({ length: Math.max(0, word.length - 1) }, (_, i) => word.slice(i, i + 2)) : [word])
  return [...new Set(tokens.filter((token) => !stop.has(token)))].slice(0, 36)
}

/** Deterministic local retrieval, never sends unrelated papers or notes. */
export function relevantBlocks(articleId: string, blocks: Block[], query: string, refs: Reference[]): Reference[] {
  const words = terms(query)
  const intents: [RegExp, RegExp][] = [
    [/方法|设计|原理|机制|模型\s*结构|架构|methods?|design|architecture/i, /method|approach|design|architecture|方法|原理|设计|模型结构|架构/i],
    [/结果|证据|实验|表现|消融|对照|results?|evidence|ablation/i, /result|experiment|evaluation|ablation|finding|结果|实验|对照|消融/i],
    [/复现|样本|参数|数据|reproduc|parameters?|dataset/i, /method|data|implementation|materials|setup|实验设置|材料|方法|数据/i],
    [/局限|限制|偏差|limitations?|bias/i, /discussion|limitation|validity|讨论|局限|限制/i],
  ]
  const active = intents.filter(([cue]) => cue.test(query)).map(([, heading]) => heading)
  if (!words.length && !active.length) return []
  const picked = new Set(refs.flatMap((ref) => ref.articleId === articleId && (ref.kind === 'block' || ref.kind === 'quote') ? [ref.blockId] : []))
  const sections: { depth: number; title: string }[] = []
  const ranked: { id: string; score: number }[] = []
  for (const block of blocks) {
    if (block.kind === 'heading') {
      const depth = block.depth ?? 1
      while (sections.length && sections.at(-1)!.depth >= depth) sections.pop()
      sections.push({ depth, title: block.text.toLowerCase() })
    }
    const section = sections.map((row) => row.title).join(' ')
    if (block.meta || ['refs', 'heading', 'footnote'].includes(block.kind) || picked.has(block.id)) continue
    const raw = blockSource(block)
    if (raw.length > 3600) continue
    const text = raw.toLowerCase()
    const matches = words.filter((word) => text.includes(word)).length
    const headingMatches = words.filter((word) => section.includes(word)).length
    const intent = active.filter((pattern) => pattern.test(section)).length
    if (matches || headingMatches > 1 || intent) ranked.push({ id: block.id, score: matches * 4 + headingMatches + intent * 2 })
  }
  return ranked.sort((a, b) => b.score - a.score).slice(0, 3).map(({ id }) => ({ kind: 'block', articleId, blockId: id }))
}
