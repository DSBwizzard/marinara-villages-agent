import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { repairBrowserFixture, expect, noRepairScroll } from "./fixtures/repair-browser.fixture.mjs";

const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  for (const [width, height] of [
    [1440, 900],
    [390, 720],
    [320, 568],
  ]) {
    const failed = {
      id: "agenda-job",
      instanceId: "agenda-instance",
      kind: "agenda",
      subjectId: "nora",
      status: "failed",
      error: "Agenda personalization could not finish.",
      label: "Nora’s Agenda",
      attempt: 2,
      requests: 2,
    };
    const fixture = await repairBrowserFixture(browser, width, height, { mobile: width < 700, jobs: [failed] });
    const { page } = fixture;
    await page.getByRole("button", { name: "Repair Nora", exact: true }).click();
    await fixture.section("agenda");
    await expect(page.getByRole("group", { name: "Day planner", exact: true })).toBeVisible();
    const activity = page.getByRole("button", { name: /Meet Ellis/ });
    const pages = page.getByRole("navigation", { name: "Agenda pages", exact: true });
    if (!(await activity.count())) await pages.getByRole("button", { name: /Next/ }).click();
    await expect(activity).toBeVisible();
    const retry = page.getByRole("button", { name: "Retry Agenda", exact: true });
    await expect(retry).toBeVisible();
    const box = await retry.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width);
    await page.screenshot({ path: resolve("artifacts/agenda-refresh-error-" + width + ".png") });
    await retry.click();
    assert.deepEqual(await page.evaluate(() => window.retryJobs), [failed.id]);
    assert.deepEqual(await page.evaluate(() => window.regeneratedAgendas), []);
    await noRepairScroll(page);
    await page.close();
  }

  const fixture = await repairBrowserFixture(browser, 390, 900, {
    agendaProblem: "The Agenda changed before the update.",
  });
  await fixture.page.getByRole("button", { name: "Repair Nora", exact: true }).click();
  await fixture.section("agenda");
  await fixture.page.getByRole("button", { name: "Regenerate Agenda", exact: true }).click();
  await expect(fixture.page.getByRole("alert")).toContainText("The Agenda changed before the update.");
  await expect(fixture.page.getByRole("button", { name: /Meet Ellis/ })).toBeVisible();
  await fixture.page.close();
});
