import { expect, test } from "@playwright/test";

import type { ServerMessage } from "../../src/contracts/index.ts";
import probe from "../fixtures/mock-probe.json" with { type: "json" };
import { attachErrorListeners, installMockSocket } from "./helpers.ts";

test.describe("faults, recovery, repricing, turbo, and resume", () => {
  test("shows slow hint when place_round exceeds threshold and settles once", async ({
    page,
  }) => {
    const errors = attachErrorListeners(page);
    await page.clock.install();

    let releaseRound: (() => void) | null = null;
    const mock = await installMockSocket(page, (request, { defaultReply, send }) => {
      if (request.type === "place_round") {
        releaseRound = () => send(defaultReply);
        return;
      }
      send(defaultReply);
    });

    await page.goto("/");
    await expect(page.locator("#flip")).toBeEnabled();

    await page.locator("#flip").click();
    await expect
      .poll(() => mock.sent.filter((m) => m.type === "place_round").length)
      .toBe(1);

    await page.clock.runFor(2600);
    await expect(page.locator("#round-status")).toHaveText(
      "Waiting for the server…",
    );

    releaseRound!();
    await page.clock.runFor(1500);
    await expect
      .poll(() => mock.received.some((m) => m.type === "acked"))
      .toBe(true);

    await expect(page.locator("#result")).toHaveText("heads · Payout 19.5");
    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(1);
    expect(mock.sent.filter((m) => m.type === "ack_round")).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test("recovers cleanly from INTERNAL error without auto-resending place_round", async ({
    page,
  }) => {
    const errors = attachErrorListeners(page);
    let placeCount = 0;

    const mock = await installMockSocket(page, (request, { defaultReply, send }) => {
      if (request.type === "place_round") {
        placeCount += 1;
        if (placeCount === 1) {
          send({
            reqId: request.reqId,
            type: "error",
            code: "INTERNAL",
            message: "Temporary internal error",
          });
          return;
        }
      }
      send(defaultReply);
    });

    await page.goto("/");
    await expect(page.locator("#flip")).toBeEnabled();

    await page.locator("#flip").click();
    await expect(page.locator("#round-status")).toHaveText(
      "Temporary internal error",
    );
    await expect(page.locator("#flip")).toBeEnabled();
    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(1);

    await page.locator("#flip").click();
    await expect
      .poll(() => mock.received.some((m) => m.type === "acked"))
      .toBe(true);

    await expect(page.locator("#result")).toHaveText("heads · Payout 19.5");
    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(2);
    expect(mock.sent.filter((m) => m.type === "ack_round")).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test("reconciles ROUND_OPEN via get_open_round and settles once", async ({
    page,
  }) => {
    const errors = attachErrorListeners(page);

    const mock = await installMockSocket(page, (request, { defaultReply, send }) => {
      if (request.type === "place_round") {
        send({
          reqId: request.reqId,
          type: "error",
          code: "ROUND_OPEN",
          message: "Round already open",
        });
        return;
      }
      if (request.type === "get_open_round") {
        send({
          reqId: request.reqId,
          type: "open_round",
          round: probe.messages.round.round as ServerMessage extends {
            type: "open_round";
            round: infer R;
          }
            ? R
            : never,
        });
        return;
      }
      send(defaultReply);
    });

    await page.goto("/");
    await expect(page.locator("#flip")).toBeEnabled();

    await page.locator("#flip").click();
    await expect
      .poll(() => mock.received.some((m) => m.type === "acked"))
      .toBe(true);

    await expect(page.locator("#result")).toHaveText("heads · Payout 19.5");
    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(1);
    expect(mock.sent.filter((m) => m.type === "get_open_round")).toHaveLength(1);
    expect(mock.sent.filter((m) => m.type === "ack_round")).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test("recovers from QUOTE_EXPIRED by re-quoting without auto-resending place_round", async ({
    page,
  }) => {
    const errors = attachErrorListeners(page);
    let placeCount = 0;

    const mock = await installMockSocket(page, (request, { defaultReply, send }) => {
      if (request.type === "place_round") {
        placeCount += 1;
        if (placeCount === 1) {
          send({
            reqId: request.reqId,
            type: "error",
            code: "QUOTE_EXPIRED",
            message: "Quote expired",
          });
          return;
        }
      }
      send(defaultReply);
    });

    await page.goto("/");
    await expect(page.locator("#flip")).toBeEnabled();

    await page.locator("#flip").click();
    await expect(page.locator("#round-status")).toHaveText("Quote expired");
    await expect
      .poll(() => mock.sent.filter((m) => m.type === "get_quote").length)
      .toBe(2);
    await expect(page.locator("#flip")).toBeEnabled();
    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(1);

    await page.locator("#flip").click();
    await expect
      .poll(() => mock.received.some((m) => m.type === "acked"))
      .toBe(true);

    await expect(page.locator("#result")).toHaveText("heads · Payout 19.5");
    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  test("stops on session_replaced and resumes after explicit takeover", async ({
    page,
  }) => {
    const errors = attachErrorListeners(page);
    const mock = await installMockSocket(page);

    await page.goto("/");
    await expect(page.locator("#flip")).toBeEnabled();

    mock.sendPush({ type: "session_replaced" });
    mock.close({ code: 4009, reason: "session_replaced" });

    await expect(page.locator("#round-status")).toHaveText(
      "Session opened in another tab.",
    );
    await expect(page.locator("#takeover")).toBeVisible();
    await expect(page.locator("#takeover")).toHaveText("Use this tab");
    await expect(page.locator("#flip")).toBeDisabled();

    await page.locator("#takeover").click();
    await expect(page.locator("#flip")).toBeEnabled();

    await page.locator("#flip").click();
    await expect
      .poll(() => mock.received.some((m) => m.type === "acked"))
      .toBe(true);

    await expect(page.locator("#result")).toHaveText("heads · Payout 19.5");
    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test("displays repricing notice when applied multiplier differs from quote", async ({
    page,
  }) => {
    const errors = attachErrorListeners(page);

    const mock = await installMockSocket(page, (request, { defaultReply, send }) => {
      if (request.type === "place_round") {
        send({
          reqId: request.reqId,
          type: "round",
          round: {
            ...probe.messages.round.round,
            pick: "heads",
            result: "heads",
            multiplier: 1.9,
            payout: 19,
            state: "open",
          },
        });
        return;
      }
      send(defaultReply);
    });

    await page.goto("/");
    await expect(page.locator("#flip")).toBeEnabled();

    await page.locator("#flip").click();
    await expect
      .poll(() => mock.received.some((m) => m.type === "acked"))
      .toBe(true);

    await expect(page.locator("#round-status")).toHaveText(
      "Multiplier changed from 1.95x to 1.9x",
    );
    await expect(page.locator("#result")).toHaveText("heads · Payout 19");
    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test("turbo visibly flips to the authoritative face with single completion", async ({
    page,
  }) => {
    const errors = attachErrorListeners(page);
    await page.clock.install();
    const mock = await installMockSocket(
      page,
      (request, { defaultReply, send }) => {
        if (request.type === "place_round") {
          send({
            reqId: request.reqId,
            type: "round",
            round: {
              ...probe.messages.round.round,
              pick: "heads",
              result: "tails",
              payout: 0,
              state: "open",
            },
          });
          return;
        }
        if (request.type === "ack_round") {
          send({
            reqId: request.reqId,
            type: "acked",
            roundId: request.roundId,
            balance: 990,
          });
          return;
        }
        send(defaultReply);
      },
    );

    await page.goto("/");
    await expect(page.locator("#flip")).toBeEnabled();

    await page.locator("#turbo").check();
    await expect(page.locator("#loading-bar")).toBeHidden();
    const canvas = await page.locator("canvas").boundingBox();
    if (!canvas) throw new Error("Missing coin canvas bounds");
    const clip = {
      x: canvas.x + canvas.width * 0.35,
      y: canvas.y + canvas.height * 0.27,
      width: canvas.width * 0.3,
      height: canvas.height * 0.24,
    };
    const idleFrame = await page.screenshot({ clip });
    // Pause before releasing the round, then render a frame within Turbo's spin.
    await page.clock.pauseAt(
      new Date((await page.evaluate(() => Date.now())) + 100),
    );
    await page
      .locator("#flip")
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect
      .poll(() => mock.received.some((m) => m.type === "round"))
      .toBe(true);
    await page.clock.runFor(80);
    expect(mock.sent.filter((m) => m.type === "ack_round")).toHaveLength(0);
    expect((await page.screenshot({ clip })).equals(idleFrame)).toBe(false);
    await page.clock.resume();

    await expect
      .poll(() => mock.received.some((m) => m.type === "acked"))
      .toBe(true);
    await expect(page.locator("#result")).toHaveText("tails · Payout 0");
    await expect(page.locator("#balance")).toHaveText("990");
    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(1);
    expect(mock.sent.filter((m) => m.type === "ack_round")).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test("reconciles mid-flip reload via welcome.openRound without duplicate wager", async ({
    page,
  }) => {
    const errors = attachErrorListeners(page);
    let ackBlockedOnFirstConn = true;

    const mock = await installMockSocket(
      page,
      (request, { defaultReply, connectionIndex, send }) => {
        if (connectionIndex === 1) {
          if (request.type === "ack_round" && ackBlockedOnFirstConn) {
            return;
          }
          send(defaultReply);
          return;
        }
        if (request.type === "hello") {
          send({
            ...probe.messages.welcomeResumed,
            reqId: request.reqId,
            openRound: {
              ...probe.messages.welcomeResumed.openRound,
              pick: "heads",
              result: "heads",
              state: "open",
            },
          });
          return;
        }
        send(defaultReply);
      },
    );

    await page.goto("/");
    await expect(page.locator("#flip")).toBeEnabled();

    await page.locator("#flip").click();
    await expect
      .poll(() => mock.received.some((m) => m.type === "round"))
      .toBe(true);

    ackBlockedOnFirstConn = false;
    await page.reload();

    await expect
      .poll(() => mock.received.some((m) => m.type === "acked"))
      .toBe(true);
    await expect(page.locator("#result")).toHaveText("heads · Payout 19.5");
    await expect(page.locator("#balance")).toHaveText("1,009.5");
    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(1);
    expect(mock.sent.filter((m) => m.type === "ack_round").length).toBeGreaterThanOrEqual(
      1,
    );
    expect(errors).toEqual([]);
  });
});
