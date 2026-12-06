---
name: pixi-gsap-animation
description: >-
  Use when implementing or debugging GSAP timelines, PixiJS Ticker animations,
  Spine playback, or instant skip/Turbo animation control.
---

# PixiJS + GSAP Animation & Skip Control

Guides deterministic, interruptible presentation animations that never own or alter authoritative game outcomes.

## Core Rules

- **Outcome-blind presentation:** Animations receive the already-decided target outcome as an input parameter (e.g., `playResult(outcome)`). Presentation never decides or modifies the result.
- **String cue IDs & target resolution:** Trigger animations via cue IDs or typed presenter methods; keep tween timelines encapsulated inside view/presenter modules.
- **Instant Skip / Turbo support:** Build timelines so they can jump cleanly to their final visual state (`timeline.progress(1)` or accelerated `timeScale`) at any point without skipping final state application or leaking callbacks.
- **Cancellation & cleanup:** Store active `gsap.core.Timeline` / `Tween` references and call `.kill()` on reset, view unmount, or `destroy()` — never leave orphan tweens mutating destroyed Pixi objects.
- **Mobile 60fps discipline:** Animate `x`, `y`, `scale`, `rotation`, and `alpha` (GPU transform/uniforms) rather than recreating `Graphics` geometry or `Text` strings every frame.
