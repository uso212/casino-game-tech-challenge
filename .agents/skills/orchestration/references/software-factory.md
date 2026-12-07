# Software-factory flow (feature branches, PRs, independent review)

Applies to Mode 1 and Mode 2. Read with `web-verification-flow.md`. It overrides the "one candidate merge train" default when the user wants one PR per feature.

## Slicing: feature = branch = PR

- Slice by **feature**, then by worker. Every feature has one branch `feat/<slug>` and exactly one PR.
- **1 worker, 1 feature:** that worker implements, runs Tier 0, and (after the Tester `PASS`) pushes and opens the PR itself with `gh pr create --reviewer <human>`.
- **N workers, 1 feature:** all push to the same `feat/<slug>` with disjoint owned files and commit by path, and rebase before push. They never open PRs. After the Tester `PASS` the brain names one worker (or the Tester) to open the single PR.
- No PR exists before the work is implemented **and** tested (Tier 0 + Tester Tier 1/2 `PASS`).
- PR body: what changed, test results, linked requirement or milestone, and screenshots for visual changes. The human is always a requested reviewer (`--reviewer`).

## Dependencies and waves

- Each feature declares `depends_on`. A dependent's workers are **not started** until every predecessor is `PASS`ed by its Tester and Reviewer. Create the Orca tasks with `--deps`, and start only `ready` tasks.
- Do not wait for the human to merge. Stack branches: a dependent branches from its predecessor's feature branch and its PR uses that branch as base, which GitHub retargets when the predecessor merges. A feature with two predecessors branches from a throwaway `integration/<slug>` that the brain builds by merging them. The brain deletes that branch in Finish Clean.
- Independent features run in parallel, balanced across machines (see below).

## Roles

| Role | Context | Rule |
|---|---|---|
| Implementer(s) | feature brief | owns files, Tier 0, commits often, pushes the feature branch |
| Tester (at least 1 per feature) | the branch only | runs Tier 1/2, adds missing tests as a separate commit, never weakens assertions, reports pointer-only JSON |
| Reviewer | **none**, fresh worker | reads the PR diff and the original requirement only. Different model family from the implementers. Read-only. Reports `APPROVED` or `CHANGES_REQUESTED` with findings to the brain, and may comment on the PR |
| Fixer | the findings | the original worker if still open and relevant, otherwise a fresh worker, then a new Tester run and a **new** fresh Reviewer |

Loop: Implement, Tester, open PR, Reviewer. On `APPROVED` the brain records it and notifies the human. On `CHANGES_REQUESTED` the brain sends the findings to a Fixer, then repeats Tester and Reviewer. After 2 rejected rounds, escalate to a `pro` planner for root cause (existing retry rule).

## Machine balance

- Per wave, split features and workers across the local machine and every paired machine by free disk (`orca_placement.py`), RAM, and number of live agents. Keep at most `parallel.max_workers` live agents per machine.
- Give a machine's features their own worktree, with `node_modules` installed via setup. Never put two writers in one checkout.
- Put the Tester and the Reviewer of a feature on a **different machine** than its implementers when possible, which also checks for machine-specific assumptions.
- Each machine has its own mock server path (`COINFLIP_MOCK_DIR`). Record both in the plan. Use a distinct `PORT` per concurrent test run.

## Browser for tests

Playwright runs on **Microsoft Edge** (`channel: 'msedge'`), not bundled Chromium. Verify Edge exists on each machine before starting testers. Mobile and desktop projects both use it.

## Claude workers

The regular Claude subscription may be exhausted. Start Claude models through `agy` (agent `antigravity`, models `claude-sonnet-5-5-*` / `claude-opus-5-5-*` from `agy models`), and count them against the Antigravity pool. Do not start `--agent claude` until the user says it is available.

## Logs (challenge-log)

- The brain appends an `O-##` row to `plan/ORCHESTRATION.md` for every event that changed a decision: approval, rejection, reviewer verdict, fallback, re-slice.
- Workers put candidate decisions and AI rejections or corrections in their `_report.json` (`decisions[]`, `ai_rejections[]`).
- Before each PR opens, a cheap docs worker (or the brain if the user permits) appends the `D-##` and `AI-##` entries to `DECISIONS.md` and `AI_LOG.md` on the feature branch via the `challenge-log` skill. IDs follow merge order, and parallel branches renumber on rebase before the PR opens.
- A reviewer rejection of a worker's output is logged as an `AI-##` entry with disposition `rejected` or `changed`.

## Extra factory practices

- **Definition of done per feature:** build, lint, Vitest, and Playwright (Edge) green; zero `pageerror`/`console.error`; no new `.md` edits by non-docs workers except the log entries above.
- **Pre-flight question batch** before the first wave, and a human-visible PR list (number, base, status) kept in the plan record.
- **Budget gate:** refresh usage before each wave (`python .orca/scripts/orca_budget.py check`), and use the cheapest capable model.
- **Dependency & integration guard:** verify predecessors and build `integration/<slug>` via `python .orca/scripts/orca_wave_guard.py check|prepare-integration`.
- **Placement & scope:** pick Tester/Reviewer hosts via `python .orca/scripts/orca_placement.py select --exclude-hosts <implementer_hosts> --max-workers <N>`, and verify worker file ownership/role hygiene via `python .orca/scripts/orca_scope_check.py`.
- **Handoff on limits:** a worker that nears a limit commits and pushes first (`python .orca/scripts/orca_liveness.py check-handoff`) so a replacement on the same branch loses nothing.
- **Idempotent PRs & cleanup:** create PRs via `python .orca/scripts/orca_pr_create.py` (checks `gh pr list --head feat/<slug>`, rebase, scope, HEAD SHA test report, `--reviewer` with `--assignee` fallback). After merge, run `python .orca/scripts/orca_pr_cleanup.py --pr <num>` to retarget stacked PRs, remove worktrees, and delete local/remote branches.
- **Baseline & final report verification:** snapshot at run start (`orca_cleanup.py --snapshot --run <id>`), verify Finish Clean (`orca_cleanup.py --verify --run <id>`), and validate the Final Report (`python .orca/scripts/orca_report_verify.py <path>`).
- **Hotfix lane:** a verified regression found after a PR opens goes to the same branch as a fix commit, followed by a re-test and a fresh review.
