import { placesPage } from "./fixtures/villages-places.fixture.mjs";
import { clickCharacterTool } from "./fixtures/browser-diagnostics.mjs";
import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";
const { authorSceneResponse } = await scenePlaybackFixtures();
import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot as fixture, mapImage } from "./fixtures/villages-scene-browser.fixture.mjs";

const browser = await chromium.launch({ headless: true });
const prefix = "marinara-capability-villages";
await withBrowser(browser, async () => {
  for (const width of [1366, 850, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await mockEngineLookups(page);
    const errors = [],
      writes = [];
    page.on("pageerror", (error) => {
      errors.push(error.message);
      console.error(error.message);
    });
    const snapshot = structuredClone(fixture);
    const night = width === 850;
    Object.assign(snapshot.village, {
      instant: night ? "2026-11-05T20:00:00Z" : "2026-11-05T12:00:00Z",
      timeZone: "UTC",
      hour: night ? 20 : 12,
      minute: 0,
      minuteOfDay: night ? 1200 : 720,
      localTime: night ? "20:00" : "12:00",
    });
    snapshot.isFounded = true;
    const place = snapshot.settings.venues[0];
    let session = null;
    let holdZoneSave = false,
      heldZoneSave,
      heldImage,
      failImage = true,
      holdVenueSave = false,
      heldVenueSave;
    place.name = "Warehouse home";
    place.venueType = "Converted office residence";
    place.residentIds = ["mara"];
    place.workerIds = ["eli"];
    place.occupancy = { playerHome: false, residentCharacterId: null, homeKind: null };
    place.residentIds = ["mara"];
    place.form = "A converted warehouse";
    place.description = "A home beside the village mill.";
    const access = (allowed, mode = "permission-required") => ({
      decision: {
        allowed,
        available: true,
        mode,
        reason: allowed ? "member" : "permission-required",
        explanation: allowed ? "Resident access" : "Permission needed",
        canManage: false,
        canInvite: false,
      },
    });
    place.zones = [
      {
        id: "exterior",
        name: "Entrance",
        kind: "exterior",
        connectedTo: ["bay"],
        seen: true,
        description: place.description,
        image: null,
        nightPending: true,
        pictureRetryAvailable: true,
      },
      {
        id: "bay",
        name: "Main Bay",
        kind: "public",
        connectedTo: ["exterior", "alcove", "workshop"],
        seen: true,
        pictureGenerateAvailable: true,
        description: "An open living area.",
        image: null,
        accessView: access(false),
      },
      {
        id: "alcove",
        name: "Sleeping Alcove",
        kind: "personal",
        connectedTo: ["bay"],
        seen: false,
        pictureGenerateAvailable: false,
        description: "A private sleeping alcove with a blue blanket.",
        image: { id: "alcove-art", ref: "global-gallery:alcove-art", url: mapImage },
        accessView: access(false),
      },
      {
        id: "workshop",
        name: "Workshop",
        kind: "public",
        connectedTo: ["bay"],
        seen: true,
        description: "A bright bench.",
        image: { id: "bench", url: mapImage },
        dayNight: true,
        daylightReady: true,
        nightPending: true,
        accessView: access(true, "public"),
      },
    ];
    const otherId = snapshot.settings.venues[1].id;
    await page.route("**/api/characters/summaries", (route) => fulfill(route, { json: [] }));
    await page.route("**/api/villages**", async (route) => {
      const request = route.request(),
        path = new URL(request.url()).pathname;
      if (request.method() !== "GET" && !path.endsWith("/background/presence") && !path.endsWith("/reconcile"))
        writes.push({ path, body: request.postDataJSON() });
      if (path.endsWith("/background/presence"))
        return fulfill(route, { json: { status: "ready", snapshot: snapshot } });
      let value = snapshot;
      if (path.endsWith("/places"))
        return fulfill(route, {
          json: placesPage(snapshot, new URL(route.request().url()).searchParams.get("query") ?? ""),
        });
      if (path.endsWith("/rooms/active")) value = { session };
      else if (path.includes("/projects/rooms/")) {
        const zone = place.zones.find((row) => row.id === decodeURIComponent(path.split("/").at(-1)));
        value = { entries: zone?.seen ? [{ id: "room-detail", version: "v1", text: zone.description }] : null };
      } else if (path.endsWith("/rooms") && request.method() === "POST") {
        session = {
          version: 2,
          id: "venue-visit",
          placeId: place.id,
          placeName: place.name,
          zoneId: "exterior",
          area: "outside",
          privateOwnerId: "",
          startedAt: new Date().toISOString(),
          lastActivityAt: new Date().toISOString(),
          endedAt: "",
          status: "active",
          activeIds: [],
          participants: [],
          lines: [],
        };
        value = { session };
      } else if (path.endsWith("/rooms/activity")) value = { session };
      else if (/\/rooms\/(greet|turn)/.test(path)) throw Error("Unexpected generation " + path);
      else if (path.endsWith("/town-map")) value = { image: mapImage };
      else if (path.endsWith("/catalog")) value = { characters: [] };
      else if (path.endsWith("/personas")) value = { personas: [] };
      else if (path.endsWith("/lorebooks")) value = { books: [] };
      else if (path.endsWith("/debug/lore"))
        value = {
          scope: snapshot.worldScope,
          revision: 0,
          records: [
            { id: "zone-artwork", at: "2026-11-05T00:00:00Z", purpose: "Zone artwork", revision: 0, entries: [] },
          ],
        };
      else if (path.endsWith("/connections"))
        value = { systemConnectionId: "talk", narrationConnectionId: "talk", imageConnectionId: "image" };
      else if (path.endsWith("/locations/venue/image/freeze")) {
        const body = request.postDataJSON();
        place.zones.find((zone) => zone.id === body.zoneId).freezePicture = body.frozen;
      } else if (path.endsWith("/locations/venue/image")) {
        const body = request.postDataJSON();
        if (request.method() === "POST" && failImage) {
          heldImage = route;
          return;
        }
        const zone = place.zones.find((zone) => zone.id === body.zoneId);
        if (zone) {
          if (request.method() === "PUT") {
            zone.image = { id: "uploaded", url: mapImage + "#uploaded" };
            zone.nightImage = undefined;
            zone.freezePicture = true;
          } else if (request.method() === "DELETE") {
            zone.image = null;
            zone.nightImage = undefined;
            zone.pictureReference = undefined;
            zone.referencePending = false;
          } else {
            zone.image = { ref: "zone:" + zone.id, url: mapImage };
            zone.dayNight = true;
            zone.nightImage = { id: "night", url: mapImage + "#night" };
          }
        }
        if (zone) {
          zone.pictureRetryAvailable = false;
          zone.pictureProblem = undefined;
        }
      } else if (path.endsWith(`/locations/venue/${place.id}`) && request.method() === "PUT") {
        if (request.postDataJSON().name === "Taken name") {
          await fulfill(route, { status: 409, json: { error: "A venue with that name already exists." } });
          return;
        }
        place.name = request.postDataJSON().name;
        if (holdVenueSave) {
          heldVenueSave = route;
          return;
        }
      } else if (/\/venues\/[^/]+\/zones\/[^/]+\/name$/.test(path) && request.method() === "PUT") {
        const zone = place.zones.find((zone) => zone.id === decodeURIComponent(path.split("/").at(-2)));
        zone.name = request.postDataJSON().name;
        if (holdZoneSave) {
          heldZoneSave = route;
          return;
        }
      } else if (path.endsWith("/image/generate")) value = { ...snapshot };
      await fulfill(route, { json: authorSceneResponse(value, snapshot.worldScope) });
    });
    await page.route("http://venue.test/", (route) =>
      fulfill(route, {
        contentType: "text/html",
        body: `<style>:root{--background:#141b2c;--foreground:#f3f0ff;--popover:#202c44;--border:#60708e;--primary:#d2c0ff;--primary-foreground:#25183b;--muted-foreground:#c4cbd7}html,body{margin:0;width:100%;height:100%;font-family:Arial}${prefix}{display:block;height:100%}</style><header style="height:48px">Engine</header><${prefix} style="height:calc(100% - 48px)"></${prefix}>`,
      }),
    );
    await page.goto("http://venue.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await expect(page.getByRole("navigation", { name: "Village exploration" }).getByRole("button")).toHaveText([
      "Map",
      "Locations",
      "People",
      "More",
    ]);
    const placesButton = page
      .getByRole("navigation", { name: "Village exploration" })
      .getByRole("button", { name: "Locations", exact: true });
    await placesButton.click();
    const placesDirectory = page.getByRole("region", { name: "Locations directory" });
    const placesSearch = placesDirectory.getByRole("searchbox", { name: "Search locations", exact: true });
    if (width <= 704) {
      await expect(placesSearch).toHaveCount(0);
      await page
        .getByRole("navigation", { name: "Village exploration" })
        .getByRole("button", { name: "Map", exact: true })
        .click();
    } else {
      await expect(placesSearch).not.toBeFocused();
      await placesDirectory.getByRole("button", { name: "Map", exact: true }).click();
    }
    await expect(placesDirectory).toHaveCount(0);
    await placesButton.click();
    if (width <= 704) {
      await expect(placesDirectory.getByRole("button", { name: "Find", exact: true })).toHaveCount(0);
      await expect(placesSearch).toHaveCount(0);
    } else {
      await expect(placesSearch).not.toBeFocused();
      await placesSearch.press("Escape");
      await expect(placesButton).toBeFocused();
      await placesButton.press("Enter");
      await expect(placesSearch).not.toBeFocused();
    }
    const openProfile = async (id = place.id) => {
      const navigator = page.getByRole("region", { name: "Locations directory" });
      await navigator.locator(`[data-exploration-row="${id}"]`).click();
    };
    await openProfile();
    const profile = page.locator(`.${prefix}-venue-profile`);
    await expect(profile.getByRole("heading", { name: "Warehouse home", exact: true })).toBeVisible();
    await expect(profile.locator(`.${prefix}-venue-metadata`)).toHaveCount(0);
    await expect(profile.getByRole("heading", { name: "Warehouse home", exact: true }).locator("svg")).toHaveCount(0);
    const desk = page.locator(`.${prefix}-desk-workspace`);
    const checkArtworkBottom = async () => {
      const margin = await desk.evaluate((root) => {
        const stage = root.querySelector(".marinara-capability-villages-desk-stage");
        const paper = root.querySelector(".marinara-capability-villages-desk-document");
        const bottom = paper.getBoundingClientRect().bottom;
        return root.getBoundingClientRect().bottom + stage.scrollHeight - stage.clientHeight - stage.scrollTop - bottom;
      });
      assert(margin >= 6, "Menu content leaves the illustrated skyline visible");
    };
    const desktop = width > 704;
    const backToLocations = profile.getByRole("button", { name: "← Locations", exact: true });
    const deskNavigation = page.getByRole("navigation", { name: "Village navigation", exact: true });
    const checkFullWidth = async () => {
      await expect(deskNavigation).toHaveCount(0);
      const artwork = profile.locator("figure");
      await expect(artwork).toHaveCSS("mask-image", "none");
      assert.deepEqual(await artwork.boundingBox(), await desk.boundingBox(), "The Venue fills the desktop play area");
    };
    if (desktop) {
      await checkFullWidth();
      await page.keyboard.press("Escape");
      await expect(placesDirectory.locator(`[data-exploration-row="${place.id}"]`)).toBeFocused();
    } else {
      await expect(deskNavigation).toBeVisible();
      const art = await profile.locator("figure").boundingBox();
      const nav = await deskNavigation.boundingBox();
      assert.equal(art.x, 0);
      assert.equal(art.width, width, "The artwork spans the phone just as it does from Map");
      assert.ok(
        Math.abs(art.y + art.height - nav.y) < 2,
        "The Venue reaches the phone navigation without a hard inset",
      );
    }
    await checkArtworkBottom();
    assert(
      await desk
        .getByRole("navigation", { name: "Village navigation" })
        .evaluate((nav) => getComputedStyle(nav.closest("[data-desk]")).backgroundImage.includes("blob:")),
      "The first Places entry prepares the shared storybook background",
    );
    await deskNavigation.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(desk).toHaveAttribute("data-desk", "settings");
    await deskNavigation.getByRole("button", { name: "Locations", exact: true }).click();
    await expect(page.getByRole("region", { name: "Locations directory" })).toBeVisible();
    await expect(desk).not.toHaveAttribute("data-venue", "true");
    if (width > 704) await checkArtworkBottom();
    else await expect(placesDirectory.locator("[data-tiles=true]")).toBeVisible();
    await openProfile();
    let selectedVenue = place.id;
    const chooseVenue = async (id) => {
      await profile.getByRole("button", { name: "← Locations", exact: true }).click();
      const row = page
        .getByRole("region", { name: "Locations directory" })
        .locator(`[data-exploration-row="${selectedVenue}"]`);
      await expect(row).toBeFocused();
      await openProfile(id);
      selectedVenue = id;
    };
    await chooseVenue(otherId);
    await expect(profile.getByRole("heading", { name: "The Harbour", exact: true })).toBeVisible();
    await chooseVenue(place.id);
    await expect(profile.getByRole("heading", { name: "Warehouse home", exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const tabs = profile.getByRole("navigation", { name: "Venue sections" });
    await expect(tabs.getByRole("button", { name: "About", exact: true })).toHaveAttribute("aria-pressed", "true");
    const about = profile.getByRole("region", { name: "About this venue" });
    await expect(about.getByText(place.form, { exact: true })).toHaveCount(1);
    await expect(about.getByText(place.description, { exact: true })).toHaveCount(0);
    await expect(about.getByText("Form", { exact: true })).toHaveCount(0);
    await expect(about.getByText("Resident capacity", { exact: true })).toHaveCount(0);
    await tabs.getByRole("button", { name: "Assignments", exact: true }).click();
    await profile.getByRole("button", { name: /^Residents/ }).click();
    await expect(profile.getByRole("button", { name: "Mara", exact: true })).toBeVisible();
    await expect(profile.getByRole("button", { name: "Eli", exact: true })).toHaveCount(0);
    await profile.getByRole("button", { name: "← Assignments", exact: true }).click();
    await tabs.getByRole("button", { name: "About", exact: true }).click();
    await expect(about.getByRole("heading", { name: /Lives here|Works here/ })).toHaveCount(0);
    await expect(profile.getByRole("button", { name: "Visit venue", exact: true })).toBeVisible();
    assert.equal(writes.length, 0);
    await tabs.getByRole("button", { name: "Zones", exact: true }).click();
    const picker = profile.getByRole("region", { name: "Zones", exact: true });
    await expect(
      picker.locator("button").filter({ has: page.locator(".marinara-capability-villages-venue-zone-caption") }),
    ).toHaveCount(4);
    await expect(profile.getByRole("navigation", { name: "Zone pages" })).toHaveCount(0);
    const link = profile.getByRole("button", { name: "Zone connections", exact: true });
    const backBounds = await backToLocations.boundingBox();
    const linkBounds = await link.boundingBox();
    if (desktop) assert(linkBounds.y > (await picker.boundingBox()).y);
    else assert(linkBounds.y === backBounds.y && linkBounds.x >= backBounds.x + backBounds.width);
    const alcove = picker.getByRole("button", { name: /^Sleeping Alcove/ });
    await expect(alcove.locator("small")).toHaveText(["Invitation only"]);
    await expect(picker.getByRole("button", { name: /^Main Bay/ }).locator("small")).toHaveText(["Invitation only"]);
    await alcove.click();
    const roomBackdrop = profile.locator(`.${prefix}-venue-zone-photo`);
    await expect(roomBackdrop).toHaveAttribute("src", mapImage);
    await expect(profile.locator(".villages-zone-map")).toHaveCount(0);
    assert.equal(writes.length, 0, "browsing known Zone art never starts a Scene or saves a change");
    await profile.locator(`.${prefix}-venue-navigation button`).first().click();
    await tabs.getByRole("button", { name: "Zones", exact: true }).click();
    await profile.getByRole("button", { name: "Zone connections", exact: true }).click();
    const layout = profile.locator(".villages-zone-map");
    await expect(layout.locator("[data-layout-zone]")).toHaveCount(4);
    await expect(layout.locator("svg :is(line, polyline)")).toHaveCount(3);
    await expect(profile.getByText("Zone settings", { exact: true })).toHaveCount(0);
    await expect(profile.getByLabel("Zone name", { exact: true })).toHaveCount(0);
    const manageBack = profile.getByRole("button", { name: "← Zones", exact: true });
    await manageBack.click();
    await expect(layout).toHaveCount(0);
    await tabs.getByRole("button", { name: "Zones", exact: true }).click();
    const roomButton = (name) => picker.getByRole("button", { name: new RegExp(`^${name}\\b`) });
    const editor = profile.getByRole("region", { name: "Edit room details", exact: true });
    const zoneBack = profile.locator(`.${prefix}-venue-navigation button`).first();
    const roomName = profile.getByLabel("Zone name", { exact: true });
    const chooseRoom = async (name) => {
      if ((await profile.getAttribute("aria-label")) === "Zone") await zoneBack.click();
      await roomButton(name).click();
      await expect(profile.getByRole("heading", { name, exact: true, level: 1 })).toBeVisible();
      if (name !== "Entrance") await expect(roomName).toHaveValue(name);
    };
    await chooseRoom("Workshop");
    await expect(editor.getByText("Only the Day image is available.", { exact: true })).toBeVisible();
    await roomName.fill("Unsent Zone name");
    await roomName.press("Escape");
    await expect(roomName).toHaveValue("Workshop");
    if (desktop) await checkFullWidth();
    else {
      await page
        .getByRole("navigation", { name: "Village navigation" })
        .getByRole("button", { name: "People", exact: true })
        .click();
      const peopleBook = page.getByRole("dialog", { name: "People", exact: true });
      await expect(peopleBook).toBeVisible();
      await expect(page.locator("[data-desk=people]")).toHaveAttribute("data-phase", "open");
      await peopleBook
        .getByRole("navigation", { name: width <= 704 ? "Village exploration" : "Village navigation", exact: true })
        .getByRole("button", { name: "People", exact: true })
        .focus();
      await page.keyboard.press("Escape");
      await expect(profile.getByRole("heading", { name: "Workshop", exact: true })).toBeVisible();
      await expect(roomName).toHaveValue("Workshop");
    }
    await chooseRoom("Entrance");
    await expect(editor.getByText("The artwork update failed.", { exact: true })).toBeVisible();
    await expect(editor.getByText(place.description, { exact: true })).toBeVisible();
    await expect(profile.getByText("Exterior", { exact: true })).toHaveCount(0);
    await expect(roomName).toBeVisible();
    await expect(profile.getByText("Access options", { exact: true })).toHaveCount(0);
    await chooseRoom("Sleeping Alcove");
    const detail = editor.locator(`.${prefix}-venue-zone-details`);
    await expect(detail.getByText("Private", { exact: true })).toHaveCount(0);
    await expect(detail.getByText("Permission required", { exact: true })).toHaveCount(0);
    await expect(detail.getByText("Private details have not been shared with you.")).toHaveCount(0);
    const generate = detail.getByRole("button", { name: "Generate Image", exact: true });
    await expect(generate).toBeDisabled();
    await expect(roomBackdrop).toHaveAttribute("src", mapImage);
    if (process.env.VILLAGES_FEEDBACK_SCREENSHOTS) {
      await mkdir(process.env.VILLAGES_FEEDBACK_SCREENSHOTS, { recursive: true });
      await detail.screenshot({
        path: join(process.env.VILLAGES_FEEDBACK_SCREENSHOTS, "unvisited-private-" + width + ".png"),
      });
    }
    assert.equal(writes.length, 0, "browsing does not visit or generate");
    place.zones[1].accessView = access(true);
    place.zones[2].accessView = access(true);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await chooseRoom("Main Bay");
    await expect(generate).toBeVisible();
    await expect(detail.getByLabel("Upload Main Bay image")).toHaveCount(1);
    await expect(detail.getByRole("button", { name: "Upload image", exact: true })).toBeVisible();
    await expect(detail.getByRole("button", { name: "Lore activity", exact: true })).toHaveCount(0);
    const updates = detail.getByRole("switch", { name: "Automatic artwork updates", exact: true });
    await expect(updates).toBeChecked();
    await updates.click();
    await expect(updates).not.toBeChecked();
    assert.equal(writes.at(-1).path, "/api/villages/locations/venue/image/freeze");
    assert.deepEqual(writes.at(-1).body, { venueId: place.id, zoneId: "bay", frozen: true });
    const freezeBox = await detail.locator(`.${prefix}-zone-picture-freeze`).boundingBox();
    const nameBox = await roomName.boundingBox();
    assert.ok(nameBox.y + nameBox.height <= freezeBox.y + 1, "Room name appears before artwork options");
    await updates.click();
    await expect(updates).toBeChecked();
    if (process.env.VILLAGES_FEEDBACK_SCREENSHOTS) {
      await mkdir(process.env.VILLAGES_FEEDBACK_SCREENSHOTS, { recursive: true });
      await detail.screenshot({
        path: join(process.env.VILLAGES_FEEDBACK_SCREENSHOTS, `zone-picture-freeze-${width}.png`),
      });
    }
    const viewFullImage = detail.getByRole("button", { name: "View fullsize" });
    await expect(viewFullImage).toBeDisabled();
    await generate.click();
    await expect(detail.getByRole("status").filter({ hasText: "Generating image…" })).toBeVisible();
    await expect(generate).toBeDisabled();
    await expect.poll(() => !!heldImage).toBe(true);
    failImage = false;
    await fulfill(heldImage, { status: 500, json: { error: "Image generation failed (503): upstream unavailable" } });
    await expect(detail.getByText("The image service is unavailable. Try again later.", { exact: true })).toBeVisible();
    await expect(generate).toBeEnabled();
    await chooseRoom("Workshop");
    await expect(detail.getByText("The image service is unavailable. Try again later.", { exact: true })).toHaveCount(
      0,
    );
    await chooseRoom("Main Bay");
    await generate.click();
    await expect(detail.getByText("The image service is unavailable. Try again later.", { exact: true })).toHaveCount(
      0,
    );
    await expect(generate).toBeEnabled();
    assert.deepEqual(writes.at(-1), {
      path: "/api/villages/locations/venue/image",
      body: { venueId: place.id, zoneId: "bay" },
    });
    await expect(detail.getByRole("switch", { name: "Day & night", exact: true })).toHaveCount(0);
    await expect(detail.getByRole("button", { name: "View night image", exact: true })).toHaveCount(0);
    await expect(detail.getByRole("button", { name: "Refresh picture", exact: true })).toHaveCount(0);
    if (process.env.VILLAGES_FEEDBACK_SCREENSHOTS) {
      await detail.getByRole("button", { name: "Upload image", exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(process.env.VILLAGES_FEEDBACK_SCREENSHOTS, `room-artwork-${width}.png`) });
    }
    await detail.getByLabel("Upload Main Bay image").setInputFiles({
      name: "zone.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1cAAAAASUVORK5CYII=",
        "base64",
      ),
    });
    await expect.poll(() => writes.at(-1)?.body.image?.startsWith("data:image/png")).toBe(true);
    assert.equal(writes.at(-1).body.zoneId, "bay");
    const artworkUrl = mapImage + "#uploaded";
    await expect(roomBackdrop).toHaveAttribute("src", artworkUrl);
    await expect(updates).not.toBeChecked();
    await expect(detail.getByRole("button", { name: "Remove image", exact: true })).toBeEnabled();
    const actionBoxes = await Promise.all(
      ["Generate Image", "Upload image", "View fullsize", "Remove image"].map((name) =>
        detail.getByRole("button", { name, exact: true }).boundingBox(),
      ),
    );
    if (width <= 704) {
      assert.ok(
        actionBoxes.every((box) => box.height >= 44) &&
          actionBoxes[0].y === actionBoxes[1].y &&
          actionBoxes[2].y === actionBoxes[3].y &&
          actionBoxes[2].y > actionBoxes[0].y,
        "Image actions use two compact touch-sized rows",
      );
    }
    const actions = detail.locator(`.${prefix}-zone-image-actions`);
    const labels = await actions.locator("button").evaluateAll((buttons) =>
      buttons.map((button) => ({
        text: button.textContent,
        scroll: button.scrollWidth,
        width: button.clientWidth,
        font: getComputedStyle(button).fontSize,
        padding: getComputedStyle(button).padding,
      })),
    );
    assert.ok(
      labels.every((button) => button.scroll <= button.width + 1),
      "short artwork labels fit their buttons: " + JSON.stringify({ width, labels }),
    );
    if (process.env.VILLAGES_FEEDBACK_SCREENSHOTS)
      await actions.screenshot({
        path: join(process.env.VILLAGES_FEEDBACK_SCREENSHOTS, `zone-artwork-actions-${width}.png`),
      });
    await expect(detail.getByText("An open living area.", { exact: true })).toBeVisible();
    await viewFullImage.click();
    const viewer = page.getByRole("dialog", { name: "Main Bay", exact: true });
    const fullArtwork = viewer.getByRole("img", { name: "Main Bay", exact: true });
    await expect(fullArtwork).toHaveAttribute("src", artworkUrl);
    await expect(fullArtwork).toHaveCSS("object-fit", "contain");
    for (const [w, h] of [
      [120, 600],
      [1600, 200],
    ]) {
      await fullArtwork.evaluate(
        async (img, { w, h }) => {
          img.src =
            "data:image/svg+xml," +
            encodeURIComponent(
              `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="teal"/></svg>`,
            );
          await img.decode();
        },
        { w, h },
      );
      await expect(fullArtwork).toBeInViewport({ ratio: 1 });
      const frame = await viewer.boundingBox();
      const image = await fullArtwork.boundingBox();
      assert.ok(
        image.y >= frame.y && image.y + image.height <= frame.y + frame.height,
        "Portrait and wide artwork fit inside the viewer",
      );
      assert.ok(frame.width <= width - 32 && frame.height <= page.viewportSize().height * 0.75);
    }
    await viewer.getByRole("button", { name: "Close Main Bay" }).click();
    await expect(viewer).toHaveCount(0);
    await expect(viewFullImage).toBeFocused();
    await detail.getByRole("button", { name: "Remove image", exact: true }).click();
    await expect(detail.getByRole("button", { name: "Remove image", exact: true })).toBeDisabled();
    assert.equal(writes.at(-1).body.zoneId, "bay");
    await roomName.fill("  ");
    await roomName.press("Enter");
    await expect(profile.getByRole("alert")).toContainText("Give the Zone a name");
    await roomName.fill("Harbour Lounge");
    holdZoneSave = true;
    await zoneBack.click();
    await expect.poll(() => !!heldZoneSave).toBe(true);
    await expect(roomName).toHaveValue("Harbour Lounge");
    await fulfill(heldZoneSave, { json: snapshot });
    holdZoneSave = false;
    await expect(roomButton("Harbour Lounge")).toBeFocused();
    assert.deepEqual(writes.at(-1), {
      path: `/api/villages/venues/${place.id}/zones/bay/name`,
      body: { name: "Harbour Lounge" },
    });
    await expect(roomName).toHaveCount(0);
    await chooseRoom("Harbour Lounge");
    await expect(roomName).toHaveValue("Harbour Lounge");
    await expect(roomName).toBeEnabled();
    await zoneBack.click();
    await tabs.getByRole("button", { name: "About", exact: true }).click();
    await expect(profile.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
    await expect(profile.getByRole("heading", { name: "Assigned villagers", exact: true })).toHaveCount(0);
    await expect(profile.getByRole("button", { name: "View housing requests" })).toHaveCount(0);
    await expect(profile.getByLabel("Physical form", { exact: true })).toHaveCount(0);
    await expect(generate).toHaveCount(0);
    const nameField = profile.getByLabel("Venue name", { exact: true });
    await expect(
      profile.getByRole("heading", { name: "Warehouse home", exact: true }).getByRole("textbox"),
    ).toBeVisible();
    await nameField.fill("  ");
    await nameField.press("Enter");
    await expect(profile.getByRole("alert")).toHaveText("Give the Venue a name.");
    await nameField.press("Escape");
    await expect(nameField).toHaveValue("Warehouse home");
    await nameField.fill("Taken name");
    await nameField.press("Enter");
    await expect(profile.getByRole("alert")).toHaveText("A venue with that name already exists.");
    await expect(nameField).toHaveAccessibleDescription("A venue with that name already exists.");
    await expect(nameField).toHaveValue("Taken name");
    await nameField.fill("Renamed warehouse");
    holdVenueSave = true;
    await tabs.getByRole("button", { name: "Zones", exact: true }).click();
    await expect.poll(() => !!heldVenueSave).toBe(true);
    await expect(nameField).not.toBeEditable();
    await nameField.press("Escape");
    await expect(nameField).toHaveValue("Renamed warehouse");
    await expect(nameField).toBeVisible();
    if (!desktop)
      await expect(page.getByRole("button", { name: /Return to village|← Village/, exact: true })).toBeDisabled();
    await fulfill(heldVenueSave, { json: snapshot });
    holdVenueSave = false;
    await expect(tabs.getByRole("button", { name: "Zones", exact: true })).toHaveAttribute("aria-pressed", "true");
    await nameField.fill(" ");
    await picker.getByRole("button").first().click();
    await expect(profile.getByRole("alert")).toHaveText("Give the Venue a name.");
    await nameField.press("Escape");
    await expect(nameField).toHaveValue("Renamed warehouse");
    await nameField.fill("Warehouse by the sea");
    await nameField.press("Enter");
    await expect.poll(() => place.name).toBe("Warehouse by the sea");
    await tabs.getByRole("button", { name: "Assignments", exact: true }).click();
    await expect(nameField).toHaveValue("Warehouse by the sea");
    await nameField.fill("Renamed warehouse");
    await nameField.blur();
    await expect.poll(() => place.name).toBe("Renamed warehouse");
    await tabs.getByRole("button", { name: "About", exact: true }).click();
    await expect(profile.getByRole("heading", { name: "Renamed warehouse", exact: true })).toBeVisible();
    await expect(nameField).toHaveValue("Renamed warehouse");
    await expect(profile.getByRole("alert")).toHaveCount(0);
    await expect(profile.getByText("Venue name saved.", { exact: true })).toHaveCount(0);
    assert.deepEqual(writes.at(-1), {
      path: `/api/villages/locations/venue/${place.id}`,
      body: { name: "Renamed warehouse" },
    });
    if (desktop) await backToLocations.click();
    else {
      await page.getByRole("button", { name: /Return to village|← Village/, exact: true }).click();
      await page
        .getByRole("navigation", { name: "Village exploration" })
        .getByRole("button", { name: "Locations", exact: true })
        .click();
    }
    await openProfile();
    if (width === 1366) {
      await backToLocations.click();
      await page
        .getByRole("navigation", { name: "Village navigation" })
        .getByRole("button", { name: "People", exact: true })
        .click();
      await page.getByRole("button", { name: "Open Mara profile", exact: true }).click();
      const person = page.getByRole("region", { name: "Mara profile", exact: true });
      await clickCharacterTool(page, "Venue connections");
      await expect(person.getByRole("button", { name: /Housing Requests/ })).toHaveCount(0);
      await page
        .getByRole("navigation", { name: "Village navigation" })
        .getByRole("button", { name: "Locations", exact: true })
        .click();
      await expect(page.getByRole("region", { name: "Locations directory", exact: true })).toBeVisible();
      await openProfile();
    }
    await expect(profile).toBeVisible();
    if ((await profile.getAttribute("aria-label")) === "Zone") await zoneBack.click();
    for (const section of ["About", "Zones", "Assignments"]) {
      await tabs.getByRole("button", { name: section, exact: true }).click();
      if (desktop) await checkFullWidth();
      const bounds = await profile.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1, `${width}: ${section} stays inside the host`);
      for (const button of await profile.getByRole("button").all()) {
        const box = await button.boundingBox();
        if (box)
          assert.ok(box.x >= 0 && box.x + box.width <= width + 1, `${width}: ${section} control stays inside the host`);
      }
      assert.equal(
        await profile.evaluate((el) => el.scrollWidth > el.clientWidth + 1),
        false,
        `${width}: ${section} overflow`,
      );
      if (process.env.VILLAGES_FEEDBACK_SCREENSHOTS) {
        await mkdir(process.env.VILLAGES_FEEDBACK_SCREENSHOTS, { recursive: true });
        await profile.screenshot({
          path: join(process.env.VILLAGES_FEEDBACK_SCREENSHOTS, `venue-${section.toLowerCase()}-${width}.png`),
        });
      }
    }
    if (desktop) await backToLocations.click();
    await page
      .getByRole("navigation", { name: "Village navigation" })
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    if (width <= 700) await page.getByRole("combobox", { name: "Section" }).selectOption("village");
    else await page.getByRole("button", { name: "World Configuration", exact: true }).click();
    await expect(page.getByRole("heading", { name: "World Configuration", level: 1, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
    await page
      .getByRole("navigation", { name: "Village navigation" })
      .getByRole("button", { name: "Locations", exact: true })
      .click();
    await openProfile();
    await expect(profile).toBeVisible();
    await expect(tabs.getByRole("button", { name: "Assignments", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await tabs.getByRole("button", { name: "About", exact: true }).click();
    await profile.getByRole("button", { name: "Visit venue", exact: true }).click();
    const composer = page.getByRole("textbox", { name: "Message at Renamed warehouse", exact: true });
    await expect(composer).toBeVisible();
    await composer.fill("An unsent Scene draft.");
    const beforeSceneBrowse = writes.length;
    await page.getByRole("button", { name: "Venue actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "View Venue", exact: true }).click();
    await expect(profile).toBeVisible();
    for (const section of ["About", "Zones", "Assignments"]) {
      await tabs.getByRole("button", { name: section, exact: true }).click();
      await expect(profile).toBeVisible();
      if (process.env.VILLAGES_FEEDBACK_SCREENSHOTS) {
        await profile.screenshot({
          path: join(
            process.env.VILLAGES_FEEDBACK_SCREENSHOTS,
            "scene-venue-" + section.toLowerCase() + "-" + width + ".png",
          ),
        });
      }
    }
    await page
      .getByRole("navigation", { name: "Village navigation" })
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Return to Scene", exact: true }).click();
    await expect(composer).toHaveText("An unsent Scene draft.");
    assert.deepEqual(
      writes.slice(beforeSceneBrowse).filter((write) => !write.path.endsWith("/rooms/activity")),
      [],
      "Scene-to-Venue round trip has no movement, model request or content mutation",
    );
    assert.deepEqual(errors, []);
    await page.close();
    console.log(
      `PASS ${width}px shared Venue, public graph/private details, access labels, name-only save, housing links`,
    );
  }
});
