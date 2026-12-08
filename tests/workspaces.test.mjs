import assert from 'node:assert/strict'
import { test } from 'node:test'
import { closeTab, focusTab, initialLayout, libraryWorkspace, moveTab, normalizeLayout, openTab, pruneLayout, tabKey } from '../src/shared/workspaces.ts'

const project = '11111111-1111-1111-1111-111111111111'
const other = '22222222-2222-2222-2222-222222222222'
const a = { kind: 'article', id: 'a'.repeat(64) }
const b = { kind: 'article', id: 'b'.repeat(64) }
const chat = { kind: 'article', id: 'c'.repeat(64) }
const stale = { kind: 'chat', id: '33333333-3333-3333-3333-333333333333' }

test('workspaces keep separate, restorable tab strips and reuse open item tabs', () => {
  let state = openTab(initialLayout, project, a)
  state = openTab(state, project, b)
  state = openTab(state, project, a)
  state = openTab(state, other, a)
  state = openTab(state, other, chat)
  assert.deepEqual(state.buckets[project], { tabs: [a, b], active: tabKey(a) })
  assert.deepEqual(state.buckets[other], { tabs: [a, chat], active: tabKey(chat) })
  assert.equal(normalizeLayout(JSON.parse(JSON.stringify(state))).active, other)
  assert.deepEqual(normalizeLayout(JSON.parse(JSON.stringify(state))).buckets, state.buckets)
})

test('reordering and closing preserve focus; the last close returns to pinned home', () => {
  let state = openTab(openTab(openTab(initialLayout, project, a), project, b), project, chat)
  state = moveTab(state, project, tabKey(chat), tabKey(a))
  assert.deepEqual(state.buckets[project].tabs, [chat, a, b])
  state = closeTab(state, project, tabKey(chat))
  assert.equal(state.buckets[project].active, tabKey(a))
  state = focusTab(state, project, null)
  state = closeTab(state, project, tabKey(b))
  assert.equal(state.buckets[project].active, null)
  state = focusTab(state, project, tabKey(a))
  assert.equal(closeTab(state, project, tabKey(a)).buckets[project].active, null)
})

test('layout sanitization drops 0.3 chat tabs, missing scopes, deleted tabs and bad persisted entries', () => {
  const state = normalizeLayout({ active: other, buckets: {
    [project]: { tabs: [a, a, chat, stale, { kind: 'unknown', id: chat.id }], active: tabKey(a) },
    [other]: { tabs: [b], active: tabKey(b) },
    invalid: [],
  } })
  const available = new Map([[project, new Set([tabKey(chat)])], [libraryWorkspace, new Set([tabKey(a)])]])
  const next = pruneLayout(state, available)
  assert.deepEqual(state.buckets[project].tabs, [a, chat])
  assert.equal(next.active, libraryWorkspace)
  assert.deepEqual(next.buckets[project], { tabs: [chat], active: tabKey(chat) })
  assert.equal(next.buckets[other], undefined)
})
