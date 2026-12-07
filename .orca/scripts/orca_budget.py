#!/usr/bin/env python3
"""Manage usage_budget readings in .orca/config/orchestrator_config.json."""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from orca_common import SUPPORTED_PROVIDERS, find_repo_root, usage_budget_config, write_json  # noqa: E402


def _load_config(config_path: Path) -> dict:
    return json.loads(config_path.read_text(encoding="utf-8")) if config_path.is_file() else {}


def _clean_percent(value: float) -> int | float:
    rounded = round(value, 2)
    return int(rounded) if rounded == int(rounded) else rounded


def _parse_iso_timestamp(raw: str) -> datetime | None:
    text = raw.strip()
    if not text:
        return None
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    if dt.year <= 1970:
        return None
    return dt


def parse_agy_usage(output: str, *, today: date | None = None, now: datetime | None = None) -> dict:
    """Parse tab-separated `agy -p \"/usage\"` output into used-percent budget fields."""
    _ = today, now
    gemini: dict[str, object] = {}
    extra: dict[str, object] = {}
    for line in output.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = [part.strip() for part in line.split("\t") if part.strip()]
        if len(parts) < 4:
            continue
        group, window, pct_raw, reset_raw = parts[0], parts[1], parts[2], parts[3]
        if not pct_raw.endswith("%"):
            continue
        try:
            remaining = float(pct_raw[:-1].strip())
        except ValueError:
            continue
        used = _clean_percent(max(0.0, min(100.0, 100.0 - remaining)))
        reset_dt = _parse_iso_timestamp(reset_raw)

        group_key = group.lower()
        window_key = window.lower()
        target = gemini if group_key == "gemini models" else (extra if "claude" in group_key or "gpt" in group_key else None)
        if target is None:
            continue
        if "weekly" in window_key:
            target["weekly_used_percent"] = used
            if reset_dt is not None:
                target["weekly_resets_on"] = reset_dt.astimezone().date().isoformat()
        elif "five hour" in window_key or "5h" in window_key:
            target["five_hour_used_percent"] = used
            if reset_dt is not None:
                target["five_hour_resets_at"] = reset_dt.isoformat()

    if "weekly_used_percent" not in gemini:
        raise ValueError('Could not parse "Gemini Models" weekly usage from `agy -p "/usage"` output')
    if extra:
        gemini["extra"] = extra
    return gemini


def fetch_agy_usage(*, runner=None, timeout: int = 30) -> str:
    """Invoke `agy -p \"/usage\"` and return stdout."""
    exe = shutil.which("agy") or "agy"
    cmd = [exe, "-p", "/usage"]
    if runner is not None:
        return runner(cmd)
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError(f'`agy -p "/usage"` failed (exit {proc.returncode}): {detail}')
    return proc.stdout


def cmd_show(config: dict, *, today: date | None = None, now: datetime | None = None) -> int:
    today = today or date.today()
    raw = config.get("usage_budget") or {}
    parsed = usage_budget_config(config, today=today, now=now)
    print("Saved provider snapshots (percent used). Refresh `agy` via `refresh` (`agy -p \"/usage\"`), and refresh `codex`/`claude` before routing after a reset.")
    for provider in sorted(SUPPORTED_PROVIDERS):
        entry = raw.get(provider)
        active = parsed.get(provider)
        if not entry:
            print(f"{provider}: not configured")
            continue
        status = "STORED" if active is not None else "STALE/EXPIRED"
        if active is not None and entry["weekly_resets_on"] == today.isoformat():
            status = "RESET DUE TODAY; CONFIRM WITH PROVIDER"
        fh = (active if active is not None else entry).get("five_hour_used_percent")
        fh_str = f", 5h={fh}%" if fh is not None else ""
        print(f"{provider}: weekly={entry['weekly_used_percent']}%{fh_str}, resets={entry['weekly_resets_on']}, "
              f"short_only={entry['short_tasks_only']}, updated={entry['updated_on']} [{status}]")
    return 0


