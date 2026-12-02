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
    version: '0.2.7', publishedOn: '2026-12-02', channel: '试装版',
    features: [
      '预置「Margin 研究搭档」。论文范围随对话保留，换模型仍能继续同一场讨论。',
      '授权后，短文可整篇阅读，长文优先由本地选出节选后直接回答，需要时再补读。选段可附同节相邻原文，阅读记录可定位原文或 PDF 页。',
      '可保存个人讲解偏好与用户确认的项目背景。项目背景仅在当前项目复用，可编辑或删除。',
    ],
    fixes: ['未授权整篇阅读时，结构和公式问题也会带上相关方法正文；章节标题不再算作正文证据。仅手动引用不扩大范围，历史回答和项目背景不当作论文证据。'],
  },
  {
    version: '0.2.6', publishedOn: '2026-12-02', channel: '试装版',
    features: [
      '聊天输入框底部居中，文字独占一行并随内容增高；可直接切换已配置的模型。',
      '支持腾讯云 TokenHub 聊天，使用独立聊天 Key，可自动读取模型目录或手填模型 ID；回答优先使用流式输出。',
      '证据范围改为可搜索的居中论文选择窗口；全页聊天可快捷调整主题、字体、字号和列宽。',
      '包含 v0.2.5 未公开试装版的原文跳转与返回、应用内 PDF 核对、带出处的笔记导出和翻译进度优化。'
    ],
    fixes: [
      '选中论文后，口语化总览和论文上下文确认会附上可定位的原文；检索无命中时明确区分已选论文与缺少证据。',
      '中文输入法选词时防止误发，向上查阅聊天时不被新回复强制拉回底部。',
    ],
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
