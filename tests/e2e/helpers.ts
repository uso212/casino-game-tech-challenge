import { expect, type Page, type WebSocketRoute } from "@playwright/test";

import type {
  ClientMessage,
  ServerMessage,
} from "../../src/contracts/index.ts";
import probe from "../fixtures/mock-probe.json" with { type: "json" };

export interface MockSocketSession {
  readonly sent: ClientMessage[];
  readonly received: ServerMessage[];
  sendPush(message: ServerMessage): void;
  close(options?: { code?: number; reason?: string }): void;
}

export type MockMessageHandler = (
  request: ClientMessage,
  helpers: {
    socket: WebSocketRoute;
    defaultReply: ServerMessage;
    connectionIndex: number;
    send(message: ServerMessage): void;
  },
) => void | Promise<void>;

export function attachErrorListeners(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push(`console.error: ${msg.text()}`);
    }
  });
  return errors;
}

export function buildDefaultReply(request: ClientMessage): ServerMessage {
  const { welcome, balance, open_round, pong, quote, round, acked } =
    probe.messages;
  const replies = {
    hello: welcome,
    get_balance: balance,
    get_open_round: open_round,
    ping: pong,
    get_quote: {
      ...quote,
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    },
    place_round: round,
    ack_round: acked,
  };
  return (
    request.type === "get_quote"
      ? { ...replies.get_quote, reqId: request.reqId, bet: request.bet }
      : { ...replies[request.type], reqId: request.reqId }
  ) as ServerMessage;
}

export async function installMockSocket(
  page: Page,
  onMessage?: MockMessageHandler,
): Promise<MockSocketSession> {
  const sent: ClientMessage[] = [];
  const received: ServerMessage[] = [];
  let activeSocket: WebSocketRoute | null = null;
  let connectionIndex = 0;

  await page.routeWebSocket("**/games/coinflip*", (socket) => {
    const currentConnection = ++connectionIndex;
    activeSocket = socket;

    const send = (message: ServerMessage): void => {
      received.push(message);
      socket.send(JSON.stringify(message));
    };

    socket.onMessage(async (payload) => {
      const request: ClientMessage = JSON.parse(String(payload));
      sent.push(request);
      const defaultReply = buildDefaultReply(request);
      if (onMessage) {
        await onMessage(request, {
          socket,
          defaultReply,
          connectionIndex: currentConnection,
          send,
        });
      } else {
        send(defaultReply);
      }
    });
  });

  return {
    sent,
    received,
    sendPush(message: ServerMessage) {
      if (!activeSocket) {
        throw new Error("No active mock WebSocket connection");
      }
      received.push(message);
      activeSocket.send(JSON.stringify(message));
    },
    close(options?: { code?: number; reason?: string }) {
      if (!activeSocket) {
        throw new Error("No active mock WebSocket connection");
      }
      void activeSocket.close(options);
    },
  };
}

export async function assertLayoutInvariants(page: Page): Promise<void> {
  const canvas = page.locator("#pixi-container canvas");
  await expect(canvas).toBeVisible();
  const canvasBox = await canvas.boundingBox();
  expect(canvasBox).not.toBeNull();
  expect(canvasBox!.width).toBeGreaterThan(0);
  expect(canvasBox!.height).toBeGreaterThan(0);

  const metrics = await page.evaluate(() => {
    const selectors = [
      "#pick-heads",
      "#pick-tails",
      "#bet",
      '[data-bet="1"]',
      '[data-bet="25"]',
      '[data-bet="150"]',
      "#flip",
      ".toggle",
      "#mute",
    ];
    const boxes = selectors.map((selector) => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`Missing control ${selector}`);
      const rect = el.getBoundingClientRect();
      return {
        selector,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        reachable: el.contains(
          document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          ),
        ),
      };
    });
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      boxes,
    };
  });

  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);

  for (const box of metrics.boxes) {
    expect(box.width, `${box.selector} width >= 44`).toBeGreaterThanOrEqual(44);
    expect(box.height, `${box.selector} height >= 44`).toBeGreaterThanOrEqual(
      44,
    );
    expect(box.left, `${box.selector} left >= 0`).toBeGreaterThanOrEqual(0);
    expect(box.top, `${box.selector} top >= 0`).toBeGreaterThanOrEqual(0);
    expect(
      box.bottom,
      `${box.selector} bottom <= viewport`,
    ).toBeLessThanOrEqual(metrics.innerHeight);
    expect(box.reachable, `${box.selector} center is reachable`).toBe(true);
    expect(box.right, `${box.selector} right <= viewport`).toBeLessThanOrEqual(
      metrics.innerWidth + 1,
    );
  }

  for (let i = 0; i < metrics.boxes.length; i++) {
    for (let j = i + 1; j < metrics.boxes.length; j++) {
      const a = metrics.boxes[i]!;
      const b = metrics.boxes[j]!;
      const overlaps =
        a.left < b.right - 1 &&
        a.right > b.left + 1 &&
        a.top < b.bottom - 1 &&
        a.bottom > b.top + 1;
      expect(
        overlaps,
        `Controls ${a.selector} and ${b.selector} should not overlap`,
      ).toBe(false);
    }
  }
}
