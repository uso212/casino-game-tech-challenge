#!/usr/bin/env python3
"""
orca_frontier_intake.py — Frontier intake synthesizer.

Prints a minimal-token payload for the confirmation session. With --launch,
writes a frontier prompt file, opens a Codex or Claude tab in the main project
Orca workspace and types the prompt into it (a pointer to the file when it is too
long for one send). That tab stays open until the user finishes the task and
cleanup runs.

Usage:
    python orca_frontier_intake.py <task_id>
    python orca_frontier_intake.py <task_id> --launch
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import orca_store as store  # noqa: E402
from orca_common import (  # noqa: E402
    file_lock, validate_id, write_json,
    create_agent_tab,
    current_branch,
    find_repo_root,
    frontier_route_command,
    load_json,
    OrcaTabError,
    close_terminal,
    rename_terminal,
    delivery_path,
    NATIVE_SUBMIT_WAIT_S,
    delivery_text,
    observe_turn_start,
    prompt_digest,
    native_agent_argv,
    open_native_agent,
    unsettled_deliveries,
    record_terminal,
    write_prompt_file,
)

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def _intake_for_task(repo_root: Path, task_id: str) -> str | None:
    task_json_path = repo_root / f".orca/tasks/{task_id}.json"
    review_json_path = repo_root / f".orca/tasks/{task_id}_review.json"
    status_json_path = repo_root / f".orca/tasks/{task_id}_status.json"

    if not task_json_path.exists():
        return None

    task = load_json(task_json_path)
    review = load_json(review_json_path) if review_json_path.exists() else {}
    if review.get("attempt_id") != task.get("attempt_id"):
        review = {}
    status_data = load_json(status_json_path) if status_json_path.exists() else {}

    branch = task.get("checkout_branch") or current_branch(repo_root)
    domain = task.get("domain", "unknown")
    role = task.get("target_model_role", "unknown")
    prompt = task.get("prompt", "")
    if len(prompt) > 400:
        prompt = prompt[:400] + "... [truncated]"

    review_status = (status_data.get("status") if status_data.get("status") in ("FAILED", "USAGE_LIMITED") else
                     review.get("status") or status_data.get("review_status", "UNKNOWN"))
    gc_detected = review.get("gc_allocations_detected", "NOT REVIEWED")
    transform_ok = review.get("transform_compliant", "NOT REVIEWED")
    visual_qa = review.get("visual_qa_passed", "NOT REVIEWED")
    feedback_items = review.get("feedback", []) + status_data.get("feedback", [])
    feedback_str = "\n".join(f"  - {f}" for f in feedback_items) if feedback_items else "  (none)"

    changes_path = repo_root / f".orca/tasks/{task_id}_changes.json"
    changes = load_json(changes_path) if changes_path.exists() else {}
    if changes.get("attempt_id") != task.get("attempt_id"):
        changes = {}
    diff_files = "\n".join(changes.get("paths", [])) or "(none)"

    via = task.get("routing_source") or "unknown"
    why = task.get("routing_reason_detail") or task.get("routing_reason")
    original = task.get("original_prompt") or task.get("prompt") or ""
    digest = task.get("original_prompt_digest") or {}

    unsettled = unsettled_deliveries(repo_root, task_id, check_live=False)
    unsettled_lines = [f"- {item['role']} tab {item['handle']}: {item['outcome'] or item['state']}" for item in unsettled]
    unsettled_block = "" if not unsettled else (
        "\n## 5. Unsettled agent deliveries (completion was NOT proven; the agent may still be running)\n"
        + "\n".join(unsettled_lines)
        + "\nInspect these tabs before resuming. Resume is blocked until they are closed.\n")

    return f"""
================================================================
ORCA FRONTIER INTAKE — {task_id}
================================================================

## 0. Routing (tell the user this)
- Via: {via}
- Role: {role}
- Domain: {domain}
- Why not Jev: {why if via != 'jev' else 'n/a (Jev was used)'}
- Original prompt: {digest.get('bytes', len(original.encode('utf-8')))} bytes preserved
- Verbatim original: `.orca/tasks/{task.get('parent_task_id') or task_id}_routing.md` (the worker Markdown contains its focused handoff)

