#!/usr/bin/env python3
"""Deterministic runner for the find-codex Antigravity skill.

Guarantees:
- Unique per-run owner-only (0o700) temporary directory holding output and log files
- Redirects all Codex stdout/stderr process logs to the log file so they never
  flood the parent agent's context
- Enforces hard CLI invariants:
  * Never passes --trust, --dangerously-bypass-approvals-and-sandbox, or -i/--image
  * For `review`: refuses non-Git directories, never passes -s, -C, or --skip-git-repo-check
  * For `exec`: adds --skip-git-repo-check automatically when target cwd is not a Git repo
- Only reports ok=true when exit code == 0 and the -o file was freshly written and non-empty
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime
from pathlib import Path

TIERS = {
    1: ("gpt-6.2-sol", "medium"),
    2: ("gpt-6.2-sol", "xhigh"),
    3: ("gpt-6.2-astra", "medium"),
}
HEARTBEAT_INTERVAL_S = 5.0
HEARTBEAT_TTL_MS = 20000


def is_git_repo(cwd: Path) -> bool:
    try:
        res = subprocess.run(
            ["git", "rev-parse", "--is-inside-work-tree"],
            cwd=str(cwd),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            check=False,
        )
        return res.returncode == 0 and res.stdout.strip() == "true"
    except FileNotFoundError:
        return False


def tail_file(path: Path, max_lines: int = 12) -> str:
    if not path.exists():
        return ""
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        return "\n".join(lines[-max_lines:]).strip()
    except OSError:
        return ""


def build_exec_prompt(raw_prompt: str, exclude_files: list[str]) -> str:
    prompt = raw_prompt.strip()
    if exclude_files:
        cleaned = [f.strip() for f in exclude_files if f.strip()]
        if cleaned:
            joined = "、".join(cleaned)
            prompt = f"{prompt}\n\n不要读取这些稿：{joined}"
    return prompt


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run local official Codex CLI safely for the find-codex skill."
    )
    sub = parser.add_subparsers(dest="mode", required=True)

    def add_common(p: argparse.ArgumentParser) -> None:
        p.add_argument("--cwd", default=os.getcwd(), help="Target repository directory")
        p.add_argument("--tier", type=int, choices=[1, 2, 3], default=1, help="Routing tier (1-3)")
        p.add_argument("--model", default=None, help="Explicit model override")
        p.add_argument("--effort", default=None, help="Explicit model_reasoning_effort override")
        p.add_argument("--session", default="", help="Optional Antigravity conversationId to scope the GPT button indicator")
        p.add_argument("--prompt", required=True, help="User's exact task or review instruction")
        p.add_argument("--dry-run", action="store_true", help="Print resolved command without running")

    p_exec = sub.add_parser("exec", help="Run `codex exec` (read-only by default)")
    add_common(p_exec)
    p_exec.add_argument(
        "--write",
        action="store_true",
        help="Use -s workspace-write (ONLY when user explicitly asked Codex to edit files)",
    )
    p_exec.add_argument(
        "--exclude-file",
        action="append",
        default=[],
        help="Draft file path to instruct Codex not to read (repeatable)",
    )

    p_review = sub.add_parser("review", help="Run `codex exec review` (Git repo required)")
    p_review.add_argument("--cwd", default=os.getcwd(), help="Target repository directory")
    p_review.add_argument("--tier", type=int, choices=[1, 2, 3], default=1, help="Routing tier (1-3)")
    p_review.add_argument("--model", default=None, help="Explicit model override")
    p_review.add_argument("--effort", default=None, help="Explicit model_reasoning_effort override")
    p_review.add_argument("--session", default="", help="Optional Antigravity conversationId to scope the GPT button indicator")
    p_review.add_argument(
        "--prompt",
        default="",
        help="User's exact review instruction (optional; omitted -> uses --uncommitted/--base/--commit)",
    )
    p_review.add_argument("--dry-run", action="store_true", help="Print resolved command without running")
    target_group = p_review.add_mutually_exclusive_group()
    target_group.add_argument("--base", default=None, help="Review changes against base branch")
    target_group.add_argument("--commit", default=None, help="Review changes in a specific commit")

    return parser.parse_args(argv)


def emit(payload: dict, exit_code: int = 0) -> int:
    # Use ASCII-escaped UTF-8 JSON so redirected Windows pipes with non-UTF-8
    # codepages never fail with UnicodeEncodeError or produce Mojibake.
    text = json.dumps(payload, ensure_ascii=True, indent=2) + "\n"
    buf = getattr(sys.stdout, "buffer", None)
    if buf is not None:
        buf.write(text.encode("utf-8"))
        buf.flush()
    else:
        sys.stdout.write(text)
        sys.stdout.flush()
    return exit_code


def write_heartbeat(heartbeat_file: Path, heartbeat_tmp: Path, payload: dict) -> None:
    payload["updatedAt"] = int(time.time() * 1000)
    heartbeat_tmp.write_text(json.dumps(payload, ensure_ascii=True), encoding="utf-8")
    os.replace(heartbeat_tmp, heartbeat_file)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    cwd = Path(args.cwd).expanduser().resolve()

    if not cwd.exists() or not cwd.is_dir():
        return emit({"ok": False, "error": f"工作目录不存在或不是目录：{cwd}"}, 2)

    default_model, default_effort = TIERS[args.tier]
    model = args.model or default_model
    effort = args.effort or default_effort
    session_id = (args.session or os.environ.get("ANTIGRAVITY_CONVERSATION_ID") or "").strip()

    in_git = is_git_repo(cwd)

    if args.mode == "review" and not in_git:
        return emit(
            {
                "ok": False,
                "error": f"当前目录不是 Git 仓库（{cwd}），已停止审查。codex exec review 需要 Git 仓库，不使用 --skip-git-repo-check 硬跑。",
            },
            2,
        )

    codex_bin = shutil.which("codex")
    if not codex_bin and not args.dry_run:
        return emit({"ok": False, "error": "未找到本机 codex CLI，请确认官方 Codex CLI 已安装并在 PATH 中。"}, 2)

    run_id = f"{datetime.now().strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}"
    if args.dry_run:
        run_dir = Path(tempfile.gettempdir()) / f"find-codex-{run_id}"
    else:
        # mkdtemp creates an owner-only (0o700) directory so logs/answers are never
        # world-readable on shared Linux /tmp hosts.
        run_dir = Path(tempfile.mkdtemp(prefix=f"find-codex-{run_id}-"))
        try:
            os.chmod(run_dir, 0o700)
        except OSError:
            pass
    output_file = run_dir / f"find-codex-最后答复-{run_id}.md"
    log_file = run_dir / f"find-codex-run-{run_id}.log"

    if args.mode == "exec":
        sandbox_mode = "workspace-write" if args.write else "read-only"
        prompt = build_exec_prompt(args.prompt, args.exclude_file)
        cmd = [codex_bin or "codex", "exec"]
        if not in_git:
            cmd.append("--skip-git-repo-check")
        cmd.extend(
            [
                "-m",
                model,
                "-c",
                f'model_reasoning_effort="{effort}"',
                "-s",
                sandbox_mode,
                "-C",
                str(cwd),
                "-o",
                str(output_file),
                prompt,
            ]
        )
    else:
        prompt = (args.prompt or "").strip()
        cmd = [
            codex_bin or "codex",
            "exec",
            "review",
            "-m",
            model,
            "-c",
            f'model_reasoning_effort="{effort}"',
        ]
        # In codex-cli 0.169.1, --uncommitted / --base / --commit are mutually
        # exclusive with positional [PROMPT]. When a custom prompt is present,
        # fold any --base/--commit scope into the prompt instead of passing
        # conflicting flags; when no prompt is given, pass the scope flag.
        if prompt:
            if args.base:
                effective_prompt = f"请对照分支 {args.base} 的改动进行审查：{prompt}"
            elif args.commit:
                effective_prompt = f"请针对提交 {args.commit} 的改动进行审查：{prompt}"
            else:
                effective_prompt = prompt
            cmd.extend(["-o", str(output_file), effective_prompt])
        else:
            if args.base:
                cmd.extend(["--base", args.base])
            elif args.commit:
                cmd.extend(["--commit", args.commit])
            else:
                cmd.append("--uncommitted")
            cmd.extend(["-o", str(output_file)])

    if args.dry_run:
        return emit(
            {
                "ok": True,
                "dry_run": True,
                "run_id": run_id,
                "sessionId": session_id,
                "mode": args.mode,
                "cwd": str(cwd),
                "is_git_repo": in_git,
                "model": model,
                "effort": effort,
                "output_file": str(output_file),
                "log_file": str(log_file),
                "command": cmd,
            },
            0,
        )

    # Ensure output_file does not exist before running so we can verify freshness
    if output_file.exists():
        output_file.unlink()

    # Write & renew active-run heartbeat atomically so AGY-Band lights up only
    # the originating session's GPT button and expires cleanly if PID is reused.
    heartbeat_file: Path | None = None
    heartbeat_tmp: Path | None = None
    heartbeat_stop = threading.Event()
    heartbeat_thread: threading.Thread | None = None
    started_ms = int(time.time() * 1000)
    heartbeat_payload = {
        "pid": os.getpid(),
        "run_id": run_id,
        "sessionId": session_id,
        "mode": args.mode,
        "model": model,
        "effort": effort,
        "cwd": str(cwd),
        "startedAt": started_ms,
        "updatedAt": started_ms,
        "ttlMs": HEARTBEAT_TTL_MS,
    }
    try:
        runs_dir = Path.home() / ".gemini" / "antigravity" / "plugin_data" / "agy-band" / "codex-runs"
        runs_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(runs_dir, 0o700)
        except OSError:
            pass
        heartbeat_file = runs_dir / f"{run_id}.json"
        heartbeat_tmp = runs_dir / f".{run_id}.tmp"
        write_heartbeat(heartbeat_file, heartbeat_tmp, heartbeat_payload)

        def _beat() -> None:
            while not heartbeat_stop.wait(HEARTBEAT_INTERVAL_S):
                try:
                    write_heartbeat(heartbeat_file, heartbeat_tmp, heartbeat_payload)
                except OSError:
                    pass

        heartbeat_thread = threading.Thread(target=_beat, daemon=True)
        heartbeat_thread.start()
    except OSError:
        heartbeat_file = None

    start_time = time.time()
    try:
        with log_file.open("wb") as lf:
            proc = subprocess.run(
                cmd,
                cwd=str(cwd),
                stdout=lf,
                stderr=subprocess.STDOUT,
                check=False,
            )
    finally:
        heartbeat_stop.set()
        if heartbeat_thread is not None:
            heartbeat_thread.join(timeout=1.0)
        for f in (heartbeat_tmp, heartbeat_file):
            if f is not None:
                try:
                    f.unlink(missing_ok=True)
                except OSError:
                    pass

    if proc.returncode != 0:
        return emit(
            {
                "ok": False,
                "run_id": run_id,
                "exit_code": proc.returncode,
                "log_file": str(log_file),
                "error": f"codex 命令执行失败（exit_code={proc.returncode}），未读取结论文件。",
                "log_tail": tail_file(log_file),
            },
            proc.returncode,
        )

    if not output_file.exists():
        return emit(
            {
                "ok": False,
                "run_id": run_id,
                "log_file": str(log_file),
                "error": "codex 命令返回 0，但本次未生成结论文件，已放弃读取。",
                "log_tail": tail_file(log_file),
            },
            1,
        )

    stat = output_file.stat()
    if stat.st_mtime < start_time - 1 or stat.st_size == 0:
        return emit(
            {
                "ok": False,
                "run_id": run_id,
                "log_file": str(log_file),
                "error": "结论文件为空或不是本次运行写入的，已放弃读取。",
                "log_tail": tail_file(log_file),
            },
            1,
        )

    return emit(
        {
            "ok": True,
            "run_id": run_id,
            "mode": args.mode,
            "model": model,
            "effort": effort,
            "output_file": str(output_file),
            "log_file": str(log_file),
            "bytes": stat.st_size,
        },
        0,
    )


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
