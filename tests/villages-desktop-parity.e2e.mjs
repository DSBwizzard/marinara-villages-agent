import { playerWeek } from "./fixtures/villages-scene-browser.fixture.mjs";
import { placesPage } from "./fixtures/villages-places.fixture.mjs";
import { venueFixture } from "./helpers/venues.fixture.js";
import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";
const { authorSceneResponse } = await scenePlaybackFixtures();
import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";

const browser = await chromium.launch({
  headless: true,
});
const now = new Date().toISOString();
const image = (color) =>
  `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="1000"><rect width="1500" height="1000" fill="${color}"/><path d="M0 500h1500M750 0v1000" stroke="#eee1bf" stroke-width="80"/></svg>`).toString("base64")}`;
const spriteImage = (color) =>
  `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="700"><circle cx="150" cy="100" r="65" fill="${color}"/><path d="M90 175h120l45 360H45zM105 530h35v170h-45zM160 530h35l45 170h-45z" fill="${color}"/></svg>`).toString("base64")}`;
const residentNames = ["Mara", "Eli", "Lina", "Taro"];
const residents = residentNames.map((name, index) => ({
  characterId: name.toLowerCase(),
  name,
  sprite: {
    assetId: name.toLowerCase(),
    expressions: [],
    images: [
      { view: "front", label: "neutral", url: spriteImage(["#e8ba91", "#a7cdf2", "#d9a8cd", "#bbd59a"][index]) },
    ],
    framing: { mode: "full", cropPercent: 0 },
  },
  summary: "A resident of the village.",
  tags: [],
  missing: false,
  place: null,
}));
const longGreeting =
  "The mill hums softly while dust turns in the late light, and each villager pauses to listen. ".repeat(12);
const mapImage = image("#719b77");
const place = (id, x, y) =>
  venueFixture({
    residentIds: [null].filter((id) => typeof id === "string" && !!id),
    id,
    name: id === "mill" ? "The Mill" : id === "harbour" ? "The Harbour" : "The Market",
    category: "destination",
    description: "A village place.",
    capabilities: [],
    presentation: {
      mapId: "map-house",
      image: { ref: id, url: image(id === "mill" ? "#a77a54" : "#6e91aa"), id },
      x,
      y,
    },
    occupancy: { playerHome: false, residentCharacterId: null, homeKind: null },
  });
const snapshot = {
  worldScope: "a".repeat(64),
  status: "ready",
  isFounded: true,
  village: {
    name: "QA Village",
    setting: "",
    dateLabel: "Today",
    weekday: "Friday",
    season: "fall",
    dayPhase: "morning",
    instant: now,
    localTime: "7:00 AM",
    minuteOfDay: 420,
    timeZone: "UTC",
    hour: 7,
    minute: 0,
    weather: "clear",
    dayIndex: 1,
    nextTransitionAt: "",
  },
  venueRequests: [],
  projects: [],
  residences: [],
  villagers: residents,
  settings: {
    backgroundPace: "normal",
    venues: [place("mill", 0.04, 0.08), place("harbour", 0.96, 0.92), place("market", 0.5, 0.5)],
    homeBuildingNames: {},
    homeBuildings: [],
    defaultHomeBuilding: "small-home",
    playerPersonaId: "",
    playerPersonaName: "",
    playerPersonaMissing: false,
    selectedLorebookIds: [],
    setting: "",
    maxPlaces: 10,
    maxVenueNameLength: 80,
    maxVenueNoteLength: 2000,
    maxVenueImageUrlLength: 2000000,
    maxVenueImageIdLength: 100,
    maxVenueImageBytes: 1000000,
    villageGalleryFolderName: "QA Village",
    visitRetention: { mode: "forever", value: 0 },
    maps: [
      {
        id: "map-house",
        name: "QA Village",
        artwork: { id: "map-art", ref: "map-art", url: mapImage },
        width: 1500,
        height: 1000,
        view: { fit: "cover", focusX: 50, focusY: 50, zoom: 1 },
        revision: 1,
      },
    ],
    townMapExpectedWidth: 1500,
    townMapExpectedHeight: 1000,
    townMapView: { fit: "cover", focusX: 50, focusY: 50, zoom: 1 },
    backgroundPaces: [],
  },
};

