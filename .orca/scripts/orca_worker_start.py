#!/usr/bin/env python3
"""Validate and preview a native Orca worker start; --confirm executes it."""
import argparse
import json
import shlex
import subprocess
import sys
import time
from pathlib import Path

from check_model_updates import EFFORTS, FALLBACK_FAMILIES, model_family, resolve_fallback_model
from orca_budget import check_budget_freshness
from orca_common import (
    _extract_model_and_effort,
    find_repo_root,
    route_provider,
    usage_budget_config,
    validate_worker_route,
    verify_plan_approved,
)

TIER_ORDER = {"haiku": 1, "sonnet": 2, "opus": 3}


def _row_for_family(provider: str, family: str) -> str | None:
    return next((row for row, mapping in FALLBACK_FAMILIES.items() if mapping.get(provider) == family), None)


SUBMIT_CONFIRM_S = 30


def _orca_result(args: list[str], timeout: float = 20) -> dict:
    """Run one orca CLI call with --json and return its result object ({} on any failure)."""
    try:
        proc = subprocess.run(["orca", *args, "--json"], capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=timeout)
        if proc.returncode != 0 or not proc.stdout.strip():
            return {}
        data = json.loads(proc.stdout)
        return (data.get("result") or data) if isinstance(data, dict) else {}
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return {}


def _worker_started(dispatch_id: str) -> bool:
    res = _orca_result(["orchestration", "worker-show", "--dispatch", dispatch_id])
    return res.get("activity") == "working" or res.get("state") in ("succeeded", "failed", "stopped")


def _worker_draft(dispatch_id: str) -> str:
    """Text Orca sees waiting unsent in the worker's input box (worker-read reports it under terminal.draft)."""
    res = _orca_result(["orchestration", "worker-read", "--dispatch", dispatch_id, "--source", "terminal",
                        "--limit", "5"])
    return str((res.get("terminal") or {}).get("draft") or res.get("draft") or "")


def _verify_worker_turn_start(dispatch_id: str, terminal: str | None, on_env: str | None, task_id: str | None) -> str:
    """Verify turn start via Orca CLI in Python and submit an unsent draft once.

    Codex holds a multi-KB bracketed paste (Orca's preamble alone is ~4.5 KB) as an unsent draft when Orca's
    Enter lands while it is still absorbing the paste. A lone Enter submits that draft; the brief is never
    typed again, so no text is ever duplicated.
    """
    if _worker_started(dispatch_id):
        return "working"
    if not terminal:
        return "unverified_no_terminal"
    if not _worker_draft(dispatch_id).strip():
        return "ready_unverified"
    env_args = ["--environment", on_env] if on_env else []
    sent = _orca_result(["terminal", "send", "--terminal", terminal, *env_args, "--enter"])
    if not (sent.get("send") or {}).get("accepted"):
        return "draft_unsubmitted"
    deadline = time.monotonic() + SUBMIT_CONFIRM_S
    while time.monotonic() < deadline:
        time.sleep(5)
        if _worker_started(dispatch_id) or not _worker_draft(dispatch_id).strip():
            return "submitted_draft"
    return "draft_unsubmitted"


def _count_active_workers_on_host(target_host: str | None) -> int | None:
    """Query `orca orchestration worker-list --json` for active workers on target_host (None if unavailable)."""
    res = _orca_result(["orchestration", "worker-list"])
    if not res:
        return None
    workers = res.get("workers") if isinstance(res, dict) else res
    if not isinstance(workers, list):
        return None
    active_states = {"active", "running", "working", "starting", "queued"}
    count = 0
    norm_target = (target_host or "local").strip().lower()
    for w in workers:
        if not isinstance(w, dict):
            continue
        state = str(w.get("state") or w.get("activity") or "").strip().lower()
        if state not in active_states:
            continue
        host = str(w.get("environment") or w.get("host") or w.get("on") or "local").strip().lower()
        if host == norm_target:
            count += 1
    return count


