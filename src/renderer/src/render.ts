import DOMPurify from 'dompurify'
import katex from 'katex'
import { marked } from 'marked'
import type { Mark } from '../../shared/articles'
import type { Block } from '../../shared/blocks'

const mathPattern = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\$([^\s$](?:[^$\n]*?[^\s$])?)\$|\\\((.+?)\\\)/g

function withMath(source: string, render: (md: string) => string): string {
  const math: string[] = []
  const masked = source.replace(mathPattern, (_all, display?: string, bracket?: string, inline?: string, paren?: string) => {
    const tex = display ?? bracket ?? inline ?? paren ?? ''
    math.push(katex.renderToString(tex.trim(), { displayMode: display !== undefined || bracket !== undefined, throwOnError: false, output: 'html', trust: false }))
    return `MARGINMATH${math.length - 1}END`
  })
  return render(masked).replace(/MARGINMATH(\d+)END/g, (_all, i: string) => math[Number(i)] ?? '')
}
export const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const markdown = (md: string, breaks = false) => withMath(md, (s) => marked.parse(s, { async: false, gfm: true, breaks }))
const inline = (md: string) => withMath(md, (s) => marked.parseInline(s, { async: false, gfm: true }))
/** Bold the "Figure 3" / "Table 2" prefix of a caption. */
const caption = (text: string) => {
  const match = /^((?:Figure|Fig\.?|Table|Tab\.?|图|表)\s*[A-Z]?\d+[.:：]?)\s*/i.exec(text)
  return match ? `<b>${escape(match[1])}</b> ${inline(text.slice(match[0].length))}` : inline(text)
}

function sanitize(html: string, articleId?: string, assets?: Record<string, string>): string {
  const template = document.createElement('template')
  template.innerHTML = DOMPurify.sanitize(html)
  for (const image of template.content.querySelectorAll('img')) {
    const src = image.getAttribute('src') ?? ''
    const file = assets && (Object.hasOwn(assets, src) ? assets[src] : assets[src.replace(/^\.\//, '')])
    if (file && articleId) { image.src = `margin://asset/${articleId}/${file}`; image.loading = 'lazy' } else image.remove()
  }
  for (const link of template.content.querySelectorAll('a')) link.removeAttribute('href')
  return template.innerHTML
}

export function renderBlock(block: Block, articleId: string, assets: Record<string, string>): string {
  let html: string
  const note = block.footnote ? `<p class="fig-note">${inline(block.footnote)}</p>` : ''
  if (block.kind === 'figure') {
    const panels = (block.panels ?? []).map((panel) =>
      `<div class="panel">${panel.label ? `<span class="panel-label">${escape(panel.label)}</span>` : ''}<img src="${escape(panel.src)}" alt="${escape(panel.label ?? '')}"></div>`).join('')
    html = `<figure class="fig${(block.panels?.length ?? 0) > 1 ? ' multi' : ''}"><div class="panels">${panels}</div>${block.caption ? `<figcaption>${caption(block.caption)}</figcaption>` : ''}${note}</figure>`
  } else if (block.kind === 'table') {
    html = `<figure class="tbl">${block.caption ? `<figcaption>${caption(block.caption)}</figcaption>` : ''}<div class="scroll">${withMath(block.md, (s) => s)}</div>${note}</figure>`
  } else if (block.kind === 'code') html = marked.parse(block.md, { async: false, gfm: true })
  else if (block.kind === 'callout') html = `<blockquote class="callout">${inline(block.md)}</blockquote>`
  else html = markdown(block.md, block.breaks)
  return sanitize(html, articleId, assets)
}

/** Markdown from the model or the user, with `[S1]` citations turned into clickable chips. */
const citation = /\[((?:S\d{1,6}|P\d{1,2}:b-[a-z0-9]{1,8}(?:-\d{1,5})?)(?:\s*[,，;；]\s*(?:S\d{1,6}|P\d{1,2}:b-[a-z0-9]{1,8}(?:-\d{1,5})?))*)\]/g

/**
 * Markdown with clickable citations. `labels` maps a source ID (`S1`, or an anchor such as `P1:b-3f2a`) to
 * the text shown on its chip. Anchors not yet resolved (still streaming) render as a quiet placeholder.
 */
export function renderMessage(content: string, labels: ReadonlySet<string> | ReadonlyMap<string, string>): string {
  const label = (id: string) => labels instanceof Map ? labels.get(id) : (labels as ReadonlySet<string>).has(id) ? id : undefined
  const template = document.createElement('template')
  template.innerHTML = sanitize(markdown(content))
  for (const tag of template.content.querySelectorAll('.cite, [data-source]')) { tag.classList.remove('cite'); tag.removeAttribute('data-source') }
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement?.closest('code, pre, .katex, button')) nodes.push(node as Text)
  for (const node of nodes) {
    const matches = [...node.data.matchAll(citation)]
    if (!matches.length) continue
    const part = document.createDocumentFragment(); let end = 0
    for (const match of matches) {
      const items = match[1].split(/\s*[,，;；]\s*/)
      const known = items.filter((id) => label(id) !== undefined || id.includes(':'))
      if (!known.length) continue
      part.append(node.data.slice(end, match.index))
      for (const id of known) {
        const text = label(id)
        if (text === undefined) { const dot = document.createElement('span'); dot.className = 'cite pending'; dot.textContent = '·'; part.append(dot); continue }
        const cite = document.createElement('button'); cite.type = 'button'; cite.className = 'cite'; cite.dataset.source = id; cite.textContent = text
        part.append(cite)
      }
      end = match.index + match[0].length
    }
    part.append(node.data.slice(end)); node.replaceWith(part)
  }
  return template.innerHTML
}

/** Answer text without citation anchors, for copying and saving as a note. */
export const plainAnswer = (content: string) => content.replace(/\s?\[P\d{1,2}:b-[a-z0-9-]+(?:\s*[,，;；]\s*P\d{1,2}:b-[a-z0-9-]+)*\]/g, '')

export function applyMarks(root: HTMLElement, marks: Mark[]): void {
  for (const mark of marks) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
    let position = 0
    for (const node of nodes) {
      const length = node.length
      const start = Math.max(mark.start, position), end = Math.min(mark.end, position + length)
      if (start < end) {
        const range = document.createRange()
        range.setStart(node, start - position); range.setEnd(node, end - position)
        const wrapper = document.createElement(({ bold: 'strong', underline: 'u', highlight: 'mark', color: 'span' } as const)[mark.kind] ?? 'span')
        wrapper.className = mark.kind === 'highlight' ? `mk hl-${mark.color ?? 'yellow'}` : mark.kind === 'color' ? `mk tc-${mark.color ?? 'red'}` : 'mk'
        range.surroundContents(wrapper)
      }
      position += length
    }
  }
}

/** Translated text of a block: headings as plain inline text, captions with the bold "图 3" prefix, the rest as markdown. */
export function renderTranslation(block: Block, text: string): string {
  if (block.kind === 'heading') return sanitize(inline(text))
  if (block.kind === 'figure' || block.kind === 'table') return sanitize(caption(text))
  if (block.kind === 'callout') return sanitize(`<blockquote class="callout">${inline(text)}</blockquote>`)
  return sanitize(markdown(text))
}
