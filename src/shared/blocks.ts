import { marked, type Token } from 'marked'
import type { ContentItem } from './articles'

/**
 * Reading blocks built from MinerU output. MinerU emits figures, captions, chart labels and
 * page-broken paragraphs as separate flat items; the layout pass regroups them so each block is
 * one readable unit (paragraph, figure with caption, table with caption, list, equation).
 *
 * Two sources feed the same pass: `content_list.json` when the archive has one (captions and page
 * numbers come from MinerU itself), otherwise `full.md` with caption detection by pattern.
 */
export type Panel = { src: string; label?: string }
export type Block = {
  id: string
  kind: 'heading' | 'text' | 'list' | 'math' | 'figure' | 'table' | 'callout' | 'code' | 'refs' | 'footnote' | 'other'
  /** Markdown source for text-like blocks; table HTML for tables. */
  md: string
  /** Plain-ish text used for search, the outline and as the excerpt sent to the agent. */
  text: string
  depth?: number
  breaks?: boolean
  /** Title-page metadata such as authors and affiliations. */
  meta?: boolean
  panels?: Panel[]
  caption?: string
  footnote?: string
  /** Zero-based page in the source PDF, when known. */
  page?: number
}

type Base = { page?: number }
type Item = Base & (
  | { t: 'image'; src: string; caption?: string; footnote?: string }
  | { t: 'text'; md: string }
  | { t: 'heading'; text: string; level: number }
  | { t: 'table'; html: string; caption?: string; footnote?: string }
  | { t: 'other'; md: string; kind: Block['kind'] }
)

const imageLine = /^!\[[^\]]*\]\(<?([^)\s>]+)>?\)\s*$/
const figureCaption = /^(?:Figure|Fig\.?|图)\s*[A-Z]?\d+/i
const tableCaption = /^(?:Table|Tab\.?|表)\s*[A-Z]?\d+/i
const bullet = /^[•●▪◦‣∙]\s*/
const sentenceEnd = /[.!?:;。！？：；)\]）】"”'’]$|\$\$$/
const continuation = /^[a-z0-9(),;:\-–—\]）]/
const topLevel = /^(?:abstract|contents|table of contents|references|bibliography|acknowledge?ments?|appendix|appendices|摘要|目录|参考文献|致谢|附录)$/i
const skipped = new Set(['header', 'footer', 'page_number', 'aside_text', 'discarded', 'page_header', 'page_footer'])

/** Short single-line text without sentence punctuation, e.g. a sub-figure title or chart axis label. */
function isFragment(md: string): boolean {
  return !md.includes('\n') && md.length <= 60 && !/[.。,，;；:：]$/.test(md) && !md.startsWith('$') && !bullet.test(md) &&
    !figureCaption.test(md) && !tableCaption.test(md)
}

function itemsFromMarkdown(markdown: string): Item[] {
  const items: Item[] = []
  for (const token of marked.lexer(markdown) as Token[]) {
    if (token.type === 'space' || token.type === 'def') continue
    if (token.type === 'heading') { items.push({ t: 'heading', text: token.text.trim(), level: token.depth }); continue }
    if (token.type === 'html' && /<table[\s>]/i.test(token.raw)) { items.push({ t: 'table', html: token.raw.trim() }); continue }
    if (token.type === 'paragraph' || token.type === 'text') {
      // A paragraph may mix images and caption/label lines joined by markdown hard breaks.
      let text: string[] = []
      const flush = () => { const md = text.join('\n').trim(); if (md) items.push({ t: 'text', md }); text = [] }
      for (const line of token.raw.split('\n')) {
        const image = imageLine.exec(line.trim())
        if (image) { flush(); items.push({ t: 'image', src: image[1] }) } else text.push(line.replace(/\s+$/, ''))
      }
      flush()
      continue
    }
    const kind: Block['kind'] = token.type === 'code' ? 'code' : token.type === 'list' ? 'list' : 'other'
    items.push({ t: 'other', md: token.raw.trim(), kind })
  }
  return items
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()) : []
const joined = (value: unknown) => strings(value).join(' ') || undefined
const field = (item: ContentItem, key: string) => typeof item[key] === 'string' ? (item[key] as string).trim() : ''

