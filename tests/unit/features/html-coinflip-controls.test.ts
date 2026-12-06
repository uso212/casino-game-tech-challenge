import { afterEach, describe, expect, it, vi } from "vitest";

import type { RoundEvent, RoundState } from "../../../src/contracts/index.ts";
import {
  createInitialRoundState,
  roundReducer,
} from "../../../src/domain/index.ts";
import { HtmlCoinflipControls } from "../../../src/features/coinflip/HtmlCoinflipControls.ts";

interface StubElement {
  hidden: boolean;
  disabled: boolean;
  checked: boolean;
  textContent: string | null;
  value: string;
  valueAsNumber: number;
  validity: { valid: boolean };
  dataset: Record<string, string>;
  attributes: Record<string, string>;
  listeners: Record<string, Array<() => void>>;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, fn: () => void): void;
  click(): void;
}

function makeStubElement(initialValue = ""): StubElement {
  return {
    hidden: false,
    disabled: false,
    checked: false,
    textContent: "",
    value: initialValue,
    valueAsNumber: Number(initialValue || 1),
    validity: { valid: true },
    dataset: {},
    attributes: {},
    listeners: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    addEventListener(type, fn) {
      (this.listeners[type] ??= []).push(fn);
    },
    click() {
      for (const fn of this.listeners.click ?? []) fn();
    },
  };
}

describe("HtmlCoinflipControls", () => {
  const originalDocument = globalThis.document;

  afterEach(() => {
    globalThis.document = originalDocument;
  });

  it("shows Retry and dispatches RETRY_QUOTE on quote failure, and TAKEOVER_REQUESTED on recovery failure", () => {
    const elements: Record<string, StubElement> = {
      "pick-heads": makeStubElement(),
      "pick-tails": makeStubElement(),
      bet: makeStubElement("5"),
      flip: makeStubElement(),
      turbo: makeStubElement(),
      takeover: makeStubElement(),
      balance: makeStubElement(),
      quote: makeStubElement(),
      result: makeStubElement(),
      "round-status": makeStubElement(),
    };

    globalThis.document = {
      getElementById: (id: string) => elements[id] ?? null,
      querySelectorAll: () => [],
    } as unknown as Document;

    let currentState: RoundState = {
      ...createInitialRoundState({ bet: 5 }),
      phase: "Idle",
      balance: 100,
      quote: null,
      pendingQuoteReqId: null,
      lastError: { code: "INTERNAL", message: "Quote service unavailable" },
    };
    const dispatched: RoundEvent[] = [];
    const controls = new HtmlCoinflipControls(
      {
        getState: () => currentState,
        subscribe: () => () => undefined,
        dispatch: (event: RoundEvent) => {
          dispatched.push(event);
        },
      },
      { now: () => 0, setTimeout: vi.fn(), clearTimeout: vi.fn() } as never,
    );

    controls.render(currentState);
    expect(elements.takeover.hidden).toBe(false);
    expect(elements.takeover.disabled).toBe(false);
    expect(elements.takeover.textContent).toBe("Retry");
    expect(elements.flip.disabled).toBe(true);

    elements.takeover.click();
    expect(dispatched).toEqual([{ type: "RETRY_QUOTE" }]);

    currentState = {
      ...currentState,
      phase: "Recovering",
      pendingReqId: null,
      lastError: { code: "INTERNAL", message: "Unable to confirm" },
    };
    controls.render(currentState);
    expect(elements.takeover.hidden).toBe(false);
    expect(elements.takeover.textContent).toBe("Retry");

    elements.takeover.click();
    expect(dispatched).toEqual([
      { type: "RETRY_QUOTE" },
      { type: "TAKEOVER_REQUESTED" },
    ]);

    controls.destroy();
  });

  it("keeps repriceNotice visible in status after ACKED_RECEIVED clears prior recovery error", () => {
    const elements: Record<string, StubElement> = {
      "pick-heads": makeStubElement(),
      "pick-tails": makeStubElement(),
      bet: makeStubElement("5"),
      flip: makeStubElement(),
      turbo: makeStubElement(),
      takeover: makeStubElement(),
      balance: makeStubElement(),
      quote: makeStubElement(),
      result: makeStubElement(),
      "round-status": makeStubElement(),
    };

    globalThis.document = {
      getElementById: (id: string) => elements[id] ?? null,
      querySelectorAll: () => [],
    } as unknown as Document;

    const acknowledging: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Acknowledging",
      balance: 95,
      connectionGeneration: 1,
      requestGeneration: 4,
      pendingReqId: "ack-1-4",
      activeRound: {
        id: "r-reprice",
        pick: "heads",
        bet: 5,
        multiplier: 1.92,
        outcome: "heads",
        result: "win",
        payout: 9.6,
        state: "pending_ack",
      },
      repriceNotice: { from: 1.98, to: 1.92 },
      ackRecoveryRoundId: "r-reprice",
      ackRecoveryAttempts: 1,
      lastError: { code: "INTERNAL", message: "Request timed out" },
    };

    const [settled] = roundReducer(acknowledging, {
      type: "ACKED_RECEIVED",
      reqId: "ack-1-4",
      roundId: "r-reprice",
      balance: 104.6,
      connectionGeneration: 1,
      requestGeneration: 4,
    });

    const controls = new HtmlCoinflipControls(
      {
        getState: () => settled,
        subscribe: () => () => undefined,
        dispatch: () => undefined,
      },
      { now: () => 0, setTimeout: vi.fn(), clearTimeout: vi.fn() } as never,
    );

    controls.render(settled);
    expect(elements["round-status"].textContent).toBe(
      "Multiplier changed from 1.98x to 1.92x",
    );

    controls.destroy();
  });

  it("keeps Flip disabled until stageReady is true even when balance and quote are present", () => {
    const elements: Record<string, StubElement> = {
      "pick-heads": makeStubElement(),
      "pick-tails": makeStubElement(),
      bet: makeStubElement("5"),
      flip: makeStubElement(),
      turbo: makeStubElement(),
      takeover: makeStubElement(),
      balance: makeStubElement(),
      quote: makeStubElement(),
      result: makeStubElement(),
      "round-status": makeStubElement(),
    };

    globalThis.document = {
      getElementById: (id: string) => elements[id] ?? null,
      querySelectorAll: () => [],
    } as unknown as Document;

    const readyState: RoundState = {
      ...createInitialRoundState({ bet: 5 }),
      phase: "Idle",
      balance: 100,
      quote: {
        quoteId: "q-1",
        bet: 5,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:05:00.000Z",
        betGeneration: 0,
      },
    };

    const controls = new HtmlCoinflipControls(
      {
        getState: () => readyState,
        subscribe: () => () => undefined,
        dispatch: () => undefined,
      },
      { now: () => 0, setTimeout: vi.fn(), clearTimeout: vi.fn() } as never,
    );

    controls.render(readyState, false);
    expect(elements.flip.disabled).toBe(true);

    controls.render(readyState, true);
    expect(elements.flip.disabled).toBe(false);

    controls.destroy();
  });
});
