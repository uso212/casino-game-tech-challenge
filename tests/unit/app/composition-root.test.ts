import { afterEach, describe, expect, it, vi } from "vitest";

import type { RoundState, RoundStore } from "../../../src/contracts/index.ts";

let capturedStore: RoundStore | null = null;
let capturedPresenterOptions: {
  onStateChange?: (visualState: string) => void;
} | null = null;
const renderedStates: RoundState[] = [];

vi.mock("pixi.js", () => ({
  Application: class MockApplication {
    canvas = {};
    init = vi.fn().mockResolvedValue(undefined);
    destroy = vi.fn();
  },
}));

vi.mock("../../../src/features/coinflip/index.ts", () => ({
  HtmlCoinflipControls: class MockControls {
    constructor(store: RoundStore) {
      capturedStore = store;
    }
    render(state: RoundState): void {
      renderedStates.push(state);
    }
    destroy(): void {}
  },
  PixiCoinPresenter: class MockPresenter {
    constructor(
      _stage: unknown,
      options?: { onStateChange?: (visualState: string) => void },
    ) {
      capturedPresenterOptions = options ?? null;
    }
    presentFlip() {
      return { promise: Promise.resolve(), cancel: vi.fn() };
    }
    syncStage(): void {}
    skip(): void {}
    destroy(): void {}
  },
  HtmlLoadingBar: class MockLoadingBar {
    markRendererReady(): void {}
    markWelcomeReceived(): void {}
    markReady(): void {}
    destroy(): void {}
  },
  TextPresenter: class MockPresenter {
    presentFlip() {
      return { promise: Promise.resolve(), cancel: vi.fn() };
    }
    syncStage(): void {}
    skip(): void {}
    destroy(): void {}
  },
}));

class FakeWebSocket extends EventTarget {
  static readonly OPEN = 1;
  static readonly instances: FakeWebSocket[] = [];
  readonly readyState = FakeWebSocket.OPEN;
  readonly sent: Array<Record<string, unknown>> = [];
  readonly close = vi.fn();

  constructor(readonly url: URL) {
    super();
    FakeWebSocket.instances.push(this);
  }

  send(payload: string): void {
    this.sent.push(JSON.parse(payload) as Record<string, unknown>);
  }

  receive(message: Record<string, unknown>): void {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(message) }),
    );
  }
}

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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  FakeWebSocket.instances.length = 0;
  capturedStore = null;
  capturedPresenterOptions = null;
  renderedStates.length = 0;
});

