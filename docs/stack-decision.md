# 技术选型：参考 Orca，做更小的 macOS 首版

已核对 [`stablyai/orca`](https://github.com/stablyai/orca/tree/c39b2f6d8c48bec49faa2d61cdacee8562211098) 的公开源码快照（`c39b2f6`）。这份决定替代初步调研里以 Electron Forge 作为默认构建工具的提议。

| 用途 | Orca 的做法 | 我们的决定 |
|---|---|---|
| 桌面壳、开发和打包 | [Electron、electron-vite、electron-builder](https://github.com/stablyai/orca/blob/c39b2f6d8c48bec49faa2d61cdacee8562211098/package.json) | 一样。首版只在 Apple Silicon Mac 验证，Windows 后测。`electron-vite` 用来开发和构建；需要交付 `.app` / `.dmg` 时才接打包步骤。 |
| 界面 | React、TypeScript、Tailwind CSS、Lucide；用 Zustand 管理复杂的工作区状态 | React + TypeScript + 普通 CSS（主题变量）+ Lucide；首版状态用 React，命令栏需要时再接 `cmdk`。不为追求相同风格照搬整个依赖树。 |
| PDF | 依赖 `pdfjs-dist`，有 [PDF.js 资源构建配置](https://github.com/stablyai/orca/blob/c39b2f6d8c48bec49faa2d61cdacee8562211098/electron.vite.config.ts) | 单独集成 PDF.js，验证可选文本、页码与批注回跳。MinerU 后接，用于全文结构化转换，不是阅读器。 |
| 应用边界 | [主进程 / preload / React 界面分层](https://github.com/stablyai/orca/blob/c39b2f6d8c48bec49faa2d61cdacee8562211098/src/preload/index.ts) | 保留分层。界面只走窄接口请求导入 PDF、读写笔记、导出；主进程负责文件与后续服务凭据。首版 PDF 用普通文件、批注用版本化的本地数据文件；有全文索引需求再评估 SQLite。 |
| 工程工具 | Node 24、pnpm、多包仓库、Playwright / Vitest、自定义原生构建脚本 | 单项目，用现有 npm，不需要设置 pnpm 或 monorepo。长期开发环境优先 Node 24 LTS；实际安装依赖时验证所选版本。先测真实桌面读写流程。 |

不 fork Orca。借鉴的是工作区、按需展开侧栏、快捷操作及进程边界；终端、Git worktree、SSH、多代理调度及移动端不是学术阅读器的依赖。

## 准备与顺序

- 当前 Mac 为 Apple Silicon（`arm64`），已有 Node.js 和 npm；用户无需先安装其他工具，也不需要 Python、模型账号、MinerU Token 或 Apple 开发者账号来运行本地原型。
- 选两三篇可公开分享的英文 PDF，至少一篇常见双栏。也可以由开发侧选样本，不阻塞启动。
- 搭建顺序：Electron 窗口和三栏阅读界面 → PDF.js 和本地批注 → Markdown 笔记导出 → 接真实翻译和 MinerU。对外分发时再处理 macOS 签名和公证。
