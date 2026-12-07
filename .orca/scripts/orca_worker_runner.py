#!/usr/bin/env python3
"""
orca_worker_runner.py — Worker runner with self-repair loop.

Executes on the current branch of this checkout. All project-specific values
(skills, constraints, test commands) come from orchestrator_config.json —
nothing is hardcoded. Portable across any repo that supplies config.

Usage: python3 orca_worker_runner.py --task .orca/tasks/<task_id>.json
"""

import argparse
import json
import os
import platform
import signal
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from orca_common import (
    checkout_snapshot, changes_since, write_json, load_json, command_argv, find_repo_root, validate_id,
    current_branch, render_task_context,
    invoke_model_cli,
    resolve_cli_command,
    file_lock,
    save_status,
    NO_WINDOW,
    NATIVE_USAGE_LIMIT_STALL_S,
    USAGE_LIMIT_END_LINES,
    assert_handoff_clean_and_pushed,
    close_terminal,
    delivery_path,
    detect_usage_limit,
    is_linked_git_worktree,
    next_provider_fallback,
    provider_fallbacks_config, validate_worker_route, usage_budget_config,
    route_provider,
    route_equivalence_row,
    route_family,
    route_model_id,
    _tail_excerpt,
)
from check_model_updates import resolve_fallback_model
import orca_store as store
from orca_scheduler import owns_match

# Ensure UTF-8 stdout/stderr on Windows
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

# ── Signal handling ──────────────────────────────────────────────────
def _signal_handler(sig, _frame):
    name = signal.Signals(sig).name if hasattr(signal, "Signals") else str(sig)
    print(f"[orca_worker] Caught {name}, shutting down cleanly.")
    sys.exit(1)

signal.signal(signal.SIGINT, _signal_handler)
signal.signal(signal.SIGTERM, _signal_handler)

# ── Constants (paths only — no project-specific values) ──────────────
CONFIG_REL = ".orca/config/orchestrator_config.json"
USAGE_LIMIT_EXIT_CODE = 2


class _UsageLimitExhausted(RuntimeError):
    """Raised when a worker exhausts equivalent model family fallbacks or retry budget on usage limits."""

    def __init__(self, message: str, *, reason: str, last_provider: str | None,
                 providers_tried: list[str], reset_times: dict[str, str | None]):
        super().__init__(message)
        self.reason = reason
        self.last_provider = last_provider
        self.providers_tried = list(providers_tried)
        self.reset_times = dict(reset_times)

# ── Helpers ──────────────────────────────────────────────────────────

_find_repo_root = find_repo_root
_load_json = load_json


def _build_worker_prompt(task: dict, config: dict, repo_root: Path) -> str:
    """Build a focused handoff, retaining full context for legacy manifests."""
    domain = task.get("domain", "unity_csharp")
    role = task.get("target_model_role", "unity_csharp")
    skills_dir = config.get("skills_dir", ".agents/skills")
    via = task.get("routing_source") or "unknown"
    why = task.get("routing_reason_detail") or task.get("routing_reason")

    domain_skills = config.get("domain_skills", {})
    explicit_skills = task.get("skills")
    skill_names = explicit_skills if explicit_skills is not None else domain_skills.get(domain, [])
    if task.get("input_files"):
        skill_names = [sn for sn in skill_names if sn != "graphify-intent-routing"]
    skills_block = "\n".join(
        str(repo_root / skills_dir / sn / "SKILL.md") for sn in dict.fromkeys(skill_names))
    if not skill_names:
        skills_block = "(None required for this slice)"

    repo_constraints = config.get("repo_constraints", "")
    constraints_block = ""
    if repo_constraints:
        constraints_block = f"## Repository Constraints\n{repo_constraints}\n"

    routing_lines = [
        f"## Routing",
        f"- Via: {via}",
    ]
    if via == "jev" and task.get("jev_confidence") is not None:
        routing_lines.append(f"- Jev confidence: {task.get('jev_confidence')}")
    elif via != "jev" and why:
        routing_lines.append(f"- Why not Jev: {why}")

    checkout = task.get("checkout_branch") or "the current branch"
    parts = [
        f"You are executing task `{task['task_id']}` (domain: {domain}, role: {role}).",
        "",
        "## Checkout",
        f"Implement the task in this repository checkout on `{checkout}`.",
        "Do not create a git worktree, switch branches, stage or commit changes, or ask whether the task is finished.",
        "Implement only your slice. Other slices are context, not your assignment.",
        "Work without waiting for further input; if a decision is truly the user's, ask through the mailbox "
        "command at the end of this prompt. Stop when your slice is complete.",
        *(["Other workers are editing this checkout at the same time. Edit only paths you own: "
           + ", ".join(task["owns"]) + ". Never revert, reformat or delete files you do not own."]
          if task.get("owns") else []),
        "",
        *routing_lines,
        "",
        render_task_context(task, repo_root),
    ]
    if task.get("gate_decision"):
        parts += ["", "## Decision already made by the user", str(task["gate_decision"])]
    input_files = task.get("input_files", [])
    input_note = (
        ["(Already located via Graphify; read these files directly and skip re-querying Graphify.)"]
        if input_files else []
    )
    parts += [
        "",
        "## Input Files",
        *input_note,
        json.dumps(input_files, indent=2),
        "",
        "## Required skills (read only these files if non-empty)",
        skills_block,
        constraints_block,
    ]
    verification = {}
    if task.get("validation_command"):
        verification["validation_command"] = task["validation_command"]
    test_command = config.get("test_command_windows" if platform.system() == "Windows" else "test_command_unix")
    if test_command:
        verification["test_command"] = test_command
    if task.get("requires_visual_qa"):
        verification["visual_qa"] = "Produce a fresh preview_render.png for the required visual check."
    if verification:
        parts += ["## Required verification", json.dumps(verification, ensure_ascii=False)]
    if task.get("retry_feedback"):
        parts += ["## Retry feedback", json.dumps(task["retry_feedback"], ensure_ascii=False)]
    return "\n".join(parts).rstrip() + "\n"



