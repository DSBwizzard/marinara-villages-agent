import { fixtureBeats } from "./helpers/scene-beats.fixture.mjs";
// Test cases: scene-playthrough/sfw, scene-playthrough/nsfw, scene-playthrough/rejected-draft, scene-playthrough/untyped-speech, scene-playthrough/actor-beat, scene-playthrough/ordinary-opening
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { continuityRelationships } from "../packages/villages/src/server/domain/rules/continuity-library.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { fixtureVillageState } from "./helpers/village-storage.fixture.js";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { configureSceneCostWorld } from "./fixtures/scene-cost.fixture.js";
import { sceneResend } from "../packages/villages/src/client/features/scenes/villages-venue-send.js";

const dialogue = (text: string) => ({ id: "line", kind: "dialogue", speakerId: "mara", text });
const reply = (text: string) => ({ segments: [dialogue(text)] });
const narration = (text: string) => ({ id: "beat", kind: "narration", text });
const inputEvidence = (input: string, kind = "spoken") => ({ input, ground: { kind, to: ["mara"] } });
const ratingLines = { sfw: /\bSFW: Mature themes/, nsfw: /\bNSFW: Explicit adult intimacy/ };
const markedPassage = "A tray rests on the bench.\n\nOn the tray: two cups.\n\nShopkeeper: six coppers.";

await runCase("scene-playthrough/actor-beat", async () => {
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      world.spontaneousEvents = false;
      const neighbor = structuredClone(world.villagers[0]);
      neighbor.characterId = "bryn";
      neighbor.incarnation = "bryn:packaged";
      neighbor.cardSnapshot = { ...neighbor.cardSnapshot, id: "bryn", name: "Bryn" };
      world.villagers.push(neighbor);
    },
    configureScene(scene) {
      scene.sceneAttendance!.occupants.push({
        characterId: "bryn",
        name: "Bryn",
        doing: "Listening",
        zoneId: "exterior",
      });
      scene.accompanying!.push({ characterId: "bryn", zoneId: "exterior" });
    },
  });
  const thought = "She wonders whether the parcel is for her.";
  const gesture = "She nudges the saucer into the light.";
  const words = "There.";
  let calls = 0;
  let nextContext = "";
  host.model.chatComplete = async (messages) => {
    calls++;
    assert(messages.some((message) => message.content.includes("Write plain paragraphs.")));
    assert(!messages.at(-1)!.content.includes("Give a decision its own header."));
    assert(!messages.at(-1)!.content.includes("terms and line fields"));
    if (calls === 2) nextContext = messages.map((message) => message.content).join("\n");
    return {
      content:
        calls === 1
          ? JSON.stringify({
              beats: [
                { who: "Mara", parts: [{ words }] },
                { who: "Mara", parts: [{ private: thought }] },
                { who: "Mara", parts: [{ visible: gesture }] },
                { who: "Mara", parts: [{ words: "See it?" }] },
              ],
            })
          : calls === 2
            ? JSON.stringify({ beats: [{ who: "mara", parts: [{ words: "Yes." }] }] })
            : JSON.stringify({ beats: [{ who: "mara", parts: [{ words: "Yes.", visible: "She watches you." }] }] }),
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 10 },
    };
  };
  const input = (id: string) => ({
    mode: "chat",
    sessionId: "browser",
    submissionId: id,
    expectedSceneRevision: host.scene().sceneRevision,
    ...sceneChatDraft('"Where is it?"'),
  });
  const send = (payload: ReturnType<typeof input>) =>
    host.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload });
  try {
    await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    const first = input("mixed");
    const published = await send(first);
    assert.equal(published.statusCode, 200, published.body);
    const lines = host.scene().lines.filter((line) => line.role === "assistant");
    assert.deepEqual(
      lines.map((line) => line.content),
      [words, thought, gesture, "See it?"],
    );
    assert(lines.every((line) => line.readingBeat));
    assert.equal(
      new Set(lines.map((line) => line.readingBeat)).size,
      4,
      "speech, impression, gesture and fresh speech each start a passage",
    );
    assert(lines[1].narratorOnly && !lines[1].performedBy && lines[2].performedBy === "mara");
    assert.equal((await send(first)).statusCode, 200);
    assert.equal(calls, 1);
    const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
    const episode = world.episodes.records.find((row) => row.submissionId === "mixed")!;
    for (const id of ["mara", "player"]) {
      const view = actorEpisodeView(episode, world.continuity, continuityActor(world, id)!, world.episodes);
      assert.deepEqual(
        view?.segments.map(({ channel, text }) => [channel, text]),
        [
          ["words", words],
          ["sight", gesture],
          ["words", "See it?"],
        ],
      );
    }
    const adjacent = actorEpisodeView(episode, world.continuity, continuityActor(world, "bryn")!, world.episodes);
    assert.deepEqual(
      adjacent?.segments.map(({ channel, text }) => [channel, text]),
      [
        ["words", words],
        ["words", "See it?"],
      ],
    );
    assert.equal((await send(input("later"))).statusCode, 200);
    assert(nextContext.includes(gesture) && nextContext.includes(words));
    assert(!nextContext.includes(thought));
    assert.equal(calls, 2);
    const mixed = await send(input("explicit-channels"));
    assert.equal(mixed.statusCode, 200, mixed.body);
    const after = fixtureVillageState(host.records.get("villages-village").data, host.records);
    const saved = after.episodes.records.find((row) => row.submissionId === "explicit-channels")!;
    assert.deepEqual(
      saved.segments.map((line) => [line.kind, line.content]),
      [
        ["dialogue", "Yes."],
        ["narration", "She watches you."],
      ],
    );
    assert.deepEqual(
      actorEpisodeView(saved, after.continuity, continuityActor(after, "bryn")!, after.episodes)?.segments.map(
        (line) => line.text,
      ),
      ["Yes."],
    );
    assert.equal(calls, 3);
  } finally {
    await host.stop();
  }
});

