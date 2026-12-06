# Revision History Separation

## The External Revision Rule

> [!IMPORTANT]
> **Revision history must never remain in the main document.** All revision history, migration notes, changelogs, and historical context must live in a dedicated external markdown file named `revision_<task_description>.md`.

The main document is reserved solely for current truth. Keeping revision history separate prevents document bloat, token waste, and reader confusion.

---

## File Naming & Location Conventions

- **File Name:** `revision_<task_description>.md`
  - Use lowercase letters and numbers.
  - Replace spaces and special characters with underscores `_` or hyphens `-`.
  - Concise but specific task description.
  - Examples:
    - `revision_potion_brewing_cauldron_refactor.md`
    - `revision_viking_interior_asset_intake.md`
    - `revision_cjk_font_fallback_integration.md`
- **Location:**
  - Placed alongside the modified document, or in a `revisions/` subfolder directly adjacent to the document:
    - `docs/combat.md` → `docs/revisions/revision_combat_combos_update.md`
    - Or: `Assets/_Game/_Scripts/PotionBrewing/README.md` → `Assets/_Game/_Scripts/PotionBrewing/revision_brewing_grid_sync.md`
  - **Skills (`.agents/skills/`):** Never create `revisions/` or `revision_*.md` inside `.agents/skills/`. Place skill revision logs in `Docs/Revisions/<skill-name>/` (or `Packages/<pkg>/Documentation~/revisions/` for package-owned skills) so agents do not load old changelogs into skill context.

---

## Structure of a Revision Document

Every `revision_<task_description>.md` file should follow this standard, concise template:

```markdown
# Revision: <Task Title>

- **Date:** YYYY-MM-DD
- **Target Document(s):** [path/to/main-document.md](file:///path/to/main-document.md)
- **Task Summary:** Brief 1-2 sentence description of the task completed.

## Summary of Changes

### Added
- Specific features, classes, workflows, or sections added.

### Modified
- Details of existing behavior, signatures, or configurations updated.

### Removed
- Dead code, deprecated assets, or obsolete sections pruned.

## Rationale
Why the changes were made (e.g. bugfix, refactoring, performance optimization, design update).

## Verification
- Proof of correctness (e.g. `npm run build` clean, Vitest/Playwright tests passed, screenshots).
```
