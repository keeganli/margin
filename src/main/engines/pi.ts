import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { validPiModel, type Settings } from '../../shared/settings'
import type { EngineModel, EngineStatus, Usage } from '../../shared/study'
import { childPath, findExecutable, versionOf } from './detect'
import { EngineFatal, imageData, rebuildImages, rebuildPrompt, usableNative, type Engine, type NativeRef, type TurnInput, type TurnResult } from './types'

/**
 * Local Pi in RPC mode, one short-lived process per turn, using the user's own Pi login (~/.pi/agent).
 * Tools, extensions, MCP, skills and context files stay off. Sessions are files Margin owns: a thread forks
 * the study session with `--fork`, and later turns reopen their own file with `--session` (verified with
 * pi 1.7.0, see docs/releases/v0.4.0-plan.md, M0).
 */
const safety = ['--no-tools', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve']
const limit = 400_000
const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export class PiEngine implements Engine {
  readonly id = 'pi' as const
  private models: EngineModel[] = []
  private readonly config: () => Settings['ai']['pi']
  private readonly workDir: string
  private readonly sessionDir: string
  constructor(config: () => Settings['ai']['pi'], dataPath: string) {
    this.config = config; this.workDir = join(dataPath, 'agent-workspace'); this.sessionDir = join(dataPath, 'pi-sessions')
  }

  private listModels(bin: string): Promise<EngineModel[]> {
    return new Promise((resolve) => {
      let out = ''
      const child = spawn(bin, ['--list-models'], { stdio: ['ignore', 'pipe', 'ignore'], shell: false, windowsHide: true })
      const timer = setTimeout(() => child.kill(), 20_000)
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => { out += chunk })
      child.on('error', () => { clearTimeout(timer); resolve([]) })
      child.on('close', () => {
        clearTimeout(timer)
        const rows = out.split('\n').slice(1).map((line) => line.trim().split(/\s+/)).filter((cols) => cols.length >= 2)
        resolve(rows.map(([provider, model, , , thinking, images]) => ({ id: `${provider}/${model}`, label: `${provider}/${model}`, efforts: thinking === 'no' ? ['off'] : levels, images: images === 'yes' }))
          .filter((row) => validPiModel(row.id)).slice(0, 300))
      })
    })
  }

  async status(refresh = false): Promise<EngineStatus> {
    const path = await findExecutable('pi', this.config().path, refresh)
    if (!path) return { id: this.id, available: false, detail: '未检测到 Pi', models: [] }
    const version = await versionOf(path)
    if (refresh || !this.models.length) this.models = await this.listModels(path)
    if (!this.models.length) return { id: this.id, available: false, path, version: version ?? undefined, detail: `Pi ${version ?? ''} · 没有可用模型。请在终端运行 pi auth login`.replace('  ', ' '), models: [] }
    return { id: this.id, available: true, path, version: version ?? undefined, detail: `Pi ${version ?? ''} · ${this.models.length} 个可用模型`.replace('  ', ' '), models: this.models }
  }

  async turn(input: TurnInput): Promise<TurnResult> {
    const { model, effort } = input.options
    if (!validPiModel(model)) throw new EngineFatal('请在设置 → AI 引擎中选择 Pi 模型（provider/model）。')
    const bin = await findExecutable('pi', this.config().path)
    if (!bin) throw new EngineFatal('找不到本机 Pi。请安装 Pi，或在设置 → AI 引擎中指定路径。')
    mkdirSync(this.workDir, { recursive: true, mode: 0o700 }); mkdirSync(this.sessionDir, { recursive: true, mode: 0o700 })
    const own = usableNative(input.native, 'pi', model) as Extract<NativeRef, { engine: 'pi' }> | undefined
    const parent = !own ? usableNative(input.parent, 'pi', model) as Extract<NativeRef, { engine: 'pi' }> | undefined : undefined
    const session = own ? ['--session', own.sessionFile] : parent ? ['--fork', parent.sessionFile] : []
    const resent = own ? [] : parent ? input.history.slice(input.parentLength ?? input.history.length) : input.history
    const message = own ? input.user : rebuildPrompt(resent, input.user)
    const images = input.options.images ? rebuildImages(resent, input.images).flatMap((path) => { const file = imageData(path); return file ? [{ type: 'image', ...file }] : [] }) : []
    const [provider, id] = model.split('/')
    const args = ['--mode', 'rpc', ...safety, ...session, '--session-dir', this.sessionDir, '--provider', provider, '--model', id,
      ...(effort ? ['--thinking', effort] : []), '--system-prompt', input.system]
    const child = spawn(bin, args, { cwd: this.workDir, env: { ...process.env, PATH: await childPath(bin), HOME: homedir() }, shell: false, windowsHide: true, stdio: 'pipe' })
    child.stderr.resume() // Provider messages may contain secrets; do not forward raw stderr.
    child.stdout.setEncoding('utf8')
    const { signal } = input.io
    return new Promise<TurnResult>((resolve, reject) => {
      let done = false, started = false, buffer = '', text = '', reasoning = '', written = 0, sessionFile = '', usage: Usage | undefined
      let final: { text: string; reasoning: string; error?: string } | undefined
      const startup = setTimeout(() => finish(new Error('Pi 启动超时。请检查可执行文件和模型配置。')), 20_000)
      const abort = () => { if (started && child.stdin.writable) child.stdin.write('{"type":"abort"}\n'); finish(new DOMException('已停止。', 'AbortError')) }
      function finish(error?: Error) {
        if (done) return
        done = true; clearTimeout(startup); signal.removeEventListener('abort', abort)
        child.stdin.end()
        const kill = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }, 1500)
        kill.unref()
        if (error) { reject(error); return }
        resolve({ text: final?.text || text, reasoning: final?.reasoning || reasoning, usage, native: sessionFile ? { engine: 'pi', model, sessionFile } : undefined })
      }
      child.on('error', () => finish(new EngineFatal('无法启动本机 Pi。请检查路径和执行权限。')))
      child.on('close', () => finish(new Error('Pi 提前退出。请检查模型授权与网络。')))
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) { abort(); return }
      child.stdout.on('data', (chunk: string) => {
        if (done) return
        buffer += chunk
        if (buffer.length > 8_000_000) { finish(new Error('Pi 返回的数据过大。')); return }
        let newline: number
        while (!done && (newline = buffer.indexOf('\n')) >= 0) {
          const raw = buffer.slice(0, newline); buffer = buffer.slice(newline + 1)
          if (!raw.trim()) continue
          let event
          try { event = JSON.parse(raw) } catch { continue }
          if (event?.type === 'response' && event.id === 'state') {
            clearTimeout(startup)
            const chosen = event.data?.model
            if (!event.success || chosen?.provider !== provider || chosen?.id !== id) { finish(new EngineFatal(`Pi 未启用模型 ${model}。请检查授权（pi auth login）。`)); return }
            sessionFile = typeof event.data?.sessionFile === 'string' ? event.data.sessionFile : ''
            started = true
            child.stdin.write(`${JSON.stringify({ id: 'prompt', type: 'prompt', message, ...(images.length ? { images } : {}) })}\n`)
          } else if (event?.type === 'response' && event.id === 'prompt' && !event.success) {
            finish(new Error('Pi 未接受请求。请检查模型授权或 Pi 版本。'))
          } else if (started && event?.type === 'tool_execution_start') {
            finish(new EngineFatal('Pi 尝试调用工具，已停止这一轮。'))
          } else if (started && event?.type === 'message_update') {
            const update = event.assistantMessageEvent
            if (typeof update?.delta !== 'string' || (update.type !== 'text_delta' && update.type !== 'thinking_delta')) continue
            written += update.delta.length
            if (written > limit) { finish(new EngineFatal('Pi 的回复过长，已停止。')); return }
            if (update.type === 'text_delta') { text += update.delta; input.io.onText(update.delta) }
            else { reasoning += update.delta; input.io.onReasoning(update.delta) }
          } else if (started && event?.type === 'message_end' && event.message?.role === 'assistant') {
            const blocks: { type: string; text?: string; thinking?: string }[] = Array.isArray(event.message.content) ? event.message.content : []
            const read = (kind: 'text' | 'thinking') => blocks.filter((b) => b?.type === kind && typeof b[kind] === 'string').map((b) => b[kind]).join('').slice(0, limit)
            const u = event.message.usage
            if (u && typeof u.input === 'number') usage = { input: u.input + (u.cacheRead ?? 0), output: u.output ?? 0, ...(u.cacheRead ? { cached: u.cacheRead } : {}) }
            final = { text: read('text'), reasoning: read('thinking'), error: ['error', 'aborted', 'toolUse'].includes(event.message.stopReason) ? 'Pi 未完成回答。请检查模型授权、网络和额度。' : undefined }
          } else if (started && event?.type === 'agent_settled') {
            finish(event.aborted ? new DOMException('已停止。', 'AbortError') : final?.error ? new Error(final.error) : !(final?.text || text).trim() ? new Error('Pi 没有返回正文。') : undefined)
          }
        }
      })
      child.stdin.write('{"id":"state","type":"get_state"}\n')
    })
  }
}
