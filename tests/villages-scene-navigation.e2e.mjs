import { clickCharacterTool, openCharacterTools } from "./fixtures/browser-diagnostics.mjs";
import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";
const { authorSceneResponse } = await scenePlaybackFixtures();
import { build } from "../scripts/esbuild.mjs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot, now, venueSnapshotFixture } from "./fixtures/villages-scene-browser.fixture.mjs";

const browser = await chromium.launch({
  headless: true,
});
await withBrowser(browser, async () => {
  for (const width of [390, 1440])
    for (const restore of [false, true]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await mockEngineLookups(page);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      let held,
        reads = 0;
      let session = {
        id: "navigation",
        version: 2,
        sceneRevision: 0,
        placeId: "mill",
        placeName: "The Mill",
        zoneId: "exterior",
        area: "public",
        status: "active",
        activeIds: [],
        participants: [],
        lines: [],
        submissions: [],
        startedAt: now,
        lastActivityAt: now,
        endedAt: "",
      };
      let trips = 0;
      const sceneSnapshot = structuredClone(snapshot);
      const currentVenue = sceneSnapshot.settings.venues.find((venue) => venue.id === "mill");
      currentVenue.zones = [
        { id: "exterior", name: "Exterior", kind: "exterior", seen: true, connectedTo: ["workshop"] },
        {
          id: "workshop",
          name: "Captured workshop",
          kind: "public",
          seen: true,
          connectedTo: ["exterior"],
          closed: false,
        },
      ];
      Object.assign(currentVenue, venueSnapshotFixture(currentVenue));
      sceneSnapshot.sceneVenue = { sceneId: session.id, venue: structuredClone(currentVenue) };
      // A later Village renovation closes/removes a destination without rewriting this Scene.
      currentVenue.zones = currentVenue.zones.filter((zone) => zone.id !== "workshop");
      await page.route("http://scene-navigation.test/", (route) =>
        fulfill(route, {
          contentType: "text/html",
          body: '<marinara-capability-villages style="display:block;height:900px"></marinara-capability-villages>',
        }),
      );
      await page.route("**/api/villages**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith("/rooms") && route.request().method() === "POST") {
          assert.deepEqual(route.request().postDataJSON(), {
            travel: { sourceId: "navigation", offerId: "hotel-invitation" },
            expectedSceneRevision: 0,
          });
          trips++;
          session = { ...session, id: "arrival", placeId: "hotel", placeName: "Willow Hotel", zoneId: "room" };
          return fulfill(route, {
            contentType: "application/json",
            body: JSON.stringify(authorSceneResponse({ session }, snapshot.worldScope)),
          });
        }
        if (path.endsWith("/rooms/active")) {
          reads++;
          if (reads === 1) {
            held = route;
            return;
          }
          if (reads <= 3)
            return fulfill(route, {
              status: 503,
              contentType: "application/json",
              body: JSON.stringify({ error: "Temporarily unavailable" }),
            });
          return fulfill(route, {
            contentType: "application/json",
            body: JSON.stringify(
              authorSceneResponse(
                {
                  session:
                    restore && !trips
                      ? {
                          ...session,
                          travel: {
                            id: "inn-invitation",
                            label: "The Inn",
                            alternatives: [{ id: "hotel-invitation", label: "Willow Hotel" }],
                          },
                        }
                      : restore
                        ? session
                        : null,
                },
                snapshot.worldScope,
              ),
            ),
          });
        }
        return fulfill(route, { contentType: "application/json", body: JSON.stringify(sceneSnapshot) });
      });
      await page.goto("http://scene-navigation.test/");
      await page.addScriptTag({ path: resolve("packages/villages/client.js") });
      await expect.poll(() => !!held).toBe(true);
      await expect(page.locator(".marinara-capability-villages-root")).toHaveCount(0);
      await fulfill(held, {
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Temporarily unavailable" }),
      });
      await expect(page.getByRole("button", { name: "Retry Scene check" })).toBeVisible();
      await expect(page.getByRole("alert")).toContainText("Temporarily unavailable");
      await expect(page.getByRole("alert")).toContainText("HTTP 503; GET /api/villages/rooms/active");
      assert.equal(reads, 3);
      assert.equal(await page.getByRole("alert").evaluate((panel) => panel.scrollWidth <= panel.clientWidth), true);
      await expect(page.locator(".marinara-capability-villages-home")).toHaveCount(0);
      await page.getByRole("button", { name: "Retry Scene check" }).click();
      if (restore) {
        const message = page.getByRole("textbox", { name: "Message at The Mill" });
        const offer = page.getByRole("group", { name: "Travel offer" });
        await expect(message).toBeEnabled();
        await expect(offer).toContainText("Willow Hotel");
        const card = await offer.boundingBox();
        assert(card.y + card.height < (await message.boundingBox()).y);
        assert(Math.abs(card.x + card.width / 2 - width / 2) < 2);
        await offer.getByRole("button", { name: "Dismiss travel offer" }).click();
        await expect(offer).toHaveCount(0);
        await expect(message).toBeEnabled();
        assert.equal(trips, 0);
        await page.reload();
        await page.addScriptTag({ path: resolve("packages/villages/client.js") });
        await expect(offer).toBeVisible();
        await expect(page.locator(".marinara-capability-villages-home")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Move", exact: true })).toBeEnabled();
        await page.getByRole("button", { name: "Move", exact: true }).click();
        await expect(
          page
            .getByRole("dialog", { name: "Move", exact: true })
            .getByRole("button", { name: "Captured workshop", exact: true }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await offer.getByRole("combobox", { name: "Choose an invitation" }).selectOption("hotel-invitation");
        await offer.getByRole("button", { name: "Visit", exact: true }).click();
        await expect(page.getByRole("textbox", { name: "Message at Willow Hotel" })).toBeEnabled();
        await expect(offer).toHaveCount(0);
        assert.equal(trips, 1);
      } else await expect(page.locator(".marinara-capability-villages-home")).toBeVisible();
      assert.deepEqual(errors, []);
      await page.close();
    }

  const bundle = await build({
    stdin: {
      loader: "tsx",
      resolveDir: process.cwd(),
      contents: `
    import {createRoot} from 'react-dom/client';
import {ConfirmationProvider} from './packages/villages/src/client/shared/confirmation.js';
    import {useVillageController} from './packages/villages/src/client/shell/useVillageController.js';
    import {VillagerDossier} from './packages/villages/src/client/features/residents/villages-dossier.js';
    const wishes=[{wishId:'garden',text:'Share gardening stories',status:'open',at:'2026-10-26T00:00:00.000Z',facts:[]}];
    const request=async(path,options)=>{
      if(options?.method==='POST')throw Error('Scene profile attempted a mutation');
      if(path.endsWith('/signature'))return {available:true,status:'ready'};
      if(path.endsWith('/wishes'))return {wishes};
      return {starting:{pending:false},profiles:[{characterId:'mara',name:'Mara',entries:[],access:[],knownWishes:wishes}]};
    }; const noop=()=>{};
    function Harness(){const c=useVillageController({element:document.getElementById('root')});window.navigation=c;
      return <><pre id="screen">{!c.room && c.sceneRestoration.status!=='ready'?c.sceneRestoration.status:c.screen}</pre>{c.screen==='person'&&<VillagerDossier navigation={c.personProfile}
        villager={{characterId:'mara',name:'Mara',summary:'A resident',tags:[]}} portrait={null} request={request}
        venues={[{id:'mill',name:'The Mill',connections:['Home','Private bedroom'],publicConnections:['Home']}]}
        controls={<button>Character card</button>} inspectors={{overview:<button>Manage village</button>}}
        onInspectSection={noop} onVenue={noop}/>}</>;
    } createRoot(document.getElementById('root')).render(<ConfirmationProvider><Harness/></ConfirmationProvider>);
  `,
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
  });
  const page = await browser.newPage();
  await mockEngineLookups(page);
  const session = {
    id: "guard",
    version: 2,
    sceneRevision: 0,
    placeId: "mill",
    placeName: "The Mill",
    status: "active",
    activeIds: [],
    participants: [],
    lines: [],
    submissions: [],
    startedAt: now,
    lastActivityAt: now,
    endedAt: "",
  };
  await page.route("http://scene-guard.test/", (route) =>
    fulfill(route, { contentType: "text/html", body: '<div id="root"></div>' }),
  );
  let holdGuardRead = false,
    guardRead;
  await page.route("**/api/villages**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/agendas") && url.searchParams.has("player"))
      return fulfill(route, { json: { villagers: [] } });
    if (route.request().url().endsWith("/rooms/active") && holdGuardRead) {
      guardRead = route;
      return;
    }
    return fulfill(route, {
      contentType: "application/json",
      body: JSON.stringify(
        authorSceneResponse(
          route.request().url().endsWith("/rooms/active") ? { session } : snapshot,
          snapshot.worldScope,
        ),
      ),
    });
  });
  await page.goto("http://scene-guard.test/");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await expect(page.locator("#screen")).toHaveText("room");
  for (const status of ["opening", "active", "closing"]) {
    await page.evaluate((status) => window.navigation.setRoom((current) => ({ ...current, status })), status);
    for (const destination of ["setup", "preparing"]) {
      await page.evaluate((destination) => window.navigation.setScreen(destination), destination);
      await expect(page.locator("#screen")).toHaveText("room");
    }
    for (const destination of ["home", "menu", "venue"]) {
      await page.evaluate((destination) => window.navigation.setScreen(destination), destination);
      await expect(page.locator("#screen")).toHaveText(destination);
    }
  }
  await page.evaluate(() => {
    window.navigation.setPersonProfile({ actorId: "mara", returnTo: "room" });
    window.navigation.setScreen("person");
  });
  await expect(page.locator("#screen")).toHaveText("person");
  await page.getByRole("button", { name: "View in Agenda" }).click();
  const planner = page.getByRole("dialog", { name: "Agenda", exact: true });
  await expect(planner.getByText("Couldn’t read the Agenda.", { exact: true })).toBeVisible();
  await planner.getByRole("button", { name: "Close Agenda" }).click();
  await openCharacterTools(page);
  await expect(page.getByRole("button", { name: "REPAIR", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Generate signature", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Character card", exact: true })).toBeEnabled();
  await clickCharacterTool(page, "Venue connections");
  await expect(page.getByRole("heading", { name: "The Mill", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "View Venue", exact: true })).toBeEnabled();
  await expect(page.getByText(/Private bedroom/)).toHaveCount(0);
  await clickCharacterTool(page, "Inspect");
  await expect(page.getByRole("button", { name: "View Venue", exact: true })).toBeEnabled();
  await expect(page.getByText(/Private bedroom/)).toBeVisible();
  await clickCharacterTool(page, "Leave Inspect");
  await page.getByRole("button", { name: "Wishes", exact: true }).click();
  await page.getByRole("button", { name: "Open Wish: Share gardening stories", exact: true }).click();
  await expect(page.getByRole("button", { name: "Following", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Follow", exact: true })).toHaveCount(0);
  await page.evaluate(() => window.navigation.returnToScene());
  await expect(page.locator("#screen")).toHaveText("room");
  await page.evaluate(() => {
    window.navigation.setRoom((current) => ({ ...current, status: "closed" }));
    window.navigation.setScreen("home");
  });
  await expect(page.locator("#screen")).toHaveText("home");
  holdGuardRead = true;
  await page.evaluate(() =>
    window.navigation.setRoom({
      id: "",
      version: 2,
      placeId: "mill",
      placeName: "The Mill",
      status: "opening",
      activeIds: [],
      participants: [],
      lines: [],
      startedAt: "",
      endedAt: "",
    }),
  );
  await expect(page.locator("#screen")).toHaveText("home");
  await page.evaluate(() => window.navigation.closeRoom());
  await expect(page.locator("#screen")).toHaveText("checking");
  await expect.poll(() => !!guardRead).toBe(true);
  await fulfill(guardRead, {
    contentType: "application/json",
    body: JSON.stringify(authorSceneResponse({ session: { ...session, status: "opening" } }, snapshot.worldScope)),
  });
  await expect(page.locator("#screen")).toHaveText("room");
  await expect.poll(() => page.evaluate(() => window.navigation.room?.id)).toBe("guard");
  await expect.poll(() => page.evaluate(() => window.navigation.room?.status)).toBe("opening");
  await page.close();
  console.log(
    "Scene startup navigation: delayed check, failed check, retry with and without active Scene on desktop and phone passed",
  );
});
