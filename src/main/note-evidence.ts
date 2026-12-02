import type { Article, ArticleNote, NoteEvidence } from '../shared/articles'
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
export function noteMarkdown(article: Article, note: ArticleNote, current?: NoteEvidence): string {
  const saved = note.evidence
  const source = saved ?? (note.uncertain ? undefined : current)
  const where = [source?.section && `章节：${markdownText(source.section)}`, source?.page && `原 PDF 第 ${source.page} 页（文件页序）`].filter(Boolean).join(' · ')
  const savedExcerpt = saved?.recorded ? '保存时的原文摘录' : '未核验的原文摘录'
  const legacyAnswer = !note.answer && /^Agent[：:]/.test(note.body) ? note.body.replace(/^Agent[：:]\s*/, '') : undefined
  return [
    `**出处**：${markdownText(article.title)}`,
    article.url && `**来源链接**：<${article.url.replace(/[<>]/g, encodeURIComponent)}>`,
    note.uncertain ? '当前段落关联不确定，未将自动匹配位置作为出处。' : !saved?.recorded ? '旧版笔记未记录原始出处；以下关联未核验。' : '',
    where && `${saved?.recorded ? '保存时：' : '未核验：'}${where}`,
    source?.excerpt && `**${savedExcerpt}**\n\n${quoteMarkdown(source.excerpt)}`,
    !legacyAnswer && note.body && `**自写笔记**\n\n${note.body}`,
    (note.answer || legacyAnswer) && `**AI 回答**\n\n${note.answer || legacyAnswer}`,
  ].filter(Boolean).join('\n\n')
}
