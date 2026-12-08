/** User preferences. Secrets (API keys) are not part of this object; they live in the OS keychain. */
export type Theme = 'system' | 'light' | 'dark' | 'sepia'
export type SidebarTab = 'toc' | 'notes'
export type ShortcutAction = 'palette' | 'find' | 'settings' | 'importPdf' | 'toggleSidebar' | 'toggleMargin' | 'cycleView'
export type TranslationView = 'original' | 'bilingual' | 'parallel' | 'translation'
export const engineIds = ['codex', 'pi', 'deepseek', 'tokenhub'] as const
export type EngineId = typeof engineIds[number]
export const engineNames: Record<EngineId, string> = { codex: '本机 Codex', pi: '本机 Pi', deepseek: 'DeepSeek', tokenhub: '腾讯云 TokenHub' }

export type Settings = {
  appearance: {
    theme: Theme
    accent: string
    uiFont: string
    bodyFont: 'serif' | 'sans' | 'custom'
    customBodyFont: string
    fontSize: number
    lineHeight: number
    paragraphSpacing: number
    pageWidth: number
    reduceMotion: boolean
  }
  reading: {
    defaultTab: SidebarTab
    imageMaxWidth: number
    view: TranslationView
    /** AI section guides under headings start folded. */
    guidesCollapsed: boolean
    /** The comment margin on the right. */
    marginOpen: boolean
  }
  ai: {
    engine: EngineId
    /** Language the study translates into and the answers are written in. */
    target: string
    deepseek: { baseUrl: string; model: 'deepseek-flash' | 'deepseek-v4-pro'; effort: 'off' | 'low' | 'high' | 'max' }
    tokenhub: { model: string; effort: 'default' | 'off' | 'high' | 'max' }
    /** Empty model / effort means the engine's default model and its highest effort. */
    codex: { path: string; model: string; effort: string }
    pi: { path: string; model: string; effort: string }
  }
  parsing: {
    modelVersion: 'vlm' | 'pipeline'
    language: string
    ocr: boolean
    formula: boolean
    table: boolean
  }
  network: { proxy: string }
  shortcuts: Record<ShortcutAction, string>
}

