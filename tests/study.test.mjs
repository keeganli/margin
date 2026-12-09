import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBlocks } from '../src/shared/blocks.ts'
import { placeCards } from '../src/shared/margin-layout.ts'
import { defaultSettings } from '../src/shared/settings.ts'
import { mathPattern, missingMath, sameMath, units } from '../src/shared/translate.ts'
import { strongMarks } from '../src/shared/emphasis.ts'
import { EngineFatal } from '../src/main/engines/types.ts'
import { parseNotes, parseTranslation } from '../src/main/study/parse.ts'
import { paperText, segments, segmentTarget } from '../src/main/study/plan.ts'
import { pickFigures, Study } from '../src/main/study/index.ts'
import { exchanges, fromLegacy, Threads } from '../src/main/threads.ts'

const para = (n, words = 40) => Array.from({ length: words }, (_, i) => `word${n}x${i}`).join(' ') + '.'
const paper = [
  '# A Paper', '', '## Abstract', '', para(1), '', '## 1 Introduction', '', para(2), '', 'Energy is $E = mc^2$ and also $$a+b$$ here.', '',
  '### 1.1 Detail', '', para(3), '', '## 2 Method', '', ...Array.from({ length: 40 }, (_, i) => [para(10 + i, 60), '']).flat(),
  '## References', '', '[1] A. Author. Some title. 2020.', '', '## Appendix A', '', para(99),
].join('\n')
const blocks = buildBlocks({ markdown: paper })

test('segments cut at sections, split long ones, and skip the reference list', () => {
  const rows = segments(blocks)
  const all = rows.flatMap((row) => row.ids)
  assert.deepEqual(new Set(all), new Set(units(blocks).map((u) => u.id)), 'every translatable block is in exactly one segment')
  assert.equal(all.length, new Set(all).size)
  assert.ok(!all.includes(blocks.find((b) => b.text.startsWith('[1] A. Author')).id), 'references are not translated')
  assert.ok(rows.some((row) => row.title === '2 Method') && rows.filter((row) => row.title === '2 Method').length > 1, 'a long section is split')
  assert.ok(rows.every((row) => row.tokens <= segmentTarget * 1.3), rows.map((r) => r.tokens).join(','))
  const appendix = blocks.find((b) => b.kind === 'heading' && b.text === 'Appendix A').id
  assert.ok(all.includes(appendix), 'translation resumes after references')
})

