<h1 align="center">
  <img src="packaging/icon.png" alt="Margin 图标" width="64" valign="middle" /> Margin
</h1>

<p align="center">
  <strong>🧠 让 AI 先把论文读一遍、译一遍，<br />你只管读，在原文旁边随手问。</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon-25234c?style=flat" alt="macOS Apple Silicon" />
  <img src="https://img.shields.io/badge/Windows-x64-51468b?style=flat" alt="Windows x64" />
  <img src="https://img.shields.io/badge/本地优先-✓-7b6cf0?style=flat" alt="本地优先" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-51468b?style=flat" alt="MIT 许可证" /></a>
</p>

<h3 align="center">👉 <a href="https://github.com/keeganli/margin/releases/tag/v0.4.0">下载 Margin v0.4.0 · 试装版</a></h3>

<p align="center">
  <a href="assets/readme/reader.webp"><img src="assets/readme/reader.webp" alt="Margin 阅读页：双语正文、AI 导读、右侧批注栏" width="960" /></a>
</p>

---

## 🍵 读论文，本来不该这么累

以前读一篇英文论文：翻译软件一段一段地贴 🧩，术语前后翻得不一样 😵‍💫，看到第 5 节忘了第 2 节的符号 🤯，想问个问题还得切到聊天框，把上下文再解释一遍 🔁。

Margin 换了个顺序：**AI 先自己把整篇论文认真读完、译完，记在心里。** 等你翻开时，它已经是一位读过这篇论文的学伴了 🧑‍🏫。

```mermaid
flowchart LR
  A["📄 导入 PDF"] --> B["🔍 MinerU 解析"] --> C["🧠 AI 通读<br/>主线 · 导读 · 术语表"] --> D["🌏 按章节从头翻译"] --> E["📖 打开阅读"] --> F["✍️ 在原文旁批注提问"]
```

## ✨ 它能做什么

<table>
  <tr>
    <td width="42%" valign="middle">
      <h3>📚 一眼看清读到哪</h3>
      打开 Margin 就是你的文库：<b>继续阅读</b>记着上次读到哪一节、最近问了什么；<b>AI 学习</b>一栏显示每篇论文走到「解析 → 通读 → 翻译 → 完成」的哪一步。<br /><br />
      🫳 把 PDF 直接拖进窗口就能导入。
    </td>
    <td width="58%" valign="middle"><a href="assets/readme/home.webp"><img src="assets/readme/home.webp" alt="文库首页：继续阅读、AI 学习进度、全部文献" width="100%" /></a></td>
  </tr>
  <tr>
    <td width="42%" valign="middle">
      <h3>🧠 AI 学习：先通读，再翻译</h3>
      点一下「AI 学习」✨，AI 会：<br />
      1️⃣ 通读全文，写下全文主线、<b>每一节的导读</b>和术语表<br />
      2️⃣ 带着这份笔记，<b>按章节从头到尾翻译</b><br /><br />
      所以第 5 节和第 1 节用的是同一套译法，后文才定义的符号，前文也翻得对 🎯。公式一个不少，少了会自动重译 🔧。<br /><br />
      ⏸️ 随时暂停，退出后下次从中断的那一段继续。
    </td>
    <td width="58%" valign="middle"><a href="assets/readme/reader.webp"><img src="assets/readme/reader.webp" alt="双语阅读与节导读" width="100%" /></a></td>
  </tr>
  <tr>
    <td width="42%" valign="middle">
      <h3>✍️ 批注就是提问</h3>
      选中一句话 👉「批注」，或者点段落旁的 <b>+</b>。写下想法就是一条笔记 📝；点「问 AI」，回答会在屏幕中间的窗口里展开 💬。<br /><br />
      🟨 你问的那几个词会被高亮，整段批注会加框，一眼就知道问的是哪儿。<br />
      🔗 回答里的小标签点一下就跳回原文。<br />
      🧵 每条批注都是一场独立的讨论，追问会接着聊。
    </td>
    <td width="58%" valign="middle"><a href="assets/readme/answer.webp"><img src="assets/readme/answer.webp" alt="在中间窗口查看 AI 对批注的回答" width="100%" /></a></td>
  </tr>
  <tr>
    <td width="42%" valign="middle">
      <h3>🔌 AI 引擎随你挑</h3>
      🖥️ <b>本机 Codex</b>：用你自己的 ChatGPT 登录<br />
      🥧 <b>本机 Pi</b>：用你在 Pi 里登录的模型<br />
      🐋 <b>DeepSeek</b> · ☁️ <b>腾讯云 TokenHub</b>：填 API Key 就能用<br /><br />
      每个引擎都能选模型和 <b>思考程度</b> 🎚️，默认最高。Margin 会自动找到装在本机的 Agent。
    </td>
    <td width="58%" valign="middle"><a href="assets/readme/settings.webp"><img src="assets/readme/settings.webp" alt="设置中的 AI 引擎页" width="100%" /></a></td>
  </tr>
  <tr>
    <td width="42%" valign="middle">
      <h3>🌙 深夜也好读</h3>
      日间、护眼、夜间三套主题，衬线正文，原文 / 双语 / 对照 / 译文四种视图随手切 🔄。右边的小浮窗 🅰️ 可以直接调字号、字体和页宽。<br /><br />
      📦 一键导出 Markdown：原文、译文、图片、标记和批注都在。
    </td>
    <td width="58%" valign="middle"><a href="assets/readme/dark.webp"><img src="assets/readme/dark.webp" alt="夜间模式下的阅读页" width="100%" /></a></td>
  </tr>
