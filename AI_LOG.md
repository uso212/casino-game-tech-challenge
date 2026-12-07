# AI Interaction Log

Append-only log of AI proposals, dispositions (`kept` | `changed` | `rejected`), and verification.

## AI-01 CSS Coin Fallback Proposal Rejected in Favor of Mandatory PixiJS

- **Tool:** Multi-agent planning synthesis (`plan/SOLUTION.md`) + Antigravity session
- **Prompt/context:** Reviewing `plan/SOLUTION.md` stack & fallback strategy before starting implementation.
- **Proposed:** Keep a CSS coin fallback in `plan/SOLUTION.md` in case PixiJS startup dominates the cold-load trace.
- **Disposition:** `rejected`
- **Why:** PixiJS is an explicit requirement of the job description; any decision that steers away from PixiJS must not remain in the plan.
- **Verification:** `plan/SOLUTION.md` updated to remove the CSS coin fallback and focus mitigation on PixiJS dependency pruning, texture/asset budgeting, and concurrent socket + renderer init.
- **Related D-##:** `D-01`

## AI-02 Round 2 Planning Rejections (Audio Gate, Missed-Pings Rule, +π Formula, Event Bus)

- **Tool:** Multi-agent orchestration (`plan/ORCHESTRATION.md`: Claude Sonnet 5.5, Gemini 4 Hydrogen, GPT-6.2-Sol)
- **Prompt/context:** Cross-challenge round on initial coin-flip client architecture proposals.
- **Proposed:** Coordinator proposed (a) a "tap to start" audio unlock gate, (b) a "2 missed pings" dead-socket rule, (c) a `+π` coin landing formula, and (d) a premature generic event bus / `GameModule`.
- **Disposition:** `rejected`
- **Why:** (a) "Tap to start" degrades UX when first pick/bet/Flip gesture can unlock `AudioContext`; (b) 2-missed-pings delays dead-socket detection compared to any-inbound-frame liveness + 5 s pong deadline; (c) `+π` fails for arbitrary/interrupted angles (fixed terminal angle mod 2π is required); (d) generic event bus / `GameModule` adds indirection before a second game proves the seam.
- **Verification:** Recorded in `plan/ORCHESTRATION.md` (`O-04`–`O-05`) and reflected in `plan/SOLUTION.md` Section 1.
- **Related D-##:** `D-02`, `D-03`

## AI-03 Alignment of SOLUTION.md and pixi-architecture Skill

- **Tool:** Antigravity session (user-proposed reconciliation + refinement)
- **Prompt/context:** Resolving three conflicts between `plan/SOLUTION.md` and `.agents/skills/pixi-architecture/SKILL.md` (directory topology, Event Bus vs. Reducer, State Machine API) plus PixiJS v8 async `init()` and explicit Composition Root / Observer patterns.
- **Proposed:** Merge `core/` conflict into `contracts/` → `domain/` + `engine/` → `features/*` → `app/CompositionRoot.ts`; use `store.subscribe` Observer + pure reducer for authoritative round state and reserve `EventBus` for fire-and-forget cues; reserve `enter`/`update`/`exit` for Pixi visual states; guard `await app.init({ resizeTo: stageEl })`.
- **Disposition:** `changed` (refined `net/` placement into `src/engine/` so `src/domain/` stays 100% pure with zero browser/WebSocket globals, and added the 8-pattern table requirement to `plan/SOLUTION.md`).
- **Why:** Keeps `src/domain/` testable in Node/Vitest without DOM or WebSocket mocks while unifying the skill and plan before M0 scaffolding.
- **Verification:** Updated `plan/SOLUTION.md` and `.agents/skills/pixi-architecture/SKILL.md` match on topology, state machine split, Observer/EventBus boundary, and PixiJS v8 async `init()`.
- **Related D-##:** `D-04`

## AI-04 Independent Review R0 of Fixer's First Contract Draft

- **Tool:** Independent reviewer R0 (Antigravity / Neon)
- **Prompt/context:** Review of Fixer's initial `src/contracts/` draft before M1 implementation.
- **Proposed:** Initial contract types and reducer signatures.
- **Disposition:** `changed`
- **Why:** Reviewer R0 identified 4 major gaps: missing open-round event, missing Turbo/playback token, incomplete generation/`reqId`/`session_replaced` fencing, and missing `SocketPort.onOpen`.
- **Verification:** Gaps addressed in commit `3cf8a6a` and covered by the contracts walkthrough test (`4626c7f`).
- **Related D-##:** `D-06`, `D-09`

## AI-05 Second Independent Review R0b of Contracts & Cold-Load Trace

