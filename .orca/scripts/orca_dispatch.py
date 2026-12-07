#!/usr/bin/env python3
"""
orca_dispatch.py — Cross-platform asynchronous task dispatch engine.

Validates task JSON, resolves worker routes (Jev by default, frontier fallback),
and spawns detached worker runners on the current branch of this checkout. Workers run in dependency
order (subtasks[].depends_on); several run at once only when their `owns` globs are disjoint.

Usage:
    python orca_dispatch.py [--dry-run] [--resume] <task_json_path>
"""

from __future__ import annotations

import argparse
import re
import sys
import json
import subprocess
import threading
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from orca_common import (  # noqa: E402
    check_typesafe_sdk,
    create_agent_tab,
    record_terminal,
    unsettled_deliveries,
    file_lock, invoke_model_cli, validate_id, validate_schema, close_recorded_terminals, kill_pid, load_pids,
    current_branch,
    domain_for_role,
    find_repo_root,
    is_blender_role,
    load_json,
    main_project_worktree_id,
    prompt_digest,
    provider_fallbacks_config, validate_worker_route, usage_budget_config,
    reason_label,
    record_pid,
    require_primary_checkout,
    routing_config,
    save_status,
    spawn_detached,
    NO_WINDOW,
    write_json,
    checkout_snapshot,
    changes_since,
    verify_plan_approved,
)
from orca_budget import check_budget_freshness  # noqa: E402
import orca_store as store  # noqa: E402
from orca_liveness import liveness_config, sample_running  # noqa: E402
from orca_scheduler import Batch, owns_match, validate_dag  # noqa: E402
from orca_typesafe_router import decisions_from_jev, route_with_jev, select_cost_route, selected_worker_command  # noqa: E402

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def _validate_task_schema(task: dict, schema: dict, require_roles: bool) -> tuple[bool, str]:
    try:
        validate_schema(task, schema)
        validate_id(task["task_id"])
        ids = [validate_id(raw["id"]) for raw in task.get("subtasks", [])]
        if len(set(x.casefold() for x in ids)) != len(ids):
            raise ValueError("Duplicate slice IDs")
        for sid in ids or ["default"]:
            validate_id(f"{task['task_id']}__{sid}")
        validate_dag({raw["id"]: list(raw.get("depends_on", [])) for raw in task.get("subtasks", [])})
        return True, "Valid"
    except (ValueError, KeyError) as exc:
        return False, str(exc)


def _slug(value: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "_", value).strip("_")
    return cleaned or "slice"


def _assemble_child(
    parent: dict,
    slice_id: str,
    role: str,
    review_route: str | None,
    slice_prompt: str,
    extra: dict,
    routing_source: str,
    routing_reason: str | None = None,
    routing_detail: str | None = None,
    jev_confidence=None,
) -> dict:
    parent_id = parent["task_id"]
    original = parent.get("original_prompt") or parent.get("prompt") or ""
    child_id = f"{parent_id}__{_slug(slice_id)}"
    parent_branch = parent.get("worktree_branch", f"worker/{parent_id}")
    child = {
        "task_id": child_id,
        "parent_task_id": parent_id,
        "slice_id": slice_id,
        "domain": extra.get("domain") or domain_for_role(role),
        "target_model_role": role,
        "worktree_branch": f"{parent_branch}__{_slug(slice_id)}",
        "base_ref": extra.get("base_ref") or parent.get("base_ref", "HEAD"),
        "input_files": extra.get("input_files", parent.get("input_files", [])),
        "original_prompt": original,
        "slice_prompt": slice_prompt or "",
        "prompt": original,
        "requires_visual_qa": extra.get("requires_visual_qa", parent.get("requires_visual_qa", is_blender_role(role))),
        "review_route": review_route or extra.get("review_route") or parent.get("review_route") or "code_audit",
        "routing_source": routing_source,
        "routing_reason": routing_reason,
        "routing_reason_detail": routing_detail or (reason_label(routing_reason) if routing_reason else None),
        "jev_confidence": jev_confidence,
        "original_prompt_digest": prompt_digest(original),
    }
    if extra.get("frontier_model") or parent.get("frontier_model"):
        child["frontier_model"] = extra.get("frontier_model") or parent.get("frontier_model")
    handoff = extra.get("handoff")
    if handoff is None and not parent.get("subtasks"):
        handoff = parent.get("handoff")
    if handoff is not None:
        child["handoff"] = handoff
    child["shared_constraints"] = list(dict.fromkeys(
        parent.get("shared_constraints", []) + extra.get("shared_constraints", [])))
    unsliced = not parent.get("subtasks")
    if extra.get("depends_on"):
        child["depends_on"] = [f"{parent_id}__{_slug(dep)}" for dep in extra["depends_on"]]
    for key in ("owns", "gate"):
        value = extra.get(key) or (parent.get(key) if unsliced else None)
        if value:
            child[key] = list(value) if key == "owns" else dict(value)
    skills = extra.get("skills") if "skills" in extra else (parent.get("skills") if unsliced else None)
    if skills is not None:
        child["skills"] = list(skills)
    if extra.get("validation_command") or parent.get("validation_command"):
        child["validation_command"] = extra.get("validation_command") or parent.get("validation_command")
    return child


