#!/usr/bin/env python3
"""Worktree disk budget for Orca Mode 2 runs.

plan:    decide where N workers go on one host. Worker 1 uses the existing checkout on the
         current branch; every extra worker gets a worktree while the drive that holds the
         worktrees has room for it. Worktree size is measured (tracked files incl. submodules).
cleanup: list (dry run) or remove (--apply) the worktrees of completed Tasks whose branch is
         merged into the current branch (Task -> workspace from `worker-list`). Removes only a
         worktree git reports fully clean (incl. untracked files and submodules); never a main
         checkout, never deletes branches. Remote worktrees are listed, not removed.
"""
import argparse
import json
import math
import os
import shutil
import subprocess
import sys

DEFAULT_RESERVE_GB = 2.0
EXIT_OK, EXIT_ERROR, EXIT_OVER_BUDGET = 0, 1, 3


def orca_exe():
    """Resolve the Orca CLI the same way the orchestration skill does."""
    exe = os.environ.get("ORCA_CLI_COMMAND") or ("orca-dev" if os.environ.get("ORCA_DEV_REPO_ROOT") else "orca")
    return shutil.which(exe) or exe


def run_orca(args, env_name=None):
    cmd = [orca_exe()] + args + (["--environment", env_name] if env_name else []) + ["--json"]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        raise RuntimeError(f"{' '.join(args)} failed: {(proc.stderr or proc.stdout).strip()[:400]}")
    return json.loads(proc.stdout)


def walk(node):
    """Yield every dict inside a JSON value."""
    if isinstance(node, dict):
        yield node
        for value in node.values():
            yield from walk(value)
    elif isinstance(node, list):
        for value in node:
            yield from walk(value)


def norm(path):
    return os.path.normcase(os.path.normpath(path.replace("/", os.sep))) if path else ""


def load_config(repo_path):
    cfg_path = os.path.join(repo_path, ".orca", "config", "orchestrator_config.json")
    try:
        with open(cfg_path, encoding="utf-8") as handle:
            return json.load(handle).get("placement", {})
    except (OSError, ValueError):
        return {}


def worktree_size_gb(repo_path):
    """Size of what a new worktree checks out: tracked files of the repo and its submodules."""
    listing = subprocess.run(["git", "-C", repo_path, "ls-files", "-z", "--recurse-submodules"],
                             capture_output=True).stdout.split(b"\0")
    total = 0
    for raw in listing:
        path = os.path.join(repo_path, raw.decode("utf-8", "replace")) if raw else ""
        if path and os.path.isfile(path):
            total += os.path.getsize(path)
    return total / 1024 ** 3


def worktree_dir(repo_path, explicit):
    """Folder new worktrees go in: --worktree-dir, else the parent of existing Orca worktrees, else ~/orca/workspaces."""
    if explicit:
        return explicit
    try:
        repo = norm(repo_path)
        for tree in walk(run_orca(["worktree", "list"])):
            path = tree.get("path")
            if isinstance(path, str) and "::" in str(tree.get("id", "")) and norm(path) != repo:
                return os.path.dirname(path.replace("/", os.sep))
    except (RuntimeError, ValueError, OSError):
        pass
    return os.path.join(os.path.expanduser("~"), "orca", "workspaces")


def existing_ancestor(path):
    while path and not os.path.exists(path):
        parent = os.path.dirname(path)
        if parent == path:
            break
        path = parent
    return path


def cmd_plan(args):
    cfg = load_config(args.repo_path)
    reserve = args.reserve_gb if args.reserve_gb is not None else cfg.get("reserve_gb", DEFAULT_RESERVE_GB)
    if args.environment and args.free_gb is None:
        print("error: --free-gb is required for a paired host: read the free space of the drive that holds "
              "that host's Orca worktrees folder (e.g. Get-PSDrive <letter>)")
        return EXIT_ERROR
    cost = args.size_gb if args.size_gb is not None else worktree_size_gb(args.repo_path)
    target = "(paired host)" if args.environment else worktree_dir(args.repo_path, args.worktree_dir)
    free = args.free_gb if args.free_gb is not None else shutil.disk_usage(existing_ancestor(target)).free / 1024 ** 3
    capacity = max(0, math.floor((free - reserve) / cost)) if cost > 0 else args.workers
    plan = [{"worker": 1, "placement": "existing checkout on the current branch"}]
    for index in range(2, args.workers + 1):
        fits = index - 1 <= capacity
        plan.append({"worker": index, "placement": "new worktree" if fits else "WAIT (no disk budget)"})
    waiting = sum(1 for row in plan if row["placement"].startswith("WAIT"))
    result = {"host": args.environment or "local", "worktree_dir": target, "free_gb": round(free, 1),
              "worktree_size_gb": round(cost, 2), "reserve_gb": reserve, "new_worktrees_fit": capacity,
              "plan": plan, "waiting": waiting}
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print(f"host={result['host']} dir={target} free={result['free_gb']} GB worktree size={result['worktree_size_gb']} GB "
              f"reserve={reserve} GB -> worktrees that fit: {capacity}")
        for row in plan:
            print(f"  worker {row['worker']}: {row['placement']}")
        if waiting:
            print(f"{waiting} worker(s) must wait: run cleanup for completed Tasks or free disk first.")
    return EXIT_OVER_BUDGET if waiting else EXIT_OK


