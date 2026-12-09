# Agent 安装指南

适用于 Antigravity、Codex 和其他可以运行本地命令的 Agent。安装本身不发送模型请求，不改写 Antigravity 客户端安装包，且使用独立插件 ID `agy-band`（不覆盖上游 `agy-powertools`）。

## 已下载项目

1. 确认目录内有 `plugin.json`，其中 `name` 是 `agy-band`。读取 `package.json` 获取版本。
2. Windows 在项目目录执行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1`；macOS、Linux 执行 `sh ./install.sh`。
3. 安装器优先使用已有 Node.js `>= 22.13`，再尝试 Antigravity 自带的 `agy-node`，零第三方 npm 依赖，不需要执行 `npm install`。
4. 检查命令成功退出，并核对 `~/.gemini/config/plugins/agy-band/.agy-install.json` 的版本。
5. 告知用户安装结果。如果当前客户端尚未显示入口，让用户完成当前任务后重新打开 Antigravity。不要强制关闭正在承载本次会话的客户端。

## 从 GitHub 安装

使用本项目仓库 `https://github.com/guoyuanyuan20230716-max/agy-band-compat`（或用户提供的实际发布链接）。先读取仓库 `README.md` 和本文件，下载正式 Release 中的 `agy-band-v*.zip` 并解压，或克隆源码到临时工作目录，再执行上面的统一安装入口。

仅安装用户指定的项目。不修改其他插件、账户、权限或聊天文件，不在当前对话发送测试提示，不要求管理员权限。

## 可以直接复制的提示词

> 请帮我安装 AGY Band Compat：https://github.com/guoyuanyuan20230716-max/agy-band-compat 。先阅读 README.md 和 docs/INSTALL_AGENT.md，使用项目提供的统一安装器，优先使用已有 Node.js 或 Antigravity 自带运行环境。保留其他插件、账户设置和聊天记录，不要强制退出当前客户端。安装后核对版本并告诉我结果；需要重启时最后提醒我。

若使用已下载的本地目录，将提示词中的链接替换为本地目录路径即可。

## 卸载

Windows 执行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1`；macOS、Linux 执行 `sh ./uninstall.sh`。也可以从安装目录执行 `node scripts/uninstall.mjs`。默认清理插件数据与未改动的内置 `find-codex` Skill，显式传入 `--keep-settings` 可以保留个人设置。

卸载保留原生聊天、工作区、下载的源码、用户自行修改过的 Skill 文件以及其他插件数据。对不能确认归属的文件不会强行删除。
