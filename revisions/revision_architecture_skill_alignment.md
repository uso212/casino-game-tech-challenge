# Revision: Architecture & Pattern Alignment

- **Target:** `plan/SOLUTION.md`
- **Summary:**
  - Unified directory topology to `src/contracts/` → `src/domain/` → `src/engine/` → `src/features/coinflip/` → `src/app/CompositionRoot.ts`.
  - Clarified State Machine split (pure reducer for authoritative round lifecycle; `enter`/`update`/`exit` for Pixi visual animation states) and Observer (`store.subscribe`) vs. narrow `EventBus<TEvents>` (fire-and-forget SFX/toasts only).
  - Added PixiJS v8 async `app.init({ resizeTo: stageEl })` cancellation/teardown and non-zero `stageEl` dimension guard.
  - Added the 8-pattern mapping table requirement to `ARCHITECTURE.md` deliverable.
- **Related Logs:** `DECISIONS.md` (`D-04`), `AI_LOG.md` (`AI-03`).
