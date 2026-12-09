// End-to-end check of AI study + one annotation thread on a real parsed article, outside Electron.
// Usage: node --import ./tests/resolve.mjs scripts/try-study.mjs <article-folder> [engine=codex|pi] [effort] [--plan]
// Copies the article's content.json into a temp folder, so the real library is not touched.
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBlocks } from '../src/shared/blocks.ts'
import { defaultSettings } from '../src/shared/settings.ts'
import { CodexEngine } from '../src/main/engines/codex.ts'
import { PiEngine } from '../src/main/engines/pi.ts'
import { Study } from '../src/main/study/index.ts'
import { estimateTokens, paperText, segments } from '../src/main/study/plan.ts'
import { Threads } from '../src/main/threads.ts'

const [source, engineId = 'codex', effort = 'low'] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const blocks = buildBlocks(JSON.parse(readFileSync(join(source, 'content.json'), 'utf8')))
const plan = segments(blocks)
console.log(`blocks ${blocks.length} · paper ≈${estimateTokens(paperText('x', blocks))} tokens · ${plan.length} segments: ${plan.map((s) => s.tokens).join(', ')}`)
if (process.argv.includes('--plan')) process.exit(0)

const root = mkdtempSync(join(tmpdir(), 'margin-try-'))
const id = 'f'.repeat(64)
mkdirSync(join(root, id)); copyFileSync(join(source, 'content.json'), join(root, id, 'content.json')); cpSync(join(source, 'images'), join(root, id, 'images'), { recursive: true })
const data = mkdtempSync(join(tmpdir(), 'margin-try-data-'))
const engine = engineId === 'pi' ? new PiEngine(() => ({ path: '', model: 'openai-codex/gpt-5.6-luna', effort }), data) : new CodexEngine(() => ({ path: '', model: '', effort }), join(data, 'work'))
const status = await engine.status(true)
console.log('engine', status.detail, status.models.find((m) => m.isDefault)?.id ?? status.models[0]?.id)
const model = engineId === 'pi' ? 'openai-codex/gpt-5.6-luna' : (status.models.find((m) => m.isDefault) ?? status.models[0]).id
const turns = []
const timed = { id: engineId, turn: async (input) => {
  const began = Date.now()
  const result = await engine.turn(input)
  turns.push({ ms: Date.now() - began, usage: result.usage, user: input.user.slice(0, 40).replace(/\n/g, ' ') })
  console.log(`  turn ${turns.length}: ${((Date.now() - began) / 1000).toFixed(1)} s · in ${result.usage?.input ?? '?'} (cached ${result.usage?.cached ?? 0}) out ${result.usage?.output ?? '?'} · ${turns.at(-1).user}`)
  return result
} }
const engines = { get: () => timed, options: async () => ({ model, effort, images: useImages }) }
const states = new Map()
const settings = () => ({ ...defaultSettings.ai, engine: engineId })
const assets = JSON.parse(readFileSync(join(source, 'content.json'), 'utf8')).assets
const figures = blocks.filter((b) => b.kind === 'figure').flatMap((b) => (b.panels ?? []).flatMap((p) => { const f = assets[p.src] ?? assets[p.src.replace(/^\.\//, '')]; return f ? [{ block: b.id, caption: (b.caption ?? '').slice(0, 160), path: join(source, 'images', f) }] : [] }))
const useImages = process.argv.includes('--images')
const study = new Study({ figures: () => figures, blocks: () => blocks, title: () => process.env.TITLE ?? 'Paper', folder: () => join(root, id), exists: () => true, state: (k) => states.get(k), setState: (k, v) => states.set(k, v) }, engines, settings)
const began = Date.now()
study.start(id)
while (!['done', 'failed', 'paused'].includes(states.get(id)?.status)) await new Promise((r) => setTimeout(r, 500))
const state = states.get(id)
console.log(`study ${state.status} in ${((Date.now() - began) / 1000).toFixed(0)} s · issues ${state.issues ?? 0} · ${state.detail ?? ''}`)
console.log('usage', JSON.stringify(state.usage))
const notes = study.notes(id)
console.log('notes: thread', notes?.thread.length, 'chars ·', notes?.sections.length, 'guides ·', notes?.glossary.length, 'terms ·', notes?.symbols.length, 'symbols')
console.log('guide sample:', notes?.sections[1]?.guide)
if (useImages) console.log('figures attached:', figures.length)
const translations = study.translations(id)
console.log('translated blocks', Object.keys(translations).length)
for (const block of blocks.filter((b) => b.kind === 'text').slice(2, 4)) console.log(`\n[${block.id}] ${block.text.slice(0, 160)}\n→ ${translations[block.id]?.slice(0, 160)}`)
if (state.status === 'done') {
  const anchor = blocks.find((b) => /sqrt|\\sqrt|scal/i.test(b.md) && b.kind === 'text') ?? blocks[10]
  const done = new Promise((resolve) => { threads = new Threads({ blocks: () => blocks, folder: () => join(root, id), exists: () => true, studied: () => true, legacyNotes: () => [], clearLegacyNotes: () => {} }, study, engines, settings, (e) => { if (e.type === 'done') resolve(e.thread) }) })
  var threads
  await new Promise((r) => setTimeout(r, 0))
  threads.create(id, { block: anchor.id, quote: anchor.text.slice(0, 80) }, process.env.QUESTION ?? '为什么这里要除以 √d_k？用一个小例子说明。', true)
  const thread = await done
  const answer = thread.messages.at(-1)
  console.log(`\nthread answer (${answer.state}, ${answer.meta?.ms} ms):\n${answer.text.slice(0, 900)}`)
}
engine.dispose?.()
console.log('\ndata in', root)
