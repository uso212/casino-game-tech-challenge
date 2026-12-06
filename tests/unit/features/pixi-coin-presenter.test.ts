import { afterEach, describe, expect, it, vi } from "vitest";

import type { RoundDto } from "../../../src/contracts/index.ts";

let graphicsAllocations = 0;

class MockPoint {
  x = 0;
  y = 0;
  set(x: number, y = x): void {
    this.x = x;
    this.y = y;
  }
}

class MockContainer {
  children: MockContainer[] = [];
  position = new MockPoint();
  scale = new MockPoint();
  anchor = new MockPoint();
  x = 0;
  y = 0;
  alpha = 1;
  rotation = 0;
  visible = true;
  destroyed = false;

  addChild(...items: MockContainer[]): void {
    this.children.push(...items);
  }

  removeFromParent(): void {}

  destroy(): void {
    this.destroyed = true;
    this.children = [];
  }
}

class MockGraphics extends MockContainer {
  constructor() {
    super();
    graphicsAllocations += 1;
  }

  circle(): this {
    return this;
  }

  ellipse(): this {
    return this;
  }

  poly(): this {
    return this;
  }

  fill(): this {
    return this;
  }

  stroke(): this {
    return this;
  }
}

class MockText extends MockContainer {}

type TickFn = (ticker: { deltaMS: number }) => void;

class MockTicker {
  readonly listeners = new Set<TickFn>();

  add(fn: TickFn): void {
    this.listeners.add(fn);
  }

  remove(fn: TickFn): void {
    this.listeners.delete(fn);
  }

  tick(deltaMS: number): void {
    for (const fn of Array.from(this.listeners)) {
      fn({ deltaMS });
    }
  }
}

let initDeferred: { resolve: () => void } | null = null;

class MockApplication {
  static readonly instances: MockApplication[] = [];
  canvas = { nodeName: "CANVAS" };
  stage = new MockContainer();
  ticker = new MockTicker();
  screen = { width: 390, height: 420 };
  renderer = (() => {
    const listeners = new Map<string, Set<() => void>>();
    return {
      on(event: string, fn: () => void) {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(fn);
      },
      off(event: string, fn: () => void) {
        listeners.get(event)?.delete(fn);
      },
      emit(event: string) {
        for (const fn of listeners.get(event) ?? []) {
          fn();
        }
      },
    };
  })();
  resizeTo: HTMLElement | null = null;
  initCalls: Array<Record<string, unknown>> = [];
  destroyCalls: Array<unknown[]> = [];

  constructor() {
    MockApplication.instances.push(this);
  }

  init(options: Record<string, unknown>): Promise<void> {
    this.initCalls.push(options);
    if (initDeferred) {
      return new Promise<void>((resolve) => {
        initDeferred = { resolve };
      });
    }
    return Promise.resolve();
  }

  resize(): void {}

  destroy(...args: unknown[]): void {
    this.destroyCalls.push(args);
  }
}

vi.mock("pixi.js", () => ({
  Application: MockApplication,
  Container: MockContainer,
  Graphics: MockGraphics,
  Text: MockText,
}));

const { PixiStage } = await import("../../../src/engine/pixi/PixiStage.ts");
const { computeCoinLandingAngle, PixiCoinPresenter } =
  await import("../../../src/features/coinflip/PixiCoinPresenter.ts");

const TWO_PI = Math.PI * 2;

function normalizeAngle(angle: number): number {
  const mod = ((angle % TWO_PI) + TWO_PI) % TWO_PI;
  return Math.abs(mod - TWO_PI) < 1e-9 ? 0 : mod;
}

function makeRound(overrides: Partial<RoundDto> = {}): RoundDto {
  return {
    id: "round-1",
    bet: 5,
    pick: "heads",
    result: "heads",
    multiplier: 1.95,
    payout: 9.75,
    state: "open",
    createdAt: "2026-12-06T00:00:00.000Z",
    ...overrides,
  };
}

function makeStageElement(width = 390, height = 420): HTMLElement {
  return {
    clientWidth: width,
    clientHeight: height,
    appendChild: vi.fn(),
    getBoundingClientRect: () => ({ width, height }),
  } as unknown as HTMLElement;
}

function getLastMockApp(): MockApplication | undefined {
  return MockApplication.instances.at(-1);
}

afterEach(() => {
  vi.useRealTimers();
  MockApplication.instances.length = 0;
  initDeferred = null;
  graphicsAllocations = 0;
});

