/**
 * CommonMark only closes `**` when the closing run is "right-flanking": after punctuation it must be followed
 * by whitespace or punctuation. Chinese text puts a letter straight after `**问题定义。**遵循`, so the asterisks
 * show literally. Paired `**…**` on one line becomes `<strong>` before Markdown parsing; code is left alone.
 */
export function strongMarks(markdown: string): string {
  return markdown.split(/(```[\s\S]*?```|`[^`\n]*`)/g).map((part, i) => i % 2 ? part
    : part.replace(/\*\*(?=\S)([^*\n]*?[^\s*\\])\*\*/g, '<strong>$1</strong>')).join('')
}