test('the paper text puts every block behind its anchor', () => {
  const text = paperText('A Paper', blocks)
  for (const block of blocks) assert.ok(text.includes(`[${block.id}]`))
  assert.match(text, /\[b-[a-z0-9]+\] ## 1 Introduction/)
})

test('translation output: markers, duplicates, empties and formulas are checked per block', () => {
  const sources = new Map([['b-1', 'Energy $E = mc^2$.'], ['b-2', 'Plain text.'], ['b-3', 'Dup.'], ['b-4', 'Empty.'], ['b-5', 'Missing.']])
  const answer = '前言\n<<b-1>>\n能量 $E=mc^2$。\n\n<<b-2>>\n纯文本。\n<<b-3>>\n一\n<<b-3>>\n二\n<<b-4>>\n\n<<b-9>>\n多余'
  const { ok, problems } = parseTranslation(answer, sources)
  assert.deepEqual([...ok.keys()], ['b-1', 'b-2'])
  assert.equal(ok.get('b-1'), '能量 $E=mc^2$。')
  assert.deepEqual(problems.map((p) => p.id), ['b-3', 'b-4', 'b-5'])
  assert.match(parseTranslation('<<b-1>>\n能量 $E = mc^3$', new Map([['b-1', 'Energy $E = mc^2$.']])).problems[0].reason, /公式/)
  const table = parseTranslation('<<b-t>>\n表 1：结果。\n<table><tr><td>$O(n^2)$</td></tr></table>', new Map([['b-t', 'Table 1: Results.']]))
  assert.equal(table.ok.get('b-t'), '表 1：结果。', 'a copied table is dropped from a caption translation')
  assert.equal(parseTranslation('<<b-h>>\n## 3 模型结构', new Map([['b-h', '3 Model Architecture']])).ok.get('b-h'), '3 模型结构')
  assert.ok(sameMath('$$a + b$$ and \\(x\\)', '\\(x\\) 和 $$a+b$$'))
  assert.ok(!sameMath('$a_1$ $b_2$', '$a_1$'))
})

test('formula checks ignore prose the parser wrapped in $…$, and catch answers shifted onto another block', () => {
  // Seen in a real paper: "$( i . e .$" is a parsing artefact the model rightly unwraps.
  assert.deepEqual(missingMath('tokens $( i . e .$ ids) $\\mathbf { c } _ { i }$', '（即标识符）$\\mathbf{c}_{i}$'), [])
  assert.equal(missingMath('$x_1$ and $y$', '只有 y').length, 1, 'a real formula still has to survive')
  const wanted = new Map([['b-p', 'Given the empirical successes of Transformer architectures in sequence modeling, backbones are adopted.'], ['b-q', 'where $\\mathbf{y}$ is the output.']])
  const shifted = parseTranslation('<<b-p>>\n$$ P(\\mathbf{y}) = \\prod_t p_t $$\n<<b-q>>\n其中 $\\mathbf{y}$ 是输出，$\\mathbf{X}$ 是输入。', wanted)
  assert.deepEqual(shifted.problems.map((p) => p.id), ['b-p', 'b-q'])
  assert.match(shifted.problems[0].reason, /只有公式/)
  assert.match(shifted.problems[1].reason, /原文没有的公式/)
  assert.equal(parseTranslation('<<b-p>>\n[公式缺失？]', new Map([['b-p', wanted.get('b-p')]])).problems.length, 1)
  const short = new Map([['b-s', 'Results on $\\mathbf{X}$ data.']])
  assert.equal(parseTranslation('<<b-s>>\n$\\mathbf{X}$', short).problems.length, 1, 'a short block cannot be answered by its formula alone')
  assert.equal(parseTranslation('<<b-s>>\n[译文缺失]', short).problems.length, 1, 'nor by a placeholder')
  assert.equal(parseTranslation('<<b-h>>\n策略', new Map([['b-h', 'Strategy']])).ok.get('b-h'), '策略', 'a short real translation is kept')
  assert.equal(parseTranslation('<<b-n>>\n*通讯作者：A。', new Map([['b-n', '\\*Corresponding author: A.']])).ok.get('b-n'), '\\*通讯作者：A。')
})

test('bold next to Chinese punctuation renders as bold, code and unpaired stars are left alone', () => {
  assert.equal(strongMarks('**问题定义。**遵循近期研究'), '<strong>问题定义。</strong>遵循近期研究')
  assert.equal(strongMarks('(i) **结构位置**：通过深度'), '(i) <strong>结构位置</strong>：通过深度')
  assert.equal(strongMarks('标记“*”表示显著 and `a**b**c`'), '标记“*”表示显著 and `a**b**c`')
  assert.equal(strongMarks('**跨\n行**'), '**跨\n行**')
  assert.equal(strongMarks('``a **b** c`` 和 **粗**'), '``a **b** c`` 和 <strong>粗</strong>', 'multi-backtick spans are code')
  assert.equal(strongMarks('~~~\nx **y** z\n~~~\n**粗**'), '~~~\nx **y** z\n~~~\n<strong>粗</strong>', 'tilde fences are code')
  assert.equal(strongMarks('````\n**a**\n```\n**b**'), '````\n**a**\n```\n**b**', 'an unclosed fence runs to the end')
})

test('read-through notes accept fenced or bare JSON and drop unknown section ids', () => {
  const headings = new Set(['b-h1']), ids = new Set(['b-h1', 'b-p'])
  const fenced = parseNotes('好的\n```json\n{"thread":"主线","sections":[{"id":"b-h1","guide":"导读"},{"id":"b-zz","guide":"x"}],"glossary":[{"term":"attention","translation":"注意力"}],"symbols":[{"symbol":"d_k","meaning":"键维度","block":"b-p"}]}\n```', headings, ids)
  assert.deepEqual(fenced.sections, [{ id: 'b-h1', guide: '导读' }])
  assert.equal(fenced.glossary[0].translation, '注意力')
  assert.equal(fenced.symbols[0].block, 'b-p')
  assert.equal(parseNotes('{"thread":"t","sections":[]}', headings, ids).thread, 't')
  assert.equal(parseNotes('not json at all', headings, ids), null)
})

test('margin cards keep order without overlap; the active card stays at its anchor', () => {
  assert.deepEqual(placeCards([0, 10, 300], [100, 50, 40], -1, 10), [0, 110, 300])
  assert.deepEqual(placeCards([100, 110, 400], [80, 80, 40], 1, 10), [20, 110, 400])
  assert.deepEqual(placeCards([20, 30], [80, 40], 1, 10), [0, 90], 'clamped at the top, then pushed down')
})

/** A scripted engine: records every request and answers like a well-behaved model. */
const sourceOf = new Map(units(blocks).map((u) => [u.id, u.source]))
function scriptedEngine(script = {}) {
  const calls = []
  const keepMath = (id) => (sourceOf.get(id)?.match(mathPattern) ?? []).join(' ')
  const engine = {
    id: 'deepseek',
    async turn(input) {
      calls.push(structuredClone({ system: input.system, history: input.history, user: input.user, images: input.images, native: input.native, parent: input.parent, parentLength: input.parentLength }))
      input.io.signal.throwIfAborted()
      if (script.before) await script.before(calls.length, input)
      if (input.user.includes('<paper>')) {
        const heading = /\[(b-[a-z0-9]+)\] ## 1 Introduction/.exec(input.user)[1]
        return { text: `\`\`\`json\n${JSON.stringify({ thread: '主线', sections: [{ id: heading, guide: '引言导读' }], glossary: [], symbols: [] })}\n\`\`\``, reasoning: '', usage: { input: 1000, output: 50, cached: 0 } }
      }
      const ids = [...input.user.matchAll(/b-[a-z0-9]+(?:-\d+)?/g)].map((m) => m[0])
      const bad = script.bad && !input.user.startsWith('以下') ? script.bad : []
      return { text: ids.map((id) => `<<${id}>>\n${bad.includes(id) ? '' : `译文 ${id} ${sourceOf.get(id) ?? keepMath(id)}`.trim()}`).join('\n\n'), reasoning: '', usage: { input: 2000, output: 100, cached: 1500 } }
    },
  }
  return { engine, calls }
}
const fakeEngines = (engine) => ({ get: () => engine, options: async (_id, effort) => ({ model: 'deepseek-flash', effort: effort ?? 'max' }) })

function host(t, markdown = paper) {
  const root = mkdtempSync(join(tmpdir(), 'margin-study-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const id = 'a'.repeat(64)
  mkdirSync(join(root, id))
  const list = buildBlocks({ markdown })
  const states = new Map()
  const figures = []
  return {
    figures,
    id, root, blocks: list, states,
    study: { blocks: () => list, title: () => 'A Paper', folder: () => join(root, id), exists: () => true, figures: () => figures, state: (key) => states.get(key), setState: (key, value) => states.set(key, value) },
  }
}
const settings = () => defaultSettings.ai
const until = async (check, ms = 3000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)) } }

