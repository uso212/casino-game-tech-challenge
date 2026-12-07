#!/usr/bin/env python3
"""Final Report schema & evidence verifier.

Verifies `Docs/Reports/<Task_Name>_Final_Report.md`:
  1. Contains all required sections (non-empty).
  2. Every referenced evidence / test-report / screenshot file path actually exists on disk.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
from orca_common import find_repo_root, load_json  # noqa: E402

DEFAULT_REQUIRED_SECTIONS = (
    "Summary",
    "Requirements Checklist",
    "Tasks",
    "Changes by Area",
    "Flags and Switches",
    "How to Review and Test",
    "Gaps Found and Fixes",
    "What Went Wrong",
    "Risks and Open Items",
    "Finish Clean",
    "Left from Older Sessions",
    "Evidence",
)

EVIDENCE_EXTENSIONS = {
    ".md", ".json", ".png", ".jpg", ".jpeg", ".webp", ".gif",
    ".log", ".txt", ".html", ".xml", ".csv", ".zip", ".mp4", ".webm",
}

_HEADING_RE = re.compile(r"^(#{1,6})\s+(?:\d+\.\s*)?(.+?)\s*$")
_MD_LINK_RE = re.compile(r"\[[^\]]+\]\(([^)]+)\)")
_BACKTICK_RE = re.compile(r"`([^`\n]+)`")


def _norm_heading(text: str) -> str:
    cleaned = re.sub(r"^\d+\.\s*", "", text.strip())
    cleaned = re.sub(r"\s*\([^)]*\)\s*$", "", cleaned)
    return re.sub(r"[^a-z0-9]+", " ", cleaned.lower()).strip()


def parse_sections(markdown: str) -> dict[str, str]:
    """Parse level-2 markdown headings (`## ...`) into {normalized_heading: body_text}."""
    sections: dict[str, list[str]] = {}
    current_key: str | None = None
    for line in markdown.splitlines():
        m = _HEADING_RE.match(line)
        if m and len(m.group(1)) == 2:
            current_key = _norm_heading(m.group(2))
            sections.setdefault(current_key, [])
        elif current_key is not None:
            sections[current_key].append(line)
    return {k: "\n".join(v).strip() for k, v in sections.items()}


def _resolve_evidence_path(raw: str, repo_root: Path, report_dir: Path) -> Path | None:
    token = raw.strip().split()[0].strip("<>\"'")
    if not token or token.startswith(("http://", "https://", "mailto:", "#")):
        return None
    if "*" in token or "?" in token or "<" in token or ">" in token:
        return None
    if token.startswith("file:///"):
        parsed = urlparse(token)
        path_str = unquote(parsed.path)
        if len(path_str) >= 3 and path_str[0] == "/" and path_str[2] == ":":
            path_str = path_str[1:]
        return Path(path_str)
    suffix = Path(token).suffix.lower()
    if suffix not in EVIDENCE_EXTENSIONS:
        return None
    if Path(token).is_absolute():
        return Path(token)
    repo_cand = repo_root / token
    if repo_cand.exists():
        return repo_cand
    rel_cand = report_dir / token
    if rel_cand.exists():
        return rel_cand
    return repo_cand


def extract_evidence_paths(markdown: str, repo_root: Path, report_dir: Path, *, evidence_only: bool = True) -> list[tuple[str, Path]]:
    """Extract referenced evidence/test-report/screenshot file paths from the report."""
    text = markdown
    if evidence_only:
        sections = parse_sections(markdown)
        if "evidence" in sections:
            text = sections["evidence"]
    found: list[tuple[str, Path]] = []
    seen: set[str] = set()
    for pattern in (_MD_LINK_RE, _BACKTICK_RE):
        for match in pattern.finditer(text):
            raw = match.group(1).strip()
            if raw in seen:
                continue
            resolved = _resolve_evidence_path(raw, repo_root, report_dir)
            if resolved is not None:
                seen.add(raw)
                found.append((raw, resolved))
    return found


def verify_report(
    report_path: Path,
    repo_root: Path,
    *,
    required_sections: list[str] | tuple[str, ...] | None = None,
) -> dict:
    """Verify report contains all required non-empty sections and all evidence paths exist on disk."""
    if not report_path.is_file():
        raise RuntimeError(f"Final report not found: {report_path}")
    markdown = report_path.read_text(encoding="utf-8", errors="replace")
    sections = parse_sections(markdown)

    if required_sections is None:
        cfg_path = repo_root / ".orca" / "config" / "orchestrator_config.json"
        cfg = load_json(cfg_path) if cfg_path.is_file() else {}
        req = (cfg.get("report_verify") or {}).get("required_sections") or DEFAULT_REQUIRED_SECTIONS
    else:
        req = required_sections

    missing_sections: list[str] = []
    empty_sections: list[str] = []
    for name in req:
        key = _norm_heading(name)
        matched_key = next((k for k in sections if k == key or k.startswith(key)), None)
        if matched_key is None:
            missing_sections.append(name)
        elif not sections[matched_key]:
            empty_sections.append(name)

    evidence_refs = extract_evidence_paths(markdown, repo_root, report_path.parent, evidence_only=True)
    missing_evidence = [raw for raw, resolved in evidence_refs if not resolved.exists()]

    ok = not (missing_sections or empty_sections or missing_evidence)
    return {
        "ok": ok,
        "report": str(report_path),
        "missing_sections": missing_sections,
        "empty_sections": empty_sections,
        "evidence_checked": len(evidence_refs),
        "missing_evidence": missing_evidence,
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("report", type=Path, help="Path to Docs/Reports/<Task_Name>_Final_Report.md")
    parser.add_argument("--repo-path", type=Path, default=None)
    parser.add_argument("--section", action="append", default=None, help="Override required section (repeatable)")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    repo_path = (args.repo_path or find_repo_root()).resolve()
    report_path = args.report if args.report.is_absolute() else (repo_path / args.report)
    try:
        result = verify_report(report_path, repo_path, required_sections=args.section)
        if args.json:
            print(json.dumps(result, indent=2))
        elif result["ok"]:
            print(f"Report verify PASSED: {report_path} ({result['evidence_checked']} evidence path(s) verified)")
        else:
            print(
                f"Report verify FAILED: missing_sections={result['missing_sections']} "
                f"empty_sections={result['empty_sections']} missing_evidence={result['missing_evidence']}",
                file=sys.stderr,
            )
        return 0 if result["ok"] else 1
    except (RuntimeError, ValueError, OSError) as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        else:
            print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
