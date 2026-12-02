import type { Source } from './chat'

export type ReadingReceipt = {
  title: string
  revision: string
  mode: 'full' | 'sections' | 'nearby'
  totalBlocks: number
  sources: Source[]
  requestedSourceIds: string[]
  missingPages: number[]
  missingAssets: number
  pagesKnown: boolean
  inputChars: number
  inputTokens: number
  extraCalls: number
  plannerTokens: number
  next?: { section: string; block: number }
  firstTextMs?: number
  notices: string[]
}

/** Conservative for English, CJK, LaTeX, and punctuation mixed in parsed PDFs. */
export function estimateTokens(value: string): number {
  const ascii = value.match(/[\x00-\x7f]/g)?.length ?? 0
  return Math.ceil(ascii / 2.8 + (value.length - ascii) * 1.2)
}
