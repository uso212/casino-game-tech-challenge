import { afterEach, describe, expect, it, vi } from "vitest";

import type { RoundEvent, RoundState } from "../../../src/contracts/index.ts";
import { createInitialRoundState } from "../../../src/domain/index.ts";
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
});