</table>

<sub>截图里的论文：Vaswani et al., <a href="https://arxiv.org/abs/1706.03762">Attention Is All You Need</a>。译文、导读和回答都是 Margin 用本机 Codex 实际生成的。</sub>

## 🚀 三步开始

1. **🔍 解析 · MinerU**：在 [MinerU Token 管理](https://mineru.net/apiManage/token) 创建 API Token，粘贴到 **设置 → 解析**。
2. **🤖 选一个 AI 引擎**：打开 **设置 → AI 引擎**。
   - 本机 Codex / Pi 会自动检测，用的是你在终端里的登录（`codex login`、`pi auth login`）。
   - DeepSeek 在 [开放平台](https://platform.deepseek.com/api_keys) 创建 Key；TokenHub 在腾讯云控制台创建 Key。
   - 选好模型和思考程度，点 **测试连接** ✅。
3. **📄 拖入一篇 PDF → 点「AI 学习」**。一次学一篇，其余排队 🚶‍♀️🚶🚶‍♂️。学完就能打开读了。

> ⏱️ 学一篇要多久？以《Attention Is All You Need》为例，本机 Codex 在「低」思考档用了约 6 分钟。思考程度越高越准，也越慢 🐢。

## 🔐 你的论文，留在你的电脑里

- 🏠 论文、译文、学习记录和批注都存在本机，读过的论文断网也能看。
- 🔑 API Key 经系统钥匙串加密保存。
- 📤 会离开你电脑的只有：上传给 MinerU 解析的 PDF；AI 学习时发给所选模型的正文；批注提问时发出的学习记录和问题。本机 Agent 在本机转发，但模型在云端时内容仍会发出。
- 🧰 Margin 不给 AI 任何工具，它不能运行命令、读你的文件或上网。本机 Codex 一旦尝试调用工具，这一轮会被立即停下 🛑。

## 🛠️ 给开发者

```sh
npm ci           # Node.js 24 LTS
npm run dev      # 开发窗口（独立的 Margin Dev 数据目录）
npm test         # 单元测试
npm run build    # 类型检查 + 生产构建
npm run dist     # Apple Silicon DMG + Windows x64 安装包，产物在 release/
```

技术栈：Electron · React · TypeScript · KaTeX · MinerU。

## 🗒️ 版本记录

### [v0.4.0](https://github.com/keeganli/margin/releases/tag/v0.4.0) · 试装版 🎉

- 🧠 **AI 学习**：导入后不再自动翻译。AI 先通读、写导读和术语表，再按章节翻译，译文前后一致；可暂停、可续学。
- ✍️ **批注即提问**：Word / Docs 式批注栏，提问对应的原文会高亮或加框，回答在屏幕中间的窗口里展开。
- 🔌 **AI 引擎**：本机 Codex、本机 Pi、DeepSeek、腾讯云 TokenHub，模型和思考程度都可选。
- 📚 **新首页**：继续阅读、AI 学习进度、全部文献，支持拖入导入。
- 🧹 移除了聊天、项目和 Hy-MT 翻译；旧笔记会自动变成批注。

更早的版本见 [Releases](https://github.com/keeganli/margin/releases)，应用内也可以查看 **设置 → 更新日志**。

---

<p align="center">
  🐛 <a href="https://github.com/keeganli/margin/issues">问题与建议</a> · Margin 采用 <a href="LICENSE">MIT 许可证</a> 💜
</p>
