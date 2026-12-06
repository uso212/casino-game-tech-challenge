import { expect, test } from "@playwright/test";

import type {
  ClientMessage,
  ServerMessage,
} from "../../src/contracts/index.ts";
import probe from "../fixtures/mock-probe.json" with { type: "json" };

test("settles one server-confirmed coin flip", async ({ page }, testInfo) => {
  const errors: string[] = [];
  const sent: ClientMessage[] = [];
  const received: ServerMessage[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const endpoint = process.env.COINFLIP_E2E_WS;
  if (endpoint) {
    page.on("websocket", (socket) => {
      socket.on("framesent", ({ payload }) =>
        sent.push(JSON.parse(String(payload))),
      );
      socket.on("framereceived", ({ payload }) =>
        received.push(JSON.parse(String(payload))),
      );
    });
  } else {
    await page.routeWebSocket("**/games/coinflip*", (socket) => {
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
      socket.onMessage((payload) => {
        const request: ClientMessage = JSON.parse(String(payload));
        const reply = JSON.stringify(
          request.type === "get_quote"
            ? { ...replies.get_quote, reqId: request.reqId, bet: request.bet }
            : { ...replies[request.type], reqId: request.reqId },
        );
        sent.push(request);
        received.push(JSON.parse(reply));
        socket.send(reply);
      });
    });
  }

  const query = endpoint
    ? `?ws=${encodeURIComponent(endpoint)}&userId=t1-${testInfo.project.name}-${Date.now()}`
    : "";
  await page.goto(`/${query}`);
  await page.locator("#pick-heads").click();
  await page.locator("#bet").fill("10");
  const flip = page.locator("#flip");
  await expect(flip).toBeEnabled();
  const welcome = received.find((message) => message.type === "welcome");
  const quote = received.findLast((message) => message.type === "quote");
  if (!welcome || !quote) throw new Error("Missing welcome or quote");

  const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
  const balance = page.locator("#balance");
  const quoteDisplay = page.locator("#quote");
  await expect(balance).toBeVisible();
  await expect(balance).toHaveText(format.format(welcome.balance));
  await expect(quoteDisplay).toBeVisible();
  await expect(quoteDisplay).toContainText(
    `${format.format(quote.multiplier)}×`,
  );

  await flip.click();
  await expect
    .poll(() => received.some((message) => message.type === "acked"))
    .toBe(true);
  const round = received.find((message) => message.type === "round");
  const settled = received.find((message) => message.type === "acked");
  if (!round || !settled) throw new Error("Missing round or settlement");
  expect(["heads", "tails"]).toContain(round.round.result);
  const result = page.locator("#result");
  await expect(result).toBeVisible();
  await expect(result).toHaveText(
    `${round.round.result} · Payout ${format.format(round.round.payout)}`,
  );
  await expect(balance).toHaveText(format.format(settled.balance));
  await expect(flip).toBeEnabled();
  expect(sent.filter((message) => message.type === "place_round")).toEqual([
    {
      type: "place_round",
      reqId: round.reqId,
      quoteId: quote.quoteId,
      bet: 10,
      pick: "heads",
    },
  ]);
  expect(sent.filter((message) => message.type === "ack_round")).toEqual([
    { type: "ack_round", reqId: settled.reqId, roundId: round.round.id },
  ]);
  expect(settled.roundId).toBe(round.round.id);
  if (endpoint) {
    await page.screenshot({ path: testInfo.outputPath("settled.png") });
  }
  expect(errors).toEqual([]);
});
