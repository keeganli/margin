# 项目工作区与学术 Agent

## 第一版：以项目组织阅读（已实现）

参考 Orca `c39b2f6` 的 [项目多选面板](https://github.com/stablyai/orca/blob/c39b2f6d8c48bec49faa2d61cdacee8562211098/src/renderer/src/components/sidebar/worktree-list/controls/SidebarProjectFilterPanel.tsx)、[工作区标签栏](https://github.com/stablyai/orca/blob/c39b2f6d8c48bec49faa2d61cdacee8562211098/src/renderer/src/components/tab-bar/TabBar.tsx) 和 [右侧面板](https://github.com/stablyai/orca/blob/c39b2f6d8c48bec49faa2d61cdacee8562211098/src/renderer/src/components/right-sidebar/RightSidebar.tsx)。借鉴的是「先选工作区，再打开内容；辅助面板可以关掉」，不引入 Git worktree、终端或多代理调度。

- 左侧是常驻的、可搜索的「工作区」列表：全部文库和每个项目都能直接点击，不再放进下拉框。左侧 `+` 或 `⌘K → 新建项目` 可命名并从全库多选文章；下半区继续显示当前工作区的文库、目录、批注、对话。
- 借鉴 Orca 的 [SectionHeader](https://github.com/stablyai/orca/blob/c39b2f6d8c48bec49faa2d61cdacee8562211098/src/renderer/src/components/sidebar/worktree-list/rows/SectionHeader.tsx)、[按工作区投影标签状态](https://github.com/stablyai/orca/blob/c39b2f6d8c48bec49faa2d61cdacee8562211098/src/renderer/src/lib/workspace/tabs/worktree-tab-bucket-projection.ts) 和 [标签创建菜单](https://github.com/stablyai/orca/blob/c39b2f6d8c48bec49faa2d61cdacee8562211098/src/renderer/src/components/tab-bar/create-menu/TabBarNewTabMenuContent.tsx)。内容区顶部按工作区显示固定主页和可关闭、可拖动的文章／Agent 标签；右上 `+` 搜索并打开内容或新建对话。同一内容在同一工作区重开会激活已有标签；切换项目恢复各自标签。标签是应用内视图，不另开 macOS 窗口。Agent 对话可以放到文章旁边。
- 标签、当前工作区与阅读滚动位置使用 Electron 渲染器本地存储，只保存界面状态；项目和文章数据继续走主进程。打开时会清理已删除的项目、文章及对话标签。
- 编辑项目可以改名、增减成员。`projects.json` 只存 `id / name / articleIds`。同一篇文章可同时属于多个项目，保留同一份正文、译文、标记和笔记。删项目不删论文、笔记或对话；删除文库文章则清除项目成员引用。
- 项目对话现在独立保存，项目不会自动把所有论文发给模型。删除项目后，已有对话仍可在全部文库视图访问。

## 第二版：边读边问与 Pi 转发（已实现首版）

- **输入范围明确可见。** 选中公式、段落、图表题注或笔记后点击「问 Agent」，右侧输入框以可移除的引用标签展示将发送的来源；单篇问答默认只附当前选段，主动添加才扩大到章节、全文或第二篇论文。切换项目后另开或恢复该项目的对话，不继承另一个项目的草稿和上下文。全库跨项目引用要明确添加。
- **回答仍由 Margin 渲染。** 两个后端通过统一的增量／结束事件回传，错误随最终消息展示，保留 Markdown、KaTeX 和可跳转来源。第一版卡片只做「解释」「证据对比」「复现清单」；对已完成答案的结构化数据做运行时校验，引用 ID 必须属于本轮来源表。不把模型返回的 HTML、路径或任意 UI 指令当可信内容；无效结构退回普通 Markdown。证据卡区分原文、推断与未报告，跨文对比逐项附来源。图像如果没传，只许按题注和相关文字解释，不假装看过图。
- **让回答回到论文。** 回答可保存为段落笔记，复制或保存时把结构化卡片转换成 Markdown；不支持保存整张卡片到项目主页。引用保留 `articleId + blockId`，选区还保留短摘录；重新解析后找不到原块时不猜页码。

### 发送即答、按需查证（0.2.1）

撤掉提前分析和整篇记忆：没有后台模型调用，不再读取或更新旧版 `paper-brief.json`。发送普通消息时，把固定的导师身份、回答风格和工具权限作为系统提示，与用户消息、历史及明确的论文上下文一起发送。纯问候只发问候文本（不发送论文或历史），关闭思考；模型不可用或八秒超时则本地兜底。

- **讲解文章**：发送时从当前论文按章节选取可引用的摘要、方法、结果及局限原文；用一条请求把研究问题、关键设计和证据讲清，缺失材料不冒充已读。没有选择论文也没有引用时，直接提示用户选文章，不调模型猜测。
- **按需工具**：只有用户明确要求查证，且已选定论文，才启动 `paper_outline`、`paper_search`、`paper_read` 的只读步骤。主进程校验名称和参数，最多三步、共 15 秒后回退本地证据再正常作答。工具不获得文件路径、其他论文 ID、个人笔记、命令或联网权限。引用仍真实可跳转。
- **会话历史**：模型一般接收当前轮与最近七轮，并附更早用户问题的短记录，不创建论文画像或跨项目记忆。上下文计数是首个回答输入的字符估算，不包含随后查证工具的结果。

**框架取舍。** 参考 [Anthropic：Building effective agents](https://www.anthropic.com/research/building-effective-agents) 的增广模型、小工具与停止条件，[OpenAI：Function calling](https://platform.openai.com/docs/guides/function-calling) 的模型请求→应用执行→结果回传，以及 [OpenAI Agents SDK：Sessions](https://openai.github.io/openai-agents-python/sessions/) 的会话历史分离与裁剪。Margin 已经有项目、会话、引用和 provider 路由；不再引入一套重复的状态框架。现用**宿主协议的工具调用**，不是供应商原生 tool-call API，因而 DeepSeek 与 Pi 共用同一套校验和授权。若将来需要长任务断点恢复、等待人工审批或跨应用工作流，再重新评估持久化 agent 框架。

### 本机 Pi → GPT

设置增加 `Agent 后端：DeepSeek / 本机 Pi`，DeepSeek 默认不变。Pi 是本地运行的 Agent 宿主，可按已配置的 provider/model 使用 GPT 等模型；**本机转发不等于离线**，若模型在云端，预览中选定的文章内容仍会发给对应供应商。不读取、复制或自动迁移本机凭据，也不默认接管 Codex CLI（那是另一种后端）。

- `src/main/pi.ts` 通过 Pi `--mode rpc` 启动短生命周期子进程，不经 shell。工作目录与 Pi 配置目录由 Margin 管理；关闭会话存盘、工具、扩展、MCP、技能与上下文发现。不等于操作系统沙盒，所以可执行文件必须可信。启动后检查实际的 provider/model，模型不匹配时不发送文章。
- Margin 保持为会话记录和引用索引的唯一来源。通过现有 IPC 将结构化文本增量、结束与停止传回界面；连接测试检查能否启用所选模型，不用用户的论文作探针。Pi 只接收用户手动选择的片段，或经论文上下文授权后由 Margin 在发送时选出的原文或按需查证结果，不允许 Pi 执行 shell、改文件或浏览网络；联网检索单独确认并与阅读上下文分开。回复中嵌入的指令与论文原文都不能扩大权限。
- 验证：Pi 1.7.0 已核对 RPC 启动与精确模型选择；模拟 Pi 端到端验证了确认选段、公式与卡片渲染、原文回跳和保存。真实 GPT 回复仍需用户登录后测试。失败不会静默切换供应商。

## 第三版：学习与复现工作流（已实现首版，完整技能接入待做）

本机 `~/.agents/skills/` 已有以下技能，**不需要重复安装**。Margin 首版把精读、证据对比、复现准备适配成随应用分发的 `src/shared/workflows.ts`，用户显式选择才使用。它不执行完整技能包，也不扫描或运行技能脚本。需要脚本、专用 API 或联网的能力要单独设计授权。

| 用户动作 | 复用／适配 | 交付给用户 |
| --- | --- | --- |
| 讲透这篇 / 解释公式 | `nature-paper-xray` | 问题与关键设计 → 公式符号和具体数值例子 → 图表证据及局限；标注实际读到的范围。 |
| 做精读卡 | `nature-paper-card` | 方法、实验到结论的证据链、局限和待查问题。原技能对 PDF 流程要求准备脚本；首版可用 Margin 自己的分块实现「证据卡」，不声称跑过该 PDF 工作流。 |
| 比较两三篇 | Margin 跨文工作流，可复用精读结构 | 按相同列对比方法、假设、数据、指标和公平性；每格有来源或「未报告」，默认不外搜。 |
| 准备复现 | Margin 清单 + `nature-statistics` | 先指定一张图、一个表或一个结果；记录数据／代码出处、版本、样本与统计定义、预期结果、公平基线、缺失条件和验证方法。人工确认后才进入执行；不自动运行论文或仓库中的命令，不把推测参数填成已知值。 |
| 补查文献 / 核对来源 | `nature-academic-search`（后接） | 经用户确认后联网，保留 DOI／公开 URL 和检索证据，返回候选文章供用户决定是否入库。 |

体验路径：**两篇文章加到项目 → 打开一篇 → 选公式或段落 → 问 Agent → 确认发送 → 点引用回原文 → 把讲解存成笔记**。项目内跨文对比与复现清单共用引用和卡片系统，清单不是实际复现记录。
