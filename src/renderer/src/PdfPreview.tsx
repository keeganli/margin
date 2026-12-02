import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport, type PDFDocumentProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.mjs?worker&url'
import { api, errorText } from './api'

GlobalWorkerOptions.workerSrc = workerUrl
const assets = new URL('./pdfjs/', document.baseURI).href
const chunkSize = 1024 * 1024

export default function PdfPreview({ articleId, initialPage, length, onClose }: { articleId: string; initialPage: number; length: number; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [page, setPage] = useState(initialPage)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    let closed = false
    let rangeError = false
    const range = new class extends PDFDataRangeTransport {
      constructor() { super(length, null, true) }
      override requestDataRange(begin: number, end: number) {
        void (async () => {
          const data = new Uint8Array(end - begin)
          for (let start = begin; !closed && start < end; start += chunkSize) {
            data.set(await api.originalPdfRange(articleId, start, Math.min(end, start + chunkSize)), start - begin)
          }
          if (!closed) this.onDataRange(begin, data)
        })().catch((cause) => {
          if (closed || rangeError) return
          rangeError = true
          setError(errorText(cause)); setLoading(false)
          void task.destroy().catch(() => {})
        })
      }
    }()
    const task = getDocument({
      range, disableStream: true, disableAutoFetch: true,
      cMapUrl: `${assets}cmaps/`, cMapPacked: true, standardFontDataUrl: `${assets}standard_fonts/`,
      wasmUrl: `${assets}wasm/`, iccUrl: `${assets}iccs/`, useWorkerFetch: false, enableXfa: false,
    })
    void task.promise.then((doc) => {
      if (closed || rangeError) return
      if (initialPage > doc.numPages) {
        setError(`标注的第 ${initialPage} 页超出了 PDF 的文件页数（共 ${doc.numPages} 页），未跳到其他页。`)
        setLoading(false)
      } else setPdf(doc)
    }).catch((cause) => {
      if (!closed && !rangeError) { setError(cause?.name === 'PasswordException' ? '原始 PDF 受密码保护，无法在应用内预览。' : '无法打开原始 PDF。文件可能已损坏。'); setLoading(false) }
    })
    return () => { closed = true; void task.destroy().catch(() => {}) }
  }, [articleId, initialPage, length])
  useEffect(() => {
    if (!pdf) return
    let closed = false
    let render: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined
    setError(''); setLoading(true)
    viewport.current?.scrollTo(0, 0)
    void pdf.getPage(page).then(async (current) => {
      const element = canvas.current
      if (closed || !element || !viewport.current) return
      const base = current.getViewport({ scale: 1 })
      const width = Math.max(1, viewport.current.clientWidth - 32)
      const scale = Math.min(width / base.width, 2)
      const display = current.getViewport({ scale })
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2, 4096 / Math.max(display.width, display.height))
      const target = current.getViewport({ scale: scale * pixelRatio })
      element.width = Math.max(1, Math.ceil(target.width)); element.height = Math.max(1, Math.ceil(target.height))
      element.style.width = `${display.width}px`; element.style.height = `${display.height}px`
      render = current.render({ canvas: element, viewport: target })
      await render.promise
      if (!closed) setLoading(false)
    }).catch(() => { if (!closed) { setError('无法呈现这一页原 PDF。'); setLoading(false) } })
    return () => { closed = true; render?.cancel() }
  }, [pdf, page])
  return <dialog ref={dialog} className="pdf-preview" aria-labelledby="pdf-title" onCancel={(event) => { event.preventDefault(); onClose() }}>
    <header>
      <strong id="pdf-title">原 PDF 第 {page} 页</strong><small>文件页序{pdf ? ` · 共 ${pdf.numPages} 页` : ''}</small>
      <button title="上一页" aria-label="上一页" disabled={!pdf || page <= 1} onClick={() => setPage((p) => p - 1)}><ChevronLeft size={16} /></button>
      <button title="下一页" aria-label="下一页" disabled={!pdf || page >= pdf.numPages} onClick={() => setPage((p) => p + 1)}><ChevronRight size={16} /></button>
      <button autoFocus title="关闭 PDF 预览" aria-label="关闭 PDF 预览" onClick={onClose}><X size={16} /></button>
    </header>
    <div ref={viewport} className="pdf-page">
      {error ? <p role="alert">{error}</p> : loading && <p role="status">正在读取原 PDF…</p>}
      <canvas ref={canvas} hidden={loading || Boolean(error)} role="img" aria-label={`PDF 文件第 ${page} 页`} />
    </div>
  </dialog>
}
