import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const names = new Set([`Margin-${version}-mac-arm64.dmg`, `Margin-${version}-win-x64-Setup.exe`])
const files = (await readdir('release', { withFileTypes: true })).filter((entry) => entry.isFile() && names.has(entry.name))
if (files.length === 0) throw new Error(`在 release/ 找不到 ${version} 的安装包。`)
const lines = []
for (const { name } of files.sort((a, b) => a.name.localeCompare(b.name))) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(join('release', name))) hash.update(chunk)
  lines.push(`${hash.digest('hex')}  ${name}`)
}
await writeFile(join('release', 'SHA256SUMS.txt'), `${lines.join('\n')}\n`, 'utf8')
console.log(`Wrote release/SHA256SUMS.txt (${lines.length} artifacts).`)
