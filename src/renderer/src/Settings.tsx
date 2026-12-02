import { useEffect, useRef, useState } from 'react'
import { Check, ClipboardList, FolderOpen, Keyboard, Languages, Monitor, Moon, Network, Palette, Sparkles, Sun, BookOpen, Database, FileSearch } from 'lucide-react'
import type { Secrets } from '../../shared/articles'
import { chatModelLabel, defaultSettings, languages, pageWidths, targetLanguages, shortcutLabels, uiFonts, tokenHubBaseUrl, tokenHubModelPattern, validBaseUrl, validPiModel, validProxy, type Settings as Prefs, type ShortcutAction, type TokenHubCatalog } from '../../shared/settings'
import { api, errorText, mac } from './api'
import { Manual } from './Manual'
import { ReleaseNotes } from './ReleaseNotes'
import { comboOf, displayCombo } from './shortcuts'

type Section = 'appearance' | 'reading' | 'model' | 'translation' | 'parsing' | 'network' | 'data' | 'shortcuts' | 'manual' | 'releases'
const sections: [Section, string, typeof Palette][] = [
  ['appearance', '外观', Palette], ['reading', '阅读', BookOpen], ['model', '模型', Sparkles], ['translation', '翻译', Languages], ['parsing', '解析', FileSearch],
  ['network', '网络', Network], ['data', '数据', Database], ['shortcuts', '快捷键', Keyboard], ['manual', '用户手册', BookOpen], ['releases', '更新日志', ClipboardList],
]
const accents = ['#8b7cf6', '#4f8cf7', '#2fa37a', '#e0913a', '#e0556b', '#7a7d86']
type Props = { initialSection?: Section; settings: Prefs; secrets: Secrets; tokenHubCatalog: TokenHubCatalog; onRefreshTokenHub: () => void; onChange: (settings: Prefs) => void; onSecrets: (service: keyof Secrets) => void; onError: (message: string) => void
  /** Changes whenever a config file was imported, so fields that copy settings re-read them. */
  revision: number; onConfigImported: () => void }

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <div className="set-row"><div className="set-label">{label}{hint && <small>{hint}</small>}</div><div className="set-control">{children}</div></div>
}
function Toggle({ value, onChange }: { value: boolean; onChange: (value: boolean) => void }) {
  return <button role="switch" aria-checked={value} className={`toggle${value ? ' on' : ''}`} onClick={() => onChange(!value)}><span /></button>
}
function Segmented<T extends string | number>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (value: T) => void }) {
  return <div className="segmented">{options.map(([v, label]) => <button key={String(v)} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>{label}</button>)}</div>
}
function Slider({ value, min, max, step, unit, onChange }: { value: number; min: number; max: number; step: number; unit?: string; onChange: (value: number) => void }) {
  return <div className="slider"><input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} /><span>{value}{unit}</span></div>
}

function SecretField({ service, configured, onSaved, onError }: { service: keyof Secrets; configured: boolean; onSaved: (service: keyof Secrets) => void; onError: (m: string) => void }) {
  const [value, setValue] = useState('')
  const [saved, setSaved] = useState(false)
  const save = (next: string) => api.setSecret(service, next).then(() => { setValue(''); setSaved(true); setTimeout(() => setSaved(false), 1500); onSaved(service) }).catch((e) => onError(errorText(e)))
  return (
    <div className="secret">
      <input type="password" autoComplete="off" spellCheck={false} value={value} placeholder={configured ? '已配置（输入新 Key 以替换）' : '粘贴 API Key'} onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && value.trim()) void save(value) }} />
      <button className="primary" disabled={!value.trim()} onClick={() => void save(value)}>{saved ? <Check size={14} /> : '保存'}</button>
      {configured && <button onClick={() => { if (window.confirm('移除已保存的 Key？')) void save('') }}>移除</button>}
    </div>
  )
}