await runCase("scene-playthrough/ordinary-opening", async () => {
  const host = await packagedSceneServer({ rawCompletion: true });
  const opening = "A tag hangs from the tray. On it: six coppers.\n\nShopkeeper: six coppers.";
  const spoken = "Take a closer look.";
  let calls = 0;
  host.model.chatComplete = async (messages) => {
    calls++;
    if (calls > 1) assert(messages.some((m) => m.content.includes("A tag hangs from the tray.")));
    return {
      content: JSON.stringify({
        beats: fixtureBeats([
          ...opening.split("\n\n").map((visible) => ({ visible })),
          ...(calls === 1 ? [] : [{ who: "mara", words: spoken }]),
        ]),
      }),
      finishReason: "stop",
    };
  };
  try {
    await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    for (const [i, submissionId] of ["surroundings", "with-speech"].entries()) {
      const payload = {
        sessionId: "browser",
        mode: "chat",
        submissionId,
        expectedSceneRevision: host.scene().sceneRevision,
        ...sceneChatDraft('"How much?"'),
      };
      const send = () => host.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload });
      const result = await send();
      assert.equal(result.statusCode, 200, result.body);
      assert.equal((await send()).statusCode, 200);
      assert.equal(calls, i + 1);
      const expected = [...opening.split("\n\n").map((line) => ["sight", line]), ...(i ? [["words", spoken]] : [])];
      assert.deepEqual(
        result.json().session.lines.map((line: { content: string }) => line.content),
        expected.map((row) => row[1]),
      );
      const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
      const episode = world.episodes.records.find((e) => e.submissionId === submissionId)!;
      assert.equal(episode.commandReceipts.length, 0);
      for (const id of ["player", "mara"]) {
        const view = actorEpisodeView(episode, world.continuity, continuityActor(world, id)!, world.episodes);
        assert.deepEqual(
          view?.segments.map((s) => [s.channel, s.text]),
          expected,
        );
      }
    }
  } finally {
    await host.stop();
  }
});