def _frontier_children(parent: dict, routing_reason: str | None = "config_frontier",
                       routing_detail: str | None = None) -> tuple[list[dict], list[dict]]:
    children, records = [], []
    slices = parent.get("subtasks") or [{"id": "default", "prompt": parent["prompt"],
                                        **({"handoff": parent["handoff"]} if "handoff" in parent else {})}]
    for raw in slices:
        role = raw.get("target_model_role") or parent.get("target_model_role")
        if not role:
            raise ValueError(f"Missing frontier role for slice {raw['id']}")
        child = _assemble_child(parent, raw["id"], role, raw.get("review_route"),
                                raw.get("prompt", ""), raw, "frontier", routing_reason, routing_detail)
        children.append(child)
        records.append({"id": raw["id"], "via": "frontier", "role": role,
                        "reason": routing_reason, "detail": routing_detail or reason_label(routing_reason)})
    return children, records


def _write_routing_report(
    repo_root: Path,
    parent: dict,
    requested: str,
    records: list[dict],
    sdk: dict,
    original: str,
) -> tuple[Path, Path]:
    vias = {r.get("via") for r in records if not r.get("skipped")}
    if not vias:
        overall = "none"
    elif vias == {"jev"}:
        overall = "jev"
    elif vias == {"frontier"}:
        overall = "frontier"
    else:
        overall = "mixed"

    why = None
    for rec in records:
        if rec.get("via") != "jev" and rec.get("detail"):
            why = rec["detail"]
            break

    digest = prompt_digest(original)
    report = {
        "task_id": parent["task_id"],
        "requested_backend": requested,
        "actual_backend": overall,
        "why_not_jev": why if overall != "jev" else None,
        "sdk": sdk,
        "original_prompt_digest": digest,
        "original_prompt": original,
        "slices": records,
    }
    json_path = repo_root / f".orca/tasks/{parent['task_id']}_routing.json"
    md_path = repo_root / f".orca/tasks/{parent['task_id']}_routing.md"
    write_json(json_path, report)

    lines = [
        f"# Routing report - `{parent['task_id']}`",
        "",
        f"- **Requested backend:** {requested}",
        f"- **Actual backend:** {overall}",
        f"- **TypeSafe SDK:** {'installed ' + str(sdk.get('version')) if sdk.get('installed') else 'NOT INSTALLED'} (`{sdk.get('python')}`)",
        f"- **TYPESAFE_API_KEY:** {'set' if sdk.get('api_key_present') else 'missing'}",
    ]
    if overall != "jev":
        lines.append(f"- **Why it did not go through Jev:** {why or reason_label(requested if requested != 'jev' else None)}")
    lines += [
        f"- **Original prompt:** {digest['bytes']} bytes, sha256 `{digest['sha256'][:12]}...` (verbatim below)",
        "",
        "## Slices",
    ]
    for rec in records:
        via = rec.get("via")
        role = rec.get("role") or "(none)"
        extra = ""
        if rec.get("jev_confidence") is not None:
            extra += f" confidence={rec['jev_confidence']}"
        if rec.get("skipped"):
            extra += " skipped"
        if rec.get("detail") and via != "jev":
            extra += f": {rec['detail']}"
        lines.append(f"- `{rec.get('id')}` -> `{role}` via **{via}**{extra}")
    lines += ["", "## Original task prompt (verbatim)", "", original, ""]
    md_path.write_text("\n".join(lines), encoding="utf-8")
    return json_path, md_path


