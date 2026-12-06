# Decisions Log

Append-only architectural and engineering decisions for the casino coin-flip challenge.

## D-01 PixiJS v8 as Mandatory Rendering Engine
- **Decision:** Use Vite + TypeScript + PixiJS v8 exclusively for the coin stage and particle presentation (HTML/CSS for HUD/controls); prune unused heavy dependencies (`@pixi/3d`, `@esotericsoftware/spine-pixi-v8`, `pixi-filters`, `@pixi/devtools` in production) and optimize PixiJS startup rather than introducing any non-PixiJS fallback.
- **Alternatives:** CSS-only 3D coin fallback when PixiJS cold-start dominates throttled traces.
- **Why:** PixiJS is an explicit job-description requirement; effort must go into pruning and optimizing the PixiJS bundle/initialization rather than replacing it. (See `AI-01`.)
- **Evidence:** `TODO(evidence)` — M0 dependency pruning diff and cold-load trace.
- **Revisit:** Never for core stack; revisit only which PixiJS sub-modules or texture formats are needed as features grow.

## D-02 Architecture for 1–10k Concurrent Users & Multi-Load Resilience
- **Decision:** Design the client and client-server boundary for three load profiles—steady (1–500 CCU), burst/reconnect-storm (up to 10k CCU), and slow/degraded backend—using:
  1. Jittered exponential backoff on WebSocket reconnect (500 ms–1 s base, full jitter, 15–30 s cap) to prevent thundering-herd reconnect storms.
  2. Single-flight/debounced `get_quote` with generation fencing and zero polling loops; `welcome` carries authoritative `openRound` so `get_open_round` is not spammed on every reconnect.
  3. Stateless/lean client-server framing (`sessionId` scoped cleanly, server-authoritative settlement) so horizontal WebSocket gateway scaling works cleanly.
  4. Object pooling for PixiJS coin/particles and strict `destroy()`/asset cleanup on game switch for zero per-flip allocations.
- **Alternatives:** Fixed-interval reconnects, polling `get_open_round` on every socket open, or per-flip sprite/graphic allocations.
- **Why:** Fixed reconnects amplify 10k-user outages into gateway storms; polling wastes server capacity; per-flip allocations degrade mobile frame pacing.
- **Evidence:** `TODO(evidence)` — M2 reconnect/backoff unit tests, M3 pooled Pixi stage, M4 throttled trace.
- **Revisit:** If backend introduces explicit `Retry-After` / server-pushed backoff hints or multi-game lobby preloading.

## D-03 Deterministic Testing & Token-Efficient CLI Automation
- **Decision:** Enforce deterministic unit (`vi.useFakeTimers()`, scripted WebSocket doubles, zero wall-clock sleeps) and E2E Playwright tests (deterministic mock/route fixtures, fixed `390×844` and desktop viewports, zero `waitForTimeout`, settled/Turbo assertions), executed through single-command npm/CLI scripts with concise reporters (`--reporter=dot` / `--reporter=line`) to minimize token usage.
- **Alternatives:** Verbose default test output, ad-hoc multi-command runs, or wall-clock `setTimeout`/`waitForTimeout` waits.
- **Why:** Deterministic tests eliminate flakiness across CI and agent runs, and concise single-command CLI scripts avoid flooding agent context windows with noisy logs. (See `AI-02`.)
- **Evidence:** `TODO(evidence)` — `web-playable-tests` skill update and M1/M2 test suite runs.
- **Revisit:** If E2E visual diffing or real-device farm runners require a separate CI reporter.

## D-04 Unified Module Topology, Pattern Split & PixiJS v8 Async Init Guard
- **Decision:** Unify `plan/SOLUTION.md` and `pixi-architecture` around a strict 5-layer acyclic DAG: `src/contracts/` → `src/domain/` (pure protocol validators, `(state, event) => [nextState, effects[]]` round reducer, `store.subscribe` Observer) → `src/engine/` (`net/` WebSocket/backoff/heartbeat/session, Pixi stage/pool/loader, `@pixi/sound` audio, shared HTML primitives) → `src/features/coinflip/` (game adapter + `enter`/`update`/`exit` Pixi visual animation states) → `src/app/CompositionRoot.ts` (service wiring, `FakeSocket` test injection, `await app.init({ resizeTo: stageEl })` cancellation/teardown and non-zero `stageEl` dimension check). Document all 8 game-programming patterns (State Machine, Command/Transaction, Object Pool, Flyweight, Adapter/Strategy, Game Loop/Update Method, Composition Root, Observer) in `ARCHITECTURE.md`.
- **Alternatives:** Keeping `src/core/` overloaded for both pure reducer and Pixi wrappers, using a global `EventBus` for round state, or using class-based `enter`/`update`/`exit` states for network round recovery.
- **Why:** Splitting `domain/` (zero Pixi/DOM) from `engine/` eliminates import ambiguity, keeps Vitest round tests fast and deterministic, preserves `enter`/`update`/`exit` where it shines (Pixi Ticker animations), and prevents mobile `0×0` canvas or mid-`init()` unmount races. (See `AI-03`.)
- **Evidence:** `TODO(evidence)` — M1 `src/` scaffolding, `CompositionRoot` unit/E2E teardown check, and `ARCHITECTURE.md` pattern table.
- **Revisit:** Only if a future multi-game shell needs separate workspace packages.
