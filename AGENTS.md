# Repository Guidelines

## Project Structure & Module Organization

The playable PixiJS application is in `casino-game-tech-challenge/`. Its TypeScript entry point is `src/main.ts`; scene, platform setup, cube behavior, and asset references are split across `src/scene.ts`, `src/platform.ts`, `src/cube.ts`, and `src/assets.ts`. Static files live in `public/`. Unit tests are in `tests/unit/` (with room for colocated `src/**/*.test.ts`); browser smoke tests are in `tests/e2e/`. Vite output goes to `dist/` and is generated. The root `graphify-out/` contains the architecture graph and report for reviewers; keep it in the repository.

## Build, Test, and Development Commands

Run application commands from `casino-game-tech-challenge/`:

- `npm install` installs app dependencies.
- `npm run dev` starts the Vite development server.
- `npm run build` runs Oxlint, TypeScript checking, and the Vite production build.
- `npm test` runs Vitest unit tests.
- `npm run test:e2e` builds the app and runs Playwright smoke tests in mobile and desktop projects.
- `npm run preview` serves the built app locally; `npm run lint` and `npm run format` run Oxlint and Oxfmt.

## Coding Style & Naming Conventions

Use TypeScript ES modules and two-space indentation. Follow the repository's Oxfmt settings (80-character print width and sorted imports) and Oxlint rules, including consistent type-only imports. Use descriptive camelCase names for variables and functions; name unit tests `*.test.ts` and Playwright tests `*.spec.ts`.

## Testing Guidelines

Add focused Vitest coverage for logic and Playwright coverage for user-visible browser behavior. Keep unit tests under `tests/unit/` or next to source as `*.test.ts`; keep end-to-end specs under `tests/e2e/`. Run `npm test` for unit changes and `npm run test:e2e` for browser-facing changes. The e2e check requires Playwright's browser to be installed.

## Commit & Pull Request Guidelines

History has initial/setup commits but no consistent message format. Write short, imperative commit subjects, such as `Add spin control`. Pull requests should explain the change, note relevant test results, link an issue when applicable, and include screenshots or a short recording for visual changes.

## Security & Generated Files

Do not commit credentials or local `.env` files. Install dependencies in the app directory as needed; do not commit `node_modules/` or generated `dist/` output. Update `graphify-out/` when the architecture graph should reflect code changes.
