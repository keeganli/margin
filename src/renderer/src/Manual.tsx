import { useState } from 'react'
import { BookOpen, Search } from 'lucide-react'
import { mac } from './api'

const mod = mac ? '⌘' : 'Ctrl+'
const command = `${mod}K`, prefs = `${mod},`, find = `${mod}F`
const chapters = [
  { id: 'start', title: '快速上手', text: `打开「设置 → 解析」，填写你自己的 MinerU API Key。点工具栏「导入 PDF」或「链接」。文件上传前会请你确认；链接应是公开的 HTTPS PDF 或网页。解析完成后，从左侧文库打开文章。已解析论文的阅读和笔记不需要网络。` },
  { id: 'workspaces', title: '工作区与多个标签', text: '左侧「工作区」的 + 用来建项目：命名后，从文库搜索并勾选多篇论文。同一篇可以加入多个项目，不复制正文或笔记。右上 + 用来打开论文、打开已有对话或新建 Agent 对话。可拖动、关闭标签，用 Ctrl+Tab 切换；各工作区的标签及阅读位置会保留。' },
  { id: 'reading', title: '阅读、标记与笔记', text: `左栏可切换目录、批注、文库和对话；用 ${find} 搜索当前文章。选中原文可加粗、划线、高亮或写笔记；点击段落旁的 + 也可以写。批注列表可点回原段。图组内点击图片可放大。写以 @agent 开头的笔记会请求模型讲解该段。` },
  { id: 'agent', title: '用 Agent 理解论文', text: '在「设置 → 模型」选择 DeepSeek、TokenHub 或本机 Pi，填好 Key 后测试连接。也可以在「设置 → 数据」用「导出模板」得到一个 JSON 文件，填好后用「导入」一次配置全部 Key 和地址；配置文件中的 Key 是明文，导入后请删除该文件。对话顶部是本对话读的那篇论文，换模型、追问都不用重选；想换论文就新开一个对话。能放进上下文的论文会整篇发给模型；放不下的，模型会自己查目录、搜索、按编号找公式和图表、读原文。回答里会依次显示思考过程和每一步读了什么，点开可跳回原文或 PDF 页；正文中的小数字是出处。输入 @ 可引用具体段落或笔记，输入 / 可用提问模板。上下文窗口可在设置里选 256K 或 1M。' },
  { id: 'research', title: '和 Margin 研究搭档一起读', text: '直接追问方法、公式、例子，或者问它对你项目有什么用。模型每轮最多调用 8 次只读工具，读过的内容会留在对话历史里，后续追问不必重复读。工具只能读本对话的论文和你的笔记，不能访问文件或网络；不发送原 PDF 图像，图只能依据题注和正文理解。从阅读器选中文字点「问 Agent」，会自动把这篇论文加入对话。' },
  { id: 'translate', title: '翻译与 Markdown 导出', text: '在「设置 → 翻译」配置独立的 API Key、模型和目标语言。解析后可自动翻译，也可手动开始、暂停和继续。阅读顶栏切换原文、双语、对照或译文。导出 Markdown 会保留原文、图片、标记摘录和笔记，不包括单独的译文缓存。设置里也可导出全库笔记。' },
  { id: 'privacy', title: '本地数据与联网范围', text: '在「设置 → 数据」打开数据目录，可找到论文、项目、笔记、对话及偏好。Key 由系统安全存储加密。导入时文件或链接发送给 MinerU；翻译发送正文片段；提问发送消息、引用与当前对话历史。Pi 在本机转发，使用云端模型时并不离线。不要导入无权上传的材料，也不要共享含 Key 的会话导出。' },
  { id: 'help', title: '快捷键与故障排查', text: `用 ${command} 打开命令栏，${prefs} 打开设置。若解析失败，检查 MinerU Key 和链接是否公开，也可到「设置 → 网络」测试 MinerU 直连；对话失败，先点「模型 → 测试连接」。Pi 找不到时手动选择可信的可执行文件；Windows 上不能直接运行 .cmd 启动器，建议先用 DeepSeek。若是从源码运行，使用项目说明所列的 Node.js 版本；从安装包直接安装不需要 Node.js，除非另装 Pi。` },
]

export function Manual() {
  const [query, setQuery] = useState('')
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const shown = chapters.filter(({ title, text }) => terms.every((term) => `${title} ${text}`.toLowerCase().includes(term)))
  return <section className="guide-manual" aria-labelledby="manual-title">
    <header><BookOpen size={22} /><div><h2 id="manual-title">用户手册</h2><p>从导入第一篇论文，到建立工作区、向 Agent 提问。无需联网查看。</p></div></header>
    <label><Search size={15} /><input aria-label="搜索用户手册" placeholder="搜索手册，例如：查证、Pi、导出" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    <nav aria-label="手册目录">{shown.map(({ id, title }) => <button key={id} onClick={() => document.getElementById(`manual-${id}`)?.scrollIntoView({ block: 'start' })}>{title}</button>)}</nav>
    {!shown.length && <p role="status">没有找到匹配的章节。试试「文库」或「模型」。</p>}
    {shown.map(({ id, title, text }) => <section className="manual-chapter" key={id} id={`manual-${id}`}><h3>{title}</h3><p>{text}</p></section>)}
  </section>
}