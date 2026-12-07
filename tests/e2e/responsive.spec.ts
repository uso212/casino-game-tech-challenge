import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import {
  assertLayoutInvariants,
  attachErrorListeners,
  installMockSocket,
} from "./helpers.ts";

const SCREENSHOT_DIR = "plan/screenshots";

async function captureLayout(page: Page, filename: string): Promise<void> {
  await expect(page.locator("#loading-bar")).toBeHidden();
  await page.screenshot({
    path: `${SCREENSHOT_DIR}/${filename}`,
    scale: "css",
  });
}

test.describe("responsive layout, touch targets, and mid-flip rotation", () => {
  test("390x844 portrait layout has >=44px targets, non-zero canvas, and settles", async ({
    page,
  }, testInfo) => {
    const errors = attachErrorListeners(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const mock = await installMockSocket(page);

    await page.goto("/");
    await expect(page.locator("#flip")).toBeEnabled();
    await expect(page.locator("canvas")).toBeVisible();

    if (testInfo.project.name === "mobile-portrait") {
      await captureLayout(page, "portrait-idle.png");
    }
    await assertLayoutInvariants(page);

    await page.locator("#flip").click();
    await expect
      .poll(() => mock.received.some((m) => m.type === "acked"))
      .toBe(true);
    await expect(page.locator("#result")).toHaveText("heads · Payout 19.5");
    await assertLayoutInvariants(page);

    if (testInfo.project.name === "mobile-portrait") {
      await captureLayout(page, "portrait-settled.png");
    }

    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test("844x390 landscape layout renders without clipping or overlap", async ({
    page,
  }, testInfo) => {
    const errors = attachErrorListeners(page);
    await page.setViewportSize({ width: 844, height: 390 });
    const firstQuote = Promise.withResolvers<void>();
    let heldQuote = false;
    const mock = await installMockSocket(
      page,
      async (request, { defaultReply, send }) => {
        if (request.type === "get_quote" && !heldQuote) {
          heldQuote = true;
          await firstQuote.promise;
        }
        send(defaultReply);
      },
    );

    await page.goto("/");
    await expect(page.locator("canvas")).toBeVisible();
    const loading = page.getByRole("progressbar");
    await expect(loading).toBeVisible();
    await expect.poll(() => heldQuote).toBe(true);
    const pill = await loading.boundingBox();
    const topbar = await page.locator(".topbar").boundingBox();
    if (!pill || !topbar) throw new Error("Missing landscape loading HUD");
    expect(pill.y).toBeGreaterThanOrEqual(topbar.y);
    expect(pill.y + pill.height).toBeLessThanOrEqual(topbar.y + topbar.height);
    if (testInfo.project.name === "mobile-portrait") {
      await page.screenshot({
        path: `${SCREENSHOT_DIR}/landscape-loading.png`,
        scale: "css",
      });
    }
    firstQuote.resolve();
    await expect(page.locator("#flip")).toBeEnabled();
    if (testInfo.project.name === "mobile-portrait") {
      await captureLayout(page, "landscape.png");
    }
    await assertLayoutInvariants(page);

    await page.locator("#flip").click();
    await expect
      .poll(() => mock.received.some((m) => m.type === "acked"))
      .toBe(true);
    await expect(page.locator("#result")).toHaveText("heads · Payout 19.5");
    await assertLayoutInvariants(page);

    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test("1280x720 desktop layout renders without clipping or overlap", async ({
    page,
  }, testInfo) => {
    const errors = attachErrorListeners(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    const mock = await installMockSocket(page);

    await page.goto("/");
    await expect(page.locator("#flip")).toBeEnabled();
    await expect(page.locator("canvas")).toBeVisible();
    if (testInfo.project.name === "desktop") {
      await captureLayout(page, "desktop.png");
    }
    await assertLayoutInvariants(page);

    await page.locator("#flip").click();
    await expect
      .poll(() => mock.received.some((m) => m.type === "acked"))
      .toBe(true);
    await expect(page.locator("#result")).toHaveText("heads · Payout 19.5");
    await assertLayoutInvariants(page);

    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test("rotates mid-flip between portrait and landscape without clipping", async ({
    page,
  }) => {
    const errors = attachErrorListeners(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const mock = await installMockSocket(page);

    await page.goto("/");
    await expect(page.locator("#flip")).toBeEnabled();
    await assertLayoutInvariants(page);

    await page.locator("#flip").click();
    await expect
      .poll(() => mock.received.some((m) => m.type === "round"))
      .toBe(true);

    await page.setViewportSize({ width: 844, height: 390 });
    await assertLayoutInvariants(page);

    await expect
      .poll(() => mock.received.some((m) => m.type === "acked"))
      .toBe(true);
    await expect(page.locator("#result")).toHaveText("heads · Payout 19.5");
    await assertLayoutInvariants(page);

    expect(mock.sent.filter((m) => m.type === "place_round")).toHaveLength(1);
    expect(errors).toEqual([]);
  });
});
