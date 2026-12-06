# Web playable verification flow (Mode 2)

Load when Mode 2 workers change TypeScript, PixiJS, HTML/CSS, audio, or asset code.

## Contract and start

- Shared contract: `web-playable-tests` -> `references/verification-gate.md` (lint/typecheck/build, Vitest, Playwright against `vite preview`, portrait `390×844` + desktop screenshots, zero `pageerror`/`console.error`). This flow is its orchestration executor; workers and coordinator do NOT run the single-agent gate.
- Before planning branches or starting workers, run `git status` on the main checkout. With uncommitted changes, ALWAYS ask the user (commit as base / stash / discard); never auto-decide.
- Results from a prior single-agent gate are stale; this flow re-verifies.
- **Wave 0 contracts:** When a multi-computer task shares `src/contracts/` interfaces, protocol DTOs, or port definitions, merge them in a small Wave 0 to `origin/<integration>` before fanning out so all hosts build and test independently.

## Roles

- **Workers** implement, run **Tier 0** checks (`npm run build` and targeted `npx vitest run --reporter=dot <affected-specs>`), commit and push `<feature-branch>`, write `.orca/tasks/<task_id>_report.json`, and send `worker_done` (or start their next queued slice) without pausing for `APPROVED`.
  - **Preventing 2-minute auto-close:** Start implementation workers with `--keep-open` so settled terminals remain addressable after `worker_done` until the reviewer's batch `PASS` triggers `orca orchestration worker-release --dispatch <id>` (and `orca_placement.py cleanup`). On paired remote hosts where finished workers refuse `send` or when a worker already auto-closed after 2 minutes, dispatch a fresh scoped fix-up `worker-start` on the same `<feature-branch>` pointing to the failure report—do not stall the worker waiting for review.
- **One Reviewer + Tester pair per machine** (`ts_test` / `reviewer_code`) reviews local diffs, batch-merges ready branches into `candidate/<machine>`, runs Tier 1/2 verification, and sends a `<150`-token pointer-only verdict to the brain.
- **Single Brain (Coordinator)** tracks the DAG, arbitrates cross-machine merge order, resolves cross-machine conflicts, and runs final combined verification.

## Tiered Verification

1. **Tier 0 (Worker-side):** `npm run build` (oxlint + `tsc` + Vite build) and targeted `npx vitest run --reporter=dot <affected-specs>` before push.
2. **Tier 1 (Full Unit/Protocol Suite, per-machine):** `npm test` (`vitest run`) with fake timers and deterministic scripted sockets.
3. **Tier 2 (Playable Build E2E + Visual QA):** `npm run build` followed by `npx playwright test --reporter=line` against `vite preview` (with local mock server `C:\Users\jonat\Documents\challenge-coinflip` when testing live WebSocket flows), inspecting `390×844` portrait and desktop screenshots with `0` `pageerror` and `0` `console.error`.
- **Deferred Visual QA:** Unblock downstream DAG nodes on Tier 0/1 `PASS`; run full Playwright screenshot sweeps once on the combined integration `candidate`.

## Batched Integration ("Merge Train")

- Workers branch from `origin/<integration>`. Each machine's reviewer merges all Tier-0-passing branches on that host into `candidate/<machine>` (`--no-ff`) and runs **one** combined Tier 1/2 pass.
- **Failure isolation:** If `candidate/<machine>` fails, identify the culprit slice from the failing test/spec name (or bisect) and dispatch a scoped fix-up only for that slice; do not block unrelated passing slices.
- The brain merges `candidate/machine-a` and `candidate/machine-b` into the integration `candidate`, runs the full verification suite + Visual QA once, then fast-forwards the user's branch on the remote (never move a main checkout holding uncommitted work).
