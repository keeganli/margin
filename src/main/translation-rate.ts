import { setTimeout as delay } from 'node:timers/promises'

/** One window for all active articles, including fallbacks and retries. */
export class TranslationRate {
  private starts: number[] = []
  private blockedUntil = 0
  private readonly limit: number
  private readonly windowMs: number
  constructor(limit = 54, windowMs = 60_000) { this.limit = limit; this.windowMs = windowMs }

  pause(ms: number): void { this.blockedUntil = Math.max(this.blockedUntil, performance.now() + ms) }

  async take(signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted()
      const now = performance.now()
      this.starts = this.starts.filter((start) => now - start < this.windowMs)
      const windowEnd = this.starts.length >= this.limit ? this.starts[0] + this.windowMs : now
      const gap = Math.max(this.blockedUntil, windowEnd) - now
      if (gap <= 0) { this.starts.push(now); return }
      await delay(Math.ceil(gap), undefined, { signal })
    }
  }
}
