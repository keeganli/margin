import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { markColors, type Article, type ArticleContent, type ArticleNote, type ContentItem, type Mark, type MarkColor, type TranslationState } from '../shared/articles'
import { blockSource, buildBlocks, legacyBlocks, remapBlock, type Block } from '../shared/blocks'
import type { Reference } from '../shared/chat'
import { assetPattern, checkJob, download, publicUrl, submitUrl, uploadPdf, type Job, type ParseOptions } from './mineru'

type Entry = Article & { format: 'pdf' | 'html'; job?: Job; notes: ArticleNote[]; marks: Mark[] }
type Stored = { markdown: string; assets: Record<string, string>; contentList?: ContentItem[] }
export type Resolved = { label: string; text: string; truncated?: boolean }
const idPattern = /^[a-f0-9]{64}$/
const blockPattern = /^b-[a-z0-9]{1,8}(?:-\d{1,5})?$/
const summary = ({ job: _job, format: _format, notes: _notes, marks: _marks, ...article }: Entry): Article => article
const write = (file: string, data: string | Uint8Array) => {
  writeFileSync(`${file}.tmp`, data, { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}
const clip = (text: string, length: number) => text.length > length ? `${text.slice(0, length)}…` : text

export class Articles {
  private entries: Entry[]
  private readonly running = new Set<string>()
  private readonly cache = new Map<string, { stored: Stored; blocks: Block[] }>()
  private readonly index: string
  /** Called when an article becomes readable (first parse or re-parse). */
  onReady: (id: string) => void = () => {}
  constructor(private readonly root: string, private readonly token: () => string, private readonly options: () => ParseOptions) {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    this.index = join(root, 'index.json')
    this.entries = existsSync(this.index) ? JSON.parse(readFileSync(this.index, 'utf8')).entries : []
  }

  list(): Article[] { return this.entries.map(summary) }
  folder(id: string): string { this.get(id); return this.dir(id) }
  exists(id: string): boolean { return this.entries.some((entry) => entry.id === id) }
  setTranslation(id: string, translation: TranslationState | undefined): void { if (this.exists(id)) this.patch(id, { translation }) }
  title(id: string): string { return this.get(id).title }
  resume(): void {
    if (!this.token()) return
    for (const entry of this.entries) if ((entry.status !== 'failed' && entry.status !== 'ready') || entry.reparsing) this.start(entry.id)
  }
  stop(): void { this.running.clear() }
  retry(id: string): void { this.requireToken(); const entry = this.get(id); if (entry.status !== 'ready') this.start(id) }
  reparse(id: string): void {
    this.requireToken()
    const entry = this.ready(id)
    if (entry.reparsing) return
    if (entry.source === 'pdf' && !existsSync(join(this.dir(id), 'source.pdf'))) throw new Error('找不到原始 PDF，无法重新解析。')
    this.patch(id, { reparsing: true, job: undefined, detail: '重新解析：排队中' })
    this.start(id)
  }
  rename(id: string, title: string): void {
    if (typeof title !== 'string' || !title.trim() || title.length > 300) throw new Error('标题不能为空，且不超过 300 字。')
    this.get(id); this.patch(id, { title: title.trim() })
  }
  remove(id: string): void {
    this.get(id)
    this.running.delete(id); this.cache.delete(id)
    this.commit(this.entries.filter((entry) => entry.id !== id))
    rmSync(this.dir(id), { recursive: true, force: true })
  }

  importPdf(path: string): Article {
    this.requireToken()
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > 200 * 1024 * 1024) throw new Error('请选择不超过 200 MB 的 PDF。')
    const bytes = readFileSync(path)
    if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('所选文件不是 PDF。')
    const id = createHash('sha256').update(bytes).digest('hex')
    const existing = this.entries.find((entry) => entry.id === id)
    if (existing) return summary(existing)
    mkdirSync(this.dir(id), { recursive: true, mode: 0o700 })
    write(join(this.dir(id), 'source.pdf'), bytes)
    return this.add({ id, title: basename(path, extname(path)), source: 'pdf', format: 'pdf' })
  }

  importUrl(input: string, format: 'pdf' | 'html'): Article {
    this.requireToken()
    if (typeof input !== 'string' || input.length > 4096 || (format !== 'pdf' && format !== 'html')) throw new Error('无效的导入参数。')
    const url = publicUrl(input)
    const id = createHash('sha256').update(`url:${format}:${url.href}`).digest('hex')
    const existing = this.entries.find((entry) => entry.id === id)
    if (existing) return summary(existing)
    const leaf = url.pathname.split('/').filter(Boolean).pop()
    let name = leaf ?? url.hostname
    try { name = decodeURIComponent(name) } catch { /* keep the encoded form */ }
    return this.add({ id, title: name.replace(/\.(pdf|html?)$/i, '').slice(0, 200) || url.hostname, source: 'url', url: url.href, format })
  }

  read(id: string): ArticleContent {
    const entry = this.ready(id)
    const { stored } = this.load(id)
    const migrated = this.migrate(entry)
    return { ...stored, notes: migrated.notes, marks: migrated.marks }
  }
  blocks(id: string): Block[] { this.ready(id); return this.load(id).blocks }
  asset(id: string, file: string): string | null {
    return idPattern.test(id) && assetPattern.test(file) ? join(this.dir(id), 'images', file) : null
  }

  saveNote(id: string, block: string, body: string, noteId?: string): ArticleNote {
    const entry = this.ready(id)
    if (!blockPattern.test(block) || typeof body !== 'string' || !body.trim() || body.length > 20000) throw new Error('请输入有效内容（最多 20,000 字符）。')
    const previous = noteId && entry.notes.find((note) => note.id === noteId && note.block === block)
    if (noteId && !previous) throw new Error('找不到这条笔记。')
    const note = { id: previous ? previous.id : randomUUID(), block, body: body.trim(), ...(previous && previous.body === body.trim() ? { answer: previous.answer } : {}) }
    this.patch(id, { notes: previous ? entry.notes.map((row) => row.id === note.id ? note : row) : [...entry.notes, note] })
    return note
  }
  deleteNote(id: string, noteId: string): void {
    const entry = this.ready(id)
    if (!entry.notes.some((note) => note.id === noteId)) throw new Error('找不到这条笔记。')
    this.patch(id, { notes: entry.notes.filter((note) => note.id !== noteId) })
  }
  note(id: string, noteId: string): ArticleNote {
    const note = this.ready(id).notes.find((row) => row.id === noteId)
    if (!note) throw new Error('找不到这条笔记。')
    return note
  }
  answer(id: string, expected: ArticleNote, answer: string): ArticleNote {
    const entry = this.ready(id)
    const note = this.note(id, expected.id)
    if (note.body !== expected.body) throw new Error('问题已修改，请重新发送。')
    const result = { ...note, answer }
    this.patch(id, { notes: entry.notes.map((row) => row.id === note.id ? result : row) })
    return result
  }
  /**
   * Bold and underline toggle on the exact range. Highlight and text colour replace any overlapping
   * mark of the same kind; applying the same colour to the same range again removes it.
   */
  mark(id: string, mark: Omit<Mark, 'id'>): Mark[] {
    const entry = this.ready(id)
    const coloured = mark?.kind === 'highlight' || mark?.kind === 'color'
    if (!mark || !blockPattern.test(mark.block) || !Number.isSafeInteger(mark.start) || !Number.isSafeInteger(mark.end) ||
      mark.start < 0 || mark.end <= mark.start || mark.end > 2_000_000 || !['bold', 'underline', 'highlight', 'color'].includes(mark.kind) ||
      (coloured ? !markColors.includes(mark.color as MarkColor) : mark.color !== undefined) ||
      (mark.text !== undefined && (typeof mark.text !== 'string' || mark.text.length > 8000))) throw new Error('无效的选区。')
    const same = (row: Mark) => row.block === mark.block && row.kind === mark.kind && row.start === mark.start && row.end === mark.end && row.color === mark.color
    const clean: Mark = { id: randomUUID(), block: mark.block, start: mark.start, end: mark.end, kind: mark.kind, ...(coloured ? { color: mark.color } : {}), ...(mark.text ? { text: mark.text } : {}) }
    let marks: Mark[]
    if (entry.marks.some(same)) marks = entry.marks.filter((row) => !same(row))
    else if (coloured) marks = [...entry.marks.filter((row) => !(row.block === mark.block && row.kind === mark.kind && row.start < mark.end && row.end > mark.start)), clean]
    else marks = [...entry.marks, clean]
    if (marks.length > 5000) throw new Error('这篇文章的格式标记已达上限。')
    this.patch(id, { marks }); return marks
  }
  /** Removes every mark in `block` that overlaps [start, end). */
  unmark(id: string, block: string, start: number, end: number): Mark[] {
    const entry = this.ready(id)
    if (!blockPattern.test(block) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start) throw new Error('无效的选区。')
    const marks = entry.marks.filter((row) => !(row.block === block && row.start < end && row.end > start))
    this.patch(id, { marks }); return marks
  }

  /** Text for a chat reference. Long articles fall back to outline + abstract. */
  resolve(ref: Reference, fullTextLimit: number): Resolved {
    const entry = this.entries.find((row) => row.id === ref.articleId)
    if (!entry || entry.status !== 'ready') return { label: '已删除的文章', text: '[该文章已不存在或尚未解析完成]' }
    const blocks = this.load(entry.id).blocks
    const title = entry.title
    const locate = (blockId: string) => {
      const index = blocks.findIndex((b) => b.id === blockId)
      if (index < 0) return null
      const heading = blocks.slice(0, index + 1).reverse().find((b) => b.kind === 'heading' && (b.depth ?? 1) > 1)
      return { block: blocks[index], where: heading ? heading.text : title }
    }
    if (ref.kind === 'article') {
      const full = blocks.map(blockSource).join('\n\n')
      if (full.length <= fullTextLimit) return { label: title, text: full }
      const outline = blocks.filter((b) => b.kind === 'heading').map((b) => `${'  '.repeat(Math.max(0, (b.depth ?? 1) - 1))}- ${b.text}`).join('\n')
      const start = blocks.findIndex((b) => b.kind === 'heading' && /^(abstract|摘要)$/i.test(b.text))
      const abstract = (start >= 0 ? blocks.slice(start + 1).filter((b, i, rest) => rest.slice(0, i + 1).every((x) => x.kind !== 'heading')) : blocks.filter((b) => b.kind === 'text').slice(0, 3))
        .map(blockSource).join('\n\n')
      return { label: title, truncated: true, text: `[全文约 ${full.length} 字符，超过发送上限，仅提供目录和摘要。需要细节时请引用具体段落。]\n\n## 目录\n${outline}\n\n## 摘要\n${abstract}` }
    }
    if (ref.kind === 'note') {
      const note = entry.notes.find((row) => row.id === ref.noteId)
      if (!note) return { label: '已删除的笔记', text: '[该笔记已不存在]' }
      const found = locate(note.block)
      return { label: `笔记：${clip(note.body, 24)}`, text: `用户笔记：${note.body}${note.answer ? `\n助手此前的讲解：${note.answer}` : ''}${found ? `\n\n笔记所在段落（${found.where}）：\n${blockSource(found.block)}` : ''}` }
    }
    const found = locate(ref.blockId)
    if (!found) return { label: '已失效的段落', text: '[该段落在重新解析后已不存在]' }
    if (ref.kind === 'quote') {
      return { label: `“${clip(ref.text.replace(/\s+/g, ' '), 28)}”`, text: `摘录（${title} · ${found.where}）：\n${ref.text}` }
    }
    return { label: `${clip(title, 18)} · ${clip(found.block.kind === 'heading' ? found.block.text : found.where, 24)}`,
      text: `${title} · ${found.where}\n\n${blockSource(found.block)}` }
  }

  /** Markdown with the article text, the user's notes, answers and highlighted excerpts. */
  exportDocument(id: string, assetDir: string): { markdown: string; images: string[] } {
    const entry = this.migrate(this.ready(id))
    const { blocks, stored } = this.load(id)
    const images = new Set<string>()
    const image = (src: string, alt = '') => {
      const file = Object.hasOwn(stored.assets, src) ? stored.assets[src] : stored.assets[src.replace(/^\.\//, '')]
      if (!file) return ''
      images.add(file)
      return `![${alt.replace(/[[\]]/g, '')}](${encodeURIComponent(assetDir)}/${file})`
    }
    const out: string[] = []
    for (const block of blocks) {
      if (block.kind === 'figure') {
        out.push([...(block.panels ?? []).map((panel) => image(panel.src, panel.label)), block.caption ? `*${block.caption}*` : '', block.footnote ?? ''].filter(Boolean).join('\n\n'))
      } else if (block.kind === 'table') out.push([block.caption ? `**${block.caption}**` : '', block.md, block.footnote ?? ''].filter(Boolean).join('\n\n'))
      else if (block.kind === 'callout') out.push(`> **${block.md}**`)
      else out.push(block.md.replace(/(!\[[^\]]*\]\()<?([^\s)>]+)>?\)/g, (match, _head: string, src: string) => image(src) || match))
      const quote = (text: string) => text.split('\n').map((line) => `> ${line}`).join('\n')
      for (const mark of entry.marks) if (mark.block === block.id && mark.text) out.push(quote(`**${({ bold: '加粗', underline: '划线', highlight: '高亮', color: '标色' } as const)[mark.kind]}**：${mark.text}`))
      for (const note of entry.notes.filter((row) => row.block === block.id)) {
        out.push(quote(`**笔记**：${note.body}${note.answer ? `\n\n**Agent**：${note.answer}` : ''}`))
      }
    }
    return { markdown: `${out.join('\n\n')}\n`, images: [...images] }
  }

  /** Every note across the library, grouped by article. */
  exportNotes(): string {
    const parts: string[] = ['# Margin 笔记汇总', '']
    for (const entry of this.entries) {
      if (entry.status !== 'ready' || !entry.notes.length) continue
      const migrated = this.migrate(entry)
      const blocks = this.load(entry.id).blocks
      parts.push(`## ${entry.title}`, '')
      for (const note of migrated.notes) {
        const block = blocks.find((b) => b.id === note.block)
        if (block) parts.push(`> ${clip(block.text, 300)}`, '')
        parts.push(note.body, '')
        if (note.answer) parts.push(`**Agent**：${note.answer}`, '')
      }
    }
    return parts.join('\n')
  }

  private load(id: string): { stored: Stored; blocks: Block[] } {
    const cached = this.cache.get(id)
    if (cached) return cached
    const stored = JSON.parse(readFileSync(join(this.dir(id), 'content.json'), 'utf8')) as Stored
    const value = { stored, blocks: buildBlocks(stored) }
    this.cache.set(id, value)
    return value
  }

  /** Moves notes and marks anchored to old `block-N` ids onto the current layout blocks. */
  private migrate(entry: Entry): Entry {
    const legacy = /^block-\d+$/
    if (!entry.notes.some((n) => legacy.test(n.block)) && !entry.marks.some((m) => legacy.test(m.block))) return entry
    const { stored, blocks } = this.load(entry.id)
    const old = new Map(legacyBlocks(stored.markdown).map((b) => [b.id, b.text]))
    const fallback = blocks.find((b) => b.kind !== 'heading')?.id ?? blocks[0].id
    const notes = entry.notes.map((note) => legacy.test(note.block) ? { ...note, block: remapBlock(old.get(note.block), blocks)?.id ?? fallback } : note)
    // Character offsets only survive if the block text still starts the same way.
    const marks = entry.marks.flatMap((mark) => {
      if (!legacy.test(mark.block)) return [mark]
      const block = remapBlock(old.get(mark.block), blocks)
      return block && block.text.startsWith(old.get(mark.block) ?? '\0') ? [{ ...mark, block: block.id }] : []
    })
    this.patch(entry.id, { notes, marks })
    return this.get(entry.id)
  }

  private requireToken() { const token = this.token(); if (!token) throw new Error('请先在设置 → 解析中填写 MinerU API Key。'); return token }
  private dir(id: string) { return join(this.root, id) }
  private get(id: string): Entry {
    const row = typeof id === 'string' && idPattern.test(id) && this.entries.find((entry) => entry.id === id)
    if (!row) throw new Error('文章不存在。')
    return row
  }
  private ready(id: string): Entry { const row = this.get(id); if (row.status !== 'ready') throw new Error('文章尚未解析完成。'); return row }
  private commit(entries: Entry[]): void { write(this.index, JSON.stringify({ version: 2, entries })); this.entries = entries }
  private patch(id: string, patch: Partial<Entry>): void { this.commit(this.entries.map((entry) => entry.id === id ? { ...entry, ...patch } : entry)) }
  private add(input: Pick<Entry, 'id' | 'title' | 'source' | 'format' | 'url'>): Article {
    const entry: Entry = { ...input, status: 'queued', created: Date.now(), notes: [], marks: [] }
    this.commit([entry, ...this.entries]); this.start(entry.id); return summary(entry)
  }
  /** Status updates; during a re-parse the article stays readable and only `detail` changes. */
  private progress(id: string, status: Article['status'], detail?: string): void {
    const entry = this.get(id)
    if (entry.reparsing) { const text = `重新解析：${detail ?? ({ queued: '排队中', uploading: '上传中', parsing: '解析中', downloading: '下载结果' } as Record<string, string>)[status] ?? ''}`; if (entry.detail !== text) this.patch(id, { detail: text }) }
    else if (entry.status !== status || entry.detail !== detail) this.patch(id, { status, detail })
  }
  private start(id: string): void {
    if (this.running.has(id)) return
    this.running.add(id)
    void this.run(id).catch((error: unknown) => {
      if (!this.running.has(id) || !this.entries.some((entry) => entry.id === id)) return
      const message = error instanceof Error ? (error.message === 'fetch failed' || /net::/.test(error.message) ? '无法连接 MinerU，请检查网络或代理后重试。' : error.message.slice(0, 350)) : '解析失败。'
      if (this.get(id).reparsing) this.patch(id, { reparsing: false, job: undefined, detail: `重新解析失败：${message}` })
      else this.patch(id, { status: 'failed', detail: message })
    }).finally(() => this.running.delete(id)).catch(() => {})
  }
  private async run(id: string): Promise<void> {
    const token = this.requireToken()
    const entry = this.get(id)
    let job = entry.job
    if (!job) {
      this.progress(id, 'queued')
      job = entry.url ? await submitUrl(token, entry.url, entry.format, this.options())
        : await uploadPdf(token, readFileSync(join(this.dir(id), 'source.pdf')), this.options(), () => this.progress(id, 'uploading'))
    }
    this.patch(id, { job }); this.progress(id, 'parsing')
    for (let i = 0; i < 400 && this.running.has(id); i++) {
      const result = await checkJob(token, job)
      if (result?.state === 'failed') {
        this.patch(id, { job: undefined }); throw new Error(result.err_msg?.slice(0, 300) || 'MinerU 无法解析这篇文章。')
      }
      if (result?.state === 'done') {
        if (!result.full_zip_url) throw new Error('MinerU 未返回解析文件。')
        this.progress(id, 'downloading')
        const { markdown, assets, images, contentList } = await download(result.full_zip_url)
        if (!this.entries.some((row) => row.id === id)) return
        const dir = this.dir(id)
        // Layout before the re-parse, used to re-anchor notes afterwards.
        const before = this.get(id).reparsing && existsSync(join(dir, 'content.json')) ? this.load(id).blocks : null
        mkdirSync(join(dir, 'images'), { recursive: true, mode: 0o700 })
        for (const image of images) write(join(dir, 'images', image.file), image.bytes)
        const stored: Stored = { markdown, assets, ...(contentList ? { contentList } : {}) }
        write(join(dir, 'content.json'), JSON.stringify(stored))
        this.cache.delete(id)
        const current = this.get(id)
        const patch: Partial<Entry> = { status: 'ready', job: undefined, detail: undefined, reparsing: false }
        if (!current.reparsing) {
          const heading = /^#\s+(.{1,200})$/m.exec(markdown)?.[1]?.trim()
          patch.title = heading || current.title
        }
        if (before) {
          // Re-anchor notes and marks onto the new layout by matching block text.
          const blocks = this.load(id).blocks
          const text = new Map(before.map((b) => [b.id, b.text]))
          const fallback = blocks.find((b) => b.kind !== 'heading')?.id ?? blocks[0].id
          patch.notes = current.notes.map((note) => ({ ...note, block: blocks.some((b) => b.id === note.block) ? note.block : remapBlock(text.get(note.block), blocks)?.id ?? fallback }))
          patch.marks = current.marks.filter((mark) => blocks.some((b) => b.id === mark.block && b.text === text.get(mark.block)))
        }
        this.patch(id, patch)
        this.onReady(id)
        return
      }
      if (result?.extract_progress) {
        const { extracted_pages, total_pages } = result.extract_progress
        this.progress(id, 'parsing', `${extracted_pages} / ${total_pages} 页`)
      }
      await delay(3000, undefined, { ref: false })
    }
    if (this.running.has(id)) throw new Error('等待解析超时。可点击重试继续查询同一任务。')
  }
}