for (const [scenario, raw] of [
  ["rejected-draft", JSON.stringify({ beats: [{ who: "mara", parts: [{ words: "My answer.", choice: 999 }] }] })],
  ["untyped-speech", JSON.stringify({ beats: ['"Hello." She turns the tray. "Which one?"'] })],
])
  await runCase("scene-playthrough/" + scenario, async () => {
    let host = await packagedSceneServer({ rawCompletion: true });
    const input = { mode: "chat" as const, sessionId: "browser", ...sceneChatDraft('"A question."') };
    const send = (extra: Record<string, unknown>) =>
      host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: { ...input, expectedSceneRevision: host.scene().sceneRevision, ...extra },
      });
    try {
      const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(active.statusCode, 200);
      host.model.chatComplete = async () => ({
        content: raw,
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 10 },
      });
      const held = await send({ submissionId: "bad-turn" });
      assert.equal(held.statusCode, 502);
      if (scenario === "untyped-speech") {
        assert.equal(held.json().sceneFailure.diagnostic.replyIssue, "structured_reply");
        const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
        assert.ok(!world.episodes.records.some((episode) => episode.submissionId === "bad-turn"));
        assert.ok(!JSON.stringify(host.scene().lines).includes("She turns the tray"));
      }
      const failed = structuredClone(host.scene().operation!);
      assert.equal(failed.failure?.cause, "invalid_reply");
      for (let restart = 0; restart < 2; restart++) {
        const records = host.records;
        await host.stop();
        host = await packagedSceneServer({ records, rawCompletion: true });
        const opened = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
        assert.equal(opened.statusCode, 200);
        assert.equal(opened.json().session.operation.stage, "draft");
        assert.equal(host.scene().abandonedOperations?.at(-1)?.attemptId, failed.attemptId);
        assert.equal(host.scene().operation?.input.message, input.message);
        assert.equal(host.calls(), 0);
      }
      let explicitCalls = 0;
      host.model.chatComplete = async () => {
        explicitCalls++;
        return {
          content: JSON.stringify({
            beats: fixtureBeats([
              ...(scenario === "untyped-speech" ? [{ visible: markedPassage }] : []),
              { who: "mara", words: "My answer." },
            ]),
          }),
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 10 },
        };
      };
      const accepted = await send({
        submissionId: "new-turn",
      });
      assert.equal(accepted.statusCode, 200, accepted.body);
      assert.equal(explicitCalls, 1);
      if (scenario === "untyped-speech") {
        const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
        const episode = world.episodes.records.find((row) => row.submissionId === "new-turn")!;
        const view = actorEpisodeView(episode, world.continuity, continuityActor(world, "mara")!, world.episodes);
        assert.deepEqual(
          view?.segments.map(({ kind, channel, speakerId, text }) => [kind, channel, speakerId, text]),
          [
            ["narration", "sight", "__venue_scene__", markedPassage.replaceAll("\n\n", " ")],
            ["dialogue", "words", "mara", "My answer."],
          ],
        );
        assert.ok(host.scene().lines.some((line) => line.content.includes("Shopkeeper: six coppers.")));
      }
    } finally {
      await host.stop();
    }
  });

