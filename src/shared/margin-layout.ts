/** Vertical space between comment cards in the margin. */
export const cardGap = 10

/**
 * Places margin cards at their anchors without overlap, the way Google Docs does: the active card sits
 * exactly at its anchor, cards after it are pushed down and cards before it are pushed up. Without an
 * active card, cards keep their order and only move down.
 */
export function placeCards(desired: number[], heights: number[], active: number, gap = cardGap): number[] {
  const top = [...desired]
  const forward = (from: number) => { for (let i = Math.max(1, from); i < top.length; i++) top[i] = Math.max(desired[i], top[i - 1] + heights[i - 1] + gap) }
  if (active < 0 || active >= top.length) { forward(1); return top }
  forward(active + 1)
  for (let i = active - 1; i >= 0; i--) top[i] = Math.min(desired[i], top[i + 1] - heights[i] - gap)
  if (top.length && top[0] < 0) { top[0] = 0; forward(1) }
  return top
}
