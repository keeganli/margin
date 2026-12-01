import type { Settings, ShortcutAction } from '../../shared/settings'
import { mac } from './api'

/** Serialises a key event as e.g. `Mod+Shift+K`; `Mod` is ⌘ on macOS and Ctrl elsewhere. */
export function comboOf(event: KeyboardEvent): string | null {
  const key = event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key
  if (['Meta', 'Control', 'Alt', 'Shift'].includes(key)) return null
  const parts: string[] = []
  if (mac ? event.metaKey : event.ctrlKey) parts.push('Mod')
  if (mac && event.ctrlKey) parts.push('Ctrl')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey && key.length > 1) parts.push('Shift')
  else if (event.shiftKey && /^[A-Z0-9]$/.test(key)) parts.push('Shift')
  parts.push(key)
  return parts.join('+')
}

export function matchShortcut(event: KeyboardEvent, shortcuts: Settings['shortcuts']): ShortcutAction | null {
  const combo = comboOf(event)
  if (!combo) return null
  return (Object.entries(shortcuts) as [ShortcutAction, string][]).find(([, value]) => value === combo)?.[0] ?? null
}

export const displayCombo = (combo: string) => combo.split('+').map((part) => mac
  ? ({ Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Enter: '↩', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' } as Record<string, string>)[part] ?? part
  : part === 'Mod' ? 'Ctrl' : part).join(mac ? '' : '+')
