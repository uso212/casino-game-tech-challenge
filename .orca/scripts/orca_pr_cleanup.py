#!/usr/bin/env python3
"""Post-merge cleanup & stacked-PR retargeter.

Given a merged PR:
  1. Assert `gh pr view` state is `MERGED`.
  2. Find any open stacked PRs with `--base <merged_branch>` and retarget them
     (`gh pr edit <dep> --base <new_base>`) before deleting `<merged_branch>`.
  3. Remove the feature's worktree (never the main checkout) and delete local + remote `<merged_branch>`.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from orca_common import NO_WINDOW, find_repo_root  # noqa: E402


def _run(cmd: list[str], cwd: Path | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        capture_output=True, text=True, encoding="utf-8", errors="replace", **NO_WINDOW,
    )


def _norm_path(p: str) -> str:
    return os.path.normcase(os.path.normpath(p.replace("/", os.sep)))


def _find_worktrees_for_branch(repo_path: Path, branch: str, *, runner=None) -> list[Path]:
    run = runner or (lambda cmd: _run(cmd, cwd=repo_path))
    proc = run(["git", "worktree", "list", "--porcelain"])
    if proc.returncode != 0:
        return []
    main_norm = _norm_path(str(repo_path))
    matches: list[Path] = []
    cur_path: str | None = None
    cur_branch: str | None = None
    for line in [*proc.stdout.splitlines(), ""]:
        line = line.strip()
        if not line:
            if cur_path and cur_branch == f"refs/heads/{branch}" and _norm_path(cur_path) != main_norm:
                matches.append(Path(cur_path))
            cur_path, cur_branch = None, None
        elif line.startswith("worktree "):
            cur_path = line[9:].strip()
        elif line.startswith("branch "):
            cur_branch = line[7:].strip()
    return matches


def cleanup_merged_pr(
    repo_path: Path,
    pr_ref: str,
    *,
    new_base: str | None = None,
    dry_run: bool = False,
    runner=None,
) -> dict:
    """Assert PR is MERGED, retarget stacked PRs, remove worktree, and delete local + remote branch."""
    run = runner or (lambda cmd: _run(cmd, cwd=repo_path))
    view = run(["gh", "pr", "view", pr_ref, "--json", "number,url,state,headRefName,baseRefName"])
    if view.returncode != 0:
        raise RuntimeError(f"gh pr view {pr_ref!r} failed: {(view.stderr or view.stdout).strip()}")
    pr = json.loads(view.stdout)
    if str(pr.get("state") or "").upper() != "MERGED":
        raise RuntimeError(f"PR #{pr.get('number')} is not MERGED (state={pr.get('state')!r}); refusing cleanup.")

    merged_branch = pr["headRefName"]
    target_base = new_base or pr["baseRefName"]

    stacked_proc = run([
        "gh", "pr", "list", "--base", merged_branch, "--state", "open",
        "--json", "number,url,headRefName,baseRefName",
    ])
    if stacked_proc.returncode != 0:
        raise RuntimeError(f"gh pr list --base {merged_branch} failed: {(stacked_proc.stderr or stacked_proc.stdout).strip()}")
    stacked_prs = json.loads(stacked_proc.stdout or "[]")

    retargeted: list[dict] = []
    for dep in stacked_prs:
        dep_num = str(dep["number"])
        if not dry_run:
            edit = run(["gh", "pr", "edit", dep_num, "--base", target_base])
            if edit.returncode != 0:
                raise RuntimeError(f"Failed to retarget stacked PR #{dep_num} to {target_base}: {(edit.stderr or edit.stdout).strip()}")
        retargeted.append({"number": dep["number"], "head": dep["headRefName"], "new_base": target_base})

    worktrees = _find_worktrees_for_branch(repo_path, merged_branch, runner=run)
    removed_worktrees: list[str] = []
    for wt in worktrees:
        if not dry_run:
            rm = run(["git", "worktree", "remove", "--force", str(wt)])
            if rm.returncode != 0:
                raise RuntimeError(f"Failed to remove worktree {wt}: {(rm.stderr or rm.stdout).strip()}")
        removed_worktrees.append(str(wt))

    deleted_local = False
    if not dry_run:
        has_local = run(["git", "show-ref", "--verify", f"refs/heads/{merged_branch}"])
        if has_local.returncode == 0:
            del_loc = run(["git", "branch", "-D", merged_branch])
            if del_loc.returncode != 0:
                raise RuntimeError(f"Failed to delete local branch {merged_branch}: {(del_loc.stderr or del_loc.stdout).strip()}")
            deleted_local = True

    deleted_remote = False
    if not dry_run:
        has_remote = run(["git", "ls-remote", "--heads", "origin", merged_branch])
        if has_remote.returncode == 0 and has_remote.stdout.strip():
            del_rem = run(["git", "push", "origin", "--delete", merged_branch])
            if del_rem.returncode != 0:
                raise RuntimeError(f"Failed to delete remote branch {merged_branch}: {(del_rem.stderr or del_rem.stdout).strip()}")
            deleted_remote = True

    return {
        "ok": True,
        "pr_number": pr["number"],
        "merged_branch": merged_branch,
        "retargeted_prs": retargeted,
        "removed_worktrees": removed_worktrees,
        "deleted_local_branch": deleted_local,
        "deleted_remote_branch": deleted_remote,
        "dry_run": dry_run,
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo-path", type=Path, default=None)
    parser.add_argument("--pr", required=True, help="Merged PR number, URL, or branch name")
    parser.add_argument("--new-base", help="Base branch for retargeted stacked PRs (default: merged PR's baseRefName)")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    repo_path = (args.repo_path or find_repo_root()).resolve()
    try:
        result = cleanup_merged_pr(repo_path, args.pr, new_base=args.new_base, dry_run=args.dry_run)
        if args.json:
            print(json.dumps(result, indent=2))
        else:
            print(
                f"Cleaned up PR #{result['pr_number']} ({result['merged_branch']}): "
                f"retargeted={len(result['retargeted_prs'])}, worktrees={len(result['removed_worktrees'])}, "
                f"deleted_local={result['deleted_local_branch']}, deleted_remote={result['deleted_remote_branch']}"
            )
        return 0
    except (RuntimeError, ValueError) as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        else:
            print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
