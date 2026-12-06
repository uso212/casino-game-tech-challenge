# Unity verification flow (Mode 2)

Load when Mode 2 workers change Unity code, scenes or assets.

## Contract and start

- Shared contract: `orca-unity-tests` -> `references/verification-gate.md` (pass criteria, pointer-only report, open-risk loop). This flow is its orchestration executor; workers and coordinator do NOT run the single-agent gate.
- Before planning branches or starting workers, run `git status` on the main checkout. With uncommitted changes, ALWAYS ask the user (commit as base / stash / discard); never auto-decide.
- Results from a prior single-agent gate are stale; this flow re-verifies.
- **Wave 0 contracts:** When a multi-computer task shares interfaces, schemas, or event signatures, merge them in a small Wave 0 to `origin/<integration>` before fanning out so both machines build and test independently.

## Roles

- **Workers** implement, run **Tier 0** checks (compile/lint/pure-C# tests that do not need the Editor), commit and push `<feature-branch>`, write `.orca/tasks/<task_id>_report.json`, and send `worker_done` (or start their next queued slice) without pausing for `APPROVED`.
  - **Preventing 2-minute auto-close:** Start implementation workers with `--keep-open` so settled terminals remain addressable after `worker_done` until the reviewer's batch `PASS` triggers `orca orchestration worker-release --dispatch <id>` (and `orca_placement.py cleanup`). On paired remote hosts where finished workers refuse `send` or when a worker already auto-closed after 2 minutes, dispatch a fresh scoped fix-up `worker-start` on the same `<feature-branch>` pointing to the failure report—do not stall the worker waiting for review.
- **One Reviewer + Tester pair per machine** (route `unity_test` / `code_audit`, one `GO-<machine>` Editor token per host) reviews local diffs, batch-merges ready branches into `candidate/<machine>`, runs Tier 1/2 verification, and sends a `<150`-token pointer-only verdict to the brain.
- **Single Brain (Coordinator)** tracks the DAG, arbitrates cross-machine merge order, resolves cross-machine conflicts, and runs final combined verification.

## Tiered Verification & Editor Affinity

1. **Tier 0 (Zero-Editor, worker-side):** Static/compile/lint/pure-C# checks before push.
2. **Tier 1 (Headless EditMode, per-machine):** Run via `-batchmode` without taking the live GUI Editor.
3. **Tier 2 (Live Editor PlayMode + Visual QA):** Uses the machine's `GO-<machine>` token. Tag slices `editor: none | headless | live` at plan time; never schedule two `editor: live` slices on the same machine in the same wave.
- **Idle-Editor offloading:** Because branches are pushed to `origin`, a branch with no unpushed local-only assets may be verified on whichever machine's Editor is free first.
- **Deferred Visual QA:** Unblock downstream DAG nodes on Tier 0/1/logic PlayMode `PASS`; run heavy multi-scene screenshot sweeps once on the combined integration `candidate`.
- New `.cs` files get their `.meta` from an Editor or headless import. If the test worker generated it, add that exact file at merge.

## Batched Integration ("Merge Train")

- Workers branch from `origin/<integration>`. Instead of testing one branch at a time, each machine's reviewer merges all Tier-0-passing branches on that host into `candidate/<machine>` (`--no-ff`) and runs **one** combined Tier 1/2 pass.
- **Failure isolation:** If `candidate/<machine>` fails, identify the culprit slice from the failing assembly/test name (or bisect) and dispatch a scoped fix-up only for that slice; do not block unrelated passing slices.
- Generated-field conflicts (two branches adding the same serialized fields): keep both sides. Code conflicts: resolve by hand and re-verify.
- The brain merges `candidate/machine-a` and `candidate/machine-b` into the integration `candidate`, runs every changed assembly once + Visual QA, then fast-forwards the user's branch on the remote (never move a main checkout holding uncommitted work).
