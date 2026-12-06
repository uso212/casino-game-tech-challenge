import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BrowserClockPort,
  BrowserWebSocketPort,
  SessionStorageAdapter,
} from "../../../src/engine/net/index.ts";

class FakeWebSocket extends EventTarget {
  static readonly OPEN = 1;
  static readonly instances: FakeWebSocket[] = [];
  readonly readyState = FakeWebSocket.OPEN;
  readonly send = vi.fn();
  readonly close = vi.fn();

  constructor(readonly url: URL) {
    super();
    FakeWebSocket.instances.push(this);
  }

  receive(data: unknown): void {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  disconnect(): void {
    this.dispatchEvent(
      Object.assign(new Event("close"), {
        code: 4009,
        reason: "Replaced",
        wasClean: true,
      }),
    );
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  FakeWebSocket.instances.length = 0;
});

describe("BrowserWebSocketPort", () => {
  it("tags events from replaced sockets with their original generation", () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const socket = new BrowserWebSocketPort(
      new URL("https://game.test/?ws=wss://socket.test/custom&userId=alice"),
    );
    const onOpen = vi.fn();
    const onMessage = vi.fn();
    const onClose = vi.fn();
    socket.onOpen(onOpen);
    socket.onMessage(onMessage);
    socket.onClose(onClose);

    socket.connect({
      intent: "RESUME",
      sessionId: "saved",
      connectionGeneration: 2,
    });
    const first = FakeWebSocket.instances[0];
    expect(first.url.href).toBe(
      "wss://socket.test/custom?userId=alice&sessionId=saved",
    );
    first.dispatchEvent(new Event("open"));
    socket.connect({
      intent: "TAKEOVER",
      sessionId: "saved",
      connectionGeneration: 3,
    });
    const replacement = FakeWebSocket.instances[1];
    replacement.dispatchEvent(new Event("open"));

    const reply = { type: "balance", reqId: "balance-1", balance: 100 };
    first.receive(JSON.stringify(reply));
    first.disconnect();
    replacement.receive(JSON.stringify(reply));
    expect(first.close).toHaveBeenCalledOnce();
    expect(onOpen.mock.calls).toEqual([
      [{ connectionGeneration: 2 }],
      [{ connectionGeneration: 3 }],
    ]);
    expect(onMessage.mock.calls).toEqual([
      [reply, 2],
      [reply, 3],
    ]);
    expect(onClose).toHaveBeenCalledWith({
      code: 4009,
      reason: "Replaced",
      wasClean: true,
      connectionGeneration: 2,
    });

    socket.send({ type: "ping", reqId: "ping-1" });
    expect(replacement.send).toHaveBeenCalledWith(
      '{"type":"ping","reqId":"ping-1"}',
    );
    socket.destroy();
  });

  it("defaults userId to player-1 when omitted from the URL", () => {
    const socket = new BrowserWebSocketPort(new URL("https://game.test/"));
    expect(socket.userId).toBe("player-1");
    expect(new URL(socket.endpoint).searchParams.get("userId")).toBe(
      "player-1",
    );
  });

  it("filters malformed JSON and invalid protocol frames", () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const socket = new BrowserWebSocketPort(new URL("https://game.test/"));
    const onMessage = vi.fn();
    socket.onMessage(onMessage);
    socket.connect({
      intent: "RESUME",
      sessionId: null,
      connectionGeneration: 1,
    });
    const browserSocket = FakeWebSocket.instances[0];

    browserSocket.receive("{");
    browserSocket.receive('{"type":"balance","reqId":"b-1","balance":"100"}');
    browserSocket.receive('{"type":"unknown"}');
    browserSocket.receive(new ArrayBuffer(0));
    expect(onMessage).not.toHaveBeenCalled();

    browserSocket.receive('{"type":"balance_changed","balance":42}');
    expect(onMessage).toHaveBeenCalledExactlyOnceWith(
      { type: "balance_changed", balance: 42 },
      1,
    );
    socket.destroy();
  });
});

describe("SessionStorageAdapter", () => {
  it("shares fallback values only within the same endpoint, game and user", () => {
    const unavailable = (): Storage => {
      throw new Error("Storage disabled");
    };
    const scope = ["wss://socket.test", "coinflip", "alice"] as const;
    const adapter = new SessionStorageAdapter(...scope, unavailable);
    expect(adapter.read()).toBeNull();
    adapter.write("session-1");

    expect(new SessionStorageAdapter(...scope, unavailable).read()).toBe(
      "session-1",
    );
    expect(
      new SessionStorageAdapter(
        "wss://other.test",
        "coinflip",
        "alice",
        unavailable,
      ).read(),
    ).toBeNull();
    expect(
      new SessionStorageAdapter(
        "wss://socket.test",
        "other-game",
        "alice",
        unavailable,
      ).read(),
    ).toBeNull();
    expect(
      new SessionStorageAdapter(
        "wss://socket.test",
        "coinflip",
        "bob",
        unavailable,
      ).read(),
    ).toBeNull();

    adapter.clear();
    expect(adapter.read()).toBeNull();
  });
});

describe("BrowserClockPort", () => {
  it("reads the current time and supports deterministic timeout cancellation", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    const clock = new BrowserClockPort();
    const callback = vi.fn();
    const canceled = vi.fn();
    clock.clearTimeout(clock.setTimeout(canceled, 5));
    clock.setTimeout(callback, 10);

    vi.advanceTimersByTime(9);
    expect(clock.now()).toBe(1_009);
    expect(callback).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledOnce();
    expect(canceled).not.toHaveBeenCalled();
  });
});
