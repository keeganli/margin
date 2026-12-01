# 学术 Agent 桌面应用：初步调研与开发路线

首版方向已更新为 [极简学术 Agent：产品方向与 V0 原型](minimal-agent-spec.md)，优先验证 MinerU 和极简阅读工作区。

## 1. 做什么，不做什么

做一个 Windows / macOS 都能用、以本地资料为主的论文工作台。核心不是做一个会聊天的 PDF 阅读器，而是把 **发现论文 → 取得可访问的原文 → 对照翻译 → 写自己的意见 → 带出处导出** 串在一起。同一篇论文无论来自搜索、每日精选还是手动导入，都进入同一个阅读界面。

先做个人版，验证能否减少日常操作步骤；暂不替代 Zotero 的引文管理，不做团队同步、出版社自动登录或能在浏览器里任意行动的 Agent。

## 2. 已有工具与机会

下面是基于公开文档的功能核对，不是安装实测或效果跑分。

| 工具 | 已覆盖的需求 | 对我们的启发 |
|---|---|---|
| [Zotero Connector](https://www.zotero.org/support/adding_items_to_zotero) · [PDF 阅读器](https://www.zotero.org/support/pdf_reader) · [翻译插件](https://github.com/windingwind/zotero-pdf-translate) | 收藏网页书目信息，阅读、批注和整理笔记；社区插件提供划词翻译 | 「划词翻译＋批注」并不新。用它做对照，验证新工作台能否减少跨工具操作；不要求用户迁移原文献库。 |
| [PDFMathTranslate](https://github.com/PDFMathTranslate/PDFMathTranslate) | 科研 PDF 全文翻译，目标是保留公式、图表与版式 | 保版式翻译是独立的技术问题；后续可评估复用，不应成为第一个版本的前置任务。 |
| [Docling](https://docling-project.github.io/docling/) · [Readwise Reader](https://docs.readwise.io/reader/docs/faqs/exporting) | 前者可把 PDF 转为结构化 Markdown；后者可以导出标注 | **笔记 Markdown** 和 **原文 Markdown** 是两个交付物。前者必须可靠；后者要单独评估双栏、公式、表格和扫描件。 |
| [ResearchRabbit](https://www.researchrabbit.ai/) · [Zotero Feeds](https://www.zotero.org/support/feeds) | 前者做关联文献探索；后者用 RSS 跟踪期刊 | 每日精选不能只是转发 RSS。应该解释每篇为何相关，并能一键加入同一阅读库。 |

值得验证的差异：**读到哪一段、译了什么、自己怎么看，都带着原文位置留在同一个地方，且可以带走。**

## 3. 分步交付

### 阶段 A：先验证阅读体验

- 从电脑导入 PDF；原文不被改写。PDF 可选中文字时，右侧显示英文原文和中文译文，不重排原 PDF。默认只发送用户主动选择的文字给翻译服务，告知外发内容；关闭翻译仍可本地阅读和记笔记。
- 支持高亮旁批（关联页码、原文选区）、整篇自由笔记（例如优点、疑问、可借鉴方法）。重开应用后仍可从笔记定位回原页。译文、原文摘录和自己的意见明确区分。
- 一键导出 `notes.md`，包含题名、DOI 或原始链接（若有）、页码、摘录、译文和自写笔记；Markdown 可用普通编辑器或 Obsidian 打开。应用内回跳不依赖可公开的 PDF URL；导出至少有可读页码。
- 最小验收：用真实英文论文走完「导入 → 选段翻译 → 写意见 → 关闭重开 → 回原页 → 导出」；PDF 没有可选文字时明确提示，不输出伪译文。尽早在 macOS 和 Windows 各跑一次。

### 阶段 B：接搜索与下载，再做全文 Markdown

- 应用内先支持题名、关键词或 DOI 查询；也可粘贴 DOI 或导入本地 PDF，不必等浏览器插件。用 [OpenAlex](https://developers.openalex.org/) 查元数据与开放位置；有 DOI 时可用 [Unpaywall](https://unpaywall.org/products/api) 补查开放版本。使用前核对鉴权、额度和使用条款。
- 明确有可下载 PDF 时，一键保存到本地库，记录来源和版本（如预印本或出版版）；验证返回的是 PDF，而不是网页。仅有落地页时打开原网页；付费墙、机构登录或找不到 PDF 时允许手动导入，不绕过访问限制。
- 用用户的真实样本独立试跑 Docling；优先支持有文本层的论文。导出 `article.md`，保留原 PDF 作核验。对栏序混乱、表格丢列、公式或 OCR 失败显示提示，不把有问题的结果当原文。若要给普通用户发布，再决定如何把 Python 转换组件和模型一起交付；不让用户先装一堆开发工具。

### 阶段 C：每日精选 Bot

- 首版只接一个适合用户领域的来源（可用期刊 RSS 或 [arXiv API](https://info.arxiv.org/help/api/index.html)），由主题词、排除词和关注期刊/作者筛选。按 DOI 去重，无 DOI 时按标准化题名等信息辅助判断；记录最近一次成功抓取时间，失败后补抓。
- 每天推荐约 3–5 篇，条目包括「为什么推荐」、官方链接和开放获取状态；摘要不足就标明，不假装读过全文。用户可收藏或标记不相关。先用规则做排序，用真实反馈判断需不需要大模型。
- 桌面版先做站内「今日精选」：打开时或运行期间更新，关机／休眠后补跑。若要求电脑关机也能准时收到飞书或邮件，则单独用一台持续在线的服务跑定时任务；定时服务只需要主题配置和公开元数据，无需上传本地论文与笔记。

## 4. 技术选型：先用一套技术做通

- **桌面**：[Electron + Electron Forge](https://www.electronjs.org/docs/latest/tutorial/tutorial-first-app)，界面 React + TypeScript。选 Electron 是为了在两端共用一套界面和相近的 Chromium 渲染环境、先专注打通流程；代价是安装包和内存占用通常较大。[Tauri](https://v2.tauri.app/start/prerequisites/) 可作为体积成为主要问题后的备选，不同时做两套。
- **阅读与储存**：[PDF.js](https://mozilla.github.io/pdf.js/) 显示本地 PDF；原文保存为普通文件，书目和批注放 SQLite。批注至少记录 PDF 标识、页码、引用原文及选区。翻译服务密钥交给系统凭据存储，不随安装包发布。
- **发布**：目标是两端各有普通用户能安装的包，但先做内部试用。在两端分别验证；公开分发前评估 [Windows 签名与 macOS 签名／公证](https://www.electronforge.io/guides/code-signing)。打包不是做完界面的附带步骤。

## 5. 怎么决定值不值得继续开发

拿 5–10 篇平时真会读的论文，包含普通双栏、公式表格多和扫描件。先用 Zotero＋翻译插件走一遍当前流程，再对比原型：从导入到留下可用笔记经过几步，选段是否读对，批注重开后能否回原位，导出是否真会拿去用。全文 Markdown 单独对照原页核查；每日精选上线后看推荐中有多少篇愿意点开或收藏，而不是看抓了多少篇。若阅读体验不比现有组合好，先改阅读流程，不加功能。

启动开发最有用的输入：一个研究方向、3–5 个关键词，以及可用于测试的两三篇典型 PDF（若不方便分享，可用公开论文替代）。
