import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildBlocks } from '../src/shared/blocks.ts'
import { defaultSettings } from '../src/shared/settings.ts'
import { estimatedTokens, mask, planTranslation, prompt, split, translationBudget, translationPercent, units, unmask } from '../src/shared/translate.ts'
import { Translator } from '../src/main/translator.ts'
import { TranslationRate } from '../src/main/translation-rate.ts'

const md = '# A Paper\n\nAlice Bob\n\n## 1 Introduction\n\nLoops scale as $O(n^2)$ with depth.\n\n$$\nE = mc^2\n$$\n\n![](images/a.png)  \nFigure 1: Overview of loops.\n\n## References\n\n- [1] A. Author. Title.'

test('displayed progress uses percentages and never rounds unfinished work to 100%', () => {
  const percent = (status, done, total) => translationPercent({ status, done, total, target: '简体中文' })
  assert.equal(percent('running', 64, 128), 50)
  assert.equal(percent('failed', 138, 139), 99)
  assert.equal(percent('stopped', 0, 0), 0)
  assert.equal(percent('done', 139, 139), 100)
})

test('selects translatable text: headings, paragraphs, captions; skips formulas, authors and references', () => {
  const list = units(buildBlocks({ markdown: md }))
  assert.deepEqual(list.map((u) => u.source), ['A Paper', '1 Introduction', 'Loops scale as $O(n^2)$ with depth.', 'Figure 1: Overview of loops.', 'References'])
})

test('formulas are masked and restored; dropped placeholders are rejected', () => {
  const { text, math } = mask('Cost is $O(n)$ and $$x^2$$ total.')
  assert.equal(text, 'Cost is {{M0}} and {{M1}} total.')
  assert.equal(unmask('成本为 {{M0}}，总计 {{M1}}。', math), '成本为 $O(n)$，总计 $$x^2$$。')
  assert.equal(unmask('成本为 {{M0}}。', math), null)
  assert.equal(unmask('{{M0}} {{M0}}', math), null)
})

test('batching, prompt and splitting follow the Hy-MT3 delimiter template', () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ id: String(i), hash: String(i), source: 'Numerical results are consistent across experimental trials. '.repeat(10) }))
  const plan = planTranslation(items, '简体中文')
  assert.ok(plan.batches[0].reduce((count, part) => count + part.text.length, 0) > 3000)
  for (const batch of plan.batches) assert.ok(estimatedTokens(prompt(batch.map((part) => part.text), '简体中文')) <= translationBudget.input)
  const original = ('Limits are expressed as $O(n^2)$ and estimates are reproducible. '.repeat(240)).trim()
  const { rows, batches } = planTranslation([{ id: 'long', hash: '1', source: original }], '简体中文')
  assert.ok(batches.length > 1)
  assert.equal(unmask(rows[0].parts.map((part) => part.prefix + part.text).join(''), rows[0].math), original)
  assert.match(prompt(['Hello'], '简体中文'), /^将以下文本翻译为简体中文，注意只需要输出翻译后的结果，不要额外解释。/)
  assert.match(prompt(['A', 'B'], '简体中文'), /保留等量的分隔符 <\|sep\|>[\s\S]*A\n\n<\|sep\|>\n\nB$/)
  assert.deepEqual(split('甲\n\n<|sep|>\n\n乙', 2), ['甲', '乙'])
  assert.equal(split('甲乙', 2), null)
})

function host(t, markdown = md) {
  const dir = mkdtempSync(join(tmpdir(), 'margin-tr-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const blocks = buildBlocks({ markdown })
  const states = []
  return { blocks, states, value: { blocks: () => blocks, folder: () => dir, exists: () => true, setTranslation: (_id, s) => states.push(s), state: () => states.at(-1) } }
}
const reply = (content, status = 200) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status })
const until = async (check) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5)) }

test('translator batches blocks, restores formulas, saves progress and reports done', async (t) => {
  const h = host(t)
  const requests = []
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body)
    requests.push({ url, body, auth: init.headers.Authorization })
    const text = body.messages[0].content.split('\n\n').slice(1).join('\n\n')
    return reply(text.split('\n\n<|sep|>\n\n').map((part) => `译:${part}`).join('\n\n<|sep|>\n\n'))
  }
  const translator = new Translator(h.value, () => ({ ...defaultSettings.translation, concurrency: 2 }), () => 'sk-test', fetcher)
  translator.start('x')
  await until(() => h.states.at(-1)?.status === 'done')
  assert.equal(h.states.at(-1).status, 'done')
  assert.equal(h.states.at(-1).total, 5)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://tokenhub.tencentmaas.com/v1/chat/completions')
  assert.equal(requests[0].body.model, 'hy-mt3-pro')
  assert.equal(requests[0].body.messages.length, 1)
  assert.equal(requests[0].body.max_tokens, 4096)
  assert.equal(requests[0].auth, 'Bearer sk-test')
  const result = translator.read('x')
  const para = h.blocks.find((b) => b.md.startsWith('Loops'))
  assert.equal(result[para.id], '译:Loops scale as $O(n^2)$ with depth.')
  // A second run has nothing left to translate.
  translator.start('x')
  await until(() => !translator.busy('x'))
  assert.equal(requests.length, 1)
})