## 1. Original Goal (preview; full text is in the routing report)
- Prompt: {prompt}

## 2. Reviewer Gate Audit
- Verdict:              {review_status}
- GC Allocations:      {gc_detected}
- Transform Compliant: {transform_ok}
- Visual QA Passed:    {visual_qa}
- Feedback:
{feedback_str}

## 3. Task-specific files changed:
{diff_files}

## 4. Checkout
- Branch: {branch}
- Path: the current repository checkout (no worktree)
{unsettled_block}"""


def _parent_and_children(repo_root: Path, task_id: str) -> tuple[str, list[str]]:
    parent_path = repo_root / f".orca/tasks/{task_id}.json"
    if parent_path.exists():
        parent = load_json(parent_path)
        if parent.get("parent_task_id") and parent["parent_task_id"] != task_id:
            return _parent_and_children(repo_root, validate_id(parent["parent_task_id"]))
        children = parent.get("child_task_ids") or [task_id]
        return task_id, children
    return task_id, [task_id]


def _coordination_block(repo_root: Path, parent_id: str) -> str:
    """Decisions, stalls, unattributed edits and tab accounting from the state store; empty when there is none."""
    try:
        task_ids = [t["task_id"] for t in store.list_tasks(repo_root, parent_id)] or [parent_id]
        gates = store.gates(repo_root, parent_id=parent_id)
        stalls = [m for m in store.messages(repo_root, parent_id=parent_id, types=("escalation",))]
        tabs = store.terminals(repo_root, task_ids=task_ids)
    except Exception:  # noqa: BLE001 - the summary must still be produced if the store is unavailable
        return ""
    lines = []
    for gate in gates:
        answer = f" -> {gate['resolution']}" if gate["status"] == "resolved" else ""
        lines.append(f"- Decision [{gate['id']}] {gate['status']} ({gate['kind']}, {gate['task_id']}): "
                     f"{gate['question']}{answer}")
    lines += [f"- Escalation ({m['task_id']}): {m['body'].get('detail') or m['body'].get('reason')}" for m in stalls]
    stray_path = repo_root / f".orca/tasks/{parent_id}_unattributed.json"
    if stray_path.exists():
        stray = load_json(stray_path).get("paths", [])
        if stray:
            lines.append("- Edits made during the batch that no worker owns or reported (check before accepting): "
                         + ", ".join(stray))
    if tabs:
        counts: dict[str, int] = {}
        for tab in tabs:
            counts[tab["state"]] = counts.get(tab["state"], 0) + 1
        lines.append("- Agent tabs: " + ", ".join(f"{k}={v}" for k, v in sorted(counts.items()))
                     + f" (python .orca/scripts/orca_ops.py terminals --parent {parent_id})")
    return "## Coordination\n" + "\n".join(lines) + "\n" if lines else ""


def _supersede_stale_confirmations(repo_root: Path, parent_id: str, keep_handle: str) -> None:
    """Each attempt opens a fresh confirmation tab. The earlier tab may be in the middle of a conversation with the
    user, so it is renamed "[superseded] ..." and kept open, never closed under them; cleanup closes it later."""
    try:
        stale = [t for t in store.terminals(repo_root, task_ids=[parent_id], states=("active", "reusable"))
                 if t["role"] == "frontier" and t["handle"] != keep_handle]
    except Exception:  # noqa: BLE001 - tidying must never fail the launch
        return
    for tab in stale:
        renamed = rename_terminal(tab["handle"], f"[superseded] confirm {parent_id}")
        store.set_terminal_state(repo_root, tab["handle"], "retained")
        print(f"[orca_frontier] The previous confirmation tab {tab['handle']} is superseded and stays open"
              + ("." if renamed else " (Orca did not accept the new title)."))


def _build_frontier_prompt(repo_root: Path, parent_id: str, intakes: list[str]) -> str:
    body = "\n\n".join(intakes) + "\n\n" + _coordination_block(repo_root, parent_id)
    routing_md = repo_root / f".orca/tasks/{parent_id}_routing.md"
    routing_block = routing_md.read_text(encoding="utf-8") if routing_md.exists() else "(no routing report)"
    return f"""You are the Orca frontier confirmation session for parent task `{parent_id}`.

