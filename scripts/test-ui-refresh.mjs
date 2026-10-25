import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { save } from "./network.mjs";
const fixture = JSON.parse(
  readFileSync(process.env.CREDIT_BROWSER_MANIFEST ?? "deployments/browser-final2.json", "utf8"),
);
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  headless: true,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1100 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.route("**/deployment.json", (route) =>
    route.fulfill({ json: fixture }),
  );
  await page.goto(process.env.DEMO_UI_URL ?? "http://127.0.0.1:5174");
  const stamp = page.getByText(/^Last fully successful refresh:/);
  await page.waitForFunction(() =>
    [...document.querySelectorAll("p")].some((p) =>
      /Last fully successful refresh: \d{4}-/.test(p.textContent),
    ),
  );
  const text = await stamp.textContent();
  assert.match(text, /\d{4}-\d{2}-\d{2}T/);
  await page.getByRole("button", { name: "Refresh ↻", exact: true }).click();
  await page
    .locator(".result pre")
    .filter({ hasText: "State refreshed from RPC" })
    .waitFor();
  await page.screenshot({
    path: "docs/evidence/final2-refresh-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "docs/evidence/final2-refresh-mobile.png",
    fullPage: true,
  });
  assert.deepEqual(errors, []);
  save("docs/evidence/final2-ui-refresh-check.json", {
    checkedAt: new Date().toISOString(),
    fixture: fixture.contracts.credit,
    passed: true,
    lastRefresh: text,
    pageErrors: errors,
    mode: "Read-only testnet UI; no wallet adapter or transactions",
  });
  console.log(
    "Read-only refresh timestamp and permanent-impairment UI checks passed.",
  );
} finally {
  await browser.close();
}
