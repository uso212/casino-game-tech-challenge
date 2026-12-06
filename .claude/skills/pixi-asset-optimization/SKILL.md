---
name: pixi-asset-optimization
description: >-
  Use when optimizing PixiJS + Vite bundle size, first-interactive load time,
  mobile WebGL memory, sprite atlases, or Assets bundle preloading/unloading.
---

# PixiJS & Vite Web Optimization

Targets fast first-interactive load (`<3s` on throttled 3G/4G mobile) and smooth mobile WebGL frame pacing.

## 1. Bundle & First-Load Strategy

- **Two-stage loading:** Put only boot UI + critical first-screen assets in the initial `Assets` manifest bundle; load secondary VFX/audio/celebration bundles via `Assets.backgroundLoadBundle(...)` after first interaction.
- **Vite code splitting:** Keep `pixi.js` and heavy optional modules (`@esotericsoftware/spine-pixi-v8`, `@pixi/3d`, `pixi-filters`) out of the initial critical path if not needed on frame 1; use dynamic `import()` for deferred features.
- **Tree-shaking:** Import specific PixiJS/GSAP exports rather than wildcard namespaces where supported, and audit `dist/` with `vite build` to verify gzipped chunk sizes.

## 2. Textures, Shaders & Memory

- **Sprite atlases:** Pack UI icons and sprite frames into TexturePacker/JSON atlases to minimize HTTP requests and WebGL texture binds.
- **Resolution & formats:** Use WebP/AVIF for photographic/gradient art and power-of-two/compact atlases; cap `resolution` (`Math.min(window.devicePixelRatio, 2)`) to avoid 3x fill-rate stalls on mid-tier phones.
- **Memory lifecycle:** Explicitly `Assets.unload(...)` and `texture.destroy(true)` for transient screens; never allocate textures or `Graphics` geometry inside `Ticker`.
- **Filters:** Avoid stacking `BlurFilter` or multi-pass `pixi-filters` on full-screen containers on mobile WebGL; prefer baked glow sprites when possible.
