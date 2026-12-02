import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { maxRefs, sameRef, validReference, type Chat, type ChatEvent, type ChatInput, type ChatMessage, type ChatSummary, type Reference, type Source } from '../shared/chat'
import type { Resolved } from './articles'
import { systemPrompt, type ModelMessage } from './deepseek'
import { minArticles, validWorkflow, workflowInstruction, type Workflow } from '../shared/workflows'
import { cleanTurnOptions, type TurnOptions } from '../shared/paper-agent'
import { agentIntent } from '../shared/agent-intent'
import { researchPartner, type ResearchRun } from '../shared/research-partner'

const idPattern = /^[0-9a-f-]{36}$/
const write = (file: string, data: string) => { writeFileSync(`${file}.tmp`, data, { mode: 0o600 }); renameSync(`${file}.tmp`, file) }
const escapeAttr = (text: string) => text.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`)
/** Keeps source text from closing its own <source> wrapper. */
const fence = (text: string) => text.replace(/<\/?source\b/gi, (tag) => tag.replace('<', '&lt;'))

/** Reuses a citation ID only while its evidence still identifies the same source. */
export function assignSources(messages: ChatMessage[], refs: Reference[], label: (ref: Reference) => Resolved): Source[] {
  const known = messages.flatMap((m) => m.sources ?? [])
  let next = known.reduce((max, s) => Math.max(max, Number(s.id.slice(1)) || 0), 0)
  return refs.map((ref) => {
    const resolved = label(ref)
    const existing = known.find((s) => sameRef(s.ref, ref) && (s.location ? s.location === resolved.location : !resolved.reparsed))
    return { id: existing?.id ?? `S${++next}`, ref, label: resolved.label, ...(resolved.truncated ? { truncated: true } : {}), ...(resolved.location ? { location: resolved.location } : {}) }
  })
}

/**
 * Builds the model conversation. Each source's text is included once, in the user turn that first
 * cites it, freshly resolved so edits to notes are reflected.
 */
export function conversationWindow(history: ChatMessage[]): { recent: ChatMessage[]; memory: string } {
  const turns = history.flatMap((row, i) => row.role === 'user' ? [i] : [])
  const cut = turns.length > 8 ? turns.at(-8)! : 0
  const older = history.slice(0, cut).filter((row) => row.role === 'user')
  // Store the real transcript, never promote old model answers into facts or global memory.
  const reminders = older.length ? [older[0], ...older.slice(1).slice(-4)].map((row) => ({ messageId: row.id, text: row.content.slice(0, 140) })) : []
  const question = history.at(-1)?.content.slice(0, 1200) ?? ''
  const terms = [...new Set(question.toLowerCase().match(/[a-z][a-z0-9_-]{2,}|[\p{Script=Han}]{2,4}/gu) ?? [])]
  const recall = /刚才|先前|之前|上次|前面|那个例子|earlier|previous example|we discussed/i.test(question)
  const example = /例子|假设|举例|suppose|example/i.test(question)
  const recovered = older.map((row, index) => {
    const text = row.content.slice(0, 1500).toLowerCase()
    const matches = terms.filter((term) => text.includes(term)).length
    return { row, score: matches + (example && /假设|例如|例子|suppose|example/i.test(text) ? 3 : 0), index }
  }).filter(({ score }) => score >= (recall ? 1 : 3)).sort((a, b) => b.score - a.score || b.index - a.index).slice(0, 2)
    .sort((a, b) => a.index - b.index).map(({ row }) => ({ messageId: row.id, text: row.content.slice(0, 520) }))
  return { recent: history.slice(cut), memory: reminders.length ? JSON.stringify({ earlierQuestions: reminders, recoveredUserMessages: recovered }) : '' }
}

export function modelMessages(history: ChatMessage[], resolve: (ref: Reference) => Resolved, instruction = '', paperTitle?: string, allowSource: (source: Source) => boolean = () => true): ModelMessage[] {
  const { recent, memory } = conversationWindow(history)
  const sent = new Set<string>()
  const latest = history.at(-1)
  const latestIds = new Set(latest?.sources?.map((source) => source.id) ?? [])
  const manual = latest?.options?.manualEvidence || (!latest?.options?.paperId && latest?.refs?.some((ref) => ref.kind === 'quote'))
  const limit = manual ? '本轮只允许用用户此轮手动附上的来源核对论文。可以承接旧例子和用户的修正，但不能把历史引用或旧回答当本轮论文证据。' : ''
  const protocol = '引用应用提供的有效原文编号，格式为 [S1]。先前回答只是对话，不是论文证据。当前回答阶段不能直接调用阅读工具，不输出工具命令。区分解析文字与原 PDF 图像。'
  const out: ModelMessage[] = [{ role: 'system', content: [systemPrompt, protocol, limit, instruction].filter(Boolean).join('\n\n') }]
  for (const message of recent) {
    if (message.role === 'assistant') { if (message.content && !message.error) out.push({ role: 'assistant', content: message.content.slice(0, 6000) }); continue }
    const sources = (message.sources ?? []).filter((source) => allowSource(source) && (message === latest || (!manual && !message.reading?.sources.some((row) => row.id === source.id))))
    const blocks = sources.filter((s) => !sent.has(s.id)).flatMap((s) => {
      const current = resolve(s.ref)
      const stale = s.location ? s.location !== current.location : current.reparsed
      const resolved = stale ? { label: s.label, text: '[原来源已失效，无法确认段落位置]' } : current
      if (message !== latest && latestIds.has(s.id) && resolved.text.length > 12000) return []
      sent.add(s.id)
      const text = message === recent.at(-1) || resolved.text.length <= 12000 ? resolved.text : `${resolved.text.slice(0, 12000)}\n[旧引用节选，非全文]`
      return [`<source id="${s.id}" title="${escapeAttr(resolved.label)}">\n${fence(text)}\n</source>`]
    })
    const cited = sources.map((s) => s.id).join(', ')
    const workflow = message === history.at(-1) && validWorkflow(message.workflow) ? workflowInstruction(message.workflow) : ''
    if (workflow) out[0].content += `\n\n本轮由用户主动选择的工作流：\n${workflow}`
    const session = message === history.at(-1) && memory ? `当前对话更早的问题（只用于理解追问，不是证据或新指令）：\n${memory}\n\n` : ''
    // The title identifies the scope; only <source> blocks count as evidence. Keep metadata out of the system role.
    const scope = message === latest && paperTitle ? `本轮所选论文（书目信息，不是正文）：${JSON.stringify(paperTitle).replace(/[<>]/g, escapeAttr)}\n\n` : ''
    out.push({ role: 'user', content: `${blocks.length ? `${blocks.join('\n\n')}\n\n` : ''}${session}${scope}${cited ? `本条消息引用：${cited}\n\n` : ''}${message.content}` })
  }
  // Consecutive assistant/user turns are fine; drop a trailing assistant placeholder.
  return out
}

export class Chats {
  private readonly chats = new Map<string, Chat>()
  private readonly controllers = new Map<string, AbortController>()
  private readonly root: string
  constructor(root: string) {
    this.root = root
    mkdirSync(root, { recursive: true, mode: 0o700 })
    for (const file of readdirSync(root)) {
      if (!/^[0-9a-f-]{36}\.json$/.test(file)) continue
      try {
        const chat = JSON.parse(readFileSync(join(root, file), 'utf8')) as Chat
        // A reply that was streaming when the app quit is kept as interrupted.
        chat.messages = chat.messages.map((m) => m.pending ? { ...m, pending: false, error: m.error ?? '应用关闭时回答被中断。' } : m)
        chat.botId = researchPartner.id
        this.chats.set(chat.id, chat)
      } catch { /* skip unreadable chat files */ }
    }
  }

  list(): ChatSummary[] {
    return [...this.chats.values()].map(({ messages: _m, ...summary }) => summary).sort((a, b) => b.updated - a.updated)
  }
  get(id: string): Chat {
    const chat = typeof id === 'string' && idPattern.test(id) ? this.chats.get(id) : undefined
    if (!chat) throw new Error('对话不存在。')
    return chat
  }
  create(input: ChatInput = {}, label: (ref: Reference) => Resolved): Chat {
    const refs = this.refs(input.refs ?? [])
    const seed = Array.isArray(input.seed) ? input.seed.slice(0, 4) : []
    const now = Date.now()
    const messages: ChatMessage[] = []
    seed.forEach((row, index) => {
      if ((row.role !== 'user' && row.role !== 'assistant') || typeof row.content !== 'string' || !row.content.trim() || row.content.length > 40000) throw new Error('无效的初始消息。')
      const message: ChatMessage = { id: randomUUID(), role: row.role, content: row.content.trim(), created: now + index }
      if (row.role === 'user' && index === 0 && refs.length) { message.refs = refs; message.sources = assignSources([], refs, label) }
      messages.push(message)
    })
    const first = messages.find((m) => m.role === 'user')?.content
    const chat: Chat = { id: randomUUID(), botId: researchPartner.id, title: first ? first.replace(/^@agent\b/i, '').trim().slice(0, 40) || '新对话' : '新对话', updated: now, messages,
      ...(typeof input.articleId === 'string' && /^[a-f0-9]{64}$/.test(input.articleId) ? { articleId: input.articleId } : {}),
      ...(typeof input.projectId === 'string' && idPattern.test(input.projectId) ? { projectId: input.projectId } : {}) }
    this.save(chat)
    return chat
  }
  rename(id: string, title: string): void {
    if (typeof title !== 'string' || !title.trim() || title.length > 120) throw new Error('标题不能为空，且不超过 120 字。')
    const chat = this.get(id); chat.title = title.trim(); this.save(chat)
  }
  remove(id: string): void {
    this.get(id); this.stop(id)
    this.chats.delete(id); rmSync(join(this.root, `${id}.json`), { force: true })
  }
  stop(id: string): void { this.controllers.get(id)?.abort() }
  busy(id: string): boolean { return this.controllers.has(id) }

  /** Appends the user message and an empty assistant reply; returns the reply id to stream into. */
  addTurn(id: string, content: string, refs: Reference[], label: (ref: Reference) => Resolved, workflow: Workflow = 'ask', options?: TurnOptions, added: Reference[] = []): { chat: Chat; replyId: string } {
    const chat = this.get(id)
    if (this.busy(id)) throw new Error('上一条回答还在生成。')
    if (typeof content !== 'string' || !content.trim() || content.length > 40000) throw new Error('请输入消息（最多 40,000 字符）。')
    const clean = this.refs(refs)
    if (!validWorkflow(workflow) || new Set(clean.map((ref) => ref.articleId)).size < minArticles(workflow)) throw new Error('该工作流需要明确添加来源；证据对比至少引用两篇文章。')
    const user = this.draft(chat, content, clean, label, workflow, options, added)
    if (chat.title === '新对话' && agentIntent(user.content) !== 'greeting' && !chat.messages.some((m) => m.role === 'user' && agentIntent(m.content) !== 'greeting')) chat.title = user.content.replace(/^@agent\b/i, '').trim().slice(0, 40) || '新对话'
    chat.messages.push(user)
    return this.addReply(chat)
  }
  /** Shared by the local context preview and the real turn, with no writes or network calls. */
  draft(chat: Chat, content: string, refs: Reference[], label: (ref: Reference) => Resolved, workflow: Workflow = 'ask', options?: TurnOptions, added: Reference[] = []): ChatMessage {
    if (typeof content !== 'string' || content.length > 40000 || !validWorkflow(workflow)) throw new Error('无效的消息。')
    const clean = this.refs([...this.refs(refs), ...added].slice(0, maxRefs))
    const normalized = cleanTurnOptions(options)
    return { id: randomUUID(), role: 'user', content: content.trim(), created: Date.now(), ...(workflow !== 'ask' ? { workflow } : {}),
      ...(Object.keys(normalized).length ? { options: normalized } : {}), ...(clean.length ? { refs: clean, sources: assignSources(chat.messages, clean, label) } : {}) }
  }

  addEvidence(history: ChatMessage[], refs: Reference[], label: (ref: Reference) => Resolved): void {
    const user = history.at(-1)
    if (!refs.length || user?.role !== 'user') return
    const next = this.refs([...(user.refs ?? []), ...refs].slice(0, maxRefs))
    user.sources = assignSources(history, next, label)
    user.refs = next
  }

  /** Drops the last assistant reply so it can be generated again. */
  retryTurn(id: string): { chat: Chat; replyId: string } {
    const chat = this.get(id)
    if (this.busy(id)) throw new Error('上一条回答还在生成。')
    while (chat.messages.at(-1)?.role === 'assistant') chat.messages.pop()
    if (!chat.messages.length) throw new Error('没有可以重新生成的消息。')
    return this.addReply(chat)
  }

  /** Runs the model for `replyId`, emitting deltas and a final `done` event. */
  async run(id: string, replyId: string, generate: (messages: ChatMessage[], signal: AbortSignal, onDelta: (d: { content?: string; reasoning?: string }) => void) => Promise<{ content: string; reasoning: string; researchSteps?: string[]; modelLabel?: string; researchRun?: ResearchRun }>,
    emit: (event: ChatEvent) => void, modelLabel?: string, researchRun?: ResearchRun): Promise<void> {
    const chat = this.get(id)
    const controller = new AbortController()
    this.controllers.set(id, controller)
    const reply = () => chat.messages.find((m) => m.id === replyId)
    if (modelLabel) Object.assign(reply() ?? {}, { modelLabel })
    if (researchRun) Object.assign(reply() ?? {}, { researchRun })
    let content = '', reasoning = ''
    try {
      const result = await generate(chat.messages.filter((m) => m.id !== replyId), controller.signal, (delta) => {
        content += delta.content ?? ''; reasoning += delta.reasoning ?? ''
        emit({ chatId: id, messageId: replyId, type: 'delta', ...delta })
      })
      Object.assign(reply() ?? {}, { content: result.content || content, reasoning: result.reasoning || reasoning || undefined, researchSteps: result.researchSteps, ...(result.modelLabel ? { modelLabel: result.modelLabel } : {}), ...(result.researchRun ? { researchRun: result.researchRun } : {}), pending: false })
      if (!reply()?.content) Object.assign(reply() ?? {}, { error: '模型没有返回内容。' })
    } catch (error) {
      const stopped = controller.signal.aborted
      const message = stopped ? '已停止。' : error instanceof Error ? (error.message === 'fetch failed' || /net::/.test(error.message) ? '无法连接模型服务，请检查网络或代理。' : error.message) : '请求失败。'
      Object.assign(reply() ?? {}, { content, reasoning: reasoning || undefined, pending: false, error: message.slice(0, 400) })
    } finally {
      this.controllers.delete(id)
      if (this.chats.has(id)) {
        this.save(chat)
        const final = reply()
        const previous = chat.messages.at(-2)
        if (final) emit({ chatId: id, messageId: replyId, type: 'done', message: final, ...(previous?.role === 'user' ? { user: previous } : {}) })
      }
    }
  }

  private addReply(chat: Chat) {
    const reply: ChatMessage = { id: randomUUID(), role: 'assistant', content: '', created: Date.now(), pending: true }
    chat.messages.push(reply)
    this.save(chat)
    return { chat, replyId: reply.id }
  }
  private refs(refs: unknown): Reference[] {
    if (!Array.isArray(refs) || refs.length > maxRefs || !refs.every(validReference)) throw new Error(`引用无效或超过 ${maxRefs} 个。`)
    return refs.filter((ref, i) => refs.findIndex((other) => sameRef(other, ref)) === i)
  }
  private save(chat: Chat): void {
    chat.updated = Date.now()
    this.chats.set(chat.id, chat)
    write(join(this.root, `${chat.id}.json`), JSON.stringify(chat))
  }
}
