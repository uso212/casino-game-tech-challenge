# Coinflip — Casino Game Tech Challenge

Mobile-first PixiJS v8 + TypeScript Coinflip client built for low-end Android devices and deterministic server-authoritative WebSocket gameplay.

## Quick Start (4 Commands)

1. Start the mock WebSocket server (in a separate terminal, inside your `challenge-coinflip` server directory; requires Node `>=24 <27` and `pnpm`):
   ```sh
   pnpm install
   pnpm start
   ```
2. Install dependencies and start the game (in this repository root):
   ```sh
   npm ci
   npm run dev
   ```

> For production / low-end Android testing, run `npm run build` then `npm run preview` (serves `dist/` on port `4173`).

## Optional URL Query Parameters

Defaults work out of the box with `pnpm start` (`ws://localhost:8080/games/coinflip` and `userId=player-1`). Override only when needed:

- `?ws=<url>` — Point to a different WebSocket host/port (for example, a remote server or LAN IP when testing on a physical phone without `adb reverse`).
- `?userId=<id>` — Use a separate session identity when opening multiple tabs/devices against the same server.

## Running on an Android Emulator

1. Forward the mock server WebSocket port (`8080`) to the emulator:
   ```sh
   adb reverse tcp:8080 tcp:8080
   ```
   *(On Windows PowerShell if `adb` is not on `PATH`: `& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" reverse tcp:8080 tcp:8080`)*
2. Open `http://10.0.2.2:4173` in the emulator browser (with `npm run preview`; or `http://10.0.2.2:8081` if Vite dev bumped off `8080`).
3. If a desktop browser tab is also open against the same mock server, append `?userId=emulator` so the two tabs do not replace each other's session.

## Verification & Performance Commands

- `npm run verify` — Runs Oxlint (`lint`), TypeScript (`typecheck`), Vitest unit/protocol suite (`vitest run`), and production `vite build`.
- `npm run test:e2e` — Builds the app and runs the Playwright Edge E2E suite (`tests/e2e/`).
- `npm run perf:cold` — Runs 5 cold-load measurements against the built bundle under throttled mobile emulation (`scripts/cold-load.mjs`).

## Credits & Verification Note

- Built with PixiJS v8, GSAP, `@pixi/sound` (deferred load), Vite (`@vitejs/plugin-legacy`), Vitest, and Playwright.
- Automated checks (`npm run verify`, `npm run test:e2e`, `npm run perf:cold`) were verified on Windows 11 with Microsoft Edge mobile emulation (`390x844`, `1.6 Mbps / 0.75 Mbps`, `150 ms` RTT, `4x` CPU), and low-end compatibility was verified on a `Draftea_Low_End_Device_Test` Android emulator (`API 29–30`, `1.5–2 GB` RAM, `GLES 2.0`, `Chrome 69–83`). Physical Android device testing is documented in [KNOWN_GAPS.md](KNOWN_GAPS.md).

## Reviewer Guide: Docs, Screenshots & Demo Video

- **Demo Video:** [Coinflip Gameplay Short (YouTube)](https://youtube.com/shorts/H3dtEnG6t0A)
- **Screenshots:**
  - Release captures ([`Docs/Reports/screenshots/`](Docs/Reports/screenshots/)): [portrait-idle.png](Docs/Reports/screenshots/portrait-idle.png), [portrait-settled.png](Docs/Reports/screenshots/portrait-settled.png), [landscape.png](Docs/Reports/screenshots/landscape.png), [desktop.png](Docs/Reports/screenshots/desktop.png)
  - Polish & loading captures ([`plan/screenshots/`](plan/screenshots/)): [landscape-loading.png](plan/screenshots/landscape-loading.png)
- **Core Documentation:**
  - [ARCHITECTURE.md](ARCHITECTURE.md) — 5-layer module DAG, state/protocol boundaries, and design patterns
  - [DECISIONS.md](DECISIONS.md) — Stack, server boundary, and security decisions
  - [PERFORMANCE.md](PERFORMANCE.md) — Bundle budgets, cold-load benchmarks, and mobile profiling
  - [KNOWN_GAPS.md](KNOWN_GAPS.md) — Omissions, emulator vs. physical device matrix, and mock limitations
- **AI Workflow & Tooling:**
  - [ADDITIONAL_DECISIONS.md](ADDITIONAL_DECISIONS.md) — Skills adaptation, `graphify-out/graph.html`, Jev orchestration, token optimization, and workflow gaps
- **Planning, AI & Milestone Logs:**
  - [plan/GAME_FEEL_AND_POLISH_PLAN.md](plan/GAME_FEEL_AND_POLISH_PLAN.md) — Mobile-first HUD, game-feel, and tab-switch bug-fix plan
  - [plan/SOLUTION.md](plan/SOLUTION.md) & [plan/ORCHESTRATION.md](plan/ORCHESTRATION.md) — Architecture synthesis and multi-agent run log
  - [AI_DECISIONS.md](AI_DECISIONS.md) & [AI_LOG.md](AI_LOG.md) — Milestone decisions and AI interaction log (`kept` / `changed` / `rejected`)
  - [Docs/Reports/Coinflip_Final_Report.md](Docs/Reports/Coinflip_Final_Report.md), [Docs/Reports/Game_Feel_And_Polish_Final_Report.md](Docs/Reports/Game_Feel_And_Polish_Final_Report.md), [Docs/Reports/Audio_Chips_Perf_Final_Report.md](Docs/Reports/Audio_Chips_Perf_Final_Report.md) — Final verification reports
