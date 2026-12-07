# Coin Flip — Game-Feel, Mobile Layout & Bug-Fix Plan

Handoff plan for implementing mobile-first full-screen presentation, performant PixiJS/CSS/audio feedback, payout count-up + balance squeeze, Turbo visibility, the tab-switch expired-quote fix, and `KNOWN_GAPS.md` updates.

> **Performance Guardrail:** Current throttled mobile cold-load median is `2382 ms` (`159.55 KiB gz` critical transfer) against a `3000 ms` budget. All new visuals and audio **must** use procedural PixiJS `Graphics`, pooled objects, CSS/SVG, and procedural WebAudio (or lazy-loaded post-ready assets) so initial critical-path transfer stays `~160 KiB gz` and time-to-playable stays `< 3000 ms`.

---

## 1. Full-Screen Mobile-First Layout & HUD (`index.html`, `src/styles/coinflip.css`)

- **Full-viewport stage (`100dvh` × `100vw`):**
  - Make `.stage` / `#pixi-container` fill the entire viewport (`position: fixed; inset: 0;`) as the primary canvas in **both** portrait (`390×844`) and landscape (`844×390`) and desktop, with `overflow: hidden` and `env(safe-area-inset-*)` padding on the HUD overlay.
  - Center the Pixi coin in the visual middle of the screen (accounting for the bottom control dock so the coin is never occluded by buttons in landscape or portrait).
- **Top HUD bar (floating over the stage):**
  - Compact translucent top bar with **Balance** pill (`#balance`) and **Speaker Mute Toggle** (`#mute`).
  - Replace `"Sound On"` / `"Sound Off"` text on `#mute` with an inline **SVG speaker icon** (zero external image bytes) that animates color and sound-wave arcs between unmuted (accent gold/green + animated waves) and muted (dimmed slate + slash).
- **Bottom-center action dock (fixed distance from bottom in both portrait & landscape):**
  - Anchor the primary action dock at `bottom: max(1rem, env(safe-area-inset-bottom))`, horizontally centered (`left: 50%; transform: translateX(-50%)`) so `#flip` is always at the exact same bottom-center position and always interactable in both portrait and landscape.
  - **Heads / Tails split rounded pill** (`#pick-heads` | `#pick-tails`) directly above `#flip`: a single rounded, semi-transparent pill (`backdrop-filter: blur(...)` / translucent surface) split into two halves (`Heads` | `Tails`) with an animated active-half highlight.
  - **Bet & Multiplier strip:** Compact bet input / quick-bet chips (`1`, `5`, `10`), live `#quote` multiplier + projected payout badge, and **Turbo** toggle (`#turbo`) positioned cleanly without crowding `#flip`.
  - Keep all interactive targets `>= 44×44px` (`min-width: 44px; min-height: 44px`).

---

## 2. Performant Game-Feel & ≥ 2 Interactions per Element (`PixiCoinPresenter.ts`, `PixiSoundAdapter.ts`, `HtmlCoinflipControls.ts`)

Use **zero** large PNG/MP3 downloads on the critical path:

- **Full-screen procedural Pixi background (`PixiCoinPresenter.ts` / `PixiStage.ts`):**
  - **Zero-allocation resize (added after user raised portrait/landscape rotation resource-leak concern):** Create the background `Graphics` / `Sprite` and any `FillGradient` (with `textureSpace: "local"`) **once** in `#ensureScene()` (never allocate `new Graphics()` or `new FillGradient()` inside `"resize"`). On `app.renderer` `"resize"`, only update `.width` / `.height` / `.position` (or `scale`) on the existing display object—or keep the base gradient in CSS (`backgroundAlpha: 0` on `PixiStage`) and scale a single pre-created Pixi spotlight/vignette `Sprite`—so repeated portrait ↔ landscape switches allocate **0** GPU textures and leak nothing.
- **Coin flip, landing & win FX (`PixiCoinPresenter.ts`):**
  - Keep pooled particles (`PARTICLE_POOL_SIZE` pre-allocated `Graphics`) and add a crisp landing shockwave/glow ring + burst on `landing_bounce` / `win_celebration`.
  - **Audio (`PixiSoundAdapter.ts` & `CompositionRoot.ts`):** Add a distinct procedural `"land"` cue (short low-mid metallic thud) played when the coin lands, followed by `"win"` (rising chime) on win or `"lose"` (soft low tone) on loss.
