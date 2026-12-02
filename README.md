<h1 align="center">
  <img src="packaging/icon.png" alt="Margin 图标" width="62" valign="middle" /> Margin
</h1>

<p align="center">
  <strong>读论文、做批注，也能在原文旁提问。</strong><br />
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

<table>
  <tr>
    <td width="45%" valign="middle">
      <h3>在段落旁留下想法</h3>
      把 PDF 或公开网页变成可以连续阅读的文章。切换原文、双语或对照视图；在原文上划线，在段落旁记下疑问。下次从批注栏一点，就能回到那段文字。
    </td>
    <td width="55%" valign="middle"><a href="assets/readme/readme-notes.webp"><img src="assets/readme/readme-notes.webp" alt="在中英双语段落下直接写笔记" width="100%" /></a></td>
  </tr>
  <tr>
    <td width="45%" valign="middle">
      <h3>让 Agent 回到原文</h3>
      在输入框下方选一篇论文，直接问公式、方法或实验结果。Agent 会自己查目录、搜索、读原文，每一步读了什么都会显示；回答里的小数字可点回原文或 PDF 页。可接入腾讯云 TokenHub、DeepSeek 或本机 Pi，在输入框下方切换模型和思考强度。
    </td>
    <td width="55%" valign="middle"><a href="assets/readme/readme-agent.webp"><img src="assets/readme/readme-agent.webp" alt="Margin 研究搭档读取原文并标注出处" width="100%" /></a></td>
  </tr>
</table>

- **按项目组织阅读**：从文库选多篇论文加入项目，在不同论文与对话标签之间切换，重启后接着读。
- **把笔记带走**：导出 Markdown、配图和笔记。已解析的论文和批注留在本机，可以离线查看。

<sub>截图示例论文：Vaswani et al., <a href="https://arxiv.org/abs/1706.03762">Attention Is All You Need</a>。</sub>

## 开始使用

从 [v0.3.0 发布页](https://github.com/keeganli/margin/releases/tag/v0.3.0) 下载 Apple Silicon Mac 的 `.dmg`、Windows x64 的 `-Setup.exe` 和 SHA-256 校验文件。**不建议安装 0.2.x 旧版本**，请使用 0.3.x。其他版本见 [Releases](https://github.com/keeganli/margin/releases)。打开应用后，可直接查看 **设置 → 用户手册**。

### 首次配置

1. **导入论文 · MinerU**：登录 [MinerU Token 管理](https://mineru.net/apiManage/token)，创建并复制 API Token。在 Margin 打开 **设置 → 解析**，粘贴到 **API Key** 并保存。之后就可以导入 PDF 或公开网页链接。MinerU 请求直连，不使用 Margin 的代理设置。新安装默认使用 **Pipeline + OCR** 解析 PDF；已有设置不会被覆盖。
2. **双语阅读（可选）· 腾讯云 Hy-MT**：登录 [腾讯云 TokenHub 模型控制台](https://console.cloud.tencent.com/tokenhub/models/detail?modelId=hy-mt2-lite&regionId=1&from=all)，开通要用的翻译模型并创建 **TokenHub API Key**。在 Margin 打开 **设置 → 翻译**，填入 Key，保留 Base URL `https://tokenhub.tencentmaas.com/v1`，选择目标语言，再点 **测试翻译**。翻译请求直连，不使用 Margin 的代理设置。

   Margin 默认翻译模型是 `hy-mt3-pro`。上面的腾讯云链接打开的是 `hy-mt2-lite` 页面；如果使用该模型，请把 **设置 → 翻译 → 模型** 改为控制台显示的 API 模型 ID。

3. **Agent 问答（可选）**：打开 **设置 → 模型**，选择要配置的服务商，填好后点 **测试连接**。聊天输入框右下角可直接切换已配置模型。
   - **腾讯云 TokenHub**：保存单独的聊天 API Key（不会读取翻译 Key）。Margin 会尝试拉取模型目录；也可手填模型 ID，默认 `hy4-flash`。支持时以流式显示回答。
   - **DeepSeek（默认）**：在 [DeepSeek 开放平台](https://platform.deepseek.com/api_keys) 创建 API Key，粘贴到 Margin 并保存。保留默认 Base URL `https://api.deepseek.com`，选择 `deepseek-flash` 或 `deepseek-v4-pro`。
   - **本机 Pi**：先在本机安装 Pi，再按设置页提示在终端使用 Margin 的独立授权目录登录模型提供商。用 `pi --list-models` 查看可用模型，在 **Pi 模型** 填写 `provider/model`。Pi 在本机转发；使用云端模型时，随请求发送的文章引用和对话历史仍会发给对应服务商。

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
