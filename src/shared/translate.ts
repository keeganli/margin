import type { Block } from './blocks'

/** What gets translated per block, and the checks a translation must pass. */
export type Unit = { id: string; source: string; hash: string }
export const mathPattern = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\$[^\s$](?:[^$\n]*?[^\s$])?\$|\\\(.+?\\\)/g

export function hashText(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(36)
}

/** The text of a block worth translating, or null (formulas, code, references, author lines). */
export function translatableText(block: Block): string | null {
  switch (block.kind) {
    case 'heading': return block.text
    case 'figure': case 'table': return block.caption ?? null
    case 'text': return block.meta || block.breaks ? null : block.md
    case 'list': case 'callout': case 'footnote': return block.md
    default: return null
  }
}

export const referencesHeading = /^(?:\d+(?:\.\d+)*\.?\s*)?(?:references|bibliography|参考文献)$/i

export function units(blocks: Block[]): Unit[] {
  const out: Unit[] = []
  // The reference list is not translated; translation resumes at the next heading (e.g. appendices).
  let inReferences = false
  for (const block of blocks) {
    if (block.kind === 'heading') inReferences = referencesHeading.test(block.text.trim())
    else if (inReferences) continue
    const source = translatableText(block)?.trim()
    // Skip text with no letters to translate (numbers, symbols, pure formulas).
    if (!source || !/\p{L}{2}/u.test(source.replace(mathPattern, ''))) continue
    out.push({ id: block.id, source, hash: hashText(source) })
  }
  return out
}

/** The formulas of a text as a sorted multiset, whitespace-insensitive and delimiter-insensitive. */
export function mathSignature(text: string): string[] {
  return [...text.matchAll(mathPattern)].map((match) => match[0]
    .replace(/^\$\$|\$\$$|^\\\[|\\\]$|^\\\(|\\\)$|^\$|\$$/g, '').replace(/\s+/g, '')).sort()
}
export const sameMath = (source: string, translation: string) => {
  const a = mathSignature(source), b = mathSignature(translation)
  return a.length === b.length && a.every((value, i) => value === b[i])
}