def _build_repair_prompt(task: dict, repo_root: Path, failure: str) -> str:
    handoff = _prompt_path(repo_root, task["task_id"], "worker")
    saved = handoff.read_text(encoding="utf-8") if handoff.is_file() else ""
    return (f"Preserve the scope, mandatory constraints, acceptance criteria, and retry feedback of the worker "
            f"handoff below (also saved at {handoff}).\n"
            "Fix the failure on disk and rerun the affected validation.\n\n"
            f"## Failure\n{failure}\n\n"
            f"## Worker handoff\n{saved or f'Read the handoff at {handoff} before repairing files.'}\n")


def _run_cmd(cmd, cwd=None, timeout=600):
    """Run a subprocess with timeout and capture output."""
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        cwd=cwd,
        timeout=timeout,
        **NO_WINDOW,
    )


def _checkout_changed(repo_root: Path, before: dict) -> bool:
    return not changes_since(repo_root, before)["empty"]


def _serialized(repo_root: Path, config: dict):
    """Validation and Unity tests share one editor and project, so parallel workers never run them together."""
    timeout = (config.get("parallel") or {}).get("validation_lock_timeout_s", 7200)
    return file_lock(repo_root / ".orca/tasks/validation.lock", timeout=timeout)


def _reusable_tab(repo_root: Path, task_id: str, role: str):
    try:
        return store.reusable_terminal(repo_root, task_id, role)
    except Exception:  # noqa: BLE001 - reuse is an optimization; a busy store just means a new tab
        return None


def _prompt_path(repo_root: Path, task_id: str, kind: str) -> Path:
    return repo_root / f".orca/tasks/{task_id}_{kind}_prompt.md"


def _invoke_model_cli(
    cli_config,
    prompt: str,
    cwd: str,
    prompt_path: Path,
    must_contain: str | None = None,
    *,
    task_id: str,
    tab_role: str,
    reuse_handle: str | None = None,
    stall_after_s: float | None = None,
):
    """Run the selected agent in an Orca tab. Returns (exit_code, stdout, stderr)."""
    return invoke_model_cli(
        cli_config,
        prompt,
        cwd,
        prompt_path,
        must_contain=must_contain,
        task_id=task_id,
        tab_role=tab_role,
        reuse_handle=reuse_handle,
        stall_after_s=stall_after_s,
    )


def _detect_worker_usage_limit(out: str, err: str) -> dict | None:
    """Check only the end of output/stderr; prefer a hard 'reached' hit over a soft 'warning'."""
    err_hit = detect_usage_limit(_tail_excerpt(err, USAGE_LIMIT_END_LINES))
    if err_hit and err_hit["level"] == "reached":
        return err_hit
    out_hit = detect_usage_limit(_tail_excerpt(out, USAGE_LIMIT_END_LINES))
    if out_hit and out_hit["level"] == "reached":
        return out_hit
    return err_hit or out_hit


