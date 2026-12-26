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
const photo = (width, height, color) =>
  `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${color}"/><path d="M0 0L${width} ${height}M${width} 0L0 ${height}" stroke="white" stroke-width="30"/><rect x="${width * 0.2}" y="${height * 0.2}" width="${width * 0.6}" height="${height * 0.6}" fill="#785f99"/></svg>`).toString("base64")}`;
const residentNames = ["Mara", "Eli", "Lina", "Taro", "Noor"];
const portraitRows = [
  { id: "mara", avatarUrl: photo(1800, 3600, "#c888aa") },
  {
    id: "eli",
    avatarUrl: photo(1800, 3600, "#81b9d0"),
    avatarCrop: { srcX: 0.25, srcY: 0.2, srcWidth: 0.5, srcHeight: 0.25 },
  },
  { id: "lina", avatarUrl: photo(2400, 1600, "#d2bd79"), avatarCrop: { zoom: 2, offsetX: 15, offsetY: -10 } },
  {
    id: "taro",
    avatarUrl: photo(1800, 3600, "#96c395"),
    avatarCrop: { zoom: 1.5, offsetX: -10, offsetY: 5, fullImage: true },
  },
];
const residents = residentNames.map((name, index) => ({
  characterId: name.toLowerCase(),
  name,
  sprite: {
    assetId: name.toLowerCase(),
    expressions: [],
    images: [
      {
        view: "front",
        label: "neutral",
        url: spriteImage(["#e8ba91", "#a7cdf2", "#d9a8cd", "#bbd59a", "#c8baef"][index]),
      },
    ],
    framing: { mode: "full", cropPercent: 0 },
  },
  summary: "A resident of the village.",
  tags: [],
  missing: false,
  place: null,
}));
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
      image: id === "unplaced" ? null : { ref: id, url: image(id === "mill" ? "#a77a54" : "#6e91aa"), id },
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

// Start with a crowded centre, plus unpositioned and edge destinations.
const P = "marinara-capability-villages";
await withBrowser(browser, async () => {
  for (const { width, height, shell } of [
    { width: 320, height: 568, shell: 120 },
    { width: 390, height: 844, shell: 144 },
    { width: 360, height: 640, shell: 80 },
    { width: 390, height: 580, shell: 144 },
    { width: 1440, height: 900, shell: 160 },
    { width: 1024, height: 768, shell: 120 },
    { width: 720, height: 900, shell: 120 },
  ]) {
    if (process.env.VILLAGES_TEST_WIDTH && width !== Number(process.env.VILLAGES_TEST_WIDTH)) continue;
    const mobile = width <= 704;
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: mobile });
    await mockEngineLookups(page);
    await page.addInitScript(() => {
      const viewport = new EventTarget();
      Object.assign(viewport, {
        width: window.innerWidth,
        height: window.innerHeight,
        offsetTop: 0,
        offsetLeft: 0,
        scale: 1,
      });
      window.explorationViewport = viewport;
      Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
    });
    const errors = [];
    const sceneRequests = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let fixture = structuredClone(snapshot);
    const market = place("market", 0.5, 0.5);
    const roomImage = { ...market.presentation.image, url: image("#a77a54") };
    fixture.settings.venues = [
      {
        ...market,
        name: "Village Market",
        ...(height === 580 && {
          zones: [
            market.zones[0],
            ...Array.from({ length: 5 }, (_, index) => ({
              ...market.zones[0],
              id: `room-${index + 1}`,
              name: `Room ${index + 1}`,
              kind: "public",
              image: index === 4 ? null : roomImage,
              pictureUpdating: index === 0,
            })),
          ],
        }),
      },
      { ...place("crowded", 0.51, 0.51), name: "A nearby venue with a very long readable name" },
      {
        ...place("unplaced", null, null),
        name: "Unplaced Venue",
        presentation: { mapId: "map-house", image: null, x: null, y: null },
      },
      { ...place("worksite", 0.8, 0.2), name: "New Mill" },
      { ...place("edge", 0.5, 0.01), name: "Edge Venue" },
      { ...place("left-edge", 0.01, 0.5), name: "Left Edge Venue" },
      { ...place("right-edge", 0.99, 0.5), name: "Right Edge Venue" },
      { ...place("bottom-edge", 0.5, 0.99), name: "Bottom Edge Venue" },
    ];
    fixture.villagers = residents.map((resident, index) => ({
      ...resident,
      place: index === 3 ? null : { id: "market", name: "Village Market" },
    }));
    let servedImage = mapImage;
    let session = null;
    await page.route("**/api/characters/summaries", (route) =>
      fulfill(route, {
        contentType: "application/json",
        body: JSON.stringify(portraitRows),
      }),
    );
    await page.route("**/api/villages**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      let value = fixture;
      if (path.endsWith("/places"))
        return fulfill(route, {
          json: placesPage(fixture, new URL(route.request().url()).searchParams.get("query") ?? ""),
        });
      if (path.endsWith("/rooms/active")) value = { session: null };
      else if (path.endsWith("/rooms/archive")) value = { visits: [], total: 0 };
      else if (path.endsWith("/town-map")) value = { image: servedImage };
      else if (path.endsWith("/catalog")) value = { characters: [] };
      else if (path.endsWith("/personas")) value = { personas: [] };
      else if (path.endsWith("/lorebooks")) value = { books: [] };
      else if (path.endsWith("/rooms") && route.request().method() === "POST") {
        sceneRequests.push(route.request().postDataJSON());
        session = {
          version: 2,
          id: "visit-1",
          placeId: "market",
          placeName: "Village Market",
          startedAt: now,
          lastActivityAt: now,
          endedAt: "",
          status: "active",
          activeIds: [],
          participants: [],
          lines: [],
        };
        value = { session };
      } else if (path.endsWith("/rooms/activity")) value = { session };
      else if (path.endsWith("/rooms/end")) {
        session = { ...session, status: "closed", endedAt: now };
        value = { session, recordEvents: [] };
      } else if (/rooms\/(greet|turn)|town-map\/generate/.test(path))
        throw Error("Unexpected generation request: " + path);
      await fulfill(route, {
        contentType: "application/json",
        body: JSON.stringify(authorSceneResponse(value, fixture.worldScope)),
      });
    });
    await page.route("http://villages.test/", (route) =>
      fulfill(route, {
        contentType: "text/html",
        body:
          "<style>:root{--background:#171b25;--foreground:#f4f0e8;--popover:#252b38;--border:#78859a;--primary:#a7c7ff;--muted-foreground:#c4cbd7;--secondary:#384253}html,body{margin:0;width:100%;height:100%;background:#111b35;color:#eef2ff;font-family:Arial,sans-serif}body{display:flex;flex-direction:column}.shell{flex:0 0 " +
          shell +
          'px;display:grid;place-items:center;border-bottom:1px solid #405984;background:#171b25}.village-slot{flex:1;min-height:0;position:relative}marinara-capability-villages{display:block;height:100%;width:100%}</style><div class="shell">Engine navigation</div><main class="village-slot"><marinara-capability-villages></marinara-capability-villages></main>',
      }),
    );
    await page.goto("http://villages.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    const home = page.locator("." + P + "-home-full");
    const venue = home.locator(".marinara-capability-villages-venue-profile");
    const nav = page.getByRole("navigation", { name: "Village exploration" });
    const navigator = page.getByRole("region", { name: "Locations directory" });
    const canvas = home.getByRole("group", { name: "Map navigation" });
    const stage = home.locator("." + P + "-stage");
    const art = canvas.locator("img").first();
    const geometry = () =>
      art.evaluate((node) => {
        const r = node.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      });
    const cameraGeometry = async () => {
      const image = await geometry(),
        frame = await canvas.boundingBox();
      return { left: image.left - frame.x, top: image.top - frame.y, width: image.width, height: image.height };
    };
    const showPlaces = async () => {
      if (!(await navigator.isVisible()))
        await page
          .getByRole("navigation", { name: "Village exploration" })
          .getByRole("button", { name: "Locations", exact: true })
          .click();
      await expect(navigator).toBeVisible();
      await expect(page.locator("[data-desk]")).toHaveAttribute("data-phase", "open");
    };
    const placesSearch = navigator.getByRole("searchbox");
    const openLocation = async (name) => {
      const row = navigator.getByRole("button", { name: new RegExp("^" + name) });
      if (!mobile) {
        await placesSearch.fill(name);
      } else {
        const firstTile = navigator.locator("[data-exploration-row]:visible").first();
        const previous = navigator.getByRole("button", { name: "Previous", exact: true });
        const next = navigator.getByRole("button", { name: "Next", exact: true });
        await expect(firstTile).toBeVisible();
        if (!(await row.isVisible())) {
          while ((await previous.isVisible()) && (await previous.isEnabled())) {
            await previous.click();
            await expect(firstTile).toBeVisible();
          }
          while (!(await row.isVisible()) && (await next.isVisible()) && (await next.isEnabled())) {
            await next.click();
            await expect(firstTile).toBeVisible();
          }
        }
      }
      await row.click();
    };
    const closePlaces = async () => {
      if (await navigator.isVisible()) {
        if (page.viewportSize().width <= 704) await nav.getByRole("button", { name: "Map", exact: true }).click();
        else await navigator.getByRole("button", { name: "Map", exact: true }).click();
      }
      await expect(navigator).toHaveCount(0);
      await expect(page.locator(`[data-desk]`)).toHaveAttribute("data-desk", "none");
    };
    const select = async (name) => {
      await showPlaces();
      await openLocation(name);
      await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
      await page.getByRole("button", { name: "← Locations", exact: true }).click();
      await closePlaces();
      await settleLayout();
    };
    const screenshot = async (name) => {
      if (process.env.VILLAGES_VISUAL_OUTPUT)
        await page.screenshot({
          path: resolve(process.env.VILLAGES_VISUAL_OUTPUT, "navigator-" + name + "-" + width + "x" + height + ".png"),
          animations: "disabled",
        });
    };
    const settleLayout = () =>
      page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(home).toHaveAttribute("data-mobile", String(mobile));
    await expect(art).toHaveAttribute("src", mapImage);
    const slider = home.getByRole("slider", { name: "Map zoom", exact: true });
    if (mobile) {
      await expect(slider).toHaveCount(0);
    } else {
      await expect(slider).toBeVisible();
      await expect(slider).toHaveAttribute("aria-orientation", "vertical");
    }
    await expect(home.locator("." + P + "-pin-photo-card")).toHaveCount(0);
    await expect(home.locator('[data-kind="person"]')).toHaveCount(0);
    const cover = async () => {
      const image = await geometry(),
        frame = await canvas.boundingBox();
      assert.ok(
        image.width + 1 >= frame.width && image.height + 1 >= frame.height,
        "map fills its available play area",
      );
      assert.ok(Math.abs(image.width / image.height - 1.5) < 0.001, "saved artwork retains its actual aspect ratio");
    };
    await cover();
    for (const control of await nav.getByRole("button").all()) {
      const b = await control.boundingBox();
      assert.ok(
        b.height >= (mobile ? 48 : 40) && b.x >= 0 && b.x + b.width <= width + 1 && b.y + b.height <= height + 1,
      );
    }
    await expect(navigator).toHaveCount(0);
    await showPlaces();
    await expect(home.locator(`.${P}-home-map-paper`)).toBeHidden();
    assert((await navigator.boundingBox()).width <= width, "Locations fill the available workspace");
    if (mobile) await expect(placesSearch).toHaveCount(0);
    await openLocation("Unplaced Venue");
    await expect(page.getByRole("button", { name: "Visit venue", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Unplaced Venue", exact: true })).toBeVisible();
    const storybook = page.locator("." + P + "-venue-storybook-photo");
    await expect(storybook).toHaveAttribute("src", /\/venue-fallback(?:-day)?\.webp$/);
    await expect.poll(() => storybook.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
    await screenshot("venue-fallback");
    assert.equal(sceneRequests.length, 0, "selecting and reading a Venue never starts a Scene");
    if (mobile) {
      await page.getByRole("button", { name: /Return to village|← Village/, exact: true }).click();
      await showPlaces();
    } else {
      await page.getByRole("button", { name: "← Locations", exact: true }).click();
      await expect(placesSearch).toHaveValue("Unplaced Venue");
    }
    await page.setViewportSize({ width: mobile ? 1100 : 390, height: 844 });
    await expect(home).toHaveAttribute("data-mobile", String(!mobile));
    await showPlaces();
    assert((await navigator.boundingBox()).width <= (mobile ? 1100 : 390));
    if (mobile) await expect(placesSearch).toHaveValue("");
    else await expect(placesSearch).toHaveCount(0);
    await page.setViewportSize({ width, height });
    if (!mobile) {
      await expect(placesSearch).toHaveValue("Unplaced Venue");
      await placesSearch.fill("missing location");
      await expect(navigator.getByRole("status")).toHaveText("No matching locations.");
      await placesSearch.fill("");
    }
    await select("Village Market");
    const marker = home.locator('[data-pin-id="market"]');
    await expect(
      marker,
      JSON.stringify({
        width,
        height,
        marker: await marker.boundingBox(),
        canvas: await canvas.boundingBox(),
        directoryVisible: await navigator.isVisible(),
      }),
    ).toBeInViewport({ ratio: 1 });
    const markerBox = await marker.boundingBox();
    assert.ok(markerBox.width >= 44 && markerBox.height >= 44, "location targets remain touch sized");
    await cover();
    assert.equal(sceneRequests.length, 0);
    const dot = await marker.locator("." + P + "-map-point").boundingBox();
    const label = await marker.locator("." + P + "-map-label").boundingBox();
    assert.ok(
      label.y > dot.y + dot.height && Math.abs(label.x + label.width / 2 - dot.x - dot.width / 2) < 1,
      "venue name is centered below its dot",
    );
    const markerPoint = marker.locator("." + P + "-map-point");
    const chooseCrowdedPin = async (name) => {
      const chooser = page.getByRole("dialog", { name: "Choose a location" });
      const profile = page.getByRole("heading", { name, exact: true });
      await expect(chooser.or(profile)).toBeVisible();
      if (await chooser.isVisible()) await chooser.getByRole("button", { name, exact: true }).click();
    };
    if (mobile) {
      await page.touchscreen.tap(dot.x + dot.width / 2, dot.y + dot.height / 2);
      await chooseCrowdedPin("Village Market");
    } else {
      await markerPoint.click({ button: "middle" });
      await expect(venue.getByRole("heading", { name: "Village Market", exact: true })).toHaveCount(0);
      await markerPoint.click();
      await chooseCrowdedPin("Village Market");
    }
    await expect(page.getByRole("heading", { name: "Village Market", exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await screenshot("venue");
    assert.equal(sceneRequests.length, 0, "opening a Venue directly never starts a Scene");
    await venue.getByRole("button", { name: "Back to map", exact: true }).click();
    await expect(page.locator("[data-desk]")).toHaveAttribute("data-desk", "none");
    await settleLayout();
    const beforeMarker = await cameraGeometry();
    const beforeStage = await stage.boundingBox();
    const statusBar = home.locator("." + P + "-home-bar");
    await expect(statusBar).toBeVisible();
    await marker.press("Enter");
    await chooseCrowdedPin("Village Market");
    await expect(venue.getByRole("heading", { name: "Village Market", exact: true })).toBeFocused();
    await expect(statusBar).toBeHidden();
    assert.deepEqual(await stage.boundingBox(), beforeStage, "Opening a Venue leaves the map stage in place");
    assert.deepEqual(await cameraGeometry(), beforeMarker, "Opening a Venue leaves the map camera unchanged");
    await expect(venue.locator("img")).toHaveAttribute("src", fixture.settings.venues[0].presentation.image.url);
    await expect(venue.getByRole("button", { name: "View venue", exact: true })).toHaveCount(0);
    await expect(venue.getByRole("group", { name: "Venues", exact: true })).toHaveCount(0);
    const tabs = venue.getByRole("navigation", { name: "Venue sections" });
    const backdrop = venue.locator("." + P + "-venue-photo img");
    const client = mobile ? await page.context().newCDPSession(page) : null;
    const touch = (type, points) =>
      client.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: points.map(([x, y], id) => ({ x, y, id })),
      });
    await expect(tabs.getByRole("button", { name: "About", exact: true })).toHaveAttribute("aria-pressed", "true");
    const heading = venue.getByRole("heading", { name: "Village Market", exact: true });
    const headerPosition = async () =>
      (await Promise.all([heading.boundingBox(), tabs.boundingBox()])).map(({ x, y }) => [x, y]);
    await page.evaluate(() => document.fonts.ready);
    const aboutPosition = await headerPosition();
    await expect(venue.getByText("Venue managers", { exact: true })).toHaveCount(0);
    const photo = venue.locator("." + P + "-venue-photo");
    if (mobile) {
      assert.deepEqual(await photo.boundingBox(), await venue.boundingBox(), "Artwork fills the mobile Venue");
      await expect(photo).toHaveCSS("mask-image", "none");
      assert((await venue.evaluate((node) => getComputedStyle(node, "::before").backgroundImage)).includes("109deg"));
      await expect(home.locator("." + P + "-explore-nav")).toBeHidden();
    }
    for (const section of ["Zones", "Assignments", "About"]) {
      await tabs.getByRole("button", { name: section, exact: true }).click();
      if (mobile) {
        assert.deepEqual(await headerPosition(), aboutPosition);
        await expect(backdrop).toBeVisible();
        await expect(backdrop).toHaveAttribute("src", market.presentation.image.url);
      }
      if (section === "Zones") {
        const thumb = venue.locator("." + P + "-venue-zone-thumb").first();
        await expect(thumb.locator("img")).toBeVisible();
      }
    }
    if (mobile && height === 580) {
      await tabs.getByRole("button", { name: "Zones", exact: true }).click();
      const list = venue.getByRole("region", { name: "Zones", exact: true });
      const editor = venue.getByRole("region", { name: "Edit room details", exact: true });
      const backToZones = venue.locator("." + P + "-venue-navigation button").first();
      const arrival = home.locator("[data-arrival]");
      const scroller = arrival.locator("." + P + "-workspace-content");
      const connections = venue.getByRole("button", { name: "Zone connections", exact: true });
      const link = await connections.boundingBox();
      const back = await backToZones.boundingBox();
      assert(link.x > back.x + back.width && link.y === back.y, "Zone connections sits opposite Back");
      const pages = venue.getByRole("navigation", { name: "Zone pages" });
      const next = pages.getByRole("button", { name: "Next page" });
      const previous = pages.getByRole("button", { name: "Previous page" });
      await expect(previous).toBeDisabled();
      const cards = list.getByRole("button").filter({ has: page.locator("." + P + "-venue-zone-caption") });
      const checkPage = async (count, label) => {
        await expect(cards).toHaveCount(count);
        await expect(pages).toHaveText(label);
        await expect(next).toBeInViewport({ ratio: 1 });
        await expect.poll(() => scroller.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);
      };
      await checkPage(2, "1 / 3");
      const [first, second] = await Promise.all([cards.first().boundingBox(), cards.nth(1).boundingBox()]);
      assert(first.x === second.x && first.y < second.y && first.width > width * 0.8);
      await page.setViewportSize({ width, height: shell + 568 });
      await checkPage(3, "1 / 2");
      await page.setViewportSize({ width, height: shell + 663 });
      await checkPage(4, "1 / 2");
      const nextBox = await next.boundingBox();
      await next.click();
      await checkPage(2, "2 / 2");
      assert.deepEqual(await next.boundingBox(), nextBox, "Page arrows stay put on a short final page");
      await expect(next).toBeDisabled();
      await previous.click();
      await page.setViewportSize({ width, height });
      await checkPage(2, "1 / 3");
      const roomWithArtwork = list.getByRole("button", { name: /^Room 1\b/ });
      await expect(roomWithArtwork.locator("img")).toHaveAttribute("src", roomImage.url);
      await expect(venue.locator("." + P + "-venue-zone-editor")).toHaveCSS("translate", "100%");
      await roomWithArtwork.click();
      await expect(backToZones).toBeFocused();
      await expect(venue.getByRole("heading", { name: "Room 1", exact: true, level: 1 })).toBeVisible();
      await expect(venue.getByRole("textbox", { name: "Zone name" })).toHaveValue("Room 1");
      await expect(editor.getByText("Zone name", { exact: true })).toHaveCount(0);
      await expect(editor.getByRole("heading", { name: "Room 1", exact: true })).toHaveCount(0);
      await expect(editor.getByRole("status").filter({ hasText: "Updating artwork…" })).toBeVisible();
      await editor.getByRole("switch", { name: "Automatic artwork updates" }).scrollIntoViewIfNeeded();
      await expect(editor.getByRole("switch", { name: "Automatic artwork updates" })).toBeInViewport({ ratio: 1 });
      assert(
        await scroller.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
        "Zone editing stays inside the phone",
      );
      const roomBackdrop = venue.locator("." + P + "-venue-zone-photo");
      await expect(roomBackdrop).toHaveAttribute("src", roomImage.url);
      await expect(editor.locator("img")).toHaveCount(0);
      const viewFullImage = editor.getByRole("button", { name: "View fullsize" });
      await viewFullImage.tap();
      const viewer = page.getByRole("dialog", { name: "Room 1", exact: true });
      await expect(viewer.getByRole("img")).toHaveAttribute("src", roomImage.url);
      await expect(viewer.getByRole("img")).toHaveCSS("object-fit", "contain");
      const viewerBox = await viewer.boundingBox();
      const closeImage = viewer.getByRole("button", { name: "Close Room 1" });
      const closeBox = await closeImage.boundingBox();
      assert.ok(viewerBox.width <= width - 32 && viewerBox.height <= height * 0.75);
      assert.ok(closeBox.width >= 44 && closeBox.height >= 44);
      assert.ok(closeBox.x + closeBox.width >= viewerBox.x + viewerBox.width - 16);
      await closeImage.tap();
      await expect(viewer).toHaveCount(0);
      await expect(viewFullImage).toBeFocused();
      await viewFullImage.tap();
      await page.keyboard.press("Escape");
      await expect(viewer).toHaveCount(0);
      await expect(viewFullImage).toBeFocused();
      await backToZones.click();
      await expect(roomWithArtwork).toBeFocused();
      await expect(backdrop).toHaveAttribute("src", market.presentation.image.url);
      const lastZone = list.getByRole("button", { name: /^Room 5/ });
      await next.click();
      await checkPage(2, "2 / 3");
      await next.click();
      await checkPage(2, "3 / 3");
      await expect(lastZone).toBeInViewport({ ratio: 1 });
      const beforeLastZone = await scroller.evaluate((node) => node.scrollTop);
      assert.equal(beforeLastZone, 0);
      await expect(lastZone.locator("." + P + "-venue-zone-thumb svg")).toBeVisible();
      await lastZone.click();
      await expect(backToZones).toBeFocused();
      await expect(list).toHaveCount(0);
      await expect(venue.locator("." + P + "-venue-zone-list")).toHaveCSS("translate", "-100%");
      await expect(venue.getByRole("textbox", { name: "Zone name" })).toHaveValue("Room 5");
      await expect(storybook).toHaveAttribute("src", /\/venue-fallback(?:-day)?\.webp$/);
      await expect(viewFullImage).toBeDisabled();
      await backToZones.press("Escape");
      await expect(lastZone).toBeFocused();
      await expect(lastZone).toHaveAttribute("aria-current", "true");
      await checkPage(2, "3 / 3");
      await connections.click();
      await venue.getByRole("button", { name: "← Zones", exact: true }).click();
      await expect(connections).toBeFocused();
      await checkPage(2, "3 / 3");
      await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBe(beforeLastZone);
    }
    await screenshot("arrival");
    await page.keyboard.press("Escape");
    await expect(marker).toBeFocused();
    await expect(statusBar).toBeVisible();
    await expect.poll(cameraGeometry).toEqual(beforeMarker);
    for (const [id, name] of [
      ["edge", "Edge Venue"],
      ["left-edge", "Left Edge Venue"],
      ["right-edge", "Right Edge Venue"],
      ["bottom-edge", "Bottom Edge Venue"],
      ["crowded", "A nearby venue with a very long readable name"],
    ]) {
      await select(name);
      await closePlaces();
      await settleLayout();
      const beforeTap = await cameraGeometry();
      const point = await home
        .locator('[data-pin-id="' + id + '"]')
        .locator("." + P + "-map-point")
        .boundingBox();
      assert(point);
      await page.mouse.click(point.x + point.width / 2, point.y + point.height / 2);
      await chooseCrowdedPin(name);
      await expect(venue.getByRole("heading", { name, exact: true })).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await venue.getByRole("button", { name: "Back to map" }).click();
      await expect.poll(cameraGeometry).toEqual(beforeTap);
    }
    assert.equal(sceneRequests.length, 0, "map and keyboard selections remain free of Scene requests");
    await showPlaces();
    await openLocation("New Mill");
    const worksite = page.getByRole("region", { name: "Venue", exact: true });
    await expect(worksite.getByRole("button", { name: "View Project", exact: true })).toHaveCount(0);
    await expect(worksite.getByRole("button", { name: "Visit venue", exact: true })).toBeVisible();
    await worksite.getByRole("button", { name: "← Locations", exact: true }).click();
    if (!mobile) await placesSearch.fill("");
    await closePlaces();
    if (!mobile) await canvas.press("Home");
    await settleLayout();
    const initial = await geometry();
    const zoomBefore = Number(await stage.getAttribute("data-navigation-zoom"));
    if (mobile) {
      const frame = await canvas.boundingBox();
      const px = frame.x + frame.width * 0.5,
        py = frame.y + frame.height * 0.4;
      await touch("touchStart", [
        [px - 20, py],
        [px + 20, py],
      ]);
      await touch("touchMove", [
        [px - 30, py],
        [px + 30, py],
      ]);
      await touch("touchEnd", []);
    } else {
      await slider.fill(String(Math.min(100, Number(await slider.inputValue()) + 20)));
    }
    await expect
      .poll(async () => (await geometry()).width, { message: `pinch or zoom at ${width}x${height}` })
      .toBeGreaterThan(initial.width);
    await expect.poll(async () => Number(await stage.getAttribute("data-navigation-zoom"))).toBeGreaterThan(zoomBefore);
    await select("Village Market");
    // A new selection after zooming must become the next drag's starting view.
    const before = await geometry(),
      box = await canvas.boundingBox();
    const x = box.x + box.width * 0.25,
      y = box.y + box.height * 0.72;
    if (mobile) {
      await touch("touchStart", [[x, y]]);
      await touch("touchMove", [[x + 22, y + 12]]);
      await touch("touchEnd", []);
    } else {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 22, y + 12, { steps: 4 });
      await page.mouse.up();
    }
    const moved = await geometry();
    const expectedLeft = Math.min(box.x, Math.max(box.x + box.width - before.width, before.left + 22));
    const expectedTop = Math.min(box.y, Math.max(box.y + box.height - before.height, before.top + 12));
    assert.ok(
      Math.abs(moved.left - expectedLeft) < 2 &&
        Math.abs(moved.top - expectedTop) < 2 &&
        Math.abs(moved.width - before.width) < 1,
      `drag starts at the selected camera rather than an old gesture: ${JSON.stringify({ width, before, moved, box })}`,
    );
    await closePlaces();
    await settleLayout();
    const retained = await geometry();
    await nav.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: /Return to village|← Village/, exact: true }).click();
    await expect.poll(geometry).toEqual(retained);
    if (mobile) {
      await showPlaces();
      await expect(placesSearch).toHaveCount(0);
      if (height >= 640) {
        await navigator.getByRole("button", { name: "Other places", exact: true }).click();
        await navigator.getByRole("button", { name: "Explore somewhere new", exact: true }).click();
        const intent = navigator.getByRole("textbox", { name: "New location", exact: true });
        await intent.focus();
        await page.evaluate((height) => {
          window.explorationViewport.height = height - 260;
          window.explorationViewport.dispatchEvent(new Event("resize"));
        }, height);
        await settleLayout();
        const input = await intent.boundingBox();
        assert.ok(
          input && input.y >= 0 && input.y + input.height <= height - 260 + 1,
          `the keyboard clears the Explore field: ${JSON.stringify({ input, height })}`,
        );
        await page.evaluate((height) => {
          window.explorationViewport.height = height;
          window.explorationViewport.dispatchEvent(new Event("resize"));
        }, height);
        await navigator.getByRole("button", { name: "Back to Other places", exact: true }).click();
        await navigator.getByRole("button", { name: "Venues", exact: true }).click();
      }
      await closePlaces();
    }
    await nav.getByRole("button", { name: "People", exact: true }).click();
    const people = page.getByRole("main", { name: "Villagers directory", exact: true });
    await expect(people.getByRole("button", { name: "Open Mara profile" })).toBeVisible();
    const eli = people.getByRole("button", { name: "Open Eli profile" }).locator("." + P + "-avatar img");
    await expect(eli).toHaveCSS("position", "absolute");
    assert.equal(await eli.evaluate((img) => img.style.height), "400%");
    await expect(people.getByRole("button", { name: "Open Taro profile" }).locator("img")).toHaveCSS(
      "object-fit",
      "contain",
    );
    await expect(people.getByRole("button", { name: "Open Noor profile" }).locator("img")).toHaveCount(0);
    await expect(page.locator("[data-desk=people]")).toHaveAttribute("data-phase", "open");
    if (mobile) {
      const tile = people.getByRole("button", { name: "Open Mara profile" });
      assert.ok((await tile.boundingBox()).height <= 151, "The mobile roster keeps compact person cards");
      assert.ok(
        (await tile.locator("." + P + "-avatar").boundingBox()).width <= 74,
        "The portrait fits the compact card",
      );
      await expect(eli).toHaveAttribute("loading", "eager");
      await expect(nav.getByRole("button")).toHaveText(["Map", "Locations", "People", "More"]);
      await expect(nav.getByRole("button", { name: "People", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("navigation", { name: "Village navigation", exact: true })).toHaveCount(0);
      const peopleArt = await page
        .locator("[data-desk=people]")
        .evaluate((desk) => getComputedStyle(desk).backgroundImage);
      const monitor = await page.locator("[data-desk=people]").evaluateHandle((desk) => {
        const changes = [];
        const observer = new MutationObserver((records) => {
          for (const record of records) changes.push([record.attributeName, record.oldValue]);
        });
        observer.observe(desk, {
          attributes: true,
          attributeOldValue: true,
          attributeFilter: ["data-desk", "data-phase"],
        });
        return { changes, observer };
      });
      await nav.getByRole("button", { name: "Locations", exact: true }).click();
      await expect(navigator).toBeVisible();
      await expect(page.locator("[data-desk=places]")).toHaveCSS("background-image", peopleArt);
      await nav.getByRole("button", { name: "People", exact: true }).click();
      await expect(people).toBeVisible();
      assert.deepEqual(
        await monitor.evaluate(({ changes, observer }) => {
          observer.disconnect();
          return changes;
        }),
        [
          ["data-desk", "people"],
          ["data-desk", "places"],
        ],
        "Tabs switch directly without an intermediate map or fade",
      );
      await monitor.dispose();
      await nav.getByRole("button", { name: "Map", exact: true }).click();
      await expect(canvas).toBeVisible();
    } else {
      await page
        .getByRole("navigation", { name: "Village navigation", exact: true })
        .getByRole("button", { name: "People", exact: true })
        .focus();
      await page.keyboard.press("Escape");
    }
    await showPlaces();
    await select("Village Market");
    await closePlaces();
    await settleLayout();
    await marker.press("Enter");
    await chooseCrowdedPin("Village Market");
    await screenshot("visit");
    assert.equal(sceneRequests.length, 0, "search, selection, pan, zoom and People remain free of Scene requests");
    await venue.getByRole("button", { name: "Visit venue", exact: true }).click();
    await expect.poll(() => sceneRequests.length).toBe(1);
    assert.equal(sceneRequests[0].venueId, "market");
    await expect(page.getByRole("textbox", { name: "Message at Village Market" })).toBeVisible();
    await page.getByRole("button", { name: "Venue actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Conclude", exact: true }).click();
    await page.getByRole("button", { name: "Return to map", exact: true }).click();
    await expect(home).toBeVisible();
    await expect(venue).toHaveCount(0);
    await expect(marker).toBeVisible();
    assert.deepEqual(errors, []);
    if (client) await client.detach();
    await page.close();
  }
  console.log(
    "Location Navigator: seven viewports, saved geometry, search, responsive rail/drawer, camera gestures, worksite actions and explicit Scene entry passed",
  );
});