test('a study reads once, translates every segment, and keeps one append-only transcript', async (t) => {
  const h = host(t)
  const { engine, calls } = scriptedEngine()
  const study = new Study(h.study, fakeEngines(engine), settings, async () => {})
  study.start(h.id)
  await until(() => h.states.get(h.id)?.status === 'done')
  const plan = segments(h.blocks)
  assert.equal(calls.length, 1 + plan.length)
  assert.match(calls[0].user, /<paper>/)
  // Every request starts with the previous request plus its answer: the provider prefix cache can hit.
  for (let i = 1; i < calls.length; i++) {
    const before = JSON.stringify(calls[i - 1].history), after = JSON.stringify(calls[i].history.slice(0, calls[i - 1].history.length))
    assert.equal(after, before)
    assert.equal(calls[i].history.length, calls[i - 1].history.length + 2)
    assert.equal(calls[i].system, calls[0].system)
  }
  const translations = study.translations(h.id)
  assert.equal(Object.keys(translations).length, units(h.blocks).length)
  assert.equal(study.notes(h.id).sections[0].guide, '引言导读')
  const state = h.states.get(h.id)
  assert.equal(state.done, plan.length)
  assert.equal(state.usage.input, 1000 + 2000 * plan.length)
  assert.equal(study.session(h.id).messages.length, 2 * calls.length)
})

