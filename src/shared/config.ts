import { normalizeSettings, type Settings } from './settings'

/**
 * A plain JSON file that sets every API key, endpoint and model at once. Keys are stored in this file in
 * clear text, by the user's choice; the app copies them into encrypted storage on import.
 */
export const configFormat = 'margin-config'
export const configVersion = 2
export const maxConfigBytes = 64 * 1024
export const configServices = ['deepseek', 'tokenhub', 'mineru'] as const
export type ConfigService = typeof configServices[number]

/** Non-secret settings a config file may set, as paths. Executable paths are never imported: they must be chosen in a dialog. */
const fields: [string[], string][] = [
  [['ai', 'engine'], 'AI 引擎'], [['ai', 'target'], '目标语言'],
  [['ai', 'deepseek', 'baseUrl'], 'DeepSeek 地址'], [['ai', 'deepseek', 'model'], 'DeepSeek 模型'], [['ai', 'deepseek', 'effort'], 'DeepSeek 思考程度'],
  [['ai', 'tokenhub', 'model'], 'TokenHub 模型'], [['ai', 'tokenhub', 'effort'], 'TokenHub 思考程度'],
  [['ai', 'codex', 'model'], 'Codex 模型'], [['ai', 'codex', 'effort'], 'Codex 思考程度'],
  [['ai', 'pi', 'model'], 'Pi 模型'], [['ai', 'pi', 'effort'], 'Pi 思考程度'],
  [['parsing', 'modelVersion'], '解析模型'], [['parsing', 'language'], '解析语言'], [['parsing', 'ocr'], 'OCR'], [['parsing', 'formula'], '公式识别'], [['parsing', 'table'], '表格识别'],
  [['network', 'proxy'], '代理'],
]
const serviceLabels: Record<ConfigService, string> = { deepseek: 'DeepSeek Key', tokenhub: 'TokenHub Key', mineru: 'MinerU Key' }

const getPath = (root: unknown, path: string[]): unknown => path.reduce<unknown>((value, key) => value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, root)
function setPath<T>(root: T, path: string[], value: unknown): T {
  const [head, ...rest] = path
  const current = (root as Record<string, unknown>)[head]
  return { ...root, [head]: rest.length ? setPath(current && typeof current === 'object' ? current : {}, rest, value) : value } as T
}

export type ConfigImport = {
  settings: Settings
  secrets: Partial<Record<ConfigService, string>>
  /** Human-readable names of what the file set. */
  applied: string[]
  /** Fields that were present but invalid, and were left unchanged. */
  warnings: string[]
}

/** The file to export: every non-secret setting filled in, every key left blank. */
export function configTemplate(settings: Settings): string {
  let values: Record<string, unknown> = {}
  for (const [path] of fields) values = setPath(values, path, getPath(settings, path))
  return `${JSON.stringify({
    format: configFormat, version: configVersion,
    note: '密钥留空则保持原值。配置文件中的密钥是明文，导入后请删除此文件。',
    secrets: Object.fromEntries(configServices.map((service) => [service, ''])),
    settings: values,
  }, null, 2)}\n`
}

/** Reads a config file on top of the current settings. Invalid values are reported and skipped, never guessed. */
export function parseConfig(text: string, current: Settings): ConfigImport {
  let data: unknown
  try { data = JSON.parse(text) } catch { throw new Error('配置文件不是合法的 JSON。') }
  const root = data as { format?: unknown; version?: unknown; secrets?: unknown; settings?: unknown } | null
  if (!root || typeof root !== 'object' || root.format !== configFormat || root.version !== configVersion) throw new Error('这不是 Margin 0.4 的配置文件，或版本不受支持。')
  const applied: string[] = [], warnings: string[] = []
  let next = current
  for (const [path, label] of fields) {
    const value = getPath(root.settings, path)
    if (value === undefined || value === null || value === '') continue
    const candidate = normalizeSettings(setPath(next, path, value))
    if (getPath(candidate, path) !== value) { warnings.push(`${label} 的值无效，已保留原设置。`); continue }
    next = candidate
    applied.push(label)
  }
  const secrets: Partial<Record<ConfigService, string>> = {}
  const keys = root.secrets && typeof root.secrets === 'object' ? root.secrets as Record<string, unknown> : {}
  for (const service of configServices) {
    const value = keys[service]
    if (value === undefined || value === null || value === '') continue
    if (typeof value !== 'string' || value.length > 512 || /[\r\n]/.test(value)) { warnings.push(`${serviceLabels[service]} 格式无效，已忽略。`); continue }
    if (value.trim()) { secrets[service] = value.trim(); applied.push(serviceLabels[service]) }
  }
  return { settings: next, secrets, applied, warnings }
}
