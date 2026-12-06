#!/usr/bin/env python3
"""Durable orchestration state in SQLite: tasks, mailbox, gates, heartbeats and terminal accounting.

One database per checkout at .orca/state/orca_state.db. Every process (batch supervisor, worker runners,
agents calling orca_mail.py, operators calling orca_ops.py) opens its own short-lived connection; SQLite
serializes writers, so no other locking is needed. Waiting is a short indexed poll on the mailbox table,
not an OS push, but it replaces scraping terminals for completion and questions.

Imports nothing from orca_common so every script can use it.
"""

from __future__ import annotations

import json
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

DB_REL = ".orca/state/orca_state.db"
POLL_S = 0.25
TERMINAL_STATES = ("active", "reusable", "retained", "release_pending", "released")

SCHEMA = """
CREATE TABLE IF NOT EXISTS tasks(
    task_id TEXT PRIMARY KEY, parent_id TEXT, attempt_id TEXT, status TEXT,
    deps TEXT, owns TEXT, detail TEXT, updated REAL);
CREATE TABLE IF NOT EXISTS messages(
    id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, task_id TEXT, parent_id TEXT,
    to_role TEXT NOT NULL, nonce TEXT, reply_to INTEGER, body TEXT, created REAL, read_at REAL);
CREATE INDEX IF NOT EXISTS messages_task ON messages(task_id, type, id);
CREATE INDEX IF NOT EXISTS messages_reply ON messages(reply_to);
CREATE TABLE IF NOT EXISTS gates(
    id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id TEXT, task_id TEXT, kind TEXT, question TEXT,
    options TEXT, status TEXT, resolution TEXT, message_id INTEGER, created REAL, resolved REAL);
CREATE TABLE IF NOT EXISTS beats(
    task_id TEXT, layer TEXT, ts REAL, note TEXT, PRIMARY KEY(task_id, layer));
CREATE TABLE IF NOT EXISTS terminals(
    handle TEXT PRIMARY KEY, task_id TEXT, role TEXT, state TEXT, created REAL, updated REAL);
"""


@contextmanager
def _db(repo_root):
    path = Path(repo_root) / DB_REL
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=30, isolation_level=None)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=30000")
        conn.executescript(SCHEMA)
        yield conn
    finally:
        conn.close()


def _loads(value):
    return json.loads(value) if value else None


def _row(row, *json_fields) -> dict:
    data = dict(row)
    for field in json_fields:
        data[field] = _loads(data.get(field))
    return data


# ── Tasks ────────────────────────────────────────────────────────────

def upsert_task(repo_root, task_id: str, **fields) -> None:
    """Create or update a task row; only the fields passed are changed."""
    allowed = {"parent_id", "attempt_id", "status", "deps", "owns", "detail"}
    unknown = set(fields) - allowed
    if unknown:
        raise ValueError(f"Unknown task fields: {sorted(unknown)}")
    values = {k: (json.dumps(v) if k in ("deps", "owns", "detail") and v is not None else v)
              for k, v in fields.items()}
    values["updated"] = time.time()
    columns = ["task_id", *values]
    updates = ", ".join(f"{c}=excluded.{c}" for c in values)
    with _db(repo_root) as conn:
        conn.execute(f"INSERT INTO tasks({', '.join(columns)}) VALUES({', '.join('?' * len(columns))}) "
                     f"ON CONFLICT(task_id) DO UPDATE SET {updates}", [task_id, *values.values()])


def get_task(repo_root, task_id: str) -> dict | None:
    with _db(repo_root) as conn:
        row = conn.execute("SELECT * FROM tasks WHERE task_id=?", (task_id,)).fetchone()
    return _row(row, "deps", "owns", "detail") if row else None


def list_tasks(repo_root, parent_id: str | None = None) -> list[dict]:
    with _db(repo_root) as conn:
        if parent_id:
            rows = conn.execute("SELECT * FROM tasks WHERE parent_id=? OR task_id=? ORDER BY updated",
                                (parent_id, parent_id)).fetchall()
        else:
            rows = conn.execute("SELECT * FROM tasks ORDER BY updated").fetchall()
    return [_row(r, "deps", "owns", "detail") for r in rows]


# ── Mailbox ──────────────────────────────────────────────────────────

