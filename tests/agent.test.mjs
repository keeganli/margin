import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runTool, toolSpecs, paperText } from '../src/main/agent/tools.ts'
import { runAgent } from '../src/main/agent/loop.ts'
import { buildContext, assistantMessages } from '../src/main/agent/context.ts'
import { streamStep, useFetch, ToolsRejected } from '../src/main/deepseek.ts'
import { Chats } from '../src/main/chats.ts'
import { applyEvent, anchorRegex } from '../src/shared/chat.ts'
import { defaultSettings } from '../src/shared/settings.ts'

const id = 'a'.repeat(64)
const block = (key, kind, text, extra = {}) => ({ id: `b-${key}`, kind, text, md: text, ...extra })
const blocks = [
  block('t', 'heading', 'StepPyr', { depth: 1 }),
  block('abs', 'heading', 'Abstract', { depth: 2 }),
  block('a1', 'text', 'We build an item-block pyramid over user interactions.', { page: 0 }),
  block('m', 'heading', '3 Method', { depth: 2 }),
  block('p', 'heading', '3.2 Item-Block Pyramid', { depth: 3 }),
  block('p1', 'text', 'The layer computes the block summary as follows.', { page: 3 }),
  block('eq', 'math', '$$ h_l = \\sum_i a_i x_i \\tag{3} $$', { page: 3 }),
  block('p2', 'text', 'where a_i is the attention weight of interaction i.', { page: 3 }),
  block('r', 'heading', '4 Results', { depth: 2 }),
  block('r1', 'text', 'Latency drops by 12 ms on the click log.', { page: 5 }),
  block('f', 'figure', '', { caption: 'Figure 2: Pyramid layers.', page: 4 }),
]
const paper = { alias: 'P1', id, title: 'StepPyr', blocks, notes: () => [{ id: 'n', block: 'b-p1', body: 'Check the pooling.' }] }

test('tools read sections, search, find numbered items and reject other papers or bad anchors', () => {
  assert.deepEqual(toolSpecs.map((row) => row.function.name), ['outline', 'read', 'search', 'find', 'read_notes'])
  const outline = runTool([paper], 'outline', '{"paper":"P1"}')
  assert.match(outline.output, /3\.2 Item-Block Pyramid \[P1:b-p\]/)
  const section = runTool([paper], 'read', '{"paper":"p1","from":"P1:b-p"}')
  assert.match(section.output, /\[P1:b-eq\] p\.4/)
  assert.doesNotMatch(section.output, /Latency/, 'reading a section stops at its end')
  assert.deepEqual(section.hits.map((hit) => hit.blockId), ['b-p', 'b-p1', 'b-eq', 'b-p2'])
  const search = runTool([paper], 'search', '{"paper":"P1","query":"latency click"}')
  assert.equal(search.hits[0].blockId, 'b-r1')
  const formula = runTool([paper], 'find', '{"paper":"P1","kind":"equation","number":"3"}')
  assert.match(formula.output, /attention weight/)
  assert.match(formula.summary, /第 4 页/)
  assert.match(runTool([paper], 'find', '{"paper":"P1","kind":"figure","number":"2"}').output, /Pyramid layers/)
  assert.match(runTool([paper], 'find', '{"paper":"P1","kind":"table","number":"9"}').output, /没有找到表/)
  assert.match(runTool([paper], 'read_notes', '{"paper":"P1"}').output, /\[P1:b-p1\] 用户笔记：Check the pooling/)
  assert.throws(() => runTool([paper], 'read', '{"paper":"P2"}'), /没有论文 P2/)
  assert.throws(() => runTool([paper], 'read', '{"paper":"P1","from":"../etc"}'), /格式不对/)
  assert.throws(() => runTool([paper], 'shell', '{"paper":"P1"}'), /没有工具/)
  assert.throws(() => runTool([paper], 'read', 'not json'), /JSON/)
})

test('long sections are paged with a cursor that stays inside the section', () => {
  const long = Array.from({ length: 40 }, (_, i) => block(`x${i}`, 'text', 'word '.repeat(600)))
  const big = { ...paper, blocks: [block('h', 'heading', 'Long', { depth: 2 }), ...long, block('z', 'heading', 'Next', { depth: 2 }), block('z1', 'text', 'outside')] }
  const first = runTool([big], 'read', '{"paper":"P1","from":"b-h"}')
  const cursor = /cursor="([^"]+)"/.exec(first.output)[1]
  assert.match(cursor, /~b-z$/)
  let output = first.output, next = cursor
  for (let i = 0; i < 20 && next; i++) {
    const page = runTool([big], 'read', JSON.stringify({ paper: 'P1', cursor: next }))
    output += page.output
    next = /cursor="([^"]+)"/.exec(page.output)?.[1]
  }
  assert.match(output, /b-x39/)
  assert.doesNotMatch(output, /outside/)
})

