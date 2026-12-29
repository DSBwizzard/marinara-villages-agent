import assert from "node:assert/strict";
import { chromium, expect, withBrowser, fulfill } from "./fixtures/browser-diagnostics.mjs";
import { createVenueScreenHarness } from "./fixtures/villages-venue-screen-lifetime.fixture.mjs";
const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  const mount = await createVenueScreenHarness(browser);
  for (const width of [1366, 390]) {
    const f = await mount(false, width, { cleanName: true });
    const page = f.page;
    await page.getByRole("button", { name: "Start a project" }).click();
    const dialog = page.getByRole("dialog", { name: "Project at this Venue" });
    await dialog.getByLabel("Project", { exact: true }).fill("Frame the print");
    await dialog.getByLabel("Who helped").fill("Mei");
    await dialog.getByLabel("What changed").fill("We found a frame.");
    await dialog.getByLabel("Next step").fill("Bring two hooks");
    const save = dialog.getByRole("button", { name: "Save project" });
    await save.click();
    await expect.poll(() => f.requests.length).toBe(1);
    await expect(dialog.locator("form")).toHaveAttribute("inert", "");
    assert.deepEqual(f.requests[0].body, {
      scope: f.seed.worldScope,
      epoch: 0,
      expectedRevision: 0,
      note: {
        goal: "Frame the print",
        progress: "We found a frame.",
        next: "Bring two hooks",
        together: "Mei",
        finished: false,
      },
    });
    await fulfill(f.requests[0].route, { status: 409, json: { error: "Reopen this Venue." } });
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByLabel("Next step")).toHaveValue("Bring two hooks");
    await save.click();
    await expect.poll(() => f.requests.length).toBe(2);
    const project = { ...f.requests[1].body.note, revision: 1, at: f.seed.village.instant, venueId: "A / venue" };
    await fulfill(f.requests[1].route, { json: project });
    await expect(page.getByText(/Next.*Bring two hooks/)).toBeVisible();
    await page.getByRole("button", { name: "Update project" }).click();
    await page.getByLabel("Next step").fill("Unsaved private edit");
    await page.evaluate(() => window.h.world());
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('input[value="Unsaved private edit"]')).toHaveCount(0);
    await f.finish();
    const again = await mount(false, width, {
      prepareSeed: (seed) => {
        seed.placeProjects = [project];
      },
    });
    await expect(again.page.getByText(/Next.*Bring two hooks/)).toBeVisible();
    await again.finish();
  }
});