function itemsFromContentList(list: ContentItem[]): Item[] {
  const items: Item[] = []
  for (const item of list) {
    if (!item || typeof item.type !== 'string' || skipped.has(item.type)) continue
    const page = typeof item.page_idx === 'number' && Number.isSafeInteger(item.page_idx + 1) && item.page_idx >= 0 ? item.page_idx : undefined
    const text = field(item, 'text')
    switch (item.type) {
      case 'text': {
        const level = typeof item.text_level === 'number' ? item.text_level : 0
        if (!text) break
        items.push(level > 0 ? { t: 'heading', text: text.replace(/^#+\s*/, ''), level, page } : { t: 'text', md: text, page })
        break
      }
      case 'equation':
        if (text) items.push({ t: 'text', md: /^\$\$[\s\S]*\$\$$/.test(text) ? text : `$$\n${text.replace(/^\$+|\$+$/g, '').trim()}\n$$`, page })
        break
      case 'image': case 'chart': {
        const src = field(item, 'img_path')
        if (src) items.push({ t: 'image', src, caption: joined(item[`${item.type}_caption`] ?? item.img_caption), footnote: joined(item[`${item.type}_footnote`] ?? item.img_footnote), page })
        break
      }
      case 'table': {
        const html = field(item, 'table_body')
        const caption = joined(item.table_caption), footnote = joined(item.table_footnote)
        if (html) items.push({ t: 'table', html, caption, footnote, page })
        else if (field(item, 'img_path')) items.push({ t: 'image', src: field(item, 'img_path'), caption, footnote, page })
        break
      }
      case 'list': case 'index': {
        const rows = strings(item.list_items)
        if (!rows.length) break
        if (item.sub_type === 'ref_text') items.push({ t: 'other', kind: 'refs', md: rows.map((row) => `- ${row.replace(/\n/g, ' ')}`).join('\n'), page })
        else if (item.type === 'index') items.push({ t: 'text', md: rows.map((row) => row.replace(/^\s*-\s*/, '')).join('\n'), page })
        else items.push({ t: 'other', kind: 'list', md: rows.map((row) => `- ${row.replace(bullet, '').replace(/^-\s+/, '').replace(/\n/g, ' ')}`).join('\n'), page })
        break
      }
      case 'code': {
        const body = field(item, 'code_body')
        if (body) items.push({ t: 'other', kind: 'code', md: `\`\`\`\n${body.replace(/```/g, '``\u200b`')}\n\`\`\``, page })
        break
      }
      case 'page_footnote':
        if (text) items.push({ t: 'other', kind: 'footnote', md: text, page })
        break
      default:
        if (text) items.push({ t: 'text', md: text, page })
    }
  }
  return items
}

const plain = (md: string) => md.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/<[^>]+>/g, ' ').replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim()

function hash(input: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) { h ^= input.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(36)
}

/** Blocks for an article: uses `content_list.json` when present and usable, else the markdown. */
export function buildBlocks(content: { markdown: string; contentList?: ContentItem[] }): Block[] {
  if (Array.isArray(content.contentList) && content.contentList.length) {
    const blocks = group(itemsFromContentList(content.contentList))
    if (blocks.some((b) => b.kind !== 'heading')) return blocks
  }
  return group(itemsFromMarkdown(content.markdown))
}

export const layoutBlocks = (markdown: string) => group(itemsFromMarkdown(markdown))

