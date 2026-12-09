import type { EngineId } from '../../shared/settings'
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import type { EngineStatus, Usage } from '../../shared/study'

/** One message of Margin's canonical transcript. The system prompt is kept separately. */
/** `images` are absolute paths of figures attached to a user message. */
export type Message = { role: 'user' | 'assistant'; content: string; images?: string[] }

/** A conversation as the engine itself stores it, when it does. Stateless HTTP engines have none. */
export type NativeRef =
  | { engine: 'codex'; model: string; threadId: string; lastTurnId?: string }
  | { engine: 'pi'; model: string; sessionFile: string }

/** `images`: the chosen model accepts image input. */
export type TurnOptions = { model: string; effort: string; images?: boolean }
export type TurnIO = { signal: AbortSignal; onText(delta: string): void; onReasoning(delta: string): void }
export type TurnInput = {
  system: string
  /** Every earlier message of this conversation, oldest first. Native engines only read it to rebuild a lost session. */
  history: Message[]
  user: string
  /** Figures attached to `user`, as absolute paths. Sent only when the model accepts images. */
  images?: string[]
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
/** Every figure a rebuilt session needs: the ones in the folded transcript, then the new message's. */
export const rebuildImages = (history: Message[], images: string[] = []) => [...history.flatMap((m) => m.images ?? []), ...images]

export function rebuildPrompt(history: Message[], user: string): string {
  if (!history.length) return user
  const transcript = history.map((m) => `<${m.role}>\n${m.content}\n</${m.role}>`).join('\n\n')
  return `以下是你此前与用户的完整记录（按时间顺序），请把它当作你自己的记忆继续，不要复述：\n\n<transcript>\n${transcript}\n</transcript>\n\n${user}`
}

const mimes: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp' }
/** A figure file as base64 with its MIME type, or null when it is missing or not an image. */
export function imageData(path: string): { data: string; mimeType: string } | null {
  const mimeType = mimes[extname(path).toLowerCase()]
  if (!mimeType) return null
  try { return { data: readFileSync(path).toString('base64'), mimeType } } catch { return null }
}
