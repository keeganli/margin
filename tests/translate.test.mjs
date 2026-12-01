import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildBlocks } from '../src/shared/blocks.ts'
import { defaultSettings } from '../src/shared/settings.ts'
import { batches, mask, prompt, split, units, unmask } from '../src/shared/translate.ts'
import { Translator } from '../src/main/translator.ts'

const md = '# A Paper\n\nAlice Bob\n\n## 1 Introduction\n\nLoops scale as $O(n^2)$ with depth.\n\n$$\nE = mc^2\n$$\n\n![](images/a.png)  \nFigure 1: Overview of loops.\n\n## References\n\n- [1] A. Author. Title.'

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
  const items = [{ id: 'a', source: 'x'.repeat(1800), hash: '1' }, { id: 'b', source: 'y'.repeat(1500), hash: '2' }, { id: 'c', source: 'z', hash: '3' }]
  assert.deepEqual(batches(items, 3000).map((b) => b.map((u) => u.id)), [['a'], ['b', 'c']])
  assert.match(prompt(['Hello'], '简体中文'), /^将以下文本翻译为简体中文，注意只需要输出翻译后的结果，不要额外解释。/)
  assert.match(prompt(['A', 'B'], '简体中文'), /保留等量的分隔符 <\|sep\|>[\s\S]*A\n\n<\|sep\|>\n\nB$/)
  assert.deepEqual(split('甲\n\n<|sep|>\n\n乙', 2), ['甲', '乙'])
  assert.equal(split('甲乙', 2), null)
})

function host(t) {
  const dir = mkdtempSync(join(tmpdir(), 'margin-tr-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const blocks = buildBlocks({ markdown: md })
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
  assert.equal(requests[0].auth, 'Bearer sk-test')
  const result = translator.read('x')
  const para = h.blocks.find((b) => b.md.startsWith('Loops'))
  assert.equal(result[para.id], '译:Loops scale as $O(n^2)$ with depth.')
  // A second run has nothing left to translate.
  translator.start('x')
  await until(() => !translator.busy('x'))
  assert.equal(requests.length, 1)
})

test('translator falls back to single requests when the batch loses separators, and stops on 401', async (t) => {
  const h = host(t)
  let calls = 0
  const translator = new Translator(h.value, () => defaultSettings.translation, () => 'sk', async (_url, init) => {
    calls++
    const content = JSON.parse(init.body).messages[0].content
    return content.includes('<|sep|>') ? reply('merged without separators') : reply('单段译文')
  })
  translator.start('x')
  await until(() => h.states.at(-1)?.status === 'done')
  assert.equal(calls, 1 + 5)
  assert.equal(Object.keys(translator.read('x')).length, 4) // the paragraph with a formula lost its placeholder

  const h2 = host(t)
  const denied = new Translator(h2.value, () => defaultSettings.translation, () => 'bad', async () => reply('', 401))
  denied.start('y')
  await until(() => h2.states.at(-1)?.status === 'failed')
  assert.match(h2.states.at(-1).detail, /HTTP 401/)
})
