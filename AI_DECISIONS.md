> [!NOTE]
> These are the decisions that the software factory and/or the user sent over for revision.

# Decisions Log

Append-only architectural and engineering decisions for the casino coin-flip challenge.

## D-01 PixiJS v8 as Mandatory Rendering Engine
- **Decision:** Use Vite + TypeScript + PixiJS v8 exclusively for the coin stage and particle presentation (HTML/CSS for HUD/controls); prune unused heavy dependencies (`@pixi/3d`, `@esotericsoftware/spine-pixi-v8`, `pixi-filters`, `@pixi/devtools` in production) and optimize PixiJS startup rather than introducing any non-PixiJS fallback.
- **Alternatives:** CSS-only 3D coin fallback when PixiJS cold-start dominates throttled traces.
- **Why:** PixiJS is an explicit job-description requirement; effort must go into pruning and optimizing the PixiJS bundle/initialization rather than replacing it. (See `AI-01`.)
- **Evidence:** `tests/fixtures/baseline.json` (total JS 489.94 -> 154.31 KiB gz, entry 114.81 -> 3.22 KiB gz, 68.5% reduction; commit `e620367`) and Edge cold-load trace (`6b0d9ec`).
- **Revisit:** Never for core stack; revisit only which PixiJS sub-modules or texture formats are needed as features grow.

## D-02 Architecture for 1–10k Concurrent Users & Multi-Load Resilience
- **Decision:** Design the client and client-server boundary for three load profiles—steady (1–500 CCU), burst/reconnect-storm (up to 10k CCU), and slow/degraded backend—using:
  1. Jittered exponential backoff on WebSocket reconnect (500 ms–1 s base, full jitter, 15–30 s cap) to prevent thundering-herd reconnect storms.
  2. Single-flight/debounced `get_quote` with generation fencing and zero polling loops; `welcome` carries authoritative `openRound` so `get_open_round` is not spammed on every reconnect.
  3. Stateless/lean client-server framing (`sessionId` scoped cleanly, server-authoritative settlement) so horizontal WebSocket gateway scaling works cleanly.
  4. Object pooling for PixiJS coin/particles and strict `destroy()`/asset cleanup on game switch for zero per-flip allocations.
- **Alternatives:** Fixed-interval reconnects, polling `get_open_round` on every socket open, or per-flip sprite/graphic allocations.
- **Why:** Fixed reconnects amplify 10k-user outages into gateway storms; polling wastes server capacity; per-flip allocations degrade mobile frame pacing.
- **Evidence:** `roundReducer` (`src/domain/reducer.ts`), `tests/unit/domain/reducer.test.ts` (reconnect/backoff & single-flight quote fencing), `BrowserWebSocketPort` (`src/engine/net/BrowserWebSocketPort.ts`), `tests/e2e/faults.spec.ts`, and `tests/fixtures/perf-m4.json` (throttled cold-load trace, resolving the initial uncertainty around drop windows between server write and browser delivery as well as cold playable time vs. the 3s budget).
- **Revisit:** If backend introduces explicit `Retry-After` / server-pushed backoff hints or multi-game lobby preloading.

## D-03 Deterministic Testing & Token-Efficient CLI Automation
- **Decision:** Enforce deterministic unit (`vi.useFakeTimers()`, scripted WebSocket doubles, zero wall-clock sleeps) and E2E Playwright tests (deterministic mock/route fixtures, fixed `390×844` and desktop viewports, zero `waitForTimeout`, settled/Turbo assertions), executed through single-command npm/CLI scripts with concise reporters (`--reporter=dot` / `--reporter=line`) to minimize token usage.
- **Alternatives:** Verbose default test output, ad-hoc multi-command runs, or wall-clock `setTimeout`/`waitForTimeout` waits.
- **Why:** Deterministic tests eliminate flakiness across CI and agent runs, and concise single-command CLI scripts avoid flooding agent context windows with noisy logs. (See `AI-02`.)
- **Evidence:** `web-playable-tests` skill, `tests/unit/domain/reducer.test.ts`, `tests/e2e/faults.spec.ts`, and `npm run verify` / `npm run test:e2e` passing runs.
- **Revisit:** If E2E visual diffing or real-device farm runners require a separate CI reporter.

