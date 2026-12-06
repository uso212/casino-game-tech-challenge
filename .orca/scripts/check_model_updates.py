#!/usr/bin/env python3
"""Check whether Antigravity, Codex, or Claude have model updates for orchestrator_config.json.

Exit codes in default (precheck) mode:
  0  New models detected or a configured model is missing/retired -> update check needed.
  1  No changes since the last recorded baseline -> skip scheduled automation.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

SCRIPT_PATH = Path(__file__).resolve()
REPO_ROOT = SCRIPT_PATH.parents[1 if SCRIPT_PATH.parent.name == "Tools~" else 2]
CONFIG_PATH = REPO_ROOT / ".orca" / "config" / "orchestrator_config.json"
STATE_PATH = REPO_ROOT / ".orca" / "state" / "model_check_state.json"
NO_WINDOW = {"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}

_AGY_LINE = re.compile(r"^([a-z0-9][a-z0-9._-]+)\t")


def _run_text(args: list[str], timeout: int = 20, *, stdout_only: bool = False) -> str:
    exe = shutil.which(args[0]) or args[0]
    try:
        proc = subprocess.run(
            [exe, *args[1:]],
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            **NO_WINDOW,
        )
        if proc.returncode != 0:
            return ""
        return (proc.stdout or "") if stdout_only else (proc.stdout or "") + "\n" + (proc.stderr or "")
    except (OSError, subprocess.SubprocessError):
        return ""


def fetch_agy_models() -> list[str]:
    """Return available Antigravity model IDs from `agy models`."""
    raw = _run_text(["agy", "models"])
    models = []
    for line in raw.splitlines():
        m = _AGY_LINE.match(line.strip())
        if m:
            models.append(m.group(1))
    return sorted(set(models))


def _codex_catalog(raw: str) -> list[dict]:
    try:
        models = json.loads(raw).get("models", [])
        return [model for model in models if isinstance(model, dict) and isinstance(model.get("slug"), str)]
    except (AttributeError, TypeError, ValueError):
        return []


def fetch_codex_catalog() -> list[dict]:
    """Read the installed Codex CLI's catalog without starting a model turn."""
    return _codex_catalog(_run_text(["codex", "debug", "models"], stdout_only=True))


def read_codex_cache() -> list[dict]:
    directory = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    try:
        return _codex_catalog((directory / "models_cache.json").read_text(encoding="utf-8"))
    except OSError:
        return []


def fetch_codex_models() -> list[str]:
    """Return Codex model slugs for the scheduled catalog check."""
    return sorted({model["slug"] for model in fetch_codex_catalog() or read_codex_cache()})


FALLBACK_FAMILIES = {
    "opus": {"claude": "opus", "codex": "sol", "agy": "neon"},
    "sonnet": {"claude": "sonnet", "codex": "terra", "agy": "hydrogen"},
    "haiku": {"claude": "haiku", "codex": "luna", "agy": "hydrogen-low"},
}
EFFORTS = ("low", "medium", "high", "xhigh", "max")
_CODEX_FAMILY = re.compile(r"gpt-(\d+(?:\.\d+)*)-(sol|terra|luna)")
_AGY_FAMILY = re.compile(r"gemini-(\d+(?:\.\d+)*)-(neon|hydrogen)(?:-(low|medium|high|xhigh|max))?")
_CLAUDE_FAMILY = re.compile(r"(?:claude-)?(opus|sonnet|haiku)(?:-\d+(?:[.-]\d+)*)?(?:\[1m\])?")


def model_family(provider: str | None, model: str, effort: str | None = None) -> str | None:
    """Recognize only stable model IDs and aliases in the equivalence table."""
    if provider == "claude":
        match = _CLAUDE_FAMILY.fullmatch(model)
        return match[1] if match else None
    if provider == "codex":
        match = _CODEX_FAMILY.fullmatch(model)
        return match[2] if match else None
    if provider == "agy":
        match = _AGY_FAMILY.fullmatch(model)
        if match:
            return "hydrogen-low" if match[2] == "hydrogen" and (match[3] or effort) == "low" else match[2]
    return None