function group(items: Item[]): Block[] {
  const blocks: Omit<Block, 'id'>[] = []
  let numberedDepth = 0
  let afterReferences = false

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const page = item.page !== undefined ? { page: item.page } : {}
    if (item.t === 'heading') {
      const text = item.text
      const numbered = /^(\d+(?:\.\d+)*)\.?\s+\S/.exec(text) ?? (afterReferences ? /^([A-Z](?:\.\d+)*)\.?\s+\S/.exec(text) : null)
      if (!blocks.some((b) => b.kind === 'heading') && (item.level === 1 || i === 0) && !numbered) { blocks.push({ kind: 'heading', md: `# ${text}`, text, depth: 1, ...page }); continue }
      if (numbered) numberedDepth = 2 + (numbered[1].match(/\./g)?.length ?? 0)
      else if (!topLevel.test(text) && (text.length > 80 || /[?？]$/.test(text))) { blocks.push({ kind: 'callout', md: text, text, ...page }); continue }
      if (/^(?:references|bibliography|参考文献)$/i.test(text)) afterReferences = true
      const depth = numbered ? numberedDepth : topLevel.test(text) ? 2 : Math.min(numberedDepth ? numberedDepth + 1 : 2, 4)
      if (topLevel.test(text)) numberedDepth = 0
      blocks.push({ kind: 'heading', md: `${'#'.repeat(depth)} ${text}`, text, depth, ...page })
      continue
    }
    // Figure: a run of images, optionally with sub-figure labels before each image, then a caption.
    const startsFigure = item.t === 'image' || (item.t === 'text' && isFragment(item.md) && nextImage(items, i))
    if (startsFigure) {
      const panels: Panel[] = []
      let label: string | undefined
      let caption: string | undefined, footnote: string | undefined
      let j = i
      for (; j < items.length; j++) {
        const next = items[j]
        if (next.t === 'image') {
          panels.push({ src: next.src, ...(label ? { label } : {}) }); label = undefined
          // A caption supplied by MinerU closes the figure.
          if (next.caption || next.footnote) { caption = next.caption; footnote = next.footnote; j++; break }
          continue
        }
        if (next.t === 'text' && isFragment(next.md) && nextImage(items, j)) { label = label ? `${label} ${next.md}` : next.md; continue }
        break
      }
      const after = items[j]
      if (!caption && after?.t === 'text' && figureCaption.test(after.md)) { caption = after.md.replace(/\n/g, ' '); j++ }
      blocks.push({ kind: 'figure', md: '', panels, caption, footnote, text: [caption, ...panels.map((p) => p.label)].filter(Boolean).join(' · ') || '图', ...page })
      i = j - 1
      continue
    }
    if (item.t === 'table') {
      let caption = item.caption
      if (!caption) {
        const previous = blocks.at(-1)
        if (previous?.kind === 'text' && tableCaption.test(previous.md)) { blocks.pop(); caption = previous.md.replace(/\n/g, ' ') }
        else {
          // Some captions come after the table; only used when the table has none before it.
          const next = items[i + 1]
          if (next?.t === 'text' && tableCaption.test(next.md)) { caption = next.md.replace(/\n/g, ' '); i++ }
        }
      }
      blocks.push({ kind: 'table', md: item.html, caption, footnote: item.footnote, text: [caption, plain(item.html)].filter(Boolean).join(' ').slice(0, 4000), ...page })
      continue
    }
    if (item.t === 'other') { blocks.push({ kind: item.kind, md: item.md, text: plain(item.md), ...page }); continue }

    const md = item.md
    if (/^\$\$[\s\S]*\$\$$/.test(md)) { blocks.push({ kind: 'math', md, text: md, ...page }); continue }
    if (bullet.test(md)) {
      const rows = [md]
      while (items[i + 1]?.t === 'text' && bullet.test((items[i + 1] as { md: string }).md)) rows.push((items[++i] as { md: string }).md)
      const list = rows.map((row) => `- ${row.replace(bullet, '').replace(/\n/g, ' ')}`).join('\n')
      blocks.push({ kind: 'list', md: list, text: plain(list), ...page })
      continue
    }
    // Rejoin a paragraph that a figure, table or page break split mid-sentence.
    const target = findBroken(blocks)
    if (target && continuation.test(md)) {
      target.md = target.md.endsWith('-') ? `${target.md.slice(0, -1)}${md}` : `${target.md} ${md}`
      target.text = plain(target.md)
      continue
    }
    // Front matter (authors, affiliations, links) between the title and the first section: one compact block.
    const previous = blocks.at(-1)
    if (previous && blocks.every((b) => b.kind !== 'heading' || b.depth === 1) && blocks.some((b) => b.depth === 1) &&
        !md.includes('\n') && md.length <= 160 && (previous.kind === 'heading' || previous.meta)) {
      if (previous.kind === 'text' && previous.meta) { previous.md += `\n${md}`; previous.text = plain(previous.md); previous.breaks = true; continue }
      blocks.push({ kind: 'text', md, text: plain(md), meta: true, ...page })
      continue
    }
    const lines = md.split('\n')
    blocks.push({ kind: 'text', md, text: plain(md), ...page, ...(lines.length >= 3 && lines.every((line) => line.length < 90) ? { breaks: true } : {}) })
  }

  const seen = new Map<string, number>()
  return blocks.map((block) => {
    const base = `b-${hash(`${block.kind}:${block.text.slice(0, 300)}:${block.panels?.map((p) => p.src).join(',') ?? ''}`)}`
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return { ...block, id: count ? `${base}-${count}` : base }
  })
}

