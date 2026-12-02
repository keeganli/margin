import type { ReadingAnchor } from './reading-position'

export type ReadingStop = { workspace: string; articleId: string; anchor: ReadingAnchor }

export function rememberStop(history: ReadingStop[], stop?: ReadingStop): ReadingStop[] {
  return stop ? [...history.slice(-49), stop] : history
}

export function returnStop(history: ReadingStop[], available: (stop: ReadingStop) => boolean) {
  for (let i = history.length - 1; i >= 0; i--) {
    if (available(history[i])) return { stop: history[i], remaining: history.slice(0, i) }
  }
  return { stop: undefined, remaining: [] }
}
