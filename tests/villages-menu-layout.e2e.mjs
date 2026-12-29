import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { join, resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { mapImage, snapshot as sceneFixture } from "./fixtures/villages-scene-browser.fixture.mjs";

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
  villagers: sceneFixture.villagers.slice(0, 3),
  foundingPreparation: null,
  settings: {
    characterSpeechColors: false,
    visitRetention: { mode: "forever", value: 0 },
    backgroundPace: "balanced",
    backgroundPaces: ["off", "quiet", "balanced", "lively"],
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
    maps: [
      {
        id: "map-house",
        name: "Village map",
        artwork: { ref: "map", url: mapImage },
        width: 1500,
        height: 1000,
        view: { fit: "cover", focusX: 50, focusY: 50, zoom: 1 },
        revision: 1,
      },
    ],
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

const pages = [
  ["General Preferences", "general"],
  ["Simulation", "simulation"],
  ["World Configuration", "village"],
  ["Visual Settings", "visual"],
  ["Advanced", "advanced"],
  ["Debug", "progress"],
];

await withBrowser(browser, async () => {
  for (const { width, height, foreground, surface } of [
    { width: 1366, height: 768, foreground: "#f4f0e8", surface: "#171b25" },
    { width: 1366, height: 500, foreground: "#f4f0e8", surface: "#171b25" },
    { width: 390, height: 844, foreground: "#121212", surface: "#ffffff" },
    { width: 390, height: 650, foreground: "#121212", surface: "#ffffff" },
  ]) {
    const mobile = width <= 704;
    const page = await browser.newPage({ viewport: { width, height } });
    await mockEngineLookups(page);
    const errors = [];
    let progressReads = 0;
    let consequence = "gentle";
    const legacy = height === 500;
    const activity = {
      backgroundPace: legacy ? "balanced" : "off",
      lifeRequests: 1,
      ...(legacy ? { villageLife: { mode: "visible", requestLimit: 12, returnLimit: 0 } } : {}),
    };
    let progressFails = false;
    let connectionSettings = {
      systemConnectionId: "talk",
      narrationConnectionId: "missing",
      imageConnectionId: "__villages_image_disabled__",
    };
    const connectionPatches = [];
    let holdWorldSave = false,
      heldWorldSave,
      holdMapSave = false,
      heldMapSave;
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/villages**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/repair"))
        return fulfill(route, { json: { identity: "test-village", people: [], sceneOpen: false } });
      if (holdWorldSave && path.endsWith("/settings") && route.request().method() === "PATCH") {
        heldWorldSave = route;
        return;
      }
      if (holdMapSave && path.endsWith("/maps/map-house") && route.request().method() === "PUT") {
        heldMapSave = route;
        return;
      }
      if (path.endsWith("/progress/debug")) {
        progressReads += 1;
        return fulfill(route, {
          status: progressFails ? 503 : 200,
          contentType: "application/json",
          body: JSON.stringify(
            progressFails
              ? { error: "Diagnostics are offline." }
              : {
                  backlog: [{ sessionId: "scene", submissionId: `synthetic-${progressReads}`, at: "Now", error: "" }],
                  speechProofs: [],
                },
          ),
        });
      }
      if (path.endsWith("/settings") && route.request().method() === "PATCH") {
        const body = route.request().postDataJSON();
        if (body.narrativeConsequence) consequence = body.narrativeConsequence;
        if (body.backgroundPace) Object.assign(activity, body);
      }
      if (path.endsWith("/connections") && route.request().method() === "PUT") {
        const patch = route.request().postDataJSON();
        connectionPatches.push(patch);
        connectionSettings = { ...connectionSettings, ...patch };
      }
      const response = path.endsWith("/connections")
        ? connectionSettings
        : path.endsWith("/narration")
          ? {
              tense: "present",
              person: "second",
              rating: "sfw",
            }
          : path.endsWith("/catalog")
            ? { characters: [] }
            : path.endsWith("/personas")
              ? { personas: [] }
              : path.endsWith("/lorebooks")
                ? { books: [] }
                : path.endsWith("/story")
                  ? { entries: [], total: 0 }
                  : path.endsWith("/agendas")
                    ? { villagers: [] }
                    : path.endsWith("/rooms/archive")
                      ? { visits: [], total: 0 }
                      : path.endsWith("/memories")
                        ? {
                            generatedAt: new Date().toISOString(),
                            residents: [],
                            recollections: [],
                            durable: [],
                            expiredRecollectionCount: 0,
                            archive: { total: 0, pendingReviewCount: 0, recent: [] },
                          }
                        : path.endsWith("/rooms/active")
                          ? { session: null, debugDiscardEnabled: true }
                          : {
                              ...snapshot,
                              settings: { ...snapshot.settings, ...activity, narrativeConsequence: consequence },
                            };
      return fulfill(route, { status: 200, contentType: "application/json", body: JSON.stringify(response) });
    });
    await page.route("**/api/connections", (route) =>
      fulfill(route, {
        status: 200,
        contentType: "application/json",
        json: [
          { id: "talk", name: "Village Planner", provider: "openrouter", model: "fixture/planner" },
          { id: "story", name: "Story Writer", provider: "anthropic", model: "fixture/story" },
          { id: "image", name: "Paintbrush", provider: "image_generation" },
          { id: "voice", name: "Voice Model", provider: "audio" },
        ],
      }),
    );
    await page.route("http://villages.test/", (route) =>
      fulfill(route, {
        status: 200,
        contentType: "text/html",
        body: `<style>:root{--background:${surface};--foreground:${foreground};--popover:${surface};--border:#ccc;--primary:#8a64ff;--muted-foreground:#888}html,body{margin:0;width:100%;height:100%;font-family:Arial,sans-serif}${tag}{display:block;width:100%;height:100%}</style><${tag}></${tag}>`,
      }),
    );
    await page.goto("http://villages.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });

    const root = page.locator(`.${tag}-sectioned-menu:visible`);
    await page.getByRole("button", { name: "More" }).click();
    await expect(root).toBeVisible();
    if (mobile) await expect(page.getByRole("combobox", { name: "Section" })).toHaveValue("general");
    else await expect(root.getByRole("heading", { name: "General Preferences", level: 1 })).toBeVisible();
    await expect(root.getByRole("button", { name: "Events", exact: true })).toHaveCount(0);
    await expect(root.getByRole("button", { name: "Force Village Update", exact: true })).toHaveCount(0);
    const nav = page.getByRole("navigation", { name: "Settings sections" });
    const picker = page.getByRole("combobox", { name: "Section" });
    const selectSection = async (key) => {
      if (mobile) await picker.selectOption(key);
      else await nav.getByRole("button", { name: pages.find((entry) => entry[1] === key)[0], exact: true }).click();
    };
    const main = root.locator(`.${tag}-menu-content`);
    if (mobile) await expect(picker).toBeVisible();
    else await expect(nav).toBeVisible();
    await expect(main).toBeVisible();
    const models = main.getByRole("region", { name: "Model Connections" });
    await expect(models.getByRole("button", { name: /^System .*Village Planner/ })).toBeEnabled();
    const gm = models.getByRole("button", { name: /^GM / });
    await expect(gm).toContainText("Missing connection");
    await gm.click();
    const gmPicker = page.getByRole("dialog", { name: "GM", exact: true });
    await expect(gmPicker.getByText("Saved connection is missing")).toBeVisible();
    await expect(gmPicker.getByRole("button", { name: /Paintbrush|Voice Model/ })).toHaveCount(0);
    const search = gmPicker.getByRole("searchbox", { name: "Search language models" });
    await search.fill("FIXTURE/STORY");
    await expect(gmPicker.getByRole("button", { name: /Village Planner/ })).toHaveCount(0);
    if (process.env.VILLAGES_MENU_SCREENSHOTS) {
      await page.screenshot({
        path: join(process.env.VILLAGES_MENU_SCREENSHOTS, `model-picker-${width}-${height}.png`),
      });
    }
    await gmPicker.getByRole("button", { name: /^Story Writer/ }).click();
    await expect(gmPicker).toHaveCount(0);
    await expect(gm).toContainText("Story Writer");
    await expect(gm).toBeFocused();
    const imageJob = models.getByRole("button", { name: /^Images / });
    await expect(imageJob).toContainText("Disabled");
    await imageJob.click();
    const imagePicker = page.getByRole("dialog", { name: "Images", exact: true });
    await expect(imagePicker.getByRole("button", { name: "Disabled", exact: true })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(imagePicker.getByRole("button", { name: "Paintbrush", exact: true })).toBeVisible();
    await expect(imagePicker.getByRole("button", { name: /^Story Writer/ })).toHaveCount(0);
    await imagePicker.getByRole("button", { name: "Use Engine default", exact: true }).click();
    await expect(imageJob).toContainText("Engine default");
    assert.deepEqual(connectionPatches, [{ narrationConnectionId: "story" }, { imageConnectionId: "" }]);
    if (process.env.VILLAGES_MENU_SCREENSHOTS) {
      await page.screenshot({ path: join(process.env.VILLAGES_MENU_SCREENSHOTS, `menu-index-${width}-${height}.png`) });
    }
    for (const [name, key] of pages) {
      await selectSection(key);
      if (key === "progress") {
        await page.getByRole("navigation", { name: "Debug" }).getByRole("button", { name: "Tools" }).click();
      } else {
        await expect(root).toHaveAttribute("data-page", key);
        await expect(main).toBeVisible();
      }
      if (key === "simulation") {
        const group = main.getByRole("group", { name: "Activity" });
        const option = (name) => group.getByRole("button", { name: new RegExp("^" + name) });
        const only = option("Off");
        await expect(group.getByRole("button")).toHaveCount(4);
        await expect(only).toHaveAttribute("aria-pressed", String(!legacy));
        await expect(only).toContainText("Agendas Only");
        const intro = main.getByText(/Each update can use one call and one paid retry/);
        await expect(intro).toContainText(
          legacy ? "Offline catch-up is disabled." : "Catch-up shares the daily limit.",
        );
        await expect(intro).toBeVisible();
        await expect(main.getByRole("spinbutton")).toHaveCount(0);
        await expect(main.getByRole("button", { name: "Apply changes" })).toHaveCount(0);
        await expect(main.locator(".sim-card,.sim-actions")).toHaveCount(0);
        if (legacy) assert.equal(activity.villageLife.mode, "visible");
        const saves = [];
        const track = (request) => {
          if (new URL(request.url()).pathname.endsWith("/settings") && request.method() === "PATCH")
            saves.push(request.postDataJSON());
        };
        page.on("request", track);
        const scale = 1 + Math.floor(snapshot.villagers.length / 3);
        for (const [name, key, multiplier] of [
          ["Quiet", "quiet", 1],
          ["Busy", "lively", 4],
          ["Average", "balanced", 2],
          ["Off", "off", 0],
        ]) {
          const choice = option(name);
          const count = multiplier * scale;
          if (count) await expect(choice).toContainText(count + (count === 1 ? " update per day" : " updates per day"));
          const previous = saves.length;
          await choice.click();
          await expect(choice).toBeEnabled();
          await expect(choice).toHaveAttribute("aria-pressed", "true");
          await expect(intro).toBeVisible();
          assert.equal(saves.length, previous + 1);
          assert.deepEqual(saves.at(-1), {
            backgroundPace: key,
            ...(key === "off" ? {} : { villageLife: { mode: "continuous", returnLimit: legacy ? 0 : 8 } }),
          });
          if (name === "Average")
            await page.screenshot({ path: ".build-tmp/updates-settings-" + width + "-" + height + ".png" });
          await choice.click();
          assert.equal(saves.length, previous + 1, "Selecting the active setting again does not resubmit.");
        }
        page.off("request", track);
      }
      if (key === "general") {
        await expect(main.getByRole("group", { name: "Activity" })).toHaveCount(0);
        const consequenceControl = main.getByRole("combobox", { name: "Consequence", exact: true });
        assert.deepEqual(await consequenceControl.locator("option").allTextContents(), [
          "Gentle",
          "Moderate",
          "Dramatic",
        ]);
        await expect(consequenceControl).toHaveValue("gentle");
        await consequenceControl.selectOption("moderate");
        await expect(consequenceControl).toHaveValue("moderate");
      }
      if (key === "advanced") await expect(models).toHaveCount(0);
      if (key === "village") {
        await expect(main.getByRole("textbox", { name: "Additional writing guidance" })).toHaveCount(0);
        await expect(nav.getByRole("button", { name: "DEBUG: Villager reply guidance" })).toHaveCount(0);
        const worldName = main.getByRole("textbox", { name: "Village world", exact: true });
        const original = await worldName.inputValue();
        await worldName.fill("An unsaved world name");
        await selectSection("visual");
        await page
          .getByRole("dialog", { name: "Confirm", exact: true })
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(worldName).toHaveValue("An unsaved world name");
        if (mobile) await expect(picker).toHaveValue("village");
        await page.getByRole("button", { name: /Return to village|← Village/, exact: true }).click();
        await page
          .getByRole("dialog", { name: "Confirm", exact: true })
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(worldName).toHaveValue("An unsaved world name");
        holdWorldSave = true;
        await worldName.locator("..").locator("..").getByRole("button", { name: "Save", exact: true }).click();
        await expect.poll(() => !!heldWorldSave).toBe(true);
        if (mobile) await expect(picker).toBeDisabled();
        else await expect(nav.getByRole("button", { name: "Visual Settings", exact: true })).toBeDisabled();
        await expect(page.getByRole("button", { name: /Return to village|← Village/, exact: true })).toBeDisabled();
        await fulfill(heldWorldSave, { json: snapshot });
        holdWorldSave = false;
        await expect(worldName).toBeEnabled();
        await worldName.fill(original);
        await main.getByRole("button", { name: "Edit map", exact: true }).click();
        const mapName = main.getByRole("textbox", { name: "Map name", exact: true });
        await expect(mapName).toBeEnabled();
        await mapName.fill("An unsaved map name");
        await selectSection("advanced");
        await page
          .getByRole("dialog", { name: "Confirm", exact: true })
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(mapName).toHaveValue("An unsaved map name");
        if (mobile) await expect(picker).toHaveValue("village");
        await page
          .getByRole("navigation", { name: "Village navigation" })
          .getByRole("button", { name: "People", exact: true })
          .click();
        await page
          .getByRole("dialog", { name: "Confirm", exact: true })
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(mapName).toHaveValue("An unsaved map name");
        holdMapSave = true;
        await main.getByRole("button", { name: "Save map", exact: true }).click();
        await expect.poll(() => !!heldMapSave).toBe(true);
        await expect(
          page
            .getByRole("navigation", { name: "Village navigation" })
            .getByRole("button", { name: "People", exact: true }),
        ).toBeDisabled();
        await fulfill(heldMapSave, { json: snapshot });
        holdMapSave = false;
        await expect(mapName).toHaveCount(0);
      }
      if (key === "progress") {
        const main = page.getByRole("region", { name: "Development time" });
        await expect(main.getByText(/scene\/synthetic-1/)).toBeVisible();
        assert.equal(progressReads, 1, "opening diagnostics starts one read");
        await main.getByRole("button", { name: "Refresh diagnostics", exact: true }).click();
        await expect(main.getByText(/scene\/synthetic-2/)).toBeVisible();
        assert.equal(progressReads, 2, "refresh starts one independent read");
        progressFails = true;
        await main.getByRole("button", { name: "Refresh diagnostics", exact: true }).click();
        await expect(main.getByRole("alert")).toHaveText("Diagnostics are offline.");
        await expect(main.getByRole("heading", { name: "Unprocessed saved turns" })).toHaveCount(0);
        assert.equal(progressReads, 3, "failed refresh is not automatically retried");
        progressFails = false;
        await main.getByRole("button", { name: "Refresh diagnostics", exact: true }).click();
        await expect(main.getByText(/scene\/synthetic-4/)).toBeVisible();
        assert.equal(progressReads, 4, "explicit refresh recovers with one read");
        await expect(main.getByRole("alert")).toHaveText("Diagnostics are offline.");
        progressFails = true;
        await page.getByRole("button", { name: "Back to Settings" }).click();
        await page
          .getByRole("navigation", { name: "Village navigation" })
          .getByRole("button", { name: "People" })
          .click();
        await page
          .getByRole("navigation", { name: mobile ? "Village exploration" : "Village navigation" })
          .getByRole("button", { name: mobile ? "More" : "Settings", exact: true })
          .click();
        await selectSection("progress");
        await page.getByRole("navigation", { name: "Debug" }).getByRole("button", { name: "Tools" }).click();
        await expect(main.getByRole("heading", { name: "Unprocessed saved turns" })).toHaveCount(0);
        await expect(main.getByRole("alert")).toHaveText("Diagnostics are offline.");
        assert.equal(progressReads, 5, "navigation retains its single-read error policy");
        await page.getByRole("button", { name: "Back to Settings" }).click();
        continue;
      }
      if (process.env.VILLAGES_MENU_SCREENSHOTS && ["villagers", "projects", "village", "memories"].includes(key)) {
        await page.screenshot({
          path: join(process.env.VILLAGES_MENU_SCREENSHOTS, `menu-${key}-${width}-${height}.png`),
        });
      }
      assert.ok((await main.innerText()).trim().length > 10, `${key} has visible content`);
      if (mobile) await expect(picker).toHaveValue(key);
      else await expect(nav.getByRole("button", { name, exact: true })).toHaveAttribute("aria-current", "page");
      const { ink, area } = await main.evaluate((element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return {
          ink: style.color
            .match(/[\d.]+/g)
            .slice(0, 3)
            .map(Number),
          area: rect.width * rect.height,
        };
      });
      // Long phone pages extend beyond the clipped reading area; sample only its visible background.
      const readingArea = await main.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        const stage = node.closest(".marinara-capability-villages-desk-stage").getBoundingClientRect();
        const x = Math.max(0, bounds.left, stage.left);
        const y = Math.max(0, bounds.top, stage.top);
        return {
          x,
          y,
          width: Math.min(innerWidth, bounds.right, stage.right) - x,
          height: Math.min(innerHeight, bounds.bottom, stage.bottom) - y,
        };
      });
      const opacity = await main.evaluate((node) => {
        const previous = node.style.opacity;
        node.style.opacity = "0";
        return previous;
      });
      let paper;
      try {
        paper = PNG.sync.read(await page.screenshot({ clip: readingArea, animations: "disabled" }));
      } finally {
        await main.evaluate((node, value) => {
          node.style.opacity = value;
        }, opacity);
      }
      const luminance = (rgb) =>
        rgb
          .map((channel) => {
            const value = channel / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
          })
          .reduce((total, channel, i) => total + channel * [0.2126, 0.7152, 0.0722][i], 0);
      const pixel = (Math.floor(paper.height / 2) * paper.width + Math.floor(paper.width / 2)) * 4;
      const a = luminance(ink),
        b = luminance([...paper.data.slice(pixel, pixel + 3)]);
      const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      assert.ok(contrast >= 4.5, `${key} has readable menu text`);
      assert.ok(area > 1000, `${key} occupies a visible area`);
    }
    await selectSection("general");
    if (mobile) await expect(picker).toHaveValue("general");
    else await expect(root.getByRole("heading", { name: "General Preferences", level: 1 })).toBeVisible();
    if (mobile) await picker.selectOption("repair");
    else await nav.getByRole("button", { name: "REPAIR", exact: true }).click();
    const repair = page.locator(".villages-repair:visible");
    const heading = repair.getByRole("heading", { name: "People", exact: true });
    await expect(heading).toHaveCSS("color", "rgb(236, 234, 227)");
    await expect(page.getByRole("navigation", { name: "Village navigation" })).toBeHidden();
    assert.deepEqual(
      await repair.boundingBox(),
      await page.locator(tag).boundingBox(),
      "REPAIR fills the Villages tab",
    );
    if (process.env.VILLAGES_MENU_SCREENSHOTS) {
      await page.screenshot({ path: join(process.env.VILLAGES_MENU_SCREENSHOTS, `repair-${width}-${height}.png`) });
    }
    await repair.getByRole("button", { name: "← Return to village", exact: true }).click();
    await expect(page.getByRole("button", { name: /^Notices \(/ })).toHaveCount(0);
    await page.getByRole("button", { name: "More", exact: true }).click();
    if (mobile) await expect(picker).toHaveValue("general");
    else await expect(root.getByRole("heading", { name: "General Preferences", level: 1 })).toBeVisible();
    assert.deepEqual(errors, [], `no browser errors at ${width}×${height}`);
    await page.close();
  }
  console.log("Villages Menu: all pages visible across desktop and phone layouts.");
});
