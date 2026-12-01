import { useEffect, useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'

export type Command = { id: string; title: string; group: string; hint?: string; run: () => void }

export function Palette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return commands.filter((c) => words.every((w) => `${c.title} ${c.group}`.toLowerCase().includes(w))).slice(0, 60)
  }, [commands, query])
  useEffect(() => { setActive(0) }, [query])
  useEffect(() => { list.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }) }, [active])
  const run = (command?: Command) => { if (!command) return; onClose(); command.run() }
  return (
    <dialog ref={dialog} className="palette" onClose={onClose} onClick={(e) => { if (e.target === dialog.current) onClose() }}>
      <label className="palette-input"><Search size={15} />
        <input autoFocus value={query} placeholder="搜索命令、文章或对话" onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(shown.length - 1, i + 1)) }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)) }
          if (e.key === 'Enter') { e.preventDefault(); run(shown[active]) }
        }} />
      </label>
      <div className="palette-list" ref={list}>
        {shown.map((command, i) => (
          <button key={command.id} className={i === active ? 'on' : ''} onMouseEnter={() => setActive(i)} onClick={() => run(command)}>
            <span>{command.title}</span><small>{command.hint ?? command.group}</small>
          </button>
        ))}
        {!shown.length && <p className="empty">没有匹配的命令</p>}
      </div>
    </dialog>
  )
}
