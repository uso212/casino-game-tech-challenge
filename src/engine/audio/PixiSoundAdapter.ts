import type { SoundLibrary } from "@pixi/sound";

import type { AudioPort } from "../../contracts/index.ts";

const MUTE_STORAGE_KEY = "coinflip.audio.muted";

/** Supported procedural sound effect cue names. */
export type SfxCue =
  | "flip"
  | "win"
  | "lose"
  | "click"
  | "land"
  | "tier_up"
  | "tier_down";

interface CueSpec {
  readonly durationSec: number;
  readonly startHz: number;
  readonly endHz: number;
  readonly gain: number;
  readonly overtone?: number;
}

const CUE_SPECS: Record<SfxCue, CueSpec> = {
  click: { durationSec: 0.045, startHz: 620, endHz: 420, gain: 0.14 },
  flip: { durationSec: 0.16, startHz: 320, endHz: 760, gain: 0.18 },
  win: { durationSec: 0.28, startHz: 523.25, endHz: 1046.5, gain: 0.22 },
  lose: { durationSec: 0.24, startHz: 340, endHz: 170, gain: 0.18 },
  land: {
    durationSec: 0.09,
    startHz: 260,
    endHz: 125,
    gain: 0.23,
    overtone: 2.73,
  },
  tier_up: { durationSec: 0.2, startHz: 660, endHz: 990, gain: 0.15 },
  tier_down: { durationSec: 0.17, startHz: 510, endHz: 330, gain: 0.1 },
};
const PRELOADED_CUES = ["click", "flip", "win", "lose"] as const;

function isSfxCue(cue: string): cue is SfxCue {
  return Object.prototype.hasOwnProperty.call(CUE_SPECS, cue);
}