## D-04 Unified Module Topology, Pattern Split & PixiJS v8 Async Init Guard
- **Decision:** Unify `plan/SOLUTION.md` and `pixi-architecture` around a strict 5-layer acyclic DAG: `src/contracts/` → `src/domain/` (pure protocol validators, `(state, event) => [nextState, effects[]]` round reducer, `store.subscribe` Observer) → `src/engine/` (`net/` WebSocket/backoff/heartbeat/session, Pixi stage/pool/loader, `@pixi/sound` audio, shared HTML primitives) → `src/features/coinflip/` (game adapter + `enter`/`update`/`exit` Pixi visual animation states) → `src/app/CompositionRoot.ts` (service wiring, `FakeSocket` test injection, `await app.init({ resizeTo: stageEl })` cancellation/teardown and non-zero `stageEl` dimension check). Document all 8 game-programming patterns (State Machine, Command/Transaction, Object Pool, Flyweight, Adapter/Strategy, Game Loop/Update Method, Composition Root, Observer) in `ARCHITECTURE.md`.
- **Alternatives:** Keeping `src/core/` overloaded for both pure reducer and Pixi wrappers, using a global `EventBus` for round state, or using class-based `enter`/`update`/`exit` states for network round recovery.
- **Why:** Splitting `domain/` (zero Pixi/DOM) from `engine/` eliminates import ambiguity, keeps Vitest round tests fast and deterministic, preserves `enter`/`update`/`exit` where it shines (Pixi Ticker animations), and prevents mobile `0×0` canvas or mid-`init()` unmount races. (See `AI-03`.)
- **Evidence:** `src/` 5-layer DAG scaffolding, `CompositionRoot` (`src/app/CompositionRoot.ts`) unit/E2E teardown checks, `ARCHITECTURE.md` pattern table, and `tests/fixtures/perf-m4.json` (establishing the 20-game / 5-developer reuse boundary between `src/contracts/` + `src/engine/` and `src/features/coinflip/`).
- **Revisit:** Only if a future multi-game shell needs separate workspace packages.

## D-05 Prune `@pixi/ui` Alongside Heavy Pixi Add-ons; HTML/CSS Controls
- **Decision:** Drop `@pixi/ui` in addition to `@pixi/3d`, `@esotericsoftware/spine-pixi-v8`, `pixi-filters`, and `@pixi/devtools`, keeping HUD and bet controls in HTML/CSS while PixiJS renders the coin stage.
- **Alternatives:** Keep `@pixi/ui` for canvas-rendered buttons and HUD widgets.
- **Why:** Pruning `@pixi/ui` and the unused Pixi add-ons cut total JS from 489.94 KiB gz to 154.31 KiB gz (entry 114.81 -> 3.22 KiB gz, 68.5% reduction) and keeps responsive mobile controls accessible and crisp in HTML/CSS.
- **Evidence:** `tests/fixtures/baseline.json` (`before`/`after`/`savings`), `package.json`, commit `e620367`.
- **Revisit:** Only if a future game requires complex canvas-only HUD widgets.

## D-06 Pure TS Contracts, Reducer Signature, Closed Timers, and Generation Fencing
- **Decision:** Keep `src/contracts/` pure TypeScript (enforced by a purity test including nested files), type the round reducer as `(state, event) => [nextState, effects[]]`, constrain timers to a closed `RoundTimerId` union, split `betGeneration` and `requestGeneration` alongside `connectionGeneration`, and track `pendingReqId` in state.
- **Alternatives:** Untyped string timer IDs, a single shared generation counter, or allowing DOM/Pixi/WebSocket imports in `src/contracts/`.
- **Why:** Splitting `betGeneration` from `requestGeneration` prevents quote/bet races from cancelling unrelated requests, `pendingReqId` + `connectionGeneration` fence stale responses across reconnects, and the closed `RoundTimerId` union prevents timer-key typos.
- **Evidence:** `src/contracts/`, purity test (`4bbd3c4`, `61a5517`), round 1 & 2 review fixes (`3cf8a6a`, `4626c7f`).
- **Revisit:** Only if new contract modules require additional effect or timer variants.

## D-07 Distinct `RESUME` / `TAKEOVER` Intents and Token-Fenced `SKIP_PLAYBACK`
- **Decision:** Model `RESUME` (reuse saved `sessionId`) and `TAKEOVER` (replace live socket after `4009` / `session_replaced`) as distinct connection intents, and fence `SKIP_PLAYBACK` with a playback token for single completion.
- **Alternatives:** A single generic reconnect intent or boolean `isSkipping` flag.
- **Why:** Distinguishing `RESUME` from `TAKEOVER` avoids accidental session hijacks on normal reconnects while allowing explicit user takeover after `session_replaced`; token-fencing `SKIP_PLAYBACK` guarantees Turbo/skip cannot double-complete a round.
- **Evidence:** `src/contracts/` and contracts walkthrough test (commit `4626c7f`).
- **Revisit:** If the server protocol changes `4009` / `session_replaced` semantics.

