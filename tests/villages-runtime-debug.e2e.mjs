import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot as fixture, mapImage } from "./fixtures/villages-scene-browser.fixture.mjs";
const browser = await chromium.launch({
  headless: true,
});
await withBrowser(browser, async () => {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await mockEngineLookups(page);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let verbose = false,
      engineEnabled = false,
      progressReads = 0,
      patchCount = 0,
      failPatch = false;
    await page.route("http://villages.test/", (route) =>
      fulfill(route, {
        status: 200,
        contentType: "text/html",
        body: "<style>html,body{margin:0;background:#171b25;color:white;font-family:Arial}marinara-capability-villages{display:block;height:100vh}</style><marinara-capability-villages></marinara-capability-villages>",
      }),
    );
    await page.route("**/api/villages**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      let value = structuredClone(fixture);
      if (path.endsWith("/rooms/active")) value = { session: null, debugDiscardEnabled: false };
      else if (path.endsWith("/town-map")) value = { image: mapImage };
      else if (path.endsWith("/rooms/archive")) value = { visits: [], total: 0 };
      else if (path.endsWith("/progress/debug")) {
        progressReads++;
        return fulfill(route, { status: 404, json: { error: "Debug disabled" } });
      } else if (path.endsWith("/debug/runtime")) {
        if (route.request().method() === "PATCH") {
          if (failPatch) {
            await fulfill(route, {
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ error: "Could not save diagnostics" }),
            });
            return;
          }
          verbose = route.request().postDataJSON().verbose;
          patchCount++;
        }
        value = { verbose, effective: verbose || engineEnabled, engineEnabled };
      }
      await fulfill(route, { status: 200, contentType: "application/json", body: JSON.stringify(value) });
    });
    await page.goto("http://villages.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await page.getByRole("button", { name: /^(Open settings menu|More)$/, exact: true }).click();
    if (width <= 700) await page.getByRole("combobox", { name: "Section" }).selectOption("progress");
    else await page.getByRole("button", { name: "Debug", exact: true }).click();
    await page.getByRole("navigation", { name: "Debug" }).getByRole("button", { name: "Tools" }).click();
    await page.getByText("Runtime logging", { exact: true }).first().click();
    const toggle = page.getByRole("checkbox", { name: "Verbose runtime logging", exact: true });
    await expect(toggle).toBeEnabled();
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect.poll(() => patchCount).toBe(1);
    await expect(page.getByText("Terminal logging: on.", { exact: true })).toBeVisible();
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await page.getByRole("button", { name: /^(Open settings menu|More)$/, exact: true }).click();
    if (width <= 700) await page.getByRole("combobox", { name: "Section" }).selectOption("progress");
    else await page.getByRole("button", { name: "Debug", exact: true }).click();
    await page.getByRole("navigation", { name: "Debug" }).getByRole("button", { name: "Tools" }).click();
    await page.getByText("Runtime logging", { exact: true }).first().click();
    await expect(toggle).toBeChecked();
    failPatch = true;
    await toggle.click();
    await expect(page.getByRole("alert").filter({ hasText: "Could not save diagnostics" })).toBeVisible();
    await expect(toggle).toBeChecked();
    failPatch = false;
    await toggle.click();
    await expect(page.getByText("Terminal logging: off.", { exact: true })).toBeVisible();
    engineEnabled = true;
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await page.getByRole("button", { name: /^(Open settings menu|More)$/, exact: true }).click();
    if (width <= 700) await page.getByRole("combobox", { name: "Section" }).selectOption("progress");
    else await page.getByRole("button", { name: "Debug", exact: true }).click();
    await page.getByRole("navigation", { name: "Debug" }).getByRole("button", { name: "Tools" }).click();
    await page.getByText("Runtime logging", { exact: true }).first().click();
    await expect(toggle).not.toBeChecked();
    await expect(page.getByText("Terminal logging: on (also enabled by DEBUG_AGENTS).", { exact: true })).toBeVisible();
    const box = await toggle.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width);
    assert.equal(progressReads, 0, "Debug without developer access never requests gated Progress diagnostics");
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Verbose logging toggle, persistence, failed saves and layout passed on desktop and phones.");
});
