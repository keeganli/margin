type ReleaseNote = {
  version: string
  publishedOn: string | null
  channel: '试装版' | '正式版'
  features?: string[]
  /** Concrete prompts that show what the version does. */
  howToUse?: string[]
  fixes?: string[]
  maintenance?: string[]
}

/** Bundled, offline history. An undated entry is shown only for that installed version. */
export const releaseNotes: readonly ReleaseNote[] = [
  {
    version: '0.2.8', publishedOn: null, channel: '试装版',
    features: [
      '研究搭档改为工具调用 Agent：模型自己查目录、搜索、按编号找公式图表、读原文和笔记，每轮最多 8 步。DeepSeek 与 TokenHub 使用原生工具调用，本机 Pi 按整篇或目录直发。',
      '重做对话界面。每个对话读一篇论文，选择显示在对话顶部；回答按顺序显示思考过程、每一步读取和正文，出处以小数字标注并可跳回原文或 PDF 页；底部显示步数、token 用量、缓存命中和耗时。',
      '上下文窗口可选 256K 或 1M，能放下的论文整篇发送，并放在固定位置以便服务商前缀缓存命中。输入 / 可用讲解全文、讲透选段、证据对比、准备复现和审稿人视角模板。',
    ],
    howToUse: [
      '选一篇论文后直接问：「公式 (3) 是什么意思？」Agent 会自己找到公式和前后文，回答里的小数字可点回原文。',
      '输入 /讲解全文，Agent 先看目录，再读关键章节，给出一条从问题到结论的主线。',
      '选中一段原文点「问 Agent」，然后问「这个假设在我的数据上成立吗？」，它会结合你写的笔记和论文其他部分一起回答。',
      '不想让论文进入上下文时，把对话的论文设为「不读论文」，它就按一般知识回答。',
    ],
    fixes: ['TokenHub 模型的思考过程在选了论文时也会显示。TokenHub 上下文不再按 8K 估算，整篇论文可以正常发送。'],
    maintenance: ['设置 → 数据 新增「配置文件」：导入一个 JSON 文件即可设置 DeepSeek、TokenHub、MinerU、翻译的 Key、地址和模型（Key 为明文，导入后请删除该文件）；导出模板时 Key 留空。工作区左栏右上角新增隐藏按钮，快捷键 Mod+\\ 同样可用。停止快捷键提示按平台显示 ⌘ 或 Ctrl。', '移除对话顶部的搭档设置面板，讲解偏好和项目背景不再发送给模型。移除按关键词猜测意图和选段的旧逻辑、补读规划和发送前预览；旧对话打开后自动沿用最后一篇论文，回答照常显示。'],
  },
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