## D-08 Cold-Load Measurement Method and Mock Probe Coverage
- **Decision:** Measure cold-load performance in Microsoft Edge via CDP throttling (1.6 Mbps down / 0.75 Mbps up, 150 ms RTT, 4x CPU) across 5 cold runs, and validate protocol shapes with an automated mock probe covering `4001`, `4002`, `4004`, `4009`, and the `1011` drop.
- **Alternatives:** Unthrottled localhost loads or manual one-off WebSocket checks.
- **Why:** Throttled 5-run medians (1663 ms to first visible canvas, 111.01 KiB gz critical transfer) establish a reproducible mobile baseline; the mock probe verifies real server error codes and drops, while `quote_changed` remains unobserved because mock tier shifts are rare.
- **Evidence:** `tests/fixtures/baseline.json` (`coldLoad`), `tests/fixtures/mock-probe.json`, commits `6b0d9ec`, `09db758`, `0499218`.
- **Revisit:** When `quote_changed` is observed or if target mobile network profiles change.

## D-09 Contracts Review Gate with Walkthrough Test
- **Decision:** Require an independent contracts review gate backed by an executable walkthrough test before moving from M0 contracts to M1 implementation.
- **Alternatives:** Paper-only contract review without a walkthrough test.
- **Why:** Two independent reviews caught major gaps (missing open-round event, Turbo/playback token, generation/`reqId`/`session_replaced` handling, `SocketPort.onOpen`, skip effect, reconnect intent, cold-load trace) that were only caught when traced end-to-end.
- **Evidence:** Contracts walkthrough test (`4626c7f`) and `AI-04`, `AI-05`.
- **Revisit:** Keep for all future milestone contract changes.

## D-10 M1 Vertical Slice Boundary and TextPresenter Placeholder
- **Decision:** Implement M1 as a vertical slice with pure domain validators/reducer/store (`src/domain/`), engine/net wiring (`src/engine/net/`, `src/app/`), and a `TextPresenter` placeholder before introducing the PixiJS coin presentation in M3.
- **Alternatives:** Building PixiJS coin visuals alongside M1 domain/net wiring, or putting state transitions directly inside UI event handlers.
- **Why:** Isolating domain/engine/composition boundaries early keeps state transitions deterministic and unit-testable, while `TextPresenter` lets us verify real browser WebSocket settlement end-to-end without waiting on M3 PixiJS art/animation.
- **Evidence:** Commits `64e9681`, `2e8b324`, `b27c7cd`; 28 Vitest unit tests, 4 Edge e2e cases, and 2 live mock rounds with 1 placement and 0 console/page errors.
- **Revisit:** M3 when `TextPresenter` is replaced by the PixiJS coin presenter.

## D-11 M2 Heartbeat, Jittered Reconnect, Terminal Close Codes, and Drop-Window Verification
- **Decision:** Implement M2 connection resilience with a 10 s heartbeat interval / 5 s pong timeout using any-frame liveness plus a `visibilitychange` grace window, full-jitter exponential backoff (500 ms–15 s), terminal close-code handling (`4001`, `4004`, `4009`), and drop-window recovery verification.
- **Alternatives:** Fixed-interval reconnects without jitter, pong-only liveness without `visibilitychange` grace, or treating all WebSocket close codes as transient.
- **Why:** Any-frame liveness avoids false timeouts while active traffic is flowing, `visibilitychange` grace prevents backgrounded mobile tabs from spuriously dropping, full-jitter backoff (500 ms–15 s) avoids thundering-herd reconnects, and terminal close codes (`4001`, `4004`, `4009`) route directly to session reset or manual takeover instead of futile retries.
- **Evidence:** Commit `58ed68d`; 74 Vitest unit tests, standalone Edge e2e, and live fault-enabled mock forced-disconnect recovery tests with 1 `place_round` per round and 0 console/page errors.
- **Revisit:** If server heartbeat intervals, close-code semantics, or mobile backgrounding behavior change.