function nextImage(items: Item[], index: number): boolean {
  for (let k = index + 1; k < items.length; k++) {
    const item = items[k]
    if (item.t === 'image') return true
    if (!(item.t === 'text' && isFragment(item.md))) return false
  }
  return false
}

/** The last text block, if it ends mid-sentence and only figures/tables/footnotes follow it. */
function findBroken(blocks: Omit<Block, 'id'>[]): Omit<Block, 'id'> | undefined {
  for (let k = blocks.length - 1; k >= 0; k--) {
    const block = blocks[k]
    if (block.kind === 'figure' || block.kind === 'table' || block.kind === 'footnote') continue
    return block.kind === 'text' && !block.breaks && !block.meta && !sentenceEnd.test(block.md) && block.md.length > 40 ? block : undefined
  }
  return undefined
}

/** Finds where an anchor now lives after the layout changed (re-parse or new layout rules). */
export function remapBlock(oldText: string | undefined, blocks: Block[]): Block | undefined {
  // Compare letters and digits only, so re-parses that change spacing, punctuation or ligatures still match.
  const squash = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  const old = squash(oldText ?? '')
  if (old.length < 4) return undefined
  const candidates = blocks.map((b) => ({ block: b, text: squash(b.text) }))
  const probes = [old.slice(0, 50), old.slice(Math.max(0, Math.floor(old.length / 2) - 20), Math.floor(old.length / 2) + 20), old.slice(-50)]
  for (const probe of probes) {
    const hit = candidates.find((c) => c.text.includes(probe))
    if (hit) return hit.block
  }
  return candidates.find((c) => c.text.length >= 20 && old.includes(c.text.slice(0, 50)))?.block
}

export function pdfPage(block?: Block): number | undefined {
  const page = block?.page
  return typeof page === 'number' && page >= 0 && Number.isSafeInteger(page + 1) ? page + 1 : undefined
}

/** Text of a block for export and as model context. */
export function blockSource(block: Block): string {
  if (block.kind === 'figure') return `[图] ${block.caption ?? block.text}${block.footnote ? `\n${block.footnote}` : ''}`
  if (block.kind === 'table') return `${block.caption ?? '[表]'}\n${block.md}${block.footnote ? `\n${block.footnote}` : ''}`
  return block.md
}

/** The previous splitter (one block per top-level markdown token). Kept to migrate old notes. */
export function legacyBlocks(markdown: string): { id: string; text: string }[] {
  return marked.lexer(markdown).filter((token: Token) => token.type !== 'space' && token.type !== 'def').map((token, index) => ({
    id: `block-${index}`, text: plain('text' in token && typeof token.text === 'string' ? token.text : token.raw),
  }))
}
