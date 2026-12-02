import { app, BrowserWindow, clipboard, dialog, ipcMain, net, protocol, session, shell } from 'electron'
import { mkdirSync, statSync } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Articles } from './articles'
import { Chats } from './chats'
import * as deepseek from './deepseek'
import * as mineru from './mineru'
import { SettingsStore } from './settings'
import { Projects } from './projects'
import { piAgentDir, piStream } from './pi'
import { buildContext, plainMessages } from './agent/context'
import { runAgent, turnTimeoutMs, type AgentInput } from './agent/loop'
import { runTool, toolSpecs, type PaperRef } from './agent/tools'
import { answerText, citedSources } from './agent/citations'
import { cleanTurnOptions, type TurnOptions } from '../shared/paper-agent'
import type { PartnerPreferences, ProjectInput } from '../shared/projects'
import { Translator } from './translator'
import type { Mark, Secrets } from '../shared/articles'
import { researchPartner } from '../shared/research-partner'
import { paperAlias, validReference, type Chat, type ChatEvent, type ChatInput, type Reference } from '../shared/chat'
import { chatModelLabel as modelLabel, tokenHubModelPattern, validBaseUrl, validPiModel, type Settings } from '../shared/settings'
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
    title: 'Margin', width: 1320, height: 880, minWidth: 760, minHeight: 540,
    backgroundColor: '#18191b', show: false,
    ...(mac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 15 } } : {}),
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

