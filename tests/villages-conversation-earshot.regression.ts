import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { sharedSceneReturn } from "../packages/villages/src/server/domain/rules/scene-continuity.js";
import { applyAcceptedSceneDelta } from "../packages/villages/src/server/domain/rules/scene-delta.js";
import type { AcceptedEpisode } from "../packages/villages/src/server/domain/models/episode-model.js";

const host = await packagedSceneServer({
  rawCompletion: true,
  configure(world) {
    const zones = world.venues[0].zones!;
    const common = zones.find((zone) => zone.id === "common")!;
    common.connectedTo = ["exterior", "hall"];
    zones.push(
      { ...structuredClone(common), id: "hall", name: "Hall", connectedTo: ["common", "garden"] },
      { ...structuredClone(common), id: "garden", name: "Garden", connectedTo: ["hall"] },
    );
  },
});
const app = host.app;
const current = async () => (await app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
async function move(zoneId: string) {
  const scene = await current();
  const res = await app.inject({
    method: "POST",
    url: "/api/villages/rooms/zone",
    payload: { operationId: randomUUID(), sessionId: scene.id, zoneId, expectedSceneRevision: scene.sceneRevision },
  });
  assert.equal(res.statusCode, 200, res.body);
}
const gap = "Intervening events unknown.";
async function send(input: string, line: string, spoken = false) {
  const scene = await current();
  let calls = 0;
  let transcript = "",
    frame = "";
  host.model.chatComplete = async (messages) => {
    calls++;
    frame = messages.find((m) => m.content.includes("## Current Scene reference"))?.content ?? "";
    transcript = messages
      .filter(
        (m) =>
          m.content.includes("## Witnessed Scene transcript") ||
          m.content.includes(gap) ||
          m.content.startsWith('{"at":') ||
          m.role === "assistant",
      )
      .map((m) => m.content)
      .join("\n");
    const voice = messages.some((message) => message.content.includes("Only the addressed character replies"));
    if (voice) assert(spoken);
    return { content: voice ? JSON.stringify({ words: line }) : line, finishReason: "stop" };
  };
  const submissionId = randomUUID();
  const res = await app.inject({
    method: "POST",
    url: "/api/villages/rooms/turn",
    payload: {
      sessionId: scene.id,
      submissionId,
      mode: "chat",
      ...(scene.zoneId === "hall" && { targetId: "", sceneAction: { kind: "call", zoneId: "common" } }),
      expectedSceneRevision: scene.sceneRevision,
      message: input,
      composition: [{ kind: scene.zoneId === "garden" ? "do" : "say", end: input.length }],
    },
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(calls, 1);
  return { transcript, submissionId, frame };
}
try {
  const line = "I can hear the mill wheel from the counter.";
  const first = await send('"What is that noise?"', line, true);
  assert(!first.transcript.includes(gap));
  await move("hall");
  const atDoor = structuredClone(host.scene());
  const admitted = (
    await createVillageRepository(() => host.documents as never).readAuthority({ memories: true })
  ).episodes.records.find((ep) => ep.submissionId === first.submissionId)!;
  // Even a new arrival at the door cannot bridge the earlier gap.
  for (const arrivesFirst of [false, true]) {
    const scene = structuredClone(atDoor);
    const npc = {
      id: "npc:guest",
      name: "Pat",
      label: "Guest",
      revision: 1,
      characterization: "",
      facts: [],
      associations: [],
      availability: "",
      disabled: false,
      source: "introduced",
      updatedAt: admitted.acceptedAt,
    };
    const common = { revision: 1, text: "", witnesses: ["player"] };
    const crossing = (from: string, zoneId: string, segment: number): AcceptedEpisode["commandReceipts"][number] => ({
      ...common,
      kind: "movement",
      targetId: "player",
      id: "cross-" + segment,
      movement: { actorId: "player", from, zoneId, path: [from, zoneId], area: "public", privateOwnerId: "", segment },
    });
    const episode: AcceptedEpisode = {
      ...admitted,
      id: "next",
      actors: [...admitted.actors, { id: npc.id, incarnation: "guest", zoneId: "hall" }],
      segments: Array.from({ length: 3 }, (_, i) => ({ ...admitted.segments[0], id: "beat-" + i })),
      commandReceipts: [
        {
          ...common,
          id: "arrival",
          kind: "npc",
          targetId: npc.id,
          admission: { npc, zoneId: "hall", segment: arrivesFirst ? 0 : 1 },
        },
        crossing("hall", "garden", arrivesFirst ? 1 : 0),
        crossing("garden", "hall", 2),
      ],
      sceneDelta: { expectedRevision: scene.sceneRevision, contactEndedIds: [], receiptIds: [] },
    };
    applyAcceptedSceneDelta(scene, episode);
    assert.equal(scene.conversationThrough, admitted.id);
  }
  assert(
    !(await send('"Still there?"', "Every turn of it.", true)).transcript.includes(line),
    "Calling across a connection does not reopen the shared transcript.",
  );
  await move("garden");
  await move("hall");
  await move("common");
  const returned = await send('"I am back."', "Welcome back.", true);
  assert(returned.frame.includes("playerAwayFromRoom"), returned.frame);
  assert(returned.frame.includes("Crossings only. Other events require shared history."));
  const together = structuredClone(host.scene());
  const world = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
  for (const receipt of together.navigationReceipts!) receipt.companions = ["mara"];
  const trip = sharedSceneReturn(together, world, ["mara"]);
  assert.deepEqual(trip?.leftWith, ["mara"]);
  assert.deepEqual(trip?.returnedWith, ["mara"]);
  assert.equal(trip?.sharedObservation, "Crossings only. Other events require shared history.");
  assert(!returned.frame.includes("Garden"));
  assert.match(returned.transcript, /Resuming after a break\. Last break after \d{4}-\d{2}-\d{2}/u);
  assert(returned.transcript.includes(line), "The same people can recall their conversation back in the room.");
  assert(returned.transcript.includes("What is that noise?"));
  assert.equal(returned.transcript.split(line).length, 2);
  assert(returned.transcript.indexOf(gap) > returned.transcript.indexOf(line));
  assert(!returned.transcript.includes("Every turn of it."));
  const next = await send('"Thank you."', "The wheel keeps turning.");
  assert(next.transcript.includes("Welcome back."));
  assert(next.transcript.includes(line));
  assert.equal(next.transcript.split(gap).length, 2);
  assert(next.transcript.indexOf(gap) > next.transcript.indexOf("Welcome back."));
  await move("hall");
  await move("garden");
  const solo = await send("I look up at the roof.", "Water drips from the eaves.");
  assert(!solo.transcript.includes("Welcome back."));
  assert(!solo.transcript.includes(line));
  assert(!solo.transcript.includes(gap));
  assert(
    (await send("I watch the path.", "A drop lands on the path.")).transcript.includes("Water drips from the eaves."),
  );
  const state = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
  const recall = (submission: string, id: string) =>
    actorEpisodeView(
      state.episodes.records.find((ep) => ep.submissionId === submission)!,
      state.continuity,
      continuityActor(state, id),
      state.episodes,
    )?.segments.map((p) => p.text) ?? [];
  assert(recall(first.submissionId, "player").includes(line));
  assert(recall(first.submissionId, "mara").includes(line));
  assert.deepEqual(recall(solo.submissionId, "mara"), []);
} finally {
  await host.stop();
}
