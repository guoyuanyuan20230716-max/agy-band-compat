---
name: find-codex
description: >
  On-demand skill to run a single task in the local official Codex CLI and
  bring its final conclusion back into the current Antigravity thread. ONLY
  trigger when the user explicitly invokes /find-codex or names "Find Codex"
  (with or without a follow-up task). Never auto-trigger on general planning,
  code review, or coding requests where the user did not explicitly ask for
  Find Codex. Not for resuming an existing Codex session (use resume-codex).
argument-hint: "[task for Codex]"
user_invocable: true
---

# Find Codex

按需调用本机已登录的官方 Codex CLI（已核对 `codex-cli 0.169.1`），新开一个独立线程跑完本次任务，只把最终结论带回当前 Antigravity 线程。

## 硬边界（不做）

- **绝不自动触发**：用户没有明确说「Find Codex」或调用 `/find-codex`，就不要去调 `codex`。
- **只用本机官方 CLI**：不走 ACP，不代理 token，不套第三方客户端。
- **不配图**：不给 Codex 传 `-i` / `--image`。
- **不拆模式开关**：不把方案、审查、写代码做成菜单或子命令；用户的那句话本身就是任务，按语义直接判断。
- **单轮交付**：不自动开第二轮，不自动把两份方案合并成一份。
- **禁用危险或持久化参数**：绝不使用 `--dangerously-bypass-approvals-and-sandbox`，也绝不使用 `--trust`（会把信任写入用户配置）。
- **尊重子命令差异**：绝不给 `codex exec review` 加 `-s` 或 `-C`（加上会报错）；非 Git 仓库做审查时直接停下说明原因，绝不加 `--skip-git-repo-check` 硬跑。

## 触发与任务确认

1. **带后半句**（如「Find Codex，让 Codex 出一版方案」「Find Codex，只看支付模块的并发」）：
   - 后半句就是交给 Codex 的任务，按原话传递，不要擅自改写或扩写需求。
2. **只有「Find Codex」或 `/find-codex`**（没有后半句，例如点击底栏 GPT 快捷按钮时输入框为空）：
   - 先结合当前 Antigravity 线程上下文（最近讨论的问题、刚写的方案或未提交的代码改动），推断用户最可能想让 Codex 做的 2～3 件具体事。
   - 使用 `ask_question`（交互提问卡，自带「其他」自定义输入）把推断出的具体任务选项呈现给用户，最推荐的放第一位加 `(Recommended)`；等用户选中或输入具体需求后，再进入下一步模型确认。
3. **调用前必须确认模型（强制门禁）**：
   - 无论用户是否带了后半句，在真正启动 `run_codex.py` 之前，**必须**用 `ask_question` 向用户确认本次要调用的模型与推理档位：
     - 将根据任务路由出的推荐档位放在第 1 项并标注 `(Recommended)`（附一句简短理由）；
     - 同时列出其余两个档位供切换（用户也可以通过「其他」自填模型）；
     - 只有用户确认或选定模型后，才可以真正启动 Codex 后台任务。
   - 如果用户在触发的那一句话里已经明确指定了具体模型和档位，可直接把该指定作为第 1 项请用户确认开跑。

## 任务判断与约束

按用户那句话自然判断属于哪类任务，不额外询问模式：

- **出方案 / 讨论 / 只给意见**（默认只读）：
  - 走 `exec`（`-s read-only`），目录不是 Git 仓库时自动带 `--skip-git-repo-check`。
  - **隔离已有稿件**：提示词里只放用户的原话和仓库位置，**不要粘贴 Antigravity 已经写好的方案稿**。如果知道稿件所在文件路径，在提示词里明确写上「不要读取这些稿：<文件路径>」（通过脚本的 `--exclude-file` 参数自动拼接）。只有用户明确说「拿去对比」时，才把稿件附上。
  - 注意：只读模式无法从磁盘上物理封死文件，Codex 仍可能自行读取仓库中的文件，这是预期边界。
- **审查（Code Review / 代码检查）**：
  - 凡是在 Git 仓库里审查改动、查 bug、挑毛病或「只看某模块/某文件的并发/安全/异常问题」（即使没出现「review/审查」字眼），都走 `review`（`codex exec review`），不要走 `exec`。
  - **CLI 互斥说明（已实测 `codex-cli 0.169.1`）**：`--uncommitted`、`--base <branch>`、`--commit <sha>` 与末尾的 `[PROMPT]` 互斥（同时传会报 `exit 2`）。`run_codex.py review` 已自动处理：
    - 有用户审查说明（`--prompt`）且未指定对照分支时，只传 `[PROMPT]`（不加 `--uncommitted`）；
    - 同时指定 `--base` / `--commit` 和 `--prompt` 时，脚本会把对照范围拼进审查说明开头，避免参数冲突；
    - 没有任何自定义审查说明时，默认传 `--uncommitted`（或 `--base <branch>`）。
  - 当前目录不是 Git 仓库时立即停止并说明原因，不要硬跑。
- **改代码**：
  - **只有用户明确要求让 Codex 改代码/写文件时**，才开启写入权限（`-s workspace-write`）；否则一律只读、只出意见。
  - Codex 改代码期间，Antigravity 不要同时修改同一个文件。

## 模型与推理档位路由

