import type { CapabilityRuntimeHost } from "@marinara-engine/shared";
import type { FastifyInstance } from "fastify";
import Fastify from "fastify";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { villagesRoutes } from "../packages/villages/src/server/entry/routes.js";
import { configureVillagesRuntime } from "../packages/villages/src/server/entry/runtime.js";
import type { ResidentAgendas } from "../packages/villages/src/server/features/residents/resident-agenda-service.js";
import { configureResidentAgendas } from "../packages/villages/src/server/features/residents/resident-agendas.js";
import { registerAgendaRoutes } from "../packages/villages/src/server/features/residents/routes.js";
import {
  mutateVillageState,
  peekVillageAuthority,
} from "../packages/villages/src/server/features/world/village-store.js";
import { villageFixtureDocuments } from "./helpers/village-storage.fixture.js";

async function agendaHttpAdmission() {
  const commands: unknown[] = [];
  const service: ResidentAgendas = {
    async queueVillagerAgenda() {
      throw Error("Unexpected background admission.");
    },
    async queuePendingAgendas(state) {
      return state;
    },
    async buildVillageAgendas() {
      return [];
    },
    async clearVillagerAgenda(characterId, actionId) {
      commands.push(["regenerate", characterId, actionId]);
    },
    agendaBackgroundHandler: {
      async generate() {
        throw Error("Unexpected model admission.");
      },
      valid() {
        return false;
      },
      apply() {
        throw Error("Unexpected background mutation.");
      },
    },
  };
  const release = configureResidentAgendas(service);
  const app = Fastify();
  registerAgendaRoutes(app);
  try {
    for (const [method, url, payload] of [
      ["DELETE", "/agendas/a", undefined],
      ["PATCH", "/agendas/a/ingestion", { ingestSchedule: true }],
      ["DELETE", "/remaps/a", undefined],
    ] as const) {
      assert.equal((await app.inject({ method, url, payload })).statusCode, 404);
    }
    for (const actionId of [undefined, "", 4, "has spaces", "a".repeat(101)]) {
      const response = await app.inject({ method: "POST", url: "/agendas/a/regenerate", payload: { actionId } });
      assert.equal(response.statusCode, 400);
      assert.match(response.json().error, /request identity/);
    }
    assert.deepEqual(commands, [], "retired routes and invalid identities cannot reach Agenda commands");
    const generated = await app.inject({
      method: "POST",
      url: "/agendas/a/regenerate",
      payload: { actionId: "review-1" },
    });
    assert.equal(generated.statusCode, 200);
    assert.deepEqual(generated.json(), { villagers: [] });
    const influenced = await app.inject({ method: "PATCH", url: "/agendas/a/influence", payload: { enabled: false } });
    assert.equal(influenced.statusCode, 404);
    assert.deepEqual(commands, [["regenerate", "a", "review-1"]]);
  } finally {
    await app.close();
    release();
  }
}

