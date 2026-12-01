export const workflows = {
  ask: { label: '自由问答', prompt: '', instruction: '' },
  explain: { label: '讲透选段', prompt: '请讲透引用的内容。如果有公式，用一个小的数值例子逐步演算。', instruction: '先用一句话说明这段在解决什么问题，再拆开关键设计或公式。公式要解释符号和维度，并用一个明确标注为教学示例的小数值例子算到结果。指出论文给出的证据和它不能支持什么。' },
  compare: { label: '证据对比', prompt: '请按同一组维度对比这些文章，并指出哪些结果不能直接横比。', instruction: '按相同维度并排对比所引论文的假设、方法、数据、指标、基线与证据边界。不要把不同数据或实验条件下的结果直接排序。每个关键判断标注具体来源；没看到的写未报告或未提供。' },
  reproduce: { label: '准备复现', prompt: '请围绕引用中的一个具体结果列出最小复现清单，明确仍缺哪些资料。', instruction: '围绕一张图、一个表或一个明确结果给出最小复现清单。列所需代码和数据出处、版本、实验单位/样本与重复、指标和基线、预期结果、缺失条件和验证标准。给每项区分已核对、待核对、未报告，不补造参数，不执行文件、代码或命令。' },
} as const
export type Workflow = keyof typeof workflows
export const validWorkflow = (value: unknown): value is Workflow => typeof value === 'string' && Object.hasOwn(workflows, value)
export const minArticles = (mode: Workflow) => mode === 'compare' ? 2 : mode === 'ask' ? 0 : 1
export type AnswerCard = { title: string; sections: { label: string; markdown: string; sources: string[] }[] }

/** First-pass academic workflows adapted for Margin's block model, not full desktop skills. */
export function workflowInstruction(mode: Workflow): string {
  if (mode === 'ask') return ''
  return `${workflows[mode].instruction}\n图像没有附上时，只能根据文字和题注作答，并说明范围。\n请先用普通 Markdown 写一个简短摘要，随后另起一行输出一个且仅一个 \`\`\`margin-card 代码块，内容为严格 JSON，格式 {"title":"简短标题","sections":[{"label":"小节标题","markdown":"Markdown 内容；LaTeX 反斜杠需在 JSON 中正确转义","sources":["S1"]}]}。包含 1–8 小节，每节仅使用本条消息列出的引用编号（不知道时用空数组）。不要发送 HTML。`
}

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