export const pageWidths = { narrow: 640, medium: 760, wide: 960 } as const
export const uiFonts = ['system-ui', 'Geist', 'Inter', 'PingFang SC', 'Helvetica Neue'] as const
export const targetLanguages = ['简体中文', '繁体中文', '英语', '日语', '韩语', '法语', '德语', '西班牙语', '俄语'] as const
export const languages = [['ch', '中文 + 英文'], ['en', '英文'], ['japan', '日文'], ['korean', '韩文'], ['latin', '拉丁语系'], ['arabic', '阿拉伯文'], ['cyrillic', '西里尔文']] as const
export const deepseekEfforts = ['off', 'low', 'high', 'max'] as const
export const tokenhubEfforts = ['default', 'off', 'high', 'max'] as const
export const effortLabel = (effort: string) => ({ off: '关闭', default: '模型默认', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高', ultra: '极限' } as Record<string, string>)[effort] ?? effort

export const shortcutLabels: Record<ShortcutAction, string> = {
  palette: '命令栏', find: '在文章中查找', settings: '打开设置', importPdf: '导入 PDF',
  toggleSidebar: '显示 / 隐藏左栏', toggleMargin: '显示 / 隐藏批注栏', cycleView: '切换原文 / 双语 / 对照 / 译文',
}

export const defaultSettings: Settings = {
  appearance: {
    theme: 'system', accent: '#7b6cf0', uiFont: 'system-ui', bodyFont: 'serif', customBodyFont: '',
    fontSize: 16, lineHeight: 1.75, paragraphSpacing: 0.4, pageWidth: pageWidths.medium, reduceMotion: false,
  },
  reading: { defaultTab: 'toc', imageMaxWidth: 100, view: 'bilingual', guidesCollapsed: false, marginOpen: true },
  ai: {
    engine: 'deepseek', target: '简体中文',
    deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', effort: 'max' },
    tokenhub: { model: 'hy4-flash', effort: 'max' },
    codex: { path: '', model: '', effort: '' },
    pi: { path: '', model: '', effort: '' },
  },
  parsing: { modelVersion: 'pipeline', language: 'ch', ocr: true, formula: true, table: true },
  network: { proxy: '' },
  shortcuts: {
    palette: 'Mod+K', find: 'Mod+F', settings: 'Mod+,', importPdf: 'Mod+O', toggleSidebar: 'Mod+\\', toggleMargin: 'Mod+Shift+M', cycleView: 'Mod+Shift+T',
  },
}

const color = /^#[0-9a-f]{6}$/i
const fontName = /^[\p{L}\p{N} ._-]{0,60}$/u
const pick = <T extends string>(value: unknown, options: readonly T[], fallback: T): T => options.includes(value as T) ? value as T : fallback
const num = (value: unknown, min: number, max: number, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
const bool = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback
const str = (value: unknown, pattern: RegExp, fallback: string) => typeof value === 'string' && pattern.test(value) ? value : fallback
const shortcut = /^(?:(?:Mod|Ctrl|Alt|Shift)\+){0,3}(?:[A-Z0-9]|F\d{1,2}|[,./;'\[\]\\`=-]|Enter|Escape|Space|Arrow(?:Up|Down|Left|Right))$/
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

/** Proxy URL accepted by Electron: http(s)/socks proxy on any host, no credentials in the URL. */
export function validProxy(value: string): boolean {
  if (!value) return true
  try {
    const url = new URL(value)
    return ['http:', 'https:', 'socks4:', 'socks5:'].includes(url.protocol) && !url.username && !url.password && url.pathname.length <= 1 && !url.search
  } catch { return false }
}

export const tokenHubBaseUrl = 'https://tokenhub.tencentmaas.com/v1'
export const tokenHubModelPattern = /^[\w.:/-]{1,128}$/
export type TokenHubCatalog = { models: string[]; loading: boolean; error?: string }
/** Codex model ids and effort names as reported by `model/list`. */
export const codexValue = /^[\w.:-]{0,80}$/
export const validExecutablePath = (value: string) => !value || (value.length <= 1024 && /^(?:\/|[A-Za-z]:[\\/])/.test(value) && !/[\x00-\x1f]/.test(value))
export const validPiModel = (value: string) => /^[a-z][a-z0-9-]{0,40}\/[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value)

export function validBaseUrl(value: string): boolean {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash } catch { return false }
}

/** Reads `ai`, falling back to the 0.3.x `model` / `translation` sections so upgrades keep their choices. */
function normalizeAi(raw: Record<string, unknown>): Settings['ai'] {
  const d = defaultSettings.ai
  const ai = record(raw.ai), legacy = record(raw.model), legacyTranslation = record(raw.translation)
  const ds = record(ai.deepseek), th = record(ai.tokenhub), cx = record(ai.codex), pi = record(ai.pi)
  const legacyEffort = legacy.thinking === false ? 'off' : legacy.effort
  return {
    engine: pick(ai.engine ?? legacy.backend, engineIds, d.engine),
    target: pick(ai.target ?? legacyTranslation.target, targetLanguages, d.target as '简体中文'),
    deepseek: {
      baseUrl: (() => { const value = ds.baseUrl ?? legacy.baseUrl; return typeof value === 'string' && validBaseUrl(value) ? value.replace(/\/+$/, '') : d.deepseek.baseUrl })(),
      model: pick(ds.model ?? legacy.model, ['deepseek-flash', 'deepseek-v4-pro'], d.deepseek.model),
      effort: pick(ds.effort ?? legacyEffort, deepseekEfforts, d.deepseek.effort),
    },
    tokenhub: {
      model: str(th.model ?? legacy.tokenHubModel, tokenHubModelPattern, d.tokenhub.model),
      effort: pick(th.effort, tokenhubEfforts, d.tokenhub.effort),
    },
    codex: {
      path: typeof cx.path === 'string' && validExecutablePath(cx.path) ? cx.path : '',
      model: str(cx.model, codexValue, ''), effort: str(cx.effort, codexValue, ''),
    },
    pi: {
      path: (() => { const value = pi.path ?? legacy.piPath; return typeof value === 'string' && validExecutablePath(value) ? value : '' })(),
      model: (() => { const value = pi.model ?? legacy.piModel; return typeof value === 'string' && validPiModel(value) ? value : '' })(),
      effort: str(pi.effort, codexValue, ''),
    },
  }
}

/** Fills missing fields with defaults and clamps every value; used on load and on every save. */
export function normalizeSettings(input: unknown): Settings {
  const raw = record(input)
  const a = record(raw.appearance), r = record(raw.reading), p = record(raw.parsing), n = record(raw.network), s = record(raw.shortcuts)
  const d = defaultSettings
  return {
    appearance: {
      theme: pick(a.theme, ['system', 'light', 'dark', 'sepia'], d.appearance.theme),
      accent: str(a.accent, color, d.appearance.accent),
      uiFont: str(a.uiFont, fontName, d.appearance.uiFont) || d.appearance.uiFont,
      bodyFont: pick(a.bodyFont, ['serif', 'sans', 'custom'], d.appearance.bodyFont),
      customBodyFont: str(a.customBodyFont, fontName, ''),
      fontSize: num(a.fontSize, 12, 26, d.appearance.fontSize),
      lineHeight: num(a.lineHeight, 1.2, 2.4, d.appearance.lineHeight),
      paragraphSpacing: num(a.paragraphSpacing, 0, 2, d.appearance.paragraphSpacing),
      pageWidth: num(a.pageWidth, 480, 1400, d.appearance.pageWidth),
      reduceMotion: bool(a.reduceMotion, d.appearance.reduceMotion),
    },
    reading: {
      defaultTab: pick(r.defaultTab, ['toc', 'notes'], d.reading.defaultTab),
      imageMaxWidth: num(r.imageMaxWidth, 30, 100, d.reading.imageMaxWidth),
      view: pick(r.view, ['original', 'bilingual', 'parallel', 'translation'], d.reading.view),
      guidesCollapsed: bool(r.guidesCollapsed, d.reading.guidesCollapsed),
      marginOpen: bool(r.marginOpen, d.reading.marginOpen),
    },
    ai: normalizeAi(raw),
    parsing: {
      modelVersion: pick(p.modelVersion, ['vlm', 'pipeline'], d.parsing.modelVersion),
      language: pick(p.language, languages.map(([code]) => code), d.parsing.language as 'ch'),
      ocr: bool(p.ocr, d.parsing.ocr), formula: bool(p.formula, d.parsing.formula), table: bool(p.table, d.parsing.table),
    },
    network: { proxy: typeof n.proxy === 'string' && validProxy(n.proxy.trim()) ? n.proxy.trim() : '' },
    shortcuts: Object.fromEntries(Object.entries(d.shortcuts).map(([key, value]) => [key, str(s[key], shortcut, value)])) as Settings['shortcuts'],
  }
}
