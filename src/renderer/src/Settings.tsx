import { useEffect, useRef, useState } from 'react'
import { Check, ClipboardList, FolderOpen, Keyboard, Monitor, Moon, Network, Palette, RefreshCw, Sparkles, Sun, BookOpen, Database, FileSearch } from 'lucide-react'
import type { Secrets } from '../../shared/articles'
import { defaultSettings, effortLabel, engineIds, engineNames, languages, pageWidths, targetLanguages, shortcutLabels, uiFonts, tokenHubBaseUrl, tokenHubModelPattern, validBaseUrl, validProxy, type EngineId, type Settings as Prefs, type ShortcutAction } from '../../shared/settings'
import type { EngineStatus } from '../../shared/study'
import { api, errorText, mac } from './api'
import { Manual } from './Manual'
import { ReleaseNotes } from './ReleaseNotes'
import { comboOf, displayCombo } from './shortcuts'

export type Section = 'appearance' | 'reading' | 'ai' | 'parsing' | 'network' | 'data' | 'shortcuts' | 'manual' | 'releases'
const sections: [Section, string, typeof Palette][] = [
  ['appearance', '外观', Palette], ['reading', '阅读', BookOpen], ['ai', 'AI 引擎', Sparkles], ['parsing', '解析', FileSearch],
  ['network', '网络', Network], ['data', '数据', Database], ['shortcuts', '快捷键', Keyboard], ['manual', '用户手册', BookOpen], ['releases', '更新日志', ClipboardList],
]
const accents = ['#7b6cf0', '#4f8cf7', '#2fa37a', '#e0913a', '#e0556b', '#7a7d86']
type Props = { initialSection?: Section; settings: Prefs; secrets: Secrets; engines: EngineStatus[]; onRefreshEngines: (force?: boolean) => Promise<void>
  onChange: (settings: Prefs) => void; onSecrets: (service: keyof Secrets) => void; onError: (message: string) => void; onConfigImported: () => void }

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

