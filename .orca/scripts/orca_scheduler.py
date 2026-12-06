#!/usr/bin/env python3
"""Dependency-aware parallel scheduling for one batch of child tasks. Pure logic: no Orca or git calls.

Workers share one checkout, so two tasks run at the same time only when both declare `owns` (path globs
they may edit) and those globs cannot overlap. A task without `owns` is exclusive: it runs alone, which is
exactly the old serial behaviour for manifests that do not opt in.
"""

from __future__ import annotations

import re
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait

WILDCARDS = "*?["
POLL_S = 0.5


def _norm(path: str) -> str:
    path = path.replace("\\", "/")
    while path.startswith("./"):
        path = path[2:]
    return path


def _glob_regex(pattern: str) -> re.Pattern:
    out, i = [], 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pattern[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    return re.compile("".join(out) + r"\Z")


def owns_match(path: str, owns: list[str]) -> bool:
    """True when `path` is inside one of the entries. A plain entry owns itself, everything beneath it
    and the Unity .meta files next to it; an entry with * ? [ is a glob (** crosses directories)."""
    path = _norm(path)
    for entry in owns:
        entry = _norm(entry)
        if any(c in entry for c in WILDCARDS):
            if _glob_regex(entry).match(path):
                return True
            continue
        base = entry.rstrip("/")
        if path in (base, base + ".meta") or path.startswith(base + "/"):
            return True
    return False


def _static_prefix(entry: str) -> str:
    entry = _norm(entry)
    cut = min((entry.index(c) for c in WILDCARDS if c in entry), default=len(entry))
    return entry[:cut].rstrip("/") if cut == len(entry) else entry[:cut]


def owns_overlap(a: list[str], b: list[str]) -> bool:
    """Conservative: unknown ownership (empty list) overlaps everything; otherwise two entries overlap when
    one's literal prefix starts the other's."""
    if not a or not b:
        return True
    for left in a:
        for right in b:
            x, y = _static_prefix(left), _static_prefix(right)
            if x.startswith(y) or y.startswith(x):
                return True
    return False


def validate_dag(deps: dict[str, list[str]]) -> list[str]:
    """Raise ValueError on an unknown dependency, a self dependency or a cycle. Returns a topological order."""
    for task_id, parents in deps.items():
        for parent in parents:
            if parent not in deps:
                raise ValueError(f"{task_id} depends on unknown task {parent}")
            if parent == task_id:
                raise ValueError(f"{task_id} depends on itself")
    order, state = [], {}

    def visit(node, trail):
        if state.get(node) == "done":
            return
        if state.get(node) == "visiting":
            raise ValueError("Dependency cycle: " + " -> ".join([*trail, node]))
        state[node] = "visiting"
        for parent in deps[node]:
            visit(parent, [*trail, node])
        state[node] = "done"
        order.append(node)

    for node in deps:
        visit(node, [])
    return order


class Batch:
    """Run tasks in dependency order, several at once when their `owns` are disjoint.

    Callbacks keep this free of I/O:
      run_task(task) -> bool          executes one task; True means it succeeded
      is_cancelled() -> bool          stop starting new tasks
      gate_resolution(task) -> str|None  None while a task's decision gate is unresolved ("skip" skips the task)
      on_skip(task, reason)           a task will never run (failed dependency or skipped by a gate)
      on_tick(running_ids)            called every poll, for status updates
    """

    def __init__(self, tasks: list[dict], *, max_parallel: int, run_task, is_cancelled=lambda: False,
                 gate_resolution=None, on_skip=lambda task, reason: None, on_tick=lambda running: None,
                 poll_s: float = POLL_S):
        self.tasks = {t["task_id"]: t for t in tasks}
        self.order = [t["task_id"] for t in tasks]
        self.deps = {tid: [d for d in t.get("depends_on", []) if d in self.tasks] for tid, t in self.tasks.items()}
        validate_dag(self.deps)
        self.max_parallel = max(1, int(max_parallel))
        self.run_task, self.is_cancelled, self.gate_resolution = run_task, is_cancelled, gate_resolution
        self.on_skip, self.on_tick, self.poll_s = on_skip, on_tick, poll_s
        self.results: dict[str, str] = {}
        self.max_seen = 0

    def _blocked_by_failure(self, task_id: str) -> str | None:
        for parent in self.deps[task_id]:
            if self.results.get(parent) in ("failed", "skipped"):
                return parent
        return None

    def _can_share(self, task_id: str, running: dict) -> bool:
        owns = self.tasks[task_id].get("owns") or []
        return all(owns and not owns_overlap(owns, self.tasks[other].get("owns") or []) for other in running)

    def run(self) -> dict[str, str]:
        running: dict[str, object] = {}
        pool = ThreadPoolExecutor(max_workers=self.max_parallel)
        try:
            while True:
                cancelled = self.is_cancelled()
                for tid in self.order:
                    if tid in self.results or tid in running:
                        continue
                    failed = self._blocked_by_failure(tid)
                    if failed:
                        self.results[tid] = "skipped"
                        self.on_skip(self.tasks[tid], f"Dependency {failed} did not succeed")
                        continue
                    if cancelled or len(running) >= self.max_parallel:
                        continue
                    if any(self.results.get(d) != "done" for d in self.deps[tid]):
                        continue
                    if self.gate_resolution:
                        resolution = self.gate_resolution(self.tasks[tid])
                        if resolution is None:
                            continue
                        if resolution.strip().lower() == "skip":
                            self.results[tid] = "skipped"
                            self.on_skip(self.tasks[tid], "Skipped by decision gate")
                            continue
                    if running and not self._can_share(tid, running):
                        continue
                    running[tid] = pool.submit(self._guard, tid)
                    self.max_seen = max(self.max_seen, len(running))
                self.on_tick(list(running))
                if not running:
                    if cancelled or all(tid in self.results for tid in self.order):
                        break
                    time.sleep(self.poll_s)  # only gates can be holding tasks back
                    continue
                finished, _ = wait(list(running.values()), timeout=self.poll_s, return_when=FIRST_COMPLETED)
                for tid in [t for t, f in running.items() if f in finished]:
                    self.results[tid] = "done" if running.pop(tid).result() else "failed"
        finally:
            pool.shutdown(wait=True)
        return self.results

    def _guard(self, task_id: str) -> bool:
        try:
            return bool(self.run_task(self.tasks[task_id]))
        except Exception:  # noqa: BLE001 - one task's crash must not stop its siblings
            return False