test('a model that reads images gets the figures with the read-through, and keeps them in the transcript', async (t) => {
  const h = host(t)
  mkdirSync(join(h.root, h.id, 'images'))
  writeFileSync(join(h.root, h.id, 'images', 'fig1.jpg'), 'jpg')
  h.figures.push({ block: 'b-fig', caption: 'Figure 1: Overview.', path: join(h.root, h.id, 'images', 'fig1.jpg') })
  const { engine, calls } = scriptedEngine()
  const engines = { get: () => engine, options: async () => ({ model: 'm', effort: 'max', images: true }) }
  const study = new Study(h.study, engines, settings, async () => {})
  study.start(h.id)
  await until(() => h.states.get(h.id)?.status === 'done')
  assert.deepEqual(calls[0].images, [join(h.root, h.id, 'images', 'fig1.jpg')])
  assert.match(calls[0].user, /第 1 张 → \[b-fig\] Figure 1: Overview\./)
  assert.deepEqual(study.session(h.id).messages[0].images, ['fig1.jpg'], 'stored by file name')
  assert.deepEqual(calls[1].history[0].images, [join(h.root, h.id, 'images', 'fig1.jpg')], 'later turns replay the figure')
  assert.deepEqual(calls[1].images, [])
  const h2 = host(t); h2.figures.push(h.figures[0])
  const plain = scriptedEngine()
  const second = new Study(h2.study, fakeEngines(plain.engine), settings, async () => {})
  second.start(h2.id)
  await until(() => h2.states.get(h2.id)?.status === 'done')
  assert.deepEqual(plain.calls[0].images, [], 'text-only models get no figures')
  assert.doesNotMatch(plain.calls[0].user, /另附论文中的/)
})

test('figures are picked within a per-file and total byte budget; the rest are reported', () => {
  const sizes = { a: 1e6, big: 7e6, b: 2e6, c: 22e6, d: 1e6 }
  const { kept, skipped } = pickFigures(Object.keys(sizes).map((path) => ({ path })), (path) => sizes[path])
  assert.deepEqual(kept.map((f) => f.path), ['a', 'b', 'd'])
  assert.deepEqual(skipped.map((f) => f.path), ['big', 'c'])
  const many = pickFigures(Array.from({ length: 30 }, (_, i) => ({ path: String(i) })), () => 1000)
  assert.equal(many.kept.length, 30, 'more than 24 small figures are all attached')
})

test('restarting a running study waits for it to stop, archives it in one folder, and studies again', async (t) => {
  const h = host(t)
  let study, restarted = false
  const { engine, calls } = scriptedEngine({ before: (n) => { if (n === 3 && !restarted) { restarted = true; study.restart(h.id) } } })
  study = new Study(h.study, fakeEngines(engine), settings, async () => {})
  study.start(h.id)
  await until(() => restarted && h.states.get(h.id)?.status === 'done')
  assert.equal(calls.filter((c) => c.user.includes('<paper>')).length, 2, 'the paper was read again after the restart')
  const { readdirSync } = await import('node:fs')
  const archives = readdirSync(join(h.root, h.id)).filter((name) => name.startsWith('reset-'))
  assert.equal(archives.length, 1)
  assert.ok(readdirSync(join(h.root, h.id, archives[0])).includes('session.json'))
  assert.ok(!existsSync(join(h.root, h.id, 'reset.json')))
  // An interrupted reset (marker left behind) is completed before the next run instead of mixing files.
  writeFileSync(join(h.root, h.id, 'reset.json'), JSON.stringify({ dir: 'reset-interrupted' }))
  h.states.set(h.id, { status: 'idle', done: 0, total: 0 })
  study.start(h.id)
  await until(() => h.states.get(h.id)?.status === 'done')
  assert.ok(existsSync(join(h.root, h.id, 'reset-interrupted', 'study.json')))
})

