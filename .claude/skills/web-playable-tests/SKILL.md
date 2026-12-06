---
name: web-playable-tests
description: >-
  Use when writing, running, or reviewing Vitest unit/protocol tests or
  Playwright end-to-end playable-build tests in a Vite + PixiJS + TypeScript
  web game.
---

# Web Playable Tests (Vitest + Playwright)

Drives fast focalized unit checks and full playable-build browser verification.

## Core Rules

1. **Test integrity:** Tests are the specification of intended behavior. When a test fails, fix the application code — never weaken assertions or skip tests to turn them green.
2. **Focalize during iteration:** Run targeted Vitest specs (`npx vitest run <file-or-pattern>`) while developing logic, state machines, and protocol handlers.
3. **Verify the built playable:** For UI, rendering, audio unlock, network resilience, or layout changes, run Playwright against the production preview (`npm run build && npx playwright test`) — never rely solely on `vite` dev server if bundle/asset loading matters.
4. **Zero-error console gate:** Fail the run on any uncaught `pageerror` or `console.error` during Playwright execution.
5. **Visual inspection:** Capture screenshots for portrait (`390×844` mobile) and landscape/desktop viewports and inspect them for clipping, overlap, or missing assets before declaring UI work done.
6. **Determinism first:** Use `vi.useFakeTimers()`, deterministic seeded RNG/doubles, and scripted WebSocket mocks in unit tests; in Playwright, use deterministic mock servers/routes, fixed viewports, and settled-state/Turbo assertions. Never use wall-clock sleeps (`setTimeout` / `page.waitForTimeout`).
7. **Token-efficient CLI automation:** Prefer single-command npm/CLI scripts with concise reporters (`--reporter=dot` for Vitest, `--reporter=line` for Playwright) so verification returns a compact pass/fail summary instead of verbose logs.

## Commands

```bash
# 1. Lint, typecheck, and production build
npm run build

# 2. Focalized unit/protocol tests (Vitest, concise output)
npx vitest run --reporter=dot src/core/protocol.test.ts

# 3. Playable build E2E tests (Playwright against vite preview, concise output)
npx playwright test --reporter=line --grep "<pattern>"
```

## Playwright Playable Checklist

- **Mobile & Desktop viewports:** Test `390×844` (`hasTouch: true`) portrait and desktop/landscape orientations.
- **WebSocket / Network resilience:** Mock or proxy transport failures (slow replies, server errors, mid-action disconnects, page reloads) and assert clean recovery without inventing results.
- **Audio & Input:** Verify first-tap gesture unlock and responsive touch/click targets (`>= 44×44` px).
- **Throttled load budget:** Optionally emulate mobile network throttling via Playwright CDP (`1.6 Mbps` down, `750 kbps` up, `150 ms` RTT) to measure time-to-interactive and `dist/` bundle size.

## Verification Gate

After code, asset, or UI edits, follow [references/verification-gate.md](references/verification-gate.md).