describe("CompositionRoot quote debouncing and fencing", () => {
  it("routes quote_debounce through the reducer and fences out-of-order quote replies after quote_changed", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("window", {
      location: { href: "https://game.test/?userId=alice" },
      sessionStorage: createStorageStub(),
      devicePixelRatio: 1,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const { CompositionRoot } =
      await import("../../../src/app/CompositionRoot.ts");
    const stageElement = { appendChild: vi.fn() } as unknown as HTMLElement;
    const coinStageElement = {} as HTMLElement;
    const root = new CompositionRoot({ stageElement, coinStageElement });

    const startPromise = root.start();
    const ws = FakeWebSocket.instances[0];
    expect(ws).toBeDefined();

    ws.dispatchEvent(new Event("open"));
    const helloMsg = ws.sent.find((m) => m.type === "hello");
    expect(helloMsg).toBeDefined();

    ws.receive({
      type: "welcome",
      reqId: helloMsg!.reqId,
      sessionId: "sess-1",
      gameId: "coinflip",
      userId: "alice",
      balance: 100,
      openRound: null,
      resumed: false,
    });

    const initialQuoteReq = ws.sent.find((m) => m.type === "get_quote");
    expect(initialQuoteReq?.reqId).toBe("quote-0-0-1");

    ws.receive({
      type: "quote",
      reqId: initialQuoteReq!.reqId,
      quoteId: "q-initial",
      bet: 1,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
    });

    // Change bet -> starts 150ms quote_debounce timer
    capturedStore!.dispatch({ type: "SET_BET", bet: 5 });
    expect(ws.sent.filter((m) => m.type === "get_quote")).toHaveLength(1);

    vi.advanceTimersByTime(150);
    const quoteMsgsAfterDebounce = ws.sent.filter(
      (m) => m.type === "get_quote",
    );
    expect(quoteMsgsAfterDebounce).toHaveLength(2);
    const debouncedReqId = quoteMsgsAfterDebounce[1]!.reqId as string;
    expect(debouncedReqId).toBe("quote-0-1-2");

    // quote_changed arrives before debounced reply -> queues refresh, keeping 1 get_quote in flight
    ws.receive({
      type: "quote_changed",
      quoteId: "q-other",
      bet: 5,
      multiplier: 1.94,
    });
    expect(ws.sent.filter((m) => m.type === "get_quote")).toHaveLength(2);
    expect(capturedStore!.getState().quoteRefreshQueued).toBe(true);
    expect(capturedStore!.getState().pendingQuoteReqId).toBe(debouncedReqId);

    // Reply for quote-0-1-2 triggers the queued refresh quote-0-1-3
    ws.receive({
      type: "quote",
      reqId: debouncedReqId,
      quoteId: "q-stale",
      bet: 5,
      multiplier: 1.9,
      expiresAt: "2026-12-06T00:05:00.000Z",
    });
    const quoteMsgsAfterQueued = ws.sent.filter((m) => m.type === "get_quote");
    expect(quoteMsgsAfterQueued).toHaveLength(3);
    const latestReqId = quoteMsgsAfterQueued[2]!.reqId as string;
    expect(latestReqId).toBe("quote-0-1-3");
    expect(capturedStore!.getState().quote).toBeNull();
    expect(capturedStore!.getState().pendingQuoteReqId).toBe(latestReqId);

    // Matching reply for quote-0-1-3 is accepted
    ws.receive({
      type: "quote",
      reqId: latestReqId,
      quoteId: "q-fresh",
      bet: 5,
      multiplier: 1.94,
      expiresAt: "2026-12-06T00:05:00.000Z",
    });
    expect(capturedStore!.getState().quote?.quoteId).toBe("q-fresh");
    expect(capturedStore!.getState().pendingQuoteReqId).toBeNull();

    await startPromise;
    root.destroy();
  });

  it("ignores delayed recovery balance replies after a newer ACKED_RECEIVED settlement", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("window", {
      location: { href: "https://game.test/?userId=alice" },
      sessionStorage: createStorageStub(),
      devicePixelRatio: 1,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const { CompositionRoot } =
      await import("../../../src/app/CompositionRoot.ts");
    const stageElement = { appendChild: vi.fn() } as unknown as HTMLElement;
    const coinStageElement = {} as HTMLElement;
    const root = new CompositionRoot({ stageElement, coinStageElement });

    const startPromise = root.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.dispatchEvent(new Event("open"));

    const helloMsg = ws.sent.find((m) => m.type === "hello")!;
    ws.receive({
      type: "welcome",
      reqId: helloMsg.reqId,
      sessionId: "sess-1",
      gameId: "coinflip",
      userId: "alice",
      balance: 100,
      openRound: null,
      resumed: false,
    });

    const q1 = ws.sent.find((m) => m.type === "get_quote")!;
    ws.receive({
      type: "quote",
      reqId: q1.reqId,
      quoteId: "q-1",
      bet: 1,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
    });

    // Trigger ROUND_OPEN recovery so get_open_round -> null issues get_balance
    capturedStore!.dispatch({
      type: "FLIP_REQUESTED",
      nowMs: Date.parse("2026-12-06T00:00:00.000Z"),
    });
    const place1 = ws.sent.find((m) => m.type === "place_round")!;
    ws.receive({
      type: "error",
      reqId: place1.reqId,
      code: "ROUND_OPEN",
      message: "Round already open",
    });

    const openRoundReq = ws.sent.find((m) => m.type === "get_open_round")!;
    ws.receive({
      type: "open_round",
      reqId: openRoundReq.reqId,
      round: null,
    });

    const balanceReq = ws.sent.find((m) => m.type === "get_balance")!;
    expect(balanceReq).toBeDefined();

    // Complete a newer round settlement before the recovery get_balance replies
    const q2 = ws.sent.filter((m) => m.type === "get_quote").at(-1)!;
    ws.receive({
      type: "quote",
      reqId: q2.reqId,
      quoteId: "q-2",
      bet: 1,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
    });

    capturedStore!.dispatch({
      type: "FLIP_REQUESTED",
      nowMs: Date.parse("2026-12-06T00:00:00.000Z"),
    });
    const place2 = ws.sent.filter((m) => m.type === "place_round").at(-1)!;
    ws.receive({
      type: "round",
      reqId: place2.reqId,
      round: {
        id: "round-new",
        bet: 1,
        pick: "heads",
        result: "heads",
        multiplier: 1.95,
        payout: 1.95,
        state: "open",
        createdAt: "2026-12-06T00:00:00.000Z",
      },
    });

    await vi.advanceTimersByTimeAsync(0);
    const ackReq = ws.sent.find((m) => m.type === "ack_round")!;
    ws.receive({
      type: "acked",
      reqId: ackReq.reqId,
      roundId: "round-new",
      balance: 100.95,
    });
    expect(capturedStore!.getState().balance).toBe(100.95);

    // Delayed recovery balance reply from earlier requestGeneration must be ignored
    ws.receive({
      type: "balance",
      reqId: balanceReq.reqId,
      balance: 100,
    });
    expect(capturedStore!.getState().balance).toBe(100.95);

    // Unsolicited balance_changed push still applies
    ws.receive({
      type: "balance_changed",
      balance: 105,
    });
    expect(capturedStore!.getState().balance).toBe(105);

    await startPromise;
    root.destroy();
  });

  it("escalates dropped get_quote after 8000ms quote_deadline and recovers on reconnect + bet change", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("window", {
      location: { href: "https://game.test/?userId=alice" },
      sessionStorage: createStorageStub(),
      devicePixelRatio: 1,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const { CompositionRoot } =
      await import("../../../src/app/CompositionRoot.ts");
    const stageElement = { appendChild: vi.fn() } as unknown as HTMLElement;
    const coinStageElement = {} as HTMLElement;
    const root = new CompositionRoot({ stageElement, coinStageElement });
    const startPromise = root.start();

    const ws1 = FakeWebSocket.instances[0]!;
    ws1.dispatchEvent(new Event("open"));
    const hello1 = ws1.sent.find((m) => m.type === "hello")!;
    ws1.receive({
      type: "welcome",
      reqId: hello1.reqId,
      sessionId: "sess-qt",
      gameId: "coinflip",
      userId: "alice",
      balance: 100,
      openRound: null,
      resumed: false,
    });

    const droppedQuote = ws1.sent.find((m) => m.type === "get_quote")!;
    expect(capturedStore!.getState().pendingQuoteReqId).toBe(
      droppedQuote.reqId,
    );

    // Advance 8000ms -> quote_deadline fires -> escalates to Recovering + reconnect_backoff
    await vi.advanceTimersByTimeAsync(8000);
    expect(capturedStore!.getState().phase).toBe("Recovering");
    expect(capturedStore!.getState().connectionGeneration).toBe(1);
    expect(capturedStore!.getState().pendingQuoteReqId).toBeNull();
    expect(capturedStore!.getState().lastError).toEqual({
      code: "INTERNAL",
      message: "Quote timed out",
    });

    // Advance reconnect backoff (1000ms) -> opens second WebSocket
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    const ws2 = FakeWebSocket.instances[1]!;
    ws2.dispatchEvent(new Event("open"));
    const hello2 = ws2.sent.find((m) => m.type === "hello")!;
    ws2.receive({
      type: "welcome",
      reqId: hello2.reqId,
      sessionId: "sess-qt",
      gameId: "coinflip",
      userId: "alice",
      balance: 100,
      openRound: null,
      resumed: true,
    });

    // Bet change after reconnect resolves cleanly with fresh quote
    capturedStore!.dispatch({ type: "SET_BET", bet: 5 });
    await vi.advanceTimersByTimeAsync(150);
    const qInitial = ws2.sent.filter((m) => m.type === "get_quote").at(0)!;
    ws2.receive({
      type: "quote",
      reqId: qInitial.reqId,
      quoteId: "q-old",
      bet: 1,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
    });
    const qNew = ws2.sent.filter((m) => m.type === "get_quote").at(-1)!;
    expect(qNew.bet).toBe(5);
    ws2.receive({
      type: "quote",
      reqId: qNew.reqId,
      quoteId: "q-new",
      bet: 5,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
    });
    expect(capturedStore!.getState().quote?.quoteId).toBe("q-new");
    expect(capturedStore!.getState().pendingQuoteReqId).toBeNull();

    await startPromise;
    root.destroy();
  });
});

describe("CompositionRoot M2 heartbeat, visibility, backoff and drop windows", () => {
  function setupEnvironment(options?: { hidden?: boolean }) {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("window", {
      location: { href: "https://game.test/?userId=alice" },
      sessionStorage: createStorageStub(),
      devicePixelRatio: 1,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const doc = Object.assign(new EventTarget(), {
      hidden: options?.hidden ?? false,
    });
    vi.stubGlobal("document", doc);
    return { doc };
  }

  function sendWelcome(
    ws: FakeWebSocket,
    overrides: Record<string, unknown> = {},
  ) {
    const hello = ws.sent.find((m) => m.type === "hello")!;
    ws.receive({
      type: "welcome",
      reqId: hello.reqId,
      sessionId: "sess-m2",
      gameId: "coinflip",
      userId: "alice",
      balance: 100,
      openRound: null,
      resumed: false,
      ...overrides,
    });
  }

  function sendQuote(ws: FakeWebSocket, quoteId = "q-1", bet = 1) {
    const quoteReq = ws.sent.filter((m) => m.type === "get_quote").at(-1)!;
    ws.receive({
      type: "quote",
      reqId: quoteReq.reqId,
      quoteId,
      bet,
      multiplier: 1.95,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
  }

  it("runs 10s heartbeat ping, resets liveness on any inbound frame, and escalates after 5s pong timeout", async () => {
    setupEnvironment();
    const { CompositionRoot } =
      await import("../../../src/app/CompositionRoot.ts");
    const root = new CompositionRoot({
      stageElement: { appendChild: vi.fn() } as unknown as HTMLElement,
      coinStageElement: {} as HTMLElement,
      random: () => 0.5,
    });

    const startPromise = root.start();
    const ws1 = FakeWebSocket.instances[0]!;
    ws1.dispatchEvent(new Event("open"));
    sendWelcome(ws1);
    sendQuote(ws1);

    // 9_999ms -> no ping yet
    await vi.advanceTimersByTimeAsync(9_999);
    expect(ws1.sent.filter((m) => m.type === "ping")).toHaveLength(0);

    // +1ms (10_000ms) -> ping sent
    await vi.advanceTimersByTimeAsync(1);
    expect(ws1.sent.filter((m) => m.type === "ping")).toHaveLength(1);

    // Any inbound frame (not just pong) cancels heartbeat_pong and resets 10s heartbeat_ping
    await vi.advanceTimersByTimeAsync(3_000);
    ws1.receive({ type: "balance_changed", balance: 101 });

    // Advancing 4_000ms (past original 5_000ms pong deadline) does NOT timeout
    await vi.advanceTimersByTimeAsync(4_000);
    expect(ws1.close).not.toHaveBeenCalled();
    expect(capturedStore!.getState().phase).toBe("Idle");

    // Remaining 6_000ms of new 10_000ms ping window triggers second ping
    await vi.advanceTimersByTimeAsync(6_000);
    expect(ws1.sent.filter((m) => m.type === "ping")).toHaveLength(2);

    // No inbound frame for 5_000ms -> heartbeat_pong expires -> closes socket & escalates to Recovering
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ws1.close).toHaveBeenCalledOnce();
    expect(capturedStore!.getState().phase).toBe("Recovering");
    expect(capturedStore!.getState().connectionGeneration).toBe(1);

    // Backoff attempt 0 with random=0.5 -> 250ms
    await vi.advanceTimersByTimeAsync(250);
    expect(FakeWebSocket.instances).toHaveLength(2);

    await startPromise;
    root.destroy();
  });

  it("suspends heartbeat and reconnect timers while document.hidden and grants foreground grace", async () => {
    const { doc } = setupEnvironment();
    const { CompositionRoot } =
      await import("../../../src/app/CompositionRoot.ts");
    const root = new CompositionRoot({
      stageElement: { appendChild: vi.fn() } as unknown as HTMLElement,
      coinStageElement: {} as HTMLElement,
      random: () => 0.5,
    });

    const startPromise = root.start();
    const ws1 = FakeWebSocket.instances[0]!;
    ws1.dispatchEvent(new Event("open"));
    sendWelcome(ws1);
    sendQuote(ws1);

    // Hide document after 5s -> suspends heartbeat_ping
    await vi.advanceTimersByTimeAsync(5_000);
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));

    await vi.advanceTimersByTimeAsync(30_000);
    expect(ws1.sent.filter((m) => m.type === "ping")).toHaveLength(0);

    // Foreground -> grants 2_000ms grace window before resuming heartbeat check
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(1_999);
    expect(ws1.sent.filter((m) => m.type === "ping")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(ws1.sent.filter((m) => m.type === "ping")).toHaveLength(1);

    // Reply with pong, then disconnect while hidden -> suspends reconnect_backoff
    const pingMsg = ws1.sent.filter((m) => m.type === "ping").at(-1)!;
    ws1.receive({ type: "pong", reqId: pingMsg.reqId });

    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    ws1.dispatchEvent(
      Object.assign(new Event("close"), {
        code: 1011,
        reason: "drop",
        wasClean: false,
      }),
    );
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeWebSocket.instances).toHaveLength(1);

    // Foreground -> reconnect resumes after grace window
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(FakeWebSocket.instances).toHaveLength(2);

    await startPromise;
    root.destroy();
  });

  it("applies full-jitter exponential backoff bounds, resets attempt on welcome, and stops on terminal close codes", async () => {
    setupEnvironment();
    const { CompositionRoot, computeBackoffDelayMs } =
      await import("../../../src/app/CompositionRoot.ts");

    for (let attempt = 0; attempt <= 8; attempt += 1) {
      const cap = Math.min(15_000, 500 * 2 ** attempt);
      expect(computeBackoffDelayMs(attempt, () => 0)).toBe(0);
      expect(computeBackoffDelayMs(attempt, () => 0.999999)).toBeLessThan(cap);
    }

    const root = new CompositionRoot({
      stageElement: { appendChild: vi.fn() } as unknown as HTMLElement,
      coinStageElement: {} as HTMLElement,
      random: () => 0.5,
    });
    const startPromise = root.start();

    // Attempt 0: 0.5 * 500 = 250ms
    FakeWebSocket.instances[0]!.dispatchEvent(
      Object.assign(new Event("close"), {
        code: 1011,
        reason: "err",
        wasClean: false,
      }),
    );
    await vi.advanceTimersByTimeAsync(249);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(2);

    // Attempt 1 (without welcome): 0.5 * 1000 = 500ms
    FakeWebSocket.instances[1]!.dispatchEvent(
      Object.assign(new Event("close"), {
        code: 1011,
        reason: "err",
        wasClean: false,
      }),
    );
    await vi.advanceTimersByTimeAsync(499);
    expect(FakeWebSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(3);

    // Welcome resets attempt counter back to 0
    const ws3 = FakeWebSocket.instances[2]!;
    ws3.dispatchEvent(new Event("open"));
    sendWelcome(ws3);

    ws3.dispatchEvent(
      Object.assign(new Event("close"), {
        code: 1011,
        reason: "err",
        wasClean: false,
      }),
    );
    await vi.advanceTimersByTimeAsync(250);
    expect(FakeWebSocket.instances).toHaveLength(4);

    // Terminal close codes 4001, 4004, 4009 stop auto-reconnecting
    for (const code of [4001, 4004, 4009] as const) {
      const current = FakeWebSocket.instances.at(-1)!;
      const countBefore = FakeWebSocket.instances.length;
      current.dispatchEvent(
        Object.assign(new Event("close"), {
          code,
          reason: "terminal",
          wasClean: true,
        }),
      );
      await vi.advanceTimersByTimeAsync(60_000);
      expect(FakeWebSocket.instances).toHaveLength(countBefore);
      if (code === 4009) {
        expect(capturedStore!.getState().sessionReplaced).toBe(true);
      } else {
        expect(capturedStore!.getState().lastError?.message).toContain(
          String(code),
        );
        expect(capturedStore!.getState().sessionId).toBeNull();
        expect(window.sessionStorage.length).toBe(0);
      }

      // Manual takeover recovers
      capturedStore!.dispatch({ type: "TAKEOVER_REQUESTED" });
      expect(FakeWebSocket.instances).toHaveLength(countBefore + 1);
      const nextWs = FakeWebSocket.instances.at(-1)!;
      nextWs.dispatchEvent(new Event("open"));
      sendWelcome(nextWs);
    }

    await startPromise;
    root.destroy();
  });

  it("reconciles drop window 1 (between place_round server write and browser delivery) with 1 outbound place_round", async () => {
    setupEnvironment();
    const { CompositionRoot } =
      await import("../../../src/app/CompositionRoot.ts");
    const root = new CompositionRoot({
      stageElement: { appendChild: vi.fn() } as unknown as HTMLElement,
      coinStageElement: {} as HTMLElement,
      random: () => 0.5,
    });

    const startPromise = root.start();
    const ws1 = FakeWebSocket.instances[0]!;
    ws1.dispatchEvent(new Event("open"));
    sendWelcome(ws1);
    sendQuote(ws1);

    capturedStore!.dispatch({
      type: "FLIP_REQUESTED",
      nowMs: Date.now(),
    });
    expect(ws1.sent.filter((m) => m.type === "place_round")).toHaveLength(1);

    // Drop before `round` reply arrives -> 8000ms mutation_deadline -> Recovering + reconnect
    await vi.advanceTimersByTimeAsync(8_000);
    expect(capturedStore!.getState().phase).toBe("Recovering");

    await vi.advanceTimersByTimeAsync(250);
    const ws2 = FakeWebSocket.instances[1]!;
    ws2.dispatchEvent(new Event("open"));
    sendWelcome(ws2, {
      resumed: true,
      balance: 99,
      openRound: {
        id: "r-drop-1",
        bet: 1,
        pick: "heads",
        result: "heads",
        multiplier: 1.95,
        payout: 1.95,
        state: "open",
        createdAt: "2026-12-06T00:00:00.000Z",
      },
    });

    expect(capturedStore!.getState().phase).toBe("Presenting");
    await vi.advanceTimersByTimeAsync(0);
    const ackMsg = ws2.sent.find((m) => m.type === "ack_round")!;
    expect(ackMsg).toBeDefined();
    ws2.receive({
      type: "acked",
      reqId: ackMsg.reqId,
      roundId: "r-drop-1",
      balance: 100.95,
    });

    expect(capturedStore!.getState().phase).toBe("Settled");
    expect(capturedStore!.getState().balance).toBe(100.95);
    const totalPlaceRound = FakeWebSocket.instances.reduce(
      (sum, ws) => sum + ws.sent.filter((m) => m.type === "place_round").length,
      0,
    );
    expect(totalPlaceRound).toBe(1);

    await startPromise;
    root.destroy();
  });

  it("reconciles drop window 2 (between ack_round and acked delivery) with 1 outbound place_round", async () => {
    setupEnvironment();
    const { CompositionRoot } =
      await import("../../../src/app/CompositionRoot.ts");
    const root = new CompositionRoot({
      stageElement: { appendChild: vi.fn() } as unknown as HTMLElement,
      coinStageElement: {} as HTMLElement,
      random: () => 0.5,
    });

    const startPromise = root.start();
    const ws1 = FakeWebSocket.instances[0]!;
    ws1.dispatchEvent(new Event("open"));
    sendWelcome(ws1);
    sendQuote(ws1);

    capturedStore!.dispatch({
      type: "FLIP_REQUESTED",
      nowMs: Date.now(),
    });
    const placeMsg = ws1.sent.find((m) => m.type === "place_round")!;
    ws1.receive({
      type: "round",
      reqId: placeMsg.reqId,
      round: {
        id: "r-drop-2",
        bet: 1,
        pick: "heads",
        result: "heads",
        multiplier: 1.95,
        payout: 1.95,
        state: "open",
        createdAt: "2026-12-06T00:00:00.000Z",
      },
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(capturedStore!.getState().phase).toBe("Acknowledging");
    expect(ws1.sent.filter((m) => m.type === "ack_round")).toHaveLength(1);

    // Drop before `acked` delivery -> socket closes 1011 -> reconnects
    ws1.dispatchEvent(
      Object.assign(new Event("close"), {
        code: 1011,
        reason: "drop",
        wasClean: false,
      }),
    );
    await vi.advanceTimersByTimeAsync(250);

    const ws2 = FakeWebSocket.instances[1]!;
    ws2.dispatchEvent(new Event("open"));
    sendWelcome(ws2, {
      resumed: true,
      balance: 100.95,
      openRound: null,
    });

    expect(capturedStore!.getState().phase).toBe("Settled");
    expect(capturedStore!.getState().balance).toBe(100.95);
    expect(capturedStore!.getState().activeRound?.state).toBe("acked");
    const totalPlaceRound = FakeWebSocket.instances.reduce(
      (sum, ws) => sum + ws.sent.filter((m) => m.type === "place_round").length,
      0,
    );
    expect(totalPlaceRound).toBe(1);

    await startPromise;
    root.destroy();
  });

  it("closes old socket, suspends backoff on visibilitychange, and resumes reconnect after QUOTE_TIMEOUT and REQUEST_TIMEOUT", async () => {
    const { doc } = setupEnvironment();
    const { CompositionRoot } =
      await import("../../../src/app/CompositionRoot.ts");
    const root = new CompositionRoot({
      stageElement: { appendChild: vi.fn() } as unknown as HTMLElement,
      coinStageElement: {} as HTMLElement,
      random: () => 0.5,
    });

    const startPromise = root.start();
    const ws1 = FakeWebSocket.instances[0]!;
    ws1.dispatchEvent(new Event("open"));
    sendWelcome(ws1);
    sendQuote(ws1);

    // 1) QUOTE_TIMEOUT -> visibilitychange (hidden then visible) during backoff
    capturedStore!.dispatch({ type: "SET_BET", bet: 5 });
    await vi.advanceTimersByTimeAsync(150);
    expect(ws1.sent.filter((m) => m.type === "get_quote")).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(8_000);
    expect(capturedStore!.getState().phase).toBe("Recovering");
    expect(capturedStore!.getState().connectionGeneration).toBe(1);
    expect(ws1.close).toHaveBeenCalledOnce();

    // Hide during 250ms backoff -> suspends reconnect_backoff without dropping it
    await vi.advanceTimersByTimeAsync(100);
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(ws1.sent.filter((m) => m.type === "ping")).toHaveLength(0);

    // Foreground -> schedules 2000ms grace reconnect and does not arm heartbeat on old socket
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(1_999);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(ws1.sent.filter((m) => m.type === "ping")).toHaveLength(0);

    // 2) REQUEST_TIMEOUT -> visibilitychange (hidden then visible) during backoff
    const ws2 = FakeWebSocket.instances[1]!;
    ws2.dispatchEvent(new Event("open"));
    sendWelcome(ws2, { resumed: true });
    sendQuote(ws2, "q-2", 5);

    capturedStore!.dispatch({
      type: "FLIP_REQUESTED",
      nowMs: Date.now(),
    });
    expect(ws2.sent.filter((m) => m.type === "place_round")).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(8_000);
    expect(capturedStore!.getState().phase).toBe("Recovering");
    expect(capturedStore!.getState().connectionGeneration).toBe(2);
    expect(ws2.close).toHaveBeenCalledOnce();

    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(ws2.sent.filter((m) => m.type === "ping")).toHaveLength(0);

    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(1_999);
    expect(FakeWebSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(3);
    expect(ws2.sent.filter((m) => m.type === "ping")).toHaveLength(0);

    await startPromise;
    root.destroy();
  });

  it("proactively refreshes expired quotes when document becomes visible", async () => {
    const { doc } = setupEnvironment({ hidden: true });
    vi.setSystemTime(new Date("2026-12-06T00:00:00.000Z"));
    const { CompositionRoot } =
      await import("../../../src/app/CompositionRoot.ts");
    const root = new CompositionRoot({
      stageElement: { appendChild: vi.fn() } as unknown as HTMLElement,
      coinStageElement: {} as HTMLElement,
    });
    const startPromise = root.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.dispatchEvent(new Event("open"));
    sendWelcome(ws);

    const quoteReq = ws.sent.filter((m) => m.type === "get_quote").at(-1)!;
    ws.receive({
      type: "quote",
      reqId: quoteReq.reqId,
      quoteId: "q-stale",
      bet: 1,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:01:00.000Z",
    });
    expect(capturedStore!.getState().quote?.quoteId).toBe("q-stale");

    // Advance system time past expiry without firing the throttled timer
    vi.setSystemTime(new Date("2026-12-06T00:02:00.000Z"));
    const quoteCountBefore = ws.sent.filter(
      (m) => m.type === "get_quote",
    ).length;

    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));

    expect(capturedStore!.getState().quote).toBeNull();
    const quoteCountAfter = ws.sent.filter(
      (m) => m.type === "get_quote",
    ).length;
    expect(quoteCountAfter).toBe(quoteCountBefore + 1);

    await startPromise;
    root.destroy();
  });

  it("plays land on landing_bounce and tier_up / tier_down when quote multiplier changes", async () => {
    setupEnvironment();
    const audio = {
      unlock: vi.fn(),
      play: vi.fn(),
      setMuted: vi.fn(),
      isMuted: vi.fn(() => false),
    };
    const { CompositionRoot } =
      await import("../../../src/app/CompositionRoot.ts");
    const root = new CompositionRoot({
      stageElement: { appendChild: vi.fn() } as unknown as HTMLElement,
      coinStageElement: {} as HTMLElement,
      audio,
    });
    const startPromise = root.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.dispatchEvent(new Event("open"));
    sendWelcome(ws);

    // Initial quote does not play tier_up / tier_down
    sendQuote(ws, "q-1", 1);
    expect(audio.play).not.toHaveBeenCalledWith("tier_up");
    expect(audio.play).not.toHaveBeenCalledWith("tier_down");

    // Higher multiplier -> tier_up
    ws.receive({
      type: "quote_changed",
      quoteId: "q-1",
      bet: 1,
      multiplier: 2.1,
    });
    expect(audio.play).toHaveBeenCalledWith("tier_up");

    // Lower multiplier -> tier_down
    ws.receive({
      type: "quote_changed",
      quoteId: "q-1",
      bet: 1,
      multiplier: 1.85,
    });
    expect(audio.play).toHaveBeenCalledWith("tier_down");

    // Landing bounce -> land
    capturedPresenterOptions?.onStateChange?.("spin");
    expect(audio.play).not.toHaveBeenCalledWith("land");
    capturedPresenterOptions?.onStateChange?.("landing_bounce");
    expect(audio.play).toHaveBeenCalledWith("land");

    await startPromise;
    root.destroy();
  });
});
