import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { piStream } from '../src/main/pi.ts'
import { Chats } from '../src/main/chats.ts'
import { answerMarkdown, streamingText, unpackAnswer } from '../src/shared/workflows.ts'

const config = { piModel: 'openai-codex/test' }
const input = [{ role: 'system', content: 'Read only.' }, { role: 'user', content: 'Source \u2028 and formula' }]
const fake = `#!/usr/bin/env node
let buffer = '';
const emit = (record) => process.stdout.write(JSON.stringify(record) + '\\n');
for (const flag of ['--no-tools','--no-extensions','--no-mcp','--no-skills','--no-context-files','--no-session','--no-approve']) if (!process.argv.includes(flag)) process.exit(2);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  while (buffer.includes('\\n')) {
    const end = buffer.indexOf('\\n'); const r = JSON.parse(buffer.slice(0,end)); buffer = buffer.slice(end+1);
    if (r.type === 'get_state') emit({type:'response',id:r.id,success:true,data:{model:{provider:'openai-codex',id:'test'}}});
    if (r.type === 'prompt') {
      if (!r.message.includes('Source')) process.exit(3);
      emit({type:'response',id:r.id,success:true,data:{disposition:'started'}});
      const response = {type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'x\\u2028y [S1]'}};
      const frame = JSON.stringify(response) + '\\n';
      process.stdout.write(frame.slice(0,30)); process.stdout.write(frame.slice(30));
      if (process.argv.includes('wait')) continue;
      emit({type:'agent_end'});
      emit({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'$x$ [S1]'}]}});
      emit({type:'agent_settled',aborted:false});
    }
    if (r.type === 'abort') emit({type:'agent_settled',aborted:true});
  }
});
`
async function fixture(t, script = fake) {
  const root = await mkdtemp(join(tmpdir(), 'margin-pi-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const piPath = join(root, 'pi')
  await writeFile(piPath, script, { mode: 0o700 })
  return { root, piPath }
}

test('Pi RPC waits for settled, reconstructs split LF frames and uses authoritative final answer', { skip: process.platform === 'win32' }, async (t) => {
  const { root, piPath } = await fixture(t)
  const chunks = []
  const answer = await piStream({ ...config, piPath }, root, input, AbortSignal.timeout(3000), (delta) => chunks.push(delta.content))
  assert.deepEqual(chunks, ['x\u2028y [S1]'])
  assert.equal(answer.content, '$x$ [S1]')
  await assert.rejects(piStream({ piPath, piModel: 'openai-codex/other' }, root, input, AbortSignal.timeout(3000), () => assert.fail('cannot send to fallback')), /未启用指定模型/)
})

test('Pi RPC supports cancellation after output starts', { skip: process.platform === 'win32' }, async (t) => {
  const { root, piPath } = await fixture(t, fake.replace("process.argv.includes('wait')", 'true'))
  const stop = new AbortController()
  await assert.rejects(piStream({ ...config, piPath }, root, input, AbortSignal.any([stop.signal, AbortSignal.timeout(3000)]), () => stop.abort()), /已停止/)
  assert.equal(stop.signal.aborted, true)
})

test('structured cards validate section and inline sources, preserve markdown and suppress partial JSON', () => {
  const card = { title: '公式', sections: [{ label: '演算', markdown: '$x = 2$ [S1]', sources: ['S1'] }] }
  const text = `Summary.\n\n\`\`\`margin-card\n${JSON.stringify(card)}\n\`\`\``
  assert.deepEqual(unpackAnswer(text, new Set(['S1'])), { text: 'Summary.', card })
  assert.deepEqual(unpackAnswer(text, new Set(['S2'])), { text })
  assert.deepEqual(unpackAnswer(text.replace('[S1]', '[S9]'), new Set(['S1'])), { text: text.replace('[S1]', '[S9]') })
  assert.match(answerMarkdown(text, new Set(['S1'])), /\$x = 2\$/)
  assert.equal(streamingText(text.slice(0, -4)), 'Summary.')
})

test('project chats persist their paper and keep paper aliases stable when the paper changes', async (t) => {
  const { root } = await fixture(t)
  const chats = new Chats(join(root, 'chats'))
  const a = 'a'.repeat(64), b = 'b'.repeat(64)
  const resolve = () => ({ label: 'Test paper', text: 'Source' })
  const projectId = '4'.repeat(36)
  const chat = chats.create({ projectId, paperIds: [a] }, resolve)
  assert.deepEqual(chat.paperSlots, [a])
  chats.setPapers(chat.id, [b])
  chats.addTurn(chat.id, 'Explain', [], resolve, { modelId: 'tokenhub', tokenHubModel: 'glm-5.4' })
  const reopened = new Chats(join(root, 'chats')).get(chat.id)
  assert.equal(reopened.projectId, projectId)
  assert.deepEqual(reopened.paperIds, [b])
  assert.deepEqual(reopened.paperSlots, [a, b])
  assert.equal(reopened.messages[0].options.tokenHubModel, 'glm-5.4')
  assert.equal(reopened.messages[1].error, '应用关闭时回答被中断。')
  assert.throws(() => chats.setPapers(chat.id, ['../x']), /论文无效/)
})
