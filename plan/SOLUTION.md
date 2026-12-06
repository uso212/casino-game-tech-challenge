# Casino Coin-Flip Client: Final Solution Plan

Synthesis of three independent proposals (Claude Sonnet 5.5 coordinator, agy on Gemini 4 Hydrogen medium, codex on GPT-6.2-Sol low) plus a cross-challenge round. The raw proposals and challenges were discarded; the audit trail is in [ORCHESTRATION.md](ORCHESTRATION.md) and will be summarized in the repo's `AI_LOG.md` and `DECISIONS.md`.

## 1. Settled decisions (all three agree after Round 2)

| Topic | Decision | Origin / why |
|---|---|---|
| Stack | Keep Vite + TypeScript + PixiJS v8 (mandatory per job description). Prune `@pixi/3d`, `spine-pixi-v8`, `pixi-filters`, devtools from the production graph at M0; optimize PixiJS startup and bundle size rather than falling back away from PixiJS. | agy found the heavy starter deps; codex: measure before assuming; user confirmed PixiJS is required |
| UI layers | HTML/CSS controls (pick, bet, Flip, Turbo, balance, toasts, loading bar). Pixi only for the coin stage and particles, mounted in a dedicated stage element (`resizeTo: stageEl`). | Converged: native 44px targets, safe-area insets, a11y, smaller bundle |
| Layering | `src/contracts/` (pure interfaces, DTOs, ports; zero Pixi/DOM deps) → `src/domain/` (protocol validators + pure round reducer `(state, event) => [nextState, effects[]]` + `store.subscribe` Observer) → `src/engine/` (reusable `net/` socket adapter/heartbeat/session store, Pixi stage/pool/loader, `@pixi/sound` audio, shared HTML primitives) → `src/features/coinflip/` (game adapter + Pixi visual animation states) → `src/app/CompositionRoot.ts` (wires concrete services, injects `FakeSocket` in tests, guards `await app.init()`). | Merged `SOLUTION.md` + `pixi-architecture` skill: eliminates `core/` ambiguity and enforces a strict acyclic DAG |
| Server boundary | Only validated server messages produce confirmed side / applied multiplier / payout / balance. Client may only display `bet × quoted multiplier` as a labelled projection. Enforced by architecture and tests (no lint rule). | Agy: custom lint rule is low leverage |
| Round states | Authoritative lifecycle: `Idle → Requesting → Presenting → Acknowledging → Settled → Recovering` as a pure functional reducer (`(state, event) => [nextState, effects[]]`). `Settled` keeps the result visible. Pixi visual sub-states (anticipation spin, landing bounce, win celebration) use `enter`/`update`/`exit` controllers. | Pure reducer for deterministic Vitest fake-timer tests; `enter`/`update`/`exit` for Ticker-driven Pixi animation states |
| Recovery | After a timed-out place/ack, **`welcome` (with `openRound`, balance) from the resumed socket is the authority**. Discard prior-generation reply effects. `get_open_round` only for `ROUND_OPEN`, explicit errors on a healthy socket, or diagnostics. | Codex found the mock replays from a write watermark, so replay is not a complete record |
| Retry policy | **Never auto-resend `place_round`** (even with the same reqId). Reads retry with bounds. Each new wager needs explicit user intent. An ack is retried only against a fresh snapshot showing the round open. | Unanimous |
| Session | `sessionId` in `sessionStorage` scoped to endpoint+game+user, memory fallback. Stop reconnecting on `session_replaced` / close 4009 and offer an explicit takeover. | Codex; agy adopted |
| Timers | Immediate neutral click feedback; "slow" hint at ~2.5 s (the 2 s fixture delay is normal); mutation deadline 8 s; ping after 10 s inactivity, pong deadline 4–6 s (tune on the throttled run, start at 5 s); any inbound frame counts as liveness; suspend on `document.hidden`, grace window on foreground. Fake-clock tests. | Merged: agy wanted 4 s pong, codex 6 s, coordinator's "2 missed pings" rejected by all |
| Quotes | Debounce `get_quote`; fence by bet generation and reqId (A→B→A). Honor `expiresAt`. `quote_changed` updates the matching quote ID or acts as invalidation + re-quote. Applied multiplier ≠ quoted ⇒ "Multiplier changed from X to Y". Cent-safe decimal rounding. | Codex; others adopted |
| Coin animation | Fixed terminal angle per face (mod 2π); compute forward delta from the current angle plus full turns. Turbo/skip snap to the same endpoint, emit one completion tagged with round ID + playback token. | Codex corrected the coordinator's `+π` formula |
| Audio | Unlock `AudioContext` in the first trusted pick/bet/Flip handler. **No** "tap to start" gate. Lazy-decode small cues, mute control, silent fallback. | Agy+codex; coordinator withdrew |
| PixiJS v8 init | `CompositionRoot` awaits `app.init({ resizeTo: stageEl })` with cancellation/teardown if unmounted/reloaded mid-`init()`, and ensures `stageEl` has non-zero CSS dimensions beforehand so the canvas never initializes at `0×0` on mobile. | Prevents PixiJS v8 async init race conditions and zero-size mobile canvas bugs |
| Observer / Events | `store.subscribe(renderModel => ...)` notifies HUD, Pixi presenter, and audio triggers on confirmed transitions. Reserve a narrow typed `EventBus<TEvents>` strictly for optional fire-and-forget UI/SFX cues, never authoritative round state. | Avoids catch-all global bus while keeping reducer decoupled from DOM/Pixi |
| Loading | HTML progress bar covering shell → renderer → welcome → first quote (Flip enabled). Critical transfer target ≤ 200–250 KiB gz. Socket and renderer load concurrently. Report both nominal and delayed-server timings. | Codex budget math; at 1.6 Mbps 500 KB ≈ 2.5 s alone |
| Scalability (1–10k CCU) | Design for steady (1–500 CCU), burst/reconnect-storm (up to 10k CCU), and slow/degraded backend load. Use jittered exponential backoff on reconnect (500 ms–1 s base, full jitter, 15–30 s cap) to prevent thundering herds; single-flight/debounced `get_quote` with zero polling; `welcome`-authoritative state for horizontal/stateless gateway scaling; object pooling and strict PixiJS `destroy()` cleanup for zero per-flip allocations. | Required for 1–10k concurrent user target and varying load profiles |
| Reuse | Extract only the proven seams (socket, validation, welcome/recovery, audio, loader, round lifecycle). A game adapter supplies game ID, validators, commands/results, controls, assets and a cancellable presenter. Graduate to versioned packages only after a 2nd game validates them. | Codex over coordinator's premature `GameModule` |
| Logs | Append directly to `DECISIONS.md` and `AI_LOG.md` with stable IDs (`D-##`, `AI-##`) from the first commit, plus `ORCHESTRATION.md`. A thin `challenge-log` skill enforces the entry format (see below). | Compromise: agy wanted a skill, codex wanted no tooling; the skill is only a template + checklist, no compile step |