test('translator splits missing delimiters into smaller batches, and stops on 401', async (t) => {
  const h = host(t)
  let calls = 0
  const translator = new Translator(h.value, () => defaultSettings.translation, () => 'sk', async (_url, init) => {
    calls++
    const content = JSON.parse(init.body).messages[0].content
    const parts = content.split('\n\n').slice(1).join('\n\n').split('\n\n<|sep|>\n\n')
    return parts.length === 5 ? reply('merged without separators') : reply(parts.map((part) => `译:${part}`).join('\n\n<|sep|>\n\n'))
  })
  translator.start('x')
  await until(() => h.states.at(-1)?.status === 'done')
  assert.equal(calls, 3)
  assert.equal(Object.keys(translator.read('x')).length, 5)

  const h2 = host(t)
  const denied = new Translator(h2.value, () => defaultSettings.translation, () => 'bad', async () => reply('', 401))
  denied.start('y')
  await until(() => h2.states.at(-1)?.status === 'failed')
  assert.match(h2.states.at(-1).detail, /HTTP 401/)
})

test('transient failures retry automatically; persistent validation retries only the incomplete block', async (t) => {
  const h = host(t)
  const calls = []
  let good = false
  const translator = new Translator(h.value, () => defaultSettings.translation, () => 'sk', async (_url, init) => {
    const parts = JSON.parse(init.body).messages[0].content.split('\n\n').slice(1).join('\n\n').split('\n\n<|sep|>\n\n')
    calls.push(parts)
    if (calls.length === 1) throw new DOMException('simulated timeout', 'TimeoutError')
    if (calls.length === 2) return reply('', 503)
    return reply(parts.map((part) => !good && part.includes('{{M0}}') ? '丢了公式' : `译:${part}`).join('\n\n<|sep|>\n\n'))
  }, async () => {})
  translator.start('x')
  await until(() => !translator.busy('x'))
  assert.equal(h.states.at(-1).status, 'failed')
  assert.equal(h.states.at(-1).done, 4)
  assert.match(h.states.at(-1).detail, /公式/)
  assert.deepEqual(calls.map((batch) => batch.length), [5, 5, 5, 1, 1])
  good = true
  translator.start('x')
  await until(() => !translator.busy('x'))
  assert.equal(h.states.at(-1).status, 'done')
  assert.equal(calls.at(-1).length, 1)
  assert.equal(calls.length, 6)
})

test('the shared rate window delays requests and waiting is cancelable', async () => {
  const rate = new TranslationRate(2, 60_000)
  const controller = new AbortController()
  await rate.take(controller.signal)
  await rate.take(controller.signal)
  let admitted = false
  const waiting = rate.take(controller.signal).then(() => { admitted = true })
  await new Promise((resolve) => setTimeout(resolve, 8))
  assert.equal(admitted, false)
  controller.abort()
  await assert.rejects(waiting, /abort/i)
})

test('truncated output is not cached and is recovered by splitting the batch', async (t) => {
  const h = host(t)
  let calls = 0
  const translator = new Translator(h.value, () => defaultSettings.translation, () => 'sk', async (_url, init) => {
    if (++calls === 1) return Response.json({ choices: [{ finish_reason: 'length', message: { content: 'truncated' } }] })
    const parts = JSON.parse(init.body).messages[0].content.split('\n\n').slice(1).join('\n\n').split('\n\n<|sep|>\n\n')
    return reply(parts.map((part) => `译:${part}`).join('\n\n<|sep|>\n\n'))
  })
  translator.start('x')
  await until(() => !translator.busy('x'))
  assert.equal(h.states.at(-1).status, 'done')
  assert.equal(calls, 3)
  assert.ok(Object.values(translator.read('x')).every((text) => text.startsWith('译:')))
})

test('a long original block is translated in pieces and cached only as a complete block', async (t) => {
  const original = ('Numerical estimates scale as $O(n^2)$ across reproducible tests. '.repeat(160)).trim()
  const h = host(t, '# Paper\n\n## Methods\n\n' + original)
  const doc = units(h.blocks).find((unit) => unit.source === original)
  assert.ok(doc)
  let requests = 0
  const translator = new Translator(h.value, () => defaultSettings.translation, () => 'sk', async (_url, init) => {
    requests++
    const content = JSON.parse(init.body).messages[0].content
    assert.ok(estimatedTokens(content) <= translationBudget.input)
    return reply(content.split('\n\n').slice(1).join('\n\n'))
  })
  translator.start('x')
  await until(() => !translator.busy('x'))
  assert.equal(h.states.at(-1).status, 'done')
  assert.ok(requests > 1)
  assert.equal(translator.read('x')[doc.id], original)
})

test('quitting preserves the restart marker; the pause control changes it to stopped', async (t) => {
  const make = (h) => new Translator(h.value, () => defaultSettings.translation, () => 'sk', async (_url, init) => {
    if (init.signal.aborted) throw init.signal.reason
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }))
  })
  const paused = host(t), quit = host(t)
  const a = make(paused), b = make(quit)
  a.start('x'); b.start('y')
  a.stop('x'); b.stopAll()
  await until(() => !a.busy('x') && !b.busy('y'))
  assert.equal(paused.states.at(-1).status, 'stopped')
  assert.equal(quit.states.at(-1).status, 'running')
})
