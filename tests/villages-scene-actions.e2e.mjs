import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";
const { authorSceneResponse } = await scenePlaybackFixtures();
import { mockEngineLookups, fulfill, abort } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import {
  snapshot as fixture,
  residents,
  now,
  venueSnapshotFixture,
} from "./fixtures/villages-scene-browser.fixture.mjs";

const browser = await chromium.launch({
  headless: true,
});
await withBrowser(browser, async () => {
  for (const width of [1366, 390, 320]) {
    const snapshot = structuredClone(fixture);
    snapshot.villagers = residents.slice(0, 1);
    snapshot.settings.venues[0].zones = [
      { id: "exterior", name: "Entrance", kind: "exterior", state: {}, seen: true },
      { id: "hall", name: "Common Space", kind: "public", state: {}, seen: true },
    ];
    snapshot.settings.venues[0] = venueSnapshotFixture(snapshot.settings.venues[0]);
    let scene = {
      id: "actions",
      placeId: "mill",
      placeName: "The Mill",
      area: "public",
      zoneId: "hall",
      version: 2,
      sceneRevision: 1,
      status: "active",
      startedAt: now,
      lastActivityAt: now,
      activeIds: ["mara"],
      initialActiveIds: ["mara"],
      participants: [{ characterId: "mara", name: "Mara", doing: "listening" }],
      submissions: [],
      lines: [
        {
          id: "opening",
          kind: "dialogue",
          role: "assistant",
          speakerId: "mara",
          name: "Mara",
          content: "Welcome to the mill.",
          at: now,
          heardBy: ["mara"],
        },
      ],
    };
    let releaseContact,
      heldContact,
      lastContact,
      lastClose,
      moves = 0;
    let staleMove = true;
    let offer, selectedParty;
    const navigation = new Map();
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: width === 390 });
    await mockEngineLookups(context);
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text) => {
            window.sceneReport = text;
          },
        },
      });
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await context.route("http://actions.test/", (route) =>
      fulfill(route, {
        status: 200,
        contentType: "text/html",
        body: `<style>:root{--background:#171b25;--foreground:#f4f0e8;--popover:#252b38;--border:#78859a;--primary:#a7c7ff;--muted-foreground:#c4cbd7;--secondary:#384253}html,body{margin:0;height:100%;background:var(--background);color:var(--foreground);font-family:Arial}marinara-capability-villages{display:block;height:calc(100% - 180px)}</style><header style="height:180px"></header><marinara-capability-villages></marinara-capability-villages><script>document.querySelector('marinara-capability-villages').capabilityProps={}</script>`,
      }),
    );
    await context.route("**/api/villages**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      let value = snapshot;
      if (path.endsWith("/rooms/active") || path.endsWith("/rooms/activity")) value = { session: scene };
      else if (path.endsWith("/offers") && offer) {
        value = {
          offers: [
            {
              token: "a".repeat(64),
              move: { actorId: "mara", zoneId: "hall" },
              terms: "Go to Common Space with Mara",
              canWithdraw: false,
            },
          ],
        };
      } else if (path.endsWith("/room-actions"))
        value = { details: [{ id: "sample", text: "A wooden bench." }], repairs: [] };
      else if (path.endsWith("/rooms/zone")) {
        const body = route.request().postDataJSON();
        if (staleMove || body.expectedSceneRevision !== scene.sceneRevision) {
          staleMove = false;
          return fulfill(route, {
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({ code: "SCENE_STALE", error: "The Scene changed. Review it before moving." }),
          });
        }
        selectedParty = body.companions;
        offer = false;
        moves++;
        scene = {
          ...scene,
          sceneRevision: scene.sceneRevision + 1,
          zoneId: body.zoneId,
          zoneArrivalId: "arrival-move-" + moves,
          lines: [
            ...scene.lines,
            {
              id: "arrival-move-" + moves,
              role: "assistant",
              kind: "narration",
              speakerId: "__venue_scene__",
              name: "Narration",
              content: "You arrive.",
              at: now,
            },
          ],
          area: "outside",
          activeIds: body.zoneId === "hall" ? ["mara"] : [],
          operation: { id: body.operationId, kind: "move", status: "complete", input: { zoneId: body.zoneId } },
        };
        navigation.set(body.operationId, scene.operation);
        if (width === 320) return abort(route, "failed");
        value = { session: scene };
      } else if (path.includes("/operations/")) {
        value = { operation: navigation.get(decodeURIComponent(path.split("/").at(-1))) ?? null };
      } else if (path.endsWith("/operation")) {
        value = { operation: scene.operation ?? null };
      } else if (path.endsWith("/rooms/end")) {
        lastClose = route.request().postDataJSON();
        scene = { ...scene, status: "closed" };
        value = { session: scene, recordEvents: [] };
      } else if (path.endsWith("/rooms/turn")) {
        lastContact = route.request().postDataJSON();
        releaseContact?.();
        await heldContact;
        scene = {
          ...scene,
          sceneRevision: scene.sceneRevision + 1,
          lines: [
            ...scene.lines,
            {
              id: "contact-player",
              role: "user",
              speakerId: "player",
              name: "Player",
              content: lastContact.message,
              at: now,
            },
            {
              id: "contact-answer",
              role: "assistant",
              kind: "narration",
              speakerId: "__venue_scene__",
              name: "Narration",
              content: "No answer.\n\n" + "You wait by the quiet doorway. ".repeat(75),
              heardBy: ["mara"],
              at: now,
            },
          ],
        };
        value = { session: scene, recordEvents: [] };
      }
      await fulfill(route, {
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(authorSceneResponse(value, snapshot.worldScope)),
      });
    });
    await page.goto("http://actions.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    const composer = page.getByRole("textbox", { name: "Message at The Mill" });
    await expect(composer).toBeVisible();
    await composer.fill("Keep this draft");
    await expect(page.getByRole("button", { name: "Start a spinoff", exact: false })).toHaveCount(0);
    const composerBefore = await composer.boundingBox();
    assert.ok(composerBefore && composerBefore.y + composerBefore.height <= 844, "text entry fits the host panel");
    const venueActions = page.getByRole("button", { name: "Venue actions", exact: true });
    await venueActions.click();
    await page.getByRole("menuitem", { name: "Change this place" }).click();
    const roomAction = page.getByRole("dialog", { name: "Change this place" });
    await expect(roomAction.getByRole("combobox", { name: "Target" })).toBeVisible();
    await expect(roomAction.getByRole("option", { name: "A wooden bench." })).toHaveCount(1);
    await roomAction.getByRole("button", { name: "Cancel" }).click();
    await expect(venueActions).toBeFocused();
    assert.equal(lastContact, undefined);
    await venueActions.click();
    await page.getByRole("menuitem", { name: "Approach someone" }).click();
    const approach = page.getByRole("dialog", { name: "Approach someone" });
    await expect(approach.getByRole("textbox", { name: "What do you try?" })).toBeVisible();
    await approach.getByRole("button", { name: "Cancel" }).click();
    await expect(venueActions).toBeFocused();
    assert.equal(lastContact, undefined);
    await venueActions.click();
    await expect(page.getByRole("menuitem", { name: "Start a spinoff", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(composer).toHaveText("Keep this draft");
    assert.deepEqual(
      await composer.boundingBox(),
      composerBefore,
      "opening and closing Scene actions preserves geometry",
    );
    if (process.env.VILLAGES_VISUAL_OUTPUT)
      await page.screenshot({ path: resolve(process.env.VILLAGES_VISUAL_OUTPUT, "scene-actions-" + width + ".png") });
    await expect(page.getByRole("menuitemradio")).toHaveCount(0);
    await expect(composer).toHaveText("Keep this draft");
    let finishContact;
    heldContact = new Promise((done) => {
      finishContact = done;
    });
    const contactStarted = new Promise((done) => {
      releaseContact = done;
    });
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await contactStarted;
    await expect(composer).toBeHidden();
    await expect(page.getByRole("button", { name: "Sending", exact: true })).toBeHidden();
    await expect(page.getByRole("dialog", { name: "Move to Zone" })).toHaveCount(0);
    assert.equal(lastContact.mode, "chat");
    assert.equal(lastContact.contact, undefined);
    finishContact();
    await expect(page.getByRole("region", { name: "Current paragraph" })).toContainText("No answer.");
    const next = page.getByRole("button", { name: "Next paragraph", exact: true });
    await next.click();
    await expect(page.getByRole("region", { name: "Current paragraph" })).toContainText("quiet doorway");
    while ((await next.isVisible()) && (await next.isEnabled())) {
      await expect(page.getByRole("dialog", { name: "Move to Zone" })).toHaveCount(0);
      await expect(composer).toBeHidden();
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeHidden();
      await next.click();
    }
    await expect(page.getByRole("dialog", { name: "Move to Zone" })).toHaveCount(0);
    await expect(composer).toBeEditable();
    const preservedDraft = "Draft survives Zone changes. ".repeat(35);
    await composer.fill(preservedDraft);
    const dockAtBottom = async (selector) => {
      const box = await page.locator(selector).boundingBox();
      assert.ok(box && Math.abs(box.y + box.height - 844) <= 1, "bottommost control has no padding below it");
    };
    await dockAtBottom('[class$="-chat-vn"]');
    if (process.env.VILLAGES_VISUAL_OUTPUT)
      await page.screenshot({ path: resolve(process.env.VILLAGES_VISUAL_OUTPUT, "chat-ready-" + width + ".png") });
    await expect(composer).toHaveText(preservedDraft);
    const picker = page.getByRole("dialog", { name: "Move to Zone" });
    const selectMove = async () => {
      await page.getByRole("button", { name: "Move", exact: true }).click();
      await expect(picker.getByRole("button", { name: "Close Move to Zone" })).toBeFocused();
      assert.ok((await picker.boundingBox()).height < 800, "The route diagram fits the Scene viewport");
      await expect(composer).toHaveText(preservedDraft);
      await dockAtBottom('[class$="-chat-vn"]');
    };
    scene.sceneRevision++;
    const lineCount = scene.lines.length;
    await selectMove();
    if (process.env.VILLAGES_VISUAL_OUTPUT)
      await page.screenshot({ path: resolve(process.env.VILLAGES_VISUAL_OUTPUT, "chat-move-" + width + ".png") });
    await picker.getByRole("button", { name: "Entrance", exact: true }).click();
    await picker.getByRole("button", { name: "Move", exact: true }).click();
    await page.getByRole("button", { name: /^1 Scene error$/ }).click();
    await expect(page.getByText(/Scene changed/).last()).toBeVisible();
    await page.getByRole("button", { name: "Copy error report", exact: true }).click();
    await expect(page.getByText("Error report copied.")).toBeVisible();
    const report = await page.evaluate(() => window.sceneReport);
    assert.match(
      report,
      /Move between Zones\nRequest: POST \/api\/villages\/rooms\/zone\nResult: HTTP 409, SCENE_STALE/,
    );
    assert.doesNotMatch(report, /The Mill|Entrance|Mara|Scene ID|Keep this draft/);
    await page.getByRole("button", { name: "Close Scene errors" }).click();
    assert.equal(moves, 0);
    await selectMove();
    await picker.getByRole("button", { name: "Entrance", exact: true }).click();
    await picker.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Move to Zone" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await expect(composer).toHaveText(preservedDraft);
    assert.equal(moves, 1);
    assert.equal(scene.lines.length, lineCount + moves, "movement appends an arrival without deleting history");
    assert.equal(scene.submissions.length, 0);
    for (const zoneId of ["hall", "exterior", "hall", "exterior"]) {
      await selectMove();
      await picker.getByRole("button", { name: zoneId === "hall" ? "Common Space" : "Entrance", exact: true }).click();
      await picker.getByRole("button", { name: "Move", exact: true }).click();
      await expect(composer).toHaveText(preservedDraft);
      await expect(page.getByRole("dialog", { name: "Move to Zone" })).toHaveCount(0);
      await expect(page.locator('[class$="-chat-cast-person"]')).toHaveCount(zoneId === "hall" ? 1 : 0);
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    }
    assert.equal(moves, 5, "selection immediately navigates repeatedly without Send");
    await expect(composer).toHaveText(preservedDraft);
    assert.ok(await composer.evaluate((field) => field.scrollHeight > field.clientHeight));
    await expect(composer).toHaveCSS("overflow-y", "auto");
    const frame = await page.locator('[class$="-chat-vn"]').boundingBox();
    const row = await page.locator('[class$="-composer-row"]').boundingBox();
    assert.ok(frame && row && frame.width >= row.width - 2, "composer uses full row width");
    assert.equal(await page.locator("[data-scene-scope]").count(), 0);
    offer = true;
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await expect(page.getByRole("region", { name: "Current paragraph" })).toBeVisible();

    await expect(composer).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Move to Zone" })).toHaveCount(0);
    assert.equal(moves, 5);
    assert.equal(scene.lines.length, lineCount + moves);
    await expect(page.getByLabel("Contact Zone")).toHaveCount(0);
    if (process.env.VILLAGES_VISUAL_OUTPUT)
      await page.screenshot({ path: resolve(process.env.VILLAGES_VISUAL_OUTPUT, "scene-actions-" + width + ".png") });
    const together = page.getByRole("button", { name: "Go to Common Space with Mara" });
    await expect(together).toBeEnabled();
    assert((await together.boundingBox()).height >= 44);
    if (width === 390) await together.tap();
    else await together.click();
    await expect(together).toHaveCount(0);
    assert.deepEqual(selectedParty, ["mara"]);
    assert.equal(moves, 6);
    const finalMessage = width === 1366 ? "Goodbye." : "";
    await composer.fill(finalMessage);
    await page.getByRole("button", { name: "Venue actions", exact: true }).click();
    assert.equal(lastClose, undefined, "opening Venue actions does not end the Scene");
    await expect(composer).toHaveText(finalMessage);
    await page.getByRole("menuitem", { name: "Conclude", exact: true }).click();
    await expect(page.getByRole("button", { name: "Return to map", exact: true }).first()).toBeVisible();
    assert.equal(lastClose.message, undefined, "Conclude closes without sending the unfinished draft");
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log(
    "Scene actions browser: freeform input, immediate movement, final-paragraph readiness, busy and stale navigation, draft preservation and provider-free conclusion passed",
  );
});
