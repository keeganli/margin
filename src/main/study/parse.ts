import type { StudyNotes } from '../../shared/study'
import { extraMath, missingMath } from '../../shared/translate'

const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : ''

/** Reads the read-through JSON. Accepts a fenced block or bare JSON; drops sections whose id is not a heading. */
export function parseNotes(answer: string, headings: ReadonlySet<string>, blocks: ReadonlySet<string>): StudyNotes | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(answer)?.[1]
  const raw = fenced ?? answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)
  let data: unknown
  try { data = JSON.parse(raw) } catch { return null }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const row = data as Record<string, unknown>
  const list = (value: unknown) => Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : []
  const thread = text(row.thread, 4000)
  const sections = list(row.sections).map((s) => ({ id: text(s.id, 40), guide: text(s.guide, 1200) })).filter((s) => headings.has(s.id) && s.guide)
  if (!thread && !sections.length) return null
  return {
    thread,
    sections: [...new Map(sections.map((s) => [s.id, s])).values()],
    glossary: list(row.glossary).map((g) => ({ term: text(g.term, 200), translation: text(g.translation, 200), ...(text(g.note, 400) ? { note: text(g.note, 400) } : {}) })).filter((g) => g.term && g.translation).slice(0, 400),
    symbols: list(row.symbols).map((s) => ({ symbol: text(s.symbol, 200), meaning: text(s.meaning, 600), ...(blocks.has(text(s.block, 40)) ? { block: text(s.block, 40) } : {}) })).filter((s) => s.symbol && s.meaning).slice(0, 400),
  }
}

export type Problem = { id: string; reason: string; /** The model's best attempt, kept when only formulas differ. */ draft?: string }

/**
 * Splits a translation answer on `<<b-xxxx>>` markers and checks each block: requested, present once,
 * non-empty, and with the same formulas as the source. Returns the good translations and the problems.
 */
export function parseTranslation(answer: string, sources: ReadonlyMap<string, string>): { ok: Map<string, string>; problems: Problem[] } {
  const marker = /^[ \t]*<<\s*(b-[a-z0-9]{1,8}(?:-\d{1,5})?)\s*>>[ \t]*$/gm
  const hits = [...answer.matchAll(marker)]
  const seen = new Map<string, string[]>()
  hits.forEach((hit, i) => {
    const body = answer.slice(hit.index! + hit[0].length, hits[i + 1]?.index ?? answer.length).trim()
    seen.set(hit[1], [...(seen.get(hit[1]) ?? []), body])
  })
  const ok = new Map<string, string>(), problems: Problem[] = []
  for (const [id, source] of sources) {
    const bodies = seen.get(id)
    if (!bodies?.length) { problems.push({ id, reason: '缺少这一块' }); continue }
    if (bodies.length > 1) { problems.push({ id, reason: '这一块出现了不止一次' }); continue }
    // Figure and table blocks translate their caption only; drop a table or "[图]" prefix the model copied along.
    // Headings come back with the Markdown "#" the model saw in the paper text; the source heading has none.
    let body = bodies[0].replace(/<table[\s\S]*?<\/table>/gi, '').replace(/^\[(?:图|表)\]\s*/, '').trim()
    if (!/^#/.test(source)) body = body.replace(/^#{1,6}\s+/, '')
    if (!body) { problems.push({ id, reason: '译文为空' }); continue }
    // The model dropped the backslash of an escaped leading "\*" (footnote marks): restore it.
    if (/^\\\*/.test(source) && /^\*(?!\*)/.test(body)) body = `\\${body}`
    // A shifted answer carries the neighbouring equation or a placeholder instead of this block's prose.
    const strip = (text: string) => text.replace(/\$\$[\s\S]+?\$\$|\$[^$\n]+\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]/g, '').trim()
    const prose = strip(source), rest = strip(body)
    const hasProse = /\p{L}{2}/u.test(prose)
    if (hasProse && (!/\p{L}/u.test(rest) || /^[[(（【][^\]\n]{0,20}(?:缺失|未译|未翻译|missing|omitted|untranslated)[^\]\n]{0,20}[\])）】]$/i.test(rest)
      || (prose.length > 40 && rest.length < prose.length * 0.12))) { problems.push({ id, reason: '译文只有公式、占位符或过短，可能对错了块' }); continue }
    const foreign = extraMath(source, body)
    if (foreign.length) { problems.push({ id, reason: `出现了原文没有的公式 $${foreign[0]}$，可能对错了块` }); continue }
    const lost = missingMath(source, body)
    if (lost.length) { problems.push({ id, reason: `漏掉或改动了公式 ${lost.slice(0, 3).map((f) => `$${f}$`).join('、')}`, draft: body }); continue }
    ok.set(id, body)
  }
  return { ok, problems }
}