def _fence_limited_worker_tab(repo_root: Path, task_id: str, tab_role: str) -> tuple[bool, str | None]:
    """Ensure a limited worker's live tab is confirmed closed before starting a fallback writer."""
    path = delivery_path(repo_root, task_id, tab_role)
    if not path.exists():
        return True, None
    data = load_json(path)
    deliveries = data.get("deliveries") or []
    if not deliveries:
        return True, None
    entry = deliveries[-1]
    handle = entry.get("handle")
    if not handle:
        return True, None
    if entry.get("settled") is True and entry.get("evidence") in (
        "agent_exit", "agent_exit_without_receipt", "timeout", "fenced_after_usage_limit",
    ):
        return True, str(handle)
    if not close_terminal(str(handle)):
        return False, str(handle)
    entry.update(settled=True, outcome="usage_limit", evidence="fenced_after_usage_limit", finished=time.time())
    write_json(path, data)
    try:
        store.set_terminal_state(repo_root, str(handle), "released")
    except Exception:  # noqa: BLE001 - terminal accounting must not abort fallback after confirmed close
        pass
    return True, str(handle)


def _record_limit_event(repo_root: Path, task: dict, payload: dict, *, escalate: bool = False) -> None:
    try:
        parent_id = task.get("parent_task_id")
        store.send(repo_root, "provider_limit", task["task_id"], payload, parent_id=parent_id)
        if escalate:
            store.send(repo_root, "escalation", task["task_id"], {"reason": "usage_limit", **payload},
                       parent_id=parent_id)
    except Exception as exc:  # noqa: BLE001 - store failure must not lose the limit state
        print(f"[orca_worker] Could not record provider limit in store: {exc}")


def _update_usage_budget_from_limit(repo_root: Path, provider: str | None, limit: dict) -> None:
    """Persist runtime warning/reached quota signals back into orchestrator_config.json."""
    if provider not in ("codex", "claude", "agy"):
        return
    config_path = repo_root / CONFIG_REL
    if not config_path.is_file():
        return
    import re
    from datetime import date, datetime, timedelta, timezone
    matched = (limit.get("matched") or "").lower()
    reason = (limit.get("reason") or "").lower()
    level = limit.get("level")
    pct_match = re.search(r"(\d{1,3})\s*%\s*(used|left)?", matched)
    if pct_match:
        val = min(100, max(0, int(pct_match.group(1))))
        pct = (100 - val) if pct_match.group(2) == "left" else val
    else:
        pct = 100 if level == "reached" else 90
    is_5h = any(tok in matched or tok in reason for tok in ("5-hour", "5 hour", "5h"))
    is_weekly = "weekly" in matched or "weekly" in reason
    now = datetime.now(timezone.utc)
    today = date.today()
    try:
        with file_lock(config_path.with_suffix(".lock")):
            cfg = _load_json(config_path)
            budgets = cfg.setdefault("usage_budget", {})
            entry = dict(budgets.get(provider) or {
                "weekly_used_percent": 0,
                "weekly_resets_on": (today + timedelta(days=7)).isoformat(),
                "reset_available": False,
                "short_tasks_only": False,
                "updated_on": today.isoformat(),
            })
            if is_5h or (not is_weekly and level == "reached"):
                entry["five_hour_used_percent"] = max(float(entry.get("five_hour_used_percent") or 0), pct)
                if not entry.get("five_hour_resets_at"):
                    entry["five_hour_resets_at"] = (now + timedelta(hours=5)).isoformat()
            if is_weekly:
                entry["weekly_used_percent"] = max(float(entry.get("weekly_used_percent") or 0), pct)
                if pct >= 90:
                    entry["short_tasks_only"] = True
            entry["updated_on"] = today.isoformat()
            budgets[provider] = entry
            write_json(config_path, cfg)
    except Exception as exc:  # noqa: BLE001 - config write must not abort fallback
        print(f"[orca_worker] Could not update usage_budget for {provider}: {exc}")


