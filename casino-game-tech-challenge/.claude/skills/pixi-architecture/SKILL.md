---
name: pixi-architecture
description: >-
  Use when designing PixiJS + TypeScript game systems, defining src/ module
  boundaries, scaffolding shared contracts, or applying game programming
  patterns (Composition Root, Event Bus, State, Command, Flyweight, Object Pool).
---

# PixiJS & TypeScript Architecture

Guides decoupled, testable browser-game architecture. Defers TypeScript syntax and lint rules to `ts-conventions`.

## 1. Layered Module Graph (Acyclic DAG)

Keep imports strictly one-way from top to bottom (zero circular dependencies):

```text
src/app/CompositionRoot   (wires services, transport, audio, and views at startup)
        │
        ├──► src/features/*   (game-specific views, state machines, controllers)
        │         │
        │         ▼
        ├──► src/core/*       (reusable Pixi UI, audio, asset loader, pooling, tweening)
        │         │
        │         ▼
        └──► src/contracts/*  (interfaces, DTOs, event types; ZERO Pixi/DOM/feature deps)
```

- **`src/contracts/`:** Pure TypeScript interfaces, state/payload types, and port definitions. Never import `pixi.js`, `gsap`, DOM globals, or feature modules.
- **`src/core/`:** Reusable, game-agnostic engine wrappers (event bus, asset loader, audio service, object pool, responsive stage). Depends only on `contracts` and libraries.
- **`src/features/`:** Game-specific presentation and orchestration. Features depend on `contracts` and `core`, **never** on sibling features directly.
- **`src/app/`:** Single Composition Root that constructs concrete services, binds ports, and tears down cleanly.

## 2. Authoritative Boundary & Patterns

- **Server / Logic vs. Presentation Separation:** Authoritative state and outcomes live in a pure service/protocol layer; Pixi views and animations are strictly projections of confirmed state and never compute or mutate outcomes.
- **Composition Root (over Singletons):** Inject dependencies via constructors or `configure(...)`; avoid global mutable singletons.
- **Observer / Typed Event Bus:** Cross-module communication uses a typed `EventBus<TEvents>` with explicit `on`/`off` and `AbortController` or `destroy()` cleanup.
- **Flyweight (Config vs. State):** Separate immutable config/paytable/layout definitions from mutable session/round runtime state.
- **Command / Transaction:** Validate preconditions before dispatching async operations; track request IDs and handle cancellation, timeout, and recovery idempotently.
- **State Machine:** Model game/round/UI lifecycles with explicit states (`enter`, `update`, `exit`) and guarded transitions rather than scattered boolean flags.
- **Object Pool:** Pre-allocate and recycle frequently spawned sprites, particles, or floating text instead of creating/destroying `Container`s in hot loops.