await withBrowser(browser, async () => {
  for (const { width, height, mobile } of [
    { width: 390, height: 844, mobile: true },
    { width: 360, height: 640, mobile: true },
    { width: 800, height: 600, mobile: false },
    { width: 1440, height: 900, mobile: false },
    { width: 1917, height: 655, mobile: false },
  ]) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: mobile });
    await mockEngineLookups(page);
    const fixtureSnapshot =
      width === 800
        ? {
            ...snapshot,
            villagers: residents.map((resident, index) => (index === 3 ? { ...resident, sprite: null } : resident)),
          }
        : width === 1440
          ? {
              ...snapshot,
              settings: {
                ...snapshot.settings,
                venues: [
                  ...snapshot.settings.venues,
                  {
                    ...place("home", 0.76, 0.23),
                    name: "Mara's home",
                    residentIds: ["mara"],

                    occupancy: { playerHome: false, residentCharacterId: "mara", homeKind: null },
                  },
                ],
              },
            }
          : snapshot;
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let lastTurn = null;
    let lastEntry = null;
    let lastClose = null;
    let session = {
      version: 2,
      id: "visit-1",
      placeId: "mill",
      placeName: "The Mill",
      startedAt: now,
      lastActivityAt: now,
      endedAt: "",
      status: "active",
      activeIds: residents.map((resident) => resident.characterId),
      planningResidentIds: ["mara"],
      participants: residents.map(({ characterId, name }) => ({ characterId, name, doing: "spending time here" })),
      lines: [
        {
          id: "hello",
          role: "assistant",
          speakerId: "__venue_scene__",
          name: "",
          kind: "narration",
          content: longGreeting,
          at: now,
        },
      ],
    };
    await page.route("**/api/villages**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      let value = fixtureSnapshot;
      if (path.endsWith("/agendas"))
        return fulfill(route, { json: playerWeek(fixtureSnapshot.worldScope, "2026-12-08") });
      if (path.endsWith("/planning"))
        return fulfill(route, {
          json: {
            today: "2026-12-08",
            residents: [{ id: "mara", name: "Mara" }],
            places: [{ id: "mill", name: "Mill", zones: [{ id: "common", name: "Common" }] }],
          },
        });
      if (path.endsWith("/places"))
        return fulfill(route, {
          json: placesPage(fixtureSnapshot, new URL(route.request().url()).searchParams.get("query") ?? ""),
        });
      if (path.endsWith("/debug/runtime")) value = { showUsageMeter: false };
      else if (path.endsWith("/sprites/setup/settled"))
        value = {
          revision: 0,
          token: "appearance",
          folders: [],
          files: [],
          manager: { version: 1, artwork: [], expressions: [], assignments: [], framing: { mode: "full" } },
        };
      else if (path.endsWith("/rooms/active")) value = { session: null, debugDiscardEnabled: false };
      else if (path.endsWith("/rooms/archive")) value = { visits: [], total: 0 };
      else if (path.endsWith("/town-map")) value = { image: mapImage };
      else if (path.endsWith("/personas")) value = { personas: [] };
      else if (path.endsWith("/lorebooks")) value = { books: [] };
      else if (path.endsWith("/catalog")) value = { characters: [] };
      else if (path.endsWith("/story")) value = { entries: [], total: 0 };
      else if (path.endsWith("/narration"))
        value = {
          tense: "present",
          person: "third",
          rating: "sfw",
        };
      else if (path.endsWith("/rooms/activity")) value = { session };
      else if (path.endsWith(`/rooms/${session.id}/history`))
        value = {
          scope: fixtureSnapshot.worldScope,
          sceneId: session.id,
          version: "a".repeat(64),
          lines: session.lines,
        };
      else if (path.endsWith("/rooms") && route.request().method() === "POST") {
        lastEntry = route.request().postDataJSON();
        const visited = snapshot.settings.venues.find((venue) => venue.id === lastEntry.venueId);
        session = {
          ...session,
          placeId: visited.id,
          placeName: visited.name,
          area: lastEntry.entryArea ?? "public",
        };
        value = { session };
      } else if (path.endsWith("/rooms/turn")) {
        lastTurn = route.request().postDataJSON();
        const message = lastTurn.message;
        const answer = "answer-" + lastTurn.submissionId;
        session = {
          ...session,
          submissions: [
            ...(session.submissions ?? []),
            { mode: "chat", id: lastTurn.submissionId, replyLineIds: [answer] },
          ],
          lines: [
            ...session.lines,
            { id: "player-" + answer, role: "user", speakerId: "", name: "", content: message, at: now },
            {
              id: answer,
              role: "assistant",
              speakerId: "mara",
              name: "Mara",
              kind: "dialogue",
              content: "First reply.\n\nSecond reply.\n\nThird reply.\n\nFourth reply.\n\nFifth reply.\n\nSixth reply.",
              at: now,
            },
            {
              id: "aside-" + answer,
              role: "assistant",
              speakerId: "mara",
              name: "Mara",
              kind: "side",
              content: "A small aside rides with the final reply.",
              asideFor: answer,
              at: now,
            },
            {
              id: "whisper-" + answer,
              role: "assistant",
              speakerId: "mara",
              name: "Mara",
              kind: "whisper",
              targetId: "player",
              content: "A quiet word stays visible too.",
              asideFor: answer,
              at: now,
            },
          ],
        };
        value = {
          session,
          verdict: null,
          action: null,
          recordEvents: [
            {
              id: "memory-responsive",
              kind: "memory",
              text: "The village remembered this exchange.",
              detail: "The player answered while Mara shared a quiet aside.",
            },
          ],
        };
      } else if (path.endsWith("/rooms/end")) {
        lastClose = route.request().postDataJSON();
        session = { ...session, status: "closed", endedAt: now };
        value = { session, recordEvents: [] };
      }
      await fulfill(route, {
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(authorSceneResponse(value, fixtureSnapshot.worldScope)),
      });
    });
    await page.route("http://villages.test/", (route) =>
      fulfill(route, {
        status: 200,
        contentType: "text/html",
        body: "<style>:root{--background:#171b25;--foreground:#f4f0e8;--popover:#252b38;--border:#78859a;--primary:#a7c7ff;--muted-foreground:#c4cbd7;--secondary:#384253}html,body{margin:0;width:100%;height:100%;background:var(--background);color:var(--foreground);font-family:Arial,sans-serif}marinara-capability-villages{display:block;width:100%;height:100%}</style><marinara-capability-villages></marinara-capability-villages>",
      }),
    );
    await page.goto("http://villages.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    const home = page.locator(".marinara-capability-villages-home-full");
    await expect(home).toHaveAttribute("data-mobile", String(mobile));
    await expect(home.locator(".marinara-capability-villages-pin-photo-card")).toHaveCount(0);
    await expect(home.locator(".marinara-capability-villages-canvas-img")).toHaveAttribute("src", mapImage);
    await expect(home.locator('[data-pin-id="market"]')).toBeInViewport();
    if (mobile) {
      const weather = home.locator(".marinara-capability-villages-map-weather");
      await weather.locator("summary").click();
      await expect(weather.getByText("clear", { exact: true })).toBeVisible();
      await weather.locator("summary").press("Escape");
    } else await expect(page.getByRole("img", { name: "Weather: clear" })).toBeVisible();
    await expect(home.getByRole("region", { name: "Locations directory" })).toHaveCount(0);
    if (!mobile) {
      await expect(page.getByRole("button", { name: "Locations", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /whole screen/u })).toHaveCount(0);
      const stage = await home.locator(".marinara-capability-villages-stage").boundingBox();
      assert.ok(stage && stage.width <= width && stage.height <= height, "desktop fits the whole map");
      const bar = await home.locator(".marinara-capability-villages-home-bar").boundingBox();
      assert.ok(bar && stage.y >= bar.y + bar.height, "desktop controls sit above the map");
    }
    if (process.env.VILLAGES_VISUAL_OUTPUT) {
      await page.screenshot({
        path: resolve(process.env.VILLAGES_VISUAL_OUTPUT, `villages-home-${width}x${height}.png`),
      });
    }

    await expect(page.getByRole("button", { name: /Notices \(/u })).toHaveCount(0);
    await page.getByRole("button", { name: "More", exact: true }).click();
    if (mobile) {
      await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Section" })).toHaveValue("general");
    } else await expect(page.getByRole("heading", { name: "General Preferences", level: 1 })).toBeVisible();
    await page.getByRole("navigation", { name: "Village navigation" }).getByRole("button", { name: "People" }).click();
    const peopleNav = page.getByRole("navigation", { name: "Village navigation", exact: true });
    await page.getByRole("button", { name: "Open Mara profile" }).click();
    await page.getByRole("button", { name: "Character Tools", exact: true }).click();
    const managerButton = page.getByRole("button", { name: "Appearance", exact: true }).first();
    await managerButton.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Mara’s appearance" })).toBeFocused();
    await page.getByRole("button", { name: "← Profile", exact: true }).click();
    await expect(managerButton).toBeFocused();
    await peopleNav.getByRole("button", { name: "People", exact: true }).click();
    await expect(page.locator("[data-desk=people]")).toHaveAttribute("data-phase", "open");
    await (mobile ? page.getByRole("navigation", { name: "Village exploration", exact: true }) : peopleNav)
      .getByRole("button", { name: "People", exact: true })
      .focus();
    await page.keyboard.press("Escape");
    const section = async (key, label) => {
      if (mobile) await page.getByRole("combobox", { name: "Section" }).selectOption(key);
      else await page.getByRole("button", { name: label, exact: true }).click();
    };
    await section("village", "World Configuration");
    await expect(page.getByRole("heading", { name: "Maps", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit map" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Scene History", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: /Return to village|← Village/, exact: true }).click();

    await page
      .getByRole("navigation", { name: "Village exploration" })
      .getByRole("button", { name: "Locations", exact: true })
      .click();
    const navigator = page.getByRole("region", { name: "Locations directory" });
    await navigator.getByRole("button", { name: mobile ? /^The Market/ : /^The Mill/ }).click();
    const doors = page.locator(".marinara-capability-villages-venue-profile");
    await expect(doors.getByRole("button", { name: "Visit venue" })).toBeVisible();
    const bounds = await doors.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width, "venue profile stays on screen");
    const sections = doors.getByRole("navigation", { name: "Venue sections" });
    await sections.getByRole("button", { name: "Zones", exact: true }).click();
    const zones = doors.getByRole("region", { name: "Zones", exact: true });
    await zones.getByRole("button", { name: /^Entrance\b/ }).click();
    await expect(doors.getByRole("switch", { name: "Automatic artwork updates" })).toBeVisible();
    await doors.locator(".marinara-capability-villages-venue-navigation button").first().click();
    await sections.getByRole("button", { name: "About", exact: true }).click();
    await expect(doors.getByRole("textbox", { name: "Venue name", exact: true })).toBeVisible();
    await expect(doors.getByRole("button", { name: "Plan a renovation" })).toHaveCount(0);
    await sections.getByRole("button", { name: "About", exact: true }).click();
    if (process.env.VILLAGES_VISUAL_OUTPUT)
      await page.screenshot({
        path: resolve(process.env.VILLAGES_VISUAL_OUTPUT, `villages-venue-${width}x${height}.png`),
      });
    await doors.getByRole("button", { name: "Visit venue" }).click();
    await expect.poll(() => lastEntry?.zoneId).toBe("exterior");
    assert.equal(Object.hasOwn(lastEntry, "entryArea"), false);
    assert.equal(lastEntry?.zoneId, "exterior", "Venue visits always enter through Exterior");
    const composer = page.getByRole("textbox", { name: mobile ? "Message at The Market" : "Message at The Mill" });
    const dock = page.locator(".marinara-capability-villages-chat-vn");
    const stage = page.locator(".marinara-capability-villages-chat-stage");
    const cast = page.locator(".marinara-capability-villages-chat-cast-person");
    const reading = page.getByRole("region", { name: "Current paragraph" });
    await expect(cast).toHaveCount(4);
    const castPositions = await cast.evaluateAll(
      (people, mobile) => people.map((person) => person.offsetLeft + (mobile ? person.offsetWidth / 2 : 0)),
      mobile,
    );
    if (process.env.VILLAGES_VISUAL_OUTPUT) {
      await page.screenshot({
        path: resolve(process.env.VILLAGES_VISUAL_OUTPUT, `villages-room-initial-${width}x${height}.png`),
      });
    }
    await expect(cast.locator("img")).toHaveCount(width === 800 ? 3 : 4);
    if (width === 800) await expect(cast.locator(".marinara-capability-villages-avatar")).toHaveCount(1);
    const stageBox = await stage.boundingBox();
    const dockBox = await dock.boundingBox();
    assert.ok(stageBox && dockBox && stageBox.height > 0);
    assert.ok(
      dockBox.y >= stageBox.y && dockBox.y + dockBox.height <= stageBox.y + stageBox.height + 1,
      "the reading dock overlays the full-height stage and stays inside it",
    );
    assert.ok(dockBox.height < stageBox.height, "the dock leaves part of the stage visible");
    const castBoxes = await cast.all();
    for (const person of castBoxes) {
      const box = await person.boundingBox();
      assert.ok(
        box && box.width > 0 && box.height > 0 && box.x + box.width / 2 >= 0 && box.x + box.width / 2 <= width,
        "each resident's center stays visible; wide sprite frames can extend beyond the stage",
      );
    }
    const readingOverflow = await reading.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    if (readingOverflow.scrollHeight > readingOverflow.clientHeight) {
      assert.ok(
        (await reading.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
          return element.scrollTop;
        })) > 0,
        "overflowing prose remains reachable by scrolling",
      );
    } else {
      await expect(reading).toBeVisible();
      if (
        !(await page.getByRole("button", { name: "Next paragraph" }).isVisible()) ||
        (await page.getByRole("button", { name: "Next paragraph" }).isDisabled())
      ) {
        await expect(reading).toContainText(longGreeting);
      }
    }
    await page.getByRole("button", { name: "Transcript", exact: true }).click();
    await expect(page.getByRole("log", { name: "Scene history" })).toBeVisible();
    const stageWithHistory = await stage.boundingBox();
    assert.equal(stageWithHistory.height, stageBox.height, "history overlay does not shrink the stage");
    await page.getByRole("button", { name: "Close Transcript", exact: true }).click();
    while (
      (await page.getByRole("button", { name: "Next paragraph" }).isVisible()) &&
      (await page.getByRole("button", { name: "Next paragraph" }).isEnabled())
    )
      await page.getByRole("button", { name: "Next paragraph" }).click();
    await expect(composer).toBeVisible();
    await page.getByRole("button", { name: "Venue actions" }).click();
    await expect(page.getByRole("menuitem", { name: "Housing Requests", exact: true })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Return to Scene", exact: true }).click();
    while (
      (await page.getByRole("button", { name: "Next paragraph" }).isVisible()) &&
      (await page.getByRole("button", { name: "Next paragraph" }).isEnabled())
    )
      await page.getByRole("button", { name: "Next paragraph" }).click();
    await expect(composer).toBeVisible();
    await expect(page.getByRole("button", { name: /(?:Hide composer|Compose)/u })).toHaveCount(0);
    await page.getByRole("button", { name: "Venue actions" }).click();
    await expect(page.getByRole("menuitem", { name: /Leave Scene/u })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Conclude" })).toBeVisible();
    await page.getByRole("button", { name: "Venue actions" }).click();
    await expect(page.getByRole("button", { name: /^Mode: /u })).toHaveCount(0);
    const oneLine = await composer.evaluate((field) => {
      const style = getComputedStyle(field);
      return {
        height: field.clientHeight,
        lineHeight: Number.parseFloat(style.lineHeight),
        padding: Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom),
      };
    });
    assert.ok(
      oneLine.height >= oneLine.lineHeight + oneLine.padding - 2 &&
        oneLine.height <= oneLine.lineHeight * 2 + oneLine.padding + 2,
      "empty composer fits within one or two lines",
    );
    await composer.fill("word ".repeat(100));
    const wrapped = await composer.evaluate((field) => ({
      height: field.clientHeight,
      scrollHeight: field.scrollHeight,
    }));
    assert.ok(wrapped.height >= oneLine.height, "long drafts retain or grow the composer height");
    assert.ok(wrapped.height <= oneLine.lineHeight * 2 + oneLine.padding + 2, "composer stops at two lines");
    assert.ok(wrapped.scrollHeight > wrapped.height, "long draft scrolls inside the composer");
    await composer.fill("My response.");
    await composer.press("Escape");
    await expect(composer).toBeVisible();
    const actions = page.getByRole("button", { name: "Venue actions", exact: true });
    const menu = page.getByRole("menu", { name: "Venue actions" });
    await actions.click();
    await expect(menu.getByRole("menuitem", { name: "Conclude", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Retry Turn", exact: true })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Contact", exact: true })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Plan a time" })).toHaveCount(0);
    await actions.click();
    const maraPortrait = page.getByRole("button", { name: "Mara actions" });
    // Aim for the face. On a short tablet the dialogue covers the sprite's lower half.
    const tapMara = async () => {
      const { width, height } = await maraPortrait.boundingBox();
      await maraPortrait.click({ position: { x: width / 2, y: height / 3 } });
    };
    await tapMara();
    await page.getByRole("button", { name: "Plan a time with Mara" }).click();
    const book = page.getByRole("dialog", { name: "Agenda", exact: true });
    const startPlan = book.getByRole("button", { name: "Propose a time" });
    await startPlan.click();
    const planning = page.getByRole("dialog", { name: "Propose a time with Mara" });
    await expect(planning.getByLabel("Resident")).toHaveCount(0);
    await expect(composer).toHaveText("My response.");
    await planning.getByRole("combobox", { name: "Place" }).selectOption({ index: 1 });
    await planning.getByLabel("Activity").fill("Compare maps");
    await planning.getByLabel("From", { exact: true }).fill("11:00");
    await planning.getByLabel("Until", { exact: true }).fill("10:30");
    await planning.getByRole("button", { name: "Continue in Say" }).click();
    await expect(planning.getByRole("alert")).toContainText("end time");
    await planning.getByRole("button", { name: "Back" }).click();
    await book.getByRole("button", { name: "Close Agenda" }).click();
    await expect(menu).toHaveCount(0);
    await actions.click();
    await page.keyboard.press("Escape");
    await expect(actions).toBeFocused();
    await expect(composer).toHaveText("My response.");
    assert.equal(lastTurn, null, "opening Venue actions does not send the draft");
    assert.equal(lastClose, null, "opening Venue actions does not conclude the Scene");
    while (
      (await page.getByRole("button", { name: "Next paragraph" }).isVisible()) &&
      (await page.getByRole("button", { name: "Next paragraph" }).isEnabled())
    )
      await page.getByRole("button", { name: "Next paragraph" }).click();
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("button", { name: /^(Send|Sending)$/u })).toBeHidden();
    await expect(reading).toContainText("First reply.");
    assert.equal(lastTurn.mode, "chat");
    assert.equal(lastTurn.message, "My response.");
    await expect(reading).not.toContainText("Sixth reply.");
    assert.equal(await reading.evaluate((element) => element.scrollTop), 0, "a new paragraph starts at its top");
    const replyPositions = await cast.evaluateAll(
      (people, mobile) => people.map((person) => person.offsetLeft + (mobile ? person.offsetWidth / 2 : 0)),
      mobile,
    );
    if (mobile)
      castPositions.forEach((center, index) =>
        assert.ok(Math.abs(replyPositions[index] - center) <= 1, "mobile cast centers stay fixed as art resizes"),
      );
    else assert.deepEqual(replyPositions, castPositions, "a new speaker does not rearrange the four cast slots");
    await expect(page.getByRole("button", { name: "Compose" })).toHaveCount(0);
    const noticeTrigger = page.getByRole("button", { name: "1 World change" });
    await expect(noticeTrigger).toHaveCount(0);
    for (let step = 0; step < 5; step += 1) await page.getByRole("button", { name: "Next paragraph" }).click();
    await expect(reading).toContainText("Sixth reply.");
    if ((await noticeTrigger.getAttribute("aria-expanded")) === "false") await noticeTrigger.click();
    const memoryTrigger = page.getByRole("button", { name: "View memory: The village remembered this exchange." });
    await memoryTrigger.click();
    await expect(page.getByRole("dialog", { name: "The village remembered this exchange." })).toContainText(
      "The player answered while Mara shared a quiet aside.",
    );
    await page.getByRole("button", { name: "Close memory" }).click();
    await expect(memoryTrigger).toBeFocused();
    await expect(composer).toBeVisible();
    await expect(page.getByRole("button", { name: /^Mode: /u })).toHaveCount(0);
    const asideBand = page.locator(".marinara-capability-villages-scene-asides");
    await expect(asideBand).toContainText("A small aside rides with the final reply.");
    await expect(asideBand).toContainText("A quiet word stays visible too.");
    const asideOverflow = await asideBand.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    assert.ok(asideOverflow.clientHeight > 0 && asideOverflow.scrollHeight >= asideOverflow.clientHeight);
    const asideBox = await asideBand.boundingBox();
    const finalDockBox = await dock.boundingBox();
    assert.ok(
      asideBox &&
        finalDockBox &&
        asideBox.x >= 0 &&
        asideBox.x + asideBox.width <= width &&
        asideBox.y >= 0 &&
        asideBox.y + asideBox.height <= finalDockBox.y,
      `aside and whisper bubbles stay within the ${width}x${height} viewport above the dock: ${JSON.stringify({ asideBox, finalDockBox })}`,
    );
    assert.equal(
      await asideBand.evaluate((element) => getComputedStyle(element).position),
      "absolute",
      "asides float above the cast",
    );
    assert.deepEqual(errors, [], `${width}×${height} renders without page errors`);
    if (process.env.VILLAGES_VISUAL_OUTPUT) {
      await page.screenshot({
        path: resolve(process.env.VILLAGES_VISUAL_OUTPUT, `villages-room-${width}x${height}.png`),
      });
    }
    if (width === 390 || width === 1440) {
      await tapMara();
      await page.getByRole("button", { name: "Plan a time with Mara" }).click();
      await startPlan.click();
      await planning.getByRole("combobox", { name: "Place" }).selectOption({ index: 1 });
      await planning.getByLabel("Activity").fill("Walk by the mill");
      await planning.getByLabel("From", { exact: true }).fill("14:00");
      await planning.getByLabel("Until", { exact: true }).fill("14:30");
      await planning.getByRole("button", { name: "Continue in Say" }).click();
      await expect(planning).toHaveCount(0);
      await composer.fill('"Could we walk by the mill?"');
      await page.getByRole("button", { name: "Send" }).click();
      await expect.poll(() => lastTurn?.plan?.actorId).toBe("mara");
      assert.equal(lastTurn.message, '"Could we walk by the mill?"');
      assert.equal(lastTurn.plan.activity, "Walk by the mill");
      assert.equal(lastTurn.plan.time.startMinute, 840);
      await expect(reading).toContainText("First reply.");
      while (
        (await page.getByRole("button", { name: "Next paragraph" }).isVisible()) &&
        (await page.getByRole("button", { name: "Next paragraph" }).isEnabled())
      )
        await page.getByRole("button", { name: "Next paragraph" }).click();
    }
    const finalLine = width === 390 ? "" : "Goodbye.";
    await composer.fill(finalLine);
    await actions.click();
    assert.equal(lastClose, null, "opening Venue actions does not submit the final draft");
    await menu.getByRole("menuitem", { name: "Conclude", exact: true }).click();
    await expect(page.getByRole("button", { name: "Return to map" }).first()).toBeVisible();
    assert.equal(lastClose.message, undefined, "Conclude closes without sending the unfinished draft");
    if (width === 1440) {
      await page.getByRole("button", { name: "Return to map" }).first().click();
      await home.locator('[data-pin-id="home"]').click();
      await expect(page.getByRole("heading", { name: "Mara's home", exact: true })).toBeVisible();
      await page
        .getByRole("navigation", { name: "Venue sections" })
        .getByRole("button", { name: "About", exact: true })
        .click();
      await expect(page.getByRole("textbox", { name: "Venue name", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Plan a renovation" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Move here" })).toHaveCount(0);
      await expect(page.getByText("About this area", { exact: true })).toHaveCount(0);
    }
    await page.close();
  }
  console.log("Villages desktop parity: five viewports, four-person stage, compact reading, and map controls passed");
});