test('blocks that fail validation get one repair request; the rest are kept and recorded', async (t) => {
  const h = host(t)
  const target = segments(h.blocks)[0].ids[0]
  const { engine, calls } = scriptedEngine({ bad: [target] })
  const study = new Study(h.study, fakeEngines(engine), settings, async () => {})
  study.start(h.id)
  await until(() => h.states.get(h.id)?.status === 'done')
  const repair = calls.find((call) => call.user.startsWith('以下块'))
  assert.ok(repair, 'a repair turn was sent')
  assert.deepEqual([...repair.user.matchAll(/b-[a-z0-9]+(?:-\d+)?/g)].map((m) => m[0]), [target])
  assert.match(study.translations(h.id)[target], new RegExp(`^译文 ${target}`))
})

test('blocks still missing after their segment get a final fill pass, and a finished study with gaps can be topped up', async (t) => {
  const h = host(t)
  const target = segments(h.blocks)[1].ids[0]
  const refuse = true
  const { engine, calls } = scriptedEngine({ bad: [target] })
  const original = engine.turn
  engine.turn = async (input) => {
    const result = await original(input)
    // The repair answer is also bad for this block until the fill pass.
    if (refuse && input.user.startsWith('以下块')) return { ...result, text: result.text.replace(new RegExp(`<<${target}>>\\n[^<]*`), `<<${target}>>\n`) }
    return result
  }
  const study = new Study(h.study, fakeEngines(engine), settings, async () => {})
  study.start(h.id)
  await until(() => h.states.get(h.id)?.status === 'done')
  const fill = calls.find((call) => call.user.startsWith('以下 1 块此前没有'))
  assert.ok(fill, 'a fill request was sent for the block')
  assert.ok(fill.user.includes(`<<${target}>>\n${sourceOf.get(target)}`), 'the fill request carries the source text')
  assert.ok(study.translations(h.id)[target])
  assert.equal(h.states.get(h.id).issues, 0)
  // A finished study with gaps is topped up and stays readable meanwhile.
  h.states.set(h.id, { ...h.states.get(h.id), issues: 1 })
  const stored = JSON.parse(readFileSync(join(h.root, h.id, 'translation.json'), 'utf8'))
  delete stored.items[target]; writeFileSync(join(h.root, h.id, 'translation.json'), JSON.stringify(stored))
  const finishedAt = h.states.get(h.id).finishedAt
  study.start(h.id)
  assert.equal(h.states.get(h.id).finishedAt, finishedAt)
  await until(() => h.states.get(h.id)?.status === 'done' && h.states.get(h.id).issues === 0)
  assert.ok(study.translations(h.id)[target], 'the gap was filled')
  const sent = calls.length
  study.start(h.id)
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(calls.length, sent, 'a complete study is not restarted')
})

test('each translation request carries the source text of exactly the blocks it asks for', async (t) => {
  const h = host(t)
  const { engine, calls } = scriptedEngine()
  const study = new Study(h.study, fakeEngines(engine), settings, async () => {})
  study.start(h.id)
  await until(() => h.states.get(h.id)?.status === 'done')
  const first = segments(h.blocks)[0]
  const request = calls.find((call) => call.user.startsWith('翻译第 1 '))
  assert.deepEqual([...request.user.matchAll(/<<(b-[a-z0-9-]+)>>/g)].map((m) => m[1]), first.ids)
  assert.ok(request.user.includes(sourceOf.get(first.ids[0])))
})

