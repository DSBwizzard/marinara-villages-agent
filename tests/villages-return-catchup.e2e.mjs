import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, expect, fulfill, mockEngineLookups, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { placesPage } from "./fixtures/villages-places.fixture.mjs";
import { snapshot as fixture, mapImage, now } from "./fixtures/villages-scene-browser.fixture.mjs";
import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";

const { authorSceneResponse } = await scenePlaybackFixtures();

const catchupButtons =
  /^(?:Village unavailable|Agendas need attention|Catch-up blocked|Catching up…|Preparing Agendas)$/;
const noRecovery = /retry|repair|recover departure|end scene/i;
const scene = {
  id: "catchup-scene",
  placeId: "mill",
  placeName: "The Mill",
  area: "outside",
  zoneId: "exterior",
  version: 2,
  sceneRevision: 1,
  status: "active",
  startedAt: now,
  lastActivityAt: now,
  activeIds: ["mara"],
  initialActiveIds: ["mara"],
  participants: [{ characterId: "mara", name: "Mara", doing: "listening" }],
  submissions: [],
  lines: [
    {
      id: "opening",
      kind: "dialogue",
      role: "assistant",
      speakerId: "mara",
      name: "Mara",
      content: "Welcome to the mill.",
      at: now,
      heardBy: ["mara"],
    },
  ],
};
const letter = {
  scope: fixture.worldScope,
  thread: { id: "personal:mara", residentId: "mara", residentName: "Mara", revision: 1 },
  message: {
    id: "letter",
    token: "read-fixture",
    fromId: "mara",
    preview: "A note from Mara",
    text: "Meet me near the market.",
    at: now,
    status: "delivered",
    read: false,
    replyPending: false,
    retryAvailable: false,
  },
};