test('the agent loop runs tools, feeds results back and streams parts in order', async () => {
  const seen = []
  const steps = [
    { content: '先查一下。', reasoning: 'need eq', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'find', arguments: '{"paper":"P1","kind":"equation","number":"3"}' } }], usage: { input: 100, output: 10, cached: 80 } },
    { content: '公式 (3) 是加权求和 [P1:b-eq]。', reasoning: '', toolCalls: [], usage: { input: 150, output: 20 } },
  ]
  let message = { id: 'r', role: 'assistant', content: '', created: 0, parts: [] }
  const result = await runAgent({
    messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'q' }], tools: toolSpecs,
    step: async (messages, tools, signal, onDelta) => {
      seen.push(messages.map((row) => row.role))
      const next = steps[seen.length - 1]
      if (next.reasoning) onDelta({ reasoning: next.reasoning })
      onDelta({ content: next.content })
      return next
    },
    execute: (name, args) => runTool([paper], name, args),
    emit: (event) => { message = applyEvent(message, event) }, signal: new AbortController().signal,
  })
  assert.deepEqual(seen, [['system', 'user'], ['system', 'user', 'assistant', 'tool']])
  assert.equal(result.steps, 2)
  assert.deepEqual(result.usage, { input: 250, output: 30, cached: 80 })
  assert.deepEqual(message.parts.map((part) => part.type), ['reasoning', 'text', 'tool', 'text'])
  assert.equal(message.parts[2].state, 'done')
  assert.match(message.parts[2].output, /attention weight/)
  // The saved reply replays as the same step structure for the next turn.
  const replay = assistantMessages({ ...message, content: '' })
  assert.deepEqual(replay.map((row) => row.role), ['assistant', 'tool', 'assistant'])
  assert.equal(replay[0].tool_calls[0].id, replay[1].tool_call_id)
  assert.deepEqual([...'公式 [P1:b-eq, P1:b-p2]'.matchAll(anchorRegex)].map((m) => m[1]), ['P1:b-eq, P1:b-p2'])
})

test('the loop stops at the step limit, survives tool errors, falls back without tools and obeys abort', async () => {
  const call = { id: 'x', type: 'function', function: { name: 'search', arguments: '{"paper":"P9","query":"a"}' } }
  let offered = []
  let message = { id: 'r', role: 'assistant', content: '', created: 0, parts: [] }
  const limited = await runAgent({ messages: [{ role: 'user', content: 'q' }], tools: toolSpecs, maxSteps: 3,
    step: async (messages, tools, signal, onDelta, choice) => { offered.push(choice); return { content: choice === 'none' ? 'done' : '', reasoning: '', toolCalls: [{ ...call, id: `x${offered.length}` }] } },
    execute: (name, args) => runTool([paper], name, args), emit: (event) => { message = applyEvent(message, event) }, signal: new AbortController().signal })
  assert.deepEqual(offered, ['auto', 'auto', 'none'])
  assert.equal(limited.stopped, 'limit')
  assert.ok(message.parts.filter((part) => part.type === 'tool').every((part) => part.state === 'error' && /没有论文 P9/.test(part.error)))

  let tries = 0
  const fallback = await runAgent({ messages: [{ role: 'user', content: 'q' }], tools: toolSpecs,
    step: async (messages, tools) => { tries++; if (tools) throw new ToolsRejected('400'); return { content: 'ok', reasoning: '', toolCalls: [] } },
    execute: () => { throw new Error('unused') }, emit: () => {}, signal: new AbortController().signal })
  assert.equal(tries, 2)
  assert.equal(fallback.noTools, true)

  const controller = new AbortController()
  controller.abort()
  await assert.rejects(runAgent({ messages: [], tools: toolSpecs, step: async () => ({ content: '', reasoning: '', toolCalls: [] }), execute: () => {}, emit: () => {}, signal: controller.signal }))
})

