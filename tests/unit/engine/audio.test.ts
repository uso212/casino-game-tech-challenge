import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockSound, resetMockSound } = vi.hoisted(() => {
  const registered = new Set<string>();
  const mockAudioContext = {
    state: "suspended" as AudioContextState,
    sampleRate: 44_100,
    resume: vi.fn().mockResolvedValue(undefined),
    createBuffer: vi.fn((_channels: number, length: number) => ({
      getChannelData: () => new Float32Array(length),
    })),
  };

  const soundObj = {
    supported: true,
    context: {
      audioContext: mockAudioContext as unknown as AudioContext,
    },
    exists: vi.fn((alias: string) => registered.has(alias)),
    add: vi.fn((alias: string) => {
      registered.add(alias);
      return {};
    }),
    remove: vi.fn((alias: string) => {
      registered.delete(alias);
    }),
    play: vi.fn(),
    muteAll: vi.fn(),
    unmuteAll: vi.fn(),
    pauseAll: vi.fn(),
    resumeAll: vi.fn(),
  };

  return {
    mockSound: soundObj,
    resetMockSound: () => {
      registered.clear();
      mockAudioContext.state = "suspended";
      mockAudioContext.resume.mockClear().mockResolvedValue(undefined);
      mockAudioContext.createBuffer.mockClear();
      soundObj.supported = true;
      soundObj.context = {
        audioContext: mockAudioContext as unknown as AudioContext,
      };
      soundObj.exists.mockClear();
      soundObj.add.mockClear();
      soundObj.remove.mockClear();
      soundObj.play.mockClear();
      soundObj.muteAll.mockClear();
      soundObj.unmuteAll.mockClear();
      soundObj.pauseAll.mockClear();
      soundObj.resumeAll.mockClear();
    },
  };
});

vi.mock("@pixi/sound", () => ({
  sound: mockSound,
}));

import { PixiSoundAdapter } from "../../../src/engine/audio/index.ts";

