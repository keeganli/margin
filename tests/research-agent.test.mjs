import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseToolAction, runResearchTools } from '../src/main/research-tools.ts'
import { conversationWindow, modelMessages } from '../src/main/chats.ts'

const id = 'a'.repeat(64)
const block = (key, text, kind = 'text') => ({ id: `b-${key}`, kind, text, md: text })
const input = { id, title: 'A fixture paper', blocks: [block('results', 'Results', 'heading'), block('time', 'Frozen tokenizer reduced CPU runtime by 12 ms.'), block('ref', 'External sources, excluded.', 'refs')], question: 'What is the tokenizer result?', explicit: [], limit: 3 }

test('tool calls use a strict allowlist: no filesystem, network, article selector, extra data or unchecked IDs', () => {
  assert.deepEqual(parseToolAction('{"tool":"paper_search","query":"tokenizer"}'), { tool: 'paper_search', query: 'tokenizer' })
  for (const raw of ['{"tool":"shell","command":"pwd"}', '{"tool":"paper_read","ids":["../secret"]}', '{"tool":"paper_outline","path":"~"}', '{"tool":"paper_search","query":"test","articleId":"other"}', '{"tool":"paper_read","ids":["b-a","b-b","b-c","b-d"]}', 'no valid action']) assert.equal(parseToolAction(raw), null)
})

test('the model can select a tool, receive a real result, verify the block and finish with an anchored reference', async () => {
  const actions = ['{"tool":"paper_search","query":"tokenizer"}', '{"tool":"paper_read","ids":["b-time"]}', '{"tool":"answer"}']
  const calls = []
  let i = 0
  const evidence = await runResearchTools(input, async (messages) => {
    const context = JSON.parse(messages[1].content)
    if (i === 1) assert.match(context.results[0].results[0].text, /12 ms/)
    if (i === 2) assert.equal(context.results[1].results[0].id, 'b-time')
    return actions[i++]
  }, new AbortController().signal, (name) => calls.push(name))
  assert.deepEqual(calls, ['paper_search', 'paper_read'])
  assert.deepEqual(evidence, [{ kind: 'block', articleId: id, blockId: 'b-time' }])
})

test('the loop is bounded, ignores unknown or excluded block IDs, and obeys abort', async () => {
  let count = 0
  const invalid = await runResearchTools(input, async () => { count++; return '{"tool":"paper_read","ids":["b-ref","b-other"]}' }, new AbortController().signal, () => {})
  assert.deepEqual(invalid, [])
  assert.equal(count, 2, 'repeated actions stop early')
  const stop = new AbortController()
  await assert.rejects(runResearchTools(input, async () => { stop.abort(); return '{"tool":"paper_outline"}' }, stop.signal, () => assert.fail('must not execute')), { name: 'AbortError' })
})

test('working memory keeps recent turns and the earlier user goal, without treating old assistant claims as facts', () => {
  const history = Array.from({ length: 12 }, (_, i) => [
    { id: `u${i}`, role: 'user', content: `User goal ${i}`, created: i }, { id: `a${i}`, role: 'assistant', content: `Assistant claim ${i}`, created: i },
  ]).flat()
  history.push({ id: 'last', role: 'user', content: 'What evidence?', created: 13 })
  const { memory, recent } = conversationWindow(history)
  assert.equal(recent.filter((row) => row.role === 'user').length, 8)
  assert.match(memory, /User goal 0/)
  assert.doesNotMatch(memory, /Assistant claim/)
  const sent = modelMessages(history, () => assert.fail('no refs'))
  assert.match(sent.at(-1).content, /当前对话更早的问题/)
  assert.doesNotMatch(sent.map((row) => row.content).join('\n'), /Assistant claim 0(?:\D|$)/)
})