def cmd_set(config_path: Path, provider: str, weekly: float, five_hour: float | None,
            resets_on: str | None, short_only: bool | None, reset_available: bool | None,
            five_hour_resets_at: str | None = None, *, today: date | None = None, now: datetime | None = None) -> int:
    today = today or date.today()
    now = now or datetime.now(timezone.utc)
    config = _load_config(config_path)
    budget = config.setdefault("usage_budget", {})
    prev = dict(budget.get(provider) or {})
    entry = {
        "weekly_used_percent": weekly,
        "weekly_resets_on": resets_on or prev.get("weekly_resets_on") or (today + timedelta(days=7)).isoformat(),
        "reset_available": prev.get("reset_available", False) if reset_available is None else reset_available,
        "short_tasks_only": (weekly >= 90) if short_only is None else short_only,
        "updated_on": today.isoformat(),
    }
    if five_hour is not None:
        entry["five_hour_used_percent"] = five_hour
        if five_hour_resets_at is not None:
            entry["five_hour_resets_at"] = five_hour_resets_at
        elif five_hour > 0:
            prev_reset = prev.get("five_hour_resets_at")
            entry["five_hour_resets_at"] = prev_reset or (now + timedelta(hours=5)).isoformat()
    elif "five_hour_used_percent" in prev:
        entry["five_hour_used_percent"] = prev["five_hour_used_percent"]
        if "five_hour_resets_at" in prev:
            entry["five_hour_resets_at"] = prev["five_hour_resets_at"]
    budget[provider] = entry
    usage_budget_config(config, today=today, now=now)
    write_json(config_path, config)
    print(f"Updated {provider}: {json.dumps(entry)}")
    return 0


def cmd_refresh(config_path: Path, *, runner=None, today: date | None = None, now: datetime | None = None) -> int:
    """Refresh Antigravity (`agy`) usage from `agy -p \"/usage\"`."""
    output = fetch_agy_usage(runner=runner)
    parsed = parse_agy_usage(output, today=today, now=now)
    rc = cmd_set(
        config_path,
        "agy",
        parsed["weekly_used_percent"],
        parsed.get("five_hour_used_percent"),
        parsed.get("weekly_resets_on"),
        None,
        None,
        parsed.get("five_hour_resets_at"),
        today=today,
        now=now,
    )
    extra = parsed.get("extra")
    if isinstance(extra, dict) and "weekly_used_percent" in extra:
        fh = extra.get("five_hour_used_percent")
        fh_str = f", 5h={fh}%" if fh is not None else ""
        print(f"Antigravity Claude/GPT pool: weekly={extra['weekly_used_percent']}%{fh_str}")
    return rc


def cmd_use_reset(config_path: Path, provider: str, *, today: date | None = None, now: datetime | None = None) -> int:
    """Apply a manual bonus reset: Codex shifts weekly_resets_on +7 days; Claude keeps it."""
    if provider == "agy":
        raise ValueError("Antigravity does not support manual weekly resets")
    today = today or date.today()
    now = now or datetime.now(timezone.utc)
    config = _load_config(config_path)
    budget = config.setdefault("usage_budget", {})
    prev = dict(budget.get(provider) or {})
    resets_on = (today + timedelta(days=7)).isoformat() if provider == "codex" else (
        prev.get("weekly_resets_on") or (today + timedelta(days=7)).isoformat()
    )
    entry = {
        "weekly_used_percent": 0,
        "five_hour_used_percent": 0,
        "weekly_resets_on": resets_on,
        "reset_available": False,
        "short_tasks_only": False,
        "updated_on": today.isoformat(),
    }
    budget[provider] = entry
    usage_budget_config(config, today=today, now=now)
    write_json(config_path, config)
    print(f"Applied {provider} reset: {json.dumps(entry)}")
    return 0


def cmd_auto_reset(config_path: Path, *, today: date | None = None) -> int:
    today = today or date.today()
    config = _load_config(config_path)
    budget = config.get("usage_budget") or {}
    changed = []
    for provider, entry in budget.items():
        try:
            reset = date.fromisoformat(entry["weekly_resets_on"])
        except (KeyError, TypeError, ValueError):
            continue
        if today > reset:
            while reset < today:
                reset += timedelta(days=7)
            entry["weekly_used_percent"] = 0
            if "five_hour_used_percent" in entry:
                entry["five_hour_used_percent"] = 0
            entry.pop("five_hour_resets_at", None)
            entry["short_tasks_only"] = False
            entry["weekly_resets_on"] = reset.isoformat()
            entry["updated_on"] = today.isoformat()
            changed.append(provider)
    if changed:
        usage_budget_config(config, today=today)
        write_json(config_path, config)
        print(f"Auto-reset expired weekly budgets for: {', '.join(changed)}")
    else:
        print("No expired weekly budgets to reset.")
    return 0