You are running in an Orca tab on the main project branch. Do not implement code. Ask the user whether the orchestration task is finished. Do not close this tab and do not run cleanup until the user says the task is finished.

## Tell the user how this was routed
Read the routing report below and say clearly whether work went through **Jev** or the **frontier model**, and **why** it did not go through Jev if it didn't. The original task prompt is preserved verbatim in that report.

{routing_block}

{body}

## Required behavior
1. Summarize reviewer verdicts, diffs, and the routing path (Jev vs frontier + reason).
2. ASK the user: is this task finished, or should selected workers iterate?
3. Do not auto-accept.

If the user says **not finished**:
- Write `.orca/tasks/{parent_id}_frontier_verdict.json` with:
  {{"action":"retry","feedback":["..."],"retry_task_ids":["child_task_ids to resume"]}}
- Keep the task Markdown records on disk.
- Re-dispatch selected children on this same branch:
  `python .orca/scripts/orca_dispatch.py --resume .orca/tasks/{parent_id}.json`

If the user says **finished**:
- Write `.orca/tasks/{parent_id}_frontier_verdict.json` with:
  {{"action":"accept","feedback":[]}}
- Then run cleanup. This closes the worker, reviewer, and confirmation tabs and deletes this task's Markdown handoff records (original request, routing report, prompts); JSON records stay. Changes stay on the current branch:
  `python .orca/scripts/orca_cleanup.py {parent_id}`
- If cleanup exits non-zero with CLEANUP_PENDING, the task is NOT complete: rerun the same command. Do not ask the user to delete files by hand.

On abort instead of accept (also closes the tabs; keeps the Markdown records):
  `python .orca/scripts/orca_cleanup.py {parent_id} --abort`
