// Test cases: repair-familiar/wide, repair-familiar/desktop, repair-familiar/laptop, repair-familiar/phone, repair-familiar/compact
import { runCase } from "../scripts/test-cases.mjs";
import { mkdir } from "node:fs/promises";
import { chromium, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { repairBrowserFixture, expect, noRepairScroll } from "./fixtures/repair-browser.fixture.mjs";
const browser = await chromium.launch({ headless: true });
await mkdir(".build-tmp/repair-captures", { recursive: true });
await withBrowser(browser, async () => {
  for (const [name, width, height] of [
    ["wide", 2560, 1440],
    ["desktop", 1440, 900],
    ["laptop", 1366, 768],
    ["phone", 390, 844],
    ["compact", 320, 568],
  ])
    await runCase("repair-familiar/" + name, async () => {
      const f = await repairBrowserFixture(browser, width, height),
        { page } = f;
      const capture = async (state) => {
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        await noRepairScroll(page);
        if (width > 700) expect((await page.locator(".repair-content").boundingBox()).x).toBeLessThanOrEqual(40);
        await page.screenshot({ path: `.build-tmp/repair-captures/${width}-${state}.png` });
      };
      await expect(page.locator(".repair-chrome>strong>img")).toBeVisible();
      await expect
        .poll(() =>
          page.locator(".repair-chrome>strong>img").evaluate((image) => image.complete && image.naturalWidth > 0),
        )
        .toBe(true);
      await capture("people");
      const cards = page.locator('.repair-people-directory [class$="-directory-card"]');
      await expect(cards).toHaveCount(4);
      const bounds = await cards.evaluateAll((nodes) =>
        nodes.map((node) => {
          const r = node.getBoundingClientRect();
          return { x: r.x, y: r.y };
        }),
      );
      expect(bounds[0].y).toBe(bounds[1].y);
      expect(bounds[2].y).toBe(bounds[3].y);
      expect(bounds[2].y).toBeGreaterThan(bounds[0].y);
      await expect(page.getByRole("button", { name: "Main menu", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "← Return to village", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Repair Nora", exact: true }).click();
      const partner = page.getByRole("combobox", { name: "Relationship with" });
      await expect(partner).toHaveValue('["relationship","nora","player"]');
      await expect(page.getByRole("button", { name: "Back to Relationships" })).toHaveCount(0);
      const view = page.getByRole("textbox", { name: /Perspective/ });
      await expect(view).toHaveValue("I trust you with the key.");
      await expect(view).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("meter")).toHaveCount(0);
      await capture("relationships");
      await view.fill("I still want the key back.");
      await partner.selectOption('["relationship","nora","ellis"]');
      await expect(view).toHaveValue("I want to hear Ellis out.");
      await partner.selectOption('["relationship","nora","player"]');
      await expect(view).toHaveValue("I still want the key back.");
      await page.getByRole("button", { name: "Discard", exact: true }).click();
      await expect(view).toHaveValue("I trust you with the key.");
      await view.fill("I still want the key back.");
      await f.section("home");
      await expect(page.getByRole("combobox", { name: "Home", exact: true })).toBeVisible();
      await capture("home");
      await page.getByRole("combobox", { name: "Home", exact: true }).selectOption("inn");
      if (width === 320) await page.getByRole("button", { name: "Next", exact: true }).click();
      await expect(
        page
          .getByRole("combobox", { name: "Sleeping Zone", exact: true })
          .getByRole("option", { name: "Bedroom", exact: true }),
      ).toHaveCount(0);
      for (
        let pages = 0;
        pages < 3 && !(await page.getByRole("combobox", { name: "Location", exact: true }).count());
        pages++
      ) {
        const title = page.locator(".repair-card h2");
        const before = await title.textContent();
        await page.getByRole("button", { name: "Next", exact: true }).click();
        await expect(title).not.toHaveText(before);
      }
      await expect(page.getByRole("combobox", { name: "Location", exact: true })).toBeVisible();
      await capture("work");
      for (
        let steps = 0;
        steps < 8 && !(await page.getByRole("group", { name: "Days", exact: true }).count());
        steps++
      ) {
        await page.getByRole("button", { name: "Next", exact: true }).click();
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
      }
      await expect(page.getByRole("checkbox", { name: "Sun", exact: true })).toBeVisible();
      await capture("work-days");
      await f.section("memories");
      await page.getByRole("button", { name: "The workshop key", exact: true }).click();
      await capture("memory");
      await f.area("places");
      await page.getByRole("button", { name: "Hearth Alms Rooms, Venue", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Hearth Alms Rooms");
      await capture("venue-details");
      if (width < 700)
        await page.getByRole("combobox", { name: "Location repairs", exact: true }).selectOption("zones");
      else
        await page
          .getByRole("navigation", { name: "Location repairs", exact: true })
          .getByRole("button", { name: "Zones", exact: true })
          .click();
      await capture("zones");
      await page.getByRole("button", { name: "Dining room", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Dining room");
      await capture("zone");
      await page.close();
    });
});
