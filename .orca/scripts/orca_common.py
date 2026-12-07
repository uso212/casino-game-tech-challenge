#!/usr/bin/env python3
"""Shared helpers for Orca orchestrator scripts (routing, prompts, PIDs, CLI)."""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import subprocess
import sys
import time
import shlex
import tempfile
import difflib
import uuid
from contextlib import contextmanager
from pathlib import Path

import psutil
from jsonschema import Draft7Validator

import orca_store as store
from check_model_updates import FALLBACK_FAMILIES, model_family, resolve_fallback_model

REASON_LABELS = {
    "missing_api_key": "TYPESAFE_API_KEY is absent from the process and Windows user/machine environment",
    "sdk_import_failed": "typesafe-sdk is not installed for this Python interpreter",
    "empty_worker_routes": "orchestrator_config.json has no implementation worker_routes",
    "api_error": "TypeSafe API returned an error",
    "call_failed": "the Jev/TypeSafe call raised an exception",
    "low_confidence": "Jev confidence was below routing.min_confidence",
    "invalid_choice": "Jev returned a worker_routes key that is not in config",
    "config_frontier": "routing.backend is set to frontier (Jev opted out)",
    "dry_run": "--dry-run skipped the TypeSafe API call",
    "no_frontier_role": "Jev fell back but the parent/slice has no target_model_role",
}

