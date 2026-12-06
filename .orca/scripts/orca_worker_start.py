#!/usr/bin/env python3
"""Validate and preview a native Orca worker start; --confirm executes it."""
import argparse
import json
import shlex
import subprocess
import sys
import time
from pathlib import Path

from check_model_updates import EFFORTS, FALLBACK_FAMILIES, model_family, resolve_fallback_model
from orca_common import _extract_model_and_effort, route_provider, validate_worker_route

TIER_ORDER = {"haiku": 1, "sonnet": 2, "opus": 3}


def _row_for_family(provider: str, family: str) -> str | None:
    return next((row for row, mapping in FALLBACK_FAMILIES.items() if mapping.get(provider) == family), None)


SUBMIT_CONFIRM_S = 30


def _orca_result(args: list[str], timeout: float = 20) -> dict:
    """Run one orca CLI call with --json and return its result object ({} on any failure)."""
    try:
        proc = subprocess.run(["orca", *args, "--json"], capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=timeout)
        if proc.returncode != 0 or not proc.stdout.strip():
            return {}
        data = json.loads(proc.stdout)
        return (data.get("result") or data) if isinstance(data, dict) else {}
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return {}


def _worker_started(dispatch_id: str) -> bool:
    res = _orca_result(["orchestration", "worker-show", "--dispatch", dispatch_id])
    return res.get("activity") == "working" or res.get("state") in ("succeeded", "failed", "stopped")


def _worker_draft(dispatch_id: str) -> str:
    """Text Orca sees waiting unsent in the worker's input box (worker-read reports it under terminal.draft)."""
    res = _orca_result(["orchestration", "worker-read", "--dispatch", dispatch_id, "--source", "terminal",
                        "--limit", "5"])
    return str((res.get("terminal") or {}).get("draft") or res.get("draft") or "")


def _verify_worker_turn_start(dispatch_id: str, terminal: str | None, on_env: str | None, task_id: str | None) -> str:
    """Verify turn start via Orca CLI in Python and submit an unsent draft once.

    Codex holds a multi-KB bracketed paste (Orca's preamble alone is ~4.5 KB) as an unsent draft when Orca's
    Enter lands while it is still absorbing the paste. A lone Enter submits that draft; the brief is never
    typed again, so no text is ever duplicated.
    """
    if _worker_started(dispatch_id):
        return "working"
    if not terminal:
        return "unverified_no_terminal"
    if not _worker_draft(dispatch_id).strip():
        return "ready_unverified"
    env_args = ["--environment", on_env] if on_env else []
    sent = _orca_result(["terminal", "send", "--terminal", terminal, *env_args, "--enter"])
    if not (sent.get("send") or {}).get("accepted"):
        return "draft_unsubmitted"
    deadline = time.monotonic() + SUBMIT_CONFIRM_S
    while time.monotonic() < deadline:
        time.sleep(5)
        if _worker_started(dispatch_id) or not _worker_draft(dispatch_id).strip():
            return "submitted_draft"
    return "draft_unsubmitted"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=Path(".orca/config/orchestrator_config.json"))
    parser.add_argument("--route")
    parser.add_argument("--agent", choices=("codex", "claude", "antigravity"))
    parser.add_argument("--model")
    parser.add_argument("--effort", choices=EFFORTS)
    parser.add_argument("--task-size", choices=("short", "medium", "large"))
    parser.add_argument("--max-tier", choices=("haiku", "sonnet", "opus"),
                        help="Reject models above this equivalence tier (e.g. sonnet caps at Sonnet/Terra/Hydrogen).")
    parser.add_argument("--cheapest", action="store_true",
                        help="Enforce cheapest sufficient tier: caps at sonnet tier and rejects high/xhigh/max effort.")
    parser.add_argument("--no-verify-submit", action="store_true",
                        help="Skip automatic Python-side turn-start/draft verification after --confirm.")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--task")
    source.add_argument("--spec")
    source.add_argument("--spec-file")
    parser.add_argument("--worktree", default="current")
    parser.add_argument("--on")
    for option in ("run", "from", "task-title", "repo", "name", "base-branch", "display-name",
                   "setup", "retry-of", "deps", "timeout-ms"):
        parser.add_argument("--" + option)
    parser.add_argument("--keep-open", action="store_true")
    parser.add_argument("--json", action="store_true")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--confirm", action="store_true")
    mode.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    try:
        config = json.loads(args.config.read_text(encoding="utf-8")) if args.config.exists() else {}
        if args.route:
            if args.agent or args.model or args.effort:
                raise ValueError("--route cannot be combined with agent, model or effort")
            route = config.get("worker_routes", {}).get(args.route)
            if route is None:
                raise ValueError("Unknown worker route")
            provider = route_provider(route)
            model, effort = _extract_model_and_effort(route, infer_effort=False)
        else:
            provider = {"antigravity": "agy"}.get(args.agent, args.agent)
            model, effort = args.model, args.effort
            route = {"command": [provider or "", "--model", model or ""], "reasoning_effort": effort}
        if provider not in ("codex", "claude", "agy") or not model or not effort:
            raise ValueError("Explicit supported agent, model and effort are required")
        if "astra" in model.lower():
            raise ValueError("Astra is not allowed")
        family = model_family(provider, model, effort)
        if not family:
            raise ValueError("Unknown model family")
        resolved = resolve_fallback_model(provider, family, effort)
        if not resolved or resolved[0] != model or resolved[1] != effort:
            raise ValueError(f"Model and effort must match the resolved latest family: {resolved}")
        row_tier = _row_for_family(provider, family)
        cap_tier = args.max_tier or ("sonnet" if args.cheapest else None)
        if cap_tier and row_tier and TIER_ORDER.get(row_tier, 99) > TIER_ORDER[cap_tier]:
            raise ValueError(f"Model {model} (tier {row_tier}) exceeds --max-tier {cap_tier}")
        if args.cheapest and effort in ("high", "xhigh", "max"):
            raise ValueError(f"Effort {effort!r} is disallowed with --cheapest (use low or medium)")
        validate_worker_route(route, config, task_size=args.task_size, enforce_short=True)
        agent = "antigravity" if provider == "agy" else provider
        command = ["orca", "orchestration", "worker-start", "--agent", agent, "--model", model, "--effort", effort,
                   "--worktree", args.worktree]
        for key in ("task", "spec", "spec_file", "on", "run", "from", "task_title", "repo", "name",
                    "base_branch", "display_name", "setup", "retry_of", "deps", "timeout_ms"):
            value = getattr(args, key)
            if value is not None:
                command += ["--" + key.replace("_", "-"), value]
        for flag in ("keep_open", "json"):
            if getattr(args, flag):
                command.append("--" + flag.replace("_", "-"))
        print(subprocess.list2cmdline(command) if sys.platform == "win32" else shlex.join(command), flush=True)
        if not args.confirm:
            return 0
        proc = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if proc.stdout:
            print(proc.stdout, end="", flush=True)
        if proc.stderr:
            print(proc.stderr, end="", file=sys.stderr, flush=True)
        if proc.returncode == 0 and not args.no_verify_submit and proc.stdout.strip():
            try:
                started = json.loads(proc.stdout)
                res = started.get("result") or {}
                did = res.get("dispatchId")
                if did:
                    vstatus = _verify_worker_turn_start(did, res.get("terminal"), args.on, res.get("taskId") or args.task)
                    print(json.dumps({"dispatchId": did, "verifyStatus": vstatus}), flush=True)
            except json.JSONDecodeError:
                pass
        return proc.returncode
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        print(f"Worker start refused: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