- **Heads / Tails split pill feedback:**
  - Visual: CSS/GSAP active-half slide/scale pop on selection.
  - Audio: `"click"` cue on tap.
- **Multiplier tier-up / tier-down feedback:**
  - Detect when `quote.multiplier` changes compared to the previous quoted multiplier for a different bet tier (`HtmlCoinflipControls.ts` or `CompositionRoot.ts`).
  - Visual: GSAP/CSS scale + color-flash badge animation on `#quote` (gold/green pulse on tier-up, amber pulse on tier-down).
  - Audio: Add procedural `"tier_up"` / `"tier_down"` cues in `PixiSoundAdapter.ts`.
- **Visible Turbo animation (`PixiCoinPresenter.ts`):**
  - Instead of resolving `options.turbo` synchronously in `0 ms` with `0` turns, run a **fast, visible** `~140 ms` 1-turn spin + quick landing snap (`extraTurns = 1`, compressed `SPIN_DURATION_S`) so the player clearly sees the coin flip even when landing on the same face. Keep `skip()` snapping immediately when mid-flight.

---

## 3. Win/Loss Payout Count-Up & Balance Squeeze Tween (`HtmlCoinflipControls.ts`)

- **Payout count-up (`#result`):**
  - When a round settles with `payout > 0` (or transitions into result display), animate the displayed payout number from `0` up to `activeRound.payout` over `~400 ms` (using `requestAnimationFrame` / GSAP, or instant when `turbo` is enabled) while keeping the final formatted value exact.
- **Balance squeeze-and-bounce (`#balance`):**
  - When `state.balance` changes from a previous non-null value, trigger a short GSAP/CSS squeeze-and-return tween (`scaleX(1.14) scaleY(0.88)` → `scale(1)` elastic/back ease) on `#balance` / `.balance-pill`. Every displayed balance value remains strictly from the server.

---

## 4. Fix Tab-Switch Expired-Quote Bug (`src/domain/reducer.ts`, `src/app/CompositionRoot.ts`)

- **Root cause:** In `reducer.ts`, `FLIP_REQUESTED` checks `isQuoteExpired(...)` and silently returns `[state, []]` when true, leaving the expired `state.quote` in place (so `#flip` stays enabled and clicking it does nothing, `SELECT_PICK` does nothing, and only `SET_BET` clears `quote: null` to re-fetch).
- **Fix:**
  1. In `src/domain/reducer.ts` (`case "FLIP_REQUESTED"`): if `state.quote !== null` and `isQuoteExpired(...)` is `true`, clear `quote: null` and return `issueQuote({ ...state, quote: null })` instead of `[state, []]`.
  2. In `src/app/CompositionRoot.ts` (`#onVisibilityChange`): when the document becomes visible (`!this.#isDocumentHidden()`), if `state.quote` exists and `Date.parse(state.quote.expiresAt) <= this.#clock.now()`, immediately dispatch `QUOTE_EXPIRED` so stale quotes from throttled background tabs refresh proactively.
  3. Add unit tests in `tests/unit/domain/reducer.test.ts` and `tests/unit/app/composition-root.test.ts` covering expired-quote `FLIP_REQUESTED` and foreground `visibilitychange` refresh.

---

## 5. Document Zero/Insufficient Balance Gap (`KNOWN_GAPS.md`)

- Add a documented entry in `KNOWN_GAPS.md` noting that:
  - When balance reaches `0` (or `bet > balance`), the mock server rejects `place_round` with `INSUFFICIENT_BALANCE` and has no top-up or balance-reset endpoint.
  - Players must switch `?userId=<new-id>` (or restart the mock server) to obtain a fresh `startingBalance`.

---

## 6. Verification & Usability Assessment

1. Run `npm run verify` (`oxlint`, `tsc --noEmit`, `vitest run`, `vite build`).
2. Run `npm run test:e2e` (including new/updated assertions for tab-switch expired-quote recovery, payout count-up, Turbo visible flip, and `390×844` portrait + `844×390` landscape + desktop).
3. Run `npm run perf:cold` to confirm throttled cold-load median remains `< 3000 ms`.
4. **Browser screenshot review:** Launch the built app in a real browser (Edge/Chromium via Playwright), capture fresh screenshots in **portrait (`390×844`)**, **landscape (`844×390`)**, and **desktop** (saving them under `plan/screenshots/`), and inspect them to assess layout balance, bottom-center `Flip` reachability, coin prominence, and visual polish for reviewers.
