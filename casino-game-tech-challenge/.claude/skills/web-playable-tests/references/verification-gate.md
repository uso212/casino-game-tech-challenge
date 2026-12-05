# Verification Gate (Web Playable)

## Applies When

- Any edit to `src/`, `public/`, `index.html`, `vite.config.ts`, or `package.json`.
- Skip only for pure Q&A, plans, or docs-only edits.

## Tiers

1. **Logic / Protocol / Contracts (`src/contracts/`, `src/core/`):**
   - `npm run lint` / `tsc --noEmit` (or `npm run build`) exits `0`.
   - Targeted `npx vitest run <affected-specs>` passes with zero skipped assertions.
2. **UI / Presentation / Audio / Playable Flow (`src/features/`, `src/app/`, `public/`):**
   - `npm run build` succeeds (`dist/` produced cleanly).
   - Targeted `npx playwright test` passes against `vite preview` with `0` `pageerror` and `0` `console.error` events.
   - Capture and inspect portrait (`390×844`) and landscape/desktop screenshots for layout, legibility, and visual polish.

## Reporting

State the exact commands run, scope/filters used, pass/fail counts, any remaining unverified gaps (e.g., if Playwright is not yet installed), and screenshot observations.