- **Tool:** Independent reviewer R0b (Codex / Sol)
- **Prompt/context:** Follow-up review of updated M0 contracts and baseline artifacts.
- **Proposed:** Updated contracts after R0 fixes.
- **Disposition:** `changed`
- **Why:** Reviewer R0b identified 3 major gaps: missing skip effect, unclear reconnect intent (`RESUME` vs `TAKEOVER`), and missing throttled cold-load trace.
- **Verification:** Walkthrough test (`4626c7f`), cold-load trace (`6b0d9ec`), and T0b/T0c tester PASS.
- **Related D-##:** `D-07`, `D-08`, `D-09`

## AI-06 Fixer's `npm ci` Lockfile Failure Report Rejected as Repo Bug

- **Tool:** Fixer worker
- **Prompt/context:** Fixer reported that `npm ci` failed on the committed `package-lock.json`.
- **Proposed:** Treat `package-lock.json` as broken in the repository.
- **Disposition:** `rejected`
- **Why:** The tester proved `npm ci` succeeds on the committed lockfile; the failure's root cause was isolated to the Fixer's own worktree.
- **Verification:** Tester `npm ci` run passed on the committed lockfile.
- **Related D-##:** `D-03`

## AI-07 Model Fallback from Claude via `agy` to Hydrogen

- **Tool:** Orca worker start helper (`agy`)
- **Prompt/context:** Dispatching a worker with Claude via `agy`.
- **Proposed:** Launch worker with Claude model via `agy`.
- **Disposition:** `changed`
- **Why:** The start helper refused Claude via `agy` (unknown model family), so Gemini 4 Hydrogen was used instead.
- **Verification:** Worker launched and completed on Hydrogen.
- **Related D-##:** `D-09`

## AI-08 Independent Review R1 Rejection and Fixes on `feat/m1-vertical-slice`

- **Tool:** Independent reviewer R1
- **Prompt/context:** Review of M1 vertical slice (`f08ca0b`) on `feat/m1-vertical-slice`.
- **Proposed:** Ship `f08ca0b` with unstubbed `smoke.spec.ts`, `Acknowledging` error/timeout paths left in `Acknowledging`, deterministic `quote-${connGen}-${betGen}` `reqId`s, active bet inputs during mutations, no default `userId`, `src/net/` path in `D-10`, and default-locale number formatting.
- **Disposition:** `rejected`
- **Why:** R1 returned `CHANGES_REQUESTED` for 1 blocker (`smoke.spec.ts` failing without a live mock server), 2 major bugs (`Acknowledging` wedge on error/timeout and colliding `get_quote` `reqId`s), and 4 minor issues (bet-input/debounce guards, missing default `userId`, stale `src/net/` path in `D-10`, and locale mismatch).
- **Verification:** Updated `smoke.spec.ts`, `reducer.ts`, `CompositionRoot.ts`, `HtmlCoinflipControls.ts`, `BrowserWebSocketPort.ts`, `DECISIONS.md`, and unit tests; verified with `npm run verify` and standalone `npm run test:e2e`.
- **Related D-##:** `D-10`

## AI-09 Independent Review R1b Rejection and Root-Cause Purity/Fencing Fix

- **Tool:** Independent reviewer R1b (`pro` planner blueprint)
- **Prompt/context:** Follow-up review of `16cb884` on `feat/m1-vertical-slice`.
- **Proposed:** Keep module-level `quoteSequence` in `reducer.ts`, `CompositionRoot.#quoteSequence` for debounced quotes, and partial recovery/error guards.
- **Disposition:** `rejected`
- **Why:** R1b returned `CHANGES_REQUESTED` for 5 major findings: impure module-level `quoteSequence` in `reducer.ts`, split/unfenced `get_quote` minting in `CompositionRoot`, incomplete `get_open_round` timeout/error recovery and missing `get_balance` refresh on `OPEN_ROUND_RECEIVED(null)`, stale `quote` surviving `WELCOME_RECEIVED` / `SOCKET_DISCONNECTED` / `TAKEOVER_REQUESTED`, and `place_round` `REQUEST_TIMEOUT` / `ROUND_OPEN` failing to escalate to `Recovering`.
- **Verification:** Moved `quoteSequence`, `pendingQuoteReqId`, `QUOTE_DEBOUNCED`, `issueQuote`, `enterOpenRoundRecovery`, and `escalateToResume` into pure `roundReducer`; routed `quote_debounce` and `error` fencing through `CompositionRoot`; added unit and `CompositionRoot` integration tests; verified with `npm run verify`, `npm test`, and `npm run test:e2e`.
- **Related D-##:** `D-10`

## AI-10 Independent Review R1c Rejection and Single-Flight Quote / `QUOTE_EXPIRED` Fixes

