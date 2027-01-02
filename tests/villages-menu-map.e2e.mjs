import { placesPage } from "./fixtures/villages-places.fixture.mjs";
import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";
const { authorSceneResponse } = await scenePlaybackFixtures();
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { PNG } from "pngjs";
import { chromium, expect, fulfill, mockEngineLookups, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot as base, image, now } from "./fixtures/villages-scene-browser.fixture.mjs";
import { DEFAULT_TOWN_MAP_LAYOUT_PROMPT } from "../packages/villages/src/server/domain/rules/town-map-prompts.ts";

const P = "marinara-capability-villages";
const browser = await chromium.launch({ headless: true });
const generated = "data:image/png;base64," + PNG.sync.write(new PNG({ width: 1440, height: 900 })).toString("base64");
const html =
  "<style>:root{--background:#171b25;--foreground:#f4f0e8;--popover:#252b38;--border:#78859a;--primary:#a7c7ff;--muted-foreground:#c4cbd7;--secondary:#384253}html,body{margin:0;width:100%;height:100%;background:var(--background);color:var(--foreground);font-family:Arial,sans-serif}marinara-capability-villages{display:block;width:100%;height:100%}</style><marinara-capability-villages></marinara-capability-villages>";
await withBrowser(browser, async () => {
  for (const width of [1440, 390, 320]) {
    const mobile = width < 600;
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 600 });
    await mockEngineLookups(page);
    const state = structuredClone(base);
    state.mailboxUnread = true;
    if (width !== 320) state.settings.backgroundPace = width === 390 ? "off" : "quiet";
    state.village.dateLabel = "Wednesday, May 26";
    state.village.instant = "2027-05-26T06:15:00.000Z";
    const plans = [
      {
        actorId: "aqua",
        name: "Aqua",
        activity: "Start the shift",
        place: "Lobby",
        venueId: state.settings.venues[0].id,
        source: "work",
        startMinute: 360,
        endMinute: 900,
      },
      {
        actorId: "sneak",
        name: "Sneak McKnickit",
        action: { id: "chart", token: "cancel-chart" },
        activity: "Open the chart room",
        startMinute: 360,
        endMinute: 390,
        place: "Corner Café, Terrace",
        venueId: state.settings.venues[1].id,
        source: "agreed",
      },
      {
        actorId: "gidget",
        name: "Gidget",
        activity: "Repair the motor",
        startMinute: 540,
        endMinute: 630,
        place: "Workshop",
        source: "told",
      },
    ];
    for (let i = 0; i < 9; i++)
      plans.push({ ...plans[2], activity: "Afternoon " + (i + 1), startMinute: 720 + i * 30, endMinute: 750 + i * 30 });
    Object.assign(plans.at(-1), { place: "Corner Café, Terrace", venueId: state.settings.venues[1].id });
    const week = {
      worldScope: state.worldScope,
      residents: plans.slice(0, 3).map(({ actorId, name }) => ({ id: actorId, name })),
      days: ["Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday"].map((weekday, i) => ({
        weekday,
        date: new Date(Date.UTC(2027, 4, 26 + i)).toISOString().slice(0, 10),
        entries: i ? [] : plans,
      })),
    };
    week.days.push({
      weekday: "Thursday",
      date: "2027-06-10",
      entries: [{ ...plans[1], activity: "A later meeting" }],
    });
    for (let index = 0; index < 6; index++)
      week.residents.push({ id: "resident" + index, name: "Visitor test name " + index });
    state.settings.menuAppearance = width === 320 ? "night" : "day";
    state.village.weather = "Light rain";
    state.village.name = "Maple House";
    state.settings.setting = "An apartment building and its neighborhood.";
    state.settings.townMapImageMaxLength = 8000000;
    state.settings.townMapLayoutPrompt = DEFAULT_TOWN_MAP_LAYOUT_PROMPT;
    state.settings.maps[0].name = "Maple House";
    state.settings.maps.push({
      ...state.settings.maps[0],
      id: "map-street",
      name: "Maple Street",
      artwork: { id: "street-art", ref: "street-art", url: image("#50769a") },
    });
    state.settings.venues = state.settings.venues.slice(0, 2);
    state.settings.venues[0].name = "Lobby";
    state.settings.venues[1].name = "Corner Café";
    Object.assign(state.settings.venues[1].presentation, { mapId: "map-street", x: 0.5, y: 0.5 });
    const writes = [];
    let generation = null;
    let holdMapSave = false,
      heldMapSave;
    let statusReads = 0;
    let releaseStatus;
    const statusGate = new Promise((resolve) => {
      releaseStatus = resolve;
    });
    let session = null;
    let loreHistoryReads = 0;
    const lore = [
      { id: "bells", bookId: "village", bookName: "Village lore", name: "The evening bells", targets: ["GM"] },
    ];
    await page.route("**/api/villages**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      let value = state;
      if (path.endsWith("/agendas") && new URL(route.request().url()).searchParams.has("player"))
        return fulfill(route, { json: week });
      if (path.endsWith("/agendas/sneak/appointments")) {
        assert.deepEqual(route.request().postDataJSON(), { cancel: true, token: "cancel-chart" });
        plans[1].source = "cancelled";
        delete plans[1].action;
        return fulfill(route, { json: { days: [], confirmed: [] } });
      }
      if (path.endsWith("/debug/lore")) {
        loreHistoryReads++;
        return fulfill(route, { json: { scope: state.worldScope, revision: 1, records: [{ entries: lore }] } });
      }
      if (path.endsWith("/places"))
        return fulfill(route, {
          json: placesPage(state, new URL(route.request().url()).searchParams.get("query") ?? ""),
        });
      if (path.endsWith("/mailbox")) {
        await fulfill(route, {
          status: 200,
          json: {
            scope: state.worldScope,
            folder: "inbox",
            letters: [],
            pendingCorrespondents: [],
            total: 0,
            recovery: [],
            recoveryTotal: 0,
          },
        });
        return;
      }
      if (route.request().method() !== "GET" && !path.endsWith("/background/presence"))
        writes.push({ path, body: route.request().postDataJSON() });
      if (path.endsWith("/maps/generate")) {
        const body = route.request().postDataJSON();
        generation = {
          id: body.actionId,
          targetId: body.targetId,
          status: "complete",
          error: "",
          result: { image: generated, width: 1440, height: 900 },
        };
        value = generation;
      } else if (path.includes("/maps/generation/")) {
        statusReads++;
        await statusGate;
        value = generation;
      } else if (path.endsWith("/maps") && route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        state.settings.maps.push({
          id: body.id,
          name: body.name,
          artwork: { id: "new-art", ref: "new-art", url: body.image },
          width: 1440,
          height: 900,
          revision: 1,
          view: body.view,
        });
      } else if (path.includes("/maps/") && route.request().method() === "PUT") {
        const body = route.request().postDataJSON();
        const map = state.settings.maps.find((map) => path.endsWith(map.id));
        assert.equal(body.expectedRevision, map.revision);
        assert.deepEqual(
          body.placements.map((pin) => pin.venueId),
          state.settings.venues.filter((venue) => venue.presentation.mapId === map.id).map((venue) => venue.id),
        );
        Object.assign(map, { name: body.name ?? map.name, view: body.view ?? map.view, revision: map.revision + 1 });
        for (const placement of body.placements) {
          const venue = state.settings.venues.find((entry) => entry.id === placement.venueId);
          if (venue) Object.assign(venue.presentation, { x: placement.x, y: placement.y });
        }
        if (holdMapSave) {
          heldMapSave = route;
          return;
        }
      } else if (path.endsWith("/rooms/active") || path.endsWith("/rooms/activity"))
        value = { session, debugDiscardEnabled: false };
      else if (path.endsWith("/changes"))
        value = {
          changes: [],
          notices: [],
          dismissedNoticeIds: [],
          nextCursor: "",
          hasMore: false,
          processingSummary: { pending: 0, failed: 0, rejected: 0 },
          unresolved: [],
        };
      else if (path.endsWith("/repair")) value = { identity: state.worldScope, people: [], sceneOpen: !!session };
      else if (path.endsWith("/operation")) value = { operation: null };
      else if (path.endsWith("/connections"))
        value = { systemConnectionId: "", narrationConnectionId: "", imageConnectionId: "" };
      else if (path.endsWith("/catalog")) value = { characters: [] };
      else if (path.endsWith("/personas")) value = { personas: [] };
      else if (path.endsWith("/lorebooks")) value = { books: [] };
      else if (path.endsWith("/debug/runtime")) value = { showUsageMeter: false };
      await fulfill(route, { json: authorSceneResponse(value, state.worldScope) });
    });
    await page.route("http://villages.test/", (route) => fulfill(route, { contentType: "text/html", body: html }));
    const mount = async () => {
      await page.goto("http://villages.test/");
      await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    };
    await mount();
    const menu = page.getByRole("button", { name: /^Village menu(?:, unread mail)?$/ });
    const panel = page.getByRole("navigation", { name: "Village menu" });
    const switchMap = panel.getByRole("button", { name: "Maps", exact: true });
    const openHeader = async () => {
      if (mobile) await menu.tap();
      else await menu.click();
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      await expect(panel).toBeInViewport({ ratio: 1 });
    };
    const mapImage = (name) => page.getByRole("img", { name: "A map of " + name + ".", exact: true });
    const places = page.getByRole("region", { name: "Locations directory" });
    await expect(page.getByRole("combobox", { name: "Displayed map" })).toHaveCount(0);
    await expect(places).toHaveCount(0);
    await expect(mapImage("Maple House")).toBeVisible();
    const streetPresentation = state.settings.venues[1].presentation;
    const housePresentation = state.settings.venues[0].presentation;
    state.settings.venues[0].presentation = { ...streetPresentation };
    await mount();
    const discover = page.locator("." + P + "-maps-empty").getByRole("button", { name: "Explore" });
    if (mobile) await discover.tap();
    else await discover.click();
    await expect(places.getByPlaceholder("New location (optional)")).toBeVisible();
    await expect(places.getByText(/Maple House — Exploring/)).toBeVisible();
    assert.equal(writes.length, 0, "Opening Explore never spends an update");
    state.settings.venues[0].presentation = { ...housePresentation, x: 0.5, y: 0.5 };
    state.settings.venues[1].presentation = { ...state.settings.venues[0].presentation };
    await mount();
    const sharedPin = page.locator('[data-pin-id="' + state.settings.venues[0].id + '"]');
    await sharedPin.press("Enter");
    const chooser = page.getByRole("dialog", { name: "Choose a location" });
    await expect(chooser.getByRole("button", { name: "Lobby", exact: true })).toBeVisible();
    await chooser.getByRole("button", { name: "Corner Café", exact: true }).click();
    await expect(
      page.locator("." + P + "-venue-profile").getByRole("heading", { name: "Corner Café", exact: true }),
    ).toBeVisible();
    state.settings.venues[0].presentation = housePresentation;
    state.settings.venues[1].presentation = streetPresentation;
    await mount();
    await expect(page.getByRole("button", { name: "Map options" })).toHaveCount(0);
    if (mobile) {
      const home = page.locator("." + P + "-home-full");
      const bar = home.locator("." + P + "-home-bar");
      const weather = bar.getByText("Date and weather,", { exact: true }).locator("..");
      await expect(home).toHaveAttribute("data-theme", width === 320 ? "night" : "day");
      await expect(bar).toHaveCSS("background-color", width === 320 ? "rgb(57, 48, 71)" : "rgb(210, 224, 200)");
      await expect(switchMap).toHaveCount(0);
      const [status, art] = await Promise.all(
        [bar, home.locator("." + P + "-home-map-viewport")].map((node) => node.boundingBox()),
      );
      assert(status && art);
      assert.ok(status.height < 50, "The village status stays compact");
      assert.ok(Math.abs(status.y + status.height - art.y) < 2, "The artwork starts directly below the status bar");
      await expect(bar.getByText("Light rain", { exact: true })).toBeHidden();
      await weather.click();
      await expect(bar.getByText("Light rain", { exact: true })).toBeVisible();
      await weather.press("Escape");
      await expect(bar.getByText("Light rain", { exact: true })).toBeHidden();
      await expect(weather).toBeFocused();
      await weather.click();
      await openHeader();
      await expect(bar.getByText("Light rain", { exact: true })).toBeHidden();
      await menu.click();

      const imageBounds = await mapImage("Maple House").boundingBox();
      assert(imageBounds);
      for (const [index, x] of [
        [0, art.x + 7],
        [1, art.x + art.width - 7],
      ]) {
        state.settings.venues[index].presentation = {
          ...housePresentation,
          x: (x - imageBounds.x) / imageBounds.width,
          y: (art.y + art.height / 2 - imageBounds.y) / imageBounds.height,
        };
      }
      await mount();
      for (const name of ["Lobby", "Corner Café"]) {
        const label = home.locator("." + P + "-map-label").filter({ hasText: name });
        await expect(label).toBeInViewport({ ratio: 1 });
      }
      state.settings.venues[0].presentation = housePresentation;
      state.settings.venues[1].presentation = streetPresentation;
      await mount();
    }
    await expect(menu).toHaveAccessibleName("Village menu, unread mail");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("." + P + "-home-bar").getByRole("button", { name: "Agenda" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Switch map/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Lore activity/ })).toHaveCount(0);
    await expect(page.locator("." + P + "-maps-toolbar")).toHaveCount(0);
    mkdirSync(resolve(".build-tmp/multiple-maps"), { recursive: true });
    await page.screenshot({ path: resolve(`.build-tmp/multiple-maps/controls-${width}.png`) });
    const dot = page.locator("." + P + "-mailbox-dot");
    await expect(dot).toHaveCSS("background-color", "rgb(227, 52, 64)");
    const agendaButton = panel.getByRole("button", { name: "Agenda", exact: true });
    await openHeader();
    await expect(panel.getByRole("button")).toHaveText(["Agenda", "Mailbox", "Maps"]);
    await expect(panel.locator("." + P + "-mailbox-dot")).toBeVisible();
    await page.screenshot({ path: resolve(".build-tmp/multiple-maps/menu-" + width + ".png") });
    await agendaButton.press("Escape");
    await expect(panel).toBeHidden();
    await expect(menu).toBeFocused();
    await openHeader();
    await page
      .locator("." + P + "-map-identity strong")
      .first()
      .click();
    await expect(panel).toBeHidden();
    await openHeader();
    await agendaButton.click();
    const agenda = page.getByRole("dialog", { name: "Agenda", exact: true });
    await expect(agenda.getByText("You & Sneak McKnickit", { exact: true })).toBeVisible();
    await expect(agenda.getByText("Work", { exact: true })).toBeVisible();
    await expect(agenda.getByText("Workshop").first()).toBeVisible();
    await expect(agenda).not.toContainText(/mail|Activity|settings|Light rain/i);
    await expect(agenda.getByText("Page 1 of 2")).toBeVisible();
    await page.screenshot({ path: resolve(`.build-tmp/multiple-maps/agenda-${width}.png`) });
    assert(
      await agenda.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return (
          rect.top >= 0 &&
          rect.bottom <= innerHeight &&
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          el.scrollHeight <= el.clientHeight + 1 &&
          el.scrollWidth <= el.clientWidth + 1 &&
          [...el.querySelectorAll("button")].every((b) => b.getBoundingClientRect().right <= rect.right + 1)
        );
      }),
    );
    const follow = async (name, place, kind) => {
      const link = page.getByRole("button", { name: "Open " + name, exact: true });
      await expect(link).toBeInViewport({ ratio: 1 });
      assert((await link.boundingBox()).height >= 44);
      await page.screenshot({ path: resolve(".build-tmp/multiple-maps/agenda-" + kind + "-" + width + ".png") });
      const before = writes.length;
      await link.click();
      const arrival = page.locator("[data-arrival]");
      await expect(arrival.getByRole("heading", { name: place, exact: true })).toBeVisible();
      await expect(agenda).toBeHidden();
      await page.screenshot({ path: resolve(".build-tmp/multiple-maps/about-" + width + ".png") });
      await arrival.getByRole("button", { name: "Back to Agenda" }).click();
      await expect(agenda).toBeVisible();
      assert.equal(writes.length, before, "About has no side effects");
    };
    await agenda.getByRole("button", { name: /Start the shift/ }).click();
    await follow("Lobby", "Lobby", "work");
    await agenda.getByRole("button", { name: /Repair the motor/ }).click();
    await expect(page.locator(".inv-list").getByText("Workshop")).toBeVisible();
    await expect(page.locator(".inv-list .visit-site")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await agenda.getByRole("button", { name: "Later", exact: true }).click();
    await expect(agenda.getByText("Afternoon 9")).toBeVisible();
    await agenda.getByRole("button", { name: /Afternoon 9/ }).click();
    await follow("Corner Café, Terrace", "Corner Café", "outing");
    await expect(agenda.getByText("Page 2 of 2")).toBeVisible();
    await agenda.getByRole("button", { name: "Earlier", exact: true }).click();
    await agenda.getByRole("button", { name: "Everyone" }).click();
    await agenda.getByRole("button", { name: "With me" }).click();
    await expect(agenda.getByText("Work", { exact: true })).toHaveCount(0);
    await agenda.getByRole("button", { name: /Open the chart room/ }).click();
    await page.getByRole("button", { name: "Cancel meeting…", exact: true }).click();
    await page.getByRole("button", { name: "Keep it" }).click();
    const booking = agenda.getByRole("button", { name: /Open the chart room/ });
    await expect(booking).toHaveAttribute("data-kind", "agreed");
    await expect(booking).toHaveCSS("background-image", /linear-gradient/);
    await expect(booking.locator(".entry-tick")).toHaveCount(0);
    await expect(agenda.getByText(/^(Confirmed|Ended)$/)).toHaveCount(0);
    await agenda.getByRole("button", { name: /Open the chart room/ }).click();
    await page.getByRole("button", { name: "Cancel meeting…", exact: true }).click();
    await page.getByRole("button", { name: "Cancel meeting", exact: true }).click();
    await expect(agenda.getByText("Cancelled")).toBeVisible();
    await agenda.getByRole("button", { name: "Later meeting dates" }).click();
    await expect(agenda.getByText("A later meeting")).toBeVisible();
    await agenda.getByRole("button", { name: /A later meeting/ }).click();
    await follow("Corner Café, Terrace", "Corner Café", "meeting");
    await expect(agenda.getByText("A later meeting")).toBeVisible();
    await agenda.getByRole("button", { name: "With me" }).click();
    await agenda.getByRole("button", { name: "Next names" }).click();
    await agenda.getByRole("button", { name: "Next names" }).click();
    const lastName = agenda.getByRole("button", { name: "Visitor test name 5" });
    await expect(lastName).toBeInViewport();
    await lastName.click();
    await agenda.getByRole("button", { name: "This week" }).click();
    await page.keyboard.press("Escape");
    await expect(agenda).toBeHidden();
    plans.length = 0;
    await mount();
    await openHeader();
    await agendaButton.click();
    await expect(agenda.getByText("No one has shared plans for Wednesday.")).toBeVisible();
    await page.keyboard.press("Escape");
    await openHeader();
    state.mailboxUnread = false;
    await page.getByRole("button", { name: "Mailbox, unread mail", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Mailbox", exact: true })
      .getByRole("button", { name: "Close Mailbox", exact: true })
      .click();
    await expect(menu).toHaveAccessibleName("Village menu");
    await openHeader();
    await expect(panel.getByRole("button", { name: "Mailbox", exact: true })).toBeVisible();
    await menu.click();
    await expect(page.getByRole("button", { name: "Mailbox, unread mail", exact: true })).toHaveCount(0);
    await expect(dot).toHaveCount(0);
    if (!mobile) {
      const originalMarker = { ...state.settings.venues[0].presentation };
      await openHeader();
      await switchMap.click();
      const options = page.locator("." + P + "-maps-heading");
      await expect(options).toBeInViewport({ ratio: 1 });
      await expect(options.getByRole("checkbox", { name: "Places layer" })).toHaveCount(0);
      await page.getByRole("button", { name: "Move markers", exact: true }).click();
      await expect(menu).toBeDisabled();
      await page.getByRole("combobox", { name: "Move Venue" }).selectOption(state.settings.venues[0].id);
      const navigationMap = page.locator("." + P + "-home-map-viewport ." + P + "-canvas");
      const mapBox = await navigationMap.boundingBox();
      await navigationMap.click({ position: { x: mapBox.width * 0.6, y: mapBox.height * 0.6 } });
      assert.equal(writes.length, 0, "marker changes are a draft until saved");
      assert.equal(
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))),
        true,
      );
      const draftKey = "villages-marker-draft:map-house:map-house";
      const editedPlacement = await page.evaluate(
        ([key, id]) => JSON.parse(sessionStorage.getItem(key)).placements[id],
        [draftKey, state.settings.venues[0].id],
      );
      await mount();
      await expect(menu).toBeVisible();
      await openHeader();
      await switchMap.click();
      await page.getByRole("button", { name: "Resume marker edits", exact: true }).click();
      assert.deepEqual(
        await page.evaluate(
          ([key, id]) => JSON.parse(sessionStorage.getItem(key)).placements[id],
          [draftKey, state.settings.venues[0].id],
        ),
        editedPlacement,
        "draft survives leaving the map",
      );
      await expect(page.getByRole("combobox", { name: "Move Venue" })).toHaveValue(state.settings.venues[0].id);
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      assert.deepEqual(state.settings.venues[0].presentation, originalMarker, "cancel leaves the saved marker alone");
      await openHeader();
      await switchMap.click();
      await page.getByRole("button", { name: "Move markers", exact: true }).click();
      await page.getByRole("combobox", { name: "Move Venue" }).selectOption(state.settings.venues[0].id);
      await navigationMap.click({ position: { x: mapBox.width * 0.5, y: mapBox.height * 0.5 } });
      const markerButton = navigationMap.locator('[data-pin-id="' + state.settings.venues[0].id + '"]');
      await markerButton.focus();
      await page.keyboard.press("ArrowRight");
      mkdirSync(resolve(".build-tmp/multiple-maps"), { recursive: true });
      await page.screenshot({ path: resolve(".build-tmp/multiple-maps/move-" + width + ".png") });
      await page.getByRole("button", { name: "Save markers", exact: true }).click();
      const markerWrite = writes.at(-1);
      assert.equal(markerWrite.body.expectedRevision, 1);
      assert.notEqual(markerWrite.body.placements[0].x, originalMarker.x);
      assert.equal(state.settings.venues[0].presentation.x, markerWrite.body.placements[0].x);
      await expect(menu).toBeEnabled();
      Object.assign(state.settings.venues[0].presentation, { x: null, y: null });
      await mount();
      await openHeader();
      await switchMap.click();
      await page.getByRole("button", { name: "Move markers", exact: true }).click();
      await page.getByRole("combobox", { name: "Move Venue" }).selectOption(state.settings.venues[0].id);
      await navigationMap.focus();
      await page.keyboard.press("ArrowRight");
      await page.getByRole("button", { name: "Save markers", exact: true }).click();
      assert.equal(state.settings.venues[0].presentation.x, 0.51, "keyboard places an unplaced Venue");
      assert.equal(state.settings.venues[0].presentation.y, 0.5);
      writes.length = 0;
    }
    await openHeader();
    await switchMap.click();
    await expect(panel).toBeHidden();
    await expect(page.getByRole("heading", { name: "Maps", exact: true })).toBeFocused();
    const choices = page.locator("." + P + "-maps-grid button");
    await expect(choices).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Move markers", exact: true })).toHaveCount(mobile ? 0 : 1);
    await expect(choices.first()).toHaveAttribute("aria-current", "true");
    await page.screenshot({ path: resolve(".build-tmp/multiple-maps/overview-" + width + ".png") });
    assert.ok((await page.locator("." + P + "-maps-overview").boundingBox()).width <= width);
    const streetChoice = page.getByRole("button", { name: "Maple Street 1 Venue", exact: true });
    if (mobile) await streetChoice.tap();
    else await streetChoice.click();
    await expect(mapImage("Maple Street")).toBeVisible();
    await expect(menu).toBeFocused();
    await expect(places).toHaveCount(0);
    if (mobile) {
      await openHeader();
      await switchMap.tap();
      await expect(streetChoice).toHaveAttribute("aria-current", "true");
      await page.getByRole("button", { name: "Maple House 1 Venue", exact: true }).tap();
      await expect(mapImage("Maple House")).toBeVisible();
    }
    await page
      .getByRole("navigation", { name: "Village exploration" })
      .getByRole("button", { name: "Locations", exact: true })
      .click();
    const cafe = places.getByRole("button", { name: /Corner Café.*Venue/ });
    if (mobile) {
      await expect(places.getByRole("heading", { name: "Maple House", exact: true })).toBeVisible();
      await expect(places.getByRole("button", { name: "Lobby, Venue", exact: true })).toBeVisible();
      await expect(cafe).toHaveCount(0);
      const placement = (heading) =>
        heading.evaluate(async (node) => {
          await document.fonts.ready;
          const { x, y, height } = node.getBoundingClientRect();
          const { fontSize, fontWeight, letterSpacing } = getComputedStyle(node);
          return { x, y, height, fontSize, fontWeight, letterSpacing };
        });
      const locationsHeading = places.getByRole("heading", { name: "Locations", exact: true });
      await expect(locationsHeading.locator("..")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      const locationsPlacement = await placement(locationsHeading);
      const navigation = page.getByRole("navigation", { name: "Village exploration" });
      await expect(navigation).toHaveCSS("border-top-width", "1px");
      const navigationBounds = await navigation.boundingBox();
      await navigation.getByRole("button", { name: "People", exact: true }).click();
      const peopleHeading = page.getByRole("heading", { name: "People", exact: true });
      await expect(peopleHeading).toBeVisible();
      assert.deepEqual(locationsPlacement, await placement(peopleHeading));
      await expect(navigation).toHaveCSS("border-top-width", "1px");
      assert.deepEqual(await navigation.boundingBox(), navigationBounds);
    } else await expect(cafe).toBeVisible();
    await expect(page.getByRole("button", { name: /Lobby.*Workplace/ })).toHaveCount(0);
    assert.equal(
      writes.length,
      0,
      "browsing does not create a Scene or change the world: " + JSON.stringify(writes.map((write) => write.path)),
    );
    await mount();
    await expect(mapImage(mobile ? "Maple House" : "Maple Street")).toBeVisible();
    await expect(places).toHaveCount(0);
    const openMapsSettings = async () => {
      await openHeader();
      await switchMap.click();
      await page.getByRole("button", { name: "Manage maps", exact: true }).click();
    };
    await openMapsSettings();
    await page.getByRole("button", { name: "Add map", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Map details", exact: true })).toHaveValue(
      DEFAULT_TOWN_MAP_LAYOUT_PROMPT,
    );
    await page.getByRole("textbox", { name: "Map name", exact: true }).fill("Riverside");
    await expect(page.getByRole("button", { name: "Save map", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Generate artwork", exact: true }).click();
    await expect.poll(() => statusReads).toBe(1);
    await page.getByRole("button", { name: "Check map status", exact: true }).click();
    assert.equal(statusReads, 1, "manual status checks cannot overlap the running poll");
    releaseStatus();
    await expect(page.getByRole("button", { name: "Save map", exact: true })).toBeEnabled();
    const requestId = generation.id;
    // Pre-change drafts stored blank details while the server supplied the map instructions.
    await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("villages-drafts-v4", 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise((resolve, reject) => {
        const transaction = db.transaction("drafts", "readwrite");
        const store = transaction.objectStore("drafts");
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
          const item = cursor.result;
          if (!item) return;
          if (String(item.key).endsWith(":new")) {
            const saved = item.value;
            saved.data.details = "";
            item.update(saved);
          }
          item.continue();
        };
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      db.close();
    });
    await mount();
    await openMapsSettings();
    await page.getByRole("button", { name: "Add map", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Map name", exact: true })).toHaveValue("Riverside");
    await expect(page.getByRole("textbox", { name: "Map details", exact: true })).toHaveValue(
      DEFAULT_TOWN_MAP_LAYOUT_PROMPT,
    );
    await expect(page.getByRole("button", { name: "Save map", exact: true })).toBeEnabled();
    assert.equal(generation.id, requestId, "reload recovers the candidate without another generation");
    await page.getByRole("button", { name: "Save map", exact: true }).click();
    await expect(page.locator("." + P + "-maps-saved-row")).toHaveCount(3);
    assert.equal(state.settings.venues.length, 2, "a map does not create Venues");
    await page.getByRole("button", { name: "Edit map", exact: true }).first().click();
    const originalPosition = { x: state.settings.venues[0].presentation.x, y: state.settings.venues[0].presentation.y };
    const marker = page.getByRole("combobox", { name: "Place marker", exact: true });
    await marker.selectOption(state.settings.venues[0].id);
    const editStage = page.locator("." + P + "-maps-editor ." + P + "-stage");
    const stageBox = await editStage.boundingBox();
    await editStage.click({ position: { x: stageBox.width * 0.2, y: stageBox.height * 0.6 } });
    await expect(marker).toHaveValue("");
    await page.getByRole("button", { name: /Return to village|← Village/, exact: true }).click();
    await page
      .getByRole("dialog", { name: "Confirm", exact: true })
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(page.getByRole("textbox", { name: "Map name", exact: true })).toBeVisible();
    await page.getByRole("textbox", { name: "Map name", exact: true }).fill("Maple House Interior");
    await marker.selectOption(state.settings.venues[0].id);
    holdMapSave = true;
    await page.getByRole("button", { name: "Save map", exact: true }).click();
    await expect.poll(() => !!heldMapSave).toBe(true);
    await expect(page.getByRole("button", { name: "Save settings", exact: true })).toBeDisabled();
    await expect(page.getByLabel("Village world", { exact: true })).toBeDisabled();
    await expect(page.locator("." + P + "-map-edit-canvas")).toHaveAttribute("inert", "");
    await editStage.scrollIntoViewIfNeeded();
    const heldBox = await editStage.boundingBox();
    await page.mouse.click(heldBox.x + heldBox.width * 0.75, heldBox.y + heldBox.height * 0.5);
    await expect(marker).toHaveValue(state.settings.venues[0].id);
    await fulfill(heldMapSave, { json: state });
    holdMapSave = false;
    await expect(page.locator("." + P + "-maps-saved-row").first()).toContainText("Maple House Interior");
    const savedPlacement = writes
      .findLast((write) => write.path.endsWith("/maps/map-house"))
      .body.placements.find((row) => row.venueId === state.settings.venues[0].id);
    assert.notDeepEqual(
      { x: savedPlacement.x, y: savedPlacement.y },
      originalPosition,
      "cancelled navigation preserves the unsaved placement",
    );
    session = {
      lore,
      version: 2,
      id: "scene-map",
      sceneRevision: 1,
      placeId: "mill",
      placeName: "Lobby",
      startedAt: now,
      lastActivityAt: now,
      endedAt: "",
      endReason: "",
      status: "active",
      activeIds: ["mara"],
      participants: [{ characterId: "mara", name: "Mara", doing: "waiting" }],
      lines: [
        {
          id: "n1",
          role: "assistant",
          speakerId: "",
          name: "",
          kind: "narration",
          content: "The lobby is quiet.",
          heardBy: ["mara"],
          at: now,
        },
      ],
      turnCount: 1,
    };
    await mount();
    const composer = page.locator("[data-villages-scene-composer]");
    await expect(composer).toBeVisible();
    const loreChip = page.getByRole("button", { name: /^Lorebooks,/ });
    await loreChip.click();
    await expect(page.getByRole("region", { name: "Lorebooks used" })).toContainText(lore[0].name);
    await page.screenshot({ path: resolve(".build-tmp", "scene-lorebook-" + width + ".png") });
    await loreChip.press("Escape");
    await composer.fill("An unfinished thought");
    const beforeBrowsing = writes.length;
    await page.getByRole("button", { name: "Venue actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Map", exact: true }).click();
    await expect(places).toHaveCount(0);
    const mapReturn = page
      .locator("." + P + "-home-map-paper")
      .getByRole("button", { name: "Return to Scene", exact: true });
    const returnToScene = page.getByRole("button", { name: "Return to Scene", exact: true });
    await expect(mapReturn).toBeInViewport({ ratio: 1 });
    await expect(loreChip).toHaveCount(0);
    await page
      .getByRole("navigation", { name: "Village exploration" })
      .getByRole("button", { name: "Locations" })
      .click();
    if (mobile) {
      await places.getByRole("button", { name: "Lobby, Venue", exact: true }).click();
      await page.getByRole("button", { name: "← Locations", exact: true }).click();
      await page
        .getByRole("navigation", { name: "Village exploration" })
        .getByRole("button", { name: "Map", exact: true })
        .click();
    } else {
      await places.getByRole("button", { name: "Filters", exact: true }).click();
      await places.getByRole("combobox", { name: "Filter by map" }).selectOption("map-street");
      await places.getByRole("button", { name: "Map", exact: true }).click();
    }
    await expect(mapImage(mobile ? "Maple House Interior" : "Maple Street")).toBeVisible();
    await expect(places).toHaveCount(0);
    await expect(returnToScene).toHaveCount(1);
    await expect(mapReturn).toBeInViewport({ ratio: 1 });
    await openHeader();
    await expect(switchMap).toHaveCount(0);
    await menu.click();
    await expect(page.getByRole("button", { name: "Map options" })).toHaveCount(0);
    if (process.env.VILLAGES_MENU_SCREENSHOTS)
      await page.screenshot({ path: resolve(process.env.VILLAGES_MENU_SCREENSHOTS, `scene-map-${width}.png`) });
    await mapReturn.press("Enter");
    await expect(composer).toHaveText("An unfinished thought");
    await page.getByRole("button", { name: "Venue actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Map", exact: true }).click();
    await page.locator(`[data-pin-id="${state.settings.venues[mobile ? 0 : 1].id}"]`).click();
    const arrival = page.locator("." + P + "-venue-profile");
    await expect(arrival.getByRole("button", { name: "Return to Scene", exact: true })).toBeVisible();
    await expect(loreChip).toHaveCount(0);
    await arrival.getByRole("button", { name: "Return to Scene", exact: true }).click();
    await expect(composer).toBeVisible();
    await expect(composer).toHaveText("An unfinished thought");
    await page.getByRole("button", { name: "Venue actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Map", exact: true }).click();
    await page
      .getByRole("navigation", { name: "Village exploration" })
      .getByRole("button", { name: "Locations", exact: true })
      .click();
    await expect(page.getByRole("button", { name: "Visit", exact: true })).toHaveCount(0);
    await expect(page.locator("[data-desk]")).toHaveAttribute("data-desk", "places");
    await expect(page.locator("[data-desk]")).toHaveAttribute("data-phase", "open");
    await expect(loreChip).toHaveCount(0);
    const menuNav = page.getByRole("navigation", { name: "Village navigation", exact: true });
    const openSettings = async () => {
      await page.getByRole("button", { name: "Venue actions", exact: true }).click();
      await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
      await expect(returnToScene).toBeEnabled();
    };
    await expect(returnToScene).toBeInViewport();
    await expect(page.getByRole("button", { name: /Return to village|Back to Scene|← Village/ })).toHaveCount(0);
    if (mobile) await places.getByRole("button", { name: "Return to Scene", exact: true }).click();
    else await page.getByRole("searchbox", { name: "Search locations" }).press("Escape");
    await expect(composer).toHaveText("An unfinished thought");
    await openSettings();
    if (process.env.VILLAGES_MENU_SCREENSHOTS)
      await page.screenshot({ path: resolve(process.env.VILLAGES_MENU_SCREENSHOTS, `scene-settings-${width}.png`) });
    await menuNav.getByRole("button", { name: "People" }).click();
    await expect(page.getByRole("heading", { name: "People", exact: true })).toBeVisible();
    await expect(loreChip).toHaveCount(0);
    await expect(returnToScene).toBeEnabled();
    await page
      .getByRole("navigation", { name: mobile ? "Village exploration" : "Village navigation", exact: true })
      .getByRole("button", { name: "People", exact: true })
      .press("Escape");
    await expect(composer).toHaveText("An unfinished thought");
    await openSettings();
    await menuNav.getByRole("button", { name: "Mailbox" }).click();
    await page.getByRole("button", { name: "Close Mailbox" }).click();
    await expect(composer).toHaveText("An unfinished thought");
    await openSettings();
    if (width < 600) await page.getByRole("combobox", { name: "Section" }).selectOption("repair");
    else await page.getByRole("button", { name: "REPAIR", exact: true }).click();
    const repair = page.locator(".villages-repair");
    await expect(repair).toBeVisible();
    await expect(page.getByRole("button", { name: /Return to village|Back to Scene|← Village/ })).toHaveCount(0);
    await repair.getByRole("button", { name: "Return to Scene", exact: true }).click();
    await expect(composer).toBeVisible();
    await expect(composer).toHaveText("An unfinished thought");
    if (process.env.VILLAGES_MENU_SCREENSHOTS)
      await page.screenshot({ path: resolve(process.env.VILLAGES_MENU_SCREENSHOTS, `scene-return-${width}.png`) });
    await expect(loreChip).toBeVisible();
    assert.equal(loreHistoryReads, 0, "Village screens never request fallback Lorebook activity");
    assert.equal(writes.length, beforeBrowsing, "map browsing preserves the active Scene without world commands");
    await page.close();
  }
});
console.log("Multiple maps: selection, scope, creation, recovery and active Scene browsing pass on desktop and phone.");
