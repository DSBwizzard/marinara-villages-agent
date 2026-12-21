import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
// Test cases: settings/hooks, settings/package
import { runCase } from "../scripts/test-cases.mjs";
import { chromium, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { expect } from "./fixtures/fast-browser-expect.mjs";
import { build } from "../scripts/esbuild.mjs";
import { resolve } from "node:path";
import { snapshot as fixture } from "./fixtures/villages-scene-browser.fixture.mjs";

function initialSnapshot() {
  const snapshot = structuredClone(fixture);
  Object.assign(snapshot.settings, {
    playerPersonaId: "saved-persona",
    setting: "Saved setting",
    selectedLorebookIds: ["saved-book"],
    loreTokenBudget: 1600,
    sceneryArtStyle: "Saved scenery",
    personalizeVenueImagesByDefault: true,
  });
  return snapshot;
}
const bundle = await build({
  stdin: {
    contents: `
    import {createRoot} from 'react-dom/client';
    import {useState} from 'react';
    import {useSettingsState} from './packages/villages/src/client/features/settings/useSettingsState.js';
    import {useSettingsDraftSession} from './packages/villages/src/client/features/settings/draft-session.js';
    import {useSaveSettings} from './packages/villages/src/client/features/settings/actions.js';
    import {useScenesOpenMenu} from './packages/villages/src/client/shell/navigation-actions.js';
    import {useLoadPersonas} from './packages/villages/src/client/shared/data-controller.js';
    function Harness() {
      const settings=useSettingsState();
      const [snapshot,setSnapshot]=useState(window.initialSnapshot);
      const [screen,setScreen]=useState('home'); const [menuPage,setMenuPage]=useState('index');
      const [sceneryStyle,setSceneryStyle]=useState(''); const [sceneryStyleProfileId,setSceneryStyleProfileId]=useState(null); const [personalizeHomes,setPersonalizeHomes]=useState(true);
      const [venuesDraft,setVenuesDraft]=useState([]);
      const [busy,setBusy]=useState(false); const [personas,setPersonas]=useState([]);
      const unused=()=>{};
      const session=useSettingsDraftSession({...settings,snapshot,setSceneryStyle,setSceneryStyleProfileId,setPersonalizeHomes,setVenuesDraft});
      const loadPersonas=useLoadPersonas({setError:unused,setPersonaDraft:settings.setPersonaDraft,setPersonas});
      const open=useScenesOpenMenu({snapshot,screen,menuPage,setScreen,setMenuPage,openSettings:session.openSettings,
        loadCatalog:async()=>{},loadLorebooks:async()=>{},loadPersonas,debugDiscardEnabled:false,loadProgressDebug:async()=>{},setFocusedRequestId:unused,
        setSiteProjectId:unused,setSettingsError:settings.setSettingsError});
      const save=useSaveSettings({...settings,snapshot,setBusy,setSnapshot,acceptSavedSettings:session.acceptSavedSettings});
      window.settingsHarness={settings,open,save:()=>{const promise=save(); (window.pendingSettingsSaves??=[]).push(promise); return promise;},setSnapshot,setBusy,loadPersonas,setSceneryStyle,setSceneryStyleProfileId,setPersonalizeHomes,setVenuesDraft};
      return <pre id='state'>{JSON.stringify({persona:settings.personaDraft,lore:settings.lorebookDraft,
        budget:settings.loreTokenBudgetDraft,scenery:sceneryStyle,personalizeHomes,
        venues:venuesDraft,founded:snapshot.isFounded,screen,menuPage,busy,error:settings.settingsError,personas:personas.length})}</pre>;
    }
    const root=createRoot(document.getElementById('root'));
    window.mountSettings=()=>root.render(<Harness/>); window.unmountSettings=()=>root.render(null); window.mountSettings();
  `,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  jsx: "automatic",
});
const browser = await chromium.launch({ headless: true });
async function checkHooks(width) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await mockEngineLookups(page);
  const requests = [],
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("http://settings-hooks.test/", (route) =>
    fulfill(route, { status: 200, contentType: "text/html", body: '<div id="root"></div>' }),
  );
  await page.route("**/api/villages**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/personas"))
      return fulfill(route, {
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ personas: [{ id: "active-persona", name: "Active", isActive: true }] }),
      });
    if (path.endsWith("/settings") && route.request().method() === "PATCH") {
      requests.push(route);
      return;
    }
    throw Error(`Unexpected Settings request: ${path}`);
  });
  const snapshot = initialSnapshot();
  await page.goto("http://settings-hooks.test/");
  await page.evaluate((initial) => (window.initialSnapshot = initial), snapshot);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const state = () => page.locator("#state").textContent().then(JSON.parse);
  const call = (op) => page.evaluate(op);
  const open = async (tab) => {
    await page.evaluate((tab) => window.settingsHarness.open(tab), tab);
    await expect.poll(async () => (await state()).menuPage).toBe(tab);
  };
  const respond = async (index, response, status = 200, saveIndex = index, idle = true) => {
    const completed = page.waitForResponse((r) => r.url().endsWith("/settings"));
    await fulfill(requests[index], { status, contentType: "application/json", body: JSON.stringify(response) });
    await (await completed).finished();
    await page.evaluate((index) => window.pendingSettingsSaves[index], saveIndex);
    if (idle) await expect.poll(async () => (await state()).busy).toBe(false);
  };
  await open("village");
  assert.equal((await state()).personas, 0, "Settings no longer loads Persona choices");
  assert.equal((await state()).lore[0], "saved-book");
  assert.equal((await state()).persona, "saved-persona");
  await call(() => {
    const h = window.settingsHarness;
    h.settings.setPersonaDraft("");
    h.settings.setLorebookDraft(["edited-book"]);
    h.setSceneryStyle("Retained scenery");
    h.setPersonalizeHomes(false);
    h.setVenuesDraft((current) =>
      current.map((venue, index) => (index ? venue : { ...venue, name: "Retained Venue draft" })),
    );
  });
  await expect.poll(async () => (await state()).lore[0]).toBe("edited-book");
  for (let i = 0; i < 2; i++) {
    await open("index");
    await open("village");
  }
  assert.equal((await state()).lore[0], "edited-book");
  assert.equal((await state()).persona, "", "catalog loading must preserve an explicit None selection");
  assert.deepEqual((await state()).lore, ["edited-book"]);
  assert.equal((await state()).scenery, "Retained scenery");
  assert.equal((await state()).personalizeHomes, false);
  assert.equal((await state()).venues[0].name, "Retained Venue draft");
  assert.equal(requests.length, 0, "navigation and editing never save automatically");

  const changed = structuredClone(snapshot);
  Object.assign(changed.settings, {
    setting: "Updated saved setting",
    loreTokenBudget: 2200,
  });
  await page.evaluate((next) => window.settingsHarness.setSnapshot(next), changed);
  assert.equal((await state()).lore[0], "edited-book", "an incoming snapshot cannot reseed an open form");
  await open("index");
  await open("village");
  assert.equal((await state()).budget, 2200, "untouched fields refresh on reopening");
  assert.equal((await state()).lore[0], "edited-book");

  await call(() => void window.settingsHarness.save());
  await expect.poll(() => requests.length).toBe(1);
  assert.deepEqual(requests[0].request().postDataJSON(), {
    selectedLorebookIds: ["edited-book"],
    loreTokenBudget: 2200,
  });
  await call(() => {
    window.settingsHarness.settings.setLorebookDraft(["newer-book"]);
  });
  const saved = structuredClone(changed);
  Object.assign(saved.settings, {
    playerPersonaId: "",
    selectedLorebookIds: ["canonical-book"],
    loreTokenBudget: 2300,
  });
  await respond(0, saved);
  assert.equal((await state()).lore[0], "newer-book", "a completed save cannot overwrite a newer field edit");
  assert.deepEqual((await state()).lore, ["newer-book"]);
  assert.equal((await state()).budget, 2300);
  await open("index");
  await open("village");
  assert.equal((await state()).lore[0], "newer-book");
  assert.equal((await state()).scenery, "Retained scenery");

  await call(() => void window.settingsHarness.save());
  await expect.poll(() => requests.length).toBe(2);
  await respond(1, { error: "Settings unavailable" }, 500);
  assert.equal((await state()).lore[0], "newer-book");
  assert.match((await state()).error, /Settings unavailable/);
  assert.equal(requests.length, 2, "failure does not retry the request");

  const reset = { ...structuredClone(snapshot), isFounded: false };
  const beginSave = async () => {
    const requestIndex = requests.length;
    const saveIndex = await call(() => {
      const index = window.pendingSettingsSaves?.length ?? 0;
      void window.settingsHarness.save();
      return index;
    });
    await expect.poll(() => requests.length).toBe(requestIndex + 1);
    return { requestIndex, saveIndex };
  };
  const replaceWorld = async (book) => {
    await page.evaluate((next) => window.settingsHarness.setSnapshot(next), reset);
    await expect.poll(async () => (await state()).founded).toBe(false);
    const next = structuredClone(snapshot);
    next.settings.selectedLorebookIds = [book];
    await page.evaluate((next) => window.settingsHarness.setSnapshot(next), next);
    await expect.poll(async () => (await state()).founded).toBe(true);
    await open("index");
    await open("village");
    return next;
  };
  const held = await beginSave();
  await call(() => {
    void window.settingsHarness.save();
    void window.settingsHarness.save();
  });
  assert.equal(requests.length, held.requestIndex + 1, "duplicate calls cannot dispatch another pending save");
  await page.evaluate((next) => window.settingsHarness.setSnapshot(next), reset);
  await expect.poll(async () => (await state()).founded).toBe(false);
  await call(() => window.settingsHarness.settings.setSettingsError("Reset owner marker"));
  await respond(held.requestIndex, saved, 200, held.saveIndex, false);
  assert.equal((await state()).founded, false, "a retired save cannot restore the reset world");
  assert.equal((await state()).lore[0], "newer-book", "a retired save cannot acknowledge old draft fields");
  assert.equal((await state()).error, "Reset owner marker");
  assert.equal((await state()).busy, true, "a retired save cannot clear another operation busy state");
  await call(() => window.settingsHarness.setBusy(false));

  for (const failOld of [false, true]) {
    await replaceWorld("World A");
    const a = await beginSave();
    const bSnapshot = await replaceWorld("World B");
    const b = await beginSave();
    await call(() => window.settingsHarness.settings.setSettingsError("World B marker"));
    await respond(
      a.requestIndex,
      failOld ? { error: "Old save failed" } : saved,
      failOld ? 500 : 200,
      a.saveIndex,
      false,
    );
    assert.equal((await state()).lore[0], "World B");
    assert.equal((await state()).error, "World B marker");
    assert.equal((await state()).busy, true, "old completion cannot release the newer pending save");
    const accepted = structuredClone(bSnapshot);
    accepted.settings.selectedLorebookIds = ["World B canonical"];
    await respond(b.requestIndex, accepted, 200, b.saveIndex);
    assert.equal((await state()).lore[0], "World B canonical");
    const before = requests.length;
    await call(() => void window.settingsHarness.save());
    await expect.poll(() => requests.length).toBe(before + 1);
    const retryIndex = await call(() => window.pendingSettingsSaves.length - 1);
    await respond(before, accepted, 200, retryIndex);
  }

  const disposed = await beginSave();
  await call(() => window.unmountSettings());
  await expect(page.locator("#state")).toHaveCount(0);
  await call(() => window.mountSettings());
  await open("village");
  const remounted = await beginSave();
  await respond(disposed.requestIndex, saved, 200, disposed.saveIndex, false);
  assert.equal((await state()).lore[0], "saved-book");
  assert.equal((await state()).busy, true, "disposal cleanup cannot release the remounted save");
  await respond(remounted.requestIndex, snapshot, 200, remounted.saveIndex);

  await page.evaluate((next) => window.settingsHarness.setSnapshot(next), reset);
  await open("index");
  const newWorld = structuredClone(snapshot);
  newWorld.settings.selectedLorebookIds = ["New world book"];
  await page.evaluate((next) => window.settingsHarness.setSnapshot(next), newWorld);
  await open("village");
  assert.equal((await state()).lore[0], "New world book", "reset retires the former draft baseline");
  await call(() => window.unmountSettings());
  await expect(page.locator("#state")).toHaveCount(0);
  await call(() => window.mountSettings());
  await open("village");
  assert.equal((await state()).lore[0], "saved-book", "unmount/reload starts a fresh draft session");
  await call(() => window.settingsHarness.settings.setPersonaDraft(""));
  await call(() => window.settingsHarness.loadPersonas());
  await expect
    .poll(async () => (await state()).persona)
    .toBe("active-persona", "founding retains its explicit default active-Persona choice");
  assert.deepEqual(errors, []);
  await page.close();
}

