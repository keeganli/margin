import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyEvent, maxRefs, sameRef, validReference, type AgentEvent, type Chat, type ChatEvent, type ChatInput, type ChatMessage, type ChatSummary, type Reference, type Source } from '../shared/chat'
import type { Resolved } from './articles'
import { cleanTurnOptions, type TurnOptions } from '../shared/paper-agent'
import { researchPartner } from '../shared/research-partner'

const idPattern = /^[0-9a-f-]{36}$/
const articlePattern = /^[a-f0-9]{64}$/
/** One paper per chat: a conversation keeps one evidence base, so answers never mix papers. */
export const maxPapers = 1
const write = (file: string, data: string) => { writeFileSync(`${file}.tmp`, data, { mode: 0o600 }); renameSync(`${file}.tmp`, file) }

/** Reuses a citation ID only while its evidence still identifies the same source. */
export function assignSources(messages: ChatMessage[], refs: Reference[], label: (ref: Reference) => Resolved): Source[] {
  const known = messages.flatMap((m) => m.role === 'user' ? m.sources ?? [] : [])
  let next = known.reduce((max, s) => Math.max(max, Number(s.id.slice(1)) || 0), 0)
  return refs.map((ref) => {
    const resolved = label(ref)
    const existing = known.find((s) => sameRef(s.ref, ref) && (s.location ? s.location === resolved.location : !resolved.reparsed))
    return { id: existing?.id ?? `S${++next}`, ref, label: resolved.label, ...(resolved.truncated ? { truncated: true } : {}), ...(resolved.location ? { location: resolved.location } : {}) }
  })
}

