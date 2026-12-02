import assert from 'node:assert/strict'
import test from 'node:test'
import { captureAnchor, restoreOffset } from '../src/shared/reading-position.ts'

test('a block anchor follows reflow and preserves the intra-block fraction', () => {
  const boxes = [{ id: 'a', top: 28, height: 100 }, { id: 'b', top: 140, height: 80 }]
  const anchor = captureAnchor(160, 400, boxes.length, (i) => boxes[i])
  assert.deepEqual(anchor, { blockId: 'b', offset: .25, ratio: .4 })
  assert.equal(restoreOffset(anchor, 600, () => ({ id: 'b', top: 300, height: 160 })), 340)
  assert.equal(restoreOffset(anchor, 600, () => null), 240)
  assert.equal(restoreOffset(anchor, 200, () => ({ id: 'b', top: 300, height: 160 })), 200)
})

test('top, old pixel records, and malformed records are safe', () => {
  const anchor = captureAnchor(0, 400, 1, () => ({ id: 'a', top: 28, height: 100 }))
  assert.deepEqual(anchor, { blockId: null, offset: 0, ratio: 0 })
  assert.equal(restoreOffset(150, 120, () => null), 120)
  assert.equal(restoreOffset(-1, 120, () => null), 0)
  assert.equal(restoreOffset({ ratio: '1' }, 120, () => null), 0)
})
