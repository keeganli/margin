import type { Settings } from '../../shared/settings'

const bodyFonts = {
  sans: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Helvetica Neue", sans-serif',
  serif: '"Iowan Old Style", "Source Han Serif SC", "Songti SC", Georgia, "Times New Roman", serif',
}
const quote = (font: string) => `"${font.replace(/["\\]/g, '')}"`

/** Resolves `system` to light/dark and writes appearance settings as CSS custom properties. */
export function applyAppearance(settings: Settings, prefersDark: boolean): void {
  const { appearance: a, reading: r } = settings
  const root = document.documentElement
  root.dataset.theme = a.theme === 'system' ? (prefersDark ? 'dark' : 'light') : a.theme
  root.dataset.motion = a.reduceMotion ? 'reduce' : 'normal'
  const set = (name: string, value: string) => root.style.setProperty(name, value)
  set('--accent', a.accent)
  set('--font-ui', `${a.uiFont === 'system-ui' ? '' : `${quote(a.uiFont)}, `}-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif`)
  set('--font-body', a.bodyFont === 'custom' && a.customBodyFont ? `${quote(a.customBodyFont)}, ${bodyFonts.sans}` : bodyFonts[a.bodyFont === 'serif' ? 'serif' : 'sans'])
  set('--fs', `${a.fontSize}px`)
  set('--lh', String(a.lineHeight))
  set('--para', `${a.paragraphSpacing}em`)
  set('--page', `${a.pageWidth}px`)
  set('--img', `${r.imageMaxWidth}%`)
}
