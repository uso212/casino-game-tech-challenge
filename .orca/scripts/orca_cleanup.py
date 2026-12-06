#!/usr/bin/env python3
"""
orca_cleanup.py — Finish or abort an orchestration task after the user decides.

Closes Orca agent tabs recorded for the task. Do not run this when a worker
finishes. Run it only after the user says the task is finished, or aborts it.

Usage:
    python orca_cleanup.py <task_id>           # accept: close tabs, delete task Markdown (JSON stays);
                                               # exits 1 with CLEANUP_PENDING if any Markdown is stuck: rerun
    python orca_cleanup.py <task_id> --abort   # close tabs, keep Markdown, FAILED
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from orca_common import (  # noqa: E402
    close_recorded_terminals,
    validate_id, file_lock, pids_path,
    find_repo_root,
    kill_pid,
    load_json,
    load_pids,
    require_primary_checkout,
    save_status,
    write_json,
    NO_WINDOW,
)

PROMPT_SUFFIXES = (
    "_worker_prompt.md",
    "_worker_repair_prompt.md",
    "_reviewer_prompt.md",
    "_frontier_prompt.md",
    "_visual_prompt.md",
    "_router_prompt.md",
    "_original_prompt.md",
    "_routing.md",
)


def _child_ids(repo_root: Path, task_id: str) -> list[str]:
    parent_path = repo_root / f".orca/tasks/{task_id}.json"
    ids = [task_id]
    if parent_path.exists():
        parent = load_json(parent_path)
        for child in parent.get("child_task_ids") or []:
            if child not in ids:
                ids.append(validate_id(child))
    return ids


def _prompt_paths(repo_root: Path, task_id: str) -> list[Path]:
    paths = []
    for suffix in PROMPT_SUFFIXES:
        paths.append(repo_root / f".orca/tasks/{task_id}{suffix}")
    return paths


def _kill_all(repo_root: Path, task_ids: list[str]) -> None:
    for tid in reversed(task_ids):
        close_recorded_terminals(repo_root, tid, exclude_roles=("frontier",))
        pids = load_pids(repo_root, tid)
        for role, identity in pids.items():
            if isinstance(identity, dict) and "created" in identity:
                print(f"[orca_cleanup] Stopping verified {role} process for {tid}")
                kill_pid(identity)


def _close_tabs(repo_root: Path, task_ids: list[str]) -> None:
    for tid in reversed(task_ids):
        close_recorded_terminals(repo_root, tid)
        path = pids_path(repo_root, tid)
        with file_lock(path.with_suffix(".lock")):
            write_json(path, {})


def _delete_prompts(repo_root: Path, task_ids: list[str]) -> list[Path]:
    """Delete the generated Markdown for exactly these ids; JSON records and other files stay."""
    stuck = []
    for tid in task_ids:
        for path in _prompt_paths(repo_root, tid):
            if not path.exists():
                continue
            try:
                path.unlink()
                print(f"[orca_cleanup] Deleted {path.name}")
            except OSError as exc:
                print(f"[orca_cleanup] Could not delete {path.name}: {exc}")
                stuck.append(path)
    return stuck


def _remove_legacy_worktree(repo_root: Path, task_id: str, force: bool) -> None:
    """Drop a worktree left by an older dispatch. Do not merge it."""
    worktree_dir = repo_root / f".orca/worktrees/{task_id}"
    if not worktree_dir.exists():
        return
    rm_cmd = ["git", "worktree", "remove", str(worktree_dir)]
    if force:
        rm_cmd.append("--force")
    removed = subprocess.run(rm_cmd, cwd=str(repo_root), capture_output=True, text=True, **NO_WINDOW)
    if removed.returncode != 0:
        print(f"[orca_cleanup] Legacy worktree left in place: {removed.stderr.strip()}")
    else:
        print(f"[orca_cleanup] Removed legacy worktree {worktree_dir.name}")


def main():
    parser = argparse.ArgumentParser(description="Orca task cleanup (only after user confirms finished)")
    parser.add_argument("task_id", help="Parent task ID")
    parser.add_argument("--abort", action="store_true", help="Kill PIDs, keep Markdown records, mark FAILED")
    parser.add_argument("--force-worktree", action="store_true", help="Force-remove a legacy worktree if one exists")
    args = parser.parse_args()
    validate_id(args.task_id)

    repo_root = find_repo_root()
    os.chdir(repo_root)
    require_primary_checkout(repo_root)
    config_path = repo_root / ".orca/config/orchestrator_config.json"
    config = load_json(config_path) if config_path.exists() else {}
    allow_force = args.force_worktree or bool(config.get("force_delete_unmerged_worktree"))

    task_ids = _child_ids(repo_root, args.task_id)
    parent_path = repo_root / f".orca/tasks/{args.task_id}.json"

    # Cancel queued work before terminating supervisors. Close this confirmation tab last.
    (repo_root / f".orca/tasks/{args.task_id}_cancel").touch()
    _kill_all(repo_root, task_ids)

    if args.abort:
        print("[orca_cleanup] Abort: keeping Markdown records. Edits stay on the current branch.")
        save_status(repo_root, args.task_id, {
            "task_id": args.task_id,
            "status": "FAILED",
        })
        _close_tabs(repo_root, task_ids)
        sys.exit(0)

    stuck = _delete_prompts(repo_root, task_ids)
    if stuck:
        # Not complete: leave a retryable state and keep the confirmation tab so cleanup can simply be rerun.
        save_status(repo_root, args.task_id, {
            "task_id": args.task_id,
            "status": "CLEANUP_PENDING",
            "pending_markdown": [path.name for path in stuck],
        })
        print(f"[orca_cleanup] CLEANUP_PENDING: {len(stuck)} Markdown file(s) could not be deleted. "
              f"The task is not complete; rerun `python .orca/scripts/orca_cleanup.py {args.task_id}`.")
        sys.exit(1)

    for tid in task_ids:
        task_path = repo_root / f".orca/tasks/{tid}.json"
        if not task_path.exists():
            continue
        print(f"[orca_cleanup] Keeping {tid} edits on the current branch.")
        _remove_legacy_worktree(repo_root, tid, allow_force)

    save_status(repo_root, args.task_id, {
        "task_id": args.task_id,
        "status": "COMPLETE",
    })
    if parent_path.exists():
        print(f"[orca_cleanup] Parent {args.task_id} marked COMPLETE.")
    print("[orca_cleanup] Done.")
    _close_tabs(repo_root, task_ids)


if __name__ == "__main__":
    main()
