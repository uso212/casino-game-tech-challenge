#!/usr/bin/env python3
"""Idempotent Pre-PR gate & creator for feature branches.

Checks:
  1. `gh pr list --head <branch> --json number,url` — returns existing PR instead of creating a duplicate.
  2. `<branch>` is rebased/merged with `origin/<base>` (no behind/conflict state).
  3. `orca_scope_check.py` passes for the worker's role and owns[].
  4. Test report JSON exists for the current HEAD SHA with status PASS/PASSED.
  5. Runs `gh pr create --reviewer <handle>`, deterministically falling back to `--assignee <handle>`
     if `gh` is authenticated as the same user.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from orca_common import NO_WINDOW, find_repo_root, load_json  # noqa: E402
from orca_scope_check import check_scope  # noqa: E402

PASS_STATUSES = {"PASS", "PASSED"}


def _run(cmd: list[str], cwd: Path | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        capture_output=True, text=True, encoding="utf-8", errors="replace", **NO_WINDOW,
    )


def find_existing_pr(repo_path: Path, head_branch: str, *, runner=None) -> dict | None:
    run = runner or (lambda cmd: _run(cmd, cwd=repo_path))
    proc = run(["gh", "pr", "list", "--head", head_branch, "--json", "number,url,state,baseRefName"])
    if proc.returncode != 0:
        raise RuntimeError(f"gh pr list failed: {(proc.stderr or proc.stdout).strip()}")
    items = json.loads(proc.stdout or "[]")
    return items[0] if items else None


def verify_rebased_on_base(repo_path: Path, head_branch: str, base_branch: str) -> str:
    """Verify head_branch has no conflict state and contains origin/<base_branch> (or <base_branch>)."""
    status = _run(["git", "status", "--porcelain"], cwd=repo_path)
    if status.returncode != 0:
        raise RuntimeError(f"git status failed: {(status.stderr or status.stdout).strip()}")
    if status.stdout.strip():
        raise RuntimeError(f"Working tree is dirty before PR creation:\n{status.stdout.strip()}")

    conflicts = _run(["git", "diff", "--name-only", "--diff-filter=U"], cwd=repo_path)
    if conflicts.stdout.strip():
        raise RuntimeError(f"Unresolved merge conflicts: {conflicts.stdout.strip()}")

    base_ref = f"origin/{base_branch}"
    probe_ref = _run(["git", "rev-parse", "--verify", base_ref], cwd=repo_path)
    if probe_ref.returncode != 0:
        base_ref = base_branch
    ancestor = _run(["git", "merge-base", "--is-ancestor", base_ref, head_branch], cwd=repo_path)
    if ancestor.returncode != 0:
        raise RuntimeError(f"Branch {head_branch!r} is behind {base_ref!r}; rebase or merge before creating PR.")

    head_sha = _run(["git", "rev-parse", head_branch], cwd=repo_path)
    if head_sha.returncode != 0 or not head_sha.stdout.strip():
        raise RuntimeError(f"Could not resolve HEAD SHA for {head_branch!r}")
    return head_sha.stdout.strip()


def verify_test_report(repo_path: Path, head_sha: str, report_path: Path | None = None) -> dict:
    """Assert a test report JSON exists for the current HEAD SHA with status PASS/PASSED."""
    candidates: list[Path] = []
    if report_path is not None:
        if not report_path.is_file():
            raise RuntimeError(f"Test report not found: {report_path}")
        candidates = [report_path]
    else:
        tasks_dir = repo_path / ".orca" / "tasks"
        if tasks_dir.is_dir():
            candidates = sorted(tasks_dir.glob("*_report.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        if not candidates:
            raise RuntimeError("No *_report.json found in .orca/tasks/ and --report was not provided.")

    for cand in candidates:
        data = load_json(cand)
        sha = str(data.get("sha") or data.get("head_sha") or "").strip()
        status = str(data.get("status") or "").strip().upper()
        if sha and (head_sha.startswith(sha) or sha.startswith(head_sha)):
            if status in PASS_STATUSES:
                return {"path": str(cand), "sha": sha, "status": status}
            raise RuntimeError(f"Test report {cand} for HEAD {head_sha[:12]} has status {status!r} (expected PASS/PASSED).")
    raise RuntimeError(f"No test report JSON matching HEAD SHA {head_sha[:12]} with status PASS/PASSED.")


def _gh_login(repo_path: Path, *, runner=None) -> str | None:
    run = runner or (lambda cmd: _run(cmd, cwd=repo_path))
    proc = run(["gh", "api", "user", "--jq", ".login"])
    if proc.returncode == 0 and proc.stdout.strip():
        return proc.stdout.strip()
    return None


def create_pr_with_reviewer_fallback(
    repo_path: Path,
    *,
    head_branch: str,
    base_branch: str,
    title: str,
    body: str,
    reviewer: str,
    runner=None,
) -> dict:
    """Create PR with --reviewer <handle>, falling back to --assignee <handle> when authenticated as same user."""
    run = runner or (lambda cmd: _run(cmd, cwd=repo_path))
    base_cmd = ["gh", "pr", "create", "--head", head_branch, "--base", base_branch, "--title", title, "--body", body]
    login = _gh_login(repo_path, runner=run)
    if login and login.lower() == reviewer.lstrip("@").lower():
        proc = run([*base_cmd, "--assignee", reviewer])
        if proc.returncode != 0:
            raise RuntimeError(f"gh pr create --assignee failed: {(proc.stderr or proc.stdout).strip()}")
        return {"url": proc.stdout.strip(), "used_assignee_fallback": True}

    proc = run([*base_cmd, "--reviewer", reviewer])
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout).strip()
        if "author" in err.lower() or "review cannot be requested" in err.lower():
            retry = run([*base_cmd, "--assignee", reviewer])
            if retry.returncode != 0:
                raise RuntimeError(f"gh pr create --assignee fallback failed: {(retry.stderr or retry.stdout).strip()}")
            return {"url": retry.stdout.strip(), "used_assignee_fallback": True}
        raise RuntimeError(f"gh pr create failed: {err}")
    return {"url": proc.stdout.strip(), "used_assignee_fallback": False}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo-path", type=Path, default=None)
    parser.add_argument("--branch", help="Feature branch (e.g. feat/m1). Defaults to current git branch.")
    parser.add_argument("--slug", help="Feature slug (expands to feat/<slug>).")
    parser.add_argument("--base", required=True, help="Base branch name (without origin/ prefix).")
    parser.add_argument("--title", required=True)
    body_grp = parser.add_mutually_exclusive_group(required=True)
    body_grp.add_argument("--body")
    body_grp.add_argument("--body-file", type=Path)
    parser.add_argument("--reviewer", required=True, help="GitHub handle for --reviewer (falls back to --assignee if self).")
    parser.add_argument("--report", type=Path, help="Path to test report JSON.")
    parser.add_argument("--role", default="implementer")
    parser.add_argument("--owns", action="append", default=[])
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    repo_path = (args.repo_path or find_repo_root()).resolve()
    try:
        head_branch = args.branch or (f"feat/{args.slug}" if args.slug else None)
        if not head_branch:
            cur = _run(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=repo_path)
            head_branch = cur.stdout.strip()
        if not head_branch or head_branch == "HEAD":
            raise RuntimeError("Could not determine feature branch name")

        existing = find_existing_pr(repo_path, head_branch)
        if existing:
            payload = {"ok": True, "existing": True, "pr": existing}
            print(json.dumps(payload, indent=2) if args.json else f"Existing PR found: #{existing['number']} {existing['url']}")
            return 0

        head_sha = verify_rebased_on_base(repo_path, head_branch, args.base)
        scope = check_scope(repo_path, role=args.role, owns=args.owns, base_ref=args.base)
        if not scope["ok"]:
            raise RuntimeError(f"Scope check failed: {scope}")
        report_info = verify_test_report(repo_path, head_sha, report_path=args.report)

        if args.dry_run:
            payload = {"ok": True, "dry_run": True, "head": head_branch, "head_sha": head_sha, "report": report_info}
            print(json.dumps(payload, indent=2) if args.json else f"Pre-PR gate PASSED (dry-run) for {head_branch} @ {head_sha[:12]}")
            return 0

        body = args.body_file.read_text(encoding="utf-8") if args.body_file else args.body
        created = create_pr_with_reviewer_fallback(
            repo_path, head_branch=head_branch, base_branch=args.base,
            title=args.title, body=body, reviewer=args.reviewer,
        )
        payload = {"ok": True, "existing": False, "head": head_branch, "head_sha": head_sha, "report": report_info, **created}
        print(json.dumps(payload, indent=2) if args.json else f"Created PR: {created['url']}")
        return 0
    except (RuntimeError, ValueError, OSError) as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        else:
            print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
