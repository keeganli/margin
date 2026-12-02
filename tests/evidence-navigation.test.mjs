import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { Articles } from '../src/main/articles.ts'
import { assignSources } from '../src/main/chats.ts'
import { buildContext } from '../src/main/agent/context.ts'
import { useFetch } from '../src/main/mineru.ts'
import { certifyRemap } from '../src/main/note-evidence.ts'
import { rememberStop, returnStop } from '../src/shared/reading-history.ts'
import { releaseNotes } from '../src/shared/release-notes.ts'
import { normalizeSettings } from '../src/shared/settings.ts'

const pdf = 'a'.repeat(64), web = 'b'.repeat(64)
const content = {
  markdown: '# Paper\n\n## Methods\n\nOriginal result.', assets: {},
  contentList: [
    { type: 'text', text: 'Paper', text_level: 1, page_idx: 0 },
    { type: 'text', text: 'Methods', text_level: 2, page_idx: 1 },
    { type: 'text', text: 'Original result.', page_idx: 1 },
  ],
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'margin-evidence-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const id of [pdf, web]) {
    mkdirSync(join(root, id)); writeFileSync(join(root, id, 'content.json'), JSON.stringify(content))
  }
  const base = { title: 'Fixture', status: 'ready', created: 0, notes: [], marks: [] }
  writeFileSync(join(root, 'index.json'), JSON.stringify({ version: 2, entries: [
    { ...base, id: pdf, source: 'pdf', format: 'pdf', notes: [{ id: '1'.repeat(36), block: 'block-2', body: '旧版笔记', answer: '旧版回答' }] },
    { ...base, id: web, source: 'url', format: 'html', url: 'https://example.com/article' },
  ] }))
  return { root, articles: new Articles(root, () => 'fixture', () => normalizeSettings(undefined).parsing) }
}

test('jumps keep distinct anchors across workspaces, return LIFO and skip deleted articles', () => {
  const stop = (workspace, articleId, offset) => ({ workspace, articleId, anchor: { blockId: 'b-1', offset, ratio: .2 } })
  const a = stop('library', pdf, .3), b = stop('project', web, .4), c = stop('project', web, .7)
  const history = [a, b, c].reduce((rows, row) => rememberStop(rows, row), [])
  const first = returnStop(history, () => true)
  assert.deepEqual(first, { stop: c, remaining: [a, b] })
  assert.deepEqual(returnStop(first.remaining, (row) => row.articleId !== web), { stop: a, remaining: [] })
  assert.equal(rememberStop(history, undefined), history)
})

test('local source is bounded to the imported PDF; URL sources and missing files degrade explicitly', async (t) => {
  const { root, articles } = fixture(t)
  assert.deepEqual(articles.originalSource(pdf), { kind: 'missing' })
  writeFileSync(join(root, pdf, 'source.pdf'), '%PDF-1.7')
  assert.deepEqual(articles.originalSource(pdf), { kind: 'local', length: 8 })
  assert.equal(Buffer.from(await articles.originalPdfRange(pdf, 1, 4)).toString(), 'PDF')
  await assert.rejects(articles.originalPdfRange(pdf, 0, 9), /范围/)
  await assert.rejects(articles.originalPdfRange(web, 0, 3), /找不到/)
  assert.deepEqual(articles.originalSource(web), { kind: 'url' })
  assert.equal(articles.originalUrl(web), 'https://example.com/article')
  assert.throws(() => articles.originalSource('../index.json'), /文章不存在/)
})

test('exports known provenance and separate AI answers; HTML page numbers are not PDF pages', (t) => {
  const { articles } = fixture(t)
  const blockId = articles.blocks(pdf).at(-1).id
  const ref = { kind: 'block', articleId: pdf, blockId }
  const [source] = assignSources([], [ref], (row) => articles.resolve(row, 1000))
  const note = articles.saveNote(pdf, blockId, 'My note')
  articles.answer(pdf, note, 'AI response')
  const saved = articles.saveAgentAnswer(source, 'A saved chat answer')
  assert.equal(saved.body, '')
  assert.equal(articles.read(pdf).notes[0].body, '旧版笔记')
  for (const md of [articles.exportNotes().split('## Fixture')[1], articles.exportDocument(pdf, 'assets').markdown]) {
    assert.match(md, /章节：Methods.*原 PDF 第 2 页（文件页序）/)
    assert.match(md, /保存时的原文摘录[\s\S]*Original result\./)
    assert.match(md, /自写笔记[\s\S]*My note[\s\S]*AI 回答[\s\S]*AI response/)
    assert.match(md, /A saved chat answer/)
  }
  articles.saveNote(web, blockId, '网页笔记')
  const md = articles.exportDocument(web, 'assets').markdown
  assert.match(md, /https:\/\/example.com\/article/)
  assert.match(md, /章节：Methods/)
  assert.doesNotMatch(md, /原 PDF 第/)
})

