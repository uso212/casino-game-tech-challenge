#!/usr/bin/env python3
"""File ownership & role hygiene check for Orca workers.

Inspects `git diff --name-only <base>..HEAD` plus working tree (staged, unstaged, untracked)
and fails if:
  1. Any changed file is outside `owns[]` (when `owns[]` is provided).
  2. A non-docs worker edited `*.md` files.
  3. Configured forbidden paths/patterns (e.g. `Temp/`, secrets) were touched.
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from orca_common import NO_WINDOW, find_repo_root, load_json  # noqa: E402
from orca_scheduler import _norm, owns_match  # noqa: E402

DEFAULT_FORBIDDEN_PATTERNS = (
    "Temp/**",
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "*.p12",
    "*secret*",
    "*credentials*",
)

DOCS_ROLES = {"docs", "documentation", "docs_worker", "doc"}


def _is_docs_role(role: str | None) -> bool:
    norm = (role or "").strip().lower()
    return norm in DOCS_ROLES or norm.startswith("docs_") or norm.startswith("doc_")


def _git_lines(repo_path: Path, *args: str) -> list[str]:
    proc = subprocess.run(
        ["git", "-C", str(repo_path), *args],
        capture_output=True, text=True, encoding="utf-8", errors="replace", **NO_WINDOW,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {(proc.stderr or proc.stdout).strip()}")
    return [_norm(line.strip()) for line in proc.stdout.splitlines() if line.strip()]


def collect_changed_files(repo_path: Path, base_ref: str | None = None) -> list[str]:
    """Return sorted unique repo-relative paths changed in <base>..HEAD and working tree."""
    changed: set[str] = set()
    if base_ref:
        changed.update(_git_lines(repo_path, "diff", "--name-only", f"{base_ref}..HEAD"))
    changed.update(_git_lines(repo_path, "diff", "--name-only"))
    changed.update(_git_lines(repo_path, "diff", "--name-only", "--cached"))
    changed.update(_git_lines(repo_path, "ls-files", "--others", "--exclude-standard"))
    return sorted(changed)


def _matches_forbidden(path: str, patterns: list[str]) -> bool:
    norm_path = _norm(path)
    basename = Path(norm_path).name
    for pat in patterns:
        pat_norm = _norm(pat)
        if owns_match(norm_path, [pat_norm]):
            return True
        if fnmatch.fnmatch(norm_path.lower(), pat_norm.lower()) or fnmatch.fnmatch(basename.lower(), pat_norm.lower()):
            return True
    return False


def check_scope(
    repo_path: Path,
    *,
    role: str,
    owns: list[str] | None = None,
    base_ref: str | None = None,
    forbidden_patterns: list[str] | None = None,
    changed_files: list[str] | None = None,
) -> dict:
    """Validate changed files against owns[], role markdown rule, and forbidden patterns."""
    config_path = repo_path / ".orca" / "config" / "orchestrator_config.json"
    config = load_json(config_path) if config_path.is_file() else {}
    configured_forbidden = (config.get("scope_check") or {}).get("forbidden_patterns")
    if forbidden_patterns is not None:
        patterns = list(forbidden_patterns)
    elif isinstance(configured_forbidden, list) and configured_forbidden:
        patterns = list(configured_forbidden)
    else:
        patterns = list(DEFAULT_FORBIDDEN_PATTERNS)

    files = list(changed_files) if changed_files is not None else collect_changed_files(repo_path, base_ref=base_ref)
    outside_owns: list[str] = []
    non_docs_markdown: list[str] = []
    forbidden_touched: list[str] = []

    is_docs = _is_docs_role(role)
    owns_list = list(owns or [])

    for path in files:
        if _matches_forbidden(path, patterns):
            forbidden_touched.append(path)
        if not is_docs and path.lower().endswith(".md"):
            non_docs_markdown.append(path)
        if owns_list and not owns_match(path, owns_list):
            outside_owns.append(path)

    ok = not (outside_owns or non_docs_markdown or forbidden_touched)
    return {
        "ok": ok,
        "role": role,
        "base": base_ref,
        "checked_files": files,
        "outside_owns": outside_owns,
        "non_docs_markdown": non_docs_markdown,
        "forbidden_paths": forbidden_touched,
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo-path", type=Path, default=None, help="Repository root (default: auto-detect)")
    parser.add_argument("--role", required=True, help="Worker role (e.g. implementer, tester, docs)")
    parser.add_argument("--base", help="Base git ref for <base>..HEAD diff (e.g. origin/main)")
    parser.add_argument("--owns", action="append", default=[], help="Owned path/glob (repeatable)")
    parser.add_argument("--owns-json", help="JSON array of owned paths/globs")
    parser.add_argument("--forbidden", action="append", default=None, help="Override forbidden path/glob (repeatable)")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    repo_path = (args.repo_path or find_repo_root()).resolve()
    owns = list(args.owns)
    if args.owns_json:
        owns.extend(json.loads(args.owns_json))

    try:
        result = check_scope(
            repo_path,
            role=args.role,
            owns=owns,
            base_ref=args.base,
            forbidden_patterns=args.forbidden,
        )
    except (RuntimeError, ValueError, json.JSONDecodeError) as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        else:
            print(f"error: {exc}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(result, indent=2))
    elif result["ok"]:
        print(f"Scope check PASSED ({len(result['checked_files'])} file(s) checked).")
    else:
        print(
            f"Scope check FAILED: outside_owns={result['outside_owns']} "
            f"non_docs_markdown={result['non_docs_markdown']} forbidden_paths={result['forbidden_paths']}",
            file=sys.stderr,
        )
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
