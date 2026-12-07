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
import json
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


def _run_cmd(cmd: list[str], cwd: Path | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        capture_output=True, text=True, encoding="utf-8", errors="replace", **NO_WINDOW,
    )


def _host_snapshot(repo_path: Path, host: str, *, runner=None) -> dict:
    """Capture git worktree list, git branch, git branch -r, git stash list, and orca worktree list."""
    run = runner or (lambda cmd: _run_cmd(cmd, cwd=repo_path))
    is_local = host.lower() in ("local", "")

    def git_lines(args: list[str]) -> list[str]:
        if not is_local:
            # Remote hosts are queried via orca worktree list; git-local commands run on local checkout.
            return []
        proc = run(["git", "-C", str(repo_path), *args])
        if proc.returncode != 0:
            return []
        return [line.strip() for line in proc.stdout.splitlines() if line.strip()]

    worktrees = []
    if is_local:
        wt_proc = run(["git", "-C", str(repo_path), "worktree", "list", "--porcelain"])
        for line in wt_proc.stdout.splitlines():
            if line.startswith("worktree "):
                worktrees.append(line[9:].strip())

    orca_cmd = ["orca", "worktree", "list", "--json"] if is_local else ["orca", "worktree", "list", "--environment", host, "--json"]
    orca_proc = run(orca_cmd)
    orca_trees: list[str] = []
    if orca_proc.returncode == 0 and orca_proc.stdout.strip():
        try:
            data = json.loads(orca_proc.stdout)
            stack = [data]
            while stack:
                node = stack.pop()
                if isinstance(node, dict):
                    if node.get("path") and "::" in str(node.get("id", "")):
                        orca_trees.append(str(node["path"]))
                    stack.extend(node.values())
                elif isinstance(node, list):
                    stack.extend(node)
        except json.JSONDecodeError:
            pass

    return {
        "host": host or "local",
        "git_worktrees": sorted(set(worktrees)),
        "git_branches": sorted(set(git_lines(["branch", "--format=%(refname:short)"]))),
        "git_remote_branches": sorted(set(git_lines(["branch", "-r", "--format=%(refname:short)"]))),
        "git_stashes": git_lines(["stash", "list"]),
        "orca_worktrees": sorted(set(orca_trees)),
    }


def capture_baseline(repo_path: Path, hosts: list[str], out_path: Path, *, runner=None) -> dict:
    payload = {
        "hosts": {h: _host_snapshot(repo_path, h, runner=runner) for h in (hosts or ["local"])},
    }
    write_json(out_path, payload)
    return payload


def _open_pr_branches(repo_path: Path, *, runner=None, open_prs_override: list[str] | None = None) -> set[str]:
    if open_prs_override is not None:
        return set(open_prs_override)
    run = runner or (lambda cmd: _run_cmd(cmd, cwd=repo_path))
    proc = run(["gh", "pr", "list", "--state", "open", "--json", "headRefName"])
    if proc.returncode != 0 or not proc.stdout.strip():
        return set()
    try:
        return {str(item["headRefName"]) for item in json.loads(proc.stdout) if isinstance(item, dict) and item.get("headRefName")}
    except (json.JSONDecodeError, KeyError):
        return set()