test('context inlines papers that fit, digests the rest and keeps the system prefix stable across turns', () => {
  const resolve = () => ({ label: 'x', text: 'x' })
  const history = [{ id: '1', role: 'user', content: '金字塔是什么？', created: 1 }]
  const wide = buildContext({ papers: [paper], history, resolve, window: 262144 })
  assert.deepEqual(wide.inline, ['P1'])
  assert.match(wide.messages[0].content, /全文已附/)
  assert.ok(wide.messages[0].content.includes(paperText(paper)))
  const huge = { ...paper, alias: 'P2', blocks: [...blocks, ...Array.from({ length: 400 }, (_, i) => block(`y${i}`, 'text', 'token '.repeat(400)))] }
  const narrow = buildContext({ papers: [paper, huge], history, resolve, window: 262144 })
  assert.deepEqual(narrow.inline, ['P1'])
  assert.match(narrow.messages[0].content, /P2《StepPyr》（篇幅超出上下文，仅附目录和摘要/)
  const later = buildContext({ papers: [paper], resolve, window: 262144, history: [...history, { id: '2', role: 'assistant', content: 'A', created: 2 }, { id: '3', role: 'user', content: '接着讲', created: 3 }] })
  assert.equal(later.messages[0].content, wide.messages[0].content)
  assert.deepEqual(later.messages.map((row) => row.role), ['system', 'user', 'assistant', 'user'])
})

test('context shortens old tool output, then drops the oldest turns, when history outgrows the window', () => {
  const resolve = () => ({ label: 'x', text: 'x' })
  const tool = (n) => ({ type: 'tool', id: `t${n}`, name: 'read', args: { paper: 'P1' }, state: 'done', summary: `第 ${n} 节`, output: 'long '.repeat(60000) })
  const turn = (n) => [{ id: `u${n}`, role: 'user', content: `q${n}`, created: n }, { id: `a${n}`, role: 'assistant', content: `a${n}`, created: n, parts: [tool(n), { type: 'text', text: `a${n}` }] }]
  const history = [...turn(1), ...turn(2), ...turn(3), { id: 'u4', role: 'user', content: 'q4', created: 4 }]
  const context = buildContext({ papers: [paper], history, resolve, window: 262144 })
  const tools = context.messages.filter((row) => row.role === 'tool')
  assert.ok(tools.length >= 1 && tools.length <= 3)
  assert.match(tools[0].content, /已从上下文省略：第 \d 节/)
  assert.equal(context.messages.at(-1).content, 'q4')
  assert.ok(context.tokens <= context.budget)
})

test('streamStep assembles tool calls split across chunks and reads usage and cache hits', async () => {
  const chunks = [
    { choices: [{ delta: { reasoning_content: 'look' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'sea', arguments: '{"paper":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'rch', arguments: '"P1","query":"x"}' } }] } }] },
    { choices: [], usage: { prompt_tokens: 900, completion_tokens: 30, prompt_cache_hit_tokens: 640 } },
  ]
  let body
  useFetch(async (url, init) => {
    body = JSON.parse(init.body)
    return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
  })
  const result = await streamStep(defaultSettings.model, 'sk-test', [{ role: 'user', content: 'q' }], new AbortController().signal, () => {}, { tools: toolSpecs })
  assert.equal(body.tools.length, 5)
  assert.equal(body.tool_choice, 'auto')
  assert.deepEqual(result.toolCalls, [{ id: 'call_1', type: 'function', function: { name: 'search', arguments: '{"paper":"P1","query":"x"}' } }])
  assert.deepEqual(result.usage, { input: 900, output: 30, cached: 640 })
  assert.equal(result.reasoning, 'look')

  useFetch(async () => new Response(JSON.stringify({ error: { message: 'tools not supported' } }), { status: 400 }))
  await assert.rejects(streamStep({ ...defaultSettings.model, backend: 'tokenhub' }, 'k', [], new AbortController().signal, () => {}, { tools: toolSpecs }), ToolsRejected)
})

test('switching or clearing the paper cuts the history the model sees; keeping the same paper does not', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'margin-forget-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const a = 'a'.repeat(64), b = 'b'.repeat(64)
  const resolve = () => ({ label: 'x', text: 'x' })
  const chats = new Chats(join(root, 'chats'))
  const chat = chats.create({ paperIds: [a] }, resolve)
  chats.addTurn(chat.id, 'q1', [], resolve)
  chats.get(chat.id).messages.push({ id: 'x', role: 'assistant', content: 'StepPyr answer', created: 1 })
  chats.setPapers(chat.id, [a])
  assert.equal(chats.get(chat.id).forgetBefore, undefined)
  chats.setPapers(chat.id, [b])
  assert.equal(chats.get(chat.id).forgetBefore, chats.get(chat.id).messages.length)
  assert.throws(() => chats.setPapers(chat.id, [a, b]), /只能读一篇/)
})

test('chats saved by v0.2.7 adopt their last paper and replay without parts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'margin-agent-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'chats'))
  const chatId = '1'.repeat(8) + '-1111-1111-1111-' + '1'.repeat(12)
  await writeFile(join(root, 'chats', `${chatId}.json`), JSON.stringify({ id: chatId, title: 'old', updated: 1, messages: [
    { id: 'u', role: 'user', content: 'q', created: 1, options: { paperId: id } },
    { id: 'a', role: 'assistant', content: 'old answer', reasoning: 'r', created: 2 },
  ] }))
  const chat = new Chats(join(root, 'chats')).get(chatId)
  assert.deepEqual(chat.paperIds, [id])
  assert.deepEqual(chat.paperSlots, [id])
  assert.deepEqual(assistantMessages(chat.messages[1]), [{ role: 'assistant', content: 'old answer' }])
})