def _read_fallback_cache(path: Path) -> list[dict]:
    try:
        return _codex_catalog(path.read_text(encoding="utf-8"))
    except OSError:
        return []


def _save_fallback_cache(path: Path, catalog: list[dict]) -> None:
    tmp = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as stream:
            tmp = Path(stream.name)
            json.dump({"models": catalog}, stream)
        tmp.replace(path)
    except OSError:
        # Cache writes must not prevent using a freshly discovered model.
        pass
    finally:
        if tmp is not None:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass


def resolve_fallback_model(provider: str, family: str, requested_effort: str | None,
                           *, state_dir: Path | None = None) -> tuple[str, str | None, str] | None:
    """Resolve a stable model, supported effort and catalog source for one provider family."""
    if family not in {row.get(provider) for row in FALLBACK_FAMILIES.values()}:
        raise ValueError(f"No fallback family {family!r} for {provider!r}")
    if provider == "claude":
        effort = requested_effort if requested_effort in EFFORTS else None
        return family, effort, "Claude alias"

    cache = (state_dir if state_dir is not None else STATE_PATH.parent) / f"fallback_models_{provider}.json"
    if provider == "codex":
        catalog = fetch_codex_catalog()
    else:
        catalog = [{"slug": model} for model in fetch_agy_models()]
    source = "codex debug models" if provider == "codex" else "agy models"
    if catalog:
        cached_keys = ("slug", "visibility", "default_reasoning_level", "supported_reasoning_levels")
        _save_fallback_cache(cache, [{key: model[key] for key in cached_keys if key in model} for model in catalog])
    else:
        catalog = _read_fallback_cache(cache)
        source = "last-known catalog cache"
        if not catalog and provider == "codex":
            catalog = read_codex_cache()
            source = "Codex catalog cache"

    pattern = _CODEX_FAMILY if provider == "codex" else _AGY_FAMILY
    candidates = []
    for model in catalog:
        slug = model["slug"]
        match = pattern.fullmatch(slug)
        if not match or model_family(provider, slug) != family or model.get("visibility", "list") != "list":
            continue
        candidates.append((tuple(map(int, match[1].split("."))), slug, model))
    if not candidates:
        return None
    latest = max(version for version, _, _ in candidates)
    choices = {slug: model for version, slug, model in candidates if version == latest}
    if provider == "codex":
        slug = max(choices)
        model = choices[slug]
        available = {level.get("effort") for level in (model.get("supported_reasoning_levels") or [])
                     if isinstance(level, dict)}
        effort = requested_effort if requested_effort in available else model.get("default_reasoning_level")
        return slug, effort, source

    variants = {_AGY_FAMILY.fullmatch(slug)[3]: slug for slug in choices}
    # A plain Hydrogen model with explicit low effort would move to the Haiku/Luna row.
    if family == "hydrogen" and requested_effort == "low":
        requested_effort = None
    if requested_effort in variants:
        effort = requested_effort
    elif None in variants:
        effort = requested_effort if requested_effort in EFFORTS else None
        return variants[None], effort, source
    else:
        effort = next(level for level in ("medium", "low", "high", "xhigh", "max") if level in variants)
    return variants[effort], effort, source


def fetch_claude_version() -> str:
    """Return installed Claude Code version string."""
    raw = _run_text(["claude", "--version"], timeout=10).strip()
    return raw.splitlines()[0].strip() if raw else ""