## D-12 M3 PixiJS Coin Presentation, First-Gesture Audio, Loading Bar, and Responsive Layout
- **Decision:** Replace `TextPresenter` with `PixiStage` + `PixiCoinPresenter` (deterministic angle math + pooled win particles), add `PixiSoundAdapter` with first-gesture WebAudio unlock (no tap-to-start gate), add `HtmlLoadingBar`, and implement responsive portrait/landscape/desktop CSS for `#pixi-container` and controls.
- **Alternatives:** Gating gameplay behind a tap-to-start overlay, allocating per-round particle sprites, or using a fixed-size canvas.
- **Why:** First-gesture unlock preserves immediate playability without blocking the first spin; pooled particles avoid GC spikes on win bursts; deterministic angle math keeps Turbo/skip and normal spins visually consistent; responsive CSS adapts `#pixi-container` cleanly across mobile portrait, mobile landscape, and desktop.
- **Evidence:** Commits `8757af7`, `61803be`; 80 Vitest unit tests, standalone Edge e2e, and 9 real-mock Edge rounds + `#pixi-container` canvas verified across `390x844` portrait (`356x220`), `844x390` landscape (`338x271`), and desktop (`482x360`) with 0 console/page errors.
- **Revisit:** If M4+ adds multi-game stage switching or Spine/sprite-atlas coin assets.

## D-13 M4 Deferred `@pixi/sound` Loading and 28-Test Playwright Edge E2E Suite
- **Decision:** Defer `@pixi/sound` loading until the first user gesture and validate M4 with a 28-test Playwright Edge E2E suite and throttled cold-load performance traces.
- **Alternatives:** Eagerly bundling/importing `@pixi/sound` on initial page load, or relying solely on unit tests and manual browser checks.
- **Why:** Deferring `@pixi/sound` trims the initial critical-path bundle and speeds up throttled cold playable load (2648 ms / 167.2 KiB gz -> 2382 ms / 159.55 KiB gz) without sacrificing first-gesture audio unlock; the 28-test Playwright Edge suite verifies real browser gameplay, responsiveness, and zero console/page errors.
- **Evidence:** Commit `9960948`; 93/93 Vitest unit tests, 28/28 Edge E2E tests (0 console/page errors), throttled cold playable median 2382 ms / 159.55 KiB gz (down from 2648 ms / 167.2 KiB gz), and 4 captured screenshots.
- **Revisit:** If audio preloading requirements change or additional browser targets are added.

## D-14 Real-Money Identity, Server-Authoritative RNG, and DevTools Tampering
- **Decision:** Keep all RNG, payout calculation, quote pricing, and balance state strictly server-authoritative; treat client state as a display-only projection of server snapshots (`welcome`, `quote`, `round`, `open_round`, `acked`, `balance`, `balance_changed`, `quote_changed`, where `resumed` is a boolean field on `welcome`), and never trust client-side balance or outcome values.
- **Alternatives:** Client-side RNG with server verification, or optimistic local balance updates without server confirmation.
- **Why:** Prevents DevTools tampering (editing DOM, localStorage, or JS state cannot alter server-settled outcomes or balances) and isolates real-money identity to an authenticated WebSocket handshake token.
- **Evidence:** `src/domain/reducer.ts` (server-snapshot-driven transitions), `src/contracts/protocol.ts`, `KNOWN_GAPS.md` (real-money auth omission).
- **Revisit:** When integrating production JWT/OAuth token exchange into `BrowserWebSocketPort.ts`.

## D-15 Full-Viewport Procedural Game-Feel, Visible 140 ms Turbo & Zero-Allocation Resize
- **Decision:** Move to a full-viewport (`100dvh × 100vw`) mobile-first stage with floating top HUD (inline SVG `#mute` toggle) and bottom-center action dock (split Heads/Tails pill, bet/quote/Turbo strip, payout count-up, balance squeeze), zero-allocation resize procedural Pixi background + dock-aware coin centering, visible `~140 ms` 1-turn Turbo spin (retaining immediate `skip()`), and procedural WebAudio `"land"`, `"tier_up"`, and `"tier_down"` cues.
- **Alternatives:** Shipping external PNG/MP3 asset bundles, keeping `0 ms` instant Turbo snaps, or allocating `new Graphics()` / `new FillGradient()` inside `app.renderer` `"resize"` listeners.
- **Why:** Procedural Pixi graphics, CSS/inline SVG, and procedural WebAudio keep throttled cold-load transfer at `162.05 KiB gz` (`2416 ms` median playable, well under the `3000 ms` budget); zero-allocation resize prevents GPU texture leaks across repeated portrait ↔ landscape switches; visible `~140 ms` Turbo spin ensures players clearly see the flip even when landing on the same face.
- **Evidence:** Commits `5c4c387`, `809e3f0`, `3d0949ba`, `672f38d`; `npm run verify` (`96/96` unit tests), `32/32` Edge E2E tests (`0` console/page errors), `npm run perf:cold` (`2416 ms` median, `162.05 KiB gz`), and `plan/screenshots/{portrait-idle,portrait-settled,landscape,landscape-loading,desktop}.png`.
- **Revisit:** If custom sprite-atlas or external audio packs are added post-ready via lazy loading.