const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  for (const width of [1440, 390, 320]) {
    const height = width === 320 ? 640 : width === 390 ? 844 : 900;
    const mobile = width < 600;
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: mobile });
    page.setDefaultTimeout(8000);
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

    let failPresence = width === 390;
    let failCatchup = !failPresence;
    let failStart = false;
    let agendaStarts = 0;
    let retryWrites = 0;
    let readWrites = 0;
    let activeScene = false;
    let batch = null;
    let agenda = { expired: true, completed: 1, total: 2, admissionPending: true };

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
      if (
        (path.endsWith("/background/presence") && failPresence) ||
        (path.endsWith("/background/catchup") && failCatchup)
      ) {
        await fulfill(route, {
          status: 503,
          json: { error: "HTTP 503 from the service", private: "internal address" },
        });
        return;
      }
      if (path.endsWith("/background/catchup/agendas")) {
        agendaStarts++;
        if (failStart) {
          await fulfill(route, { status: 503, json: { error: "HTTP 503 from the service" } });
          return;
        }
        agenda = { ...agenda, admissionPending: false, working: true };
        value = { agenda };
      } else if (path.endsWith("/background/catchup/retry") || path.endsWith("/background/retry")) {
        retryWrites++;
        if (path.endsWith("/background/retry") && agenda?.failure) {
          const body = route.request().postDataJSON();
          assert.equal(body.id, agenda.failure.id);
          assert.equal(body.expectedInstanceId, "held-week");
          assert.equal(body.expectedAttempt, 2);
          assert.equal(body.weekChoice, mobile ? "routine" : "renew");
          agenda = { expired: false, completed: 2, total: 3, basic: ["Fenn"] };
          await fulfill(route, { status: 200, json: fixture });
          return;
        }
        if (path.endsWith("/background/catchup/retry") && batch?.retryPreparation) {
          const { batchId, opportunityId, actionId, instanceId, attempt } = route.request().postDataJSON();
          assert.equal(batchId, batch.id);
          assert.equal(opportunityId, batch.retryPreparation.opportunityId);
          assert.match(actionId, /^[a-zA-Z0-9-]+$/);
          assert.equal(instanceId, undefined);
          assert.equal(attempt, undefined);
          batch = { id: batchId, status: "running", completed: 1, total: 2 };
          await fulfill(route, { status: 200, json: { batch } });
          return;
        }
        if (path.endsWith("/background/catchup/retry") && (batch?.savedApplication || batch?.retryGeneration)) {
          const recovery = batch.savedApplication ?? batch.retryGeneration;
          assert.equal(route.request().postDataJSON().savedReply, recovery.savedReply);
          const { batchId, actionId, instanceId, attempt } = route.request().postDataJSON();
          assert.equal(batchId, batch.id);
          assert.equal(instanceId, recovery.instanceId);
          assert.equal(attempt, recovery.attempt);
          assert.match(actionId, /^[a-zA-Z0-9-]+$/);
          batch = { id: batchId, status: "running", completed: 0, total: 1 };
          await fulfill(route, { status: 200, json: { batch } });
          return;
        }
        await fulfill(route, { status: 409, json: { error: "No retry expected." } });
        return;
      } else if (path.endsWith("/background/catchup")) value = { batch, agenda };
      else if (path.endsWith("/rooms/active") || path.endsWith("/rooms/activity"))
        value = { session: activeScene ? scene : null, debugDiscardEnabled: false };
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
      else if (path.endsWith("/mailbox"))
        value = {
          scope: letter.scope,
          letters: [letter],
          total: 1,
          pendingCorrespondents: [],
          recovery: [],
          recoveryTotal: 0,
        };
      else if (path.endsWith("/messages/letter")) value = letter;
      else if (path.endsWith("/mailbox/threads/personal%3Amara/read")) {
        readWrites++;
        await fulfill(route, { status: 409, json: { error: "Wait for the Village." } });
        return;
      } else if (path.endsWith("/places")) value = placesPage(fixture, searchParams.get("query") ?? "");
      await fulfill(route, { status: 200, json: authorSceneResponse(value, fixture.worldScope) });
    });

    const load = async () => {
      await page.goto("http://villages.test/");
      await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    };
    const chip = page.getByRole("button", { name: catchupButtons, exact: true });
    const details = page.getByRole("region", { name: catchupButtons, exact: true });
    const more = page
      .getByRole("navigation", { name: "Village exploration" })
      .getByRole("button", { name: "More", exact: true });
    const showDetails = async () => {
      if ((await chip.getAttribute("aria-expanded")) !== "true") {
        if (mobile) await chip.tap();
        else await chip.click();
      }
      await expect(details).toBeVisible();
      await expect(details.getByRole("heading", { name: "While you were away" })).toBeVisible();
      await expect(details.getByRole("button", { name: noRecovery })).toHaveCount(0);
    };
    const closeDetails = async () => {
      await chip.press("Escape");
      await expect(chip).toHaveAttribute("aria-expanded", "false");
      await expect(chip).toBeFocused();
      await expect(details).toBeHidden();
    };
    const checkGeometry = async (content, header, name, leftBoundary = 0) => {
      await expect(content).toBeVisible();
      const before = await content.boundingBox();
      await showDetails();
      const bounds = await details.boundingBox();
      const trigger = await chip.boundingBox();
      const heading = await header.boundingBox();
      assert.ok(trigger.y >= heading.y + heading.height, name + " chip sits below its header");
      assert.ok(trigger.x >= leftBoundary && trigger.x - leftBoundary < 24, name + " chip sits at the upper left");
      assert.ok(bounds.y > trigger.y && bounds.y + bounds.height <= height, name + " panel fits on screen");
      assert.ok(bounds.width <= width - 16 && bounds.height <= height / 2, name + " panel stays compact");
      assert.deepEqual(await content.boundingBox(), before, name + " content keeps its size and position");
      assert.equal(await content.evaluate((node) => !!node.closest("[inert]")), false);
      await page.screenshot({ path: resolve(".build-tmp/catchup-chip-" + name + "-" + width + ".png") });
      await closeDetails();
    };

    await load();
    const prefix = "marinara-capability-villages";
    const map = page.locator("." + prefix + "-stage[data-exploration=true]");
    const mapHeader = page.locator("." + prefix + "-home-bar:visible");
    if (mobile) {
      await expect(more).toHaveAttribute("aria-description", "Village unavailable");
      await expect(more.locator("span").filter({ hasText: "!" })).toBeVisible();
      await expect(chip).toHaveCount(0);
      await page.screenshot({ path: resolve(".build-tmp/catchup-map-more-" + width + ".png") });
      await more.tap();
      await expect(page.locator('[data-desk="settings"]')).toBeVisible();
      await expect(details).toBeVisible();
      const picker = await page.getByRole("combobox", { name: "Section", exact: true }).boundingBox();
      assert((await chip.boundingBox()).y >= picker.y + picker.height, "The chip leaves the section picker available");
    } else {
      await expect(chip).toHaveAccessibleName("Village unavailable");
      await checkGeometry(map, mapHeader, "map");
    }
    await showDetails();
    await expect(details).toContainText("The Village service is temporarily unavailable.");
    await details.getByRole("button", { name: "Copy error report" }).click();
    const outageReport = await page.evaluate(() => globalThis.catchupErrorReport);
    assert.match(outageReport, /HTTP: 503/);
    assert.doesNotMatch(outageReport, /internal address|background\/presence|background\/catchup/);
    await closeDetails();

    if (width !== 320) {
      if (mobile) {
        await page
          .locator('[data-desk="settings"]')
          .getByRole("button", { name: /Return to village|← Village/ })
          .first()
          .click();
      }
      await page.getByRole("button", { name: "The Market", exact: true }).click();
      const venue = page.getByRole("region", { name: "Venue", exact: true });
      const visit = venue.getByRole("button", { name: "Visit venue" });
      const sections = venue.getByRole("navigation", { name: "Venue sections" });
      await expect(visit).toBeVisible();
      const visitBefore = await visit.boundingBox();
      const tabsBefore = await sections.boundingBox();
      await showDetails();
      const panel = await details.boundingBox();
      const trigger = await chip.boundingBox();
      const back = venue.getByRole("button", { name: "Back to map" });
      const backBox = await back.boundingBox();
      assert(trigger.x > backBox.x + backBox.width, "The floating Venue chip is clear of the back button");
      assert.deepEqual(await visit.boundingBox(), visitBefore);
      assert.deepEqual(await sections.boundingBox(), tabsBefore);
      assert(
        mobile
          ? panel.y >= visitBefore.y + visitBefore.height && panel.y + panel.height <= height
          : panel.x >= tabsBefore.x + tabsBefore.width,
        "The expanded Venue panel is clear of tabs and Visit",
      );
      await page.screenshot({ path: resolve(".build-tmp/catchup-chip-venue-" + width + ".png") });
      if (mobile) {
        await closeDetails();
        await sections.getByRole("button", { name: "Zones", exact: true }).click();
        const link = venue.getByRole("button", { name: "Zone connections" });
        const before = await link.boundingBox();
        await expect.poll(async () => (await chip.boundingBox()).y).toBeGreaterThan(before.y + before.height);
        await showDetails();
        assert.deepEqual(await link.boundingBox(), before);
        assert((await details.boundingBox()).y > before.y + before.height);
        await closeDetails();
        await link.click();
        await venue.getByRole("button", { name: "← Zones", exact: true }).click();
      }
      await back.click();
      await expect(map).toBeVisible();
      await page.getByRole("button", { name: /^Village menu/ }).click();
      await page.getByRole("button", { name: "Mailbox", exact: true }).click();
      const mailbox = page.getByRole("dialog", { name: "Mailbox", exact: true });
      const desk = page.locator('[data-desk="mailbox"]');
      const stage = desk.locator("." + prefix + "-desk-stage");
      await expect(desk).toHaveAttribute("data-phase", "open");
      await expect(mailbox).toBeVisible();
      const mailboxHeader = mailbox.locator(".villages-letter-list-head");
      await checkGeometry(mailbox, mailboxHeader, "mailbox", mobile ? 0 : (await stage.boundingBox()).x);
      if (mobile) {
        const bar = await desk.locator("." + prefix + "-desk-header").boundingBox();
        const trigger = await chip.boundingBox();
        assert(trigger.y + trigger.height <= bar.y, "The floating chip clears the bottom navigation");
      }
      await mailbox.locator(".villages-letter-row").click();
      await expect(mailbox.getByText("Catch-up must finish before you can open this letter.")).toBeVisible();
      await expect(mailbox.getByText(letter.message.text, { exact: true })).toHaveCount(0);
      assert.equal(readWrites, 0, "Reading during catch-up does not send a mark-read request");
      if (mobile) await mailbox.getByRole("button", { name: "← Inbox", exact: true }).click();
      await desk
        .getByRole("button", { name: /Return to village|← Village/, exact: false })
        .first()
        .click();
      await expect(desk).toBeHidden();
      const people = page.getByRole("button", { name: "People", exact: true });
      if (!(await people.isVisible())) await page.getByRole("button", { name: "More", exact: true }).click();
      await people.click();
      await page.locator('[data-desk="people"]').waitFor();
      await page
        .getByRole("navigation", { name: mobile ? "Village exploration" : "Village navigation", exact: true })
        .getByRole("button", { name: mobile ? "More" : "Settings", exact: true })
        .click();
      if (mobile) {
        const picker = page.getByRole("combobox", { name: "Section", exact: true });
        const guide = page.getByText("How Scenes work", { exact: true });
        await expect(guide).toBeVisible();
        await expect(chip).toBeVisible();
        const trigger = await chip.boundingBox();
        const menu = await picker.boundingBox();
        const summary = await guide.boundingBox();
        assert(trigger.y >= menu.y + menu.height, "Catch-up clears the Settings picker");
        assert(trigger.x >= summary.x + summary.width, "The Scene guide remains a separate touch target");
        await picker.selectOption("repair");
      } else await page.getByRole("button", { name: "REPAIR", exact: true }).click();
      const repair = page.locator(".villages-repair");
      await expect(repair).toBeVisible();
      await checkGeometry(repair, repair.locator(".repair-chrome"), "repair");
      await repair.getByRole("button", { name: /Return to village/i }).click();
      await expect(repair).toBeHidden();
      if (mobile) await more.tap();
    }

    failPresence = false;
    failCatchup = false;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(chip).toHaveAccessibleName("Agendas need attention");
    await showDetails();
    await expect(details.getByRole("button", { name: "Prepare today’s Agendas" })).toBeEnabled();
    await page.screenshot({ path: resolve(".build-tmp/catchup-chip-action-" + width + ".png") });
    failStart = width === 320;
    await details.getByRole("button", { name: "Prepare today’s Agendas" }).click();
    assert.equal(agendaStarts, 1);
    if (failStart) {
      await expect(chip).toHaveAccessibleName("Village unavailable");
      await expect(chip).toHaveAccessibleName("Agendas need attention", { timeout: 8000 });
      await expect(details.getByRole("button", { name: "Prepare today’s Agendas" })).toHaveCount(0);
    } else {
      await expect(chip).toHaveAccessibleName("Preparing Agendas");
      await expect(details).toContainText("1 of 2 ready");
    }

    if (!failStart) {
      activeScene = true;
      await load();
      const live = page.getByRole("complementary", { name: "Outside The Mill" });
      await expect(chip).toHaveAccessibleName("Preparing Agendas");
      await live.getByRole("textbox").first().fill("Hello again.");
      await expect(live.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await showDetails();
    }
    agenda = null;
    batch = { id: "batch", status: "running", completed: 0, total: 1, activity: "relationships" };
    await expect(details).toContainText("Updating relationships", { timeout: 8000 });
    batch = { ...batch, issue: "authority" };
    await expect(details).toContainText("Looking for a matching checkpoint…", { timeout: 8000 });
    batch = {
      ...batch,
      status: "failed",
      savedWork: true,
      failureMessage: "No checkpoint matches this catch-up and its saved requests.",
      diagnostic: { code: "CATCHUP_CHECKPOINT_UNMATCHED", privateCheckpointId: "unpublished-checkpoint-id" },
    };
    await expect(chip).toHaveAccessibleName("Catch-up blocked", { timeout: 8000 });
    await expect(details).toContainText(batch.failureMessage);
    await expect(details.getByRole("button", { name: noRecovery })).toHaveCount(0);
    await details.getByRole("button", { name: "Copy error report", exact: true }).click();
    const blockedReport = await page.evaluate(() => globalThis.catchupErrorReport);
    assert.match(blockedReport, /Code: CATCHUP_CHECKPOINT_UNMATCHED/);
    assert.doesNotMatch(blockedReport, /unpublished-checkpoint-id/);
    await closeDetails();

    if (width !== 320) {
      activeScene = true;
      await load();
      const sceneView = page.getByRole("complementary", { name: "Outside The Mill" });
      const sceneHeader = sceneView.locator("." + prefix + "-chat-head");
      await expect(chip).toHaveAccessibleName("Catch-up blocked", { timeout: 8000 });
      await checkGeometry(sceneView, sceneHeader, "scene");
      await expect(sceneView.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    }

    batch = {
      id: "purchased",
      status: "failed",
      completed: 0,
      total: 1,
      issue: "generation",
      savedWork: true,
      savedApplication: { instanceId: "local-instance", attempt: 1, savedReply: "a".repeat(64) },
    };
    await expect(chip).toHaveAccessibleName("Catch-up blocked", { timeout: 8000 });
    if ((await chip.getAttribute("aria-expanded")) !== "true") await chip.click();
    await expect(details).toContainText("Applying it uses no model credits.");
    await details.getByRole("button", { name: "Use saved reply", exact: true }).click();
    await expect(chip).toHaveAccessibleName("Catching up…");

    batch = {
      id: "blocked-prep",
      status: "failed",
      completed: 1,
      total: 2,
      issue: "preparation",
      retryPreparation: { opportunityId: "remaining" },
    };
    await showDetails();
    await expect(details).toContainText("1 of 2 complete");
    await details.getByRole("button", { name: "Resume catch-up", exact: true }).click();
    await expect(chip).toHaveAccessibleName("Catching up…");
    batch = {
      id: "limited-output",
      status: "failed",
      completed: 0,
      total: 1,
      issue: "generation",
      failureMessage: "The model’s reply was cut short.",
      retryGeneration: { instanceId: "retry-instance", attempt: 1 },
    };
    await expect(chip).toHaveAccessibleName("Catch-up blocked", { timeout: 8000 });
    if ((await chip.getAttribute("aria-expanded")) !== "true") await chip.click();
    await expect(details).toContainText("Retry uses a new model request.");
    await details.getByRole("button", { name: "Retry catch-up", exact: true }).click();
    await expect(chip).toHaveAccessibleName("Catching up…");
    batch = null;
    agenda = { expired: false, completed: 1, total: 2 };
    await expect(chip).toHaveAccessibleName("Preparing Agendas", { timeout: 8000 });
    await showDetails();
    await expect(details).toContainText("Preparing next week’s Agendas");
    agenda = {
      expired: true,
      completed: 1,
      total: 3,
      basic: ["Fenn"],
      failure: {
        name: "Mara",
        message: "The previous request may have been billed.",
        id: "weekly",
        expectedAttempt: 2,
        expectedInstanceId: "held-week",
        currentWeek: true,
      },
    };
    await expect(details).toContainText("regular routine this week", { timeout: 8000 });
    await expect(details).toContainText("Fenn follows a basic routine.");
    await expect(details).toContainText("model credits");
    assert.equal(retryWrites, 3);
    await details.getByRole("button", { name: mobile ? "Use regular routine" : "Retry Mara’s Agenda" }).click();
    await expect(chip).toHaveCount(0, { timeout: 8000 });
    assert.equal(retryWrites, 4);
    await page.close();
  }
});
