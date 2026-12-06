#!/usr/bin/env python3
"""
orca_rebind.py — Coordinator-side rebind of a task to a successor worker terminal.

A worker that handed off to a successor session leaves its Orca dispatch bound to the old
terminal. This helper moves the task to the successor and fences the predecessor so only one
session acts on it:
  1. validate task id and handles; the successor must be a live terminal
  2. refuse when the task is already settled or already bound to the successor
  3. `orca orchestration dispatch --dry-run`, then the real dispatch
  4. fence the superseded dispatch (worker-abandon by default, worker-stop with --fence stop)
  5. print the new dispatch id

Usage:
    python orca_rebind.py --task <task_id> --to <successor_term_handle> [--from <coordinator_handle>]
                          [--fence abandon|stop] [--inject] [--dry-run-only] [--environment <env>]
--from is passed to `dispatch` (dry run and real) and `dispatch-show`; a coordinator needs it after an Orca
restart (otherwise consumer_fenced). worker-abandon/worker-stop reject --from, so the fence calls never carry it.

Verified CLI facts:
  - `dispatch --dry-run` returns result.dispatch = null plus a preamble rebuilt with the successor's handle in
    every command; the new dispatch id exists only after the real dispatch.
  - `dispatch-show --task <id>` (no --run) returns id, assignee_handle, status and completed_at.
Exit: 0 rebound, 1 refused or failed, 2 rebound but the predecessor was not fenced (fence it by hand).
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from orca_common import OrcaTabError, orca_json  # noqa: E402

HANDLE_RE = re.compile(r"^term_[0-9a-zA-Z-]{8,}$")
DISPATCH_RE = re.compile(r"^ctx_[0-9a-f]+$")
# A dispatch in one of these states is settled: rebinding it would resurrect finished work.
SETTLED_STATUSES = {"completed", "failed", "abandoned", "stopped", "cancelled", "superseded", "fenced"}


class RebindError(Exception):
    pass


def _scope(environment: str | None) -> list[str]:
    return ["--environment", environment] if environment else []


def _find_dispatch_id(payload: object) -> str | None:
    """New dispatch id from a dispatch result: result.dispatch.id, result.dispatchId or result.id."""
    result = payload.get("result", payload) if isinstance(payload, dict) else {}
    nested = result.get("dispatch")
    candidates = [nested.get("id") if isinstance(nested, dict) else None,
                  result.get("dispatchId"), result.get("dispatch_id"), result.get("id")]
    return next((c for c in candidates if isinstance(c, str) and DISPATCH_RE.match(c)), None)


def current_dispatch(task: str, scope: list[str], coordinator: str | None = None) -> dict:
    args = ["orchestration", "dispatch-show", "--task", task, *scope]
    if coordinator:
        args += ["--from", coordinator]
    payload = orca_json(args)
    dispatch = (payload.get("result") or {}).get("dispatch")
    if not isinstance(dispatch, dict) or not dispatch.get("id"):
        raise RebindError(f"Task {task} has no dispatch to rebind.")
    return dispatch


def rebind(task: str, successor: str, *, coordinator: str | None = None, fence: str = "abandon",
           inject: bool = False, dry_run_only: bool = False, environment: str | None = None) -> dict:
    if not task.startswith("task_"):
        raise RebindError(f"Not a task id: {task!r}")
    for label, handle in (("successor", successor), ("coordinator", coordinator)):
        if handle is not None and not HANDLE_RE.match(handle):
            raise RebindError(f"Invalid {label} handle {handle!r}: expected term_<id>.")
    if fence not in ("abandon", "stop"):
        raise RebindError("--fence must be abandon or stop.")
    scope = _scope(environment)

    dispatch = current_dispatch(task, scope, coordinator)
    old_id, old_handle = dispatch["id"], dispatch.get("assignee_handle")
    status = str(dispatch.get("status") or "").lower()
    if status in SETTLED_STATUSES or dispatch.get("completed_at"):
        raise RebindError(
            f"Task {task} is already settled (dispatch {old_id} is {status or 'completed'}); not rebinding.")
    if old_handle == successor:
        raise RebindError(f"Task {task} is already bound to {successor} (dispatch {old_id}); nothing to rebind.")

    try:  # the successor must be a terminal this Orca knows
        orca_json(["terminal", "show", "--terminal", successor, *scope])
    except OrcaTabError as exc:
        raise RebindError(f"Successor {successor} is not a live terminal: {exc}") from exc

    args = ["orchestration", "dispatch", "--task", task, "--to", successor, *scope]
    if coordinator:
        args += ["--from", coordinator]
    if inject:
        args.append("--inject")
    try:
        orca_json([*args, "--dry-run"])
    except OrcaTabError as exc:
        raise RebindError(f"Dry-run refused; nothing changed: {exc}") from exc
    if dry_run_only:
        return {"task": task, "predecessor_dispatch": old_id, "predecessor_handle": old_handle,
                "successor": successor, "dry_run_only": True, "new_dispatch": None, "fenced": False}

    new_id = _find_dispatch_id(orca_json(args))
    if not new_id:  # fall back to the task's current dispatch
        latest = current_dispatch(task, scope, coordinator)["id"]
        new_id = latest if latest != old_id else None
    if not new_id:
        raise RebindError(f"Dispatched, but no new dispatch id was reported for {task}; run dispatch-show.")

    fenced, fence_error = False, None
    try:
        # worker-abandon / worker-stop reject --from: never pass it here.
        orca_json(["orchestration", f"worker-{fence}", "--dispatch", old_id, *scope])
        fenced = True
    except OrcaTabError as exc:
        fence_error = str(exc)
    return {"task": task, "predecessor_dispatch": old_id, "predecessor_handle": old_handle, "successor": successor,
            "new_dispatch": new_id, "fenced": fenced, "fence_error": fence_error, "dry_run_only": False}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Rebind a task to a successor worker terminal.")
    parser.add_argument("--task", required=True)
    parser.add_argument("--to", dest="successor", required=True)
    parser.add_argument("--from", dest="coordinator")
    parser.add_argument("--fence", choices=("abandon", "stop"), default="abandon")
    parser.add_argument("--inject", action="store_true")
    parser.add_argument("--dry-run-only", action="store_true")
    parser.add_argument("--environment")
    ns = parser.parse_args(argv)
    try:
        out = rebind(ns.task, ns.successor, coordinator=ns.coordinator, fence=ns.fence, inject=ns.inject,
                     dry_run_only=ns.dry_run_only, environment=ns.environment)
    except (RebindError, OrcaTabError) as exc:
        print(f"REBIND_REFUSED: {exc}", file=sys.stderr)
        return 1
    if out["dry_run_only"]:
        print(f"DRY_RUN_OK: {out['task']} would move from {out['predecessor_handle']} "
              f"({out['predecessor_dispatch']}) to {out['successor']}")
        return 0
    state = "fenced." if out["fenced"] else f"NOT FENCED ({out['fence_error']}): fence it now."
    print(f"REBOUND: {out['task']} -> {out['successor']}; predecessor dispatch {out['predecessor_dispatch']} {state}")
    print(f"NEW_DISPATCH_ID={out['new_dispatch']}")
    if not out["fenced"]:
        return 2
    print("Resend any reply the predecessor received that the successor never saw.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
