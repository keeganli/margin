import assert from 'node:assert/strict'
import { test } from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { checkJob, download, submitUrl, testConnection, unpack, uploadPdf, useFetch } from '../src/main/mineru.ts'

import { normalizeSettings } from '../src/shared/settings.ts'

const options = normalizeSettings(undefined).parsing

test('new workspaces default to Pipeline and OCR, while saved choices remain intact', () => {
  assert.equal(options.modelVersion, 'pipeline')
  assert.equal(options.ocr, true)
  const saved = normalizeSettings({ parsing: { modelVersion: 'vlm', ocr: false } }).parsing
  assert.equal(saved.modelVersion, 'vlm')
  assert.equal(saved.ocr, false)
})

test('MinerU connectivity check, API, signed upload, polling and result download use the same injected transport', async () => {
  const calls = []
  useFetch(async (url, init) => {
    calls.push([String(url), init])
    if (String(url) === 'https://mineru.net/') return new Response(null, { status: 200 })
    if (String(url).includes('/file-urls/batch')) return Response.json({ code: 0, data: { batch_id: 'batch', file_urls: ['https://storage.example.com/path?signature=demo'] } })
    if (String(url).includes('/extract/task')) return Response.json({ code: 0, data: { task_id: 'url-job' } })
    if (String(url).includes('storage.example.com')) return new Response(null, { status: 200 })
    if (String(url).includes('/extract-results/batch/')) return Response.json({ code: 0, data: { extract_result: [{ state: 'done', full_zip_url: 'https://cdn.example.com/article.zip' }] } })
    return new Response(zipSync({ 'full.md': strToU8('# Example') }))
  })
  assert.match(await testConnection(), /直连正常/)
  assert.equal((await submitUrl('fixture-key', 'https://example.com/test.pdf', 'pdf', options)).id, 'url-job')
  const job = await uploadPdf('fixture-key', new Uint8Array([1, 2, 3]), options, () => {})
  const result = await checkJob('fixture-key', job)
  assert.equal((await download(result.full_zip_url)).markdown, '# Example')
  assert.deepEqual(calls.map(([url, init]) => [new URL(url).hostname, init.method ?? 'GET']), [
    ['mineru.net', 'HEAD'], ['mineru.net', 'POST'], ['mineru.net', 'POST'],
    ['storage.example.com', 'PUT'], ['mineru.net', 'GET'], ['cdn.example.com', 'GET'],
  ])
  const urlOptions = JSON.parse(calls[1][1].body)
  const uploadOptions = JSON.parse(calls[2][1].body)
  assert.equal(urlOptions.model_version, 'pipeline')
  assert.equal(urlOptions.is_ocr, true)
  assert.equal(uploadOptions.model_version, 'pipeline')
  assert.equal(uploadOptions.files[0].is_ocr, true)
  for (const i of [0, 3, 5]) assert.equal(new Headers(calls[i][1].headers).get('authorization'), null)
})

test('MinerU decoding preserves mathematical Unicode, and flags malformed UTF-8 instead of making up glyphs', () => {
  const text = 'The token uses 2𝑢 and the codes share 2𝑢+1.'
  assert.equal(unpack(zipSync({ 'full.md': strToU8(text) })).markdown, text)
  assert.equal(unpack(zipSync({ 'full.md': strToU8('2�+1') })).markdown, '2�+1')
  const malformed = new Uint8Array([0x32, 0xf0, 0x9d, 0x34])
  assert.throws(() => unpack(zipSync({ 'full.md': malformed })), /不是有效的 UTF-8/)
  assert.equal(unpack(zipSync({ 'full.md': strToU8(text), 'content_list.json': malformed })).contentList, undefined)
})

test('MinerU transport failures name the stage and do not expose signed URLs', async () => {
  useFetch(async () => { throw new Error('net::ERR_RESET https://cdn.example.com/path?signature=demo') })
  await assert.rejects(download('https://cdn.example.com/article.zip'), (error) => {
    assert.match(error.message, /直连失败（下载解析结果）/)
    assert.doesNotMatch(error.message, /signature|cdn\.example/)
    return true
  })
})