def _eligible_other_family_has_budget(config: dict, excluded_families: set[str]) -> bool:
    """Return True if any provider/family outside excluded_families has remaining budget."""
    budget = usage_budget_config(config)
    fallbacks = (config.get("provider_fallbacks") or {}).get("families") or {}
    for row_map in fallbacks.values():
        if not isinstance(row_map, dict):
            continue
        for prov, fam in row_map.items():
            if fam in excluded_families:
                continue
            entry = budget.get(prov)
            if entry and float(entry.get("weekly_used_percent", 100)) < 100:
                return True
    return False


def _enforce_reviewer_isolation(args, family: str, config: dict) -> None:
    """Assert Reviewer is a fresh worker (never an implementer dispatch) and uses a different model family when possible."""
    if (args.role or "").strip().lower() != "reviewer":
        return
    impl_dispatches = {d.strip() for d in (args.implementer_dispatches or "").split(",") if d.strip()}
    for candidate in (args.reuse_dispatch, args.retry_of):
        if candidate and candidate.strip() in impl_dispatches:
            raise ValueError(
                f"Reviewer isolation violation: dispatch {candidate!r} was an implementer dispatch; "
                "Reviewer must be a fresh worker."
            )
    if args.reuse_dispatch and not impl_dispatches:
        raise ValueError("Reviewer isolation violation: Reviewer must be a fresh worker, not --reuse-dispatch.")
    impl_families = {f.strip().lower() for f in (args.implementer_families or "").split(",") if f.strip()}
    if impl_families and family.lower() in impl_families:
        if _eligible_other_family_has_budget(config, impl_families):
            raise ValueError(
                f"Reviewer model-family violation: reviewer family {family!r} matches implementer family "
                f"{sorted(impl_families)} while another eligible family has budget."
            )


