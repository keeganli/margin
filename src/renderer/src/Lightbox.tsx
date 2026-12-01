import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Maximize, Minus, Plus, X } from 'lucide-react'

export type Gallery = { images: { src: string; label?: string }[]; index: number; caption?: string; translation?: string }

/** Full-screen image viewer: wheel or buttons to zoom, drag to pan, ←/→ between sub-figures, Esc to close. */
export function Lightbox({ gallery, onClose }: { gallery: Gallery; onClose: () => void }) {
  const [index, setIndex] = useState(gallery.index)
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const image = gallery.images[index]
  const reset = useCallback(() => setView({ scale: 1, x: 0, y: 0 }), [])
  const zoom = useCallback((factor: number) => setView((v) => ({ ...v, scale: Math.min(8, Math.max(0.5, v.scale * factor)) })), [])
  const go = useCallback((delta: number) => { setIndex((i) => (i + delta + gallery.images.length) % gallery.images.length); reset() }, [gallery.images.length, reset])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
      else if (event.key === 'ArrowRight' && gallery.images.length > 1) go(1)
      else if (event.key === 'ArrowLeft' && gallery.images.length > 1) go(-1)
      else if (event.key === '+' || event.key === '=') zoom(1.25)
      else if (event.key === '-') zoom(0.8)
      else if (event.key === '0') reset()
      else return
      event.preventDefault(); event.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, go, zoom, reset, gallery.images.length])

  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="查看图片"
      onWheel={(e) => { zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12) }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="lb-stage" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
        <img src={image.src} alt={image.label ?? ''} draggable={false}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, cursor: view.scale > 1 ? 'grab' : 'zoom-in' }}
          onDoubleClick={() => view.scale === 1 ? zoom(2.5) : reset()}
          onClick={(e) => { if (view.scale === 1 && !drag.current) { e.stopPropagation(); zoom(2) } }}
          onMouseDown={(e) => { e.preventDefault(); drag.current = { x: e.clientX, y: e.clientY, ox: view.x, oy: view.y } }}
          onMouseMove={(e) => { const d = drag.current; if (d && e.buttons === 1 && view.scale > 1) setView((v) => ({ ...v, x: d.ox + e.clientX - d.x, y: d.oy + e.clientY - d.y })) }}
          onMouseUp={() => { setTimeout(() => { drag.current = null }) }} />
      </div>
      {(gallery.caption || gallery.translation || image.label) && (
        <div className="lb-caption">{image.label && <b>{image.label}</b>}{gallery.caption && <p>{gallery.caption}</p>}{gallery.translation && <p className="zh">{gallery.translation}</p>}</div>
      )}
      <div className="lb-tools" onMouseDown={(e) => e.stopPropagation()}>
        {gallery.images.length > 1 && <button title="上一张 (←)" onClick={() => go(-1)}><ChevronLeft size={16} /></button>}
        {gallery.images.length > 1 && <span>{index + 1} / {gallery.images.length}</span>}
        {gallery.images.length > 1 && <button title="下一张 (→)" onClick={() => go(1)}><ChevronRight size={16} /></button>}
        <button title="缩小 (−)" onClick={() => zoom(0.8)}><Minus size={16} /></button>
        <span>{Math.round(view.scale * 100)}%</span>
        <button title="放大 (+)" onClick={() => zoom(1.25)}><Plus size={16} /></button>
        <button title="适应窗口 (0)" onClick={reset}><Maximize size={15} /></button>
        <button title="关闭 (Esc)" onClick={onClose}><X size={16} /></button>
      </div>
    </div>
  )
}
