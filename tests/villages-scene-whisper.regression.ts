import assert from "node:assert/strict";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";

const host = await packagedSceneServer({
  rawCompletion: true,
  configure(world, now) {
    world.spontaneousEvents = false;
    const mara = world.villagers[0];
    for (const id of ["leo", "eve"]) {
      world.villagers.push({
        ...structuredClone(mara),
        characterId: id,
        incarnation: id + ":test",
        cardSnapshot: { ...mara.cardSnapshot!, id, name: id === "leo" ? "Leo" : "Eve", capturedAt: now },
      });
    }
  },
  configureScene(scene) {
    const leo = { characterId: "leo", name: "Leo", doing: "Listening", zoneId: "common" };
    const eve = { characterId: "eve", name: "Eve", doing: "Listening", zoneId: "exterior" };
    scene.activeIds.push("leo");
    scene.participants.push(leo, eve);
    scene.sceneAttendance!.occupants.push(leo, eve);
    scene.accompanying!.push({ characterId: "leo", zoneId: "common" }, { characterId: "eve", zoneId: "exterior" });
  },
});
let calls = 0;
const secret = "Meet me beneath the copper bell.";
const answer = "I will be there.";
const visible = "Mara gives a little nod.";
const captures: string[] = [];
host.model.chatComplete = async (messages) => {
  calls++;
  const prompt = messages.map(({ content }) => content).join("\n");
  captures.push(prompt);
  const scene = prompt.includes("natural reaction to words only they heard")
    ? [
        { kind: "speech", text: answer },
        { kind: "visible", text: visible },
      ]
    : [{ kind: "speech", who: "mara", text: "Let's talk about the mill." }];
  return { content: JSON.stringify({ scene }), finishReason: "stop" };
};
const active = () => host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
const turn = (payload: object) => host.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload });
try {
  const room = await active();
  assert.equal(room.statusCode, 200, room.body);
  const payload = {
    sessionId: "browser",
    mode: "chat",
    message: secret,
    submissionId: "private-turn",
    expectedSceneRevision: host.scene().sceneRevision,
    targetId: "mara",
    sceneAction: { kind: "whisper", actorId: "mara" },
  };
  const unavailable = await turn({
    ...payload,
    submissionId: "across-door",
    targetId: "eve",
    sceneAction: { kind: "whisper", actorId: "eve" },
  });
  assert.equal(unavailable.statusCode, 409, unavailable.body);
  assert.equal(calls, 0);
  const reply = await turn(payload);
  assert.equal(reply.statusCode, 200, reply.body);
  assert.equal(calls, 1);
  assert(captures[0].includes(secret));
  assert(captures[0].includes("Character: Mara"));
  assert(!captures[0].includes("Character: Leo"));

  const replay = await turn(payload);
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(calls, 1);

  const saved = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
  const episodes = saved.episodes.records.filter(({ submissionId }) => submissionId === payload.submissionId);
  assert.equal(episodes.length, 1);
  const [episode] = episodes;
  assert.deepEqual(episode.commandReceipts, []);
  assert.deepEqual(episode.segments.find((line) => line.content === answer)?.heardBy, ["mara", "player"]);
  assert.equal(episode.segments.find((line) => line.content === answer)?.delivery, "whisper");
  for (const id of ["mara", "leo", "eve"]) {
    const view = actorEpisodeView(episode, saved.continuity, continuityActor(saved, id)!, saved.episodes);
    assert.equal(!!view?.input.some((line) => JSON.stringify(line).includes(secret)), id === "mara", id);
    assert.equal(!!view?.segments.some((line) => line.text === answer), id === "mara", id);
    assert.equal(!!view?.segments.some((line) => line.text === visible), id !== "eve", id);
  }

  // Reload and change the addressee. The new prompt must omit both sides of Mara's whisper.
  await active();
  const second = await turn({
    ...payload,
    submissionId: "second-private-turn",
    targetId: "leo",
    sceneAction: { kind: "whisper", actorId: "leo" },
    message: "Did you bring the tea?",
    expectedSceneRevision: host.scene().sceneRevision,
  });
  assert.equal(second.statusCode, 200, second.body);
  assert.equal(calls, 2);
  assert(captures[1].includes("Character: Leo"));
  assert(!captures[1].includes(secret));
  assert(!captures[1].includes(answer));

  // A second listener makes a dropped speaker ambiguous even if the words are readable.
  host.model.chatComplete = async () => {
    calls++;
    return { content: '{"scene":[{"kind":"dialogue","text":"I heard you."}]}', finishReason: "stop" };
  };
  await active();
  const ambiguous = await turn({
    sessionId: "browser",
    mode: "chat",
    submissionId: "ambiguous-speaker",
    expectedSceneRevision: host.scene().sceneRevision,
    ...sceneChatDraft('"Could one of you tell me?"'),
  });
  assert.equal(ambiguous.statusCode, 502, ambiguous.body);
  assert.equal(calls, 3);
} finally {
  await host.stop();
}
