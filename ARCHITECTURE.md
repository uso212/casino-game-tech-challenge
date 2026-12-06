# Architecture

One-page overview of the Coinflip client architecture, module seams, reuse model, and design patterns.

## Module Seams & Data Flow

```mermaid
flowchart LR
  C["contracts/<br/>(protocol, round, ports)"] -->|types & state| D["domain/<br/>(reducer, store, validators)"]
  D -->|commands & snapshots| A["app/CompositionRoot.ts<br/>(wiring & lifecycle)"]
  A -->|ports| E["engine/<br/>(pixi, audio, net)"]
  A -->|state & callbacks| F["features/coinflip/<br/>(presenters & HTML HUD)"]
```

- `src/contracts/` — Zero-dependency pure TypeScript: WebSocket protocol messages (`protocol.ts`), round state machine types (`round.ts`), and port interfaces (`ports.ts`).
- `src/domain/` — Pure deterministic reducer (`reducer.ts`), reactive store (`store.ts`), and input/message validators (`validators.ts`). No DOM, PixiJS, or network imports.
- `src/engine/` — Reusable infrastructure adapters: `PixiStage.ts` (PixiJS v8 `Application` lifecycle), `PixiSoundAdapter.ts` (deferred `@pixi/sound` wrapper), `BrowserWebSocketPort.ts`, `BrowserClockPort.ts`, and `SessionStorageAdapter.ts`.
- `src/features/coinflip/` — Game-specific presentation and HTML/CSS controls: `PixiCoinPresenter.ts`, `TextPresenter.ts`, `HtmlCoinflipControls.ts`, and `HtmlLoadingBar.ts`.
- `src/app/CompositionRoot.ts` — Wires domain store, engine ports, and feature presenters; enforces generation fencing and `stageReady` gating.

## Reuse Example: Adding `features/dice/`

To add a second game (e.g. Dice) across a 20-game / 5-dev studio:

- **Shared in `engine/` (0 changes needed):** `PixiStage`, `PixiSoundAdapter`, `BrowserWebSocketPort`, `BrowserClockPort`, `SessionStorageAdapter`.
- **New in `features/dice/`:** `PixiDicePresenter.ts` (3D/2D die roll animation), `HtmlDiceControls.ts` (target/roll-over-under controls), and dice-specific protocol/reducer extensions in `contracts/` + `domain/`.

## Pattern-to-File Mapping

| Pattern | Purpose in Codebase | Exact File Path |
| --- | --- | --- |
| State Machine | Explicit round phases (`IDLE`, `QUOTING`, `BETTING`, `PLAYING`, `SETTLED`, `ERROR`) | [src/contracts/round.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/contracts/round.ts), [src/domain/reducer.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/domain/reducer.ts) |
| Command / Transaction | Single-flight quote, bet, and `RESUME` / `TAKEOVER` intents with generation fencing | [src/domain/reducer.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/domain/reducer.ts), [src/app/CompositionRoot.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/app/CompositionRoot.ts) |
| Object Pool | Reusable particle/sparkle graphics or PixiJS display objects without GC churn | [src/features/coinflip/PixiCoinPresenter.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/features/coinflip/PixiCoinPresenter.ts) |
| Flyweight | Shared static textures/styles across coin faces and HUD elements | [src/features/coinflip/PixiCoinPresenter.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/features/coinflip/PixiCoinPresenter.ts) |
| Adapter / Strategy | Swappable `WebSocketPort`, `ClockPort`, `StoragePort`, and `AudioPort` | [src/contracts/ports.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/contracts/ports.ts), [src/engine/net/BrowserWebSocketPort.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/engine/net/BrowserWebSocketPort.ts), [src/engine/audio/PixiSoundAdapter.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/engine/audio/PixiSoundAdapter.ts) |
| Game Loop / Update Method | Frame-driven coin flip & GSAP/Ticker animation updates | [src/engine/pixi/PixiStage.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/engine/pixi/PixiStage.ts), [src/features/coinflip/PixiCoinPresenter.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/features/coinflip/PixiCoinPresenter.ts) |
| Composition Root | Single entry point assembling domain, engine, and feature presenters | [src/app/CompositionRoot.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/app/CompositionRoot.ts), [src/main.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/main.ts) |
| Observer | Reactive store subscriptions driving HUD and presenter updates | [src/domain/store.ts](file:///C:/Users/jonat/orca/workspaces/casino-game-tech-challenge/docs-m5/src/domain/store.ts) |
