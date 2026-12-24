import assert from "node:assert/strict";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { actorEpisodeView, selectEpisodeHistory } from "../packages/villages/src/server/domain/rules/episodes.js";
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
const answer = "Mara lowers her voice. “I’ll tell you this: I *trust* you.”";
const captures: string[] = [];
host.model.chatComplete = async (messages) => {
  calls++;
  const prompt = messages.map(({ content }) => content).join("\n");
  captures.push(prompt);
  assert(prompt.includes("Whisper back"));
  assert(!prompt.includes("Scene format:"));
  return { content: answer, finishReason: "stop" };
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
  assert.equal(episode.inputForReplyOnly, true);
  assert.deepEqual(episode.commandReceipts, []);
  assert.deepEqual(episode.segments.find((line) => line.content === answer)?.heardBy, ["mara", "player"]);
  assert.equal(episode.segments.find((line) => line.content === answer)?.kind, "narration");
  for (const id of ["mara", "leo", "eve"]) {
    const view = actorEpisodeView(episode, saved.continuity, continuityActor(saved, id)!, saved.episodes);
    assert.equal(!!view?.input.some((line) => JSON.stringify(line).includes(secret)), id === "mara", id);
    assert.equal(!!view?.segments.some((line) => line.text === answer), id === "mara", id);
  }

  for (const ids of [["leo"], ["player"], ["player", "leo"], ["player", "mara", "leo"], ["player", "mara"]]) {
    const history = selectEpisodeHistory(
      saved.episodes,
      saved.continuity,
      ids.map((id) => continuityActor(saved, id)!),
      secret,
      12000,
    );
    const allowed = ids.includes("mara") && !ids.includes("leo");
    assert.equal(JSON.stringify(history).includes(secret), allowed, ids.join());
    assert.equal(JSON.stringify(history).includes(answer), allowed, ids.join());
  }

  const legacy = structuredClone(saved.episodes);
  const nod = legacy.records.find((row) => row.id === episode.id)!.segments[0];
  delete nod.delivery;
  delete nod.targetId;
  nod.content = "Mara nods.";
  const letter = selectEpisodeHistory(
    legacy,
    saved.continuity,
    ["player", "leo"].map((id) => continuityActor(saved, id)!),
    secret,
    12000,
  );
  assert(!JSON.stringify(letter).includes(secret));

  // Reload and change the addressee. The new prompt must omit both sides of Mara's whisper.
  await active();
  const silentSecret = "Did you bring the tea?";
  host.model.chatComplete = async (messages) => {
    calls++;
    captures.push(messages.map(({ content }) => content).join("\n"));
    return { content: "I have it in my satchel.", finishReason: "stop" };
  };
  const second = await turn({
    ...payload,
    submissionId: "second-private-turn",
    targetId: "leo",
    sceneAction: { kind: "whisper", actorId: "leo" },
    message: silentSecret,
    expectedSceneRevision: host.scene().sceneRevision,
  });
  assert.equal(second.statusCode, 200, second.body);
  assert.equal(calls, 2);
  assert(captures[1].includes("Character: Leo"));
  assert(!captures[1].includes(secret));
  assert(!captures[1].includes(answer));

  const secondSecret = "The spare gloves are behind the red shutter.";
  const unrelated = "I am leaving on Tuesday.";
  for (const [i, message] of [secondSecret, unrelated].entries()) {
    host.model.chatComplete = async () => ({
      content: "Mara keeps her voice low. ".repeat(52),
      finishReason: "stop",
    });
    const next = await turn({
      ...payload,
      submissionId: "whisper-" + i,
      expectedSceneRevision: host.scene().sceneRevision,
      message,
    });
    assert.equal(next.statusCode, 200, next.body);
  }

  const cold = await packagedSceneServer({ rawCompletion: true, records: structuredClone(host.records) });
  try {
    // The player's private view is not a source for shared Room narration or
    // another resident's invitation.
    let previous = host.scene().sceneRevision;
    for (const invitation of [false, true]) {
      const destination = room
        .json()
        .session.moveWithDestinations.find((row: { actorId: string }) => row.actorId === "leo")?.zoneIds[0];
      if (invitation) assert(destination);
      let seen = 0;
      cold.model.chatComplete = async (messages) => {
        seen++;
        const prompt = messages.map(({ content }) => content).join("\n");
        assert(!prompt.includes(secret));
        assert(!prompt.includes(answer));
        assert(!prompt.includes(secondSecret));
        assert(!prompt.includes(unrelated));
        assert(!prompt.includes(silentSecret));
        assert(!prompt.includes("I have it in my satchel."));
        return {
          content: invitation
            ? "[stay here] I'll wait here."
            : JSON.stringify({ scene: [{ kind: "visible", text: "The bench stays put." }] }),
          finishReason: "stop",
        };
      };
      const response = await cold.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          expectedSceneRevision: previous,
          mode: "chat",
          submissionId: invitation ? "invite" : "room-change",
          ...(invitation
            ? { targetId: "leo", moveWithZoneId: destination, message: "Walk with me?" }
            : {
                targetId: "",
                message: "I try to move the bench.",
                sceneAction: { kind: "room", operation: "change" },
              }),
        },
      });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(seen, 1);
      previous = response.json().session.sceneRevision;
    }
    const end = await cold.app.inject({
      method: "POST",
      url: "/api/villages/rooms/end",
      payload: { sessionId: "browser", expectedSceneRevision: previous },
    });
    assert.equal(end.statusCode, 200, end.body);
    const visit = await cold.app.inject({
      method: "POST",
      url: "/api/villages/rooms",
      payload: { venueId: "mill", zoneId: "common" },
    });
    assert.equal(visit.statusCode, 200, visit.body);
    let current = visit.json().session;
    assert.notEqual(current.id, "browser");
    for (const id of ["mara", "leo", "room"]) {
      let seen = 0;
      cold.model.chatComplete = async (messages) => {
        seen++;
        const prompt = messages.map(({ content }) => content).join("\n");
        assert(!prompt.includes(unrelated));
        // The meeting place is in the question, but the cue about trust belongs only to the reply.
        assert.equal(prompt.includes(secondSecret), id === "mara");
        assert.equal(prompt.includes(secret), id === "mara", id + " heard the original question");
        assert(!messages.some((m) => m.role === "assistant" && m.content.includes(answer)));
        assert.equal(prompt.includes(answer), id === "mara", id + " heard the original answer");
        assert.equal(prompt.includes(silentSecret), id === "leo", id + " heard the question about the tea");
        return {
          content: id === "room" ? "The mill wheel turns." : "I remember.",
          finishReason: "stop",
        };
      };
      const next = await cold.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: current.id,
          expectedSceneRevision: current.sceneRevision,
          submissionId: "return-" + id,
          mode: "chat",
          ...(id === "room"
            ? sceneChatDraft('"Good morning."')
            : {
                targetId: id,
                message:
                  id === "mara"
                    ? "Where are the spare gloves and what did you tell me about trust?"
                    : "What was that about?",
                sceneAction: { kind: "whisper", actorId: id },
              }),
        },
      });
      assert.equal(next.statusCode, 200, next.body);
      assert.equal(seen, 1);
      current = next.json().session;
    }
  } finally {
    await cold.stop();
  }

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
