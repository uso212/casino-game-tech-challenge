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
        ├──► src/features/*   (game-specific adapters, Pixi views, animation states)
        │         │
        │         ▼
        ├──► src/engine/*     (reusable net/socket, audio, Pixi stage, pooling, tweening, UI primitives)
        │         │
        │         ▼
        ├──► src/domain/*     (pure protocol validators, round reducer, immutable store; ZERO Pixi/DOM deps)
        │         │
        │         ▼
        └──► src/contracts/*  (interfaces, DTOs, port/event types; ZERO Pixi/DOM/feature deps)
```

- **`src/contracts/`:** Pure TypeScript interfaces, state/payload types, and port definitions. Never import `pixi.js`, `gsap`, DOM globals, or feature modules.
- **`src/domain/`:** Pure, deterministic game/round logic (protocol validators, `(state, event) => [nextState, effects[]]` reducer, `store.subscribe` Observer). Depends only on `contracts` (zero Pixi/DOM/WebSocket globals) so Vitest runs fast with fake timers.
- **`src/engine/`:** Reusable, game-agnostic infrastructure (WebSocket adapter with jittered backoff, heartbeat, session store, asset loader, `@pixi/sound` audio service, object pool, responsive Pixi stage). Depends on `contracts` and libraries, never on `features/*`.
- **`src/features/`:** Game-specific presentation and adapters. Features depend on `contracts`, `domain`, and `engine`, **never** on sibling features directly.
- **`src/app/`:** Single Composition Root (`CompositionRoot.ts`) that constructs concrete services (or `FakeSocket` in tests), binds ports, and tears down cleanly. Because PixiJS v8 `await app.init({ resizeTo: stageEl })` is async, handle cancellation/teardown if unmounted mid-`init()` and verify `stageEl` has non-zero CSS dimensions before calling `app.init()`.

## 2. Authoritative Boundary & Patterns

- **Server / Logic vs. Presentation Separation:** Authoritative state and outcomes live in a pure service/protocol layer; Pixi views and animations are strictly projections of confirmed state and never compute or mutate outcomes.
- **Composition Root (over Singletons):** Inject dependencies via constructors or `configure(...)`; avoid global mutable singletons.
- **Observer (`store.subscribe`) vs. Narrow Event Bus:** Authoritative state updates flow via `store.subscribe(renderModel => ...)` with an immutable render model. Reserve a typed `EventBus<TEvents>` (with explicit `on`/`off` and `AbortController` or `destroy()` cleanup) strictly for optional fire-and-forget UI/SFX cues, never for round state.
- **Flyweight (Config vs. State):** Separate immutable config/paytable/layout definitions from mutable session/round runtime state.
- **Command / Transaction:** Validate preconditions before dispatching async operations; track request IDs and handle cancellation, timeout, and recovery idempotently.
- **State Machine:** Use a pure functional reducer (`(state, event) => [nextState, effects[]]`) for the authoritative round lifecycle; use `enter`/`update`/`exit` state controllers strictly for Ticker-driven Pixi visual animation states (anticipation spin, landing bounce, win celebration).
- **Object Pool:** Pre-allocate and recycle frequently spawned sprites, particles, or floating text instead of creating/destroying `Container`s in hot loops.