## D-16 Tab-Switch Expired-Quote Recovery & Proactive Foreground Refresh
- **Decision:** Clear expired quotes and re-issue (`issueQuote({ ...state, quote: null })`) inside `FLIP_REQUESTED` when `isQuoteExpired(...)` is true, and dispatch `QUOTE_EXPIRED` in `CompositionRoot.#onVisibilityChange` when returning to a visible tab with a stale quote (`Date.parse(state.quote.expiresAt) <= clock.now()`).
- **Alternatives:** Leaving `FLIP_REQUESTED` as a silent no-op on expired quotes or waiting solely for `SET_BET` / `quote_deadline` timers (which throttle in background tabs).
- **Why:** Prevents `#flip` from staying enabled while silently doing nothing after a player returns from a backgrounded tab whose quote expired while timers were throttled.
- **Evidence:** Commit `b6504dc2`; unit tests in `tests/unit/domain/reducer.test.ts` and `tests/unit/app/composition-root.test.ts`; E2E expired-quote recovery test in `tests/e2e/faults.spec.ts` (`32/32` Edge E2E passing).
- **Revisit:** If server quote TTL or background tab lifecycle handling changes.

## D-17 First-Flip Fallback Audio & Tier-Spanning Quick-Bet Chips
- **Decision:** On the first flip, play the synthesized cue synchronously through `#fallbackContext` while `@pixi/sound` is still loading, and offer quick-bet chips at `1 / 25 / 150` to span the multiplier tiers.
- **Alternatives:** Wait for the deferred sound module before playing the first cue, or retain `1 / 5 / 10` chips that do not span the available tiers.
- **Why:** Synchronous fallback playback avoids dropping the first audio cue during lazy loading, and the three chip values cover the game's bet tiers.
- **Evidence:** Commits `dc47e2c` and `f21de55`; `.orca/tasks/sf_w1_audio_chips_report.json` records `npm run build` passing and 97 unit tests passing.
- **Revisit:** If audio loading or the supported bet tiers change.

## D-18 Low-End Android (Chrome 69–83 / GLES 2.0) Build, CSS & Renderer Compatibility
- **Decision:** Configure `@vitejs/plugin-legacy` (`targets` and `modernTargets` for `Android >= 8`, `Chrome >= 69`, `modernPolyfills: true`), remove top-level `await` in `src/main.ts`, replace `10n ** BigInt(...)` with `pow10()` in `src/domain/validators.ts` and `Object.hasOwn` in `src/engine/audio/PixiSoundAdapter.ts`, add a `preference: "canvas"` fallback in `PixiStage`, and add Chrome 69–83 CSS fallbacks (`100vh`, `top/right/bottom/left`, `max-width`, `@supports (inset: 0)` gating for `max(..., env(...))`, and flex-gap margin fallbacks) in `src/styles/coinflip.css`.
- **Alternatives:** Ship only the modern ES2022+ bundle and modern CSS (`100dvh`, `inset: 0`, `min()`/`max()`), or require WebGL without a Canvas fallback.
- **Why:** On a low-end Android emulator (`API 29–30`, `Chrome 69–83`, `GLES 2.0`), Chrome fell back to the legacy bundle where Babel transpiled `10n ** BigInt(...)` into `Math.pow(10n, ...)` (throwing `TypeError: Cannot convert a BigInt value to a number` on every quote), while `100dvh`, `inset: 0`, and `max(..., env(...))` collapsed the stage and moved `.controls` to the top of the viewport.
- **Evidence:** `npm run verify` (`98/98` unit tests, `oxlint`, `tsc`, `vite build`), `npm run test:e2e` (`36/36` Playwright tests), and live Android emulator verification via `10.0.2.2:4173` + `adb reverse tcp:8080 tcp:8080`.
- **Revisit:** If minimum supported Android Chrome / WebView baseline is raised above Chrome 93+.
