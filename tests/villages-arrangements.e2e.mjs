import assert from "node:assert/strict";
import { build } from "../scripts/esbuild.mjs";
import { chromium, withBrowser, mockEngineLookups, fulfill, expect } from "./fixtures/browser-diagnostics.mjs";
import { snapshot as fixture, venueSnapshotFixture } from "./fixtures/villages-scene-browser.fixture.mjs";
const bundle = await build({
  stdin: {
    loader: "tsx",
    resolveDir: process.cwd(),
    contents: `
import {useState,useRef} from 'react';
import {installFeature} from './tests/fixtures/feature-root.js';
import {VenueScreen} from './packages/villages/src/client/features/venues/VenueScreen.js';
import {PersonArrangements} from './packages/villages/src/client/features/venues/PersonArrangements.js';
import {DeskWorkspace} from './packages/villages/src/client/shared/DeskWorkspace.js';
import {VillageActivity} from './packages/villages/src/client/shared/activity.js';
installFeature(function App(base){
 const [snapshot,setSnapshot]=useState(window.seed),[section,setSection]=useState('about'),[zone,setZone]=useState('bed'),[mode,setMode]=useState('venue'),[viewing,setViewing]=useState(true);
 const documentRef=useRef(null);window.arrangements={update:setSnapshot,mode:setMode,view:setViewing,read:()=>snapshot};
 const controller={...base,snapshot,setSnapshot,venueId:'cafe',venueZoneKey:zone,setVenueZoneKey:setZone,venueSection:section,setVenueSection:setSection,venuePage:'view',screen:mode==='venue'?'venue':'person',room:null,roomBusy:false,mobile:innerWidth<728,busy:false,venueEditBusy:false,venueEditDraft:null,venueProposalDraft:null,placeBusyId:'',placeProblem:null,venueEditError:'',venueEditNotice:'',portraits:{},standingAt:()=>[],nameOfCharacter:id=>id==='a'?'Alice':'Bob',leaveVenue:()=>{},setScreen:()=>{},loadSnapshot:async()=>{},setVenueEditDraft:()=>{},setVenueEditError:()=>{},setVenueEditNotice:()=>{}};
 return <VillageActivity value={{visible:viewing,viewing,backgroundRevision:'test'}}><div className='marinara-capability-villages-root marinara-capability-villages-home' style={{height:'100%'}}><DeskWorkspace active={mode==='venue'?'places':'people'} daylight venue={mode==='venue'} phase='open' disabled={false} artworkError='' documentRef={documentRef} onNavigate={()=>{}} onReturn={()=>{}} onKeyDown={()=>{}}>{mode==='venue'?<VenueScreen controller={controller}/>:<PersonArrangements person='b' controller={controller}/>}</DeskWorkspace></div></VillageActivity>;
});`,
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
});
const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  for (const width of [1366, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    await mockEngineLookups(context);
    const seed = structuredClone(fixture);
    seed.villagers = [
      { ...seed.villagers[0], characterId: "a", name: "Alice" },
      { ...seed.villagers[0], characterId: "b", name: "Bob" },
    ];
    seed.settings.venues = [
      venueSnapshotFixture({
        id: "cafe",
        name: "Cafe",
        residentIds: ["a", "b"],

        spaces: [{ id: "loft", name: "Loft", description: "A quiet loft", image: null }],
        destinations: { a: { sleep: "bed" }, b: { sleep: "bed" } },
        privateSpaces: [{ id: "bed", ownerId: "a", name: "Bedroom", description: "Two beds", image: null }],
        occupancy: { playerHome: false, residentCharacterId: null, homeKind: null },
      }),
    ];
    const bedroomLabel = "Sleeping room: " + seed.settings.venues[0].zones.find((room) => room.id === "bed").name;
    const page = await context.newPage();
    const errors = [],
      posts = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/villages**", (route) => {
      if (route.request().method() === "POST") posts.push(route.request().url());
      return fulfill(route, { json: seed });
    });
    await page.route("http://arrangements.test/", (route) =>
      fulfill(route, {
        contentType: "text/html",
        body: "<style>html,body{margin:0;height:100%}marinara-capability-villages{display:block;height:100%}</style><marinara-capability-villages></marinara-capability-villages>",
      }),
    );
    await page.goto("http://arrangements.test/");
    await page.evaluate((value) => (window.seed = value), seed);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const profile = page.locator(".marinara-capability-villages-venue-profile");
    await expect(profile.getByRole("button", { name: "People", exact: true })).toHaveCount(0);
    await profile.getByRole("button", { name: "Zones", exact: true }).click();
    await profile.getByRole("button", { name: /^Private Space/ }).click();
    await expect(profile.getByRole("navigation")).toHaveCount(0);
    await expect(profile.getByLabel("Description", { exact: true })).toHaveCount(0);
    await profile.locator(".marinara-capability-villages-venue-navigation button").click();
    await profile.getByRole("button", { name: "Assignments", exact: true }).click();
    await expect(profile.getByRole("button", { name: /^Residents.*2/ })).toBeVisible();
    await profile.getByRole("button", { name: /^Residents/ }).click();
    await profile.getByRole("button", { name: "Bob", exact: true }).click();
    await expect(profile.getByLabel("Venue", { exact: true })).toHaveCount(0);
    await expect(profile.getByText(bedroomLabel, { exact: true })).toBeVisible();
    await expect(profile.getByRole("combobox")).toHaveCount(0);
    await expect(profile.getByRole("button", { name: "Propose changes" })).toHaveCount(0);
    await page.evaluate(() => window.arrangements.mode("person"));
    const home = page.getByRole("region", { name: "Home", exact: true });
    await expect(home.getByText(bedroomLabel, { exact: true })).toBeVisible();
    const privateHome = structuredClone(seed);
    delete privateHome.settings.venues[0].destinations.b;
    await page.evaluate((value) => window.arrangements.update(value), privateHome);
    await expect(home.getByText("Cafe", { exact: true })).toBeVisible();
    await expect(home.getByText(/Sleeping room/)).toHaveCount(0);
    await expect(home.locator("button,input,select")).toHaveCount(0);
    assert.deepEqual(
      posts
        .map((url) => new URL(url).pathname)
        .filter((path) => /\/(?:residences|venues|locations|rooms)(?:\/|$)/.test(path)),
      [],
    );
    assert.deepEqual(errors, []);
    await context.close();
  }
});
console.log("Arrangements: known bedroom, privacy after refresh and read-only Home passed on desktop and phone.");
