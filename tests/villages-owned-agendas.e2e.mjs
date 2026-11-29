import { openCharacterTools } from "./fixtures/browser-diagnostics.mjs";
import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot, mapImage } from "./fixtures/villages-scene-browser.fixture.mjs";

const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } }),
      errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await mockEngineLookups(page);
    let paid = 0;
    const block = {
      startMinute: 360,
      endMinute: 480,
      label: "Patrolling the Hiking Trail",
      activity: "Patrolling the Hiking Trail, memorizing escape routes and testing footing on the uneven ground",
    };
    const longBlock = {
      startMinute: 840,
      endMinute: 960,
      activity: "Sorting the maps and cataloguing new trail markers for the next neighborhood walking tour",
    };
    await page.route("http://villages.test/", (route) =>
      fulfill(route, {
        contentType: "text/html",
        body: "<style>html,body{margin:0;background:#171b25;color:white;font:16px Arial}marinara-capability-villages{display:block;height:100vh}</style><marinara-capability-villages></marinara-capability-villages>",
      }),
    );
    await page.route("**/api/villages**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      let value = structuredClone(snapshot);
      if (path.endsWith("/agendas") && url.searchParams.has("characterId")) {
        assert.equal(url.searchParams.has("inspect"), false);
        value = { visibility: "known", days: [{ date: "2026-11-10", weekday: "Tuesday", blocks: [block, longBlock] }] };
      } else if (path.endsWith("/relationships")) value = { profiles: [{ characterId: "mara", entries: [] }] };
      else if (path.endsWith("/usage/preview")) value = { requests: 1, residents: [], dollars: null, unknownCosts: 1 };
      else if (path.endsWith("/usage"))
        value = {
          since: new Date().toISOString(),
          totals: { requests: 0, tokens: 0, dollars: 0, unknown: 0 },
          today: {},
          purposes: {},
          requests: [],
          running: 0,
        };
      else if (path.endsWith("/town-map")) value = { image: mapImage };
      else if (path.endsWith("/rooms/active")) value = { session: null };
      else if (path.endsWith("/catalog")) value = { characters: [] };
      else if (path.endsWith("/personas")) value = { personas: [] };
      else if (path.endsWith("/lorebooks")) value = { books: [] };
      else if (path.endsWith("/debug/runtime")) value = { showUsageMeter: false, verbose: false, effective: false };
      else if (/generate|regenerate|remap|background\/retry/u.test(path)) paid++;
      await fulfill(route, { contentType: "application/json", body: JSON.stringify(value) });
    });
    await page.goto("http://villages.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await page.getByRole("button", { name: /^(Open settings menu|More)$/, exact: true }).click();
    await page
      .getByRole("navigation", { name: "Village navigation" })
      .getByRole("button", { name: "People", exact: true })
      .click();
    await page.getByRole("button", { name: "Open Mara profile" }).click();
    const label = page.getByText(block.label, { exact: true });
    await expect(label).toBeVisible();
    assert.ok(
      await page.getByText(longBlock.activity, { exact: true }).evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects().length > 1 && node.scrollWidth <= node.clientWidth;
      }),
      "The whole activity wraps within its column.",
    );
    await expect(page.getByRole("checkbox", { name: "Schedule influence", exact: true })).toHaveCount(0);
    await page.screenshot({ path: resolve("artifacts/owned-agendas-" + width + ".png") });
    await label.click();
    await expect(page.getByRole("status").filter({ hasText: block.activity })).toBeVisible();
    const tools = await openCharacterTools(page);
    await expect(tools.getByRole("button", { name: /Inspect|Regenerate Agenda|Retry Agenda/u })).toHaveCount(0);
    assert.equal(paid, 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("The profile Agenda uses the known calendar without Inspect on desktop and phones.");
});
