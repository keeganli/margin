import type { EngineId } from '../../shared/settings'
import type { EngineStatus, Usage } from '../../shared/study'

/** One message of Margin's canonical transcript. The system prompt is kept separately. */
export type Message = { role: 'user' | 'assistant'; content: string }

/** A conversation as the engine itself stores it, when it does. Stateless HTTP engines have none. */
export type NativeRef =
  | { engine: 'codex'; model: string; threadId: string; lastTurnId?: string }
  | { engine: 'pi'; model: string; sessionFile: string }

export type TurnOptions = { model: string; effort: string }
export type TurnIO = { signal: AbortSignal; onText(delta: string): void; onReasoning(delta: string): void }
export type TurnInput = {
  system: string
  /** Every earlier message of this conversation, oldest first. Native engines only read it to rebuild a lost session. */
  history: Message[]
  user: string
  /** This conversation's own native session, from an earlier turn. */
  native?: NativeRef
  /** Fork from this session when the conversation has none yet (a thread's first turn after the study). */
  parent?: NativeRef
  /** How many leading `history` messages the parent session already holds; the rest are resent when forking. */
  parentLength?: number
  options: TurnOptions
  io: TurnIO
}
export type TurnResult = { text: string; reasoning: string; usage?: Usage; native?: NativeRef }

export interface Engine {
  readonly id: EngineId
  status(refresh?: boolean): Promise<EngineStatus>
  turn(input: TurnInput): Promise<TurnResult>
  dispose?(): void
}

/** The engine cannot run this turn and retrying will not help (bad key, not logged in, tool use, …). */
export class EngineFatal extends Error {}

/** A native session is only reusable by the same engine and model. */
export const usableNative = (ref: NativeRef | undefined, engine: EngineId, model: string): NativeRef | undefined =>
  ref && ref.engine === engine && ref.model === model ? ref : undefined

/** Folds a canonical transcript into one opening message, for engines that lost (or never had) the session. */
export function rebuildPrompt(history: Message[], user: string): string {
  if (!history.length) return user
  const transcript = history.map((m) => `<${m.role}>\n${m.content}\n</${m.role}>`).join('\n\n')
  return `以下是你此前与用户的完整记录（按时间顺序），请把它当作你自己的记忆继续，不要复述：\n\n<transcript>\n${transcript}\n</transcript>\n\n${user}`
}
