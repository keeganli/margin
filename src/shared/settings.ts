/** User preferences. Secrets (API keys) are not part of this object; they live in the OS keychain. */
export type Theme = 'system' | 'light' | 'dark' | 'sepia'
export type SidebarTab = 'toc' | 'notes' | 'library' | 'chats'
export type ShortcutAction = 'palette' | 'find' | 'newChat' | 'toggleDock' | 'settings' | 'importPdf' | 'toggleSidebar' | 'cycleView'
export type TranslationView = 'original' | 'bilingual' | 'parallel' | 'translation'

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
    notesCollapsed: boolean
    imageMaxWidth: number
    view: TranslationView
  }
  model: {
    backend: 'deepseek' | 'pi' | 'tokenhub'
    piEnabled: boolean
    piPath: string
    tokenHubModel: string
    piModel: string
    baseUrl: string
    model: 'deepseek-flash' | 'deepseek-v4-pro'
    thinking: boolean
    effort: 'low' | 'high' | 'max'
    /** Articles longer than this (characters) are sent as outline + abstract instead of full text. */
    fullTextLimit: number
    /** Model context window in tokens; decides how many papers are sent inline. */
    contextWindow: 262144 | 1048576
  }
  parsing: {
    modelVersion: 'vlm' | 'pipeline'
    language: string
    ocr: boolean
    formula: boolean
    table: boolean
  }
  translation: {
    baseUrl: string
    model: string
    target: string
    /** Translate automatically when an article finishes parsing. */
    auto: boolean
    concurrency: number
  }
  network: { proxy: string }
  shortcuts: Record<ShortcutAction, string>
}

export const pageWidths = { narrow: 640, medium: 760, wide: 960 } as const
export const uiFonts = ['system-ui', 'Geist', 'Inter', 'PingFang SC', 'Helvetica Neue'] as const
export const targetLanguages = ['简体中文', '繁体中文', '英语', '日语', '韩语', '法语', '德语', '西班牙语', '俄语'] as const
export const languages = [['ch', '中文 + 英文'], ['en', '英文'], ['japan', '日文'], ['korean', '韩文'], ['latin', '拉丁语系'], ['arabic', '阿拉伯文'], ['cyrillic', '西里尔文']] as const

export const shortcutLabels: Record<ShortcutAction, string> = {
  palette: '命令栏', find: '在文章中查找', newChat: '新建对话', toggleDock: '显示 / 隐藏侧边对话',
  settings: '打开设置', importPdf: '导入 PDF', toggleSidebar: '显示 / 隐藏左栏', cycleView: '切换原文 / 双语 / 对照 / 译文',
}

