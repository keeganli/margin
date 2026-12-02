import { normalizeSettings, type Settings } from './settings'

/**
 * A plain JSON file that sets every API key, endpoint and model at once. Keys are stored in this file in
 * clear text, by the user's choice; the app copies them into encrypted storage on import.
 */
export const configFormat = 'margin-config'
export const configVersion = 1
export const maxConfigBytes = 64 * 1024
export const configServices = ['deepseek', 'tokenhub', 'mineru', 'translate'] as const
export type ConfigService = typeof configServices[number]

/** Non-secret settings a config file may set. `model.piPath` is never imported: Pi must be chosen in a dialog. */
export const configFields = {
  model: ['backend', 'baseUrl', 'model', 'tokenHubModel', 'piModel', 'thinking', 'effort', 'contextWindow', 'fullTextLimit'],
  translation: ['baseUrl', 'model', 'target', 'auto', 'concurrency'],
  parsing: ['modelVersion', 'language', 'ocr', 'formula', 'table'],
  network: ['proxy'],
} as const

const labels: Record<string, string> = {
  'model.backend': '聊天服务', 'model.baseUrl': 'DeepSeek 地址', 'model.model': 'DeepSeek 模型', 'model.tokenHubModel': 'TokenHub 模型',
  'model.piModel': 'Pi 模型', 'model.thinking': '思考', 'model.effort': '思考强度', 'model.contextWindow': '上下文窗口', 'model.fullTextLimit': '整篇引用上限',
  'translation.baseUrl': '翻译地址', 'translation.model': '翻译模型', 'translation.target': '翻译目标语言', 'translation.auto': '自动翻译', 'translation.concurrency': '翻译并发',
  'parsing.modelVersion': '解析模型', 'parsing.language': '解析语言', 'parsing.ocr': 'OCR', 'parsing.formula': '公式识别', 'parsing.table': '表格识别',
  'network.proxy': '代理',
}
const serviceLabels: Record<ConfigService, string> = { deepseek: 'DeepSeek Key', tokenhub: 'TokenHub Key', mineru: 'MinerU Key', translate: '翻译 Key' }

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
  const section = (name: keyof typeof configFields) => Object.fromEntries(configFields[name].map((key) => [key, (settings[name] as Record<string, unknown>)[key]]))
  return `${JSON.stringify({
    format: configFormat, version: configVersion,
    note: '密钥留空则保持原值。配置文件中的密钥是明文，导入后请删除此文件。',
    secrets: Object.fromEntries(configServices.map((service) => [service, ''])),
    settings: { model: section('model'), translation: section('translation'), parsing: section('parsing'), network: section('network') },
  }, null, 2)}\n`
}

/** Reads a config file on top of the current settings. Invalid values are reported and skipped, never guessed. */
export function parseConfig(text: string, current: Settings): ConfigImport {
  let data: unknown
  try { data = JSON.parse(text) } catch { throw new Error('配置文件不是合法的 JSON。') }
  const root = data as { format?: unknown; version?: unknown; secrets?: unknown; settings?: unknown } | null
  if (!root || typeof root !== 'object' || root.format !== configFormat || root.version !== configVersion) throw new Error('这不是 Margin 配置文件，或版本不受支持。')
  const applied: string[] = [], warnings: string[] = []
  let next = current
  const source = (root.settings && typeof root.settings === 'object' ? root.settings : {}) as Record<string, Record<string, unknown> | undefined>
  for (const section of Object.keys(configFields) as (keyof typeof configFields)[]) {
    const values = source[section]
    if (!values || typeof values !== 'object') continue
    for (const key of configFields[section] as readonly string[]) {
      const value = values[key]
      if (value === undefined || value === null || value === '') continue
      const name = `${section}.${key}`
      if (name === 'model.backend' && value !== 'deepseek' && value !== 'tokenhub') { warnings.push(`${labels[name]} 只能是 deepseek 或 tokenhub，已忽略。`); continue }
      const candidate = normalizeSettings({ ...next, [section]: { ...next[section], [key]: value } })
      if ((candidate[section] as Record<string, unknown>)[key] !== value) { warnings.push(`${labels[name] ?? name} 的值无效，已保留原设置。`); continue }
      next = candidate
      applied.push(labels[name] ?? name)
    }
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
