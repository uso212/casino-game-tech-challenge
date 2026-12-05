import { expect, test } from "@playwright/test";

test("built playable boots without console or page errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push(`console.error: ${msg.text()}`);
    }
  });

  await page.goto("/");
  await expect(page.locator("canvas")).toBeVisible({ timeout: 10_000 });
  expect(errors).toEqual([]);
});
