import assert from 'node:assert/strict'
import test from 'node:test'
import { zipSync, strToU8 } from 'fflate'
import { layoutBlocks, legacyBlocks } from '../src/shared/blocks.ts'
import { publicUrl, unpack } from '../src/main/mineru.ts'

test('groups sub-figures, labels and caption into one figure block', () => {
  const md = '# Paper\n\nIntro text.\n\n![](images/a.jpg)  \nAMC\n\n![](images/b.jpg)\n\nIFEval  \n![](images/c.jpg)  \nFigure 1 Results on three benchmarks.\n\nNext paragraph.'
  const blocks = layoutBlocks(md)
  assert.deepEqual(blocks.map((b) => b.kind), ['heading', 'text', 'figure', 'text'])
  const figure = blocks[2]
  assert.deepEqual(figure.panels, [{ src: 'images/a.jpg' }, { src: 'images/b.jpg', label: 'AMC' }, { src: 'images/c.jpg', label: 'IFEval' }])
  assert.equal(figure.caption, 'Figure 1 Results on three benchmarks.')
})

test('drops chart axis labels into the figure and rejoins a paragraph split by it', () => {
  const md = '# T\n\n## 1 Intro\n\nPrior models use many steps (Zhu et al., 2025; Geiping et al.,\n\nDownstream Average\n\n![](images/x.png)  \nFigure 6 Comparison.\n\n2025). These settings are useful.'
  const blocks = layoutBlocks(md)
  assert.deepEqual(blocks.map((b) => b.kind), ['heading', 'heading', 'text', 'figure'])
  assert.match(blocks[2].md, /Geiping et al\., 2025\)\. These settings/)
  assert.equal(blocks[3].panels[0].label, 'Downstream Average')
})

test('attaches table captions, builds lists, infers heading depth and keeps ids stable', () => {
  const md = '# T\n\n## 2 Method\n\n## 2.1 Setup\n\nTable 1 Hyper-parameters.\n\n<table><tr><td>a</td></tr></table>\n\n• one\n\n• two\n\n## Can loops match vanilla models?\n\n## References\n\n## A Details'
  const blocks = layoutBlocks(md)
  assert.deepEqual(blocks.map((b) => [b.kind, b.depth]), [['heading', 1], ['heading', 2], ['heading', 3], ['table', undefined], ['list', undefined], ['callout', undefined], ['heading', 2], ['heading', 2]])
  assert.equal(blocks[3].caption, 'Table 1 Hyper-parameters.')
  assert.equal(blocks[4].md, '- one\n- two')
  assert.deepEqual(layoutBlocks(md).map((b) => b.id), blocks.map((b) => b.id))
  assert.equal(new Set(layoutBlocks('# T\n\n## 1 A\n\nSame.\n\nSame.').map((b) => b.id)).size, 4)
})

test('treats the first level-1 heading as the title even after a preamble, and folds author lines', () => {
  const blocks = layoutBlocks('Permission notice.\n\n# Attention\n\nAuthor A\n\nAuthor B\n\n## Abstract\n\nBody.')
  assert.deepEqual(blocks.map((b) => [b.kind, b.depth]), [['text', undefined], ['heading', 1], ['text', undefined], ['heading', 2], ['text', undefined]])
  assert.equal(blocks[2].md, 'Author A\nAuthor B')
})

test('maps legacy block-N ids to the text they pointed at', () => {
  const md = '# T\n\nAlpha paragraph here.\n\n![](images/a.jpg)\n\nBeta paragraph here.'
  const legacy = legacyBlocks(md)
  assert.equal(legacy[3].id, 'block-3')
  assert.ok(layoutBlocks(md).find((b) => b.text.includes(legacy[3].text)))
})

test('unpacks MinerU zip: markdown plus hashed image names, ignores other files', () => {
  const zip = zipSync({
    'abc/full.md': strToU8('# Hello\n\n![x](images/p.png)'),
    'abc/images/p.png': new Uint8Array([1, 2, 3]),
    'abc/layout.json': strToU8('{}'),
  })
  const { markdown, assets, images } = unpack(zip)
  assert.match(markdown, /^# Hello/)
  assert.equal(images.length, 1)
  assert.match(assets['images/p.png'], /^[a-f0-9]{64}\.png$/)
})

test('rejects archives without full.md and unsafe paths', () => {
  assert.throws(() => unpack(zipSync({ 'a/other.md': strToU8('x') })), /full\.md/)
  assert.throws(() => unpack(zipSync({ '../full.md': strToU8('x') })), /full\.md/)
})

test('accepts only public https URLs', () => {
  assert.equal(publicUrl('https://example.com/a.pdf#x').href, 'https://example.com/a.pdf')
  for (const bad of ['http://example.com/a.pdf', 'https://127.0.0.1/a', 'https://localhost/a', 'https://u:p@example.com/a', 'https://example.com:8443/a'])
    assert.throws(() => publicUrl(bad), /公开 HTTPS/)
})