test('answers keep the text after the last tool call and resolve each cited anchor once', async () => {
  const { answerText, citedSources } = await import('../src/main/agent/citations.ts')
  const parts = [{ type: 'text', text: '我先查一下。' }, { type: 'tool', id: 't', name: 'find', args: {}, state: 'done' }, { type: 'text', text: '是加权求和 [P1:b-eq, P2:b-x]，见 [P1:b-eq]。' }]
  assert.equal(answerText(parts), '是加权求和 [P1:b-eq, P2:b-x]，见 [P1:b-eq]。')
  assert.equal(answerText([{ type: 'text', text: 'only' }]), 'only')
  const calls = []
  const sources = citedSources({ paperSlots: [id, 'b'.repeat(64)] }, parts, (articleId, blockId, sourceId) => { calls.push(sourceId); return blockId === 'b-eq' ? { id: sourceId, ref: { kind: 'block', articleId, blockId }, label: 'Eq' } : undefined })
  assert.deepEqual(calls, ['P1:b-eq', 'P2:b-x'])
  assert.deepEqual(sources.map((row) => row.id), ['P1:b-eq'])
  assert.deepEqual(citedSources({ paperSlots: [] }, parts, () => { throw new Error('no lookup for unknown aliases') }), [])
})

test('a chat that once read P2 never replays P2 tool calls once only P1 is attached', () => {
  const resolve = () => ({ label: 'x', text: 'x' })
  const toolPart = (id, args, state, output, error) => ({ type: 'tool', id, name: 'find', args, state, output, error, summary: 'x' })
  const history = [
    { id: 'u1', role: 'user', content: '金字塔是什么？', created: 1 },
    { id: 'a1', role: 'assistant', content: 'P1 的金字塔说明。', created: 2, parts: [toolPart('t1', { paper: 'P1', kind: 'equation', number: '2' }, 'done', '公式 (2) 内容'), { type: 'text', text: 'P1 的金字塔说明。' }] },
    { id: 'u2', role: 'user', content: '公式二讲一下', created: 3 },
    { id: 'a2', role: 'assistant', content: '', created: 4, error: '工具失败', parts: [toolPart('t2', { paper: 'P2', kind: 'equation', number: '2' }, 'error', undefined, '没有论文 P2'), toolPart('t3', { paper: 'P2' }, 'error', undefined, '没有论文 P2')] },
    { id: 'u3', role: 'user', content: '公式二讲一下', created: 5 },
  ]
  const papers = [{ alias: 'P1', id, title: 'GAMER', blocks, notes: () => [] }]
  const { messages } = buildContext({ papers, history, resolve, window: 262144 })
  const serialized = JSON.stringify(messages)
  assert.doesNotMatch(serialized, /"paper\\":\\"P2/, 'no replayed call names P2')
  assert.doesNotMatch(serialized, /没有论文 P2/, 'no replayed error about P2')
  assert.match(serialized, /公式 \(2\) 内容/, 'the readable P1 call is still replayed')
  assert.equal(messages.at(-1).content, '公式二讲一下')
})
