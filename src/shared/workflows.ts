/** Structured answer modes of v0.2.7 and earlier. Kept so old chats still render their cards. */
export type Workflow = 'ask' | 'explain' | 'compare' | 'reproduce'
export type AnswerCard = { title: string; sections: { label: string; markdown: string; sources: string[] }[] }

const opening = /^```margin-card[ \t]*\r?\n/m
const complete = /^```margin-card[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*(?:\r?\n|$)/m
export function unpackAnswer(content: string, allowed: ReadonlySet<string>): { text: string; card?: AnswerCard } {
  const match = complete.exec(content)
  if (!match || match[1].length > 32_000) return { text: content }
  try {
    const card: unknown = JSON.parse(match[1])
    const string = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max
    if (!card || typeof card !== 'object') return { text: content }
    const c = card as AnswerCard
    if (!string(c.title, 100) || !Array.isArray(c.sections) || c.sections.length < 1 || c.sections.length > 8) return { text: content }
    if (!c.sections.every((s) => s && string(s.label, 100) && string(s.markdown, 6000) && Array.isArray(s.sources) && s.sources.length <= 12 && s.sources.every((id) => typeof id === 'string' && allowed.has(id)))) return { text: content }
    // Reject inline citations not in this turn too, rather than silently making them clickable.
    if (c.sections.some((s) => [...s.markdown.matchAll(/\[(S\d+)\]/g)].some((m) => !allowed.has(m[1])))) return { text: content }
    return { text: `${content.slice(0, match.index)}${content.slice(match.index + match[0].length)}`.trim(), card: c }
  } catch { return { text: content } }
}

export const streamingText = (content: string) => {
  const match = opening.exec(content)
  return match ? content.slice(0, match.index).trimEnd() : content
}

export function answerMarkdown(content: string, sources: ReadonlySet<string>): string {
  const { text, card } = unpackAnswer(content, sources)
  return card ? [text, `## ${card.title}`, ...card.sections.map((s) => `### ${s.label}\n\n${s.markdown}${s.sources.length ? `\n\n${s.sources.map((id) => `[${id}]`).join(' ')}` : ''}`)].filter(Boolean).join('\n\n') : text
}

/** Prompt templates offered by typing `/` in the composer. They only insert text; the agent decides how to read. */
export const templates = [
  { command: '全貌', label: '讲解全文', text: '请讲解这篇论文的全貌：它要解决什么问题、核心设计是什么、关键实验怎么支撑结论，把这几件事连成一条线。' },
  { command: '讲透', label: '讲透选段', text: '请讲透引用的内容：先用一句话说明它在解决什么问题，再拆开关键设计或公式。公式要解释符号和维度，并用一个标明是教学示例的小数值例子算到结果。最后说明论文证据能支持什么、不能支持什么。' },
  { command: '对比', label: '证据对比', text: '请按同一组维度对比本对话中的论文：假设、方法、数据、指标、基线和证据边界。不要把不同数据或实验条件下的结果直接排序；没看到的写“未报告”。' },
  { command: '复现', label: '准备复现', text: '请围绕论文中的一个具体结果列出最小复现清单：代码和数据出处、版本、样本与重复、指标和基线、预期结果、缺失条件和验证标准。每项标明已核对、待核对或未报告，不要补造参数。' },
  { command: '质疑', label: '审稿人视角', text: '请站在严格审稿人的角度，指出这篇论文最可能站不住的三个地方：每条说明依据在哪、作者可能怎么回应、什么实验能分辨。' },
] as const
