// Test cases: scene-retry/published, scene-retry/startup
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { editFixtureScene, fixtureVillageState } from "./helpers/village-storage.fixture.js";
const sceneChatDraft = (message: string) => ({ message });
const memory = {
  segments: [{ id: "said", kind: "dialogue", speakerId: "mara", text: "I always keep ginger tea in the mill." }],
  keep: [
    {
      id: "tea",
      for: ["mara", "player"],
      class: "information",
      about: ["mara"],
      text: "Mara says she keeps ginger tea in the mill.",
      source: ["said"],
    },
  ],
};

for (const phase of ["published", "startup"] as const) {
  await runCase("scene-retry/" + phase, async () => {
    let host = await packagedSceneServer();
    const active = async () =>
      (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
    const post = (path: string, payload: object) =>
      host.app.inject({ method: "POST", url: "/api/villages/rooms/" + path, payload });
    const state = () => fixtureVillageState(host.records.get("villages-village").data, host.records);
    try {
      const scene = await active();
      const first = {
        sessionId: scene.id,
        submissionId: randomUUID(),
        mode: "chat",
        ...sceneChatDraft('"What do you keep here?"'),
        expectedSceneRevision: scene.sceneRevision,
      };
      host.model.chatComplete = async () => ({
        content: JSON.stringify(memory),
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 10 },
      });
      const saved = await post("turn", first);
      assert.equal(saved.statusCode, 200, saved.body);
      const episode = structuredClone(state().episodes.records.find((row) => row.submissionId === first.submissionId));
      assert(episode);
      assert.equal(host.scene().submissions.at(-1)!.acceptance.status, "applied");
      assert.equal(saved.json().session.retryReply, undefined);

      if (phase === "startup") {
        // A restart may still find an admitted alternate request from a previous installation.
        editFixtureScene(host.records.get("villages-venue-visit-browser"), host.records, (stored) => {
          stored.operation = {
            ...stored.operation!,
            kind: "retry",
            freshReply: undefined,
            id: "interrupted-alternate",
            token: randomUUID(),
            attemptId: randomUUID(),
            status: "interrupted",
            stage: "turn-reply",
            error: "Response unavailable",
            input: {},
            snapshot: null,
            attempts: { "turn-reply:0": { status: "dispatching" } },
            checkpoints: {},
            checkpointClaims: {},
          };
        });
      }
      const records = host.records;
      await host.stop();
      host = await packagedSceneServer({ records });
      const current = await active();
      assert.equal(current.retryReply, undefined);
      if (phase === "startup") assert(host.scene().generationReceipts?.some((row) => row.outcome === "unknown"));
      const obsolete = await post("retry", { sessionId: scene.id, requestId: randomUUID(), token: randomUUID() });
      assert.equal(obsolete.statusCode, 404);
      assert.deepEqual(
        state().episodes.records.find((row) => row.id === episode.id),
        episode,
      );
      assert.equal((await post("turn", first)).statusCode, 200);
      assert.equal(host.calls(), 0);
      const next = await post("turn", {
        ...first,
        submissionId: randomUUID(),
        ...sceneChatDraft('"Thanks for telling me."'),
        expectedSceneRevision: (await active()).sceneRevision,
      });
      assert.equal(next.statusCode, 200, next.body);
      assert.equal(host.calls(), 1);
      assert.deepEqual(
        state().episodes.records.find((row) => row.id === episode.id),
        episode,
      );
      assert.equal(host.scene().submissions.length, 2);
    } finally {
      await host.stop();
    }
  });
}
