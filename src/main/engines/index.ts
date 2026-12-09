import { join } from 'node:path'
import type { EngineId, Settings } from '../../shared/settings'
import type { EngineStatus } from '../../shared/study'
import { CodexEngine } from './codex'
import { DeepSeekEngine, TokenHubEngine } from './openai'
import { PiEngine } from './pi'
import { EngineFatal, type Engine, type TurnOptions } from './types'

export * from './types'

/** All AI engines, their cached status, and how the user's choice turns into a concrete model and effort. */
export class Engines {
  readonly codex: CodexEngine
  readonly pi: PiEngine
  readonly deepseek: DeepSeekEngine
  readonly tokenhub: TokenHubEngine
  private readonly cache = new Map<EngineId, EngineStatus>()
  private readonly settings: () => Settings['ai']
  constructor(settings: () => Settings['ai'], secret: (service: 'deepseek' | 'tokenhub') => string, dataPath: string) {
    this.settings = settings
    this.codex = new CodexEngine(() => settings().codex, join(dataPath, 'agent-workspace'))
    this.pi = new PiEngine(() => settings().pi, dataPath)
    this.deepseek = new DeepSeekEngine(() => settings().deepseek, () => secret('deepseek'))
    this.tokenhub = new TokenHubEngine(() => settings().tokenhub, () => secret('tokenhub'))
  }
  get(id: EngineId): Engine { return this[id] }
  async status(id: EngineId, refresh = false): Promise<EngineStatus> {
    // Local agents are slow to probe, so keep a good result; API engines only check for a key and are cheap.
    const cached = this.cache.get(id)
    if (cached?.available && !refresh && (id === 'codex' || id === 'pi')) return cached
    const value = await this.get(id).status(refresh)
    this.cache.set(id, value)
    return value
  }
  all(refresh = false): Promise<EngineStatus[]> { return Promise.all((['codex', 'pi', 'deepseek', 'tokenhub'] as const).map((id) => this.status(id, refresh))) }

  /** The model and effort a turn on `id` uses: the user's choice when the engine offers it, else its default model and highest effort. */
  /** `modelOverride` pins the model (a thread must use the study's model to fork its session); images follow that model. */
  async options(id: EngineId, effortOverride?: string, modelOverride?: string): Promise<TurnOptions> {
    const status = await this.status(id)
    if (!status.available) throw new EngineFatal(`${status.detail}。请在设置 → AI 引擎中检查。`)
    const chosen = this.settings()[id]
    const pinned = modelOverride ? status.models.find((row) => row.id === modelOverride) ?? { id: modelOverride, label: modelOverride, efforts: [] } : undefined
    const model = pinned ?? status.models.find((row) => row.id === chosen.model) ?? status.models.find((row) => row.isDefault) ?? status.models[0]
    if (!model) throw new EngineFatal('这个引擎没有可用的模型。')
    const effort = [effortOverride, chosen.effort].find((value) => value && model.efforts.includes(value)) ?? model.efforts.at(-1) ?? ''
    return { model: model.id, effort, images: model.images === true }
  }
  dispose(): void { this.codex.dispose() }
}
