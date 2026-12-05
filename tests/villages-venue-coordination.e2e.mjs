import { createActivationScope } from "../packages/villages/src/server/adapters/engine/activation-scope.js";
import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";
const { authorSceneResponse } = await scenePlaybackFixtures();
import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot, residents, now, mapImage } from "./fixtures/villages-scene-browser.fixture.mjs";
import { authorSceneFixture, fixtureSceneState } from "./helpers/village-storage.fixture.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";

import { configureVillagesRuntime } from "../packages/villages/src/server/entry/runtime.js";
import {
  coordinateVenue,
  coordinatedCompletion,
  venueCheckpoint,
  operationSummary,
  readVenueOperation,
  assertVenueOwnership,
} from "../packages/villages/src/server/jobs/venue-coordinator.js";

const browser = await chromium.launch({
  headless: true,
});
let record = {
  id: "villages-venue-visit-browser",
  packageId: "villages",
  kind: "venue-visit",
  name: "Visit",
  description: "",
  revision: 1,
  data: {
    version: 5,
    villageSeed: "venue-coordination-browser",
    sceneRevision: 0,
    id: "browser",
    placeId: "mill",
    placeName: "The Mill",
    area: "public",
    status: "active",
    startedAt: now,
    lastActivityAt: now,
    endedAt: "",
    participants: [{ characterId: "mara", name: "Mara", doing: "listening" }],
    activeIds: ["mara"],
    submissions: [],
    lines: [
      {
        id: "opening",
        role: "assistant",
        kind: "dialogue",
        speakerId: "mara",
        name: "Mara",
        content: "Welcome to the mill.",
        at: now,
        heardBy: ["player", "mara"],
      },
    ],
  },
};
const extraRecords = new Map();
const documents = {
  async create(input) {
    const row = { ...structuredClone(input), revision: 1 };
    extraRecords.set(input.id, row);
    return structuredClone(row);
  },
  async getById(_packageId, id) {
    return id === record.id
      ? structuredClone({ ...record, data: authorSceneFixture(extraRecords, record.data) })
      : structuredClone(extraRecords.get(id) ?? null);
  },
  async update(input) {
    if (input.id !== record.id) {
      const old = extraRecords.get(input.id);
      if (old?.revision !== input.expectedRevision) return null;
      const next = { ...old, ...structuredClone(input), revision: old.revision + 1 };
      extraRecords.set(input.id, next);
      return structuredClone(next);
    }
    if (input.expectedRevision !== record.revision) return null;
    const native = { ...record, ...structuredClone(input), revision: record.revision + 1 };
    record = { ...native, data: fixtureSceneState(native.data, extraRecords) };
    return structuredClone(native);
  },
};
const owner = createActivationScope();
const release = owner.run(() =>
  configureVillagesRuntime({
    persistence: { documents },
    logger: { debug() {}, info() {}, warn() {}, error() {}, debugOverride() {} },
  }),
);
let calls = 0,
  held = null,
  started = null,
  holdNext = true;
let disconnectNext = false;
const publicRoom = () => {
  const fields = coerceSession(record.data);
  return { ...fields, operation: operationSummary(record.data.operation) };
};
const errors = [],
  routeErrors = [];
