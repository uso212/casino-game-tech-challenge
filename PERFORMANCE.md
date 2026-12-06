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

- **Source fixtures:** [tests/fixtures/baseline.json](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/tests/fixtures/baseline.json), [tests/fixtures/perf-m4.json](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/tests/fixtures/perf-m4.json).
- **Key optimization:** Deferring `@pixi/sound` loading until first user gesture reduced initial critical transfer from `167.20 KiB gz` to `159.55 KiB gz` and improved median time-to-playable from `2648 ms` to `2382 ms` (`-266 ms`).

## Verification Scope

- **Emulation:** Verified in Edge mobile emulation (`390x844`, `1.6/0.75 Mbps`, `150 ms` RTT, `4x` CPU).
- **Real-phone verification:** Not executed on physical Android hardware in this challenge (see [KNOWN_GAPS.md](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/KNOWN_GAPS.md)).
