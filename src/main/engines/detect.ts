import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

/**
 * Finds local agent CLIs the way Orca does: apps launched from Finder do not inherit the user's shell PATH,
 * so read it from a login shell once, add the usual install directories, and look for an executable file
 * in each directory. `which` is never used.
 */
const start = '__MARGIN_ENV_START__', end = '__MARGIN_ENV_END__'
let shellPath: Promise<string> | undefined

/** Parses `env -0` output framed by NUL-delimited markers. Returns null when the markers are missing. */
export function parseShellEnv(output: Buffer | string): Record<string, string> | null {
  const text = typeof output === 'string' ? output : output.toString('utf8')
  const from = text.indexOf(`\0${start}\0`), to = text.indexOf(`\0${end}\0`, from + 1)
  if (from < 0 || to < 0) return null
  const env: Record<string, string> = {}
  for (const entry of text.slice(from + start.length + 2, to).split('\0')) {
    const eq = entry.indexOf('=')
    if (eq > 0) env[entry.slice(0, eq)] = entry.slice(eq + 1)
  }
  return Object.keys(env).length ? env : null
}

function readLoginShellPath(timeoutMs = 5000): Promise<string> {
  const shell = process.env.SHELL
  if (process.platform === 'win32' || !shell || !isAbsolute(shell)) return Promise.resolve('')
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let done = false
    const finish = (value: string) => { if (!done) { done = true; clearTimeout(timer); resolve(value) } }
    const child = spawn(shell, ['-ilc', `printf '\\0${start}\\0'; /usr/bin/env -0; printf '\\0${end}\\0'`], { stdio: ['ignore', 'pipe', 'ignore'], env: process.env })
    const timer = setTimeout(() => { child.kill(); finish('') }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.on('error', () => finish(''))
    child.on('close', () => finish(parseShellEnv(Buffer.concat(chunks))?.PATH ?? ''))
  })
}

async function nvmBins(home: string): Promise<string[]> {
  try { return (await readdir(join(home, '.nvm', 'versions', 'node'))).map((version) => join(home, '.nvm', 'versions', 'node', version, 'bin')) } catch { return [] }
}

/** Every directory to search, login-shell PATH first, without duplicates. */
export async function searchPath(refresh = false): Promise<string[]> {
  if (refresh || !shellPath) shellPath = readLoginShellPath()
  const home = homedir()
  const extra = [
    join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.bun', 'bin'),
    join(home, '.volta', 'bin'), join(home, '.asdf', 'shims'), join(home, '.local', 'share', 'mise', 'shims'), join(home, '.local', 'share', 'pnpm'),
    join(home, '.pi', 'agent', 'bin'), ...(await nvmBins(home)),
  ]
  const dirs = [...(await shellPath).split(delimiter), ...(process.env.PATH ?? '').split(delimiter), ...extra]
  return [...new Set(dirs.filter((dir) => dir && isAbsolute(dir)))]
}

export async function isExecutable(file: string): Promise<boolean> {
  try {
    const info = await stat(file)
    if (!info.isFile()) return false
    if (process.platform !== 'win32') await access(file, constants.X_OK)
    return true
  } catch { return false }
}

/** The first executable named `name` in the search path, or the user's override when it is executable. */
export async function findExecutable(name: string, override = '', refresh = false): Promise<string | null> {
  if (override) return await isExecutable(override) ? override : null
  const suffixes = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean) : ['']
  for (const dir of await searchPath(refresh)) {
    for (const suffix of suffixes) {
      const candidate = join(dir, name + suffix)
      if (await isExecutable(candidate)) return candidate
    }
  }
  return null
}

/** PATH for agent child processes: the executable's own directory, then the login-shell search path. */
export async function childPath(executable: string): Promise<string> {
  return [join(executable, '..'), ...(await searchPath()), '/usr/bin', '/bin'].join(delimiter)
}

/** Runs `bin --version` and returns the first line, or null. */
export function versionOf(bin: string, timeoutMs = 8000): Promise<string | null> {
  return new Promise((resolve) => {
    let out = ''
    const child = spawn(bin, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'], shell: false, windowsHide: true })
    const timer = setTimeout(() => { child.kill(); resolve(null) }, timeoutMs)
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { out += chunk })
    child.on('error', () => { clearTimeout(timer); resolve(null) })
    child.on('close', (code) => { clearTimeout(timer); resolve(code === 0 ? out.trim().split('\n')[0]?.slice(0, 80) || null : null) })
  })
}
