import assert from "node:assert/strict";
import { build } from "../scripts/esbuild.mjs";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { createVenueScreenHarness } from "./fixtures/villages-venue-screen-lifetime.fixture.mjs";

const styles = await build({
  stdin: {
    contents:
      "import {syncVillagesStyles} from './packages/villages/src/client/entry/styles.js';import {DESK_STYLES} from './packages/villages/src/client/shared/desk-styles.js';syncVillagesStyles();const style=document.createElement('style');style.textContent=DESK_STYLES;document.head.append(style);",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
});
const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  const mount = await createVenueScreenHarness(browser);
  for (const width of [1366, 390]) {
    const home = await mount(false, width, {
      cleanName: true,
      prepareSeed(seed) {
        seed.settings.venues[0].destinations = { mara: { sleep: "zone / other" } };
      },
    });
    await home.page.getByRole("button", { name: "Assignments", exact: true }).click();
    await home.page.getByRole("button", { name: /^Residents/ }).click();
    await home.page.getByRole("button", { name: home.seed.villagers[0].name, exact: true }).click();
    await expect(home.page.getByRole("combobox", { name: "Venue", exact: true })).toHaveCount(0);
    await expect(home.page.getByRole("region", { name: "Home", exact: true })).toBeVisible();
    await expect(home.page.getByRole("button", { name: "Propose changes" })).toHaveCount(0);
    assert.equal(home.requests.length, 0);
    await home.finish();
    for (const canManage of [true, false]) {
      const empty = await mount(false, width, {
        cleanName: true,
        prepareSeed(seed) {
          Object.assign(seed.settings.venues[0].accessView, { canManage, managerIds: [] });
        },
      });
      const button = (name) => empty.page.getByRole("button", { name, exact: true });
      await button("Assignments").click();
      await button("Workers None").click();
      const managers = button("Venue managers Unassigned");
      await expect(managers).toBeVisible();
      if (canManage) {
        await managers.click();
        await button("You").click();
        await button("Save").click();
        await expect.poll(() => empty.requests.length).toBe(1);
        assert.deepEqual(empty.requests[0].body.managerIds, ["player"]);
        assert.equal(empty.requests[0].body.expectedRevision, 1);
        await empty.reply(0);
        await expect(empty.page.getByRole("heading", { name: "Workers", exact: true })).toBeVisible();
      } else {
        await expect(managers).toBeDisabled();
        assert.equal(empty.requests.length, 0);
      }
      await empty.finish();
    }
    for (const count of [3, 8]) {
      const f = await mount(false, width, {
        page: "edit",
        cleanName: true,
        prepareSeed(seed) {
          seed.villagers = Array.from({ length: count }, (_, index) => ({
            ...seed.villagers[0],
            characterId: `worker-${index}`,
            name: `Worker ${index + 1}`,
          }));
          const place = seed.settings.venues[0];
          place.workerIds = seed.villagers.map((row) => row.characterId);
          place.accessView.work = seed.villagers.map((row) => ({
            characterId: row.characterId,
            activity: "Serving coffee",
            zoneId: "zone / same",
            accessZoneIds: ["zone / same"],
            days: ["Monday"],
            startMinute: 540,
            endMinute: 1020,
          }));
        },
      });
      await f.page.getByRole("button", { name: "Assignments", exact: true }).click();
      await f.page.getByRole("button", { name: /^Workers/ }).click();
      const people = f.page.locator(".marinara-capability-villages-venue-profile");
      const card = people.locator(".marinara-capability-villages-directory-card").first();
      const managers = people.getByRole("button", { name: /^Venue managers/ });
      await expect(managers).toBeVisible();
      assert.ok((await managers.boundingBox()).y < (await card.boundingBox()).y);
      await managers.click();
      await expect(people.getByRole("heading", { name: "Venue managers" })).toBeVisible();
      await people.getByRole("button", { name: "← Workers", exact: true }).click();
      await expect(managers).toBeVisible();
      assert.deepEqual(
        await people.locator(".marinara-capability-villages-directory-card strong").allTextContents(),
        f.seed.villagers.map((row) => row.name).slice(0, 4),
      );
      if (count > 4) {
        await people.getByRole("button", { name: "Next workers page", exact: true }).click();
        await expect(people.getByRole("button", { name: "Worker 7", exact: true })).toBeVisible();
        await people.getByRole("button", { name: "Worker 7", exact: true }).click();
      } else await people.getByRole("button", { name: "Worker 3", exact: true }).click();

      const work = f.page.getByRole("region", { name: "Work", exact: true });
      await expect(work.getByText(/Serving coffee/)).toBeVisible();
      await expect(work.getByText(/Monday 09:00–17:00/)).toBeVisible();
      await expect(work.locator("button,input,select")).toHaveCount(0);
      assert.equal(f.requests.length, 0);
      await f.finish();
    }
  }
  {
    const f = await mount(false, 390, {
      cleanName: true,
      prepareSeed(seed) {
        seed.settings.venues[0].accessView.managerIds = ["player", "mara"];
      },
    });
    await f.page.evaluate(() => {
      const host = document.createElement("marinara-capability-villages");
      host.className = "marinara-capability-villages-desk-container";
      document.body.append(host);
      host.append(document.getElementById("root"));
    });
    await f.page.addScriptTag({ content: styles.outputFiles[0].text });
    await f.page.getByRole("button", { name: "About", exact: true }).click();
    await expect(f.page.getByRole("button", { name: /Runs this Venue|Venue managers/ })).toHaveCount(0);
    await f.page.getByRole("button", { name: "Assignments", exact: true }).click();
    await f.page.getByRole("button", { name: /^Workers/ }).click();
    await f.page.getByRole("button", { name: /^Venue managers/ }).click();
    await f.page.setViewportSize({ width: 320, height: 448 });
    const choices = f.page.locator(".villages-manage-people .marinara-capability-villages-directory-card");
    const firstChoice = await choices.first().boundingBox();
    const secondChoice = await choices.nth(1).boundingBox();
    assert.equal(firstChoice.y, secondChoice.y, "Two manager choices fit a narrow phone");
    const cancel = f.page.getByRole("button", { name: "Cancel", exact: true });
    const lastChoice = await choices.last().boundingBox();
    assert.ok(lastChoice.y + lastChoice.height <= (await cancel.boundingBox()).y, "Choices leave Cancel accessible");
    await cancel.click();
    await f.page.getByRole("button", { name: /^Venue managers/ }).click();
    await f.page.getByRole("button", { name: "Nobody", exact: true }).click();
    await f.page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => f.requests.length).toBe(1);
    assert.equal(f.requests[0].body.action, "venue-policy");
    assert.deepEqual(f.requests[0].body.managerIds, []);
    await expect(f.page.locator(".marinara-capability-villages-venue-navigation button")).toBeDisabled();
    await f.page.setViewportSize({ width: 390, height: 844 });
    await f.page.evaluate(() => window.h.revision());
    await expect(f.page.getByRole("button", { name: "You", exact: true })).toHaveAttribute("aria-pressed", "true");
    await f.reply(0);
    await expect(f.page.getByRole("heading", { name: "Venue managers", exact: true })).toBeVisible();
    await f.page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(f.page.getByRole("heading", { name: "Workers", exact: true })).toBeVisible();
    await f.page.getByRole("button", { name: "← Assignments", exact: true }).click();
    await expect(f.page.getByRole("button", { name: /^Visitors/ })).toHaveCount(0);
    await f.page.getByRole("button", { name: "Zones", exact: true }).click();
    await f.page.getByRole("region", { name: "Zones", exact: true }).getByRole("button").first().click();
    await f.page.getByRole("button", { name: "Schedule", exact: true }).click();
    const schedule = f.page.getByRole("dialog", { name: "Schedule", exact: true });
    await schedule.getByLabel("Set times", { exact: true }).check();
    await f.page.evaluate(() => window.h.revision());
    await expect(schedule).toHaveCount(0);
    await f.page.getByRole("button", { name: "Schedule", exact: true }).click();
    await expect(
      f.page.getByRole("dialog", { name: "Schedule", exact: true }).getByLabel("Any time", { exact: true }),
    ).toBeChecked();
    await f.page.getByRole("button", { name: "Cancel", exact: true }).click();
    await f.page.getByLabel("Entry", { exact: true }).selectOption("permission-required");
    await expect.poll(() => f.requests.length).toBe(2);
    await f.page.evaluate(() => window.h.world());
    await f.reply(1);
    await expect.poll(() => f.page.evaluate(() => window.h.read().setting)).toBe("New world");
    await expect(f.page.getByLabel("Entry", { exact: true })).toHaveValue("public");
    await f.finish();
  }
});