def _derive_plan_task_id(args) -> str | None:
    if args.plan_task:
        return args.plan_task
    for cand in (args.run, args.task):
        if cand:
            return cand
    if args.spec_file:
        stem = Path(args.spec_file).stem
        if stem.endswith("_spec"):
            return stem[:-5]
    return None


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=Path(".orca/config/orchestrator_config.json"))
    parser.add_argument("--route")
    parser.add_argument("--agent", choices=("codex", "claude", "antigravity"))
    parser.add_argument("--model")
    parser.add_argument("--effort", choices=EFFORTS)
    parser.add_argument("--task-size", choices=("short", "medium", "large"))
    parser.add_argument("--max-tier", choices=("haiku", "sonnet", "opus"),
                        help="Reject models above this equivalence tier (e.g. sonnet caps at Sonnet/Terra/Hydrogen).")
    parser.add_argument("--cheapest", action="store_true",
                        help="Enforce cheapest sufficient tier: caps at sonnet tier and rejects high/xhigh/max effort.")
    parser.add_argument("--no-verify-submit", action="store_true",
                        help="Skip automatic Python-side turn-start/draft verification after --confirm.")
    parser.add_argument("--plan-task", help="Task ID whose .orca/tasks/<id>_plan.md must be approved.")
    parser.add_argument("--plan-file", type=Path, help="Explicit path to approved plan Markdown file.")
    parser.add_argument("--active-workers", type=int, help="Override active worker count on target host (for testing).")
    parser.add_argument("--role", help="Worker role (e.g. implementer, tester, reviewer, docs).")
    parser.add_argument("--implementer-dispatches", help="Comma-separated implementer dispatch IDs (for reviewer isolation).")
    parser.add_argument("--implementer-families", help="Comma-separated implementer model families (for reviewer check).")
    parser.add_argument("--reuse-dispatch", help="Dispatch ID being reused (disallowed for reviewer).")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--task")
    source.add_argument("--spec")
    source.add_argument("--spec-file")
    parser.add_argument("--worktree", default="current")
    parser.add_argument("--on")
    for option in ("run", "from", "task-title", "repo", "name", "base-branch", "display-name",
                   "setup", "retry-of", "deps", "timeout-ms"):
        parser.add_argument("--" + option)
    parser.add_argument("--keep-open", action="store_true")
    parser.add_argument("--json", action="store_true")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--confirm", action="store_true")
    mode.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    try:
        config = json.loads(args.config.read_text(encoding="utf-8")) if args.config.exists() else {}
        if args.route:
            if args.agent or args.model or args.effort:
                raise ValueError("--route cannot be combined with agent, model or effort")
            route = config.get("worker_routes", {}).get(args.route)
            if route is None:
                raise ValueError("Unknown worker route")
            provider = route_provider(route)
            model, effort = _extract_model_and_effort(route, infer_effort=False)
        else:
            provider = {"antigravity": "agy"}.get(args.agent, args.agent)
            model, effort = args.model, args.effort
            route = {"command": [provider or "", "--model", model or ""], "reasoning_effort": effort}
        if provider not in ("codex", "claude", "agy") or not model or not effort:
            raise ValueError("Explicit supported agent, model and effort are required")
        if "astra" in model.lower():
            raise ValueError("Astra is not allowed")
        family = model_family(provider, model, effort)
        if not family:
            raise ValueError("Unknown model family")
        resolved = resolve_fallback_model(provider, family, effort)
        if not resolved or resolved[0] != model or resolved[1] != effort:
            raise ValueError(f"Model and effort must match the resolved latest family: {resolved}")
        row_tier = _row_for_family(provider, family)
        cap_tier = args.max_tier or ("sonnet" if args.cheapest else None)
        if cap_tier and row_tier and TIER_ORDER.get(row_tier, 99) > TIER_ORDER[cap_tier]:
            raise ValueError(f"Model {model} (tier {row_tier}) exceeds --max-tier {cap_tier}")
        if args.cheapest and effort in ("high", "xhigh", "max"):
            raise ValueError(f"Effort {effort!r} is disallowed with --cheapest (use low or medium)")
        validate_worker_route(route, config, task_size=args.task_size, enforce_short=True)
        _enforce_reviewer_isolation(args, family, config)
        if args.confirm:
            repo_root = args.config.resolve().parents[2] if args.config.exists() else find_repo_root()
            verify_plan_approved(repo_root, _derive_plan_task_id(args), plan_path=args.plan_file)
            budget_ok, budget_info = check_budget_freshness(config)
            if not budget_ok:
                raise ValueError(
                    f"Usage budget freshness check failed (stale={budget_info['stale']}, "
                    f"missing={budget_info['missing']}); refresh with orca_budget.py before launching."
                )
            max_workers = int((config.get("parallel") or {}).get("max_workers", 3))
            active_count = args.active_workers if args.active_workers is not None else _count_active_workers_on_host(args.on)
            if active_count is not None and active_count >= max_workers:
                raise ValueError(
                    f"parallel.max_workers ({max_workers}) reached on host {args.on or 'local'!r} "
                    f"(active={active_count})"
                )
        agent = "antigravity" if provider == "agy" else provider
        command = ["orca", "orchestration", "worker-start", "--agent", agent, "--model", model, "--effort", effort,
                   "--worktree", args.worktree]
        for key in ("task", "spec", "spec_file", "on", "run", "from", "task_title", "repo", "name",
                    "base_branch", "display_name", "setup", "retry_of", "deps", "timeout_ms"):
            value = getattr(args, key)
            if value is not None:
                command += ["--" + key.replace("_", "-"), value]
        for flag in ("keep_open", "json"):
            if getattr(args, flag):
                command.append("--" + flag.replace("_", "-"))
        print(subprocess.list2cmdline(command) if sys.platform == "win32" else shlex.join(command), flush=True)
        if not args.confirm:
            return 0
        proc = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if proc.stdout:
            print(proc.stdout, end="", flush=True)
        if proc.stderr:
            print(proc.stderr, end="", file=sys.stderr, flush=True)
        if proc.returncode == 0 and not args.no_verify_submit and proc.stdout.strip():
            try:
                started = json.loads(proc.stdout)
                res = started.get("result") or {}
                did = res.get("dispatchId")
                if did:
                    vstatus = _verify_worker_turn_start(did, res.get("terminal"), args.on, res.get("taskId") or args.task)
                    print(json.dumps({"dispatchId": did, "verifyStatus": vstatus}), flush=True)
            except json.JSONDecodeError:
                pass
        return proc.returncode
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        print(f"Worker start refused: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
