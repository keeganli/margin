/** Conservative for English, CJK, LaTeX, and punctuation mixed in parsed PDFs. */
export function estimateTokens(value: string): number {
  const ascii = value.match(/[\x00-\x7f]/g)?.length ?? 0
  return Math.ceil(ascii / 2.8 + (value.length - ascii) * 1.2)
}
