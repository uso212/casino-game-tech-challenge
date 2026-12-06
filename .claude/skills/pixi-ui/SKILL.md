---
name: pixi-ui
description: >-
  Use when building, styling, or debugging PixiJS v8 + @pixi/ui interfaces,
  responsive portrait/landscape layouts, touch targets, BitmapText HUD,
  or input hit-testing.
---

# PixiJS v8 UI & Responsive Layout

Guides responsive, low-overhead UI in PixiJS v8 (`pixi.js` + `@pixi/ui`) for mobile and desktop browsers.

## Layout & Responsiveness

- **Viewport-driven layout:** Compute layout from `app.renderer.width` / `height` (and `devicePixelRatio` via `autoDensity: true, resolution: Math.min(window.devicePixelRatio, 2)`). Support both portrait (`390×844` mobile) and landscape/desktop breakpoints cleanly.
- **Single layout pass on resize:** Subscribe to `app.renderer.on('resize', ...)` (or `ResizeObserver`) and recompute anchors/bounds only on resize/orientation change — never inside `Ticker`.
- **Safe touch targets:** Keep interactive mobile buttons at least `44×44` CSS px with clear visual pressed/disabled states.
- **DOM vs. Canvas boundary:** If using HTML/CSS for accessibility overlays or loading screens, keep them synced to the same state store without duplicating authoritative state.

## Performance & Hit-Testing

- **Disable hit-testing on decorative nodes:** Set `eventMode = 'none'` (and `interactiveChildren = false` on static decorative containers) so pointer traversal skips non-interactive art. Use `eventMode = 'static'` only on actual controls.
- **Text discipline:** Use `BitmapText` (or pre-baked SDF/bitmap font) for ticking counters (balance, win count-up, timers) to avoid per-frame canvas texture re-uploads. Reserve `Text` for static or infrequently changing labels.
- **Draw-call & mask hygiene:** Prefer sprite-sheet atlases over individual textures; avoid excessive nested `Graphics` masks or per-frame `Graphics.clear()/draw()` rebuilds.
- **Clean teardown:** Unsubscribe pointer listeners and call `destroy({ children: true })` when unmounting views.
