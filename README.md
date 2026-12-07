# Coinflip — Casino Game Tech Challenge

Mobile-first PixiJS v8 + TypeScript Coinflip client built for low-end Android devices and deterministic server-authoritative WebSocket gameplay.

## Quick Start (≤ 5 Commands)

1. Start the local mock WebSocket server (in a separate terminal, from `C:\Users\jonat\Documents\challenge-coinflip` or `$env:COINFLIP_MOCK_DIR`; requires Node `>=24 <27` and `pnpm`):
   ```powershell
   cd $env:COINFLIP_MOCK_DIR; pnpm install; pnpm start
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

- `?ws=ws://localhost:8080/games/coinflip` — Override the WebSocket endpoint.
- `?userId=player-1` — Override the session user ID for multi-tab / takeover testing.

## Running on an Android Emulator

1. Forward the mock server WebSocket port (`8080`) to the emulator via `adb reverse`:
   ```powershell
   & "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" reverse tcp:8080 tcp:8080
   ```
2. Open `http://10.0.2.2:4173` in the emulator browser (for `npm run preview`; or `http://10.0.2.2:8081` if Vite dev bumped off `8080`).
3. If a desktop browser tab is also open against the same mock server, append `?userId=emulator` so the two tabs do not replace each other's session.

## Verification & Performance Commands

- `npm run verify` — Runs Oxlint (`lint`), TypeScript (`typecheck`), Vitest unit/protocol suite (`vitest run`), and production `vite build`.
- `npm run test:e2e` — Builds the app and runs the Playwright Edge E2E suite (`tests/e2e/`).
- `npm run perf:cold` — Runs 5 cold-load measurements against the built bundle under throttled mobile emulation (`scripts/cold-load.mjs`).

## Credits & Verification Note

- Built with PixiJS v8, GSAP, `@pixi/sound` (deferred load), Vite (`@vitejs/plugin-legacy`), Vitest, and Playwright.
- Automated checks (`npm run verify`, `npm run test:e2e`, `npm run perf:cold`) were verified on Windows 11 with Microsoft Edge mobile emulation (`390x844`, `1.6 Mbps / 0.75 Mbps`, `150 ms` RTT, `4x` CPU), and low-end compatibility was verified on a `Draftea_Low_End_Device_Test` Android emulator (`API 29–30`, `1.5–2 GB` RAM, `GLES 2.0`, `Chrome 69–83`). Physical Android device testing is documented in [KNOWN_GAPS.md](KNOWN_GAPS.md).
