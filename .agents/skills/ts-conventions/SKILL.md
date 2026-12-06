---
name: ts-conventions
description: >-
  Applies TypeScript coding standards, naming conventions, JSDoc, and lint/format
  rules when authoring or editing TypeScript files (**/*.ts).
---

# TypeScript Conventions

Apply on demand when creating, editing, or reviewing `**/*.ts` files.

## Coding Standards

- **Architecture:** Follow SOLID, single responsibility, and interface decoupling (see `pixi-architecture` for module boundaries and game patterns).
- **Strict TypeScript:** No `any` (use `unknown` + type guards), explicit return types on exported functions/methods, and `readonly` / `as const` for immutable data.
- **Naming:**
  - Classes, interfaces, types, enums: `PascalCase` (no `I` prefix unless matching an existing convention)
  - Functions, methods, properties, locals: `camelCase`
  - Constants: `UPPER_SNAKE_CASE`
  - Private class fields: `#field` or `private readonly _field` (consistent per file)
- **Modules & Exports:** Prefer named exports over default exports; one primary public type/concern per file; ESM relative imports matching `tsconfig.json`.
- **Resource & Listener Cleanup:** Every class that registers event listeners, timers, `Ticker` callbacks, GSAP tweens, or Pixi display objects must expose a `destroy()` method that unregisters and disposes them.
- **Logging & Diagnostics:** Guard debug logs behind `if (import.meta.env.DEV)` so production bundles stay silent. Briefly comment non-obvious invariants or complex state transitions.
- **Lint & Format:** Keep code clean for `oxlint` and `oxfmt` (`npm run lint` / `npm run format` / `npm run build`).

## Documentation

Document new exported types, interfaces, public methods, and options objects with concise JSDoc (`/** ... */`). Add `@param` / `@returns` when names alone are ambiguous. Do not restate obvious types.