- **Tool:** Independent reviewer R1c
- **Prompt/context:** Follow-up review of `c907a1a` on `feat/m1-vertical-slice`.
- **Proposed:** Ship `c907a1a` with concurrent `get_quote` emission when `pendingQuoteReqId !== null`, `QUOTE_EXPIRED` on `place_round` leaving the rejected `quote` active in `Idle`, and `lastError` masking recovery/slow status in `HtmlCoinflipControls`.
- **Disposition:** `rejected`
- **Why:** R1c returned `CHANGES_REQUESTED` for 2 major bugs (duplicate in-flight `get_quote` requests and stale `quote` remaining flippable after `place_round` `QUOTE_EXPIRED`) and 1 minor UI status precedence issue.
- **Verification:** Added `quoteRefreshQueued` single-flight gating to `RoundState` and `roundReducer`, invalidated `quote` and re-issued `get_quote` on `Requesting` `QUOTE_EXPIRED`, prioritized `isSlow`/`Recovering` status in `HtmlCoinflipControls`, added unit tests, and verified with `npm run verify` and `npm run test:e2e`.
- **Related D-##:** `D-10`

## AI-11 Independent Review R1d Rejection and In-Flight Quote / Post-Ack / Error-Path Fixes

- **Tool:** Independent reviewer R1d
- **Prompt/context:** Follow-up review of `48a9540` on `feat/m1-vertical-slice`.
- **Proposed:** Ship `48a9540` while resetting `pendingQuoteReqId` on `SET_BET` and `FLIP_REQUESTED`, dropping stale-bet `QUOTE_RECEIVED` before draining `pendingQuoteReqId`, leaving old `quote` populated on `ACKED_RECEIVED`, and skipping `issueQuote` when `Requesting` returns to `Idle`/`Settled` with `quote === null` on a non-`QUOTE_EXPIRED` error.
- **Disposition:** `rejected`
- **Why:** R1d returned `CHANGES_REQUESTED` for 2 major bugs: (1) `SET_BET`/`FLIP_REQUESTED` clearing `pendingQuoteReqId` and `ACKED_RECEIVED` leaving the old `quote` active allowed concurrent `get_quote`s or a second `FLIP_REQUESTED` before post-ack refresh resolved, and (2) `QUOTE_EXPIRED` during `Requesting` followed by a non-`QUOTE_EXPIRED` `ERROR_RECEIVED` (e.g. `INTERNAL`) left `Idle`/`Settled` wedged with `quote === null`.
- **Verification:** Retained `pendingQuoteReqId` across `SET_BET` and `FLIP_REQUESTED`, drained stale-bet `QUOTE_RECEIVED` replies before issuing queued/latest-bet quotes, cleared `quote` on `ACKED_RECEIVED`, re-issued `get_quote` on `Requesting` error return when `quote === null`, added unit tests in `tests/unit/domain/reducer.test.ts`, and verified with `npm run verify` and `npm run test:e2e`.
- **Related D-##:** `D-10`

## AI-12 Independent Review R1e Rejection and Quote-Debounce / Balance-Fencing / Expiry-Ingress Fixes

- **Tool:** Independent reviewer R1e
- **Prompt/context:** Follow-up review of `f772a96` on `feat/m1-vertical-slice`.
- **Proposed:** Ship `f772a96` without cancelling `quote_debounce` on stale-quote drain, without guarding redundant `QUOTE_DEBOUNCED` when a current quote is already active, without draining matching `pendingQuoteReqId` during active non-idle phases, without fencing solicited `balance` replies by `requestGeneration`, and without rejecting unparseable `expiresAt` on `quote` ingress.
- **Disposition:** `rejected`
- **Why:** R1e returned `CHANGES_REQUESTED` for 2 major bugs (extra `quote_debounce` / non-drained `pendingQuoteReqId` wedging post-ack `get_quote`, and unfenced recovery `balance` replies overwriting newer `ACKED_RECEIVED` balances) and 1 minor bug (unparseable `quote.expiresAt` triggering a zero-delay expiry loop).
- **Verification:** Cancelled `quote_debounce` on stale-bet `QUOTE_RECEIVED` drain, guarded `QUOTE_DEBOUNCED` when an active current-bet quote exists, drained matching `pendingQuoteReqId` in active phases (`reducer.ts`), fenced `balance` replies by `requestGeneration` in `CompositionRoot.ts`, required `Number.isFinite(Date.parse(raw.expiresAt))` in `validators.ts`, added unit tests in `reducer.test.ts`, `composition-root.test.ts`, and `validators.test.ts`, and verified with `npm run verify` and `npm run test:e2e`.
- **Related D-##:** `D-10`

## AI-13 Independent Review R1f Rejection and Quote-Deadline / Ack-Recovery-Budget Fixes

