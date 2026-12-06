#!/usr/bin/env python3
"""
orca_typesafe_router.py — Jev routing via the official TypeSafe Python SDK.

One system_one() call with Choice questions whose criteria are worker_routes
and review_routes. Returns spawn decisions; never guesses unity_csharp.

Install: typesafe-sdk from https://github.com/typesafe-ai/typesafe-sdk-python
"""

from __future__ import annotations

import argparse
import json
import shlex
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from orca_common import (  # noqa: E402
    get_api_key,
    implementation_worker_keys,
    reason_label,
    review_choice_criteria,
    routing_config,
    worker_choice_criteria,
    write_json,
)

from check_model_updates import FALLBACK_FAMILIES, resolve_fallback_model
from orca_common import usage_budget_config, validate_worker_route

NONE_CHOICE = "none"


def _slice_list(parent_task: dict) -> list[dict]:
    subtasks = parent_task.get("subtasks")
    if isinstance(subtasks, list) and subtasks:
        slices = []
        for i, raw in enumerate(subtasks):
            if isinstance(raw, dict):
                sid = str(raw.get("id") or f"slice{i}")
                prompt = raw.get("prompt") or raw.get("handoff", {}).get("objective") or parent_task.get("prompt", "")
                slices.append({"id": sid, "prompt": prompt, "raw": raw})
            else:
                slices.append({"id": f"slice{i}", "prompt": str(raw), "raw": {}})
        return slices
    return [{"id": "default", "prompt": parent_task.get("prompt", ""), "raw": {}}]


def _serialize_response(result) -> dict:
    payload = {"choices": {}}
    choices = getattr(result, "choices", None) or {}
    for qid, answer in choices.items():
        payload["choices"][qid] = {
            "choice": getattr(answer, "choice", None),
            "confidence": getattr(answer, "confidence", None),
            "probabilities": getattr(answer, "probabilities", None),
        }
    if hasattr(result, "request_id"):
        payload["request_id"] = result.request_id
    return payload


def _fallback(persist_path: Path, reason: str, detail: str | None = None, extra: dict | None = None) -> dict:
    message = reason_label(reason, detail)
    print(f"[orca_router] Jev not used: {message}")
    payload = {"status": "fallback", "ok": False, "reason": reason, "detail": detail or message}
    if extra:
        payload.update(extra)
    write_json(persist_path, payload)
    return {"ok": False, "reason": reason, "detail": detail or message}


def route_with_jev(parent_task: dict, config: dict, repo_root: Path) -> dict:
    """
    Ask Jev to pick worker/review routes.
    Always returns a dict with ok=True/False so dispatch can explain the path.
    """
    routing = routing_config(config)
    parent_id = parent_task.get("task_id", "unknown")
    persist_path = repo_root / f".orca/tasks/{parent_id}_route.json"

    api_key = get_api_key("TYPESAFE_API_KEY")
    if not api_key:
        return _fallback(persist_path, "missing_api_key")

    try:
        from typesafe_sdk import Choice, TypeSafeClient
        try:
            from typesafe_sdk import TypeSafeAPIError
        except ImportError:
            TypeSafeAPIError = Exception
    except ImportError as exc:
        print("[orca_router] Install from https://github.com/typesafe-ai/typesafe-sdk-python")
        return _fallback(persist_path, "sdk_import_failed", str(exc))

    worker_criteria = worker_choice_criteria(config)
    review_criteria = review_choice_criteria(config)
    if len(worker_criteria) <= 1:
        return _fallback(persist_path, "empty_worker_routes")

    slices = _slice_list(parent_task)
    questions = {}
    original = parent_task.get("original_prompt") or parent_task.get("prompt", "")
    state = {
        "task": {
            "prompt": original,
            "input_files": parent_task.get("input_files", []),
            "slices": [{"id": s["id"], "prompt": s["prompt"],
                        **({"handoff": s["raw"]["handoff"]} if "handoff" in s["raw"] else {})} for s in slices],
        }
    }

    for sl in slices:
        questions[f"worker.{sl['id']}"] = Choice(
            instructions=(
                f"Which worker_routes key should implement slice `{sl['id']}`? "
                "The full original prompt is in state `task.prompt`. "
                f"Read state task.slices entry with id {sl['id']}."
            ),
            criteria=worker_criteria,
        )
        if config.get("model_policy"):
            questions[f"capability.{sl['id']}"] = Choice(
                instructions=(f"Classify the capability needed to do slice `{sl['id']}` well on the first attempt. "
                              "Consider ambiguity, consequences of errors, and retry risk."),
                criteria={k: v["description"] for k, v in config["model_policy"]["capabilities"].items()},
            )
        questions[f"reviewer.{sl['id']}"] = Choice(
            instructions=(
                f"Which review_routes key should audit slice `{sl['id']}`? "
                "The full original prompt is in state `task.prompt`. "
                f"Read state task.slices entry with id {sl['id']}."
            ),
            criteria=review_criteria,
        )

    request_record = {
        "model": routing["jev_model"],
        "state": state,
        "question_ids": list(questions.keys()),
        "worker_criteria_keys": list(worker_criteria.keys()),
        "review_criteria_keys": list(review_criteria.keys()),
    }

    try:
        with TypeSafeClient(api_key=api_key, model=routing["jev_model"]) as client:
            result = client.system_one(state, questions)
    except TypeSafeAPIError as exc:
        return _fallback(persist_path, "api_error", str(exc), {"request": request_record})
    except Exception as exc:
        return _fallback(persist_path, "call_failed", str(exc), {"request": request_record})

    serialized = _serialize_response(result)
    write_json(persist_path, {"status": "ok", "ok": True, "request": request_record, "response": serialized})
    print(f"[orca_router] Jev answered. Persisted {persist_path}")
    return {
        "ok": True,
        "slices": slices,
        "choices": serialized.get("choices", {}),
        "min_confidence": routing["min_confidence"],
    }


