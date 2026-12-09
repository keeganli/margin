import assert from 'node:assert/strict'
import test from 'node:test'
import { zipSync, strToU8 } from 'fflate'
import { buildBlocks, remapBlock } from '../src/shared/blocks.ts'
import { normalizeSettings, defaultSettings, validProxy } from '../src/shared/settings.ts'
import { DeepSeekEngine, TokenHubEngine, useFetch } from '../src/main/engines/openai.ts'
import { EngineFatal } from '../src/main/engines/types.ts'
import { unpack } from '../src/main/mineru.ts'


test('content_list.json: captions, page numbers, references and dropped page furniture', () => {
  const contentList = [
    { type: 'text', text: 'Paper Title', text_level: 1, page_idx: 0 },
    { type: 'header', text: 'arXiv preprint', page_idx: 0 },
    { type: 'text', text: '1 Introduction', text_level: 1, page_idx: 0 },
    { type: 'text', text: 'Looped models reuse layers and are studied by (Zhu et al.,', page_idx: 0 },
    { type: 'image', img_path: 'images/a.jpg', image_caption: ['Figure 1: Overview.'], image_footnote: [], page_idx: 1 },
    { type: 'page_number', text: '2', page_idx: 1 },
    { type: 'text', text: '2025) in detail.', page_idx: 1 },
    { type: 'table', img_path: 'images/t.jpg', table_caption: ['Table 1: Results.'], table_footnote: ['* best'], table_body: '<table><tr><td>x</td></tr></table>', page_idx: 1 },
    { type: 'equation', text: '$$\nE = mc^2\n$$', text_format: 'latex', page_idx: 1 },
    { type: 'text', text: 'References', text_level: 1, page_idx: 2 },
    { type: 'list', sub_type: 'ref_text', list_items: ['[1] A. Author. Title.', '[2] B. Author. Title.'], page_idx: 2 },
  ]
  const blocks = buildBlocks({ markdown: '# ignored', contentList })
  assert.deepEqual(blocks.map((b) => b.kind), ['heading', 'heading', 'text', 'figure', 'table', 'math', 'heading', 'refs'])
  assert.equal(blocks[2].md, 'Looped models reuse layers and are studied by (Zhu et al., 2025) in detail.')
  assert.equal(blocks[3].caption, 'Figure 1: Overview.')
  assert.equal(blocks[3].page, 1)
  assert.equal(blocks[4].caption, 'Table 1: Results.')
  assert.equal(blocks[4].footnote, '* best')
  assert.ok(!blocks.some((b) => b.text.includes('arXiv preprint')))
  assert.equal(buildBlocks({ markdown: '# From markdown\n\nBody text here.', contentList: [] })[0].text, 'From markdown')
})

test('unpack keeps content_list.json next to full.md and ignores the v2 file', () => {
  const zip = zipSync({
    'x/full.md': strToU8('# T'), 'x/abc_content_list.json': strToU8(JSON.stringify([{ type: 'text', text: 'Hi' }])),
    'x/abc_content_list_v2.json': strToU8('[[]]'), 'x/images/p.png': new Uint8Array([1]),
  })
  const result = unpack(zip)
  assert.deepEqual(result.contentList, [{ type: 'text', text: 'Hi' }])
  assert.equal(result.images.length, 1)
  assert.equal(unpack(zipSync({ 'full.md': strToU8('# T'), 'c_content_list.json': strToU8('{bad') })).contentList, undefined)
})

test('notes are re-anchored by block text after a layout change', () => {
  const before = buildBlocks({ markdown: '# T\n\n## 1 A\n\nAlpha paragraph that the user annotated earlier.\n\nBeta.' })
  const after = buildBlocks({ markdown: '# T\n\n## 1 A\n\nAlpha paragraph that the user annotated earlier, now joined with more text.' })
  assert.equal(remapBlock(before[2].text, after)?.id, after[2].id)
  assert.equal(remapBlock('nothing like this', after), undefined)
})