function ShortcutField({ action, value, onChange }: { action: ShortcutAction; value: string; onChange: (value: string) => void }) {
  const [recording, setRecording] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <button ref={button} className={`kbd-field${recording ? ' rec' : ''}`} aria-label={`${shortcutLabels[action]}快捷键`}
      onClick={() => setRecording(true)} onBlur={() => setRecording(false)}
      onKeyDown={(e) => {
        if (!recording) return
        e.preventDefault(); e.stopPropagation()
        if (e.key === 'Escape') { setRecording(false); return }
        const combo = comboOf(e.nativeEvent)
        if (combo && /Mod|Ctrl|Alt|^F\d/.test(combo)) { onChange(combo); setRecording(false); button.current?.blur() }
      }}>
      {recording ? '按下新的组合键…' : displayCombo(value)}
    </button>
  )
}

export function SettingsPage({ initialSection = 'appearance', settings, secrets, tokenHubCatalog, onRefreshTokenHub, onChange, onSecrets, onError, revision, onConfigImported }: Props) {
  const [section, setSection] = useState<Section>(initialSection)
  const [status, setStatus] = useState<Record<string, string>>({})
  const [dataPath, setDataPath] = useState('')
  const [proxy, setProxy] = useState(settings.network.proxy)
  const [baseUrl, setBaseUrl] = useState(settings.model.baseUrl)
  const [tokenHubModel, setTokenHubModel] = useState(settings.model.tokenHubModel)
  const latestSettings = useRef(settings)
  latestSettings.current = settings
  const [modelProvider, setModelProvider] = useState(settings.model.backend)
  const [piModel, setPiModel] = useState(settings.model.piModel)
  const [piDir, setPiDir] = useState('')
  const [transUrl, setTransUrl] = useState(settings.translation.baseUrl)
  const [transModel, setTransModel] = useState(settings.translation.model)
  useEffect(() => { void api.dataPath().then(setDataPath); void api.piAgentPath().then(setPiDir) }, [])
  useEffect(() => {
    if (!revision) return
    setProxy(settings.network.proxy); setBaseUrl(settings.model.baseUrl); setTokenHubModel(settings.model.tokenHubModel)
    setModelProvider(settings.model.backend); setPiModel(settings.model.piModel)
    setTransUrl(settings.translation.baseUrl); setTransModel(settings.translation.model)
    // Only re-read when a config file changed settings; the other fields are the user's live edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision])
  const update = <K extends keyof Prefs>(key: K, patch: Partial<Prefs[K]>) => {
    const current = latestSettings.current
    const next = { ...current, [key]: { ...current[key], ...patch } }
    latestSettings.current = next
    onChange(next)
  }
  const testValue = (modelProvider === 'pi' ? piModel : modelProvider === 'tokenhub' ? tokenHubModel : baseUrl).trim()
  const canTestModel = modelProvider === 'pi' ? validPiModel(testValue) : modelProvider === 'tokenhub' ? tokenHubModelPattern.test(testValue) : validBaseUrl(testValue)
  const modelTestKey = `model:${modelProvider}`
  const a = settings.appearance, r = settings.reading, m = settings.model, p = settings.parsing, t = settings.translation
  const test = (key: string, task: () => Promise<string>) => {
    setStatus((s) => ({ ...s, [key]: '测试中…' }))
    task().then((text) => setStatus((s) => ({ ...s, [key]: `✓ ${text}` }))).catch((e) => setStatus((s) => ({ ...s, [key]: `✕ ${errorText(e)}` })))
  }
  const preset = (Object.entries(pageWidths) as [string, number][]).find(([, width]) => width === a.pageWidth)?.[0] ?? 'custom'
  const duplicates = Object.values(settings.shortcuts).filter((v, i, all) => all.indexOf(v) !== i)

  return (
    <div className="settings">
      <nav className="set-nav">{sections.map(([id, label, Icon]) => <button key={id} className={section === id ? 'on' : ''} onClick={() => setSection(id)}><Icon size={15} />{label}</button>)}</nav>
      <div className="set-body">
        {section === 'appearance' && <>
          <h2>外观</h2>
          <Row label="主题"><Segmented value={a.theme} onChange={(theme) => update('appearance', { theme })} options={[['system', '跟随系统'], ['light', '浅色'], ['dark', '深色'], ['sepia', '护眼']]} /></Row>
          <Row label="强调色" hint="划线、批注边条和按钮">
            <div className="swatches">{accents.map((color) => <button key={color} title={color} className={color === a.accent ? 'on' : ''} style={{ background: color }} onClick={() => update('appearance', { accent: color })} />)}
              <input type="color" value={a.accent} onChange={(e) => update('appearance', { accent: e.target.value })} title="自定义颜色" /></div>
          </Row>
          <Row label="界面字体"><select value={a.uiFont} onChange={(e) => update('appearance', { uiFont: e.target.value })}>{uiFonts.map((font) => <option key={font} value={font}>{font === 'system-ui' ? '系统默认' : font}</option>)}</select></Row>
          <Row label="正文字体">
            <Segmented value={a.bodyFont} onChange={(bodyFont) => update('appearance', { bodyFont })} options={[['sans', '无衬线'], ['serif', '衬线'], ['custom', '自定义']]} />
            {a.bodyFont === 'custom' && <input className="inline" value={a.customBodyFont} placeholder="字体名，如 LXGW WenKai" onChange={(e) => update('appearance', { customBodyFont: e.target.value })} />}
          </Row>
          <Row label="正文字号"><Slider value={a.fontSize} min={12} max={26} step={1} unit=" px" onChange={(fontSize) => update('appearance', { fontSize })} /></Row>
          <Row label="行高"><Slider value={a.lineHeight} min={1.2} max={2.4} step={0.05} onChange={(lineHeight) => update('appearance', { lineHeight })} /></Row>
          <Row label="段落间距"><Slider value={a.paragraphSpacing} min={0} max={2} step={0.1} unit=" em" onChange={(paragraphSpacing) => update('appearance', { paragraphSpacing })} /></Row>
          <Row label="页面宽度">
            <Segmented value={preset} onChange={(v) => v !== 'custom' && update('appearance', { pageWidth: pageWidths[v as keyof typeof pageWidths] })} options={[['narrow', '窄'], ['medium', '中'], ['wide', '宽'], ['custom', '自定义']]} />
            <Slider value={a.pageWidth} min={480} max={1400} step={20} unit=" px" onChange={(pageWidth) => update('appearance', { pageWidth })} />
          </Row>
          <Row label="减少动效"><Toggle value={a.reduceMotion} onChange={(reduceMotion) => update('appearance', { reduceMotion })} /></Row>
          <div className="preview" aria-label="预览"><h3>预览</h3><p>Looped Transformers repeatedly apply the same block across recurrent steps. 循环 Transformer 在多个步骤中重复使用同一组层，<u className="mk">以参数共享换取更深的计算</u>。</p></div>
        </>}

        {section === 'reading' && <>
          <h2>阅读</h2>
          <Row label="打开文章时左栏显示"><Segmented value={r.defaultTab} onChange={(defaultTab) => update('reading', { defaultTab })} options={[['toc', '目录'], ['notes', '批注'], ['library', '文库'], ['chats', '对话']]} /></Row>
          <Row label="段落笔记默认折叠" hint="折叠后只显示「N 条笔记」"><Toggle value={r.notesCollapsed} onChange={(notesCollapsed) => update('reading', { notesCollapsed })} /></Row>
          <Row label="阅读视图" hint="也可在文章顶栏切换"><Segmented value={r.view} onChange={(view) => update('reading', { view })} options={[['original', '原文'], ['bilingual', '双语'], ['parallel', '双栏对照'], ['translation', '仅译文']]} /></Row>
          <Row label="图片最大宽度"><Slider value={r.imageMaxWidth} min={30} max={100} step={5} unit=" %" onChange={(imageMaxWidth) => update('reading', { imageMaxWidth })} /></Row>
        </>}

        {section === 'model' && <>
          <h2>Agent 模型</h2>
          <Row label="配置服务商" hint="各自独立保存。配置后可直接在聊天里切换，不影响已有回答。"><Segmented value={modelProvider} options={[[ 'deepseek', 'DeepSeek' ], [ 'tokenhub', '腾讯云 TokenHub' ], [ 'pi', '本机 Pi' ]]} onChange={setModelProvider} /></Row>
          <Row label="新对话默认模型"><span>{chatModelLabel(m)}</span>{m.backend !== modelProvider && <button type="button" onClick={() => update('model', { backend: modelProvider })}>将此服务商设为默认</button>}</Row>
          {modelProvider === 'pi' ? <>
            <Row label="Pi 可执行文件" hint="默认自动查找。只选择你信任的 Pi。"><code className="path">{m.piPath || '自动查找'}</code>
              <button onClick={() => { void api.choosePiExecutable().then((piPath) => { if (piPath !== null) update('model', { piPath }) }).catch((e) => onError(errorText(e))) }}>选择…</button>
              {m.piPath && <button onClick={() => { void api.choosePiExecutable(true).then(() => update('model', { piPath: '' })).catch((e) => onError(errorText(e))) }}>自动查找</button>}
            </Row>
            <Row label="Pi 模型" hint="填写 Pi 支持的 provider/model，用 pi --list-models 查看。"><input className={validPiModel(piModel) ? '' : 'invalid'} value={piModel} onChange={(e) => setPiModel(e.target.value)} onBlur={() => validPiModel(piModel.trim()) ? update('model', { piModel: piModel.trim() }) : setPiModel(m.piModel)} /></Row>
            <Row label="Pi 授权目录" hint="Margin 使用独立配置，不会读取或复制你现有的登录文件。"><code className="path">{piDir}</code></Row>
            <p className="hint">首次使用请在终端登录对应提供商。例如使用 ChatGPT 授权（openai-codex）：</p>
            {piDir && <code className="path">PI_CODING_AGENT_DIR='{piDir.replace(/'/g, "'\\''")}' pi auth login openai-codex</code>}
            <p className="hint">Pi 在本机转发；云端模型仍会收到发送的文章引用与对话历史。不启用工具、扩展或 MCP。</p>
          </> : modelProvider === 'tokenhub' ? <>
          <Row label="聊天 API Key" hint="单独保存在本机，不与翻译共用。"><SecretField service="tokenhub" configured={secrets.tokenhub} onSaved={onSecrets} onError={onError} /></Row>
          <Row label="Base URL"><code className="path">{tokenHubBaseUrl}</code></Row>
          <Row label="模型目录" hint="保存聊天 Key 后自动读取，实际对话能力以服务商为准。">
            <button type="button" disabled={!secrets.tokenhub || tokenHubCatalog.loading} onClick={onRefreshTokenHub}>刷新模型</button>
            <span className="status" role="status">{!secrets.tokenhub ? '请先保存聊天 Key' : tokenHubCatalog.loading ? '正在读取…' : tokenHubCatalog.error ? `无法读取目录，可手动填写。${tokenHubCatalog.error}` : tokenHubCatalog.models.length ? `已发现 ${tokenHubCatalog.models.length} 个模型` : '目录未返回模型，可手动填写。'}</span>
          </Row>
          <Row label="TokenHub 默认模型" hint="可从目录选择或手填 ID。聊天优先使用流式输出。"><input list="tokenhub-model-ids" aria-label="TokenHub 默认模型" className={tokenHubModelPattern.test(tokenHubModel.trim()) ? '' : 'invalid'} value={tokenHubModel} maxLength={128} onChange={(event) => setTokenHubModel(event.target.value)} onBlur={() => {
            const model = tokenHubModel.trim()
            if (tokenHubModelPattern.test(model)) update('model', { tokenHubModel: model })
            else setTokenHubModel(m.tokenHubModel)
          }} /><datalist id="tokenhub-model-ids">{tokenHubCatalog.models.map((id) => <option key={id} value={id} />)}</datalist></Row>
          </> : <>
          <Row label="API Key" hint="经系统钥匙串加密保存在本机"><SecretField service="deepseek" configured={secrets.deepseek} onSaved={onSecrets} onError={onError} /></Row>
          <Row label="Base URL" hint="OpenAI 兼容接口">
            <input className={validBaseUrl(baseUrl) ? '' : 'invalid'} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} onBlur={() => validBaseUrl(baseUrl) ? update('model', { baseUrl }) : setBaseUrl(m.baseUrl)} />
          </Row>
          <Row label="模型"><Segmented value={m.model} onChange={(model) => update('model', { model })} options={[['deepseek-flash', 'deepseek-flash'], ['deepseek-v4-pro', 'deepseek-v4-pro']]} /></Row>
          <Row label="思考模式" hint="先推理再回答，较慢但更准确"><Toggle value={m.thinking} onChange={(thinking) => update('model', { thinking })} /></Row>
          {m.thinking && <Row label="思考强度"><Segmented value={m.effort} onChange={(effort) => update('model', { effort })} options={[['low', '低'], ['high', '高'], ['max', '最高']]} /></Row>}
          </>}
          <Row label="上下文窗口" hint="决定能整篇放进对话的论文数量"><Segmented<Prefs['model']['contextWindow']> value={m.contextWindow} onChange={(contextWindow) => update('model', { contextWindow })} options={[[262144, '256K'], [1048576, '1M']]} /></Row>
          <Row label="整篇引用上限" hint="用 @ 手动引用整篇文章时，超过则只发送目录和摘要"><Slider value={m.fullTextLimit / 1000} min={20} max={2000} step={20} unit=" k 字符" onChange={(v) => update('model', { fullTextLimit: v * 1000 })} /></Row>
          <Row label="连接测试"><button disabled={!canTestModel || status[modelTestKey] === '测试中…'} onClick={() => test(modelTestKey, async () => {
            const result = await api.testModel(modelProvider, testValue)
            if (modelProvider === 'pi' && !latestSettings.current.model.piEnabled) update('model', { piEnabled: true })
            return result
          })}>测试连接</button><span className="status">{status[modelTestKey]}</span></Row>
        </>}

        {section === 'translation' && <>
          <h2>翻译</h2>
          <Row label="API Key" hint="腾讯 TokenHub 或其他 OpenAI 兼容接口"><SecretField service="translate" configured={secrets.translate} onSaved={onSecrets} onError={onError} /></Row>
          <Row label="Base URL">
            <input className={validBaseUrl(transUrl) ? '' : 'invalid'} value={transUrl} onChange={(e) => setTransUrl(e.target.value)} onBlur={() => validBaseUrl(transUrl) ? update('translation', { baseUrl: transUrl }) : setTransUrl(t.baseUrl)} />
          </Row>
          <Row label="模型"><input value={transModel} onChange={(e) => setTransModel(e.target.value)} onBlur={() => /^[\w.:/-]{1,80}$/.test(transModel) ? update('translation', { model: transModel }) : setTransModel(t.model)} /></Row>
          <Row label="目标语言" hint="更改后需要重新翻译"><select value={t.target} onChange={(e) => update('translation', { target: e.target.value })}>{targetLanguages.map((lang) => <option key={lang} value={lang}>{lang}</option>)}</select></Row>
          <Row label="导入后自动翻译" hint="解析完成后在后台翻译全文"><Toggle value={t.auto} onChange={(auto) => update('translation', { auto })} /></Row>
          <Row label="并发请求数" hint="越大越快，过大可能被限流"><Slider value={t.concurrency} min={1} max={8} step={1} onChange={(concurrency) => update('translation', { concurrency })} /></Row>
          <Row label="连接测试" hint="翻译请求始终直连"><button onClick={() => test('translation', api.testTranslation)}>测试翻译</button><span className="status">{status.translation}</span></Row>
          <p className="hint">翻译以段落为单位进行，公式、代码、参考文献和作者信息不翻译。段落原文改变（例如重新解析）后，只会补译变化的部分。</p>
        </>}

        {section === 'parsing' && <>
          <h2>解析（MinerU）</h2>
          <Row label="API Key"><SecretField service="mineru" configured={secrets.mineru} onSaved={onSecrets} onError={onError} /></Row>
          <Row label="解析模型" hint="对新导入和重新解析生效"><Segmented value={p.modelVersion} onChange={(modelVersion) => update('parsing', { modelVersion })} options={[['pipeline', 'Pipeline（默认）'], ['vlm', 'VLM']]} /></Row>
          <Row label="文档语言"><select value={p.language} onChange={(e) => update('parsing', { language: e.target.value })}>{languages.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></Row>
          <Row label="OCR" hint="默认开启；可尝试修复缺字和扫描件，原生 PDF 也可按需关闭"><Toggle value={p.ocr} onChange={(ocr) => update('parsing', { ocr })} /></Row>
          <Row label="公式识别" hint="VLM 下只影响行内公式"><Toggle value={p.formula} onChange={(formula) => update('parsing', { formula })} /></Row>
          <Row label="表格识别"><Toggle value={p.table} onChange={(table) => update('parsing', { table })} /></Row>
        </>}

        {section === 'network' && <>
          <h2>网络</h2>
          <Row label="HTTP 代理" hint="DeepSeek 使用此代理；留空跟随系统。MinerU 和翻译服务始终直连。">
            <input className={validProxy(proxy.trim()) ? '' : 'invalid'} value={proxy} placeholder="http://127.0.0.1:7890" onChange={(e) => setProxy(e.target.value)}
              onBlur={() => validProxy(proxy.trim()) ? update('network', { proxy: proxy.trim() }) : setProxy(settings.network.proxy)} />
          </Row>
          <Row label="MinerU 直连" hint="只测试网络，不上传论文或校验 API Key"><button onClick={() => test('mineru', api.testMineru)}>测试 MinerU 直连</button><span className="status">{status.mineru}</span></Row>
        </>}

        {section === 'data' && <>
          <h2>数据</h2>
          <Row label="存储位置" hint="文章、解析结果、笔记与对话"><code className="path">{dataPath}</code><button onClick={() => api.revealData().catch((e) => onError(errorText(e)))}><FolderOpen size={14} />{mac ? '在 Finder 中打开' : '在文件管理器中打开'}</button></Row>
          <Row label="导出全部笔记" hint="按文章分组的 Markdown"><button onClick={() => api.exportAllNotes().catch((e) => onError(errorText(e)))}>导出…</button></Row>
          <Row label="清理缓存" hint="清除网络与图片缓存，不影响文章和笔记"><button onClick={() => api.clearCache().then(() => setStatus((s) => ({ ...s, cache: '✓ 已清理' }))).catch((e) => onError(errorText(e)))}>清理</button><span className="status">{status.cache}</span></Row>
          <Row label="配置文件" hint="用一个 JSON 文件设置所有 API Key、地址和模型。文件中的密钥是明文，导入后请删除该文件。">
            <button onClick={() => api.importConfig().then((result) => {
              if (!result) return
              onConfigImported()
              setStatus((s) => ({ ...s, config: `✓ 已从 ${result.file} 导入${result.applied.length ? `：${result.applied.join('、')}` : ''}。${result.warnings.length ? ` 未采用：${result.warnings.join('；')}` : ''} 请删除该文件。` }))
            }).catch((e) => onError(errorText(e)))}>导入…</button>
            <button onClick={() => api.exportConfig().then((saved) => { if (saved) setStatus((s) => ({ ...s, config: '✓ 已导出模板，密钥留空。' })) }).catch((e) => onError(errorText(e)))}>导出模板…</button>
            <span className="status">{status.config}</span>
          </Row>
        </>}

        {section === 'manual' && <Manual />}
        {section === 'releases' && <ReleaseNotes />}

        {section === 'shortcuts' && <>
          <h2>快捷键</h2>
          {(Object.keys(shortcutLabels) as ShortcutAction[]).map((action) => (
            <Row key={action} label={shortcutLabels[action]} hint={duplicates.includes(settings.shortcuts[action]) ? '与其他快捷键冲突' : undefined}>
              <ShortcutField action={action} value={settings.shortcuts[action]} onChange={(value) => update('shortcuts', { [action]: value })} />
              {settings.shortcuts[action] !== defaultSettings.shortcuts[action] && <button onClick={() => update('shortcuts', { [action]: defaultSettings.shortcuts[action] })}>恢复默认</button>}
            </Row>
          ))}
          <p className="hint">点击快捷键后按下新的组合键，需包含 {displayCombo('Mod')}、⌥ 或 ⌃。Esc 取消。</p>
        </>}
      </div>
    </div>
  )
}
export const themeIcons = { system: Monitor, light: Sun, dark: Moon, sepia: BookOpen }
