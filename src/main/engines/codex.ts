import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createInterface } from 'node:readline'
import type { Settings } from '../../shared/settings'
import type { EngineModel, EngineStatus, Usage } from '../../shared/study'
import { childPath, findExecutable, versionOf } from './detect'
import { EngineFatal, rebuildImages, rebuildPrompt, usableNative, type Engine, type NativeRef, type TurnInput, type TurnResult } from './types'

/**
 * Local Codex through `codex app-server` (JSON-RPC over stdio), signed in with the user's own ChatGPT account.
 * Verified against codex-cli 0.172.0 (see docs/releases/v0.4.0-plan.md, M0): `baseInstructions` replaces the
 * coding prompt, `thread/fork` + `lastTurnId` branches a thread, and these overrides keep AGENTS.md, plugins,
 * apps and user MCP servers out of Margin's sessions. The built-in shell tool cannot be switched off, so the
 * sandbox is read-only, approvals are never granted, the working directory is empty, and any tool item
 * interrupts the turn.
 */
const baseOverrides = ['project_doc_max_bytes=0', 'features.plugins=false', 'features.apps=false', 'features.hooks=false', 'web_search="disabled"']
const allowedItems = new Set(['userMessage', 'agentMessage', 'reasoning'])
const idleMs = 10 * 60_000
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
type Notification = { method: string; params?: Record<string, unknown> }
const tomlKey = (name: string) => /^[\w-]+$/.test(name) ? name : JSON.stringify(name)