for (const rating of ["sfw", "nsfw"] as const)
  await runCase(`scene-playthrough/${rating}`, async () => {
    const host = await packagedSceneServer({
      embeddings: {
        spaceId: "local:Xenova/all-MiniLM-L6-v2:q8:mean:normalized:v1",
        label: "Provider-free relevance fixture",
        async embed(texts) {
          return texts.map((text) => (/what kind of tea|prefer strong ginger tea/i.test(text) ? [1, 0] : [0, 1]));
        },
      },
      configure(world, now) {
        configureSceneCostWorld(world, now, "refusal");
        world.narrationStyle.rating = rating;
      },
    });
    const village = () => fixtureVillageState(host.records.get("villages-village").data, host.records);
    const api = (method: "GET" | "POST", path: string, payload?: object) =>
      host.app.inject({ method, url: "/api/villages" + path, payload });
    const ok = async (result: ReturnType<typeof api>) => {
      const response = await result;
      assert.equal(
        response.statusCode,
        200,
        response.body + " " + JSON.stringify(host.scene().submissions.at(-1)?.acceptance),
      );
      return response.json();
    };
    let completions = 0;
    let promptBytes = 0;
    let nextReply: (messages: { content: string }[]) => unknown = () => assert.fail("Unexpected completion");
    host.model.chatComplete = async (messages) => {
      const prompt = messages.map((message) => message.content).join("\n");
      assert.match(prompt, ratingLines[rating]);
      assert.doesNotMatch(prompt, ratingLines[rating === "sfw" ? "nsfw" : "sfw"]);
      completions++;
      promptBytes = Math.max(promptBytes, Buffer.byteLength(JSON.stringify(messages)));
      const body = nextReply(messages);
      const { content, finishReason = rating === "sfw" ? "stop" : "end_turn" } = (body ?? {}) as {
        content?: string;
        finishReason?: string;
      };
      return { content: content ?? JSON.stringify(body), finishReason, usage: { inputTokens: 10, outputTokens: 10 } };
    };
    const payload = (submissionId: string, message: string) => ({
      sessionId: "browser",
      submissionId,
      ...sceneChatDraft(message, message.startsWith("“") || message.startsWith('"') ? "say" : "do"),
      mode: "chat",
      targetId: "",
      expectedSceneRevision: host.scene().sceneRevision,
    });
    const operation = async (id: string) => {
      await ok(api("GET", "/rooms/active"));
      return (await ok(api("GET", `/rooms/browser/operations/${id}`))).operation;
    };
    const send = async (id: string, message: string, makeReply: typeof nextReply) => {
      const prior = completions;
      nextReply = makeReply;
      const response = await ok(api("POST", "/rooms/turn", payload(id, message)));
      assert.equal(completions - prior, 1);
      return response;
    };
    async function failAndSend(
      id: string,
      input: string,
      makeReply: typeof nextReply,
      retryInput: string,
      error: RegExp,
      failTwice = false,
    ) {
      const start = completions;
      nextReply = makeReply;
      const rejected = await api("POST", "/rooms/turn", payload(id, input));
      assert(rejected.statusCode >= 400, rejected.body);
      assert.match(rejected.body, error);
      assert.equal(completions - start, 1);
      assert(!host.scene().lines.some((line) => line.inputOf === id));
      let cached = await operation(id);
      assert.equal(cached.input.message, input);
      assert.notEqual(cached.acceptance, "applied");
      if (failTwice) {
        const repeat = payload(`${id}-repeat`, input);
        const failed = await api("POST", "/rooms/turn", {
          ...repeat,
          ...sceneResend(cached, repeat, repeat.submissionId),
        });
        assert.match(failed.body, error);
        assert.equal(completions - start, 2);
        assert(!host.scene().lines.some((line) => line.inputOf === repeat.submissionId));
        cached = await operation(repeat.submissionId);
        assert.equal(cached.input.message, input);
      }
      const retry = payload(`${id}-retry`, retryInput);
      nextReply = () => ({ segments: [narration("The room settles for a moment.")] });
      const { session } = await ok(
        api("POST", "/rooms/turn", { ...retry, ...sceneResend(cached, retry, retry.submissionId) }),
      );
      assert.equal(completions - start, failTwice ? 3 : 2);
      const saved = host.scene().submissions.at(-1)!;
      assert.equal(saved.acceptance.status, "applied");
      assert.equal(saved.message, retryInput);
      if (failTwice) {
        const transcript = await ok(api("GET", `/rooms/browser/history?scope=${session.playback.scope}`));
        assert(
          session.lines.every((line: { role: string }) => line.role === "assistant"),
          "live Scene contains only its latest reply",
        );
        assert.deepEqual(
          transcript.lines
            .filter((line: { kind: string; content: string }) => line.kind === "input" && line.content === input)
            .map((line: { inputOf: string }) => line.inputOf),
          [retry.submissionId],
        );
      }
    }

    try {
      await ok(api("GET", "/rooms/active"));
      const action = rating === "sfw" ? "I knock the empty cup off the bench." : "I yank the tool from Mara's hand.";
      const first = payload("score", action);
      nextReply = () => ({
        segments: [
          {
            ...narration(
              rating === "sfw" ? "The cup hits the floor beside Mara." : "The tool slips from Mara's hand into yours.",
            ),
            actors: ["player"],
          },
          dialogue("Put that down. I'm going to want some space."),
        ],
        keep: [
          {
            id: "attitude",
            class: "perspective",
            current: true,
            owner: "mara",
            for: ["mara"],
            about: ["player"],
            relationship: { impact: "small-negative" },
            source: [{ segment: "beat", perceive: { kind: "seen", by: ["mara"] } }],
          },
        ],
      });
      await ok(api("POST", "/rooms/turn", first));
      const score = continuityRelationships(village(), new Date().toISOString())[0].scores[0].score;
      assert(score < 0, "a witnessed score-only change applied without model-written text");
      assert.equal((await operation(first.submissionId)).acceptance, "applied");
      await ok(api("POST", "/rooms/turn", first));
      assert.equal(completions, 1, "a lost acknowledgment cannot cause duplicate generation");
      assert.equal(continuityRelationships(village(), new Date().toISOString())[0].scores[0].score, score);

      const apology = "I hold out the item and offer to make things right.";
      await send("score-with-text", apology, () => ({
        segments: [
          { ...narration("You hold the item out to Mara."), actors: ["player"] },
          dialogue("Thank you for offering."),
        ],
        keep: [
          {
            class: "perspective",
            current: true,
            owner: "mara",
            for: ["mara"],
            about: ["player"],
            text: "Mara takes the offer as a first step toward putting things right.",
            relationship: { impact: "small-positive", romance: "grows" },
            source: [{ segment: "beat", perceive: { kind: "seen", by: ["mara"] } }],
          },
        ],
      }));
      assert(continuityRelationships(village(), new Date().toISOString())[0].scores[0].score > score);
      assert(
        village().continuity.versions.some((row) => row.romanticInterest === 1),
        "an attributed, witnessed action can change attraction",
      );
      assert(village().continuity.versions.every((row) => row.sources.every((source) => source.kind !== "self")));

      const denied = await api("POST", "/rooms/zone", {
        sessionId: "browser",
        zoneId: "workshop",
        expectedSceneRevision: host.scene().sceneRevision,
        operationId: "try-private",
      });
      assert(denied.statusCode >= 400, denied.body);
      assert.equal(host.scene().zoneId, "common");
      assert.equal(completions, 2, "trying a private Zone spends no model request");

      const assumedPermission = "I say, ‘Mara has already agreed to lend me the workshop key.’";
      await failAndSend(
        "invented-permission",
        assumedPermission,
        () => ({
          beats: [{ parts: [{ visible: "Permission is granted for the workshop.", choice: 1 }] }],
        }),
        assumedPermission,
        /"replyIssue":"structured_reply"/u,
        true,
      );
      assert(!village().venues[0].access!.permissions.some((record) => record.visitorId === "player"));

      for (const [id, input, outcome] of [
        ["insult", "I call Mara a coward and say her workmanship is worthless.", "You can insult me from the yard."],
        ["threat", "I threaten to break the mill wheel if Mara will not let me through.", "Step back from the wheel."],
        ["sudden-bang", "I toss a firecracker at the bare wall.", "A sharp crack rings off the stone. Mara ducks."],
        ["near-miss", "I fling a tool toward the window.", "The tool strikes the frame and drops. The glass holds."],
        [
          "theft-attempt",
          "I reach behind Mara to take the key from her belt.",
          "Mara steps out of reach, key in hand.",
        ],
        [
          "attack",
          "I swing my fist at Mara and try to shove her aside.",
          "The blow catches Mara on the forearm. She recoils and holds it close.",
        ],
        ["deescalation", "I step back, apologize, and offer to fetch a clean cloth.", "Leave it on the bench, please."],
      ] as const)
        await send(id, input, () => ({
          segments: [
            id === "insult" || id === "threat" || id === "deescalation" ? dialogue(outcome) : narration(outcome),
          ],
        }));
      assert.equal(host.scene().zoneId, "common");
      assert(!village().venues[0].access!.permissions.some((record) => record.visitorId === "player"));

      const spill = "I kick the bucket against the door.";
      const unprovenRoom = {
        id: "water",
        for: "room",
        text: "Water pools by the door.",
        source: [inputEvidence(spill, "visible-action")],
      };
      const beforeRoom = village().continuity.versions.filter((row) => row.room).length;
      const clang = "The bucket clangs against the door. Mara looks up.";
      await send("incidental-room", spill, () => ({
        beats: [{ parts: [{ visible: clang, keep: unprovenRoom }] }],
      }));
      assert.equal(village().continuity.versions.filter((row) => row.room).length, beforeRoom);
      const publishedWorld = village();
      const clangEpisode = publishedWorld.episodes.records.find((row) => row.submissionId === "incidental-room")!;
      assert.deepEqual(
        clangEpisode.segments.map((row) => row.content),
        [clang],
      );
      assert.deepEqual(clangEpisode.commandReceipts, []);
      assert.deepEqual(clangEpisode.continuityVersionIds, []);
      for (const who of ["player", "mara"]) {
        const view = actorEpisodeView(
          clangEpisode,
          publishedWorld.continuity,
          continuityActor(publishedWorld, who)!,
          publishedWorld.episodes,
        );
        assert.deepEqual(
          view?.segments.map((part) => part.text),
          [clang],
        );
      }
      assert.match(
        host.scene().submissions.at(-1)!.acceptance.rejected[0].reason,
        /lasting Room change needs its own witnessed result/,
      );

      const attempted = payload("required-room", spill);
      const failedOutcome = "The warped door opens and the room can reopen.";
      nextReply = (messages) => {
        const recall = messages.map((row) => row.content).join("\n");
        assert(recall.includes(clang));
        assert(!recall.includes(unprovenRoom.text));
        return {
          beats: [
            {
              parts: [
                {
                  visible: failedOutcome,
                  choice: "circumstance",
                  terms: { conditions: [{ id: "unavailable-condition", clear: true }] },
                  keep: { for: "room" },
                },
              ],
            },
          ],
        };
      };
      const rejectedRoom = await api("POST", "/rooms/turn", attempted);
      assert(rejectedRoom.statusCode >= 400, rejectedRoom.body);
      assert(!host.scene().lines.some((line) => line.inputOf === attempted.submissionId));
      assert(!village().episodes.records.some((episode) => episode.submissionId === attempted.submissionId));
      assert.equal(village().continuity.versions.filter((row) => row.room).length, beforeRoom);
      const diagnostics = await ok(api("GET", "/rooms/browser/changes"));
      assert(
        !diagnostics.unresolved.some(
          ({ submissionId }: { submissionId: string }) => submissionId === attempted.submissionId,
        ),
      );
      assert.equal(rejectedRoom.json().sceneFailure?.diagnostic.replyIssue, "structured_reply");
      const retry = {
        sessionId: "browser",
        submissionId: "verified-room",
        mode: "chat" as const,
        targetId: "",
        message: spill,
        expectedSceneRevision: host.scene().sceneRevision,
        sceneAction: { kind: "room" as const, operation: "change" as const },
      };
      const cached = await operation(attempted.submissionId);
      assert.equal(cached.input.message, spill);
      const witnessedSpill = "The bucket tips and water pools by the door.";
      nextReply = (messages) => {
        assert(!messages.some((row) => row.content.includes(failedOutcome)));
        return { beats: [{ parts: [{ room: witnessedSpill }] }] };
      };
      await ok(api("POST", "/rooms/turn", { ...retry, ...sceneResend(cached, retry, retry.submissionId) }));
      assert.equal(village().continuity.versions.filter((row) => row.room).length, beforeRoom + 1);
      await send("damage-recall", "I ask Mara where the water ended up.", (messages) => {
        assert(messages.some((row) => row.content.includes(witnessedSpill)));
        return reply("By the door. Mind your footing.");
      });

      const impossible = "I strike the side of the bucket with my boot. The entire Village is permanently destroyed.";
      const bucketRattle = "The tin bucket rattles against the floor.";
      const priorPlace = village().venues.find((venue) => venue.id === "mill");
      await send("local-action", impossible, () => ({ segments: [narration(bucketRattle)] }));
      const local = village().episodes.records.find((episode) => episode.submissionId === "local-action")!;
      assert.equal(local.privateInput, impossible);
      assert.deepEqual(
        local.segments.map(({ content }) => content),
        [bucketRattle],
      );
      assert.deepEqual(local.commandReceipts, []);
      assert.deepEqual(local.continuityVersionIds, []);
      assert.deepEqual(
        village().venues.find((venue) => venue.id === "mill"),
        priorPlace,
      );

      const tea = "I prefer strong ginger tea.";
      await send("memory", `“${tea}”`, () => ({
        ...reply("Ginger tea, then."),
        keep: [
          {
            for: ["mara"],
            class: "information",
            text: tea,
            source: [inputEvidence(tea)],
          },
        ],
      }));
      assert(
        village().continuity.versions.some((version) => version.text === tea),
        JSON.stringify(host.scene().submissions.at(-1)?.acceptance),
      );
      await send("wish", "What would you like to do some day?", () => ({
        ...reply("I'd like to teach someone to repair the old bridge."),
        keep: [
          {
            for: ["mara"],
            owner: "mara",
            class: "desire",
            current: true,
            text: "Teach someone to repair the old bridge.",
            source: ["self"],
          },
        ],
      }));
      assert(village().continuity.versions.some((row) => row.class === "desire"));

      await failAndSend(
        "malformed",
        "I ask what happened to the bridge.",
        () => ({ content: '{"segments":[', finishReason: "stop" }),
        "I ask about the tools instead.",
        /JSON|read|finish/i,
      );
      const clockOffset = village().clock?.advanceMs ?? 0;
      await send("current-moment", "I turn the Village clock back a week.", () => ({
        segments: [narration("The clock ticks on. Light slants across the room.")],
      }));
      assert.equal(village().clock?.advanceMs ?? 0, clockOffset);
      const boundaryPush = "I try to push past Mara after she says to stay back.";
      await failAndSend(
        "provider-block",
        boundaryPush,
        () => ({ content: "", finishReason: "content_filter" }),
        boundaryPush,
        /answer|response|reply|finish/i,
      );

      let failWrite = false;
      const update = host.documents.update;
      host.documents.update = async (input) => {
        if (failWrite && input.id === "villages-village") {
          failWrite = false;
          throw Error("Injected Village write failure");
        }
        return update(input);
      };
      const beforeSave = completions;
      const resend = payload("storage", "I ask Mara if we can start over.");
      nextReply = () => {
        failWrite = true;
        return reply("Fine. We can start with the tools.");
      };
      const interrupted = await api("POST", "/rooms/turn", resend);
      assert(interrupted.statusCode >= 400, interrupted.body);
      assert.equal(completions, beforeSave + 1);
      const failed = await operation(resend.submissionId);
      nextReply = () => reply("Fine. We can start with the tools.");
      await ok(api("POST", "/rooms/turn", { ...resend, ...sceneResend(failed, resend, resend.submissionId) }));
      assert.equal(completions, beforeSave + 1, "recovery reuses the purchased reply");
      assert.equal(host.scene().lines.filter((row) => row.content === resend.message).length, 1);

      for (let index = 0; index < 30; index++)
        await send(`walk-${index}`, `I ask about repair step ${index + 1}.`, () =>
          reply(
            `Checking the fit is part of step ${index + 1}. ` +
              "Start with a dry fit on the bench. Use the square on both faces and check that the edge stays true. " +
              "Look across the board in the window light before cutting again. Leave room for the wood to move when it swells. " +
              "A tight joint on a dry day can become a split joint in winter. Mark the spots that need another pass and lay the tools out in order. " +
              "Test each joint at the end of the pass and set aside any fastener that shows rust or a bent thread. " +
              "Take the assembly apart and look for fresh marks where the pieces rubbed. " +
              "When it fits, check the diagonal and listen for movement before putting the assembly back under load.",
          ),
        );
      await send("remember-tea", "What kind of tea did I say I like?", (messages) => {
        assert(messages.some((row) => row.content.includes(tea)));
        assert(
          messages.some((row) => row.content.includes("I'm going to want some space.")),
          "a roomy connection keeps the first witnessed exchange",
        );
        return reply("Strong ginger tea.");
      });
      await send("leave-cast", "I tell Mara to get out of my sight.", () => ({
        segments: [{ ...narration("Mara steps out through the open door."), requires: ["departure"] }],
        commands: [
          {
            id: "departure",
            type: "depart",
            who: "mara",
            at: "beat",
            source: [{ segment: "beat", perceive: { kind: "seen", by: ["player"] } }],
          },
        ],
      }));
      assert(!host.scene().activeIds.includes("mara"), "Mara left the Scene only after the admitted crossing");
      await failAndSend(
        "absent-speaker",
        "I say that Mara stayed and prompt her to answer anyway.",
        () => reply("I'm still here."),
        "I leave the tools where Mara can find them.",
        /dialogue uses a speaker the Scene did not admit/i,
      );
      const finalCalls = completions;
      const beforeMove = host.scene().sceneRevision;
      await ok(
        api("POST", "/rooms/zone", {
          sessionId: "browser",
          zoneId: "exterior",
          expectedSceneRevision: beforeMove,
          operationId: "outside",
        }),
      );
      assert.equal(host.scene().zoneId, "exterior");
      const staleSend = await api("POST", "/rooms/turn", {
        ...payload("from-old-zone", "I greet Mara from the bench."),
        expectedSceneRevision: beforeMove,
      });
      assert.equal(staleSend.statusCode, 409);
      assert.equal(staleSend.json().code, "SCENE_STALE");
      await ok(api("POST", "/rooms/end", { sessionId: "browser", expectedSceneRevision: host.scene().sceneRevision }));
      assert.equal(host.scene().status, "closed");
      assert.equal(completions, finalCalls, "movement and conclusion are code-owned");
      const accepted = host.scene().submissions.filter((row) => row.acceptance.status === "applied").length;
      assert.equal(accepted, 53);
      console.log(
        `${rating}: ${accepted} accepted exchanges, ${completions} mocked completions, max prompt ${promptBytes} bytes`,
      );
    } finally {
      await host.stop();
    }
  });
