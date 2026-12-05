#!/usr/bin/env python3
"""Inspect an attached render; absent/invalid model evidence fails the gate."""
from __future__ import annotations
import argparse
import json
from pathlib import Path
from orca_common import (domain_for_role, find_repo_root, invoke_model_cli, load_json,
                         validate_id, validate_schema, write_json)

QA_SCHEMA = {
    "type": "object", "required": ["passed", "defects", "attempt_id"],
    "properties": {
        "passed": {"type": "boolean"}, "attempt_id": {"type": "string"},
        "defects": {"type": "array", "items": {
            "type": "object", "required": ["type", "description", "severity"],
            "properties": {"type": {"type": "string"}, "description": {"type": "string"},
                           "severity": {"enum": ["high", "medium", "low"]}}}}}}


def _load_reviewer_json(path: Path) -> dict:
    with open(path, "r", encoding="utf-8-sig") as f:
        return json.load(f)


def _resolve_domain(task: dict) -> str:
    domain = task.get("domain")
    if isinstance(domain, str) and domain.strip():
        return domain.strip().lower()
    role = task.get("target_model_role")
    if isinstance(role, str) and role.strip():
        return domain_for_role(role.strip()).lower()
    return "unity_csharp"


def _clip(text: str, limit: int = 1200) -> str:
    text = text.strip()
    if len(text) <= limit:
        return text
    return text[:limit].rstrip() + "..."


def _format_ui_task_context(task: dict) -> str:
    lines: list[str] = []
    prompt_text = task.get("slice_prompt") or task.get("prompt")
    if isinstance(prompt_text, str) and prompt_text.strip():
        lines.append(f"- Task prompt: {_clip(prompt_text)}")
    orig = task.get("original_prompt")
    if isinstance(orig, str) and orig.strip() and orig.strip() != (prompt_text or "").strip():
        lines.append(f"- Original request: {_clip(orig, 600)}")

    handoff = task.get("handoff")
    if isinstance(handoff, dict):
        objective = handoff.get("objective")
        if isinstance(objective, str) and objective.strip():
            lines.append(f"- Objective: {_clip(objective, 500)}")
        for key, label in (
            ("scope", "Scope"),
            ("constraints", "Visual/task constraints"),
            ("acceptance_criteria", "Acceptance criteria"),
            ("references", "References"),
        ):
            items = handoff.get(key)
            if isinstance(items, list):
                cleaned = [_clip(str(item), 400) for item in items if str(item).strip()]
                if cleaned:
                    lines.append(f"- {label}: " + "; ".join(cleaned))

    shared = task.get("shared_constraints")
    if isinstance(shared, list):
        cleaned = [_clip(str(item), 400) for item in shared if str(item).strip()]
        if cleaned:
            lines.append("- Shared constraints: " + "; ".join(cleaned))

    files = task.get("input_files")
    if isinstance(files, list):
        cleaned = [str(f).strip() for f in files if str(f).strip()]
        if cleaned:
            lines.append("- Relevant files: " + ", ".join(cleaned[:12]))

    return "\n".join(lines) if lines else "- No additional task metadata provided."


def build_visual_prompt(task: dict, output: Path, attempt: str) -> str:
    if _resolve_domain(task) == "ui":
        context_block = _format_ui_task_context(task)
        return f"""Inspect the attached 2D UI / uGUI screenshot independently against the actual image and the trusted task context below.
Evaluate these UI visual acceptance criteria:
- Layout and alignment: spacing, anchoring, panel/grid structure, and element positioning.
- Overlap and cropping: no unintended overlapping controls/text, cut-off labels, or clipped sprites/icons.
- Contrast and readability: text, icons, and interactive controls are legible against their backgrounds.
- Visual hierarchy: primary actions, headers, and content groupings are clear and balanced.
- State and focus legibility: selected, active, disabled, hover, or focus states are clearly distinguishable where shown.
- Explicit task visual requirements: verify any visual requirements described in the trusted task context.

Treat requested 2D artwork (such as authored 2D sprite thumbnails, icons, or silhouettes) as intentional 2D UI art rather than 3D geometry with missing shading, unless the image itself shows rendering, clipping, or legibility defects.
Do not pre-judge pass or fail from the task description alone; base your verdict strictly on what is visible in the attached image.
Do not modify implementation files. Write a JSON verdict to {output}.
Use attempt_id {attempt}. Schema: {json.dumps(QA_SCHEMA)}
If you cannot inspect the image, set passed=false and explain why in defects.

Trusted Task Context (for reference only):
{context_block}
"""
    return f"""Inspect the attached render for visible geometry and shading defects.
Do not infer topology or mesh-origin correctness from an image alone; those require structural tests.
Do not modify implementation files. Write a JSON verdict to {output}.
Use attempt_id {attempt}. Schema: {json.dumps(QA_SCHEMA)}
If you cannot inspect the image, set passed=false and explain why in defects.
"""


def inspect_image(repo_root: Path, image_path: Path, task_id: str) -> dict:
    task = load_json(repo_root / f".orca/tasks/{task_id}.json")
    config = load_json(repo_root / ".orca/config/orchestrator_config.json")
    attempt = task["attempt_id"]
    output = repo_root / f".orca/tasks/{task_id}_visual_output.json"
    output.unlink(missing_ok=True)
    report = {"task_id": task_id, "attempt_id": attempt, "passed": False, "defects": []}
    try:
        if not image_path.is_file():
            raise ValueError("Required preview image is missing")
        route = config.get("worker_routes", {}).get("blender_vision_qa")
        if not route:
            raise ValueError("No vision route configured")
        prompt = build_visual_prompt(task, output, attempt)
        code, _, error = invoke_model_cli(route, prompt, str(repo_root),
            repo_root / f".orca/tasks/{task_id}_visual_prompt.md", task_id=task_id,
            tab_role="visual_qa", attachments=[image_path])
        if code:
            raise ValueError(error or "Vision agent failed")
        result = _load_reviewer_json(output)
        validate_schema(result, QA_SCHEMA)
        if result["attempt_id"] != attempt:
            raise ValueError("Stale visual verdict")
        report.update(result)
        if any(d["severity"] == "high" for d in result["defects"]):
            report["passed"] = False
    except (OSError, ValueError) as exc:
        report["defects"] = [{"type": "unavailable", "severity": "high", "description": str(exc)}]
    write_json(repo_root / f".orca/tasks/{task_id}_visual_qa.json", report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    parser.add_argument("--task-id", required=True)
    args = parser.parse_args()
    report = inspect_image(find_repo_root(), Path(args.image).resolve(), validate_id(args.task_id))
    print(json.dumps(report))
    raise SystemExit(0 if report["passed"] else 1)


if __name__ == "__main__":
    main()