export function SettingsPage({ initialSection = 'appearance', settings, secrets, engines, onRefreshEngines, onChange, onSecrets, onError, onConfigImported }: Props) {
  const [section, setSection] = useState<Section>(initialSection)
  const [status, setStatus] = useState<Record<string, string>>({})
  const [dataPath, setDataPath] = useState('')
  const [proxy, setProxy] = useState(settings.network.proxy)
  const [baseUrl, setBaseUrl] = useState(settings.ai.deepseek.baseUrl)
  const [tokenHubModel, setTokenHubModel] = useState(settings.ai.tokenhub.model)
  const [shown, setShown] = useState<EngineId>(settings.ai.engine)
  const [detecting, setDetecting] = useState(false)
  const latestSettings = useRef(settings)
  latestSettings.current = settings
  useEffect(() => { void api.dataPath().then(setDataPath) }, [])
  const update = <K extends keyof Prefs>(key: K, patch: Partial<Prefs[K]>) => {
    const current = latestSettings.current
    const next = { ...current, [key]: { ...current[key], ...patch } }
    latestSettings.current = next
    onChange(next)
  }
  const updateEngine = <E extends EngineId>(id: E, patch: Partial<Prefs['ai'][E]>) => update('ai', { [id]: { ...latestSettings.current.ai[id], ...patch } } as Partial<Prefs['ai']>)
  const a = settings.appearance, r = settings.reading, p = settings.parsing, ai = settings.ai
  const test = (key: string, task: () => Promise<string>) => {
    setStatus((s) => ({ ...s, [key]: '测试中…' }))
    task().then((text) => setStatus((s) => ({ ...s, [key]: `✓ ${text}` }))).catch((e) => setStatus((s) => ({ ...s, [key]: `✕ ${errorText(e)}` })))
  }
  const preset = (Object.entries(pageWidths) as [string, number][]).find(([, width]) => width === a.pageWidth)?.[0] ?? 'custom'
  const duplicates = Object.values(settings.shortcuts).filter((v, i, all) => all.indexOf(v) !== i)
  const detect = () => { setDetecting(true); void onRefreshEngines(true).finally(() => setDetecting(false)) }
  const engine = engines.find((row) => row.id === shown)
  const chosenModel = engine?.models.find((row) => row.id === ai[shown].model) ?? engine?.models.find((row) => row.isDefault) ?? engine?.models[0]
  const efforts = chosenModel?.efforts ?? []
  const effortValue = efforts.includes(ai[shown].effort) ? ai[shown].effort : efforts.at(-1) ?? ''
  const pathOf = (id: 'codex' | 'pi') => ai[id].path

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
          <Row label="打开文章时左栏显示"><Segmented value={r.defaultTab} onChange={(defaultTab) => update('reading', { defaultTab })} options={[['toc', '目录'], ['notes', '批注']]} /></Row>
          <Row label="阅读视图" hint="也可在文章顶栏切换"><Segmented value={r.view} onChange={(view) => update('reading', { view })} options={[['original', '原文'], ['bilingual', '双语'], ['parallel', '双栏对照'], ['translation', '仅译文']]} /></Row>
          <Row label="AI 导读默认收起" hint="收起后节标题下只留一个「AI 导读」按钮"><Toggle value={r.guidesCollapsed} onChange={(guidesCollapsed) => update('reading', { guidesCollapsed })} /></Row>
          <Row label="打开批注栏" hint={`也可按 ${displayCombo(settings.shortcuts.toggleMargin)}`}><Toggle value={r.marginOpen} onChange={(marginOpen) => update('reading', { marginOpen })} /></Row>
          <Row label="图片最大宽度"><Slider value={r.imageMaxWidth} min={30} max={100} step={5} unit=" %" onChange={(imageMaxWidth) => update('reading', { imageMaxWidth })} /></Row>
        </>}

        {section === 'ai' && <>
          <h2>AI 引擎</h2>
          <p className="hint">AI 学习和批注提问都使用这里选中的引擎。本机 Agent 使用你自己的登录；云端 API 使用你填写的 Key。</p>
          <div className="engine-cards">{engineIds.map((id) => {
            const row = engines.find((e) => e.id === id)
            return <button key={id} className={`engine-card${shown === id ? ' shown' : ''}${ai.engine === id ? ' chosen' : ''}`} onClick={() => setShown(id)}>
              <span className="engine-name">{engineNames[id]}{ai.engine === id && <i>使用中</i>}</span>
              <span className={`engine-state${row?.available ? ' ok' : ''}`}>{row ? row.detail : '检测中…'}</span>
            </button>
          })}</div>
          <Row label="本机检测" hint="从登录 shell 的 PATH 和常见安装目录查找 codex、pi"><button disabled={detecting} onClick={detect}><RefreshCw size={13} className={detecting ? 'spin' : ''} />{detecting ? '检测中…' : '重新检测'}</button></Row>
          <h3 className="sub-head">{engineNames[shown]}{ai.engine !== shown && <button className="primary small" onClick={() => update('ai', { engine: shown })}>使用这个引擎</button>}</h3>
          {(shown === 'codex' || shown === 'pi') && <Row label="可执行文件" hint="默认自动查找。只选择你信任的程序。"><code className="path">{pathOf(shown) || engine?.path || '自动查找'}</code>
            <button onClick={() => { void api.chooseExecutable(shown).then((path) => { if (path !== null) { updateEngine(shown, { path }); void onRefreshEngines(true) } }).catch((e) => onError(errorText(e))) }}>选择…</button>
            {pathOf(shown) && <button onClick={() => { void api.chooseExecutable(shown, true).then(() => { updateEngine(shown, { path: '' }); void onRefreshEngines(true) }).catch((e) => onError(errorText(e))) }}>自动查找</button>}
          </Row>}
          {shown === 'deepseek' && <>
            <Row label="API Key" hint="经系统钥匙串加密保存在本机"><SecretField service="deepseek" configured={secrets.deepseek} onSaved={onSecrets} onError={onError} /></Row>
            <Row label="Base URL" hint="OpenAI 兼容接口"><input className={validBaseUrl(baseUrl) ? '' : 'invalid'} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} onBlur={() => validBaseUrl(baseUrl) ? updateEngine('deepseek', { baseUrl: baseUrl.replace(/\/+$/, '') }) : setBaseUrl(ai.deepseek.baseUrl)} /></Row>
          </>}
          {shown === 'tokenhub' && <>
            <Row label="API Key" hint="经系统钥匙串加密保存在本机"><SecretField service="tokenhub" configured={secrets.tokenhub} onSaved={onSecrets} onError={onError} /></Row>
            <Row label="Base URL"><code className="path">{tokenHubBaseUrl}</code></Row>
            <Row label="模型" hint="从目录选择或手填模型 ID"><input list="tokenhub-model-ids" className={tokenHubModelPattern.test(tokenHubModel.trim()) ? '' : 'invalid'} value={tokenHubModel} maxLength={128} onChange={(e) => setTokenHubModel(e.target.value)}
              onBlur={() => { const model = tokenHubModel.trim(); if (tokenHubModelPattern.test(model)) updateEngine('tokenhub', { model }); else setTokenHubModel(ai.tokenhub.model) }} />
              <datalist id="tokenhub-model-ids">{engine?.models.map((m) => <option key={m.id} value={m.id} />)}</datalist></Row>
          </>}
          {shown !== 'tokenhub' && <Row label="模型" hint={shown === 'codex' || shown === 'pi' ? '列表来自本机 Agent' : undefined}>
            {engine?.models.length ? <select value={chosenModel?.id ?? ''} onChange={(e) => updateEngine(shown, { model: e.target.value } as Partial<Prefs['ai'][typeof shown]>)}>
              {engine.models.map((m) => <option key={m.id} value={m.id}>{m.label}{m.isDefault ? '（默认）' : ''}</option>)}</select>
              : <span className="hint">{engine?.available === false ? '引擎不可用，无法读取模型' : '读取中…'}</span>}
          </Row>}
          {efforts.length > 0 && <Row label="思考程度" hint="默认最高。越高越准确，也越慢、越耗用量。批注提问时可以临时调整。">
            <Segmented value={effortValue} options={efforts.map((e) => [e, effortLabel(e)] as [string, string])} onChange={(effort) => updateEngine(shown, { effort } as Partial<Prefs['ai'][typeof shown]>)} />
          </Row>}
          <Row label="连接测试"><button disabled={!engine?.available || status[`engine:${shown}`] === '测试中…'} onClick={() => test(`engine:${shown}`, () => api.testEngine(shown))}>测试连接</button><span className="status">{status[`engine:${shown}`]}</span></Row>
          <Row label="目标语言" hint="AI 学习的译文和批注回答使用的语言。已学完的文章不受影响。"><select value={ai.target} onChange={(e) => update('ai', { target: e.target.value })}>{targetLanguages.map((lang) => <option key={lang} value={lang}>{lang}</option>)}</select></Row>
          <p className="hint">AI 学习会把整篇解析正文发给所选模型的服务商；批注提问会带上这篇论文的学习记录和你的批注。本机 Codex、Pi 在本机转发，但模型在云端时内容仍会发出，并计入你的 ChatGPT 或模型额度。Margin 在 Codex 里建的会话会出现在你的 Codex 历史中。Margin 不给 Agent 任何工具；Codex 一旦尝试调用工具，这一轮会被立即停止。</p>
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
          <Row label="HTTP 代理" hint="DeepSeek、TokenHub 使用此代理；留空跟随系统。MinerU 始终直连。本机 Agent 使用它们自己的网络设置。">
            <input className={validProxy(proxy.trim()) ? '' : 'invalid'} value={proxy} placeholder="http://127.0.0.1:7890" onChange={(e) => setProxy(e.target.value)}
              onBlur={() => validProxy(proxy.trim()) ? update('network', { proxy: proxy.trim() }) : setProxy(settings.network.proxy)} />
          </Row>
          <Row label="MinerU 直连" hint="只测试网络，不上传论文或校验 API Key"><button onClick={() => test('mineru', api.testMineru)}>测试 MinerU 直连</button><span className="status">{status.mineru}</span></Row>
        </>}

        {section === 'data' && <>
          <h2>数据</h2>
          <Row label="存储位置" hint="文章、解析结果、学习记录、译文与批注"><code className="path">{dataPath}</code><button onClick={() => api.revealData().catch((e) => onError(errorText(e)))}><FolderOpen size={14} />{mac ? '在 Finder 中打开' : '在文件管理器中打开'}</button></Row>
          <Row label="导出全部批注" hint="按文章分组的 Markdown"><button onClick={() => api.exportAllNotes().catch((e) => onError(errorText(e)))}>导出…</button></Row>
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
