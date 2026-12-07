# Performance

Cold-load and runtime performance measurements for the Coinflip client.

## Measurement Environment & Throttle Settings

- **Browser:** Microsoft Edge `158.0.4370.61` (Playwright)
- **Viewport:** `390x844` (mobile)
- **Network Throttle:** `1.6 Mbps` down / `0.75 Mbps` up, `150 ms` RTT
- **CPU Throttle:** `4x` slowdown
- **Runs:** 5 cold-cache runs per measurement (`scripts/cold-load.mjs`)

## Baseline vs. M4 (Deferred `@pixi/sound`)

| Metric | Baseline (`3cf8a6a`) | M4 Before (`b6f8213`) | M4 After (`b6f8213`) |
| --- | --- | --- | --- |
| Median Time to First Visible Canvas | `1663 ms` | `2610 ms` | `2359 ms` |
| Median Time to Playable | — | `2648 ms` | `2382 ms` |
| Median WS First Quote | — | `1474 ms` | `1399 ms` |
| Critical Transfer | `111.01 KiB gz` | `167.20 KiB gz` | `159.55 KiB gz` |
| Total Transfer (Initial Load) | — | `167.20 KiB gz` | `159.55 KiB gz` |

- **Source fixtures:** [tests/fixtures/baseline.json](tests/fixtures/baseline.json), [tests/fixtures/perf-m4.json](tests/fixtures/perf-m4.json).
- **Key optimization:** Deferring `@pixi/sound` loading until first user gesture reduced initial critical transfer from `167.20 KiB gz` to `159.55 KiB gz` and improved median time-to-playable from `2648 ms` to `2382 ms` (`-266 ms`).

## Post-Game-Feel & Polish

Throttled Edge mobile cold-load measurement on `main` (`5e3863b`): median TTFVC `2330 ms`, median Time to Playable `2391 ms` (within the `3000 ms` budget), Critical Transfer `162.11 KiB gz`, and Total Initial Transfer `162.11 KiB gz`.

## Low-End Android Emulator Verification & Compatibility

Verified live gameplay against the local mock server on a constrained Android emulator (`Draftea_Low_End_Device_Test`):

- **OS / API Level:** Android 10 (API 29) / Android 11 (API 30)
- **RAM / VM Heap:** 1.5–2 GB RAM, 128–256 MB VM Heap
- **CPU:** 2 cores (`x86_64` emulator image)
- **Display:** 5.0" `480×854` (FWVGA) / `540×960` (qHD) at `240 dpi` (`hdpi`)
- **Storage & Graphics:** 8 GB internal storage, Hardware `GLES 2.0`
- **Browser:** Legacy Chrome / WebView (`~Chrome 69–83`)

### Changes Applied for Low-End Android

1. **Legacy & Modern Polyfill Targets ([vite.config.ts](file:///C:/Users/jonat/Documents/casino-game-tech-challenge/vite.config.ts)):** Configured `@vitejs/plugin-legacy` with `targets` and `modernTargets` set to `["defaults", "not IE 11", "Android >= 8", "Chrome >= 69"]` and `modernPolyfills: true`, plus removed top-level `await` in [src/main.ts](file:///C:/Users/jonat/Documents/casino-game-tech-challenge/src/main.ts).
2. **Legacy Bundle & Runtime Fixes:** Replaced `10n ** BigInt(...)` with a `pow10()` helper in [src/domain/validators.ts](file:///C:/Users/jonat/Documents/casino-game-tech-challenge/src/domain/validators.ts) (preventing Babel's `Math.pow(10n, ...)` transform from throwing `TypeError: Cannot convert a BigInt value to a number`), and replaced `Object.hasOwn` in [src/engine/audio/PixiSoundAdapter.ts](file:///C:/Users/jonat/Documents/casino-game-tech-challenge/src/engine/audio/PixiSoundAdapter.ts).
3. **GLES 2.0 Canvas Fallback ([src/engine/pixi/PixiStage.ts](file:///C:/Users/jonat/Documents/casino-game-tech-challenge/src/engine/pixi/PixiStage.ts)):** Added a `preference: "canvas"` fallback if WebGL `app.init()` fails.
4. **Chrome 69–83 CSS Fallbacks ([src/styles/coinflip.css](file:///C:/Users/jonat/Documents/casino-game-tech-challenge/src/styles/coinflip.css)):** Added `100%` / `100vh` before `100dvh`, `top/right/bottom/left` instead of `inset: 0`, `max-width` instead of `min()`, `@supports (inset: 0)` gating for `max(..., env(safe-area-inset-*))`, and `@supports not (inset: 0)` flex-gap margin fallbacks.

### Dual-Bundle Build Output (`vite build`)

- **Modern bundle:** `index-*.js` `350.91 kB` (`106.66 kB` gz) + `polyfills-*.js` `145.11 kB` (`52.11 kB` gz)
- **Legacy bundle (Chrome 69–83):** `index-legacy-*.js` `416.69 kB` (`121.38 kB` gz) + `polyfills-legacy-*.js` `155.10 kB` (`55.70 kB` gz)

## Verification Scope

- **Emulation (Automated):** Verified in Edge mobile emulation (`390x844`, `1.6/0.75 Mbps`, `150 ms` RTT, `4x` CPU) and 36 Playwright E2E tests.
- **Android Emulator (Manual):** Verified live WebSocket session, quote fetching, Canvas rendering, and round settlement on `Draftea_Low_End_Device_Test` (`API 29–30`, `Chrome 69–83`, `GLES 2.0`).
- **Real-phone verification:** Not executed on physical Android hardware in this challenge (see [KNOWN_GAPS.md](KNOWN_GAPS.md)).