def verify_finish_clean(
    repo_path: Path,
    baseline_path: Path,
    hosts: list[str] | None = None,
    *,
    runner=None,
    open_prs_override: list[str] | None = None,
) -> dict:
    """Compare current state against baseline snapshot across all run hosts."""
    baseline = load_json(baseline_path)
    base_hosts = baseline.get("hosts") or {}
    target_hosts = hosts or list(base_hosts.keys()) or ["local"]
    open_pr_heads = _open_pr_branches(repo_path, runner=runner, open_prs_override=open_prs_override)

    violations: dict[str, dict] = {}
    for host in target_hosts:
        prev = base_hosts.get(host, {})
        curr = _host_snapshot(repo_path, host, runner=runner)
        new_git_wt = sorted(set(curr["git_worktrees"]) - set(prev.get("git_worktrees", [])))
        new_orca_wt = sorted(set(curr["orca_worktrees"]) - set(prev.get("orca_worktrees", [])))
        new_stashes = sorted(set(curr["git_stashes"]) - set(prev.get("git_stashes", [])))
        new_local_branches = sorted(set(curr["git_branches"]) - set(prev.get("git_branches", [])))
        new_remote_branches = sorted(set(curr["git_remote_branches"]) - set(prev.get("git_remote_branches", [])))

        integration_branches = [
            b for b in (*new_local_branches, *new_remote_branches)
            if b.startswith("integration/") or b.startswith("origin/integration/")
        ]
        disallowed_remote = []
        for rb in new_remote_branches:
            short = rb[len("origin/"):] if rb.startswith("origin/") else rb
            if short == "HEAD" or rb.endswith("/HEAD"):
                continue
            if not (short.startswith("feat/") and short in open_pr_heads):
                disallowed_remote.append(rb)

        host_issues = {}
        if new_git_wt:
            host_issues["run_created_git_worktrees"] = new_git_wt
        if new_orca_wt:
            host_issues["run_created_orca_worktrees"] = new_orca_wt
        if new_stashes:
            host_issues["run_created_stashes"] = new_stashes
        if integration_branches:
            host_issues["integration_branches"] = integration_branches
        if new_local_branches:
            host_issues["run_created_local_branches"] = new_local_branches
        if disallowed_remote:
            host_issues["disallowed_remote_branches"] = disallowed_remote
        if host_issues:
            violations[host] = host_issues

    return {"ok": len(violations) == 0, "hosts": target_hosts, "violations": violations}


def main(argv=None):
    parser = argparse.ArgumentParser(description="Orca task cleanup (only after user confirms finished)")
    parser.add_argument("task_id", nargs="?", help="Parent task ID")
    parser.add_argument("--abort", action="store_true", help="Kill PIDs, keep Markdown records, mark FAILED")
    parser.add_argument("--force-worktree", action="store_true", help="Force-remove a legacy worktree if one exists")
    parser.add_argument("--snapshot", action="store_true", help="Snapshot git/orca baseline at run start")
    parser.add_argument("--verify", action="store_true", help="Verify Finish Clean against baseline snapshot")
    parser.add_argument("--run", help="Run ID (used for default baseline path .orca/state/<run>_baseline.json)")
    parser.add_argument("--baseline", type=Path, help="Explicit baseline JSON path")
    parser.add_argument("--hosts", action="append", default=[], help="Hosts to check (comma-separated or repeatable)")
    parser.add_argument("--repo-path", type=Path, default=None)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    if args.snapshot or args.verify:
        repo_root = (args.repo_path or find_repo_root()).resolve()
        hosts = [h.strip() for item in args.hosts for h in item.split(",") if h.strip()] or ["local"]
        run_key = args.run or args.task_id or "default"
        baseline_path = args.baseline or (repo_root / ".orca" / "state" / f"{run_key}_baseline.json")
        if args.snapshot:
            snap = capture_baseline(repo_root, hosts, baseline_path)
            if args.json:
                print(json.dumps({"ok": True, "baseline": str(baseline_path), **snap}, indent=2))
            else:
                print(f"[orca_cleanup] Saved baseline snapshot to {baseline_path} (hosts={hosts})")
            return 0
        result = verify_finish_clean(repo_root, baseline_path, hosts=hosts)
        if args.json:
            print(json.dumps(result, indent=2))
        elif result["ok"]:
            print(f"[orca_cleanup] Finish Clean PASSED across hosts={result['hosts']}")
        else:
            print(f"[orca_cleanup] Finish Clean FAILED: {json.dumps(result['violations'])}", file=sys.stderr)
        return 0 if result["ok"] else 1

    if not args.task_id:
        parser.error("task_id is required unless --snapshot or --verify is specified")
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