def configured_models(config: dict) -> dict[str, set[str]]:
    """Extract configured model IDs per CLI provider from orchestrator_config.json."""
    used: dict[str, set[str]] = {"agy": set(), "codex": set(), "claude": set()}
    entries = []
    for table in ("worker_routes", "review_routes"):
        entries.extend((config.get(table) or {}).values())
    if config.get("utility_route"):
        entries.append(config["utility_route"])

    for entry in entries:
        cmd = entry.get("command", "") if isinstance(entry, dict) else str(entry)
        parts = shlex.split(cmd, posix=(sys.platform != "win32"))
        if not parts:
            continue
        cli = Path(parts[0]).stem.lower()
        if cli not in used:
            continue
        for i, tok in enumerate(parts):
            if tok in ("--model", "-m") and i + 1 < len(parts):
                used[cli].add(parts[i + 1])
            elif tok.startswith("--model="):
                used[cli].add(tok.split("=", 1)[1])
    return used


def collect_snapshot() -> dict:
    return {
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "agy_models": fetch_agy_models(),
        "codex_models": fetch_codex_models(),
        "claude_version": fetch_claude_version(),
    }


def evaluate_updates(snapshot: dict) -> dict:
    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    used = configured_models(config)
    state = json.loads(STATE_PATH.read_text(encoding="utf-8")) if STATE_PATH.is_file() else {}

    live_agy = set(snapshot["agy_models"])
    live_codex = set(snapshot["codex_models"])
    prev_agy = set(state.get("agy_models", []))
    prev_codex = set(state.get("codex_models", []))

    new_agy = sorted(live_agy - prev_agy) if live_agy and prev_agy else []
    new_codex = sorted(live_codex - prev_codex) if live_codex and prev_codex else []
    missing_agy = sorted(used["agy"] - live_agy) if live_agy else []
    missing_codex = sorted(used["codex"] - live_codex) if live_codex else []

    prev_claude = state.get("claude_version", "")
    curr_claude = snapshot["claude_version"]
    claude_changed = bool(prev_claude and curr_claude and prev_claude != curr_claude)

    needs_update = bool(
        not state
        or new_agy
        or new_codex
        or missing_agy
        or missing_codex
        or claude_changed
    )
    return {
        "needs_update": needs_update,
        "state_missing": not bool(state),
        "new_agy_models": new_agy,
        "new_codex_models": new_codex,
        "missing_configured_agy": missing_agy,
        "missing_configured_codex": missing_codex,
        "claude_version_changed": claude_changed,
        "claude_version": curr_claude,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--record", action="store_true", help="Record current live model inventory as baseline.")
    parser.add_argument("--json", action="store_true", help="Print result as JSON.")
    parser.add_argument("--resolve", metavar="PROVIDER:FAMILY",
                        help="Resolve one fallback family using this machine's model catalog.")
    parser.add_argument("--effort", help="Effort to retain when the target family supports it.")
    args = parser.parse_args()

    if args.resolve:
        provider, separator, family = args.resolve.partition(":")
        if not separator or family not in {row.get(provider) for row in FALLBACK_FAMILIES.values()}:
            parser.error("--resolve needs a provider:family pair from the fallback table")
        resolved = resolve_fallback_model(provider, family, args.effort)
        if resolved is None:
            print(f"No available model for {provider}:{family}; escalate to the coordinator.", file=sys.stderr)
            return 2
        model, effort, source = resolved
        print(f"{provider}:{family} -> {model} (effort {effort or 'default'}; {source})")
        return 0

    snapshot = collect_snapshot()
    if args.record:
        STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
        STATE_PATH.write_text(json.dumps(snapshot, indent=2) + "\n", encoding="utf-8")
        if args.json:
            print(json.dumps({"recorded": True, **snapshot}, indent=2))
        else:
            print(f"Recorded baseline to {STATE_PATH}: {len(snapshot['agy_models'])} agy, {len(snapshot['codex_models'])} codex, claude={snapshot['claude_version']}")
        return 0

    report = evaluate_updates(snapshot)
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(f"needs_update={report['needs_update']} new_agy={report['new_agy_models']} new_codex={report['new_codex_models']} missing_agy={report['missing_configured_agy']} missing_codex={report['missing_configured_codex']} claude_changed={report['claude_version_changed']}")
    return 0 if report["needs_update"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
