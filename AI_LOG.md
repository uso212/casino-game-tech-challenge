# AI Interaction Log

Append-only log of AI proposals, dispositions (`kept` | `changed` | `rejected`), and verification.

## AI-01 CSS Coin Fallback Proposal Rejected in Favor of Mandatory PixiJS
- **Tool:** Multi-agent planning synthesis (`plan/SOLUTION.md`) + Antigravity session
- **Prompt/context:** Reviewing `plan/SOLUTION.md` stack & fallback strategy before starting implementation.
- **Proposed:** Keep a CSS coin fallback in `plan/SOLUTION.md` in case PixiJS startup dominates the cold-load trace.
- **Disposition:** `rejected`
- **Why:** PixiJS is an explicit requirement of the job description; any decision that steers away from PixiJS must not remain in the plan.
- **Verification:** `plan/SOLUTION.md` updated to remove the CSS coin fallback and focus mitigation on PixiJS dependency pruning, texture/asset budgeting, and concurrent socket + renderer init.
- **Related D-##:** `D-01`

## AI-02 Round 2 Planning Rejections (Audio Gate, Missed-Pings Rule, +π Formula, Event Bus)
- **Tool:** Multi-agent orchestration (`plan/ORCHESTRATION.md`: Claude Sonnet 5.5, Gemini 4 Hydrogen, GPT-6.2-Sol)
- **Prompt/context:** Cross-challenge round on initial coin-flip client architecture proposals.
- **Proposed:** Coordinator proposed (a) a "tap to start" audio unlock gate, (b) a "2 missed pings" dead-socket rule, (c) a `+π` coin landing formula, and (d) a premature generic event bus / `GameModule`.
- **Disposition:** `rejected`
- **Why:** (a) "Tap to start" degrades UX when first pick/bet/Flip gesture can unlock `AudioContext`; (b) 2-missed-pings delays dead-socket detection compared to any-inbound-frame liveness + 5 s pong deadline; (c) `+π` fails for arbitrary/interrupted angles (fixed terminal angle mod 2π is required); (d) generic event bus / `GameModule` adds indirection before a second game proves the seam.
- **Verification:** Recorded in `plan/ORCHESTRATION.md` (`O-04`–`O-05`) and reflected in `plan/SOLUTION.md` Section 1.
- **Related D-##:** `D-02`, `D-03`

## AI-03 Alignment of SOLUTION.md and pixi-architecture Skill
- **Tool:** Antigravity session (user-proposed reconciliation + refinement)
- **Prompt/context:** Resolving three conflicts between `plan/SOLUTION.md` and `.agents/skills/pixi-architecture/SKILL.md` (directory topology, Event Bus vs. Reducer, State Machine API) plus PixiJS v8 async `init()` and explicit Composition Root / Observer patterns.
- **Proposed:** Merge `core/` conflict into `contracts/` → `domain/` + `engine/` → `features/*` → `app/CompositionRoot.ts`; use `store.subscribe` Observer + pure reducer for authoritative round state and reserve `EventBus` for fire-and-forget cues; reserve `enter`/`update`/`exit` for Pixi visual states; guard `await app.init({ resizeTo: stageEl })`.
- **Disposition:** `changed` (refined `net/` placement into `src/engine/` so `src/domain/` stays 100% pure with zero browser/WebSocket globals, and added the 8-pattern table requirement to `plan/SOLUTION.md`).
- **Why:** Keeps `src/domain/` testable in Node/Vitest without DOM or WebSocket mocks while unifying the skill and plan before M0 scaffolding.
- **Verification:** Updated `plan/SOLUTION.md` and `.agents/skills/pixi-architecture/SKILL.md` match on topology, state machine split, Observer/EventBus boundary, and PixiJS v8 async `init()`.
- **Related D-##:** `D-04`
