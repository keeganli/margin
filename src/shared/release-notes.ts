type ReleaseNote = {
  version: string
  publishedOn: string | null
  channel: '试装版' | '正式版'
  features?: string[]
  fixes?: string[]
  maintenance?: string[]
}

/** Bundled, offline history. An undated entry is shown only for that installed version. */
export const releaseNotes: readonly ReleaseNote[] = [
  {
    version: '0.2.5', publishedOn: null, channel: '试装版',
    features: [
      '从 Agent 引用、目录或批注跳到原文后，可逐级返回刚才的阅读位置。',
      '在应用内核对本地原 PDF 的指定文件页；链接导入的文章可复制原始来源链接。',
      'Markdown 笔记导出分别列出出处、原文摘录、自写笔记和 AI 回答。',
      '设置中加入可离线查看的更新日志。',
    ],
    fixes: [
      '切换阅读布局或重开应用时，优先恢复同一段的阅读位置。',
      '重新解析后保留定位不确定的笔记；无法核实的旧引用不会被当作当前证据。',
      '翻译按 token 预算估算分批，对临时失败自动重试，阅读界面用百分比显示进度。',
    ],
    maintenance: ['集成离线 PDF 渲染资源，补充阅读锚点、跳转回退与笔记出处的回归测试。'],
  },
  {
    version: '0.2.4', publishedOn: '2026-12-01', channel: '试装版',
    fixes: ['新工作区默认使用 MinerU Pipeline 并开启 OCR；保留已保存的选择。', '调整设置页和阅读页界面。'],
    maintenance: ['MinerU 的连接检查、上传、轮询和下载统一使用同一网络通道，并补充测试。'],
  },
  {
    version: '0.2.2', publishedOn: '2026-12-01', channel: '试装版',
    features: ['首个公开试装版：支持导入 PDF 或公开网页、按段阅读、笔记、翻译和带引用的 Agent 对话。'],
    maintenance: ['开发版与安装版使用独立数据目录；原有安装版数据位置不变。'],
  },
]