def _with_fallback_note(prompt: str, prev_provider: str | None, next_provider: str, reason: str,
                        reset_time: str | None) -> str:
    reset = f" (reset: {reset_time})" if reset_time else ""
    note = (
        f"\n## Provider fallback\n"
        f"Previous worker provider `{prev_provider or 'unknown'}` hit a usage limit (`{reason}`{reset}) and was stopped.\n"
        f"You are continuing as `{next_provider}` in the same checkout. Inspect existing edits on disk before continuing.\n"
    )
    return prompt + note


def _invoke_worker_with_fallback(
    task: dict,
    config: dict,
    repo_root: Path,
    base_route,
    prompt: str,
    cwd: str,
    prompt_path: Path,
    must_contain: str | None = None,
    *,
    tab_role: str,
    max_retries: int,
    reuse_handle: str | None = None,
    state: dict | None = None,
):
    """Run a worker CLI, switching to equivalent model family fallbacks on recognised usage limits.

    Workers only (never applied to coordinator/frontier). Counts switches against max_retries,
    fences any live tab before starting a new writer, and records provider/reason/reset_time in the store.
    Missing `provider_fallbacks` config preserves the exact legacy single-provider behaviour.
    """
    state = state if state is not None else {"attempts": 0, "tried": [], "reset_times": {}}
    fb_enabled = tab_role in ("worker", "worker_repair") and provider_fallbacks_config(config) is not None
    active_route = base_route
    active_prompt = prompt
    active_reuse = reuse_handle
    task_id = task["task_id"]
    origin_route = state.setdefault("origin_route", base_route)
    row = route_equivalence_row(origin_route) if fb_enabled else None
    stall_after_s = (config.get("liveness") or {}).get("stall_after_s")

    while True:
        if tab_role in ("worker", "worker_repair"):
            selected = bool(task.get("selected_worker_route"))
            validate_worker_route(active_route, config, task_size=task.get("model_task_size"), enforce_short=selected)
            if selected:
                provider = route_provider(active_route)
                budget = usage_budget_config(config).get(provider)
                if provider in task.get("unavailable_providers", []) or (budget and budget["weekly_used_percent"] >= 100):
                    raise ValueError("Provider unavailable for this run")
                family = route_family(active_route)
                effort = active_route.get("reasoning_effort") if isinstance(active_route, dict) else None
                resolved = resolve_fallback_model(provider, family, effort) if family else None
                if not resolved or resolved[:2] != (route_model_id(active_route), effort):
                    raise ValueError("Worker model or effort no longer matches the latest supported family")
        current_provider = route_provider(active_route)
        current_family = route_family(active_route) if fb_enabled else None
        state["attempts"] += 1
        invoke_kwargs = {
            "must_contain": must_contain,
            "task_id": task_id,
            "tab_role": tab_role,
            "reuse_handle": active_reuse,
        }
        if stall_after_s is not None:
            invoke_kwargs["stall_after_s"] = float(stall_after_s)
        code, out, err = _invoke_model_cli(
            active_route,
            active_prompt,
            cwd,
            prompt_path,
            **invoke_kwargs,
        )
        if code == 0:
            return 0, out, err, active_route
        limit = _detect_worker_usage_limit(out, err)
        if limit and limit["level"] == "warning":
            _update_usage_budget_from_limit(repo_root, current_provider, limit)
            try:
                store.send(repo_root, "provider_limit_warning", task_id, {
                    "level": "warning", "provider": current_provider, "equivalence_row": row, "family": current_family,
                    "limit_reason": limit["reason"], "matched": limit["matched"],
                    "reset_time": limit.get("reset_time"),
                }, parent_id=task.get("parent_task_id"))
            except Exception:  # noqa: BLE001 - warning note must not mask the worker result
                pass
            return code, out, err, active_route
        if not limit or limit["level"] != "reached" or not fb_enabled:
            if limit and limit["level"] == "reached":
                _update_usage_budget_from_limit(repo_root, current_provider, limit)
            return code, out, err, active_route
        _update_usage_budget_from_limit(repo_root, current_provider, limit)

        if current_provider and current_provider not in state["tried"]:
            state["tried"].append(current_provider)
        if current_provider:
            state["reset_times"][current_provider] = limit.get("reset_time")

        fenced, fenced_handle = _fence_limited_worker_tab(repo_root, task_id, tab_role)
        if not fenced:
            detail = (
                f"Provider `{current_provider}` hit usage limit ({limit['reason']}) and tab {fenced_handle} "
                f"could not be confirmed closed; refusing to start a second writer in this checkout."
            )
            _record_limit_event(repo_root, task, {
                "provider": current_provider, "equivalence_row": row, "family": current_family, "limit_reason": limit["reason"],
                "matched": limit["matched"], "reset_time": limit.get("reset_time"),
                "fenced": False, "handle": fenced_handle, "detail": detail,
            }, escalate=True)
            raise _UsageLimitExhausted(
                detail, reason=limit["reason"], last_provider=current_provider,
                providers_tried=state["tried"], reset_times=state["reset_times"],
            )

        next_choice = None
        if state["attempts"] < max_retries:
            excluded = list(state["tried"])
            if task.get("selected_worker_route"):
                excluded.extend(task.get("unavailable_providers", []))
                for provider, budget in usage_budget_config(config).items():
                    if budget and (budget["weekly_used_percent"] >= 100 or
                                   (budget["short_tasks_only"] and task.get("model_task_size") != "short")):
                        excluded.append(provider)
            next_choice = next_provider_fallback(
                config, active_route, excluded, origin_route=origin_route,
                state_dir=repo_root / ".orca" / "state",
            )

        if next_choice is None:
            resets = ", ".join(
                f"{prov}: {rt or 'unknown'}" for prov, rt in state["reset_times"].items()
            )
            if row is None or current_family is None:
                model = route_model_id(active_route) or "unidentified model"
                why = f"no automatic equivalent for {current_provider}:{model}; coordinator must choose"
            elif state["attempts"] >= max_retries:
                why = "retry budget exhausted"
            else:
                why = f"all configured providers in the '{row}' equivalence row are limited or unavailable"
            detail = f"Worker paused on usage limit ({why}; tried={state['tried']}; resets: {resets})."
            _record_limit_event(repo_root, task, {
                "provider": current_provider, "equivalence_row": row, "family": current_family, "limit_reason": limit["reason"],
                "matched": limit["matched"], "reset_time": limit.get("reset_time"),
                "next_provider": None, "providers_tried": list(state["tried"]),
                "reset_times": dict(state["reset_times"]), "detail": detail,
            }, escalate=True)
            raise _UsageLimitExhausted(
                detail, reason=limit["reason"], last_provider=current_provider,
                providers_tried=state["tried"], reset_times=state["reset_times"],
            )

        next_provider, next_route = next_choice
        require_handoff_push = (
            bool(task.get("require_pushed_handoff"))
            or bool((config.get("liveness") or {}).get("require_pushed_handoff"))
            or is_linked_git_worktree(repo_root)
        )
        if require_handoff_push:
            handoff_ok, handoff_detail = assert_handoff_clean_and_pushed(repo_root)
            if not handoff_ok:
                detail = f"Handoff blocked before replacement start: {handoff_detail}"
                _record_limit_event(repo_root, task, {
                    "provider": current_provider, "next_provider": next_provider,
                    "limit_reason": limit["reason"], "detail": detail,
                }, escalate=True)
                raise _UsageLimitExhausted(
                    detail, reason="handoff_unpushed_or_dirty", last_provider=current_provider,
                    providers_tried=state["tried"], reset_times=state["reset_times"],
                )
        next_family = next_route["family"]
        resolved_model = next_route["model_id"]
        transition = f"{current_provider}:{current_family} -> {next_provider}:{next_family} -> {resolved_model}"
        reset_note = f", resets {limit['reset_time']}" if limit.get("reset_time") else ""
        print(
            f"[orca_worker] Provider `{current_provider}` hit usage limit ({limit['reason']}{reset_note}); "
            f"switching worker {transition} (effort {next_route['reasoning_effort'] or 'default'}; "
            f"{next_route['catalog_source']}; attempt {state['attempts'] + 1}/{max_retries})."
        )
        _record_limit_event(repo_root, task, {
            "provider": current_provider, "next_provider": next_provider, "equivalence_row": row, "family": current_family,
            "next_family": next_family, "model_id": resolved_model, "catalog_source": next_route["catalog_source"],
            "reasoning_effort": next_route["reasoning_effort"], "limit_reason": limit["reason"], "matched": limit["matched"],
            "reset_time": limit.get("reset_time"), "fenced_handle": fenced_handle,
            "attempt": state["attempts"],
            "detail": f"Switched {transition} after {limit['reason']}{reset_note}",
        })
        active_route = next_route
        active_prompt = _with_fallback_note(prompt, current_provider, next_provider, limit["reason"],
                                            limit.get("reset_time"))
        active_reuse = None