def merged_into(repo_path, branch, target):
    """True when origin/<branch> is already contained in origin/<target>."""
    subprocess.run(["git", "-C", repo_path, "fetch", "--quiet", "origin"], capture_output=True)
    probe = subprocess.run(["git", "-C", repo_path, "merge-base", "--is-ancestor",
                            f"origin/{branch}", f"origin/{target}"], capture_output=True)
    return probe.returncode == 0


def cmd_cleanup(args):
    if not args.target:
        args.target = subprocess.run(["git", "-C", args.repo_path, "rev-parse", "--abbrev-ref", "HEAD"],
                                     capture_output=True, text=True).stdout.strip() or "HEAD"
    tasks = run_orca(["orchestration", "task-list", "--run", args.run])
    completed = {t["id"] for t in walk(tasks)
                 if t.get("status") == "completed" and str(t.get("id", "")).startswith("task_")}
    # task-list carries no dispatch or workspace; worker-list maps each Task's workers to their workspace.
    workers = run_orca(["orchestration", "worker-list", "--run", args.run])
    workspaces = {}
    for worker in walk(workers):
        if worker.get("taskId") in completed and worker.get("dispatchId"):
            workspaces.setdefault(worker["taskId"], set()).add(worker.get("workspace") or "")
    repos = run_orca(["repo", "list"], args.environment)
    roots = {norm(r["path"]) for r in walk(repos) if r.get("path") and r.get("kind") in ("git", None)}
    trees = run_orca(["worktree", "list"], args.environment)
    by_id = {t["id"]: t for t in walk(trees) if isinstance(t.get("id"), str) and "::" in t["id"] and t.get("path")}
    rows = []
    for task_id in sorted(completed):
        for workspace in sorted(workspaces.get(task_id, ())):
            rows.append(cleanup_row(args, task_id, workspace, by_id.get(workspace), roots))
    for task_id, path, state in rows:
        print(f"{task_id}\t{state}\t{path}")
    if not rows:
        print("no completed Tasks with worktrees")
    return EXIT_ERROR if any(state.startswith("FAILED") for _, _, state in rows) else EXIT_OK


def worktree_clean(path):
    """True when git reports nothing to keep: no changes, untracked files or dirty submodules."""
    probe = subprocess.run(["git", "-C", path, "status", "--porcelain", "--ignore-submodules=none"],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
    return probe.returncode == 0 and not probe.stdout.strip()


def cleanup_row(args, task_id, workspace, tree, roots):
    """Decide (and with --apply perform) the removal of one completed Task's worktree."""
    if not workspace:
        return (task_id, "-", "skip: remote worker, workspace not reported; remove it on that host by hand")
    if not tree:
        return (task_id, workspace, "skip: worktree already gone or not found")
    branch = str(tree.get("branch", "")).replace("refs/heads/", "")
    if norm(tree["path"]) in roots:
        return (task_id, tree["path"], "skip: main checkout")
    if not branch or branch == args.target:
        return (task_id, tree["path"], f"skip: on {branch or 'detached HEAD'}")
    if not merged_into(args.repo_path, branch, args.target):
        return (task_id, tree["path"], f"skip: origin/{branch} not merged into origin/{args.target}")
    if args.environment:
        return (task_id, tree["path"], "skip: remote worktree; check it is clean on that host, then remove it by hand")
    if not worktree_clean(tree["path"]):
        return (task_id, tree["path"], "skip: uncommitted, untracked or submodule changes")
    if not args.apply:
        return (task_id, tree["path"], "would remove (dry run; pass --apply)")
    # git refuses to remove a worktree that contains submodules without --force; worktree_clean() above is that check.
    removal = subprocess.run([orca_exe(), "worktree", "rm", "--worktree", f"id:{tree['id']}", "--force", "--json"],
                             capture_output=True, text=True, encoding="utf-8", errors="replace")
    state = "removed" if removal.returncode == 0 else f"FAILED: {(removal.stderr or removal.stdout).strip()[:200]}"
    return (task_id, tree["path"], state)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo-path", default=os.getcwd(), help="local checkout of the project (default: cwd)")
    sub = parser.add_subparsers(dest="command", required=True)
    plan = sub.add_parser("plan", help="decide placement for N workers on one host")
    plan.add_argument("--workers", type=int, required=True)
    plan.add_argument("--environment", help="paired Orca server name; omit for this machine")
    plan.add_argument("--free-gb", type=float,
                      help="free space of the drive holding the worktrees folder (required with --environment)")
    plan.add_argument("--worktree-dir", help="folder new worktrees go in (default: next to existing Orca worktrees)")
    plan.add_argument("--size-gb", type=float, help="worktree size override (default: measured from the repo)")
    plan.add_argument("--reserve-gb", type=float, help=f"space kept free on that drive (default {DEFAULT_RESERVE_GB})")
    plan.add_argument("--json", action="store_true")
    clean = sub.add_parser("cleanup", help="remove worktrees of completed, merged Tasks")
    clean.add_argument("--run", required=True)
    clean.add_argument("--environment", help="paired Orca server name; omit for this machine")
    clean.add_argument("--target", help="branch the work merges into (default: the current branch)")
    clean.add_argument("--apply", action="store_true", help="remove; without it only lists (dry run)")
    args = parser.parse_args(argv)
    try:
        return cmd_plan(args) if args.command == "plan" else cmd_cleanup(args)
    except RuntimeError as error:
        print(f"error: {error}")
        return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
