#!/usr/bin/env python3
"""Review saved task changes. The batch supervisor owns completion notification."""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import orca_store as store
from orca_common import (find_repo_root, invoke_model_cli, load_json, validate_id, save_status,
                         validate_schema, write_json, render_task_context, route_family, usage_budget_config)


def validate_reviewer_isolation(
    *,
    reviewer_dispatch_id: str | None = None,
    implementer_dispatch_ids: list[str] | set[str] = (),
    reviewer_family: str | None = None,
    implementer_families: list[str] | set[str] = (),
    config: dict | None = None,
) -> None:
    """Assert Reviewer is a fresh worker (never an implementer dispatch) and uses a different model family when possible."""
    impl_dispatches = {str(d).strip() for d in implementer_dispatch_ids if d}
    if reviewer_dispatch_id and str(reviewer_dispatch_id).strip() in impl_dispatches:
        raise ValueError(
            f"Reviewer isolation violation: {reviewer_dispatch_id!r} is an implementer dispatch ID."
        )
    impl_fams = {str(f).strip().lower() for f in implementer_families if f}
    if reviewer_family and reviewer_family.strip().lower() in impl_fams:
        cfg = config or {}
        budget = usage_budget_config(cfg)
        fallbacks = (cfg.get("provider_fallbacks") or {}).get("families") or {}
        other_has_budget = any(
            isinstance(row_map, dict)
            and any(
                fam not in impl_fams
                and budget.get(prov)
                and float(budget[prov].get("weekly_used_percent", 100)) < 100
                for prov, fam in row_map.items()
            )
            for row_map in fallbacks.values()
        )
        if other_has_budget:
            raise ValueError(
                f"Reviewer model-family violation: reviewer family {reviewer_family!r} matches implementer "
                f"family {sorted(impl_fams)} while another eligible family has budget."
            )


def review_task(repo_root: Path, task_id: str, route_key: str | None = None) -> dict:
    task = load_json(repo_root / f".orca/tasks/{task_id}.json")
    config = load_json(repo_root / ".orca/config/orchestrator_config.json")
    attempt = task["attempt_id"]
    changes = load_json(repo_root / f".orca/tasks/{task_id}_changes.json")
    if changes.get("attempt_id") != attempt or changes["empty"]:
        raise ValueError("Missing current-attempt implementation changes")
    diff_path = repo_root / f".orca/tasks/{task_id}_review.diff"
    diff_path.write_text(changes["diff"], encoding="utf-8")
    output_path = repo_root / f".orca/tasks/{task_id}_review_output.json"
    output_path.unlink(missing_ok=True)
    schema = load_json(repo_root / ".orca/schemas/review_verdict.schema.json")
    route_key = route_key or task.get("review_route", "code_audit")
    route = config.get("review_routes", {}).get(route_key)
    if not route:
        raise ValueError(f"Review route is not configured: {route_key}")
    impl_families = list(task.get("implementer_families") or [])
    if task.get("implementer_model_family"):
        impl_families.append(task["implementer_model_family"])
    elif task.get("target_model_role") in (config.get("worker_routes") or {}):
        impl_fam = route_family(config["worker_routes"][task["target_model_role"]])
        if impl_fam:
            impl_families.append(impl_fam)
    validate_reviewer_isolation(
        reviewer_dispatch_id=task.get("reviewer_dispatch_id"),
        implementer_dispatch_ids=task.get("implementer_dispatch_ids") or ([task["dispatch_id"]] if task.get("dispatch_id") else []),
        reviewer_family=route_family(route),
        implementer_families=impl_families,
        config=config,
    )
    explicit_skills = task.get("skills")
    skills = [str(repo_root / config.get("skills_dir", ".agents/skills") / name / "SKILL.md")
              for name in dict.fromkeys(explicit_skills or [])]
    skills_line = f"Explicit skills (read if needed): {json.dumps(skills)}\n" if skills else ""
    prompt = f"""You are an independent {route_key} reviewer. Do not edit implementation files.
Review only this task's changes in the COMPLETE diff at {diff_path}.
Read all of the diff; it is not truncated. Inspect relevant source context as needed.
{render_task_context(task, repo_root)}
{skills_line}Validation evidence (null commands were not run): {json.dumps(changes.get("validation", {}))}
Additional gates: {config.get('review_extra_gates', '')}
Write your verdict as JSON to {output_path}. Do not rely on terminal output.
Schema: {json.dumps(schema)}
Use task_id {task_id}. Also include attempt_id {attempt}.
Missing validation evidence must not be reported as passed.
"""
    try:  # a re-review after a retry reuses this task's settled reviewer tab instead of opening another
        reuse = store.reusable_terminal(repo_root, task_id, "reviewer")
        impl_handles = {t.get("handle") for t in store.terminals(repo_root, task_ids=[task_id]) if t.get("role") != "reviewer"}
        if reuse and reuse in impl_handles:
            reuse = None
    except Exception:  # noqa: BLE001 - reuse is an optimization only
        reuse = None
    code, _, error = invoke_model_cli(route, prompt, str(repo_root),
        repo_root / f".orca/tasks/{task_id}_reviewer_prompt.md", task_id=task_id, tab_role="reviewer",
        reuse_handle=reuse)
    def read_verdict() -> dict:
        found = load_json(output_path)
        validate_schema(found, schema)
        if found["task_id"] != task_id or found.get("attempt_id") != attempt:
            raise ValueError("Reviewer returned a different task or attempt")
        return found

    try:
        # The verdict file is deleted before each review, so a complete, schema-valid one for this attempt was
        # written by this reviewer. That artifact is the proof; the process exit code is not (agents can exit
        # non-zero after finishing). Terminal text is never read as a verdict.
        try:
            verdict = read_verdict()
        except (OSError, ValueError):
            if code:
                raise ValueError(f"Reviewer invocation failed (exit {code}): {(error or '').strip()[-300:]}")
            raise
        if code:
            verdict["feedback"] = [*verdict.get("feedback", []),
                                   f"The reviewer process exited with code {code} after writing this verdict."]
    except (OSError, ValueError) as exc:
        verdict = {"task_id": task_id, "attempt_id": attempt, "status": "CHANGES_REQUESTED",
                   "gc_allocations_detected": False, "transform_compliant": False,
                   "visual_qa_passed": False, "feedback": [f"Review unavailable or invalid: {exc}"]}
    if task.get("requires_visual_qa"):
        qa_path = repo_root / f".orca/tasks/{task_id}_visual_qa.json"
        qa = load_json(qa_path) if qa_path.exists() else {}
        verdict["visual_qa_passed"] = qa.get("attempt_id") == attempt and qa.get("passed") is True
        if not verdict["visual_qa_passed"]:
            verdict["status"] = "CHANGES_REQUESTED"
            verdict["feedback"].append("Required visual QA has no current passing result")
    write_json(repo_root / f".orca/tasks/{task_id}_review.json", verdict)
    save_status(repo_root, task_id, {"task_id": task_id, "attempt_id": attempt, "status": "READY_FOR_FRONTIER",
                                     "review_status": verdict["status"]})
    return verdict


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("task_id")
    parser.add_argument("--review-route")
    args = parser.parse_args()
    print(json.dumps(review_task(find_repo_root(), validate_id(args.task_id), args.review_route)))


if __name__ == "__main__":
    main()