def _resolve_frontier_roles(parent: dict, config: dict, repo_root: Path) -> dict:
    """Ask a frontier agent only when an explicit role is unavailable."""
    slices = parent.get("subtasks") or [{"id": "default", "prompt": parent["prompt"],
                                        **({"handoff": parent["handoff"]} if "handoff" in parent else {})}]
    if all(raw.get("target_model_role") or parent.get("target_model_role") for raw in slices):
        return parent
    output = repo_root / f".orca/tasks/{parent['task_id']}_frontier_routes.json"
    output.unlink(missing_ok=True)
    workers = [key for key in config.get("worker_routes", {}) if not key.startswith("reviewer_")
               and key not in ("utility", "blender_vision_qa", "blender_repair")]
    reviews = list(config.get("review_routes", {}))
    if not workers or not reviews:
        raise ValueError("Worker and review routes must be configured")
    schema = {"type": "array", "minItems": len(slices), "maxItems": len(slices), "items": {
        "type": "object", "required": ["id", "target_model_role", "review_route"],
        "properties": {"id": {"enum": [raw["id"] for raw in slices]},
                       "target_model_role": {"enum": workers}, "review_route": {"enum": reviews}}}}
    prompt = (f"Route this task; do not implement it or launch other agents.\\n"
              f"Task: {json.dumps(parent)}\\nWorkers: {json.dumps(workers)}\\n"
              f"Write JSON to {output} matching schema {json.dumps(schema)}.")
    frontier_model = parent.get("frontier_model")
    frontier_routes = config.get("frontier_routes") or {}
    frontier_route = (frontier_routes.get(frontier_model) if frontier_model else None) or config.get("frontier_route")
    route = config.get("frontier_router_route") or frontier_route or {"command": ["codex", "exec"]}
    code, _, error = invoke_model_cli(route, prompt, str(repo_root),
        repo_root / f".orca/tasks/{parent['task_id']}_router_prompt.md",
        task_id=parent["task_id"], tab_role="router")
    if code:
        raise ValueError(error or "Frontier routing failed")
    choices = load_json(output)
    validate_schema(choices, schema)
    by_id = {item["id"]: item for item in choices}
    if len(by_id) != len(slices):
        raise ValueError("Frontier routing omitted or duplicated a slice")
    resolved = dict(parent)
    resolved["subtasks"] = [{**raw, **by_id[raw["id"]]} for raw in slices]
    return resolved


