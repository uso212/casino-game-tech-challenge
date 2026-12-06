import { afterEach, describe, expect, it, vi } from "vitest";

import type { RoundState, RoundStore } from "../../../src/contracts/index.ts";

let capturedStore: RoundStore | null = null;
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
