import { useState } from 'react'
import { BookOpen, Search } from 'lucide-react'
import { mac } from './api'

const mod = mac ? '⌘' : 'Ctrl+'
const command = `${mod}K`, prefs = `${mod},`, find = `${mod}F`
const chapters = [
  { id: 'start', title: '快速上手', text: `打开「设置 → 解析」，填写你自己的 MinerU API Key；再到「设置 → AI 引擎」选一个引擎：本机 Codex、本机 Pi，或填写 DeepSeek、腾讯云 TokenHub 的 API Key。然后在文库点「导入 PDF」「链接」，或直接把 PDF 拖进窗口。上传前会请你确认；链接应是公开的 HTTPS PDF 或网页。` },
  { id: 'study', title: 'AI 学习', text: '解析完成后，文章出现在文库的「AI 学习」区。点「AI 学习」，AI 先通读全文，写下全文主线、各节导读和术语表，再按章节从头到尾翻译。翻译时它看得到全文和自己的笔记，所以术语前后一致。一次学习一篇，其余排队；可以暂停，退出应用后下次会从中断的那一段继续。学完之前文章打不开。' },
  { id: 'reading', title: '阅读与标记', text: `左栏切换目录和批注；用 ${find} 搜索当前文章。顶栏切换原文、双语、对照、译文，「导读」开关控制节标题下的 AI 导读。选中原文可加粗、划线、高亮。图组内点击图片可放大。` },
  { id: 'threads', title: '批注与问 AI', text: '选中文字后点「批注」，或点段落左侧的 +，右侧批注栏会出现一张卡片。写下想法后点「仅保存」就是一条笔记；点「问 AI」（⌘↩）会在屏幕中间打开一个窗口显示 AI 的回答，回答里的小标签可以点回原文。批注栏里只显示你的提问；点「查看回答」「继续追问」、卡片右上角的展开按钮，或双击卡片，都能再打开这个窗口。提问对应的原文会高亮；针对整段的批注会给段落加框。AI 回答时记得它读过、翻过的整篇论文。每条批注是独立的讨论，互相看不到；在同一张卡片里追问会接着这条讨论。工具栏的「全文提问」用来问整篇论文的问题。思考程度在卡片里可以临时调整。' },
  { id: 'engines', title: 'AI 引擎', text: '本机 Codex 使用你在终端里 codex login 的 ChatGPT 账号，本机 Pi 使用你 pi auth login 的账号，会计入对应的额度；Margin 在 Codex 中建的会话会出现在你的 Codex 历史里。DeepSeek、TokenHub 使用你填写的 Key。每个引擎都可以选模型和思考程度，默认最高。Margin 不给任何引擎工具；本机 Agent 一旦尝试调用工具，这一轮会被停止。也可以在「设置 → 数据」导出配置模板，填好后一次导入全部 Key；模板中的 Key 是明文，导入后请删除。' },
  { id: 'export', title: '导出', text: '文章顶栏的下载按钮导出 Markdown，包含原文、译文、图片、标记摘录和批注。「设置 → 数据」可导出全库批注。' },
  { id: 'privacy', title: '本地数据与联网范围', text: '在「设置 → 数据」打开数据目录，可找到论文、学习记录、译文、批注及偏好。Key 由系统安全存储加密。导入时文件或链接发送给 MinerU；AI 学习把整篇解析正文发给所选引擎的模型服务商；批注提问发送这篇论文的学习记录和你的批注。本机 Agent 在本机转发，模型在云端时并不离线。' },
  { id: 'help', title: '快捷键与故障排查', text: `用 ${command} 打开命令栏，${prefs} 打开设置，⌘⇧M 显示或隐藏批注栏。解析失败时检查 MinerU Key 和链接是否公开，也可到「设置 → 网络」测试 MinerU 直连。AI 学习失败时到「设置 → AI 引擎」点「测试连接」；找不到本机 Agent 时点「重新检测」，或手动选择可信的可执行文件。学习中断后在文库点「从第 N 段继续」。` },
]
export function Manual() {
  const [query, setQuery] = useState('')
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const shown = chapters.filter(({ title, text }) => terms.every((term) => `${title} ${text}`.toLowerCase().includes(term)))
  return <section className="guide-manual" aria-labelledby="manual-title">
    <header><BookOpen size={22} /><div><h2 id="manual-title">用户手册</h2><p>从导入第一篇论文，到 AI 学习、批注提问。无需联网查看。</p></div></header>
    <label><Search size={15} /><input aria-label="搜索用户手册" placeholder="搜索手册，例如：学习、Codex、导出" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    <nav aria-label="手册目录">{shown.map(({ id, title }) => <button key={id} onClick={() => document.getElementById(`manual-${id}`)?.scrollIntoView({ block: 'start' })}>{title}</button>)}</nav>
    {!shown.length && <p role="status">没有找到匹配的章节。试试「学习」或「批注」。</p>}
    {shown.map(({ id, title, text }) => <section className="manual-chapter" key={id} id={`manual-${id}`}><h3>{title}</h3><p>{text}</p></section>)}
  </section>
}