def _route_children_unselected(parent: dict, config: dict, repo_root: Path):
    if routing_config(config)["backend"] == "frontier":
        return _frontier_children(_resolve_frontier_roles(parent, config, repo_root))
    payload = route_with_jev(parent, config, repo_root)
    if not payload.get("ok"):
        if routing_config(config)["fallback"] != "frontier":
            raise ValueError(payload.get("detail") or "Jev routing failed; fallback disabled")
        resolved = _resolve_frontier_roles(parent, config, repo_root)
        return _frontier_children(resolved, routing_reason=payload["reason"],
                                  routing_detail=payload.get("detail"))
    decisions = decisions_from_jev(payload, config, parent)
    children, records = [], []
    for dec in decisions:
        if dec.get("skip"):
            records.append({"id": dec["slice_id"], "via": "jev", "skipped": True,
                            "detail": "Jev chose none", "jev_confidence": dec.get("jev_confidence")})
            continue
        if dec.get("fallback"):
            if routing_config(config)["fallback"] != "frontier":
                raise ValueError("Untrusted Jev decision; fallback disabled")
            raw = dict(dec.get("slice_raw") or {})
            if not parent.get("subtasks") and "handoff" in parent:
                raw.setdefault("handoff", parent["handoff"])
            sliced = {**parent, "subtasks": [{"id": dec["slice_id"], "prompt": dec["slice_prompt"], **raw}]}
            resolved = _resolve_frontier_roles(sliced, config, repo_root)
            routed, report = _frontier_children(resolved, routing_reason=dec["routing_reason"])
            children.extend(routed)
            records.extend(report)
        else:
            child = _assemble_child(parent, dec["slice_id"], dec["target_model_role"],
                dec.get("review_route"), dec["slice_prompt"], dec.get("slice_raw", {}),
                "jev", jev_confidence=dec.get("jev_confidence"))
            answer = payload["choices"].get(f"capability.{dec['slice_id']}") or {}
            if config.get("model_policy"):
                confidence = answer.get("confidence")
                if (confidence is not None and float(confidence) >= payload["min_confidence"] and
                        answer.get("choice") in config["model_policy"]["capabilities"]):
                    child["jev_capability"] = answer["choice"]
            children.append(child)
            records.append({"id": dec["slice_id"], "via": "jev", "role": child["target_model_role"],
                            "jev_confidence": dec.get("jev_confidence")})
    return children, records


def _route_children(parent: dict, config: dict, repo_root: Path, *, task_size="large", unavailable=()):
    children, records = _route_children_unselected(parent, config, repo_root)
    if not config.get("model_policy"):
        return children, records
    for child, record in zip(children, (r for r in records if not r.get("skipped"))):
        capability = child.pop("jev_capability", None) or "critical"
        selection = select_cost_route(config["model_policy"], capability, config,
                                      task_size=task_size, unavailable=unavailable)
        child["model_capability"] = capability
        child["selected_worker_route"] = selected_worker_command(selection)
        child["model_task_size"] = task_size
        child["unavailable_providers"] = list(unavailable)
        record["model_selection"] = selection
        record["capability"] = capability
    return children, records


def _refresh_resume_selection(children, config, *, task_size=None, unavailable=None):
    """Re-select only when an operator supplies new run constraints."""
    if task_size is None and unavailable is None:
        return
    if not config.get("model_policy"):
        raise ValueError("Resume overrides require model_policy")
    for child in children:
        size = task_size or child.get("model_task_size") or "large"
        excluded = list(dict.fromkeys((child.get("unavailable_providers") or []) + (unavailable or [])))
        capability = child.get("model_capability") or "critical"
        selection = select_cost_route(config["model_policy"], capability, config,
                                      task_size=size, unavailable=excluded)
        child["model_capability"] = capability
        child["selected_worker_route"] = selected_worker_command(selection)
        child["model_task_size"] = size
        child["unavailable_providers"] = excluded