- **Tool:** Independent reviewer R1f
- **Prompt/context:** Follow-up review of `c88d8f5` on `feat/m1-vertical-slice`.
- **Proposed:** Ship `c88d8f5` with unbounded `get_quote` requests (no deadline timer or `reqId`-less error cleanup) and unbounded `ack_round` recovery retries when `ack_round` repeatedly fails with `INTERNAL` and `get_open_round` returns the same open round.
- **Disposition:** `rejected`
- **Why:** R1f returned `CHANGES_REQUESTED` for 2 major bugs: (1) a dropped/malformed `get_quote` or `reqId`-less `ERROR_RECEIVED` in `Idle`/`Settled` could leave `pendingQuoteReqId` held indefinitely, and (2) recurring `ack_round` `INTERNAL` errors with fresh `OPEN_ROUND_RECEIVED(round)` snapshots could loop recovery indefinitely without a per-round retry budget or manual retry escape hatch.
- **Verification:** Added `quote_deadline` (8000ms) timer and `QUOTE_TIMEOUT` escalation to `RESUME`, cleared `pendingQuoteReqId` and cancelled `quote_deadline` on `reqId`-less `ERROR_RECEIVED` in `Idle`/`Settled`, added `MAX_ACK_RECOVERY_ATTEMPTS = 3` per `ackRecoveryRoundId` with manual `Retry` (`TAKEOVER_REQUESTED`) in `HtmlCoinflipControls`, added unit/fake-clock tests in `reducer.test.ts` and `composition-root.test.ts`, and verified with `npm run verify` and `npm run test:e2e`.
- **Related D-##:** `D-10`

## AI-14 Independent Review R1g Rejection and Handshake / Disconnect-Budget / Quote-Queue Fixes

- **Tool:** Independent reviewer R1g
- **Prompt/context:** Follow-up review of `dc3bdc2` on `feat/m1-vertical-slice`.
- **Proposed:** Ship `dc3bdc2` with `SOCKET_DISCONNECTED` still emitting `RESUME` after ack recovery budget exhaustion, `reqId`-less `ERROR_RECEIVED` dropping `quoteRefreshQueued` without re-issuing `get_quote`, `QUOTE_CHANGED`/`QUOTE_DEBOUNCED`/`QUOTE_EXPIRED` active before `hello`/`welcome` handshake completion, and unbounded `hello` handshakes without `slow_hint`/`mutation_deadline` timers.
- **Disposition:** `rejected`
- **Why:** R1g returned `CHANGES_REQUESTED` for 4 major bugs: (1) `SOCKET_DISCONNECTED` bypassed the exhausted ack recovery budget and auto-reconnected via `RESUME`, (2) `reqId`-less `ERROR_RECEIVED` cleared `quoteRefreshQueued` without issuing `get_quote` for the latest bet, (3) `QUOTE_CHANGED` could trigger `get_quote` before `WELCOME_RECEIVED` completed the handshake, and (4) a stalled `hello` handshake had no bounded `slow_hint`/`mutation_deadline` timeout path.
- **Verification:** Suppressed `RESUME` in `SOCKET_DISCONNECTED` when `ackRecoveryAttempts > MAX_ACK_RECOVERY_ATTEMPTS`, consumed `quoteRefreshQueued` to call `issueQuote` on `reqId`-less `ERROR_RECEIVED` in `Idle`/`Settled`, gated `QUOTE_CHANGED`/`QUOTE_DEBOUNCED`/`QUOTE_EXPIRED` on completed handshake (`balance !== null` and no pending `hello-` `reqId`), added `slow_hint`/`mutation_deadline` timers to `SOCKET_OPENED` and cancelled them in `WELCOME_RECEIVED` with `REQUEST_SLOW`/`REQUEST_TIMEOUT` handling for pending `Idle`/`Recovering` requests, added 4 unit tests in `tests/unit/domain/reducer.test.ts`, and verified with `npm run verify` and `npm run test:e2e`.
- **Related D-##:** `D-10`

## AI-15 Independent Review R1h Rejection and Quote-Retry / Uncorrelated-Error-Fencing / Reprice-Snapshot Fixes

- **Tool:** Independent reviewer R1h
- **Prompt/context:** Follow-up review of `4fb7df8` on `feat/m1-vertical-slice`.
- **Proposed:** Ship `4fb7df8` without an explicit `RETRY_QUOTE` recovery path after quote failure, with `reqId`-less quote errors in `Idle`/`Settled` re-issuing quotes on the same connection, and with `ROUND_RECEIVED` reading `state.quote.multiplier` instead of a `FLIP_REQUESTED` snapshot.
- **Disposition:** `rejected`
- **Why:** R1h returned `CHANGES_REQUESTED` for 2 major bugs (first-quote `INTERNAL` failure leaving the player with no Retry action to recover, and `reqId`-less `ERROR_RECEIVED` re-issuing `get_quote` on the same connection where a duplicate uncorrelated error could kill the successor quote) and 1 minor bug (`QUOTE_EXPIRED` during `Requesting` clearing `state.quote` and dropping `repriceNotice` on `ROUND_RECEIVED`).
- **Verification:** Added `RETRY_QUOTE` event and reducer/UI handling in `src/contracts/round.ts`, `src/domain/reducer.ts`, and `src/features/coinflip/HtmlCoinflipControls.ts`; routed `reqId`-less `ERROR_RECEIVED` with `pendingQuoteReqId !== null` in `Idle`/`Settled` through `escalateToResume` to fence old connection generations; snapshotted `submittedQuoteMultiplier` at `FLIP_REQUESTED` and used `state.submittedQuoteMultiplier ?? state.quote?.multiplier` in `ROUND_RECEIVED`; added unit tests in `tests/unit/domain/reducer.test.ts` and `tests/unit/features/html-coinflip-controls.test.ts`; verified with `npm run verify` and `npm run test:e2e`.
- **Related D-##:** `D-10`

