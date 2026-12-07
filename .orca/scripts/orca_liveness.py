#!/usr/bin/env python3
"""Layered worker liveness. A live terminal is not a live agent, so three layers are kept apart:

  terminal  Orca still has the tab (live / exited / unverifiable), sampled by the batch supervisor
  output    the tab's visible output changed since the last sample
  agent     the agent itself spoke: a heartbeat, question or done message in the mailbox

Verdicts: live, stalled (tab alive but silent past `stall_after_s`), exited, unverifiable.
A stall raises an escalation message and a status note; it never kills anything. Only a hard timeout or an
operator (orca_ops.py release / orca_cleanup.py --abort) stops an agent.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

import orca_store as store
from orca_common import (
    OrcaTabError,
    USAGE_LIMIT_STATUS_LINES,
    _agent_actively_working,
    _tail_excerpt,
    _terminal_tail,
    assert_handoff_clean_and_pushed,
    detect_usage_limit,
    find_repo_root,
    terminal_closed,
)

DEFAULTS = {"enabled": True, "interval_s": 30, "stall_after_s": 900}


def liveness_config(config: dict) -> dict:
    return {**DEFAULTS, **(config.get("liveness") or {})}


def verdict(layers: dict, *, now: float, stall_after_s: float, registered_at: float = 0.0) -> str:
    """Pure decision from the stored layers; see module docstring."""
    terminal = layers.get("terminal")
    if not terminal or terminal["note"] == "unverifiable":
        return "unverifiable"
    if terminal["note"] == "exited":
        return "exited"
    activity = max([registered_at, *(layers[name]["ts"] for name in ("output", "agent") if name in layers)])
    return "stalled" if now - activity > stall_after_s else "live"


def sample(repo_root, handle: str, task_id: str, parent_id: str | None, *, stall_after_s: float,
           now: float | None = None) -> str:
    """Take one reading of a running worker's tab, store it, and return the verdict."""
    now = time.time() if now is None else now
    tail = ""
    try:
        if terminal_closed(handle):
            store.beat(repo_root, task_id, "terminal", "exited")
        else:
            tail = _terminal_tail(handle)
            store.beat(repo_root, task_id, "terminal", "live")
            digest = hashlib.sha256(tail.encode("utf-8", errors="replace")).hexdigest()
            if store.beats(repo_root, task_id).get("output", {}).get("note") != digest:
                store.beat(repo_root, task_id, "output", digest)
    except OrcaTabError:
        store.beat(repo_root, task_id, "terminal", "unverifiable")
    layers = store.beats(repo_root, task_id)  # the agent layer is written by orca_mail.py
    registered = min((t["created"] for t in store.terminals(repo_root, task_ids=[task_id])), default=now)
    result = verdict(layers, now=now, stall_after_s=stall_after_s, registered_at=registered)
    previous = layers.get("attention", {}).get("note")
    if result == "stalled" and previous != "stalled":
        store.beat(repo_root, task_id, "attention", "stalled")
        status_area = _tail_excerpt(tail, USAGE_LIMIT_STATUS_LINES)
        limit = detect_usage_limit(status_area)
        if limit and limit["level"] == "warning":
            store.send(repo_root, "provider_limit_warning", task_id, {
                "level": "warning", "limit_reason": limit["reason"],
                "matched": limit["matched"], "reset_time": limit.get("reset_time"),
            }, parent_id=parent_id)
        if limit and limit["level"] == "reached" and not _agent_actively_working(status_area):
            reset = f" (resets {limit['reset_time']})" if limit.get("reset_time") else ""
            body = {"reason": "usage_limit", "limit_reason": limit["reason"],
                    "reset_time": limit.get("reset_time"),
                    "detail": f"Stalled after usage limit ({limit['matched']}){reset}; "
                              f"no output for over {int(stall_after_s)}s."}
        else:
            body = {"reason": "stalled", "detail": f"No output or agent message for over {int(stall_after_s)}s; "
                                                   "the tab is still open. Inspect it before stopping anything."}
        store.send(repo_root, "escalation", task_id, body, parent_id=parent_id)
    elif result != "stalled" and previous == "stalled":
        store.beat(repo_root, task_id, "attention", "recovered")
    return result


def task_verdict(repo_root, task_id: str, cfg: dict, now: float | None = None) -> str:
    """The last stored verdict for a task, or '-' when it has no tab being watched."""
    layers = store.beats(repo_root, task_id)
    if "terminal" not in layers:
        return "-"
    now = time.time() if now is None else now
    registered = min((t["created"] for t in store.terminals(repo_root, task_ids=[task_id])), default=now)
    return verdict(layers, now=now, stall_after_s=float(cfg["stall_after_s"]), registered_at=registered)


def sample_running(repo_root, parent_id: str, task_ids: list[str], cfg: dict) -> dict[str, str]:
    """Sample every active tab of these tasks. Returns {task_id: verdict}; tasks without a tab are omitted."""
    verdicts = {}
    for terminal in store.terminals(repo_root, task_ids=task_ids, states=("active",)):
        verdicts[terminal["task_id"]] = sample(repo_root, terminal["handle"], terminal["task_id"], parent_id,
                                               stall_after_s=float(cfg["stall_after_s"]))
    return verdicts


def assert_handoff_ready(repo_root: Path, *, require_upstream: bool = True) -> tuple[bool, str]:
    """Assert git status --porcelain is clean and git rev-list @{u}..HEAD is empty before replacement start."""
    return assert_handoff_clean_and_pushed(repo_root, require_upstream=require_upstream)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    p_handoff = sub.add_parser("check-handoff", help="Assert clean working tree and pushed commits before handoff.")
    p_handoff.add_argument("--repo-path", type=Path, default=None)
    p_handoff.add_argument("--no-require-upstream", action="store_true")
    p_handoff.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    if args.command == "check-handoff":
        repo_path = (args.repo_path or find_repo_root()).resolve()
        ok, detail = assert_handoff_ready(repo_path, require_upstream=not args.no_require_upstream)
        if args.json:
            print(json.dumps({"ok": ok, "detail": detail}, indent=2))
        elif ok:
            print(f"Handoff check PASSED: {detail}")
        else:
            print(f"Handoff check FAILED: {detail}", file=sys.stderr)
        return 0 if ok else 1
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
