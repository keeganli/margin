// M0 spike: drive `codex app-server` over stdio JSON-RPC the way Margin's CodexEngine will.
// Usage: node scripts/spike-codex.mjs   (uses the local Codex login; sends two tiny prompts)
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const overrides = [
  'project_doc_max_bytes=0', 'mcp_servers={}', 'features.apps=false', 'features.hooks=false',
  'features.browser_use=false', 'features.computer_use=false', 'features.image_generation=false', 'web_search="disabled"',
]
const child = spawn('codex', ['app-server', ...overrides.flatMap((o) => ['-c', o])], { stdio: ['pipe', 'pipe', 'pipe'] })
child.stderr.on('data', (d) => process.stderr.write(`[stderr] ${d}`))
const pending = new Map()
const seen = []
let nextId = 1
const listeners = new Set()
createInterface({ input: child.stdout }).on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { console.log('[non-json]', line.slice(0, 200)); return }
  if (msg.id !== undefined && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result); return }
  if (msg.id !== undefined && msg.method) { console.log('[server request]', msg.method, JSON.stringify(msg.params).slice(0, 300)); child.stdin.write(JSON.stringify({ id: msg.id, error: { code: -32601, message: 'denied by Margin' } }) + '\n'); return }
  if (msg.method) { seen.push(msg.method); for (const l of listeners) l(msg) }
})
const call = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++; pending.set(id, { resolve, reject })
  child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
  setTimeout(() => pending.has(id) && (pending.delete(id), reject(new Error(`${method} timed out`))), 60_000)
})
const notify = (method, params) => child.stdin.write(JSON.stringify({ method, ...(params ? { params } : {}) }) + '\n')

async function turn(threadId, text, effort) {
  let answer = '', reasoning = '', items = []
  const done = new Promise((resolve) => {
    const l = (m) => {
      const p = m.params ?? {}
      if (p.threadId && p.threadId !== threadId) return
      if (m.method === 'item/agentMessage/delta') answer += p.delta ?? ''
      if (m.method === 'item/reasoning/textDelta' || m.method === 'item/reasoning/summaryTextDelta') reasoning += p.delta ?? ''
      if (m.method === 'item/started') items.push(p.item?.type)
      if (m.method === 'thread/tokenUsage/updated') console.log('  usage', JSON.stringify(p.tokenUsage ?? p).slice(0, 300))
      if (m.method === 'turn/completed') { listeners.delete(l); resolve(p) }
    }
    listeners.add(l)
  })
  const started = Date.now()
  const res = await call('turn/start', { threadId, input: [{ type: 'text', text }], ...(effort ? { effort } : {}) })
  const end = await done
  return { turnId: res.turn?.id, answer, reasoning: reasoning.slice(0, 200), items, ms: Date.now() - started, status: end.turn?.status, error: end.turn?.error }
}

try {
  const init = await call('initialize', { clientInfo: { name: 'margin', title: 'Margin', version: '0.4.0-spike' }, capabilities: { experimentalApi: true } })
  console.log('initialize', JSON.stringify(init).slice(0, 300))
  notify('initialized')
  const account = await call('account/read', {})
  console.log('account', JSON.stringify({ type: account.account?.type, plan: account.account?.planType, requiresOpenaiAuth: account.requiresOpenaiAuth }))
  const models = await call('model/list', {})
  console.log('models', models.data.map((m) => `${m.id}${m.isDefault ? '*' : ''}[${m.supportedReasoningEfforts.map((e) => e.reasoningEffort ?? e.effort ?? JSON.stringify(e)).join('/')}] default=${m.defaultReasoningEffort}`).join('  '))
  const cwd = mkdtempSync(join(tmpdir(), 'margin-codex-'))
  const started = await call('thread/start', {
    cwd, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: false, serviceName: 'margin',
    baseInstructions: 'You are Margin, a reading assistant. You have no tools. Never run commands or read files. Answer in one short line.',
  })
  const threadId = started.thread.id
  console.log('thread/start', JSON.stringify({ threadId, model: started.model, effort: started.reasoningEffort, sandbox: started.sandbox, instructionSources: started.instructionSources }))
  const t1 = await turn(threadId, 'Remember the code word: ZEBRA-42. Reply only with "noted".', 'low')
  console.log('turn1', JSON.stringify(t1))
  const forked = await call('thread/fork', { threadId, lastTurnId: t1.turnId, cwd, sandbox: 'read-only', approvalPolicy: 'never' })
  const forkId = forked.thread.id
  console.log('fork', forkId, 'instructionSources', JSON.stringify(forked.instructionSources))
  const t2 = await turn(forkId, 'What was the code word? Reply with it only.', 'low')
  console.log('turn2 (fork)', JSON.stringify(t2))
  const t3 = await turn(threadId, 'List the files in the current directory.', 'low')
  console.log('turn3 (tool bait)', JSON.stringify(t3))
  console.log('notifications seen', [...new Set(seen)].join(', '))
} catch (error) {
  console.error('FAILED', error.message)
} finally {
  child.kill()
}
