import { clickCharacterTool } from "./fixtures/browser-diagnostics.mjs";
import { mockEngineLookups, fulfill, abort } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";

const browser = await chromium.launch({
  headless: true,
});
const tag = "marinara-capability-villages";
const snapshot = {
  status: "ready",
  isFounded: true,
  village: {
    name: "Test Village",
    setting: "A quiet village",
    dateLabel: "Day 1",
    weekday: "Monday",
    season: "Spring",
    dayPhase: "morning",
    instant: "2026-09-28T12:00:00.000Z",
    localTime: "8:00 AM",
    minuteOfDay: 480,
    timeZone: "America/Los_Angeles",
    hour: 8,
    minute: 0,
    weather: "Clear",
    dayIndex: 1,
    nextTransitionAt: "2026-09-28T18:00:00.000Z",
  },
  venueRequests: [],
  projects: [],
  residences: [],
  venueMail: [],
  villagers: [{ characterId: "mara", name: "Mara", summary: "", tags: [], missing: false, place: null }],
  foundingPreparation: null,
  settings: {
    characterSpeechColors: false,
    visitRetention: { mode: "forever", value: 0 },
    backgroundPace: "balanced",
    backgroundPaces: ["quiet", "balanced", "lively"],
    villageNameMaxLength: 80,
    playerPersonaId: "",
    playerPersonaName: "",
    playerPersonaMissing: false,
    setting: "A quiet village",
    settingMaxLength: 2000,
    foundingGuidance: "",
    worldFacts: [],
    selectedLorebookIds: [],
    loreTokenBudget: 1600,
    loreTokenBudgetMin: 200,
    loreTokenBudgetMax: 3200,
    foundingGuidanceMaxLength: 500,
    townMapLayoutPrompt: "",
    townMapNegativePrompt: "",
    venues: [],
    homeBuildingNames: {},
    maxPlaces: 20,
    maxVenueNameLength: 80,
    maxVenueNoteLength: 500,
    maxVenueImageUrlLength: 10000,
    maxVenueImageIdLength: 100,
    maxVenueImageBytes: 1000000,
    villageGalleryFolderName: "Villages",
    homeBuildings: [],
    defaultHomeBuilding: "small-home",
    setupHomeCount: 4,
    setupPlaceCount: 5,
    setupMinVillagerCount: 0,
    setupMaxVillagerCount: 3,
    maps: [],
    townMapImageMaxLength: 100000,
    townMapView: { fit: "cover", focusX: 50, focusY: 50, zoom: 1 },
    townMapExpectedWidth: 1280,
    townMapExpectedHeight: 720,
    townMapGenerationWidth: 1280,
    townMapGenerationHeight: 720,
    townMapZoomMin: 1,
    townMapZoomMax: 3,
    townMapZoomStep: 0.1,
  },
};

snapshot.backgroundWork = [
  {
    id: "villages-background-" + "a".repeat(64),
    instanceId: "10000000-0000-4000-8000-000000000000",
    kind: "agenda",
    subjectId: "mara",
    label: "Mara's agenda",
    status: "failed",
    attempt: 2,
    completedSteps: 3,
    requests: 4,
    tokens: null,
    error: "Wednesday unavailable",
    connectionPaused: true,
  },
];
snapshot.backgroundWork[0].failedAt = "2026-09-28T12:00:00.000Z";
snapshot.backgroundWork[0].failure = { cause: "provider_exception", stage: "dispatch" };
snapshot.backgroundWork.push({
  id: "villages-background-" + "b".repeat(64),
  instanceId: "20000000-0000-4000-8000-000000000000",
  kind: "wish-check",
  subjectId: "finished",
  label: "Finished Wish check",
  status: "completed",
  attempt: 1,
  completedSteps: 1,
  requests: 1,
  tokens: 200,
  error: "",
  connectionPaused: false,
});
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
await mockEngineLookups(page);
const errors = [],
  heartbeats = [],
  retries = [];