function createStorageStub(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("PixiSoundAdapter", () => {
  beforeEach(() => {
    resetMockSound();
    vi.stubGlobal("localStorage", createStorageStub());
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("unlocks suspended AudioContext on first gesture and plays cues afterward", async () => {
    const adapter = new PixiSoundAdapter();
    await vi.dynamicImportSettled();

    // Pre-unlock playback is safely skipped without throwing.
    adapter.play("flip");
    expect(mockSound.play).not.toHaveBeenCalled();

    adapter.unlock();
    expect(mockSound.context.audioContext.resume).toHaveBeenCalledTimes(1);
    expect(mockSound.add).toHaveBeenCalledTimes(4);

    adapter.play("flip");
    adapter.play("win");
    adapter.play("lose");
    adapter.play("click");
    expect(mockSound.play).toHaveBeenCalledWith("flip");
    expect(mockSound.play).toHaveBeenCalledWith("win");
    expect(mockSound.play).toHaveBeenCalledWith("lose");
    expect(mockSound.play).toHaveBeenCalledWith("click");

    // Unknown cues are ignored.
    adapter.play("unknown");
    expect(mockSound.play).toHaveBeenCalledTimes(4);

    adapter.destroy();
    expect(mockSound.remove).toHaveBeenCalledTimes(4);
  });

  it("toggles and persists mute state and blocks playback while muted", async () => {
    const adapter = new PixiSoundAdapter();
    await vi.dynamicImportSettled();
    expect(adapter.isMuted()).toBe(false);
    expect(mockSound.unmuteAll).toHaveBeenCalledTimes(1);

    adapter.unlock();
    adapter.setMuted(true);
    expect(adapter.isMuted()).toBe(true);
    expect(mockSound.muteAll).toHaveBeenCalledTimes(1);

    adapter.play("win");
    expect(mockSound.play).not.toHaveBeenCalled();

    // New instance reads persisted mute state.
    const second = new PixiSoundAdapter();
    await vi.dynamicImportSettled();
    expect(second.isMuted()).toBe(true);

    second.setMuted(false);
    expect(second.isMuted()).toBe(false);
    second.unlock();
    second.play("click");
    expect(mockSound.play).toHaveBeenCalledWith("click");

    adapter.destroy();
    second.destroy();
  });

  it("falls back silently when WebAudio or localStorage is unavailable", () => {
    mockSound.supported = false;
    (mockSound as { context: unknown }).context = null;
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });

    const adapter = new PixiSoundAdapter();
    expect(adapter.isMuted()).toBe(false);

    expect(() => {
      adapter.unlock();
      adapter.play("flip");
      adapter.setMuted(true);
      adapter.play("win");
      adapter.destroy();
    }).not.toThrow();
    expect(mockSound.play).not.toHaveBeenCalled();
  });

  it("synchronously creates and resumes AudioContext in unlock() before @pixi/sound loads", async () => {
    const resume = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn().mockResolvedValue(undefined);
    const AudioContextStub = vi.fn(function (this: Record<string, unknown>) {
      this.state = "suspended";
      this.resume = resume;
      this.close = close;
    });
    vi.stubGlobal("AudioContext", AudioContextStub);

    const adapter = new PixiSoundAdapter();
    adapter.unlock();

    expect(AudioContextStub).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledTimes(1);

    await vi.dynamicImportSettled();
    adapter.destroy();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("defers @pixi/sound import until unlock() when preload is false", async () => {
    const adapter = new PixiSoundAdapter({ preload: false });
    await vi.dynamicImportSettled();

    adapter.play("flip");
    expect(mockSound.play).not.toHaveBeenCalled();

    adapter.unlock();
    await vi.dynamicImportSettled();
    expect(mockSound.context.audioContext.resume).toHaveBeenCalledTimes(1);

    adapter.play("flip");
    expect(mockSound.play).toHaveBeenCalledWith("flip");
    adapter.destroy();
  });

  it("plays the first cue via fallback AudioContext when unlock() and play() are called before @pixi/sound loads", async () => {
    const resume = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn().mockResolvedValue(undefined);
    const sourceConnect = vi.fn();
    const start = vi.fn();
    const sourceNode = {
      buffer: null as AudioBuffer | null,
      connect: sourceConnect,
      start,
    };
    const gainConnect = vi.fn();
    const gainNode = {
      gain: { value: 1 },
      connect: gainConnect,
    };
    const destination = {};
    const createBuffer = vi.fn((_channels: number, length: number) => ({
      getChannelData: () => new Float32Array(length),
    }));
    const createBufferSource = vi.fn(() => sourceNode);
    const createGain = vi.fn(() => gainNode);
    const AudioContextStub = vi.fn(function (this: Record<string, unknown>) {
      this.state = "suspended";
      this.sampleRate = 44_100;
      this.destination = destination;
      this.resume = resume;
      this.close = close;
      this.createBuffer = createBuffer;
      this.createBufferSource = createBufferSource;
      this.createGain = createGain;
    });
    vi.stubGlobal("AudioContext", AudioContextStub);

    const adapter = new PixiSoundAdapter({ preload: false });
    adapter.unlock();
    adapter.play("flip");

    expect(mockSound.play).not.toHaveBeenCalled();
    expect(resume).toHaveBeenCalled();
    expect(createGain).toHaveBeenCalledTimes(1);
    expect(gainNode.gain.value).toBe(1);
    expect(gainConnect).toHaveBeenCalledWith(destination);
    expect(createBuffer).toHaveBeenCalledTimes(1);
    expect(createBufferSource).toHaveBeenCalledTimes(1);
    expect(sourceNode.buffer).not.toBeNull();
    expect(sourceConnect).toHaveBeenCalledWith(gainNode);
    expect(start).toHaveBeenCalledWith(0);

    await vi.dynamicImportSettled();
    adapter.destroy();
  });

  it("mutes in-flight fallback playback via GainNode when setMuted is called before @pixi/sound loads", async () => {
    const gainNode = {
      gain: { value: 1 },
      connect: vi.fn(),
    };
    const sourceNode = {
      buffer: null as AudioBuffer | null,
      connect: vi.fn(),
      start: vi.fn(),
    };
    const AudioContextStub = vi.fn(function (this: Record<string, unknown>) {
      this.state = "running";
      this.sampleRate = 44_100;
      this.destination = {};
      this.resume = vi.fn().mockResolvedValue(undefined);
      this.close = vi.fn().mockResolvedValue(undefined);
      this.createBuffer = vi.fn((_channels: number, length: number) => ({
        getChannelData: () => new Float32Array(length),
      }));
      this.createBufferSource = vi.fn(() => sourceNode);
      this.createGain = vi.fn(() => gainNode);
    });
    vi.stubGlobal("AudioContext", AudioContextStub);

    const adapter = new PixiSoundAdapter({ preload: false });
    adapter.unlock();
    adapter.play("flip");
    expect(gainNode.gain.value).toBe(1);

    adapter.setMuted(true);
    expect(gainNode.gain.value).toBe(0);

    adapter.setMuted(false);
    expect(gainNode.gain.value).toBe(1);

    await vi.dynamicImportSettled();
    adapter.destroy();
  });
});