await withBrowser(browser, async () => {
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await mockEngineLookups(context);
    await context.route("http://villages.test/", (route) =>
      fulfill(route, {
        status: 200,
        contentType: "text/html",
        body: "<style>:root{--background:#171b25;--foreground:#f4f0e8;--popover:#252b38;--border:#78859a;--primary:#a7c7ff;--muted-foreground:#c4cbd7;--secondary:#384253}html,body{margin:0;height:100%;background:var(--background);color:var(--foreground);font-family:Arial}marinara-capability-villages{display:block;height:100%}</style><marinara-capability-villages></marinara-capability-villages>",
      }),
    );
    await context.route(
      "**/api/villages**",
      owner.bind(async (route) => {
        const path = new URL(route.request().url()).pathname;
        try {
          let value = { ...snapshot, villagers: residents.slice(0, 1) };
          if (path.endsWith("/rooms/active") || path.endsWith("/rooms/activity")) value = { session: publicRoom() };
          else if (path.endsWith("/town-map")) value = { image: mapImage };
          else if (path.endsWith("/operation")) value = { operation: await readVenueOperation("browser") };
          else if (path.includes("/operations/"))
            value = { operation: await readVenueOperation("browser", decodeURIComponent(path.split("/").at(-1))) };
          else if (path.endsWith("/rooms/turn")) {
            const body = route.request().postDataJSON();
            await coordinateVenue(
              "browser",
              body.submissionId,
              "turn",
              { message: body.message, mode: body.mode, targetId: body.targetId },
              body.expectedSceneRevision,
              body.retryOfAttemptId,
              async () => {
                const answer = await venueCheckpoint("turn-reply", () =>
                  coordinatedCompletion("browser-reply", async () => {
                    calls++;
                    if (holdNext) {
                      holdNext = false;
                      started?.();
                      await new Promise((done) => {
                        held = done;
                      });
                    }
                    if (disconnectNext) {
                      disconnectNext = false;
                      throw new Error("Provider connection interrupted");
                    }
                    return "I heard your new message.";
                  }),
                );
                assertVenueOwnership(record.data);
                record.data.lines.push(
                  {
                    id: body.submissionId + ":player",
                    role: "user",
                    kind: "input",
                    inputOf: body.submissionId,
                    speakerId: "player",
                    name: "Player",
                    content: body.message,
                    at: now,
                    heardBy: [],
                  },
                  {
                    id: body.submissionId + ":reply",
                    role: "assistant",
                    kind: "dialogue",
                    speakerId: "mara",
                    name: "Mara",
                    content: answer,
                    at: now,
                    heardBy: ["player", "mara"],
                  },
                );
                record.data.submissions.push({
                  mode: "chat",
                  id: body.submissionId,
                  message: body.message,
                  targetId: "",
                  at: now,
                  requestFingerprint: memoryHash(["chat", "", null, body.message]),
                  acceptance: { status: "applied", rejected: [] },
                  episodeId: "episode:" + body.submissionId,
                  progressProcessedAt: now,
                  activeIdsAtTurn: ["mara"],
                  activeIdsAfterTurn: ["mara"],
                  replyLineIds: [body.submissionId + ":reply"],
                });
                record.data.sceneRevision++;
              },
              { freshReply: true, replaceOfOperationId: body.replaceOfOperationId },
            );
            value = { session: publicRoom(), recordEvents: [] };
          }
          await fulfill(route, {
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(authorSceneResponse(value, snapshot.worldScope)),
          });
        } catch (error) {
          routeErrors.push(error.message);
          await fulfill(route, {
            status: error.statusCode ?? 502,
            contentType: "application/json",
            body: JSON.stringify({ error: error.message, code: error.code }),
          });
        }
      }),
    );
    const one = await context.newPage(),
      two = await context.newPage();
    for (const page of [one, two]) {
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto("http://villages.test/");
      await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    }
    const composer = (page) => page.getByRole("textbox", { name: "Message at The Mill" });
    const send = (page) => page.getByRole("button", { name: "Send", exact: true });
    const readToComposer = async (page, hasDraft = true) => {
      await expect
        .poll(
          async () => {
            const next = page.getByRole("button", { name: "Next paragraph", exact: true });
            if ((await next.isVisible()) && (await next.count()) > 0 && (await next.isEnabled())) await next.click();
            if (!(await composer(page).isVisible())) return false;
            if (await page.getByRole("button", { name: "Sending", exact: true }).isVisible()) return false;
            return !hasDraft || ((await send(page).isVisible()) && (await send(page).isEnabled()));
          },
          { timeout: 15_000, intervals: [100, 250, 500] },
        )
        .toBe(true);
    };
    await expect(composer(one)).toBeVisible();
    await expect(composer(two)).toBeVisible();
    const admission = new Promise((done) => {
      started = done;
    });
    await composer(one).fill("First tab message");
    await send(one).click();
    let admissionTimer;
    try {
      await Promise.race([
        admission,
        new Promise((_resolve, reject) => {
          admissionTimer = setTimeout(
            () => reject(new Error(`The mock provider was not reached: ${routeErrors.join("; ")}`)),
            10_000,
          );
        }),
      ]);
    } finally {
      clearTimeout(admissionTimer);
    }
    await composer(two).fill("Second tab draft");
    await send(two).click();
    await expect(two.getByText(/This Scene is (?:still )?responding/).first()).toBeVisible();
    await expect(composer(two)).toBeHidden();
    assert.equal(calls, 1);
    held();
    await expect.poll(() => record.data.operation.status).toBe("complete");
    // Completion polling intentionally pauses in hidden tabs. Activate the tab
    // whose preserved draft and refreshed transcript this assertion exercises.
    await two.bringToFront();
    const latest = two.getByRole("region", { name: "Current paragraph", exact: true });
    await expect(latest).toContainText("I heard your new message.", { timeout: 10000 });
    await expect(one.getByRole("button", { name: "Sending", exact: true })).toHaveCount(0);
    await readToComposer(two);
    await expect(composer(two)).toHaveText("Second tab draft");
    assert.equal(calls, 1, "completion polling never resends the second draft");
    await send(two).click();
    await expect.poll(() => record.data.submissions.length).toBe(2);
    await expect.poll(() => record.data.operation.status).toBe("complete");
    await expect(composer(two)).toHaveText("");
    await readToComposer(two, false);
    assert.equal(calls, 2);
    assert.equal(record.data.lines.filter((line) => line.content === "Second tab draft").length, 1);

    // A stale snapshot is refused and replaced before the player explicitly resends.
    record.data.sceneRevision++;
    record.data.lines.push({
      id: "external",
      role: "assistant",
      speakerId: "mara",
      name: "Mara",
      content: "The scene has changed elsewhere.",
      at: now,
      heardBy: ["player", "mara"],
    });
    await composer(two).fill("Review the updated scene");
    await send(two).click();
    await two.getByRole("button", { name: /^1 Scene error$/ }).click();
    await expect(two.getByRole("region", { name: "Scene errors" })).toContainText("The situation changed.");
    await two.getByRole("button", { name: "Close Scene errors" }).click();
    assert.equal(calls, 2);
    await expect(latest).toBeVisible();
    await readToComposer(two);
    await expect(composer(two)).toHaveText("Review the updated scene");
    await send(two).click();
    await expect.poll(() => record.data.submissions.length).toBe(3);
    await expect(composer(two)).toHaveText("");
    await readToComposer(two, false);
    assert.equal(calls, 3);

    const openRecovery = async () => {
      await two.getByRole("button", { name: /^\d+ Scene errors?$/ }).click();
    };
    disconnectNext = true;
    await composer(two).fill("Preserve an interrupted request");
    await send(two).click();
    await openRecovery();
    await expect(two.getByRole("button", { name: "Retry original message" })).toHaveCount(0);
    await expect(composer(two)).toHaveText("Preserve an interrupted request");
    assert.equal(calls, 4);
    await two.reload();
    await two.addScriptTag({ path: resolve("packages/villages/client.js") });
    await openRecovery();
    await expect(two.getByRole("button", { name: "Retry original message" })).toHaveCount(0);
    await expect(composer(two)).toHaveText("Preserve an interrupted request");
    assert.equal(calls, 4, "reload never retries an uncertain paid request");
    await expect(two.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
    await two.getByRole("button", { name: "Close Scene errors" }).click();
    await send(two).click();
    await expect(composer(two)).toHaveText("Preserve an interrupted request");
    await openRecovery();
    await expect(two.getByRole("region", { name: "Scene errors" })).toContainText(
      /still being checked|resolving|checking/i,
    );
    assert.equal(calls, 4, "a second Send cannot buy another reply while the first is unresolved");
    assert.equal(record.data.submissions.length, 3);
    assert.deepEqual(errors, []);
    console.log(
      "villages-venue-coordination browser: busy draft, stale refresh, explicit resend, reload recovery, and cost counts passed",
    );
  } finally {
    release();
    owner.dispose();
  }
});