export const defaultSettings: Settings = {
  appearance: {
    theme: 'system', accent: '#8b7cf6', uiFont: 'system-ui', bodyFont: 'sans', customBodyFont: '',
    fontSize: 16, lineHeight: 1.75, paragraphSpacing: 0.4, pageWidth: pageWidths.medium, reduceMotion: false,
  },
  reading: { defaultTab: 'toc', notesCollapsed: false, imageMaxWidth: 100, view: 'bilingual' },
  model: { backend: 'deepseek', piEnabled: false, tokenHubModel: 'hy4-flash', piPath: '', piModel: 'openai-codex/gpt-5.6-sol', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', thinking: true, effort: 'high', fullTextLimit: 400_000, contextWindow: 262144 },
  parsing: { modelVersion: 'pipeline', language: 'ch', ocr: true, formula: true, table: true },
  translation: { baseUrl: 'https://tokenhub.tencentmaas.com/v1', model: 'hy-mt3-pro', target: '简体中文', auto: true, concurrency: 4 },
  network: { proxy: '' },
  shortcuts: {
    palette: 'Mod+K', find: 'Mod+F', newChat: 'Mod+N', toggleDock: 'Mod+J', settings: 'Mod+,', importPdf: 'Mod+O', toggleSidebar: 'Mod+\\', cycleView: 'Mod+Shift+T',
  },
}

const color = /^#[0-9a-f]{6}$/i
const fontName = /^[\p{L}\p{N} ._-]{0,60}$/u
const pick = <T extends string>(value: unknown, options: readonly T[], fallback: T): T => options.includes(value as T) ? value as T : fallback
const num = (value: unknown, min: number, max: number, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
const bool = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback
const str = (value: unknown, pattern: RegExp, fallback: string) => typeof value === 'string' && pattern.test(value) ? value : fallback
const shortcut = /^(?:(?:Mod|Ctrl|Alt|Shift)\+){0,3}(?:[A-Z0-9]|F\d{1,2}|[,./;'\[\]\\`=-]|Enter|Escape|Space|Arrow(?:Up|Down|Left|Right))$/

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
export const chatModelIds = ['deepseek-flash', 'deepseek-v4-pro', 'tokenhub', 'pi'] as const
export type ChatModelId = typeof chatModelIds[number]
export const selectedChatModel = (config: Settings['model']): ChatModelId => config.backend === 'deepseek' ? config.model : config.backend
export const chatModelLabel = (config: Settings['model'], id = selectedChatModel(config)) => id === 'pi' ? `Pi · ${config.piModel}` : id === 'tokenhub' ? `TokenHub · ${config.tokenHubModel}` : `DeepSeek · ${id}`

export const validPiPath = (value: string) => !value || (value.length <= 1024 && /^(?:\/|[A-Za-z]:[\\/])/.test(value) && !/[\x00-\x1f]/.test(value))
export const validPiModel = (value: string) => /^[a-z][a-z0-9-]{0,40}\/[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value)

export function validBaseUrl(value: string): boolean {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash } catch { return false }
}

/** Fills missing fields with defaults and clamps every value; used on load and on every save. */
export function normalizeSettings(input: unknown): Settings {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<Record<keyof Settings, Record<string, unknown>>>
  const a = raw.appearance ?? {}, r = raw.reading ?? {}, m = raw.model ?? {}, p = raw.parsing ?? {}, n = raw.network ?? {}, s = raw.shortcuts ?? {}, t = raw.translation ?? {}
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
      defaultTab: pick(r.defaultTab, ['toc', 'notes', 'library', 'chats'], d.reading.defaultTab),
      notesCollapsed: bool(r.notesCollapsed, d.reading.notesCollapsed),
      imageMaxWidth: num(r.imageMaxWidth, 30, 100, d.reading.imageMaxWidth),
      view: pick(r.view, ['original', 'bilingual', 'parallel', 'translation'], d.reading.view),
    },
    model: {
      backend: pick(m.backend, ['deepseek', 'pi', 'tokenhub'], d.model.backend),
      piEnabled: m.backend === 'pi' || Boolean(typeof m.piPath === 'string' && m.piPath && validPiPath(m.piPath)) || m.piEnabled === true,
      tokenHubModel: str(m.tokenHubModel, tokenHubModelPattern, d.model.tokenHubModel),
      piPath: typeof m.piPath === 'string' && validPiPath(m.piPath) ? m.piPath : d.model.piPath,
      piModel: typeof m.piModel === 'string' && validPiModel(m.piModel) ? m.piModel : d.model.piModel,
      baseUrl: typeof m.baseUrl === 'string' && validBaseUrl(m.baseUrl) ? m.baseUrl.replace(/\/+$/, '') : d.model.baseUrl,
      model: pick(m.model, ['deepseek-flash', 'deepseek-v4-pro'], d.model.model),
      thinking: bool(m.thinking, d.model.thinking),
      effort: pick(m.effort, ['low', 'high', 'max'], d.model.effort),
      fullTextLimit: num(m.fullTextLimit, 20_000, 2_000_000, d.model.fullTextLimit),
      contextWindow: m.contextWindow === 1048576 ? 1048576 : 262144,
    },
    parsing: {
      modelVersion: pick(p.modelVersion, ['vlm', 'pipeline'], d.parsing.modelVersion),
      language: pick(p.language, languages.map(([code]) => code), d.parsing.language as 'ch'),
      ocr: bool(p.ocr, d.parsing.ocr), formula: bool(p.formula, d.parsing.formula), table: bool(p.table, d.parsing.table),
    },
    translation: {
      baseUrl: typeof t.baseUrl === 'string' && validBaseUrl(t.baseUrl) ? t.baseUrl.replace(/\/+$/, '') : d.translation.baseUrl,
      model: str(t.model, /^[\w.:/-]{1,80}$/, d.translation.model),
      target: pick(t.target, targetLanguages, d.translation.target as '简体中文'),
      auto: bool(t.auto, d.translation.auto),
      concurrency: Math.round(num(t.concurrency, 1, 8, d.translation.concurrency)),
    },
    network: { proxy: typeof n.proxy === 'string' && validProxy(n.proxy.trim()) ? n.proxy.trim() : '' },
    shortcuts: Object.fromEntries(Object.entries(d.shortcuts).map(([key, value]) => [key, str(s[key], shortcut, value)])) as Settings['shortcuts'],
  }
}