def check_budget_freshness(config: dict, *, today: date | None = None, now: datetime | None = None,
                           providers: list[str] | None = None) -> tuple[bool, dict]:
    """Return (ok, details) verifying that usage_budget has at least one fresh active provider and no stale entries."""
    today = today or date.today()
    raw = config.get("usage_budget") or {}
    parsed = usage_budget_config(config, today=today, now=now)
    target_providers = sorted(set(providers) & SUPPORTED_PROVIDERS) if providers else sorted(SUPPORTED_PROVIDERS)
    active = []
    stale = []
    missing = []
    for prov in target_providers:
        if prov not in raw:
            missing.append(prov)
        elif parsed.get(prov) is None:
            stale.append(prov)
        else:
            active.append(prov)
    ok = bool(active) and not stale
    return ok, {"ok": ok, "active": active, "stale": stale, "missing": missing, "checked_on": today.isoformat()}


def cmd_check(config: dict, *, providers: list[str] | None = None, as_json: bool = False,
              today: date | None = None, now: datetime | None = None) -> int:
    ok, details = check_budget_freshness(config, today=today, now=now, providers=providers)
    if as_json:
        print(json.dumps(details, indent=2))
    elif ok:
        print(f"Budget fresh: active={details['active']}")
    else:
        print(f"Budget freshness check failed: active={details['active']} stale={details['stale']} missing={details['missing']}",
              file=sys.stderr)
    return 0 if ok else 1


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, help="Path to orchestrator_config.json")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_show = sub.add_parser("show", help="Show current usage_budget status and staleness.")
    p_show.add_argument("--refresh", action="store_true", help="Refresh `agy` from `agy -p \"/usage\"` before showing.")

    sub.add_parser("refresh", help="Refresh `agy` usage_budget from `agy -p \"/usage\"`.")

    p_set = sub.add_parser("set", help="Update a provider's usage_budget reading.")
    p_set.add_argument("--provider", required=True, choices=sorted(SUPPORTED_PROVIDERS))
    p_set.add_argument("--weekly", required=True, type=float)
    p_set.add_argument("--five-hour", type=float)
    p_set.add_argument("--five-hour-resets-at", help="Provider-reported ISO 8601 reset timestamp with UTC offset.")
    p_set.add_argument("--resets-on")
    p_set.add_argument("--short-only", choices=("true", "false"))
    p_set.add_argument("--reset-available", choices=("true", "false"))

    sub.add_parser("auto-reset", help="Reset providers whose weekly_resets_on date has passed.")

    p_reset = sub.add_parser("use-reset", help="Record a manual bonus reset (Codex shifts +7d; Claude keeps reset day).")
    p_reset.add_argument("--provider", required=True, choices=("codex", "claude"))

    p_check = sub.add_parser("check", help="Verify usage_budget is fresh (non-stale, non-expired) before a wave.")
    p_check.add_argument("--provider", action="append", choices=sorted(SUPPORTED_PROVIDERS))
    p_check.add_argument("--json", action="store_true")

    args = parser.parse_args(argv)
    config_path = args.config or (find_repo_root() / ".orca" / "config" / "orchestrator_config.json")
    if args.cmd == "show":
        if args.refresh:
            try:
                cmd_refresh(config_path)
            except Exception as exc:  # noqa: BLE001 - best-effort live refresh on show
                print(f"[usage budget] agy refresh skipped: {exc}", file=sys.stderr)
        return cmd_show(_load_config(config_path))
    if args.cmd == "refresh":
        return cmd_refresh(config_path)
    if args.cmd == "set":
        if args.five_hour_resets_at is not None:
            if args.five_hour is None:
                parser.error("--five-hour-resets-at requires --five-hour")
            try:
                timestamp = datetime.fromisoformat(args.five_hour_resets_at)
            except ValueError:
                parser.error("--five-hour-resets-at requires a valid ISO 8601 timestamp")
            if timestamp.utcoffset() is None:
                parser.error("--five-hour-resets-at requires a UTC offset")
        short_only = None if args.short_only is None else (args.short_only == "true")
        reset_avail = None if args.reset_available is None else (args.reset_available == "true")
        return cmd_set(config_path, args.provider, args.weekly, args.five_hour,
                       args.resets_on, short_only, reset_avail, args.five_hour_resets_at)
    if args.cmd == "auto-reset":
        return cmd_auto_reset(config_path)
    if args.cmd == "use-reset":
        return cmd_use_reset(config_path, args.provider)
    if args.cmd == "check":
        return cmd_check(_load_config(config_path), providers=args.provider, as_json=args.json)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
