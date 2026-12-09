import assert from 'node:assert/strict'
import test from 'node:test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexEngine } from '../src/main/engines/codex.ts'
import { findExecutable, parseShellEnv } from '../src/main/engines/detect.ts'
import { PiEngine } from '../src/main/engines/pi.ts'
import { EngineFatal, rebuildPrompt } from '../src/main/engines/types.ts'

const dir = mkdtempSync(join(tmpdir(), 'margin-engines-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const io = () => ({ signal: new AbortController().signal, onText: () => {}, onReasoning: () => {} })
const lines = (file) => { try { return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) } catch { return [] } }

/** A stand-in for `codex app-server`: logs argv and every request, answers like codex-cli 0.172. */
const codexLog = join(dir, 'codex.log')
const codex = join(dir, 'codex')
writeFileSync(codex, `#!${process.execPath}
const fs = require('node:fs'), log = (o) => fs.appendFileSync(${JSON.stringify(codexLog)}, JSON.stringify(o) + '\\n')
if (process.argv.includes('--version')) { console.log('codex-cli 0.172.0'); process.exit(0) }
log({ argv: process.argv.slice(2) })
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
let buffer = ''
process.stdin.on('end', () => process.exit(0))
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let at
  while ((at = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, at); buffer = buffer.slice(at + 1)
    if (!line.trim()) continue
    const m = JSON.parse(line)
    if (m.id === undefined) continue
    log({ method: m.method, params: m.params })
    const p = m.params || {}
    const reply = (result) => send({ id: m.id, result })
    if (m.method === 'initialize') reply({})
    else if (m.method === 'config/read') reply({ config: { mcp_servers: { 'my-server': { enabled: !process.argv.includes('mcp_servers.my-server.enabled=false') } } } })
    else if (m.method === 'account/read') reply({ account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: true })
    else if (m.method === 'model/list') reply({ data: [{ id: 'm1', displayName: 'M1', isDefault: true, inputModalities: ['text', 'image'], supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }, { id: 'm2', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }] })
    else if (m.method === 'thread/start') reply({ thread: { id: 't-new' } })
    else if (m.method === 'thread/fork') reply({ thread: { id: 't-fork' } })
    else if (m.method === 'thread/resume') reply({ thread: { id: p.threadId } })
    else if (m.method === 'turn/interrupt') { reply({}); send({ method: 'turn/completed', params: { threadId: p.threadId, turn: { id: p.turnId, status: 'interrupted' } } }) }
    else if (m.method === 'turn/start') {
      const id = 'turn-' + Math.random().toString(36).slice(2, 7), threadId = p.threadId
      reply({ turn: { id } })
      const note = (method, params) => send({ method, params: { threadId, ...params } })
      if (p.input[0].text.includes('TOOL')) { note('item/started', { item: { type: 'commandExecution' } }); continue }
      note('item/started', { item: { type: 'agentMessage' } })
      note('item/reasoning/textDelta', { delta: 'hmm' })
      note('item/agentMessage/delta', { delta: 'Hi' })
      note('item/completed', { item: { type: 'agentMessage', text: 'Hi there' } })
      note('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 14000, cachedInputTokens: 13000, outputTokens: 9 } } })
      note('turn/completed', { turn: { id, status: 'completed' } })
    } else send({ id: m.id, error: { message: 'unknown' } })
  }
})
`)
chmodSync(codex, 0o755)

test('Codex engine: status, start with Margin instructions, fork from the study, reuse its own thread', async (t) => {
  const engine = new CodexEngine(() => ({ path: codex, model: '', effort: '' }), join(dir, 'work'))
  t.after(() => engine.dispose())
  const status = await engine.status(true)
  assert.equal(status.available, true, status.detail)
  assert.match(status.detail, /codex-cli 0.172.0 · ChatGPT plus/)
  assert.deepEqual(status.models, [{ id: 'm1', label: 'M1', isDefault: true, efforts: ['low', 'high'], images: true }, { id: 'm2', label: 'm2', isDefault: undefined, efforts: ['low'], images: false }], 'no modality list means no images')
  const launches = lines(codexLog).filter((row) => row.argv?.[0] === 'app-server')
  assert.equal(launches.length, 2, 'relaunched once to switch off user MCP servers')
  for (const flag of ['project_doc_max_bytes=0', 'features.plugins=false', 'features.apps=false']) assert.ok(launches[0].argv.includes(flag), flag)
  assert.ok(launches[1].argv.includes('mcp_servers.my-server.enabled=false'))

  const options = { model: 'm1', effort: 'high' }
  const history = [{ role: 'user', content: 'paper' }, { role: 'assistant', content: 'notes' }]
  const first = await engine.turn({ system: 'MARGIN SYSTEM', history, user: 'q1', images: ['/figs/a.jpg'], options: { ...options, images: true }, io: io() })
  assert.equal(first.text, 'Hi there')
  assert.equal(first.reasoning, 'hmm')
  assert.deepEqual(first.usage, { input: 14000, output: 9, cached: 13000 })
  assert.equal(first.native.threadId, 't-new')
  const start = lines(codexLog).find((row) => row.method === 'thread/start').params
  assert.equal(start.baseInstructions, 'MARGIN SYSTEM')
  assert.equal(start.sandbox, 'read-only')
  assert.equal(start.approvalPolicy, 'never')
  const firstTurn = lines(codexLog).filter((row) => row.method === 'turn/start')[0].params
  assert.equal(firstTurn.input[0].text, rebuildPrompt(history, 'q1'), 'a new thread is rebuilt from the transcript')
  assert.equal(firstTurn.effort, 'high')
  assert.deepEqual(firstTurn.input[1], { type: 'localImage', path: '/figs/a.jpg' }, 'figures go as local images')

  const forked = await engine.turn({ system: 'MARGIN SYSTEM', history: [...history, { role: 'user', content: 'old q' }, { role: 'assistant', content: 'old a' }], user: 'q2', parent: first.native, parentLength: 2, options, io: io() })
  const fork = lines(codexLog).find((row) => row.method === 'thread/fork').params
  assert.equal(fork.threadId, 't-new')
  assert.equal(fork.lastTurnId, first.native.lastTurnId)
  assert.equal(forked.native.threadId, 't-fork')
  assert.match(lines(codexLog).filter((row) => row.method === 'turn/start').at(-1).params.input[0].text, /old q[\s\S]*q2$/, 'messages after the fork point are resent')

  await engine.turn({ system: 'MARGIN SYSTEM', history: [], user: 'q3', native: forked.native, options, io: io() })
  assert.equal(lines(codexLog).filter((row) => row.method === 'thread/fork').length, 1)
  assert.equal(lines(codexLog).filter((row) => row.method === 'turn/start').at(-1).params.input[0].text, 'q3')
  assert.equal(lines(codexLog).filter((row) => row.method === 'turn/start').at(-1).params.threadId, 't-fork')

  // A different model cannot reuse the thread: it starts over from the transcript.
  await engine.turn({ system: 'S', history: [], user: 'q4', native: { ...forked.native, model: 'other' }, options, io: io() })
  assert.equal(lines(codexLog).filter((row) => row.method === 'thread/start').length, 2)

  await assert.rejects(engine.turn({ system: 'S', history: [], user: 'use a TOOL', options, io: io() }), (e) => e instanceof EngineFatal && /工具/.test(e.message))
  assert.ok(lines(codexLog).some((row) => row.method === 'turn/interrupt'), 'a tool item interrupts the turn')
})

/** A stand-in for `pi --mode rpc`. */
const piLog = join(dir, 'pi.log')
const pi = join(dir, 'pi')
writeFileSync(pi, `#!${process.execPath}
const fs = require('node:fs'), argv = process.argv.slice(2)
if (argv.includes('--list-models')) { console.log('provider  model  context  max-out  thinking  images'); console.log('p  m  272K  128K  yes  yes'); console.log('p  small  128K  8K  no  no'); process.exit(0) }
if (argv.includes('--version')) { console.log('1.7.0'); process.exit(0) }
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
let buffer = ''
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let at
  while ((at = buffer.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1)
    const fork = argv[argv.indexOf('--fork') + 1], own = argv[argv.indexOf('--session') + 1]
    const file = argv.includes('--session') ? own : argv.includes('--fork') ? fork + '.fork' : '/sessions/new.jsonl'
    if (m.type === 'get_state') send({ type: 'response', id: 'state', success: true, data: { model: { provider: 'p', id: 'm' }, sessionFile: file } })
    if (m.type === 'prompt') {
      fs.appendFileSync(${JSON.stringify(piLog)}, JSON.stringify({ argv, message: m.message }) + '\\n')
      send({ type: 'response', id: 'prompt', success: true, data: { disposition: 'started' } })
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'ok' } })
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'ok!' }], usage: { input: 10, output: 2, cacheRead: 90 } } })
      send({ type: 'agent_settled' })
    }
  }
})
`)
chmodSync(pi, 0o755)

test('Pi engine: models from the CLI, sessions as files, forks for threads, tools off', async () => {
  const engine = new PiEngine(() => ({ path: pi, model: 'p/m', effort: '' }), join(dir, 'data'))
  const status = await engine.status(true)
  assert.equal(status.available, true)
  assert.deepEqual(status.models.map((m) => [m.id, m.efforts.at(-1)]), [['p/m', 'max'], ['p/small', 'off']])
  const options = { model: 'p/m', effort: 'max' }
  const first = await engine.turn({ system: 'SYS', history: [{ role: 'user', content: 'paper' }], user: 'q', options, io: io() })
  assert.equal(first.text, 'ok!')
  assert.deepEqual(first.native, { engine: 'pi', model: 'p/m', sessionFile: '/sessions/new.jsonl' })
  assert.deepEqual(first.usage, { input: 100, output: 2, cached: 90 })
  let call = lines(piLog).at(-1)
  for (const flag of ['--no-tools', '--no-extensions', '--no-mcp', '--no-context-files']) assert.ok(call.argv.includes(flag), flag)
  assert.equal(call.argv[call.argv.indexOf('--thinking') + 1], 'max')
  assert.equal(call.argv[call.argv.indexOf('--system-prompt') + 1], 'SYS')
  assert.ok(!call.argv.includes('--fork') && !call.argv.includes('--session'))
  assert.match(call.message, /paper[\s\S]*q$/)
  const forked = await engine.turn({ system: 'SYS', history: [], user: 'thread q', parent: first.native, options, io: io() })
  call = lines(piLog).at(-1)
  assert.equal(call.argv[call.argv.indexOf('--fork') + 1], '/sessions/new.jsonl')
  assert.equal(call.message, 'thread q')
  await engine.turn({ system: 'SYS', history: [], user: 'again', native: forked.native, options, io: io() })
  call = lines(piLog).at(-1)
  assert.equal(call.argv[call.argv.indexOf('--session') + 1], '/sessions/new.jsonl.fork')
  await assert.rejects(engine.turn({ system: 'SYS', history: [], user: 'x', options: { model: 'bad', effort: '' }, io: io() }), /选择 Pi 模型/)
})

test('agent detection reads the login-shell environment and honours explicit paths', async () => {
  const output = Buffer.from('motd noise\0__MARGIN_ENV_START__\0PATH=/a:/b\0HOME=/h\0__MARGIN_ENV_END__\0')
  assert.deepEqual(parseShellEnv(output), { PATH: '/a:/b', HOME: '/h' })
  assert.equal(parseShellEnv('no markers'), null)
  assert.equal(await findExecutable('codex', codex), codex)
  const plain = join(dir, 'not-executable'); writeFileSync(plain, ''); chmodSync(plain, 0o644)
  assert.equal(await findExecutable('codex', plain), null)
})
