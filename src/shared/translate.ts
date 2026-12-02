import type { Block } from './blocks'
import type { TranslationState } from './articles'

/** Keep incomplete work below 100%, even when only one block is missing. */
export function translationPercent({ status, done, total }: TranslationState): number {
  if (status === 'done') return 100
  return total > 0 ? Math.max(0, Math.min(99, Math.floor((done / total) * 100))) : 0
}

/**
 * Pure helpers for article translation: what to translate per block, protecting formulas with
 * placeholders, batching blocks into requests, and splitting batched answers.
 */
export type Unit = { id: string; source: string; hash: string }
export const separator = '<|sep|>'
const mathPattern = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\$[^\s$](?:[^$\n]*?[^\s$])?\$|\\\(.+?\\\)/g
const placeholder = /\{\{M(\d+)\}\}/g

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

export function units(blocks: Block[]): Unit[] {
  const out: Unit[] = []
  // The reference list is not translated; translation resumes at the next heading (e.g. appendices).
  let inReferences = false
  for (const block of blocks) {
    if (block.kind === 'heading') inReferences = /^(?:references|bibliography|参考文献)$/i.test(block.text.trim())
    else if (inReferences) continue
    const source = translatableText(block)?.trim()
    // Skip text with no letters to translate (numbers, symbols, pure formulas).
    if (!source || !/\p{L}{2}/u.test(source.replace(mathPattern, ''))) continue
    out.push({ id: block.id, source, hash: hashText(source) })
  }
  return out
}

/** Replaces formulas with `{{M0}}`-style placeholders the translation model is told to keep. */
export function mask(text: string): { text: string; math: string[] } {
  const math: string[] = []
  return { text: text.replace(mathPattern, (formula) => `{{M${math.push(formula) - 1}}}`), math }
}

/** Restores formulas; returns null if the model dropped or invented placeholders. */
export function unmask(text: string, math: string[]): string | null {
  const seen = [...text.matchAll(placeholder)].map((m) => Number(m[1]))
  if (seen.length !== math.length || new Set(seen).size !== math.length || seen.some((i) => i >= math.length)) return null
  return text.replace(placeholder, (_all, i: string) => math[Number(i)])
}

// Estimates, not the provider tokenizer. Chat framing, output expansion and unusual text need headroom.
export const translationBudget = { input: 3300, output: 3000, maxOutput: 4096 }
export const estimatedTokens = (text: string): number => (text.match(/[A-Za-z]+|[0-9]+|[ \t]+|[^]/gu) ?? []).reduce((total, part) => total + (
  /^[A-Za-z]+$/.test(part) ? Math.ceil(part.length / 3) : /^[0-9 \t]+$/.test(part) ? Math.ceil(part.length / 3) : part.charCodeAt(0) < 128 ? 1 : 2
), 0)
const estimatedOutput = (text: string) => Math.max(Math.ceil(estimatedTokens(text) * 1.25), Math.ceil(text.length * .55))
export type TranslationPart = { unit: Unit; index: number; text: string; prefix: string }
export function planTranslation(items: Unit[], target: string) {
  const overhead = estimatedTokens(prompt(['', ''], target)) + 32
  const joinCost = estimatedTokens(`\n\n${separator}\n\n`)
  const fitsPart = (text: string) => estimatedTokens(text) + overhead <= translationBudget.input && estimatedOutput(text) <= translationBudget.output
  const rows = items.map((unit) => {
    const { text, math } = mask(unit.source)
    if (fitsPart(text)) return { unit, math, parts: [{ unit, index: 0, text, prefix: '' }] }
    // Break at whitespace when possible, and never split a formula placeholder or a Unicode code point.
    const pieces = text.match(/\{\{M\d+\}\}|\s+|[A-Za-z0-9]{1,64}|[^]/gu) ?? []
    const parts: TranslationPart[] = []
    let body = '', prefix = ''
    for (const piece of pieces) {
      if (body && !fitsPart(body + piece)) {
        const trailing = body.match(/\s+$/)?.[0] ?? ''
        parts.push({ unit, index: parts.length, text: body.trimEnd(), prefix })
        body = ''; prefix = trailing
      }
      if (!body && !piece.trim()) prefix += piece
      else body += piece
    }
    if (body) parts.push({ unit, index: parts.length, text: body, prefix })
    return { unit, math, parts }
  })
  const batches: TranslationPart[][] = []
  let batch: TranslationPart[] = [], input = overhead, output = 0
  for (const { parts } of rows) for (const part of parts) {
    const cost = estimatedTokens(part.text) + joinCost, result = estimatedOutput(part.text) + joinCost
    if (batch.length && (input + cost > translationBudget.input || output + result > translationBudget.output)) {
      batches.push(batch); batch = []; input = overhead; output = 0
    }
    batch.push(part); input += cost; output += result
  }
  if (batch.length) batches.push(batch)
  return { rows, batches }
}

export function partMatches(source: string, translation: string): boolean {
  const placeholders = (text: string) => [...text.matchAll(placeholder)].map((match) => match[1]).sort().join(',')
  return Boolean(translation.trim()) && (source.includes(separator) || !translation.includes(separator)) && placeholders(source) === placeholders(translation)
}

/** Prompt following the Hy-MT3 README templates (default and delimiter-preserving variants). */
export function prompt(texts: string[], target: string): string {
  const rules = '保留原文的 Markdown 格式（如 **加粗**、列表符号、标题符号）；形如 {{M0}} 的公式占位符必须原样保留，数量不变；引用标记（如 (Smith et al., 2020)、[12]）保持原样。'
  if (texts.length === 1) return `将以下文本翻译为${target}，注意只需要输出翻译后的结果，不要额外解释。${rules}\n\n${texts[0]}`
  return `请将以下文本准确翻译为${target}，注意只需要输出翻译后的结果，不要额外解释。\n你必须在译文中保留等量的分隔符 ${separator}，绝对不可遗漏、转义或翻译该符号，并注意分隔符的位置。${rules}\n\n${texts.join(`\n\n${separator}\n\n`)}`
}

/** Splits a batched answer; null when the separator count does not match. */
export function split(answer: string, count: number): string[] | null {
  const parts = answer.split(separator).map((part) => part.trim())
  return parts.length === count && parts.every(Boolean) ? parts : null
}