# ── Domain routines ──────────────────────────────────────────────────

def _run_blender_domain(task, config, repo_root, checkout_dir, max_retries):
    """Blender domain: generate -> headless validate -> self-repair -> visual QA."""
    prompt = _build_worker_prompt(task, config, repo_root)
    role = task.get("target_model_role", "blender_codegen")
    cli_cmd = task.get("selected_worker_route") or config.get("worker_routes", {}).get(role, "claude -p --model sonnet --effort medium")
    task_id = task["task_id"]
    prompt_path = _prompt_path(repo_root, task_id, "worker")
    fallback_state = {"attempts": 0, "tried": [], "reset_times": {}}

    print(f"[orca_worker] Invoking {role} via: {resolve_cli_command(cli_cmd)}")
    original = task.get("original_prompt") or task.get("prompt") or ""
    before = checkout_snapshot(repo_root)
    started_ns = time.time_ns()
    code, _out, err, _active_cli = _invoke_worker_with_fallback(
        task, config, repo_root, cli_cmd, prompt, str(checkout_dir), prompt_path,
        must_contain=task.get("handoff", {}).get("objective", original),
        tab_role="worker", max_retries=max_retries, state=fallback_state,
    )
    if code != 0:
        print(f"[orca_worker] Worker CLI failed: {err[:300] if err else code}")
        return False

    changed = changes_since(repo_root, before)
    generated_scripts = [checkout_dir / rel for rel in changed["paths"]
                         if rel.endswith(".py") and (checkout_dir / rel).is_file()]

    repair_cli = config.get("worker_routes", {}).get(
        "blender_repair", "agy --model gemini-3.8-flash-high"
    )
    if task.get("selected_worker_route"):
        repair_cli = task["selected_worker_route"]
    repair_limit = max(1, max_retries - max(0, fallback_state["attempts"] - 1))

    for script in generated_scripts:
        for attempt in range(1, repair_limit + 1):
            print(f"[orca_worker] Blender headless run (attempt {attempt}/{repair_limit}): {script.name}")
            result = _run_cmd(["blender", "--background", "--python", str(script)], cwd=str(checkout_dir))

            if result.returncode == 0:
                print(f"[orca_worker] {script.name} passed headless validation.")
                break
            else:
                error_msg = result.stderr[-2000:] if result.stderr else "Unknown error"
                print(f"[orca_worker] {script.name} failed (attempt {attempt}): {error_msg[:200]}")

                if attempt < repair_limit:
                    repair_prompt = _build_repair_prompt(
                        task, repo_root, f"Blender script {script} failed:\n{error_msg}")
                    repair_code, _, repair_error, repair_cli = _invoke_worker_with_fallback(
                        task, config, repo_root, repair_cli, repair_prompt, str(checkout_dir),
                        _prompt_path(repo_root, task_id, "worker_repair"),
                        tab_role="worker_repair", max_retries=max_retries, state=fallback_state,
                    )
                    if repair_code:
                        print(f"[orca_worker] Repair invocation failed: {repair_error}")
                        return False
                else:
                    print(f"[orca_worker] {script.name} exhausted all {repair_limit} retries.")
                    return False

    # Visual QA if required
    if task.get("requires_visual_qa", False):
        render_path = checkout_dir / "preview_render.png"
        if render_path.exists() and render_path.stat().st_mtime_ns >= started_ns:
            print("[orca_worker] Running visual QA gate...")
            qa_result = _run_cmd([
                sys.executable,
                str(repo_root / ".orca/scripts/orca_visual_qa.py"),
                "--image", str(render_path),
                "--task-id", task["task_id"],
            ])
            if qa_result.returncode != 0:
                print("[orca_worker] Visual QA failed.")
                return False
            print("[orca_worker] Visual QA passed.")
        else:
            print("[orca_worker] Required preview_render.png is missing or was not refreshed by this worker.")
            return False

    return True