class AppServer {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<number, Pending>()
  private readonly listeners = new Set<(message: Notification) => void>()
  private nextId = 1
  closed = false
  readonly loaded = new Set<string>()
  constructor(bin: string, args: string[], cwd: string, path: string) {
    this.child = spawn(bin, ['app-server', ...args.flatMap((arg) => ['-c', arg])], { cwd, env: { ...process.env, PATH: path }, stdio: 'pipe', shell: false, windowsHide: true })
    this.child.stderr.resume()
    this.child.on('error', () => this.close(new Error('无法启动本机 Codex。')))
    this.child.on('close', () => this.close(new Error('本机 Codex 已退出。')))
    createInterface({ input: this.child.stdout }).on('line', (line) => this.receive(line))
  }
  private receive(line: string) {
    let message: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message?: string } }
    try { message = JSON.parse(line) } catch { return }
    if (message.id !== undefined && message.method) {
      // Approval or elicitation requests: Margin never grants anything.
      this.write({ id: message.id, error: { code: -32601, message: 'Margin does not grant tool or permission requests.' } })
      for (const listener of this.listeners) listener({ method: message.method, params: message.params })
      return
    }
    if (message.id !== undefined) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id); clearTimeout(pending.timer)
      if (message.error) pending.reject(new Error(message.error.message?.slice(0, 300) || 'Codex 拒绝了请求。'))
      else pending.resolve(message.result)
      return
    }
    if (message.method) for (const listener of this.listeners) listener({ method: message.method, params: message.params })
  }
  private write(payload: unknown) { if (!this.closed) this.child.stdin.write(`${JSON.stringify(payload)}\n`) }
  request<T>(method: string, params: unknown, timeoutMs = 60_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error('本机 Codex 已退出。'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Codex 没有响应（${method}）。`)) }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
      this.write({ id, method, params })
    })
  }
  notify(method: string) { this.write({ method }) }
  listen(listener: (message: Notification) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  close(error = new Error('本机 Codex 已关闭。')) {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
    this.pending.clear()
    for (const listener of this.listeners) listener({ method: 'margin/closed' })
    // EOF on stdin ends app-server cleanly; the signal covers a child that stopped reading.
    this.child.stdin.end()
    this.child.kill()
    const force = setTimeout(() => { if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL') }, 2000)
    force.unref()
  }
}

type ModelRow = { id?: string; model?: string; displayName?: string; isDefault?: boolean; hidden?: boolean; inputModalities?: string[]; supportedReasoningEfforts?: { reasoningEffort?: string; effort?: string }[] }
type TokenUsage = { last?: { inputTokens?: number; cachedInputTokens?: number; outputTokens?: number } }

export class CodexEngine implements Engine {
  readonly id = 'codex' as const
  private server?: Promise<AppServer>
  private disabledServers: string[] = []
  private active = 0
  private idle?: ReturnType<typeof setTimeout>
  private models: EngineModel[] = []
  private readonly config: () => Settings['ai']['codex']
  private readonly workDir: string
  constructor(config: () => Settings['ai']['codex'], workDir: string) { this.config = config; this.workDir = workDir }

  private async launch(): Promise<AppServer> {
    const bin = await findExecutable('codex', this.config().path)
    if (!bin) throw new EngineFatal('找不到本机 Codex。请安装 Codex CLI，或在设置 → AI 引擎中指定路径。')
    mkdirSync(this.workDir, { recursive: true, mode: 0o700 })
    const path = await childPath(bin)
    const open = async () => {
      const server = new AppServer(bin, [...baseOverrides, ...this.disabledServers.map((name) => `mcp_servers.${tomlKey(name)}.enabled=false`)], this.workDir, path)
      await server.request('initialize', { clientInfo: { name: 'margin', title: 'Margin', version: '0.4.0' } }, 30_000)
      server.notify('initialized')
      return server
    }
    let server = await open()
    // User MCP servers are switched off by name; learn the names once, then relaunch without them.
    const config = await server.request<{ config?: { mcp_servers?: Record<string, { enabled?: boolean }> } }>('config/read', { cwd: this.workDir }).catch(() => undefined)
    const names = Object.entries(config?.config?.mcp_servers ?? {}).filter(([, row]) => row?.enabled !== false).map(([name]) => name)
    if (names.length) {
      this.disabledServers = [...new Set([...this.disabledServers, ...names])]
      server.close()
      server = await open()
    }
    return server
  }
  private connection(): Promise<AppServer> {
    clearTimeout(this.idle)
    const current = this.server
    if (current) return current.then((server) => server.closed ? this.reconnect() : server, () => this.reconnect())
    return this.reconnect()
  }
  private reconnect(): Promise<AppServer> {
    this.server = this.launch()
    this.server.catch(() => { this.server = undefined })
    return this.server
  }
  private release() {
    if (--this.active > 0) return
    clearTimeout(this.idle)
    this.idle = setTimeout(() => { void this.server?.then((server) => server.close()).catch(() => {}); this.server = undefined }, idleMs)
    this.idle.unref?.()
  }
  dispose() { clearTimeout(this.idle); void this.server?.then((server) => server.close()).catch(() => {}); this.server = undefined }

  async status(refresh = false): Promise<EngineStatus> {
    const path = await findExecutable('codex', this.config().path, refresh)
    if (!path) return { id: this.id, available: false, detail: '未检测到 Codex CLI', models: [] }
    const version = await versionOf(path)
    try {
      this.active++
      const server = await this.connection()
      const account = await server.request<{ account?: { type?: string; planType?: string } | null; requiresOpenaiAuth?: boolean }>('account/read', {})
      if (!account.account) return { id: this.id, available: false, path, version: version ?? undefined, detail: `${version ?? 'Codex'} · 未登录。请在终端运行 codex login`, models: [] }
      if (refresh || !this.models.length) {
        const list = await server.request<{ data?: ModelRow[] }>('model/list', {})
        this.models = (list.data ?? []).filter((row) => !row.hidden && (row.id ?? row.model)).map((row) => ({
          id: (row.id ?? row.model)!, label: row.displayName || (row.id ?? row.model)!, isDefault: row.isDefault,
          efforts: (row.supportedReasoningEfforts ?? []).map((e) => e.reasoningEffort ?? e.effort ?? '').filter(Boolean),
          // Only an explicit modality list turns figures on; a row without one is treated as text-only.
          images: Array.isArray(row.inputModalities) && row.inputModalities.includes('image'),
        }))
      }
      const plan = account.account.type === 'chatgpt' ? `ChatGPT ${account.account.planType ?? ''}`.trim() : 'API Key'
      return { id: this.id, available: true, path, version: version ?? undefined, detail: `${version ?? 'Codex'} · ${plan} 登录`, models: this.models }
    } catch (error) {
      return { id: this.id, available: false, path, version: version ?? undefined, detail: error instanceof Error ? error.message : '无法连接本机 Codex', models: [] }
    } finally { this.release() }
  }

  async turn(input: TurnInput): Promise<TurnResult> {
    const { model, effort } = input.options
    this.active++
    try {
      const server = await this.connection()
      const policy = { cwd: this.workDir, sandbox: 'read-only', approvalPolicy: 'never' }
      const own = usableNative(input.native, 'codex', model) as Extract<NativeRef, { engine: 'codex' }> | undefined
      const parent = !own ? usableNative(input.parent, 'codex', model) as Extract<NativeRef, { engine: 'codex' }> | undefined : undefined
      let threadId: string, text = input.user, images = input.images ?? []
      if (own) {
        threadId = own.threadId
        if (!server.loaded.has(threadId)) await server.request('thread/resume', { threadId, ...policy, excludeTurns: true })
      } else if (parent) {
        const forked = await server.request<{ thread: { id: string } }>('thread/fork', { threadId: parent.threadId, ...(parent.lastTurnId ? { lastTurnId: parent.lastTurnId } : {}), ...policy, ephemeral: false, excludeTurns: true })
        threadId = forked.thread.id
        const resent = input.history.slice(input.parentLength ?? input.history.length)
        text = rebuildPrompt(resent, input.user); images = rebuildImages(resent, images)
      } else {
        const started = await server.request<{ thread: { id: string } }>('thread/start', { ...policy, ephemeral: false, serviceName: 'margin', baseInstructions: input.system, ...(model ? { model } : {}) })
        threadId = started.thread.id
        text = rebuildPrompt(input.history, input.user); images = rebuildImages(input.history, images)
      }
      server.loaded.add(threadId)
      return await this.run(server, threadId, text, input.options.images ? images : [], model, effort, input.io)
    } finally { this.release() }
  }

  private run(server: AppServer, threadId: string, text: string, images: string[], model: string, effort: string, io: TurnInput['io']): Promise<TurnResult> {
    return new Promise<TurnResult>((resolve, reject) => {
      let turnId: string | undefined, deltas = '', reasoning = '', usage: Usage | undefined, failure: Error | undefined, settled = false
      const finals: string[] = []
      const finish = (error?: Error) => {
        if (settled) return
        settled = true; stop(); io.signal.removeEventListener('abort', abort)
        if (error) { reject(error); return }
        const answer = finals.length ? finals.join('\n\n') : deltas
        if (!answer.trim()) { reject(new Error('Codex 没有返回正文。')); return }
        resolve({ text: answer, reasoning, usage, native: { engine: 'codex', model, threadId, ...(turnId ? { lastTurnId: turnId } : {}) } })
      }
      const interrupt = () => { if (turnId) void server.request('turn/interrupt', { threadId, turnId }, 10_000).catch(() => {}) }
      const abort = () => { interrupt(); finish(new DOMException('已停止。', 'AbortError')) }
      const stop = server.listen(({ method, params = {} }) => {
        if (method === 'margin/closed') { finish(new Error('本机 Codex 意外退出。')); return }
        if (params.threadId !== threadId) return
        if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') { deltas += params.delta; io.onText(params.delta) }
        else if ((method === 'item/reasoning/textDelta' || method === 'item/reasoning/summaryTextDelta') && typeof params.delta === 'string') { reasoning += params.delta; io.onReasoning(params.delta) }
        else if (method === 'item/started') {
          const type = (params.item as { type?: string } | undefined)?.type
          if (type && !allowedItems.has(type)) { failure = new EngineFatal(`本机 Codex 尝试调用工具（${type}），已停止这一轮。`); interrupt() }
        } else if (method === 'item/completed') {
          const item = params.item as { type?: string; text?: string } | undefined
          if (item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) finals.push(item.text)
        } else if (method === 'thread/tokenUsage/updated') {
          const last = (params.tokenUsage as TokenUsage | undefined)?.last
          if (last) usage = { input: last.inputTokens ?? 0, output: last.outputTokens ?? 0, ...(last.cachedInputTokens ? { cached: last.cachedInputTokens } : {}) }
        } else if (method === 'error') {
          const message = (params.error as { message?: string } | undefined)?.message
          if (message && !params.willRetry) failure ??= new Error(`Codex：${message.slice(0, 300)}`)
        } else if (method === 'turn/completed') {
          const turn = params.turn as { id?: string; status?: string; error?: { message?: string } | null } | undefined
          if (turn?.id && turnId && turn.id !== turnId) return
          if (failure) finish(failure)
          else if (turn?.status && turn.status !== 'completed') finish(new Error(turn.error?.message ? `Codex：${turn.error.message.slice(0, 300)}` : `Codex 未完成这一轮（${turn.status}）。`))
          else finish()
        }
      })
      io.signal.addEventListener('abort', abort, { once: true })
      if (io.signal.aborted) { abort(); return }
      server.request<{ turn?: { id?: string } }>('turn/start', { threadId, input: [{ type: 'text', text }, ...images.map((path) => ({ type: 'localImage', path }))], ...(model ? { model } : {}), ...(effort ? { effort } : {}) }, 120_000)
        // Events can arrive before this reply: a tool call or a stop seen earlier is acted on now.
        .then((started) => { turnId = started.turn?.id; if (io.signal.aborted || failure) interrupt() })
        .catch((error: Error) => finish(error))
    })
  }
}