def _resume_children(repo_root: Path, supplied: dict) -> tuple[dict, list[dict]]:
    parent_id = supplied.get("parent_task_id") or supplied["task_id"]
    parent = load_json(repo_root / f".orca/tasks/{validate_id(parent_id)}.json")
    feedback_path = repo_root / f".orca/tasks/{parent_id}_frontier_verdict.json"
    feedback = load_json(feedback_path) if feedback_path.exists() else {}
    ids = ([supplied["task_id"]] if supplied.get("parent_task_id") and supplied["task_id"] != parent_id else
           feedback.get("retry_task_ids") or parent.get("child_task_ids") or [])
    allowed = parent.get("child_task_ids", [])
    if not ids or len(ids) != len(set(ids)) or any(cid not in allowed for cid in ids):
        raise ValueError("Resume must select existing children of this parent")
    children = []
    for cid in ids:
        child = load_json(repo_root / f".orca/tasks/{validate_id(cid)}.json")
        review_path = repo_root / f".orca/tasks/{cid}_review.json"
        review = load_json(review_path) if review_path.exists() else {}
        child["retry_feedback"] = {"user": feedback.get("feedback", []),
                                   "review": review.get("feedback", [])}
        children.append(child)
    for child in children:
        pending = unsettled_deliveries(repo_root, child["task_id"])
        if pending:
            where = ", ".join(f"{item['role']} tab {item['handle']} ({item['outcome'] or item['state']})"
                              for item in pending)
            raise ValueError(f"{child['task_id']} has an agent whose delivery is unsettled: {where}. It may still "
                             "be editing. Inspect it, then close the tab or run orca_cleanup.py <parent> --abort "
                             "before resuming.")
    return parent, children


# Opening the confirmation tab waits for the agent to become ready (up to NATIVE_READY_TIMEOUT_MS + NATIVE_READY_RETRY_MS)
# and then for its turn to start (NATIVE_SUBMIT_DEADLINE_S). The launcher must be allowed to outlast all of that, or a
# slow agent start marks a finished batch FAILED.
INTAKE_TIMEOUT_S = 900


def _run_child(repo_root: Path, task: dict, resume: bool) -> bool:
    """Run one child's worker runner to a terminal status. True when it reached READY_FOR_FRONTIER."""
    tid = validate_id(task["task_id"])
    task_path = repo_root / f".orca/tasks/{tid}.json"
    write_json(task_path, task)
    if not resume:
        (repo_root / f".orca/tasks/{tid}_baseline.json").unlink(missing_ok=True)
    status = repo_root / f".orca/tasks/{tid}_status.json"
    save_status(repo_root, tid, {"task_id": tid, "attempt_id": task["attempt_id"], "status": "RUNNING"})
    try:
        with (repo_root / f".orca/tasks/{tid}.log").open("w", encoding="utf-8") as log:
            proc = subprocess.Popen([sys.executable, str(repo_root / ".orca/scripts/orca_worker_runner.py"),
                                     "--task", str(task_path)], cwd=repo_root, stdout=log,
                                    stderr=subprocess.STDOUT, **NO_WINDOW)
            record_pid(repo_root, tid, "worker", proc.pid)
            exit_code = proc.wait(timeout=14400)
        result = load_json(status)
        terminal_status = result.get("status")
        if (result.get("attempt_id") != task["attempt_id"] or
            terminal_status not in ("FAILED", "READY_FOR_FRONTIER", "USAGE_LIMITED") or
            (exit_code and terminal_status == "READY_FOR_FRONTIER")):
            raise RuntimeError(f"Worker exited {exit_code} without a completed result")
        # The runner process wrote this file itself; make sure the state store agrees with what it said.
        store.upsert_task(repo_root, tid, status=terminal_status, attempt_id=result.get("attempt_id"))
        return terminal_status == "READY_FOR_FRONTIER"
    except Exception as exc:
        close_recorded_terminals(repo_root, tid)
        kill_pid(load_pids(repo_root, tid).get("worker"))
        save_status(repo_root, tid, {"task_id": tid, "attempt_id": task["attempt_id"],
                                     "status": "FAILED", "feedback": [str(exc)]})
        return False


def _gate_resolution(repo_root: Path, parent_id: str):
    """Scheduler callback: None while a task's decision gate is open, otherwise the decision text."""
    def resolution(task: dict):
        gate = task.get("gate")
        if not gate:
            return ""
        gate_id = store.ensure_gate(repo_root, parent_id, task["task_id"], gate["question"], gate.get("options"))
        found = store.get_gate(repo_root, gate_id)
        if found["status"] != "resolved":
            return None
        task["gate_decision"] = found["resolution"]
        return found["resolution"]
    return resolution