def _run_unity_domain(task, config, repo_root, checkout_dir, max_retries):
    """Unity / testing / other non-Blender domains: generate -> validate -> self-repair -> tests."""
    prompt = _build_worker_prompt(task, config, repo_root)
    role = task.get("target_model_role", "unity_csharp")
    cli_cmd = task.get("selected_worker_route") or config.get("worker_routes", {}).get(role, "claude -p --model sonnet --effort medium")
    task_id = task["task_id"]
    prompt_path = _prompt_path(repo_root, task_id, "worker")
    fallback_state = {"attempts": 0, "tried": [], "reset_times": {}}

    print(f"[orca_worker] Invoking {role} via: {resolve_cli_command(cli_cmd)}")
    original = task.get("original_prompt") or task.get("prompt") or ""
    code, _out, err, active_cli = _invoke_worker_with_fallback(
        task, config, repo_root, cli_cmd, prompt, str(checkout_dir), prompt_path,
        must_contain=task.get("handoff", {}).get("objective", original),
        tab_role="worker", max_retries=max_retries,
        reuse_handle=_reusable_tab(repo_root, task_id, "worker") if task.get("retry_feedback") and not task.get("selected_worker_route") else None,
        state=fallback_state,
    )
    if code != 0:
        print(f"[orca_worker] Worker CLI failed: {err[:300] if err else code}")
        return False

    # Run validation_command if provided
    validation_cmd = task.get("validation_command")
    if validation_cmd:
        validation_limit = max(1, max_retries - max(0, fallback_state["attempts"] - 1))
        for attempt in range(1, validation_limit + 1):
            print(f"[orca_worker] Running validation (attempt {attempt}/{validation_limit}): {validation_cmd}")
            with _serialized(repo_root, config):
                result = _run_cmd(command_argv(validation_cmd), cwd=str(checkout_dir))

            if result.returncode == 0:
                print("[orca_worker] Validation passed.")
                break
            else:
                error_msg = result.stderr[-2000:] if result.stderr else result.stdout[-2000:]
                print(f"[orca_worker] Validation failed: {error_msg[:200]}")

                if attempt < validation_limit:
                    repair_prompt = _build_repair_prompt(
                        task, repo_root, f"Validation command {validation_cmd} failed:\n{error_msg}")
                    repair_code, _, repair_error, active_cli = _invoke_worker_with_fallback(
                        task, config, repo_root, active_cli, repair_prompt, str(checkout_dir),
                        _prompt_path(repo_root, task_id, "worker_repair"),
                        tab_role="worker_repair", max_retries=max_retries,
                        reuse_handle=_reusable_tab(repo_root, task_id, "worker"),
                        state=fallback_state,
                    )
                    if repair_code:
                        print(f"[orca_worker] Repair invocation failed: {repair_error}")
                        return False
                else:
                    print(f"[orca_worker] Exhausted all {validation_limit} retries.")
                    return False

    # Run tests via config-driven test command (NOT hardcoded)
    if platform.system() == "Windows":
        test_cmd_str = config.get("test_command_windows", "")
    else:
        test_cmd_str = config.get("test_command_unix", "")

    if test_cmd_str:
        test_cmd = command_argv(test_cmd_str)
        print(f"[orca_worker] Running tests: {test_cmd_str}")
        with _serialized(repo_root, config):
            test_result = _run_cmd(test_cmd, cwd=str(checkout_dir))

        if test_result.returncode == 0:
            print("[orca_worker] Tests passed.")
        else:
            print(f"[orca_worker] Tests failed or could not run (exit {test_result.returncode}).")
            return False
    else:
        print("[orca_worker] No test command configured — skipping tests.")

    return True