def send(repo_root, type_: str, task_id: str | None, body: dict | None = None, *, parent_id: str | None = None,
         to_role: str = "coordinator", nonce: str | None = None, reply_to: int | None = None) -> int:
    with _db(repo_root) as conn:
        cur = conn.execute(
            "INSERT INTO messages(type, task_id, parent_id, to_role, nonce, reply_to, body, created) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (type_, task_id, parent_id, to_role, nonce, reply_to, json.dumps(body or {}), time.time()))
        return int(cur.lastrowid)


def _message_query(*, to_role, task_id, parent_id, types, after_id, reply_to, unread_only):
    clauses, args = ["id > ?"], [after_id]
    for column, value in (("to_role", to_role), ("task_id", task_id), ("parent_id", parent_id),
                          ("reply_to", reply_to)):
        if value is not None:
            clauses.append(f"{column} = ?")
            args.append(value)
    if types:
        clauses.append(f"type IN ({', '.join('?' * len(types))})")
        args.extend(types)
    if unread_only:
        clauses.append("read_at IS NULL")
    return " AND ".join(clauses), args


def messages(repo_root, *, to_role=None, task_id=None, parent_id=None, types=None, after_id=0,
             reply_to=None, unread_only=False, limit=200) -> list[dict]:
    where, args = _message_query(to_role=to_role, task_id=task_id, parent_id=parent_id, types=types,
                                 after_id=after_id, reply_to=reply_to, unread_only=unread_only)
    with _db(repo_root) as conn:
        rows = conn.execute(f"SELECT * FROM messages WHERE {where} ORDER BY id LIMIT ?", [*args, limit]).fetchall()
    return [_row(r, "body") for r in rows]


def last_message_id(repo_root) -> int:
    with _db(repo_root) as conn:
        return int(conn.execute("SELECT COALESCE(MAX(id), 0) FROM messages").fetchone()[0])


def mark_read(repo_root, ids: list[int]) -> None:
    if not ids:
        return
    with _db(repo_root) as conn:
        conn.execute(f"UPDATE messages SET read_at=? WHERE id IN ({', '.join('?' * len(ids))})", [time.time(), *ids])


def wait_message(repo_root, *, timeout_s: float, poll_s: float = POLL_S, **filters) -> dict | None:
    """Block until a message matching the filters (see messages()) exists, or the timeout passes."""
    deadline = time.monotonic() + max(timeout_s, 0)
    while True:
        found = messages(repo_root, limit=1, **filters)
        if found:
            return found[0]
        if time.monotonic() >= deadline:
            return None
        time.sleep(min(poll_s, max(deadline - time.monotonic(), 0.01)))


def find_done(repo_root, task_id: str, nonce: str) -> dict | None:
    """The agent's own worker_done message for this delivery. A different nonce never counts."""
    for message in messages(repo_root, task_id=task_id, types=("worker_done",), to_role="coordinator"):
        if message.get("nonce") == nonce and message["body"].get("outcome") in ("completed", "blocked"):
            return message["body"]
    return None


# ── Gates and questions ──────────────────────────────────────────────

def ensure_gate(repo_root, parent_id: str, task_id: str, question: str, options=None, kind: str = "decision",
                message_id: int | None = None) -> int:
    """Create a gate once per (task, kind, question); later calls return the same gate id."""
    with _db(repo_root) as conn:
        row = conn.execute("SELECT id FROM gates WHERE task_id=? AND kind=? AND question=? AND message_id IS ?",
                           (task_id, kind, question, message_id)).fetchone()
        if row:
            return int(row["id"])
        cur = conn.execute(
            "INSERT INTO gates(parent_id, task_id, kind, question, options, status, message_id, created) "
            "VALUES(?,?,?,?,?,'pending',?,?)",
            (parent_id, task_id, kind, question, json.dumps(options) if options else None, message_id, time.time()))
        return int(cur.lastrowid)


def gates(repo_root, *, parent_id=None, task_id=None, status=None) -> list[dict]:
    clauses, args = ["1=1"], []
    for column, value in (("parent_id", parent_id), ("task_id", task_id), ("status", status)):
        if value is not None:
            clauses.append(f"{column}=?")
            args.append(value)
    with _db(repo_root) as conn:
        rows = conn.execute(f"SELECT * FROM gates WHERE {' AND '.join(clauses)} ORDER BY id", args).fetchall()
    return [_row(r, "options") for r in rows]


def get_gate(repo_root, gate_id: int) -> dict | None:
    with _db(repo_root) as conn:
        row = conn.execute("SELECT * FROM gates WHERE id=?", (gate_id,)).fetchone()
    return _row(row, "options") if row else None


def resolve_gate(repo_root, gate_id: int, resolution: str) -> dict:
    """Record the decision. A question gate also sends the reply the blocked agent is waiting for."""
    gate = get_gate(repo_root, gate_id)
    if gate is None:
        raise ValueError(f"No gate {gate_id}")
    if gate["status"] != "pending":
        raise ValueError(f"Gate {gate_id} is already {gate['status']}")
    if not str(resolution).strip():
        raise ValueError("A resolution is required")
    with _db(repo_root) as conn:
        conn.execute("UPDATE gates SET status='resolved', resolution=?, resolved=? WHERE id=?",
                     (resolution, time.time(), gate_id))
    if gate["message_id"] is not None:
        send(repo_root, "reply", gate["task_id"], {"resolution": resolution, "gate": gate_id},
             parent_id=gate["parent_id"], to_role="worker", reply_to=gate["message_id"])
    return get_gate(repo_root, gate_id)


def ask(repo_root, task_id: str, question: str, options=None, parent_id: str | None = None) -> tuple[int, int]:
    """A worker's blocking question: a mailbox message plus a gate an operator can resolve."""
    message_id = send(repo_root, "question", task_id, {"question": question, "options": options},
                      parent_id=parent_id)
    return message_id, ensure_gate(repo_root, parent_id or "", task_id, question, options, "question", message_id)


def wait_reply(repo_root, message_id: int, timeout_s: float) -> dict | None:
    reply = wait_message(repo_root, timeout_s=timeout_s, reply_to=message_id, types=("reply",), to_role="worker")
    return reply["body"] if reply else None


# ── Heartbeats ───────────────────────────────────────────────────────

def beat(repo_root, task_id: str, layer: str, note: str = "") -> None:
    with _db(repo_root) as conn:
        conn.execute("INSERT INTO beats(task_id, layer, ts, note) VALUES(?,?,?,?) "
                     "ON CONFLICT(task_id, layer) DO UPDATE SET ts=excluded.ts, note=excluded.note",
                     (task_id, layer, time.time(), note))


def beats(repo_root, task_id: str) -> dict:
    with _db(repo_root) as conn:
        rows = conn.execute("SELECT layer, ts, note FROM beats WHERE task_id=?", (task_id,)).fetchall()
    return {r["layer"]: {"ts": r["ts"], "note": r["note"]} for r in rows}


# ── Terminal accounting ──────────────────────────────────────────────

def register_terminal(repo_root, handle: str, task_id: str, role: str, state: str = "active") -> None:
    now = time.time()
    with _db(repo_root) as conn:
        conn.execute("INSERT INTO terminals(handle, task_id, role, state, created, updated) VALUES(?,?,?,?,?,?) "
                     "ON CONFLICT(handle) DO UPDATE SET task_id=excluded.task_id, role=excluded.role, "
                     "state=excluded.state, updated=excluded.updated", (handle, task_id, role, state, now, now))


def set_terminal_state(repo_root, handle: str, state: str) -> None:
    if state not in TERMINAL_STATES:
        raise ValueError(f"Unknown terminal state: {state}")
    with _db(repo_root) as conn:
        conn.execute("UPDATE terminals SET state=?, updated=? WHERE handle=?", (state, time.time(), handle))


def terminals(repo_root, *, task_ids=None, states=None) -> list[dict]:
    clauses, args = ["1=1"], []
    if task_ids is not None:
        clauses.append(f"task_id IN ({', '.join('?' * len(task_ids)) or 'NULL'})")
        args.extend(task_ids)
    if states:
        clauses.append(f"state IN ({', '.join('?' * len(states))})")
        args.extend(states)
    with _db(repo_root) as conn:
        rows = conn.execute(f"SELECT * FROM terminals WHERE {' AND '.join(clauses)} ORDER BY created", args).fetchall()
    return [dict(r) for r in rows]


def reusable_terminal(repo_root, task_id: str, role: str) -> str | None:
    """The newest settled tab of this task and role that can take another prompt."""
    found = [t for t in terminals(repo_root, task_ids=[task_id], states=("reusable",)) if t["role"] == role]
    return found[-1]["handle"] if found else None
