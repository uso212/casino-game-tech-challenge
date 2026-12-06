---
name: skill-authoring
description: >-
  Use ONLY when creating, updating, or reviewing a skill (SKILL.md, references/,
  or Packages/*/Skills~/). Enforces game-agnostic portability, narrow triggers,
  cross-tool compatibility (.agents and .claude), and package Skills~/ sync.
  Defers general Markdown formatting and revision rules to documentation-authoring.
---

# Skill Authoring

Use this skill only when authoring, refactoring, or auditing agent skills. Do not load it for normal coding or doc tasks.

## Scope Boundary (No Conflict with `documentation-authoring`)

- **`documentation-authoring` owns:** Markdown conciseness, current-state fidelity, depth-1 `references/`, and external `revision_*.md` placement (never inside a skill folder).
- **`skill-authoring` owns:** Skill frontmatter triggers, context-budget discipline, cross-tool layout (`.agents/skills` + `.claude/skills`), game-agnostic portability, and package `Skills~/` sync.

## 1. Trigger & Context Hygiene

- **On-demand only (zero always-loaded skills):** Zero skills should load in full all the time; only `AGENTS.md` stays permanently in context, and the agent decides which skills to load per task from each skill's `description`.
- **Narrow `description`:** State exact trigger conditions and exclusions so the skill loads only when needed.
- **Keep `SKILL.md` lean:** Target under ~150 lines; move long tables, scripts, or examples into `references/<topic>.md` (depth 1).
- **Avoid always-on rules:** Never mark a skill as always-apply or duplicate skill bodies into `AGENTS.md` or `.agents/rules/`.

## 2. Game-Agnostic Portability

Every reusable or package skill must work unmodified in any project or machine:

- **No machine paths:** Never hardcode user or repo paths (`C:\Users\...`, `/Users/...`, specific repo folder names). Use placeholders (`<ProjectRoot>`, `<owner>`) or env vars (`$env:TEMP`, `$HOME`).
- **No game-specific symbols:** Never reference game-only types, shaders, scene names, currencies, menu paths, or `Assets/_Game/...` paths inside reusable/package skills. Use generic phrasing (`game assemblies`, `game code`, `Assets/Scripts/...`).
- **Isolate game-only skills:** Put project-specific content (art direction, level rules, game QA personas) in clearly prefixed skills (e.g., `<game>-*`) so they can be excluded when copying skills to a new project.
- **Preserve functionality:** Generalizing examples/paths must never strip architectural rules, performance invariants, or validation/supervision safeguards.

## 3. Cross-Tool & Multi-Machine Portability

- **Frontmatter:** Use standard YAML frontmatter (`name`, `description`). Avoid tool-specific fields unless intentionally gating invocation (`disable-model-invocation: true`).
- **`.agents/skills` vs `.claude/skills`:** Claude Code reads `.claude/skills/` and does not read `.agents/skills/` unless linked.
  - Project-level: keep `.claude/skills` symlinked/junctioned to `.agents/skills` (or mirror them) so both tools see the same skills.
  - User-level (across projects/machines): store personal cross-project skills in `~/.claude/skills/` (and `~/.agents/skills/` if using Codex/Antigravity).

## 4. Package `Skills~/` Sync

- If a skill originates from a UPM package's `Skills~/` folder, apply edits to **both** the installed copy and `Packages/<pkg>/Skills~/` (and commit on `main` inside the package submodule) so package installers do not overwrite your changes.

## 5. Verification Checklist

Before finishing a skill edit:

- [ ] `description` is specific enough not to trigger on unrelated tasks.
- [ ] Reusable/package skills contain zero machine paths and zero game-specific symbols.
- [ ] All safeguards, test gates, and invariants remain intact.
- [ ] No `revision_*.md` or changelog prose was placed inside the skill directory.
- [ ] If the skill belongs to a package `Skills~/`, the package source is updated too.