# ── Main ─────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description="Orca Worker Runner")
    parser.add_argument("--task", required=True, help="Path to task JSON file")
    args = parser.parse_args()

    if not os.path.exists(args.task):
        print(f"[orca_worker] Error: Task file not found: {args.task}")
        sys.exit(1)

    task = _load_json(args.task)
    task_id = validate_id(task["task_id"])
    domain = task.get("domain", "unity_csharp")

    repo_root = _find_repo_root()
    config_path = repo_root / CONFIG_REL
    config = _load_json(config_path) if config_path.exists() else {}
    max_retries = config.get("max_worker_retries", 3)
    if type(max_retries) is not int or max_retries < 1:
        raise ValueError("max_worker_retries must be a positive integer")
    provider_fallbacks_config(config)
    usage_budget_config(config)
    branch = task.get("checkout_branch") or current_branch(repo_root)

    print(f"[orca_worker] Task:       {task_id}")
    print(f"[orca_worker] Domain:     {domain}")
    print(f"[orca_worker] Role:       {task.get('target_model_role')}")
    print(f"[orca_worker] Branch:     {branch}")
    print(f"[orca_worker] Checkout:   {repo_root}")
    print(f"[orca_worker] Retries:    {max_retries}")

    # Verify required skills from config (not hardcoded)
    skills_dir = config.get("skills_dir", ".agents/skills")
    required_skills = config.get("required_skills", [])
    for skill in required_skills:
        skill_path = repo_root / skills_dir / skill
        if not skill_path.is_dir():
            print(f"[orca_worker] Error: Required skill '{skill}' not found at {skill_path}")
            sys.exit(1)
    if required_skills:
        print(f"[orca_worker] All {len(required_skills)} required skills verified.")

    # Nesting depth: workers may spawn one reviewer (default limit 1 additional child).
    depth = int(os.environ.get("ORCA_NESTING_DEPTH", "0"))
    depth_limit = config.get("nested_worker_depth_limit", 1)
    if depth >= depth_limit + 1:
        print(f"[orca_worker] Error: Nesting depth {depth} >= limit {depth_limit}.")
        sys.exit(1)
    os.environ["ORCA_NESTING_DEPTH"] = str(depth + 1)

    status_path = repo_root / f".orca/tasks/{task_id}_status.json"
    baseline_path = repo_root / f".orca/tasks/{task_id}_baseline.json"
    success = False
    error = "Worker validation failed"
    try:
        if current_branch(repo_root) != branch:
            raise RuntimeError("Checkout branch changed since dispatch")
        attempt_before = checkout_snapshot(repo_root)
        baseline = load_json(baseline_path) if baseline_path.exists() else attempt_before.copy()
        changes_path = repo_root / f".orca/tasks/{task_id}_changes.json"
        previous = load_json(changes_path) if changes_path.exists() and task.get("retry_feedback") else {}
        # Rebase unrelated files onto the current checkout so sibling work cannot enter this review.
        owned = set(previous.get("paths", []))
        for path in baseline.keys() | attempt_before.keys():
            if path not in owned:
                if path in attempt_before:
                    baseline[path] = attempt_before[path]
                else:
                    baseline.pop(path, None)
        write_json(baseline_path, baseline)
        try:
            if domain == "blender":
                success = _run_blender_domain(task, config, repo_root, repo_root, max_retries)
            else:
                success = _run_unity_domain(task, config, repo_root, repo_root, max_retries)
        except _UsageLimitExhausted as exc:
            save_status(repo_root, task_id, {
                "task_id": task_id,
                "attempt_id": task.get("attempt_id"),
                "status": "USAGE_LIMITED",
                "reason": exc.reason,
                "provider": exc.last_provider,
                "providers_tried": exc.providers_tried,
                "reset_times": exc.reset_times,
                "feedback": [str(exc)],
            })
            print(f"[orca_worker] {exc}")
            sys.exit(USAGE_LIMIT_EXIT_CODE)
        except Exception as exc:
            error = f"{type(exc).__name__}: {exc}"
            success = False
        after = checkout_snapshot(repo_root)
        touched = changes_since(repo_root, attempt_before, after)["paths"]
        if task.get("owns"):  # parallel workers share the checkout: only edits inside this task's ownership count
            touched = [path for path in touched if owns_match(path, task["owns"])]
        owned.update(touched)
        changes = changes_since(repo_root, baseline, after, paths_filter=owned)
        changes["validation"] = {"worker_checks_passed": success,
                                 "validation_command": task.get("validation_command"),
                                 "test_command": config.get("test_command_windows" if platform.system() == "Windows" else "test_command_unix"),
                                 "requires_visual_qa": task.get("requires_visual_qa", False)}
        changes["attempt_id"] = task["attempt_id"]
        write_json(repo_root / f".orca/tasks/{task_id}_changes.json", changes)
        if changes["empty"]:
            success = False
            error = "No implementation changes for this task"
        if success:
            result = _run_cmd([sys.executable, str(repo_root / ".orca/scripts/orca_reviewer_gate.py"), task_id],
                              cwd=str(repo_root), timeout=2100)
            print(result.stdout)
            success = result.returncode == 0
            error = result.stderr or "Reviewer did not finish successfully"
    except Exception as exc:
        error = f"{type(exc).__name__}: {exc}"
    if not success:
        save_status(repo_root, task_id, {"task_id": task_id, "attempt_id": task.get("attempt_id"),
                                         "status": "FAILED", "feedback": [error]})
        print(f"[orca_worker] {error}")
        sys.exit(1)


if __name__ == "__main__":
    main()