## AI-16 Independent Review R1i Rejection and Ack-Budget / Quote-Bet / Reprice-Notice Fixes

- **Tool:** Independent reviewer R1i
- **Prompt/context:** Follow-up review of `8909f37` on `feat/m1-vertical-slice`.
- **Proposed:** Ship `8909f37` with `nextAckRecoveryBudget` only charging `ackRecoveryAttempts` in `phase === "Acknowledging"`, `QUOTE_RECEIVED` storing quotes without verifying `event.bet === state.bet`, hardcoded `get_quote` bet in Playwright mocks, and `HtmlCoinflipControls` rendering only `repriceNotice.to`.
- **Disposition:** `rejected`
- **Why:** R1i returned `CHANGES_REQUESTED` for 2 major bugs (automatic `hello` timeout / `SOCKET_DISCONNECTED` loops bypassing `MAX_ACK_RECOVERY_ATTEMPTS` while `ackRecoveryRoundId !== null`, and `QUOTE_RECEIVED` accepting mismatched-bet quotes) and 1 minor UI bug (`repriceNotice` omitting `from`).
- **Verification:** Charged `ackRecoveryAttempts` in `nextAckRecoveryBudget` when `state.phase === "Acknowledging" || state.ackRecoveryRoundId !== null`, rejected mismatched `event.bet !== state.bet` in `QUOTE_RECEIVED` with `RETRY_QUOTE` recovery, echoed `bet: request.bet` in `smoke.spec.ts` and `coinflip.spec.ts`, formatted `repriceNotice` with both `from` and `to` in `HtmlCoinflipControls.ts`, added unit tests in `tests/unit/domain/reducer.test.ts`, and verified with `npm run verify` and `npm run test:e2e`.
- **Related D-##:** `D-10`

## AI-17 Independent Review R1j Rejection and Welcome-Fence / Uncorrelated-Requesting-Error Fixes

- **Tool:** Independent reviewer R1j
- **Prompt/context:** Follow-up review of `be1dea3` on `feat/m1-vertical-slice`.
- **Proposed:** Ship `be1dea3` with `WELCOME_RECEIVED` only checking `connectionGeneration`, and `ERROR_RECEIVED` during `Requesting` with `reqId === undefined` treated as a confirmed `place_round` rejection.
- **Disposition:** `rejected`
- **Why:** R1j returned `CHANGES_REQUESTED` for 2 major bugs: (1) a delayed `WELCOME_RECEIVED` could bypass the manual Retry gate after `failAckRecovery` or clear `sessionReplaced` after `SESSION_REPLACED` because `WELCOME_RECEIVED` did not fence on `!state.sessionReplaced`, `requestGeneration`, and `state.pendingReqId?.startsWith("hello-") && event.reqId === state.pendingReqId`; and (2) an uncorrelated (`reqId === undefined`) `ERROR_RECEIVED` during `Requesting` was treated as a confirmed `place_round` rejection instead of escalating to `RESUME`.
- **Verification:** Added the strict `WELCOME_RECEIVED` fence (`!state.sessionReplaced`, `connectionGeneration`, `requestGeneration`, and `pendingReqId.startsWith("hello-") && event.reqId === state.pendingReqId`) and routed `reqId === undefined` `ERROR_RECEIVED` during `Requesting` to `escalateToResume` in `src/domain/reducer.ts`; updated existing `WELCOME_RECEIVED` tests in `tests/unit/domain/reducer.test.ts` to open the socket first and added regression tests for both findings; verified with `npm run verify` and `npm run test:e2e`.
- **Related D-##:** `D-10`

## AI-18 Independent Review R1k Rejection and Takeover-Ack-Budget / Session-Replaced-Fence / Acked-LastError Fixes

