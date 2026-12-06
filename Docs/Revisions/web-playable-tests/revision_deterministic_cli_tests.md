# Revision: Deterministic & Token-Efficient CLI Testing

- **Target:** `.agents/skills/web-playable-tests/SKILL.md`, `.agents/skills/web-playable-tests/references/verification-gate.md`
- **Summary:**
  - Added Core Rules 6 (`Determinism first`) and 7 (`Token-efficient CLI automation`).
  - Updated Vitest and Playwright command examples and verification gate tiers to use concise reporters (`--reporter=dot`, `--reporter=line`) and ban wall-clock sleeps (`setTimeout` / `page.waitForTimeout`).
