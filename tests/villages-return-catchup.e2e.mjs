import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, expect, fulfill, mockEngineLookups, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { placesPage } from "./fixtures/villages-places.fixture.mjs";
import { snapshot as fixture, mapImage } from "./fixtures/villages-scene-browser.fixture.mjs";

const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  for (const width of [1440, 390, 320]) {
    const height = width === 320 ? 640 : width === 390 ? 844 : 900;
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 600 });
    await mockEngineLookups(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text) => {
            globalThis.catchupErrorReport = text;
          },
        },
      });
    });
    let reads = 0;
    let failPresence = width === 390;
    let retries = 0;
    let agendaRetries = 0;
    let agendaRequestRetries = 0;
    let agenda = null;
    let batch = {
      id: "batch",
      status: "failed",
      completed: 0,
      total: 1,
      settlementRequired: false,
      issue: "generation",
      activity: "residents",
    };
    await page.route("http://villages.test/", (route) =>
      fulfill(route, {
        status: 200,
        contentType: "text/html",
        body: "<style>html,body{margin:0;font-family:Arial}html{font-size:17px}marinara-capability-villages{display:block;height:100vh}</style><marinara-capability-villages></marinara-capability-villages>",
      }),
    );
    await page.route("**/api/villages**", async (route) => {
      const { pathname: path, searchParams } = new URL(route.request().url());
      let value = structuredClone(fixture);
      if (path.endsWith("/background/catchup/retry")) {
        retries++;
        batch = { ...batch, status: "running", issue: null };
        value = { batch };
      } else if (path.endsWith("/background/catchup/agendas")) {
        agendaRetries++;
        agenda = { ...agenda, admissionPending: false };
        value = { agenda };
      } else if (path.endsWith("/background/retry")) {
        agendaRequestRetries++;
        const retry = route.request().postDataJSON();
        assert.equal(retry.expectedAttempt, 2);
        assert.equal(retry.expectedInstanceId, "retry-one");
        agenda = { ...agenda, failure: undefined, working: true };
        value = {};
      } else if (path.endsWith("/background/presence") && failPresence) {
        failPresence = false;
        await fulfill(route, {
          status: 409,
          json: {
            error: "The Village return could not be checked.",
            supportDiagnostic: { code: "WORLD_ACTION_BLOCKED" },
          },
        });
        return;
      } else if (path.endsWith("/background/catchup")) {
        if (++reads === 1) {
          await fulfill(route, { status: 500, json: { error: "Catch-up status is unavailable." } });
          return;
        }
        value = { batch, agenda };
      } else if (path.endsWith("/rooms/active")) value = { session: null, debugDiscardEnabled: false };
      else if (path.endsWith("/repair"))
        value = {
          seed: fixture.worldScope,
          identity: fixture.worldScope,
          records: [],
          history: [],
          historyOffset: 0,
          historyTotal: 0,
          checkpoints: [],
          checkpointOffset: 0,
          checkpointTotal: 0,
          people: [],
          sceneOpen: false,
        };
      else if (path.endsWith("/town-map")) value = { image: mapImage };
      else if (path.endsWith("/rooms/archive")) value = { visits: [], total: 0 };
      else if (path.endsWith("/places")) value = placesPage(fixture, searchParams.get("query") ?? "");
      await fulfill(route, { status: 200, json: value });
    });
    await page.goto("http://villages.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await expect(page.getByRole("alert").filter({ hasText: "Catch-up status is unavailable" })).toBeVisible();
    const dialog = page.getByRole("dialog", { name: "Catching up..." });
    await expect(dialog).toBeVisible({ timeout: 8000 });
    await expect(dialog).toContainText("Couldn’t finish an activity request.");
    await expect(dialog).toContainText("additional model request");
    await expect(dialog.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    assert.ok((await dialog.boundingBox()).width <= Math.min(400, width - 16), "The catch-up dialog stays compact.");
    await expect(dialog.getByRole("heading", { name: "Catching up...", exact: true }).locator("*")).toHaveCount(0);
    if (width === 390) {
      const returnRow = dialog.getByRole("listitem").filter({ hasText: "The Village return could not be checked." });
      await returnRow.getByRole("button", { name: "Copy error report", exact: true }).click();
      const report = await page.evaluate(() => globalThis.catchupErrorReport);
      assert.match(report, /Code: WORLD_ACTION_BLOCKED/);
      assert.doesNotMatch(report, /background\/presence|The Village return could not be checked/);
      await returnRow.getByRole("button", { name: "Retry return", exact: true }).click();
      await expect(returnRow).toHaveCount(0);
    }
    await dialog.getByRole("button", { name: "REPAIR", exact: true }).click();
    const recovery = page.locator(".villages-repair");
    await expect(recovery).toBeVisible();
    await expect(dialog).toBeHidden();
    await recovery.getByRole("button", { name: /Return to village/i }).click();
    await expect(dialog).toBeVisible();
    if (width !== 320) {
      batch = { ...batch, status: "running", issue: "authority" };
      await expect(dialog).toContainText("Looking for a matching checkpoint…", { timeout: 8000 });
      await expect(dialog.getByRole("button", { name: /Recover departure|Retry|REPAIR/i })).toHaveCount(0);
      batch = {
        ...batch,
        status: "failed",
        failureMessage: "No checkpoint matches this catch-up and its saved requests.",
        savedWork: true,
        diagnostic: { code: "CATCHUP_CHECKPOINT_UNMATCHED", privateCheckpointId: "unpublished-checkpoint-id" },
      };
      const blocked = page.getByRole("dialog", { name: "Catch-up blocked", exact: true });
      await expect(blocked).toBeVisible({ timeout: 8000 });
      await expect(blocked).toContainText(batch.failureMessage);
      assert.ok((await blocked.boundingBox()).width <= Math.min(400, width - 16));
      await page.screenshot({ path: resolve(".build-tmp/catchup-departure-blocked-" + width + ".png") });
      const copy = blocked.getByRole("button", { name: "Copy error report", exact: true });
      await copy.click();
      const report = await page.evaluate(() => globalThis.catchupErrorReport);
      assert.match(report, /Code: CATCHUP_CHECKPOINT_UNMATCHED/);
      assert.doesNotMatch(report, /unpublished-checkpoint-id/);
      await expect(blocked.getByRole("button", { name: /Recover departure|Retry|REPAIR/i })).toHaveCount(0);
      batch = { ...batch, failureMessage: undefined, savedWork: undefined, diagnostic: undefined };
    }
    batch.issue = "preparation";
    await expect(dialog).toContainText("Couldn’t start catch-up.", { timeout: 8000 });
    await expect(dialog).not.toContainText("additional model request");
    await page.screenshot({ path: resolve(`.build-tmp/catchup-review-paused-${width}.png`) });
    await expect(dialog.getByRole("button", { name: /Skip|Continue/ })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Retry", exact: true }).click();
    const reviewRow = dialog.getByRole("listitem").filter({ hasText: "Reviewing the absence" });
    await expect(reviewRow).toHaveAttribute("data-state", "running");
    assert.equal(retries, 1);
    if (width === 390) {
      batch = { ...batch, automaticRetryReason: "The model returned an empty reply." };
      await expect(reviewRow.getByRole("status")).toContainText("Retrying automatically", { timeout: 8000 });
      await expect(reviewRow).toContainText("The model returned an empty reply.");
      await expect(dialog.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
    }
    agenda = {
      expired: true,
      completed: 2,
      total: 3,
      working: true,
      automaticRetryReason: "The planner returned an empty reply.",
    };
    batch = { ...batch, status: "completed", completed: 1, automaticRetryReason: undefined };
    const completedRow = dialog.getByRole("listitem").filter({ hasText: "Absence review complete" });
    const agendaRow = dialog.getByRole("listitem").filter({ hasText: "Preparing today’s Agendas" });
    await expect(completedRow).toHaveAttribute("data-state", "complete", { timeout: 8000 });
    await expect(agendaRow).toHaveAttribute("data-state", "running");
    await expect(agendaRow).toContainText("2 of 3 ready");
    await expect(agendaRow.getByRole("status")).toContainText("Retrying automatically");
    await expect(agendaRow).toContainText("The planner returned an empty reply.");
    await expect(dialog.getByRole("button", { name: /Skip|Continue|^Retry/i })).toHaveCount(0);
    const bounds = await dialog.boundingBox();
    assert.ok(bounds.y > 0 && bounds.y + bounds.height < height, "The task list fits in the viewport.");
    assert.equal(await dialog.evaluate((card) => card.scrollWidth > card.clientWidth), false);
    await page.screenshot({ path: resolve(`.build-tmp/catchup-task-list-${width}.png`) });
    if (width === 390) {
      agenda = {
        ...agenda,
        working: false,
        automaticRetryReason: undefined,
        failure: {
          name: "Mara",
          message: "The planner returned an empty reply.",
          id: "failed-agenda",
          expectedAttempt: 2,
          expectedInstanceId: "retry-one",
          diagnostic: { code: "WORK_REPLY_EMPTY", detail: "private request detail" },
        },
      };
      await expect(agendaRow).toHaveAttribute("data-state", "paused", { timeout: 8000 });
      await expect(agendaRow).toContainText("2 of 3 ready");
      await expect(agendaRow.getByRole("status")).toHaveCount(0);
      await page.screenshot({ path: resolve(".build-tmp/catchup-retry-failed-390.png") });
      await agendaRow.getByRole("button", { name: "Copy error report", exact: true }).click();
      await expect(agendaRow.getByRole("status")).toHaveText("Error report copied.");
      const report = await page.evaluate(() => globalThis.catchupErrorReport);
      assert.match(report, /Action: Prepare Agenda/);
      assert.match(report, /Code: WORK_REPLY_EMPTY/);
      assert.doesNotMatch(report, /Mara|retry-one|private request detail/);
      await agendaRow.getByRole("button", { name: "Retry", exact: true }).click();
      assert.equal(agendaRequestRetries, 1);
      await expect(agendaRow).toHaveAttribute("data-state", "running");
    }
    agenda = null;
    await expect(dialog).toBeHidden({ timeout: 8000 });
    agenda = { expired: false, completed: 1, total: 2 };
    const chip = page.getByRole("button", { name: "Preparing Agendas", exact: true });
    await expect(chip).toBeVisible({ timeout: 8000 });
    const mapChip = await chip.boundingBox();
    await page.locator('[data-pin-id="market"]').click();
    await expect(page.getByRole("heading", { name: "The Market", exact: true })).toBeVisible();
    const venueChip = await chip.boundingBox();
    assert.ok(venueChip.x < 20 && venueChip.y < 20, "the venue chip sits in the top-left corner");
    await chip.click();
    await expect(page.getByText("1 of 2 ready", { exact: true })).toBeVisible();
    await page.screenshot({ path: resolve(`.build-tmp/agenda-chip-venue-${width}.png`) });
    await page.getByRole("button", { name: "Back to map", exact: true }).click();
    await page
      .getByRole("navigation", { name: "Village exploration" })
      .getByRole("button", { name: "Locations", exact: true })
      .click();
    const locations = page.locator('[data-desk="places"]');
    const mobile = width <= 704;
    await expect(locations).toHaveAttribute("data-phase", "open");
    const locationSearch = locations.getByRole("searchbox", { name: "Search locations" });
    if (!mobile) await locationSearch.fill("Market");
    const market = locations.getByRole("button", { name: /^The Market/ });
    await expect(market).toBeVisible();
    const toggleAgenda = () => (width < 600 ? chip.tap() : chip.click());
    await toggleAgenda();
    const agendaDetails = page.getByRole("region", { name: "Agenda preparation" });
    await expect(agendaDetails).toContainText("1 of 2 ready");
    await expect(market).toBeVisible();
    await page.screenshot({ path: resolve(`.build-tmp/agenda-chip-locations-${width}.png`) });
    await toggleAgenda();
    await expect(agendaDetails).toBeHidden();
    await chip.press("Enter");
    await expect(agendaDetails).toBeVisible();
    await chip.press("Escape");
    await expect(agendaDetails).toBeHidden();
    await expect(market).toBeVisible();
    if (mobile) {
      await locations
        .getByRole("navigation", { name: "Village exploration" })
        .getByRole("button", { name: "Map", exact: true })
        .click();
    } else {
      await expect(locationSearch).toHaveValue("Market");
      await locations.getByRole("button", { name: /Return to village|← Village/, exact: true }).click();
    }
    await expect(locations).toHaveCount(0);
    const people = page.getByRole("button", { name: "People", exact: true });
    if (!(await people.isVisible())) await page.getByRole("button", { name: "More", exact: true }).click();
    await people.click();
    await expect(page.locator("[data-desk=people]")).toHaveAttribute("data-phase", "open");
    const menuNavigation = page.getByRole("navigation", {
      name: mobile ? "Village exploration" : "Village navigation",
      exact: true,
    });
    const returnButton = mobile
      ? menuNavigation.getByRole("button", { name: "Map", exact: true })
      : page.getByRole("button", { name: /Return to village|← Village/, exact: true });
    await expect(returnButton).toBeVisible();
    const menuChip = await chip.boundingBox();
    assert.ok(mapChip.x < 20, "the chip stays on the left on the Map");
    assert.ok(menuChip.x < 20 && menuChip.y < 20, "the menu chip sits in the top-left corner");
    await chip.click();
    await expect(page.getByText("1 of 2 ready", { exact: true })).toBeVisible();
    await returnButton.click({ trial: true });
    await page.screenshot({ path: resolve(`.build-tmp/agenda-chip-menu-${width}.png`) });
    await menuNavigation.getByRole("button", { name: "People", exact: true }).click({ trial: true });
    await page.keyboard.press("Escape");
    await expect(chip).toHaveAttribute("aria-expanded", "false");
    await expect(chip).toBeFocused();
    agenda = {
      ...agenda,
      failure: {
        name: "Mara",
        message: "The model reply was cut short. Retry to finish preparing Mara’s Agenda.",
        id: "failed-agenda",
        expectedAttempt: 1,
        expectedInstanceId: "attempt-one",
      },
    };
    await page.getByRole("button", { name: "Agenda preparation needs attention" }).click({ timeout: 8000 });
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    await returnButton.click({ trial: true });
    await menuNavigation.getByRole("button", { name: "People", exact: true }).click({ trial: true });
    await menuNavigation.getByRole("button", { name: mobile ? "More" : "Settings", exact: true }).click();
    delete agenda.failure;
    const sections = page.getByRole("combobox", { name: "Section", exact: true });
    if (width <= 700) await sections.selectOption("repair");
    else await page.getByRole("button", { name: "REPAIR", exact: true }).click();
    const repair = page.locator(".villages-repair");
    await expect(repair).toBeVisible();
    await expect(chip).toHaveCount(0);
    await repair.getByRole("button", { name: /Return to village/i }).click();
    await expect(repair).toBeHidden();
    await expect(chip).toBeVisible({ timeout: 8000 });
    if (!(await people.isVisible())) await page.getByRole("button", { name: "More", exact: true }).click();
    await people.click();
    agenda.expired = true;
    const agendaWait = page.getByRole("dialog", { name: "Catching up..." });
    await expect(agendaWait).toContainText("Preparing today’s Agendas", { timeout: 8000 });
    assert.ok(
      await page.locator(`[inert] [aria-label="${mobile ? "Village exploration" : "Village navigation"}"]`).count(),
    );
    await page.keyboard.press("Escape");
    await expect(agendaWait).toBeVisible();
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await expect(agendaWait).toContainText("Preparing today’s Agendas", { timeout: 8000 });
    if (width === 390) {
      agenda.admissionPending = true;
      await expect(agendaWait).toContainText("Today’s Agendas need preparation", { timeout: 8000 });
      await agendaWait.getByRole("button", { name: "Retry Agendas", exact: true }).click();
      await expect(agendaWait).toContainText("Preparing today’s Agendas");
      assert.equal(agendaRetries, 1);
    }
    agenda = null;
    await expect(agendaWait).toBeHidden({ timeout: 8000 });
    await page.close();
  }
});