- **Tool:** Independent reviewer R1k
- **Prompt/context:** Follow-up review of `d3e3ecc` on `feat/m1-vertical-slice`.
- **Proposed:** Ship `d3e3ecc` with `TAKEOVER_REQUESTED` clearing `ackRecoveryRoundId`, `SESSION_REPLACED` remaining in the pre-disconnect phase/generation until socket close, and `ACKED_RECEIVED` leaving prior `lastError` set.
- **Disposition:** `rejected`
- **Why:** R1k returned `CHANGES_REQUESTED` for 2 major bugs and 1 minor bug: (1) `TAKEOVER_REQUESTED` cleared `ackRecoveryRoundId`, allowing repeated `hello` timeouts after manual takeover to loop past `MAX_ACK_RECOVERY_ATTEMPTS` without stopping at the manual Retry gate; (2) `SESSION_REPLACED` did not immediately transition to fenced `Recovering` with incremented `connectionGeneration`/`requestGeneration`, cleared quote/request state, cancelled timers, and `CANCEL_PRESENTATION` when `Presenting`, leaving pre-close `QUOTE_CHANGED` and `ROUND_RECEIVED` unfenced; and (3) `ACKED_RECEIVED` did not clear `lastError`, hiding `repriceNotice` in `HtmlCoinflipControls` after ack recovery settlement.
- **Verification:** Retained `ackRecoveryRoundId: state.ackRecoveryRoundId` across `TAKEOVER_REQUESTED`, transitioned `SESSION_REPLACED` immediately to fenced `Recovering` (incrementing `connectionGeneration` and `requestGeneration`, clearing pending/quote state, cancelling `slow_hint`/`mutation_deadline`/`quote_debounce`/`quote_deadline`, and emitting `CANCEL_PRESENTATION` when `Presenting`), and cleared `lastError: null` in `ACKED_RECEIVED` in `src/domain/reducer.ts`; added unit tests in `tests/unit/domain/reducer.test.ts` and `tests/unit/features/html-coinflip-controls.test.ts`; verified with `npm run verify` and `npm run test:e2e`.
- **Related D-##:** `D-10`

## AI-19 Independent Review R1l Rejection and Ack-Capture / Resumed-Welcome / Payout-Rounding Fixes

- **Tool:** Independent reviewer R1l
- **Prompt/context:** Follow-up review of `6f38d26` on `feat/m1-vertical-slice`.
- **Proposed:** Ship `6f38d26` with `ackRecoveryRoundId` only captured on `nextAckRecoveryBudget`, `WELCOME_RECEIVED` with `openRound: null` unconditionally resetting to `Idle` and clearing `activeRound`/`repriceNotice`, and `computeProjectedPayout` using binary float `Math.round(bet * multiplier * 100) / 100`.
- **Disposition:** `rejected`
- **Why:** R1l returned `CHANGES_REQUESTED` for 2 major bugs and 1 minor bug: (1) `PRESENTATION_COMPLETE`, `SESSION_REPLACED`, and `4009` closes during `Acknowledging` did not capture `ackRecoveryRoundId`, allowing subsequent `TAKEOVER_REQUESTED` + `hello` timeout loops to bypass the manual Retry gate; (2) same-session resumed `WELCOME_RECEIVED` (`resumed: true`, `openRound: null`) discarded settled/acked `activeRound` and `repriceNotice` by resetting to `Idle`; and (3) `computeProjectedPayout(1, 1.005)` returned `1.00` instead of `1.01` due to binary float inaccuracy.
- **Verification:** Captured `ackRecoveryRoundId` on `PRESENTATION_COMPLETE`, `SESSION_REPLACED`, and `SOCKET_DISCONNECTED` (`4009` and retry-exhausted branches) in `src/domain/reducer.ts`; preserved `Settled` `activeRound` (`state: "acked"`) and `repriceNotice` on `WELCOME_RECEIVED(resumed: true, openRound: null)` in `src/domain/reducer.ts`; implemented exact decimal-string `BigInt` multiplication and half-up cent rounding in `computeProjectedPayout` in `src/domain/validators.ts`; added unit tests in `tests/unit/domain/reducer.test.ts` and `tests/unit/domain/validators.test.ts`; verified with `npm run verify` and `npm run test:e2e`.
- **Related D-##:** `D-10`

## AI-20 Independent Review R2 Rejection and Escalation-Reset / Terminal-Session-Clear Fixes

- **Tool:** Independent reviewer R2
- **Prompt/context:** Review of `78ce2ca` on `feat/m2-recovery`.
- **Proposed:** Ship `78ce2ca` with `RESUME` (`connectionGeneration !== 0`) leaving `#connected` true, heartbeat timers active, and the old socket open until `reconnect_backoff` fires, and terminal close tests omitting `sessionStorage` clearance assertions.
- **Disposition:** `rejected`
- **Why:** R2 returned `CHANGES_REQUESTED` for 1 major bug (`#runEffect` `case "RESUME"` with `connectionGeneration !== 0` did not immediately reset `#connected = false`, cancel `heartbeat_ping`/`heartbeat_pong`, or close the old socket, causing `visibilitychange` hidden->visible during backoff after `REQUEST_TIMEOUT`/`QUOTE_TIMEOUT` to drop `#pendingReconnectWhileHidden` and arm heartbeat against the old socket) and 1 minor gap (terminal close codes `4001`/`4004` in `composition-root.test.ts` did not assert `sessionStorage` cleared the persisted `sessionId`).
- **Verification:** Updated `#runEffect` `case "RESUME"` in `src/app/CompositionRoot.ts` to immediately set `this.#connected = false`, cancel `heartbeat_ping` and `heartbeat_pong`, and call `this.#socket.close()` before `#isDocumentHidden()` or `reconnect_backoff`; added a fake-timer `QUOTE_TIMEOUT` and `REQUEST_TIMEOUT` `visibilitychange` regression test and `sessionStorage` clearance assertions for `4001`/`4004` in `tests/unit/app/composition-root.test.ts`; verified with `npm run verify` and `npm run test:e2e`.
- **Related D-##:** `D-11`

