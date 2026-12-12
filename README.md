# AGY Band Compat

给 Antigravity 输入框加上 Codex 快捷按钮。全新安装默认只显示按钮和 AGY Band 设置入口。可在设置中开启上下文、缓存命中率和 5 小时／7 天额度。在 Antigravity 提供相应会话或额度数据时，指标会显示在底栏。

**v1.0.4 新增简体中文界面。** 插件设置里的「界面汉化」可选「跟随系统」「简体中文」或「关闭」。默认跟随系统，简体中文系统上会翻译 Antigravity 的桌面窗口，包括侧栏、菜单、设置和常见提示。适用范围是桌面窗口内的界面，聊天内容、项目名和文件名仍使用其原文。

**已在 Windows 的 Antigravity 2.39.0 和 2.40.0 上测试。** Antigravity 2.40 请使用 v1.0.3 或更新版本。保留了上游的 macOS、Linux 安装脚本。

## 参考与整合

- **AGY Band** 提供插件基础、安装器和输入框增强功能。其插件骨架及后台进程机制源自 **agy-powertools**。[AGY Band v1.0.0](https://github.com/JetsonChan/agy-band/releases/tag/v1.0.0) · [agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)
- **CC-Usage-Band** 是上下文、缓存命中率和双窗口配额显示的设计参考。[CC-Usage-Band](https://github.com/JetsonChan/CC-Usage-Band)
- **find-codex** 随插件安装，把输入框里的任务交给本机 **Codex CLI**，并把结论带回当前对话。[find-codex 源码](skills/find-codex)
- **antigravity-chinese** 提供简体中文词库与翻译引擎，Prism 的简体中文词库也源自该项目。[antigravity-chinese](https://github.com/yiheng8023/antigravity-chinese)
- **Obsidian Prism** 可独立安装。两者同时运行时，本插件用 Antigravity 的原生额度数据补齐 Prism 面板中缺失的周配额。[Obsidian Prism](https://github.com/RMvdesi/obsidian-prism)

两款插件都开启汉化时，已启用的 Prism 汉化继续负责界面翻译。只安装 AGY Band Compat 时也可独立使用简体中文。

## 插件截图

Antigravity 输入框右侧，齿轮和圆形 Codex 按钮位于 Turbo 左边。

![Antigravity 输入框底栏，显示模型选择器、AGY Band 设置和 Codex 按钮](docs/images/composer-codex.png)

设置面板可控制 Codex 按钮和各项用量指标。

![AGY Band 设置面板，提供 Codex、上下文、缓存及两种额度窗口的开关](docs/images/composer-settings.png)

## Windows 安装与升级

1. 从 [GitHub Releases](https://github.com/guoyuanyuan20230716-max/agy-band-compat/releases) 下载 `agy-band-v*.zip` 并解压。
2. 在解压后的目录打开 PowerShell，运行以下命令。
3. 保存工作后重新打开 Antigravity。在输入框底栏查找圆形 Codex 按钮和设置图标。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

安装需要 Node.js 22.13 或更高版本。若本机没有 Node.js，安装器会尝试使用 Antigravity 的 `agy-node`。使用 Codex 按钮需要在 PATH 中有 Python 3 和已登录的官方 Codex CLI。审查 Git 改动时还需要 Git。

升级时下载新版 ZIP，再运行相同的安装命令。本项目沿用插件 ID `agy-band`，因此会替换原 AGY Band 的插件文件，并读取已有设置。自动更新默认关闭。

如需核对 ZIP，用 PowerShell 的 `Get-FileHash -Algorithm SHA256` 计算文件哈希，与 Release 附带的 `.sha256` 文件比较。另见 [安装指南](docs/INSTALL_AGENT.md)。

## 使用 Codex 按钮

在当前对话的输入框键入任务，然后点 Codex 按钮，按提示确认模型和推理档位。空输入框也可以触发，由 Antigravity 提供候选任务。任务通过本机 Codex CLI 执行。

例如输入「请审查当前 Git 仓库未提交的改动，只列出问题和文件位置」，再点按钮。

Antigravity 的原生组件可用时，沿用 AGY Band 的完整界面。组件不可用时，兼容模式从底栏操作区挂载按钮和设置，保留可用的文本指标。兼容模式尚未提供原面板的指标详情浮窗、边框动画和长文本折叠。

从 v1.0.2 起，兼容模式使用 Antigravity 原生「设置 → 模型」的数据读取周配额。如果也装了 Prism，插件会给 Prism 面板中缺失的同一额度组补上周配额，无需再开启 AGY Band 的重复额度条。客户端暂未提供配额时，可先打开一次「设置 → 模型」刷新。

## 卸载

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 --keep-settings
```

## 许可证

本项目沿用 AGY Band 的 MIT 许可证，并保留原作者版权声明。[LICENSE](LICENSE)