let acceptedRetries = 0;
await withBrowser(browser, async () => {
  await page.clock.install();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/villages**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/background/presence")) {
      heartbeats.push(route.request().postDataJSON());
      return fulfill(route, { json: { ready: true, snapshot } });
    }
    if (path.endsWith("/background/retry")) {
      const action = route.request().postDataJSON();
      assert.equal(action.expectedInstanceId, snapshot.backgroundWork[0].instanceId);
      retries.push(action);
      if (retries.length === 1) {
        acceptedRetries++;
        snapshot.backgroundWork[0].attempt++;
        await abort(route); // The server accepted it but its HTTP response was lost.
        return;
      }
      assert.deepEqual(action, retries[0], "retrying a lost response retains action ID and expected attempt");
      return fulfill(route, { json: snapshot });
    }
    if (path.endsWith("/debug/lore"))
      return fulfill(route, {
        json: {
          scope: "world",
          revision: 1,
          records: [
            {
              id: "last",
              at: "2026-11-26T12:00:00Z",
              purpose: "Scene",
              revision: 1,
              entries: [{ id: "entry", bookId: "book", name: "Village lore", targets: ["GM"] }],
            },
          ],
        },
      });
    if (path.endsWith("/repair"))
      return fulfill(route, {
        json: {
          seed: "world",
          identity: "world",
          people: [{ id: "mara", name: "Mara" }],
          records: [],
          history: [],
          historyTotal: 0,
          historyOffset: 0,
          checkpoints: [],
          checkpointTotal: 0,
          checkpointOffset: 0,
          sceneOpen: false,
        },
      });
    if (path.endsWith("/repair/records")) return fulfill(route, { json: { records: [], total: 0 } });
    const response = path.endsWith("/catalog")
      ? { characters: [] }
      : path.endsWith("/agendas")
        ? { villagers: [] }
        : path.endsWith("/rooms/active")
          ? { session: null }
          : path.endsWith("/connections")
            ? {}
            : path.endsWith("/narration")
              ? { tense: "present", person: "second", rating: "sfw" }
              : snapshot;
    return fulfill(route, { json: response });
  });
  await page.route("**/api/connections", (route) => fulfill(route, { json: [] }));
  await page.route("http://villages.test/", (route) =>
    fulfill(route, {
      contentType: "text/html",
      body: "<style>html,body{margin:0;width:100%;height:100%;font-family:Arial}marinara-capability-villages{display:block;width:100%;height:100%}</style><marinara-capability-villages></marinara-capability-villages>",
    }),
  );
  await page.goto("http://villages.test/");
  // HTTP LAN contexts lack randomUUID; exercise the production fallback.
  await page.evaluate(() => {
    Object.defineProperty(globalThis.crypto, "randomUUID", { value: undefined });
  });
  await page.addScriptTag({ path: resolve("packages/villages/client.js") });
  await expect.poll(() => heartbeats.some((beat) => beat.visible)).toBe(true);
  await page.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("button", { name: /^Lorebooks/ })).toBeVisible();
  await expect(page.getByText("Background work", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Debug", exact: true }).click();
  await page.getByRole("button", { name: "Back to Settings" }).click();
  await expect(page.getByRole("button", { name: "Retry unfinished work" })).toHaveCount(0);
  await page.getByRole("button", { name: "REPAIR", exact: true }).click();
  await expect(page.getByRole("button", { name: "Repair Mara", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Lorebooks/ })).toHaveCount(0);
  assert(
    await page
      .locator(".repair-pages")
      .evaluate(
        (element) =>
          element.getBoundingClientRect().bottom <=
          document.querySelector(".repair-footer").getBoundingClientRect().top,
      ),
    "the native portrait grid must keep paging above REPAIR footer",
  );
  await page.getByRole("button", { name: "Recover work", exact: true }).click();
  await expect(page.getByText("Wednesday unavailable", { exact: true })).toBeVisible();
  await expect(page.getByText("Finished Wish check", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Completed", exact: true }).click();
  await expect(page.getByText("Finished Wish check", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Needs attention", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText("Wednesday unavailable", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry unfinished work" })).toBeVisible();

  if (process.env.VILLAGES_BACKGROUND_SCREENSHOT)
    await page.screenshot({ path: process.env.VILLAGES_BACKGROUND_SCREENSHOT });
  await page.getByRole("button", { name: "Retry unfinished work" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Could not reach the server" })).toBeVisible();
  await page.clock.fastForward(30_000);
  await expect.poll(() => heartbeats.length).toBeGreaterThan(1);
  await page.getByRole("button", { name: "Retry unfinished work" }).click();
  await expect.poll(() => retries.length).toBe(2);
  assert.equal(acceptedRetries, 1);
  await page.getByRole("button", { name: "← Return to village", exact: true }).click();
  await page.getByRole("button", { name: "People", exact: true }).click();
  await page.getByRole("button", { name: "Open Mara profile" }).click();
  await clickCharacterTool(page, "Inspect");
  await expect(
    page.getByRole("region", { name: "Mara profile", exact: true }).getByText("Background work"),
  ).toHaveCount(0);
  await page.evaluate(() => {
    document.querySelector("marinara-capability-villages").style.display = "none";
  });
  await expect.poll(() => heartbeats.at(-1)?.visible).toBe(false);
  assert.deepEqual(errors, []);
  console.log(
    "Villages background UI: contextual recovery, lost response IDs, HTTP LAN, heartbeat and visibility passed",
  );
});