def decisions_from_jev(jev_payload: dict, config: dict, parent_task: dict) -> list[dict]:
    """Turn Jev Choice answers into spawn decisions. Low-confidence slices get fallback=True."""
    valid_workers = set(implementation_worker_keys(config)) | {NONE_CHOICE}
    valid_reviews = set((config.get("review_routes") or {}).keys()) or {"code_audit", "architecture_audit"}
    min_conf = float(jev_payload["min_confidence"])
    decisions = []
    for sl in jev_payload["slices"]:
        w_id = f"worker.{sl['id']}"
        r_id = f"reviewer.{sl['id']}"
        w_ans = jev_payload["choices"].get(w_id) or {}
        r_ans = jev_payload["choices"].get(r_id) or {}
        choice = w_ans.get("choice")
        confidence = w_ans.get("confidence")
        review_choice = r_ans.get("choice")
        review_conf = r_ans.get("confidence")

        worker_ok = (
            choice in valid_workers
            and choice != NONE_CHOICE
            and confidence is not None
            and float(confidence) >= min_conf
        )
        review_ok = (
            review_choice in valid_reviews
            and review_conf is not None
            and float(review_conf) >= min_conf
        )

        if choice == NONE_CHOICE and confidence is not None and float(confidence) >= min_conf:
            print(f"[orca_router] Slice `{sl['id']}`: Jev chose none — no worker for this slice.")
            decisions.append({
                "slice_id": sl["id"],
                "slice_prompt": sl["prompt"],
                "slice_raw": sl.get("raw") or {},
                "skip": True,
                "routing_source": "jev",
                "routing_reason": None,
                "jev_choice": NONE_CHOICE,
                "jev_confidence": confidence,
            })
            continue

        if not worker_ok:
            print(
                f"[orca_router] Slice `{sl['id']}`: Jev worker choice untrusted "
                f"(choice={choice!r} confidence={confidence}). Fallback to frontier."
            )
            decisions.append({
                "slice_id": sl["id"],
                "slice_prompt": sl["prompt"],
                "slice_raw": sl.get("raw") or {},
                "fallback": True,
                "routing_source": "frontier",
                "routing_reason": "low_confidence" if choice in valid_workers else "invalid_choice",
                "jev_choice": choice,
                "jev_confidence": confidence,
                "jev_probabilities": w_ans.get("probabilities"),
            })
            continue

        review_route = review_choice if review_ok else None
        if not review_ok:
            print(
                f"[orca_router] Slice `{sl['id']}`: reviewer choice untrusted "
                f"(choice={review_choice!r} confidence={review_conf}). "
                "Worker route kept; review_route falls back if the parent/slice has one."
            )

        decisions.append({
            "slice_id": sl["id"],
            "slice_prompt": sl["prompt"],
            "slice_raw": sl.get("raw") or {},
            "fallback": False,
            "routing_source": "jev",
            "routing_reason": None,
            "target_model_role": choice,
            "review_route": review_route,
            "jev_confidence": confidence,
            "jev_probabilities": w_ans.get("probabilities"),
        })
    return decisions


