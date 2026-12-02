import { useLayoutEffect, useRef, type RefObject } from 'react'
import { captureAnchor, restoreOffset, type ReadingAnchor, type ReadingPosition } from '../../shared/reading-position'

export function useReadingPosition(scroller: RefObject<HTMLDivElement | null>, initial: ReadingPosition | undefined, save?: (anchor: ReadingAnchor) => void) {
  const held = useRef<ReadingPosition | undefined>(initial)
  const expected = useRef<number | null>(null)
  const laidOut = useRef(false)
  const correcting = useRef(true)
  const latest = useRef(save)
  const max = (root: HTMLElement) => Math.max(0, root.scrollHeight - root.clientHeight)
  const box = (root: HTMLElement, element: HTMLElement) => {
    const rect = element.getBoundingClientRect()
    return { id: element.dataset.block!, top: rect.top - root.getBoundingClientRect().top + root.scrollTop, height: rect.height }
  }
  const elementFor = (root: HTMLElement, id: string) => {
    const element = document.getElementById(id)
    return element && root.contains(element) ? element : null
  }
  const capture = () => {
    const root = scroller.current
    const children = root?.querySelector('article')?.children
    return root && children ? captureAnchor(root.scrollTop, max(root), children.length, (i) => box(root, children[i] as HTMLElement)) : undefined
  }
  const position = () => held.current && typeof held.current === 'object' ? held.current : capture()
  const release = () => { correcting.current = false; held.current = undefined; expected.current = null }
  const scrollPointer = (event: PointerEvent) => { if (event.target === scroller.current) release() }
  const restore = (anchor: ReadingPosition, jump = false) => {
    const root = scroller.current
    if (!root) return
    correcting.current = true
    held.current = anchor
    root.scrollTop = restoreOffset(anchor, max(root), (id) => {
      const element = elementFor(root, id)
      return element && box(root, element)
    })
    expected.current = root.scrollTop
    // Convert old pixel records at the first opportunity.
    if (typeof anchor === 'number' || (anchor?.blockId && !elementFor(root, anchor.blockId))) held.current = capture()
    else if (jump) held.current = { ...anchor, ratio: max(root) ? root.scrollTop / max(root) : 0 }
    const current = position()
    if (current) latest.current?.(current)
  }
  const scroll = () => {
    const root = scroller.current
    if (!root || (expected.current !== null && Math.abs(root.scrollTop - expected.current) < 1)) return
    release()
    const current = capture()
    held.current = current
    if (current) latest.current?.(current)
  }

  useLayoutEffect(() => { latest.current = save })
  const reflow = () => {
    const anchor = held.current ?? capture()
    if (anchor !== undefined) restore(anchor)
    laidOut.current = true
  }
  useLayoutEffect(() => {
    const root = scroller.current!
    const correct = () => { if (correcting.current && held.current !== undefined) restore(held.current) }
    if (!laidOut.current) reflow()
    const resize = new ResizeObserver(correct)
    resize.observe(root)
    resize.observe(root.querySelector('article')!)
    // Run after figure sizing and also when an image doesn't change total article height.
    let frame = 0
    const afterImage = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(correct) }
    const key = (event: KeyboardEvent) => {
      if (!event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.altKey &&
        !((event.target as Element)?.closest?.('input,textarea,select,[contenteditable],dialog,[role="dialog"]')) &&
        ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) release()
    }
    root.addEventListener('load', afterImage, true)
    root.addEventListener('wheel', release, { passive: true })
    root.addEventListener('touchmove', release, { passive: true })
    root.addEventListener('pointerdown', scrollPointer)
    window.addEventListener('keydown', key)
    return () => {
      resize.disconnect(); cancelAnimationFrame(frame)
      root.removeEventListener('load', afterImage, true); root.removeEventListener('wheel', release)
      root.removeEventListener('touchmove', release); root.removeEventListener('pointerdown', scrollPointer); window.removeEventListener('keydown', key)
    }
  }, []) // DOM lifetime matches the keyed reader
  return { capture: position, elementFor, restore, reflow, release, scroll }
}
