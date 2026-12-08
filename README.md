<h1 align="center">
  <img src="packaging/icon.png" alt="Margin 图标" width="62" valign="middle" /> Margin
</h1>

<p align="center">
  <strong>让 AI 先把论文读一遍、译一遍，你在原文旁批注提问。</strong><br />
  一个本地优先的学术阅读工作区。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon-25234c?style=flat" alt="macOS Apple Silicon" />
  <img src="https://img.shields.io/badge/Windows-x64-51468b?style=flat" alt="Windows x64" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-51468b?style=flat" alt="MIT 许可证" /></a>
</p>

<h3 align="center"><a href="https://github.com/keeganli/margin/releases/tag/v0.3.0">下载 Margin v0.3.0 · 试装版</a></h3>
<p align="center"><sub>不建议安装 0.2.x 旧版本，请使用 0.3.x。</sub></p>

<p align="center">
  <a href="assets/readme/readme-reader.webp"><img src="assets/readme/readme-reader.webp" alt="Margin 的论文目录和中英双语阅读界面" width="960" /></a>
</p>

## 在一个窗口里读懂论文

- **AI 学习**：导入后点「AI 学习」。AI 先通读全文，写下全文主线、各节导读和术语表，再按章节从头到尾翻译；翻译时看得到全文和自己的笔记，术语前后一致。学完才打开阅读。
- **批注即提问**：选中文字或点段落旁的 +，在右侧批注栏写下想法，或直接问 AI。AI 记得它读过、翻过的整篇论文；回答里的出处可点回原文。批注卡片对齐原文，像 Word / Google Docs。
- **AI 引擎随你选**：本机 Codex（ChatGPT 登录）、本机 Pi，或 DeepSeek、腾讯云 TokenHub API。每个引擎都能选模型和思考程度，默认最高。
- **文库首页**：继续阅读、AI 学习进度和全部文献；把 PDF 拖进窗口即可导入。已解析的论文、译文和批注留在本机，可离线查看，也可导出 Markdown。

<sub>截图示例论文：Vaswani et al., <a href="https://arxiv.org/abs/1706.03762">Attention Is All You Need</a>。</sub>

## 开始使用

从 [v0.3.0 发布页](https://github.com/keeganli/margin/releases/tag/v0.3.0) 下载 Apple Silicon Mac 的 `.dmg`、Windows x64 的 `-Setup.exe` 和 SHA-256 校验文件。**不建议安装 0.2.x 旧版本**，请使用 0.3.x。其他版本见 [Releases](https://github.com/keeganli/margin/releases)。打开应用后，可直接查看 **设置 → 用户手册**。

### 首次配置

1. **导入论文 · MinerU**：登录 [MinerU Token 管理](https://mineru.net/apiManage/token)，创建并复制 API Token。在 Margin 打开 **设置 → 解析**，粘贴到 **API Key** 并保存。之后就可以导入 PDF 或公开网页链接。MinerU 请求直连，不使用 Margin 的代理设置。新安装默认使用 **Pipeline + OCR** 解析 PDF；已有设置不会被覆盖。
2. **AI 引擎**：打开 **设置 → AI 引擎**。本机 Codex、Pi 会自动检测，使用你在终端里登录的账号（`codex login`、`pi auth login`）；DeepSeek 在 [开放平台](https://platform.deepseek.com/api_keys) 创建 Key，TokenHub 在腾讯云控制台创建 Key。选好模型和思考程度后点 **测试连接**。
3. **AI 学习**：在文库点「AI 学习」。一次学习一篇，其余排队；可以暂停，退出后下次从中断处继续。

构建与校验：`npm ci && npm test && npm run dist`，产物在 `release/`。Windows 安装包需在 macOS 上交叉构建，或在 Windows 机器上运行 `npm run dist:win`。

## 版本记录

### [v0.3.0](https://github.com/keeganli/margin/releases/tag/v0.3.0) · 2026-12-02 · 试装版

- **工具调用 Agent**：研究搭档自己查目录、搜索、按编号找公式图表和读原文，每轮最多 8 步；DeepSeek 与 TokenHub 使用原生工具调用，本机 Pi 按整篇或目录直发。
- **新对话界面**：每个对话读一篇论文，选择显示在对话顶部；回答依次显示思考、每一步读取和正文，出处可跳回原文或 PDF 页；底部显示步数、token、缓存命中和耗时。
- **上下文**：可选 256K 或 1M 窗口，放得下的论文整篇发送；输入 `/` 使用提问模板。

### [v0.2.7](https://github.com/keeganli/margin/releases/tag/v0.2.7) · 2026-12-02 · 试装版

- **Margin 研究搭档**：无需创建 Bot。追问保留论文范围，换模型或重开应用也能接着聊。
- **原文优先**：普通问题优先直接答；从阅读器选段提问时可附上同节上下文。「仅手动引用」不扩大范围。未授权整篇阅读时，方法题仍可附上相关正文和公式。
- **阅读记录与项目背景**：可查看实际发送的原文并跳转到对应 PDF 页。用户确认的项目背景可编辑或删除，仅在本项目内复用。

### [v0.2.6](https://github.com/keeganli/margin/releases/tag/v0.2.6) · 2026-12-02 · 试装版

- **聊天**：底部居中的自动增高输入框、就地切换模型、聊天外观快捷工具，以及可搜索的居中论文选择窗口。
- **模型**：新增腾讯云 TokenHub 聊天、模型目录自动发现和流式输出；保留 DeepSeek 和本机 Pi。
- **论文证据**：论文总览和上下文确认可附上可定位的原文；检索无命中时明确区分已选论文与缺少证据。
- **阅读与翻译**：原文跳转后可逐级返回，可核对原 PDF 页，Markdown 导出保留出处，翻译以百分比显示并自动重试临时失败。

完整记录见 **设置 → 更新日志**。

[问题与建议](https://github.com/keeganli/margin/issues)

Margin 采用 [MIT 许可证](LICENSE)。示例截图中的论文文字与第三方依赖沿用各自的权利与许可。
