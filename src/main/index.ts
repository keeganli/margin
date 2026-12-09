import { app, BrowserWindow, clipboard, dialog, ipcMain, net, protocol, session, shell } from 'electron'
import { mkdirSync, statSync } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Articles } from './articles'
import * as mineru from './mineru'
import { SettingsStore } from './settings'
import { Engines } from './engines'
import { useFetch } from './engines/openai'
import { Study } from './study'
import { Threads } from './threads'
import type { Mark, Secrets } from '../shared/articles'
import type { EngineId, Settings } from '../shared/settings'
import { studyReady, type Anchor, type ThreadEvent } from '../shared/study'
import { configTemplate, maxConfigBytes, parseConfig, type ConfigImport } from '../shared/config'

// Set the data path before requesting the singleton lock. Never migrate packaged user data into dev.
const appName = app.isPackaged ? 'Margin' : 'Margin Dev'
app.setName(appName)
if (!app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')) {
  const devProfile = join(app.getPath('appData'), appName)
  mkdirSync(devProfile, { recursive: true, mode: 0o700 })
  app.setPath('userData', devProfile)
}
const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined
const appUrl = devUrl ? new URL(devUrl).href : 'margin://app/index.html'
const rendererRoot = resolve(__dirname, '../renderer')
let window: BrowserWindow | null = null
let initialized = false
protocol.registerSchemesAsPrivileged([{ scheme: 'margin', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

function createWindow(): void {
  const mac = process.platform === 'darwin'
  window = new BrowserWindow({
    title: 'Margin', width: 1360, height: 900, minWidth: 900, minHeight: 600,
    backgroundColor: '#f7f6f3', show: false,
    ...(mac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 14 } } : {}),
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.once('ready-to-show', () => window?.show())
  window.on('closed', () => { window = null })
  void window.loadURL(appUrl)
}

function revealWindow(): void {
  if (!initialized) return
  if (!window) { createWindow(); return }
  if (window.isMinimized()) window.restore()
  if (window.isVisible()) window.focus()
}

/** Cloud model APIs follow the configured proxy or system settings. MinerU uses a direct session. */
async function applyProxy(settings: Settings): Promise<void> {
  const proxy = settings.network.proxy
  await session.defaultSession.setProxy(proxy ? { mode: 'fixed_servers', proxyRules: proxy, proxyBypassRules: '<local>' } : { mode: 'system' })
  await session.defaultSession.closeAllConnections()
}

const engineIds: EngineId[] = ['codex', 'pi', 'deepseek', 'tokenhub']

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', revealWindow)
  app.on('activate', revealWindow)
  app.whenReady().then(async () => {
    const mineruSession = session.fromPartition('margin-mineru-direct')
    await mineruSession.setProxy({ mode: 'direct' })
    mineru.useFetch((input, init) => mineruSession.fetch(input instanceof URL ? input.href : input as string, init))
    useFetch((input, init) => net.fetch(input instanceof URL ? input.href : input as string, init))
    const dataPath = app.getPath('userData')
    const store = new SettingsStore(dataPath)
    await applyProxy(store.get())
    const articles = new Articles(join(dataPath, 'articles'), () => store.secret('mineru'), () => store.get().parsing)
    const engines = new Engines(() => store.get().ai, (service) => store.secret(service), dataPath)
    const study = new Study({
      blocks: (id) => articles.blocks(id), title: (id) => articles.title(id), folder: (id) => articles.folder(id), exists: (id) => articles.exists(id),
      figures: (id) => articles.figures(id), state: (id) => articles.study(id), setState: (id, state) => articles.setStudy(id, state),
    }, engines, () => store.get().ai)
    const emit = (event: ThreadEvent) => window?.webContents.send('thread:event', event)
    const threads = new Threads({
      blocks: (id) => articles.blocks(id), folder: (id) => articles.folder(id), exists: (id) => articles.exists(id),
      studied: (id) => studyReady(articles.study(id)), legacyNotes: (id) => articles.legacyNotes(id), clearLegacyNotes: (id) => articles.clearLegacyNotes(id),
    }, study, engines, () => store.get().ai, emit)
    articles.onReparsed = (id, before, after, revision) => { threads.remap(id, before, after); study.stale(id, revision) }

    protocol.handle('margin', (request) => {
      const url = new URL(request.url)
      if (request.method !== 'GET') return new Response(null, { status: 404 })
      if (url.host === 'asset') {
        const [, id, name, extra] = url.pathname.split('/')
        const path = id && name && !extra ? articles.asset(id, name) : null
        return path ? net.fetch(pathToFileURL(path).href) : new Response(null, { status: 404 })
      }
      if (url.host !== 'app') return new Response(null, { status: 404 })
      let pathname: string
      try { pathname = decodeURIComponent(url.pathname) } catch { return new Response(null, { status: 400 }) }
      if (pathname.includes('\0')) return new Response(null, { status: 400 })
      const file = resolve(rendererRoot, `.${pathname}`)
      if (!file.startsWith(`${rendererRoot}${sep}`)) return new Response(null, { status: 404 })
      return net.fetch(pathToFileURL(file).href)
    })
    const handle = <Args extends unknown[], Result>(channel: string, callback: (...args: Args) => Result): void => {
      ipcMain.handle(channel, (event, ...args) => {
        if (!window || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame ||
          event.senderFrame?.url !== appUrl) throw new Error('拒绝来自未知页面的请求。')
        return callback(...args as Args)
      })
    }
    const confirm = async (message: string, detail: string, action: string) =>
      (await dialog.showMessageBox(window!, { type: 'warning', message, detail, buttons: ['取消', action], cancelId: 0, defaultId: 0 })).response === 1
    const saveAs = async (defaultName: string) => {
      const result = await dialog.showSaveDialog(window!, { defaultPath: `${defaultName.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120)}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] })
      return result.canceled ? null : result.filePath ?? null
    }
    const confirmUpload = async (path: string) => {
      if (!store.secret('mineru')) throw new Error('请先在设置 → 解析中填写 MinerU API Key。')
      const answer = await dialog.showMessageBox(window!, { type: 'question', message: `将「${basename(path)}」上传到 MinerU 解析？`, detail: '请确认你有权将文件交给第三方处理。原文文件不会被改写。', buttons: ['取消', '上传并解析'], cancelId: 0, defaultId: 1 })
      return answer.response === 1 ? articles.importPdf(path) : null
    }
    const readyArticle = (id: string) => { if (!articles.isReady(id)) throw new Error('文章尚未解析完成。') }
    const studied = (id: string) => { readyArticle(id); if (!studyReady(articles.study(id))) throw new Error('完成 AI 学习后才能打开这篇文章。') }
    const engine = (value: unknown): EngineId => { if (!engineIds.includes(value as EngineId)) throw new Error('未知的 AI 引擎。'); return value as EngineId }
    const effort = (value: unknown) => typeof value === 'string' && /^[\w-]{1,20}$/.test(value) ? value : undefined

    // Articles
    handle('app:version', () => app.getVersion())
    handle('article:list', () => articles.list())
    handle('article:cards', () => articles.cards((id) => threads.list(id)))
    handle('article:pdf', async () => {
      if (!store.secret('mineru')) throw new Error('请先在设置 → 解析中填写 MinerU API Key。')
      const result = await dialog.showOpenDialog(window!, { title: '选择要上传给 MinerU 的 PDF', properties: ['openFile'], filters: [{ name: 'PDF', extensions: ['pdf'] }] })
      return result.canceled || !result.filePaths[0] ? null : confirmUpload(result.filePaths[0])
    })
    handle('article:path', (path: string) => {
      if (typeof path !== 'string' || !/\.pdf$/i.test(path) || path.length > 4096) throw new Error('只能导入 PDF 文件。')
      return confirmUpload(path)
    })
    handle('article:url', (url: string, format: 'pdf' | 'html') => articles.importUrl(url, format))
    handle('article:retry', (id: string) => articles.retry(id))
    handle('article:reparse', async (id: string) => {
      if (await confirm('用当前解析设置重新解析这篇文章？', '原文会再次交给 MinerU。重新解析后需要重新 AI 学习；批注会按段落文字重新定位，旧的学习记录保留在数据目录中。', '重新解析')) articles.reparse(id)
    })
    handle('article:rename', (id: string, title: string) => articles.rename(id, title))
    handle('article:remove', async (id: string) => {
      if (await confirm(`删除「${articles.title(id)}」？`, '解析结果、学习记录、译文、批注和标记会一起删除，且无法恢复。', '删除')) { study.forget(id); for (const thread of threads.list(id)) threads.stop(id, thread.id); articles.remove(id) }
    })
    handle('article:read', (id: string) => { studied(id); return articles.read(id) })
    handle('article:originalSource', (id: string) => articles.originalSource(id))
    handle('article:originalPdfRange', (id: string, begin: number, end: number) => articles.originalPdfRange(id, begin, end))
    handle('article:copyOriginalUrl', (id: string) => clipboard.writeText(articles.originalUrl(id)))
    handle('article:mark', (id: string, mark: Omit<Mark, 'id'>) => articles.mark(id, mark))
    handle('article:unmark', (id: string, block: string, start: number, end: number) => articles.unmark(id, block, start, end))
    handle('article:export', async (id: string) => {
      const file = await saveAs(articles.title(id))
      if (!file) return false
      const assetDir = `${basename(file, '.md')}.assets`
      const { markdown, images } = articles.exportDocument(id, assetDir, threads.list(id), study.translations(id))
      if (images.length) {
        await mkdir(join(file, '..', assetDir), { recursive: true })
        for (const image of images) await copyFile(articles.asset(id, image)!, join(file, '..', assetDir, image))
      }
      await writeFile(file, markdown, 'utf8')
      return true
    })
    handle('article:exportNotes', async () => {
      const file = await saveAs('Margin 批注汇总')
      if (!file) return false
      await writeFile(file, articles.exportNotes((id) => threads.list(id)), 'utf8')
      return true
    })

    // Study
    handle('study:translation', (id: string) => { readyArticle(id); return study.translations(id) })
    handle('study:notes', (id: string) => { readyArticle(id); return study.notes(id) })
    handle('study:start', (id: string) => { readyArticle(id); study.start(id) })
    handle('study:pause', (id: string) => study.pause(id))
    handle('study:restart', async (id: string) => {
      readyArticle(id)
      if (!await confirm(`重新 AI 学习「${articles.title(id)}」？`, '会从通读开始重新学习和翻译，学完前不能打开这篇文章。批注会保留；旧的学习记录留在数据目录中。', '重新学习')) return false
      threads.forgetSessions(id); study.restart(id); return true
    })

    // Threads
    handle('thread:list', (id: string) => { readyArticle(id); return threads.list(id) })
    handle('thread:create', (id: string, anchor: Anchor | null, text: string, ask: boolean) => { studied(id); return threads.create(id, anchor, text, ask === true) })
    handle('thread:reply', (id: string, threadId: string, text: string, ask: boolean, level?: string) => { studied(id); return threads.reply(id, threadId, text, ask === true, effort(level)) })
    handle('thread:ask', (id: string, threadId: string, level?: string) => { studied(id); return threads.ask(id, threadId, effort(level)) })
    handle('thread:edit', (id: string, threadId: string, text: string) => threads.edit(id, threadId, text))
    handle('thread:delete', async (id: string, threadId: string) => {
      if (!await confirm('删除这条批注？', '批注里的笔记和 AI 回复会一起删除。', '删除')) return false
      threads.delete(id, threadId); return true
    })
    handle('thread:regenerate', (id: string, threadId: string, level?: string) => { studied(id); return threads.regenerate(id, threadId, effort(level)) })
    handle('thread:stop', (id: string, threadId: string) => threads.stop(id, threadId))

    // Engines
    handle('engine:list', (refresh?: boolean) => engines.all(refresh === true))
    handle('engine:choose', async (id: 'codex' | 'pi', reset?: boolean) => {
      if (id !== 'codex' && id !== 'pi') throw new Error('只有本机 Agent 可以指定路径。')
      let path = ''
      if (reset !== true) {
        const result = await dialog.showOpenDialog(window!, { title: `选择你信任的 ${id === 'codex' ? 'Codex' : 'Pi'} 可执行文件`, properties: ['openFile'] })
        if (result.canceled || !result.filePaths[0]) return null
        path = result.filePaths[0]
      }
      const latest = store.get()
      store.save({ ...latest, ai: { ...latest.ai, [id]: { ...latest.ai[id], path } } })
      if (id === 'codex') engines.codex.dispose()
      await engines.status(id, true)
      return path
    })
    handle('engine:test', async (value: unknown) => {
      const id = engine(value)
      const options = await engines.options(id)
      const started = Date.now()
      const result = await engines.get(id).turn({ system: '这是连通性测试。', history: [], user: '请只回答 OK。', options: { ...options, effort: id === 'codex' ? 'low' : id === 'tokenhub' ? 'default' : 'off' }, io: { signal: AbortSignal.timeout(90_000), onText: () => {}, onReasoning: () => {} } })
      return `连接正常 · ${options.model} · ${Date.now() - started} ms：${result.text.trim().slice(0, 40)}`
    })
    handle('engine:tokenHubModels', () => engines.tokenhub.models())

    // Settings
    handle('settings:get', () => store.get())
    handle('settings:save', async (value: Settings) => {
      const previous = store.get()
      // Executable paths must come from the native file dialog, not arbitrary renderer input.
      const saved = store.save({ ...value, ai: { ...value?.ai, codex: { ...value?.ai?.codex, path: previous.ai.codex.path }, pi: { ...value?.ai?.pi, path: previous.ai.pi.path } } })
      if (saved.network.proxy !== previous.network.proxy) await applyProxy(saved)
      return saved
    })
    handle('secrets:get', () => store.secrets())
    handle('secrets:set', (service: keyof Secrets, value: string) => { store.setSecret(service, value); if (service === 'mineru') articles.resume() })
    handle('config:export', async () => {
      const picked = await dialog.showSaveDialog(window!, { defaultPath: 'margin-config.json', filters: [{ name: 'JSON', extensions: ['json'] }] })
      if (picked.canceled || !picked.filePath) return false
      await writeFile(picked.filePath, configTemplate(store.get()), { encoding: 'utf8', mode: 0o600 })
      return true
    })
    handle('config:import', async () => {
      const picked = await dialog.showOpenDialog(window!, { title: '选择 Margin 配置文件', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] })
      if (picked.canceled || !picked.filePaths[0]) return null
      const file = picked.filePaths[0]
      if (statSync(file).size > maxConfigBytes) throw new Error('配置文件过大，不是 Margin 配置文件。')
      const parsed: ConfigImport = parseConfig(await readFile(file, 'utf8'), store.get())
      if (!parsed.applied.length && !Object.keys(parsed.secrets).length) throw new Error(parsed.warnings[0] ?? '配置文件里没有可导入的内容。')
      if (!await confirm('导入配置文件？', `将写入：${parsed.applied.join('、')}。留空的项目保持原值。导入后请删除这个 JSON 文件，密钥在里面是明文。`, '导入')) return null
      const before = store.get().network.proxy
      for (const [service, value] of Object.entries(parsed.secrets) as [keyof Secrets, string][]) store.setSecret(service, value)
      const saved = store.save(parsed.settings)
      if (saved.network.proxy !== before) await applyProxy(saved)
      if (parsed.secrets.mineru) articles.resume()
      return { file: basename(file), applied: parsed.applied, warnings: parsed.warnings }
    })
    handle('settings:testMineru', () => mineru.testConnection())
    handle('data:path', () => dataPath)
    handle('data:reveal', async () => { const error = await shell.openPath(dataPath); if (error) throw new Error(error) })
    handle('data:clearCache', () => session.defaultSession.clearCache())

    articles.resume()
    // Studies that were running or queued when the app quit continue in their original order.
    study.resumeAll(articles.list().filter((a) => a.status === 'ready' && (a.study?.status === 'queued' || a.study?.status === 'reading' || a.study?.status === 'translating')).map((a) => a.id).reverse())
    app.on('before-quit', () => { articles.stop(); study.stopAll(); threads.stopAll(); engines.dispose() })
    initialized = true
    revealWindow()
  }).catch((error: Error) => { dialog.showErrorBox('Margin 无法启动', error.message); app.quit() })
}
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
