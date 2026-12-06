#!/usr/bin/env python3
"""
orca_ops.py — operator view of a running or finished orchestration (the user or a frontier session runs this).

    orca_ops.py status    [PARENT]              tasks, dependencies, liveness, open decisions
    orca_ops.py gates     [--parent P] [--all]  decisions and worker questions (pending only unless --all)
    orca_ops.py resolve   GATE_ID ANSWER...     answer one; a worker's question gets the answer immediately
    orca_ops.py answer    --parent P            interactive: answer every pending decision until the batch ends
                                                (the batch supervisor opens this in an Orca tab by itself)
    orca_ops.py inbox     [--parent P] [--task T] [--limit N]   recent mailbox messages
    orca_ops.py terminals [--parent P] [--state S]              tab accounting
    orca_ops.py release   [--parent P | --handle H]             close settled tabs (reusable / retained)

Add --json for machine-readable output.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import orca_store as store  # noqa: E402
from orca_common import close_terminal, find_repo_root, load_json  # noqa: E402
from orca_liveness import liveness_config, task_verdict  # noqa: E402

RELEASABLE = ("reusable", "retained", "release_pending")

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def _config(root: Path) -> dict:
    path = root / ".orca/config/orchestrator_config.json"
    return load_json(path) if path.exists() else {}


def _task_ids(root: Path, parent: str | None) -> list[str] | None:
    return [t["task_id"] for t in store.list_tasks(root, parent)] if parent else None


def _age(ts: float) -> str:
    seconds = int(time.time() - ts)
    return f"{seconds // 3600}h{seconds % 3600 // 60:02d}m" if seconds >= 3600 else f"{seconds // 60}m{seconds % 60:02d}s"


def _emit(args, rows, lines) -> None:
    print(json.dumps(rows, indent=2) if args.json else "\n".join(lines) if lines else "(none)")


def cmd_status(args, root: Path) -> None:
    cfg = liveness_config(_config(root))
    rows = []
    for task in store.list_tasks(root, args.parent):
        rows.append({"task_id": task["task_id"], "status": task["status"], "deps": task["deps"] or [],
                     "owns": task["owns"] or [], "liveness": task_verdict(root, task["task_id"], cfg),
                     "pending_gates": len(store.gates(root, task_id=task["task_id"], status="pending"))})
    lines = [f"{r['task_id']:<48} {r['status'] or '-':<18} liveness={r['liveness']:<12} "
             f"gates={r['pending_gates']} deps={','.join(r['deps']) or '-'}" for r in rows]
    _emit(args, rows, lines)


def cmd_gates(args, root: Path) -> None:
    rows = store.gates(root, parent_id=args.parent, status=None if args.all else "pending")
    lines = []
    for g in rows:
        options = f" options={g['options']}" if g["options"] else ""
        answer = f" -> {g['resolution']}" if g["status"] == "resolved" else ""
        lines.append(f"[{g['id']}] {g['status']:<8} {g['kind']:<8} task={g['task_id']}  {g['question']}{options}{answer}")
    _emit(args, rows, lines)


def cmd_resolve(args, root: Path) -> None:
    gate = store.resolve_gate(root, args.gate_id, " ".join(args.answer))
    print(json.dumps(gate, indent=2) if args.json else f"Gate {gate['id']} resolved: {gate['resolution']}")


def cmd_answer(args, root: Path) -> None:
    """Interactive: asks every pending decision for this batch until the batch is over. Blank leaves one open."""
    status_path = root / f".orca/tasks/{args.parent}_status.json"
    print(f"Decisions for {args.parent}. Type an answer for each question (blank = leave it open; Ctrl+C to leave).")
    while True:
        pending = store.gates(root, parent_id=args.parent, status="pending")
        for gate in pending:
            print(f"\n[{gate['id']}] {gate['task_id']} ({gate['kind']}): {gate['question']}")
            if gate["options"]:
                print("   options: " + " | ".join(gate["options"]))
            try:
                answer = input("answer> ").strip()
            except EOFError:
                return
            if answer:
                store.resolve_gate(root, gate["id"], answer)
                print("   sent.")
        state = load_json(status_path).get("status") if status_path.exists() else None
        if not pending and state not in ("QUEUED", "RUNNING"):
            print(f"\nNo more decisions; the batch is {state or 'not running'}.")
            return
        time.sleep(args.poll)


def cmd_inbox(args, root: Path) -> None:
    rows = store.messages(root, task_id=args.task, parent_id=args.parent, limit=10_000)[-args.limit:]
    lines = [f"#{m['id']} {time.strftime('%H:%M:%S', time.localtime(m['created']))} {m['type']:<10} "
             f"task={m['task_id']} -> {m['to_role']}  {json.dumps(m['body'])[:160]}" for m in rows]
    _emit(args, rows, lines)


def cmd_terminals(args, root: Path) -> None:
    rows = store.terminals(root, task_ids=_task_ids(root, args.parent), states=[args.state] if args.state else None)
    counts: dict[str, int] = {}
    for t in rows:
        counts[t["state"]] = counts.get(t["state"], 0) + 1
    lines = [f"{t['handle']:<44} {t['state']:<16} {t['role']:<14} {t['task_id']} age={_age(t['created'])}" for t in rows]
    if lines:
        lines.append("totals: " + ", ".join(f"{k}={v}" for k, v in sorted(counts.items())))
    _emit(args, rows, lines)


def cmd_release(args, root: Path) -> None:
    if args.handle:
        targets = [t for t in store.terminals(root) if t["handle"] == args.handle]
    else:
        targets = store.terminals(root, task_ids=_task_ids(root, args.parent), states=RELEASABLE)
    results = []
    for terminal in targets:
        closed = close_terminal(terminal["handle"])
        store.set_terminal_state(root, terminal["handle"], "released" if closed else "release_pending")
        results.append({"handle": terminal["handle"], "released": closed})
    lines = [f"{r['handle']}: {'released' if r['released'] else 'close not confirmed (release_pending)'}"
             for r in results]
    _emit(args, results, lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--json", action="store_true")
    sub = parser.add_subparsers(dest="command", required=True)
    status = sub.add_parser("status")
    status.add_argument("parent", nargs="?")
    status.set_defaults(func=cmd_status)
    gates = sub.add_parser("gates")
    gates.add_argument("--parent")
    gates.add_argument("--all", action="store_true")
    gates.set_defaults(func=cmd_gates)
    resolve = sub.add_parser("resolve")
    resolve.add_argument("gate_id", type=int)
    resolve.add_argument("answer", nargs="+")
    resolve.set_defaults(func=cmd_resolve)
    answer = sub.add_parser("answer")
    answer.add_argument("--parent", required=True)
    answer.add_argument("--poll", type=float, default=1.0)
    answer.set_defaults(func=cmd_answer)
    inbox = sub.add_parser("inbox")
    inbox.add_argument("--parent")
    inbox.add_argument("--task")
    inbox.add_argument("--limit", type=int, default=30)
    inbox.set_defaults(func=cmd_inbox)
    terminals = sub.add_parser("terminals")
    terminals.add_argument("--parent")
    terminals.add_argument("--state", choices=store.TERMINAL_STATES)
    terminals.set_defaults(func=cmd_terminals)
    release = sub.add_parser("release")
    release.add_argument("--parent")
    release.add_argument("--handle")
    release.set_defaults(func=cmd_release)
    args = parser.parse_args(argv)
    try:
        args.func(args, find_repo_root())
    except ValueError as exc:
        print(f"orca_ops: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
