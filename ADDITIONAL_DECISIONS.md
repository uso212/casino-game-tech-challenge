# Additional Decisions — AI Workflow, Tooling & Token Optimization

Engineering workflow, agent orchestration, token-saving, and security practices applied alongside the core game decisions in [DECISIONS.md](DECISIONS.md).

---

## 1. Skills & Context Efficiency

- **Unity-to-PixiJS/TypeScript Skill Adaptation:** Adapted the reusable agent skill library from Unity/C# workflows into PixiJS v8 + TypeScript skills under [`.agents/skills/`](.agents/skills/) (junctioned to `.claude/skills/` for cross-tool parity):
  - Domain skills: `pixi-architecture`, `pixi-ui`, `pixi-audio`, `pixi-gsap-animation`, `pixi-asset-optimization`, `ts-conventions`, `web-playable-tests`.
  - Workflow & quality skills: `orchestration`, `documentation-authoring`, `self-improvement`, `challenge-log`, `skill-authoring`, `graphify`, `graphify-intent-routing`.
- **Intentional `graphify-out/` Inclusion:** Normally gitignored, [`graphify-out/`](graphify-out/) is committed intentionally to demonstrate the knowledge-graph workflow (`graphify` + `graphify-intent-routing`) used to map codebase topology, reduce file-scan churn, and save context tokens. Open [`graphify-out/graph.html`](graphify-out/graph.html) locally to inspect the interactive architecture graph, or view the GitHub-friendly preview at [`Docs/Reports/screenshots/graphify-graph.jpg`](Docs/Reports/screenshots/graphify-graph.jpg) (see also [`graphify-out/GRAPH_REPORT.md`](graphify-out/GRAPH_REPORT.md)).
- **Context Compaction & Handoff Hooks:** Used Claude's context-compact mode alongside hooks for Codex and Antigravity (`agy`) to write structured handoffs (`.claude/handoffs/`) and spawn a fresh successor agent to continue the task—preventing coherence drift on long runs and reducing token waste.
- **Self-Improvement Loop:** Added [`.agents/skills/self-improvement/SKILL.md`](.agents/skills/self-improvement/SKILL.md) to capture root-cause fixes and update skills/scripts after runs so agents do not repeat prior mistakes.
- **Token-Efficient CLI Verification:** Configured single-command verification (`npm run verify`) and concise test reporters (`--reporter=dot` / `--reporter=line`) so test output does not flood agent context windows (see `D-03` in [AI_DECISIONS.md](AI_DECISIONS.md)).
- **External Revision History:** Separated changelogs into [`revisions/`](revisions/) and [`Docs/Revisions/`](Docs/Revisions/) via `documentation-authoring` so primary `.md` files remain concise and current-state only.

---

## 2. Multi-Agent Orchestration, Routing & Review Gates

- **Full-Cycle Orchestration & Jev Routing:** Wired [`.agents/skills/orchestration/SKILL.md`](.agents/skills/orchestration/SKILL.md) and [`.orca/`](.orca/config/orchestrator_config.json) (`orca_typesafe_router.py`, `orca_budget.py`) to run the complete development cycle (planning, implementation, testing, review, docs), routing slices through the Jev subscription with a deterministic tier-equivalence model fallback when provider limits or low-confidence routes occur.
- **Intentional `jev_route` Logs:** Retained `.orca/tasks/jev_route_*_route.json` artifacts (for example, [`jev_route_20261207_034943_route.json`](.orca/tasks/jev_route_20261207_034943_route.json)) so reviewers can inspect the exact per-slice probability distributions (`probabilities`, `confidence`) and model/capability selections.
- **Independent Testing & Blind Review:** Workers never test or review their own changes because agents reliably skew positive when grading their own work. Each slice passes through:
  1. **Worker** (implements the slice).
  2. **Independent Tester** (runs `npm run verify` and Playwright E2E).
  3. **Independent Reviewer** (without prior implementation context, gated via `.orca/scripts/orca_reviewer_gate.py`).
- **Stacked PRs & Automated Merge Gate:** PRs were stacked across waves to avoid branch conflicts during parallel progress. Due to token-budget constraints, [`.orca/scripts/pr_auto_merge.py`](.orca/scripts/pr_auto_merge.py) automatically merges a PR once the independent Tester `PASS` and independent Reviewer `APPROVED` (`0` blockers, `0` majors) match the PR's `HEAD` SHA.

---

## 3. Security & Harness Hygiene

- **Credential & Secret Exclusion Audit:** Audited key/secret handling to exclude sensitive files and folders (such as `~/.env` and local credentials) from the agent harness and repository. [`.gitignore`](.gitignore) excludes `.env`, `.env.*` (except `*.example`), `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `credentials.json`, and `secrets.json`.

---

## 4. Known Workflow Gaps & Next Improvements

- **No CI Build Integration:** `npm run verify`, `npm run test:e2e`, and `npm run perf:cold` run locally and through agent runners; there is no GitHub Actions / CI pipeline yet.
- **No Visual-Proof Gate on Auto-Merged PRs:** `pr_auto_merge.py` verifies test and blind-review status, but does not yet require visual proof of the implemented change (for example, a screenshot or short video posted to a Slack channel or PR comment) prior to final/human approval.
- **Pre-Plan Completion Clarification:** Updated [`.agents/skills/orchestration/SKILL.md`](.agents/skills/orchestration/SKILL.md) to explicitly ask **"What does complete mean?"** before drafting a plan whenever the user has not already defined acceptance criteria.