class _Monitor:
    """Samples the tabs of running workers so stalls are reported while the batch is still running."""

    def __init__(self, repo_root: Path, parent_id: str, task_ids: list[str], cfg: dict):
        self.args, self.cfg, self.stop_event = (repo_root, parent_id, task_ids), cfg, threading.Event()
        self.thread = threading.Thread(target=self._loop, daemon=True)

    def _loop(self) -> None:
        while not self.stop_event.wait(float(self.cfg["interval_s"])):
            try:
                sample_running(*self.args, self.cfg)
            except Exception as exc:  # noqa: BLE001 - monitoring must never fail the batch
                print(f"[orca_batch] Liveness sample failed: {exc}")

    def start(self) -> None:
        if self.cfg["enabled"]:
            self.thread.start()

    def stop(self) -> None:
        self.stop_event.set()
        if self.thread.is_alive():
            self.thread.join(timeout=10)


def _record_unattributed(repo_root: Path, job: dict, before: dict) -> None:
    """Edits made during a parallel batch that no worker owns or reported: shown to the confirmation session."""
    children = job["children"]
    changed = changes_since(repo_root, before, checkout_snapshot(repo_root))["paths"]
    reported = set()
    for child in children:
        path = repo_root / f".orca/tasks/{child['task_id']}_changes.json"
        if path.exists():
            reported.update(load_json(path).get("paths", []))
    owners = [child["owns"] for child in children if child.get("owns")]
    stray = [p for p in changed if p not in reported and not any(owns_match(p, owns) for owns in owners)]
    write_json(repo_root / f".orca/tasks/{job['parent_id']}_unattributed.json",
               {"attempt_id": job["id"], "paths": stray})
    if stray:
        print(f"[orca_batch] {len(stray)} changed path(s) belong to no worker; see {job['parent_id']}_unattributed.json")


