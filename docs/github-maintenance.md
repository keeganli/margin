# GitHub 仓库与发布维护

准备中的仓库名：`margin`。账号登录名要通过 GitHub 查证；邮箱不是仓库所有者名称。

## 首次连接与推送

1. 在终端运行 `gh auth login --hostname github.com --git-protocol https --web`，通过 GitHub 官方页面完成登录，不要将密码、验证码或 token 发到聊天或提交到仓库。
2. 用 `gh auth status` / `gh api user --jq .login` 确认登录账号，再用 `gh auth setup-git` 配置 HTTPS Git 凭据。
3. 确认仓库是公开还是私有，并选择源码许可证。Git 提交作者邮箱与网页登录是两件事：公开仓库会公开提交原始元数据；如要隐藏实际邮箱，应在首次推送前确认保留或替换本地空初始提交，并使用账号设置中的 GitHub `noreply` 地址。不要改写已协作共享的历史。
4. 完成审查、提交后，从所选账号创建空仓库，添加远程，再将当前分支推为 `main`。当前工作区有自己的本地分支名，无需重命名：

```sh
owner=$(gh api user --jq .login)
# 仅在明确决定公开之后执行；如果选择私有，将 --public 改成 --private。
gh repo create "$owner/margin" --public --description '本地优先的论文阅读与 Agent 工作区'
git remote add origin "https://github.com/$owner/margin.git"
git push -u origin HEAD:refs/heads/main
```

在 GitHub 页面确认默认分支为 `main`。日常改动从 `main` 开分支并开 PR；`Check Margin` 会运行测试和构建。不要将 `node_modules/`、`out/`、`release/`、个人资料、会话导出或密钥提交到仓库。

## 0.2.2 安装包的定时发布

目标：**2026-12-02 08:00 北京时间（UTC 00:00）**。请在此之前推送源码和工作流，并把两个安装包和校验文件上传到草稿 Release。安装包超过普通 Git 文件大小限制，是 Release 附件，不是源文件。

```sh
# 检验本地的成品；确保标签所指提交已经审查。
(cd release && shasum -a 256 -c SHA256SUMS.txt)
git tag -a v0.2.2 -m 'Margin 0.2.2'
git push origin refs/tags/v0.2.2

gh release create v0.2.2 --draft --prerelease --verify-tag \
  --title 'Margin 0.2.2 · 试装版' --notes-file docs/releases/v0.2.2.md \
  release/Margin-0.2.2-mac-arm64.dmg \
  release/Margin-0.2.2-win-x64-Setup.exe \
  release/SHA256SUMS.txt

gh release view v0.2.2 --json isDraft,isPrerelease,assets
```

「Publish Margin v0.2.2」必须出现在默认分支的 Actions 页并启用。工作流只在指定日期的时间窗口内运行，先核对草稿和三个附件名，再发布预发行版；已发布就跳过。北京时间 08:10、08:25 有补跑。**GitHub 定时任务可能排队或延迟，不承诺准时到秒，也不会提前发布。** 如果需要尽可能准点，可到点亲自在 Release 草稿页点击发布；或者在 08:00 后从 Actions 页手动运行 `Publish Margin v0.2.2`。私有仓库的 Release 不会变成公开下载。

后续版本：先验证产物、写版本说明和校验和，再创建相应标签及 Release；不要复用这个一次性的 0.2.2 定时工作流。公开稳定版前补 macOS 公证、Windows 签名与原生试装验证。
