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

  for (const width of [1440, 390]) {
    const fixture = await repairBrowserFixture(browser, width, 900, {});
    const { page } = fixture;
    await page.getByRole("button", { name: "Repair Nora", exact: true }).click();
    await fixture.section("agenda");
    const today = page.getByRole("button", { name: "Tuesday, Nov 24" });
    await expect(today).toBeVisible();
    await today.click();
    await page.getByRole("button", { name: "Regenerate Agenda", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.regeneratedAgendas), ["nora"]);
    const job = {
      kind: "agenda",
      subjectId: "nora",
      id: "agenda-job",
      instanceId: "new-week",
      attempt: 1,
      status: "running",
    };
    await page.evaluate((job) => window.setFixtureJobs([job]), job);
    await expect(page.getByRole("button", { name: "Preparing Agenda…" })).toBeDisabled();
    await expect(page.getByRole("status").filter({ hasText: "Agenda updated" })).toHaveCount(0);
    await page.route("**/api/villages/repair/records?*", async (route) => {
      if (new URL(route.request().url()).searchParams.get("section") !== "agenda") return route.fallback();
      await route.fulfill({
        json: {
          records: [
            {
              id: "old-day",
              agenda: {
                date: "2026-11-24",
                weekday: "Tuesday",
                blocks: [{ startMinute: 540, endMinute: 600, activity: "Original activity" }],
              },
            },
            {
              id: "new-day",
              agenda: {
                date: "2026-11-25",
                weekday: "Wednesday",
                blocks: [{ startMinute: 540, endMinute: 600, activity: "Refreshed activity" }],
              },
            },
          ],
          total: 2,
          agendaUpdate: { from: "2026-11-25", through: "2026-12-01" },
        },
      });
    });
    await page.evaluate((job) => window.setFixtureJobs([{ ...job, status: "completed" }]), job);
    await expect(page.getByRole("status").filter({ hasText: "Agenda updated Nov 25 to Dec 1." })).toBeVisible();
    await expect(today).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: /Original activity/ })).toBeVisible();
    await page.getByRole("button", { name: "Wednesday, Nov 25" }).click();
    await expect(page.getByRole("button", { name: /Refreshed activity/ })).toBeVisible();
    await fixture.page.close();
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
