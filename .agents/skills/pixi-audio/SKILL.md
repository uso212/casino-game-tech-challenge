---
name: pixi-audio
description: >-
  Use when implementing or debugging @pixi/sound audio playback, mobile browser
  first-tap WebAudio unlock, mute/volume controls, or audio asset loading.
---

# PixiJS Audio (`@pixi/sound`)

Guides reliable, low-latency game audio across mobile and desktop browsers.

## Mobile Browser Constraints

- **First-tap unlock:** Mobile Safari and Chrome suspend `AudioContext` until a user gesture (`pointerdown` / `touchstart` / `keydown`). Hook a one-time unlock listener on the canvas/window that resumes `@pixi/sound`'s context on the first interaction, and queue/skip pre-unlock SFX safely without throwing.
- **Visibility handling:** Pause or duck looping audio on `document.visibilitychange` (`hidden`) and resume cleanly when visible (respecting the user's mute setting).

## Playback & Assets

- **Decoupled cues:** Trigger audio by string cue ID through an `IAudioService` port; never couple gameplay/protocol code to `@pixi/sound` directly.
- **Format & size:** Prefer WebM/Opus or compact MP3/AAC (`mono` for 1-shot SFX, short duration); keep critical SFX small enough to preload in the boot bundle and defer ambient/music tracks.
- **Concurrency & pooling:** Cap simultaneous instances of rapid-fire SFX (e.g., count-up ticks) to prevent clipping and WebAudio node churn.
- **Mute persistence:** Persist user mute state safely (guard `localStorage` access against private-browsing/quota errors).
