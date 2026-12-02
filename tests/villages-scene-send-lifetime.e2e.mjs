import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { build } from "../scripts/esbuild.mjs";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot } from "./fixtures/villages-scene-browser.fixture.mjs";
import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";
const { authorSceneResponse } = await scenePlaybackFixtures();
const encode = (value) => JSON.stringify(authorSceneResponse(value, snapshot.worldScope));
const bundle = await build({
  stdin: {
    contents: `
import {createRoot} from 'react-dom/client';
import {StrictMode,useEffect,useRef,useState} from 'react';
import {useSceneRecord} from './packages/villages/src/client/features/scenes/useSceneRecord.js';
import {useSendRoom} from './packages/villages/src/client/features/scenes/actions.js';
import {authorSceneView} from './tests/helpers/scene-playback.fixture.ts';
const noop=()=>{};
function scene(id){return authorSceneView({id,version:1,sceneRevision:0,placeId:'mill',placeName:id,zoneId:'exterior',area:'public',
status:'active',startedAt:'2026-10-07T00:00:00Z',lastActivityAt:'2026-10-07T00:00:00Z',endedAt:'',participants:[],activeIds:[],lines:[],submissions:[]},window.snapshot?.worldScope??window.loadedSnapshot.worldScope);}
function Harness(){
 const [room,setRoom]=useSceneRecord();
 const [draft,setDraft]=useState('A draft'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[ended,setEnded]=useState(false);
 const [screen,setScreen]=useState('room'),[snapshot,setSnapshot]=useState(window.snapshot);
 const [contactRecovery,setContactRecovery]=useState(null);
 const inFlight=useRef(false),submission=useRef(null),completion=useRef(null),events=useRef(new Set()),editVersion=useRef(0),draftParts=useRef(null);
 const {sendRoom:send,replyPending}=useSendRoom({room,roomBusy:busy,roomDraft:draft,roomDraftParts:draftParts,roomEnded:ended,contactRecovery,setContactRecovery,composerEditVersionRef:editVersion,
 snapshot,roomCompletionRef:completion,roomSendInFlightRef:inFlight,roomSubmissionIdRef:submission,seenRoomEventIdsRef:events,
 loadSnapshot:async()=>{window.loads++},receiveRoomRecordEvents:noop,setLastSceneEnding:noop,setRoom,setRoomBusy:setBusy,
 setRoomDraft:setDraft,setRoomEnded:setEnded,setRoomError:setError,setRoomGreetingNotice:noop,setRoomNotices:noop,
 setRoomOpen:noop,setScreen});
 useEffect(()=>setRoom(scene('A')),[]);
 window.h={send:()=>{const promise=send();(window.promises??=[]).push(promise);return promise},setRoom,setDraft:value=>{editVersion.current++;submission.current=null;setDraft(value)},setBusy,setSnapshot,scene,inFlight,submission,completion,
 select:(id='B',newOwner=false)=>{setRoom(scene(id));setDraft(id+' draft');if(newOwner){setBusy(true);inFlight.current=true;submission.current=id+' submission';completion.current={roomId:id,submissionId:id+' submission'}}}};
 return <pre id='state'>{JSON.stringify({id:room?.id,revision:room?.sceneRevision,operation:room?.operation,draft,busy,error,screen,founded:snapshot?.isFounded,ended,replyPending})}</pre>;
}
const root=createRoot(document.getElementById('root'));window.loads=0;window.unmount=()=>root.render(null);root.render(window.strict?<StrictMode><Harness/></StrictMode>:<Harness/>);
`,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  jsx: "automatic",
});

const browser = await chromium.launch({
  headless: true,
  args: ["--log-file=" + resolve(".build-tmp/scene-send-lifetime-chromium.log")],
});
function scene(id, submissions = []) {
  return {
    id,
    version: 2,
    sceneRevision: 2,
    placeId: "mill",
    placeName: id,
    zoneId: "exterior",
    area: "public",
    status: "active",
    startedAt: "2026-10-07T00:00:00Z",
    lastActivityAt: "2026-10-07T00:00:00Z",
    endedAt: "",
    participants: [],
    activeIds: [],
    lines: [],
    submissions,
  };
}
async function mount({
  width,
  strict,
  hold = "turn",
  rejectTurn = false,
  archive = false,
  close = false,
  missingClosed = false,
  hydrate = false,
  learnedRecovery = "",
}) {
  const page = await browser.newPage({ viewport: { width, height: 900 } }),
    requests = [],
    held = [],
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mockEngineLookups(page);
  const submissions = new Map();
  let holdB = false;
  let activeReads = 0;
  await page.route("http://send-hooks.test/", (route) =>
    fulfill(route, { status: 200, contentType: "text/html", body: '<div id="root"></div>' }),
  );
  await page.route("**/api/villages**", (route) => {
    const path = new URL(route.request().url()).pathname,
      body = route.request().postDataJSON();
    const id = body?.sessionId ?? /\/rooms\/([^/]+)\//.exec(path)?.[1] ?? "A";
    if (path.endsWith("/turn")) submissions.set(id, body.submissionId);
    requests.push({ path, id, body });
    const kind = path.endsWith("/turn")
      ? "turn"
      : path.endsWith("/operation")
        ? "operation"
        : path.includes("/operations/")
          ? "recovery-operation"
          : path.endsWith("/active")
            ? "active"
            : path.endsWith("/recovery")
              ? "archive"
              : "unknown";
    if ((id === "A" && kind === hold) || (id === "B" && kind === "turn" && holdB)) {
      held.push({ route, id, kind });
      return;
    }
    if (kind === "turn" && rejectTurn)
      return fulfill(route, {
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({ error: "Synthetic lost reply" }),
      });
    if (learnedRecovery && kind === "active") {
      activeReads++;
      if (activeReads > 1 && learnedRecovery === "unavailable")
        return fulfill(route, {
          status: 502,
          contentType: "application/json",
          body: '{"error":"Synthetic read failure"}',
        });
      return fulfill(route, {
        status: 200,
        contentType: "application/json",
        body: encode({ session: { ...scene(id), sceneRevision: activeReads === 1 ? 10 : 2 } }),
      });
    }
    if (learnedRecovery && kind === "archive")
      return fulfill(route, {
        status: 200,
        contentType: "application/json",
        body: encode({
          visit: {
            ...scene(id, learnedRecovery === "recovered-older" ? [{ id: submissions.get(id) }] : []),
            status: learnedRecovery === "recovered-older" ? "closed" : "active",
          },
        }),
      });
    const saved = scene(id, [{ id: submissions.get(id) ?? "saved", at: "2026-10-07T00:00:00Z" }]);
    if (close) saved.status = "closed";
    const answer =
      kind === "turn"
        ? { session: saved, recordEvents: [], verdict: { reason: id + " accepted" }, action: null }
        : kind === "operation" || kind === "recovery-operation"
          ? { operation: null }
          : kind === "active"
            ? { session: archive ? null : missingClosed ? { ...saved, status: "closed", submissions: [] } : saved }
            : kind === "archive"
              ? { visit: missingClosed ? { ...saved, status: "closed" } : saved }
              : {};
    return fulfill(route, { status: 200, contentType: "application/json", body: encode(answer) });
  });
  await page.goto("http://send-hooks.test/");
  await page.evaluate(
    (value) => {
      window.snapshot = value.hydrate ? null : value.snapshot;
      window.loadedSnapshot = value.snapshot;
      window.strict = value.strict;
    },
    { snapshot: structuredClone(snapshot), strict, hydrate },
  );
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const state = () => page.locator("#state").textContent().then(JSON.parse),
    refs = () =>
      page.evaluate(() => ({
        flight: window.h.inFlight.current,
        submission: window.h.submission.current,
        completion: window.h.completion.current,
      }));
  await expect(page.locator("#state")).toContainText('"id":"A"');
  const send = async () => {
    const index = await page.evaluate(() => {
      const index = window.promises?.length ?? 0;
      window.h.send();
      return index;
    });
    return index;
  };
  const settle = (index) => page.evaluate((index) => window.promises[index], index);
  const release = async (id = "A", status = 200, operation) => {
    const at = held.findIndex((item) => item.id === id);
    assert(at >= 0);
    const item = held.splice(at, 1)[0],
      saved = scene(id, [{ id: submissions.get(id) ?? "saved", at: "2026-10-07T00:00:00Z" }]);
    if (close) saved.status = "closed";
    const body =
      status !== 200
        ? { error: "Synthetic retired error" }
        : item.kind === "turn"
          ? { session: saved, recordEvents: [], verdict: { reason: id + " accepted" }, action: null }
          : item.kind === "active"
            ? { session: archive ? null : saved }
            : item.kind === "archive"
              ? { visit: missingClosed ? { ...saved, status: "closed" } : saved }
              : { operation };
    await fulfill(item.route, { status, contentType: "application/json", body: encode(body) });
  };
  return {
    page,
    requests,
    held,
    errors,
    state,
    refs,
    send,
    settle,
    release,
    holdB() {
      holdB = true;
    },
  };
}
await withBrowser(browser, async () => {
  // Hook state is viewport-independent; packaged layout suites retain desktop/phone coverage.
  for (const width of [1366])
    for (const strict of [false, true]) {
      const exact = await mount({ width, strict, hold: "none" });
      try {
        const draft = "  *A private thought.* I ask, ‘Why?’\n  🪑  ";
        await exact.page.evaluate((value) => window.h.setDraft(value), draft);
        await expect.poll(async () => (await exact.state()).draft).toBe(draft);
        await exact.settle(await exact.send());
        assert.equal(
          exact.requests.find((row) => row.path.endsWith("/turn")).body.message,
          draft,
          "the mounted composer sends the exact original submission",
        );
        assert.equal((await exact.state()).draft, "");
        const count = exact.requests.length;
        await exact.page.evaluate(() => window.h.setDraft(" \n\t "));
        await expect.poll(async () => (await exact.state()).draft).toBe(" \n\t ");
        await exact.settle(await exact.send());
        assert.equal(exact.requests.length, count, "a blank draft cannot start preflight or a provider request");
        assert.deepEqual(exact.errors, []);
      } finally {
        await exact.page.close();
      }
      for (const stage of ["operation", "turn", "recovery-operation", "active", "archive"]) {
        const f = await mount({
          width,
          strict,
          hold: stage,
          rejectTurn: stage.startsWith("recovery") || stage === "active" || stage === "archive",
          archive: stage === "archive",
        });
        try {
          const pending = await f.send();
          await expect.poll(() => f.held.length).toBe(1);
          const count = f.requests.length;
          await f.page.evaluate(() => window.h.select("B", true));
          await expect(f.page.locator("#state")).toContainText('"id":"B"');
          await f.release();
          await f.settle(pending);
          const state = await f.state();
          assert.equal(state.id, "B");
          assert.equal(state.draft, "B draft");
          assert.equal(state.busy, true);
          assert.equal(state.error, "");
          assert.deepEqual(await f.refs(), {
            flight: true,
            submission: "B submission",
            completion: { roomId: "B", submissionId: "B submission" },
          });
          assert.equal(f.requests.length, count, "retired continuation must not begin another request");
          assert.deepEqual(f.errors, []);
        } finally {
          await f.page.close();
        }
      }
      for (const stage of ["operation", "turn"]) {
        const f = await mount({ width, strict, hold: stage });
        try {
          const old = await f.send();
          await expect.poll(() => f.held.length).toBe(1);
          await f.page.evaluate(() => window.h.select());
          await expect(f.page.locator("#state")).toContainText('"id":"B"');
          f.holdB();
          const current = await f.send();
          await expect.poll(() => f.held.length).toBe(2);
          await expect(f.page.locator("#state")).toContainText('"busy":true');
          const before = await f.refs();
          await f.release("A", 502);
          await f.settle(old);
          assert.equal((await f.state()).id, "B");
          assert.equal((await f.state()).busy, true);
          assert.deepEqual(await f.refs(), before);
          await f.release("B");
          await f.settle(current);
          assert.equal((await f.state()).id, "B");
          assert.equal((await f.state()).busy, false);
          assert.equal(f.requests.filter((row) => row.id === "B" && row.path.endsWith("/turn")).length, 1);
          assert.deepEqual(f.errors, []);
        } finally {
          await f.page.close();
        }
      }
      for (const revision of [0, 17]) {
        const refreshed = await mount({ width, strict, hold: "operation" });
        try {
          const pending = await refreshed.send();
          await expect.poll(() => refreshed.held.length).toBe(1);
          await refreshed.page.evaluate(
            (revision) =>
              window.h.setRoom({
                ...window.h.scene("A"),
                sceneRevision: revision,
                operation: { id: "newer", kind: "turn", attemptId: "newer-attempt", status: "complete" },
              }),
            revision,
          );
          await expect(refreshed.page.locator("#state")).toContainText('"id":"newer"');
          await refreshed.release("A", 200, {
            id: "older",
            kind: "turn",
            attemptId: "older-attempt",
            status: "running",
            input: { message: "Other tab message", mode: "chat", targetId: "" },
          });
          await refreshed.settle(pending);
          const state = await refreshed.state();
          assert.equal(state.revision, revision);
          assert.equal(state.operation.id, "newer", "a delayed preflight cannot replace refreshed authority");
          assert.equal(state.operation.status, "complete");
          assert.equal(state.draft, "A draft");
          assert.equal(state.busy, false);
          assert.equal(refreshed.requests.filter((row) => row.path.endsWith("/turn")).length, 0);
          assert.deepEqual(refreshed.errors, []);
        } finally {
          await refreshed.page.close();
        }
      }
      const callback = await mount({ width, strict, hold: "unused" });
      try {
        await callback.page.evaluate(() => {
          window.oldSend = window.h.send;
          window.h.select();
        });
        await expect(callback.page.locator("#state")).toContainText('"id":"B"');
        await callback.page.evaluate(() => window.h.select("A"));
        await expect(callback.page.locator("#state")).toContainText('"id":"A"');
        await callback.page.evaluate(() => window.oldSend());
        assert.equal(callback.requests.length, 0, "retained callback cannot join a later same-ID selection");
        const pending = await callback.send();
        await callback.settle(pending);
        assert.equal((await callback.state()).busy, false);
        assert.equal(callback.requests.filter((row) => row.path.endsWith("/turn")).length, 1);
        assert.equal(callback.requests.filter((row) => row.path.endsWith("/activity")).length, 0);
      } finally {
        await callback.page.close();
      }
      for (const retirement of ["reset", "unmount"]) {
        const f = await mount({ width, strict, hold: "operation" });
        try {
          const pending = await f.send();
          await expect.poll(() => f.held.length).toBe(1);
          if (retirement === "unmount") await f.page.evaluate(() => window.unmount());
          else {
            await f.page.evaluate(() => window.h.setSnapshot({ ...window.snapshot, isFounded: false }));
            await expect(f.page.locator("#state")).toContainText('"founded":false');
            await f.page.evaluate(() => {
              window.h.setSnapshot(window.snapshot);
              window.h.setRoom({ ...window.h.scene("A"), sceneRevision: 17 });
              window.h.setDraft("Fresh A draft");
            });
            await expect(f.page.locator("#state")).toContainText('"revision":17');
          }
          await f.release();
          await f.settle(pending);
          assert.equal(f.requests.length, 1, "retired preflight admits no turn");
          if (retirement === "reset") {
            assert.equal((await f.state()).revision, 17);
            assert.equal((await f.state()).draft, "Fresh A draft");
          }
          assert.deepEqual(f.errors, []);
        } finally {
          await f.page.close();
        }
      }
      for (const close of [false, true]) {
        const f = await mount({ width, strict, hold: "turn", close });
        try {
          const pending = await f.send();
          await expect.poll(() => f.held.length).toBe(1);
          await f.page.evaluate(() => {
            window.h.setRoom({ ...window.h.scene("A"), sceneRevision: 10 });
            window.h.setDraft("New same-Scene draft");
          });
          await expect(f.page.locator("#state")).toContainText('"revision":10');
          await f.release();
          await f.settle(pending);
          assert.equal((await f.state()).revision, 10, "same-Scene revision reducer remains authoritative");
          assert.equal((await f.state()).draft, "New same-Scene draft");
          assert.equal((await f.state()).busy, false);
          assert.equal((await f.refs()).flight, false);
          if (close) {
            assert.equal((await f.state()).ended, true);
            assert.equal((await f.refs()).completion.roomId, "A");
          } else assert.equal((await f.refs()).completion, null);
          assert.deepEqual(f.errors, []);
        } finally {
          await f.page.close();
        }
      }
      const closedRecovery = await mount({ width, strict, hold: "archive", rejectTurn: true, missingClosed: true });
      try {
        const pending = await closedRecovery.send();
        await expect.poll(() => closedRecovery.held.length).toBe(1);
        await closedRecovery.settle(pending);
        assert.equal((await closedRecovery.state()).replyPending, true);
        assert.equal((await closedRecovery.refs()).completion.roomId, "A");
        await closedRecovery.release();
        await expect.poll(async () => (await closedRecovery.state()).ended).toBe(true);
        assert.equal((await closedRecovery.state()).id, "A");
        assert.equal(
          (await closedRecovery.state()).ended,
          true,
          "intermediate closed lookup must not retire its own successful recovery",
        );
        assert.equal((await closedRecovery.state()).busy, false);
        assert.equal((await closedRecovery.refs()).flight, false);
        assert.equal((await closedRecovery.refs()).completion.roomId, "A");
        assert.deepEqual(closedRecovery.errors, []);
      } finally {
        await closedRecovery.page.close();
      }
      const hydrated = await mount({ width, strict, hold: "turn", hydrate: true });
      try {
        const pending = await hydrated.send();
        await expect.poll(() => hydrated.held.length).toBe(1);
        await hydrated.page.evaluate(() => window.h.setSnapshot(window.loadedSnapshot));
        await expect(hydrated.page.locator("#state")).toContainText('"founded":true');
        await hydrated.release();
        await hydrated.settle(pending);
        assert.equal((await hydrated.state()).revision, 2, "initial snapshot hydration is not an observed reset");
        assert.equal((await hydrated.state()).busy, false);
        assert.equal((await hydrated.refs()).flight, false);
        assert.deepEqual(hydrated.errors, []);
      } finally {
        await hydrated.page.close();
      }
      for (const learnedRecovery of ["older", "unavailable", "recovered-older"]) {
        const learned = await mount({ width, strict, hold: "none", rejectTurn: true, learnedRecovery });
        try {
          const pending = await learned.send();
          await learned.settle(pending);
          await expect.poll(async () => (await learned.state()).revision).toBe(10);
          const activeReads = () => learned.requests.filter((row) => row.path.endsWith("/active")).length;
          const previousReads = activeReads();
          await learned.page.evaluate(() => window.dispatchEvent(new Event("online")));
          await expect.poll(activeReads).toBeGreaterThan(previousReads);
          assert.equal((await learned.state()).revision, 10, "recovery retains its highest observed Scene revision");
          assert.equal((await learned.state()).busy, false);
          assert.equal((await learned.refs()).flight, false);
          assert.equal((await learned.state()).draft, "A draft", "an unconfirmed outcome restores the sent text");
          assert.equal(learned.requests.filter((row) => row.path.endsWith("/turn")).length, 1);
          assert.deepEqual(learned.errors, []);
        } finally {
          await learned.page.close();
        }
      }
      const duplicate = await mount({ width, strict, hold: "operation" });
      try {
        await duplicate.page.evaluate(() => {
          window.h.send();
          window.h.send();
          window.h.send();
        });
        await expect.poll(() => duplicate.held.length).toBe(1);
        assert.equal(duplicate.requests.length, 1);
        await duplicate.release();
        await duplicate.settle(0);
        assert.equal(duplicate.requests.filter((row) => row.path.endsWith("/turn")).length, 1);
        assert.equal((await duplicate.state()).busy, false);
        assert.deepEqual(duplicate.errors, []);
      } finally {
        await duplicate.page.close();
      }
    }
  console.log(
    "PASS mocked mounted Scene sends: selection tokens, preflight/recovery fences, independent pending owners, reset/disposal and ordinary admission",
  );
});
