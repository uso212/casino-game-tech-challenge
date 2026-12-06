---
name: self-improvement
description: End-of-run self-improvement audit, autonomous decision logging, root-cause skill/script updates, token & performance optimization, and final .md report generation. Triggers ONLY at the end of a single-agent run (after verification) or when an orchestration brain marks the entire task finished with no workers or reviewers remaining.
---

# Skill: Self-Improvement

Portable end-of-run retrospective and continuous-improvement protocol. Applies across all skills and workflows.

## Trigger Gate (Strict)

Load and execute **only** at the very end of a run:
- **Single agent:** After all implementation and verification (`verification-gate`) are complete, before the final user reply. **No-op** for pure Q&A, plans, or trivial read-only requests with no edits, errors, or gaps.
- **Orchestration (brain/coordinator only):** Only when every DAG node/worker is settled (`completed`, `failed`, or `skipped`), no worker or reviewer remains to act, and Finish Clean passes.
- **Dispatched workers:** Never run this skill.

---

## 4-Step End-of-Run Protocol

### 1. Fix Missing Gaps First
Before writing any retrospective or editing any skill:
- Audit the session against every user requirement and verification check.
- If any gap, unimplemented requirement, error, or regression remains, **fix and verify it first** (or in orchestration, dispatch the fix and re-verify before closing).
- Never substitute a skill edit for an actual missing fix.

### 2. Autonomous Decisions (When User Unavailable)
When the user is not available to answer a non-destructive ambiguity or design question:
- Decide autonomously using the option most consistent with the codebase, GDD, and project conventions. Proceed without stalling.
- Record every autonomous decision in the final `.md` report: **Question/Ambiguity**, **Decision**, **Rationale**, and **Alternatives / Reversibility**.
- Never use autonomous decisions to bypass hard safety/approval gates (e.g., destructive deletes, or `orchestration`'s Plan Approval Gate).

### 3. Root-Cause Skill, Script & Performance Updates
For every error, missed instruction, repeated mistake, token waste, or performance bottleneck observed during the run:

1. **Diagnose why it happened:** Missing guardrail, buried rule, unclear wording, manual multi-step repetition, or missing perf check.
2. **Update the relevant skill(s):** Any skill may be updated (e.g., `pixi-asset-optimization`, `pixi-ui`, `web-playable-tests`, `orchestration`, etc.) so the issue does not recur on the next run.
   - **Protected Safeguards:** Never delete, weaken, or bypass any validation, test, hook, or approval safeguard.
   - **Package Skills:** If a skill originates in `Packages/<pkg>/Skills~`, update the package source too so reinstalls preserve the fix.
   - **Revision History:** Follow `documentation-authoring` — log skill changes in `Docs/Revisions/<skill-name>/revision_<task_description>.md` (or `Packages/<pkg>/Documentation~/revisions/`), **never** inside `.agents/skills/`.
3. **Prefer determinism over tokens:** If a repeated manual workflow can be made deterministic, implement a small script (PowerShell, Python, or C# Editor tool) or specify it in the report, and reference it from the relevant skill.
4. **Token & Performance Lens:** Explicitly check for:
   - **Token efficiency:** Unbounded shell outputs, redundant file reads, missing graphify queries, or verbose skill sections that can be tightened without losing safeguards.
   - **Game/Runtime/Build performance:** Allocations, draw calls, shader variants, asset bloat, or slow test/build loops — updating the matching optimization skill (e.g., `game-asset-optimization`, `optimize-audio`, `optimize-text-mesh-pro`, `optimize-web`) when a recurring pattern is found.

### 4. Write / Update the Final `.md` Report
- **Orchestrated run:** Ensure `Docs/Reports/<Task_Name>_Final_Report.md` includes:
  - All gaps found and fixed, what went wrong, autonomous decisions made, skill/script updates applied, and token/performance improvements (implemented or proposed).
- **Single-agent run:** Write `Docs/Reports/<Task_Name>_Final_Report.md` using [single-agent-report-template.md](./references/single-agent-report-template.md) and link its path in the final reply.
