# 构建与试装 Margin

设置里有可离线查看及搜索的「用户手册」。安装包不要求用户预装 Node.js；如果选择 Pi 后端，Pi 仍需另装并按应用提示授权。

## 构建

使用 Node.js 24 LTS 和 npm。安装依赖并执行测试：

```sh
npm ci
npm test
```

在 Apple Silicon Mac 上可分别构建，或在同一次任务中构建两个平台：

```sh
npm run dist:mac   # Apple Silicon macOS / arm64，DMG
npm run dist:win   # Windows / x64，NSIS 安装程序
npm run dist       # 在 macOS 上构建上述两个目标
npm run release:checksums  # 对当前版本已有的安装包生成 SHA256SUMS.txt
```

产物在 `release/`，不会自动发布或上传。配置为本地试装：macOS 应用做 ad-hoc 签名、未做 Apple 公证，Windows 安装程序无 Authenticode 签名。公开发布前应单独配置正式签名、公证和发布凭据。此版本不提供 Intel Mac 或原生 Windows ARM64 安装包。

Mac 构建 DMG 需要 macOS 工具链。Windows NSIS 目标可由本项目锁定的 electron-builder 从 Mac 交叉构建；如果本机交叉构建遇到工具或下载问题，可在 Windows 主机上运行 `npm run dist:win`。Linux 容器可以作为 Windows 构建的备选，并不能替代这里的 macOS DMG 工具链。

如果网络限制阻止构建器下载，可手动取得对应 Electron 版本和架构的官方 ZIP。用项目安装的 `node_modules/electron/checksums.json` 核对 SHA-256，再将 ZIP 放到同一个目录，保留其原始文件名，然后使用：

```sh
npm run dist -- -c.electronDist=/absolute/path/to/verified-zips
```

## 发布前核对

- 核对 `package.json`、安装包内显示的版本与计划发布的 GitHub 标签一致。
- 更新 `src/shared/release-notes.ts`：仅记录实际交付内容，按版本倒序，区分新增、改进与维护。候选包未发布时保留 `publishedOn: null`；准备发布时填真实发布日期并核对 GitHub Release 的日期和试装／正式状态。
- macOS 和 Windows 断网检查「设置 → 更新日志」，确认版本、排序、分类与发布说明一致。

## 试装与验证

如果双击后立刻退出，但同时正在运行旧版 `npm run dev`，先停止旧开发进程，再从「应用程序」启动 Margin。0.2.1 及更早的开发版会占用安装版的单实例锁；0.2.2 的开发版与安装版使用独立数据目录。安装版的数据位置不变。

`0.2.2` 已验证：从挂载的 Mac DMG 启动，开发版和安装版可在独立默认目录下同时运行，重复打开可重新显示安装版已关闭的窗口。Windows 安装包通过完整性检查，未在 Windows 上执行安装或运行。`0.2.1` 已通过模拟 Pi 的问候、整篇讲解、按需查证和引用回跳验证。

- macOS：打开 DMG，把 `Margin.app` 拖到「应用程序」。确认能启动并打开「设置 → 用户手册」。其他设备上若 Gatekeeper 提示未验证开发者，不要禁用系统保护；仅在确认来源和 SHA-256 后按系统提示评估这份本地试装包。
- Windows：在 Windows x64 机器上运行 `*-Setup.exe`，安装后启动 Margin，检查设置页、手册、文件对话框和本地数据目录。对首次公开分发，另测 SmartScreen、安装、覆盖升级及卸载。未签名的测试包可能提示未知发布者。
- `SHA256SUMS.txt` 列出构建好的安装包摘要。macOS 可用 `shasum -a 256 -c SHA256SUMS.txt`；Windows PowerShell 可用 `Get-FileHash <安装包路径> -Algorithm SHA256` 对比。
- 不要将 `release/`、用户数据、凭据、私有会话导出或含隐私的测试资料提交到源码仓库。