async function checkPackage(width) {
  let failVisualSave = false;
  const page = await browser.newPage({ viewport: { width, height: 900 } }),
    errors = [],
    scenerySaves = [],
    loreSaves = [],
    worldSaves = [],
    writingSaves = [],
    usagePreviews = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mockEngineLookups(page);
  const snapshot = initialSnapshot();
  snapshot.village.instant = "2026-11-05T22:00:00Z";
  const narration = {
    tense: "present",
    person: "second",
    rating: "sfw",
  };
  let narrationReads = 0;
  let holdWriting = false;
  let connectionReads = 0;
  let holdConnectionRead = width === 390;
  let heldConnectionRead = null;
  let heldConnectionSave = null;
  let heldReset = null;
  const connections = { systemConnectionId: "talk", narrationConnectionId: "talk", imageConnectionId: "image" };
  await page.clock.install();
  await page.route("**/api/villages**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/setup/reset")) {
      heldReset = route;
      return;
    }
    if (path.endsWith("/connections")) {
      if (route.request().method() === "PUT") {
        heldConnectionSave = route;
        return;
      }
      connectionReads++;
      if (holdConnectionRead) {
        heldConnectionRead = route;
        return;
      }
      return fulfill(route, { json: connections });
    }
    if (path.endsWith("/narration")) {
      if (route.request().method() === "PUT") {
        Object.assign(narration, route.request().postDataJSON());
        if (holdWriting) {
          writingSaves.push(route);
          return;
        }
      } else {
        narrationReads++;
        if (width === 1366 && narrationReads === 1)
          return fulfill(route, { status: 503, json: { error: "Writing unavailable" } });
      }
      return fulfill(route, { json: narration });
    }
    if (path.endsWith("/settings") && route.request().method() === "PATCH") {
      const visual = route.request().postDataJSON();
      if (
        [
          "spriteVariantsEnabled",
          "spriteCardFlipEnabled",
          "characterSpeechColors",
          "menuAppearance",
          "mapTintEnabled",
          "lorebookChipsEnabled",
        ].some((key) => key in visual)
      ) {
        if (failVisualSave) return fulfill(route, { status: 503, json: { error: "Visual save unavailable" } });
        Object.assign(snapshot.settings, visual);
        return fulfill(route, { json: snapshot });
      }

      if ("worldName" in route.request().postDataJSON()) worldSaves.push(route);
      else if ("selectedLorebookIds" in route.request().postDataJSON()) loreSaves.push(route);
      else scenerySaves.push(route);
      return;
    }
    if (path.endsWith("/usage/preview") && route.request().method() === "POST") {
      const preview = route.request().postDataJSON();
      assert.ok(["images", "change"].includes(preview.action), "only Settings cost forecasts are admitted");
      usagePreviews.push(preview);
      return fulfill(route, {
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          requests: 0,
          residents: [],
          dollars: { min: 0, max: 0 },
          unknownCosts: 0,
          note: "Synthetic read-only forecast.",
        }),
      });
    }
    if (route.request().method() !== "GET" && !path.endsWith("/presence") && !path.endsWith("/reconcile"))
      throw Error(`Unexpected mutation: ${path}`);
    const body = path.endsWith("/debug/runtime")
      ? { showUsageMeter: false }
      : path === "/api/villages" || path.endsWith("/snapshot") || path.endsWith("/reconcile")
        ? snapshot
        : path.endsWith("/background")
          ? { work: [] }
          : path.endsWith("/personas")
            ? { personas: [] }
            : path.endsWith("/lorebooks")
              ? { books: [] }
              : path.endsWith("/connections")
                ? { systemConnectionId: "talk", narrationConnectionId: "talk", imageConnectionId: "image" }
                : path.endsWith("/settings/writing")
                  ? {
                      styleText: "",
                      preferredLength: "medium",
                      preferredTense: "present",
                      extraGuidance: "",
                      residentGuidance: {},
                    }
                  : {};
    return fulfill(route, { status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.route("**/api/connections", (route) =>
    fulfill(route, {
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{ id: "talk", provider: "language", name: "Talk", defaultForAgents: true }]),
    }),
  );
  await page.route("http://settings-package.test/", (route) =>
    fulfill(route, {
      status: 200,
      contentType: "text/html",
      body: "<style>html,body{margin:0;width:100%;height:100%}marinara-capability-villages{display:block;width:100%;height:100%}</style><marinara-capability-villages></marinara-capability-villages>",
    }),
  );
  await page.goto("http://settings-package.test/");
  await page.addScriptTag({ path: resolve("packages/villages/client.js") });
  await expect.poll(() => narrationReads).toBe(1);
  await expect.poll(() => connectionReads).toBe(1);
  await page.getByRole("button", { name: /^(Open settings menu|More)$/ }).click();
  if (width === 1366) {
    await expect(page.getByRole("alert")).toContainText("Writing unavailable");
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Tense", exact: true })).toBeVisible();
  }
  const expectedNarrationReads = width === 1366 ? 2 : 1;
  const section = async (key, label) => {
    if (width <= 700) await page.getByRole("combobox", { name: "Section" }).selectOption(key);
    else await page.getByRole("button", { name: label, exact: true }).click();
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const confirmation = page.getByRole("dialog", { name: "Confirm", exact: true });
    if (await confirmation.count()) await confirmation.getByRole("button", { name: "Continue", exact: true }).click();
  };
  const models = page.getByRole("region", { name: "Model Connections" });
  const systemConnection = models.getByRole("button", { name: /^System / });
  if (width === 390) {
    await expect.poll(() => heldConnectionRead !== null).toBe(true);
    await expect.poll(() => connectionReads).toBe(2);
    connections.systemConnectionId = "";
    holdConnectionRead = false;
    await fulfill(heldConnectionRead, { json: connections });
    await expect(systemConnection).toContainText("Engine default");
    await expect(systemConnection).toBeEnabled();
    connections.systemConnectionId = "talk";
    heldConnectionRead = null;
  }
  await section("village", "World Configuration");
  await page.clock.fastForward(350);
  assert.equal(usagePreviews.length, 0, "public Settings never request the private cost preview");
  const loreCard = page.getByRole("region", { name: "Village Lorebooks", exact: true });
  const editLore = loreCard.getByRole("button", { name: "Choose Village Lorebooks", exact: true });
  await editLore.click();
  const loreDialog = page.getByRole("dialog", { name: "Choose Lorebooks", exact: true });
  const missingBook = loreDialog.getByRole("checkbox", { name: /^saved-book/ });
  await expect(missingBook).toBeChecked();
  await expect(missingBook).toBeEnabled();
  await expect(missingBook).toHaveAccessibleName("saved-book · Missing");
  await missingBook.uncheck();
  await loreDialog.getByRole("searchbox", { name: "Search Lorebooks", exact: true }).press("Escape");
  await expect(editLore).toBeFocused();
  await expect(loreCard.getByRole("button", { name: "Remove saved-book", exact: true })).toBeVisible();
  const loreBudget = page.getByLabel("Lorebook Token Budget", { exact: true });
  await expect(loreBudget).toHaveAttribute("type", "text");
  await loreBudget.fill("800");
  await loreBudget.fill("");
  await expect(loreBudget).toHaveValue("");
  await expect(loreBudget).toHaveAttribute("placeholder", "1600");
  const imageLore = page.getByLabel("Use selected lorebooks when generating images", { exact: true });
  await expect(imageLore).toHaveCount(0);
  await page.getByLabel("Village world", { exact: true }).fill("A new world name");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => worldSaves.length).toBe(1);
  await expect(page.getByRole("button", { name: "Save settings", exact: true })).toBeDisabled();
  const worldSaved = structuredClone(snapshot);
  worldSaved.settings.worldName = "A new world name";
  await fulfill(worldSaves[0], { status: 200, json: worldSaved });
  await expect(page.getByRole("button", { name: "Save settings", exact: true })).toBeEnabled();
  Object.assign(snapshot.settings, worldSaved.settings);
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect.poll(() => loreSaves.length).toBe(1);
  await expect(page.getByLabel("Village world", { exact: true })).toBeDisabled();
  assert.equal(Object.hasOwn(loreSaves[0].request().postDataJSON(), "useVisualLoreByDefault"), false);
  const loreSaved = structuredClone(snapshot);
  Object.assign(loreSaved.settings, loreSaves[0].request().postDataJSON());
  await fulfill(loreSaves[0], { status: 200, contentType: "application/json", body: JSON.stringify(loreSaved) });
  await expect(imageLore).toHaveCount(0);
  Object.assign(snapshot.settings, loreSaved.settings);

  await expect(page.getByRole("checkbox", { name: "Character chat colors", exact: true })).toHaveCount(0);
  await section("visual", "Visual Settings");
  const mapTint = page.getByRole("checkbox", { name: "Day & night map tint", exact: true });
  const map = page.getByAltText("A map of QA Village.");
  await expect(mapTint).toBeChecked();
  await expect(map).not.toHaveCSS("filter", "none");
  await mapTint.uncheck();
  await expect.poll(() => snapshot.settings.mapTintEnabled).toBe(false);
  await expect(map).toHaveCSS("filter", "none");
  const variants = page.getByRole("checkbox", { name: "Random sprite variants", exact: true });
  const flips = page.getByRole("checkbox", { name: "Card-flip sprite changes", exact: true });
  const colors = page.getByRole("checkbox", { name: "Character chat colors", exact: true });
  const menuAppearance = page.getByRole("combobox", { name: "Menu appearance", exact: true });
  await expect(menuAppearance).toHaveValue("auto");
  const naturalTheme = await page.locator(".marinara-capability-villages-desk-workspace").getAttribute("data-theme");
  for (const value of ["day", "night", "auto"]) {
    await menuAppearance.selectOption(value);
    await expect.poll(() => snapshot.settings.menuAppearance).toBe(value);
    await expect(menuAppearance).toHaveValue(value);
    await expect(page.locator(".marinara-capability-villages-desk-workspace")).toHaveAttribute(
      "data-theme",
      value === "auto" ? naturalTheme : value,
    );
  }
  const loreChips = page.getByRole("checkbox", { name: "Show Lorebook chips", exact: true });
  await expect(loreChips).toBeChecked();
  await loreChips.uncheck();
  await expect.poll(() => snapshot.settings.lorebookChipsEnabled).toBe(false);
  await loreChips.check();
  await expect.poll(() => snapshot.settings.lorebookChipsEnabled).toBe(true);
  await expect(variants).toBeChecked();
  await variants.uncheck();
  await expect.poll(() => snapshot.settings.spriteVariantsEnabled).toBe(false);
  await section("general", "General Preferences");
  await expect(page.getByRole("checkbox", { name: "Card-flip sprite changes" })).toHaveCount(0);
  await section("visual", "Visual Settings");
  await expect(mapTint).not.toBeChecked();
  await mapTint.check();
  await expect.poll(() => snapshot.settings.mapTintEnabled).toBe(true);
  await expect(map).not.toHaveCSS("filter", "none");
  await expect(variants).not.toBeChecked();
  failVisualSave = true;
  // A rejected save can roll back before Playwright checks the transient checked state.
  await variants.click();
  await expect(page.getByText("Visual save unavailable", { exact: true })).toBeVisible();
  await expect(variants).not.toBeChecked();
  failVisualSave = false;
  await variants.check();
  await expect.poll(() => snapshot.settings.spriteVariantsEnabled).toBe(true);
  await flips.uncheck();
  await expect.poll(() => snapshot.settings.spriteCardFlipEnabled).toBe(false);
  await flips.check();
  await expect.poll(() => snapshot.settings.spriteCardFlipEnabled).toBe(true);
  await colors.uncheck();
  await expect.poll(() => snapshot.settings.characterSpeechColors).toBe(false);
  if (process.env.VILLAGES_FEEDBACK_SCREENSHOTS)
    await page.screenshot({
      path: resolve(process.env.VILLAGES_FEEDBACK_SCREENSHOTS, `sprite-visual-settings-${width}.png`),
    });
  await expect(page.getByLabel("Personalize new venue images by default", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save scenery settings", exact: true })).toHaveCount(0);
  await expect(variants).toHaveAttribute("aria-describedby", /spriteVariantsEnabled-help/);
  const personalizationBefore = snapshot.settings.personalizeVenueImagesByDefault;
  const style = page.getByLabel("Scenery style description", { exact: true });
  const acknowledge = async (index, fail = false) => {
    if (!fail) Object.assign(snapshot.settings, scenerySaves[index].request().postDataJSON());
    await fulfill(scenerySaves[index], {
      status: fail ? 500 : 200,
      contentType: "application/json",
      body: JSON.stringify(fail ? { error: "Scenery unavailable" } : snapshot),
    });
  };
  await style.fill("Packaged scenery save");
  await expect.poll(() => scenerySaves.length).toBe(1);
  assert.deepEqual(scenerySaves[0].request().postDataJSON(), {
    sceneryArtStyle: "Packaged scenery save",
    sceneryStyleProfileId: null,
  });
  await style.fill("Newer packaged scenery draft");
  await section("general", "General Preferences");
  assert.equal(narrationReads, expectedNarrationReads);
  await acknowledge(0);
  await expect.poll(() => scenerySaves.length).toBe(2);
  assert.equal(scenerySaves[1].request().postDataJSON().sceneryArtStyle, "Newer packaged scenery draft");
  await section("visual", "Visual Settings");
  await expect(style).toHaveValue("Newer packaged scenery draft");
  await acknowledge(1);
  await expect(page.getByText("Saving…", { exact: true })).toHaveCount(0);
  await style.fill("Failed latest text");
  await expect.poll(() => scenerySaves.length).toBe(3);
  await acknowledge(2, true);
  await expect(page.getByText("Scenery unavailable", { exact: false })).toBeVisible();
  await expect(style).toHaveValue("Failed latest text");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => scenerySaves.length).toBe(4);
  await acknowledge(3);
  await expect(page.getByText("Saving…", { exact: true })).toHaveCount(0);
  await style.fill("Cancelled before preset");
  await page.getByRole("combobox", { name: "Scenery style preset", exact: true }).selectOption("");
  await expect.poll(() => scenerySaves.length).toBe(5);
  assert.deepEqual(scenerySaves[4].request().postDataJSON(), { sceneryArtStyle: "", sceneryStyleProfileId: "" });
  await acknowledge(4);
  await expect(style).toHaveCount(0);
  const automatic = page.getByRole("checkbox", { name: "Dynamic Images", exact: true });
  await automatic.click();
  await expect.poll(() => scenerySaves.length).toBe(6);
  assert.deepEqual(scenerySaves[5].request().postDataJSON(), { automaticZonePictures: false });
  await acknowledge(5);
  await expect(automatic).not.toBeChecked();
  await automatic.click();
  await expect.poll(() => scenerySaves.length).toBe(7);
  assert.deepEqual(scenerySaves[6].request().postDataJSON(), { automaticZonePictures: true });
  await acknowledge(6);
  await expect(automatic).toBeChecked();
  assert.equal(
    snapshot.settings.personalizeVenueImagesByDefault,
    personalizationBefore,
    "autosave does not overwrite the hidden saved preference",
  );
  await section("general", "General Preferences");
  await expect(page.getByLabel("Additional writing guidance", { exact: true })).toHaveCount(0);
  await page.locator("label").filter({ hasText: "Tense" }).locator("select").selectOption("past");
  await expect.poll(() => narration.tense).toBe("past");
  await expect(page.getByRole("combobox", { name: "Tense", exact: true })).toBeEnabled();
  holdWriting = true;
  await page.getByRole("combobox", { name: "Person", exact: true }).selectOption("first");
  await expect.poll(() => writingSaves.length).toBe(1);
  await section("advanced", "Advanced");
  holdConnectionRead = true;
  await section("general", "General Preferences");
  await expect.poll(() => heldConnectionRead !== null).toBe(true);
  await expect(systemConnection).toBeVisible();
  await expect(systemConnection).toContainText("Talk");
  await expect(systemConnection).toBeDisabled();
  await expect(models.getByRole("status")).toHaveText("Checking model connections…");
  holdConnectionRead = false;
  await fulfill(heldConnectionRead, { json: connections });
  heldConnectionRead = null;
  await expect(systemConnection).toBeEnabled();
  await systemConnection.click();
  const systemPicker = page.getByRole("dialog", { name: "System", exact: true });
  await systemPicker.getByRole("button", { name: "Use Engine default", exact: true }).click();
  await expect.poll(() => heldConnectionSave !== null).toBe(true);
  await expect(systemPicker).toHaveCount(0);
  await expect(systemConnection).toContainText("Engine default");
  await expect(systemConnection).toBeFocused();
  await expect(systemConnection).toBeDisabled();
  await expect(systemConnection).toHaveAccessibleDescription("Model change pending");
  await systemConnection.press("Enter");
  await expect(systemPicker).toHaveCount(0);
  await section("advanced", "Advanced");
  await expect(page.getByRole("button", { name: "Start over", exact: true })).toBeDisabled();
  const readsBeforeReopen = connectionReads;
  await section("general", "General Preferences");
  assert.equal(connectionReads, readsBeforeReopen, "reopening waits for a connection save before refreshing");
  await expect(systemConnection).toBeDisabled();
  connections.systemConnectionId = "";
  await fulfill(heldConnectionSave, { json: connections });
  await expect.poll(() => connectionReads).toBe(readsBeforeReopen + 1);
  await expect(systemConnection).toContainText("Engine default");
  await expect(systemConnection).toBeEnabled();
  heldConnectionSave = null;
  await systemConnection.click();
  await systemPicker.getByRole("button", { name: /^Talk / }).click();
  await expect.poll(() => heldConnectionSave !== null).toBe(true);
  await expect(systemPicker).toHaveCount(0);
  await expect(systemConnection).toContainText("Talk");
  await fulfill(heldConnectionSave, { status: 503, json: { error: "Connection save unavailable" } });
  await expect(systemConnection).toContainText("Engine default");
  const connectionError = models.getByRole("alert");
  await expect(connectionError).toContainText("Couldn’t confirm the connection save.");
  await expect(connectionError.getByRole("button", { name: "Copy error report" })).toBeVisible();
  await connectionError.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(systemConnection).toBeEnabled();
  await section("advanced", "Advanced");
  await expect(page.getByText(/Remove this Village, visits, checkpoints/u)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start over", exact: true })).toBeDisabled();
  await fulfill(writingSaves[0], { status: 200, json: narration });
  await expect(page.getByRole("button", { name: "Start over", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Start over", exact: true }).click();
  await expect(page.getByRole("button", { name: "Confirm start over", exact: true })).toBeVisible();
  await section("general", "General Preferences");
  await section("advanced", "Advanced");
  await expect(page.getByRole("button", { name: "Confirm start over", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Start over", exact: true }).click();
  await page.getByRole("button", { name: "People", exact: true }).click();
  await expect(page.locator("[data-desk=people]")).toHaveAttribute("data-phase", "open");
  await page
    .getByRole("navigation", { name: /^Village (exploration|navigation)$/ })
    .getByRole("button", { name: "People", exact: true })
    .focus();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await section("advanced", "Advanced");
  await expect(page.getByRole("button", { name: "Confirm start over", exact: true })).toHaveCount(0);
  await expect(models).toHaveCount(0);
  await page.getByRole("button", { name: "Start over", exact: true }).click();
  await page.getByRole("button", { name: "Confirm start over", exact: true }).click();
  await expect.poll(() => heldReset !== null).toBe(true);
  await expect(page.getByRole("button", { name: "Confirm start over", exact: true })).toBeDisabled();
  if (process.env.VILLAGES_FEEDBACK_SCREENSHOTS)
    await page.screenshot({
      path: resolve(process.env.VILLAGES_FEEDBACK_SCREENSHOTS, `zone-picture-settings-${width}.png`),
    });
  assert.deepEqual(errors, []);
  await page.close();
}
await withBrowser(browser, async () => {
  await runCase("settings/hooks/1366", () => checkHooks(1366));
  for (const width of [1366, 390]) {
    await runCase("settings/package/" + width, () => checkPackage(width));
  }
  console.log(
    "Selected Settings/Venue navigation and lifetime scenarios passed; the case report records exact coverage.",
  );
});
