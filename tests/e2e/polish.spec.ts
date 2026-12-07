import { expect, test } from "@playwright/test";

import { attachErrorListeners, installMockSocket } from "./helpers.ts";

test("quick-bet chips refresh the displayed quote across tiers", async ({
  page,
}) => {
  const errors = attachErrorListeners(page);
  await installMockSocket(page, (request, { defaultReply, send }) => {
    if (request.type === "get_quote" && defaultReply.type === "quote") {
      const multiplier =
        request.bet >= 150 ? 1.85 : request.bet >= 25 ? 1.9 : 1.95;
      send({ ...defaultReply, multiplier });
      return;
    }
    send(defaultReply);
  });

  await page.goto("/");
  const betInput = page.locator("#bet");
  const quote = page.locator("#quote");
  await expect(quote).toContainText("1.95×");

  for (const [bet, multiplier] of [
    ["25", "1.9×"],
    ["150", "1.85×"],
    ["1", "1.95×"],
  ] as const) {
    await page.getByRole("button", { name: `Bet ${bet}`, exact: true }).click();
    await expect(betInput).toHaveValue(bet);
    await expect(quote).toContainText(multiplier);
  }
  expect(errors).toEqual([]);
});

test("the first Flip starts Web Audio and settles exactly one round", async ({
  page,
}) => {
  const errors = attachErrorListeners(page);
  const mock = await installMockSocket(page);
  await page.addInitScript(() => {
    const playback: { context: AudioContext; duration: number }[] = [];
    Object.defineProperty(window, "flipPlayback", {
      value: playback,
    });
    const createBufferSource = AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource = function (this: AudioContext) {
      const source = createBufferSource.call(this);
      const start = source.start.bind(source);
      source.start = (...args) => {
        start(...args);
        if (source.buffer) {
          playback.push({ context: this, duration: source.buffer.duration });
        }
      };
      return source;
    };
  });
  const firstPlayback = () =>
    page.evaluate(() => {
      const [first] = Reflect.get(window, "flipPlayback") as {
        context: AudioContext;
        duration: number;
      }[];
      return first && { state: first.context.state, duration: first.duration };
    });

  await page.goto("/");
  const flip = page.locator("#flip");
  await expect(flip).toBeEnabled();
  expect(await firstPlayback()).toBeUndefined();

  // Hold the lazy audio chunk requested by the gesture, regardless of its hash.
  const audioChunk = Promise.withResolvers<void>();
  let heldScriptRequests = 0;
  await page.route("**/assets/*.js", async (route) => {
    heldScriptRequests += 1;
    await audioChunk.promise;
    await route.continue();
  });

  try {
    await flip.click();
    await expect.poll(() => heldScriptRequests).toBeGreaterThan(0);
    // The 160 ms flip cue must be the first source, ahead of land and win.
    await expect.poll(firstPlayback).toEqual({
      state: "running",
      duration: expect.closeTo(0.16, 4),
    });
  } finally {
    audioChunk.resolve();
  }
  await expect(page.locator("#result")).toHaveText("heads · Payout 19.5");
  expect(
    mock.sent.filter((message) => message.type === "place_round"),
  ).toHaveLength(1);
  expect(
    mock.sent.filter((message) => message.type === "ack_round"),
  ).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("refreshes a quote that expired while the tab was hidden", async ({
  page,
}) => {
  const errors = attachErrorListeners(page);
  const now = Date.now();
  await page.clock.install({ time: now });
  const mock = await installMockSocket(
    page,
    (_request, { defaultReply, send }) => {
      if (defaultReply.type === "quote") {
        const refreshed =
          mock.sent.filter((message) => message.type === "get_quote").length >
          1;
        send({
          ...defaultReply,
          quoteId: refreshed ? "quote-fresh" : "quote-original",
          expiresAt: new Date(
            now + (refreshed ? 120_000 : 30_000),
          ).toISOString(),
        });
        return;
      }
      send(defaultReply);
    },
  );

  await page.goto("/");
  const flip = page.locator("#flip");
  await expect(flip).toBeEnabled();

  // Dispatch visibility transitions explicitly because headless tabs can stay visible.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  // Move wall time past expiry without firing the background timer.
  await page.clock.setSystemTime(now + 31_000);
  expect(
    mock.sent.filter((message) => message.type === "get_quote"),
  ).toHaveLength(1);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await expect
    .poll(() =>
      mock.received
        .filter((message) => message.type === "quote")
        .map((message) => message.quoteId),
    )
    .toEqual(["quote-original", "quote-fresh"]);
  await expect(flip).toBeEnabled();
  expect(
    mock.sent.filter((message) => message.type === "place_round"),
  ).toHaveLength(0);

  await flip.click();
  await expect(page.locator("#result")).toHaveText("heads · Payout 19.5");
  expect(mock.sent.filter((message) => message.type === "place_round")).toEqual(
    [expect.objectContaining({ quoteId: "quote-fresh" })],
  );
  expect(errors).toEqual([]);
});

test("counts a winning payout up through intermediate amounts", async ({
  page,
}) => {
  const errors = attachErrorListeners(page);
  await installMockSocket(page);
  await page.goto("/");
  const flip = page.locator("#flip");
  await expect(flip).toBeEnabled();

  const result = page.locator("#result");
  await result.evaluate((element) => {
    const amounts: number[] = [];
    const observer = new MutationObserver(() => {
      const text = element.textContent?.match(/Payout ([\d.]+)/)?.[1];
      if (text !== undefined) amounts.push(Number(text));
      element.setAttribute("data-observed-payouts", JSON.stringify(amounts));
      if (amounts.at(-1) === 19.5) observer.disconnect();
    });
    observer.observe(element, { childList: true });
  });

  await flip.click();
  await expect(result).toHaveText("heads · Payout 19.5");
  const amounts: number[] = JSON.parse(
    (await result.getAttribute("data-observed-payouts")) ?? "[]",
  );
  expect(amounts[0]).toBe(0);
  expect(amounts.some((amount) => amount > 0 && amount < 19.5)).toBe(true);
  expect(amounts).toEqual([...amounts].sort((a, b) => a - b));
  expect(amounts.at(-1)).toBe(19.5);
  expect(errors).toEqual([]);
});