def _run_batch(repo_root: Path, job: dict) -> None:
    """Run the batch's tasks by dependency (in parallel where `owns` allow), then notify exactly once."""
    parent_id = job["parent_id"]
    cancel = repo_root / f".orca/tasks/{parent_id}_cancel"
    status_path = repo_root / f".orca/tasks/{parent_id}_status.json"
    try:
        with file_lock(repo_root / ".orca/tasks/checkout.lock", timeout=7200):
            if cancel.exists():
                return
            if status_path.exists():
                state = load_json(status_path)
                if state.get("attempt_id") != job["id"] or state.get("status") != "QUEUED":
                    return
            save_status(repo_root, parent_id, {"task_id": parent_id, "status": "RUNNING", "attempt_id": job["id"]})
            config_path = repo_root / ".orca/config/orchestrator_config.json"
            config = load_json(config_path) if config_path.exists() else {}
            max_parallel = (config.get("parallel") or {}).get("max_workers", 3)
            if type(max_parallel) is not int or max_parallel < 1:
                raise ValueError("parallel.max_workers must be a positive integer")
            children = job["children"]
            before = checkout_snapshot(repo_root) if any(c.get("owns") for c in children) else None
            monitor = _Monitor(repo_root, parent_id, [c["task_id"] for c in children], liveness_config(config))
            announced = {"gates": None, "tab": False}

            def open_decision_tab() -> None:
                """The user is not watching the batch, so the first pending decision opens a tab that asks for it."""
                if announced["tab"] or not (config.get("gates") or {}).get("open_tab", True):
                    return
                announced["tab"] = True
                try:
                    argv = [sys.executable, str(repo_root / ".orca/scripts/orca_ops.py"), "answer", "--parent", parent_id]
                    record_terminal(repo_root, parent_id, "decisions",
                                    create_agent_tab(repo_root, f"decisions {parent_id}", argv, report_exit=False))
                except Exception as exc:  # noqa: BLE001 - a missing tab must not stop the batch; the banner says how
                    print(f"[orca_batch] Could not open the decision tab: {exc}")

            def tick(running: list[str]) -> None:
                pending = len(store.gates(repo_root, parent_id=parent_id, status="pending"))
                if pending == announced["gates"] or cancel.exists():
                    return
                announced["gates"] = pending
                save_status(repo_root, parent_id, {"task_id": parent_id, "status": "RUNNING",
                                                   "attempt_id": job["id"], "pending_gates": pending})
                if pending:
                    print(f"[orca_batch] {pending} decision(s) waiting: python .orca/scripts/orca_ops.py gates")
                    open_decision_tab()

            def skip(task: dict, reason: str) -> None:
                save_status(repo_root, task["task_id"], {"task_id": task["task_id"], "attempt_id": task.get("attempt_id"),
                                                         "status": "FAILED", "feedback": [reason]})

            monitor.start()
            try:
                Batch(children, max_parallel=max_parallel, is_cancelled=cancel.exists,
                      run_task=lambda task: _run_child(repo_root, task, job["resume"]),
                      gate_resolution=_gate_resolution(repo_root, parent_id), on_skip=skip, on_tick=tick).run()
            finally:
                monitor.stop()
            if cancel.exists():
                return
            if before is not None:
                _record_unattributed(repo_root, job, before)
            # Keep dispatch from replacing manifests while intake reads this attempt.
            with file_lock(repo_root / ".orca/tasks/dispatch.lock"):
                intake_cmd = [sys.executable, str(repo_root / ".orca/scripts/orca_frontier_intake.py"), parent_id]
                if config.get("launch_confirmation_tab", False):
                    intake_cmd.append("--launch")
                result = subprocess.run(intake_cmd, cwd=repo_root, timeout=INTAKE_TIMEOUT_S, **NO_WINDOW)
                if result.returncode:
                    raise RuntimeError("Could not generate confirmation intake")
                save_status(repo_root, parent_id, {"task_id": parent_id, "attempt_id": job["id"],
                                                   "status": "READY_FOR_FRONTIER"})
    except Exception as exc:
        save_status(repo_root, parent_id, {"task_id": parent_id, "attempt_id": job["id"],
                                           "status": "FAILED", "feedback": [str(exc)]})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("task_json", nargs="?")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--task-size", choices=("short", "medium", "large"))
    parser.add_argument("--unavailable", action="append", choices=("codex", "claude", "agy"))
    parser.add_argument("--check-sdk", action="store_true")
    parser.add_argument("--run-batch", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.check_sdk:
        print(json.dumps(check_typesafe_sdk(), indent=2))
        return
    repo_root = find_repo_root()
    require_primary_checkout(repo_root)
    if args.run_batch:
        _run_batch(repo_root, load_json(Path(args.run_batch)))
        return
    if not args.task_json:
        parser.error("task_json is required")
    task_path = Path(args.task_json).resolve()
    supplied = load_json(task_path)
    config = load_json(repo_root / ".orca/config/orchestrator_config.json")
    schema = load_json(repo_root / ".orca/schemas/task_contract.schema.json")
    valid, reason = _validate_task_schema(supplied, schema, require_roles=False)
    if not valid:
        raise ValueError(reason)
    if not supplied["prompt"].strip():
        raise ValueError("Empty task prompt")
    if routing_config(config)["backend"] not in ("jev", "frontier"):
        raise ValueError("Unknown routing backend")
    provider_fallbacks_config(config)
    usage_budget_config(config)
    budget_ok, budget_info = check_budget_freshness(config)
    if not budget_ok:
        raise ValueError(
            f"Usage budget freshness check failed (stale={budget_info['stale']}, "
            f"missing={budget_info['missing']}); refresh with orca_budget.py before dispatching."
        )
    for name in config.get("required_skills", []):
        if not (repo_root / config.get("skills_dir", ".agents/skills") / name / "SKILL.md").is_file():
            raise ValueError(f"Required skill is missing: {name}")
    if args.dry_run:
        print("DRY RUN PASSED: schema and local requirements valid; routing and agents were not executed.")
        return
    verify_plan_approved(repo_root, validate_id(supplied["task_id"]))
    main_project_worktree_id(repo_root)
    with file_lock(repo_root / ".orca/tasks/dispatch.lock"):
        if args.resume:
            parent, children = _resume_children(repo_root, supplied)
            _refresh_resume_selection(children, config, task_size=args.task_size, unavailable=args.unavailable)
        else:
            parent = supplied
            parent["original_prompt"] = parent.get("original_prompt") or parent["prompt"]
            children = []
        parent_id = validate_id(parent["task_id"])
        parent_status = repo_root / f".orca/tasks/{parent_id}_status.json"
        if parent_status.exists() and load_json(parent_status).get("status") in ("QUEUED", "RUNNING"):
            raise ValueError("This parent is already queued/running; abort it before redispatch")
        if not args.resume:
            if (repo_root / f".orca/tasks/{parent_id}.json").exists() and parent.get("child_task_ids"):
                raise ValueError("Task already dispatched; use --resume")
            children, records = _route_children(parent, config, repo_root, task_size=args.task_size or "large", unavailable=args.unavailable or [])
            if not children:
                raise ValueError("No workers selected")
            present = {child["task_id"] for child in children}
            for child in children:  # a slice Jev skipped cannot block its dependents
                if child.get("depends_on"):
                    child["depends_on"] = [dep for dep in child["depends_on"] if dep in present]
            _, report = _write_routing_report(repo_root, parent, routing_config(config)["backend"],
                                              records, check_typesafe_sdk(), parent["original_prompt"])
            parent["child_task_ids"] = [child["task_id"] for child in children]
            parent["routing_report"] = str(report)
        for child in children:
            validate_id(child["task_id"])
            if child["target_model_role"] not in config.get("worker_routes", {}):
                raise ValueError(f"Unconfigured worker route: {child['target_model_role']}")
            validate_worker_route(child.get("selected_worker_route") or config["worker_routes"][child["target_model_role"]], config,
                                  task_size=child.get("model_task_size"),
                                  enforce_short=bool(child.get("selected_worker_route")))
            if child["review_route"] not in config.get("review_routes", {}):
                raise ValueError(f"Unconfigured review route: {child['review_route']}")
            child["checkout_branch"] = current_branch(repo_root)
            child["attempt_id"] = uuid.uuid4().hex
            write_json(repo_root / f".orca/tasks/{child['task_id']}.json", child)
            save_status(repo_root, child["task_id"],
                        {"task_id": child["task_id"], "attempt_id": child["attempt_id"], "status": "QUEUED"})
            store.upsert_task(repo_root, child["task_id"], parent_id=parent_id,
                              deps=child.get("depends_on") or [], owns=child.get("owns") or [])
        job = {"id": uuid.uuid4().hex, "parent_id": parent_id, "children": children, "resume": args.resume}
        job_path = repo_root / f".orca/tasks/{parent_id}_batch_{job['id']}.json"
        write_json(job_path, job)
        write_json(repo_root / f".orca/tasks/{parent_id}.json", parent)
        (repo_root / f".orca/tasks/{parent_id}_cancel").unlink(missing_ok=True)
        save_status(repo_root, parent_id, {"task_id": parent_id, "attempt_id": job["id"], "status": "QUEUED"})
        try:
            proc = spawn_detached([sys.executable, str(Path(__file__).resolve()), "--run-batch", str(job_path)],
                                  str(repo_root), repo_root / f".orca/tasks/{parent_id}_batch.log")
            record_pid(repo_root, parent_id, "batch", proc.pid)
        except Exception as exc:
            save_status(repo_root, parent_id, {"task_id": parent_id, "status": "FAILED", "feedback": [str(exc)]})
            raise
    print(f"Queued {len(children)} worker(s) on the current checkout: dependency order, parallel only where "
          f"`owns` are disjoint. Supervisor PID {proc.pid}.")
    print(f"Routing report: .orca/tasks/{parent_id}_routing.md")


if __name__ == "__main__":
    main()
