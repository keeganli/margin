import type { Article, NoteEvidence } from '../shared/articles'
import type { Thread } from '../shared/study'
import { blockSource, pdfPage, type Block } from '../shared/blocks'

export function sectionAt(blocks: Block[], index: number): string | undefined {
  for (let i = index; i >= 0; i--) {
    const block = blocks[i]
    if (block.kind === 'heading' && (block.depth ?? 1) > 1) return block.text
  }
}

export function evidenceAt(article: Article, blocks: Block[], index: number): NoteEvidence {
  const block = blocks[index]
  return { section: sectionAt(blocks, index), page: article.format === 'html' ? undefined : pdfPage(block), excerpt: blockSource(block).slice(0, 3000) }
}

/** Fuzzy matches may keep a note visible, but must never certify its provenance. */
export function certifyRemap(old: Block | undefined, before: Block[], after: Block[]): Block | undefined {
  if (!old) return
  const original = blockSource(old)
  const equal = (block: Block) => block.kind === old.kind && blockSource(block) === original && (old.page === undefined || old.page === block.page)
  if (before.filter(equal).length !== 1) return
  const matches = after.filter(equal)
  return matches.length === 1 ? matches[0] : undefined
}

/** Metadata is text, not Markdown; normalize line breaks before interpolating it. */
export const markdownText = (text: string) => text.replace(/[\r\n\u2028\u2029\t]+/g, ' ').replace(/[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/g, '\\$&')

export const quoteMarkdown = (text: string) => text.split('\n').map((line) => `> ${line}`).join('\n')
const plainAnchors = (text: string) => text.replace(/\s?\[b-[a-z0-9]{1,8}(?:-\d{1,5})?(?:\s*[,，;；]\s*b-[a-z0-9]{1,8}(?:-\d{1,5})?)*\]/g, '')

/** One annotation thread as Markdown: where it sits, then the exchange in order. */
export function threadMarkdown(article: Article, thread: Thread, current?: NoteEvidence): string {
  const where = [current?.section && `章节：${markdownText(current.section)}`, current?.page && `原 PDF 第 ${current.page} 页（文件页序）`].filter(Boolean).join(' · ')
  return [
    `**出处**：${markdownText(article.title)}${where ? ` · ${where}` : ''}`,
    thread.uncertain ? '原文位置无法确认。' : '',
    thread.anchor?.quote ? `**选中文字**：${thread.anchor.quote}` : '',
    ...thread.messages.filter((m) => m.text.trim()).map((m) => m.role === 'user' ? `**我**：${m.text}` : `**Margin**：${plainAnchors(m.text)}`),
  ].filter(Boolean).join('\n\n')
}