## AI-21 Independent Review R3 Rejection and `stageReady`, Portrait Arc, Resize, Turbo Target, Audio Unlock, and Lockfile Fixes

- **Tool:** Independent reviewer R3
- **Prompt/context:** Review of `391212d` on `feat/m3-presentation` (M3 audio, loading bar, responsive CSS, and `CompositionRoot` wiring).
- **Proposed:** Ship `391212d` with `HtmlLoadingBar.markReady()` and Flip enabled without gating on `stage.isReady`, unmounted coin scene until first `presentFlip`, fixed `ARC_HEIGHT = 96` in `PixiCoinPresenter`, no stage resize listener when `idle`/`settled`, `.toggle` without explicit `44px` hit-target / `8px` gap / `20px` checkbox styling, async `AudioContext.resume()` after `@pixi/sound` dynamic import, and reformatted `package-lock.json`.
- **Disposition:** `rejected`
- **Why:** R3 returned `CHANGES_REQUESTED` for 2 major and 4 minor findings: (1) Flip and 100% loading were not gated on `stageReady`, and `PixiStage.init()` did not mount the coin scene or restore `activeRound` pose; (2) fixed `ARC_HEIGHT = 96` clipped the coin above `y = 0` at 50% spin on `390x844` (`220px` canvas height) portrait; (3) mounted coin scene did not relayout on stage resize while `idle`/`settled`; (4) Turbo `<label class="toggle">` lacked explicit `min-height: 44px; min-width: 44px; display: inline-flex; align-items: center; gap: 8px;` with `20x20px` checkbox; (5) `PixiSoundAdapter.unlock()` deferred `AudioContext.resume()` until after `@pixi/sound` async chunk load; and (6) `package-lock.json` had a large whitespace diff against `origin/main`.
- **Verification:** Gated `HtmlLoadingBar.markReady()` and `HtmlCoinflipControls` Flip button on `stageReady` and mounted/synced `PixiCoinPresenter.syncStage()` when `PixiStage.init()` resolves; clamped spin arc height to `centerY - scaledRadius - 8` in `PixiCoinPresenter`; subscribed to `app.renderer` `"resize"` for `idle`/`settled` relayout; updated `.toggle` and `#turbo` in `src/styles/coinflip.css`; added synchronous `AudioContext` creation/resume in `PixiSoundAdapter.unlock()`; restored `package-lock.json` from `origin/main`; added unit tests in `pixi-coin-presenter.test.ts`, `html-coinflip-controls.test.ts`, and `audio.test.ts`; verified with `npm run verify` and `npm run test:e2e`.
- **Related D-##:** `D-12`

## AI-22 Independent Review R5 Rejection and M5 Deliverable Doc Fixes

- **Tool:** Independent reviewer R5
- **Prompt/context:** Review of `41a3637` on `docs/m5-deliverables`.
- **Proposed:** Ship `41a3637` with outdated `RoundPhase` and port names in `ARCHITECTURE.md`, nonexistent message types in `DECISIONS.md` `D-14`, `TODO(evidence)` placeholders in `D-02`/`D-03`/`D-04`, wrong `?ws=` query path in `README.md`, and hardcoded `file:///C:/Users/jonat/...` links across `README.md`, `ARCHITECTURE.md`, and `PERFORMANCE.md`.
- **Disposition:** `rejected`
- **Why:** R5 returned `CHANGES_REQUESTED` for 7 major and 1 minor doc findings: (1) `ARCHITECTURE.md` used old phase/port names instead of `RoundPhase` (`Idle`, `Requesting`, `Presenting`, `Acknowledging`, `Settled`, `Recovering`) and `src/contracts/ports.ts` ports (`SocketPort`, `ClockPort`, `AudioPort`, `PresenterPort`, `Store`, `SessionStorageAdapter`); (2) `DECISIONS.md` `D-14` listed nonexistent `bet_ack`/`result`/`resumed` message types instead of `welcome`, `quote`, `round`, `open_round`, `acked`, `balance`, `balance_changed`, `quote_changed`; (3) `D-02`/`D-03`/`D-04` retained `TODO(evidence)` placeholders; (4) `README.md` listed `?ws=ws://localhost:8080/ws` instead of `?ws=ws://localhost:8080/games/coinflip`; and (5) `README.md`, `ARCHITECTURE.md`, and `PERFORMANCE.md` contained hardcoded `file:///` links.
- **Verification:** Updated `ARCHITECTURE.md`, `DECISIONS.md`, `README.md`, and `PERFORMANCE.md` with exact code-verified names, repo-relative links, and concrete evidence; grepped all 6 M5 docs to confirm zero `file:///` links and zero `TODO(` placeholders; ran `npm run verify`.
- **Related D-##:** `D-02`, `D-03`, `D-04`, `D-09`, `D-14`

