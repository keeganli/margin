import { app, BrowserWindow, clipboard, dialog, ipcMain, net, protocol, session, shell } from 'electron'
import { mkdirSync } from 'node:fs'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Articles } from './articles'
import { Chats, modelMessages } from './chats'
import * as deepseek from './deepseek'
import * as mineru from './mineru'
import { SettingsStore } from './settings'
import { Projects } from './projects'
import { piAgentDir, piStream } from './pi'
import { relevantBlocks } from './paper-agent'
import { overviewEvidence } from './overview-evidence'
import { agentIntent, greetingReply, overviewInstruction, paperAccessInstruction, verificationRequested, type AgentIntent } from '../shared/agent-intent'
import { runResearchTools, type ResearchTool } from './research-tools'
import { cleanTurnOptions, type TurnOptions } from '../shared/paper-agent'
import type { Workflow } from '../shared/workflows'
import type { ProjectInput } from '../shared/projects'
import { Translator } from './translator'
import type { Mark, Secrets } from '../shared/articles'
import { researchPartner, type ResearchRun } from '../shared/research-partner'
import { maxRefs, sameRef, validReference, type Chat, type ChatEvent, type ChatInput, type ChatMessage, type Reference } from '../shared/chat'
import { chatModelLabel as modelLabel, tokenHubModelPattern, validBaseUrl, validPiModel, type Settings } from '../shared/settings'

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
    const generate = async (config: Settings['model'], messages: deepseek.ModelMessage[], signal: AbortSignal, onDelta: (delta: { content?: string; reasoning?: string }) => void) => {
      if (config.backend === 'pi') {
        if (!config.piEnabled) throw new Error('请先在设置 → 模型中配置本机 Pi。')
        return piStream(config, app.getPath('userData'), messages, signal, onDelta)
      }
      const key = store.secret(config.backend)
      return deepseek.stream(config, key, messages, signal, onDelta)
    }
    const allowedArticles = (projectId?: string): Set<string> | undefined => projectId === undefined ? undefined :
      new Set(projects.list().find((row) => row.id === projectId)?.articleIds ?? [])
    const permittedPaper = (chat: Chat, id?: string): string | undefined => {
      const allowed = allowedArticles(chat.projectId)
      return id && (!allowed || allowed.has(id)) && articles.list().some((article) => article.id === id && article.status === 'ready') ? id : undefined
    }
    const paperWide = (intent: AgentIntent) => intent === 'overview' || intent === 'paper-access'
    const turnResolver = (intent: AgentIntent, config: Settings['model']) => (ref: Reference) => {
      const source = articles.resolve(ref, paperWide(intent) ? Math.min(1800, config.fullTextLimit) : config.fullTextLimit)
      const max = intent === 'paper-access' ? 1600 : 3600
      return paperWide(intent) && source.text.length > max ? { ...source, truncated: true, text: `${source.text.slice(0, max)}\n[仅提供本段节选]` } : source
    }
    const selectPaperReply = '请先在输入框的「证据范围」里选择一篇论文，或者在阅读该论文时打开侧边对话。'
    const instructionFor = (intent: AgentIntent, paperId?: string, hasSources = false) => {
      if (intent === 'overview') return overviewInstruction
      if (intent === 'paper-access') return paperAccessInstruction
      return paperId && !hasSources ? '本轮已选中论文，但没有找到与问题匹配的原文段落。不要说未选择论文，也不要假装已经读过正文。可以提供一般解释，并明确区分它与未经原文核实的论文结论。' : ''
    }
    const turnMessages = (chat: Chat, messages: ChatMessage[], intent: AgentIntent, resolve: ReturnType<typeof turnResolver>, paperId?: string) => {
      const allowed = allowedArticles(chat.projectId)
      const hasSelectedEvidence = Boolean(paperId && messages.at(-1)?.sources?.some((source) => {
        if (source.ref.articleId !== paperId) return false
        const current = resolve(source.ref)
        return Boolean(current.location && current.text.trim() && (source.location ? source.location === current.location : !current.reparsed))
      }))
      return modelMessages(messages, resolve, instructionFor(intent, paperId, hasSelectedEvidence), paperId ? articles.title(paperId) : undefined, (source) => !allowed || allowed.has(source.ref.articleId))
    }
    const toolLabels: Record<ResearchTool, string> = { paper_outline: '查看论文目录', paper_search: '搜索相关原文', paper_read: '核读论文段落' }
    const turnContext = (chat: Chat, text: string, refs: Reference[], options?: TurnOptions) => {
      if (typeof text !== 'string' || text.length > 40000 || !Array.isArray(refs) || refs.length > maxRefs || !refs.every(validReference)) throw new Error('消息或引用无效。')
      const allowed = allowedArticles(chat.projectId)
      if (allowed && refs.some((ref) => !allowed.has(ref.articleId))) throw new Error('引用不在当前项目内。')
      const cleaned = cleanTurnOptions(options)
      const intent = agentIntent(text)
      if (intent === 'greeting') return { intent, options: { ...cleaned, paperId: undefined }, local: '', added: [] }
      const paperId = permittedPaper(chat, cleaned.paperId)
      if (options?.paperId && !paperId) throw new Error('这篇论文不可用或不在当前工作区。')
      const explicit = new Set(refs.filter((ref) => ref.kind === 'article').map((ref) => ref.articleId))
      const prior = chat.messages.findLast((row) => row.role === 'user' && agentIntent(row.content) !== 'greeting')?.options
      const manualEvidence = cleaned.manualEvidence ?? (!paperId && prior?.manualEvidence ? true : undefined)
      const anchored = manualEvidence ? undefined : paperId ?? (paperWide(intent) && explicit.size === 1 ? permittedPaper(chat, [...explicit][0]) : undefined)
        ?? (!refs.some((ref) => ref.kind === 'quote') ? permittedPaper(chat, prior?.paperId ?? chat.articleId) : undefined)
      const local = paperWide(intent) && !anchored && !refs.length ? selectPaperReply : ''
      const slots = Math.max(0, maxRefs - refs.length)
      let added: Reference[] = []
      if (anchored && slots) {
        const blocks = articles.blocks(anchored)
        if (intent === 'paper-access') added = refs.some((ref) => ref.kind === 'quote') ? [] : overviewEvidence(anchored, blocks, refs, Math.min(2, slots))
        else if (intent === 'overview') added = overviewEvidence(anchored, blocks, refs, Math.min(8, slots))
        else if (text.trim() && !verificationRequested(text)) added = relevantBlocks(anchored, blocks, text, refs).slice(0, slots)
      }
      return { intent, options: { ...cleaned, manualEvidence, paperId: anchored }, local, added }
    }
    const startReply = (chatId: string, replyId: string) => {
      const chat = chats.get(chatId)
      const last = chat.messages.at(-2)
      const intent = agentIntent(last?.content ?? '')
      const config = modelConfig(last?.options)
      const paperId = permittedPaper(chat, last?.options?.paperId)
      const local = paperWide(intent) && !paperId && !last?.refs?.length ? selectPaperReply : ''
      const resolve = turnResolver(intent, config)
      const localRun: ResearchRun = { identityVersion: researchPartner.version, provider: 'local' }
      const run: ResearchRun = local ? localRun : { identityVersion: researchPartner.version, provider: config.backend,
        model: config.backend === 'pi' ? config.piModel : config.backend === 'tokenhub' ? config.tokenHubModel : config.model }
      void chats.run(chatId, replyId, async (messages, signal, onDelta) => {
        const steps: string[] = []
        const progress = (label: string) => emit({ chatId, messageId: replyId, type: 'progress', label })
        if (local) return { content: local, reasoning: '' }
        if (intent === 'greeting' && last?.role === 'user') {
          const fallback = { content: greetingReply(last.content), reasoning: '', modelLabel: 'Margin · 本地', researchRun: localRun }
          if (!last.options?.modelId && config.backend !== 'pi' && !store.secret(config.backend)) return fallback
          progress('正在等待模型回答…')
          try {
            const result = await generate({ ...config, thinking: false }, modelMessages([{ ...last, refs: [], sources: [] }], resolve), AbortSignal.any([signal, AbortSignal.timeout(8_000)]), config.backend === 'tokenhub' ? onDelta : () => {})
            return result.content.trim() ? { content: result.content, reasoning: '' } : fallback
          } catch (error) { signal.throwIfAborted(); if (last.options?.modelId || config.backend === 'tokenhub') throw error; return fallback }
        }
        if (paperId && intent === 'paper-access' && last?.role === 'user' && !last.sources?.length) {
          chats.addEvidence(messages, overviewEvidence(paperId, articles.blocks(paperId), [], 2), resolve)
        }
        if (paperId && last?.role === 'user' && verificationRequested(last.content)) {
          const pinned = last.refs ?? [], blocks = articles.blocks(paperId), cap = Math.min(4, maxRefs - pinned.length)
          const toolDeadline = AbortSignal.timeout(15_000)
          progress('正在核对论文证据…')
          let found: Reference[] = []
          try {
            found = await runResearchTools({ id: paperId, title: articles.title(paperId), blocks, question: last.content, explicit: pinned, limit: cap },
              async (input, task) => {
                if (!permittedPaper(chat, paperId)) throw new Error('论文已不可用。')
                return (await generate({ ...config, thinking: false }, input, AbortSignal.any([task, AbortSignal.timeout(8_000)]), () => {})).content
              }, AbortSignal.any([signal, toolDeadline]), (tool) => { steps.push(toolLabels[tool]); progress(`${toolLabels[tool]}…`) })
          } catch (error) { if (!toolDeadline.aborted || signal.aborted) throw error }
          if (permittedPaper(chat, paperId)) {
            const evidence = found.length ? found : relevantBlocks(paperId, blocks, last.content, pinned).slice(0, cap)
            if (!found.length && evidence.length) steps.push('本地补找相关段落')
            chats.addEvidence(messages, evidence, resolve)
          }
        }
        progress(intent === 'overview' ? '正在根据论文原文撰写讲解…' : '正在等待模型回答…')
        const history = turnMessages(chat, intent === 'paper-access' ? messages.slice(-1) : messages, intent, resolve, paperId)
        const deadline = AbortSignal.timeout(75_000)
        try {
          return { ...await generate(config, history, AbortSignal.any([signal, deadline]), onDelta), researchSteps: [...new Set(steps)] }
        } catch (error) {
          if (deadline.aborted && !signal.aborted) throw new Error(config.backend === 'tokenhub' ? '模型在 75 秒内未完成回答。可以重试，或在模型设置中测试连接。' : '模型在 75 秒内未完成回答。可以降低思考强度后重新生成，或先在模型设置中测试连接。')
          throw error
        }
      }, emit, local ? 'Margin · 本地' : modelLabel(config), run)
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
    handle('chat:create', (input?: ChatInput) => {
      if (input?.projectId !== undefined && !projects.list().some((project) => project.id === input.projectId && (!input.articleId || project.articleIds.includes(input.articleId)))) throw new Error('项目不存在或不包含当前文章。')
      const allowed = allowedArticles(input?.projectId)
      if (allowed && Array.isArray(input?.refs) && input.refs.some((ref) => !validReference(ref) || !allowed.has(ref.articleId))) throw new Error('引用不在当前项目内。')
      return chats.create(input ?? {}, resolveRef)
    })
    handle('chat:rename', (id: string, title: string) => chats.rename(id, title))
    handle('chat:delete', async (id: string) => { if (await confirm(`删除对话「${chats.get(id).title}」？`, '删除后无法恢复。', '删除')) chats.remove(id) })
    handle('chat:preview', (id: string, content: string, refs: Reference[], workflow?: Workflow, options?: TurnOptions) => {
      const chat = chats.get(id)
      const context = turnContext(chat, content, refs, options)
      if (context.local) return { chars: 0, historyTurns: 0, added: [], local: true }
      const previous = context.intent === 'greeting' || context.intent === 'paper-access' ? [] : chat.messages.filter((message) => !message.pending)
      const resolve = turnResolver(context.intent, modelConfig(context.options))
      const greeting = context.intent === 'greeting'
      const message = chats.draft(chat, content, greeting ? [] : refs, resolve, greeting ? 'ask' : workflow, context.options, context.added)
      const wire = turnMessages(chat, [...previous, message], context.intent, resolve, context.options.paperId)
      return { chars: wire.reduce((n, row) => n + row.content.length, 0), historyTurns: Math.min(previous.filter((row) => row.role === 'user').length, 7), local: false,
        added: (message.sources ?? []).filter((source) => context.added.some((ref) => sameRef(ref, source.ref))) }
    })
    handle('chat:send', (id: string, content: string, refs: Reference[], workflow?: Workflow, options?: TurnOptions) => {
      const context = turnContext(chats.get(id), content, refs, options)
      const config = modelConfig(context.options)
      if (!context.local && (context.intent !== 'greeting' || context.options.modelId || config.backend === 'tokenhub') && config.backend !== 'pi' && !store.secret(config.backend)) {
        throw new Error(`请先在设置 → 模型中填写 ${config.backend === 'tokenhub' ? 'TokenHub' : 'DeepSeek'} API Key。`)
      }
      const resolve = turnResolver(context.intent, config)
      const { chat, replyId } = chats.addTurn(id, content, context.intent === 'greeting' ? [] : refs, resolve, context.local || context.intent === 'greeting' ? 'ask' : workflow, context.options, context.added)
      startReply(id, replyId); return chat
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
