# Timing & Authoring Workflow

## The Post-Task Gate Rule

> [!IMPORTANT]
> Documentation must be written or modified **only after the task is finished**.

Never author or modify documentation during active implementation, early prototyping, or mid-refactor.

### Why Post-Task?
- **Avoids Re-writing:** Requirements, architecture, public APIs, and scene setups frequently shift while coding, testing, and debugging. Documenting during development forces repeated rewrites and wastes token context.
- **Prevents Hallucinated Specs:** Writing docs first often produces aspirational documentation that diverges from what was actually built.
- **Ensures Verified Ground Truth:** When written after code is running and tests pass, documentation captures real, measured behavior rather than assumptions.

---

## Step-by-Step Execution Sequence

1. **Implement Feature / Bugfix / Asset Work:**
   - Complete all code, prefab, scene, or config modifications.
2. **Verify & Validate:**
   - Confirm Unity Editor status is `ready` with no compiler errors.
   - Run relevant Unity tests (EditMode/PlayMode via `@orca-unity-tests`).
   - Check console logs and inspect Game view if visual elements were touched.
3. **Audit Documentation Needs:**
   - Identify existing `.md` files that describe the changed systems.
   - Determine if new documentation or modular sub-files are required.
4. **Author / Update Documentation:**
   - Apply current-state edits to the main document or relevant depth-1 sub-file.
   - Purge all stale content affected by the changes.
   - Ensure maximum conciseness.
5. **Create External Revision Record:**
   - Generate `revision_<task_description>.md` recording what changed and why.
6. **Final Review:**
   - Run the authoring checklist from `SKILL.md`.