## 2. Milestones (12 h cap, 30 min buffer)

| Hours | Milestone | Exit evidence / commit |
|---|---|---|
| 0–0.75 | M0: start & verify local mock (`C:\Users\jonat\Documents\challenge-coinflip`, `draftea-coinflip-game-server@0.1.1`), trace welcome/replay order, close codes, quote TTL; prune deps; baseline cold-load trace; init logs | `Pin mock and baseline starter` |
| 0.75–3 | M1: vertical slice: `protocol/`, `net/`, reducer, minimal HTML controls, quote→place→result→ack, text result; Vitest alongside | `Play one server-confirmed coin flip` |
| 3–5.5 | M2: recovery: deadlines, heartbeat, reconnect, session store, replacement, stale-reply fencing, quote pushes; scripted-socket tests plus both drop windows against the real mock (assert mutation counts) | `Recover authoritative rounds after interruption` |
| 5.5–8 | M3: Pixi coin, Turbo/skip, audio, repricing notice, loading bar, portrait/landscape CSS; rotate mid-flip | `Present coin flips with responsive controls` |
| 8–10 | M4: Playwright (390×844, desktop, landscape, mid-flip reload, faults, repricing, Turbo), throttled traces, **real-phone** check and recording; fix the largest measured cost | before/after numbers |
| 10–12 | M5: six deliverables, clean-checkout README (≤5 commands), final build/test/e2e, 30 min buffer | `Submit` |

Cut order if late: decorative motion → extra test permutations → streak/paytable (already out of scope). Never cut: protocol correctness, recovery, responsive play, docs.

