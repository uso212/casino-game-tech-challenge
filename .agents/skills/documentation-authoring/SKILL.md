---
name: documentation-authoring
description: Author, review, or update Markdown (.md) documentation across the project. Auto-applies when creating or modifying any .md file, or invoked via /documentation-authoring. Enforces zero stale info, current-state only, external revision files, maximum conciseness, depth-1 modular sub-files, and post-task authoring.
---

# Skill: Documentation Authoring

Use when authoring, updating, or reviewing any Markdown (`.md`) documentation across the repository (GDDs, design docs, READMEs, architectural guides, setup instructions, workflows, and skills), or when invoked via `/documentation-authoring` or `@documentation-authoring`.

## Core Principles

1. **Post-Task Authoring (Timing Gate):** Write or update documentation ONLY after the task (code, assets, tests, verification) is 100% complete. Never document during active refactoring or prototyping to avoid churn and rework.
2. **Current-State Fidelity:** Documentation must strictly reflect the current, live, verified state of the system, gameplay, codebase, and assets. No historical narratives in main docs.
3. **Zero Stale Information:** No obsolete signatures, dead architecture references, discarded mechanics, or conflicting instructions may remain. Actively purge surrounding affected text.
4. **External Revision History:** Never put revision history, changelogs, diff logs, or "updated on" notes inside the main document. Always create a dedicated `revision_<task_description>.md` file—placed in `revisions/` for project docs, or in `Docs/Revisions/<skill-name>/` (or `Packages/<pkg>/Documentation~/revisions/` for package skills), **never** inside `.agents/skills/`.
5. **Maximum Conciseness:** High information density. Prefer bullet points, concise tables, and direct code/API signatures over verbose narrative prose.
6. **Depth-1 Modular Sub-Files:** To avoid loading large files into context, break complex or lengthy topics into specific functional sub-files up to 1 level in depth (`references/<topic>.md`).

---

## Detailed Guidelines

Load only the specific reference file needed for your current authoring step:

- [Timing & Authoring Workflow](./references/timing-and-authoring-workflow.md): The completion gate, verification prerequisites, and sign-off sequence.
- [Current-State & Stale Purging](./references/current-state-and-stale-purging.md): Eliminating historical drift, obsolete symbols, and dead instructions.
- [Revision History Separation](./references/revision-history-separation.md): Naming, formatting, and placement of `revision_<task_description>.md` files.
- [Modular Sub-Files (Depth 1)](./references/modular-subfiles-depth-1.md): Splitting monolithic docs, table-of-contents routing, and depth-1 constraints.

---

## Authoring Checklist

Before declaring any `.md` edit or creation complete:

- [ ] Task is fully implemented, compiled, and verified before editing docs.
- [ ] Document reflects exact live codebase/asset reality (verified against source files).
- [ ] All stale, contradictory, or obsolete passages removed.
- [ ] No revision logs, date markers, or "what changed" prose in the main file.
- [ ] `revision_<task_description>.md` created in `revisions/` (or `Docs/Revisions/<skill-name>/` / `Packages/<pkg>/Documentation~/revisions/` for skill edits—never inside `.agents/skills/`).
- [ ] File is concise, dense, and free of narrative filler.
- [ ] Large topics partitioned into functional sub-files (max depth = 1) with clear navigation.
