# Coinflip — Casino Game Tech Challenge

Mobile-first PixiJS v8 + TypeScript Coinflip client built for low-end Android devices and deterministic server-authoritative WebSocket gameplay.

## Quick Start (≤ 5 Commands)

1. Start the local mock WebSocket server (in a separate terminal, from `C:\Users\jonat\Documents\challenge-coinflip` or `$env:COINFLIP_MOCK_DIR`):
   ```powershell
   cd $env:COINFLIP_MOCK_DIR; npm start
   ```
2. Install dependencies:
   ```powershell
   npm ci
   ```
3. Run the Vite dev server:
   ```powershell
   npm run dev
   ```
   Or build and preview the production bundle:
   ```powershell
   npm run build; npm run preview
   ```

## URL Query Configuration

- `?ws=ws://localhost:8080/ws` — Override the WebSocket endpoint.
- `?userId=player-1` — Override the session user ID for multi-tab / takeover testing.

## Verification & Performance Commands

- `npm run verify` — Runs Oxlint (`lint`), TypeScript (`typecheck`), Vitest unit/protocol suite (`vitest run`), and production `vite build`.
- `npm run test:e2e` — Builds the app and runs the Playwright Edge E2E suite (`tests/e2e/`).
- `npm run perf:cold` — Runs 5 cold-load measurements against the built bundle under throttled mobile emulation (`scripts/cold-load.mjs`).

## Credits & Verification Note

- Built with PixiJS v8, GSAP, `@pixi/sound` (deferred load), Vite, Vitest, and Playwright.
- All automated checks (`npm run verify`, `npm run test:e2e`, `npm run perf:cold`) were verified on Windows 11 with Microsoft Edge mobile emulation (`390x844`, `1.6 Mbps / 0.75 Mbps`, `150 ms` RTT, `4x` CPU). Physical Android device testing is documented in [KNOWN_GAPS.md](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/KNOWN_GAPS.md).