## AI-23 Verification Rejection on Landscape Loading Overlay Position (`run_b663e953c621`)

- **Tool:** `e2e-perf-verify` (`codex` / `gpt-6.2-sol` / `low`)
- **Prompt/context:** Verification of the combined Wave 1 + Wave 2 candidate (`b6504dc2`) across portrait (`390×844`), landscape (`844×390`), and desktop (`1280×720`).
- **Proposed:** Ship `5c4c387` with `.loading-bar` positioned below `.topbar` in landscape (`844×390`).
- **Disposition:** `rejected`
- **Why:** `e2e-perf-verify` flagged an open risk that in landscape (`844×390`), the transient `Fetching quote...` loading overlay briefly crossed the upper coin before clearing.
- **Verification:** Dispatched follow-up `task_efe5fc807fe6` to `layout-ui-hud`, which updated the landscape media query in `src/styles/coinflip.css` (`809e3f0`) so `.loading-bar` renders as a compact inline pill centered inside `.topbar`; `e2e-perf-verify` (`task_1b9500358623`, `672f38d`) re-verified `npm run verify` (`96/96` unit tests), `32/32` Edge E2E tests (`0` console/page errors), and `plan/screenshots/landscape-loading.png` confirming the coin and shadow remain unobstructed.
- **Related D-##:** `D-15`

## AI-24 PR #7 CHANGES_REQUESTED: Fallback Audio Mute and First-Flip Cue Attribution

- **Tool:** PR #7 reviewer
- **Prompt/context:** Review of the first-flip fallback audio and tier-spanning quick-bet changes in PR #7.
- **Proposed:** Merge the fallback audio path without routing its `GainNode` through mute control, and keep a first-Flip Edge E2E assertion that could pass on any buffered audio source.
- **Disposition:** `rejected`
- **Why:** Review requested changes for a P1 mute-control gap in the fallback `GainNode` path and a P2 cue-attribution gap: the old test accepted any buffered source on a running `AudioContext`, so a later Land or Win cue could satisfy polling even if the Flip cue was dropped.
- **Verification:** Fixed the GainNode mute routing in `5edf1c9`; updated the Edge test in `69a873b` to hold the lazy `@pixi/sound` chunk while asserting the `160 ms` Flip cue. Verified with 98 unit tests, 36 Edge E2E tests, and a negative control.
- **Related D-##:** `D-17`

## AI-25 Low-End Android Emulator Compatibility & Legacy Bundle Debugging

- **Tool:** Antigravity CLI (`Gemini 4 Hydrogen (Medium)`)
- **Prompt/context:** Add `@vitejs/plugin-legacy` targeting `Android >= 8` / `Chrome >= 69` in `vite.config.ts` and debug live failures on a low-end Android emulator (`Draftea_Low_End_Device_Test`, `API 29–30`, `GLES 2.0`, `Chrome 69–83`).
- **Proposed:** Initial `vite.config.ts` plugin-only edit, followed by iterative fixes as emulator testing surfaced: (1) top-level `await` warning in `src/main.ts`, (2) `coinflip.css` layout collapse in Chrome 69–83 (`100dvh`, `inset: 0`, `min()`/`max()`, `max(..., env(...))` overriding `bottom: 1rem`, and flex `gap`), (3) missing `modernPolyfills: true`, `Object.hasOwn` in `PixiSoundAdapter.ts`, and GLES 2.0 `CanvasRenderer` fallback in `PixiStage.ts`, and (4) `edge://inspect/#devices` console error `TypeError: Cannot convert a BigInt value to a number at Math.pow` from Babel transpiling `10n ** BigInt(...)` in `src/domain/validators.ts`.
- **Disposition:** `changed`
- **Why:** Plugin-only transpilation was insufficient for Chrome 69–83 + GLES 2.0; each failure was isolated from emulator screenshots, `adb reverse` setup, and Edge DevTools remote inspection, and resolved without changing behavior on modern browsers or precision on large `BigInt` payouts.
- **Verification:** `npm run verify` (`98/98` unit tests, `oxlint`, `tsc`, `vite build`), `npm run test:e2e` (`36/36` Playwright tests), and live Android emulator gameplay verified working.
- **Related D-##:** `D-18`
