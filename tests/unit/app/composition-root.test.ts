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
  TextPresenter: class MockPresenter {
    presentFlip() {
      return { promise: Promise.resolve(), cancel: vi.fn() };
    }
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
});
