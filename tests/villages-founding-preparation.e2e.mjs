import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot as fixture } from "./fixtures/villages-scene-browser.fixture.mjs";

const browser = await chromium.launch({
  headless: true,
});
const screenshotDir = process.env.VILLAGES_SCREENSHOT_DIR;
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
await withBrowser(browser, async () => {
  for (const width of [1366, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 320 ? 480 : width === 390 ? 720 : 768 },
    });
    await mockEngineLookups(page);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const snapshot = structuredClone(fixture);
    snapshot.village.name = "Station Fields";
    snapshot.backgroundWork = [
      {
        id: "fixture-work",
        instanceId: "fixture-instance",
        kind: "wish",
        label: "Initial Wish",
        status: "running",
        attempt: 1,
        updatedAt: new Date().toISOString(),
        completedSteps: 0,
        requests: 1,
        tokens: null,
      },
    ];
    snapshot.villagers = [
      { characterId: "aqua", name: "Aqua" },
      { characterId: "feddy", name: "Feddy Fastbayer" },
      { characterId: "sneak", name: "Sneak McKnickit" },
    ];
    snapshot.settings.venues = [
      {
        ...structuredClone(fixture.settings.venues[0]),
        id: "aqua-home",
        name: "Aqua's living space",
        zones: [
          {
            id: "private:base",
            name: "Signal Loft",
            kind: "personal",
            description: "",
          },
        ],
      },
    ];
    snapshot.foundingPreparation = {
      canPlay: false,
      status: "pending",
      completedIds: [],
      currentId: "",
      error: "",
      venueDetailsSeeded: false,
      phase: "venues",
      stage: "model",
      modelName: "Fixture System",
      stageStartedAt: new Date().toISOString(),
      attempt: 1,
      privateSpacesReady: 0,
      privateSpacesTotal: 4,
    };
    let retries = 0;
    let retryBody;
    await page.route("http://villages.test/", (route) =>
      fulfill(route, {
        contentType: "text/html",
        body: "<style>html,body{margin:0;background:#171b25;color:white;font:16px Arial}marinara-capability-villages{display:block;height:100vh}</style><marinara-capability-villages></marinara-capability-villages>",
      }),
    );
    await page.route("**/api/villages**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/setup/preparation/retry")) {
        retries++;
        retryBody = route.request().postDataJSON();
        if (snapshot.foundingPreparation.status === "ready") {
          snapshot.backgroundWork[0].status = "failed";
          snapshot.backgroundWork[0].error = "Starting history output was truncated.";
        } else snapshot.foundingPreparation.status = "pending";
      }
      const response = path.endsWith("/catalog")
        ? { characters: [] }
        : path.endsWith("/rooms/active")
          ? { session: null }
          : path.endsWith("/connections")
            ? { systemConnectionId: "fixture", narrationConnectionId: "fixture", imageConnectionId: "disabled" }
            : path.endsWith("/usage/preview")
              ? {
                  requests: 7,
                  residents: [],
                  dollars: null,
                  unknownCosts: 7,
                  note: "One request per unfinished space.",
                }
              : path.endsWith("/usage")
                ? { visible: false }
                : path.endsWith("/agendas")
                  ? { villagers: [] }
                  : snapshot;
      return fulfill(route, { json: response });
    });
    await page.route("**/api/connections", (route) => fulfill(route, { json: [] }));
    await page.goto("http://villages.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    const root = page.locator(".villages-forging-preparing");
    await expect(root.getByRole("heading", { name: "Preparing your village" })).toBeVisible();
    await expect(root.getByRole("button", { name: "Enter village", exact: true })).toHaveCount(0);
    const status = root.getByRole("status");
    const progress = root.getByRole("progressbar", { name: "Founding progress" });
    const fits = async () => {
      await expect(root.locator(".villages-founding-progress")).toBeInViewport({ ratio: 1 });
      assert.ok(
        await root.evaluate(
          (element) =>
            element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1,
        ),
        "Founding fits without scrolling",
      );
    };
    await expect(status).toHaveText("Setting up venues…");
    await expect(progress).toBeVisible();
    await expect(root).not.toContainText("Fixture System");
    await expect(root).not.toContainText("Attempt");
    await fits();
    snapshot.foundingPreparation = {
      ...snapshot.foundingPreparation,
      venueDetailsSeeded: true,
      phase: "private-spaces",
      currentVenueId: "aqua-home",
      currentZoneId: "private:base",
      privateSpacesReady: 1,
    };
    await expect(status).toHaveText("Furnishing private spaces (2 of 4)…");
    await expect(progress).toHaveAttribute("value", "1");
    await expect(root).not.toContainText("Signal Loft");
    await fits();
    if (screenshotDir && width !== 320)
      await page.screenshot({ path: resolve(screenshotDir, `private-preparation-${width}.png`) });
    snapshot.foundingPreparation = {
      ...snapshot.foundingPreparation,
      phase: "residents",
      currentId: "aqua",
      currentVenueId: "",
      currentZoneId: "",
      privateSpacesReady: 4,
      currentTask: "routine",
      attempt: 4,
      completedIds: ["feddy"],
    };
    await expect(status).toHaveText("Planning Aqua’s week…");
    await expect(progress).toHaveAttribute("value", "6");
    await expect(root.getByRole("table")).toHaveCount(0);
    await fits();
    if (screenshotDir && width !== 320)
      await page.screenshot({ path: resolve(screenshotDir, `resident-preparation-${width}.png`) });
    snapshot.foundingPreparation = {
      status: "pending",
      canPlay: false,
      completedIds: [],
      currentId: "",
      error: "",
      venueDetailsSeeded: true,
    };
    await expect(status).toHaveText("Getting everyone settled…");
    snapshot.foundingPreparation = {
      ...snapshot.foundingPreparation,
      status: "failed",
      error: "Signal Loft. Output was truncated.",
    };
    await expect(root.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    await expect(root.getByText("Copy error report")).toBeHidden();
    await expect(root.getByText(/may charge for both/)).toBeVisible();
    await fits();
    const connections = root.getByText("Details and connections", { exact: true });
    await connections.click();
    await expect(root.getByText(/Output was truncated/)).toBeVisible();
    await connections.click();
    await root.getByRole("button", { name: "Retry", exact: true }).click();
    await expect.poll(() => retries).toBe(1);
    await expect(status).toHaveText("Getting everyone settled…");
    snapshot.foundingPreparation = {
      ...snapshot.foundingPreparation,
      status: "failed",
      tasksVersion: 1,
      canPlay: false,
      tasks: {
        aqua: {
          routine: { contract: 1, revision: "r", jobId: "j", status: "completed", attempt: 1, error: "", receipt: "r" },
          wish: { contract: 1, revision: "w", jobId: "k", status: "failed", attempt: 2, error: "Invalid response" },
        },
      },
    };
    snapshot.villagers.push({ characterId: "newcomer", name: "New arrival" });
    await expect(root.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await expect(root.getByRole("alert")).toContainText("Aqua’s Wish");
    await expect(root.getByText(/Invalid response/)).toBeHidden();
    await expect(root.getByRole("button", { name: /Retry/ })).toHaveCount(1);
    await fits();
    await expect(page.getByRole("button", { name: "More", exact: true })).toHaveCount(0);
    assert.equal(retries, 1, "Reloading a failed Founding does not retry it");
    const retry = root.getByRole("button", { name: "Retry", exact: true });
    assert.ok((await retry.boundingBox()).height >= 44);
    if (screenshotDir) await page.screenshot({ path: resolve(screenshotDir, `preparation-recovery-${width}.png`) });
    await retry.click();
    await expect.poll(() => retries).toBe(2);
    assert.match(retryBody.actionId, /^[a-zA-Z0-9-]+$/);
    assert.ok(
      await root.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      "no horizontal overflow",
    );
    assert.deepEqual(errors, []);
    await expect(root).toBeVisible();
    await expect(page.getByRole("button", { name: "More", exact: true })).toHaveCount(0);
    snapshot.foundingPreparation = {
      status: "ready",
      canPlay: false,
      startingHistoryReady: false,
      completedIds: ["aqua", "feddy", "sneak"],
      currentId: "",
      error: "",
    };
    snapshot.backgroundWork = [
      {
        id: "history-job",
        instanceId: "history-instance",
        kind: "starting-ties",
        label: "Starting history",
        status: "completed",
        attempt: 2,
        error: "",
        requests: 1,
        tokens: 50,
      },
    ];
    snapshot.foundingPreparation.startingLoreReview = {
      hash: "a".repeat(64),
      total: 4200,
      count: 30,
      fits: 23,
      fitTokens: 3180,
    };
    const conflict = {
      sourceHash: "history-source",
      actorIds: ["aqua"],
      residents: ["Aqua"],
      sourceIds: ["card:aqua:description", "card:feddy:backstory"],
      question: "Are Aqua and Feddy spouses or siblings?",
    };
    let inspected = 0,
      clarified = 0,
      historyRetries = 0;
    let inspection = { residents: [], processing: [], conflicts: [] };
    let loreChoices = 0;
    await page.route("**/api/villages/relationships/starting-lore", (route) => {
      assert.deepEqual(route.request().postDataJSON(), { hash: "a".repeat(64), choice: "limited" });
      loreChoices++;
      delete snapshot.foundingPreparation.startingLoreReview;
      return fulfill(route, { json: { ok: true } });
    });
    await page.route("**/api/villages/relationships/inspect", (route) => {
      inspected++;
      return fulfill(route, { json: inspection });
    });
    await page.route("**/api/villages/background/retry", (route) => {
      const body = route.request().postDataJSON();
      assert.equal(body.id, "history-job");
      assert.equal(body.expectedInstanceId, "history-instance");
      assert.equal(body.expectedAttempt, 2);
      assert.match(body.actionId, /^[a-zA-Z0-9-]+$/);
      historyRetries++;
      snapshot.backgroundWork[0].status = "running";
      snapshot.backgroundWork[0].attempt = 3;
      snapshot.backgroundWork[0].error = "";
      return fulfill(route, { json: {} });
    });
    await page.route("**/api/villages/relationships/clarifications", (route) => {
      clarified++;
      assert.deepEqual(route.request().postDataJSON(), {
        sourceHash: conflict.sourceHash,
        actorIds: conflict.actorIds,
        question: conflict.question,
        text: "They are siblings.",
      });
      snapshot.backgroundWork[0].status = "running";
      delete snapshot.foundingPreparation.historyConflict;
      return fulfill(route, { json: inspection });
    });
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await expect(root).toBeVisible();
    const history = root.getByRole("region", { name: "Starting history" });
    await fits();
    const lore = history.getByRole("region", { name: "Starting lore" });
    await expect(lore.getByRole("button", { name: "Use all 30 entries this time" })).toBeVisible();
    await expect(history.getByText("Model connections", { exact: true })).toBeInViewport({ ratio: 1 });
    assert.equal(loreChoices, 0);
    assert(await lore.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
    if (screenshotDir) await page.screenshot({ path: resolve(screenshotDir, "starting-lore-" + width + ".png") });
    await lore.getByRole("button", { name: /Use 23 entries/ }).click();
    await expect(lore).toHaveCount(0);
    assert.equal(loreChoices, 1);
    assert.equal(inspected, 0, "Private history is read only after explicit Inspect");
    const retryHistory = history.getByRole("button", { name: "Retry", exact: true });
    await retryHistory.click();
    await expect.poll(() => retries).toBe(3);
    await expect(history.getByText("Starting history output was truncated.")).toBeHidden();
    await expect(history.getByRole("alert")).toContainText("may charge for both");
    await fits();
    await connections.click();
    await expect(history.getByText("Starting history output was truncated.")).toBeVisible();
    await connections.click();
    await retryHistory.click();
    await expect.poll(() => historyRetries).toBe(1);
    await expect(status).toHaveText("Reading starting history…");
    inspection = { ...inspection, conflicts: [conflict] };
    snapshot.backgroundWork[0].status = "completed";
    snapshot.foundingPreparation.historyConflict = true;
    const review = root.getByText("Review question", { exact: true });
    await expect(review).toBeVisible();
    await expect(retryHistory).toHaveCount(0);
    assert.equal(inspected, 0, "No private content before review");
    await fits();
    await review.click();
    await expect(root.getByText(conflict.question, { exact: true })).toBeVisible();
    await root.getByRole("textbox", { name: "Clarification", exact: true }).fill("They are siblings.");
    assert.ok(
      await root.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      "History clarification fits the viewport",
    );
    if (screenshotDir) await page.screenshot({ path: resolve(screenshotDir, `starting-history-${width}.png`) });
    await root.getByRole("button", { name: "Use this history", exact: true }).click();
    await expect(root.getByRole("button", { name: "Use this history", exact: true })).toBeDisabled();
    assert.equal(clarified, 1, "Queued history cannot be resubmitted while the old conflict remains published");
    inspection = { ...inspection, conflicts: [] };
    snapshot.backgroundWork[0].status = "completed";
    snapshot.foundingPreparation.startingHistoryReady = true;
    snapshot.foundingPreparation.canPlay = true;
    await expect(root.getByText(/Station Fields is ready for you/)).toBeVisible();
    await root.getByRole("button", { name: "Next", exact: true }).click();
    await root.getByRole("button", { name: "Enter village", exact: true }).click();
    await expect(root).toHaveCount(0);
    await expect(page.getByRole("button", { name: "More", exact: true })).toBeVisible();
    assert.equal(clarified, 1, "One explicit clarification uses the existing source-bound route");
    assert.equal(retries, 3, "Clarifying history never retries completed preparation");
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log(
    "Founding preparation browser: venue/private/resident progress, entry gate, retries and private-content boundaries passed at desktop, 390px and 320px.",
  );
});
