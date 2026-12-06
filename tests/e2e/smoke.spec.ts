import { expect, test } from "@playwright/test";

import type { ClientMessage } from "../../src/contracts/index.ts";
import probe from "../fixtures/mock-probe.json" with { type: "json" };

test("built playable boots without console or page errors", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push(`console.error: ${msg.text()}`);
    }
  });

  const endpoint = process.env.COINFLIP_E2E_WS;
  if (!endpoint) {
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
        const reply =
          request.type === "get_quote"
            ? { ...replies.get_quote, reqId: request.reqId, bet: request.bet }
            : { ...replies[request.type], reqId: request.reqId };
        socket.send(JSON.stringify(reply));
      });
    });
  }

  const query = endpoint ? `?ws=${encodeURIComponent(endpoint)}` : "";
  await page.goto(`/${query}`);
  await expect(page.locator("canvas")).toBeVisible({ timeout: 10_000 });
  expect(errors).toEqual([]);
});
