import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { Articles } from '../src/main/articles.ts'
import { useFetch } from '../src/main/mineru.ts'
import { Threads } from '../src/main/threads.ts'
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
  const base = { title: 'Fixture', status: 'ready', created: 0, notes: [], marks: [], study: { status: 'done', done: 1, total: 1 } }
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

const threadsFor = (root, articles) => new Threads({
  blocks: (id) => articles.blocks(id), folder: (id) => join(root, id), exists: (id) => articles.exists(id), studied: () => false,
  legacyNotes: (id) => articles.legacyNotes(id), clearLegacyNotes: (id) => articles.clearLegacyNotes(id),
}, {}, {}, () => normalizeSettings(undefined).ai, () => {})

test('exports threads with provenance, translations and the AI answers; HTML page numbers are not PDF pages', (t) => {
  const { root, articles } = fixture(t)
  const threads = threadsFor(root, articles)
  const blockId = articles.blocks(pdf).at(-1).id
  assert.equal(threads.list(pdf)[0].messages[0].text, '旧版笔记', 'legacy notes are migrated on first read')
  threads.create(pdf, { block: blockId, quote: 'Original' }, 'My note', false)
  threads.create(pdf, null, '整篇的想法', false)
  const translations = { [blockId]: '原始结果。' }
  for (const md of [articles.exportNotes((id) => threads.list(id)).split('## Fixture')[1], articles.exportDocument(pdf, 'assets', threads.list(pdf), translations).markdown]) {
    assert.match(md, /章节：Methods.*原 PDF 第 2 页（文件页序）/)
    assert.match(md, /选中文字\*\*：Original[\s\S]*\*\*我\*\*：My note/)
    assert.match(md, /旧版笔记[\s\S]*\*\*Margin\*\*：旧版回答/)
    assert.match(md, /整篇的想法/)
  }
  assert.match(articles.exportDocument(pdf, 'assets', threads.list(pdf), translations).markdown, /\*\*译文\*\*：原始结果。/)
  threads.create(web, { block: blockId }, '网页笔记', false)
  const md = articles.exportDocument(web, 'assets', threads.list(web), {}).markdown
  assert.match(md, /https:\/\/example.com\/article/)
  assert.match(md, /章节：Methods/)
  assert.doesNotMatch(md, /原 PDF 第/)
})

test('re-parse keeps threads but never attributes them to an unrelated block', async (t) => {
  const { root, articles } = fixture(t)
  const threads = threadsFor(root, articles)
  writeFileSync(join(root, pdf, 'source.pdf'), '%PDF-1.7')
  const blockId = articles.blocks(pdf).at(-1).id
  threads.create(pdf, { block: blockId }, 'Preserve me', false)
  const after = { ...content, contentList: [...content.contentList.slice(0, 2), { type: 'text', text: 'Unrelated new result.', page_idx: 6 }] }
  useFetch(async (url) => {
    if (String(url).includes('/file-urls/batch')) return Response.json({ code: 0, data: { batch_id: 'batch', file_urls: ['https://storage.example.com/file'] } })
    if (String(url).includes('storage.example.com')) return new Response(null, { status: 200 })
    if (String(url).includes('/extract-results/batch/')) return Response.json({ code: 0, data: { extract_result: [{ state: 'done', full_zip_url: 'https://cdn.example.com/article.zip' }] } })
    return new Response(zipSync({ 'full.md': strToU8(after.markdown), 'content_list.json': strToU8(JSON.stringify(after.contentList)) }))
  })
  let revision
  await new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error('fixture re-parse expired')), 3000)
    articles.onReparsed = (id, before, blocks, rev) => { threads.remap(id, before, blocks); revision = rev; clearTimeout(timer); done() }
    articles.reparse(pdf)
  })
  assert.match(revision, /^[a-f0-9-]{36}$/)
  const list = threads.list(pdf)
  assert.equal(list.length, 2)
  assert.ok(list.every((thread) => thread.uncertain), 'neither thread can be certified on the new layout')
  const md = articles.exportNotes((id) => threads.list(id))
  assert.match(md, /Preserve me/)
  assert.match(md, /原文位置无法确认/)
  assert.doesNotMatch(md, /Unrelated new result|第 7 页/)
  assert.match(articles.exportDocument(pdf, 'assets', list, {}).markdown, /未能确认原文位置的批注/)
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