test('settings are normalised, clamped and validated', () => {
  assert.deepEqual(normalizeSettings(undefined), defaultSettings)
  const s = normalizeSettings({ appearance: { theme: 'neon', fontSize: 99, accent: 'red' }, network: { proxy: 'http://127.0.0.1:7890' }, ai: { deepseek: { baseUrl: 'http://insecure' }, codex: { model: 'x; rm', effort: 'max' } }, shortcuts: { find: 'Mod+G', palette: 'rm -rf' } })
  assert.equal(s.appearance.theme, 'system')
  assert.equal(s.appearance.fontSize, 26)
  assert.equal(s.appearance.accent, defaultSettings.appearance.accent)
  assert.equal(s.network.proxy, 'http://127.0.0.1:7890')
  assert.equal(s.ai.deepseek.baseUrl, 'https://api.deepseek.com')
  assert.equal(s.ai.codex.model, '')
  assert.equal(s.ai.codex.effort, 'max')
  assert.equal(s.shortcuts.find, 'Mod+G')
  assert.equal(s.shortcuts.palette, 'Mod+K')
  assert.ok(validProxy('socks5://127.0.0.1:1080'))
  assert.ok(!validProxy('http://user:pass@proxy:8080'))
  assert.ok(!validProxy('ftp://proxy'))
})
test('0.3.x model and translation settings carry over into the AI engine section', () => {
  const s = normalizeSettings({ model: { backend: 'tokenhub', tokenHubModel: 'glm-5.4', model: 'deepseek-v4-pro', thinking: false, effort: 'high', piModel: 'openai-codex/gpt-5.6-sol', piPath: '/opt/pi' }, translation: { target: '英语' } })
  assert.equal(s.ai.engine, 'tokenhub')
  assert.equal(s.ai.tokenhub.model, 'glm-5.4')
  assert.equal(s.ai.deepseek.model, 'deepseek-v4-pro')
  assert.equal(s.ai.deepseek.effort, 'off')
  assert.equal(s.ai.pi.model, 'openai-codex/gpt-5.6-sol')
  assert.equal(s.ai.pi.path, '/opt/pi')
  assert.equal(s.ai.target, '英语')
  assert.equal(normalizeSettings({ model: { thinking: true, effort: 'low' } }).ai.deepseek.effort, 'low')
  assert.equal(defaultSettings.ai.deepseek.effort, 'max', 'thinking defaults to the highest effort')
})
const sse = (events) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n'
const io = (out = []) => ({ signal: new AbortController().signal, onText: (d) => out.push(['text', d]), onReasoning: (d) => out.push(['reasoning', d]) })
test('DeepSeek engine streams content and reasoning and sends the whole transcript', async () => {
  const body = sse([
    { choices: [{ delta: { reasoning_content: 'think ' } }] }, { choices: [{ delta: { reasoning_content: 'more' } }] },
    { choices: [{ delta: { content: 'Hello' } }] }, { choices: [{ delta: { content: ' world' } }], usage: { prompt_tokens: 100, completion_tokens: 5, prompt_cache_hit_tokens: 90 } },
  ])
  let request
  useFetch(async (url, init) => {
    request = { url, body: JSON.parse(init.body), auth: init.headers.Authorization }
    const bytes = new TextEncoder().encode(body)
    return new Response(new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, 37)); c.enqueue(bytes.slice(37)); c.close() } }), { status: 200 })
  })
  const engine = new DeepSeekEngine(() => defaultSettings.ai.deepseek, () => 'sk-test')
  const deltas = []
  const history = [{ role: 'user', content: 'paper' }, { role: 'assistant', content: 'notes' }]
  const result = await engine.turn({ system: 'S', history, user: 'q', options: { model: 'deepseek-flash', effort: 'max' }, io: io(deltas) })
  assert.equal(result.text, 'Hello world')
  assert.equal(result.reasoning, 'think more')
  assert.deepEqual(result.usage, { input: 100, output: 5, cached: 90 })
  assert.equal(deltas.length, 4)
  assert.equal(request.url, 'https://api.deepseek.com/chat/completions')
  assert.deepEqual(request.body.messages, [{ role: 'system', content: 'S' }, ...history, { role: 'user', content: 'q' }])
  assert.deepEqual(request.body.thinking, { type: 'enabled' })
  assert.equal(request.body.reasoning_effort, 'max')
  assert.equal(request.auth, 'Bearer sk-test')
  await engine.turn({ system: 'S', history: [], user: 'q', options: { model: 'deepseek-flash', effort: 'off' }, io: io() })
  assert.deepEqual(request.body.thinking, { type: 'disabled' })
  assert.equal(request.body.reasoning_effort, undefined)
  useFetch(async () => new Response(JSON.stringify({ error: { message: 'Authentication Fails' } }), { status: 401 }))
  await assert.rejects(engine.turn({ system: 'S', history: [], user: 'q', options: { model: 'deepseek-flash', effort: 'max' }, io: io() }), (e) => e instanceof EngineFatal && /HTTP 401.*API Key 无效/.test(e.message))
  await assert.rejects(new DeepSeekEngine(() => defaultSettings.ai.deepseek, () => '').turn({ system: 'S', history: [], user: 'q', options: { model: 'deepseek-flash', effort: 'max' }, io: io() }), /DeepSeek API Key/)
})
test('DeepSeek sends figures as data URLs only when the model reads images', async (t) => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'margin-img-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'f.png'); writeFileSync(file, 'PNGDATA')
  let body
  useFetch(async (_url, init) => { body = JSON.parse(init.body); return new Response(sse([{ choices: [{ delta: { content: 'ok' } }] }]), { status: 200 }) })
  const engine = new DeepSeekEngine(() => defaultSettings.ai.deepseek, () => 'k')
  const history = [{ role: 'user', content: 'paper', images: [file] }, { role: 'assistant', content: 'notes' }]
  await engine.turn({ system: 'S', history, user: 'q', options: { model: 'deepseek-flash', effort: 'max', images: true }, io: io() })
  assert.deepEqual(body.messages[1].content, [{ type: 'text', text: 'paper' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from('PNGDATA').toString('base64')}` } }])
  assert.equal(body.messages[2].content, 'notes')
  await engine.turn({ system: 'S', history, user: 'q', options: { model: 'deepseek-v4-pro', effort: 'max', images: false }, io: io() })
  assert.equal(body.messages[1].content, 'paper')
  assert.equal((await engine.status()).models.find((m) => m.id === 'deepseek-flash').images, true)
})

test('TokenHub sends thinking, and retries once without it when the model rejects the field', async () => {
  const bodies = []
  useFetch(async (_url, init) => {
    const body = JSON.parse(init.body); bodies.push(body)
    if (body.thinking) return new Response(JSON.stringify({ error: { message: 'unknown field thinking' } }), { status: 400 })
    return new Response(sse([{ choices: [{ delta: { content: 'OK' } }] }]), { status: 200 })
  })
  const engine = new TokenHubEngine(() => defaultSettings.ai.tokenhub, () => 'key')
  const options = { model: 'hy4-flash', effort: 'max' }
  assert.equal((await engine.turn({ system: 'S', history: [], user: 'q', options, io: io() })).text, 'OK')
  assert.deepEqual(bodies[0].thinking, { type: 'enabled', reasoning_effort: 'max' })
  assert.equal(bodies[1].thinking, undefined)
  await engine.turn({ system: 'S', history: [], user: 'q', options, io: io() })
  assert.equal(bodies.length, 3, 'the model is remembered as not taking thinking')
  assert.deepEqual((await engine.status()).models.find((m) => m.id === 'hy4-flash').efforts, ['default'])
})