function readPersistedMute(): boolean {
  try {
    return globalThis.localStorage?.getItem(MUTE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writePersistedMute(muted: boolean): void {
  try {
    globalThis.localStorage?.setItem(MUTE_STORAGE_KEY, muted ? "1" : "0");
  } catch {
    // Ignore storage quota or private-browsing errors.
  }
}

function getAudioContextConstructor(): typeof AudioContext | null {
  const globalWithWebkit = globalThis as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return (
    globalWithWebkit.AudioContext ?? globalWithWebkit.webkitAudioContext ?? null
  );
}

function synthesizeCueBuffer(
  audioContext: AudioContext,
  spec: CueSpec,
): AudioBuffer | null {
  try {
    const sampleRate = audioContext.sampleRate || 44_100;
    const length = Math.max(1, Math.floor(sampleRate * spec.durationSec));
    const buffer = audioContext.createBuffer(1, length, sampleRate);
    const channel = buffer.getChannelData(0);
    let phase = 0;

    for (let i = 0; i < length; i += 1) {
      const progress = i / length;
      const freq = spec.startHz + (spec.endHz - spec.startHz) * progress;
      const envelope = Math.sin(Math.PI * progress);
      phase += (2 * Math.PI * freq) / sampleRate;
      let sample = Math.sin(phase) * envelope;
      if (spec.overtone !== undefined) {
        const strike = Math.min(1, progress * 40) * (1 - progress) ** 3;
        sample =
          (Math.sin(phase) + 0.38 * Math.sin(phase * spec.overtone)) * strike;
      }
      channel[i] = sample * spec.gain;
    }

    return buffer;
  } catch {
    return null;
  }
}

/** Options for configuring `PixiSoundAdapter`. */
export interface PixiSoundAdapterOptions {
  /** Whether to eagerly import `@pixi/sound` on construction (default `true`). */
  readonly preload?: boolean;
}

/**
 * `@pixi/sound` implementation of `AudioPort` with procedural SFX cues,
 * first-gesture WebAudio unlock, mute persistence, and silent fallback.
 */
export class PixiSoundAdapter implements AudioPort {
  readonly #listeners = new AbortController();
  #sound: SoundLibrary | null = null;
  #fallbackContext: AudioContext | null = null;
  #fallbackGain: GainNode | null = null;
  #loadPromise: Promise<SoundLibrary | null> | null = null;
  #muted: boolean;
  #unlocked = false;
  #cuesRegistered = false;
  #destroyed = false;

  constructor(options?: PixiSoundAdapterOptions) {
    this.#muted = readPersistedMute();

    if (typeof document !== "undefined") {
      if (options?.preload !== false) {
        void this.#loadSound();
      }
      if (typeof document.addEventListener === "function") {
        document.addEventListener(
          "visibilitychange",
          () => {
            if (this.#destroyed || !this.#sound) return;
            try {
              if (document.hidden) {
                this.#sound.pauseAll();
              } else if (!this.#muted) {
                this.#sound.resumeAll();
              }
            } catch {
              // Silent fallback when audio backend is unavailable.
            }
          },
          { signal: this.#listeners.signal },
        );
      }
    }
  }

  /** Unlocks WebAudio on the first trusted user gesture without a start gate. */
  unlock(): void {
    if (this.#destroyed) return;
    this.#unlocked = true;

    if (!this.#sound) {
      this.#unlockSynchronously();
      void this.#loadSound().then((soundLib) => {
        if (soundLib && !this.#destroyed) {
          this.#unlockWithSound(soundLib);
        }
      });
      return;
    }

    this.#unlockWithSound(this.#sound);
  }

  /** Plays a named cue if unlocked, unmuted, and WebAudio is available. */
  play(cue: string): void {
    if (this.#destroyed || this.#muted || !this.#unlocked) return;
    if (!isSfxCue(cue)) return;

    const soundLib = this.#sound;
    if (!soundLib) {
      this.#playFallbackCue(cue);
      return;
    }

    const audioContext = this.#getAudioContext(soundLib);
    if (!audioContext) return;

    try {
      this.#registerCue(soundLib, audioContext, cue);
      if (soundLib.exists(cue)) {
        soundLib.play(cue);
      }
    } catch {
      // Silent fallback when playback fails in restricted environments.
    }
  }

  /** Updates and persists the global mute state. */
  setMuted(muted: boolean): void {
    this.#muted = muted;
    writePersistedMute(muted);
    this.#applyMuteState();
  }

  /** Returns the current mute state. */
  isMuted(): boolean {
    return this.#muted;
  }

  /** Releases visibility listeners and removes registered procedural cues. */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#listeners.abort();
    if (this.#fallbackContext) {
      const ctx = this.#fallbackContext;
      this.#fallbackContext = null;
      this.#fallbackGain = null;
      try {
        if (typeof ctx.close === "function") {
          void ctx.close().catch(() => undefined);
        }
      } catch {
        // Ignore cleanup errors when fallback context is already closed.
      }
    }
    if (!this.#cuesRegistered || !this.#sound) return;
    try {
      for (const cue of Object.keys(CUE_SPECS)) {
        if (this.#sound.exists(cue)) {
          this.#sound.remove(cue);
        }
      }
    } catch {
      // Ignore cleanup errors when audio context is already closed.
    }
    this.#cuesRegistered = false;
  }

  #loadSound(): Promise<SoundLibrary | null> {
    if (this.#loadPromise) return this.#loadPromise;
    if (typeof document === "undefined") {
      return Promise.resolve(null);
    }
    this.#loadPromise = import("@pixi/sound")
      .then((mod) => {
        if (this.#destroyed) return null;
        this.#sound = mod.sound;
        this.#applyMuteState();
        return mod.sound;
      })
      .catch(() => null);
    return this.#loadPromise;
  }

  #unlockSynchronously(): void {
    if (!this.#fallbackContext) {
      const AudioCtx = getAudioContextConstructor();
      if (AudioCtx) {
        try {
          this.#fallbackContext = new AudioCtx();
        } catch {
          this.#fallbackContext = null;
        }
      }
    }
    if (!this.#fallbackContext) return;
    try {
      if (this.#fallbackContext.state === "suspended") {
        void this.#fallbackContext.resume().catch(() => undefined);
      }
    } catch {
      // Silent fallback if AudioContext cannot be resumed.
    }
  }

  #playFallbackCue(cue: SfxCue): void {
    const ctx = this.#fallbackContext;
    if (!ctx) return;

    try {
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => undefined);
      }
      const gain = this.#ensureFallbackGain(ctx);
      if (!gain) return;
      const buffer = synthesizeCueBuffer(ctx, CUE_SPECS[cue]);
      if (!buffer) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.start(0);
    } catch {
      // Silent fallback when WebAudio playback fails in restricted environments.
    }
  }

  #ensureFallbackGain(ctx: AudioContext): GainNode | null {
    if (this.#fallbackGain) return this.#fallbackGain;
    try {
      if (typeof ctx.createGain !== "function") return null;
      const gain = ctx.createGain();
      gain.gain.value = this.#muted ? 0 : 1;
      gain.connect(ctx.destination);
      this.#fallbackGain = gain;
      return gain;
    } catch {
      return null;
    }
  }

  #unlockWithSound(soundLib: SoundLibrary): void {
    const audioContext = this.#getAudioContext(soundLib);
    if (!audioContext) return;

    try {
      if (audioContext.state === "suspended") {
        void audioContext.resume().catch(() => undefined);
      }
      this.#ensureCuesRegistered(soundLib, audioContext);
    } catch {
      // Silent fallback if AudioContext cannot be resumed.
    }
  }

  #getAudioContext(soundLib: SoundLibrary | null): AudioContext | null {
    if (!soundLib) return null;
    try {
      if (!soundLib.supported) return null;
      return soundLib.context?.audioContext ?? null;
    } catch {
      return null;
    }
  }

  #ensureCuesRegistered(
    soundLib: SoundLibrary,
    audioContext: AudioContext,
  ): void {
    if (this.#cuesRegistered) return;
    this.#cuesRegistered = true;

    for (const cue of PRELOADED_CUES) {
      this.#registerCue(soundLib, audioContext, cue);
    }
  }

  #registerCue(
    soundLib: SoundLibrary,
    audioContext: AudioContext,
    cue: SfxCue,
  ): void {
    if (soundLib.exists(cue)) return;
    const buffer = synthesizeCueBuffer(audioContext, CUE_SPECS[cue]);
    if (buffer) {
      soundLib.add(cue, buffer);
    }
  }

  #applyMuteState(): void {
    if (this.#fallbackGain) {
      try {
        this.#fallbackGain.gain.value = this.#muted ? 0 : 1;
      } catch {
        // Silent fallback when GainNode is unavailable.
      }
    }
    if (!this.#sound) return;
    try {
      if (this.#muted) {
        this.#sound.muteAll();
      } else {
        this.#sound.unmuteAll();
      }
    } catch {
      // Silent fallback when audio backend is unavailable.
    }
  }
}