没有用户显式指定时，由 Antigravity 根据**任务本身**选择档位，不因用户说了「仔细一点」就升档。拿不准用第 1 档；只有能说清「下一档会多看出什么」时，才往上升。

**开跑前，用一句话向用户说明选了哪一档以及原因。**

| 档 | 实际参数 | 什么时候用 |
| --- | --- | --- |
| 1（默认） | `-m gpt-6.2-sol -c model_reasoning_effort="medium"` | 一件事、范围清楚、错了也能改回来 |
| 2 | `-m gpt-6.2-sol -c model_reasoning_effort="xhigh"` | 同一模型，但需要想更久：改动互相牵扯，或错了很难回头 |
| 3 | `-m gpt-6.2-astra -c model_reasoning_effort="medium"` | 换更强的模型、思考时间保持普通：要的是换一双眼睛，而不是让贵模型死磕 |

## 执行方式

优先使用本 skill 附带的执行脚本 `scripts/run_codex.py`（位于本 `SKILL.md` 同级目录下）。脚本会保证：
- 每次调用生成仅当前用户可读（`0o700`）的独立临时目录，并将结论文件与日志文件写入其中，绝不复用固定路径。
- 把 Codex 的思考过程、工具调用、MCP 和 hook 日志全部重定向到日志文件，**不会灌进 Antigravity 的上下文**。
- 自动校验子命令参数与 Git 仓库状态，杜绝 `--trust`、`--dangerously-bypass-approvals-and-sandbox`，以及给 `review` 传 `-s`/`-C` 的错误。
- 仅当命令退出码为 0 且结论文件由本次运行新鲜写入且非空时，才返回 `ok: true` 和 `output_file`。

> 运行说明：
> - `codex` 需要访问网络和 `~/.codex` 登录态。如果沙箱内因网络或认证失败，再按常规沙箱策略在沙箱外重试同一条命令。
> - **绑定当前会话**：如果知道当前 Antigravity 会话的 `Conversation ID`，传给 `--session "<conversation-id>"`，这样底栏 GPT 按钮只会在发起任务的当前会话亮起，不会影响其他会话。
> - **后台异步运行、严禁轮询**：Codex 方案/审查通常需要数十秒到数分钟。调用 `run_codex.py` 时应直接让命令转入后台任务（短 `WaitMsBeforeAsync` + 合适的 `NotificationTimeoutSeconds`），随即结束当前轮次，**绝不循环 `sleep` 或轮询状态**；等待后台任务完成通知自动唤醒后再读取 `output_file`，期间可与用户保持正常对话不断连。

### 1. 出方案（只读）

```bash
python3 ~/.agents/skills/find-codex/scripts/run_codex.py exec \
  --cwd "<当前仓库路径>" \
  --tier 1 \
  --session "<当前Conversation ID>" \
  --exclude-file "<Antigravity已有稿件路径，可重复传多个>" \
  --prompt "<用户的原话>"
```

### 2. 改代码（仅当用户明确要求 Codex 改文件）

```bash
python3 ~/.agents/skills/find-codex/scripts/run_codex.py exec \
  --cwd "<当前仓库路径>" \
  --tier 1 \
  --session "<当前Conversation ID>" \
  --write \
  --prompt "<用户的原话>"
```

### 3. 审查（Code Review / 代码检查）

带用户审查说明（脚本自动避免 `--uncommitted` 与 `[PROMPT]` 冲突）：

```bash
python3 ~/.agents/skills/find-codex/scripts/run_codex.py review \
  --cwd "<当前仓库路径>" \
  --tier 1 \
  --session "<当前Conversation ID>" \
  --prompt "<用户的原话>"
```

> 若未显式传 `--session`，脚本也会自动回退读取环境变量 `ANTIGRAVITY_CONVERSATION_ID`。Windows（PowerShell）将路径与反斜杠替换为单行 `python` 命令即可，例如：`python "$HOME\.agents\skills\find-codex\scripts\run_codex.py" review --cwd "." --tier 1 --session "<id>" --prompt "..."`。

如果没有额外审查说明（例如只说了「Find Codex」且选了未提交改动），省略 `--prompt`，脚本会自动传 `--uncommitted`。如果用户指定了对照分支，加 `--base <branch>`；如果用户覆盖了模型或推理档位，用 `--model <id>` 和 `--effort <medium|xhigh>` 替代 `--tier`。

## 回到当前线程

1. 检查脚本返回的 JSON：
   - 如果 `ok` 为 `false`：**不要读取任何旧的结论文件**，直接根据返回的 `error` 向用户说明失败原因。
   - 如果 `ok` 为 `true`：只读取 `output_file`（即本次 `-o` 写入的文件），**不要去读 `log_file`**（除非排查失败原因），避免把 Codex 的中间过程日志灌进当前线程上下文。
2. 把结论带回当前线程后，按任务性质处理：
   - **方案**：把 Codex 的版本和 Antigravity 自己的版本并列展示，明确标出不一样的地方。**不自动合并**，取舍等用户决定。
   - **审查**：Antigravity 对着源码逐条核对 Codex 提出的问题，判断真假与优先级后再决定改哪些。Codex 没被要求改文件，就不让它改。
   - **改代码**：运行 `git diff` 逐项核对 Codex 的改动，再决定保留或回退哪些。