async function main() {
  const routes: Array<{ method: string; path: string; bodyLimit?: number }> = [];
  const collector = Object.fromEntries(
    ["get", "post", "put", "patch", "delete"].map((method) => [
      method,
      function (this: unknown, path: string, options: unknown, handler?: unknown) {
        assert.equal(
          typeof (typeof options === "function" ? options : handler),
          "function",
          `${method} ${path} has an actual handler`,
        );
        routes.push({
          method,
          path,
          ...(typeof options === "object" && options
            ? { bodyLimit: (options as { bodyLimit?: number }).bodyLimit }
            : {}),
        });
        return this;
      },
    ]),
  );
  await villagesRoutes(collector as unknown as FastifyInstance);
  const baseline = JSON.parse(
    readFileSync(new URL("./fixtures/villages-route-contract.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(routes)),
    baseline.routes,
    "host collector methods, paths, body limits and order match the maintained route contract",
  );
  await agendaHttpAdmission();
  await currentSceneAndWritingHttp();
  console.log(
    `Villages route registration regression: all ${routes.length} maintained definitions and limits match; actual Agenda HTTP rejects retired routes and unidentified regeneration before command admission (mocked service).`,
  );
}

async function currentSceneAndWritingHttp() {
  const records = new Map<string, any>();
  const key = (packageId: string, id: string) => `${packageId}:${id}`;
  const accesses: string[] = [];
  const obsolete = {
    packageId: "villages",
    id: "villages-narration",
    kind: "settings",
    revision: 7,
    data: { presetId: "obsolete-preset", voiceGuidance: "obsolete-guidance" },
  };
  records.set(key("villages", obsolete.id), obsolete);
  const documents = {
    async getById(packageId: string, id: string) {
      accesses.push(id);
      return records.get(key(packageId, id)) ?? null;
    },
    async list(packageId: string, kind: string) {
      return [...records.values()].filter((record) => record.packageId === packageId && record.kind === kind);
    },
    async create(input: any) {
      accesses.push(input.id);
      const stored = key(input.packageId, input.id);
      assert.equal(records.has(stored), false);
      const record = { ...input, revision: 1 };
      records.set(stored, record);
      return record;
    },
    async update(input: any) {
      accesses.push(input.id);
      const stored = key(input.packageId, input.id);
      const previous = records.get(stored);
      if (!previous || previous.revision !== input.expectedRevision) return null;
      const record = { ...previous, ...input, revision: previous.revision + 1 };
      records.set(stored, record);
      return record;
    },
    async remove() {
      throw new Error("Current writing controls must not remove documents.");
    },
  };
  const host = {
    persistence: { documents: villageFixtureDocuments(documents) },
    resources: {},
    languageModels: {
      async resolveForRequest() {
        throw new Error("Reading or saving writing settings must not request a model.");
      },
    },
    isDebugAgentsEnabled: () => false,
    getAgentConfig: async () => ({ connectionId: "" }),
    json: { parseJsonish: (value: string) => JSON.parse(value) },
  } as unknown as CapabilityRuntimeHost;
  const desired = {
    tense: "past",
    person: "third",
    rating: "nsfw",
  };
  // Recreate the complete activation graph over the same document store to
  // prove persisted settings survive reload without an old preset document.
  for (const reload of [false, true]) {
    const release = configureVillagesRuntime(host);
    const app = Fastify();
    try {
      await villagesRoutes(app);
      for (const url of ["/spinoffs/prompts", "/presets/preset-1/variables", "/spinoffs/chat-1"]) {
        assert.equal((await app.inject({ method: "GET", url })).statusCode, 404, `${url} is retired`);
      }
      for (const [method, url] of [
        ["GET", "/spinoffs/active"],
        ["POST", "/spinoffs/begin"],
        ["POST", "/spinoffs/prepare"],
        ["POST", "/spinoffs/resolve"],
      ] as const) {
        assert.equal((await app.inject({ method, url })).statusCode, 404, `${method} ${url} is retired`);
      }
      const history = await app.inject({ method: "GET", url: "/debug/weekly-planner" });
      assert.equal(history.statusCode, 200, "Private history opens before the first simulation step");
      assert.deepEqual(history.json().events, []);
      assert.match(history.json().selected, /^\d{4}-\d{2}-\d{2}$/);
      const scene = await app.inject({ method: "GET", url: "/rooms/active" });
      assert.equal(scene.statusCode, 200);
      assert.equal(scene.json().session, null, "the current Scene route remains available in a fresh world");
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/npcs/prepare",
            payload: { mapId: "map", worldScope: "world", requestId: "retired" },
          })
        ).statusCode,
        404,
        "Map NPC generation is retired",
      );
      if (!reload) {
        const initial = await app.inject({ method: "GET", url: "/narration" });
        assert.equal(initial.statusCode, 200);
        assert.deepEqual(initial.json(), {
          tense: "present",
          person: "second",
          rating: "sfw",
        });
        const saved = await app.inject({ method: "PUT", url: "/narration", payload: desired });
        assert.equal(saved.statusCode, 200);
        assert.deepEqual(saved.json(), desired);
        for (const payload of [
          { tense: "future" },
          { person: "fourth" },
          { rating: "unknown" },
          { writingGuidance: null },
          { writingGuidance: "Legacy guidance" },
        ]) {
          assert.equal((await app.inject({ method: "PUT", url: "/narration", payload })).statusCode, 400);
        }
      }
      const read = await app.inject({ method: "GET", url: "/narration" });
      assert.equal(read.statusCode, 200);
      assert.deepEqual(read.json(), desired);
      assert.strictEqual(records.get(key("villages", obsolete.id)), obsolete, "retired settings remain untouched");
      assert.equal(accesses.includes(obsolete.id), false, "current writing never reads or writes the retired document");
      if (reload) {
        const nameBefore = (await peekVillageAuthority()).name;
        const invalidPace = await app.inject({
          method: "PATCH",
          url: "/settings",
          payload: { name: "Unwanted change", backgroundPace: "invalid" },
        });
        assert.equal(invalidPace.statusCode, 400);
        assert.equal((await peekVillageAuthority()).name, nameBefore, "Rejected Pace must leave other settings intact");
        const at = "2026-11-12T08:17:00.000Z";
        const lastSeen = Date.now() - 2 * 60 * 60_000;
        await mutateVillageState((state) => {
          state.returnCatchup = { lastPresenceWallTime: lastSeen };
        });
        const review = (payload: Record<string, unknown>) =>
          app.inject({ method: "POST", url: "/background/review-starting-history", payload });
        assert.equal((await review({})).statusCode, 400);
        assert.equal(
          (await peekVillageAuthority()).returnCatchup?.lastPresenceWallTime,
          lastSeen,
          "validating a saved review must not start return catch-up",
        );
        const staleReview = await review({
          id: "villages-background-" + "a".repeat(64),
          expectedAttempt: 1,
          expectedInstanceId: "11111111-1111-4111-8111-111111111111",
          actionId: "stale-review",
          startingHistoryReview: { citedNotesFrom: "b".repeat(64) },
        });
        assert.equal(staleReview.statusCode, 409, staleReview.body);
        assert.deepEqual((await peekVillageAuthority()).returnCatchup, { lastPresenceWallTime: lastSeen });
        await mutateVillageState((state) => {
          state.returnCatchup = {
            batch: {
              id: "paused-return",
              from: at,
              until: at,
              budgetDate: "2026-11-12",
              status: "failed",
              opportunityLimit: 1,
              opportunities: [],
              records: [],
            },
          };
        });
        const settings = (payload: Record<string, unknown>) =>
          app.inject({ method: "PATCH", url: "/settings", payload });
        assert.equal((await settings({})).statusCode, 200, "a settings access check works during a paused return");
        assert.equal((await app.inject({ method: "PATCH", url: "/settings", payload: [] })).statusCode, 409);
        assert.equal((await settings({ backgroundPace: "quiet", name: "Changed" })).statusCode, 409);
        assert.equal((await settings({ name: "Changed" })).statusCode, 409);
        const turn = await app.inject({ method: "POST", url: "/rooms/turn", payload: {} });
        assert.equal(turn.statusCode, 409);
        assert.match(turn.json().error, /catch-up must finish/u);
        assert.equal(
          (
            await app.inject({
              method: "POST",
              url: "/background/catchup/continue",
              payload: { batchId: "paused-return" },
            })
          ).statusCode,
          404,
          "the old Continue route cannot dismiss a catch-up",
        );
        assert.equal((await settings({ backgroundPace: "off" })).json().settings.backgroundPace, "off");
        assert((await peekVillageAuthority()).returnCatchup!.batch!.dailyReviewLimit! > 0);
        const pace = await settings({ backgroundPace: "quiet" });
        assert.equal(pace.statusCode, 200, pace.body);
        assert.equal(pace.json().settings.backgroundPace, "quiet");
        const held = await app.inject({ method: "GET", url: "/debug/return-catchup" });
        assert.equal(held.json().status, "failed", "a Pace change does not resume a paused return");
        await mutateVillageState((state) => {
          state.returnCatchup!.batch!.status = "running";
        });
        assert.equal((await settings({ backgroundPace: "lively" })).statusCode, 409);
        assert.equal((await settings({ backgroundPace: "off" })).statusCode, 409);
      }
    } finally {
      await app.close();
      release();
    }
  }
}
await main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
