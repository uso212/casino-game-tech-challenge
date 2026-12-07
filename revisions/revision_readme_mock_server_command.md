# Revision: Align Mock Server Start Command in README

- **Date:** 2026-12-06
- **Target Document(s):** [README.md](file:///C:/Users/jonat/Documents/casino-game-tech-challenge/README.md)
- **Task Summary:** Updated the Quick Start mock server command in `README.md` to match the `challenge-coinflip` server repository's `pnpm` and Node version requirements.

## Summary of Changes

### Modified
- Updated Step 1 in `README.md` from `cd $env:COINFLIP_MOCK_DIR; npm start` to `cd $env:COINFLIP_MOCK_DIR; pnpm install; pnpm start` and noted the Node `>=24 <27` and `pnpm` requirement.

## Rationale
The `challenge-coinflip` server repository specifies `"packageManager": "pnpm@12.9.0"` and `"engines": { "node": ">=24 <27" }`, and its own `README.md` instructs `pnpm install` followed by `pnpm start`.

## Verification
- Verified against `C:\Users\jonat\Documents\challenge-coinflip\README.md` and `C:\Users\jonat\Documents\challenge-coinflip\package.json`.