/** Final fields of a reply, returned by the agent run. */
export type ReplyResult = Partial<Pick<ChatMessage, 'content' | 'sources' | 'meta' | 'modelLabel' | 'researchRun' | 'parts'>>
type Runner = (history: ChatMessage[], signal: AbortSignal, update: (event: AgentEvent) => void, reply: () => ChatMessage) => Promise<ReplyResult>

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
        chat.messages = chat.messages.map((m) => m.pending ? { ...m, pending: false, activity: undefined, error: m.error ?? '应用关闭时回答被中断。' } : m)
        chat.botId = researchPartner.id
        if (!chat.paperIds) {
          // Chats from v0.2.7 and earlier kept the paper per turn; adopt the latest one.
          const legacy = (chat.messages.findLast((m) => m.role === 'user' && (m.options as { paperId?: string } | undefined)?.paperId)?.options as { paperId?: string } | undefined)?.paperId ?? chat.articleId
          chat.paperIds = legacy && articlePattern.test(legacy) ? [legacy] : []
        }
        chat.paperSlots = [...new Set([...(chat.paperSlots ?? []), ...chat.paperIds])]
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
    const articleId = typeof input.articleId === 'string' && articlePattern.test(input.articleId) ? input.articleId : undefined
    const paperIds = this.paperList(input.paperIds ?? (articleId ? [articleId] : []))
    const chat: Chat = { id: randomUUID(), botId: researchPartner.id, title: first ? first.replace(/^@agent\b/i, '').trim().slice(0, 40) || '新对话' : '新对话', updated: now, messages,
      paperIds, paperSlots: [...paperIds],
      ...(articleId ? { articleId } : {}),
      ...(typeof input.projectId === 'string' && idPattern.test(input.projectId) ? { projectId: input.projectId } : {}) }
    this.save(chat)
    return chat
  }
  rename(id: string, title: string): void {
    if (typeof title !== 'string' || !title.trim() || title.length > 120) throw new Error('标题不能为空，且不超过 120 字。')
    const chat = this.get(id); chat.title = title.trim(); this.save(chat)
  }
  /** Sets which papers the agent reads. Callers check project scope and parse status first. */
  setPapers(id: string, ids: string[]): Chat {
    const chat = this.get(id)
    if (this.busy(id)) throw new Error('回答生成中，完成后再调整论文。')
    const next = this.paperList(ids)
    // Removing a paper makes earlier replies and tool output about it stale; adding papers keeps history.
    if ((chat.paperIds ?? []).some((row) => !next.includes(row))) chat.forgetBefore = chat.messages.length
    chat.paperIds = next
    chat.paperSlots = [...new Set([...(chat.paperSlots ?? []), ...chat.paperIds])]
    this.save(chat)
    return chat
  }
  remove(id: string): void {
    this.get(id); this.stop(id)
    this.chats.delete(id); rmSync(join(this.root, `${id}.json`), { force: true })
  }
  stop(id: string): void { this.controllers.get(id)?.abort() }
  busy(id: string): boolean { return this.controllers.has(id) }

  /** Appends the user message and an empty assistant reply; returns the reply id to stream into. */
  addTurn(id: string, content: string, refs: Reference[], label: (ref: Reference) => Resolved, options?: TurnOptions): { chat: Chat; replyId: string } {
    const chat = this.get(id)
    if (this.busy(id)) throw new Error('上一条回答还在生成。')
    if (typeof content !== 'string' || !content.trim() || content.length > 40000) throw new Error('请输入消息（最多 40,000 字符）。')
    const clean = this.refs(refs)
    const normalized = cleanTurnOptions(options)
    const user: ChatMessage = { id: randomUUID(), role: 'user', content: content.trim(), created: Date.now(),
      ...(Object.keys(normalized).length ? { options: normalized } : {}), ...(clean.length ? { refs: clean, sources: assignSources(chat.messages, clean, label) } : {}) }
    if (chat.title === '新对话') chat.title = user.content.slice(0, 40) || '新对话'
    chat.messages.push(user)
    return this.addReply(chat)
  }

  /** Drops the last assistant reply so it can be generated again. */
  retryTurn(id: string): { chat: Chat; replyId: string } {
    const chat = this.get(id)
    if (this.busy(id)) throw new Error('上一条回答还在生成。')
    while (chat.messages.at(-1)?.role === 'assistant') chat.messages.pop()
    if (!chat.messages.length) throw new Error('没有可以重新生成的消息。')
    return this.addReply(chat)
  }

  /** Runs the agent for `replyId`, applying and forwarding every event, then a final `done` event. */
  async run(id: string, replyId: string, runner: Runner, emit: (event: ChatEvent) => void, modelLabel?: string): Promise<void> {
    const chat = this.get(id)
    const controller = new AbortController()
    this.controllers.set(id, controller)
    const index = () => chat.messages.findIndex((m) => m.id === replyId)
    const reply = () => chat.messages[index()]
    const replace = (next: ChatMessage) => { const i = index(); if (i >= 0) chat.messages[i] = next }
    if (modelLabel) replace({ ...reply(), modelLabel })
    // Reasoning parts get a duration once the next part starts.
    let reasoningStart: number | undefined
    const update = (event: AgentEvent) => {
      const before = reply()
      if (!before) return
      let next = applyEvent(before, event)
      const parts = next.parts ?? []
      const lastBefore = before.parts?.at(-1)
      if (event.type === 'reasoning' && lastBefore?.type !== 'reasoning') reasoningStart = Date.now()
      if (event.type !== 'reasoning' && event.type !== 'status' && lastBefore?.type === 'reasoning' && reasoningStart !== undefined) {
        const at = (before.parts?.length ?? 1) - 1
        next = { ...next, parts: parts.map((part, i) => i === at && part.type === 'reasoning' ? { ...part, ms: Date.now() - reasoningStart! } : part) }
        reasoningStart = undefined
      }
      replace(next)
      emit({ chatId: id, messageId: replyId, ...event })
    }
    try {
      const result = await runner(chat.messages.filter((m) => m.id !== replyId), controller.signal, update, reply)
      replace({ ...reply(), ...result, pending: false, activity: undefined })
      if (!reply()?.content && !reply()?.parts?.some((part) => part.type === 'text' && part.text.trim())) replace({ ...reply(), error: '模型没有返回内容。' })
    } catch (error) {
      const stopped = controller.signal.aborted
      const message = stopped ? '已停止。' : error instanceof Error ? (error.message === 'fetch failed' || /net::/.test(error.message) ? '无法连接模型服务，请检查网络或代理。' : error.message) : '请求失败。'
      const current = reply()
      if (current) replace({ ...current, pending: false, activity: undefined, error: message.slice(0, 400),
        parts: current.parts?.map((part) => part.type === 'tool' && part.state === 'running' ? { ...part, state: 'error', error: '已中断' } : part),
        ...(current.meta ? { meta: { ...current.meta, stopped: stopped ? 'user' : 'error' } } : {}) })
    } finally {
      this.controllers.delete(id)
      if (this.chats.has(id)) {
        const current = reply()
        if (current?.parts?.at(-1)?.type === 'reasoning' && reasoningStart !== undefined) {
          replace({ ...current, parts: current.parts.map((part, i, all) => i === all.length - 1 && part.type === 'reasoning' && part.ms === undefined ? { ...part, ms: Date.now() - reasoningStart! } : part) })
        }
        this.save(chat)
        const final = reply()
        const previous = chat.messages[index() - 1]
        if (final) emit({ chatId: id, messageId: replyId, type: 'done', message: final, ...(previous?.role === 'user' ? { user: previous } : {}) })
      }
    }
  }

  private addReply(chat: Chat) {
    const reply: ChatMessage = { id: randomUUID(), role: 'assistant', content: '', created: Date.now(), pending: true, parts: [] }
    chat.messages.push(reply)
    this.save(chat)
    return { chat, replyId: reply.id }
  }
  private paperList(ids: unknown): string[] {
    if (!Array.isArray(ids) || ids.length > maxPapers || !ids.every((id) => typeof id === 'string' && articlePattern.test(id))) throw new Error(`论文无效，或一个对话只能读一篇。`)
    return [...new Set(ids as string[])]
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
