import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";
const { authorSceneResponse, fixturePlaybackPage } = await scenePlaybackFixtures();
import { mockEngineLookups, fulfill, abort } from "./fixtures/browser-diagnostics.mjs";
import { openSceneErrors, closeSceneErrors, expectSceneError } from "./fixtures/villages-scene-errors.fixture.mjs";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot, residents, now, venueSnapshotFixture } from "./fixtures/villages-scene-browser.fixture.mjs";

const tag = "marinara-capability-villages";
const browser = await chromium.launch({
  headless: true,
});
await withBrowser(browser, async () => {
  await mkdir(".build-tmp/scene-status", { recursive: true });
  for (const mobile of [false, true]) {
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 620 } : { width: 1440, height: 900 },
      hasTouch: mobile,
    });
    await mockEngineLookups(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text) => {
            window.copiedSceneError = text;
          },
        },
      });
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const fixture = structuredClone(snapshot);
    fixture.settings.venues[0].zones = [
      { id: "exterior", name: "Outside", kind: "exterior", seen: true },
      { id: "hall", name: "Hall", kind: "public", seen: true },
    ];
    fixture.settings.venues[0] = venueSnapshotFixture(fixture.settings.venues[0]);
    const session = {
      version: 1,
      id: "send-recovery",
      placeId: "mill",
      placeName: "The Mill",
      zoneId: "exterior",
      area: "public",
      startedAt: now,
      lastActivityAt: now,
      status: "active",
      sceneRevision: 0,
      activeIds: ["mara"],
      initialActiveIds: ["mara"],
      participants: residents.slice(0, 1).map(({ characterId, name }) => ({ characterId, name, doing: "listening" })),
      lines: [
        {
          id: "opening",
          role: "assistant",
          kind: "dialogue",
          speakerId: "mara",
          name: "Mara",
          content: "Good morning.",
          at: now,
        },
      ],
      submissions: [],
      operation: null,
    };
    let zonePosts = 0;
    let active = true;
    let holdReview = null;
    let failure = null;
    let liveStale = false;
    let loseSuccessResponse = false;
    let hideReads = false;
    let loseOperationRead = false;
    let staleRecovery = null;
    let dropTurn = false;
    let savedChangeRecovery = null;
    let replays = 0;
    const turns = [];
    const reports = [];
    const settingsWrites = [];
    await page.route("**/api/villages**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      let value = fixture;
      if (path.endsWith("/changes/replay")) {
        replays++;
      } else if (path.endsWith("/playback")) {
        const query = new URL(request.url()).searchParams;
        value = fixturePlaybackPage(
          session,
          snapshot.worldScope,
          query.get("cursor") || undefined,
          query.get("first") === "1",
        );
      } else if (path.endsWith("/turn-report")) {
        const { searchParams } = new URL(request.url());
        assert.equal(searchParams.get("scope"), snapshot.worldScope);
        reports.push(searchParams.get("line"));
        value = {
          reference: "c0ffee".repeat(4),
          outcome: "partial",
          lines: 1,
          diagnostic: { rejected: 0, checks: [], parseStatus: "salvaged", replyIssue: "invalid_action_option" },
        };
      } else if (path.endsWith("/history")) {
        value = { scope: snapshot.worldScope, sceneId: session.id, version: "fixture", lines: session.lines };
      } else if (path.endsWith("/connections"))
        value = { systemConnectionId: "", narrationConnectionId: "", imageConnectionId: "" };
      else if (path.endsWith("/rooms/active") || path.endsWith("/rooms/activity")) {
        if (path.endsWith("/rooms/active") && holdReview) {
          const held = holdReview;
          holdReview = null;
          await held;
        }
        if (hideReads) return fulfill(route, { status: 503, json: { error: "Read unavailable" } });
        if (
          path.endsWith("/rooms/active") &&
          session.operation?.attemptId === "failed-attempt" &&
          session.operation.input?.mode === "chat"
        )
          Object.assign(session.operation, { status: "complete", stage: "draft", error: "" });
        value = { session: active ? session : null };
        if (path.endsWith("/rooms/active") && staleRecovery) {
          value = { session: staleRecovery };
          staleRecovery = null;
        }
      } else if (path.endsWith("/changes")) {
        value = {
          changes: [],
          notices: [],
          dismissedNoticeIds: [],
          processingSummary: { pending: 0, failed: 0, rejected: 0 },
          unresolved: [],
          nextCursor: "0",
          hasMore: false,
        };
        if (savedChangeRecovery) {
          value.processingSummary = { pending: 0, failed: 1, rejected: 0 };
          value.unresolved = [savedChangeRecovery];
        }
      } else if (/\/rooms\/[^/]+\/operations?/.test(path)) {
        if (hideReads) return fulfill(route, { status: 503, json: { error: "Read unavailable" } });
        if (loseOperationRead) return fulfill(route, { status: 404, json: { error: "Operation unavailable" } });
        const requested = path.includes("/operations/") ? path.split("/").at(-1) : undefined;
        const published = requested && session.submissions.some(({ id }) => id === requested);
        const original = published ? turns.findLast(({ submissionId }) => submissionId === requested) : undefined;
        value = {
          operation: original
            ? {
                id: requested,
                status: "complete",
                input: null,
                committed: true,
                replyReady: true,
                submittedMessage: original.message,
                submittedComposition: original.composition,
              }
            : !requested || session.operation?.id === requested
              ? session.operation
              : null,
        };
      } else if (/\/rooms\/[^/]+\/recovery$/.test(path)) {
        if (hideReads) return fulfill(route, { status: 503, json: { error: "Read unavailable" } });
        value = { visit: session };
      } else if (path.endsWith("/settings") && request.method() === "PATCH") {
        const input = request.postDataJSON();
        settingsWrites.push(input);
        Object.assign(fixture.settings, input);
        value = fixture;
      } else if (path.endsWith("/rooms/zone")) {
        zonePosts++;
        value = { session };
      } else if (path.endsWith("/rooms/turn") || path.endsWith("/rooms/leave")) {
        const input = request.postDataJSON();
        turns.push(input);
        if (dropTurn) {
          dropTurn = false;
          return abort(route, "failed");
        }
        if (liveStale) {
          liveStale = false;
          session.activeIds = ["eli"];
          session.participants.push({ characterId: "eli", name: "Eli", doing: "Reading" });
          session.currentTime = "Monday, 2 November · 11:57";
          session.sceneRevision++;
          session.lines.push({
            id: "current-presence",
            role: "assistant",
            kind: "narration",
            speakerId: "__venue_scene__",
            content: "Mara is no longer here. Eli is here.",
            at: now,
            physicalIdsAfter: ["eli"],
          });
          return fulfill(route, {
            status: 409,
            json: {
              error: "The situation changed. Your message has not been sent. Review who is here and send again.",
              code: "SCENE_STALE",
            },
          });
        }
        if (failure) {
          const message =
            failure === "native-hold"
              ? "The reply would overcrowd a Zone. Your draft is preserved."
              : failure === "sound"
                ? "The reply used an invalid narrated sound. Your draft is preserved."
                : "Invalid request details";
          session.operation = {
            id: input.submissionId,
            kind: "turn",
            status: "interrupted",
            attemptId: "failed-attempt",
            stage: "turn-reply",
            failureCause: "missing_result",
            error: message,
            input: {
              message: input.message,
              mode: input.mode,
              targetId: input.targetId,
              ...(input.sayLength === undefined ? {} : { sayLength: input.sayLength }),
              ...(input.composition ? { composition: input.composition } : {}),
              ...(input.contact ? { contact: input.contact } : {}),
            },
          };
          const detail = failure;
          failure = null;
          if (detail === "reads") {
            hideReads = true;
            setTimeout(() => {
              hideReads = false;
            }, 1000);
          }
          return fulfill(route, { status: 400, json: { error: message } });
        }
        const beforeSuccess = structuredClone(session);
        session.lines.push(
          {
            id: "player-" + input.submissionId,
            role: "user",
            speakerId: "player",
            name: "You",
            kind: "input",
            content: input.message,
            inputOf: input.submissionId,
            at: now,
          },
          {
            id: "reply-" + input.submissionId,
            role: "assistant",
            speakerId: "mara",
            kind: "dialogue",
            name: "Mara",
            content: "I hear you.",
            at: now,
          },
        );
        session.submissions.push({ mode: "chat", id: input.submissionId });
        session.sceneRevision++;
        session.operation = null;
        if (loseSuccessResponse) {
          if (loseSuccessResponse === "delayed") {
            const completed = structuredClone(session);
            Object.assign(session, beforeSuccess);
            session.operation = {
              id: input.submissionId,
              kind: "turn",
              status: "running",
              stage: "turn-reply",
              attemptId: "late",
            };
            hideReads = true;
            setTimeout(() => {
              hideReads = false;
            }, 2800);
            setTimeout(() => {
              Object.assign(session, completed);
            }, 4500);
          }
          if (loseSuccessResponse === "late") staleRecovery = beforeSuccess;
          if (loseSuccessResponse === "operation") loseOperationRead = true;
          loseSuccessResponse = false;
          return abort(route, "failed");
        }
        value = { session, recordEvents: [] };
      }
      await fulfill(route, { status: 200, json: authorSceneResponse(value, snapshot.worldScope) });
    });
    await page.route("http://scene-send.test/", (route) =>
      fulfill(route, {
        status: 200,
        contentType: "text/html",
        body: `<style>:root{--background:#101726;--foreground:#f2f2f5;--popover:#202938;--border:#4d5870;--primary:#af91eb;--secondary:#303b50;--muted-foreground:#bac4d7}html,body{margin:0;height:100%;font-family:Arial}${tag}{display:block;height:100%}</style><${tag}></${tag}>`,
      }),
    );
    const load = async () => {
      await page.goto("http://scene-send.test/");
      await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    };
    const composer = page.getByRole("textbox", { name: "Message at The Mill" });
    const send = page.getByRole("button", { name: "Send", exact: true });
    {
      const mode = "contact";
      for (const edit of [false, true]) {
        for (const status of ["interrupted", "complete"]) {
          const message = `Saved ${mode} action`;
          const original = {
            message,
            mode,
            targetId: "mara",
            ...(mode === "contact"
              ? {
                  contact: {
                    kind: "call",
                    boundaryZoneId: "interior",
                  },
                }
              : {}),
          };
          session.operation = {
            id: `old-${mode}-${edit}-${status}`,
            kind: "turn",
            status,
            attemptId: "old-attempt",
            error: "Interrupted",
            input: original,
          };
          const before = turns.length;
          await load();
          await expect(composer).toHaveText(message);
          await expect(page.getByText(/Saved Contact action/)).toBeVisible();
          assert.equal(turns.length, before, "restoration never sends a request");
          if (edit) await composer.fill(message + " changed");
          await expect(send).toBeDisabled();
          await page
            .getByRole("button", { name: edit ? "Replace with draft" : "Retry original action", exact: true })
            .click();
          await expect.poll(() => turns.length).toBe(before + 1);
          const sent = turns.at(-1);
          assert.equal(sent.retryOfAttemptId, "old-attempt");
          if (edit) {
            assert.equal(sent.mode, "chat");
            assert.equal(sent.replaceOfOperationId, `old-${mode}-${edit}-${status}`);
            assert.equal(sent.targetId, "");
            assert.equal(sent.contact, undefined);
          } else {
            assert.equal(sent.mode, mode);
            assert.equal(sent.submissionId, `old-${mode}-${edit}-${status}`);
            assert.equal(sent.targetId, "mara");
            assert.deepEqual(sent.contact, original.contact);
          }
          const next = page.getByRole("button", { name: "Next paragraph", exact: true });
          await expect
            .poll(
              async () =>
                ((await next.count()) > 0 && (await next.isEnabled())) ||
                ((await composer.isVisible()) && (await composer.textContent()).trim() === ""),
            )
            .toBe(true);
          while ((await next.count()) > 0 && (await next.isEnabled())) await next.click();
          await expect(composer).toHaveText("");
        }
      }
    }
    session.operation = null;
    await load();
    const callsBeforeReport = turns.length;
    const latestLine = session.lines.at(-1).id;
    await page.getByRole("button", { name: "Report this turn" }).click();
    await page.getByRole("button", { name: "Copy turn report" }).click();
    assert.equal(reports.at(-1), latestLine);
    assert.match(await page.evaluate(() => window.copiedSceneError), /Published with omissions or repairs/);
    assert.match(await page.evaluate(() => window.copiedSceneError), /invalid_action_option/);
    await page.getByRole("button", { name: "Transcript", exact: true }).click();
    const earliestInput = session.lines.find(({ inputOf }) => inputOf);
    await page
      .locator(`[data-line-id="${earliestInput.id}"]`)
      .getByRole("button", { name: "Report this turn" })
      .click();
    await expect.poll(() => reports.at(-1)).toBe(earliestInput.id);
    assert.equal(turns.length, callsBeforeReport);
    await page.getByRole("button", { name: "Close Transcript" }).click();
    await page.getByRole("button", { name: "Move", exact: true }).click();
    const zoneSelect = page.getByRole("dialog", { name: "Move to Zone" });
    session.operation = {
      id: "held-before-move",
      kind: "turn",
      status: "complete",
      attemptId: "held-attempt",
      error: "Interrupted",
      input: {
        message: "Saved call before moving",
        mode: "contact",
        contact: { kind: "call", boundaryZoneId: "hall" },
      },
    };
    await zoneSelect.getByRole("button", { name: "Hall", exact: true }).click();
    await zoneSelect.getByRole("button", { name: "Move", exact: true }).click();
    await expectSceneError(page, "Review the saved action before moving");
    assert.equal(zonePosts, 0, "movement does not replace an unresolved Contact action");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByText(/Saved Contact action/)).toBeVisible();
    await expect(zoneSelect).toHaveCount(0);
    await expect(composer).toBeVisible();
    session.operation = null;
    await page.getByRole("button", { name: "Review latest saved action", exact: true }).click();
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect(zoneSelect).toBeVisible();
    await page.keyboard.press("Escape");
    await composer.fill("My newer unsent draft");
    session.operation = {
      id: "held-old",
      kind: "turn",
      status: "interrupted",
      attemptId: "attempt-one",
      error: "Interrupted",
      input: {
        message: "Earlier saved call",
        mode: "contact",
        targetId: "mara",
        contact: { kind: "call", boundaryZoneId: "interior" },
      },
    };
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByText(/Saved Contact action/)).toBeVisible();
    await expect(composer).toHaveText("My newer unsent draft");
    const beforeConflict = turns.length;
    session.operation = {
      ...session.operation,
      attemptId: "attempt-two",
      input: { ...session.operation.input, message: "A newer saved call" },
    };
    await page.getByRole("button", { name: "Retry original action", exact: true }).click();
    await expectSceneError(page, "The Scene changed during the request.");
    assert.equal(turns.length, beforeConflict, "a newer attempt is never retried silently");
    let releaseReview;
    holdReview = new Promise((resolve) => {
      releaseReview = resolve;
    });
    await page.getByRole("button", { name: "Review latest saved action", exact: true }).click();
    await expect(page.getByRole("button", { name: "Review latest saved action", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Retry original action", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Replace with draft", exact: true })).toHaveCount(0);
    const blockedErrors = await openSceneErrors(page);
    await expect(blockedErrors.getByRole("button", { name: "Retry original message", exact: true })).toHaveCount(0);
    await closeSceneErrors(page);
    releaseReview();
    await expect(page.getByText("A newer saved call", { exact: true })).toBeVisible();
    await expect(composer).toHaveText("My newer unsent draft");
    session.operation = { ...session.operation, attemptId: "attempt-three" };
    await page.getByRole("button", { name: "Replace with draft", exact: true }).click();
    await expectSceneError(page, "The Scene changed during the request.");
    assert.equal(turns.length, beforeConflict, "replacement never adopts a newer attempt");
    session.operation = null;
    await page.getByRole("button", { name: "Review latest saved action", exact: true }).click();
    await expect(page.getByRole("button", { name: "Retry original action", exact: true })).toHaveCount(0);
    await expect(composer).toHaveText("My newer unsent draft");
    assert.equal(turns.length, beforeConflict, "reviewing a completed action does not send");
    session.operation = {
      id: "held-outcome",
      kind: "turn",
      status: "interrupted",
      attemptId: "outcome-attempt",
      error: "Interrupted",
      input: {
        message: "Older saved request",
        mode: "contact",
        targetId: "mara",
        contact: { kind: "call", boundaryZoneId: "interior" },
      },
    };
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByText(/Saved Contact action/)).toBeVisible();
    failure = "native-hold";
    await page.getByRole("button", { name: "Retry original action", exact: true }).click();
    await expect.poll(() => turns.length).toBe(beforeConflict + 1);
    await expect(composer).toHaveText("My newer unsent draft");
    session.operation = null;
    turns.length = 0;
    session.currentTime = "Tuesday, 17 November · 15:52";
    await load();
    await expect(composer).toBeVisible();
    await composer.fill("First line");
    await composer.press("Enter");
    await expect(composer).toHaveText("First line\n");
    assert.equal(turns.length, 0, "Enter is disabled by default");

    failure = "sound";
    await composer.fill("Original draft");
    await send.click();
    await expect(composer).toBeEnabled();
    await expect(composer).toHaveText("Original draft");
    const failurePanel = await openSceneErrors(page);
    const errorChip = page.getByRole("button", { name: "1 Scene error", exact: true });
    await expect(errorChip).toBeVisible();
    const placeBox = await page.locator("." + tag + "-room-place").boundingBox();
    const chipBox = await errorChip.boundingBox();
    const actionsBox = await page.getByRole("button", { name: "Venue actions", exact: true }).boundingBox();
    const panelBox = await failurePanel.boundingBox();
    assert(chipBox.y >= placeBox.y + placeBox.height, "the chip sits below the place and time");
    assert(Math.abs(chipBox.x - placeBox.x) < 1, "the chip stays aligned to the left of the place badge");
    assert(chipBox.x + chipBox.width <= actionsBox.x, "the chip does not cover Venue actions");
    assert(
      panelBox.y > Math.max(placeBox.y + placeBox.height, chipBox.y + chipBox.height),
      "the report opens below the controls",
    );
    assert(panelBox.x >= 0 && panelBox.x + panelBox.width <= page.viewportSize().width, "the report fits the viewport");
    await expect(failurePanel.getByRole("group")).toHaveCount(1);
    await expect(
      failurePanel.getByText("The AI described a sound the game couldn’t place in the Scene.", { exact: true }),
    ).toHaveCount(1);
    const failedMessage = failurePanel.getByRole("group", { name: "Message failed", exact: true });
    await expect(failedMessage.getByRole("button", { name: "Retry original message", exact: true })).toHaveCount(0);
    await expect(failedMessage).toContainText("The AI described a sound the game couldn’t place in the Scene.");
    await expect(failedMessage).not.toContainText("invalid narrated sound");
    await expect(failurePanel).not.toContainText("send-recovery");
    await failurePanel.getByRole("button", { name: "Copy error report", exact: true }).click();
    await expect(failurePanel.getByText("Error report copied.")).toBeVisible();
    const copied = await page.evaluate(() => window.copiedSceneError);
    assert.match(copied, /Send message\nRequest: POST \/api\/villages\/rooms\/turn\nResult: HTTP 400/u);
    assert.match(copied, /Cause: missing_result/u);
    assert.match(copied, /Saved request: unpublished, draft restored/u);
    assert(!copied.includes(turns[0].submissionId));
    assert.doesNotMatch(copied, /send-recovery|failed-attempt|The Mill|Original draft|Original error/u);
    await page.screenshot({ path: `.build-tmp/scene-status/friendly-error-${mobile ? "mobile" : "desktop"}.png` });
    await closeSceneErrors(page);
    assert.equal(turns.length, 1, "no automatic resend");
    await expect(
      page
        .getByText("Original draft", { exact: true })
        .and(page.locator(":not([data-villages-scene-composer], [data-villages-scene-composer] *)")),
    ).toHaveCount(0);
    await composer.fill("Revised draft");
    await send.click();
    await expect(composer).toHaveText("");
    await expect(composer).toBeEnabled();
    assert.equal(turns.length, 2);
    assert.equal(turns[1].replaceOfOperationId, undefined);
    assert.equal(turns[1].retryOfAttemptId, undefined);
    assert.notEqual(turns[1].submissionId, turns[0].submissionId);

    failure = "normal";
    await composer.fill("Same draft");
    await send.click();
    await expect(composer).toHaveText("Same draft");
    await expect(composer).toBeEnabled();
    await page.waitForTimeout(1700);
    assert.equal(turns.length, 3, "recovery waits do not send");
    await send.click();
    const retryNext = page.getByRole("button", { name: "Next paragraph", exact: true });
    await expect
      .poll(
        async () =>
          ((await retryNext.count()) > 0 && (await retryNext.isEnabled())) ||
          ((await composer.isVisible()) && (await composer.textContent()).trim() === ""),
      )
      .toBe(true);
    while ((await retryNext.count()) > 0 && (await retryNext.isEnabled())) await retryNext.click();
    await expect(composer).toHaveText("");
    await expect(composer).toBeEnabled();
    assert.equal(turns[3].message, "Same draft");
    assert.notEqual(turns[3].submissionId, turns[2].submissionId);
    assert.equal(turns[3].retryOfAttemptId, undefined);

    // Reload restores the failed input, but later edits remain in the box.
    failure = "normal";
    await composer.fill("Reload draft");
    await page.getByRole("button", { name: "Do", exact: true }).click();
    await composer.focus();
    await page.keyboard.insertText("I lift the cup.");
    await send.click();
    await expectSceneError(page, "The request contains invalid details.");
    await expect(composer).toContainText("I lift the cup.");
    await expect(composer).toBeEnabled();
    const beforeReload = turns.length;
    await page.evaluate(() => {
      for (const key of Object.keys(sessionStorage))
        if (key.startsWith("villages:scene:")) sessionStorage.removeItem(key);
    });
    await load();
    await expect(composer.locator('[data-scene-mode="say"]')).toHaveText("Reload draft");
    await expect(composer.locator('[data-scene-mode="do"]')).toHaveText("I lift the cup.");
    assert.equal(turns.length, beforeReload);
    await composer.fill("Edited after reload");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(composer).toHaveText("Edited after reload");
    await send.click();
    await expect(composer).toHaveText("");
    await expect(composer).toBeEnabled();

    failure = "reads";
    await composer.fill("Unreadable recovery draft");
    const beforeUnreadable = turns.length;
    await send.click();
    // The preflight is async while the composer still looks enabled. Wait for
    // the failed POST and its recovery UI before testing an explicit resend.
    await expect.poll(() => turns.length).toBe(beforeUnreadable + 1);
    await expectSceneError(page, "The request contains invalid details.");
    await expect(composer).toBeEnabled();
    await expect(composer).toHaveText("Unreadable recovery draft");
    await expect(
      page
        .getByText("Unreadable recovery draft", { exact: true })
        .and(page.locator(":not([data-villages-scene-composer], [data-villages-scene-composer] *)")),
    ).toHaveCount(0);
    await expect.poll(() => hideReads).toBe(false);
    await send.click();
    await expect(composer).toHaveText("");
    await expect(composer).toBeEnabled();
    assert.equal(turns.at(-1).retryOfAttemptId, undefined);

    for (const lost of [true, "late", "operation", "delayed"]) {
      loseSuccessResponse = lost;
      const message = "Successful lost response " + lost;
      await composer.fill(message);
      const beforeLost = turns.length;
      await send.click();
      await expect.poll(() => turns.length).toBe(beforeLost + 1);
      if (lost === "delayed") {
        const chip = page.getByRole("button", { name: /^\d+ Scene errors?$/ });
        await expect(chip).toBeVisible();
        await expect(page.getByRole("button", { name: "Check saved reply", exact: true })).toHaveCount(0);
        const panel = await openSceneErrors(page);
        await expect(panel.getByRole("group", { name: "Reply connection interrupted", exact: true })).toBeVisible();
        const canvas = page.locator(`.${tag}-chat`);
        const screen = page.locator(`.${tag}-room-screen`);
        const canvasBox = await canvas.boundingBox();
        const screenBox = await screen.boundingBox();
        assert.ok(Math.abs(canvasBox.y - screenBox.y) < 2, "recovery never shifts the Scene canvas");
        const inputBox = await page.locator(`.${tag}-chat-vn`).boundingBox();
        assert.ok(
          inputBox.y + inputBox.height <= screenBox.y + screenBox.height + 1,
          "dialogue dock stays inside the visible Scene",
        );
        await page.screenshot({ path: `.build-tmp/scene-status/recovery-${mobile ? "mobile" : "desktop"}.png` });
        await expect(chip).toHaveCount(0, { timeout: 12_000 });
        await page.keyboard.press("Escape");
      }
      // The composer can be idle before read-only recovery joins the saved reply.
      await expect
        .poll(
          () =>
            page.evaluate(() =>
              Object.keys(sessionStorage).some((key) => key.startsWith("villages:scene:") && key.endsWith(":send")),
            ),
          { message: "Recover the dropped reply (" + lost + ")", timeout: 12_000 },
        )
        .toBe(false);
      const next = page.getByRole("button", { name: "Next paragraph", exact: true });
      while ((await next.count()) > 0 && (await next.isEnabled())) await next.click();
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveText("");
      await expect(page.locator("." + tag + "-room-error")).toHaveCount(0);
      assert.equal(turns.length, beforeLost + 1, "recovery never resends a completed turn");
      assert.notEqual(
        turns.at(-1).submissionId,
        turns.at(-2).submissionId,
        "a fresh Send after recovery has a fresh identity (" + (mobile ? "phone" : "desktop") + ", " + lost + ")",
      );
      assert.equal(session.submissions.filter((entry) => entry.id === turns.at(-1).submissionId).length, 1);
      loseOperationRead = false;
    }

    // Reach General settings with no active Scene, then verify persistence.
    active = false;
    await load();
    await page.getByRole("button", { name: "More", exact: true }).click();
    const toggle = page.getByRole("checkbox", { name: "Send on Enter", exact: true });
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(toggle).toBeChecked();
    assert.deepEqual(settingsWrites.at(-1), { sendOnEnter: true });
    await load();
    await page.getByRole("button", { name: "More", exact: true }).click();
    await expect(toggle).toBeChecked();
    active = true;
    await load();
    await expect(composer).toBeVisible();
    await composer.fill("Enabled Enter");
    const beforeEnter = turns.length;
    await composer.press("Shift+Enter");
    await expect(composer).toHaveText("Enabled Enter\n");
    assert.equal(turns.length, beforeEnter);
    await composer.evaluate((input) =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true })),
    );
    assert.equal(turns.length, beforeEnter, "IME composition does not send");
    await composer.press("Enter");
    await expect(composer).toHaveText("");
    await expect(composer).toBeEnabled();
    assert.equal(turns.length, beforeEnter + 1);
    savedChangeRecovery = {
      submissionId: "semantic-failure",
      status: "held",
      at: now,
      reason: "The saved reply needs review.",
    };
    await load();
    await expect(composer).toBeVisible();
    await composer.fill("Keep this draft during recovery");
    const recoveryPanel = await openSceneErrors(page);
    await expect(recoveryPanel.getByRole("button", { name: "Replay", exact: true })).toHaveCount(0);
    await page.screenshot({ path: `.build-tmp/scene-status/held-reply-${mobile ? "mobile" : "desktop"}.png` });
    await closeSceneErrors(page);
    await expect(send).toBeEnabled();
    await expect(composer).toHaveText("Keep this draft during recovery");
    assert.equal(replays, 0, "Viewing a held reply does not replay it");
    savedChangeRecovery = null;
    session.operation = null;
    session.currentTime = "Monday, 2 November · 09:57";
    await load();
    await expect(page.locator(`.${tag}-room-time`)).toHaveText(session.currentTime);
    const liveNext = page.getByRole("button", { name: "Next paragraph", exact: true });
    while ((await liveNext.count()) > 0 && (await liveNext.isEnabled())) await liveNext.click();
    await page.screenshot({ path: `.build-tmp/scene-status/live-initial-${mobile ? "mobile" : "desktop"}.png` });
    await composer.fill("Mara, dinner tomorrow sounds good.");
    const beforeLiveSend = turns.length;
    const acceptedBefore = session.submissions.length;
    liveStale = true;
    await send.click();
    await expect(page.locator(`.${tag}-room-time`)).toHaveText("Monday, 2 November · 11:57");
    while ((await liveNext.count()) > 0 && (await liveNext.isEnabled())) await liveNext.click();
    await expect(composer).toHaveText("Mara, dinner tomorrow sounds good.");
    await expect(send).toBeEnabled();
    await expect(page.locator(`.${tag}-room-time`)).toHaveText("Monday, 2 November · 11:57");
    assert.equal(turns.length, beforeLiveSend + 1, "an audience change never automatically resends");
    assert.equal(session.submissions.length, acceptedBefore, "the stale input never becomes accepted dialogue");
    await page.screenshot({ path: `.build-tmp/scene-status/live-stale-${mobile ? "mobile" : "desktop"}.png` });
    await composer.fill("Hello Eli.");
    await send.click();
    await expect(composer).toHaveText("");
    assert.equal(turns.at(-1).expectedSceneRevision, session.sceneRevision - 1);
    const beforePreflight = turns.length;
    const preflight = Promise.withResolvers();
    await page.route(
      "**/rooms/send-recovery/operation",
      async (route) => {
        await preflight.promise;
        await route.fallback().catch(() => {});
      },
      { times: 1 },
    );
    await composer.fill("Draft with a stalled status read");
    await send.click();
    await expect(composer).toBeHidden();
    await expect(send).toBeEnabled({ timeout: 12_000 });
    await expect(composer).toBeEditable();
    assert.equal(turns.length, beforePreflight, "a timed-out preflight never posts a turn");
    await expect(composer).toHaveText("Draft with a stalled status read");
    preflight.resolve();
    for (const edit of [false, true]) {
      const original = "Unadmitted draft " + edit;
      const beforeDrop = turns.length;
      dropTurn = true;
      await composer.fill(original);
      const staleStatus = Promise.withResolvers();
      if (!edit)
        await page.route(
          "**/rooms/send-recovery/operations/*",
          async (route) => {
            await staleStatus.promise;
            await route.fallback().catch(() => {});
          },
          { times: 1 },
        );
      await send.click();
      await expect.poll(() => turns.length).toBe(beforeDrop + 1);
      const dropped = turns.at(-1).submissionId;
      if (!edit) staleStatus.resolve();
      await expect(composer).toBeEditable({ timeout: 12_000 });
      if (edit) {
        await expect(composer).toHaveText(original);
        await composer.press("End");
        await composer.pressSequentially(" with edits");
        await expect(composer).toHaveText(original + " with edits");
        await load();
      }
      const message = edit ? original + " with edits" : original;
      await expect(composer).toHaveText(message);
      await expect(send).toBeEnabled({ timeout: 12_000 });
      await expect(page.getByRole("button", { name: "Resend", exact: true })).toHaveCount(0);
      await send.click();
      await expect.poll(() => turns.length).toBe(beforeDrop + 2);
      assert.equal(turns.at(-1).submissionId, dropped, "a delayed original can only claim the same submission");
      assert.equal(turns.at(-1).message, message);
      await expect(composer).toHaveText("");
      assert.equal(session.submissions.filter((item) => item.id === dropped).length, 1);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log(
    "Scene send recovery: detailed failures, editable drafts, explicit resends, reloads, lost responses and Enter settings passed on desktop and mobile.",
  );
});
