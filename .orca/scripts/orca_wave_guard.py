#!/usr/bin/env python3
"""Dependency & integration/<slug> guard for Orca wave execution.

Subcommands:
  check                Assert every depends_on task is completed/PASS and its commits
                       are git ancestors (git merge-base --is-ancestor) of --target.
  prepare-integration  For features with 2+ predecessors, deterministically create
                       integration/<slug> by merging all predecessor branches and
                       fail fast on merge conflicts before spawning any worker.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from orca_common import NO_WINDOW, find_repo_root, load_json  # noqa: E402

PASS_STATUSES = {"COMPLETE", "COMPLETED", "PASS", "PASSED", "APPROVED", "SUCCEEDED"}


def _git(repo_path: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", "-C", str(repo_path), *args],
        capture_output=True, text=True, encoding="utf-8", errors="replace", **NO_WINDOW,
    )


def _is_ancestor(repo_path: Path, ancestor_ref: str, target_ref: str) -> bool:
    proc = _git(repo_path, "merge-base", "--is-ancestor", ancestor_ref, target_ref)
    return proc.returncode == 0


def _task_passed_local(repo_path: Path, task_id: str) -> tuple[bool, str]:
    """Check .orca/tasks/<task_id>_status.json / _review.json / _report.json for completion/PASS."""
    tasks_dir = repo_path / ".orca" / "tasks"
    status_file = tasks_dir / f"{task_id}_status.json"
    review_file = tasks_dir / f"{task_id}_review.json"
    report_file = tasks_dir / f"{task_id}_report.json"

    if status_file.is_file():
        status_data = load_json(status_file)
        st = str(status_data.get("status") or "").strip().upper()
        rev_st = str(status_data.get("review_status") or "").strip().upper()
        if st not in PASS_STATUSES and not (st == "READY_FOR_FRONTIER" and rev_st in PASS_STATUSES):
            return False, f"status={st!r} (expected completed/PASS)"
    elif report_file.is_file():
        rep = load_json(report_file)
        st = str(rep.get("status") or "").strip().upper()
        if st not in PASS_STATUSES:
            return False, f"report status={st!r}"
    else:
        return False, f"missing status/report file for {task_id}"

    if review_file.is_file():
        rev = load_json(review_file)
        rst = str(rev.get("status") or "").strip().upper()
        if rst not in PASS_STATUSES:
            return False, f"review status={rst!r}"
    return True, "PASS"


def _load_external_statuses(tasks_json: Path | None, status_overrides: list[str]) -> dict[str, str]:
    statuses: dict[str, str] = {}
    if tasks_json and tasks_json.is_file():
        raw = json.loads(tasks_json.read_text(encoding="utf-8"))
        items = raw.get("tasks") if isinstance(raw, dict) else raw
        if isinstance(items, list):
            for item in items:
                if isinstance(item, dict) and item.get("id"):
                    statuses[str(item["id"])] = str(item.get("status") or "").strip().upper()
    for pair in status_overrides:
        if "=" not in pair:
            raise ValueError(f"Invalid --predecessor-status {pair!r}; expected <task_id>=<STATUS>")
        tid, st = pair.split("=", 1)
        statuses[tid.strip()] = st.strip().upper()
    return statuses


def check_dependencies(
    repo_path: Path,
    target_branch: str,
    dependencies: list[tuple[str, str]],
    *,
    external_statuses: dict[str, str] | None = None,
) -> tuple[bool, list[str]]:
    """Verify each (task_id, branch_or_ref) is completed/PASS and is a git ancestor of target_branch."""
    errors: list[str] = []
    ext = external_statuses or {}
    for dep_id, dep_ref in dependencies:
        if dep_id in ext:
            if ext[dep_id] not in PASS_STATUSES:
                errors.append(f"Predecessor {dep_id} is not completed/PASS (status={ext[dep_id]})")
        else:
            ok, reason = _task_passed_local(repo_path, dep_id)
            if not ok:
                errors.append(f"Predecessor {dep_id} not completed/PASS: {reason}")
        if not _is_ancestor(repo_path, dep_ref, target_branch):
            errors.append(f"Predecessor {dep_id} ({dep_ref}) is not a git ancestor of {target_branch}")
    return len(errors) == 0, errors


def prepare_integration(
    repo_path: Path,
    slug: str,
    base_branch: str,
    predecessors: list[str],
    *,
    push: bool = False,
) -> dict:
    """Deterministically create integration/<slug> by merging 2+ predecessor branches; fail fast on conflicts."""
    if len(predecessors) < 2:
        raise ValueError("prepare-integration requires at least 2 predecessor branches")
    integration_branch = slug if slug.startswith("integration/") else f"integration/{slug}"

    with tempfile.TemporaryDirectory(prefix="orca_int_") as tmpdir:
        wt_path = Path(tmpdir) / "wt"
        add = _git(repo_path, "worktree", "add", "--detach", str(wt_path), base_branch)
        if add.returncode != 0:
            raise RuntimeError(f"Failed to create temp worktree at {base_branch}: {(add.stderr or add.stdout).strip()}")
        try:
            for pred in predecessors:
                merge = _git(wt_path, "merge", "--no-ff", "--no-edit", pred)
                if merge.returncode != 0:
                    conflicts = _git(wt_path, "diff", "--name-only", "--diff-filter=U").stdout.strip().splitlines()
                    _git(wt_path, "merge", "--abort")
                    raise RuntimeError(
                        f"Merge conflict merging predecessor {pred!r} into {integration_branch} "
                        f"(conflicts={conflicts or ['unknown']}): {(merge.stderr or merge.stdout).strip()}"
                    )
            head_sha = _git(wt_path, "rev-parse", "HEAD").stdout.strip()
            branch_upd = _git(repo_path, "branch", "-f", integration_branch, head_sha)
            if branch_upd.returncode != 0:
                raise RuntimeError(f"Failed to update {integration_branch}: {(branch_upd.stderr or branch_upd.stdout).strip()}")
        finally:
            _git(repo_path, "worktree", "remove", "--force", str(wt_path))

    for pred in predecessors:
        if not _is_ancestor(repo_path, pred, integration_branch):
            raise RuntimeError(f"Post-merge invariant failed: {pred} is not an ancestor of {integration_branch}")

    if push:
        pushed = _git(repo_path, "push", "-u", "origin", integration_branch)
        if pushed.returncode != 0:
            raise RuntimeError(f"Failed to push {integration_branch}: {(pushed.stderr or pushed.stdout).strip()}")

    return {
        "integration_branch": integration_branch,
        "base": base_branch,
        "predecessors": predecessors,
        "head_sha": head_sha,
        "pushed": push,
    }


def _parse_dep_pairs(raw_deps: list[str]) -> list[tuple[str, str]]:
    pairs = []
    for item in raw_deps:
        if ":" not in item:
            raise ValueError(f"Invalid --dep {item!r}; expected <task_id>:<branch_or_sha>")
        tid, ref = item.split(":", 1)
        pairs.append((tid.strip(), ref.strip()))
    return pairs


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo-path", type=Path, default=None, help="Repository root (default: auto-detect)")
    sub = parser.add_subparsers(dest="command", required=True)

    p_check = sub.add_parser("check", help="Check predecessor status and git ancestry against target branch.")
    p_check.add_argument("--target", required=True, help="Target branch or ref (e.g. feat/m4 or integration/pre-m4)")
    p_check.add_argument("--dep", action="append", default=[],
                         help="Predecessor pair <task_id>:<branch_or_sha> (repeatable)")
    p_check.add_argument("--tasks-json", type=Path, help="Optional `orca orchestration task-list --json` file")
    p_check.add_argument("--predecessor-status", action="append", default=[],
                         help="Override predecessor status <task_id>=<STATUS> (repeatable)")
    p_check.add_argument("--json", action="store_true")

    p_prep = sub.add_parser("prepare-integration", help="Create integration/<slug> from 2+ predecessor branches.")
    p_prep.add_argument("--slug", required=True, help="Feature slug (creates integration/<slug>)")
    p_prep.add_argument("--base", required=True, help="Base branch/ref (e.g. main or origin/main)")
    p_prep.add_argument("--predecessor", action="append", required=True,
                        help="Predecessor branch/ref to merge (repeat 2+ times)")
    p_prep.add_argument("--dep", action="append", default=[],
                        help="Optional <task_id>:<branch_or_sha> to verify predecessor status first")
    p_prep.add_argument("--tasks-json", type=Path)
    p_prep.add_argument("--predecessor-status", action="append", default=[])
    p_prep.add_argument("--push", action="store_true", help="Push integration/<slug> to origin")
    p_prep.add_argument("--json", action="store_true")

    args = parser.parse_args(argv)
    repo_path = (args.repo_path or find_repo_root()).resolve()

    try:
        ext = _load_external_statuses(getattr(args, "tasks_json", None), getattr(args, "predecessor_status", []))
        if args.command == "check":
            deps = _parse_dep_pairs(args.dep)
            if not deps:
                raise ValueError("At least one --dep <task_id>:<branch_or_sha> is required")
            ok, errors = check_dependencies(repo_path, args.target, deps, external_statuses=ext)
            payload = {"ok": ok, "target": args.target, "errors": errors}
            if args.json:
                print(json.dumps(payload, indent=2))
            elif ok:
                print(f"Wave guard PASSED for {args.target} ({len(deps)} predecessor(s) verified).")
            else:
                for err in errors:
                    print(f"Wave guard FAILED: {err}", file=sys.stderr)
            return 0 if ok else 1

        if args.dep:
            deps = _parse_dep_pairs(args.dep)
            for dep_id, _ in deps:
                if dep_id in ext:
                    if ext[dep_id] not in PASS_STATUSES:
                        raise RuntimeError(f"Predecessor {dep_id} is not completed/PASS (status={ext[dep_id]})")
                else:
                    ok, reason = _task_passed_local(repo_path, dep_id)
                    if not ok:
                        raise RuntimeError(f"Predecessor {dep_id} not completed/PASS: {reason}")
        result = prepare_integration(repo_path, args.slug, args.base, args.predecessor, push=args.push)
        if args.json:
            print(json.dumps(result, indent=2))
        else:
            print(f"Created {result['integration_branch']} at {result['head_sha']} from {result['predecessors']}")
        return 0
    except (ValueError, RuntimeError) as exc:
        if getattr(args, "json", False):
            print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        else:
            print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
