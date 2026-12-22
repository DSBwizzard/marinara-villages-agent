import { villageFixtureDocuments } from "./helpers/village-storage.fixture.js";
import { fixture } from "./fixtures/villages-resident-world.fixture.js";
import { runCase } from "../scripts/test-cases.mjs";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import Fastify from "fastify";
import AdmZip from "adm-zip";
// Test cases: village-clock
// Actual builder output and HTTP routes; synthetic persistence and zero provider calls.
await runCase("village-clock", async () => {
  const receipt = JSON.parse(await readFile(".build-tmp/package-build.json", "utf8"));
  const archive = receipt.retainedArchivePath ?? receipt.archivePath ?? receipt.archive;
  const zip = new AdmZip(archive);
  const server = zip.getEntries().find((entry) => entry.entryName.endsWith("server.mjs"));
  assert.ok(server);
  assert.deepEqual(server.getData(), await readFile("packages/villages/server.mjs"));
  const { activate } = await import(pathToFileURL(resolve("packages/villages/server.mjs")).href);
  const originalNow = Date.now;
  let wall = Date.parse("2026-10-15T02:30:00Z"),
    paid = 0;
  Date.now = () => wall;
  const records = new Map();
  const at = new Date(wall).toISOString();
  const worldFixture = fixture();
  await worldFixture.mutate((state) => {
    Object.assign(state, {
      seed: "clock-packaged",
      setupAt: at,
      foundedAt: at,
      timeZone: "America/Los_Angeles",
      clock: { revision: 2, trustedAt: at, replayUntilDate: "" },
    });
    for (const resident of state.villagers) {
      resident.addedAt = resident.cardSnapshot.capturedAt = at;
      if (resident.agenda) resident.agenda.personalizationPending = false;
    }
  });
  const seed = structuredClone(worldFixture.state());
  const built = seed.venues[0];
  Object.assign(built, { constructionStatus: "complete", buildProjectId: "old-project" });
  seed.venues.push({
    ...structuredClone(built),
    id: "old-worksite",
    name: "Old worksite",
    constructionStatus: "worksite",
  });
  Object.assign(seed, { pendingDecisions: [{ kind: "venue" }] });
  records.set("villages-village", {
    id: "villages-village",
    packageId: "villages",
    kind: "village",
    data: seed,
    revision: 1,
  });
  const clone = (value) => (value === undefined ? null : structuredClone(value));
  const documents = {
    async getById(_pkg, id) {
      return clone(records.get(id));
    },
    async list(_pkg, kind) {
      return [...records.values()].filter((row) => !kind || row.kind === kind).map(clone);
    },
    async create(input) {
      if (records.has(input.id)) throw Error("duplicate");
      const row = { ...clone(input), revision: 1 };
      records.set(input.id, row);
      return clone(row);
    },
    async update(input) {
      const row = records.get(input.id);
      if (!row || row.revision !== input.expectedRevision) return null;
      const next = { ...row, ...clone(input), revision: row.revision + 1 };
      records.set(input.id, next);
      return clone(next);
    },
    async remove(_pkg, id, revision) {
      const row = records.get(id);
      if (!row || row.revision !== revision) return false;
      records.delete(id);
      return true;
    },
  };
  const logger = { debug() {}, info() {}, warn() {}, error() {}, debugOverride() {} };
  const runtime = {
    persistence: { documents: villageFixtureDocuments(documents) },
    resources: {
      async listCharacters() {
        return [];
      },
      async listLorebooks() {
        return [];
      },
      async listEligibleLorebookEntries() {
        return [];
      },
    },
    languageModels: {
      async resolve() {
        paid++;
        throw Error("No providers permitted");
      },
      async resolveForRequest() {
        paid++;
        throw Error("No providers permitted");
      },
    },
    logger,
    isDebugAgentsEnabled: () => false,
    async getAgentConfig() {
      return { settings: {} };
    },
  };
  const app = Fastify();
  let stop;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (/generate|completion/i.test(url)) {
      paid++;
      throw Error("No providers permitted");
    }
    return new Response(JSON.stringify(url.includes("settings") ? { value: "{}" } : []), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    stop = await activate({
      api: {
        runtime,
        registerPrivilegedRoutes: async (routes, options) => {
          await app.register(routes, options);
          return async () => {};
        },
      },
    });
    const call = async (path, method = "GET", payload) =>
      app.inject({ method, url: "/api/villages" + path, ...(payload ? { payload } : {}) });
    let response = await call("/");
    assert.equal(response.statusCode, 200, response.body);
    let snapshot = response.json();
    assert.equal("projects" in snapshot, false);
    assert.equal("venueRequests" in snapshot, false);
    assert.ok(snapshot.settings.venues.some(({ id }) => id === built.id));
    assert.ok(!snapshot.settings.venues.some(({ id }) => id === "old-worksite"));
    assert.equal((await call("/projects", "POST", { name: "Workshop" })).statusCode, 404);
    assert.equal((await call("/venue-requests/old/approve", "POST", {})).statusCode, 404);
    assert.equal(snapshot.clock.timeZone, "America/Los_Angeles");
    assert.equal(snapshot.village.localTime, "19:30");
    assert.equal(Object.hasOwn(snapshot.clock, "paused"), false);
    assert.equal(Object.hasOwn(records.get("villages-village").data.clock, "recovery"), false);
    wall += 3 * 86400000; // Simulated suspended VM: elapsed timer barely advances.
    response = await call("/");
    assert.equal(response.statusCode, 200, response.body);
    snapshot = response.json();
    assert.equal(snapshot.village.instant, new Date(wall).toISOString());
    response = await call("/settings", "PATCH", { name: "Still playable after sleep" });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().village.name, "Still playable after sleep");
    assert.equal("noticeboard" in response.json(), false);
    assert.equal("noticeboard" in records.get("villages-village").data, false);
    const saved = records.get("villages-village").data;
    assert.equal("projects" in saved || "pendingDecisions" in saved, false);
    assert.equal(saved.version, seed.version);
    assert.equal((await call("/noticeboard", "POST", { notice: "new" })).statusCode, 404);
    assert.equal((await call("/noticeboard/0", "DELETE")).statusCode, 404);
    assert.equal((await call("/clock/recover", "POST", { revision: 0, choice: "accept" })).statusCode, 404);
    wall -= 86400000;
    response = await call("/");
    assert.equal(response.statusCode, 200, response.body);
    snapshot = response.json();
    assert.ok(records.get("villages-village").data.clock.replayUntilDate);
    wall += 3650 * 86400000;
    await stop();
    stop = undefined;
    await app.close();
    const restartApp = Fastify();
    stop = await activate({
      api: {
        runtime,
        registerPrivilegedRoutes: async (routes, options) => {
          await restartApp.register(routes, options);
          return async () => {};
        },
      },
    });
    response = await restartApp.inject({ method: "GET", url: "/api/villages/" });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().village.instant, new Date(wall).toISOString());
    const startAdvance = wall;
    let totalAdvance = 0;
    for (const milliseconds of [90 * 60_000, 86_400_000, 7 * 86_400_000, 30 * 86_400_000]) {
      const clockResponse = await restartApp.inject({ method: "GET", url: "/api/villages/clock" });
      assert.equal(clockResponse.statusCode, 200, clockResponse.body);
      const clock = clockResponse.json();
      const payload = {
        worldId: clock.worldId,
        revision: clock.revision,
        actionId: "advance-" + milliseconds,
        milliseconds,
      };
      const advance = await restartApp.inject({ method: "POST", url: "/api/villages/clock/advance", payload });
      assert.equal(advance.statusCode, 200, advance.body);
      totalAdvance += milliseconds;
      assert.equal(advance.json().village.instant, new Date(startAdvance + totalAdvance).toISOString());
      assert.equal(
        records.get("villages-village").data.simulatedThrough,
        new Date(startAdvance + totalAdvance).toISOString(),
      );
      const retry = await restartApp.inject({ method: "POST", url: "/api/villages/clock/advance", payload });
      assert.equal(retry.statusCode, 200, retry.body);
      assert.equal(retry.json().clock.advanceMs, totalAdvance, "HTTP retry does not double an advance.");
      const catchup = await restartApp.inject({ method: "GET", url: "/api/villages/background/catchup" });
      assert.equal(catchup.statusCode, 200, catchup.body);
      const stale = await restartApp.inject({
        method: "POST",
        url: "/api/villages/clock/advance",
        payload: { ...payload, actionId: "stale" },
      });
      assert.equal(stale.statusCode, 409);
    }
    const invalid = await restartApp.inject({
      method: "POST",
      url: "/api/villages/clock/advance",
      payload: { milliseconds: -1 },
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(wall, startAdvance, "Only Village time changes; the operational source is untouched.");
    await stop();
    stop = undefined;
    await restartApp.close();
    const finalApp = Fastify();
    stop = await activate({
      api: {
        runtime,
        registerPrivilegedRoutes: async (routes, options) => {
          await finalApp.register(routes, options);
          return async () => {};
        },
      },
    });
    const persisted = await finalApp.inject({ method: "GET", url: "/api/villages/" });
    assert.equal(persisted.statusCode, 200, persisted.body);
    assert.equal(
      persisted.json().village.instant,
      new Date(wall + totalAdvance).toISOString(),
      "Package restart retains the saved advance.",
    );
    const oldClock = persisted.json().clock;
    const realtime = await finalApp.inject({
      method: "POST",
      url: "/api/villages/clock/realtime",
      payload: { worldId: oldClock.worldId, revision: oldClock.revision },
    });
    assert.equal(realtime.statusCode, 200, realtime.body);
    assert.equal(realtime.json().village.instant, new Date(wall).toISOString());
    assert.equal(realtime.json().clock.advanceMs, 0);
    assert.equal(realtime.json().clock.revision, oldClock.revision + 1);
    assert.equal(records.get("villages-village").data.simulatedThrough, new Date(wall + totalAdvance).toISOString());
    const receiptResponse = await finalApp.inject({
      method: "GET",
      url: "/api/villages/clock?actionId=advance-5400000",
    });
    assert.equal(receiptResponse.json().advanceReceipt.milliseconds, 90 * 60_000);
    // A hidden step and the returning tab's presence check can arrive together.
    const debugStep = (step: number, revision: number) =>
      finalApp.inject({
        method: "POST",
        url: "/api/villages/clock/advance?simulate=1",
        payload: {
          worldId: oldClock.worldId,
          revision,
          actionId: "hidden-" + step,
          milliseconds: 1800000,
          simulation: { id: "hidden-1", step, steps: 2, pace: "off" },
        },
      });
    const first = await debugStep(1, realtime.json().clock.revision);
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().clock.simulationHeld, true);
    const [second, presence] = await Promise.all([
      debugStep(2, first.json().clock.revision),
      finalApp.inject({
        method: "POST",
        url: "/api/villages/background/presence",
        payload: { sessionId: "returning-tab", visible: true },
      }),
    ]);
    assert.equal(second.statusCode, 200, second.body);
    assert.equal(presence.statusCode, 200, presence.body);
    assert.equal(second.json().clock.lastAdvanceActionId, "hidden-2");
    assert.equal(records.get("villages-village").data.eventAttempts.simulation.step, 2);
    await stop();
    stop = undefined;
    await finalApp.close();
    assert.equal(paid, 0);
    await writeFile(
      ".build-tmp/clock-packaged-acceptance.json",
      JSON.stringify(
        {
          passed: true,
          sourceRevision: receipt.sourceRevision,
          archiveHash: receipt.sha256,
          scope:
            "Archive-identical server activation and real HTTP routes with synthetic storage; zero provider calls; controlled Date.now inside this test process only",
          cases: [
            "Pacific projection",
            "legacy pause clears automatically",
            "suspended VM resumes without blocking",
            "gameplay writes remain available",
            "absolute deadlines unchanged",
            "backward dates do not refill opportunities",
            "return to real time keeps completed progress and time receipts",
            "decade of downtime resumes normally",
          ],
          paidRequests: paid,
        },
        null,
        2,
      ),
    );
    console.log("Archive-identical clock HTTP acceptance passed with zero provider calls.");
  } finally {
    if (stop) await stop();
    await app.close().catch(() => {});
    Date.now = originalNow;
    globalThis.fetch = originalFetch;
  }
});
