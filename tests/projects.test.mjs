import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Projects } from '../src/main/projects.ts'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'margin-projects-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const library = new Set(['paper-a', 'paper-b'])
  const open = () => new Projects(join(dir, 'projects.json'), (id) => library.has(id))
  return { store: open(), open, library }
}

test('projects persist, share library articles without duplication, and can be edited or deleted', async (t) => {
  const { store, open, library } = await fixture(t)
  const a = store.save({ name: '  Reading group  ', articleIds: ['paper-b', 'paper-a', 'paper-b'] })
  const b = store.save({ name: 'Second project', articleIds: ['paper-a'] })
  assert.equal(a.name, 'Reading group')
  assert.deepEqual(a.articleIds, ['paper-b', 'paper-a'])
  const reopened = open()
  assert.deepEqual(reopened.list(), [b, a])
  reopened.save({ name: 'Renamed', articleIds: ['paper-a'] }, a.id)
  reopened.remove(b.id)
  assert.deepEqual(open().list(), [{ ...a, name: 'Renamed', articleIds: ['paper-a'] }])
  assert.deepEqual([...library], ['paper-a', 'paper-b'])
})

test('project membership rejects unknown entries and drops deleted library articles', async (t) => {
  const { store, open, library } = await fixture(t)
  assert.throws(() => store.save({ name: ' ', articleIds: [] }), /项目名称/)
  assert.throws(() => store.save({ name: 'Unknown', articleIds: ['no-entry'] }), /文库/)
  assert.throws(() => store.save({ name: 'Unknown', articleIds: [] }, 'missing'), /找不到/)
  const a = store.save({ name: 'Reading group', articleIds: ['paper-a', 'paper-b'] })
  library.delete('paper-a')
  store.detachArticle('paper-a')
  library.add('paper-a')
  assert.deepEqual(open().list(), [{ ...a, articleIds: ['paper-b'] }])
})