test('re-parse keeps notes but refuses changed sources and never attributes to an unrelated fallback', async (t) => {
  const { root, articles } = fixture(t)
  writeFileSync(join(root, pdf, 'source.pdf'), '%PDF-1.7')
  const blockId = articles.blocks(pdf).at(-1).id
  const ref = { kind: 'block', articleId: pdf, blockId }
  const [source] = assignSources([], [ref], (row) => articles.resolve(row, 1000))
  assert.equal(articles.sourceBlock(source), blockId)
  articles.saveNote(pdf, blockId, 'Preserve me')
  const after = { ...content, contentList: [...content.contentList.slice(0, 2), { type: 'text', text: 'Unrelated new result.', page_idx: 6 }] }
  useFetch(async (url) => {
    if (String(url).includes('/file-urls/batch')) return Response.json({ code: 0, data: { batch_id: 'batch', file_urls: ['https://storage.example.com/file'] } })
    if (String(url).includes('storage.example.com')) return new Response(null, { status: 200 })
    if (String(url).includes('/extract-results/batch/')) return Response.json({ code: 0, data: { extract_result: [{ state: 'done', full_zip_url: 'https://cdn.example.com/article.zip' }] } })
    return new Response(zipSync({ 'full.md': strToU8(after.markdown), 'content_list.json': strToU8(JSON.stringify(after.contentList)) }))
  })
  await new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error('fixture re-parse expired')), 3000)
    articles.onReady = () => { clearTimeout(timer); done() }
    articles.reparse(pdf)
  })
  assert.throws(() => articles.sourceBlock(source), /未跳转/)
  const notes = articles.read(pdf).notes
  assert.equal(notes.length, 2)
  assert.ok(notes.every((note) => note.uncertain && !note.block))
  const md = articles.exportNotes()
  assert.match(md, /Preserve me/)
  assert.match(md, /当前段落关联不确定/)
  assert.doesNotMatch(md, /Unrelated new result|第 7 页/)
  assert.match(articles.exportDocument(pdf, 'assets').markdown, /未能确认原文位置的笔记/)
  const messages = [{ role: 'user', content: 'Why?', sources: [source] }]
  assert.match(buildContext({ papers: [], history: messages, resolve: (row) => articles.resolve(row, 1000), window: 262144 }).messages.at(-1).content, /原来源已失效/)
})

test('certified remaps require a unique unchanged excerpt and do not assume a conflicting page', () => {
  const a = { id: 'b-a', kind: 'text', md: 'Observed result.', text: 'Observed result.', page: 1 }
  const b = { ...a, id: 'b-b' }
  assert.equal(certifyRemap(a, [a], [b]), b)
  assert.equal(certifyRemap(a, [a, b], [b]), undefined)
  assert.equal(certifyRemap(a, [a], [b, a]), undefined)
  assert.equal(certifyRemap(a, [a], [{ ...b, page: 3 }]), undefined)
})

test('offline log matches the current package and distinguishes published history', async () => {
  const { readFile } = await import('node:fs/promises')
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(releaseNotes[0].version, version)
  assert.deepEqual(releaseNotes.map((note) => note.version), releaseNotes.map((note) => note.version).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })))
  assert.equal(releaseNotes.find((note) => note.version === '0.2.6').publishedOn, '2026-12-02')
  assert.ok(releaseNotes.every((note) => /^0\.(2\.[5-9]|[3-9]\.\d+)$|^[1-9]/.test(note.version)), 'releases older than 0.2.5 are removed')
  assert.ok(releaseNotes.slice(1).every((note) => /^\d{4}-\d{2}-\d{2}$/.test(note.publishedOn)))
})
