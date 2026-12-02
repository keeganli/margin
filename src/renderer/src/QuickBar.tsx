import { useEffect, useRef, useState } from 'react'
import { BookOpen, Moon, Sun, Type } from 'lucide-react'
import { pageWidths, type Settings, type Theme } from '../../shared/settings'

const sizes = { small: 14, medium: 16, large: 19 } as const
type Props = { settings: Settings; dark: boolean; onChange: (settings: Settings) => void; surface?: 'article' | 'chat' }

/** Shared appearance shortcuts for article reading and full-page chat. */
export function QuickBar({ settings, dark, onChange, surface = 'article' }: Props) {
  const [open, setOpen] = useState(false)
  const label = surface === 'chat' ? '聊天外观' : '阅读设置'
  const root = useRef<HTMLDivElement>(null)
  const a = settings.appearance
  const set = (patch: Partial<Settings['appearance']>) => onChange({ ...settings, appearance: { ...a, ...patch } })
  // Night mode switches to dark and back to the theme used before.
  const lastDay = useRef<Theme>(a.theme === 'dark' ? 'light' : a.theme)
  if (a.theme !== 'dark' && !(a.theme === 'system' && dark)) lastDay.current = a.theme
  const toggleNight = () => set({ theme: dark ? (lastDay.current === 'system' ? 'light' : lastDay.current) : 'dark' })
  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('mousedown', close); window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', onKey) }
  }, [open])
  const choice = <T extends string>(options: [T, string, boolean][], pick: (value: T) => void) => (
    <div className="segmented">{options.map(([value, label, on]) => <button key={value} className={on ? 'on' : ''} onClick={() => pick(value)}>{label}</button>)}</div>
  )
  return (
    <div className="quickbar" ref={root}>
      <button title={dark ? '日间模式' : '夜间模式'} className={dark ? 'on' : ''} onClick={toggleNight}>{dark ? <Sun size={16} /> : <Moon size={16} />}</button>
      <button title={`${label}：字体、字号、列宽、主题`} aria-label={label} aria-expanded={open} className={open ? 'on' : ''} onClick={() => setOpen(!open)}><Type size={16} /></button>
      {open && (
        <div className="quick-panel" role="dialog" aria-label={label}>
          <div className="quick-row"><span>主题</span>{choice<'day' | 'sepia' | 'night'>([
            ['day', '日间', !dark && a.theme !== 'sepia'], ['sepia', '护眼', a.theme === 'sepia'], ['night', '夜间', dark]],
            (value) => set({ theme: value === 'night' ? 'dark' : value === 'sepia' ? 'sepia' : 'light' }))}</div>
          <div className="quick-row"><span>{surface === 'chat' ? '列宽' : '页宽'}</span>{choice<keyof typeof pageWidths>([
            ['narrow', '窄', a.pageWidth === pageWidths.narrow], ['medium', '中', a.pageWidth === pageWidths.medium], ['wide', '宽', a.pageWidth === pageWidths.wide]],
            (value) => set({ pageWidth: pageWidths[value] }))}</div>
          <div className="quick-row"><span>字号</span>{choice<keyof typeof sizes>([
            ['small', '小', a.fontSize === sizes.small], ['medium', '中', a.fontSize === sizes.medium], ['large', '大', a.fontSize === sizes.large]],
            (value) => set({ fontSize: sizes[value] }))}</div>
          <div className="quick-row"><span>字体</span>{choice<'sans' | 'serif'>([
            ['sans', '无衬线', a.bodyFont !== 'serif'], ['serif', '衬线', a.bodyFont === 'serif']], (bodyFont) => set({ bodyFont }))}</div>
          <p className="hint"><BookOpen size={12} /> 更多选项在设置 → 外观</p>
        </div>
      )}
    </div>
  )
}