test('pausing stops after the current request; starting again continues from the next segment', async (t) => {
  const h = host(t)
  let study
  const { engine, calls } = scriptedEngine({ before: (n) => { if (n === 3) study.pause(h.id) } })
  study = new Study(h.study, fakeEngines(engine), settings, async () => {})
  study.start(h.id)
  await until(() => h.states.get(h.id)?.status === 'paused')
  const paused = study.session(h.id).messages.length
  assert.equal(paused, 4, 'read-through and the first segment were saved; the interrupted one was not')
  study.start(h.id)
  await until(() => h.states.get(h.id)?.status === 'done')
  assert.equal(calls[3].history.length, paused, 'the resumed request continues the saved transcript')
  assert.equal(calls.filter((c) => c.user.includes('<paper>')).length, 1, 'the paper is read only once')
})

test('fatal engine errors stop the study with the reason; transient ones are retried', async (t) => {
  const h = host(t)
  let failures = 0
  const { engine } = scriptedEngine({ before: (_n, input) => { if (input.user.startsWith('翻译第 1 ') && failures++ < 2) throw new Error('HTTP 503') } })
  const study = new Study(h.study, fakeEngines(engine), settings, async () => {})
  study.start(h.id)
  await until(() => h.states.get(h.id)?.status === 'done')
  assert.equal(failures, 3)
  const h2 = host(t)
  const fatal = { id: 'deepseek', turn: async () => { throw new EngineFatal('API Key 无效。') } }
  const second = new Study(h2.study, fakeEngines(fatal), settings, async () => {})
  second.start(h2.id)
  await until(() => h2.states.get(h2.id)?.status === 'failed')
  assert.match(h2.states.get(h2.id).detail, /API Key 无效/)
})

test('a re-parse archives the study and requires a new one', async (t) => {
  const h = host(t)
  const { engine } = scriptedEngine()
  const study = new Study(h.study, fakeEngines(engine), settings, async () => {})
  study.start(h.id)
  await until(() => h.states.get(h.id)?.status === 'done')
  study.stale(h.id, 'rev1')
  assert.equal(h.states.get(h.id).status, 'stale')
  assert.equal(study.session(h.id), null)
  assert.ok(existsSync(join(h.root, h.id, 'session.rev1.json')))
  assert.deepEqual(study.translations(h.id), {})
})

test('thread exchanges group pending notes and wrap the first question with its anchor', () => {
  const thread = { id: 't', anchor: { block: 'b-1' }, created: 0, updated: 0, messages: [
    { id: '1', role: 'user', text: 'first', at: 0 }, { id: '2', role: 'user', text: 'second', at: 0 },
    { id: '3', role: 'assistant', text: 'answer', at: 0, state: 'done' }, { id: '4', role: 'assistant', text: '', at: 0, state: 'error' },
    { id: '5', role: 'user', text: 'follow up', at: 0 },
  ] }
  const { history, pending } = exchanges(thread, (q) => `[anchor] ${q}`)
  assert.deepEqual(history, [{ role: 'user', content: '[anchor] first\n\nsecond' }, { role: 'assistant', content: 'answer' }])
  assert.equal(pending, 'follow up')
  const legacy = fromLegacy({ id: 'n', block: 'b-1', body: '@agent 为什么？', answer: '因为' })
  assert.deepEqual(legacy.messages.map((m) => [m.role, m.text]), [['user', '为什么？'], ['assistant', '因为']])
  assert.equal(legacy.messages[1].meta.legacy, true)
})

