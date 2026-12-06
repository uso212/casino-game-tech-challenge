#!/usr/bin/env python3
"""
orca_mail.py — what a worker or reviewer agent runs to talk to the orchestrator. Standard library only.

    orca_mail.py done      --task ID --role ROLE --nonce N --outcome completed|blocked [--note TEXT]
    orca_mail.py ask       --task ID --question TEXT [--options a,b] [--timeout SECONDS]
    orca_mail.py heartbeat --task ID [--note TEXT]

done       the completion proof for one delivery. Sends worker_done to the mailbox and also writes the legacy
           receipt file, so either signal settles the delivery. Run it once, as the last action.
ask        a blocking question for the user or frontier model. Prints the answer and exits 0, or exits 3 after
           the timeout so the agent can continue on its safest assumption and say so in its done note.
heartbeat  proof of life during long work; it never means completion.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import orca_store as store  # noqa: E402

ASK_TIMEOUT_S = 1800
ASK_UNANSWERED = 3


def repo_root() -> Path:
    here = Path.cwd().resolve()
    for candidate in (here, *here.parents):
        if (candidate / ".orca").is_dir():
            return candidate
    return here


def _atomic_write(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as handle:
        json.dump(data, handle)
        temporary = handle.name
    os.replace(temporary, path)


def _parent_of(root: Path, task_id: str) -> str:
    row = store.get_task(root, task_id)
    if row and row.get("parent_id"):
        return row["parent_id"]
    manifest = root / ".orca/tasks" / f"{task_id}.json"
    try:
        return json.loads(manifest.read_text(encoding="utf-8")).get("parent_task_id") or task_id
    except (OSError, ValueError):
        return task_id


def cmd_done(args) -> int:
    root = repo_root()
    if args.outcome not in ("completed", "blocked"):
        print("outcome must be completed or blocked", file=sys.stderr)
        return 2
    store.send(root, "worker_done", args.task, {"role": args.role, "outcome": args.outcome, "note": args.note},
               parent_id=_parent_of(root, args.task), nonce=args.nonce)
    store.beat(root, args.task, "agent", "worker_done")
    _atomic_write(root / ".orca/tasks" / f"{args.task}_{args.role}_done.json",
                  {"nonce": args.nonce, "outcome": args.outcome, "note": args.note})
    print(f"Recorded {args.outcome} for {args.task} ({args.role}). Stop now; do not start more work.")
    return 0


def cmd_ask(args) -> int:
    root = repo_root()
    options = [o.strip() for o in args.options.split(",") if o.strip()] if args.options else None
    message_id, gate_id = store.ask(root, args.task, args.question, options, _parent_of(root, args.task))
    store.beat(root, args.task, "agent", "question")
    print(f"Question {gate_id} sent to the user; waiting up to {args.timeout}s for an answer...", flush=True)
    reply = store.wait_reply(root, message_id, args.timeout)
    store.beat(root, args.task, "agent", "reply_received" if reply else "question_timeout")
    if reply is None:
        print("No answer arrived. Continue on the safest assumption, state it in your done note, "
              "and do not widen the scope.")
        return ASK_UNANSWERED
    print(reply["resolution"])
    return 0


def cmd_heartbeat(args) -> int:
    store.beat(repo_root(), args.task, "agent", args.note or "heartbeat")
    print("ok")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    done = sub.add_parser("done")
    done.add_argument("--task", required=True)
    done.add_argument("--role", required=True)
    done.add_argument("--nonce", required=True)
    done.add_argument("--outcome", required=True)
    done.add_argument("--note", default="")
    done.set_defaults(func=cmd_done)
    ask = sub.add_parser("ask")
    ask.add_argument("--task", required=True)
    ask.add_argument("--question", required=True)
    ask.add_argument("--options")
    ask.add_argument("--timeout", type=float, default=ASK_TIMEOUT_S)
    ask.set_defaults(func=cmd_ask)
    beat = sub.add_parser("heartbeat")
    beat.add_argument("--task", required=True)
    beat.add_argument("--note", default="")
    beat.set_defaults(func=cmd_heartbeat)
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
