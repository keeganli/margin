import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const script = fileURLToPath(new URL('../scripts/release-checksums.mjs', import.meta.url))
const macAsset = 'Margin-9.9.9-mac-arm64.dmg'
const winAsset = 'Margin-9.9.9-win-x64-Setup.exe'

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'margin-release-checksums-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ version: '9.9.9' }))
  const release = join(cwd, 'release')
  mkdirSync(release)
  return { cwd, release }
}

function run(cwd) {
  const result = spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' })
  assert.ifError(result.error)
  return result
}

test('release checksums include the current macOS and Windows assets only', (t) => {
  const { cwd, release } = fixture(t)
  writeFileSync(join(release, winAsset), '')
  writeFileSync(join(release, macAsset), 'abc')
  writeFileSync(join(release, 'Margin-9.9.8-mac-arm64.dmg'), 'stale')
  writeFileSync(join(release, 'latest.yml'), 'unrelated')

  const result = run(cwd)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(
    readFileSync(join(release, 'SHA256SUMS.txt'), 'utf8'),
    [
      `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  ${macAsset}`,
      `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  ${winAsset}`,
      '',
    ].join('\n'),
  )
})

test('release checksums fail without current installer assets', (t) => {
  const { cwd, release } = fixture(t)
  writeFileSync(join(release, 'Margin-9.9.8-win-x64-Setup.exe'), 'stale')

  const result = run(cwd)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /9\.9\.9/)
  assert.throws(() => readFileSync(join(release, 'SHA256SUMS.txt')), { code: 'ENOENT' })
})
