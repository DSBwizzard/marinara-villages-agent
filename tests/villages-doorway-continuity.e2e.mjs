import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";
const { authorSceneResponse } = await scenePlaybackFixtures();
import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import { openSceneErrors } from "./fixtures/villages-scene-errors.fixture.mjs";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot as fixture, now, mapImage } from "./fixtures/villages-scene-browser.fixture.mjs";

const browser = await chromium.launch({
  headless: true,
});
await mkdir(".build-tmp/doorway-continuity", { recursive: true });
await withBrowser(browser, async () => {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await mockEngineLookups(page);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const snapshot = structuredClone(fixture);
    let issues = [];
    let summary = { pending: 0, failed: 0, rejected: 1 };
    let mutatingRequests = 0;
    let addressed, called;
    let blockPreflight = false;
    let moves = 0;
    const destination = snapshot.settings.venues.find((venue) => venue.id === "mill").zones[1];
    destination.name = "Workshop";
    destination.kind = "public";
    destination.connectedTo = ["exterior"];
    snapshot.settings.venues.find((v) => v.id === "mill").zones[0].connectedTo = [destination.id];
    const line = (id, kind, speakerId, content, extra = {}) => ({
      id,
      kind,
      speakerId,
      content,
      role: "assistant",
      name: speakerId === "mara" ? "Mara" : "Narration",
      at: now,
      heardBy: speakerId === "mara" ? ["mara"] : [],
      ...extra,
    });
    const session = {
      version: 2,
      id: "doorway-browser",
      placeId: "mill",
      placeName: "The Mill",
      zoneId: "exterior",
      area: "outside",
      status: "active",
      startedAt: now,
      lastActivityAt: now,
      sceneRevision: 2,
      doorwayContacts: [{ characterId: "mara", playerZoneId: "exterior", characterZoneId: destination.id }],
      activeIds: [],
      participants: [{ characterId: "mara", name: "Mara", doing: "Talking" }],
      lines: [
        line("remote", "dialogue", "mara", "One moment, I am inside.", { viaDoorway: true }),
        line("arrival", "narration", "__venue_scene__", "Mara steps into the Exterior to talk with you.", {
          physicalIdsAfter: ["mara"],
        }),
        line("local", "dialogue", "mara", "Good to meet you out here."),
        line("departure", "narration", "__venue_scene__", "Mara steps back inside.", { physicalIdsAfter: [] }),
        line("after", "narration", "__venue_scene__", "You wait in the Exterior."),
      ],
      submissions: [
        {
          mode: "chat",
          id: "join",
          activeIdsAtTurn: [],
          activeIdsAfterTurn: ["mara"],
          replyLineIds: ["remote", "arrival", "local"],
        },
        {
          mode: "chat",
          id: "return",
          activeIdsAtTurn: ["mara"],
          activeIdsAfterTurn: [],
          replyLineIds: ["departure", "after"],
        },
      ],
    };
    await page.route("http://villages.test/", (route) =>
      fulfill(route, {
        status: 200,
        contentType: "text/html",
        body: "<style>:root{--background:#171b25;--foreground:#f4f0e8;--popover:#252b38;--border:#78859a;--primary:#a7c7ff;--muted-foreground:#c4cbd7;--secondary:#384253}html,body{margin:0;height:100%;background:var(--background);color:var(--foreground);font-family:Arial}marinara-capability-villages{display:block;height:100%}</style><marinara-capability-villages></marinara-capability-villages>",
      }),
    );
    await page.route("**/api/villages**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/rooms/zone") && route.request().method() === "POST") {
        assert.equal(route.request().postDataJSON().zoneId, destination.id);
        moves++;
        Object.assign(session, {
          zoneId: destination.id,
          area: "public",
          activeIds: ["mara"],
          zoneArrivalId: "arrival-new-zone",
          sceneRevision: session.sceneRevision + 1,
        });
        session.lines.push({
          id: "arrival-new-zone",
          role: "assistant",
          kind: "narration",
          speakerId: "__venue_scene__",
          name: "Narration",
          content: "You arrive at " + destination.name + ".",
          at: now,
        });
        return fulfill(route, { json: authorSceneResponse({ session }, snapshot.worldScope) });
      }
      if (blockPreflight && path.endsWith("/operation")) {
        blockPreflight = false;
        return fulfill(route, { status: 503, json: { error: "Preflight unavailable." } });
      }
      if (
        path.endsWith("/rooms/turn") &&
        route.request().method() === "POST" &&
        route.request().postDataJSON().sceneAction?.kind === "call"
      ) {
        assert(!called);
        called = route.request().postDataJSON();
        return fulfill(route, { json: authorSceneResponse({ session, recordEvents: [] }, snapshot.worldScope) });
      }
      if (
        path.endsWith("/rooms/turn") &&
        route.request().method() === "POST" &&
        route.request().postDataJSON().sceneAction?.kind === "address"
      ) {
        assert(!addressed);
        addressed = route.request().postDataJSON();
        return fulfill(route, { json: authorSceneResponse({ session, recordEvents: [] }, snapshot.worldScope) });
      }
      if (route.request().method() !== "GET" && /\/(?:turn|generate|interpret|replay)(?:\/|$)/u.test(path))
        mutatingRequests++;
      const value =
        path.endsWith("/rooms/active") || path.endsWith("/rooms/activity")
          ? { session }
          : path.endsWith("/changes")
            ? {
                changes: [],
                notices: [],
                dismissedNoticeIds: [],
                processingSummary: summary,
                unresolved: issues,
                nextCursor: "0",
                hasMore: false,
              }
            : path.endsWith("/town-map")
              ? { image: mapImage }
              : snapshot;
      await fulfill(route, {
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(authorSceneResponse(value, snapshot.worldScope)),
      });
    });
    await page.goto("http://villages.test/");
    // Restoration has its own read deadline; scenario assertions start after that read completes.
    const initialSceneRead = page
      .waitForResponse((response) => new URL(response.url()).pathname.endsWith("/rooms/active"), { timeout: 10_000 })
      .then(async (response) => assert.equal(await response.finished(), null));
    await Promise.all([page.addScriptTag({ path: resolve("packages/villages/client.js") }), initialSceneRead]);
    const chip = page.getByRole("button", { name: "1 Scene error", exact: true });
    await expect(chip).toHaveCount(0);
    const current = page.getByRole("region", { name: "Current paragraph" });
    await expect(current).toContainText("Mara steps back inside");
    await expect(page.locator('[class$="-chat-cast-person"]')).toHaveCount(0);
    issues = [
      {
        submissionId: "later",
        status: "held",
        at: now,
        reason: "The saved reply needs review.",
      },
      {
        submissionId: "pending",
        status: "pending",
        at: now,
        reason: "Applying the saved reply.",
      },
    ];
    summary = { pending: 1, failed: 1, rejected: 1 };
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(chip).toBeVisible();
    const status = await openSceneErrors(page);
    await expect(status.getByRole("group", { name: "Saved reply needs review", exact: true })).toBeVisible();
    await expect(status).not.toContainText(/Applying the saved reply|Scene ID/);
    await expect(status.getByRole("button", { name: "Replay", exact: true })).toHaveCount(0);
    await expect(status.getByRole("button", { name: /Retry/ })).toHaveCount(0);
    await page.screenshot({ path: `.build-tmp/doorway-continuity/errors-${width}.png` });
    issues = [];
    summary = { pending: 0, failed: 0, rejected: 1 };
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(chip).toHaveCount(0);
    // The new Zone has Mara, but the saved end of the old conversation has an empty cast.
    const next = page.getByRole("button", { name: "Next paragraph", exact: true });
    while ((await next.isVisible()) && (await next.isEnabled())) await next.click();
    const composer = page.getByRole("textbox", { name: "Message at The Mill" });
    const recipient = page.getByRole("combobox", { name: "Address your words" });
    await composer.fill("I privately wonder if she can hear me.");
    await expect(recipient).toHaveCount(0);
    await composer.fill('"Can you hear me over there?"');
    const send = page.getByRole("button", { name: "Send", exact: true });
    const direction = "zone:" + destination.id;
    await recipient.selectOption(direction);
    await expect(recipient.locator("option:checked")).toHaveText("Call out to Workshop");
    blockPreflight = true;
    await send.click();
    await expect.poll(() => blockPreflight).toBe(false);
    await expect(send).toBeEnabled();
    await expect(recipient).toHaveValue(direction);
    assert(!called);
    const draftKey = "villages:scene:" + snapshot.worldScope + ":" + session.id;
    const restored = await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? "null"), draftKey);
    assert.equal(restored?.recipient?.zoneId, destination.id, JSON.stringify(restored));
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await expect(current).toBeVisible();
    while ((await next.isVisible()) && (await next.isEnabled())) await next.click();
    await expect(composer).toContainText(restored.text);
    await expect(recipient).toHaveValue(direction);
    await recipient.selectOption("mara");
    await composer.fill('"Still there?"');
    await expect
      .poll(() => page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.recipient, draftKey))
      .toEqual({ kind: "address", actorId: "mara" });
    await recipient.selectOption(direction);
    await send.click();
    await expect.poll(() => called?.sceneAction).toEqual({ kind: "call", zoneId: destination.id });
    assert.equal(called.targetId, "");
    await expect(composer).toBeEnabled();
    await composer.fill('"Can you hear me over there?"');
    await expect(recipient).toHaveValue("");
    await recipient.selectOption("mara");
    await expect(recipient).toHaveValue("mara");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => addressed?.sceneAction).toEqual({ kind: "address", actorId: "mara" });
    assert.equal(addressed.targetId, "mara");
    assert.equal(addressed.message, '"Can you hear me over there?"');
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Move", exact: true })
      .getByRole("button", { name: destination.name, exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "Move", exact: true })
      .getByRole("button", { name: "Move", exact: true })
      .click();
    await expect.poll(() => moves).toBe(1);
    const mara = page.locator('[class$="-chat-cast-person"][data-character-id="mara"]');
    await expect(mara).toBeVisible({ timeout: 3000 });
    await expect(mara).toHaveAttribute("data-position", /left|center|right/);
    await expect(current).not.toContainText("Mara steps back inside");
    await expect(mara).toBeVisible();
    assert.equal(mutatingRequests, 0, "Reading feedback never replays saved work or generates a response");
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Doorway arrival/departure playback and nonempty save feedback passed on desktop and phones.");
});