describe("computeCoinLandingAngle", () => {
  it("lands on exact face mod 2π from 0 for both heads and tails", () => {
    const heads = computeCoinLandingAngle(0, "heads", 4);
    expect(heads).toBeGreaterThan(0);
    expect(heads).toBeCloseTo(8 * Math.PI, 10);
    expect(normalizeAngle(heads)).toBeCloseTo(0, 10);

    const tails = computeCoinLandingAngle(0, "tails", 4);
    expect(tails).toBeGreaterThan(0);
    expect(tails).toBeCloseTo(9 * Math.PI, 10);
    expect(normalizeAngle(tails)).toBeCloseTo(Math.PI, 10);
  });

  it("computes strictly forward delta from fractional and interrupted angles", () => {
    const angles = [0.37, 1.92, Math.PI + 0.41, 17.85, -1.25];

    for (const start of angles) {
      const heads = computeCoinLandingAngle(start, "heads", 3);
      expect(heads).toBeGreaterThan(start);
      expect(normalizeAngle(heads)).toBeCloseTo(0, 10);

      const tails = computeCoinLandingAngle(start, "tails", 3);
      expect(tails).toBeGreaterThan(start);
      expect(normalizeAngle(tails)).toBeCloseTo(Math.PI, 10);

      const snapHeads = computeCoinLandingAngle(start, "heads", 0);
      expect(snapHeads).toBeGreaterThanOrEqual(start);
      expect(normalizeAngle(snapHeads)).toBeCloseTo(0, 10);

      const snapTails = computeCoinLandingAngle(start, "tails", 0);
      expect(snapTails).toBeGreaterThanOrEqual(start);
      expect(normalizeAngle(snapTails)).toBeCloseTo(Math.PI, 10);
    }
  });
});

describe("PixiStage", () => {
  it("initializes with resizeTo when stageEl has non-zero dimensions and destroys cleanly", async () => {
    const stageEl = makeStageElement(390, 420);
    const stage = new PixiStage(stageEl);

    expect(stage.isReady).toBe(false);
    expect(stage.app).toBeNull();

    await stage.init();
    expect(stage.isReady).toBe(true);
    expect(stage.app).toBe(getLastMockApp());
    expect(getLastMockApp()?.initCalls[0]).toMatchObject({
      resizeTo: stageEl,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
    });
    expect(stageEl.appendChild).toHaveBeenCalledTimes(1);

    stage.destroy();
    expect(stage.isReady).toBe(false);
    expect(stage.app).toBeNull();
    expect(getLastMockApp()?.destroyCalls).toEqual([
      [true, { children: true, texture: true }],
    ]);
  });

  it("guards zero-dimension stage elements with non-zero fallback size", async () => {
    const stageEl = makeStageElement(0, 0);
    const stage = new PixiStage(stageEl);

    await stage.init();
    expect(stage.isReady).toBe(true);
    expect(getLastMockApp()?.initCalls[0]).toMatchObject({
      width: 320,
      height: 240,
      backgroundAlpha: 0,
    });
    expect(getLastMockApp()?.initCalls[0]).not.toHaveProperty("resizeTo");

    stage.destroy();
  });

  it("cleans up if destroy() is called mid-init()", async () => {
    initDeferred = { resolve: () => undefined };
    const stageEl = makeStageElement(390, 420);
    const stage = new PixiStage(stageEl);

    const initPromise = stage.init();
    stage.destroy();
    initDeferred.resolve();
    await initPromise;

    expect(stage.isReady).toBe(false);
    expect(stage.app).toBeNull();
    expect(stageEl.appendChild).not.toHaveBeenCalled();
    expect(getLastMockApp()?.destroyCalls).toEqual([
      [true, { children: true, texture: true }],
    ]);
  });
});

