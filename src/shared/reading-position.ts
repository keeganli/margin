export type ReadingAnchor = { blockId: string | null; offset: number; ratio: number }
export type ReadingPosition = ReadingAnchor | number
export type BlockBox = { id: string; top: number; height: number }
const clamp = (value: number, max = 1) => Math.min(Math.max(0, value), max)

/** Offset is a fraction of the block height; ratio is a fraction of the scrollable range. */
export function captureAnchor(top: number, max: number, count: number, boxAt: (index: number) => BlockBox): ReadingAnchor {
  const ratio = max > 0 ? clamp(top / max) : 0
  let lo = 0, hi = count
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const box = boxAt(mid)
    if (box.top + box.height <= top) lo = mid + 1
    else hi = mid
  }
  if (lo < count) {
    const box = boxAt(lo)
    if (lo > 0 || top >= box.top) return { blockId: box.id, offset: box.height > 0 ? clamp((top - box.top) / box.height) : 0, ratio }
  }
  return { blockId: null, offset: 0, ratio }
}

export function restoreOffset(position: unknown, max: number, find: (id: string) => BlockBox | null): number {
  if (typeof position === 'number' && Number.isFinite(position)) return clamp(position, max)
  if (!position || typeof position !== 'object') return 0
  const { blockId, offset, ratio } = position as Partial<ReadingAnchor>
  const box = typeof blockId === 'string' ? find(blockId) : null
  if (box && typeof offset === 'number' && Number.isFinite(offset)) return clamp(box.top + clamp(offset) * box.height, max)
  return typeof ratio === 'number' && Number.isFinite(ratio) ? clamp(ratio) * max : 0
}