"""


MARKER_DELIVERY_KEYS = ("state", "via", "request_id", "text_sha256", "provider", "observation", "stages")


def _recheck_confirmation(repo_root: Path, parent_id: str, marker: Path, prompt_path: Path, message: str) -> int:
    """Exit code for a rerun after a confirmation tab was already opened. Never types or opens anything new.

    A delivery that was not proven to start a turn stays a non-success. When Orca issued a request id,
    the same request may be observed through an idempotent --retry-request replay.
    """
    data = load_json(marker)
    delivery = data.get("delivery")
    if not delivery:
        print("[orca_frontier] This batch already opened a confirmation session.")
        return 0
    if delivery.get("state") == "accepted" and delivery.get("request_id") and prompt_path.exists():
        text, _via = delivery_text(prompt_path.read_text(encoding="utf-8"), prompt_path, message)
        if prompt_digest(text)["sha256"] == delivery.get("text_sha256"):
            stages = observe_turn_start(data["handle"], text, delivery, NATIVE_SUBMIT_WAIT_S + 30, max_replays=1)
            if "turn_started" in stages:
                delivery.update(state="turn_started", stages=stages)
                write_json(marker, data)
                log = delivery_path(repo_root, parent_id, "frontier")
                if log.exists():
                    record = load_json(log)
                    record["deliveries"][-1].update(state="turn_started", stages=stages)
                    write_json(log, record)
    if delivery.get("state") == "turn_started":
        print("[orca_frontier] This batch already opened a confirmation session.")
        return 0
    print(f"[orca_frontier] Confirmation session {data['handle']} is unresolved (delivery {delivery.get('state')}); "
          "its prompt was not proven to start a turn and is not resent. Inspect the tab. No second tab is opened.")
    return 1


def main():
    parser = argparse.ArgumentParser(description="Orca Frontier Intake Synthesizer")
    parser.add_argument("task_id", help="Parent or child task ID")
    parser.add_argument("--launch", action="store_true", help="Open a frontier confirmation tab (Codex or Claude Code) in the main project Orca workspace")
    parser.add_argument("--frontier", choices=["gpt", "claude"], help="Frontier model to launch ('gpt' or 'claude')")
    args = parser.parse_args()

    repo_root = find_repo_root()
    os.chdir(repo_root)
    parent_id, child_ids = _parent_and_children(repo_root, validate_id(args.task_id))

    intakes = []
    missing = []
    for cid in child_ids:
        text = _intake_for_task(repo_root, cid)
        if text is None:
            missing.append(cid)
        else:
            intakes.append(text)

    if missing and not args.launch:
        print(f"[orca_frontier] Error: Task JSON not found for: {missing}")
        sys.exit(1)

    if not intakes:
        print("[orca_frontier] Error: No intake payloads available.")
        sys.exit(1)

    combined = "\n\n".join(intakes)
    print(combined)

    if not args.launch:
        sys.exit(0)

    config_path = repo_root / ".orca/config/orchestrator_config.json"
    config = load_json(config_path) if config_path.exists() else {}
    prompt_path = repo_root / f".orca/tasks/{parent_id}_frontier_prompt.md"
    prompt = _build_frontier_prompt(repo_root, parent_id, intakes)

    parent_path = repo_root / f".orca/tasks/{parent_id}.json"
    parent_data = load_json(parent_path) if parent_path.exists() else {}
    frontier_choice = args.frontier or parent_data.get("frontier_model")
    cmd = frontier_route_command(config, frontier_choice)
    message = (
        f"Read and follow `{prompt_path}`. "
        "Ask the user whether this orchestration task is finished. Do not auto-accept."
    )
    argv = cmd + [message]
    tab_title = f"confirm {parent_id}" + (f" ({frontier_choice})" if frontier_choice else "")
    with file_lock(repo_root / f".orca/tasks/{parent_id}_confirmation.lock"):
        state = load_json(repo_root / f".orca/tasks/{parent_id}_status.json")
        marker = repo_root / f".orca/tasks/{parent_id}_confirmation.json"
        if marker.exists() and load_json(marker).get("attempt_id") == state.get("attempt_id"):
            sys.exit(_recheck_confirmation(repo_root, parent_id, marker, prompt_path, message))
        for cid in child_ids:
            child = load_json(repo_root / f".orca/tasks/{validate_id(cid)}.json")
            status = load_json(repo_root / f".orca/tasks/{cid}_status.json")
            if status.get("attempt_id") != child.get("attempt_id") or status.get("status") not in ("FAILED", "READY_FOR_FRONTIER", "USAGE_LIMITED"):
                raise ValueError(f"Child {cid} has no completed current-attempt result")
        byte_len = write_prompt_file(prompt_path, prompt)
        print(f"[orca_frontier] Wrote {prompt_path} ({byte_len} bytes)")
        delivery = None
        try:
            native_argv = native_agent_argv(cmd, unattended=False)
            if native_argv:
                terminal, delivery = open_native_agent(repo_root, parent_id, "frontier", tab_title, native_argv,
                                                       prompt, prompt_path, report_exit=False, pointer=message)
                if delivery["state"] == "not_ready":
                    print("[orca_frontier] Agent was not ready and nothing was sent.")
                    if close_terminal(str(terminal["handle"])):
                        print("[orca_frontier] Closed it; using the Markdown launch.")
                        native_argv = None
                    else:
                        print("[orca_frontier] It could not be confirmed closed, so no second tab is opened.")
            if not native_argv:
                terminal = create_agent_tab(repo_root, tab_title, argv, report_exit=False)
                record_terminal(repo_root, parent_id, "frontier", terminal)
                delivery = None
        except OrcaTabError as exc:
            print(f"[orca_frontier] Error: confirmation tab was not created: {exc}")
            sys.exit(1)
        # The marker is written even when delivery is uncertain so a rerun can never open a second tab.
        write_json(marker, {"attempt_id": state.get("attempt_id"), "handle": terminal["handle"],
                            "delivery": delivery and {k: delivery.get(k) for k in MARKER_DELIVERY_KEYS}})
        if delivery and delivery["state"] != "turn_started":
            print(f"[orca_frontier] Error: confirmation prompt delivery to {terminal['handle']} is "
                  f"{delivery['state']} (a turn start was not proven) and was not resent: {delivery.get('error')}")
            sys.exit(1)
    _supersede_stale_confirmations(repo_root, parent_id, str(terminal["handle"]))
    print(f"[orca_frontier] Confirmation tab {terminal['handle']} is open in the main project.")
    print("[orca_frontier] It stays open until you mark the task finished and cleanup runs.")
    sys.exit(0)


if __name__ == "__main__":
    main()