WINDOWS_ARGV_LIMIT = 8191
# The batch supervisor runs headless. On Windows every console child it starts (python, git, test commands) would
# otherwise open its own visible console window; pass this to every subprocess call.
NO_WINDOW = {"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}
REPLACE_ATTEMPTS = 20
EMPTY_PROMPT_MARKERS = (
    "You must provide a message",
    "empty prompt",
    "must provide a prompt",
)
SUPPORTED_PROVIDERS = ("codex", "claude", "agy")
_PROVIDER_ALIASES = {"antigravity": "agy"}
USAGE_LIMIT_END_LINES = 8
USAGE_LIMIT_STATUS_LINES = 6

_LOW_USAGE_PERCENT_RE = re.compile(
    r"(?:\byou['’]ve\s+used\s+(\d{1,2})%(?!\d)|"
    r"\b(?:5[- ]?hour|5h|weekly|session|usage)\s+limit\s*[:\-]?\s*(\d{1,2})%(?!\d)\s*used\b)",
    re.IGNORECASE,
)
_HARD_LIMIT_WORDS_RE = re.compile(r"\b(?:reached|exceeded|hit|exhausted|depleted)\b", re.IGNORECASE)

# Hard limits: worker is blocked/refused and cannot continue on this provider.
_REACHED_LIMIT_PATTERNS = (
    (
        "usage_limit",
        re.compile(
            r"\b(?:(?:claude|codex|pro|plus|5[- ]?hour|5h|weekly|session|daily|monthly|usage)\s+)+limit\s+(?:reached|exceeded|hit|exhausted)\b|"
            r"\b(?:reached|exceeded|hit)\s+(?:your\s+)?(?:(?:claude|codex|pro|plus|usage|5[- ]?hour|5h|weekly|session)\s+)*limit\b",
            re.IGNORECASE,
        ),
    ),
    (
        "quota_exhausted",
        re.compile(
            r"\b(?:quota\s+(?:exhausted|exceeded|reached|depleted)|"
            r"out\s+of\s+quota|"
            r"exhausted\s+your\s+(?:quota|capacity)|"
            r"reached\s+your\s+(?:(?:daily|weekly|monthly)\s+)?quota|"
            r"resource[_ ]exhausted|insufficient[_ ]quota)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "percent_exhausted",
        re.compile(
            r"\byou['’]ve\s+used\s+100%(?!\d)"
            r"(?:\s+of\s+(?:your\s+)?(?:(?:5[- ]?hour|5h|weekly|daily|monthly|session|usage|plan|pro|plus|model)\s+)*"
            r"(?:limit|quota|usage|allowance|credits)\b|\s*(?:[.!,;·•\-\n]|$))|"
            r"\b(?:5[- ]?hour|5h|weekly|session|usage)\s+limit\s*[:\-]?\s*(?:100%(?!\d)\s*used|only\s+0%\s*left|0%\s*left)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "refused_call",
        re.compile(
            r"\b(?:tool\s+call\s+refused|request\s+refused|refused\s+tool\s+call)\b[^\n]*\b(?:limit|quota)\b",
            re.IGNORECASE,
        ),
    ),
)

# Soft warnings: worker can still finish; record a note / prepare, never stop, fence or switch.
_WARNING_LIMIT_PATTERNS = (
    (
        "high_usage_percent",
        re.compile(
            r"\byou['’]ve\s+used\s+9\d%(?!\d)"
            r"(?:\s+of\s+(?:your\s+)?(?:(?:5[- ]?hour|5h|weekly|daily|monthly|session|usage|plan|pro|plus|model)\s+)*"
            r"(?:limit|quota|usage|allowance|credits)\b|\s*(?:[.!,;·•\-\n]|$))",
            re.IGNORECASE,
        ),
    ),
    (
        "low_remaining_percent",
        re.compile(
            r"\b(?:5[- ]?hour|5h|weekly|session|usage)\s+limit\s*[:\-]?\s*(?:only\s+)?[1-9]\d?%\s+left\b",
            re.IGNORECASE,
        ),
    ),
    (
        "five_hour_limit",
        re.compile(r"\b(?:5[- ]?hour|5h)\s+(?:usage\s+)?limit\b", re.IGNORECASE),
    ),
    (
        "weekly_limit",
        re.compile(r"\bweekly\s+(?:usage\s+)?limit\b", re.IGNORECASE),
    ),
    (
        "limit_resets",
        re.compile(r"\blimit\s+resets\b", re.IGNORECASE),
    ),
)

_RESET_TIME_PATTERNS = (
    re.compile(r"\bresets?\s+(?:at\s+|in\s+|on\s+)?([^\n.;!]+)", re.IGNORECASE),
    re.compile(r"\btry\s+again\s+(?:at\s+|in\s+|after\s+)([^\n.;!]+)", re.IGNORECASE),
    re.compile(r"\bavailable\s+again\s+(?:at\s+|in\s+|after\s+)([^\n.;!]+)", re.IGNORECASE),
)

_NON_RUNTIME_LINE_RE = re.compile(
    r"^(?:\d+:\s|"                       # read_file / nl line-numbered listing
    r"[^\s:]+:\d+:|"                     # grep / Select-String file:line: output
    r"(?:def|class|return|assert)\b|"    # Python / code lines
    r"(?:#|//|/\*|\*\s|@@\s|\+\+\+\s|---\s)|"  # comments, markdown headings, unified diff headers
    r"\|.*\|\s*$|"                       # markdown table row
    r"[-*]\s+\*\*[^*]+\*\*|"             # markdown bold-label bullet doc
    r"[+-]\s*(?:[-*#>]|\w+\s*=|[\(\{\[\"'`]))"  # diff body quoting doc/code
)
_TEST_LOG_LINE_RE = re.compile(r"\btest_\w+\b.*(?:\.\.\.\s*(?:ok|FAIL|ERROR)|\(text=)")
_ACTIVE_WORK_RE = re.compile(
    r"(?:esc\s+to\s+interrupt|ctrl\+c\s+to\s+(?:interrupt|cancel)|"
    r"[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏◐◓◑◒⣾⣽⣻⢿⡿⣟⣯⣷]|"
    r"(?:^|[\s•·\-*])(?:Working|Thinking|Reasoning|Compacting|Executing)(?:\s*\(|\.{2,3}|\s*…|\s*$))",
    re.IGNORECASE,
)

WORKER_ROLE_TO_DOMAIN = {
    "blender_codegen": "blender",
    "blender_codegen_math": "blender",
    "blender_repair": "blender",
    "blender_vision_qa": "blender",
    "unity_csharp": "unity_csharp",
    "unity_test": "testing",
    "unity_ui": "ui",
    "unity_shaders": "shaders",
    "unity_audio": "audio",
    "unity_ai": "ai_behavior",
    "unity_gameplay": "gameplay",
    "unity_save_economy": "save_economy",
    "unity_scene": "scene_loading",
    "unity_localization": "localization",
    "unity_animation": "animation",
    "unity_art_direction": "art_direction",
}

DEFAULT_ROUTE_DESCRIPTIONS = {
    "blender_codegen": "3D models, geometry, meshes, bpy Python generation, procedural assets",
    "blender_codegen_math": "Blender curves, math-heavy geometry, parametric surfaces",
    "blender_repair": "Repair a failing Blender Python script after headless validation",
    "blender_vision_qa": "Visual QA of Blender renders (normals, origin, geometry)",
    "unity_csharp": "General C# mechanics, MonoBehaviours, ScriptableObjects, core gameplay",
    "unity_test": "EditMode/PlayMode tests, fixtures, assertions",
    "unity_ui": "UI systems, HUD, uGUI, UI Toolkit, screens and modals",
    "unity_shaders": "Shader Graph, HLSL, URP render features, post-processing",
    "unity_audio": "Audio management, mixer DSP, procedural beds, dynamic BGM",
    "unity_ai": "Enemy behavior, NavMesh, AI navigation, grid sync",
    "unity_gameplay": "Ability system, potion brewing, elemental interactions, status effects",
    "unity_save_economy": "Save system, serialization, wallets, economy, upgrades",
    "unity_scene": "Scene director, Addressables, stage sockets SCN_Stage_1..4",
    "unity_localization": "Localization, string tables, CJK fallbacks, localized copy",
    "unity_animation": "Animation cues, Animator controllers, timelines, cue maps, rig/clip wiring",
    "unity_art_direction": "Art direction, Torchlit Coven palette, lighting, fog, cel-shader, environment look",
    "code_audit": "Style, GC, boxing, LINQ in hot paths, null safety",
    "architecture_audit": "Package boundaries, frozen contracts, coupling, system integrity",
}

EXCLUDED_WORKER_KEYS = ("reviewer_code", "reviewer_large", "utility", "blender_repair", "blender_vision_qa")


def find_repo_root() -> Path:
    p = Path.cwd()
    while p != p.parent:
        if (p / ".git").exists() or (p / ".git").is_file():
            return p
        p = p.parent
    return Path.cwd()


def is_linked_git_worktree(repo_root: Path) -> bool:
    """True when this checkout is a linked worktree (.git is a file), not the primary tree."""
    return (repo_root / ".git").is_file()


def require_primary_checkout(repo_root: Path) -> None:
    """Workers edit the current branch. A linked worktree is not that checkout."""
    if not is_linked_git_worktree(repo_root):
        return
    print("[orca] Error: this Git checkout is a linked worktree, not the project's primary working tree.")
    print("[orca] Run @orchestration / orca_dispatch from the branch in the main project folder that should receive the edits.")
    print("[orca] Package submodules are not usable from `git worktree add` checkouts or `.orca/worktrees/<task>`.")
    sys.exit(1)


_IGNORED_CHANGE_PREFIXES = (
    ".orca/",
    "graphify-out/",
    "Library/",
    "Temp/",
    "Logs/",
    "obj/",
    "UserSettings/",
)


def current_branch(repo_root: Path) -> str:
    proc = subprocess.run(
        ["git", "rev-parse", "--abbrev-ref", "HEAD"],
        cwd=str(repo_root),
        capture_output=True,
        text=True,
        errors="replace",
        **NO_WINDOW,
    )
    name = (proc.stdout or "").strip()
    return name or "HEAD"


def _ignored_change(path: str) -> bool:
    norm = path.replace("\\", "/")
    while norm.startswith("./"):
        norm = norm[2:]
    return any(norm == prefix.rstrip("/") or norm.startswith(prefix) for prefix in _IGNORED_CHANGE_PREFIXES)


def _porcelain_paths(repo: Path) -> list[str]:
    result = subprocess.run(
        ["git", "-c", "status.renames=false", "status", "--porcelain=v1", "-z", "-uall", "--ignore-submodules=none"],
        cwd=repo, capture_output=True, check=True, **NO_WINDOW,
    )
    return [part[3:].decode("utf-8", errors="surrogateescape") for part in result.stdout.split(b"\0") if part]


def _stream_state(stream) -> dict:
    first = stream.read(8192)
    binary = b"\\0" in first
    digest = hashlib.sha256(first)
    parts = [] if binary else [first]
    while True:
        block = stream.read(1024 * 1024)
        if not block:
            break
        digest.update(block)
        if not binary:
            parts.append(block)
    return {"hash": digest.hexdigest(), "text": "" if binary else b"".join(parts).decode("utf-8", errors="replace"),
            "binary": binary}


def _content_state(data: bytes | None) -> dict:
    if data is None:
        return {"hash": None, "text": "", "binary": False}
    return _stream_state(io.BytesIO(data))


def checkout_snapshot(repo_root: Path) -> dict:
    """Capture dirty file contents without truncation, recursively through submodules."""
    files = {}
    def visit(repo, prefix=""):
        for rel in _porcelain_paths(repo):
            full = prefix + rel
            if _ignored_change(full) or _ignored_change(rel):
                continue
            path = repo / rel
            if path.is_dir() and (path / ".git").exists():
                revision = subprocess.run(["git", "rev-parse", "HEAD"], cwd=path,
                                          capture_output=True, check=True, **NO_WINDOW).stdout.strip()
                files[full] = {**_content_state(revision), "repo": str(repo), "rel": rel, "mode": "160000"}
                visit(path, full + "/")
                continue
            if path.is_symlink():
                data = os.readlink(path).encode("utf-8")
                state = _content_state(data)
            elif path.is_file():
                with path.open("rb") as stream:
                    state = _stream_state(stream)
            else:
                state = _content_state(None)
            mode = ("120000" if path.is_symlink() else
                    "100755" if sys.platform != "win32" and path.is_file() and path.stat().st_mode & 0o111 else
                    "100644" if path.is_file() else None)
            files[full] = {**state, "repo": str(repo), "rel": rel, "mode": mode}
    visit(repo_root)
    return files


def _head_state(entry: dict) -> dict:
    tree = subprocess.run(["git", "ls-tree", "-z", "HEAD", "--", entry["rel"]],
                          cwd=entry["repo"], capture_output=True, **NO_WINDOW).stdout
    mode = tree.split(b" ", 1)[0].decode("ascii") if tree else None
    if mode == "160000":
        revision = tree.split(b"\t", 1)[0].split(b" ")[2]
        return {**_content_state(revision), "mode": mode}
    with subprocess.Popen(["git", "show", f"HEAD:{entry['rel']}"], cwd=entry["repo"],
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **NO_WINDOW) as proc:
        state = _stream_state(proc.stdout)
        return {**(state if proc.wait() == 0 else _content_state(None)), "mode": mode}


def changes_since(repo_root: Path, before: dict, after: dict | None = None, paths_filter=None) -> dict:
    """Diff against this worker's start, including edits to already dirty files."""
    after = checkout_snapshot(repo_root) if after is None else after
    paths, chunks = [], []
    candidates = before.keys() | after.keys()
    if paths_filter is not None:
        candidates &= set(paths_filter)
    for path in sorted(candidates):
        entry = after.get(path) or before[path]
        old = before[path] if path in before else _head_state(entry)
        new = after[path] if path in after else _head_state(entry)
        if old["hash"] == new["hash"] and old.get("mode") == new.get("mode"):
            continue
        paths.append(path)
        if old.get("mode") != new.get("mode"):
            chunks.append(f"File mode changed: {path} ({old.get('mode')} -> {new.get('mode')})\n")
        if old["binary"] or new["binary"]:
            chunks.append(f"Binary file changed: {path} ({old['hash']} -> {new['hash']})\n")
        else:
            delta = difflib.unified_diff(
                old["text"].splitlines(keepends=True), new["text"].splitlines(keepends=True),
                fromfile=f"a/{path}", tofile=f"b/{path}")
            chunks.append("".join(line if line.endswith("\\n") else line + "\\n\\ No newline at end of file\\n"
                                  for line in delta))
            if old["text"] == new["text"]:
                chunks.append(f"Empty file added/deleted: {path}\n")
    return {"paths": paths, "diff": "\n".join(chunks), "stat": "\n".join(paths), "empty": not paths}


def collect_implementation_changes(repo_root: Path, diff_limit: int | None = None) -> dict:
    # Compatibility helper; fingerprints and review artifacts are never truncated.
    return changes_since(repo_root, {})


def load_json(path: Path) -> dict:
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as f:
            temporary = Path(f.name)
            json.dump(data, f, indent=2)
        # On Windows another process (a parallel worker reading it, an indexer, antivirus) can briefly hold the
        # destination open, which makes the replace fail with "Access is denied". Retry before giving up.
        for attempt in range(REPLACE_ATTEMPTS):
            try:
                os.replace(temporary, path)
                break
            except PermissionError:
                if attempt == REPLACE_ATTEMPTS - 1:
                    raise
                time.sleep(0.05 * (attempt + 1))
    finally:
        if temporary and temporary.exists():
            temporary.unlink()


def save_status(repo_root: Path, task_id: str, data: dict) -> None:
    """Write <task>_status.json (what intake and the skills read) and mirror it into the state store."""
    write_json(repo_root / f".orca/tasks/{validate_id(task_id)}_status.json", data)
    try:
        store.upsert_task(repo_root, task_id, status=data.get("status"), attempt_id=data.get("attempt_id"),
                          detail={k: v for k, v in data.items() if k not in ("status", "attempt_id", "task_id")} or None)
    except Exception as exc:  # noqa: BLE001 - the JSON file stays authoritative if the store is unavailable
        print(f"[orca] State store not updated for {task_id}: {exc}")


def validate_id(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,179}", value):
        raise ValueError(f"Unsafe task/slice id: {value!r}")
    reserved = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
    if value.upper() in reserved:
        raise ValueError(f"Reserved filename: {value}")
    return value


def validate_schema(data, schema: dict) -> None:
    errors = list(Draft7Validator(schema).iter_errors(data))
    if errors:
        raise ValueError("; ".join(error.message for error in errors[:5]))


def render_task_context(task: dict, repo_root: Path) -> str:
    """Render explicit delegation requirements; legacy tasks keep their full context."""
    original = task.get("original_prompt") or task.get("prompt") or ""
    handoff = task.get("handoff")
    if handoff is None:
        parts = ["## Original request (legacy manifest)", original]
        sliced = task.get("slice_prompt", "").strip()
        if sliced and sliced != original.strip():
            parts += ["## Assigned slice", sliced]
    else:
        schema = load_json(repo_root / ".orca/schemas/task_contract.schema.json")
        validate_schema(handoff, schema["definitions"]["handoff"])
        parent_id = validate_id(task.get("parent_task_id") or task["task_id"])
        source = repo_root / f".orca/tasks/{parent_id}_original_prompt.md"
        # Preserve the source exactly; never overwrite conflicting context during a retry.
        with file_lock(source.with_suffix(".lock")):
            if source.exists():
                if source.read_bytes() != original.encode("utf-8"):
                    raise ValueError("Saved original request differs from this task's context")
            else:
                write_prompt_file(source, original)
        parts = ["## Objective", handoff["objective"]]
        for key, title in (("scope", "Scope"), ("context", "Essential context"),
                           ("constraints", "Mandatory constraints"),
                           ("acceptance_criteria", "Acceptance criteria"),
                           ("references", "Supporting references")):
            values = handoff.get(key, [])
            if values:
                parts += [f"## {title}", "\n".join(f"- {value}" for value in values)]
        parts += ["## Original request reference", str(source),
                  "Consult the original request when requirements are ambiguous or conflict. "
                  "Explicit user requirements take precedence; do not expand beyond the assigned scope. "
                  "Read supporting references when needed, not the entire parent request by default."]
    if task.get("shared_constraints"):
        parts += ["## Shared mandatory constraints",
                  "\n".join(f"- {value}" for value in task["shared_constraints"])]
    return "\n\n".join(parts)


def command_argv(command) -> list[str]:
    """Prefer argv arrays; retain quoted legacy command strings without a shell."""
    if isinstance(command, list):
        if not command or any(not isinstance(x, str) for x in command):
            raise ValueError("Command must be a nonempty array of strings")
        return command.copy()
    if not isinstance(command, str) or not command.strip():
        raise ValueError("Empty or invalid command")
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes
        parse = ctypes.windll.shell32.CommandLineToArgvW
        parse.argtypes = [wintypes.LPCWSTR, ctypes.POINTER(ctypes.c_int)]
        parse.restype = ctypes.POINTER(wintypes.LPWSTR)
        count = ctypes.c_int()
        result = parse(command, ctypes.byref(count))
        if not result:
            raise ValueError("Invalid Windows command line")
        try:
            return [result[i] for i in range(count.value)]
        finally:
            free = ctypes.windll.kernel32.LocalFree
            free.argtypes = [ctypes.c_void_p]
            free.restype = ctypes.c_void_p
            free(result)
    return shlex.split(command)


@contextmanager
def file_lock(path: Path, timeout: float = 30):
    """OS-backed lock: automatically released if its owner crashes."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as stream:
        stream.seek(0, 2)
        if stream.tell() == 0:
            stream.write(b"0")
            stream.flush()
        deadline = time.monotonic() + timeout
        while True:
            try:
                stream.seek(0)
                if sys.platform == "win32":
                    import msvcrt
                    msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise TimeoutError(f"Another orchestration owns {path}")
                time.sleep(0.1)
        try:
            yield
        finally:
            stream.seek(0)
            if sys.platform == "win32":
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream, fcntl.LOCK_UN)


def load_skill_text(repo_root: Path, skills_dir: str, name: str) -> str:
    return (repo_root / skills_dir / name / "SKILL.md").read_text(encoding="utf-8")


def routing_config(config: dict) -> dict:
    routing = config.get("routing") or {}
    return {
        "backend": routing.get("backend", "jev"),
        "fallback": routing.get("fallback", "frontier"),
        "jev_model": routing.get("jev_model", "jev-latest"),
        "min_confidence": float(routing.get("min_confidence", 0.5)),
    }


def domain_for_role(role: str) -> str:
    return WORKER_ROLE_TO_DOMAIN.get(role, "unity_csharp")


def is_blender_role(role: str) -> bool:
    return domain_for_role(role) == "blender"


def implementation_worker_keys(config: dict) -> list[str]:
    keys = []
    for key in (config.get("worker_routes") or {}):
        if key in EXCLUDED_WORKER_KEYS or key.startswith("reviewer_"):
            continue
        keys.append(key)
    return keys


def route_description(config: dict, table: str, key: str) -> str:
    routes = config.get(table) or {}
    route = routes.get(key)
    if isinstance(route, dict) and route.get("routing_description"):
        return route["routing_description"]
    if key in DEFAULT_ROUTE_DESCRIPTIONS:
        return DEFAULT_ROUTE_DESCRIPTIONS[key]
    return key.replace("_", " ")


def worker_choice_criteria(config: dict) -> dict:
    criteria = {key: route_description(config, "worker_routes", key) for key in implementation_worker_keys(config)}
    criteria["none"] = "No worker needed for this slice"
    return criteria


def review_choice_criteria(config: dict) -> dict:
    reviews = config.get("review_routes") or {}
    if not reviews:
        return {
            "code_audit": DEFAULT_ROUTE_DESCRIPTIONS["code_audit"],
            "architecture_audit": DEFAULT_ROUTE_DESCRIPTIONS["architecture_audit"],
        }
    return {key: route_description(config, "review_routes", key) for key in reviews}


def sanitize_cmd(cmd: str) -> str:
    return re.sub(r"\bagy\s+run\b", "agy", cmd)


_EFFORT_SUFFIX = re.compile(r"-(low|medium|high|xhigh|max)$")


def _model_encodes_effort(parts: list[str]) -> bool:
    """agy model ids such as gemini-3.8-flash-high already carry the effort, and agy rejects an extra --effort
    next to them ("--model ... conflicts with --effort=medium")."""
    for index, part in enumerate(parts):
        if part == "--model" and index + 1 < len(parts):
            model = parts[index + 1]
        elif part.startswith(("--model=", "-m=")):
            model = part.split("=", 1)[1]
        else:
            continue
        if _EFFORT_SUFFIX.search(model):
            return True
    return False


def resolve_cli_command(route_cfg) -> list[str]:
    command = route_cfg.get("command", "") if isinstance(route_cfg, dict) else route_cfg
    parts = command_argv(command)
    name = Path(parts[0]).stem.lower()
    if name == "agy" and len(parts) > 1 and parts[1] == "run":
        parts.pop(1)
    effort = route_cfg.get("reasoning_effort") if isinstance(route_cfg, dict) else None
    if (effort and name in ("agy", "claude") and "--effort" not in parts
            and not (name == "agy" and _model_encodes_effort(parts))):
        parts += ["--effort", effort]
    if effort and name == "opencode" and "--variant" not in parts and "--reasoning-effort" not in parts:
        parts += ["--variant", effort]
    return parts


def _normalize_provider(name: str | None) -> str | None:
    if not isinstance(name, str) or not name.strip():
        return None
    key = name.strip().lower()
    return _PROVIDER_ALIASES.get(key, key)


def route_provider(route_cfg) -> str | None:
    """Return the canonical CLI provider ('codex', 'claude', 'agy', ...) for a worker route."""
    try:
        parts = resolve_cli_command(route_cfg)
    except ValueError:
        return None
    if not parts:
        return None
    return _normalize_provider(Path(parts[0]).stem.lower())


def _extract_model_and_effort(route_cfg, *, infer_effort=True) -> tuple[str, str | None]:
    parts = resolve_cli_command(route_cfg)
    model = ""
    effort = route_cfg.get("reasoning_effort") if isinstance(route_cfg, dict) else None
    for index, part in enumerate(parts):
        if part in ("--model", "-m") and index + 1 < len(parts):
            model = parts[index + 1]
        elif part.startswith(("--model=", "-m=")):
            model = part.split("=", 1)[1]
        elif part == "--effort" and index + 1 < len(parts):
            effort = parts[index + 1]
        elif part.startswith("--effort="):
            effort = part.split("=", 1)[1]
        elif part.startswith("model_reasoning_effort="):
            effort = part.split("=", 1)[1]
    if infer_effort and model and (not effort or route_provider(route_cfg) == "agy"):
        suffix = _EFFORT_SUFFIX.search(model.lower())
        if suffix:
            effort = suffix.group(1)
    return model.lower(), (effort.strip().lower() if isinstance(effort, str) and effort.strip() else None)


def route_model_id(route_cfg) -> str:
    return _extract_model_and_effort(route_cfg)[0]


def route_family(route_cfg) -> str | None:
    """Return the current worker's equivalent model family, if the table covers it."""
    model, effort = _extract_model_and_effort(route_cfg)
    return model_family(route_provider(route_cfg), model, effort)


def route_equivalence_row(route_cfg) -> str | None:
    provider, family = route_provider(route_cfg), route_family(route_cfg)
    return next((name for name, row in FALLBACK_FAMILIES.items() if row.get(provider) == family), None) if family else None


def usage_budget_config(config: dict, *, today=None, now=None) -> dict:
    """Validate budget records and mark expired readings unknown without mutating config."""
    from datetime import date, datetime, timedelta, timezone
    today = today or date.today()
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    raw = config.get("usage_budget", {})
    if not isinstance(raw, dict):
        raise ValueError("usage_budget must be an object")
    allowed_optional = {"five_hour_used_percent", "five_hour_resets_at"}
    result = {}
    for provider, entry in raw.items():
        if provider not in SUPPORTED_PROVIDERS or not isinstance(entry, dict):
            raise ValueError(f"Invalid usage_budget provider: {provider}")
        if not {"weekly_used_percent", "weekly_resets_on", "reset_available", "short_tasks_only", "updated_on"} <= set(entry):
            raise ValueError(f"Invalid usage_budget fields for {provider}")
        unknown_keys = set(entry) - {"weekly_used_percent", "weekly_resets_on", "reset_available", "short_tasks_only", "updated_on", *allowed_optional}
        if unknown_keys:
            raise ValueError(f"Invalid usage_budget fields for {provider}")
        percent = entry["weekly_used_percent"]
        if isinstance(percent, bool) or not isinstance(percent, (int, float)) or not 0 <= percent <= 100:
            raise ValueError(f"Invalid weekly_used_percent for {provider}")
        five_hr = entry.get("five_hour_used_percent")
        if five_hr is not None and (isinstance(five_hr, bool) or not isinstance(five_hr, (int, float)) or not 0 <= five_hr <= 100):
            raise ValueError(f"Invalid five_hour_used_percent for {provider}")
        fh_resets = entry.get("five_hour_resets_at")
        fh_reset_dt = None
        if fh_resets is not None:
            try:
                fh_reset_dt = datetime.fromisoformat(fh_resets)
                if fh_reset_dt.tzinfo is None:
                    fh_reset_dt = fh_reset_dt.replace(tzinfo=timezone.utc)
            except (TypeError, ValueError):
                raise ValueError(f"Invalid five_hour_resets_at for {provider}") from None
        if not all(isinstance(entry[key], bool) for key in ("reset_available", "short_tasks_only")):
            raise ValueError(f"Invalid usage_budget flags for {provider}")
        try:
            updated = date.fromisoformat(entry["updated_on"])
            reset = date.fromisoformat(entry["weekly_resets_on"])
        except (TypeError, ValueError):
            raise ValueError(f"Invalid usage_budget date for {provider}") from None
        if updated > today or today - updated > timedelta(days=7) or today > reset:
            result[provider] = None
        else:
            copied = dict(entry)
            if fh_reset_dt is not None and now >= fh_reset_dt:
                copied["five_hour_used_percent"] = 0
                copied.pop("five_hour_resets_at", None)
            result[provider] = copied
    return result


def validate_worker_route(route, config: dict, *, task_size=None, enforce_short=False) -> None:
    provider = route_provider(route)
    if provider not in SUPPORTED_PROVIDERS:
        return
    model, effort = _extract_model_and_effort(route, infer_effort=False)
    if not model or not effort:
        raise ValueError("Worker command requires explicit model and effort")
    if "astra" in model:
        raise ValueError("Astra is not allowed for workers")
    budget = usage_budget_config(config).get(provider)
    if budget is None:
        print(f"[usage budget] {provider}: weekly usage unknown; refresh the reading.", file=sys.stderr)
    else:
        print(f"[usage budget] {provider}: {budget['weekly_used_percent']}% used; resets {budget['weekly_resets_on']}.", file=sys.stderr)
        if budget["short_tasks_only"]:
            row = route_equivalence_row(route)
            alternatives = [p for p in FALLBACK_FAMILIES.get(row, {}) if p != provider]
            message = f"{provider} is restricted to short tasks; equal-family providers: {', '.join(alternatives)}"
            if enforce_short and task_size != "short":
                raise ValueError(message)
            print(f"[usage budget] {message}", file=sys.stderr)


def provider_fallbacks_config(config: dict) -> dict | None:
    """Validate optional worker fallback config against the fixed equivalence table."""
    if not isinstance(config, dict) or config.get("provider_fallbacks") is None:
        return None
    raw = config["provider_fallbacks"]
    if not isinstance(raw, dict):
        raise ValueError("provider_fallbacks must be an object")
    if "tiers" in raw:
        raise ValueError("provider_fallbacks.tiers is obsolete; replace the block with order and families from the sample")
    unknown = set(raw) - {"order", "families"}
    if unknown:
        raise ValueError(f"Unknown keys in provider_fallbacks: {sorted(unknown)}")
    raw_order = raw.get("order")
    if not isinstance(raw_order, list) or not raw_order:
        raise ValueError("provider_fallbacks.order must be a non-empty list of providers")
    order = []
    for item in raw_order:
        provider = _normalize_provider(item)
        if provider not in SUPPORTED_PROVIDERS:
            raise ValueError(f"Unsupported provider in provider_fallbacks.order: {item!r}")
        if provider in order:
            raise ValueError(f"Duplicate provider in provider_fallbacks.order: {provider}")
        order.append(provider)

    families = raw.get("families")
    if not isinstance(families, dict) or set(families) != set(FALLBACK_FAMILIES):
        raise ValueError("provider_fallbacks.families must define the opus, sonnet and haiku rows")
    for name, row in FALLBACK_FAMILIES.items():
        expected = {provider: row[provider] for provider in order}
        if families[name] != expected:
            raise ValueError(f"provider_fallbacks.families.{name} must use {expected}")
    return {"order": order, "families": families}


def next_provider_fallback(config: dict, current_route, tried_providers=(), *,
                           origin_route=None, state_dir: Path | None = None) -> tuple[str, dict] | None:
    """Resolve the next untried provider within the original worker's equivalence row."""
    fb = provider_fallbacks_config(config)
    if fb is None:
        return None
    original = current_route if origin_route is None else origin_route
    row = route_equivalence_row(original)
    if row is None or route_equivalence_row(current_route) != row:
        return None
    _, requested_effort = _extract_model_and_effort(original)
    tried = {_normalize_provider(p) for p in tried_providers if p}
    tried.add(route_provider(current_route))
    commands = {"codex": ["codex", "exec", "-m"], "claude": ["claude", "-p", "--model"], "agy": ["agy", "--model"]}
    for provider in fb["order"]:
        if provider in tried:
            continue
        family = fb["families"][row][provider]
        resolved = resolve_fallback_model(provider, family, requested_effort, state_dir=state_dir)
        if resolved is None:
            print(f"[orca_worker] No available model for {provider}:{family}; checking the next provider in the same row.")
            continue
        model, effort, source = resolved
        command = [*commands[provider], model]
        if provider == "codex" and effort:
            command += ["-c", f"model_reasoning_effort={effort}"]
        return provider, {"command": command, "reasoning_effort": effort, "family": family,
                          "model_id": model, "catalog_source": source}
    return None


def _tail_excerpt(text: str, max_lines: int = USAGE_LIMIT_END_LINES) -> str:
    if not text:
        return ""
    lines = [line for line in text.splitlines() if line.strip()]
    return "\n".join(lines[-max_lines:])


def _trim_balanced_parens(value: str) -> str:
    """Keep balanced parentheticals like '(America/Mexico_City)' while stripping an unmatched trailing ')'."""
    while value.endswith(")") and value.count(")") > value.count("("):
        value = value[:-1].rstrip()
    return value


def _extract_reset_time(text: str) -> str | None:
    for pattern in _RESET_TIME_PATTERNS:
        match = pattern.search(text)
        if match:
            value = _trim_balanced_parens(match.group(1).strip(" \t\r\n.,;:-"))
            if value:
                return value[:80]
    return None


def _is_quoted_span(line: str, start: int, end: int) -> bool:
    """True when line[start:end] sits inside quotes or backticks (doc/code/test quoting a limit phrase)."""
    for quote in ('"', "`", "'"):
        idx = 0
        while True:
            open_pos = line.find(quote, idx)
            if open_pos == -1 or open_pos >= start:
                break
            if quote == "'" and open_pos > 0 and line[open_pos - 1].isalnum():
                idx = open_pos + 1
                continue
            search = open_pos + 1
            while True:
                close_pos = line.find(quote, search)
                if close_pos == -1:
                    break
                if quote == "'" and close_pos + 1 < len(line) and line[close_pos + 1].isalnum():
                    search = close_pos + 1
                    continue
                if open_pos < start and end <= close_pos:
                    return True
                idx = close_pos + 1
                break
            else:
                break
            if close_pos == -1:
                break
    return False


def _is_non_runtime_line(stripped: str) -> bool:
    """True for documentation, numbered file listings, diffs, code, or unittest logs rather than live CLI output."""
    return bool(_NON_RUNTIME_LINE_RE.match(stripped) or _TEST_LOG_LINE_RE.search(stripped))


def _agent_actively_working(text: str) -> bool:
    """True when the visible status area shows active agent indicators (esc to interrupt, Working, spinners)."""
    if not isinstance(text, str) or not text.strip():
        return False
    return bool(_ACTIVE_WORK_RE.search(text))


def detect_usage_limit(text: str) -> dict | None:
    """Detect provider usage/quota messages in CLI output or terminal status area.

    Returns {"level": "reached"|"warning", "reason": ..., "matched": ..., "reset_time": str|None} or None.
    "reached" takes precedence over "warning". Quoted doc/code/test lines are ignored.
    Only "reached" may end, stall-report, fence or switch a worker; "warning" only records a note.
    """
    if not isinstance(text, str) or not text.strip():
        return None
    warning_hit = None
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or _is_non_runtime_line(stripped):
            continue
        low = _LOW_USAGE_PERCENT_RE.search(stripped)
        if low and not _HARD_LIMIT_WORDS_RE.search(stripped):
            pct = int(low.group(1) or low.group(2))
            if pct < 90:
                continue
        for reason, pattern in _REACHED_LIMIT_PATTERNS:
            match = pattern.search(stripped)
            if match and not _is_quoted_span(stripped, match.start(), match.end()):
                reset_time = _extract_reset_time(stripped) or _extract_reset_time(text)
                return {"level": "reached", "reason": reason, "matched": match.group(0), "reset_time": reset_time}
        if warning_hit is None:
            for reason, pattern in _WARNING_LIMIT_PATTERNS:
                match = pattern.search(stripped)
                if match and not _is_quoted_span(stripped, match.start(), match.end()):
                    reset_time = _extract_reset_time(stripped) or _extract_reset_time(text)
                    warning_hit = {"level": "warning", "reason": reason, "matched": match.group(0),
                                   "reset_time": reset_time}
                    break
    return warning_hit


def write_prompt_file(path: Path, text: str) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    encoded = text.encode("utf-8")
    path.write_bytes(encoded)
    return len(encoded)


def prompt_digest(text: str) -> dict:
    data = (text or "").encode("utf-8")
    return {
        "chars": len(text or ""),
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }


def get_api_key(name: str) -> str | None:
    """Read a process key, then Windows user/machine environment if not inherited."""
    value = os.environ.get(name)
    if value and value.strip():
        return value
    if sys.platform != "win32":
        return None
    import winreg

    for hive, path in (
        (winreg.HKEY_CURRENT_USER, "Environment"),
        (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
    ):
        try:
            with winreg.OpenKey(hive, path) as key:
                value, kind = winreg.QueryValueEx(key, name)
            if kind in (winreg.REG_SZ, winreg.REG_EXPAND_SZ) and value.strip():
                return value
        except OSError:
            continue
    return None


def check_typesafe_sdk() -> dict:
    info = {
        "installed": False,
        "version": None,
        "path": None,
        "python": sys.executable,
        "error": None,
        "api_key_present": bool(get_api_key("TYPESAFE_API_KEY")),
    }
    try:
        import typesafe_sdk
        info["installed"] = True
        info["version"] = getattr(typesafe_sdk, "__version__", "unknown")
        info["path"] = getattr(typesafe_sdk, "__file__", None)
    except Exception as exc:
        info["error"] = f"{type(exc).__name__}: {exc}"
    return info


def reason_label(reason: str | None, detail: str | None = None) -> str:
    if not reason:
        return detail or "n/a"
    base = REASON_LABELS.get(reason, reason)
    if detail and detail != base:
        return f"{base} ({detail})"
    return base


def pids_path(repo_root: Path, task_id: str) -> Path:
    return repo_root / f".orca/tasks/{validate_id(task_id)}.pids.json"


def load_pids(repo_root: Path, task_id: str) -> dict:
    path = pids_path(repo_root, task_id)
    if path.exists():
        return load_json(path)
    return {}


def record_pid(repo_root: Path, task_id: str, role: str, pid: int) -> None:
    try:
        process = psutil.Process(pid)
        identity = {"pid": pid, "created": process.create_time()}
    except psutil.Error:
        return
    path = pids_path(repo_root, task_id)
    with file_lock(path.with_suffix(".lock")):
        data = load_pids(repo_root, task_id)
        data[role] = identity
        write_json(path, data)


class OrcaTabError(RuntimeError):
    """Orca could not open an agent tab in the main project workspace."""


AGENT_EXIT_MARKER = "ORCA_AGENT_EXIT:"


def orca_executable() -> str:
    return os.environ.get("ORCA_CLI_COMMAND") or "orca"


def orca_json(args: list[str], *, timeout: float = 30, check: bool = True) -> dict:
    """Run the Orca CLI and return its JSON payload. Never opens a console window.

    With check=False an ``ok: false`` payload is returned instead of raised, so callers can read
    its error code. Transport failures (no CLI, timeout, non-JSON) always raise OrcaTabError.
    """
    command = [orca_executable(), *args, "--json"]
    run_kwargs: dict = {
        "capture_output": True,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
        "timeout": timeout,
    }
    if sys.platform == "win32":
        run_kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    try:
        result = subprocess.run(command, **run_kwargs)
    except FileNotFoundError as exc:
        raise OrcaTabError(f"Orca CLI not found ({orca_executable()}).") from exc
    except subprocess.TimeoutExpired as exc:
        raise OrcaTabError(f"Orca CLI timed out after {timeout}s ({' '.join(args[:3])}).") from exc
    raw = (result.stdout or "").strip()
    if not raw:
        detail = (result.stderr or "").strip() or f"exit {result.returncode}"
        raise OrcaTabError(f"Orca CLI returned no JSON ({' '.join(args[:3])}): {detail}")
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise OrcaTabError(f"Orca CLI returned non-JSON: {raw[:400]}") from exc
    if check and not payload.get("ok", False):
        raise OrcaTabError(f"Orca command failed ({' '.join(args[:3])}): {payload.get('error') or payload}")
    return payload


def main_project_worktree_id(repo_root: Path) -> str:
    """Orca workspace id for this primary checkout. Does not create a worktree."""
    payload = orca_json(["worktree", "list"])
    want = repo_root.resolve().as_posix().rstrip("/").lower()
    match = None
    for worktree in payload.get("result", {}).get("worktrees") or []:
        path = str(worktree.get("path") or "").replace("\\", "/").rstrip("/").lower()
        if path != want:
            continue
        match = worktree
        if worktree.get("isMainWorktree"):
            break
    if not match or not match.get("isMainWorktree") or not match.get("id"):
        raise OrcaTabError(
            "Open the main project folder in Orca on the branch that should receive the edits. "
            "Dispatch does not create a git worktree."
        )
    return str(match["id"])


def _ps_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _sh_quote(value: str) -> str:
    return "'" + value.replace("'", "'\"'\"'") + "'"


def agent_shell_command(argv: list[str], *, report_exit: bool) -> str:
    """Shell text for an Orca tab. The argv is the agent; the shell stays open afterwards."""
    if not argv:
        raise OrcaTabError("Refusing to open an Orca tab with an empty agent command.")
    if sys.platform == "win32":
        launched = "& " + " ".join(_ps_quote(part) for part in argv)
        if not report_exit:
            return launched
        return (
            launched
            + "; $ok = $?; $code = $LASTEXITCODE; "
            + "if (-not $ok -and ($null -eq $code -or $code -eq 0)) { $code = 1 }; "
            + "if ($null -eq $code) { $code = 0 }; "
            + 'Write-Output ("' + AGENT_EXIT_MARKER + '" + $code)'
        )
    launched = " ".join(_sh_quote(part) for part in argv)
    if not report_exit:
        return launched
    return launched + "; code=$?; printf '%s%s\\n' '" + AGENT_EXIT_MARKER + "' \"$code\""


def create_agent_tab(repo_root: Path, title: str, argv: list[str], *, report_exit: bool) -> dict:
    """Open a tab in the main project Orca workspace and run the agent there."""
    worktree_id = main_project_worktree_id(repo_root)
    command = agent_shell_command(argv, report_exit=report_exit)
    payload = orca_json([
        "terminal", "create",
        "--worktree", f"id:{worktree_id}",
        "--title", title,
        "--command", command,
    ])
    terminal = (payload.get("result") or {}).get("terminal") or {}
    if not terminal.get("handle"):
        raise OrcaTabError("Orca created a terminal without a handle.")
    return terminal


def record_terminal(repo_root: Path, task_id: str, role: str, terminal: dict) -> None:
    path = pids_path(repo_root, task_id)
    with file_lock(path.with_suffix(".lock")):
        data = load_pids(repo_root, task_id)
        tabs = data.setdefault("terminals", [])
        tabs.append({"role": role, "handle": terminal.get("handle"),
                     "title": terminal.get("title") or role, "worktreeId": terminal.get("worktreeId")})
        write_json(path, data)
    if terminal.get("handle"):
        store.register_terminal(repo_root, str(terminal["handle"]), task_id, role)


def close_recorded_terminals(repo_root: Path, task_id: str, exclude_roles=()) -> None:
    data = load_pids(repo_root, task_id)
    for tab in data.get("terminals") or []:
        if not isinstance(tab, dict) or not tab.get("handle") or tab.get("role") in exclude_roles:
            continue
        handle = str(tab["handle"])
        print(f"[orca_cleanup] Closing {tab.get('role') or 'agent'} tab {handle} for {task_id}")
        try:
            orca_json(["terminal", "close", "--terminal", handle])
            store.set_terminal_state(repo_root, handle, "released")
        except OrcaTabError as exc:
            print(f"[orca_cleanup] Tab already gone or not closable: {exc}")


def _terminal_tail(handle: str) -> str:
    payload = orca_json(["terminal", "read", "--terminal", handle, "--limit", "200"])
    terminal = (payload.get("result") or {}).get("terminal") or {}
    return "\n".join(str(line) for line in (terminal.get("tail") or []))


def read_terminal_transcript(handle: str) -> str:
    payload = orca_json(["terminal", "read", "--terminal", handle, "--limit", "1000"])
    terminal = (payload.get("result") or {}).get("terminal") or {}
    if not terminal.get("limited"):
        return "\n".join(str(line) for line in (terminal.get("tail") or []))
    cursor = str(terminal.get("oldestCursor") or "0")
    lines: list[str] = []
    for _ in range(100):
        payload = orca_json([
            "terminal", "read", "--terminal", handle, "--cursor", cursor, "--limit", "1000",
        ])
        terminal = (payload.get("result") or {}).get("terminal") or {}
        lines.extend(str(line) for line in (terminal.get("tail") or []))
        nxt = terminal.get("nextCursor")
        if not terminal.get("limited") or not nxt or str(nxt) == cursor:
            break
        cursor = str(nxt)
    return "\n".join(lines)


def _agent_exit_code(text: str) -> int | None:
    code = None
    for line in text.splitlines():
        if AGENT_EXIT_MARKER not in line:
            continue
        raw = line.split(AGENT_EXIT_MARKER, 1)[1].strip()
        try:
            code = int(raw)
        except ValueError:
            continue
    return code


def wait_agent_tab(handle: str, timeout_s: int = 1800) -> tuple[int, str]:
    """Wait until the agent in an Orca tab exits. The tab stays open."""
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            tail = _terminal_tail(handle)
        except OrcaTabError as exc:
            return 1, str(exc)
        code = _agent_exit_code(tail)
        if code is not None:
            try:
                transcript = read_terminal_transcript(handle)
            except OrcaTabError:
                transcript = tail
            kept = [line for line in transcript.splitlines() if AGENT_EXIT_MARKER not in line]
            return code, "\n".join(kept)
        time.sleep(5)
    try:
        tail = _terminal_tail(handle)
    except OrcaTabError as exc:
        tail = str(exc)
    try:
        orca_json(["terminal", "close", "--terminal", handle])
    except OrcaTabError:
        pass
    return 1, "Timed out waiting for the Orca agent tab to finish.\n" + tail


# ── Native prompt delivery ───────────────────────────────────────────
# Focused handoffs are typed into an interactive agent TUI with `orca terminal send`. The prompt
# Markdown is still written first: it is the review/repair/retry record, the fallback for prompts
# too long for one argv, and what a pointer message refers to.

NATIVE_TEXT_LIMIT = 7000
NATIVE_AGENTS = ("claude", "codex", "agy")
# Orca can neither paste multi-line text into these TUIs reliably nor observe their turn start, so they are typed a
# one-line pointer to the prompt Markdown (which holds the full prompt and the mailbox commands) and must prove
# completion with their own done message.
NATIVE_POINTER_ONLY = ("agy",)
NATIVE_READY_TIMEOUT_MS = 60_000
NATIVE_READY_RETRY_MS = 180_000
NATIVE_SUBMIT_WAIT_S = 20
NATIVE_SUBMIT_DEADLINE_S = 180
NATIVE_IDLE_SLICE_MS = 30_000
NATIVE_IDLE_CONFIRM_S = 3
# Idle with no receipt and no observed turn start is not completion; after this long it is reported unsettled.
NATIVE_UNSETTLED_IDLE_S = 120
# A not-idle tab showing a hard ("reached") usage limit in its status area with no screen change or working
# indicator for this long (matches liveness.stall_after_s default) is reported as stalled on a limit.
NATIVE_USAGE_LIMIT_STALL_S = 900
# The receipt is written just before the agent goes idle; allow this long for it to appear.
NATIVE_RECEIPT_GRACE_S = 10
# A worker_done mailbox message ends the wait at once. While waiting, the mailbox is checked this often
# (seconds) and the idle probe is shortened so a done message is never stuck behind a long idle wait.
MAILBOX_WAIT_S = 1.0
MAILBOX_IDLE_SLICE_MS = 3000
DELIVERY_ROLES = ("worker", "worker_repair", "reviewer", "router", "visual_qa", "frontier")
CONSENT_DIALOG_MARKERS = ("bypass permissions mode", "yes, i accept")
# Flags that only exist in the one-shot modes (`claude -p`, `codex exec`); keep those routes legacy.
_ONE_SHOT_ONLY_FLAGS = {
    "--output-format", "--input-format", "--max-turns", "--include-partial-messages", "--json",
    "--skip-git-repo-check", "--ephemeral", "--output-last-message", "-o", "--output-schema", "--color",
    "--json-schema", "--print-timeout",
}


def native_agent_argv(route_cfg, *, unattended: bool = True, has_attachments: bool = False) -> list[str] | None:
    """Interactive argv for agents Orca can drive natively, else None (legacy process-exit path).

    unattended adds the flags a background worker needs so the TUI never stops on a permission prompt.
    Set a route's "delivery" to "legacy" to opt it out.
    """
    if has_attachments:
        return None
    if isinstance(route_cfg, dict) and route_cfg.get("delivery", "native") != "native":
        return None
    parts = resolve_cli_command(route_cfg)
    name = Path(parts[0]).stem.lower()
    if name not in NATIVE_AGENTS or _ONE_SHOT_ONLY_FLAGS.intersection(parts):
        return None
    if name == "claude":
        argv = [part for part in parts if part not in ("-p", "--print")]
        if unattended and "--dangerously-skip-permissions" not in argv:
            argv.append("--dangerously-skip-permissions")
        return argv
    if name == "agy":
        argv = [part for part in parts if part not in ("-p", "--print")]
        if unattended and "--dangerously-skip-permissions" not in argv:
            argv.append("--dangerously-skip-permissions")
        return argv
    argv = [part for part in parts if part != "exec"]
    if unattended:
        if "--sandbox" not in argv and "-s" not in argv:
            argv += ["--sandbox", "workspace-write"]
        if "--ask-for-approval" not in argv and "-a" not in argv:
            argv += ["--ask-for-approval", "never"]
    return argv


def delivery_text(prompt: str, prompt_path: Path, pointer: str | None = None,
                  *, force_pointer: bool = False) -> tuple[str, str]:
    """The text to type into the agent: the prompt itself, or a pointer to its Markdown record."""
    if not force_pointer and len(prompt) <= NATIVE_TEXT_LIMIT:
        return prompt, "text"
    return pointer or (f"Read and execute `{prompt_path}` in this repository checkout on the current branch. "
                       "Follow its role and output instructions exactly."), "pointer"


def delivery_path(repo_root: Path, task_id: str, role: str) -> Path:
    return repo_root / f".orca/tasks/{validate_id(task_id)}_{role}_delivery.json"


class DeliveryRecord:
    """Durable per-role delivery receipts, kept as JSON so cleanup never removes them."""

    def __init__(self, repo_root: Path, task_id: str, role: str, fields: dict):
        self.path = delivery_path(repo_root, task_id, role)
        self.data = load_json(self.path) if self.path.exists() else {"task_id": task_id, "role": role,
                                                                      "deliveries": []}
        self.entry = {"started": time.time(), **fields}
        self.data["deliveries"].append(self.entry)
        self.save()

    def update(self, **fields) -> "DeliveryRecord":
        self.entry.update(fields)
        self.entry["updated"] = time.time()
        self.save()
        return self

    def __getitem__(self, key):
        return self.entry[key]

    def get(self, key, default=None):
        return self.entry.get(key, default)

    def save(self) -> None:
        write_json(self.path, self.data)


def _find_key(node, key: str):
    if isinstance(node, dict):
        if key in node:
            return node[key]
        for value in node.values():
            found = _find_key(value, key)
            if found is not None:
                return found
    elif isinstance(node, list):
        for value in node:
            found = _find_key(value, key)
            if found is not None:
                return found
    return None


def _wait_satisfied(payload: dict) -> bool:
    """Fail closed: only an explicit satisfied: true counts (a timed-out wait can still print JSON)."""
    return bool(payload.get("ok")) and _find_key(payload.get("result"), "satisfied") is True


def wait_terminal(handle: str, condition: str, timeout_ms: int) -> bool:
    try:
        payload = orca_json(["terminal", "wait", "--terminal", handle, "--for", condition,
                             "--timeout-ms", str(timeout_ms)], timeout=timeout_ms / 1000 + 30, check=False)
    except OrcaTabError:
        return False
    return _wait_satisfied(payload)


def _receipt(payload: dict) -> dict:
    result = payload.get("result") or {}
    send = result.get("send") or {}
    prompt = send.get("prompt") or {}
    return {
        "accepted": bool(payload.get("ok")) and send.get("accepted") is True,
        "request_id": prompt.get("requestId") or _find_key(payload, "requestId"),
        "stages": list(prompt.get("stages") or []),
        "provider": prompt.get("provider"),
        "observation": prompt.get("observation"),
        "warnings": list(result.get("warnings") or []),
        "error": payload.get("error"),
    }


def _send_text(handle: str, text: str, retry_request: str | None = None) -> dict:
    args = ["terminal", "send", "--terminal", handle, "--text", text, "--enter",
            "--wait-submit", str(NATIVE_SUBMIT_WAIT_S)]
    if retry_request:
        args += ["--retry-request", retry_request]
    return _receipt(orca_json(args, timeout=NATIVE_SUBMIT_WAIT_S + 60, check=False))


def _consent_dialog_visible(handle: str) -> bool:
    """Never type a prompt into Claude's one-time Bypass Permissions consent dialog."""
    try:
        tail = _terminal_tail(handle).lower()
    except OrcaTabError:
        return False
    return all(marker in tail for marker in CONSENT_DIALOG_MARKERS)


def deliver_prompt(repo_root: Path, task_id: str, role: str, handle: str, prompt: str, prompt_path: Path,
                   pointer: str | None = None, *, force_pointer: bool = False) -> DeliveryRecord:
    """Type a prompt into a live agent TUI exactly once and record what Orca reported.

    Returned state: "not_ready" (nothing was sent), "ambiguous" (input may or may not have arrived),
    "accepted" (input accepted, turn start unproven) or "turn_started". Once a send has been attempted
    it is never repeated; only an idempotent --retry-request replay may observe the same request.
    Acceptance is not execution: callers need a completion receipt or an observed turn start.
    """
    text, via = delivery_text(prompt, prompt_path, pointer, force_pointer=force_pointer)
    record = DeliveryRecord(repo_root, task_id, role, {
        "handle": handle, "prompt_path": str(prompt_path), "prompt": prompt_digest(prompt),
        "text_sha256": prompt_digest(text)["sha256"], "via": via, "state": "pending"})
    if not (wait_terminal(handle, "tui-idle", NATIVE_READY_TIMEOUT_MS)
            or wait_terminal(handle, "tui-idle", NATIVE_READY_RETRY_MS)):
        return record.update(state="not_ready", error="Agent TUI never reported idle; nothing was sent.")
    if _consent_dialog_visible(handle):
        return record.update(state="not_ready", error="A first-run consent dialog is showing; nothing was sent.")
    record.update(state="sending")
    try:
        receipt = _send_text(handle, text)
    except OrcaTabError as exc:
        return record.update(state="ambiguous", error=str(exc))
    record.update(**{k: receipt[k] for k in ("request_id", "stages", "provider", "observation", "warnings")})
    if not receipt["accepted"]:
        return record.update(state="ambiguous", error=f"Send was not accepted: {receipt['error']}")
    record.update(state="accepted")
    stages = observe_turn_start(handle, text, receipt, NATIVE_SUBMIT_DEADLINE_S)
    record.update(stages=stages)
    if "turn_started" in stages:
        return record.update(state="turn_started")
    return record.update(error="Prompt accepted but the agent turn start was not observed.")


def can_observe(receipt: dict) -> bool:
    return bool(receipt.get("request_id")) and receipt.get("observation") != "unsupported" \
        and receipt.get("provider") not in ("unsupported", "old-host")


def observe_turn_start(handle: str, text: str, receipt: dict, deadline_s: float,
                       max_replays: int | None = None) -> list[str]:
    """Watch an accepted prompt through idempotent --retry-request replays; the text is never typed again."""
    stages = list(receipt.get("stages") or [])
    deadline = time.monotonic() + deadline_s
    replays = 0
    while "turn_started" not in stages and can_observe(receipt) and time.monotonic() < deadline:
        if max_replays is not None and replays >= max_replays:
            break
        replays += 1
        started = time.monotonic()
        try:
            replay = _send_text(handle, text, retry_request=receipt["request_id"])
        except OrcaTabError:
            break
        if not replay["accepted"]:
            break
        stages = replay["stages"]
        if time.monotonic() - started < 2:
            time.sleep(2)
    return stages


def terminal_closed(handle: str) -> bool:
    """True only when Orca confirms the terminal is gone (stale handle, or an orphaned record).

    Orca keeps answering `terminal show` for a closed tab, with orphaned: true, so a successful show
    alone means nothing. Anything unconfirmed counts as still open.
    """
    try:
        payload = orca_json(["terminal", "show", "--terminal", handle], check=False)
    except OrcaTabError:
        return False
    if not payload.get("ok"):
        return (payload.get("error") or {}).get("code") == "terminal_handle_stale"
    return ((payload.get("result") or {}).get("terminal") or {}).get("orphaned") is True


def rename_terminal(handle: str, title: str) -> bool:
    """Retitle a tab. True only when Orca accepts it; a failure never raises (a title is cosmetic)."""
    try:
        return bool(orca_json(["terminal", "rename", "--terminal", handle, "--title", title], check=False).get("ok"))
    except OrcaTabError:
        return False


def close_terminal(handle: str) -> bool:
    """Close a tab and report whether Orca confirms it is gone; a failed close is never assumed."""
    try:
        orca_json(["terminal", "close", "--terminal", handle], check=False)
    except OrcaTabError:
        pass
    return terminal_closed(handle)


def completion_receipt_path(repo_root: Path, task_id: str, role: str) -> Path:
    return repo_root / f".orca/tasks/{validate_id(task_id)}_{role}_done.json"


def mail_command(script: str, *parts: str) -> str:
    """A command line an agent can paste into bash or PowerShell from the repository root (stdlib-only script)."""
    return " ".join(["python", f".orca/scripts/{script}", *parts])


def completion_footer(receipt_path: Path, nonce: str, *, task_id: str | None = None, role: str | None = None) -> str:
    """Appended to native prompts (and their Markdown copy) so the agent can prove it finished."""
    if task_id and role:
        done = mail_command("orca_mail.py", "done", "--task", task_id, "--role", role, "--nonce", nonce,
                            "--outcome", "completed", "--note", '"<one line>"')
        ask = mail_command("orca_mail.py", "ask", "--task", task_id, "--question", '"<question>"',
                           '[--options "a,b"]')
        beat = mail_command("orca_mail.py", "heartbeat", "--task", task_id, "--note", '"<what you are doing>"')
        return (f"\n## Completion and coordination\n"
                f"When you are finished, run this as your last action, then stop "
                f"(use --outcome blocked if you cannot continue):\n{done}\n"
                f"If you need a decision only the user can make, ask instead of guessing; it blocks until answered:\n"
                f"{ask}\n"
                f"During long work you may run `{beat}` as a sign of life; it never counts as completion.\n"
                f"Fallback only if that command cannot run: write this JSON file as your last action instead:\n"
                f"{receipt_path}\n"
                f'{{"nonce": "{nonce}", "outcome": "completed" or "blocked", "note": "<one line>"}}\n')
    return (f"\n## Completion receipt\n"
            f"When you are finished, or cannot continue, write this JSON file as your last action, then stop:\n"
            f"{receipt_path}\n"
            f'{{"nonce": "{nonce}", "outcome": "completed" or "blocked", "note": "<one line>"}}\n')


def read_completion_receipt(receipt_path: Path, nonce: str) -> dict | None:
    """The agent's own completion receipt, accepted only when it carries this delivery's nonce."""
    try:
        data = json.loads(receipt_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if isinstance(data, dict) and data.get("nonce") == nonce and data.get("outcome") in ("completed", "blocked"):
        return data
    return None


def _outcome(code: int, transcript: str, outcome: str, evidence: str, settled: bool, note: str = "") -> dict:
    return {"code": code, "transcript": transcript, "outcome": outcome, "evidence": evidence,
            "settled": settled, "note": note}


def _mailbox_call(function, *args, default=None, **kwargs):
    """Mailbox reads must never break a wait: if the store is busy or missing, fall back to the receipt file."""
    try:
        return function(*args, **kwargs)
    except Exception:  # noqa: BLE001 - sqlite3.Error, OSError
        return default


def wait_agent_turn(handle: str, *, receipt_path: Path | None = None, nonce: str | None = None,
                    turn_proven: bool = True, timeout_s: float = 1800,
                    repo_root: Path | None = None, task_id: str | None = None,
                    stall_after_s: float | None = None) -> dict:
    """Track an interactive agent to a distinguishable outcome (code, outcome, evidence, settled, note).

    Only the agent's own nonce receipt with outcome "completed" is success (code 0). The receipt is either the
    receipt file or, when repo_root and task_id are given, a worker_done mailbox message with the same nonce;
    the mailbox message also wakes the wait immediately. Everything else is a
    failure: a "blocked" receipt; the agent exiting (its exit code, or 1 when it exited 0 without a
    receipt); an observed turn that went idle with no receipt ("incomplete", a question or partial work);
    idle without even a proven turn start ("unsettled", the agent may still be running); or a timeout.
    Only a timeout closes the tab, and it counts as settled only if Orca confirms the tab is gone.
    """
    mailbox = repo_root is not None and bool(task_id) and bool(nonce)
    cursor = _mailbox_call(store.last_message_id, repo_root, default=0) if mailbox else 0
    limit_stall_s = float(NATIVE_USAGE_LIMIT_STALL_S if stall_after_s is None else stall_after_s)
    warned = False
    suspected_escalated = False

    def note_warning(limit: dict) -> None:
        nonlocal warned
        if warned or repo_root is None or not task_id:
            return
        warned = True
        _mailbox_call(store.send, repo_root, "provider_limit_warning", task_id, {
            "level": "warning", "limit_reason": limit["reason"], "matched": limit["matched"],
            "reset_time": limit.get("reset_time"), "handle": handle,
        })

    def escalate_suspected(limit: dict) -> None:
        nonlocal suspected_escalated
        if suspected_escalated or repo_root is None or not task_id:
            return
        suspected_escalated = True
        _mailbox_call(store.send, repo_root, "escalation", task_id, {
            "reason": "usage_limit_suspected", "limit_reason": limit["reason"], "matched": limit["matched"],
            "reset_time": limit.get("reset_time"), "handle": handle,
            "detail": f"Saw '{limit['matched']}' while agent still showed active indicators; escalated instead of fencing.",
        })

    def receipt():
        found = read_completion_receipt(receipt_path, nonce) if receipt_path and nonce else None
        if found is None and mailbox:
            found = _mailbox_call(store.find_done, repo_root, task_id, nonce, default=None)
        return found

    def transcript_of(tail: str) -> str:
        try:
            text = read_terminal_transcript(handle)
        except OrcaTabError:
            text = tail
        return "\n".join(line for line in text.splitlines() if AGENT_EXIT_MARKER not in line)

    def from_receipt(data: dict, tail: str) -> dict:
        done = data["outcome"] == "completed"
        return _outcome(0 if done else 1, transcript_of(tail), "completed" if done else "blocked", "receipt",
                        True, str(data.get("note") or ""))

    def receipt_within_grace():
        grace_end = time.monotonic() + NATIVE_RECEIPT_GRACE_S
        while True:
            found = receipt()
            if found or time.monotonic() >= grace_end:
                return found
            time.sleep(1)

    deadline = time.monotonic() + timeout_s
    idle_since = None
    last_tail = None
    last_change = time.monotonic()
    tail = ""
    while time.monotonic() < deadline:
        found = receipt()
        if found:
            return from_receipt(found, tail)
        try:
            tail = _terminal_tail(handle)
        except OrcaTabError as exc:
            return _outcome(1, str(exc), "unsettled", "terminal_unreadable", False)
        if tail != last_tail:
            last_tail = tail
            last_change = time.monotonic()
        code = _agent_exit_code(tail)
        if code is not None:
            found = receipt()
            if found:
                return from_receipt(found, tail)
            if code:
                return _outcome(code, transcript_of(tail), "failed", "agent_exit", True)
            return _outcome(1, transcript_of(tail), "exited_without_receipt", "agent_exit_without_receipt", True)
        remaining_ms = int((deadline - time.monotonic()) * 1000)
        if remaining_ms <= 0:
            break
        if mailbox and MAILBOX_WAIT_S > 0:
            woke = _mailbox_call(store.wait_message, repo_root, default=None,
                                 timeout_s=min(MAILBOX_WAIT_S, remaining_ms / 1000), after_id=cursor,
                                 task_id=task_id, types=("worker_done",))
            if woke:
                cursor = woke["id"]
                continue
        slice_ms = min(NATIVE_IDLE_SLICE_MS, MAILBOX_IDLE_SLICE_MS) if mailbox else NATIVE_IDLE_SLICE_MS
        idle = wait_terminal(handle, "tui-idle", min(slice_ms, remaining_ms))
        if idle:
            time.sleep(NATIVE_IDLE_CONFIRM_S)
            idle = wait_terminal(handle, "tui-idle", 5000)
        if not idle:
            idle_since = None
            status_area = _tail_excerpt(tail, USAGE_LIMIT_STATUS_LINES)
            limit = detect_usage_limit(status_area)
            if limit and limit["level"] == "warning":
                note_warning(limit)
            elif limit and limit["level"] == "reached" and time.monotonic() - last_change >= limit_stall_s:
                if _agent_actively_working(status_area):
                    escalate_suspected(limit)
                else:
                    found = receipt()
                    if found:
                        return from_receipt(found, tail)
                    return _outcome(1, transcript_of(tail), "usage_limit", "stalled_usage_limit", False)
            time.sleep(2)
            continue
        found = receipt_within_grace()
        if found:
            return from_receipt(found, tail)
        end_area = _tail_excerpt(tail, USAGE_LIMIT_END_LINES)
        limit = detect_usage_limit(end_area)
        if limit and limit["level"] == "warning":
            note_warning(limit)
        elif limit and limit["level"] == "reached" and not _agent_actively_working(end_area):
            return _outcome(1, transcript_of(tail), "usage_limit", "idle_usage_limit", False)
        if turn_proven:
            # The turn ran and ended with no receipt: a question or partial work. Not success; the turn is over.
            return _outcome(1, transcript_of(tail), "incomplete", "idle_without_receipt", True)
        idle_since = idle_since if idle_since is not None else time.monotonic()
        if time.monotonic() - idle_since >= NATIVE_UNSETTLED_IDLE_S:
            return _outcome(1, transcript_of(tail), "unsettled", "idle_without_turn_or_receipt", False)
        time.sleep(2)
    try:
        tail = _terminal_tail(handle)
    except OrcaTabError as exc:
        tail = str(exc)
    closed = close_terminal(handle)
    return _outcome(1, "Timed out waiting for the Orca agent turn to finish.\n" + tail, "timeout",
                    "timeout" if closed else "timeout_tab_not_closed", closed)


def open_native_agent(repo_root: Path, task_id: str, role: str, title: str, argv: list[str], prompt: str,
                      prompt_path: Path, *, report_exit: bool, pointer: str | None = None,
                      force_pointer: bool = False) -> tuple[dict, DeliveryRecord]:
    """Open an interactive agent tab and hand it the prompt. Returns (terminal, delivery record)."""
    terminal = create_agent_tab(repo_root, title, argv, report_exit=report_exit)
    record_terminal(repo_root, task_id, role, terminal)
    return terminal, deliver_prompt(repo_root, task_id, role, str(terminal["handle"]), prompt, prompt_path, pointer,
                                    force_pointer=force_pointer)


def _tab_reusable(handle: str) -> bool:
    """A tab can take another prompt only if Orca still has it and its agent has not exited."""
    try:
        return not terminal_closed(handle) and _agent_exit_code(_terminal_tail(handle)) is None
    except OrcaTabError:
        return False


def _invoke_native(repo_root: Path, argv: list[str], title: str, task_id: str, tab_role: str, prompt: str,
                   prompt_path: Path, nonce: str, reuse_handle: str | None = None,
                   stall_after_s: float | None = None):
    """Native delivery + completion tracking. Returns None when the legacy path should run instead.

    With reuse_handle the prompt goes into that settled tab instead of a new one (its agent keeps its context).
    """
    receipt_path = completion_receipt_path(repo_root, task_id, tab_role)
    receipt_path.unlink(missing_ok=True)  # a receipt from an earlier attempt can never count
    pointer_only = Path(argv[0]).stem.lower() in NATIVE_POINTER_ONLY
    try:
        if reuse_handle and _tab_reusable(reuse_handle):
            terminal = {"handle": reuse_handle}
            store.set_terminal_state(repo_root, reuse_handle, "active")
            delivery = deliver_prompt(repo_root, task_id, tab_role, reuse_handle, prompt, prompt_path,
                                      force_pointer=pointer_only)
            print(f"[orca_cli] Reusing settled tab {reuse_handle} for {tab_role} {task_id}")
        else:
            terminal, delivery = open_native_agent(repo_root, task_id, tab_role, title, argv, prompt,
                                                   prompt_path, report_exit=True, force_pointer=pointer_only)
    except OrcaTabError as exc:
        print(f"[orca_cli] Refusing to start the agent outside Orca: {exc}")
        return 1, "", str(exc)
    handle = str(terminal["handle"])
    state = delivery["state"]
    print(f"[orca_cli] Native agent tab {handle} delivery={state} via={delivery['via']}")
    where = f"{delivery_path(repo_root, task_id, tab_role).name} and {prompt_path}"
    if state == "not_ready":
        print(f"[orca_cli] {delivery.get('error')} Closing the tab before the legacy launch.")
        if close_terminal(handle):
            delivery.update(settled=True, outcome="not_delivered", evidence="fallback_to_legacy")
            _mailbox_call(store.set_terminal_state, repo_root, handle, "released")
            return None
        # Never start a second agent next to one that cannot be proven closed.
        delivery.update(settled=False, outcome="unsettled", evidence="close_failed_after_not_ready")
        return 1, "", (f"Agent tab {handle} never became ready and could not be confirmed closed, so no second "
                       f"agent was started. Close it, then retry. See {where}.")
    if state == "ambiguous":
        # The prompt may or may not be in the agent. Keep the tab and block resume until it is inspected.
        delivery.update(settled=False, outcome="unsettled", evidence="send_ambiguous")
        return 1, "", (f"Prompt delivery to {handle} is ambiguous and was not resent; the agent may still be "
                       f"running. Inspect the tab, then close it or run orca_cleanup.py --abort. See {where}.")
    result = wait_agent_turn(handle, receipt_path=receipt_path, nonce=nonce, turn_proven=state == "turn_started",
                             repo_root=repo_root, task_id=task_id, stall_after_s=stall_after_s)
    delivery.update(settled=result["settled"], outcome=result["outcome"], evidence=result["evidence"],
                    exit_code=result["code"], note=result["note"], finished=time.time())
    if result["settled"]:
        # Completed agents idle in their tab and can be reused; anything else is kept for inspection.
        _mailbox_call(store.set_terminal_state, repo_root, handle,
                      "reusable" if result["outcome"] == "completed" else "retained")
    transcript, code = result["transcript"], result["code"]
    print(f"[orca_cli] outcome={result['outcome']} evidence={result['evidence']} exit={code} tab={handle} "
          "(tab stays open until cleanup)")
    if result["outcome"] == "completed":
        return 0, transcript, ""
    if not result["settled"]:
        return 1, transcript, (f"Agent in {handle} did not prove completion ({result['evidence']}) and was not "
                               f"resent; it may still be running. Inspect the tab, then close it or run "
                               f"orca_cleanup.py --abort. See {where}.")
    reason = {"blocked": f"Agent reported blocked: {result['note']}",
              "incomplete": "Agent finished its turn without a completion receipt (a question or partial work).",
              "exited_without_receipt": "Agent exited without a completion receipt."}.get(result["outcome"])
    return (code or 1), transcript, (reason or transcript)


def unsettled_deliveries(repo_root: Path, task_id: str, *, check_live: bool = True) -> list[dict]:
    """Native deliveries whose agent may still be executing (ambiguous send, or no proof of completion).

    With check_live, a delivery whose tab has been closed is marked settled and dropped, so closing the
    tab (or orca_cleanup.py --abort) is how the user settles it. If Orca cannot be asked, it stays blocked.
    """
    found = []
    for role in DELIVERY_ROLES:
        path = delivery_path(repo_root, task_id, role)
        if not path.exists():
            continue
        data = load_json(path)
        changed = False
        for entry in data.get("deliveries") or []:
            if entry.get("settled") is not False:
                continue
            if check_live:
                if terminal_closed(str(entry.get("handle"))):
                    entry.update(settled=True, outcome="closed", evidence="tab_closed_before_settle")
                    changed = True
                    continue
            found.append({"task_id": task_id, "role": role, "handle": entry.get("handle"),
                          "state": entry.get("state"), "outcome": entry.get("outcome")})
        if changed:
            write_json(path, data)
    return found


def _argv_length(argv: list[str]) -> int:
    return sum(len(part) + 1 for part in argv)


def _inline_prompt_ok(argv: list[str], prompt: str) -> bool:
    """Whether a one-shot agent can take the prompt as an argument rather than a pointer to its Markdown file.

    Windows PowerShell 5.1 re-parses native-command arguments and drops bare double quotes, so an inline prompt
    that contains one (any JSON in it) is split at the first quote and the agent fails with "unexpected argument".
    On Windows such prompts go as a file pointer, as do prompts too long for the argv limit."""
    if sys.platform == "win32" and '"' in prompt:
        return False
    return _argv_length(argv + [prompt]) < 7000


def build_cli_argv(cli_command: str, prompt: str, prompt_path: Path, cwd: Path) -> list[str]:
    parts = command_argv(cli_command)
    if not parts:
        raise ValueError("Empty CLI command")

    joined = " ".join(parts)
    if "opencode" in parts[0] or parts[0].endswith("opencode"):
        argv = list(parts)
        if "run" not in argv:
            argv.insert(1, "run")
        if "--dir" not in argv:
            argv.extend(["--dir", str(cwd)])
        if "--auto" not in argv:
            argv.append("--auto")
        # `--file` is a yargs array and would swallow the message as another file path.
        argv.append(f"--file={prompt_path}")
        argv.append("--")
        argv.append(
            "Read the attached task file and follow its role and output instructions exactly."
        )
        return argv

    if parts[0] == "agy" or parts[0].endswith("agy") or "agy" in joined:
        pointer = (
            f"Read and execute `{prompt_path}` in this repository checkout on the current branch. "
            "Follow its role and output instructions exactly."
        )
        argv = list(parts)
        if "--dangerously-skip-permissions" not in argv:
            # Headless agy auto-denies write_file (and other tools) it cannot prompt for, so a worker would exit 0
            # having changed nothing. Unattended Claude workers get the same flag.
            argv.append("--dangerously-skip-permissions")
        prompt_arg = prompt if _inline_prompt_ok(argv + ["-p"], prompt) else pointer
        return argv + ["-p", prompt_arg]

    if Path(parts[0]).stem.lower() == "claude" or "claude" in parts[0]:
        argv = list(parts)
        if "-p" not in argv and "--print" not in argv:
            argv.insert(1, "-p")
        if "--dangerously-skip-permissions" not in argv:
            argv.append("--dangerously-skip-permissions")
        pointer = (
            f"Read and execute `{prompt_path}` in this repository checkout on the current branch. "
            "Follow its role and output instructions exactly."
        )
        prompt_arg = prompt if _inline_prompt_ok(argv, prompt) else pointer
        return argv + [prompt_arg]

    if Path(parts[0]).stem.lower() == "codex":
        if "exec" not in parts:
            parts.insert(1, "exec")
        if "--sandbox" not in parts and "-s" not in parts:
            parts += ["--sandbox", "workspace-write"]
    pointer = f"Read and execute `{prompt_path}` in this repository checkout on the current branch."
    return parts + [pointer]


def invoke_model_cli(
    cli_config,
    prompt: str,
    cwd: str,
    prompt_path: Path,
    must_contain: str | None = None,
    *,
    task_id: str,
    tab_role: str,
    attachments: list[Path] | None = None,
    reuse_handle: str | None = None,
    stall_after_s: float | None = None,
):
    """Write prompt_path, then run the agent in an Orca tab on the main project.

    Claude/Codex routes get the prompt typed into an interactive session (native delivery); other agents,
    attachments and routes with "delivery": "legacy" run one-shot with the prompt in argv or a Markdown pointer.
    """
    try:
        native_argv = native_agent_argv(cli_config, has_attachments=bool(attachments))
    except ValueError:
        native_argv = None  # the legacy path below reports the invalid command
    legacy_prompt, nonce, empty = prompt, uuid.uuid4().hex, not prompt.strip()
    if native_argv:
        # The Markdown record holds exactly what is typed into the agent, receipt instruction included.
        prompt = prompt + completion_footer(completion_receipt_path(Path(cwd), task_id, tab_role), nonce,
                                            task_id=task_id, role=tab_role)
    byte_len = write_prompt_file(prompt_path, prompt)
    print(f"[orca_cli] Wrote {prompt_path} ({byte_len} bytes)")
    if byte_len <= 0 or empty:
        return 1, "", f"Prompt file is empty: {prompt_path}"
    if must_contain:
        on_disk = prompt_path.read_text(encoding="utf-8")
        if must_contain not in on_disk:
            print("[orca_cli] Required task content missing from the written prompt file.")
            return 1, "", f"Required task content was not preserved in {prompt_path}"
        print(f"[orca_cli] Verified required task content in file ({prompt_digest(must_contain)['bytes']} bytes)")
    if native_argv:
        native = _invoke_native(Path(cwd), native_argv, f"{tab_role} {task_id}", task_id, tab_role, prompt,
                                prompt_path, nonce, reuse_handle, stall_after_s=stall_after_s)
        if native is not None:
            return native
        prompt = legacy_prompt  # the one-shot launch has no receipt to check
        write_prompt_file(prompt_path, prompt)
    cli_command = resolve_cli_command(cli_config)
    try:
        argv = build_cli_argv(cli_command, prompt, prompt_path, Path(cwd))
        if attachments:
            name = Path(argv[0]).stem.lower()
            if name == "opencode":
                index = argv.index("--")
                argv[index:index] = [f"--file={path.resolve()}" for path in attachments]
            elif name == "codex":
                # `--image` is variadic (`<FILE>...`) in clap, so `--` is required to stop it from consuming the prompt.
                image_args = [arg for path in attachments for arg in ("--image", str(path.resolve()))]
                if "--" in argv:
                    index = argv.index("--")
                    argv[index:index] = image_args
                else:
                    argv[-1:-1] = [*image_args, "--"]
            elif name == "claude":
                argv[-1:-1] = [str(path.resolve()) for path in attachments]
            else:
                raise ValueError(f"Image attachments are not supported for {name}")
    except ValueError as exc:
        return 1, "", str(exc)

    logged = []
    for part in argv:
        logged.append(part if len(part) <= 120 else part[:117] + "...")
    print(f"[orca_cli] cwd={cwd}")
    print(f"[orca_cli] argv={logged}")

    repo_root = Path(cwd)
    title = f"{tab_role} {task_id}"
    try:
        terminal = create_agent_tab(repo_root, title, argv, report_exit=True)
    except OrcaTabError as exc:
        print(f"[orca_cli] Refusing to start the agent outside Orca: {exc}")
        return 1, "", str(exc)
    record_terminal(repo_root, task_id, tab_role, terminal)
    handle = str(terminal["handle"])
    print(f"[orca_cli] Agent tab {handle} title={terminal.get('title') or title}")

    code, transcript = wait_agent_tab(handle)
    _mailbox_call(store.set_terminal_state, repo_root, handle, "retained")
    if any(marker.lower() in transcript.lower() for marker in EMPTY_PROMPT_MARKERS):
        print("[orca_cli] Empty-prompt failure: CLI did not receive the task.")
        return 1, transcript, "Empty prompt: CLI did not receive the task file."

    print(f"[orca_cli] exit={code} tab={handle} (tab stays open until cleanup)")
    return code, transcript, "" if code == 0 else transcript


def spawn_detached(cmd: list[str], cwd: str, log_path: Path) -> subprocess.Popen:
    """Start a headless supervisor. The agent CLI itself runs in an Orca tab.

    On Windows the supervisor gets a hidden console (CREATE_NO_WINDOW), not DETACHED_PROCESS: a process with no
    console makes every console child it launches (python, git, test commands) open its own visible window,
    while children of a hidden console inherit it and stay invisible."""
    log_path.parent.mkdir(parents=True, exist_ok=True)
    creationflags = 0
    if sys.platform == "win32":
        creationflags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
    with open(log_path, "w", encoding="utf-8") as log_file:
        return subprocess.Popen(cmd, cwd=cwd, stdout=log_file, stderr=subprocess.STDOUT,
                                creationflags=creationflags, start_new_session=sys.platform != "win32")


def kill_pid(identity) -> None:
    """Never kill legacy numeric PIDs, which may have been recycled."""
    if not isinstance(identity, dict) or not identity.get("created"):
        return
    try:
        proc = psutil.Process(identity["pid"])
        if proc.pid == os.getpid() or proc.create_time() != identity["created"]:
            return
        children = proc.children(recursive=True)
        for child in reversed(children):
            try:
                child.terminate()
            except psutil.NoSuchProcess:
                pass
        _, alive = psutil.wait_procs(children, timeout=5)
        for child in alive:
            try:
                child.kill()
            except psutil.NoSuchProcess:
                pass
        proc.terminate()
    except (psutil.Error, KeyError):
        pass


def frontier_route_command(config: dict, frontier_key: str | None = None) -> list[str]:
    routes = config.get("frontier_routes") or {}
    key = frontier_key or config.get("default_frontier")
    if key and key in routes:
        route = routes[key]
    elif not key and routes:
        route = routes.get("gpt") or routes.get("claude") or next(iter(routes.values()))
    else:
        route = config.get("frontier_route") or {"command": "codex", "new_session": True}
    if isinstance(route, dict):
        cmd = route.get("command", "codex")
    else:
        cmd = str(route)
    return command_argv(cmd)


_UNAPPROVED_PLAN_RE = re.compile(
    r"\b(?:awaiting\s+approval|pending\s+approval|not\s+approved|unapproved|rejected)\b",
    re.IGNORECASE,
)
_APPROVED_PLAN_RE = re.compile(
    r"(?:^\s*(?:#+\s*)?(?:user\s+)?(?:plan\s+)?(?:approval|status)\s*:\s*approved\b"
    r"|^\s*approved\s+by\s*:\s*\S+"
    r"|\(\s*approved\s*\)"
    r"|<!--\s*orca:approved\b)",
    re.IGNORECASE | re.MULTILINE,
)


def verify_plan_approved(
    repo_root: Path,
    task_id: str | None = None,
    *,
    plan_path: Path | None = None,
) -> Path:
    """Assert .orca/tasks/<task_id>_plan.md exists and records explicit user approval."""
    if plan_path is None:
        if not task_id:
            raise ValueError("A task_id or --plan-file is required to verify plan approval")
        plan_path = repo_root / ".orca" / "tasks" / f"{task_id}_plan.md"
    if not plan_path.is_file():
        raise ValueError(f"Plan file missing: {plan_path}. Write and record user approval before dispatch.")
    text = plan_path.read_text(encoding="utf-8", errors="replace")
    if not _APPROVED_PLAN_RE.search(text):
        raise ValueError(f"Plan file {plan_path} does not record explicit user approval.")
    first_line = text.splitlines()[0] if text.splitlines() else ""
    if _UNAPPROVED_PLAN_RE.search(first_line):
        raise ValueError(f"Plan file {plan_path} still shows unapproved status in header: {first_line!r}")
    return plan_path


def assert_handoff_clean_and_pushed(repo_root: Path, *, require_upstream: bool = True) -> tuple[bool, str]:
    """Assert working tree is clean (`git status --porcelain`) and HEAD is pushed (`git rev-list @{u}..HEAD` empty)."""
    status = subprocess.run(
        ["git", "-C", str(repo_root), "status", "--porcelain"],
        capture_output=True, text=True, encoding="utf-8", errors="replace", **NO_WINDOW,
    )
    if status.returncode != 0:
        return False, f"git status failed: {(status.stderr or status.stdout).strip()}"
    if status.stdout.strip():
        return False, f"Working tree is not clean before handoff:\n{status.stdout.strip()}"
    unpushed = subprocess.run(
        ["git", "-C", str(repo_root), "rev-list", "@{u}..HEAD"],
        capture_output=True, text=True, encoding="utf-8", errors="replace", **NO_WINDOW,
    )
    if unpushed.returncode != 0:
        if require_upstream:
            return False, f"No upstream branch configured for HEAD ({(unpushed.stderr or '').strip()})"
        return True, "clean_no_upstream"
    if unpushed.stdout.strip():
        return False, f"Unpushed commits remain (@{{u}}..HEAD): {unpushed.stdout.strip().splitlines()}"
    return True, "clean_and_pushed"