/** DeepSeek follows the configured proxy or system settings. MinerU and translation use direct sessions. */
async function applyProxy(settings: Settings): Promise<void> {
  const proxy = settings.network.proxy
  await session.defaultSession.setProxy(proxy ? { mode: 'fixed_servers', proxyRules: proxy, proxyBypassRules: '<local>' } : { mode: 'system' })
  await session.defaultSession.closeAllConnections()
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', revealWindow)
  app.on('activate', revealWindow)
  app.whenReady().then(async () => {
    const http: typeof fetch = (input, init) => net.fetch(input instanceof URL ? input.href : input as string, init)
    // Separate in-memory sessions keep service connections independent of the app/system proxy.
    const mineruSession = session.fromPartition('margin-mineru-direct')
    const translationSession = session.fromPartition('margin-translation-direct')
    await Promise.all([mineruSession.setProxy({ mode: 'direct' }), translationSession.setProxy({ mode: 'direct' })])
    mineru.useFetch((input, init) => mineruSession.fetch(input instanceof URL ? input.href : input as string, init))
    const translationHttp: typeof fetch = (input, init) => translationSession.fetch(input instanceof URL ? input.href : input as string, init)
    deepseek.useFetch(http)
    const store = new SettingsStore(app.getPath('userData'))
    const shutdown = new AbortController()
    await applyProxy(store.get())
    const articles = new Articles(join(app.getPath('userData'), 'articles'), () => store.secret('mineru'), () => store.get().parsing)
    const chats = new Chats(join(app.getPath('userData'), 'chats'))
    const projects = new Projects(join(app.getPath('userData'), 'projects.json'), (id) => articles.exists(id))
    const translator = new Translator({
      blocks: (id) => articles.blocks(id), folder: (id) => articles.folder(id), exists: (id) => articles.exists(id),
      setTranslation: (id, state) => articles.setTranslation(id, state), state: (id) => articles.list().find((a) => a.id === id)?.translation,
    }, () => store.get().translation, () => store.secret('translate'), translationHttp)
    articles.onReady = (id) => { if (store.get().translation.auto && store.secret('translate')) translator.start(id) }
    const limit = () => store.get().model.fullTextLimit
    const resolveRef = (ref: Reference) => articles.resolve(ref, limit())
    const emit = (event: ChatEvent) => window?.webContents.send('chat:event', event)
    const modelConfig = (options?: TurnOptions): Settings['model'] => {
      const saved = store.get().model
      const id = options?.modelId
      const config = !id ? saved : id === 'pi' || id === 'tokenhub' ? { ...saved, backend: id, tokenHubModel: id === 'tokenhub' ? options.tokenHubModel ?? saved.tokenHubModel : saved.tokenHubModel } : { ...saved, backend: 'deepseek' as const, model: id }
      const thinking = options?.thinking
      if (!thinking || thinking === 'default') return config
      return thinking === 'off' ? { ...config, thinking: false } : { ...config, thinking: true, effort: thinking }
    }
    const allowedArticles = (projectId?: string): Set<string> | undefined => projectId === undefined ? undefined :
      new Set(projects.list().find((row) => row.id === projectId)?.articleIds ?? [])
    const readablePaper = (chat: Pick<Chat, 'projectId'>, id: string) => {
      const allowed = allowedArticles(chat.projectId)
      return (!allowed || allowed.has(id)) && articles.list().some((article) => article.id === id && article.status === 'ready')
    }
    const paperRefs = (chat: Chat): PaperRef[] => (chat.paperIds ?? []).filter((id) => readablePaper(chat, id)).map((id) => ({
      alias: paperAlias(chat, id) ?? 'P0', id, title: articles.title(id), blocks: articles.blocks(id), notes: () => articles.notes(id),
    }))
    /** One model request for the agent loop. Pi has no tools; its transcript is flattened. */
    const modelStep = (config: Settings['model']): AgentInput['step'] => async (messages, tools, signal, onDelta, toolChoice) => {
      if (config.backend === 'pi') {
        if (!config.piEnabled) throw new Error('请先在设置 → 模型中配置本机 Pi。')
        const result = await piStream(config, app.getPath('userData'), plainMessages(messages), signal, onDelta)
        return { ...result, toolCalls: [] }
      }
      return deepseek.streamStep(config, store.secret(config.backend), messages, signal, onDelta, { tools, toolChoice })
    }
    const startReply = (chatId: string, replyId: string) => {
      const chat = chats.get(chatId)
      const last = chat.messages.at(-2)
      const config = modelConfig(last?.options)
      const model = config.backend === 'pi' ? config.piModel : config.backend === 'tokenhub' ? config.tokenHubModel : config.model
      void chats.run(chatId, replyId, async (history, signal, update, reply) => {
        const started = Date.now()
        const papers = paperRefs(chat)
        const context = buildContext({ papers, history: history.slice(chat.forgetBefore ?? 0), resolve: resolveRef, window: config.contextWindow })
        const deadline = AbortSignal.timeout(turnTimeoutMs)
        let result
        try {
          result = await runAgent({
            messages: context.messages, tools: config.backend !== 'pi' && papers.length ? toolSpecs : undefined,
            step: modelStep(config), execute: (name, args) => runTool(papers, name, args),
            sources: (found) => found.hits.flatMap((hit) => articles.anchorSource(hit.articleId, hit.blockId, `${paperAlias(chat, hit.articleId)}:${hit.blockId}`) ?? []),
            emit: update, signal: AbortSignal.any([signal, deadline]),
          })
        } catch (error) {
          if (deadline.aborted && !signal.aborted) throw new Error('回答超过 5 分钟仍未完成，已停止。可以重试，或把问题拆小。')
          throw error
        }
        const parts = reply().parts ?? []
        return {
          content: answerText(parts), sources: citedSources(chat, parts, (articleId, blockId, id) => articles.anchorSource(articleId, blockId, id)),
          researchRun: { identityVersion: researchPartner.version, provider: config.backend, model },
          meta: { provider: config.backend, model, steps: result.steps, ms: Date.now() - started, contextTokens: result.lastInput ?? context.tokens, ...(result.firstTextMs !== undefined ? { firstTextMs: result.firstTextMs } : {}),
            ...(result.usage ? { usage: result.usage } : {}), ...(result.stopped ? { stopped: result.stopped } : {}),
            ...(papers.length && (result.noTools || config.backend === 'pi') ? { noTools: true } : {}) },
        }
      }, emit, modelLabel(config))
    }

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

    handle('partner:get', () => projects.partner())
    handle('partner:save', (input: PartnerPreferences) => projects.savePartner(input))
    handle('partner:remember', (threadId: string, text: string) => {
      const chat = chats.get(threadId)
      if (!chat.projectId) throw new Error('当前对话没有项目。')
      return projects.remember(chat.projectId, text, chat.id)
    })
    handle('project:list', () => projects.list())
    handle('project:save', (input: ProjectInput, id?: string) => projects.save(input, id))
    handle('project:delete', async (id: string) => {
      const project = projects.list().find((row) => row.id === id)
      if (project && await confirm(`删除项目「${project.name}」？`, '只删除项目，不会删除文库文章、笔记或对话。', '删除项目')) projects.remove(id)
    })

    // Articles
    handle('app:version', () => app.getVersion())
    handle('article:list', () => articles.list())
    handle('article:pdf', async () => {
      if (!store.secret('mineru')) throw new Error('请先在设置 → 解析中填写 MinerU API Key。')
      const result = await dialog.showOpenDialog(window!, { title: '选择要上传给 MinerU 的 PDF', properties: ['openFile'], filters: [{ name: 'PDF', extensions: ['pdf'] }] })
      if (result.canceled) return null
      const confirmation = await dialog.showMessageBox(window!, { type: 'question', message: '将这份 PDF 上传到 MinerU 解析？', detail: '请确认你有权将文件交给第三方处理。原文文件不会被改写。', buttons: ['取消', '上传并解析'], cancelId: 0, defaultId: 1 })
      return confirmation.response === 1 ? articles.importPdf(result.filePaths[0]) : null
    })
    handle('article:url', (url: string, format: 'pdf' | 'html') => articles.importUrl(url, format))
    handle('article:retry', (id: string) => articles.retry(id))
    handle('article:reparse', async (id: string) => {
      if (await confirm('用当前解析设置重新解析这篇文章？', '原文会再次交给 MinerU。笔记会按段落文字重新定位；文字变化较大的划线可能丢失。', '重新解析')) articles.reparse(id)
    })
    handle('article:rename', (id: string, title: string) => articles.rename(id, title))
    handle('article:remove', async (id: string) => {
      if (await confirm(`删除「${articles.title(id)}」？`, '解析结果、译文、笔记和标记会一起删除，且无法恢复。对话中对它的引用会失效。', '删除')) { translator.stop(id); articles.remove(id); projects.detachArticle(id) }
    })
    handle('article:read', (id: string) => articles.read(id))
    handle('article:sourceBlock', (source: Parameters<Articles['sourceBlock']>[0]) => articles.sourceBlock(source))
    handle('article:originalSource', (id: string) => articles.originalSource(id))
    handle('article:originalPdfRange', (id: string, begin: number, end: number) => articles.originalPdfRange(id, begin, end))
    handle('article:copyOriginalUrl', (id: string) => clipboard.writeText(articles.originalUrl(id)))
    handle('article:saveAgentAnswer', (source: Parameters<Articles['saveAgentAnswer']>[0], answer: string) => articles.saveAgentAnswer(source, answer))
    handle('article:note', (id: string, block: string, body: string, noteId?: string) => articles.saveNote(id, block, body, noteId))
    handle('article:deleteNote', (id: string, noteId: string) => articles.deleteNote(id, noteId))
    handle('article:mark', (id: string, mark: Omit<Mark, 'id'>) => articles.mark(id, mark))
    handle('article:unmark', (id: string, block: string, start: number, end: number) => articles.unmark(id, block, start, end))
    handle('article:explain', async (id: string, noteId: string) => {
      const note = articles.note(id, noteId)
      if (!/^@agent\b/i.test(note.body)) throw new Error('以 @agent 开头的笔记才会请求讲解。')
      const source = articles.resolve({ kind: 'block', articleId: id, blockId: note.block }, limit())
      const question = note.body.replace(/^@agent\b/i, '').trim() || '请解释这一段。'
      const config = store.get().model
      const messages: deepseek.ModelMessage[] = [
        { role: 'system', content: deepseek.systemPrompt },
        { role: 'user', content: `<source id="S1" title="${source.label.replace(/"/g, '')}">\n${source.text}\n</source>\n\n${question}` },
      ]
      const answer = config.backend === 'pi'
        ? (await piStream(config, app.getPath('userData'), messages, AbortSignal.any([shutdown.signal, AbortSignal.timeout(180_000)]), () => {})).content
        : await deepseek.complete(config, store.secret(config.backend), messages)
      return articles.answer(id, note, answer)
    })
    handle('article:export', async (id: string) => {
      const file = await saveAs(articles.title(id))
      if (!file) return false
      const assetDir = `${basename(file, '.md')}.assets`
      const { markdown, images } = articles.exportDocument(id, assetDir)
      if (images.length) {
        await mkdir(join(file, '..', assetDir), { recursive: true })
        for (const image of images) await copyFile(articles.asset(id, image)!, join(file, '..', assetDir, image))
      }
      await writeFile(file, markdown, 'utf8')
      return true
    })
    handle('article:exportNotes', async () => {
      const file = await saveAs('Margin 笔记汇总')
      if (!file) return false
      await writeFile(file, articles.exportNotes(), 'utf8')
      return true
    })

    handle('article:translation', (id: string) => { articles.blocks(id); return translator.read(id) })
    handle('article:translate', (id: string, restart?: boolean) => {
      if (!store.secret('translate')) throw new Error('请先在设置 → 翻译中填写 API Key。')
      articles.blocks(id); translator.start(id, restart === true)
    })
    handle('article:cancelTranslation', (id: string) => translator.stop(id))

    // Settings
    handle('settings:get', () => store.get())
    handle('settings:save', async (value: Settings) => {
      const previous = store.get().network.proxy
      // Executable selection must come from the native file dialog, not arbitrary renderer input.
      const saved = store.save({ ...value, model: { ...value?.model, piPath: store.get().model.piPath } })
      if (saved.network.proxy !== previous) await applyProxy(saved)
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
    handle('settings:piAgentPath', () => piAgentDir(app.getPath('userData')))
    handle('settings:choosePiExecutable', async (reset?: boolean) => {
      let path = ''
      if (reset !== true) {
        const result = await dialog.showOpenDialog(window!, { title: '选择你信任的 Pi 可执行文件', properties: ['openFile'] })
        if (result.canceled || !result.filePaths[0]) return null
        path = result.filePaths[0]
      }
      const latest = store.get()
      return store.save({ ...latest, model: { ...latest.model, piPath: path } }).model.piPath
    })
    handle('settings:tokenHubModels', () => deepseek.listTokenHubModels(store.secret('tokenhub'), AbortSignal.any([shutdown.signal, AbortSignal.timeout(15_000)])))
    handle('settings:testModel', async (provider?: Settings['model']['backend'], value?: string) => {
      if (provider !== undefined && !['deepseek', 'tokenhub', 'pi'].includes(provider)) throw new Error('未知的模型服务商。')
      const saved = store.get().model
      const config = { ...saved, backend: provider ?? saved.backend }
      if (value !== undefined) {
        if (typeof value !== 'string') throw new Error('无效的模型测试配置。')
        if (config.backend === 'pi') {
          if (!validPiModel(value)) throw new Error('无效的 Pi 模型。')
          config.piModel = value
        } else if (config.backend === 'tokenhub') {
          if (!tokenHubModelPattern.test(value)) throw new Error('无效的 TokenHub 模型。')
          config.tokenHubModel = value
        } else {
          if (!validBaseUrl(value)) throw new Error('无效的 DeepSeek Base URL。')
          config.baseUrl = value.replace(/\/+$/, '')
        }
      }
      if (config.backend === 'pi') {
        await piStream(config, app.getPath('userData'), [{ role: 'system', content: '这是模型连通性测试。' }, { role: 'user', content: '请只回答 OK。' }], AbortSignal.any([shutdown.signal, AbortSignal.timeout(45_000)]), () => {})
        return `Pi 连接正常 · ${config.piModel}`
      }
      if (config.backend === 'tokenhub') {
        let streamed = false
        await deepseek.stream(config, store.secret('tokenhub'), [{ role: 'user', content: '请只回答 OK。' }], AbortSignal.any([shutdown.signal, AbortSignal.timeout(45_000)]), (delta) => { if (delta.content) streamed = true })
        return `TokenHub 连接正常 · ${config.tokenHubModel}（${streamed ? '流式' : '服务端一次性返回'}）`
      }
      const key = store.secret('deepseek')
      if (!key) throw new Error('还没有填写 DeepSeek API Key。')
      const started = Date.now()
      const response = await net.fetch(`${config.baseUrl}/models`, { redirect: 'error', headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) })
      if (response.status === 401) throw new Error('DeepSeek 拒绝了这个 API Key（HTTP 401）。')
      if (!response.ok) throw new Error(`DeepSeek 返回 HTTP ${response.status}。`)
      const data = await response.json() as { data?: { id: string }[] }
      return `连接正常（${Date.now() - started} ms）。可用模型：${(data.data ?? []).map((m) => m.id).join('、') || '未列出'}`
    })
    handle('settings:testMineru', () => mineru.testConnection())
    handle('settings:testTranslation', async () => {
      const key = store.secret('translate')
      if (!key) throw new Error('还没有填写翻译 API Key。')
      const config = store.get().translation
      const started = Date.now()
      const response = await translationHttp(`${config.baseUrl}/chat/completions`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: config.model, stream: false, messages: [{ role: 'user', content: `将以下文本翻译为${config.target}，注意只需要输出翻译后的结果，不要额外解释：\n\nLooped Transformers reuse the same layers.` }] }),
      }).catch((cause) => { throw new Error('无法直连翻译服务。请检查网络和翻译 Base URL。', { cause }) })
      if (!response.ok) throw new Error(`翻译服务返回 HTTP ${response.status}。`)
      const data = await response.json() as { choices?: { message?: { content?: string } }[] }
      return `连接正常（${Date.now() - started} ms）：${data.choices?.[0]?.message?.content?.trim().slice(0, 80) ?? '（无内容）'}`
    })
    handle('data:path', () => app.getPath('userData'))
    handle('data:reveal', async () => { const error = await shell.openPath(app.getPath('userData')); if (error) throw new Error(error) })
    handle('data:clearCache', () => session.defaultSession.clearCache())

    // Chats
    handle('chat:list', () => chats.list())
    handle('chat:get', (id: string) => chats.get(id))
    const checkPapers = (chat: Pick<Chat, 'projectId'>, ids: unknown) => {
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && readablePaper(chat, id))) throw new Error('论文不可用，或不在当前项目内。')
      return ids as string[]
    }
    handle('chat:create', (input?: ChatInput) => {
      if (input?.projectId !== undefined && !projects.list().some((project) => project.id === input.projectId && (!input.articleId || project.articleIds.includes(input.articleId)))) throw new Error('项目不存在或不包含当前文章。')
      const allowed = allowedArticles(input?.projectId)
      if (allowed && Array.isArray(input?.refs) && input.refs.some((ref) => !validReference(ref) || !allowed.has(ref.articleId))) throw new Error('引用不在当前项目内。')
      const paperIds = input?.paperIds !== undefined ? checkPapers({ projectId: input?.projectId }, input.paperIds)
        : input?.articleId && readablePaper({ projectId: input.projectId }, input.articleId) ? [input.articleId] : []
      return chats.create({ ...input, paperIds }, resolveRef)
    })
    handle('chat:rename', (id: string, title: string) => chats.rename(id, title))
    handle('chat:delete', async (id: string) => { if (await confirm(`删除对话「${chats.get(id).title}」？`, '删除后无法恢复。', '删除')) chats.remove(id) })
    handle('chat:papers', (id: string, ids: string[]) => chats.setPapers(id, checkPapers(chats.get(id), ids)))
    handle('chat:send', (id: string, content: string, refs: Reference[], options?: TurnOptions) => {
      const chat = chats.get(id)
      const allowed = allowedArticles(chat.projectId)
      if (!Array.isArray(refs) || (allowed && refs.some((ref) => !validReference(ref) || !allowed.has(ref.articleId)))) throw new Error('引用不在当前项目内。')
      const config = modelConfig(cleanTurnOptions(options))
      if (config.backend === 'pi' && !config.piEnabled) throw new Error('请先在设置 → 模型中配置本机 Pi。')
      if (config.backend !== 'pi' && !store.secret(config.backend)) throw new Error(`请先在设置 → 模型中填写 ${config.backend === 'tokenhub' ? 'TokenHub' : 'DeepSeek'} API Key。`)
      const turn = chats.addTurn(id, content, refs, resolveRef, options)
      startReply(id, turn.replyId); return turn.chat
    })
    handle('chat:regenerate', (id: string) => { const { chat, replyId } = chats.retryTurn(id); startReply(id, replyId); return chat })
    handle('chat:stop', (id: string) => chats.stop(id))

    articles.resume()
    // Translations interrupted by quitting resume where they left off.
    for (const article of articles.list()) if (article.status === 'ready' && article.translation?.status === 'running') translator.start(article.id)
    app.on('before-quit', () => { shutdown.abort(); articles.stop(); translator.stopAll(); for (const chat of chats.list()) chats.stop(chat.id) })
    initialized = true
    revealWindow()
  }).catch((error: Error) => { dialog.showErrorBox('Margin 无法启动', error.message); app.quit() })
}
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