test('a thread forks from the end of the study and never changes the study transcript', async (t) => {
  const h = host(t)
  const { engine, calls } = scriptedEngine()
  const study = new Study(h.study, fakeEngines(engine), settings, async () => {})
  study.start(h.id)
  await until(() => h.states.get(h.id)?.status === 'done')
  const session = study.session(h.id)
  const events = []
  const legacy = [{ id: '1'.repeat(36), block: h.blocks[2].id, body: '旧笔记', answer: '旧回答' }]
  const threads = new Threads({
    blocks: () => h.blocks, folder: () => join(h.root, h.id), exists: () => true, studied: () => true,
    legacyNotes: () => legacy, clearLegacyNotes: () => { legacy.length = 0 },
  }, study, fakeEngines({ id: 'deepseek', async turn(input) { calls.push(structuredClone({ history: input.history, user: input.user, parent: input.parent, parentLength: input.parentLength })); input.io.onText('答'); return { text: `答 [${h.blocks[2].id}]`, reasoning: '' } } }), settings, (e) => events.push(e))
  assert.equal(threads.list(h.id).length, 1, '0.3 notes appear as threads')
  const created = threads.create(h.id, { block: h.blocks[2].id, start: 0, end: 5, quote: 'word1' }, '这是什么？', true)
  assert.equal(created.messages.at(-1).state, 'streaming')
  await until(() => events.some((e) => e.type === 'done'))
  const request = calls.at(-1)
  assert.equal(request.parentLength, session.messages.length)
  assert.equal(JSON.stringify(request.history), JSON.stringify(session.messages), 'the thread sees the whole study')
  assert.match(request.user, /\[批注\] 位置：.*选中文字：「word1」\n问题：这是什么？/s)
  assert.equal(JSON.stringify(study.session(h.id).messages), JSON.stringify(session.messages))
  const done = threads.list(h.id).find((row) => row.id === created.id)
  assert.equal(done.messages.at(-1).state, 'done')
  assert.equal(done.messages.at(-1).meta.model, 'deepseek-flash')
  assert.ok(existsSync(join(h.root, h.id, 'threads.json')) && legacy.length === 0, 'migration writes threads.json and clears the old notes')
  // A follow-up carries the first exchange; another thread does not see it.
  threads.reply(h.id, created.id, '再说说', true)
  await until(() => events.filter((e) => e.type === 'done').length === 2)
  assert.deepEqual(calls.at(-1).history.slice(session.messages.length).map((m) => m.role), ['user', 'assistant'])
  const other = threads.create(h.id, null, '全文讲了什么？', true)
  await until(() => events.filter((e) => e.type === 'done').length === 3)
  assert.equal(calls.at(-1).history.length, session.messages.length)
  assert.match(calls.at(-1).user, /关于全文/)
  assert.throws(() => threads.edit(h.id, other.id, 'x'), /不能修改/)
  const file = join(h.root, h.id, 'threads.json')
  const withNative = JSON.parse(readFileSync(file, 'utf8')); withNative.threads[0].native = { engine: 'codex', model: 'm', threadId: 'old' }
  writeFileSync(file, JSON.stringify(withNative))
  threads.forgetSessions(h.id)
  const after = JSON.parse(readFileSync(file, 'utf8')).threads
  assert.ok(after.every((row) => !row.native) && after[0].messages.length === withNative.threads[0].messages.length, 'a restudy drops engine sessions but keeps messages')
  const stored = JSON.parse(readFileSync(join(h.root, h.id, 'threads.json'), 'utf8'))
  assert.ok(stored.threads.every((row) => !('native' in row) || row.native === undefined), 'stateless engines keep no native session')
})

test('asking before the study is done is refused', (t) => {
  const h = host(t)
  const threads = new Threads({ blocks: () => h.blocks, folder: () => join(h.root, h.id), exists: () => true, studied: () => false, legacyNotes: () => [], clearLegacyNotes: () => {} },
    new Study(h.study, fakeEngines(scriptedEngine().engine), settings), fakeEngines(scriptedEngine().engine), settings, () => {})
  assert.throws(() => threads.create(h.id, null, 'q', true), /完成 AI 学习/)
  assert.equal(threads.create(h.id, { block: h.blocks[2].id }, '只是笔记', false).messages.length, 1)
  assert.throws(() => threads.create(h.id, { block: 'b-nope' }, 'x', false), /无法定位/)
  writeFileSync(join(h.root, h.id, 'threads.json'), '{broken')
  assert.deepEqual(threads.list(h.id), [])
})
