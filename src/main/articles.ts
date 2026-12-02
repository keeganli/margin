import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { markColors, type Article, type ArticleContent, type ArticleNote, type ContentItem, type Mark, type MarkColor, type OriginalSource, type TranslationState } from '../shared/articles'
import { blockSource, buildBlocks, legacyBlocks, remapBlock, type Block } from '../shared/blocks'
import { validReference, type Reference, type Source } from '../shared/chat'
import { certifyRemap, evidenceAt, markdownText, noteMarkdown, quoteMarkdown, sectionAt } from './note-evidence'
import { assetPattern, checkJob, download, publicUrl, submitUrl, uploadPdf, type Job, type ParseOptions } from './mineru'

type Entry = Article & { format: 'pdf' | 'html'; job?: Job; reparsed?: boolean; contentRevision?: string; notes: ArticleNote[]; marks: Mark[] }
type Stored = { markdown: string; assets: Record<string, string>; contentList?: ContentItem[] }
export type Resolved = { label: string; text: string; truncated?: boolean; location?: string; reparsed?: boolean }
const idPattern = /^[a-f0-9]{64}$/
const blockPattern = /^b-[a-z0-9]{1,8}(?:-\d{1,5})?$/
const summary = ({ job: _job, reparsed: _reparsed, contentRevision: _revision, notes: _notes, marks: _marks, ...article }: Entry): Article => article
const invalidSource = () => new Error('来源段落已失效或无法确认，未跳转到其他段落。')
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
  private readonly root: string
  private readonly token: () => string
  private readonly options: () => ParseOptions
  /** Called when an article becomes readable (first parse or re-parse). */
  onReady: (id: string) => void = () => {}
  constructor(root: string, token: () => string, options: () => ParseOptions) {
    this.root = root; this.token = token; this.options = options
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
  notes(id: string): ArticleNote[] { return this.migrate(this.ready(id)).notes }
  asset(id: string, file: string): string | null {
    return idPattern.test(id) && assetPattern.test(file) ? join(this.dir(id), 'images', file) : null
  }

  originalSource(id: string): OriginalSource {
    const entry = this.ready(id)
    if (entry.source === 'url') return entry.url ? { kind: 'url' } : { kind: 'missing' }
    const stat = statSync(join(this.dir(id), 'source.pdf'), { throwIfNoEntry: false })
    return stat?.isFile() && stat.size > 0 && stat.size <= 200 * 1024 * 1024 ? { kind: 'local', length: stat.size } : { kind: 'missing' }
  }
  originalUrl(id: string): string {
    const entry = this.ready(id)
    if (entry.source !== 'url' || !entry.url) throw new Error('没有原始来源链接。')
    return publicUrl(entry.url).href
  }
  async originalPdfRange(id: string, begin: number, end: number): Promise<Uint8Array> {
    const source = this.originalSource(id)
    if (source.kind !== 'local') throw new Error('找不到原始 PDF 的本地副本。')
    if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || end <= begin || end > source.length || end - begin > 1024 * 1024) throw new Error('无效的 PDF 读取范围。')
    const file = await open(join(this.dir(id), 'source.pdf'), 'r').catch(() => { throw new Error('无法读取原始 PDF 的本地副本，文件可能已移动或丢失。') })
    try {
      const buffer = new Uint8Array(end - begin)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, begin + offset)
        if (!bytesRead) throw new Error('原始 PDF 已更改或不完整。')
        offset += bytesRead
      }
      return buffer
    } finally { await file.close() }
  }

  sourceBlock(source: Source): string | undefined {
    if (!source || !validReference(source.ref)) throw invalidSource()
    const ref = source.ref
    if (!this.entries.some((entry) => entry.id === ref.articleId && entry.status === 'ready')) throw new Error('这篇文章已不存在或尚未解析完成。')
    const entry = this.migrate(this.ready(ref.articleId))
    if (ref.kind === 'article') return undefined
    const blocks = this.load(entry.id).blocks
    const index = this.referenceIndex(entry, blocks, ref)
    if (index < 0 || (source.location ? source.location !== this.location(blocks, index) : entry.reparsed)) throw invalidSource()
    return blocks[index].id
  }

  saveAgentAnswer(source: Source, answer: string): ArticleNote {
    if (typeof answer !== 'string' || !answer.trim() || answer.length > 20000) throw new Error('回答不能为空，且不超过 20,000 字符。')
    const block = this.sourceBlock(source)
    if (!block) throw invalidSource()
    const entry = this.ready(source.ref.articleId)
    const blocks = this.load(entry.id).blocks
    const normalized = answer.trim()
    const saveKey = createHash('sha256').update(JSON.stringify([source.ref, source.location ?? null, normalized])).digest('hex')
    const existing = entry.notes.find((note) => note.saveKey === saveKey)
    if (existing) return existing
    const note: ArticleNote = { id: randomUUID(), block, body: '', answer: normalized, saveKey, evidence: { ...evidenceAt(entry, blocks, blocks.findIndex((b) => b.id === block)), recorded: true } }
    this.patch(entry.id, { notes: [...entry.notes, note] })
    return note
  }

  saveNote(id: string, block: string, body: string, noteId?: string): ArticleNote {
    const entry = this.migrate(this.ready(id))
    const blocks = this.load(id).blocks
    const index = blocks.findIndex((b) => b.id === block)
    if (index < 0 || typeof body !== 'string' || !body.trim() || body.length > 20000) throw new Error('请输入有效内容（最多 20,000 字符），并选择仍可定位的段落。')
    const previous = noteId && entry.notes.find((note) => note.id === noteId && note.block === block)
    if (noteId && !previous) throw new Error('找不到这条笔记。')
    const note: ArticleNote = previous
      ? { ...previous, body: body.trim(), answer: previous.body === body.trim() || !previous.body ? previous.answer : undefined }
      : { id: randomUUID(), block, body: body.trim(), evidence: { ...evidenceAt(entry, blocks, index), recorded: true } }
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

  readingDocument(id: string) {
    const entry = this.ready(id)
    const { blocks, stored } = this.load(id)
    const pages = new Set(blocks.flatMap((block) => block.page === undefined ? [] : [block.page]))
    const lastPage = [...pages].reduce((max, page) => Math.max(max, page), -1)
    const missingPages: number[] = []
    for (let i = 0; i < lastPage && missingPages.length < 100; i++) if (!pages.has(i)) missingPages.push(i + 1)
    const missingAssets = blocks.filter((block) => block.kind === 'figure' && (!block.panels?.length || block.panels.some((panel) => !Object.hasOwn(stored.assets, panel.src)))).length
    return { blocks, revision: entry.contentRevision ?? createHash('sha256').update(stored.markdown).digest('hex'), missingPages, missingAssets, pagesKnown: pages.size > 0 }
  }

  /** Text for a chat reference. Long articles fall back to outline + abstract. */
  resolve(ref: Reference, fullTextLimit: number): Resolved {
    const row = this.entries.find((entry) => entry.id === ref.articleId)
    if (!row || row.status !== 'ready') return { label: '已删除的文章', text: '[该文章已不存在或尚未解析完成]' }
    const entry = this.migrate(row)
    const blocks = this.load(entry.id).blocks
    const title = entry.title
    const reparsed = entry.reparsed || Boolean(entry.contentRevision)
    if (ref.kind === 'article') {
      const full = blocks.map(blockSource).join('\n\n')
      const location = createHash('sha256').update(full).digest('hex')
      if (full.length <= fullTextLimit) return { label: title, text: full, location, reparsed }
      const outline = blocks.filter((b) => b.kind === 'heading').map((b) => `${'  '.repeat(Math.max(0, (b.depth ?? 1) - 1))}- ${b.text}`).join('\n')
      const start = blocks.findIndex((b) => b.kind === 'heading' && /^(abstract|摘要)$/i.test(b.text))
      const abstract = (start >= 0 ? blocks.slice(start + 1).filter((b, i, rest) => rest.slice(0, i + 1).every((x) => x.kind !== 'heading')) : blocks.filter((b) => b.kind === 'text').slice(0, 3))
        .map(blockSource).join('\n\n')
      return { label: title, truncated: true, location, reparsed, text: `[全文约 ${full.length} 字符，超过发送上限，仅提供目录和摘要。需要细节时请引用具体段落。]\n\n## 目录\n${outline}\n\n## 摘要\n${abstract}` }
    }
    const index = this.referenceIndex(entry, blocks, ref)
    const block = blocks[index], where = block ? sectionAt(blocks, index) ?? title : ''
    const location = block ? this.location(blocks, index) : undefined
    if (ref.kind === 'note') {
      const note = entry.notes.find((row) => row.id === ref.noteId)
      if (!note) return { label: '已删除的笔记', reparsed, text: '[该笔记已不存在]' }
      return { label: `笔记：${clip(note.body || 'AI 回答', 24)}`, location, reparsed, text: `${note.body ? `用户笔记：${note.body}` : ''}${note.answer ? `\n助手此前的讲解：${note.answer}` : ''}${block ? `\n\n笔记所在段落（${where}）：\n${blockSource(block)}` : '\n[笔记的原文位置无法确认]'}` }
    }
    if (!block) return { label: '已失效的段落', reparsed, text: '[该段落在重新解析后已不存在]' }
    if (ref.kind === 'quote') return { label: `“${clip(ref.text.replace(/\s+/g, ' '), 28)}”`, location, reparsed, text: `摘录（${title} · ${where}）：\n${ref.text}` }
    return { label: `${clip(title, 18)} · ${clip(block.kind === 'heading' ? block.text : where, 24)}`, location, reparsed, text: `${title} · ${where}\n\n${blockSource(block)}` }
  }

  /** A clickable source for one block, used for agent citations and tool results. */
  anchorSource(articleId: string, blockId: string, id: string): Source | undefined {
    if (!idPattern.test(articleId) || !blockPattern.test(blockId) || !this.entries.some((entry) => entry.id === articleId && entry.status === 'ready')) return undefined
    const block = this.load(articleId).blocks.find((row) => row.id === blockId)
    if (!block) return undefined
    const ref = { kind: 'block' as const, articleId, blockId }
    const resolved = this.resolve(ref, 0)
    return { id, ref, label: resolved.label, ...(resolved.location ? { location: resolved.location } : {}), ...(block.page !== undefined ? { page: block.page + 1 } : {}) }
  }

  private referenceIndex(entry: Entry, blocks: Block[], ref: Exclude<Reference, { kind: 'article' }>): number {
    const note = ref.kind === 'note' ? entry.notes.find((row) => row.id === ref.noteId) : undefined
    const id = ref.kind !== 'note' ? ref.blockId : note?.uncertain ? undefined : note?.block
    return blocks.findIndex((block) => block.id === id)
  }
  private location(blocks: Block[], index: number): string {
    const block = blocks[index]
    return createHash('sha256').update(JSON.stringify([block.id, block.kind, blockSource(block), block.page, sectionAt(blocks, index)])).digest('hex')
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
    const out: string[] = [`**题名**：${markdownText(entry.title)}`]
    if (entry.url) out.push(`**来源链接**：<${entry.url.replace(/[<>]/g, encodeURIComponent)}>`)
    for (const [index, block] of blocks.entries()) {
      if (block.kind === 'figure') {
        out.push([...(block.panels ?? []).map((panel) => image(panel.src, panel.label)), block.caption ? `*${block.caption}*` : '', block.footnote ?? ''].filter(Boolean).join('\n\n'))
      } else if (block.kind === 'table') out.push([block.caption ? `**${block.caption}**` : '', block.md, block.footnote ?? ''].filter(Boolean).join('\n\n'))
      else if (block.kind === 'heading') out.push(`${'#'.repeat(block.depth ?? 1)} ${markdownText(block.text)}`)
      else if (block.kind === 'callout') out.push(`> **${block.md}**`)
      else out.push(block.md.replace(/(!\[[^\]]*\]\()<?([^\s)>]+)>?\)/g, (match, _head: string, src: string) => image(src) || match))
      for (const mark of entry.marks) if (mark.block === block.id && mark.text) out.push(quoteMarkdown(`**${({ bold: '加粗', underline: '划线', highlight: '高亮', color: '标色' } as const)[mark.kind]}**：${mark.text}`))
      for (const note of entry.notes.filter((row) => row.block === block.id && !row.uncertain)) {
        out.push(quoteMarkdown(noteMarkdown(entry, note, evidenceAt(entry, blocks, index))))
      }
    }
    const unplaced = entry.notes.filter((note) => note.uncertain || !blocks.some((b) => b.id === note.block))
    if (unplaced.length) out.push('## 未能确认原文位置的笔记', ...unplaced.map((note) => quoteMarkdown(noteMarkdown(entry, { ...note, uncertain: true }))))
    return { markdown: `${out.join('\n\n')}\n`, images: [...images] }
  }

  /** Every note across the library, grouped by article. */
  exportNotes(): string {
    const parts: string[] = ['# Margin 笔记汇总', '']
    for (const entry of this.entries) {
      if (entry.status !== 'ready' || !entry.notes.length) continue
      const migrated = this.migrate(entry)
      const blocks = this.load(entry.id).blocks
      parts.push(`## ${markdownText(entry.title)}`, '')
      for (const note of migrated.notes) {
        const index = blocks.findIndex((b) => b.id === note.block)
        parts.push('---', '', noteMarkdown(entry, { ...note, uncertain: note.uncertain || index < 0 }, index >= 0 ? evidenceAt(entry, blocks, index) : undefined), '')
      }
    }
    return parts.join('\n')
  }

  private load(id: string): { stored: Stored; blocks: Block[] } {
    const cached = this.cache.get(id)
    if (cached) return cached
    const stored = JSON.parse(readFileSync(this.contentFile(this.get(id)), 'utf8')) as Stored
    const value = { stored, blocks: buildBlocks(stored) }
    this.cache.set(id, value)
    return value
  }

  private contentFile(entry: Entry): string {
    const revision = entry.contentRevision
    return join(this.dir(entry.id), revision && /^[a-f0-9-]{36}$/.test(revision) ? `content-${revision}.json` : 'content.json')
  }

  /** Moves notes and marks anchored to old `block-N` ids onto the current layout blocks. */
  private migrate(entry: Entry): Entry {
    const legacy = /^block-\d+$/
    if (!entry.notes.some((n) => legacy.test(n.block)) && !entry.marks.some((m) => legacy.test(m.block))) return entry
    const { stored, blocks } = this.load(entry.id)
    const old = new Map(legacyBlocks(stored.markdown).map((b) => [b.id, b.text]))
    const notes = entry.notes.map((note) => {
      if (!legacy.test(note.block)) return note
      const text = old.get(note.block)
      const exact = text && blocks.filter((block) => block.text === text)
      const match = exact && exact.length === 1 ? exact[0] : undefined
      const evidence = match ? evidenceAt(entry, blocks, blocks.indexOf(match)) : text ? { excerpt: text.slice(0, 3000) } : undefined
      return { ...note, block: match?.id ?? '', uncertain: !match, evidence: note.evidence ?? evidence }
    })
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
      const message = error instanceof Error ? (error.message === 'fetch failed' || /net::/.test(error.message) ? '无法直连 MinerU，请检查网络后重试。' : error.message.slice(0, 350)) : '解析失败。'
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
        const previous = this.get(id)
        const before = previous.reparsing && existsSync(this.contentFile(previous)) ? this.load(id).blocks : null
        const current = before ? this.migrate(previous) : previous
        mkdirSync(join(dir, 'images'), { recursive: true, mode: 0o700 })
        for (const image of images) write(join(dir, 'images', image.file), image.bytes)
        const stored: Stored = { markdown, assets, ...(contentList ? { contentList } : {}) }
        const blocks = buildBlocks(stored)
        const contentRevision = current.reparsing ? randomUUID() : undefined
        const patch: Partial<Entry> = { status: 'ready', job: undefined, detail: undefined, reparsing: false, contentRevision, reparsed: current.reparsing || current.reparsed }
        if (!current.reparsing) {
          const heading = /^#\s+(.{1,200})$/m.exec(markdown)?.[1]?.trim()
          patch.title = heading || current.title
        }
        if (current.reparsing) {
          const baseline = before ?? []
          patch.notes = current.notes.map((note) => {
            if (note.uncertain) return note
            const index = baseline.findIndex((block) => block.id === note.block)
            const match = certifyRemap(baseline[index], baseline, blocks)
            return { ...note, block: match?.id ?? '', uncertain: !match, evidence: note.evidence ?? (index >= 0 ? evidenceAt(current, baseline, index) : undefined) }
          })
          const text = new Map(baseline.map((b) => [b.id, b.text]))
          patch.marks = current.marks.filter((mark) => blocks.some((b) => b.id === mark.block && b.text === text.get(mark.block)))
        }
        // Publish the staged content pointer and note anchors together in the index.
        write(this.contentFile({ ...current, contentRevision }), JSON.stringify(stored))
        this.patch(id, patch)
        this.cache.set(id, { stored, blocks })
        if (current.contentRevision && current.contentRevision !== contentRevision) {
          try { rmSync(this.contentFile(current), { force: true }) } catch { /* obsolete unreferenced revision */ }
        }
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
