# Known Gaps

Documented cuts, omissions, and verification boundaries for the current implementation.

1. **Real-Money Authentication & Session Tokens**
   - **What is omitted:** Production OAuth/JWT authentication, server-issued signed session tokens, and KYC/wallet integration. The client uses `?userId=` query/session-storage identity against the local mock server.
   - **Impact:** Cannot be deployed directly to real-money production without adding an auth token exchange before the WebSocket handshake.
   - **Where it stopped:** Handshake and `RESUME` / `TAKEOVER` protocol flows are implemented and tested against the mock server (`src/engine/net/BrowserWebSocketPort.ts`).

2. **Physical Low-End Android Device Matrix**
   - **What is omitted:** Live testing on physical low-end Android hardware (e.g. 2 GB RAM, Moto G / Redmi class) over real 3G/4G networks.
   - **Impact:** Thermal throttling, OEM WebView quirks, and real cellular packet loss are not directly measured.
   - **Where it stopped:** Automated cold-load benchmarks (`npm run perf:cold`), 36 Playwright E2E tests in Edge mobile emulation (`390x844`, `4x` CPU, `1.6/0.75 Mbps`, `150 ms` RTT), and manual live gameplay on a low-end Android emulator (`Draftea_Low_End_Device_Test`: API 29–30, 1.5–2 GB RAM, GLES 2.0, Chrome 69–83) all pass.

3. **Biggest Remaining Uncertainty**
   - **What it is:** Real-world WebSocket jitter and WebGL context recovery on low-memory Android WebViews under background/foreground tab switching.

4. **Mock Balance Reset**
   - **What is omitted:** When balance reaches `0` or `bet > balance`, the mock server rejects `place_round` with `INSUFFICIENT_BALANCE`; it has no top-up or balance-reset endpoint.
   - **Workaround:** Switch to `?userId=<new-id>` or restart the mock server to receive a fresh `startingBalance`.