describe("PixiCoinPresenter", () => {
  it("drives visual sub-states via Ticker and pools celebration particles with zero per-flip allocations", async () => {
    const stage = new PixiStage(makeStageElement());
    await stage.init();
    const states: string[] = [];
    const presenter = new PixiCoinPresenter(stage, {
      onStateChange: (state) => states.push(state),
    });

    let completions = 0;
    const winRound = makeRound({
      id: "r-win",
      pick: "tails",
      result: "tails",
      payout: 9.75,
    });
    const handle1 = presenter.presentFlip(winRound, {
      turbo: false,
      playbackToken: "tok-1",
    });
    void handle1.promise.then(() => {
      completions += 1;
    });

    const allocationsAfterMount = graphicsAllocations;
    expect(allocationsAfterMount).toBeGreaterThan(0);

    for (let i = 0; i < 40; i += 1) {
      getLastMockApp()!.ticker.tick(50);
    }
    await handle1.promise;

    expect(completions).toBe(1);
    expect(states).toEqual([
      "anticipation",
      "spin",
      "landing_bounce",
      "win_celebration",
      "idle",
    ]);
    expect(normalizeAngle(presenter.currentAngle)).toBeCloseTo(Math.PI, 10);

    // Second flip must reuse pooled particles with zero new Graphics allocations.
    states.length = 0;
    const lossRound = makeRound({
      id: "r-loss",
      pick: "tails",
      result: "heads",
      payout: 0,
    });
    const handle2 = presenter.presentFlip(lossRound, {
      turbo: false,
      playbackToken: "tok-2",
    });
    for (let i = 0; i < 40; i += 1) {
      getLastMockApp()!.ticker.tick(50);
    }
    await handle2.promise;

    expect(graphicsAllocations).toBe(allocationsAfterMount);
    expect(states).toEqual(["anticipation", "spin", "landing_bounce", "idle"]);
    expect(normalizeAngle(presenter.currentAngle)).toBeCloseTo(0, 10);

    presenter.destroy();
    stage.destroy();
  });

  it("completes deterministically via fallback when stage is not yet initialized", async () => {
    vi.useFakeTimers();
    const stage = new PixiStage(makeStageElement());
    const states: string[] = [];
    const presenter = new PixiCoinPresenter(stage, {
      onStateChange: (state) => states.push(state),
    });

    let completions = 0;
    const handle = presenter.presentFlip(
      makeRound({
        id: "r-fallback",
        pick: "heads",
        result: "tails",
        payout: 0,
      }),
      { turbo: false, playbackToken: "tok-fb" },
    );
    void handle.promise.then(() => {
      completions += 1;
    });

    await vi.advanceTimersByTimeAsync(2000);
    await handle.promise;

    expect(completions).toBe(1);
    expect(states).toEqual(["anticipation", "spin", "landing_bounce", "idle"]);
    expect(normalizeAngle(presenter.currentAngle)).toBeCloseTo(Math.PI, 10);

    presenter.destroy();
  });

  it("enforces single-completion invariant on skip and snaps to exact terminal angle", async () => {
    const stage = new PixiStage(makeStageElement());
    await stage.init();
    const presenter = new PixiCoinPresenter(stage);

    const round = makeRound({ id: "r-skip", result: "tails", payout: 9.75 });
    const expectedAngle = computeCoinLandingAngle(0, "tails", 4);

    let completions = 0;
    const handle = presenter.presentFlip(round, {
      turbo: false,
      playbackToken: "tok-skip",
    });
    void handle.promise.then(() => {
      completions += 1;
    });

    // Advance partially into spin so angle is fractional.
    getLastMockApp()!.ticker.tick(100);
    getLastMockApp()!.ticker.tick(150);

    // Mismatched skip calls must be ignored.
    presenter.skip("wrong-id", "tok-skip");
    presenter.skip("r-skip", "wrong-token");
    await Promise.resolve();
    expect(completions).toBe(0);

    // Matching skip snaps immediately and resolves once.
    presenter.skip("r-skip", "tok-skip");
    presenter.skip("r-skip", "tok-skip");
    handle.cancel();
    await handle.promise;
    await Promise.resolve();

    expect(completions).toBe(1);
    expect(presenter.visualState).toBe("idle");
    expect(presenter.currentAngle).toBeCloseTo(expectedAngle, 10);
    expect(normalizeAngle(presenter.currentAngle)).toBeCloseTo(Math.PI, 10);

    presenter.destroy();
    stage.destroy();
  });

  it("enforces single-completion invariant on turbo and lands on authoritative face", async () => {
    const stage = new PixiStage(makeStageElement());
    await stage.init();
    const presenter = new PixiCoinPresenter(stage);

    let completions = 0;
    const handle = presenter.presentFlip(
      makeRound({ id: "r-turbo", result: "tails", payout: 9.75 }),
      { turbo: true, playbackToken: "tok-turbo" },
    );
    void handle.promise.then(() => {
      completions += 1;
    });

    presenter.skip("r-turbo", "tok-turbo");
    handle.cancel();
    await handle.promise;
    await Promise.resolve();

    expect(completions).toBe(1);
    expect(presenter.visualState).toBe("idle");
    expect(normalizeAngle(presenter.currentAngle)).toBeCloseTo(Math.PI, 10);

    presenter.destroy();
    stage.destroy();
  });

  it("cancels cleanly without extra completions and lands accurately on subsequent flip", async () => {
    const stage = new PixiStage(makeStageElement());
    await stage.init();
    const presenter = new PixiCoinPresenter(stage);

    let cancelCompletions = 0;
    const handle1 = presenter.presentFlip(
      makeRound({ id: "r-cancel", result: "tails", payout: 9.75 }),
      { turbo: false, playbackToken: "tok-cancel" },
    );
    void handle1.promise.then(() => {
      cancelCompletions += 1;
    });

    // Advance partway into spin, then cancel mid-flight.
    getLastMockApp()!.ticker.tick(100);
    getLastMockApp()!.ticker.tick(120);
    const interruptedAngle = presenter.currentAngle;
    expect(interruptedAngle).toBeGreaterThan(0);

    handle1.cancel();
    handle1.cancel();
    presenter.skip("r-cancel", "tok-cancel");
    await handle1.promise;
    await Promise.resolve();

    expect(cancelCompletions).toBe(1);
    expect(presenter.visualState).toBe("idle");
    expect(getLastMockApp()!.ticker.listeners.size).toBe(0);

    // Subsequent flip from the interrupted angle still lands cleanly on heads.
    const handle2 = presenter.presentFlip(
      makeRound({ id: "r-next", result: "heads", payout: 0 }),
      { turbo: false, playbackToken: "tok-next" },
    );
    for (let i = 0; i < 40; i += 1) {
      getLastMockApp()!.ticker.tick(50);
    }
    await handle2.promise;

    expect(presenter.currentAngle).toBeGreaterThan(interruptedAngle);
    expect(normalizeAngle(presenter.currentAngle)).toBeCloseTo(0, 10);

    presenter.destroy();
    stage.destroy();
  });

  it("keeps mid-spin Y bounds inside [0, stageHeight] for 356x220 portrait", async () => {
    const stageEl = makeStageElement(356, 220);
    const stage = new PixiStage(stageEl);
    await stage.init();
    const app = getLastMockApp()!;
    app.screen = { width: 356, height: 220 };

    const presenter = new PixiCoinPresenter(stage);
    const handle = presenter.presentFlip(
      makeRound({ id: "r-portrait", result: "tails", payout: 0 }),
      { turbo: false, playbackToken: "tok-portrait" },
    );

    const root = app.stage.children[0]!;
    const coinContainer = root.children[2]!;
    const coinRadius = 64;

    // Advance past anticipation (100ms) and into 50% spin (~325ms into 650ms spin).
    app.ticker.tick(100);
    for (let i = 0; i < 13; i += 1) {
      app.ticker.tick(25);
      const scale = root.scale.y;
      const centerY = root.position.y + coinContainer.y * scale;
      const topY = centerY - coinRadius * scale;
      const bottomY = centerY + coinRadius * scale;
      expect(topY).toBeGreaterThanOrEqual(0);
      expect(bottomY).toBeLessThanOrEqual(220);
    }

    for (let i = 0; i < 30; i += 1) {
      app.ticker.tick(50);
    }
    await handle.promise;

    presenter.destroy();
    stage.destroy();
  });

  it("relayouts mounted scene on stage resize while idle and restores pose via syncStage", async () => {
    const stageEl = makeStageElement(356, 220);
    const stage = new PixiStage(stageEl);
    await stage.init();
    const app = getLastMockApp()!;
    app.screen = { width: 356, height: 220 };

    const presenter = new PixiCoinPresenter(stage);
    presenter.syncStage("tails");

    const root = app.stage.children[0]!;
    expect(root.position.x).toBeCloseTo(178, 6);
    expect(root.position.y).toBeCloseTo(220 * 0.56, 6);
    expect(normalizeAngle(presenter.currentAngle)).toBeCloseTo(Math.PI, 10);

    // Resize stage while idle -> coin re-centers and re-scales immediately.
    app.screen = { width: 800, height: 500 };
    app.renderer.emit("resize");

    expect(root.position.x).toBeCloseTo(400, 6);
    expect(root.position.y).toBeCloseTo(500 * 0.56, 6);
    expect(root.scale.x).toBeCloseTo(1.25, 6);

    presenter.destroy();
    stage.destroy();
  });
});
