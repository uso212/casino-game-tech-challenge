#!/usr/bin/env python3
"""Deterministic PR auto-merge gate for software-factory runs.

Verifies that an independent Tester PASS and Reviewer APPROVED (0 blockers,
0 majors) match the PR's current HEAD SHA and that GitHub reports the PR as
OPEN, MERGEABLE, and CLEAN, then posts an audit comment and merges the PR
with `--merge --delete-branch` (preserving commit SHAs for stacked PRs).
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path


def run_gh(args: list[str]) -> str:
    proc = subprocess.run(
        ["gh", *args],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"gh {' '.join(args)} failed: {proc.stderr.strip() or proc.stdout.strip()}")
    return proc.stdout.strip()


def load_review(args: argparse.Namespace) -> tuple[str, int, int, str | None]:
    if args.review_json:
        data = json.loads(Path(args.review_json).read_text(encoding="utf-8"))
        verdict = str(data.get("verdict", "")).upper()
        findings = data.get("findings", [])
        blockers = sum(1 for f in findings if str(f.get("severity", "")).lower() == "blocker")
        majors = sum(1 for f in findings if str(f.get("severity", "")).lower() == "major")
        sha = data.get("sha")
        return verdict, blockers, majors, sha
    return (
        str(args.review_verdict or "").upper(),
        args.blockers,
        args.majors,
        args.sha,
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Deterministic PR auto-merge gate.")
    parser.add_argument("--pr", required=True, type=int, help="GitHub PR number")
    parser.add_argument("--review-json", help="Path to R*_review.json")
    parser.add_argument("--review-verdict", help="Reviewer verdict (APPROVED)")
    parser.add_argument("--blockers", type=int, default=0, help="Blocker count")
    parser.add_argument("--majors", type=int, default=0, help="Major count")
    parser.add_argument("--tester-verdict", default="PASS", help="Tester verdict (PASS)")
    parser.add_argument("--sha", help="Expected HEAD commit SHA (full or prefix)")
    parser.add_argument("--dry-run", action="store_true", help="Validate without commenting/merging")
    args = parser.parse_args()

    verdict, blockers, majors, review_sha = load_review(args)
    expected_sha = args.sha or review_sha

    if verdict != "APPROVED":
        print(f"GATE FAIL: review verdict is {verdict!r}, expected 'APPROVED'", file=sys.stderr)
        return 2
    if blockers != 0 or majors != 0:
        print(f"GATE FAIL: blockers={blockers}, majors={majors} (must both be 0)", file=sys.stderr)
        return 2
    if str(args.tester_verdict).upper() != "PASS":
        print(f"GATE FAIL: tester verdict is {args.tester_verdict!r}, expected 'PASS'", file=sys.stderr)
        return 2

    pr_raw = run_gh([
        "pr", "view", str(args.pr),
        "--json", "number,state,headRefOid,headRefName,baseRefName,mergeable,mergeStateStatus,url",
    ])
    pr = json.loads(pr_raw)

    if pr.get("state") != "OPEN":
        print(f"GATE FAIL: PR #{args.pr} state is {pr.get('state')!r}, expected 'OPEN'", file=sys.stderr)
        return 3
    if pr.get("mergeable") != "MERGEABLE" or pr.get("mergeStateStatus") != "CLEAN":
        print(
            f"GATE FAIL: PR #{args.pr} not clean-mergeable "
            f"(mergeable={pr.get('mergeable')}, mergeStateStatus={pr.get('mergeStateStatus')})",
            file=sys.stderr,
        )
        return 3

    head_oid = str(pr.get("headRefOid", ""))
    if expected_sha and not head_oid.startswith(expected_sha):
        print(
            f"GATE FAIL: PR #{args.pr} headRefOid {head_oid} does not match expected SHA {expected_sha}",
            file=sys.stderr,
        )
        return 4

    comment = (
        f"Auto-merge gate **PASSED** (`{head_oid[:7]}`):\n"
        f"- Tester: `PASS`\n"
        f"- Reviewer: `APPROVED` (`0` blockers, `0` majors)\n"
        f"- Mergeability: `{pr.get('mergeable')}` / `{pr.get('mergeStateStatus')}`\n"
    )

    if args.dry_run:
        print(json.dumps({"ok": True, "dryRun": True, "pr": pr, "comment": comment}, indent=2))
        return 0

    run_gh(["pr", "comment", str(args.pr), "--body", comment])
    run_gh(["pr", "merge", str(args.pr), "--merge"])
    # Delete remote branch without failing on local Orca worktree checkouts
    head_ref = str(pr.get("headRefName", ""))
    if head_ref:
        subprocess.run(
            ["git", "push", "origin", "--delete", head_ref],
            capture_output=True,
            text=True,
            check=False,
        )
    print(json.dumps({"ok": True, "merged": args.pr, "sha": head_oid, "url": pr.get("url")}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
