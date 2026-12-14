import assert from "node:assert/strict";
import { build } from "../scripts/esbuild.mjs";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";

const built = await build({
  stdin: {
    contents: `
import {createRoot} from 'react-dom/client';
import {StrictMode,useState} from 'react';
import {SceneHistory} from './packages/villages/src/client/features/scenes/SceneHistory.js';
const noop=()=>undefined;
const avatar='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
window.pending=[];
// Deliberately ignore abort: the response guard must also reject late transports.
window.fetch=(url,options)=>new Promise(resolve=>window.pending.push({url,signal:options.signal,
  finish:(value,status=200)=>resolve(new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}}))}));
function Harness(){
  const [sceneId,setScene]=useState('A'),[scope,setScope]=useState('a'.repeat(64)),[shown,setShown]=useState(true);
  const [expected,setExpected]=useState();
  window.historyHarness={setScene,setScope,setShown,setExpected};
  return shown?<SceneHistory historyVersion={expected} sceneId={sceneId} scope={scope} playerName='Player' playerPortrait={{url:avatar+'#player',crop:null}} portraits={{resident:{url:avatar+'#resident',crop:null}}} nameStyle={noop} speechStyle={noop} onClose={()=>setShown(false)}/>:null;
}
const root=createRoot(document.getElementById('root'));
root.render(window.strict?<StrictMode><Harness/></StrictMode>:<Harness/>);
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
await withBrowser(browser, async () => {
  for (const strict of [false, true]) {
    const page = await browser.newPage();
    await page.setContent('<div id="root"></div>');
    await page.evaluate((value) => (window.strict = value), strict);
    await page.addScriptTag({ content: built.outputFiles[0].text });
    const rows = page.locator("div.marinara-capability-villages-chat-vn-text");
    const older = page.getByRole("button", { name: "Older", exact: true, includeHidden: true });
    const newer = page.getByRole("button", { name: "Newer", exact: true, includeHidden: true });
    const version = "1".repeat(64);
    const payload = (start, extra = {}) => ({
      scope: "a".repeat(64),
      sceneId: "A",
      version,
      lines: Array.from({ length: 40 }, (_, index) => ({
        id: "line-" + (start + index),
        role: index === 0 ? "user" : "assistant",
        speakerId: index === 1 ? "resident" : "__venue_scene__",
        kind: index === 1 ? "dialogue" : "narration",
        name: index === 1 ? "Resident" : "",
        content: "Exact paragraph " + (start + index),
      })),
      ...extra,
    });
    let delivered = 0;
    const pending = async () => {
      await expect.poll(() => page.evaluate(() => window.pending.length)).toBeGreaterThan(delivered);
      const index = await page.evaluate(() => window.pending.length - 1);
      delivered = index + 1;
      return index;
    };
    const reopen = async () => {
      await page.getByRole("button", { name: "Close Transcript", exact: true }).click();
      await page.evaluate(() => window.historyHarness.setShown(true));
    };
    const finish = (index, value, status = 200) =>
      page.evaluate(({ index, value, status }) => window.pending[index].finish(value, status), {
        index,
        value,
        status,
      });
    const first = await pending();
    await expect(page.getByRole("button", { name: "Close Transcript", exact: true })).toBeEnabled();
    const initial = payload(80, { olderCursor: "older-80" });
    Object.assign(initial.lines[1], {
      kind: "whisper",
      targetId: "player",
      content: "“Open it.” She folds the note. “Keep it here.”",
    });
    await finish(first, initial);
    await expect(rows).toHaveCount(40);
    await expect(rows.first()).toContainText("Exact paragraph 80");
    const whisper = page.locator('[data-line-id="line-81"]');
    await expect(whisper).toHaveAttribute("data-delivery", "whisper");
    await expect(whisper.locator("[data-scene-direction]")).toHaveText("She folds the note.");
    await expect(whisper).toContainText("to you");
    await expect(page.getByRole("button", { name: "Refresh", exact: true })).toHaveCount(0);
    await expect(page.locator(".marinara-capability-villages-chat-vn-portrait img")).toHaveCount(2);
    await expect(page.locator(".marinara-capability-villages-chat-vn-portrait img").first()).toHaveAttribute(
      "src",
      /#player$/u,
    );
    await expect(page.locator(".marinara-capability-villages-chat-vn-portrait img").last()).toHaveAttribute(
      "src",
      /#resident$/u,
    );
    await expect(newer).toBeDisabled();
    await older.click();
    const second = await pending();
    assert.match(await page.evaluate((i) => window.pending[i].url, second), /cursor=older-80/);
    await finish(second, payload(40, { olderCursor: "older-40", newerCursor: "newer-80" }));
    await expect(rows).toHaveCount(40);
    await expect(rows.first()).toContainText("Exact paragraph 40");
    await expect(page.getByText("Exact paragraph 119", { exact: true })).toHaveCount(0);
    await newer.click();
    await finish(await pending(), payload(80, { olderCursor: "older-80" }));
    await expect(rows.first()).toContainText("Exact paragraph 80");
    await reopen();
    await finish(await pending(), payload(81, { version: "2".repeat(64), olderCursor: "older-81" }));
    await expect(rows.last()).toContainText("Exact paragraph 120");

    await older.click();
    await finish(await pending(), payload(0, { version: "3".repeat(64) }));
    await expect(page.getByRole("region", { name: "Scene errors", exact: true })).toContainText(
      "Scene history changed",
    );
    await expect(rows.first()).toContainText("Exact paragraph 81");
    await reopen();
    await finish(await pending(), { error: "History temporarily unavailable" }, 503);
    await expect(page.getByRole("region", { name: "Scene errors", exact: true })).toContainText(
      "The game couldn’t load the Scene history.",
    );
    await reopen();
    await finish(await pending(), payload(120, { version: "2".repeat(64), olderCursor: "older-120" }));
    await expect(rows.first()).toContainText("Exact paragraph 120");
    await expect(page.getByRole("region", { name: "Scene errors", exact: true })).toHaveCount(0);

    await page.evaluate(() => window.historyHarness.setExpected("1".repeat(64)));
    await finish(await pending(), payload(500, { version: "3".repeat(64) }));
    await expect(page.getByRole("region", { name: "Scene errors", exact: true })).toContainText(
      "Scene history changed",
    );
    await expect(rows).toHaveCount(0);
    await page.evaluate(() => window.historyHarness.setExpected(undefined));
    await finish(await pending(), payload(120, { version: "2".repeat(64), olderCursor: "older-120" }));
    await older.click();
    const staleScene = await pending();
    await page.evaluate(() => window.historyHarness.setScene("B"));
    const freshScene = await pending();
    assert(await page.evaluate((i) => window.pending[i].signal.aborted, staleScene));
    await expect(rows).toHaveCount(0);
    await finish(freshScene, payload(200, { sceneId: "B" }));
    await expect(rows.first()).toContainText("Exact paragraph 200");
    await finish(staleScene, payload(0));
    await expect(rows.first()).toContainText("Exact paragraph 200");

    await page.evaluate(() => window.historyHarness.setScope("b".repeat(64)));
    const staleScope = await pending();
    await expect(rows).toHaveCount(0);
    await page.evaluate(() => window.historyHarness.setScope("c".repeat(64)));
    const freshScope = await pending();
    await finish(freshScope, payload(300, { sceneId: "B", scope: "c".repeat(64), olderCursor: "older-300" }));
    await finish(staleScope, payload(0, { sceneId: "B", scope: "b".repeat(64) }));
    await expect(rows.first()).toContainText("Exact paragraph 300");
    assert(await page.evaluate((i) => window.pending[i].signal.aborted, staleScope));

    await older.click();
    const unmounted = await pending();
    await page.getByRole("button", { name: "Close Transcript", exact: true }).click();
    await expect(rows).toHaveCount(0);
    assert(await page.evaluate((i) => window.pending[i].signal.aborted, unmounted));
    await finish(unmounted, payload(0, { sceneId: "B", scope: "c".repeat(64) }));
    await expect(rows).toHaveCount(0);
    await page.close();
    console.log(
      `Scene History: bounded pages, refresh, stale Scene/world/aborted responses and unmount; StrictMode=${strict}.`,
    );
  }
});