def select_cost_route(policy, capability, config, *, task_size, unavailable=(), resolver=resolve_fallback_model):
    """Select the viable candidate with the lowest weekly usage (or lowest 5h usage when all are <70% weekly)."""
    if task_size not in ("short", "medium", "large"):
        raise ValueError("A task size is required for cost selection")
    levels = policy.get("capabilities", {})
    if capability not in levels:
        raise ValueError("Unknown capability classification")
    budgets = usage_budget_config(config)
    viable = []
    for idx, candidate in enumerate(levels[capability]["candidates"]):
        provider, row, effort = candidate["provider"], candidate["row"], candidate["effort"]
        if provider not in ("codex", "claude", "agy") or row not in FALLBACK_FAMILIES:
            raise ValueError("Invalid model policy candidate")
        if provider in unavailable:
            continue
        budget = budgets.get(provider)
        if budget and (
            budget["weekly_used_percent"] >= 100
            or (budget.get("five_hour_used_percent") is not None and budget["five_hour_used_percent"] >= 100)
            or (budget["short_tasks_only"] and task_size != "short")
        ):
            continue
        family = FALLBACK_FAMILIES[row][provider]
        resolved = resolver(provider, family, effort)
        if not resolved or resolved[1] != effort or "astra" in resolved[0].lower():
            continue
        model = resolved[0]
        route = {"command": [provider, "--model", model], "reasoning_effort": effort}
        validate_worker_route(route, config, task_size=task_size, enforce_short=True)
        viable.append((idx, provider, budget, {
            "agent": "antigravity" if provider == "agy" else provider,
            "model": model, "effort": effort, "row": row, "catalog_source": resolved[2],
        }))
    if not viable:
        raise ValueError("No available model satisfies the classified capability and usage policy")

    known_weekly = [b["weekly_used_percent"] for _, _, b, _ in viable if b is not None]
    all_under_70 = bool(known_weekly) and len(known_weekly) == len(viable) and all(w < 70 for w in known_weekly)
    has_5h = any(b is not None and b.get("five_hour_used_percent") is not None for _, _, b, _ in viable)
    from datetime import date as _date
    today = _date.today()

    def _daily_headroom(b):
        if b is None:
            return -1.0
        try:
            reset = _date.fromisoformat(b["weekly_resets_on"])
            days_left = min(7, max(1, (reset - today).days + 1))
        except (KeyError, TypeError, ValueError):
            days_left = 7
        return (100.0 - float(b["weekly_used_percent"])) / days_left

    def _rank(item):
        idx, _, b, _ = item
        w = float(b["weekly_used_percent"]) if b is not None else 101.0
        fh = float(b["five_hour_used_percent"]) if (b is not None and b.get("five_hour_used_percent") is not None) else 101.0
        five_hour_hot = (b is not None and b.get("five_hour_used_percent") is not None and fh >= 85.0)
        headroom = _daily_headroom(b)
        if all_under_70 and has_5h:
            # All <70% weekly: pick lowest 5h usage (5% band), then higher daily headroom, then lower weekly.
            return (five_hour_hot, int(fh // 5), -int(headroom // 2), w, idx)
        if b is None:
            return (False, 101, 101.0, 101.0, idx)
        # Any >=70% weekly: avoid >=85% 5h windows, pick highest daily headroom (2%/day band), break near-ties by 5h.
        return (five_hour_hot, -int(headroom // 2), fh if has_5h else 0.0, w, idx)

    return min(viable, key=_rank)[3]


def selected_worker_command(selection):
    """Translate a selected native model into an equivalent legacy worker command."""
    agent, model, effort = selection["agent"], selection["model"], selection["effort"]
    commands = {"codex": ["codex", "exec", "-m", model, "-c", f"model_reasoning_effort={effort}"],
                "claude": ["claude", "-p", "--model", model],
                "antigravity": ["agy", "--model", model]}
    return {"command": commands[agent], "reasoning_effort": effort}


def _parse_route_flags(route_entry: dict | str | None) -> dict:
    """Translate a worker_routes / review_routes entry into Orca worker-start flags."""
    if not route_entry:
        return {}
    cmd = route_entry.get("command", "") if isinstance(route_entry, dict) else str(route_entry)
    effort = route_entry.get("reasoning_effort") if isinstance(route_entry, dict) else None
    parts = shlex.split(cmd, posix=(sys.platform != "win32"))
    if not parts:
        return {}

    cli = Path(parts[0]).stem.lower()
    agent = {"agy": "antigravity", "claude": "claude", "codex": "codex"}.get(cli, cli)
    model = None
    for i, tok in enumerate(parts):
        if tok in ("--model", "-m") and i + 1 < len(parts):
            model = parts[i + 1]
        elif tok.startswith("--model="):
            model = tok.split("=", 1)[1]
        elif tok.startswith("model_reasoning_effort="):
            effort = tok.split("=", 1)[1]

    return {"agent": agent, "model": model, "effort": effort, "command": cmd}


def _find_repo_root(start: Path) -> Path:
    for p in [start, *start.parents]:
        if (p / ".orca" / "config" / "orchestrator_config.json").is_file():
            return p
    return start


def main() -> int:
    parser = argparse.ArgumentParser(description="Route tasks via Jev using orchestrator_config.json.")
    parser.add_argument("--prompt", default="", help="Task prompt (or parent prompt when --slice is used).")
    parser.add_argument("--slice", action="append", default=[], help="Slice in id=prompt form (repeatable).")
    parser.add_argument("--task-file", help="Optional task JSON file matching the parent task contract.")
    parser.add_argument("--task-id", help="Optional task_id for persisted route record.")
    parser.add_argument("--json", action="store_true", help="Print machine-readable JSON output.")
    parser.add_argument("--task-size", choices=("short", "medium", "large"), default="large")
    parser.add_argument("--confirmed-capability", help="Coordinator-confirmed capability for Jev fallback.")
    parser.add_argument("--unavailable", action="append", choices=("codex", "claude", "agy"), default=[],
                        help="Provider unavailable for this run; repeat as needed.")
    args = parser.parse_args()

    repo_root = _find_repo_root(Path.cwd())
    config_path = repo_root / ".orca" / "config" / "orchestrator_config.json"
    config = json.loads(config_path.read_text(encoding="utf-8"))
    if config.get("usage_budget"):
        try:
            import orca_budget
            orca_budget.cmd_auto_reset(config_path)
            config = json.loads(config_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001 - auto-reset is best-effort
            pass

    if args.confirmed_capability:
        try:
            selection = select_cost_route(config["model_policy"], args.confirmed_capability, config,
                                          task_size=args.task_size, unavailable=args.unavailable)
        except (ValueError, KeyError, TypeError) as exc:
            print(json.dumps({"ok": False, "reason": str(exc)}) if args.json else str(exc))
            return 1
        out = {"ok": True, "source": "coordinator_confirmed", "capability": args.confirmed_capability,
               "route": selection}
        print(json.dumps(out, indent=2) if args.json else str(out))
        return 0

    if args.task_file:
        parent_task = json.loads(Path(args.task_file).read_text(encoding="utf-8"))
    else:
        subtasks = []
        for raw in args.slice:
            sid, sep, sprompt = raw.partition("=")
            if not sep or not sid.strip():
                raise SystemExit(f"Invalid --slice {raw!r}; expected id=prompt")
            subtasks.append({"id": sid.strip(), "prompt": sprompt.strip()})
        parent_task = {
            "task_id": args.task_id or f"jev_route_{datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')}",
            "prompt": args.prompt,
            **({"subtasks": subtasks} if subtasks else {}),
        }

    routing = routing_config(config)
    if routing["backend"] != "jev":
        out = {"ok": False, "reason": "config_frontier", "detail": "routing.backend is not jev", "decisions": []}
        print(json.dumps(out, indent=2) if args.json else "[orca_router] routing.backend is not jev")
        return 1

    payload = route_with_jev(parent_task, config, repo_root)
    if not payload.get("ok"):
        out = {"ok": False, "reason": payload.get("reason"), "detail": payload.get("detail"), "decisions": []}
        print(json.dumps(out, indent=2) if args.json else f"[orca_router] fallback: {payload.get('detail')}")
        return 1

    worker_routes = config.get("worker_routes") or {}
    decisions = decisions_from_jev(payload, config, parent_task)
    for dec in decisions:
        role = dec.get("target_model_role")
        if role and role in worker_routes:
            dec["route"] = _parse_route_flags(worker_routes[role])
            if config.get("model_policy"):
                answer = payload["choices"].get(f"capability.{dec['slice_id']}") or {}
                confidence = answer.get("confidence")
                try:
                    choice = answer.get("choice")
                    if (confidence is None or float(confidence) < payload["min_confidence"] or
                            choice not in config["model_policy"]["capabilities"]):
                        choice = "critical"
                    dec["capability"] = choice
                    dec["route"] = select_cost_route(config["model_policy"], dec["capability"], config,
                                                     task_size=args.task_size, unavailable=args.unavailable)
                except (ValueError, KeyError, TypeError) as exc:
                    dec["route"] = {}
                    dec["fallback"] = True
                    dec["routing_reason"] = str(exc)
                    dec["selection_failed"] = True

    out = {"ok": not any(d.get("selection_failed") for d in decisions), "task_id": parent_task.get("task_id"), "decisions": decisions}
    if args.json:
        print(json.dumps(out, indent=2))
    else:
        for dec in decisions:
            r = dec.get("route") or {}
            print(f"{dec['slice_id']}: role={dec.get('target_model_role')} agent={r.get('agent')} model={r.get('model')} effort={r.get('effort')} conf={dec.get('jev_confidence')}")
    return 0 if out["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