## 3. Deliverable plan

- **README**: ≤4–5 commands (reference/start local mock at `C:\Users\jonat\Documents\challenge-coinflip` or `COINFLIP_MOCK_DIR`, install client deps, run dev/preview), URL/userId config, tests, credits, phone recording.
- **DECISIONS.md** (13 entries): stack/low-end Android · 20 games/5 devs · server boundary · resume + trusted snapshot · timeout vs slow and error states · real-money identity · DevTools tampering · timing experiments · Turbo invariants · reuse · loading strategy · tests/omissions · biggest uncertainty.
- **ARCHITECTURE.md**: one page + diagram labelling the data across each seam; dice reuse example; pattern-to-file table (State Machine, Command/Transaction, Object Pool, Flyweight, Adapter/Strategy, Game Loop/Update Method, Composition Root, Observer).
- **AI_LOG.md**: log only genuine rejections. Candidate rejections already surfaced in this planning (record only if they occur in implementation): auto-retry of `place_round` with same reqId; `+π` landing formula; 2-missed-pings dead-socket rule; tap-to-start audio gate.
- **PERFORMANCE.md**: commit, throttle settings (1.6/0.75 Mbps, 150 ms, CPU factor), ≥5 cold runs, critical vs total KiB, WebSocket timing, before/after, emulation vs phone separated.
- **KNOWN_GAPS.md**: every cut, impact, where it stopped.

## 4. Tests

All tests must be **deterministic** and runnable via automated **CLI/npm scripts** with concise output (low token overhead for agent/CI runs):
- **Vitest (`vi.useFakeTimers()`, deterministic scripted sockets, zero wall-clock sleeps):** transitions, duplicate/late/wrong-type replies, welcome priority, stale generation, healthy socket + missing reply, heartbeat expiry, reconnect jitter bounds, session replacement, A→B→A, same-ID push, expiry, landing on both faces from fractional/interrupted angles.
- **Playwright (deterministic mock server/routes, fixed `390×844` and desktop viewports, zero `waitForTimeout`, Turbo/settled state assertions):** user-visible side/payout/balance plus outbound mutation-frame counts and zero `pageerror`/`console.error`.
- **Single-command CLI automation:** wrap lint, typecheck, Vitest (`--reporter=dot` / `--silent`), build, and Playwright (`--reporter=line`) into compact verification scripts/npm commands so failures surface concisely without verbose log dumps.
- **Not tested (state in KNOWN_GAPS):** real-money flows, device matrix beyond one phone.

## 5. Real-money / DevTools answers (for DECISIONS)

Before real money: server-issued authenticated session (same-origin cookie or short-lived single-use token), origin validation, server-side authorization, quote/funds validation, idempotent durable settlement. Client side: no persisted secrets, recovery UX. A DevTools user can edit bet, quote ID, DOM, session URL; every one of those is validated or decided server-side, so tampering changes only what they can request, not what they are paid.

## 6. Open risks / top uncertainty

Behavior of the mock when a drop happens between server write and browser delivery (place and ack windows). Resolved first in M0/M2 by running two controlled disconnect scenarios and comparing `welcome.openRound`, balance and mutation counts. Secondary: cold playable time vs 3 s with PixiJS on low-end mobile (mitigated via dependency pruning, texture/asset budgeting, and concurrent socket + renderer init).

## 7. Remaining disagreements (minor)

- **Mock server (verified local install):** `C:\Users\jonat\Documents\challenge-coinflip` (`draftea-coinflip-game-server@0.1.1`, Node `>=24 <27`, `pnpm`, default `PORT=8080`, `ws://localhost:8080`). Supports deterministic seeded runs (`pnpm start -- --seed <string> --faults off|on --fixture <path>`), `pnpm run demo`, and `pnpm test`. Fault rates in `fixtures/default.json`: 2000 ms latency (0.15), `INTERNAL` on `place_round` (1/15), socket drop 1011 (~180 s ±30 s), tier shift (`quote_changed` -0.05, 0.1/min), duplicate delivery (0.05).
- **Pong deadline:** 4 s (agy) vs 6 s (codex) → start at 5 s, tune from throttled traces.
- **`graphify-out/`:** update only if runtime modules change materially (per AGENTS.md).
