// M0 spike: Pi RPC with persistent sessions and forks, using the user's own Pi config (~/.pi/agent).
// Usage: node scripts/spike-pi.mjs [provider/model]
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const [provider, model] = (process.argv[2] ?? 'openai-codex/gpt-5.6-luna').split('/')
const safety = ['--no-tools', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve']
const dir = mkdtempSync(join(tmpdir(), 'margin-pi-'))
const cwd = mkdtempSync(join(tmpdir(), 'margin-pi-cwd-'))

function run(sessionArgs, text, thinking = 'low') {
  return new Promise((resolve) => {
    const args = ['--mode', 'rpc', ...safety, ...sessionArgs, '--session-dir', dir, '--provider', provider, '--model', model, '--thinking', thinking,
      '--system-prompt', 'You are Margin, a reading assistant. Answer in one short line.']
    const child = spawn('pi', args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    let answer = '', state, levels, tools = [], started = Date.now(), usage
    child.stderr.on('data', (d) => process.stderr.write(`[stderr] ${String(d).slice(0, 300)}`))
    const send = (o) => child.stdin.write(JSON.stringify(o) + '\n')
    createInterface({ input: child.stdout }).on('line', (line) => {
      let e; try { e = JSON.parse(line) } catch { return }
      if (e.type === 'response' && e.id === 'state') { state = e.data; send({ id: 'levels', type: 'get_available_thinking_levels' }) }
      else if (e.type === 'response' && e.id === 'levels') { levels = e.data; send({ id: 'prompt', type: 'prompt', message: text }) }
      else if (e.type === 'response' && e.id === 'prompt' && !e.success) { console.log('prompt rejected', JSON.stringify(e)); child.kill() }
      else if (e.type === 'message_update' && e.assistantMessageEvent?.type === 'text_delta') answer += e.assistantMessageEvent.delta
      else if (e.type === 'tool_execution_start') tools.push(e.toolName)
      else if (e.type === 'message_end' && e.message?.role === 'assistant') usage = e.message.usage
      else if (e.type === 'agent_settled') { child.stdin.end(); child.kill(); resolve({ answer, ms: Date.now() - started, sessionFile: state?.sessionFile, sessionId: state?.sessionId, model: state?.model?.id, thinking: state?.thinkingLevel, levels, tools, usage }) }
    })
    send({ id: 'state', type: 'get_state' })
  })
}

const a = await run([], 'Remember the code word: ZEBRA-42. Reply only with "noted".')
console.log('turn1', JSON.stringify(a))
const b = await run(['--fork', a.sessionFile], 'What was the code word? Reply with it only.')
console.log('turn2 (fork)', JSON.stringify(b))
const c = await run(['--session', a.sessionFile], 'Did I ask you anything after the code word? Reply yes or no.')
console.log('turn3 (original continues)', JSON.stringify({ answer: c.answer, sessionFile: c.sessionFile }))
console.log('session files', readdirSync(dir, { recursive: true }))
