# Decisions Log

> **Note:** These notes reflect my (Jonathan's) own decisions and were passed through a prompt for concise wording.

Architectural, protocol, presentation, and engineering decisions for the casino coin-flip client. For the earlier milestone-by-milestone decision log produced during development, see [AI_DECISIONS.md](AI_DECISIONS.md).

---

## Stack

### Why this engine, language, or framework? What did you give up by not choosing the main alternative? How does your choice behave on a low-end Android phone?

I chose **TypeScript + Vite + PixiJS v8 + HTML/CSS** (with `@pixi/sound` lazy-loaded for audio and no UI framework):

- **PixiJS v8 for the stage, HTML/CSS for HUD and controls:** PixiJS was an explicit requirement of the challenge, and splitting the rendering surface—PixiJS v8 for the coin stage, arc/shadow, and win particles; HTML/CSS for the bet dock, balance, error banners, and accessibility—plays to each layer's strengths. We explicitly pruned `@pixi/ui`, `@pixi/3d`, `@esotericsoftware/spine-pixi-v8`, `pixi-filters`, and `@pixi/devtools` from production (`tests/fixtures/baseline.json`), which cut total JS from `489.94 KiB gz` to `154.31 KiB gz` (a 68.5% reduction).
- **What we gave up vs. the main alternatives:**
  - *CSS 3D / DOM-only coin:* Would have had a smaller initial bundle and zero WebGL context overhead, but would not satisfy the PixiJS requirement and does not scale to particle-heavy or multi-sprite casino games.
  - *React/Svelte + `@pixi/react` or Phaser 3:* A component framework adds bundle weight and reconciliation overhead around a 60 fps ticker; Phaser bundles physics, tilemaps, and loaders we do not need, making it harder to stay under a 3 s throttled cold-load budget.
  - *Canvas-only UI (`@pixi/ui`):* Dropping `@pixi/ui` gave up unified canvas-only theming, in exchange for crisp native text, accessible `44px+` touch targets, `env(safe-area-inset-bottom)` support, and zero extra JS on the critical path.
- **Behavior on a low-end Android phone:**
  - On throttled mobile emulation (`1.6 Mbps` down / `0.75 Mbps` up, `150 ms` RTT, `4x` CPU), procedural Pixi graphics and deferred `@pixi/sound` loading keep critical transfer at `162.05 KiB gz` and median time-to-playable at `2416 ms` (`tests/fixtures/perf-m4.json` / `npm run perf:cold`).
  - Testing on a low-end Android emulator (`API 29–30`, `Chrome 69–83`, `GLES 2.0`, `1.5–2 GB RAM`) exposed real-world pitfalls that shaped the build: `@vitejs/plugin-legacy` (`Android >= 8`, `Chrome >= 69`) is required, `10n ** BigInt(...)` had to be replaced with `pow10()` in [src/domain/validators.ts](src/domain/validators.ts) because Babel transpiled `**` into `Math.pow(10n, ...)` (throwing `TypeError` on every quote), [src/engine/pixi/PixiStage.ts](src/engine/pixi/PixiStage.ts) falls back to `preference: "canvas"` when WebGL/GLES fails and caps DPR at `2`, and [src/styles/coinflip.css](src/styles/coinflip.css) includes `100vh`, explicit `top/right/bottom/left`, and `@supports (inset: 0)` fallbacks for Chrome 69–83.

### What would change in your choice if Draftea asked for twenty games over two years, built by a team of five?

The core stack (TypeScript + Vite + PixiJS v8 + HTML/CSS) would stay, but the repository structure and tooling would evolve around shared ownership:

1. **Workspace packages for the shared core:** Extract `src/contracts/` and `src/engine/` ([PixiStage](src/engine/pixi/PixiStage.ts), [PixiSoundAdapter](src/engine/audio/PixiSoundAdapter.ts), [BrowserWebSocketPort](src/engine/net/BrowserWebSocketPort.ts), [BrowserClockPort](src/engine/net/BrowserClockPort.ts), [SessionStorageAdapter](src/engine/net/SessionStorageAdapter.ts)) into versioned workspace packages so five engineers can build games independently without stepping on shared infrastructure.
2. **A formal `GameModule` / shell boundary:** In a single-game repo, a generic `GameModule` abstraction is premature indirection. Across 20 games, a shared lobby shell would lazy-load each game (`features/<game>/`) on demand so players never download 20 games upfront, while sharing one WebSocket connection/auth/wallet bar.
3. **Shared UI design system & asset pipeline:** Replace per-game CSS with a shared HUD/bet-bar component library (for consistent error, slow-network, and `4009` takeover UX) and introduce compressed sprite-atlas tooling (KTX2/Basis + lazy `Assets.load` bundles) for games that move beyond procedural Pixi graphics.
4. **Contract-first CI:** Keep [tests/unit/contracts-purity.test.ts](tests/unit/contracts-purity.test.ts) and schema validation gates in CI so protocol updates cannot silently break other teams' games.

---

## Server boundary

### Where exactly does "the server decided" end and "the client shows" begin in your code? How did you keep outcome data out of presentation logic?

- **Where "the server decided" ends:** In [src/domain/validators.ts](src/domain/validators.ts) (`parseServerMessage`) and [src/domain/reducer.ts](src/domain/reducer.ts) (`roundReducer`). When `ROUND_RECEIVED` (or `WELCOME_RECEIVED` / `OPEN_ROUND_RECEIVED` carrying an `openRound`) passes generation and `reqId` fencing, the reducer stores the server's `RoundDto` (`id`, `bet`, `pick`, `result`, `multiplier`, `payout`, `state`, `createdAt`) in `RoundState.activeRound` and emits a `START_PRESENTATION` effect.
- **Where "the client shows" begins:** [src/app/CompositionRoot.ts](src/app/CompositionRoot.ts) executes `START_PRESENTATION` by calling `PixiCoinPresenter.presentFlip(round, { turbo, playbackToken })`, while [src/features/coinflip/HtmlCoinflipControls.ts](src/features/coinflip/HtmlCoinflipControls.ts) subscribes to `RoundState` snapshots via `store.subscribe(...)`.
- **Keeping outcome data out of presentation logic:**
  - [PixiCoinPresenter](src/features/coinflip/PixiCoinPresenter.ts) has zero RNG, zero bet/payout math, and zero protocol imports beyond `RoundDto`. It only reads `round.result` to compute the deterministic landing angle (`computeCoinLandingAngle`) and `round.payout > 0` to decide whether to trigger the win glow and pooled particle burst.
  - `HtmlCoinflipControls` never computes balances, multipliers, or win amounts—it projects `state.balance`, `state.quote`, `state.activeRound`, `state.repriceNotice`, and `state.lastError` directly from the reducer.

### How do you handle a socket drop or reload mid-flip? Walk us through reconnection, the state your client reconstructs from welcome, and what it refuses to trust.

- **Socket drop mid-flip:**
  1. [BrowserWebSocketPort](src/engine/net/BrowserWebSocketPort.ts) fires `onClose` -> `CompositionRoot` dispatches `SOCKET_DISCONNECTED`.
  2. `roundReducer` cancels any active flip (`CANCEL_PRESENTATION`), captures `ackRecoveryRoundId` if in `Acknowledging`, increments `connectionGeneration` and `requestGeneration` (fencing out any late callbacks from the dead socket), transitions to `Recovering`, and emits `RESUME` (unless it was a terminal close code `4001`/`4004`/`4009` or `ackRecoveryAttempts > 3`).
  3. `CompositionRoot` immediately sets `#connected = false`, cancels `heartbeat_ping` and `heartbeat_pong`, closes the socket, and—if the document is visible—schedules `reconnect_backoff` via `computeBackoffDelayMs` (full-jitter exponential backoff: `500 ms` base, `15_000 ms` cap). If the tab is hidden, reconnect waits until `visibilitychange` restores visibility.
- **Reload mid-flip:**
  - [SessionStorageAdapter](src/engine/net/SessionStorageAdapter.ts) persists `sessionId` keyed by `[endpoint, gameId, userId]`. On reload, `CompositionRoot` seeds `createInitialRoundState({ sessionId: this.#sessions.read() })` and connects with `intent: "RESUME"`.
- **Reconstructing state from `welcome`:**
  - On `SOCKET_OPENED`, `CompositionRoot` sends `hello` (including `sessionId` if present) and arms `slow_hint` (`2500 ms`) and `mutation_deadline` (`8000 ms`).
  - When `WELCOME_RECEIVED` arrives, it updates `sessionId`, `balance`, and `resumed`, and clears stale `quote`, `pendingReqId`, and `lastError`.
  - If `event.openRound !== null`, the reducer transitions to `Presenting` with a fresh `playbackToken` and emits `START_PRESENTATION` so the player sees the authoritative outcome land and then sends `ack_round`.
  - If `event.openRound === null`, it preserves `Settled` (marking `activeRound.state` as `"acked"`) when `event.resumed && state.activeRound !== null`, or resets to `Idle`, then issues a fresh `get_quote`.
- **What the client refuses to trust:**
  - Malformed JSON or frames failing `parseServerMessage` (including unparseable `quote.expiresAt`).
  - Stale `connectionGeneration`, `requestGeneration`, `betGeneration`, or mismatched `reqId` (for `WELCOME_RECEIVED`, it also requires `!state.sessionReplaced` and `state.pendingReqId.startsWith("hello-")`).
  - `QUOTE_RECEIVED` whose `event.bet !== state.bet`.
  - Local `sessionStorage` or DOM state for balances or round outcomes—those are always overwritten by `welcome` / `open_round` / `acked`.

### The server fails on about 1 in 15 flips and drops the socket now and then. What does the player see in each case, and why is that the right thing to show? How do you tell a lost reply from a slow one?

- **When a flip fails (~1 in 15):**
  - *What the player sees:* On a correlated `place_round` error (`INTERNAL`, `INSUFFICIENT_BALANCE`, `INVALID_BET`), the coin does not spin; the client returns to `Idle`, displays the server's error message, and re-enables the controls so the player can retry immediately. If the quote expired (`QUOTE_EXPIRED`), the client silently clears the stale quote and fetches a fresh one. If `ack_round` fails three times in a row (`MAX_ACK_RECOVERY_ATTEMPTS = 3`), auto-retry stops and the player sees `"Unable to confirm round settlement. Retry to reconnect."` with a **Retry** button (`TAKEOVER_REQUESTED`).
  - *Why this is right:* A failed request never produced a server outcome, so faking a spin would lie to the player, while locking the UI in `Requesting` would trap them. Returning to `Idle` (or bounding ack retries with a manual Retry) keeps the UI honest and recoverable.
- **When the socket drops:**
  - *What the player sees:* Any mid-flight coin animation cancels cleanly and the status updates to `"Connecting…"`. Once the socket reconnects and `welcome` arrives, any unsettled `openRound` automatically plays out and acknowledges so the player sees their real outcome and updated balance. If another tab took over (`4009` / `session_replaced`), auto-reconnect stops and the player sees `"Session opened in another tab."` with a **Use this tab** button.
  - *Why this is right:* Players never lose sight of a bet that already settled on the server, and two tabs never fight in an infinite reconnect loop.
- **Telling a lost reply from a slow one:**
  - **Slow (`2500 ms`):** `slow_hint` (`SLOW_HINT_MS`) sets `isSlow: true`, changing the status to `"Waiting for the server…"` while keeping the request alive.
  - **Lost (`8000 ms`):** `mutation_deadline` / `quote_deadline` (`MUTATION_DEADLINE_MS`) fires `REQUEST_TIMEOUT` / `QUOTE_TIMEOUT`, bumps `requestGeneration` (ignoring any tardy reply), and escalates to `Recovering` (`RESUME` + `get_open_round`) to reconcile with the server.
  - **Idle drops:** Between flips, a `10_000 ms` heartbeat ping (`HEARTBEAT_PING_MS`) with a `5000 ms` pong deadline (`HEARTBEAT_PONG_MS`)—using any inbound frame as proof of liveness plus a `2000 ms` grace window (`FOREGROUND_GRACE_MS`) on tab resume—catches silent disconnects early.

---

## Trust and security

### The contract identifies the player with a userId in the URL. What would have to change before this client handles real money, and which of those changes belong to the client?

- **Client-owned changes:**
  1. **Authenticated session instead of `?userId=`:** Remove `?userId=` from [BrowserWebSocketPort](src/engine/net/BrowserWebSocketPort.ts). Obtain a short-lived signed token (JWT/OAuth) or HTTP-only session cookie from the platform's authenticated lobby/login flow; never put user or session secrets in query strings where they leak into browser history, referrers, and access logs.
  2. **Strict `wss://` transport:** Disable `ws://` fallbacks and remove the `?ws=` query-parameter override in production builds to prevent WebSocket hijacking/phishing redirects.
  3. **Hardened storage & delivery:** Avoid persisting sensitive tokens in `sessionStorage` if XSS risk requires memory-only tokens backed by HTTP-only refresh cookies, and deploy with a strict Content Security Policy (CSP) and Subresource Integrity (SRI).
- **Server/platform-owned changes (required, outside client):**
  - Cryptographic token verification on WebSocket upgrade, CSPRNG for coin outcomes, atomic ledger debit/credit with `reqId` idempotency, rate limiting, and regulatory audit logging.

### What would someone with DevTools try first in your client, and what stops them?

- **What they would try:**
  1. Editing the DOM balance/payout or `sessionStorage` (`session:...`) to fake funds or a win.
  2. Calling `place_round` with a negative/huge `bet`, invalid `pick`, or a spoofed `round`/`welcome` payload.
  3. Spamming Flip to double-bet, or toggling Turbo / calling `skip()` mid-flight to force a different face.
  4. Mutating `quote.multiplier` or `expiresAt` in memory.
- **What stops them:**
  - **Server authority:** `balance`, `quote.multiplier`, `round.result`, and `round.payout` are only accepted from validated server frames (`parseServerMessage`); the client never computes or submits outcomes.
  - **Encapsulation & validation:** Runtime state lives inside private `#` class fields (`#store`, `#socket`, `#active`, `#currentAngle`), not `window` globals. `isValidBet` and `phase === "Requesting"` + `pendingReqId` + `requestGeneration` block invalid inputs and UI double-submits, while the server enforces `ROUND_OPEN`, `INSUFFICIENT_BALANCE`, `QUOTE_EXPIRED`, and `INVALID_BET`.
  - **Honest boundary:** In any browser, a user with DevTools can still monkey-patch `WebSocket.prototype.send` to emit well-formed protocol messages; what stops them from profiting is that the server validates every bet, quote, and balance atomically.

---

## Presentation and feel

### How did you decide the timing of the flip, the landing, anticipation and win celebrations? What did you try and reject?

- **Chosen timings in [PixiCoinPresenter](src/features/coinflip/PixiCoinPresenter.ts):**
  - `anticipation`: `0.10 s` (`100 ms`) — brief squash wind-up before launch.
  - `spin`: `0.65 s` (`650 ms`) with `DEFAULT_EXTRA_TURNS = 4` — long enough to read the parabolic arc, shrinking floor shadow, and 4 full rotations, while keeping a full round around ~1.28 s so repeated play feels brisk.
  - `landing_bounce`: `0.18 s` (`180 ms`) — crisp settle bounce paired with the synthesized `"land"` WebAudio cue.
  - `win_celebration`: `0.35 s` (`350 ms`) — glow ring + 24 pooled particles on wins; skipped immediately to `idle` on losses.
- **What we tried and rejected:**
  - *Relative `+π` landing math:* Rejected because it breaks if a flip starts from a fractional or interrupted angle. Replaced with `computeCoinLandingAngle`, which always advances strictly forward to `0` (`heads`) or `π` (`tails`) modulo `2π`.
  - *Fixed `ARC_HEIGHT = 96` px:* Rejected because on `390×844` mobile portrait (`220px` canvas / dock-aware stage), a `96px` arc clipped the coin above `y = 0`. Replaced with dynamic clamping (`centerY - scaledRadius - ARC_TOP_MARGIN`).
  - *`0 ms` instant Turbo snap:* Rejected because landing on the same face (e.g., heads → heads) looked like the button failed to fire. Replaced with a visible `140 ms` 1-turn spin (`TURBO_SPIN_DURATION_S = 0.14`, `TURBO_BOUNCE_DURATION_S = 0.055`, `TURBO_CELEBRATION_DURATION_S = 0.11`).
  - *Tap-to-start audio overlay:* Rejected in favor of first-gesture unlock plus synchronous `#fallbackContext` synthesis so the very first flip still plays its `"flip"` cue while `@pixi/sound` lazy-loads.

### How does Turbo or skip work without ever changing what is shown as the result?

- `round.result` is locked into `RoundState.activeRound` before `START_PRESENTATION` runs.
- `computeCoinLandingAngle(startAngle, round.result, extraTurns)` computes the exact terminal angle modulo `2π` (`0` for `"heads"`, `π` for `"tails"`), whether `extraTurns` is `4` (normal) or `1` (Turbo).
- When `SKIP_PRESENTATION` (or `SET_TURBO(true)` mid-flip) is dispatched, `roundReducer` emits `SKIP_PLAYBACK` fenced by `(roundId, activePlaybackToken)`.
- `PixiCoinPresenter.skip(roundId, playbackToken)` checks that the active flip matches both `roundId` and `playbackToken`, snaps `this.#currentAngle = active.landingAngle`, resets scale/position/particles, and resolves the presentation once—never touching `round.result`.

---

## Architecture

### Which parts of your code are game-specific and which are reusable? What would a second game need to change?

- **Reusable (`src/contracts/ports.ts`, `src/engine/`):**
  - `SocketPort` / `BrowserWebSocketPort`, `ClockPort` / `BrowserClockPort`, `SessionStorageAdapter`, `AudioPort` / `PixiSoundAdapter`, `PixiStage` (WebGL + Canvas fallback, resize observer, zero-allocation background), and `Store<T>`.
- **Game-specific (`src/contracts/protocol.ts`, `src/contracts/round.ts`, `src/domain/`, `src/features/coinflip/`, `src/styles/coinflip.css`):**
  - `CoinPick`, `RoundDto` (`pick`, `result`), `roundReducer`, `validators.ts`, `PixiCoinPresenter`, `HtmlCoinflipControls`, `HtmlLoadingBar`, and coinflip styles.
- **What a second game (e.g., `features/dice/`) would need to change:**
  - Implement its own `features/dice/` presenter and controls, plus dice-specific protocol types, validators, and reducer transitions (or extract the shared `hello`/`reconnect`/`heartbeat` loop from `CompositionRoot` into a reusable session controller).
  - `src/engine/` (`PixiStage`, `PixiSoundAdapter`, `BrowserWebSocketPort`, `BrowserClockPort`, `SessionStorageAdapter`) would require zero changes.

### What is your asset loading strategy, and how did you decide what loads before first interaction?

- **Before first interaction:** Only the Vite entry, pruned PixiJS core, domain/app/coinflip code, and CSS load (`162.05 KiB gz` total cold-load transfer, `2416 ms` median playable on throttled mobile). All stage visuals are procedural PixiJS `Graphics`/`FillGradient`/`Text` and inline SVG/CSS, so zero external PNGs, sprite atlases, or MP3s block first paint.
- **Deferred until first gesture:** `@pixi/sound` is dynamically imported (`preload: false` in [CompositionRoot](src/app/CompositionRoot.ts)) on the first user gesture (`unlock()`), trimming ~`7.65 KiB gz` and ~`266 ms` from cold playable time (`2648 ms -> 2382 ms` in `tests/fixtures/perf-m4.json`), while `#fallbackContext` synthesizes and plays the first `"flip"` cue synchronously so nothing is dropped during the chunk fetch.

---

## Working method

### Give two examples where an AI tool proposed something you rejected. What was wrong with it, and how did you know?

1. **CSS-only 3D coin fallback (`AI-01` in [AI_LOG.md](AI_LOG.md)):** An AI planning synthesis proposed keeping a CSS 3D coin fallback in `plan/SOLUTION.md` in case PixiJS cold-start exceeded the 3 s budget. That violated the explicit PixiJS requirement of the challenge and would have hidden bundle bloat instead of fixing it. We proved PixiJS met the budget directly by pruning unused Pixi packages (`489.94 -> 154.31 KiB gz`) and measuring 5 throttled cold-load runs in Edge (`tests/fixtures/baseline.json`).
2. **Clearing `pendingQuoteReqId` on `SET_BET` / `FLIP_REQUESTED` and keeping old `quote` active on `ACKED_RECEIVED` (`AI-11` in [AI_LOG.md](AI_LOG.md)):** An implementation draft cleared `pendingQuoteReqId` whenever the user edited the bet or clicked Flip, and left the pre-flip `quote` populated after `ack_round`. That allowed concurrent `get_quote` requests to race in flight and allowed a second `FLIP_REQUESTED` to fire with a stale post-ack quote. We caught it in independent contract/reducer review (`R1d`), kept `pendingQuoteReqId` single-flight with `quoteRefreshQueued` draining, cleared `quote` on `ACKED_RECEIVED`, and locked it down with unit tests in [tests/unit/domain/reducer.test.ts](tests/unit/domain/reducer.test.ts).

### What did you test, what didn't you, and why?

- **What we tested:**
  - **Unit tests (98 Vitest tests in `tests/unit/`):** Contract purity (`contracts-purity.test.ts`), end-to-end contract walkthrough (`contracts-walkthrough.test.ts`), schema/BigInt payout/expiry validators (`validators.test.ts`), pure reducer state machine & fencing (`reducer.test.ts`), `CompositionRoot` fake-timer heartbeats/`visibilitychange`/terminal close codes (`composition-root.test.ts`), audio unlock/mute fallback (`audio.test.ts`), WebSocket/session storage (`net.test.ts`), controls (`html-coinflip-controls.test.ts`), and Pixi presenter angle/state machine (`pixi-coin-presenter.test.ts`).
  - **E2E tests (36 Playwright tests in `tests/e2e/`):** Happy-path gameplay (`smoke.spec.ts`, `coinflip.spec.ts`), 1-in-15 server errors, socket drops, and expired-quote tab-switch recovery (`faults.spec.ts`), portrait/landscape/desktop layouts (`responsive.spec.ts`), and audio/Turbo/resize polish (`polish.spec.ts`).
  - **Performance & device:** Automated CDP-throttled cold-load benchmark (`npm run perf:cold`) and live manual gameplay on a low-end Android emulator (`API 29–30`, `Chrome 69–83`, `GLES 2.0`, `1.5–2 GB RAM`).
- **What we didn't test (and why):**
  - **Physical low-end Android hardware over real 3G/4G networks** ([KNOWN_GAPS.md](KNOWN_GAPS.md)): We had an Android emulator and Edge CDP throttling, not a physical device lab, so thermal throttling and OEM WebView memory pressure are unmeasured.
  - **Real-money OAuth/JWT auth & production ledger:** Out of scope for the local `?userId=` mock server.
  - **Organic server-pushed `quote_changed` in live mock runs:** Covered in unit tests (`reducer.test.ts`, `validators.test.ts`), but not reliably triggered by the mock server during live probes.

### What is the one thing in this repo you are least sure about, and how would you find out whether you were right?

- **Least sure about:** Real-world WebGL/Canvas context loss and WebSocket recovery on **physical low-memory Android WebViews** when the OS backgrounds the browser tab for 30–120 seconds mid-flip or under memory pressure (where the WebView may evict the GPU context or drop the TCP socket silently without an immediate `close` frame).
- **How to find out:** Run an automated stress harness on a physical 2 GB RAM Android device (via local ADB + `chrome://inspect` or a device cloud) that repeatedly backgrounds the tab mid-spin and during idle for 30–120 s, logs `webglcontextlost`/`webglcontextrestored` events, and asserts that both [PixiStage](src/engine/pixi/PixiStage.ts) rendering and [CompositionRoot](src/app/CompositionRoot.ts)'s `visibilitychange` + heartbeat recovery settle without a stuck canvas or wedged `Requesting`/`Acknowledging` state.
