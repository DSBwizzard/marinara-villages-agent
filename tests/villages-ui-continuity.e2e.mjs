import { clickCharacterTool, openCharacterTools } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "../scripts/esbuild.mjs";
import { chromium, expect, fulfill, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { emptyAgendaWeek } from "./fixtures/villages-scene-browser.fixture.mjs";

const bundle = await build({
  stdin: {
    contents: `
import React,{useState,useRef,useCallback,useMemo} from 'react';
import {createRoot} from 'react-dom/client';
import {VillageActivity,useCapabilityVisibility} from './packages/villages/src/client/shared/activity.js';
import {RetainedView} from './packages/villages/src/client/shared/RetainedView.js';
import {request} from './packages/villages/src/client/shared/api.js';
import {VillagerDossier} from './packages/villages/src/client/features/residents/villages-dossier.js';
import {DISCLOSURE_STYLES} from './packages/villages/src/client/shared/DisclosureSummary.js';
import {DOSSIER_STYLES} from './packages/villages/src/client/features/residents/villages-dossier-styles.js';
import {VillagerMemoriesPanel} from './packages/villages/src/client/features/residents/MemoriesPanel.js';
import {useSceneSelectionReset} from './packages/villages/src/client/features/scenes/controller-hooks.js';
function Harness(){
 const [scope,setScope]=useState('world-a'),[actor,setActor]=useState('mara'),[revision,setRevision]=useState('0');
 const [navigation,setNavigation]=useState({actorId:'mara',returnTo:'home'});
 const [active,setActive]=useState(true),[hidden,setHidden]=useState(false),[sprites,setSprites]=useState(false);
 const visible=useCapabilityVisibility(document.getElementById('root'))&&!hidden;
 const personProfile=useMemo(()=>navigation.actorId===actor?navigation:{actorId:actor,returnTo:'home'},[navigation,actor]);
 const [validating,setValidating]=useState(false),observed=useRef(''),completion=useRef({roomId:'',submissionId:''}),movement=useRef(''),seen=useRef(new Set());
 const noChange=useCallback(()=>{},[]);
 useSceneSelectionReset({snapshot:{isFounded:true,village:{instant:'same'}},loadSnapshot:noChange,observedRoomIdRef:observed,room:validating?{id:'saved-scene',status:'active'}:null,roomCompletionRef:completion,roomMoveOperationIdRef:movement,screen:'room',seenRoomEventIdsRef:seen,setLastSceneEnding:noChange,setRoom:noChange,setRoomContactBoundary:noChange,setRoomMoveZoneId:noChange,setRoomNotices:noChange,setRoomOpen:noChange,setRoomTargetId:noChange,setScreen:noChange});
 window.h={scope:setScope,actor:setActor,refresh:()=>setRevision(value=>String(Number(value)+1)),active:setActive,hidden:setHidden,visible,sprites:setSprites,validate:setValidating,navigateWish:()=>setNavigation({actorId:actor,returnTo:'home',wishId:actor+'-wish'})};
 return <VillageActivity value={{visible,backgroundRevision:revision,worldScope:scope}}><style>{DOSSIER_STYLES + DISCLOSURE_STYLES}</style>
 <RetainedView active={active}><VillagerDossier key={scope+actor} navigation={personProfile} villager={{characterId:actor,name:actor,summary:'A villager',missing:false}}
 portrait={null} request={request} venues={[]} links={[]} controls={<input aria-label='Identity draft'/>} spriteManager={sprites?<button onClick={()=>setSprites(false)}>Back to profile</button>:undefined}
 onVenue={id=>window.h.openedVenue=id} memories={<VillagerMemoriesPanel characterId={actor} request={request}/>}/></RetainedView></VillageActivity>;
}createRoot(document.getElementById('root')).render(<Harness/>);`,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
});

const browser = await chromium.launch({ headless: process.env.VILLAGES_HEADED !== "1" });
const output = resolve(".build-tmp/ui-continuity");
mkdirSync(output, { recursive: true });
await withBrowser(browser, async () => {
  for (const [width, panelWidth] of [
    [1280, 1280],
    [390, 390],
    [1440, 480],
  ]) {
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    const page = await context.newPage();
    const reads = [];
    let hold = null;
    const pause = (path, status = 200) => {
      const gate = Promise.withResolvers();
      hold = { path, status, gate, started: 0 };
      return hold;
    };
    let summary = "Known relationship";
    let followed = false;
    const agreement =
      "Visit the fair together only if Delia comes and the north path is open. " +
      "Long retained condition 🌿 👩🏽‍🚀 ".repeat(35) +
      "Nobody must cancel work.";
    const profiles = () =>
      ["mara", "eli"].map((characterId) => ({
        characterId,
        name: characterId,
        entries: [
          {
            id: characterId + "-routine",
            revision: 1,
            kind: "experience",
            text: summary,
            occurredAt: "2026-11-05T00:00:00Z",
            recordedAt: "2026-11-05T00:00:00Z",
            subjects: [],
            knownBy: [{ id: "player", name: "You" }],
            forgotten: false,
            playerCorrection: false,
            current: true,
          },
          {
            id: characterId + "-offer",
            revision: 1,
            kind: "commitment",
            text: agreement,
            occurredAt: "2026-11-05T00:00:00Z",
            recordedAt: "2026-11-05T00:00:00Z",
            subjects: [],
            knownBy: [{ id: "player", name: "You" }],
            forgotten: false,
            playerCorrection: false,
            current: true,
            offer: {
              state: "offered",
              participants: [
                { id: "player", name: "You" },
                { id: characterId, name: characterId },
              ],
            },
          },
        ],
        access: [{ venueId: "known-home", zoneId: "library", active: true, name: "Library" }],
        knownWishes: [
          {
            wishId: characterId + "-wish",
            text: characterId + " shared Wish",
            at: "2026-11-05T00:00:00Z",
            facts: [],
            followed,
          },
        ],
      }));
    await page.route("http://continuity.test/", (route) =>
      fulfill(route, {
        contentType: "text/html",
        body: `<style>html,body,#root{height:100%;margin:0}#root{container:village-desk/inline-size;width:${panelWidth}px}[hidden]{display:none!important}input{max-width:90%}</style><div id="root"></div>`,
      }),
    );
    await page.route("**/api/villages**", async (route) => {
      const url = new URL(route.request().url());
      const readsWeek = url.pathname.endsWith("/agendas") && url.searchParams.has("characterId");
      reads.push(url.pathname);
      let json;
      if (url.pathname.endsWith("/follow")) {
        followed = route.request().postDataJSON().followed;
        json = {
          wishes: profiles().find(
            (profile) => profile.characterId === url.pathname.split("/villagers/")[1].split("/")[0],
          ).knownWishes,
        };
      } else if (url.pathname.endsWith("/relationships/inspect"))
        json = {
          processing: [],
          conflicts: [],
          residents: profiles().map((profile) => ({
            characterId: profile.characterId,
            name: profile.name,
            initialized: true,
            entries: [
              {
                ...profile.entries[0],
                text: "PRIVATE " + profile.characterId + " perspective",
                support: [
                  {
                    id: "private-source",
                    text: "Private directional source.",
                    speaker: { id: profile.characterId, name: profile.name },
                  },
                ],
              },
            ],
          })),
        };
      else if (url.pathname.endsWith("/relationships")) json = { profiles: profiles(), starting: { pending: false } };
      else if (url.pathname.endsWith("/wishes"))
        json = {
          wishes: profiles().find(
            (profile) => profile.characterId === url.pathname.split("/villagers/")[1].split("/")[0],
          ).knownWishes,
        };
      else if (url.pathname.includes("/memories/shared/")) {
        const name = url.pathname.split("/").at(-1);
        json = {
          entries: [
            {
              id: "memory-" + name,
              lines: [{ id: "line-" + name, text: name + " shared Memory", at: "2026-11-05T00:00:00Z" }],
            },
          ],
        };
      } else if (readsWeek) json = emptyAgendaWeek(false);
      else if (url.pathname.endsWith("/signature")) json = { status: "idle", attempt: 0 };
      else if (url.pathname.endsWith("/rooms/active")) json = { session: { id: "saved-scene", status: "active" } };
      else throw Error("Unexpected read " + url.pathname);
      const pending = hold?.path === url.pathname && !readsWeek ? hold : null;
      if (pending) {
        pending.started++;
        await pending.gate.promise;
      }
      await fulfill(
        route,
        pending?.status >= 400 ? { status: pending.status, json: { error: "Read unavailable" } } : { json },
      );
    });
    await page.goto("http://continuity.test/");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const tabs = page.getByRole("navigation", { name: "Villager profile sections" });
    const chooseSection = async (label) => {
      if (["Agenda", "Venues"].includes(label)) return clickCharacterTool(page, "Venue connections");
      return panelWidth <= 700
        ? page.getByRole("combobox", { name: "Section" }).selectOption({ label })
        : tabs.getByRole("button", { name: label, exact: true }).click();
    };
    const relationshipControl =
      panelWidth <= 700
        ? page.getByRole("combobox", { name: "Section" })
        : tabs.getByRole("button", { name: "Relationships", exact: true });
    const overview = page.getByRole("region", { name: "Overview content" });
    await expect(overview.getByRole("group", { name: "Day planner" })).toBeVisible();

    const scroller = page.locator(
      panelWidth <= 700 ? ".marinara-capability-villages-dossier-root" : ".marinara-capability-villages-dossier-book",
    );
    const position = await scroller.evaluate((element) => {
      element.style.height = "320px";
      element.style.maxHeight = "320px";
      element.scrollTop = 60;
      return element.scrollTop;
    });
    assert.ok(
      position > 0,
      JSON.stringify({
        width,
        position,
        layout: await scroller.evaluate((node) => ({
          height: node.clientHeight,
          scroll: node.scrollHeight,
          overflow: getComputedStyle(node).overflowY,
        })),
      }),
    );
    await chooseSection("Relationships");
    await chooseSection("Overview");
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(position);
    await openCharacterTools(page);
    const draft = page.getByRole("textbox", { name: "Identity draft" });
    await draft.fill("Unfinished identity");
    const draftNode = await draft.elementHandle();
    await page.evaluate(() => window.h.sprites(true));
    await page.getByRole("button", { name: "Back to profile" }).click();
    await expect(draft).toHaveValue("Unfinished identity");
    assert.equal(await draftNode.evaluate((element) => element.isConnected), true);
    await draft.focus();
    await page.evaluate(() => window.h.active(false));
    await page.evaluate(() => window.h.active(true));
    await expect(draft).toHaveValue("Unfinished identity");
    await expect(draft).toBeFocused();
    await chooseSection("Relationships");
    await scroller.evaluate((element) => {
      element.style.height = "620px";
      element.style.maxHeight = "620px";
    });
    const relationshipContent = page.getByRole("region", { name: "Relationships content" });
    const node = await relationshipContent.getByText(summary).elementHandle();
    await relationshipControl.focus();
    const pending = pause("/api/villages/relationships");
    await page.evaluate(() => window.h.refresh());
    await expect.poll(() => pending.started).toBeGreaterThan(0);
    await expect(relationshipContent.getByText(summary)).toBeVisible();
    assert.equal(await node.evaluate((element) => element.isConnected), true);
    await expect(relationshipControl).toBeFocused();
    pending.gate.resolve();
    hold = null;
    summary = "Updated relationship";
    await page.evaluate(() => window.h.refresh());
    await expect(relationshipContent.getByText(summary)).toBeVisible();
    assert.equal(await node.evaluate((element) => element.isConnected), true, "Fresh content updates the same node");
    const failed = pause("/api/villages/relationships", 503);
    await page.evaluate(() => window.h.refresh());
    await expect.poll(() => failed.started).toBeGreaterThan(0);
    failed.gate.resolve();
    hold = null;
    await expect(page.getByRole("alert").filter({ hasText: "Read unavailable" })).toBeVisible();
    await expect(relationshipContent.getByText(summary)).toBeVisible();
    const denied = pause("/api/villages/relationships", 403);
    await page.evaluate(() => window.h.refresh());
    await expect.poll(() => denied.started).toBeGreaterThan(0);
    denied.gate.resolve();
    hold = null;
    await expect(relationshipContent.getByText(summary)).toHaveCount(0);
    await page.evaluate(() => window.h.refresh());
    await expect(relationshipContent.getByText(summary)).toBeVisible();

    await chooseSection("Wishes");
    await page.getByRole("button", { name: "Open Wish: mara shared Wish" }).click();
    const beforeFollow = pause("/api/villages/relationships");
    await page.evaluate(() => window.h.refresh());
    await expect.poll(() => beforeFollow.started).toBeGreaterThan(0);
    const followedRead = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith("/relationships"),
    );
    await page.getByRole("button", { name: "Follow", exact: true }).click();
    await expect(page.getByRole("button", { name: "Following", exact: true })).toHaveAttribute("aria-pressed", "true");
    beforeFollow.gate.resolve();
    await (await followedRead).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    hold = null;
    await expect(page.getByRole("button", { name: "Following", exact: true })).toHaveAttribute("aria-pressed", "true");
    await chooseSection("Overview");
    await chooseSection("Wishes");
    await expect(page.getByRole("button", { name: "← Wishes", exact: true })).toBeVisible();
    for (let attempt = 0; attempt < 2; attempt++) {
      await chooseSection("Overview");
      await page.evaluate(() => window.h.navigateWish());
      if (panelWidth <= 700) await expect(page.getByRole("combobox", { name: "Section" })).toHaveValue("wishes");
      else
        await expect(tabs.getByRole("button", { name: "Wishes", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("button", { name: "← Wishes", exact: true })).toBeVisible();
    }
    await chooseSection("Memories");
    await expect(page.getByText("mara shared Memory", { exact: true })).toBeVisible();
    await openCharacterTools(page);
    await expect(page.getByRole("button", { name: /^(Inspect|Inspect Agenda)$/u, includeHidden: true })).toHaveCount(0);
    const oldMemory = pause("/api/villages/memories/shared/mara");
    await chooseSection("Memories");
    await expect.poll(() => oldMemory.started).toBeGreaterThan(0);
    await page.evaluate(() => {
      window.h.scope("world-b");
      window.h.actor("eli");
    });
    oldMemory.gate.resolve();
    hold = null;
    await chooseSection("Memories");
    await expect(page.getByText("eli shared Memory", { exact: true })).toBeVisible();
    await expect(page.getByText("mara shared Memory", { exact: true })).toHaveCount(0);
    const validation = pause("/api/villages/rooms/active");
    await page.evaluate(() => window.h.validate(true));
    await expect.poll(() => validation.started).toBe(1);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    assert.equal(validation.started, 1, "Focus and visibility reuse the pending Scene validation");
    const finishedValidation = page.waitForResponse((response) => response.url().endsWith("/rooms/active"));
    validation.gate.resolve();
    await (await finishedValidation).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => validation.started).toBe(2);
    hold = null;
    await chooseSection("Relationships");
    const relationships = page.getByRole("region", { name: "Relationships content" });
    await expect(relationships.getByText(agreement, { exact: true })).toBeVisible();
    await expect(relationships.getByText(/PRIVATE/)).toHaveCount(0);
    const nativeAccess = relationships.getByRole("button", { name: "Library · Standing invitation", exact: true });
    await nativeAccess.click();
    assert.equal(await page.evaluate(() => window.h.openedVenue), "known-home");
    for (const card of await relationships.locator("article").all()) {
      assert(
        await card.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
        "Long Unicode terms wrap inside the book",
      );
    }
    await relationships.locator("article").first().scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: resolve(output, `relationships-${width}.png`) });
    await context.close();
  }
});
console.log(
  "UI refresh continuity, state retention, errors and scoped invalidation passed at desktop and phone widths.",
);
