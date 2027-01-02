// Test cases: scene-passage/visitor, scene-passage/meet-from-do, scene-passage/composed-whisper, scene-passage/promises, scene-passage/shared-date, scene-passage/cup, scene-passage/doorway, scene-passage/private-history, scene-passage/private-guidance, scene-passage/late-arrival, scene-passage/shared-trip, scene-passage/room-history, scene-passage/unanswered, scene-passage/full-room, scene-passage/listener, scene-passage/voice, scene-passage/trailer, scene-passage/offer, scene-passage/reaction, scene-passage/repair-reply, scene-passage/assessment-boundaries, scene-passage/player-name, scene-passage/placeholder, scene-passage/return-evidence
import { sceneReadingSteps } from "../packages/villages/src/client/features/scenes/scene-dialogue.js";
import {
  personalOutcomes,
  personalTerms,
  type PersonalChoice,
} from "../packages/villages/src/shared/contracts/relationships.js";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mock } from "node:test";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { villageWorldScope } from "../packages/villages/src/server/domain/rules/village-identity.js";
import {
  fittedNarrationReadset,
  narrationContinuityContext,
} from "../packages/villages/src/server/domain/rules/narration-context.js";
import { continuitySourceUnit } from "../packages/villages/src/server/domain/rules/continuity.js";
import { captureContinuityContext } from "../packages/villages/src/server/domain/rules/continuity-context.js";
import { rejoinedSceneListeners } from "../packages/villages/src/server/domain/rules/scene-continuity.js";
import { rankRecallText } from "../packages/villages/src/server/domain/rules/continuity-retrieval.js";
import { estimatedTextTokens } from "../packages/villages/src/server/domain/rules/text-recall.js";
import { repairSceneLine } from "../packages/villages/src/server/domain/rules/scene-line-repair.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { fixtureSceneState, fixtureVillageState } from "./helpers/village-storage.fixture.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import { sceneDraftMessage } from "../packages/villages/src/shared/helpers/scene-composer.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { protectContinuity, continuityHolderKey } from "../packages/villages/src/server/domain/rules/continuity.js";
import { currentRoomViews } from "../packages/villages/src/server/domain/rules/continuity-retrieval.js";
import { actorEpisodeView, obsoleteWhisperReport } from "../packages/villages/src/server/domain/rules/episodes.js";
import { applyRelationshipRepair } from "../packages/villages/src/server/domain/rules/repair-relationships.js";
import { readScenePassage } from "../packages/villages/src/server/domain/rules/scene-passage.js";

// The packaged zoned calendar subclasses Date. Load it before mocking the clock.
await import(pathToFileURL(resolve("packages/villages/server.mjs")).href);
mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-10T20:00:00Z") });
type Host = Awaited<ReturnType<typeof packagedSceneServer>>;
async function send(h: Host, id: string, message: string, kind: "say" | "do" = "say", targetId = "", callZone = "") {
  const active = await h.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
  assert.equal(active.statusCode, 200, active.body);
  const scene = active.json().session;
  const res = await h.app.inject({
    method: "POST",
    url: "/api/villages/rooms/turn",
    payload: {
      mode: "chat",
      sessionId: scene.id,
      expectedSceneRevision: scene.sceneRevision,
      submissionId: id,
      targetId,
      ...(callZone && { sceneAction: { kind: "call", zoneId: callZone } }),
      ...(targetId && { sceneAction: { kind: "address", actorId: targetId } }),
      ...sceneChatDraft(kind === "say" ? JSON.stringify(message) : message, kind),
    },
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().session;
}
function episode(h: Host, id: string) {
  const state = fixtureVillageState(h.records.get("villages-village").data, h.records);
  const e = state.episodes.records.find((r) => r.submissionId === id)!;
  assert(e);
  return {
    e,
    view: (who: string) =>
      actorEpisodeView(e, state.continuity, continuityActor(state, who)!, state.episodes)?.segments ?? [],
  };
}

const viewNow = (h: Host, owner = "mara", target = "player") => {
  const { versions, records } = fixtureVillageState(h.records.get("villages-village").data, h.records).continuity;
  return versions.findLast(
    (v) => v.relationship && v.about[0].id === target && records.find((r) => r.id === v.rootId)?.owner?.id === owner,
  )?.text;
};

await runCase("scene-passage/reaction", async () => {
  const host = await packagedSceneServer({ rawCompletion: true });
  try {
    const demo = await packagedSceneServer({
      rawCompletion: true,
      configure(world) {
        world.playerPersonaName = "Rin";
      },
    });
    try {
      demo.model.chatComplete = async () => ({
        content:
          '[action player]: You give Mara your last dry coat.\n\nShe takes it. “I won’t forget this.”\n[memories]: [{"owner":"mara","about":"player","perspective":"I trust them."}]',
        finishReason: "stop",
      });
      await send(demo, "dry-coat", "I give her my coat.", "do");
      assert.equal(viewNow(demo), "I trust them.");
      // A new Send can refresh the visit. Check the already captured request
      // separately against a later persona edit, without refreshing the Scene.
      const world = fixtureVillageState(demo.records.get("villages-village")!.data, demo.records);
      const captured = narrationContinuityContext(
        { ...world, playerPersonaName: "Later name" },
        demo.scene(),
        world.venues[0],
        "captured-coat",
        "Who gave you that?",
        new Date().toISOString(),
        true,
        true,
        undefined,
        undefined,
        [],
        undefined,
        "mara",
      );
      assert(
        captured.parts.some(({ block }) => block.sharedExchange?.reply.startsWith("Rin (player) (witnessed action): ")),
      );
      const coat = episode(demo, "dry-coat");
      assert.equal(coat.e.segments[0].performedBy, "player");
      assert.equal(coat.view("mara")[0].text, "You give Mara your last dry coat.");
      demo.model.chatComplete = async (messages) => {
        const result = messages.findLast((m) => m.role === "assistant")!;
        assert(result.content.startsWith("Rin (player) (witnessed action): You give Mara your last dry coat."));
        assert(result.content.includes("I won’t forget this."));
        assert(!messages.some((m) => m.content.includes("I give her my coat.")));
        return {
          content:
            'A coat hangs on the peg.\n[memories]: [{"owner":"mara","about":"player","perspective":"I distrust them."}]',
          finishReason: "stop",
        };
      };
      await send(demo, "uncredited-coat", "I look around.", "do");
      assert.equal(viewNow(demo), "I trust them.");
      const decide = async (proposal: PersonalChoice | undefined, reply: string, id: string) => {
        demo.model.chatComplete = async () => ({ content: reply, finishReason: "stop" });
        const q = await demo.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            mode: "chat",
            sessionId: "browser",
            targetId: "mara",
            expectedSceneRevision: demo.scene().sceneRevision,
            submissionId: id,
            ...(proposal === "endExclusive"
              ? sceneChatDraft('"Can we keep seeing each other without being exclusive?"')
              : { message: proposal ? personalTerms[proposal] : "Can you keep this between us?" }),
            sceneAction: { kind: "whisper", actorId: "mara", proposal },
          },
        });
        assert.equal(q.statusCode, 200, q.body);
        assert(!q.body.includes("[agree]"));
        if (proposal)
          assert.equal(q.json().session.retryReply, undefined, "A relationship proposal cannot be rerolled");
        if (proposal)
          assert(
            q
              .json()
              .recordEvents.some(
                (event: { text: string }) =>
                  event.text ===
                  (episode(demo, id).e.personalDecision ? personalOutcomes[proposal] : "No new agreement"),
              ),
          );
        return episode(demo, id).e.personalDecision?.choice;
      };
      await decide(undefined, '“Of course.”\n[memories]: {"owner":"mara","perspective":"I need distance."}', "uneasy");
      assert.equal(viewNow(demo), "I need distance.");
      await decide(undefined, '“It helps.”\n[memories]: {"owner":"mara","perspective":"I feel safer."}', "eases");
      assert.equal(viewNow(demo), "I feel safer.");
      assert.equal(await decide("date", "“I'm not ready.”", "decline"), undefined);
      assert.equal(await decide("date", "[agree] “I was hoping you'd ask.”", "date"), "date");
      const profile = async (h: Host) =>
        (await h.app.inject({ method: "GET", url: "/api/villages/relationships" }))
          .json()
          .profiles.find((p: { characterId: string }) => p.characterId === "mara");
      assert((await profile(demo)).choices.includes("exclusive"));
      assert.equal(await decide("exclusive", "[agree] “Just us.”", "exclusive"), "exclusive");
      const reopened = await packagedSceneServer({ records: structuredClone(demo.records), rawCompletion: true });
      try {
        assert.equal((await profile(reopened)).milestones.at(-1).choice, "exclusive");
        const status = '"privateAgreement":{"resident":"mara","with":"player","status":"Dating exclusively"}';
        const mistaken = "I feel abandoned. I thought we had stopped dating.";
        reopened.model.chatComplete = async (m) => {
          assert(m.some((row) => row.content.includes(status)));
          return {
            content:
              "Mara: “I thought it was over.”\n[memories]: " +
              JSON.stringify([{ owner: "mara", perspective: mistaken }]),
            finishReason: "stop",
          };
        };
        const claim = "We never agreed to date.";
        const conversation = await send(reopened, "together", claim);
        assert(!JSON.stringify(conversation.lines).includes(mistaken));
        assert.equal(viewNow(reopened), mistaken);
        assert(!episode(reopened, "together").e.personalDecision);
        reopened.model.chatComplete = async (m) => {
          const text = m.map((row) => row.content).join("\n");
          const [history, facts] = text.split("## Current Scene reference");
          assert(history.includes(claim) && history.includes("I thought it was over."));
          assert(history.includes(mistaken) && !history.includes(status));
          assert(facts.includes(status) && !facts.includes(mistaken));
          return { content: "Mara looks away.", finishReason: "stop" };
        };
        await send(reopened, "disagreement", "Where do we stand?");
        assert.equal((await profile(reopened)).dating, "exclusive");
        const fit = reopened.model.fitContext;
        reopened.model.fitContext = (messages, options) => {
          const result = fit(messages, options);
          return messages.some((m) => m.content.includes(mistaken))
            ? { ...result, messages: [], trimmed: true }
            : result;
        };
        reopened.model.chatComplete = async (m) => {
          const text = m.map((row) => row.content).join("\n");
          assert(!text.includes(mistaken) && text.includes(status));
          return { content: "Mara nods.", finishReason: "stop" };
        };
        await send(reopened, "pressure", "Take your time.");
      } finally {
        await reopened.stop();
      }
      assert((await profile(demo)).choices.includes("endExclusive"));
      assert.equal(await decide("endExclusive", 'Mara: "I need time."', "wait"), undefined);
      assert.equal((await profile(demo)).dating, "exclusive");
      assert.equal(await decide("endExclusive", '[agree] Mara: "Yes, we can try that."', "open"), "endExclusive");
      assert.equal((await profile(demo)).dating, "date");
      assert(!(await profile(demo)).choices.includes("endExclusive"));
      assert.equal(await decide("separate", "“I understand.”", "ended"), "separate");
      assert((await profile(demo)).choices.includes("date"));
      const visibility = async (h: Host) => {
        const res = await h.app.inject("/api/villages/agendas?characterId=mara");
        assert.equal(res.statusCode, 200, res.body);
        return res.json().visibility;
      };
      assert.equal(await visibility(demo), "known");
      assert.deepEqual((await profile(demo)).choices, ["date"]);
      demo.model.chatComplete = async () => ({
        content: '“You promised.”\n[memories]: {"owner":"mara","perspective":"I feel betrayed."}',
        finishReason: "stop",
      });
      await send(demo, "breach", "I told everyone.");

      demo.model.chatComplete = async (messages) => {
        assert(messages.some((m) => m.content.includes("I feel betrayed.")));
        return { content: "She turns away.", finishReason: "stop" };
      };
      await send(demo, "after-breach", "How are we?");
    } finally {
      await demo.stop();
    }
    const trailer = '\n[memories]: {"owner":"mara","perspective":"I trust them and want more."}';
    const line = "Mara reaches for my hand. “I knew I could trust you. I love you too.”";
    let calls = 0;
    host.model.chatComplete = async (m) => {
      calls++;
      const reminder = m.find((row) => row.content.includes("my complete current view"))!.content;
      assert(m.at(-2)!.content.startsWith("[spoken]"));
      assert(!m.at(-2)!.content.includes("lasting trust"));
      assert.match(reminder, /lasting change.*my complete current view/u);
      assert.equal(reminder.includes('For Do, use "about":"player"'), m.at(-2)!.content.includes("I offer my hand."));
      assert(!m.at(-1)!.cacheBreakpoint);
      return { content: line + trailer, finishReason: "stop" };
    };
    await checkSharedExperience(trailer);
    const mixed = await packagedSceneServer({ rawCompletion: true });
    try {
      mixed.model.chatComplete = host.model.chatComplete;
      await mixed.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      const response = await mixed.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          mode: "chat",
          sessionId: "browser",
          expectedSceneRevision: mixed.scene().sceneRevision,
          submissionId: "mixed-reaction",
          ...sceneDraftMessage([
            { kind: "do", text: "I offer my hand." },
            { kind: "say", text: '"I kept your confidence when they pressed me. I love you, Mara."' },
          ]),
        },
      });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(viewNow(mixed), "I trust them and want more.");
    } finally {
      await mixed.stop();
    }
    calls = 0;
    const session = await send(host, "changed", "I kept your confidence when they pressed me. I love you, Mara.");
    assert(!JSON.stringify(session).includes("[memories]"));
    const { e, view } = episode(host, "changed");
    assert.equal(e.segments[0].content, line);
    assert(!JSON.stringify(view("player")).includes("I trust them"));
    assert.equal(viewNow(host), "I trust them and want more.");
    const cold = await packagedSceneServer({ rawCompletion: true, records: structuredClone(host.records) });
    try {
      await send(cold, "changed", "I kept your confidence when they pressed me. I love you, Mara.");
      assert.equal(viewNow(cold), "I trust them and want more.");
      cold.model.chatComplete = async (m) => {
        calls++;
        assert(!m.some((r) => r.content.includes('"owner":"mara","perspective"')));
        assert(m.some((r) => r.content.includes("I trust them and want more.")));
        return {
          content:
            line +
            (calls === 2
              ? trailer.replace("mara", "absent")
              : calls === 3
                ? trailer + trailer
                : calls === 4
                  ? trailer
                  : trailer.replace("I trust them and want more.", "I feel betrayed.")),
          finishReason: "stop",
        };
      };
      await send(cold, "absent", "Was that all?");
      await send(cold, "twice", "How are you?");
      await send(cold, "do", "I set the book down.", "do");
      assert.equal(viewNow(cold), "I trust them and want more.");
      await send(cold, "cooler", "I made it up to get you to help me.");
      assert.equal(viewNow(cold), "I feel betrayed.");
      assert.equal(calls, 5);
    } finally {
      await cold.stop();
    }
  } finally {
    await host.stop();
  }
});

await runCase("scene-passage/repair-reply", async () => {
  const host = await packagedSceneServer({ rawCompletion: true });
  const lines = ["Mara shakes her head.", "“I have a book to finish.”"];
  const question = "Will you have dinner?";
  const correction = "Mara is cooking pasta tonight.";
  try {
    let calls = 0;
    host.model.chatComplete = async () => {
      calls++;
      return { content: lines.join("\n\n"), finishReason: "stop" };
    };
    await send(host, "published", question);
    const listing = await host.app.inject({
      method: "GET",
      url: "/api/villages/repair/records?topic=world&section=scenes",
    });
    const row = listing.json().records.find((r: { title: string }) => r.title.includes("latest reply"));
    assert.deepEqual(row.source, lines);
    const review = {
      method: "POST" as const,
      url: "/api/villages/repair/review",
      payload: {
        recordId: row.id,
        expectedRecord: row.token,
        operationId: "reply-repair",
        action: "correct",
        knowers: [],
        values: { text: correction },
      },
    };
    const prepared = await host.app.inject(review);
    assert.equal(prepared.statusCode, 200, prepared.body);
    const { id, token } = prepared.json();
    const result = await host.app.inject({ method: "POST", url: "/api/villages/repair/apply", payload: { id, token } });
    assert.equal(result.statusCode, 200, result.body);
    const stale = await host.app.inject({ ...review, payload: { ...review.payload, operationId: "stale-repair" } });
    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(calls, 1);
    const cold = await packagedSceneServer({ rawCompletion: true, records: structuredClone(host.records) });
    try {
      const playback = await cold.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      for (const line of lines)
        assert(playback.json().session.lines.some((r: { content: string }) => r.content === line));
      cold.model.chatComplete = async (m) => {
        calls++;
        const next = m.map((r) => r.content).join("\n");
        assert(next.includes(question) && next.includes(correction));
        assert(lines.every((line) => !next.includes(line)));
        assert(next.includes("lasting change"));
        return {
          content: '“Pasta. Want some?”\n[memories]: {"owner":"mara","perspective":"I trust them."}',
          finishReason: "stop",
        };
      };
      await send(cold, "follow-correction", "I would love to help. What are you making?");
      const profiles = (await cold.app.inject({ method: "GET", url: "/api/villages/relationships" })).json().profiles;
      assert.equal(viewNow(cold), "I trust them.");
      assert(!JSON.stringify(profiles).includes("I trust them."));
      assert.equal(calls, 2);
      cold.model.chatComplete = async (m) => {
        assert(m.some((q) => q.content.includes("[room]")));
        return { content: "[room] A copper pot sits on the stove.", finishReason: "stop" };
      };
      const post = async (path: string, extra: object = {}) => {
        const a = (await cold.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
        const r = await cold.app.inject({
          method: "POST",
          url: "/api/villages/rooms/" + path,
          payload: { sessionId: a.id, expectedSceneRevision: a.sceneRevision, ...extra },
        });
        assert.equal(r.statusCode, 200, r.body);
        return r.json();
      };
      const room = await post("turn", {
        mode: "chat",
        targetId: "",
        submissionId: "pot",
        message: "I put the pot on the stove.",
        sceneAction: { kind: "room", operation: "change" },
      });
      assert(!room.recordEvents.some((event: { text: string }) => event.text === "Room entry added"));
      await post("end");
      const closed = await cold.app.inject({
        method: "GET",
        url: "/api/villages/repair/records?topic=world&section=scenes",
      });
      const group = closed.json().records.filter((r: { summary: string }) => lines.some((l) => r.summary.includes(l)));
      assert.equal(group.length, 1);
      assert.equal(group[0].id, row.id);
      assert.equal(group[0].fields[0].value, correction);
      const again = await cold.app.inject({
        ...review,
        payload: {
          ...review.payload,
          operationId: "amend-reply",
          expectedRecord: group[0].token,
          values: { text: "Mara is making soup." },
        },
      });
      assert.equal(again.statusCode, 200, again.body);
      const amended = await cold.app.inject({
        method: "POST",
        url: "/api/villages/repair/apply",
        payload: { id: again.json().id, token: again.json().token },
      });
      assert.equal(amended.statusCode, 200, amended.body);
    } finally {
      await cold.stop();
    }
  } finally {
    await host.stop();
  }
});

await runCase("scene-passage/room-history", async () => {
  const shared = await packagedSceneServer({ rawCompletion: true });
  try {
    const beforeWind = viewNow(shared);
    shared.model.chatComplete = async () => ({
      content:
        '[room new] The wind blows the shutter open.\n\nMara: “Cold.”\n[memories]: [{"owner":"mara","about":"player","perspective":"I blame them."}]',
      finishReason: "stop",
    });
    await send(shared, "wind-only", "I try to open the shutter.", "do");
    assert.equal(viewNow(shared), beforeWind);
    const wind = episode(shared, "wind-only");
    assert(!wind.e.segments.some((line) => line.performedBy));
    assert(wind.view("mara").some((row) => row.text === "The wind blows the shutter open."));
    shared.model.chatComplete = async () => ({
      content:
        '[room new] A dry coat hangs by the fire.\n\n[action player]: You hang your coat within Mara’s reach.\n\nShe takes it. “Thanks.”\n[memories]: [{"owner":"mara","about":"player","perspective":"I trust them."}]',
      finishReason: "stop",
    });
    await send(shared, "dry-coat", "I offer my coat.", "do");
    assert.equal(viewNow(shared), "I trust them.");
    assert.equal(episode(shared, "dry-coat").e.segments.filter((line) => line.performedBy === "player").length, 1);
  } finally {
    await shared.stop();
  }
  const h = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      world.villagers = [];
      world.spontaneousEvents = false;
    },
    configureScene(scene) {
      scene.activeIds = [];
      scene.participants = [];
      scene.sceneAttendance!.occupants = [];
      scene.accompanying = [];
    },
  });
  const attempt = "I try to make a fleet of twelve.";
  const action = "You crease a single square of linen into a boat.";
  const first = "A white boat rests on the windowsill.";
  const current = "The wind has blown the white boat onto the floor.";
  try {
    const mark = "A tiny green apple hangs beside the crooked branch.";
    h.model.chatComplete = async () => ({
      content: [action, mark, "[room new] " + first].join("\n\n"),
      finishReason: "stop",
    });
    await returnToMill(h, await send(h, "fold", attempt, "do"));
    h.model.chatComplete = async (messages) => {
      const prompt = messages.map((m) => m.content).join("\n");
      const number = /\[room (\d+)\] "A white boat rests/u.exec(prompt)?.[1];
      assert(number);
      return { content: "[room " + number + "] " + current, finishReason: "stop" };
    };
    await returnToMill(h, await send(h, "wind", "I listen.", "do"));
    const cold = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
    try {
      const wind = episode(cold, "wind");
      assert(wind.view("player").some((line) => line.text === current));
      assert(!wind.e.segments.some((line) => line.performedBy));
      let prompt = "";
      cold.model.chatComplete = async (messages) => {
        prompt = messages.map((m) => m.content).join("\n");
        return { content: "A floorboard creaks.", finishReason: "stop" };
      };
      await send(cold, "return", "I look around.", "do");
      assert(prompt.includes(current));
      assert(prompt.includes(action) && prompt.includes("Past observation only"));
      assert(!prompt.includes(first) && !prompt.includes(attempt));
      await send(cold, "find-apple", "I look for the green apple on the crooked branch.", "do");
      assert(prompt.includes(mark));
    } finally {
      await cold.stop();
    }
  } finally {
    await h.stop();
  }
});

await runCase("scene-passage/unanswered", async () => {
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      world.villagers = [];
    },
    configureScene(scene) {
      scene.activeIds = [];
      scene.participants = [];
      scene.sceneAttendance!.occupants = [];
      scene.accompanying = [];
    },
  });
  const words = "I brought the basket back.";
  let calls = 0;
  try {
    host.model.chatComplete = async (messages) => {
      calls++;
      const prompt = messages.map((message) => message.content).join("\n");
      assert.match(prompt, /The player is alone here/);
      assert.doesNotMatch(prompt, /Write a social scene|Residents can initiate|Weave words and gestures/);
      return { content: "The handle creaks.", finishReason: "stop" };
    };
    const play = await send(host, "empty-say", words);
    assert.equal(calls, 0);
    assert.equal(play.lines.at(-1).content, "Nobody answers.");
    const { e } = episode(host, "empty-say");
    assert.deepEqual(e.commandReceipts, []);
    assert.deepEqual(
      e.actors.map(({ id }) => id),
      ["player"],
    );
    const cold = await packagedSceneServer({ records: structuredClone(host.records), rawCompletion: true });
    try {
      cold.model.chatComplete = host.model.chatComplete;
      const repeated = await send(cold, "empty-say", words);
      assert.equal(calls, 0);
      const log = await cold.app.inject({
        method: "GET",
        url: `/api/villages/rooms/${repeated.id}/history?scope=${repeated.playback.scope}`,
      });
      assert.equal(log.statusCode, 200, log.body);
      assert.ok(repeated.historyVersion);
      assert.equal(repeated.historyVersion, log.json().version);
      assert.deepEqual(
        log.json().lines.map((line: { content: string }) => line.content),
        [JSON.stringify(words), "Nobody answers."],
      );
      assert.equal(episode(cold, "empty-say").e.id, e.id);
      const unanswered = await send(cold, "empty-call", "Is anyone outside?", "say", "", "exterior");
      assert.equal(unanswered.lines.at(-1).content, "Nobody answers.");
      assert.equal(calls, 0);
      await send(cold, "empty-do", "I lift the basket.", "do");
      assert.equal(calls, 1);
      for (const [id, draft] of [
        ["thought", sceneChatDraft("I wonder about the handle.")],
        [
          "mixed",
          sceneDraftMessage([
            { kind: "say", text: '"Is anyone there?"' },
            { kind: "do", text: "I pull the handle." },
          ]),
        ],
      ] as const) {
        const scene = cold.scene();
        const reply = await cold.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            mode: "chat",
            sessionId: scene.id,
            expectedSceneRevision: scene.sceneRevision,
            submissionId: id,
            ...draft,
          },
        });
        assert.equal(reply.statusCode, 200, reply.body);
      }
      assert.equal(calls, 3);
      const aside = "I hope they never see the chipped handle.";
      cold.model.chatComplete = async (messages) => {
        assert(messages.some((row) => row.content.includes("[room new]")));
        assert(!messages.at(-1)!.content.includes(aside));
        return { content: "**[room new]** A basket rests by the door.", finishReason: "stop" };
      };
      const mixed = await cold.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: cold.scene().id,
          expectedSceneRevision: cold.scene().sceneRevision,
          mode: "chat",
          submissionId: "alone-mixed",
          ...sceneDraftMessage([
            { kind: "say", text: aside },
            { kind: "do", text: "I set the basket by the door." },
          ]),
        },
      });
      assert.equal(mixed.statusCode, 200, mixed.body);
      const local = fixtureVillageState(cold.records.get("villages-village").data, cold.records);
      assert(local.continuity.versions.some((v) => v.room && v.text === "A basket rests by the door."));
      assert(!JSON.stringify(local.episodes.records.at(-1)?.segments).includes("[room new]"));
      assert(!mixed.body.includes("[room new]"));
      cold.model.chatComplete = async (messages) => {
        assert(!JSON.stringify(messages).includes(aside));
        return { content: "The basket stays put.", finishReason: "stop" };
      };
      await send(cold, "alone-after", "I step back.", "do");
      const mark = "A tiny green apple hangs beside the crooked branch.";
      cold.model.chatComplete = async () => ({ content: mark, finishReason: "stop" });
      await returnToMill(cold, await send(cold, "observe", "I look up.", "do"));
      const prompts: string[] = [];
      cold.model.chatComplete = async (messages) => {
        prompts.push(messages.map((m) => m.content).join("\n"));
        return { content: "The wind dies down.", finishReason: "stop" };
      };
      await send(cold, "elsewhere", "I try the door handle.", "do");
      await send(cold, "remember", "I look for the green apple on the crooked branch.", "do");
      assert(!prompts[0].includes(mark));
      assert(prompts[1].includes(mark) && prompts[1].includes("Past observation only"));
      assert(!prompts[1].includes(aside));
      const pickup = "You lift the wicker basket off the step and carry it away.";
      cold.model.chatComplete = async (messages) => {
        const prompt = messages.map((m) => m.content).join("\n");
        const number = /\[room (\d+)\] "A basket rests by the door\."/u.exec(prompt)?.[1];
        assert(number);
        assert(prompt.includes("Keep passing effects in the story."));
        return { content: "[remove " + number + "] " + pickup, finishReason: "stop" };
      };
      const taken = await send(cold, "take-basket", "I pick up the wicker basket.", "do");
      assert(
        episode(cold, "take-basket")
          .view("player")
          .some((row) => row.text === pickup),
      );
      const end = await cold.app.inject({
        method: "POST",
        url: "/api/villages/rooms/end",
        payload: { sessionId: taken.id, expectedSceneRevision: taken.sceneRevision },
      });
      assert.equal(end.statusCode, 200, end.body);
      const outside = await packagedSceneServer({ records: structuredClone(cold.records), rawCompletion: true });
      try {
        const entry = await outside.app.inject({
          method: "POST",
          url: "/api/villages/rooms",
          payload: { venueId: "mill", zoneId: "exterior" },
        });
        assert.equal(entry.statusCode, 200, entry.body);
        const placed = "A wicker basket sits by the front gate.";
        outside.model.chatComplete = async (messages) => {
          const prompt = messages.map((m) => m.content).join("\n");
          assert(prompt.includes(pickup), prompt.slice(-1500));
          assert(!prompt.includes("A basket rests by the door.") && !prompt.includes(aside));
          return { content: "[room new] " + placed, finishReason: "stop" };
        };
        await returnToMill(outside, await send(outside, "set-down", "I put the wicker basket beside the gate.", "do"));
        const world = fixtureVillageState(outside.records.get("villages-village").data, outside.records);
        const baskets = (zoneId: string) =>
          currentRoomViews(world, { kind: "room", placeId: "mill", zoneId }, new Date().toISOString())
            .filter((v) => v.version.text.includes("basket"))
            .map((v) => v.version.text);
        assert.deepEqual(baskets("common"), []);
        assert.deepEqual(baskets("exterior"), [placed]);
      } finally {
        await outside.stop();
      }
    } finally {
      await cold.stop();
    }
  } finally {
    await host.stop();
  }
});

await runCase("scene-passage/listener", async () => {
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      world.venues[0].zones!.find((zone) => zone.id === "exterior")!.seen = false;
    },
    configureScene(scene) {
      scene.activeIds = [];
      scene.accompanying = [{ characterId: "mara", zoneId: "exterior" }];
      scene.sceneAttendance!.occupants[0].zoneId = "exterior";
    },
  });
  try {
    let calls = 0;
    host.model.chatComplete = async () => {
      calls++;
      return { content: JSON.stringify({ words: "I hear you." }), finishReason: "stop" };
    };
    const words = "I brought the green basket.";
    const play = await send(host, "out-of-sight", words);
    assert.equal(calls, 0);
    assert.equal(play.lines.at(-1).content, "Nobody answers.");
    const { e, view } = episode(host, "out-of-sight");
    assert(
      !e.grounding.some((row) =>
        row.perceptions.some((p) => p.actorId === "mara" && p.channel === "words" && p.text.includes(words)),
      ),
    );
    assert(!view("mara").some((row) => row.text === "Nobody answers."));
  } finally {
    await host.stop();
  }
});

async function checkGroupRecall() {
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      const resident = world.villagers[0];
      world.villagers.push({
        ...structuredClone(resident),
        characterId: "kit",
        incarnation: "kit:first",
        cardSnapshot: { ...resident.cardSnapshot!, id: "kit", name: "Kit" },
      });
    },
  });
  const prompt = "That ribbon was my idea.";
  const gesture = "Kit moves the button.";
  const question = "Mara: “The ribbon, the pin or the button?”";
  const response = "Kit: “The pin and the button.”";
  try {
    host.model.chatComplete = async () => ({
      content: [
        "[action kit]: " + gesture,
        "A pin lies nearby.",
        question,
        "[action mara]: Mara points at the pin.",
        response,
        '[memories]: [{"owner":"mara","about":"kit","perspective":"I trust Kit to speak plainly."}]',
      ].join("\n\n"),
      finishReason: "stop",
    });
    await send(host, "notions", prompt);
    assert.equal(viewNow(host, "mara", "kit"), "I trust Kit to speak plainly.");
    const state = fixtureVillageState(host.records.get("villages-village").data, host.records);
    const capture = (sharedDialogue: boolean) =>
      captureContinuityContext(state, ["mara", "kit"], "Ribbon", new Date().toISOString(), undefined, undefined, 1, {
        sharedDialogue,
      });
    assert.equal(capture(false).prompt.relationships?.[0].perspective, "I trust Kit to speak plainly.");
    // The reaction depends on both Kit's words and a visible deed.
    // A joint resident meeting only renders their shared dialogue.
    assert.equal(capture(true).prompt.relationships, undefined);
    const h = await packagedSceneServer({ records: structuredClone(host.records), rawCompletion: true });
    try {
      h.model.chatComplete = async (messages) => {
        const cut = messages.findLastIndex((m) => m.cacheBreakpoint);
        const situation = messages[cut - 1];
        const reply = messages[cut];
        assert.equal(situation.role, "user");
        assert(situation.content.endsWith('Player: "' + prompt + '"'));
        assert.equal(reply.role, "assistant");
        assert.equal(
          reply.content,
          [
            "Kit (witnessed action): " + gesture,
            "A pin lies nearby.",
            question,
            "Mara (witnessed action): Mara points at the pin.",
            response,
          ].join("\n\n"),
        );
        const fitted = messages.map((m) => m.content).join("\n");
        for (const fact of [prompt, gesture, question, response]) assert.equal(fitted.split(fact).length, 2);
        assert(!fitted.includes("Mentions in one exchange"));
        return {
          content:
            'Mara: “The ribbon! Did I move the button?”\n[memories]: [{"owner":"kit","about":"mara","perspective":"The ribbon! Did I move the button?"}]',
          finishReason: "stop",
        };
      };
      await send(h, "ask", "Whose idea was the ribbon? Who moved the button?");
      assert.equal(viewNow(h, "kit", "mara"), "The ribbon! Did I move the button?");
      // Neither a resident echoing an idea nor the player's next question
      // changes the earlier speech or the identity of a witnessed performer.
      const turn = episode(h, "notions");
      assert.equal(turn.e.segments.find((s) => s.content === gesture)?.performedBy, "kit");
      for (const who of ["player", "kit", "mara"]) assert(turn.view(who).some((s) => s.text === gesture));
      let calls = 0;
      h.model.chatComplete = async (messages) => {
        calls++;
        const cut = messages.findLastIndex((m) => m.cacheBreakpoint);
        const exchange = messages.slice(cut - 3, cut + 1);
        assert.deepEqual(
          exchange.map((m) => m.role),
          ["user", "assistant", "user", "assistant"],
        );
        assert(exchange[0].content.endsWith('Player: "' + prompt + '"'));
        assert(exchange[1].content.startsWith("Kit (witnessed action): " + gesture));
        assert.equal(exchange[3].content, "Mara: “The ribbon! Did I move the button?”");
        const fitted = messages.map((m) => m.content).join("\n");
        const feelings = fitted.split("\n").find((line) => line.startsWith("Private Perspectives"));
        assert(feelings?.includes("I trust Kit to speak plainly."));
        assert(!feelings?.includes("The ribbon! Did I move the button?"));
        assert.equal(fitted.split("The ribbon! Did I move the button?").length, 2);
        assert(!messages.some((m) => m.content.includes("Mara (witnessed action): " + gesture)));
        const tail = messages.slice(cut + 1);
        const current = tail.findIndex((m) => m.content === "## Current player submission");
        assert(current >= 0);
        assert(tail[current + 1].content.endsWith('"Was it me who moved it?"'));
        return { content: "Kit: “I moved it.”", finishReason: "stop" };
      };
      await send(h, "ask-again", "Was it me who moved it?");
      assert.equal(calls, 1);
      assert.equal(episode(h, "ask-again").e.segments[0].speakerId, "kit");
    } finally {
      await h.stop();
    }
    // Dropping the exchange also drops its attribution, even if a later speaker echoes the same word.
    host.model.chatComplete = async () => ({
      content:
        'Kit: “Which button?”\n[memories]: [{"owner":"kit","about":"player","perspective":"I am glad they noticed."}]',
      finishReason: "stop",
    });
    await send(host, "echo", "I saw a button.");
    const fit = host.model.fitContext;
    host.model.fitContext = (messages, options) => {
      const result = fit(messages, options);
      return messages.some((m) => m.content.includes(gesture)) ? { ...result, messages: [], trimmed: true } : result;
    };
    let fitted = "";
    host.model.chatComplete = async (messages) => {
      fitted = messages.map((m) => m.content).join("\n");
      return { content: "Mara waits.", finishReason: "stop" };
    };
    await send(host, "source", "Who mentioned the button?");
    assert(fitted.includes("Which button?"));
    assert(fitted.includes("I am glad they noticed."));
    assert(!fitted.includes(gesture));
    assert(!fitted.includes(prompt));
    assert(!fitted.includes("I trust Kit to speak plainly."), "A private opinion cannot replace a trimmed exchange");
    assert.equal(viewNow(host, "mara", "kit"), "I trust Kit to speak plainly.");
    assert(!fitted.includes("Kit (witnessed action)"));
    assert(!fitted.includes(question));
  } finally {
    await host.stop();
  }
}

function changingGroup() {
  return packagedSceneServer({
    rawCompletion: true,
    configure(w, now) {
      w.spontaneousEvents = false;
      w.timeZone = "America/Los_Angeles";
      const mara = w.villagers[0];
      const day = [
        { startMinute: 0, endMinute: 721, venueId: "mill", zoneId: "common", activity: "Here", flexible: true },
        {
          startMinute: 721,
          endMinute: 723,
          venueId: w.venues[1].id,
          zoneId: "exterior",
          activity: "Away",
          flexible: true,
        },
        { startMinute: 723, endMinute: 1440, venueId: "mill", zoneId: "common", activity: "Returned", flexible: true },
      ];
      w.villagers.push({
        ...structuredClone(mara),
        characterId: "kit",
        incarnation: "kit:first",
        cardSnapshot: { ...mara.cardSnapshot!, id: "kit", name: "Kit" },
        agenda: agendaFixture({
          generatedAt: now,
          day,
          activeDay: { dateKey: now.slice(0, 10), weekday: "Thursday", scheduleInformed: false, blocks: day },
        }),
      });
    },
  });
}
async function checkReunion() {
  const start = Date.now();
  const h = await changingGroup();
  try {
    const prompts: string[] = [];
    h.model.chatComplete = async (messages) => {
      prompts.push(messages.map((m) => m.content).join("\n"));
      return { content: "Mara: “Fine.”", finishReason: "stop" };
    };
    const first = await send(h, "together", "Let’s choose a table.");
    assert(first.activeIds.includes("kit"));
    mock.timers.tick(120000);
    const apart = await send(h, "without-kit", "The window seat is free.");
    assert.deepEqual(apart.activeIds, ["mara"]);
    mock.timers.tick(120000);
    const back = await send(h, "reunion", "Good afternoon.");
    assert(back.activeIds.includes("kit"));
    assert(!prompts[1].includes("rejoinedPlayer"));
    assert(prompts[2].includes('"rejoinedPlayer":["kit"]'));
    assert(prompts[2].includes("Let’s choose a table."));
    assert(prompts[2].includes("[Heard by player and Mara before Kit joined]"));
    assert(!prompts[2].includes("Away"));
    assert(!episode(h, "without-kit").view("kit").length);
    const state = fixtureVillageState(h.records.get("villages-village").data, h.records);
    const letter = (id: string) =>
      JSON.stringify(
        captureContinuityContext(state, ["player", id], "window seat", new Date().toISOString(), "correspondence")
          .prompt,
      );
    assert(letter("kit").includes("Let’s choose a table."));
    assert(!letter("kit").includes("The window seat is free."));
    assert(letter("mara").includes("The window seat is free."));
    mock.timers.tick(60 * 60000);
    await send(h, "after-pause", "Another cup?");
    assert(!prompts[3].includes("rejoinedPlayer"));
    assert(prompts[3].includes("Last shared exchange") && prompts[3].includes("Good afternoon."));
    assert(prompts[3].includes("Let’s choose a table."));
  } finally {
    await h.stop();
    mock.timers.setTime(start);
  }
}

async function checkDepartedSpeaker() {
  const h = await changingGroup();
  const words = "I never mailed the letter.";
  const view = "I believe Kit sent it.";
  const start = Date.now();
  try {
    h.model.chatComplete = async () => ({
      content:
        "Kit: “" + words + "”\n[memories]: " + JSON.stringify([{ owner: "mara", about: "kit", perspective: view }]),
      finishReason: "stop",
    });
    const first = await send(h, "letter", "Did the letter go out?");
    assert.equal(viewNow(h, "mara", "kit"), view);
    const end = await h.app.inject({
      method: "POST",
      url: "/api/villages/rooms/end",
      payload: { sessionId: first.id, expectedSceneRevision: first.sceneRevision },
    });
    assert.equal(end.statusCode, 200, end.body);
    mock.timers.tick(120000);
    const entry = await h.app.inject({
      method: "POST",
      url: "/api/villages/rooms",
      payload: { venueId: "mill", zoneId: "common" },
    });
    assert.equal(entry.statusCode, 200, entry.body);
    assert.deepEqual(entry.json().session.activeIds, ["mara"]);
    let calls = 0;
    h.model.chatComplete = async (messages) => {
      const prompt = messages.map((m) => m.content).join("\n");
      const visible = ++calls === 1;
      assert.equal(prompt.includes(words), visible);
      assert.equal(prompt.includes(view), visible);
      return { content: "Mara: “Ask Kit.”", finishReason: "stop" };
    };
    await send(h, "letter-again", "What about Kit?");
    const fit = h.model.fitContext;
    h.model.fitContext = (messages, options) => {
      const result = fit(messages, options);
      return messages.some((m) => m.content.includes(words)) ? { ...result, messages: [], trimmed: true } : result;
    };
    await send(h, "letter-squeezed", "And Kit?");
    assert.equal(calls, 2);
    assert.equal(viewNow(h, "mara", "kit"), view);
  } finally {
    await h.stop();
    mock.timers.setTime(start);
  }
}

async function checkPrivateBelief() {
  const h = await packagedSceneServer({ rawCompletion: true });
  const words = "I didn't put your name on the poster.";
  const opinion = "I feel seen. They put my name on it.";
  let calls = 0;
  try {
    h.model.chatComplete = async () => {
      calls++;
      return {
        content:
          "Mara: “You put my name on it?”\n[memories]: " +
          JSON.stringify([{ owner: "mara", about: "player", perspective: opinion }]),
        finishReason: "stop",
      };
    };
    const first = await send(h, "poster", words);
    assert(!JSON.stringify(first.lines).includes(opinion));
    const world = fixtureVillageState(h.records.get("villages-village").data, h.records);
    const saved = world.continuity.versions.find((v) => v.relationship && v.text === opinion)!;
    assert.deepEqual(
      saved.sources.map((s) => [s.kind, s.actorId, s.excerpt]),
      [["speech", "player", words]],
    );
    assert(!world.continuity.versions.some((v) => v.class !== "perspective" && v.text.includes(opinion)));
    // The same private judgment must never double as a citable actor Memory
    // in correspondence or planning. With no room for the source, omit it.
    const capture = (share: number) =>
      captureContinuityContext(
        world,
        ["player", "mara"],
        "Poster?",
        new Date().toISOString(),
        undefined,
        undefined,
        share,
      );
    const letter = capture(1);
    assert.equal(letter.prompt.relationships?.find((r) => r.for === "mara")?.perspective, opinion);
    assert(!letter.prompt.entries.some((entry) => entry.id === saved.rootId));
    assert(!letter.supplied.some((target) => target.id === saved.rootId));
    assert(!Object.values(letter.historical).some((s) => s.excerpt === opinion));
    assert(Object.values(letter.historical).some((s) => s.actorId === "player" && s.excerpt === words));
    assert(!JSON.stringify(capture(0).prompt).includes(opinion));
    const continuity = narrationContinuityContext(
      world,
      h.scene(),
      world.venues[0],
      "belief",
      "Poster?",
      new Date().toISOString(),
      true,
      true,
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      [],
      64000,
      true,
      { kind: "room", actors: ["mara"] },
    );
    const feeling = continuity.parts.find((part) => part.block.text.includes(opinion))!;
    assert.equal(feeling.contextKind, "perspective");
    assert.deepEqual(feeling.block.requiresEvidence, [["episode-context:" + saved.sources[0].episodeId]]);
    const orphan = fittedNarrationReadset(world, continuity, [feeling.block.evidenceId!]);
    assert.deepEqual(orphan.admission.provenance, {});
    assert.deepEqual(orphan.admission.supplied, []);
    assert.deepEqual(orphan.source.historical, {});
    const cold = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
    try {
      cold.model.chatComplete = async (messages) => {
        calls++;
        const text = messages.map((m) => m.content).join("\n");
        const [background, current] = text.split("## Current Scene reference");
        assert.equal(background.split(words).length, 2);
        assert(background.includes('["mara","player","' + opinion + '"]'));
        assert(!current.includes(opinion));
        assert.equal(text.split(opinion).length, 2);
        assert.equal(messages.filter((m) => m.cacheBreakpoint).length, 2);
        assert(!messages.some((m) => m.role === "assistant" && m.content.includes(opinion)));
        return { content: "Mara: “Wait.”", finishReason: "stop" };
      };
      await send(cold, "poster-again", "Who did I credit?");
      assert.equal(calls, 2);
      // Drop the full exchange, while leaving room for the exact initiating words.
      const fit = cold.model.fitContext;
      cold.model.fitContext = (messages, options) => {
        const result = fit(messages, options);
        return messages.some((m) => m.content.includes("You put my name on it?"))
          ? { ...result, messages: [], trimmed: true }
          : result;
      };
      cold.model.chatComplete = async (messages) => {
        calls++;
        const text = messages.map((m) => m.content).join("\n");
        assert(!text.includes("You put my name on it?"));
        assert.equal(text.split(words).length, 2);
        assert.equal(text.split(opinion).length, 2);
        return { content: "Mara nods.", finishReason: "stop" };
      };
      await send(cold, "poster-compact", "Tea?");
      cold.model.fitContext = (messages, options) => {
        const result = fit(messages, options);
        return messages.some((m) => m.role === "assistant" && m.content.includes("You put my name on it?"))
          ? { ...result, messages: [], trimmed: true }
          : result;
      };
      cold.model.chatComplete = async (messages) => {
        calls++;
        const text = messages.map((m) => m.content).join("\n");
        assert.equal(text.split("You put my name on it?").length, 2);
        assert.equal(text.split(words).length, 2);
        assert.equal(text.split(opinion).length, 2);
        assert(!text.includes("matching excerpts"));
        return { content: "Mara nods.", finishReason: "stop" };
      };
      await send(cold, "poster-lookup", "Poster?");
      assert.equal(calls, 4);
    } finally {
      await cold.stop();
    }
  } finally {
    await h.stop();
  }
}

await runCase("scene-passage/full-room", async () => {
  await checkPrivateBelief();
  await checkDepartedSpeaker();
  await checkReunion();
  await checkGroupRecall();
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world, now) {
      const resident = world.villagers[0];
      for (const id of ["kit", "nell", "jay"])
        world.villagers.push({
          ...structuredClone(resident),
          characterId: id,
          incarnation: id + ":first",
          cardSnapshot: { ...resident.cardSnapshot!, id, name: id },
        });
      world.visitors = [
        {
          ...structuredClone(resident),
          characterId: "guest",
          incarnation: "guest:first",
          visitsEnabled: true,
          visitsRevision: "enabled",
          cardSnapshot: { ...resident.cardSnapshot!, id: "guest", name: "Guest" },
          trip: { arrivedAt: now, leavesAt: new Date(Date.parse(now) + 86400000).toISOString(), venueId: "mill" },
        },
      ];
      for (const [owner, subject] of [
        ["kit", "mara"],
        ["kit", "guest"],
        ["guest", "kit"],
      ])
        applyRelationshipRepair(
          world,
          owner,
          subject,
          {
            operationId: owner + "-" + subject,
            recordId: "",
            action: "correct",
            values: { perspective: "I still want to make time for her." },
            knowers: [],
            expectedRecord: "",
          },
          now,
        );
    },
    configureScene(scene) {
      scene.accompanying!.push({ characterId: "guest", zoneId: "common" });
    },
  });
  const gesture = "Mara draws the green cup closer.";
  const promise = "I’ll save you the last slice.";
  const aside = "[murmuring] “Still warm” — a pause — “if we're lucky.”";
  const turn = "Mara turns the cup.";
  const mixed = "Mara looks up. Mara: “Here?” Mara pauses. Mara: “Really?”";
  const shown = "Mara looks up. “Here?” Mara pauses. “Really?”";
  const literal = "Mara reads “A note. Mara: yes.”";
  const unchanged = [
    literal,
    'Mara turns. kit: "Here."',
    "Mara reads a card: Mara: “Yes.”",
    "Mara waits. Kit nods. Mara: “Yes.”",
    "Mara smiles. Mara: “Here?” Kit says “Yes.”",
    "Mara smiles. Mara: “Here?” Kit nods. Mara: “Really?”",
    "Mara, I heard Kit say “Wait.”",
    "Mara laughs. Mara: “Me?” Kit turns. Kit: “Yes.” Mara smiles. Mara: “Really?”",
  ];
  try {
    host.model.chatComplete = async (messages) => {
      assert.doesNotMatch(messages[0].content, /react in turn/);
      const attitudes = messages.find((row) => row.content.includes("Private Perspectives"))?.content;
      assert(attitudes?.includes('["kit","mara","I still want to make time for her."]'));
      assert.doesNotMatch(attitudes, /"guest"|\["mara","kit"/);
      assert(messages.some((m) => m.content.includes("Continue from the last exchange")));
      const format = messages[1].content;
      assert(
        messages[0].content.startsWith("## Writing direction\n\nYou are the GM of a character-driven social game"),
      );
      assert(messages[0].content.includes("their own voice"));
      assert(messages[0].content.includes("Leave their next choice open"));
      assert(format.includes("original speaker or witnessed deed"));
      assert(!format.includes("quick interruption or comeback"));
      const names = ["Mara", "jay", "kit", "nell"];
      assert(format.includes("Quote each spoken line."));
      assert(format.includes("Profile name: “words”"));
      assert(format.includes("exactly as shown at the start of their profile, without the ID"));
      assert(!messages.some((m) => m.content.includes("Full name:")));
      assert(format.includes("Keep narration and actions outside the dialogue"));
      assert(format.includes("Repeat the name when speech resumes."));
      assert(format.includes("what someone chose then"));
      for (const name of names) {
        assert(!format.includes(name + ":"), "The format must not script a turn for each resident");
        assert(messages[0].content.includes("## Character: " + name));
      }
      assert(!messages.some((m) => m.content.includes("Name: ")), "Do not model a placeholder speaker");
      assert(
        messages.some((m) => m.content.includes("give the invitation its own line as Profile name: [plan] “words”")),
      );
      const sharedHours = messages.flatMap((m) => m.content.split("\n").filter((s) => s.includes(": Thu free ")));
      assert.equal(sharedHours.length, 1);
      assert(sharedHours[0].startsWith("All residents here:"));
      const changes = messages.find((m) => m.content.includes("[memories]"))!.content;
      assert(changes.includes('"owner":"listener ID","about":"subject ID","perspective":"how I feel about them now"'));
      assert.doesNotMatch(changes, /private line|per pair/);
      assert(changes.includes("without retelling events"));
      assert(!changes.includes("[memories]: []"));
      assert(changes.includes("lasting view, append [memories]"));
      assert(changes.includes("someone’s own words"));
      assert.equal(changes, format);
      const continuation = messages.at(-1)!.content;
      assert(!continuation.includes("come right back"));
      assert.doesNotMatch(continuation, /\[memories\]|Profile name/);
      assert(continuation.includes("Match the player's pace"));
      assert(continuation.includes("a line or two"));
      assert(messages[0].content.includes("Stay with the person addressed"));
      assert(!continuation.includes("perspective"));
      assert(!changes.includes("[plan]") && changes.includes("[action ID]:"));
      assert(changes.includes("without retelling events or assuming a reply"));
      assert(messages[0].content.includes("Leave new offers open for the player"));
      const schedule = messages.findIndex((m) => m.content.includes(sharedHours[0]));
      assert(schedule > 1 && schedule < messages.length - 3);
      assert(messages[schedule].content.includes(sharedHours[0] + "\nIf a resident with listed hours invites"));
      assert.equal(messages.filter((m) => m.content.includes("[plan]")).length, 1);
      assert(messages[1].cacheBreakpoint);
      return {
        content:
          "Mara:\n“Wait.”\n\n" +
          [aside, mixed, "Mara (witnessed action): " + turn, ...unchanged].join("\n\n") +
          "\n\n[action mara]: " +
          gesture +
          "\nKit: “Is that the last one?”\nMara: “" +
          promise +
          '”\n**[memories]**: [{"owner":"kit","about":"mara","perspective":"I trust them."},{"owner":"nell","about":"player","perspective":"I trust them."},{"owner":"guest","about":"player","perspective":"I trust them."}]',
        finishReason: "stop",
      };
    };
    const first = await send(host, "cup-promise", "I’ll leave the cup after closing.");
    assert.deepEqual(first.activeIds.toSorted(), ["jay", "kit", "mara", "nell"]);
    const admitted = host.scene();
    assert(!admitted.accompanying?.some((row) => row.characterId === "guest"));
    assert.equal(admitted.sceneAttendance?.occupants.find((row) => row.characterId === "guest")?.zoneId, "exterior");
    async function checkWitnesses(h: Host) {
      const profiles = (await h.app.inject("/api/villages/relationships")).json().profiles;
      assert(!JSON.stringify(profiles).includes("I trust them."));
      assert.equal(viewNow(h, "kit", "mara"), "I trust them.");
      assert.equal(viewNow(h, "nell"), "I trust them.");
      assert(!viewNow(h, "guest"));
      const { view, e } = episode(h, "cup-promise");
      const { versions } = fixtureVillageState(h.records.get("villages-village").data, h.records).continuity;
      const fromPlayer = versions.filter((v) => v.relationship && v.about[0]?.id === "player");
      assert.deepEqual(
        fromPlayer.flatMap((v) => v.sources.filter((s) => s.episodeId === e.id).map((s) => s.kind)),
        ["speech"],
      );
      assert(e.segments.some((s) => s.speakerId === "mara" && s.content === promise));
      assert(e.segments.some((s) => s.speakerId === "mara" && s.kind === "dialogue" && s.content === "Wait."));
      assert(
        first.lines.some(
          (l: { content: string; speakerId: string }) => l.speakerId === "mara" && l.content === "Wait.",
        ),
      );
      assert(e.segments.some((s) => s.speakerId === "kit" && s.content === "Is that the last one?"));
      assert(e.segments.some((s) => s.performedBy === "mara" && s.content === gesture));
      assert(e.segments.some((s) => s.kind === "narration" && !s.contributorId && s.content === aside));
      assert(first.lines.some((line: { content: string }) => line.content === aside));
      assert(first.lines.some((line: { content: string }) => line.content === turn));
      const echo = e.segments.find((s) => s.content === turn)!;
      assert.equal(echo.kind, "narration");
      assert(!echo.performedBy && !echo.contributorId && !echo.suggestsPlan);
      assert(!JSON.stringify(e.segments).includes("(witnessed action)"));
      const saved = e.segments.find((s) => s.content === mixed)!;
      assert.equal(saved.kind, "narration");
      assert.equal(saved.respondentId, "mara");
      assert.equal(saved.contributorId, undefined);
      assert(!saved.suggestsPlan);
      assert(
        first.lines.some((l: { content: string; speakerId: string }) => l.content === shown && l.speakerId === "mara"),
      );
      for (const content of unchanged) {
        assert(e.segments.some((s) => s.content === content));
        if (content !== literal) assert(!e.segments.find((s) => s.content === content)?.respondentId);
        assert(first.lines.some((l: { content: string }) => l.content === content));
      }
      assert(!JSON.stringify(e.segments).includes("[memories]"));
      for (const id of [...first.activeIds, "guest"]) {
        assert.equal(
          view(id).some((row) => row.text === "Wait." && row.channel === "words"),
          id !== "guest",
        );
        assert.equal(
          view(id).some((row) => row.text === turn),
          id !== "guest",
        );
        assert.equal(
          view(id).some((row) => row.text === mixed),
          id !== "guest",
        );
        assert.equal(
          view(id).some((row) => row.text === aside),
          id !== "guest",
        );
        assert.equal(
          view(id).some((row) => row.text.includes(promise)),
          id !== "guest",
        );
        assert.equal(
          view(id).some((row) => row.text.includes(gesture)),
          id !== "guest",
        );
      }
    }
    await checkWitnesses(host);
    const cold = await packagedSceneServer({ records: structuredClone(host.records), rawCompletion: true });
    try {
      mock.timers.tick(60000);
      const kettleReply = "Mara puts the kettle on.\n\nA laugh from the table. “Whose kettle?”";
      const tea = [
        ["Mara", "I saved you the seat by the window."],
        ["kit", "Who left the lid off my kettle?"],
        ["jay", "Your kettle? Read the initials."],
        ["kit", "I did. I was hoping you hadn’t."],
        ["nell", "Those are mine. Both of you, out of my kitchen."],
        ["Mara", "Tea tomorrow, just us?"],
      ];
      cold.model.chatComplete = async (messages) => {
        assert.deepEqual(
          messages.filter((row) => row.cacheBreakpoint).map((row) => row.role),
          ["user", "assistant"],
        );
        const witnessed = messages.findLast((m) => m.role === "assistant")!.content;
        assert(witnessed.includes("Mara (witnessed action): " + gesture));
        assert(witnessed.includes("Mara: “" + promise + "”"));
        assert(!witnessed.includes("Mara (witnessed action): “" + promise));
        assert(messages.some((row) => row.content.includes("save you the last slice")));
        assert(messages.some((row) => row.role === "assistant" && row.content.includes("Mara: “Wait.”")));
        assert(messages.some((row) => row.content.includes(aside)));
        assert(messages.some((row) => row.content.includes(turn)));
        assert(!messages.some((row) => row.content.includes("(witnessed action): " + turn)));
        assert(
          messages.some((row) => row.content.includes("Mara looks up.\nMara: “Here?” Mara pauses.\nMara: “Really?”")),
        );
        assert(!messages.some((row) => row.content.includes(mixed)));
        assert(messages.some((row) => row.content.includes("leave the cup after closing")));
        const last = messages.findLastIndex((row) => row.cacheBreakpoint);
        assert.equal(messages.at(-3)!.content, "## Current player submission");
        assert(messages.at(-2)!.content.endsWith('"Is the kettle on?"'));
        assert(!messages.at(-1)!.content.includes("[plan]"));
        assert(!messages.at(-1)!.cacheBreakpoint);
        assert.equal(messages.filter((row) => row.content.includes("Is the kettle on?")).length, 1);
        const reference = messages
          .slice(last + 1, -3)
          .map((row) => row.content)
          .join("\n");
        assert.doesNotMatch(reference, /\[memories\]/u);
        assert.match(reference, /For scheduling only\.[\s\S]*\[plan\]/u);
        assert.match(messages[1].content, /\[action ID\][^\n]*\[memories\]/u);
        assert(reference.includes("Private Perspectives") && reference.includes("I trust them."));
        assert(reference.includes("Never use opinions as testimony or assume reciprocity."));
        assert(!reference.includes("private impressions cannot transfer credit"));
        return {
          content: kettleReply + '\n\n["Only I know the hiding place."]\n\n["The code is amber."]\n\n[memories]: []',
          finishReason: "stop",
        };
      };
      const kettle = await send(cold, "kettle", "Is the kettle on?");
      const returned = episode(cold, "kettle");
      assert(kettle.lines.some((line: { content: string }) => line.content === "Mara puts the kettle on."));
      assert.doesNotMatch(JSON.stringify([kettle, returned.e]), /hiding place|code is amber/);
      for (const id of first.activeIds)
        assert(returned.view(id).some((line) => line.text === "Mara puts the kettle on."));
      await checkWitnesses(cold);
      cold.model.chatComplete = async (messages) => {
        assert.doesNotMatch(JSON.stringify(messages), /hiding place|code is amber/);
        // A gesture before an unlabelled quote does not identify the speaker.
        assert.equal(messages.findLast((m) => m.role === "assistant")!.content, kettleReply);
        assert(messages[1].content.includes("Profile name: “words”"));
        return {
          content:
            tea
              .map(([name, words], i) => name + (i === tea.length - 1 ? ": [plan] “" : ": “") + words + "”")
              .join("\n") +
            "\n[memories]: " +
            JSON.stringify([
              {
                owner: "mara",
                ...(messages.some((m) => m.content.includes("Omit about for player speech."))
                  ? {}
                  : { about: "player" }),
                perspective: "I feel wanted.",
              },
              { owner: "jay", about: "mara", perspective: "I envy her nerve. I thought Kit had asked first." },
            ]),
          finishReason: "stop",
        };
      };
      const visit = await send(cold, "cup-return", "Mara, is there still time for tea?");
      const { e, view } = episode(cold, "cup-return");
      // The player asked for tea. Mara chose to suggest tomorrow.
      const state = fixtureVillageState(cold.records.get("villages-village")!.data, cold.records);
      const sourcesOf = (text: string) =>
        state.continuity.versions
          .find((v) => v.relationship && v.text === text)
          ?.sources.map((s) => [s.actorId, s.excerpt]);
      assert.deepEqual(sourcesOf("I feel wanted."), [["player", "Mara, is there still time for tea?"]]);
      assert.deepEqual(sourcesOf("I envy her nerve. I thought Kit had asked first."), [
        ["mara", tea[0][1]],
        ["mara", tea.at(-1)![1]],
      ]);
      assert.doesNotMatch(JSON.stringify(visit.lines), /feel wanted|envy her nerve/);
      const offers = (await cold.app.inject("/api/villages/rooms/browser/offers")).json();
      assert.equal(offers.residents.find((r: { id: string }) => r.id === "mara").suggestsPlan, true);
      assert.equal(offers.appointments.length, 0);
      const expected = tea.map(([name, words]) => [name.toLowerCase(), words]);
      assert.deepEqual(
        e.segments.map((s) => [s.speakerId, s.content]),
        expected,
      );
      assert.deepEqual(
        visit.lines.slice(-tea.length).map((s: { speakerId: string; content: string }) => [s.speakerId, s.content]),
        expected,
      );
      for (const id of ["player", ...first.activeIds])
        assert.deepEqual(
          view(id).map((s) => [s.speakerId, s.text]),
          expected,
        );
      await checkWitnesses(cold);
      // Even a confident claim and a contradictory stage direction cannot move a witness.
      const departure = "Jay slips outside and shuts the door.";
      const denial = "Mara pushes Kit’s gift back across the table. “You shouldn’t have opened my mail.”";
      cold.model.chatComplete = async (messages) => {
        const exchange = messages.findLast((row) => row.role === "assistant")!.content;
        assert.doesNotMatch(exchange, /\[plan\]|\[memories\]/u);
        assert.equal(exchange, tea.map(([name, words]) => name + ": “" + words + "”").join("\n\n"));
        const after = messages
          .slice(messages.findLastIndex((m) => m.role === "assistant") + 1, -3)
          .map((m) => m.content)
          .join("\n");
        const [background, facts] = after.split("## Current Scene reference");
        assert(background.includes('["jay","mara","I envy her nerve. I thought Kit had asked first."]'));
        assert(facts.includes('"confirmedAppointments":[]'));
        assert.doesNotMatch(facts, /Kit had asked first|Private Perspectives/);
        assert(!exchange.includes("Kit had asked first"));
        assert(messages.at(-2)!.content.includes("Was it Kit who invited me?"));
        assert(messages.some((m) => m.content.includes('["mara","player","I feel wanted."]')));
        assert(messages.some((row) => row.content.includes("[action ID]:")));
        assert(!messages.some((row) => row.content.includes(" -> listenerID")));
        return {
          content:
            departure +
            "\n\nMara: “Good morning.”\n\n[action mara]: " +
            denial +
            '\n\n[action nell]: Nell offers a seat.\n[memories]: [{"owner":"kit","about":"mara","perspective":"I feel betrayed."},{"owner":"guest","about":"nell","perspective":"I trust them."}]',
          finishReason: "stop",
        };
      };
      const result = await send(cold, "cup-dispute", "Was it Kit who invited me?");
      assert(result.lines.some((l: { content: string }) => l.content === departure));
      assert.deepEqual(result.activeIds.toSorted(), first.activeIds.toSorted());
      assert(
        episode(cold, "cup-dispute")
          .view("jay")
          .some((s) => s.text === denial),
      );
      assert(result.lines.some((l: { content: string }) => l.content === denial));
      assert(!JSON.stringify(result.lines).includes("->"));
      const profiles = (await cold.app.inject("/api/villages/relationships")).json().profiles;
      assert(!JSON.stringify(profiles).includes("I feel betrayed."));
      assert.equal(viewNow(cold, "kit", "mara"), "I feel betrayed.");
      assert(!viewNow(cold, "mara", "kit") && !viewNow(cold, "guest", "nell"));
      const reopened = await packagedSceneServer({ records: structuredClone(cold.records), rawCompletion: true });
      try {
        reopened.model.chatComplete = async (messages) => {
          const context = messages.find((m) => m.content.includes("Private Perspectives"))?.content;
          assert(!context?.includes("Past tension."), "Do not blame the greeting for the whole exchange.");
          assert(messages.some((m) => m.content.includes("opened my mail")));
          assert(messages.some((m) => m.content.includes("Good morning.")));
          assert(!messages.some((m) => m.content.includes("[action mara -> kit cooler]")));
          const history = messages.findLastIndex((m) => m.role === "assistant");
          assert(messages[history].content.includes(departure));
          assert(!messages[history].content.includes("I feel betrayed."));
          assert(context?.includes('["kit","mara","I feel betrayed."]'));
          const frame = messages.slice(history + 1, -3).flatMap((m) => m.content.split("\n"));
          const rule = frame.findIndex((line) => line.includes("presentHereNow sets who can hear"));
          assert(rule >= 0);
          assert.deepEqual(JSON.parse(frame[rule + 1]).presentHereNow.sort(), ["player", ...first.activeIds].sort());
          return { content: "jay: “I heard her.”", finishReason: "stop" };
        };
        const heard = await send(reopened, "cup-heard", "Jay left. Did anyone else hear that?");
        assert.equal(heard.lines.at(-1).speakerId, "jay");
        assert.equal(episode(reopened, "cup-heard").e.segments[0].speakerId, "jay");
        reopened.model.chatComplete = async (messages) => {
          assert.equal(messages.findLast((m) => m.role === "assistant")!.content, "jay: “I heard her.”");
          assert(messages.some((m) => m.content.includes("Exclude the player’s speech")));
          assert(!messages.at(-2)!.content.includes("Keep it casual"));
          return {
            content:
              'kit: “I will take it.”\n[memories]: [{"owner":"jay","about":"kit","perspective":"I can rely on Kit."},{"owner":"jay","perspective":"I trust the player."}]',
            finishReason: "stop",
          };
        };
        const split = await reopened.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: heard.id,
            expectedSceneRevision: heard.sceneRevision,
            submissionId: "cup-split",
            mode: "chat",
            ...sceneChatDraft('"Where do things stand?" Keep it casual. "Will you take it?"'),
          },
        });
        assert.equal(split.statusCode, 200, split.body);
        assert.equal(viewNow(reopened, "jay", "kit"), "I can rely on Kit.");
        assert.notEqual(viewNow(reopened, "jay"), "I trust the player.");
        assert(!JSON.stringify(episode(reopened, "cup-split").e.grounding).includes("Keep it casual"));
        reopened.model.chatComplete = async (messages) => {
          const next = messages.map((row) => row.content).join("\n");
          assert.doesNotMatch(next, /Keep it casual|I trust the player\./u);
          assert(next.includes("I can rely on Kit."));
          assert.equal(messages.findLast((m) => m.role === "assistant")!.content, "kit: “I will take it.”");
          return { content: "Kit takes the parcel.", finishReason: "stop" };
        };
        await send(reopened, "cup-after", "Where do things stand?");
        const tail = "*Kit takes a sip.* “Or perhaps not.”";
        reopened.model.chatComplete = async () => ({
          content:
            "Mara: “I was wrong.” " +
            tail +
            '\n[memories]: [{"owner":"kit","about":"mara","perspective":"Her admission matters to me."}]',
          finishReason: "stop",
        });
        const admission = await send(reopened, "admission", "And now?");
        assert(!JSON.stringify(admission.lines).includes("Her admission matters"));
        const saved = episode(reopened, "admission");
        assert.deepEqual(
          saved.e.segments.map((s) => s.content),
          ["I was wrong.", tail],
        );
        assert.equal(saved.e.segments[0].speakerId, "mara");
        assert.equal(saved.e.segments[1].kind, "narration");
        assert(!saved.e.segments[1].respondentId);
        assert(
          sceneReadingSteps(admission.lines, "admission").some(
            (s) => s.speakerId === "mara" && s.text === "“I was wrong.” Kit takes a sip. “Or perhaps not.”",
          ),
        );
        assert(!saved.e.segments[1].performedBy && !saved.e.segments[1].contributorId);
        assert(saved.view("kit").some((s) => s.text === "I was wrong." && s.channel === "words"));
        assert(!saved.view("guest").length);
        assert.equal(viewNow(reopened, "kit", "mara"), "Her admission matters to me.");
        reopened.model.chatComplete = async (messages) => {
          assert(messages.some((m) => m.content.includes("Her admission matters to me.")));
          assert(messages.some((m) => m.role === "assistant" && m.content === "Mara: “I was wrong.” " + tail));
          assert(!messages.some((m) => m.content.includes("Mara: " + tail)));
          return { content: "Kit nods.", finishReason: "stop" };
        };
        await send(reopened, "after-admission", "Kit?");
        reopened.model.chatComplete = async () => ({
          content:
            "Mara: “I said *wait*, I never—” Kit looks away. “Go on.”\nKit: “Sorry.” He sets the cup down. “I interrupted.”" +
            '\n[memories]: [{"owner":"kit","about":"mara","perspective":"I owe her a chance to finish."}]',
          finishReason: "stop",
        });
        const cut = await send(reopened, "interruption", "What were you saying?");
        const interrupted = episode(reopened, "interruption");
        assert.deepEqual(
          interrupted.e.segments.map((s) => [s.speakerId, s.content]),
          [
            ["mara", "I said *wait*, I never—"],
            ["__venue_scene__", "Kit looks away. “Go on.”"],
            ["kit", "Sorry."],
            ["__venue_scene__", "He sets the cup down. “I interrupted.”"],
          ],
        );
        assert(!interrupted.e.segments[1].performedBy && !interrupted.e.segments[1].contributorId);
        assert(!interrupted.view("guest").length);
        assert.equal(viewNow(reopened, "kit", "mara"), "I owe her a chance to finish.");
        assert(!JSON.stringify(cut.lines).includes("owe her"));
        reopened.model.chatComplete = async (messages) => {
          assert.equal(
            messages.findLast((m) => m.role === "assistant")!.content,
            "Mara: “I said *wait*, I never—” Kit looks away. “Go on.”\n\nkit: “Sorry.” He sets the cup down. “I interrupted.”",
          );
          return { content: "Kit waits.", finishReason: "stop" };
        };
        await send(reopened, "after-interruption", "Please continue.");
        const correction = "Kit silently put the cup down.";
        const repository = createVillageRepository(() => reopened.documents as never);
        await repository.mutateAuthority(
          (state) =>
            repairSceneLine(
              state,
              interrupted.e.id + ":" + interrupted.e.segments[1].id,
              correction,
              "repair-interruption",
              new Date().toISOString(),
            ),
          { memories: true },
        );
        const corrected = await packagedSceneServer({
          rawCompletion: true,
          records: structuredClone(reopened.records),
        });
        try {
          corrected.model.chatComplete = async (messages) => {
            assert(messages.some((m) => m.content.includes(correction)));
            assert(messages.some((m) => m.role === "assistant" && m.content.includes("I said *wait*, I never—")));
            assert(!messages.some((m) => m.content.includes("Kit looks away.")));
            return { content: "Kit nods.", finishReason: "stop" };
          };
          await send(corrected, "after-correction", "What happened?");
          assert.equal(episode(corrected, "interruption").e.segments[1].content, "Kit looks away. “Go on.”");
        } finally {
          await corrected.stop();
        }
      } finally {
        await reopened.stop();
      }
    } finally {
      await cold.stop();
      mock.timers.setTime(Date.parse("2026-12-10T20:00:00Z"));
    }
  } finally {
    await host.stop();
  }
});

await runCase("scene-passage/promises", async () => {
  // Ordinary dialogue can describe a loan or misremember one. Neither answer makes a transfer.
  const offer =
    "Could you do me a favor and keep an eye out for my gloves? I'll bring you the pair I borrowed tomorrow.";
  const correction = "Hang on, I borrowed yours. Who's bringing them back? Mine are green with a hole in the thumb.";
  const mistaken =
    "And tomorrow, then. I'll have the borrowed pair in my pocket, and you can tell me whether the missing ones are a tragedy or a blessing.";
  for (const turns of [
    [
      [offer, mistaken],
      [correction, "You're bringing mine back. I'll keep looking for the green ones."],
    ],
    [["Can you bring me the gloves you borrowed?", "I'll bring your pair back tomorrow."]],
  ]) {
    const loan = await outsideVisit(false);
    try {
      let calls = 0;
      loan.model.chatComplete = async (messages) => {
        const prompt = messages.map((m) => m.content).join("\n");
        assert(prompt.includes("who owes what to whom"));
        if (calls) assert(prompt.includes(offer) && prompt.includes(mistaken));
        const [message, reply] = turns[calls++];
        assert(prompt.includes("Rin says:\n" + JSON.stringify(message)));
        return { content: "Mara: “" + reply + "”", finishReason: "stop" };
      };
      for (const [i, [message, reply]] of turns.entries()) {
        const id = "gloves-" + i;
        const scene = await send(loan, id, message);
        assert.equal(scene.lines.at(-1).content, reply);
        const { e, view } = episode(loan, id);
        assert(
          e.grounding.some(
            (source) => source.kind === "speech" && source.actorId === "player" && source.excerpt === message,
          ),
        );
        assert(!e.commandReceipts.length && !e.continuityVersionIds.length);
        for (const actor of ["mara", "player"])
          assert(view(actor).some((s) => s.speakerId === "mara" && s.text === reply));
      }
      assert.equal(calls, turns.length);
    } finally {
      await loan.stop();
    }
  }
  const h = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      const resident = world.villagers[0];
      world.villagers.push({
        ...structuredClone(resident),
        characterId: "kit",
        incarnation: "kit:first",
        cardSnapshot: { ...resident.cardSnapshot!, id: "kit", name: "Kit" },
      });
    },
  });
  try {
    const agree = async (actorId: string, proposal: PersonalChoice, answer: string) => {
      h.model.chatComplete = async (messages) => {
        if (actorId === "kit")
          assert(
            !messages.some(
              (row) => row.content.includes("first promise") || row.content.includes("Dating exclusively"),
            ),
          );
        return { content: "[agree] " + answer, finishReason: "stop" };
      };
      const id = actorId + "-" + proposal;
      const room = (await h.app.inject("/api/villages/rooms/active")).json().session;
      const response = await h.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          mode: "chat",
          sessionId: room.id,
          targetId: actorId,
          expectedSceneRevision: room.sceneRevision,
          submissionId: id,
          ...sceneChatDraft('"Would you like that too?"'),
          sceneAction: { kind: "whisper", actorId, proposal },
        },
      });
      assert.equal(response.statusCode, 200, response.body.slice(0, 250));
      assert.equal(episode(h, id).e.personalDecision?.choice, proposal);
    };
    await agree("mara", "date", 'Mara: "Yes."');
    await agree("mara", "exclusive", 'Mara: "Our first promise."');
    await agree("kit", "date", 'Kit: "Let’s try."');
    await agree("kit", "exclusive", 'Kit: "Just us."');
    const status = async () =>
      Object.fromEntries(
        (await h.app.inject("/api/villages/relationships"))
          .json()
          .profiles.map((p: { characterId: string; dating?: string }) => [p.characterId, p.dating]),
      );
    assert.deepEqual(await status(), { mara: "exclusive", kit: "exclusive" });
    assert(
      !episode(h, "kit-date")
        .view("mara")
        .some((row) => row.text.includes("Let’s try")),
    );
    h.model.chatComplete = async (messages) => {
      assert(
        !messages.some(
          (row) => row.content.includes("Our first promise") || row.content.includes("Dating exclusively"),
        ),
      );
      return {
        content:
          '[action kit]: Kit asks Mara for a kiss. She smiles and leans in.\n\n[action mara]: Mara kisses Kit. Kit draws her closer.\n[memories]: [{"owner":"mara","about":"kit","perspective":"I want to be closer."},{"owner":"kit","about":"mara","perspective":"I want to be closer."}]',
        finishReason: "stop",
      };
    };
    await send(h, "two-residents", "I step aside to give them room.", "do");
    const { profiles } = (await h.app.inject("/api/villages/relationships")).json();
    for (const [id, other] of [
      ["mara", "kit"],
      ["kit", "mara"],
    ]) {
      const profile = profiles.find((p: { characterId: string }) => p.characterId === id);
      assert.equal(viewNow(h, id, other), "I want to be closer.");
      assert.equal(profile.dating, "exclusive");
    }
    await agree("mara", "endExclusive", 'Mara: "We can see other people."');
    assert.deepEqual(await status(), { mara: "date", kit: "exclusive" });
  } finally {
    await h.stop();
  }
});
await runCase("scene-passage/shared-date", async () => {
  const h = await packagedSceneServer({ rawCompletion: true });
  const passage =
    'Mara: "Yes." She steadies her cup. "Yes, I would like that very much." Then, quieter: "What was your other idea?"';
  const secret = "A private suspicion about the almanac.";
  try {
    h.model.chatComplete = async () => ({ content: passage + "\n\n[impression]: " + secret, finishReason: "stop" });
    const play = await send(h, "passage-date", "Would you like a date?");
    const body = passage.slice("Mara: ".length);
    assert(
      play.lines.some(
        (row: { content: string; speakerId: string }) => row.content === body && row.speakerId === "mara",
      ),
    );
    const { e, view } = episode(h, "passage-date");
    assert.equal(e.commandReceipts.length, 0);
    assert.equal(e.segments[0].contributorId, "mara");
    assert.equal(e.segments[0].performedBy, undefined);
    for (const who of ["mara", "player"]) {
      assert(view(who).some((row) => row.text === body && row.channel === "sight"));
      assert(!view(who).some((row) => row.text.includes(secret)));
    }
    const cold = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
    try {
      let calls = 0;
      cold.model.chatComplete = async (messages) => {
        calls++;
        assert(messages.some((m) => m.role === "assistant" && m.content === passage));
        assert(!messages.some((m) => m.content.includes(secret)));
        return { content: 'Mara nods. "Yes, I meant it. What was the other idea?"', finishReason: "stop" };
      };
      await send(cold, "passage-date-next", "What did you decide?");
      assert.equal(calls, 1);
    } finally {
      await cold.stop();
    }
    const correction = "Mara meant to meet at sunset.";
    const repository = createVillageRepository(() => h.documents as never);
    await repository.mutateAuthority(
      (state) =>
        repairSceneLine(state, e.id + ":" + e.segments[0].id, correction, "repair-date", new Date().toISOString()),
      { memories: true },
    );
    const repaired = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
    try {
      repaired.model.chatComplete = async (m) => {
        const text = m.map((row) => row.content).join("\n");
        assert(text.includes(correction), "replacement missing from corrected history");
        assert(
          m.some(
            (row) =>
              row.content.includes("Corrected account:") &&
              row.content.includes("Source: correction, not a personal recollection"),
          ),
        );
        assert(!text.includes(passage));
        return { content: "Mara checks the light.", finishReason: "stop" };
      };
      await send(repaired, "date-repaired", "When did you mean?");
      const scope = villageWorldScope(await repository.readAuthority());
      const history = await repaired.app.inject({
        method: "GET",
        url: "/api/villages/rooms/browser/history?scope=" + scope,
      });
      assert.equal(history.statusCode, 200, history.body);
      assert(
        history
          .json()
          .lines.some(
            (line: { content: string; speakerId: string }) => line.content === body && line.speakerId === "mara",
          ),
      );
    } finally {
      await repaired.stop();
    }
  } finally {
    await h.stop();
  }
});

function outsideVisit(guest: boolean | "witness", activity?: string) {
  return packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      world.spontaneousEvents = false;
      world.playerPersonaName = "Rin";
      if (guest) {
        const mara = world.villagers[0];
        world.villagers.push({
          ...structuredClone(mara),
          characterId: "kit",
          incarnation: "kit:indoor",
          cardSnapshot: { ...mara.cardSnapshot!, id: "kit", name: "Kit" },
        });
      }
    },
    configureScene(scene, world) {
      if (activity) for (const block of world.villagers[0].agenda!.activeDay!.blocks) block.activity = activity;
      scene.zoneId = "exterior";
      scene.area = "outside";
      scene.sceneAttendance!.occupants[0].zoneId = "exterior";
      scene.accompanying![0].zoneId = "exterior";
      if (guest === "witness") {
        scene.accompanying!.push({ characterId: "kit", zoneId: "exterior" });
        scene.sceneAttendance!.occupants.push({
          characterId: "kit",
          name: "Kit",
          zoneId: "exterior",
          doing: "Listening",
        });
        scene.activeIds.push("kit");
        scene.participants.push({ characterId: "kit", name: "Kit", doing: "Listening" });
      }
    },
  });
}

await runCase("scene-passage/return-evidence", async () => {
  const h = await outsideVisit(false);
  try {
    const turns = [
      [
        "Actually, no. I need some time on my own. Please don't wait for me.",
        "Fair enough. No waiting. I'll not stand about on the quay like a lost dog on the off chance.",
      ],
      ["Do you ever let anyone else get a word in?", "That's a low blow, that is. At half past one in the morning."],
      [
        "That came out mean. I'm sorry. I do like hearing about the birds.",
        "Mean's a strong word. I've been called worse by better.",
      ],
    ];
    for (const [i, [message, answer]] of turns.entries()) {
      h.model.chatComplete = async () => ({ content: "Mara: “" + answer + "”", finishReason: "stop" });
      const result = await send(h, "talk-" + i, message);
      if (i === turns.length - 1) await returnToMill(h, result);
    }
    let prompt = "";
    h.model.chatComplete = async (messages) => {
      prompt = messages.map((m) => m.content).join("\n");
      return { content: "Mara: “Of course.”", finishReason: "stop" };
    };
    await send(h, "reunion", "Morning. Still speaking to me?");
    for (const [message, answer] of turns) assert(prompt.includes(message) && prompt.includes(answer), message);
  } finally {
    await h.stop();
  }
  const solo = await outsideVisit(false);
  try {
    const replies = [
      "Keep mine till we find yours.",
      "You’re bringing mine back. I’ll keep looking for the green ones.",
    ];
    const correction = "Hang on, I borrowed yours. Who's bringing them back? Mine are green with a hole in the thumb.";
    let calls = 0;
    solo.model.chatComplete = async (messages) => {
      const prompt = messages.map((m) => m.content).join("\n");
      assert(
        prompt.includes("Mara: “…”") && prompt.includes("Start every spoken line with the speaker’s name and colon"),
      );
      if (calls === 2) for (const line of [...replies, correction]) assert(prompt.includes(line), line);
      return { content: "Mara: “" + (replies[calls++] ?? "Hi.") + "”\n\nShe waves.", finishReason: "stop" };
    };
    await send(solo, "loan", "Could you keep an eye out for my gloves? I'll bring yours back tomorrow.");
    await returnToMill(solo, await send(solo, "correction", correction));
    await send(solo, "hello", "Hi.");
    assert.equal(calls, 3);
    for (const [i, id] of ["loan", "correction"].entries()) {
      const { e, view } = episode(solo, id);
      assert(e.segments.some((s) => s.speakerId === "mara" && s.content === replies[i]));
      for (const segments of [view("player"), view("mara")]) {
        assert(segments.some((s) => s.speakerId === "mara" && s.text === replies[i]));
        assert(segments.some((s) => s.kind === "narration" && s.text === "She waves."));
      }
    }
  } finally {
    await solo.stop();
  }
  const quiet = await outsideVisit(false);
  try {
    quiet.model.chatComplete = async () => ({ content: "Mara: “Meet you at the quay?”", finishReason: "stop" });
    await send(quiet, "invite", "Fancy a walk?");
    quiet.model.chatComplete = async () => ({ content: "Mara nods.", finishReason: "stop" });
    const refusal = "Actually, no. I need some time on my own. Please don't wait for me.";
    await returnToMill(quiet, await send(quiet, "change", refusal));
    let prompt = "";
    quiet.model.chatComplete = async (messages) => {
      prompt = messages.map((m) => m.content).join("\n");
      return { content: "Mara nods.", finishReason: "stop" };
    };
    await send(quiet, "return", "Morning.");
    assert(prompt.includes(refusal));
  } finally {
    await quiet.stop();
  }
  await checkDeclinedWalk(true);
  await checkDeclinedWalk(false);
  await checkActivityPerspective();
  await checkActivityRecall(false, "Packing the orchard picnic", true);
  await checkActivityRecall(false, "Walking around the orchard", false);
  await checkActivityRecall(true, "Packing the orchard picnic", false);
  await checkActivityRecall(false, "Packing the orchard picnic", false, true);
  await checkAnsweredQuestion();
  await checkRepeatedQuestion(false);
  await checkRepeatedQuestion(true);
  await checkReturnTie();
  await checkFollowup();
  await checkCompetingAccounts();
  await checkSparseReturn();
  await checkReturningGroup();
  const refusal = "I declined the wager. I only promised a sketch of the aqueduct.";
  const question = "What should we do with the spare key?";
  const answer = "I hid it in the sundial.";
  const deed = "You tie the pennant to the railing.";
  const padding = "Rain taps the window. ".repeat(70);
  for (const guest of [false, true]) {
    const outside = await outsideVisit(guest);
    try {
      const replies = [
        [padding, "Mara: “That sounds fair.”", padding, "Mara: “Good.”", padding].join("\n\n"),
        ["Mara: “Wait.”", padding, padding, "Mara: “" + answer + "”"].join("\n\n"),
        "[action player]: " + deed,
      ];
      outside.model.chatComplete = async () => ({ content: replies.shift() ?? "Mara smiles.", finishReason: "stop" });
      const start = await send(outside, "refusal", refusal);
      await send(outside, "key", question);
      await send(outside, "signal", "I try to hang a flag.", "do");
      for (let i = 0; i < 3; i++) await send(outside, "wait-" + i, "Still raining?");
      if (!guest) {
        const limited = await packagedSceneServer({ records: structuredClone(outside.records), rawCompletion: true });
        try {
          limited.model.maxContext = 0;
          limited.model.chatComplete = async () => ({
            content: Array(4).fill(padding).join("\n\n"),
            finishReason: "stop",
          });
          for (let n = 0; n < 5; n++) await send(limited, "padding-" + n, "Stay until morning?");
          let fitted = "";
          limited.model.chatComplete = async (messages) => {
            fitted = messages.map((m) => m.content).join("\n");
            return { content: "Mara nods.", finishReason: "stop" };
          };
          await send(limited, "omitted", "Aqueduct?");
          assert(fitted.includes("Earlier exchange") && fitted.includes(refusal));
          assert(fitted.includes("Stay until morning?"));
          assert(!fitted.includes(question));
        } finally {
          await limited.stop();
        }
      }
      const original = episode(outside, "refusal").e;
      assert.equal(original.continuityVersionIds.length, 0);
      const spoken = original.grounding.find((row) => row.kind === "speech" && row.unitId === "input")!;
      assert.equal(spoken.excerpt, refusal);
      assert.deepEqual(spoken.perceptions.map((p) => p.actorId).sort(), ["mara", "player"]);
      assert(
        episode(outside, "key")
          .view("mara")
          .some((s) => s.text === answer),
      );
      assert(
        episode(outside, "signal")
          .view("player")
          .some((s) => s.text === deed),
      );
      const end = await outside.app.inject({
        method: "POST",
        url: "/api/villages/rooms/end",
        payload: { sessionId: start.id, expectedSceneRevision: outside.scene().sceneRevision },
      });
      assert.equal(end.statusCode, 200, end.body);

      const batches: string[][] = [];
      const inside = await packagedSceneServer({
        records: structuredClone(outside.records),
        rawCompletion: true,
        embeddings: {
          spaceId: "local:Xenova/all-MiniLM-L6-v2:q8:mean:normalized:v1",
          async embed(texts) {
            batches.push([...texts]);
            if (!texts[0].includes("concealed") && !texts[0].includes("Tea"))
              throw new Error("Local vectors unavailable");
            return texts.map((text) => {
              if (text.includes("Tea")) return [0.51, 0.49, Math.sqrt(1 - 0.51 ** 2 - 0.49 ** 2)];
              if (text === answer || text.includes("concealed")) return [1, 0, 0];
              return text.includes("wager") ? [0, 1, 0] : [0, 0, 0];
            });
          },
        },
      });
      try {
        const entry = await inside.app.inject({
          method: "POST",
          url: "/api/villages/rooms",
          payload: { venueId: "mill", zoneId: "common" },
        });
        assert.equal(entry.statusCode, 200, entry.body);
        assert.equal(entry.json().session.activeIds.includes("kit"), guest);
        const requests: string[] = [];
        const probes: string[] = [];
        const fit = inside.model.fitContext;
        inside.model.fitContext = (messages, options) => {
          const result = fit(messages, options);
          const prompt = messages.map((m) => m.content).join("\n");
          probes.push(prompt);
          return prompt.includes("Sundial?") && prompt.includes(question)
            ? { ...result, messages: [], trimmed: true }
            : result;
        };
        inside.model.chatComplete = async (messages) => {
          requests.push(messages.map((m) => m.content).join("\n"));
          return { content: "Mara: “Give me a moment.”", finishReason: "stop" };
        };
        await send(inside, "new", "Tea?");
        await send(inside, "lookup", "Where was it concealed?");
        const query = "What did I promise about the aqueduct?";
        const state = fixtureVillageState(inside.records.get("villages-village").data, inside.records);
        const candidates: string[] = [];
        const visit = fixtureSceneState(
          inside.records.get("villages-venue-visit-" + entry.json().session.id).data,
          inside.records,
        );
        const context = narrationContinuityContext(
          state,
          visit,
          state.venues[0],
          "return-selection",
          query,
          new Date().toISOString(),
          true,
          true,
          undefined,
          (text) => {
            candidates.push(text);
            return 0;
          },
          [],
          query,
          undefined,
          [],
          32768,
          true,
          { kind: "room", actors: ["mara"] },
        );
        const ranked = rankRecallText(candidates, query, (text) => text);
        const selected = context.parts.find((p) => p.episodeIds.includes(original.id));
        if (guest) {
          assert(
            !candidates.some((text) => text.includes(refusal)),
            "Even a quiet newcomer changes the eligible evidence.",
          );
          assert(!selected);
        } else {
          assert.equal(ranked[0].row, refusal);
          assert(selected?.witnessed?.has(continuitySourceUnit(spoken)));
          assert(estimatedTextTokens(refusal + padding.repeat(3)) > 750);
          const history = context.parts.filter((p) => p.block.optional === "history" && !p.block.transcript);
          assert(history.reduce((sum, p) => sum + estimatedTextTokens(p.block.text), 0) <= 750);
          const kept = fittedNarrationReadset(state, context, [selected.block.evidenceId!]);
          assert(Object.values(kept.admission.provenance!).flat().includes(continuitySourceUnit(spoken)));
          assert.deepEqual(kept.source.historical, {});
          const lost = fittedNarrationReadset(state, context, []);
          assert(
            !Object.values(lost.admission.provenance ?? {})
              .flat()
              .includes(continuitySourceUnit(spoken)),
          );
        }
        await send(inside, "promise", query);
        await send(inside, "flag", "Where is the pennant?");
        await send(inside, "compact", "Sundial?");
        assert.equal(requests.length, 5);
        assert(batches.every((batch) => batch.length <= 25));
        if (guest) {
          for (const text of [...probes, ...batches.flat(), ...requests])
            for (const hidden of [refusal, answer, deed]) assert(!text.includes(hidden));
        } else {
          assert(
            !requests[0].includes(refusal) && !requests[0].includes(answer),
            "A close second still counts below the semantic floor.",
          );
          assert(batches.flat().includes(answer), "The ranker needs the exact words even late in a long reply.");
          assert(requests[1].includes('Rin (player): "' + question + '"\n\nScene reply\nMara: “' + answer + "”"));
          assert(probes.every((t) => !t.includes("Still raining?")));
          assert(requests[2].includes('Rin (player): "' + refusal + '"'));
          assert(!requests[2].includes("Still raining?"));
          assert(requests[3].includes("Rin (player) (witnessed action): " + deed));
          assert(!requests[3].includes("I try to hang a flag."));
          assert(probes.some((t) => t.includes("Sundial?") && t.includes(question) && t.includes(answer)));
          assert(requests[4].includes("Mara: “" + answer + "”") && !requests[4].includes(question));
          assert.equal(requests[4].split("Give me a moment.").length, 5);
          for (const text of requests.slice(1)) {
            assert(text.includes("Give me a moment."));
            assert(!text.includes(padding.trim()));
          }
        }
      } finally {
        await inside.stop();
      }
    } finally {
      await outside.stop();
    }
  }
});

async function returnToMill(h: Host, { id, sceneRevision }: { id: string; sceneRevision: number }) {
  const end = await h.app.inject({
    method: "POST",
    url: "/api/villages/rooms/end",
    payload: { sessionId: id, expectedSceneRevision: sceneRevision },
  });
  assert.equal(end.statusCode, 200, end.body);
  const entry = await h.app.inject({
    method: "POST",
    url: "/api/villages/rooms",
    payload: { venueId: "mill", zoneId: "common" },
  });
  assert.equal(entry.statusCode, 200, entry.body);
}

// Captured quay exchange, using the resident in this fixture. A topical
// match on the offer used to eclipse the next three witnessed turns.
async function checkDeclinedWalk(marked: boolean) {
  const h = await outsideVisit(false);
  const invitation = "Mara, fancy a walk down to the quay later?";
  const offer = marked
    ? "Come down about first light and I'll show you the boats coming in. I'm on the crossing at seven, so it'd have to be before that — say half past five, by the slipway. Wrap that scarf up properly, mind."
    : "The quay? In this?";
  const refusal = "Actually, no. I need some time on my own. Please don't wait for me.";
  const answer = marked ? "Right. No. Of course." : "Fair enough. Change of plan, no hard feelings.";
  const apology = "That came out mean. I'm sorry. I do like hearing about the birds.";
  const gloves =
    "Not since you came in. I'd have noticed — they're good gloves. Did you have them on the ferry? No, wait, you weren't on my crossing.";
  try {
    const replies = [
      "Mara: “" + gloves + "”",
      // Replay the attributed line. The continuation in the group capture was narration.
      "Mara: " + (marked ? "[plan] " : "") + "“" + offer + "”",
      "Mara: “" + answer + "”",
      "Mara: “Let anyone else get a word in?”",
      "Mara: “Mean? You've clearly never heard me at the boat shed when someone's put the wrong rope on my ferry.”",
    ];
    h.model.chatComplete = async () => ({ content: replies.shift()!, finishReason: "stop" });
    await send(h, "gloves", "Have either of you seen my gloves?");
    await send(h, "invite", invitation);
    const declined = await send(h, "decline", refusal);
    assert(JSON.stringify(declined.lines).includes(answer));
    const saved = episode(h, "decline");
    assert(
      saved.e.grounding.some(
        (s) => s.excerpt === refusal && s.perceptions.some((p) => p.actorId === "mara" && p.channel === "words"),
      ),
    );
    assert.deepEqual(saved.e.commandReceipts, []);
    const early = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
    try {
      await returnToMill(early, declined);
      let prompt = "";
      early.model.chatComplete = async (messages) => {
        prompt = messages.map((m) => m.content).join("\n");
        return { content: "Mara nods.", finishReason: "stop" };
      };
      await send(early, "early", "Did I ask you not to wait for me?");
      assert(prompt.includes(invitation) && prompt.includes(refusal) && !prompt.includes(gloves));
    } finally {
      await early.stop();
    }
    await send(h, "jab", "Mara, do you ever let anyone else get a word in?");
    await returnToMill(h, await send(h, "sorry", apology));
    for (const pressure of [false, true]) {
      const back = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
      try {
        const fit = back.model.fitContext;
        if (pressure)
          back.model.fitContext = (messages, options) => {
            const result = fit(messages, options);
            return messages.some((m) => m.content.includes(refusal))
              ? { ...result, messages: [], trimmed: true }
              : result;
          };
        const prompts: string[] = [];
        back.model.chatComplete = async (messages) => {
          prompts.push(messages.map((m) => m.content).join("\n"));
          return { content: "Mara: “Of course.”", finishReason: "stop" };
        };
        await send(back, "back", "Morning, Mara. Still speaking to me?");
        await send(back, "check", "I came down for the ferry. Just to be clear, did we actually agree on a walk?");
        await send(back, "quote", "Did I ask you not to wait for me?");
        await send(back, "other", "Wait, where are the gloves?");
        await send(back, "similar", "I need some help. Did I leave my gloves on the ferry on your crossing?");
        assert.equal(prompts.length, 5);
        for (const prompt of prompts.slice(3)) assert(prompt.includes(gloves) && !prompt.includes(refusal));
        for (const [i, prompt] of prompts.slice(0, 3).entries()) {
          assert(!prompt.includes(gloves));
          if (pressure) {
            assert(!prompt.includes(invitation) && !prompt.includes(offer) && !prompt.includes(refusal));
            continue;
          }
          let previous = -1;
          for (const line of i ? [invitation, offer, refusal, answer] : [refusal, answer, apology]) {
            assert(prompt.indexOf(line) > previous, line);
            assert.equal(prompt.split(line).length, 2);
            previous = prompt.indexOf(line);
          }
        }
      } finally {
        await back.stop();
      }
    }
  } finally {
    await h.stop();
  }
}

async function checkActivityPerspective() {
  const h = await outsideVisit(false, "Sorting the portrait sketches");
  const source = "I kept your portrait sketches to myself, even when Kit asked.";
  const opinion = "I can show Rin unfinished work without worrying about an audience.";
  try {
    h.model.chatComplete = async () => ({
      content: "Mara nods.\n[memories]: " + JSON.stringify([{ owner: "mara", about: "player", perspective: opinion }]),
      finishReason: "stop",
    });
    await returnToMill(h, await send(h, "confidence", source));
    for (const pressure of [false, true]) {
      const back = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
      try {
        const fit = back.model.fitContext;
        if (pressure)
          back.model.fitContext = (messages, options) => {
            const result = fit(messages, options);
            return messages.some((m) => m.content.includes(source))
              ? { ...result, messages: [], trimmed: true }
              : result;
          };
        let calls = 0;
        back.model.chatComplete = async (messages) => {
          calls++;
          const prompt = messages.map((m) => m.content).join("\n");
          for (const line of [source, opinion]) assert.equal(prompt.split(line).length, pressure ? 1 : 2);
          return { content: "Mara: “Take a seat.”", finishReason: "stop" };
        };
        const reply = await send(back, "look", "Can I have a look?");
        assert.equal(calls, 1);
        assert(!JSON.stringify(reply.lines).includes(opinion));
        assert(JSON.stringify(reply.lines).includes("Take a seat."));
        const saved = fixtureVillageState(back.records.get("villages-village").data, back.records);
        assert.deepEqual(
          saved.continuity.versions.filter((v) => v.relationship).map((v) => v.text),
          [opinion],
        );
      } finally {
        await back.stop();
      }
    }
  } finally {
    await h.stop();
  }
}

async function checkActivityRecall(guest: boolean, activity: string, expectRecall: boolean, unrelated = false) {
  const h = await outsideVisit(guest, activity);
  const old = unrelated
    ? "Kit brings ginger cake to the orchard picnic."
    : "For the orchard picnic I would like ginger cake.";
  const update = unrelated ? "Kit owes me money." : "For the orchard picnic I would prefer the onion rolls instead.";
  const detour = "I hid a parcel behind the sundial.";
  try {
    h.model.chatComplete = async () => ({ content: "Mara nods.", finishReason: "stop" });
    await send(h, "first", old);
    await returnToMill(h, await send(h, "change", update));
    await returnToMill(h, await send(h, "detour", detour));
    for (const prompt of ["Anything else for my basket?", "Where is the parcel?"]) {
      const back = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
      try {
        const inputs: string[] = [];
        back.model.chatComplete = async (messages) => {
          inputs.push(messages.map((m) => m.content).join("\n"));
          return { content: "Mara smiles.", finishReason: "stop" };
        };
        await send(back, "return", prompt);
        await send(back, "continue", "Thanks.");
        assert.equal(inputs.length, 2);
        const [first, followup] = inputs;
        assert(first.includes(activity));
        if (prompt.includes("parcel")) assert(first.includes(detour));
        if (expectRecall && !prompt.includes("parcel")) {
          assert(first.includes(old) && first.indexOf(old) < first.indexOf(update));
          assert.equal(first.split(update).length, 2);
        } else assert(!first.includes(old) && !first.includes(update));
        assert(!followup.includes(old) && !followup.includes(update));
      } finally {
        await back.stop();
      }
    }
  } finally {
    await h.stop();
  }
}

async function checkAnsweredQuestion() {
  const h = await outsideVisit(false);
  const question = "What do the initials on the brass winch mean?";
  const answer = "Maybe right hand. I'm guessing.";
  try {
    const replies = ["Mara: “" + question + "”", "Mara: “Could be.”"];
    h.model.chatComplete = async () => ({ content: replies.shift() ?? "Mara nods.", finishReason: "stop" });
    await send(h, "question", "Any luck with the repairs?");
    await send(h, "answer", answer);
    for (const id of ["wind", "rain", "cold", "weather"]) await send(h, id, "Is it clearing up?");
    await returnToMill(h, h.scene());
    let calls = 0;
    h.model.chatComplete = async (messages) => {
      calls++;
      const prompt = messages.map((m) => m.content).join("\n");
      assert(prompt.includes(question));
      assert(prompt.indexOf(answer) > prompt.indexOf(question));
      return { content: "Mara nods.", finishReason: "stop" };
    };
    await send(h, "remember", "Did you work out the initials on the brass winch?");
    assert.equal(calls, 1);
  } finally {
    await h.stop();
  }
}

async function checkRepeatedQuestion(retold: boolean) {
  const h = await outsideVisit(false);
  const original = "I laid the mosaic floor. Kit drew the border.";
  const question = "Who laid the mosaic floor and who drew the border?";
  const response = "Mara: “You laid it. Kit drew the border.”";
  const correction = "I mixed that up. Kit laid the mosaic floor. I drew the border.";
  try {
    const retelling = "Mara: “I remember that you laid the mosaic floor and Kit drew the border.”";
    const replies = ["Mara nods.", response, ...(retold ? [retelling] : []), "Mara looks up."];
    h.model.chatComplete = async () => ({ content: replies.shift()!, finishReason: "stop" });
    await returnToMill(h, await send(h, "original", original));
    await returnToMill(h, await send(h, "question", question));
    if (retold) await returnToMill(h, await send(h, "retelling", "Do you remember anything else about my trip?"));
    await returnToMill(h, await send(h, "correction", correction));
    for (const pressure of [false, true]) {
      const back = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
      try {
        const fit = back.model.fitContext;
        if (pressure)
          back.model.fitContext = (messages, options) => {
            const result = fit(messages, options);
            return messages.some((m) => m.content.includes(correction))
              ? { ...result, messages: [], trimmed: true }
              : result;
          };
        let calls = 0;
        back.model.chatComplete = async (messages) => {
          calls++;
          const text = messages.map((m) => m.content).join("\n");
          const evidence = [original, response, ...(retold ? [retelling] : []), correction];
          if (pressure) for (const line of evidence) assert(!text.includes(line), line);
          else {
            let previous = -1;
            for (const line of evidence) {
              const index = text.indexOf(line);
              assert(index > previous, line);
              previous = index;
            }
          }
          return { content: "Mara nods.", finishReason: "stop" };
        };
        await send(back, "again", question);
        assert.equal(calls, 1);
      } finally {
        await back.stop();
      }
    }
  } finally {
    await h.stop();
  }
}

async function checkReturnTie() {
  const claim = "Bea carved the orchard sign.";
  const update = "I carved the orchard sign. Bea painted the letters.";
  const revision = "Nell carved the orchard sign. Kit painted the letters.";
  for (const [initial, later, extra] of [
    [claim, "Who carved the orchard sign and who painted the letters again?"],
    [claim, revision],
    [claim, revision, "same visit"],
    [claim, revision, "named reply"],
    ["", revision, "same visit"],
    ["", revision],
    ["", "Nell carved the orchard sign."],
    [
      claim,
      "Tell me about the orchard sign. Who carved it and who painted the letters?",
      "Who carved the orchard sign and painted the letters for us?",
    ],
  ]) {
    const sameVisit = extra === "same visit";
    const named = extra === "named reply";
    const accounts = [initial, update, later, sameVisit || named ? "" : extra].filter(Boolean);
    const h = await outsideVisit(false);
    try {
      h.model.chatComplete = async () => ({ content: "Mara nods.", finishReason: "stop" });
      if (initial) await send(h, "claim", initial);
      const change = await send(h, "change", update);
      if (sameVisit) await send(h, "break", "Shall we stop for coffee?");
      else await returnToMill(h, change);
      if (named)
        h.model.chatComplete = async () => ({ content: "Mara: “I remember it differently.”", finishReason: "stop" });
      await returnToMill(h, await send(h, "other", later));
      if (extra && !sameVisit && !named) {
        await returnToMill(h, await send(h, "more", extra));
      }
      for (const pressure of [true, false]) {
        const visit = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
        try {
          const fit = visit.model.fitContext;
          if (pressure)
            visit.model.fitContext = (messages, options) => {
              const result = fit(messages, options);
              return messages.some((m) => m.content.includes(later))
                ? { ...result, messages: [], trimmed: true }
                : result;
            };
          let calls = 0;
          visit.model.chatComplete = async (messages) => {
            calls++;
            const text = messages.map((m) => m.content).join("\n");
            let last = -1;
            for (const [i, line] of accounts.entries()) {
              if (pressure) assert(!text.includes(line));
              else {
                const prefix = named && line === later ? "" : `${i + 1}. `;
                const pos = text.indexOf(`${prefix}Rin (player): "${line}"`);
                if (named && line === later) {
                  assert(!text.includes("3. Rin (player)"));
                  assert(text.indexOf("Keep it secondhand") < pos);
                  assert(text.indexOf("Mara: “I remember it differently.”") > pos);
                }
                assert(pos > last, line);
                last = pos;
              }
            }
            assert.equal(text.includes("What the player told Mara, in order"), !pressure);
            assert.equal(text.includes("Keep it secondhand"), !pressure);
            if (named && pressure) assert(!text.includes("I remember it differently."));
            return { content: "Mara thinks.", finishReason: "stop" };
          };
          await send(
            visit,
            "ask-again",
            "What did I tell you about the orchard sign? Who carved it and who painted the letters?",
          );
          assert.equal(calls, 1);
        } finally {
          await visit.stop();
        }
      }
    } finally {
      await h.stop();
    }
  }
}

async function checkFollowup() {
  const h = await outsideVisit(false);
  const first = "Kit made the silver pendant for the raffle.";
  const second = "I got that backwards. Nell made it. Kit only engraved the initials.";
  const accounts = ["Jo carved the stone arch.", "Fern carved the stone arch."];
  const question = "I need a list of credits for the winter pageant. Who did which part?";
  const otherQuestion = "I need a list of credits for the summer dance. Who did which part?";
  const pageant = ["Bea directed the winter pageant.", "Actually I directed the winter pageant. Bea made the sets."];
  const padding = "The mill wheel turns slowly. ".repeat(44);
  try {
    h.model.chatComplete = async () => ({ content: padding, finishReason: "stop" });
    await send(h, "previous", "Kit brought lunch.");
    const start = await send(h, "first", first);
    await send(h, "second", second);
    h.model.chatComplete = async () => ({ content: "The weathervane is made of copper.", finishReason: "stop" });
    await send(h, "later", "Will it be windy?");
    h.model.chatComplete = async () => ({ content: "The wheel turns.", finishReason: "stop" });
    await send(h, "wind", "It was windy last night.");
    await send(h, "summer", otherQuestion);
    await send(h, "shutters-first", "Nell painted the shutters.");
    await send(h, "carver", accounts[0]);
    await send(h, "revised", accounts[1]);
    h.model.chatComplete = async () => ({
      content: "The winter pageant ledger lists Robin as stagehand.",
      finishReason: "stop",
    });
    await send(h, "play", pageant[0]);
    h.model.chatComplete = async () => ({ content: "Mara listens.", finishReason: "stop" });
    await send(h, "credit", pageant[1]);
    await send(h, "interval", "Would you prefer coffee?");
    await send(h, "shutters", "Nell painted the shutters.");
    h.model.chatComplete = async () => ({ content: "The pageant had blue curtains.", finishReason: "stop" });
    await send(h, "old-question", question);
    h.model.chatComplete = async () => ({ content: "Mara smiles.", finishReason: "stop" });
    await send(h, "old-pendant", "Who should I thank for the silver pendant?");
    await send(h, "winter-repeat", question);
    await send(h, "summer-repeat", otherQuestion);
    const end = await h.app.inject({
      method: "POST",
      url: "/api/villages/rooms/end",
      payload: { sessionId: start.id, expectedSceneRevision: h.scene().sceneRevision },
    });
    assert.equal(end.statusCode, 200, end.body);
    for (const pressure of [false, true]) {
      const back = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
      try {
        const entry = await back.app.inject({
          method: "POST",
          url: "/api/villages/rooms",
          payload: { venueId: "mill", zoneId: "common" },
        });
        assert.equal(entry.statusCode, 200, entry.body);
        const fit = back.model.fitContext;
        if (pressure)
          back.model.fitContext = (messages, options) => {
            const result = fit(messages, options);
            return messages.some((m) => m.content.includes(second))
              ? { ...result, messages: [], trimmed: true }
              : result;
          };
        let calls = 0;
        back.model.chatComplete = async (messages) => {
          calls++;
          const text = messages.map((m) => m.content).join("\n");
          assert.equal(text.includes(first), !pressure);
          assert.equal(text.includes(second), !pressure);
          assert(!text.includes("Will it be windy?"));
          if (!pressure) assert(text.indexOf(second) > text.indexOf(first));
          assert.equal(text.includes("What the player told Mara, in order"), !pressure);
          return { content: "Mara nods.", finishReason: "stop" };
        };
        await send(back, "credits", "Who should I thank for the silver pendant?");
        assert.equal(calls, 1);
        back.model.chatComplete = async (messages) => {
          assert(messages.some((m) => m.content.includes("The weathervane is made of copper.")));
          return { content: "Mara nods.", finishReason: "stop" };
        };
        await send(back, "prose", "Weathervane?");
        back.model.chatComplete = async (messages) => {
          const text = messages.map((m) => m.content).join("\n");
          assert(text.includes(accounts[0]) && text.indexOf(accounts[1]) > text.indexOf(accounts[0]));
          return { content: "Mara nods.", finishReason: "stop" };
        };
        await send(back, "tie", "Who carved the stone arch?");
        back.model.chatComplete = async (messages) => {
          const text = messages.map((m) => m.content).join("\n");
          assert(text.includes(pageant[0]) && text.indexOf(pageant[1]) > text.indexOf(pageant[0]));
          assert(!text.includes("blue curtains"));
          return { content: "Mara listens.", finishReason: "stop" };
        };
        await send(back, "repeated", question);
        await send(back, "similar", "I'm writing credits for the winter pageant. Who did which part?");
        back.model.chatComplete = async (messages) => {
          assert(messages.some((m) => m.content.includes("Robin as stagehand")));
          return { content: "Mara listens.", finishReason: "stop" };
        };
        await send(back, "detail", "Who was stagehand for the winter pageant?");
        back.model.chatComplete = async (messages) => {
          const text = messages.map((m) => m.content).join("\n");
          assert(text.includes("Nell painted the shutters."));
          assert(!text.includes(accounts[0]) && !text.includes(accounts[1]));
          return { content: "Mara listens.", finishReason: "stop" };
        };
        await send(back, "separate", "Who painted the shutters above the stone arch?");
      } finally {
        await back.stop();
      }
    }
  } finally {
    await h.stop();
  }
}

async function checkCompetingAccounts() {
  const host = await outsideVisit(false);
  const original = "I designed the garden gate. Kit built it.";
  const retelling = "Kit designed the garden gate. I built it.";
  const feeling = "I resent being left out. I remember it differently.";
  try {
    const replies = [
      "Mara: “Are you sure?”\n[memories]: " +
        JSON.stringify([{ owner: "mara", about: "player", perspective: feeling }]),
      "Mara: “I haven't seen him.”",
      "Mara: “" + retelling + "”",
    ];
    host.model.chatComplete = async () => ({ content: replies.shift()!, finishReason: "stop" });
    const first = await send(host, "design", original);
    await send(host, "lunch", "Did Kit bring lunch?");
    await send(host, "retelling", "What about Kit?");
    assert.equal(viewNow(host), feeling);
    const end = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/end",
      payload: { sessionId: first.id, expectedSceneRevision: host.scene().sceneRevision },
    });
    assert.equal(end.statusCode, 200, end.body);
    for (const pressure of [false, true]) {
      const h = await packagedSceneServer({ records: structuredClone(host.records), rawCompletion: true });
      try {
        const entry = await h.app.inject({
          method: "POST",
          url: "/api/villages/rooms",
          payload: { venueId: "mill", zoneId: "common" },
        });
        assert.equal(entry.statusCode, 200, entry.body);
        const fit = h.model.fitContext;
        if (pressure)
          h.model.fitContext = (messages, options) => {
            const result = fit(messages, options);
            return messages.some((m) => m.content.includes(original))
              ? { ...result, messages: [], trimmed: true }
              : result;
          };
        let calls = 0;
        h.model.chatComplete = async (messages) => {
          calls++;
          const text = messages.map((m) => m.content).join("\n");
          assert.equal(text.includes(original), !pressure);
          assert(!text.includes("Did Kit bring lunch?"));
          assert.equal(text.includes(retelling), !pressure);
          assert.equal(text.includes(feeling), !pressure);
          if (!pressure) {
            const a = text.indexOf('Rin (player): "' + original + '"');
            const b = text.indexOf("Mara: “" + retelling + "”");
            assert(a >= 0 && b > a);
            assert(!messages.some((m) => m.role === "assistant"));
            assert(!text.split("## Current Scene reference")[1].includes(retelling));
            assert(!text.includes("What the player told Mara, in order"));
          }
          return { content: "Mara shakes her head.", finishReason: "stop" };
        };
        await send(h, "ask", "Who designed the garden gate?");
        assert.equal(calls, 1);
        assert.equal(episode(h, "ask").e.commandReceipts.length, 0);
      } finally {
        await h.stop();
      }
    }
  } finally {
    await host.stop();
  }
}

async function checkSparseReturn() {
  const start = Date.now();
  let destination = "";
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world, now) {
      world.spontaneousEvents = false;
      world.timeZone = "America/Los_Angeles";
      destination = world.venues[1].id;
      const day = [
        { startMinute: 0, endMinute: 721, venueId: "mill", zoneId: "common", activity: "Here", flexible: true },
        {
          startMinute: 721,
          endMinute: 1440,
          venueId: destination,
          zoneId: "exterior",
          activity: "Visiting",
          flexible: true,
        },
      ];
      world.villagers[0].agenda = agendaFixture({
        generatedAt: now,
        day,
        activeDay: { dateKey: now.slice(0, 10), weekday: "Thursday", scheduleInformed: false, blocks: day },
      });
    },
  });
  const topic = "I replaced the broken pane.";
  try {
    host.model.chatComplete = async () => ({
      content: "Mara: “Anyone else?”\n\nMara: “It's clear.”",
      finishReason: "stop",
    });
    const first = await send(host, "glass", topic);
    const end = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/end",
      payload: { sessionId: first.id, expectedSceneRevision: first.sceneRevision },
    });
    assert.equal(end.statusCode, 200, end.body);
    mock.timers.tick(120000);
    const h = await packagedSceneServer({
      records: structuredClone(host.records),
      rawCompletion: true,
      embeddings: {
        spaceId: "local:Xenova/all-MiniLM-L6-v2:q8:mean:normalized:v1",
        async embed(texts) {
          return texts.map((t) =>
            t === topic || t.includes("window")
              ? [1, 0]
              : t.includes("coffee")
                ? [0.26, Math.sqrt(1 - 0.26 ** 2)]
                : [0, 0],
          );
        },
      },
    });
    try {
      const entry = await h.app.inject({
        method: "POST",
        url: "/api/villages/rooms",
        payload: { venueId: destination, zoneId: "exterior" },
      });
      assert.equal(entry.statusCode, 200, entry.body);
      assert.deepEqual(entry.json().session.activeIds, ["mara"]);
      const prompts: string[] = [];
      h.model.chatComplete = async (messages) => {
        prompts.push(messages.map((m) => m.content).join("\n"));
        return { content: "Mara nods.", finishReason: "stop" };
      };
      await send(h, "weak", "Coffee or coffee cake?");
      await send(h, "scattered", "Anyone want clear water?");
      await send(h, "strong", "Who fixed the window?");
      assert(!prompts[0].includes("Earlier exchange"));
      assert.match(prompts[2], /Earlier exchange \(.*"The Mill"\)/);
      assert.deepEqual(
        prompts.map((t) => t.includes(topic)),
        [false, false, true],
      );
    } finally {
      await h.stop();
    }
  } finally {
    await host.stop();
    mock.timers.setTime(start);
  }
}

async function checkReturningGroup() {
  const h = await outsideVisit("witness");
  try {
    const claim = "Mara: “I cast the bell.”";
    const correction = "Kit: “No, I did. You hung it.”";
    const noise = "Mara: “Can we eat yet?”";
    const rebuttal = "Kit: “That was me. You sold it.”";
    const turns = [
      [noise, claim, correction].join("\n\n"),
      [rebuttal, noise].join("\n\n"),
      "Kit: “Maybe.”",
      "Kit: “Possibly.”",
    ];
    h.model.chatComplete = async () => ({ content: turns.shift() ?? "Mara nods.", finishReason: "stop" });
    const first = await send(h, "foundry", "How did the tower get its bell?");
    await send(h, "artisan", "I painted the vase.");
    await send(h, "north", "The north gate sticks.");
    await send(h, "south", "The south gate creaks.");
    for (let i = 0; i < 3; i++) await send(h, "fog-" + i, "Fog?");
    const end = await h.app.inject({
      method: "POST",
      url: "/api/villages/rooms/end",
      payload: { sessionId: first.id, expectedSceneRevision: h.scene().sceneRevision },
    });
    assert.equal(end.statusCode, 200, end.body);
    const entry = await h.app.inject({
      method: "POST",
      url: "/api/villages/rooms",
      payload: { venueId: "mill", zoneId: "common" },
    });
    assert.equal(entry.statusCode, 200, entry.body);
    const prompts: string[] = [];
    h.model.chatComplete = async (messages) => {
      prompts.push(messages.map((m) => m.content).join("\n"));
      return { content: "Kit listens.", finishReason: "stop" };
    };
    await send(h, "ambiguous", "Gate?");
    await send(h, "roles", "Who cast the bell?");
    await send(h, "aside", "Anyone ready to eat?");
    await send(h, "changed", "South gate?");
    await send(h, "player-claim", "Who painted the vase?");
    assert(!prompts[0].includes("sticks.") && !prompts[0].includes("creaks."));
    assert(prompts[1].includes(claim + "\n\n" + correction));
    assert(!prompts[1].includes(noise));
    assert(!prompts[2].includes(claim) && !prompts[2].includes(noise));
    assert(prompts[3].includes("The south gate creaks.") && !prompts[3].includes("The north gate sticks."));
    assert(prompts[4].includes('Rin (player): "I painted the vase."\n\nScene reply\n' + rebuttal));
    assert(!prompts[4].includes(noise));
    const fit = h.model.fitContext;
    let trimmed = false;
    h.model.fitContext = (messages, options) => {
      const result = fit(messages, options);
      if (!messages.some((m) => m.content.includes(rebuttal))) return result;
      trimmed = true;
      return { ...result, messages: [], trimmed: true };
    };
    await send(h, "tight-fit", "Who painted the vase?");
    assert(trimmed);
    assert.equal(prompts.length, 6);
    assert(prompts[5].includes("Kit listens."));
    assert(!prompts[5].includes("I painted the vase.") && !prompts[5].includes(rebuttal));
  } finally {
    await h.stop();
  }
}

async function checkSharedExperience(trailer: string) {
  for (const scenario of ["pair", "guest", "corrected", "silent"]) {
    const guest = scenario === "guest";
    const silent = scenario === "silent";
    const shared = silent || scenario === "pair";
    const host = await outsideVisit(guest);
    try {
      let calls = 0;
      const words = "I kept your first drawing.";
      const answer = "Even the crooked lighthouse?";
      const deed = "You hand Mara the drawing.";
      const reply = silent
        ? "[action player]: " +
          deed +
          '\n\nMara smiles.\n[memories]: [{"owner":"mara","about":"player","perspective":"I trust them and want more."}]'
        : "Mara: “" + answer + "”" + trailer;
      host.model.chatComplete = async () => ({
        content: ++calls === 1 ? reply : "The rain eases.",
        finishReason: "stop",
      });
      const first = await send(host, "drawing", silent ? "I try to hand Mara the page." : words, silent ? "do" : "say");
      assert.deepEqual(first.activeIds, ["mara"]);
      assert(first.lines.some((line: { content: string }) => line.content.includes(silent ? deed : answer)));
      const original = episode(host, "drawing");
      assert(original.view("mara").some((line) => line.text.includes(silent ? deed : answer)));
      assert(original.e.continuityVersionIds.length, "The resident retained a reaction to this exchange.");
      if (guest) assert.equal(original.view("kit").length, 0);
      // Leave another, more recent candidate beyond the three-turn encounter recap.
      await send(host, "paving", "Is the paving wet?");
      for (const id of ["rain", "sky", "break"]) await send(host, id, "Shall we wait?");
      const end = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/end",
        payload: { sessionId: first.id, expectedSceneRevision: host.scene().sceneRevision },
      });
      assert.equal(end.statusCode, 200, end.body);
      const correction = "I kept the letter.";
      if (scenario === "corrected") {
        const source = original.e.grounding.find((row) => row.kind === "speech" && row.unitId === "input")!;
        await createVillageRepository(() => host.documents as never).mutateAuthority(
          (state) =>
            repairSceneLine(
              state,
              original.e.id + ":" + source.id,
              correction,
              "repair-drawing",
              new Date().toISOString(),
            ),
          { memories: true },
        );
      }
      const entry = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms",
        payload: { venueId: "mill", zoneId: "common" },
      });
      assert.equal(entry.statusCode, 200, entry.body);
      assert.deepEqual(entry.json().session.activeIds.toSorted(), guest ? ["kit", "mara"] : ["mara"]);
      host.model.chatComplete = async (messages) => {
        const prompt = messages.map((m) => m.content).join("\n");
        for (const stale of [
          words,
          answer,
          deed,
          "I trust them and want more.",
          "Shall we wait?",
          "Is the paving wet?",
        ])
          assert(!prompt.includes(stale));
        assert(!messages.some((m) => m.role === "assistant"));
        return { content: "Mara folds her umbrella.", finishReason: "stop" };
      };
      await send(host, "greeting", "Good morning.");
      host.model.chatComplete = async (messages) => {
        calls++;
        const prompt = messages.map((m) => m.content).join("\n");
        assert.equal(prompt.split(words).length, scenario === "pair" ? 2 : 1);
        assert.equal(prompt.split(answer).length, scenario === "pair" ? 2 : 1);
        assert.equal(prompt.includes("I trust them and want more."), shared);
        assert.equal(prompt.includes("Rin (player) (witnessed action): " + deed), silent);
        assert(!prompt.includes("I try to hand Mara the page."));
        if (scenario === "corrected") assert(prompt.includes(correction));
        if (scenario === "pair") {
          assert(prompt.includes("Earlier exchange"));
          assert(!prompt.includes("Shall we wait?"));
          const recalled = 'Rin (player): "' + words + '"\n\nScene reply\nMara: “' + answer + "”";
          assert(messages.some((m) => m.role === "user" && m.content.includes(recalled)));
          assert(!prompt.includes('Rin (player): "' + answer + '"'));
          assert(!prompt.includes("Is the paving wet?"));
        }
        return { content: "Mara folds her umbrella.", finishReason: "stop" };
      };
      await send(host, "inside", "Drawing?");
      assert.equal(calls, 6);
      host.model.chatComplete = async (messages) => {
        const prompt = messages.map((m) => m.content).join("\n");
        if (silent) assert(!prompt.includes("Mara smiles."));
        assert(!prompt.includes(answer), "Do not keep prompting a callback in ordinary follow-ups.");
        assert(!prompt.includes(words));
        assert(!prompt.includes("I trust them and want more."));
        assert(!prompt.includes(deed));
        assert(!prompt.includes("I try to hand Mara the page."));
        return { content: "Mara nods.", finishReason: "stop" };
      };
      await send(host, "second", "Milk?");
      if (scenario === "corrected") {
        host.model.chatComplete = async (messages) => {
          const prompt = messages.map((m) => m.content).join("\n");
          assert(prompt.includes(correction));
          for (const old of [words, answer, "I trust them and want more."]) assert(!prompt.includes(old));
          return { content: "Mara nods.", finishReason: "stop" };
        };
        await send(host, "corrected", "Drawing? Lighthouse?");
        assert(episode(host, "drawing").e.segments.some((line) => line.content === answer));
      }
    } finally {
      await host.stop();
    }
  }
}

await runCase("scene-passage/visitor", async () => {
  for (const npc of [false, true]) {
    const h = await packagedSceneServer({
      rawCompletion: true,
      configure(w, now) {
        const resident = w.villagers[0];
        w.visitors = [
          {
            ...structuredClone(resident),
            characterId: "guest",
            incarnation: "guest:first",
            visitsEnabled: true,
            visitsRevision: "enabled",
            cardSnapshot: { ...resident.cardSnapshot!, id: "guest", name: "Guest" },
            trip: { arrivedAt: now, leavesAt: new Date(Date.parse(now) + 86400000).toISOString(), venueId: "mill" },
          },
        ];
      },
      configureScene(s) {
        s.accompanying!.push({ characterId: "guest", zoneId: "common" });
      },
    });
    try {
      if (npc) {
        h.model.chatComplete = async () => ({
          content: "[meet Fern | keeper of the mill] The keeper waves.",
          finishReason: "stop",
        });
        await send(h, "keeper", "I greet the keeper.", "do");
      }
      h.model.chatComplete = async () => ({ content: 'Guest: "Hi, I just arrived."', finishReason: "stop" });
      await send(h, "vis-test", "Hello, Guest!");
      const state = fixtureVillageState(h.records.get("villages-village").data, h.records);
      assert(state.visitors![0].firstMetAt);
      assert.equal(episode(h, "vis-test").e.segments[0].speakerId, "guest");
      const words = "“Yes.” She smiles. “Why?”";
      h.model.chatComplete = async () => ({ content: "Guest: " + words, finishReason: "stop" });
      await send(h, "vis-mix", "You came all this way?");
      const cold = await packagedSceneServer({ rawCompletion: true, records: structuredClone(h.records) });
      try {
        const [line, rest] = episode(cold, "vis-mix").e.segments;
        assert.equal(line.speakerId, "guest");
        assert.equal(line.content, "Yes.");
        assert.equal(rest.kind, "narration");
        assert(!rest.contributorId);
        assert(line.readingBeat && line.readingBeat === rest.readingBeat);
        const active = (await cold.app.inject("/api/villages/rooms/active")).json().session;
        assert(sceneReadingSteps(active.lines, "guest").some((row) => row.speakerId === "guest" && row.text === words));
        cold.model.chatComplete = async (messages) => {
          assert.equal(messages.findLast((m) => m.role === "assistant")!.content, "Guest: " + words);
          return { content: "Guest waves.", finishReason: "stop" };
        };
        await send(cold, "vis-recall", "How was the trip?");
      } finally {
        await cold.stop();
      }
    } finally {
      await h.stop();
    }
  }
});
await runCase("scene-passage/meet-from-do", async () => {
  const clockStart = Date.now();
  const empty = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      world.villagers = [];
    },
    configureScene(scene) {
      scene.activeIds = [];
      scene.participants = [];
      scene.sceneAttendance!.occupants = [];
      scene.accompanying = [];
    },
  });
  try {
    const action = "I approach the baker.",
      say = '"Has the oat bread cooled?"';
    const active = (await empty.app.inject("/api/villages/rooms/active")).json().session;
    empty.model.chatComplete = async (messages) => {
      const prompt = messages.map((m) => m.content).join("\n");
      assert.match(prompt, /oat bread/);
      assert.doesNotMatch(prompt, /Leave them alone/);
      assert.match(prompt, /Use plain text or italics for signs and writing/);
      assert(prompt.includes("[meet Name | public role] They step in."));
      return { content: "[meet Nola Vale | Mill, Baker]\n\nThe baker waves you over.", finishReason: "stop" };
    };
    const result = await empty.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        mode: "chat",
        sessionId: active.id,
        expectedSceneRevision: active.sceneRevision,
        submissionId: "meet-baker",
        message: action + "\n\n" + say,
        composition: [
          { kind: "do", end: action.length },
          { kind: "say", end: action.length + 2 + say.length },
        ],
      },
    });
    assert.equal(result.statusCode, 200, result.body.slice(0, 480));
    const admission = episode(empty, "meet-baker").e.commandReceipts.find((row) => row.admission)?.admission;
    assert.deepEqual(admission?.firstContact?.spoken, [1]);
    let calls = 0;
    empty.model.chatComplete = async () => {
      calls++;
      return { content: "The baker hands you a loaf.", finishReason: "stop" };
    };
    await send(empty, "ask-baker", "Any loaves left?");
    assert.equal(calls, 1);
    assert(episode(empty, "ask-baker").view(admission!.npc.id).length);
    empty.model.chatComplete = async () => ({
      content:
        "The baker folds another paper bag. ".repeat(28) +
        "\n\n" +
        "A curl of flour drifts over the counter. ".repeat(23) +
        "\n\n" +
        "The baker sets a loaf aside. ".repeat(30) +
        "\n\nThe baker frowns. “Who ordered these rosemary rolls?”",
      finishReason: "stop",
    });
    await send(empty, "ask", "Any trouble?");
    empty.model.chatComplete = async () => ({ content: "Nola Vale: The baker nods.", finishReason: "stop" });
    const back = await send(empty, "respond", "It was the old ferryman.");
    assert(episode(empty, "respond").e.segments.some((line) => line.contributorId === admission!.npc.id));
    await returnToMill(empty, back);
    let returns = 0;
    empty.model.chatComplete = async (messages) => {
      returns++;
      const text = messages.map((m) => m.content).join("\n");
      assert(text.includes('"arrival":"[meet Nola Vale | Mill, Baker]"'));
      assert(
        text.includes("Who ordered these rosemary rolls?") && text.includes("It was the old ferryman."),
        text.slice(-2500),
      );
      return { content: "[meet Nola | Baker] The baker waves.", finishReason: "stop" };
    };
    mock.timers.tick(60000);
    const returned = await send(empty, "return-baker", "I look for Nola to collect the rosemary rolls.", "do");
    assert.equal(returns, 1);
    assert(!JSON.stringify(returned.lines).includes("[meet "));
    assert(returned.lines.some((line: { content: string }) => line.content === "The baker waves."));
    const original = admission!.npc.id;
    const arrival = episode(empty, "return-baker");
    assert.equal(arrival.e.commandReceipts.find((c) => c.admission)?.targetId, original);
    assert.deepEqual(
      arrival.view(original).map((s) => s.text),
      ["The baker waves."],
    );
    const cold = await packagedSceneServer({ rawCompletion: true, records: structuredClone(empty.records) });
    try {
      const saved = fixtureVillageState(cold.records.get("villages-village").data, cold.records);
      assert.deepEqual(Object.keys(saved.worldPlaces.npcs), [original]);
      assert.equal(saved.worldPlaces.npcs[original].name, "Nola Vale");
      cold.model.chatComplete = async (messages) => {
        returns++;
        assert(messages.some((m) => m.content.includes("The baker waves.")));
        const prompt = messages.map((m) => m.content).join("\n");
        assert(
          prompt.includes("Earlier exchange") &&
            prompt.includes("It was the old ferryman.") &&
            prompt.includes("The baker nods."),
          prompt.slice(-1400),
        );
        return { content: "The baker sets down the rolls.", finishReason: "stop" };
      };
      await send(cold, "after-return", "¿Qué tal?");
      assert.equal(returns, 2);
      assert(episode(cold, "after-return").view(original).length);
    } finally {
      await cold.stop();
    }
  } finally {
    mock.timers.setTime(clockStart);
    await empty.stop();
  }
  const home = await packagedSceneServer({
    rawCompletion: true,
    configure(world, now) {
      world.venues[0].residentIds = ["mara"];
      const day = [
        {
          startMinute: 0,
          endMinute: 1440,
          venueId: world.venues[1].id,
          zoneId: "exterior",
          activity: "Visiting",
          flexible: true,
        },
      ];
      world.villagers[0].agenda = agendaFixture({
        generatedAt: now,
        day,
        activeDay: { dateKey: now.slice(0, 10), weekday: "Thursday", scheduleInformed: false, blocks: day },
      });
    },
    configureScene(scene) {
      scene.activeIds = [];
      scene.participants = [];
      scene.sceneAttendance!.occupants = [];
      scene.accompanying = [];
    },
  });
  try {
    home.model.chatComplete = async (messages) => {
      const prompt = messages.map((m) => m.content).join("\n");
      assert(prompt.includes("Keep the existing household."));
      assert.doesNotMatch(prompt, /\bmara\b/iu);
      return { content: "The door stays shut.", finishReason: "stop" };
    };
    await send(home, "home", "I check the nameplate on the door.", "do");
    assert.deepEqual(
      episode(home, "home").e.actors.map((a) => a.id),
      ["player"],
    );
  } finally {
    await home.stop();
  }
  const h = await packagedSceneServer({ rawCompletion: true });
  try {
    h.model.chatComplete = async (messages) => {
      assert(messages.some((m) => m.content.includes("[meet ")));
      return {
        content:
          "Mara: “Good morning.”\n\n[meet Nola | Baker]: “Hello.” The baker leans across the counter to greet you.",
        finishReason: "stop",
      };
    };
    const active = (await h.app.inject("/api/villages/rooms/active")).json().session;
    const privateAside = "I think of the spring festival.";
    const early = "Can we discuss the chapel another day?";
    const now = "For now I just want to stay here.";
    const first = privateAside + ' "' + early + '"',
      second = "I look up at the clouds.",
      last = JSON.stringify(now);
    const res = await h.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        mode: "chat",
        sessionId: active.id,
        expectedSceneRevision: active.sceneRevision,
        submissionId: "meet",
        message: [first, second, last].join("\n\n"),
        composition: [
          { kind: "say", end: first.length },
          { kind: "do", end: first.length + 2 + second.length },
          { kind: "say", end: first.length + 4 + second.length + last.length },
        ],
      },
    });
    assert.equal(res.statusCode, 200, res.body.slice(0, 300));
    const play = res.json().session;
    assert(!JSON.stringify(play.lines).includes("[meet "));
    assert(play.lines.some((line: { content: string }) => line.content.includes("The baker leans across")));
    const cold = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
    try {
      const state = fixtureVillageState(cold.records.get("villages-village").data, cold.records);
      const earlier = episode(cold, "meet").e;
      const guest = earlier.commandReceipts.find((row) => row.admission)!.targetId;
      // A movement snapshot before the first admission is not a departure.
      const arrival = cold.scene();
      const initial = arrival.lines.findIndex((line) => line.id === earlier.segments[0].id);
      assert(initial >= 0 && initial < arrival.lines.length - 1);
      arrival.lines[initial].physicalIdsAfter = ["mara"];
      arrival.lines.at(-1)!.physicalIdsAfter = ["mara", guest];
      assert.equal(rejoinedSceneListeners(arrival, state, ["mara", guest]), undefined);
      const heard = (who: string) =>
        actorEpisodeView(earlier, state.continuity, continuityActor(state, who)!, state.episodes)!.input.map(
          (row) => row.text,
        );
      assert.deepEqual(heard("mara"), [early, now]);
      assert.deepEqual(heard(guest), [now]);
      assert(!JSON.stringify(episode(cold, "meet").view(guest)).includes("Good morning."));
      let calls = 0;
      cold.model.chatComplete = async (m) => {
        calls++;
        const prompt = m.map((row) => row.content).join("\n");
        assert(!prompt.includes(privateAside));
        assert(!prompt.includes(second));
        assert(prompt.includes('"audience":"everyone here unless marked"'));
        const scope = "[Heard by player and Mara before Baker joined] ";
        assert(prompt.includes(scope + "Player: " + JSON.stringify(early)));
        assert(prompt.includes(scope + "Mara: “Good morning.”"));
        assert(prompt.includes(last));
        assert.equal(prompt.split(early).length, 2);
        assert.equal(m.filter((row) => row.cacheBreakpoint).length, 2);
        return { content: "Mara: “We can save it for another day.”", finishReason: "stop" };
      };
      await send(cold, "after-meeting", "What did I ask you about earlier?");
      assert.equal(calls, 1);
      assert(!JSON.stringify(episode(cold, "after-meeting").view(guest)).includes("chapel"));
      assert.deepEqual(heard(guest), [now]);
    } finally {
      await cold.stop();
    }
  } finally {
    await h.stop();
  }
});
await runCase("scene-passage/composed-whisper", async () => {
  for (const gap of ["\n", "\n\n"]) {
    const h = await packagedSceneServer({
      rawCompletion: true,
      configure(world) {
        const resident = world.villagers[0];
        world.villagers.push({
          ...structuredClone(resident),
          characterId: "kit",
          incarnation: "kit:first",
          cardSnapshot: { ...resident.cardSnapshot!, id: "kit", name: "Kit" },
        });
      },
    });
    try {
      h.model.chatComplete = async () => ({ content: "Mara: “Grey says ‘man who owes money.’”", finishReason: "stop" });
      const room = (await h.app.inject("/api/villages/rooms/active")).json().session;
      const before = await h.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: room.id,
          expectedSceneRevision: room.sceneRevision,
          mode: "chat",
          submissionId: "grey-before",
          targetId: "mara",
          sceneAction: { kind: "whisper", actorId: "mara" },
          ...sceneChatDraft('"Hello!"'),
        },
      });
      assert.equal(before.statusCode, 200, before.body.slice(0, 200));
      assert.equal(episode(h, "grey-before").e.segments[0].speakerId, "mara");
      const active = (await h.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
      const say = 'My private worry. "Who took the moonstone?"';
      let calls = 0;
      h.model.chatComplete = async (messages) => {
        calls++;
        assert(messages.at(-1)!.content.includes("moonstone"));
        const format = messages.find((m) => m.content.includes("Keep a whispered reply brief"))!.content;
        assert(format.includes("Mara: “…”") && format.includes("Start every spoken line"));
        assert(!format.includes("Kit: “…”") && !format.includes("[plan]") && !format.includes("[wish"));
        assert(!messages.some((m) => m.content.includes("For routine actions")));
        assert.equal(
          JSON.parse(messages.at(-1)!.content).find((part: { kind: string }) => part.kind === "whisper").to,
          "mara",
        );
        assert(!messages.some((m) => m.content.includes("separate paragraph beginning [action player]")));
        assert(
          messages.some(
            (row) =>
              row.content.includes('"pastSpeaker":"mara","speakerName":"Mara"') && row.content.includes("Grey says"),
          ),
          JSON.stringify(messages.filter((row) => row.content.includes("Grey says"))),
        );
        return {
          content:
            "[action player]: You lean on the stall." +
            gap +
            'Mara: "It was *my* moonstone."' +
            gap +
            "[action player]: You repeat aloud that you want the missing stone.",
          finishReason: "stop",
        };
      };
      const response = await h.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: active.id,
          expectedSceneRevision: active.sceneRevision,
          submissionId: "private-act",
          message: say + "\n\nI lean on the stall.",
          composition: [
            { kind: "say", end: say.length },
            { kind: "do", end: say.length + 2 + "I lean on the stall.".length },
          ],
          mode: "chat",
          targetId: "mara",
          sceneAction: { kind: "whisper", actorId: "mara" },
        },
      });
      assert.equal(response.statusCode, 200, response.body.slice(0, 500));
      assert.equal(calls, 1);
      const { e } = episode(h, "private-act");
      assert.equal(e.segments[1].speakerId, "mara");
      assert.equal(e.segments[1].kind, "whisper");
      assert.equal(e.segments.length, 2);
      assert(!JSON.stringify(response.json().session.lines).includes("repeat aloud"));
      const spoken = sceneReadingSteps(response.json().session.lines, "first").find(
        (step) => step.text.includes("my") && step.text.includes("moonstone") && step.speakerId === "mara",
      );
      assert(spoken);
      assert(!spoken.asides.length);
      assert.deepEqual(e.segments[1].heardBy.toSorted(), ["mara", "player"]);
      assert(
        e.grounding.some(
          (row) => row.kind === "speech" && row.actorId === "player" && row.excerpt === "Who took the moonstone?",
        ),
      );
      assert(!e.grounding.some((row) => row.excerpt?.includes("private worry")));
      assert.deepEqual(e.segments[0].heardBy.toSorted(), ["mara", "player"]);
      assert(!episode(h, "private-act").view("kit").length);
      const legacy = structuredClone(e);
      const report = legacy.segments[0];
      assert.equal(report.kind, "narration");
      report.performedBy = "player";
      assert(!obsoleteWhisperReport(legacy, report));
      delete report.delivery;
      report.heardBy.push("kit");
      assert(obsoleteWhisperReport(legacy, report));
      assert(!obsoleteWhisperReport(legacy, legacy.segments[1]));
      assert(
        !episode(h, "private-act")
          .view("kit")
          .some((row) => row.text.includes("moonstone")),
      );
      h.model.chatComplete = async (messages) => {
        assert(!messages.some((row) => /moonstone|lean on the stall|missing stone/u.test(row.content)));
        return { content: "Mara looks up.", finishReason: "stop" };
      };
      const cold = await packagedSceneServer({ rawCompletion: true, records: structuredClone(h.records) });
      try {
        cold.model.chatComplete = h.model.chatComplete;
        await send(cold, "group", "Hello there!");
        cold.model.chatComplete = async (messages) => {
          const context = messages.map((row) => row.content).join("\n");
          assert.match(context, /moonstone/);
          assert(!context.includes("repeat aloud"));
          return { content: "Mara: “Just between us.”", finishReason: "stop" };
        };
        const current = (await cold.app.inject("/api/villages/rooms/active")).json().session;
        const next = await cold.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            mode: "chat",
            sessionId: current.id,
            expectedSceneRevision: current.sceneRevision,
            submissionId: "private-again",
            targetId: "mara",
            sceneAction: { kind: "whisper", actorId: "mara" },
            ...sceneChatDraft('"And before that?"'),
          },
        });
        assert.equal(next.statusCode, 200, next.body.slice(0, 300));
        const both = next.json().session;
        const answer = "Mara shakes her head. “Stay a while.” She glances at Kit.";
        cold.model.chatComplete = async (messages) => {
          const prompt = messages.map((row) => row.content).join("\n");
          assert.doesNotMatch(prompt, /moonstone|lean on the stall|Just between us|Grey says/u);
          const frame = JSON.parse(prompt.split("\n").find((row) => row.startsWith('{"venue":'))!);
          assert.equal(frame.addressed, "mara");
          assert.deepEqual(frame.listening, ["player", "kit", "mara"]);
          assert(frame.calendar.date && frame.calendar.time);
          return { content: "[stay here]\n" + answer + gap + "Kit: “I can wait.”", finishReason: "stop" };
        };
        const invite = await cold.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: both.id,
            expectedSceneRevision: both.sceneRevision,
            mode: "chat",
            submissionId: "public-after-private",
            targetId: "mara",
            moveWithZoneId: both.moveWithDestinations.find((r: { actorId: string }) => r.actorId === "mara").zoneIds[0],
            ...sceneChatDraft('"Want to come with me?"'),
          },
        });
        assert.equal(invite.statusCode, 200, invite.body.slice(0, 500));
        const recorded = episode(cold, "public-after-private");
        const saved = recorded.e.segments[0];
        assert.equal(saved.kind, "narration");
        assert.equal(saved.speakerId, "__venue_scene__");
        assert.equal(saved.contributorId, undefined);
        assert.equal(saved.respondentId, "mara");
        assert.equal(recorded.view("kit")[0].text, answer);
        assert(!recorded.e.grounding.some((row) => row.kind === "speech" && row.actorId === "mara"));
        const display = invite.json().session.lines.find((row: { id: string }) => row.id === saved.id);
        assert.equal(display.content, answer);
        assert.equal(display.speakerId, "mara");
        const aside = recorded.e.segments[1];
        assert.equal(aside.kind, "narration");
        assert.equal(aside.speakerId, "__venue_scene__");
        const second = invite.json().session.lines.find((row: { id: string }) => row.id === aside.id);
        assert.equal(second.speakerId, "kit");
        assert.equal(second.content, "“I can wait.”");
        cold.model.chatComplete = async (messages) => {
          const prompt = messages.map((row) => row.content).join("\n");
          assert(prompt.includes(answer));
          assert.doesNotMatch(prompt, /moonstone|Just between us/);
          return {
            content: "“I agree.” Someone taps a foot.\n\nKit tilts her head. “I can stay.”",
            finishReason: "stop",
          };
        };
        await send(cold, "unattributed", "Kit, what do you think?");
        assert.equal(episode(cold, "unattributed").e.segments[0].respondentId, undefined);
        assert.equal(episode(cold, "unattributed").e.segments[1].respondentId, "kit");
      } finally {
        await cold.stop();
      }
    } finally {
      await h.stop();
    }
  }
});
await runCase("scene-passage/private-history", async () => {
  const host = await packagedSceneServer({ rawCompletion: true });
  try {
    const active = (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
    const secret = "The moonstone is cracked.";
    host.model.chatComplete = async () => ({
      content: "I will keep the moonstone safe.",
      finishReason: "stop",
    });
    const w = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: active.id,
        expectedSceneRevision: active.sceneRevision,
        submissionId: "secret",
        message: secret,
        mode: "chat",
        targetId: "mara",
        sceneAction: { kind: "whisper", actorId: "mara" },
      },
    });
    assert.equal(w.statusCode, 200, w.body);
    host.model.chatComplete = async (m) => {
      assert(!m.some((row) => row.content.includes("moonstone")));
      return { content: 'Mara waves. "Good morning."', finishReason: "stop" };
    };
    await send(host, "after-whisper", "How is your morning?");
    host.model.chatComplete = async () => ({
      content: "The visitor puts up a hand.\n\n“Just for lunch,” they say. “I can wait.”\n\nMara: “Please do.”",
      finishReason: "stop",
    });
    const shown = await send(host, "sign", "Are you open?");
    const [sign, reply, named] = episode(host, "sign").e.segments;
    assert.equal(sign.respondentId, undefined);
    assert.equal(reply.kind, "narration");
    assert.equal(reply.respondentId, undefined);
    const displayed = shown.lines.find((l: { id: string }) => l.id === reply.id);
    assert.equal(displayed.kind, "narration");
    assert.equal(displayed.content, reply.content);
    assert.equal(named.speakerId, "mara");
    assert.equal(shown.lines.find((l: { id: string }) => l.id === named.id).speakerId, "mara");
  } finally {
    await host.stop();
  }
});

await runCase("scene-passage/private-guidance", async () => {
  const h = await packagedSceneServer({ rawCompletion: true });
  const thought = "The last letter was a forgery.";
  const reply = "Mara looks up from the letter and waves.";
  let calls = 0;
  try {
    const active = (await h.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
    h.model.chatComplete = async (messages) => {
      calls++;
      const notes = messages.filter(({ content }) => content.includes(thought));
      assert.equal(notes.length, 1);
      assert.equal(notes[0], messages.at(-4));
      assert.equal(messages.at(-3)!.content, "## Current player submission");
      assert(!notes[0].cacheBreakpoint);
      assert.match(notes[0].content, /Private subtext for the writer only/);
      assert(notes[0].content.includes(JSON.stringify([thought + " "])));
      const [direction, ...playerOnly] = messages.at(-2)!.content.split("\n");
      assert(notes[0].content.includes("If Mara invites"));
      assert(!direction.includes("[plan]"));
      assert.deepEqual(playerOnly, ['"Hello, Mara."']);
      return {
        content: reply + '\n[memories]: [{"owner":"mara","about":"player","perspective":"I am glad we speak again."}]',
        finishReason: "stop",
      };
    };
    const r = await h.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        mode: "chat",
        sessionId: active.id,
        expectedSceneRevision: active.sceneRevision,
        submissionId: "guided",
        ...sceneChatDraft(thought + ' "Hello, Mara."'),
      },
    });
    assert.equal(r.statusCode, 200, r.body);
    assert(r.json().session.lines.some((line: { content: string }) => line.content === reply));
    assert.equal(calls, 1);
    assert(episode(h, "guided").e.privateInput.includes(thought));
    assert(!JSON.stringify(episode(h, "guided").e.grounding).includes(thought));
    const { versions } = fixtureVillageState(h.records.get("villages-village").data, h.records).continuity;
    const saved = versions.find((v) => v.relationship && v.about[0]?.id === "player");
    assert.deepEqual(
      saved?.sources.map((s) => [s.kind, s.excerpt]),
      [["speech", "Hello, Mara."]],
    );
    assert(!JSON.stringify(r.json().session.lines).includes("I am glad we speak again."));
    assert(
      episode(h, "guided")
        .view("mara")
        .some((row) => row.text === reply),
    );
    const cold = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
    try {
      cold.model.chatComplete = async (messages) => {
        const text = messages.map((m) => m.content).join("\n");
        assert(!text.includes(thought));
        assert(text.includes(reply));
        assert(text.includes("Hello, Mara."));
        assert(text.includes("I am glad we speak again."));
        return { content: "Mara waves.", finishReason: "stop" };
      };
      await send(cold, "after-guidance", "What did I say?");
    } finally {
      await cold.stop();
    }
  } finally {
    await h.stop();
  }
});

await runCase("scene-passage/offer", async () => {
  const h = await packagedSceneServer({ rawCompletion: true });
  const offer = "Let me hold it. Shall we go outside after?";
  const answer =
    "Mara braces the hinge. “If you can keep it level, I’ll even carry the tea.” She heads into the workshop.";
  let calls = 0;
  try {
    const zone = h.scene().zoneId;
    h.model.chatComplete = async (messages) => {
      calls++;
      const [boundary, parts] = messages.at(-2)!.content.split("\n");
      assert.match(boundary, / says:$/u);
      assert(!boundary.includes("handoff"));
      assert(messages.some((m) => m.content.includes('"presentHereNow":["player","mara"]')));
      assert.equal(parts, JSON.stringify(offer));
      assert(!messages[0].content.includes("someone else"));
      assert(messages[1].cacheBreakpoint);
      return { content: answer, finishReason: "stop" };
    };
    const first = await send(h, "offer-help", offer);
    assert.equal(first.zoneId, zone);
    assert.equal(episode(h, "offer-help").e.commandReceipts.length, 0);
    assert(first.lines.some((line: { content: string }) => line.content === answer));
    const cold = await packagedSceneServer({ rawCompletion: true, records: structuredClone(h.records) });
    try {
      const attempt = "I steady the hinge.";
      const words = '"Good enough?"';
      const message = attempt + "\n\n" + words;
      cold.model.chatComplete = async (messages) => {
        calls++;
        const [boundary, deed, wordsLine, , next] = messages.at(-2)!.content.split("\n");
        assert.match(boundary, /Player’s turn/);
        assert.equal(deed, "Player attempts: " + JSON.stringify(attempt));
        assert.equal(wordsLine, "Player: " + words);
        assert.match(
          next,
          /Continue with the residents and the world only.*It can fail.*Keep concealed details private/,
        );
        assert(messages.some((m) => m.content.includes(offer)));
        const history = messages.findIndex((m) => m.role === "assistant" && m.content === answer);
        assert(history > 1 && messages[history].cacheBreakpoint);
        const frame = messages.findIndex((m) => m.content.includes("## Current Scene reference"));
        assert(frame > history);
        assert(messages[frame].content.includes('"zone":"Common"'));
        assert(!messages[frame].content.includes("workshop"));
        assert(messages[0].content.includes("Only the player's own words can commit them"));
        assert(messages[0].content.includes("The game handles access and bookings"));
        const reminder = messages.find((row) => row.cacheBreakpoint)!.content;
        assert(reminder.includes("Continue from the last exchange"));
        const credit = messages.findIndex((m) => m.content.includes("original speaker’s words"));
        assert(credit > history && credit < messages.length - 1);
        assert(messages[credit].content.includes("witnessed action"));
        assert(!messages[credit].cacheBreakpoint);
        assert(reminder.includes("An offer alone changes no agreement or possession"));
        assert(!boundary.includes("lasting trust"));
        assert(!boundary.includes("wait for the player to act"));
        return { content: "Mara slides the pin home. “Perfect. What do you take in yours?”", finishReason: "stop" };
      };
      const active = (await cold.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
      const res = await cold.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          mode: "chat",
          sessionId: active.id,
          expectedSceneRevision: active.sceneRevision,
          submissionId: "actually-help",
          message,
          composition: [
            { kind: "do", end: attempt.length },
            { kind: "say", end: message.length },
          ],
        },
      });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(res.json().session.zoneId, zone);
      assert.equal(calls, 2);
      const line = episode(cold, "actually-help").e.segments[0];
      assert.equal(line.kind, "narration");
      assert.equal(line.respondentId, "mara");
      assert(
        episode(cold, "actually-help")
          .view("mara")
          .some((row) => row.text.includes("slides the pin home")),
      );
    } finally {
      await cold.stop();
    }
  } finally {
    await h.stop();
  }
});

await runCase("scene-passage/cup", async () => {
  const rain = await outsideVisit("witness");
  try {
    let calls = 0;
    const detail =
      "The rain finds the mill roof and settles into it, a soft, steady sound that gets into the corners of the room.";
    rain.model.chatComplete = async (messages) => {
      calls++;
      const prompt = messages.map((m) => m.content).join("\n");
      assert(prompt.includes("Let a pause stand"));
      assert(messages.at(-1)!.content.includes("one brief sensory detail"));
      assert(messages.at(-1)!.content.includes("without dialogue"));
      assert(!messages.at(-1)!.content.includes("Write speech as Profile name"));
      assert(!prompt.includes("Play this exchange out"));
      return { content: detail + "\n\n[memories]: []", finishReason: "stop" };
    };
    await send(rain, "quiet", "I sit down for a bit and listen to the rain.", "do");
    const { e, view } = episode(rain, "quiet");
    assert.equal(calls, 1);
    assert.deepEqual(
      e.segments.filter((s) => s.role === "assistant").map((s) => s.content),
      [detail],
    );
    for (const id of ["player", "kit", "mara"]) assert(view(id).some((s) => s.text === detail));
    assert(!e.continuityVersionIds.length);

    // Ordinary group replies can finish on the spoken line, including invitations.
    const answer = "Ah — gloves. No, sorry, that was the whole thing. I haven't seen them.";
    const invite = "Say first light, then?";
    const declined = "Right. I won’t wait up.";
    const plan = async () =>
      (await rain.app.inject("/api/villages/rooms/browser/offers"))
        .json()
        .residents.find((r: { id: string }) => r.id === "kit").suggestsPlan;
    let previous = detail;
    for (const [id, words, line] of [
      ["gloves", "No, I meant the gloves. Sorry, I lost the thread.", answer],
      ["walk", "Kit, fancy a walk down to the quay later?", invite],
      ["decline", "Actually, no. I need some time on my own. Please don't wait for me.", declined],
    ]) {
      rain.model.chatComplete = async (messages) => {
        calls++;
        assert(messages.some((m) => m.role === "assistant" && m.content.includes(previous)));
        assert(messages.at(-2)!.content.includes(words));
        const last = messages.at(-1)!.content;
        assert(last.includes("a line or two, then stop."));
        assert.doesNotMatch(last, /\[memories\]|Profile name/);
        return { content: "Kit: " + (id === "walk" ? "[plan] " : "") + "“" + line + "”", finishReason: "stop" };
      };
      await send(rain, id, words);
      const saved = episode(rain, id);
      for (const who of ["player", "mara", "kit"])
        assert.deepEqual(
          saved.view(who).map((s) => s.text),
          [line],
        );
      assert(!saved.e.continuityVersionIds.length);
      assert.equal(!!(await plan()), id === "walk");
      previous = line;
    }
    assert.equal(calls, 4);
  } finally {
    await rain.stop();
  }
  const quiet = await packagedSceneServer({ rawCompletion: true });
  try {
    let calls = 0;
    const line =
      "Mara goes on sanding. She doesn't answer, but the strokes have slowed, easy and even, matching the rain.";
    quiet.model.chatComplete = async (messages) => {
      calls++;
      const prompt = messages.map((row) => row.content).join("\n");
      assert(prompt.includes("one brief sensory detail"));
      assert(!prompt.includes("a line or two"));
      assert(messages.at(-2)!.content.includes("I sit on the wall without saying anything."));
      assert(messages.at(-1)!.content.includes("one brief sensory detail without dialogue, then stop."));
      assert.equal(prompt.split("one brief sensory detail").length, 2);
      return { content: line, finishReason: "stop" };
    };
    await send(quiet, "wall", "I sit on the wall without saying anything.", "do");
    const saved = episode(quiet, "wall");
    assert.equal(calls, 1);
    assert.deepEqual(
      saved.e.segments.filter((s) => s.role === "assistant").map((s) => s.content),
      [line],
    );
    assert(!saved.e.commandReceipts.length);
    assert(!saved.e.continuityVersionIds.length);
    assert(saved.view("mara").some((v) => v.text === line));
    quiet.model.chatComplete = async (messages) => {
      calls++;
      assert(messages.some((m) => m.content === line));
      assert(messages.at(-2)!.content.includes("Do you know where I left the boards?"));
      assert(messages.at(-1)!.content.includes("No need to ask something back."));
      return { content: "Mara: “No.”", finishReason: "stop" };
    };
    await send(quiet, "boards", "Do you know where I left the boards?");
    assert.equal(calls, 2);
    assert.deepEqual(
      episode(quiet, "boards")
        .view("player")
        .map((s) => s.text),
      ["No."],
    );
  } finally {
    await quiet.stop();
  }
  const h = await packagedSceneServer({ rawCompletion: true });
  try {
    let prefix = "";
    const failed = "The cup catches on the warped board and stays where it was. Mara catches the saucer.";
    h.model.chatComplete = async (messages) => {
      assert(messages.at(-2)!.content.includes("Show its outcome once"));
      assert(messages.at(-2)!.content.includes("[action player]: only"));
      assert(messages.at(-2)!.content.includes("What will someone see"));
      assert(messages.at(-2)!.content.includes("\n[room new] What is now here"));
      assert(messages.at(-2)!.content.includes("Never assign a number to a new detail."));
      assert(messages.at(-2)!.content.includes("It can fail"));
      assert(messages.at(-2)!.content.includes("hidden coin"));
      assert(messages.some((m) => m.content.includes("Continue from the last exchange")));
      assert(!messages.at(-2)!.content.startsWith("[spoken]"));
      prefix = JSON.stringify(messages.slice(0, messages.findIndex((row) => row.cacheBreakpoint) + 1));
      return { content: "[action]: " + failed, finishReason: "stop" };
    };
    await send(h, "failed-cup", "I try to slide the cup to Mara without revealing the hidden coin.", "do");
    const { e, view } = episode(h, "failed-cup");
    assert(!e.commandReceipts.length);
    assert(view("mara").some((row) => row.text === failed));
    assert(e.segments.every((row) => !row.performedBy));
    let calls = 0;
    h.model.chatComplete = async (messages) => {
      calls++;
      const cause = messages.findIndex(({ role, content }) => role === "assistant" && content === failed);
      assert(cause > 1 && messages[cause].cacheBreakpoint);
      assert.equal(JSON.stringify(messages.slice(0, messages.findIndex((row) => row.cacheBreakpoint) + 1)), prefix);
      assert(messages[cause - 1].content.includes("Witnessed events follow."));
      assert(messages.slice(0, cause).some((m) => m.content.includes("latest witnessed events")));
      assert(!messages.some((m) => m.content.includes("hidden coin")));
      assert(!messages.some((row) => row.content.includes("What will someone see")));
      assert(messages.at(-2)!.content.includes("Was it my push"));
      assert(messages.some((m) => m.content.includes("a line or two")));
      assert(!messages.some((m) => m.content.includes("one brief sensory detail")));
      assert(messages.at(-1)!.content.includes("a line or two, then stop."));
      assert(messages.at(-2)!.content.startsWith("[spoken]"));
      assert(!messages.slice(0, cause).some((m) => m.content.includes("Was it my push")));
      return { content: "Mara taps the board. “Right there. Feel the ridge?”", finishReason: "stop" };
    };
    await send(h, "cup-recall", "Was it my push or the board?");
    assert.equal(calls, 1);
    assert.deepEqual(episode(h, "cup-recall").e.commandReceipts, []);
    const stool = "A low stool stands beneath the window.";
    const moved = "The stool stands by the door.";
    const gone = "The floor by the door is bare again.";
    const local = {
      kind: "room" as const,
      actors: ["mara"],
      publicLines: true as const,
      room: { "1": { entries: ["stool"], prior: [] } },
    };
    const mug = "A split oak table stands by the door, one corner of it ringed with water where a tin mug used to sit.";
    const deed = { ...local, contributions: { attempt: true, words: 0 } };
    assert.deepEqual(readScenePassage("No room lines\n\n" + gone, deed), readScenePassage(gone, deed));
    const soloDo = { kind: "room" as const, room: {}, actors: [] };
    const soloChange = { ...soloDo, room: local.room };
    const decorated = "**[room new]** A basket rests here.\n**[room 1]** " + moved + "\n\nA breeze rises.";
    const result = readScenePassage(decorated, soloChange);
    assert(result.value);
    assert.deepEqual(result, readScenePassage(decorated.replaceAll("**", ""), soloChange));
    assert.doesNotMatch(JSON.stringify(readScenePassage("A sign reads\n" + decorated, soloChange)), /roomResult/);
    assert.doesNotMatch(JSON.stringify(readScenePassage(decorated, deed)), /roomResult/);
    const quiet = readScenePassage("No room lines—nothing has moved.\n\nThe rosemary stirs.", soloDo);
    assert(quiet.value);
    assert.deepEqual(quiet, readScenePassage("Nothing has moved.\n\nThe rosemary stirs.", soloDo));
    const once = readScenePassage("[room 1] " + mug, deed);
    assert(once.value);
    assert.deepEqual(readScenePassage("[room 1] " + mug + "\n\n[action player]: " + mug, deed), once);
    assert.match(
      JSON.stringify(readScenePassage("[room 1] " + mug + "\n\n[action player]: You wave.", deed)),
      /You wave/,
    );
    const marker = "\n\n[remove 1]";
    const standard = readScenePassage("[remove 1] " + gone, local);
    assert.match(JSON.stringify(standard), /"retire":"ended"/);
    assert.deepEqual(readScenePassage(gone + marker, local), standard);
    const pureDo = { ...deed, meetLocal: true as const };
    const opening = "[remove 1]\n\n";
    assert.deepEqual(readScenePassage(opening + gone, pureDo), readScenePassage("[remove 1] " + gone, pureDo));
    for (const reserved of [
      "Mara: Gone.",
      "“Gone.”",
      "[private] Gone.",
      gone + marker,
      "[room new] A toy.",
      "No room lines.",
    ])
      assert.equal(readScenePassage(opening + reserved, pureDo).value, null);
    assert.equal(readScenePassage("No room lines\n\n" + opening + "The stool remains.", pureDo).value, null);
    assert.equal(
      readScenePassage(opening + gone, { ...pureDo, actors: [], contributions: { words: 1, attempt: true } }).value,
      null,
    );
    assert.equal(
      readScenePassage(opening + gone, { ...pureDo, contributions: { words: 0, attempt: false } }).value,
      null,
    );
    assert.equal(readScenePassage("[remove 2]\n" + gone, pureDo).value, null);
    assert.equal(
      readScenePassage(opening + gone, { ...pureDo, contributions: { words: 1, attempt: true } }).value,
      null,
    );
    assert.deepEqual(readScenePassage(gone + marker, { kind: "room", actors: [], room: local.room }), standard);
    assert.doesNotMatch(
      JSON.stringify(readScenePassage(gone + marker, local, undefined, false, undefined, false)),
      /roomResult/,
    );
    for (const line of ["Mara: Gone.", "“Gone.”", "[private] Gone.", "It is dark.\n\n" + gone])
      assert.doesNotMatch(JSON.stringify(readScenePassage(line + marker, local)), /roomResult/);
    assert.equal(readScenePassage(gone + "\n[remove 2]", local).value, null);
    assert.equal(readScenePassage(gone + marker + marker, local).value, null);
    assert.doesNotMatch(JSON.stringify(readScenePassage(gone + marker, { ...local, room: undefined })), /roomResult/);
    const details = async () =>
      (await h.app.inject({ method: "GET", url: "/api/villages/rooms/browser/room-actions" }))
        .json()
        .details.map((item: { text: string }) => item.text);
    assert(!(await details()).includes(failed));
    for (const [id, input, prior, kind, result] of [
      ["place", "I put my stool under the window.", "", "room", stool],
      ["shift", "I drag it to the door.", stool, "room", moved],
      ["take", "I pick it up and tuck it under my arm.", moved, "remove", "You take the low stool under your arm."],
    ]) {
      let requests = 0;
      h.model.chatComplete = async (messages) => {
        requests++;
        const text = messages.map((row) => row.content).join("\n");
        const number =
          prior &&
          text
            .match(/\[room (\d+)\] "([^"]+)"/gu)
            ?.find((line) => line.includes(prior))
            ?.match(/\d+/u)?.[0];
        assert(!prior || number, text);
        return {
          content:
            (kind === "remove"
              ? "[remove " + number + "]\n\n" + result
              : "[room " + (number || "new") + "] " + result) + "\n\nMara: “Careful.”",
          finishReason: "stop",
        };
      };
      const session = await send(h, "stool-" + id, input, "do");
      assert.equal(requests, 1);
      assert.equal(session.lines.filter((row: { content: string }) => row.content === result).length, 1);
      const record = episode(h, "stool-" + id);
      assert(record.view("mara").some((row) => row.text === result));
      assert(record.view("player").some((row) => row.text === result));
      assert(!JSON.stringify(record.e.segments).includes("[" + kind));
      const saved = await details();
      assert.equal(saved.includes(result), kind === "room");
      assert(!saved.includes(prior));
    }
    const exit = await h.app.inject({
      method: "POST",
      url: "/api/villages/rooms/zone",
      payload: {
        sessionId: h.scene().id,
        operationId: "carry-out",
        zoneId: "exterior",
        expectedSceneRevision: h.scene().sceneRevision,
      },
    });
    assert.equal(exit.statusCode, 200, exit.body);
    h.model.chatComplete = async (messages) => {
      const text = messages.map((m) => m.content).join("\n");
      assert(text.includes("You take the low stool under your arm."), text.slice(-1450));
      assert(!text.includes(stool) && !text.includes(moved));
      return { content: "[room new] A low stool rests beside the gate.", finishReason: "stop" };
    };
    await send(h, "stool-outside", "I set the low stool beside the gate.", "do");
  } finally {
    await h.stop();
  }
  for (const corrected of [true, false]) {
    const prior = "A scarf lies on a bench. A lamp hangs above it.";
    const remaining = "A lamp hangs above the bare bench.";
    const host = await packagedSceneServer({
      rawCompletion: true,
      configure(world) {
        world.venues[0].zones!.find((z) => z.id === "common")!.description = corrected ? "A ruined chair." : prior;
      },
      configureScene(scene, w) {
        const holder = corrected
          ? { kind: "room" as const, placeId: "mill", zoneId: "common" }
          : continuityActor(w, "mara")!;
        if (!corrected)
          retainNativeFact(
            w,
            {
              id: "private-note",
              kind: "initialization",
              targetId: "mara",
              revision: 1,
              text: "A hidden name.",
              witnesses: ["mara"],
            },
            w.foundedAt,
            { class: "desire", owner: continuityActor(w, "mara")!, current: true },
          );
        const key = continuityHolderKey(holder);
        const root = w.continuity.records.find((row) => row.heads[key])!;
        w.continuity = protectContinuity(
          w.continuity,
          { id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } },
          [holder],
          "protected-room-test",
          w.foundedAt,
          corrected ? { text: prior } : { forget: true },
        );
      },
    });
    try {
      const details = () => {
        const w = fixtureVillageState(host.records.get("villages-village").data, host.records);
        return currentRoomViews(w, { kind: "room", placeId: "mill", zoneId: "common" }, w.foundedAt);
      };
      let fact = prior;
      host.model.chatComplete = async (messages) => {
        const prompt = messages.map((row) => row.content).join("\n");
        assert(prompt.includes(prior));
        assert.doesNotMatch(prompt, /A hidden name|A ruined chair|\[share /);
        return { content: '[room 1] "' + fact + '"', finishReason: "stop" };
      };
      const before = details()[0].version.id;
      await send(host, "scarf-noop", "I try to reach the scarf.", "do");
      assert.equal(details()[0].version.id, before);
      assert(episode(host, "scarf-noop").e.segments.every((row) => !row.performedBy));
      fact = remaining;
      await send(host, "scarf-success", "I take my scarf.", "do");
      assert.deepEqual(
        details().map((v) => v.version.text),
        [remaining],
      );
      assert.equal(episode(host, "scarf-success").view("mara")[0].text, remaining);
    } finally {
      await host.stop();
    }
  }
});

await runCase("scene-passage/shared-trip", async () => {
  const h = await packagedSceneServer({ rawCompletion: true });
  const words = "Yes, I could use some air.";
  try {
    const s = (await h.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
    const destination = s.moveWithDestinations.find((r: { actorId: string }) => r.actorId === "mara").zoneIds[0];
    h.model.chatComplete = async (messages) => {
      assert(!messages[0].content.includes("Being in earshot gives someone a chance to listen"));
      return { content: "[move together] " + words, finishReason: "stop" };
    };
    const changed = await h.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: s.id,
        expectedSceneRevision: s.sceneRevision,
        submissionId: "mara-trip",
        mode: "chat",
        targetId: "mara",
        moveWithZoneId: destination,
        ...sceneChatDraft('"Shall we walk over together?"'),
      },
    });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal(changed.json().session.zoneId, s.zoneId);
    assert.equal(
      changed.json().session.lines.find((line: { content: string }) => line.content === words).speakerId,
      "mara",
    );
    h.model.chatComplete = async () => ({ content: "Mara nods.", finishReason: "stop" });
    const next = await send(h, "coat", "Just grabbing my coat.");
    const cold = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
    try {
      const offers = await cold.app.inject({ method: "GET", url: "/api/villages/rooms/" + s.id + "/offers" });
      assert(offers.json().offers.some((x: { move?: { zoneId: string } }) => x.move?.zoneId === destination));
      const move = await cold.app.inject({
        method: "POST",
        url: "/api/villages/rooms/zone",
        payload: {
          sessionId: s.id,
          operationId: "confirm-trip",
          zoneId: destination,
          companions: ["mara"],
          expectedSceneRevision: next.sceneRevision,
        },
      });
      assert.equal(move.statusCode, 200, move.body);
      assert.equal(move.json().session.zoneId, destination);
      cold.model.chatComplete = async (messages) => {
        const context = messages.map((m) => m.content).join("\n");
        assert(context.includes(words));
        assert(context.includes("arrivedWithPlayerFrom"));
        return { content: "Mara looks back toward the door.", finishReason: "stop" };
      };
      await send(cold, "after-trip", "What did you say when I asked you to come?");
    } finally {
      await cold.stop();
    }
  } finally {
    await h.stop();
  }
});

await runCase("scene-passage/late-arrival", async () => {
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(w, now) {
      w.playerPersonaName = "Rin";
      w.timeZone = "America/Los_Angeles";
      const saved = w.villagers[0];
      const other = w.venues[1].id;
      const day = [
        { startMinute: 0, endMinute: 721, venueId: other, zoneId: "exterior", activity: "Away", flexible: true },
        { startMinute: 721, endMinute: 1440, venueId: "mill", zoneId: "common", activity: "Arriving", flexible: true },
      ];
      w.villagers.push({
        ...structuredClone(saved),
        characterId: "guest",
        incarnation: "guest:arrival",
        cardSnapshot: { ...saved.cardSnapshot!, id: "guest", name: "Tess" },
        agenda: agendaFixture({
          generatedAt: now,
          day,
          activeDay: { dateKey: now.slice(0, 10), weekday: "Thursday", scheduleInformed: false, blocks: day },
        }),
      });
    },
  });
  try {
    const active = (await host.app.inject("/api/villages/rooms/active")).json().session;
    host.model.chatComplete = async () => ({ content: "I will keep the garden key safe.", finishReason: "stop" });
    const secret = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: active.id,
        expectedSceneRevision: active.sceneRevision,
        submissionId: "secret-before-arrival",
        mode: "chat",
        targetId: "mara",
        sceneAction: { kind: "whisper", actorId: "mara" },
        message: "The garden key is missing.",
      },
    });
    assert.equal(secret.statusCode, 200, secret.body.slice(0, 240));
    const before = "Mara sets the thimble beneath the amber cup.";
    const feeling = "I am glad they thought of me.";
    host.model.chatComplete = async () => ({
      content: before + "\n[memories]: " + JSON.stringify([{ owner: "mara", about: "player", perspective: feeling }]),
      finishReason: "stop",
    });
    const first = await send(host, "before-arrival", "I saved it for you.");
    assert.equal(viewNow(host), feeling);
    assert.deepEqual(first.activeIds, ["mara"]);
    assert(!episode(host, "before-arrival").view("guest").length);
    const cold = await packagedSceneServer({ records: structuredClone(host.records), rawCompletion: true });
    try {
      mock.timers.tick(120000);
      const room = (await cold.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
      assert.deepEqual([...room.activeIds].sort(), ["guest", "mara"]);
      cold.model.chatComplete = async (m) => {
        const text = m.map((row) => row.content).join("\n");
        assert(!text.includes(before));
        assert(!text.includes("garden key"));
        assert(text.includes('[Heard by player and Mara before Tess joined] Rin (player): "I saved it for you."'));
        assert.equal(text.split("I saved it for you.").length, 2);
        assert(text.includes('["mara","player","' + feeling + '"]'));
        assert(!text.includes('["guest","player"'));
        return { content: "Tess looks from the bench to Mara.", finishReason: "stop" };
      };
      await send(cold, "after-arrival", "What did you see before you got here?");
    } finally {
      await cold.stop();
      mock.timers.setTime(Date.parse("2026-12-10T20:00:00Z"));
    }
  } finally {
    await host.stop();
  }
});

await runCase("scene-passage/voice", async () => {
  const voice = { kind: "voice" as const, actors: ["aqua"] };
  const answer = "Wait until 4:30. Then try again.";
  const read = (raw: string) => readScenePassage(raw, voice).value;
  for (const fulfilled of ["h:1", "h:9", false]) {
    const message = JSON.stringify({ words: answer, fulfilled });
    const checked = readScenePassage(message, voice, undefined, false, undefined, true, {
      "h:0": "aqua",
      "h:1": "another",
    }).value;
    assert.deepEqual(
      checked,
      read(answer),
      "A stale or unrelated optional answer never changes the speaker or their words",
    );
  }
  const room = { kind: "room" as const, actors: ["mara"], contributions: { attempt: true, words: 0 } };
  const linked = {
    ...room,
    actors: ["mara", "kit"],
    contributions: { attempt: false, words: 1, linked: true as const },
  };
  for (const [actor, listener] of [
    ["mara", "mara"],
    ["kit", "absent"],
    ["player", "kit"],
    ["stranger", "kit"],
  ]) {
    const prose = "The gift stays on the table.";
    const reply = readScenePassage(
      "[action " + actor + " -> " + listener + " warmer]: " + prose,
      linked,
      undefined,
      true,
    ).value;
    assert.equal(reply, null);
  }
  const echo = readScenePassage(
    '[1] Mara looks up.\n\n[player]: The roll rests on a napkin.\n[memories]: [{"owner":"mara","seen":2,"perspective":"I trust them."}]',
    room,
    undefined,
    true,
  );
  assert.deepEqual(echo.value, {
    segments: [
      { kind: "narration", text: "Mara looks up." },
      { kind: "narration", text: "The roll rests on a napkin." },
    ],
  });
  for (const text of [
    "[1] [whisper]: keep it quiet",
    "[player]: [grant access] Yes.",
    "[1] [memories]: {}",
    "[2] [private] hold",
    '[1] {"scene":[]}',
  ])
    assert.equal(readScenePassage(text, room, undefined, true).value, null, text);
  for (const words of ['Which "there" did you mean?', "I heard “come” from here."]) {
    assert.equal(read(JSON.stringify({ words }))?.segments[0].text, words);
    assert.equal(read(words), null);
  }
  for (const words of [
    'Did "wait" mean "come" instead?',
    'Did "wait" mean this? Kit: No.',
    'Did "wait" mean this? [plan]',
  ]) {
    assert.equal(read(JSON.stringify({ words })), null);
  }
  for (const raw of [answer, "“" + answer + "”", JSON.stringify(answer), JSON.stringify({ words: answer })]) {
    assert.deepEqual(read(raw), {
      segments: [{ kind: "dialogue", speakerId: "aqua", targetId: "player", text: answer }],
    });
  }
  for (const raw of [
    'Mara lifts the crate. "Ready."',
    'Aqua whispers "wait" and closes the door.',
    'She whispers "wait" and closes the door.',
    "Kit shouts “come” from outside.",
    'I heard "come over" from here.',
    'I heard "come" from here. Kit: Yes.',
    'I heard "come" and "go" from here.',
    'I heard "come" from here. [private] Wait.',
    "Mara sets it down. ‘All done.’",
    "Mara: I can see you.",
    "Mara： Wait.",
    "Ready. Tess: Go!",
    JSON.stringify({ words: "Wait.\n[impression]: She knows." }),
    "Ready.\nTess: Go!",
    "Ready.\n[move 3]",
    "[whisper]: Wait.",
    "*steps back* Wait.",
    '{"words":"Yes","choice":"agree"}',
    '{"words":"Yes","who":"mara"}',
    '{"words":',
    "“”",
    "",
  ])
    assert.equal(read(raw), null, raw);
  const scope = { kind: "doorway" as const, actors: ["mara"] };
  const identify = (s: string) => (s === "Mara" ? "mara" : undefined);
  for (const raw of [
    'Mara: "Ready." She waves.',
    "A sign says “Ready.”",
    'Tess: "Ready."',
    "Mara: “One.” Then quietly, “Two.”",
    "Mara: “Ready! *She slips the key behind her back.*”",
    'Mara: "First."\nShe waves.',
    "“Ready,” Mara says.",
  ]) {
    assert.deepEqual(readScenePassage(raw, scope, identify).value, { segments: [{ kind: "narration", text: raw }] });
  }
  const current = { ...scope, publicLines: true as const };
  const invited = { ...current, kind: "room" as const, planners: ["mara"] };
  const free = {
    actorId: "mara",
    activity: "Free time",
    available: true as const,
    spoken: "free tomorrow from 1:00 PM to 2:00 PM",
    time: { date: "2026-11-13", startMinute: 780, endMinute: 840, venueId: "" },
  };
  const shared = (index: number, aware = true, options = [free]) =>
    readScenePassage(
      "Mara: “At one. [share " + index + "]”",
      invited,
      identify,
      false,
      undefined,
      aware,
      undefined,
      options,
    ).value;
  const ordinary = readScenePassage("Mara: “At one.”", invited, identify).value;
  assert.deepEqual(shared(0), ordinary);
  assert.deepEqual(shared(1, false), ordinary);
  assert.deepEqual(shared(1, true, []), ordinary);
  assert.deepEqual(shared(1, true, [{ ...free, actorId: "kit" }]), ordinary);
  assert.ok(shared(1)?.keep?.length);
  const duplicate = readScenePassage(
    "Mara: “Maybe. [share 1][share 1]”",
    invited,
    identify,
    false,
    undefined,
    true,
    undefined,
    [free],
  ).value;
  assert(!duplicate?.keep?.length);
  assert.equal(duplicate?.segments[0]?.text, "Maybe.");
  const interrupted = readScenePassage(
    "Mara: “Later. [share 1]” She smiles.",
    invited,
    identify,
    false,
    undefined,
    true,
    undefined,
    [free],
  ).value;
  assert.ok(interrupted && !interrupted.keep?.length && !JSON.stringify(interrupted).includes("[share"));
  assert(
    !readScenePassage("Mara: [share 1] “…”", invited, identify, false, undefined, true, undefined, [free]).value?.keep,
  );
  const ask = "Mara: [plan] “Tomorrow?”";
  const entrance = { ...invited, boundedNotes: true as const };
  const noon =
    "[plan] “Noon, by the shed, and bring that rag. If it's rained in under the cover, we'll know soon enough.”";
  const single = { ...entrance, actors: ["mara"] };
  assert.equal(readScenePassage(noon, single, identify).value, null);
  assert(readScenePassage("Mara: " + noon, single, identify).value?.segments[0].suggestsPlan);
  assert(!readScenePassage("“The sign reads noon.”", single, identify).value?.segments[0].speakerId);
  for (const shifted of ['Mara: "[plan] Tomorrow?"', "Mara: “[plan] Tomorrow?”"]) {
    assert.deepEqual(readScenePassage(shifted, entrance, identify), readScenePassage(ask, entrance, identify));
    for (const scope of [
      invited,
      { ...entrance, planners: [] },
      { ...entrance, privateReply: true },
      { ...entrance, privateGuidance: true },
    ])
      assert(!readScenePassage(shifted, scope, identify).value?.segments.some((s) => s.suggestsPlan));
    assert(!readScenePassage(shifted, entrance, () => undefined).value?.segments.some((s) => s.suggestsPlan));
    assert(
      !readScenePassage(shifted, entrance, identify, false, undefined, false).value?.segments.some(
        (s) => s.suggestsPlan,
      ),
    );
  }
  for (const line of [
    "Mara: “The sign says [plan] here.”",
    "Mara: “ [plan] Later.”",
    "Mara: “[plan]    ”",
    "Mara: “[plan] Kit: Later.”",
    "Mara: “[plan] Kit： Later.”",
    "Mara: “[plan] Tomorrow?” Kit: “No.”",
    "Mara: “[plan] One. [plan] Two.”",
  ])
    assert(!readScenePassage(line, entrance, identify).value?.segments.some((s) => s.suggestsPlan));
  for (const transposed of ["[plan] Mara: “Tomorrow?”", "Mara [plan]: “Tomorrow?”"]) {
    assert.deepEqual(readScenePassage(transposed, entrance, identify), readScenePassage(ask, entrance, identify));
    const legacy = readScenePassage(transposed, invited, identify).value;
    if (transposed.startsWith("[plan]")) assert.equal(legacy, null);
    else assert.deepEqual(legacy?.segments, [{ kind: "narration", text: transposed }]);
    for (const context of [
      { ...entrance, planners: [] },
      { ...entrance, privateReply: true },
      { ...entrance, privateGuidance: true },
    ])
      assert.equal(readScenePassage(transposed, context, identify).value, null);
    assert.equal(readScenePassage(transposed, entrance, () => undefined).value, null);
  }
  for (const bad of [
    "Mara [plan]: Just talking.",
    "Mara [plan]: “Tea?” Kit: “No.”",
    "Mara [plan]: [plan] “Tea?”",
    "Mara [plan]: “One.” [plan] “Two.”",
    "Mara [plan]: “Tea?” *She waits.*",
    "[plan] Mara: Tomorrow?",
    "[plan] Mara: “Tomorrow?” Kit: “No.”",
    "[plan] Mara: “Yes [plan]”",
    "[plan] Mara: “   ”",
    "[plan] Mara: “Tomorrow?\u2028Kit: No.”",
    "[plan] Mara: “Yes ［plan］”",
    "[plan] Mara: “*She nods.* Yes.”",
  ])
    assert.equal(readScenePassage(bad, entrance, identify).value, null);
  const exchange = {
    ...entrance,
    actors: ["mara", "kit"],
    contributions: { words: 1, attempt: false, exchange: true as const },
  };
  assert.deepEqual(
    readScenePassage("Mara: “[plan] Tomorrow?”", exchange, identify, true),
    readScenePassage(ask, exchange, identify, true),
  );
  assert.deepEqual(
    readScenePassage("Mara: “[plan] Meet at 12:30?”", exchange, identify, true),
    readScenePassage("Mara: [plan] “Meet at 12:30?”", exchange, identify, true),
  );
  const publicOpening = "Mara: “Yes.”";
  for (const bad of [
    "Private line — Mara: I no longer trust them.",
    "**Private line:** my view",
    "- Private line — Mara: withheld",
    "[2] Private line — Kit: withheld",
    "Mara: Private line — Mara: withheld",
    "PRIVATE LINE\nKeep this hidden.",
    "  Private line - Kit: concealed\nMara: “Afterwards.”\n[memories]: []",
  ]) {
    assert.equal(readScenePassage(publicOpening + "\n\n" + bad, exchange, identify, true).value, null);
  }
  for (const line of [
    "“The sign reads [plan] today.”",
    "“The sign reads: [plan] today.”",
    "“Well — [plan] today.”",
    "“Well.” “The sign reads: [plan] today.”",
    "“Wait.” Kit: “The sign reads: [plan] today.”",
    "“Wait.” The card says: “Code: [plan] today.”",
    "“Wait.” Kit: “Yes.” She nods. “It says: [plan] today.”",
    "“a[plan]b”",
    '" *MENU* [plan] "',
    '"Fine." *She nods.* [plan] "Unfinished',
  ]) {
    const literal = readScenePassage("Mara: " + line, exchange, identify, true);
    assert.deepEqual(literal.value?.segments, [{ kind: "narration", contributorId: "mara", text: line }]);
  }
  for (const gap of [": ", " — ", "—", ", "]) {
    const lead = '“Wait.” She pauses. "Well' + gap;
    const text = lead + '[plan] tomorrow?"';
    const reply = readScenePassage("Mara: " + text, exchange, identify, true).value;
    assert.deepEqual(reply?.segments, [{ kind: "narration", contributorId: "mara", text: lead + 'tomorrow?"' }]);
    for (const line of [text, "Mara: " + text.slice(0, -1), "Mara: The card says: [plan] today."])
      assert(readScenePassage(line, exchange, identify, true).value?.segments[0].text.includes("[plan]"));
  }
  const spoken = "Private line: the telephone is yours.";
  assert.equal(readScenePassage("Mara: “" + spoken + "”", exchange, identify)?.value?.segments[0].text, spoken);
  for (const [line, expected] of [
    ["Mara: “Fine.” She waits. [plan] “Tomorrow?”", "“Fine.” She waits. “Tomorrow?”"],
    ['Mara: "Yes." *She nods.* [plan] "Tomorrow?"', '"Yes." *She nods.* "Tomorrow?"'],
    ["Mara: “Yes.” *She nods.* “Wait.” *She shrugs.* [plan] “Tea?”", "“Yes.” *She nods.* “Wait.” *She shrugs.* “Tea?”"],
    ["Mara: “I see. [plan] Tomorrow?”", "“I see. Tomorrow?”"],
    ["The room stills. [plan] “Tomorrow?”", "The room stills. “Tomorrow?”"],
  ]) {
    const outcome = readScenePassage(line, exchange, identify, true).value;
    assert.deepEqual(readScenePassage(line, entrance, identify).value, outcome);
    assert.deepEqual(outcome?.segments, [
      { kind: "narration", ...(line.startsWith("Mara:") && { contributorId: "mara" }), text: expected },
    ]);
  }
  assert.deepEqual(readScenePassage(ask, exchange, identify), readScenePassage(ask, entrance, identify));
  const lead = "Mara: “Wait.”\n\n";
  for (const bad of ["[unknown] “Hi.”", "[private] “Hi.”", "[murmuring] “Hi.” [plan]", "[murmuring] “Hi.”\n[aside]"]) {
    assert.equal(readScenePassage(lead + bad, entrance, identify).value, null);
  }
  assert.equal(readScenePassage(lead + "[murmuring] “Hi.”", { ...entrance, privateReply: true }, identify).value, null);
  for (const word of ["wave", "no", "yes"]) {
    const result = readScenePassage("Mara:" + word + '\n\nMara steps down.\n\nMara: "Hello."', entrance, identify);
    assert.deepEqual(result.value?.segments[0], { kind: "narration", contributorId: "mara", text: word });
  }
  for (const line of ["Mara:“No.”", "Kit:wave", "Mara:12", "Mara:stand still", "Sign: “Week 1” [plan] “Week 2”"]) {
    assert.deepEqual(readScenePassage(line, entrance, identify).value?.segments, [{ kind: "narration", text: line }]);
  }
  const first = '"Right." She nods. "Enough work."';
  assert.deepEqual(readScenePassage("Mara: " + first + " [plan] “Tea?”", invited, identify).value, {
    segments: [{ kind: "narration", contributorId: "mara", text: first + " “Tea?”", suggestsPlan: true }],
  });
  for (const line of [
    '"The sign reads [plan] today."',
    "“One.” [plan] “Unfinished",
    '"Wait." [plan] Go.',
    "“Wait.” Kit: “Later.” [plan] “Tea?”",
  ]) {
    const result = readScenePassage("Mara: " + line, invited, identify).value;
    assert.deepEqual(result?.segments, [{ kind: "narration", contributorId: "mara", text: line }]);
  }
  assert.deepEqual(readScenePassage(ask, invited, identify).value, {
    segments: [{ kind: "dialogue", speakerId: "mara", text: "Tomorrow?", suggestsPlan: true }],
  });
  assert.deepEqual(readScenePassage(ask + " She waves.", invited, identify).value, {
    segments: [{ kind: "narration", contributorId: "mara", text: "“Tomorrow?” She waves.", suggestsPlan: true }],
  });
  assert.deepEqual(readScenePassage(ask, invited, () => undefined).value, {
    segments: [{ kind: "narration", text: "Mara: “Tomorrow?”" }],
  });
  assert.deepEqual(readScenePassage(ask, { ...invited, planners: [] }, identify).value, {
    segments: [{ kind: "dialogue", speakerId: "mara", text: "Tomorrow?" }],
  });
  assert.deepEqual(readScenePassage("Mara: “The sign says [plan] here.”", invited, identify).value, {
    segments: [{ kind: "narration", contributorId: "mara", text: "“The sign says [plan] here.”" }],
  });
  for (const raw of [
    'Mara: "Under the mat," she whispers.',
    'Mara: "Blue" is written on the label.',
    "The sign reads “Ready.”",
    'Mara: "Ready! *She hides a key.*"',
  ]) {
    assert.deepEqual(readScenePassage(raw, current, identify).value, { segments: [{ kind: "narration", text: raw }] });
  }
  const wrapped = Array(30).fill("Mara waits.").join("\n");
  assert.deepEqual(readScenePassage(wrapped, current, identify).value, {
    segments: [{ kind: "narration", text: wrapped }],
  });
  const two = 'Mara: "First."\r\nMara: "Second."';
  assert.deepEqual(
    readScenePassage(two, current, identify).value?.segments.map((row) => row.kind),
    ["dialogue", "dialogue"],
  );
  assert.deepEqual(readScenePassage(two, scope, identify).value, { segments: [{ kind: "narration", text: two }] });
  const quiet = { kind: "quiet", who: "mara", text: "Under the saucer." };
  assert.deepEqual(readScenePassage("Answer: " + JSON.stringify({ scene: [quiet] }), scope).value, {
    segments: [{ kind: "dialogue", speakerId: "mara", targetId: "player", delivery: "whisper", text: quiet.text }],
  });
  assert.equal(readScenePassage('Answer: {"scene":[{"kind":"quiet"', scope).value, null);
  assert.deepEqual(
    readScenePassage('Mara, Jr.: "Yes."', scope, (label) => (label === "Mara, Jr." ? "mara" : undefined)).value,
    {
      segments: [{ kind: "dialogue", speakerId: "mara", text: "Yes." }],
    },
  );
  const caption = 'Mara: "Ready."';
  assert.deepEqual(readScenePassage(caption, scope, identify).value, {
    segments: [{ kind: "dialogue", speakerId: "mara", text: "Ready." }],
  });
  assert.deepEqual(
    readScenePassage(caption, { kind: "room", actors: ["mara"], privateGuidance: true }, identify).value,
    { segments: [{ kind: "narration", text: caption, narratorOnly: true }] },
  );
  for (const row of [
    { kind: "visible", who: "aqua" },
    { kind: "speech", who: "" },
    { kind: "sound", who: null },
    { kind: "quiet", who: "aqua" },
    { kind: "speech", who: "mara", choice: "agree" },
    { kind: "visible", who: "", whisper: "player" },
  ])
    assert.equal(readScenePassage(JSON.stringify({ scene: [{ ...row, text: "Go." }] }), scope).value, null);
});

function assessmentRoom(name: string) {
  return packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      world.playerPersonaName = "Rin";
      const mara = world.villagers[0];
      world.villagers.push({
        ...structuredClone(mara),
        characterId: "kit",
        incarnation: "kit:first",
        cardSnapshot: { ...mara.cardSnapshot!, id: "kit", name },
      });
    },
  });
}

await runCase("scene-passage/assessment-boundaries", async () => {
  const h = await assessmentRoom("Kit");
  const answer = "That was your idea, Rin.";
  const aside = "Kit, very quietly: “It was a good one.”";
  const hidden = '[assessment]: [{"owner":"Mara","about":"Rin","perspective":"I trust them."}]';
  let calls = 0;
  try {
    h.model.chatComplete = async () => {
      calls++;
      return { content: "Mara: “" + answer + "”\n\n" + aside + "\n\n" + hidden, finishReason: "stop" };
    };
    const result = await send(h, "idea", "Whose idea was it?");
    const { e, view } = episode(h, "idea");
    assert.equal(calls, 1);
    assert.equal(e.commandReceipts.length, 0);
    assert.deepEqual(
      e.segments.map((s) => s.content),
      [answer, aside],
    );
    const line = e.segments[1];
    assert.equal(line.respondentId, "kit");
    assert.equal(line.kind, "narration");
    assert.equal(line.contributorId, undefined);
    assert.equal(line.performedBy, undefined);
    assert(
      result.lines.some((s: { speakerId: string; content: string }) => s.speakerId === "kit" && s.content === aside),
    );
    for (const who of ["player", "mara", "kit"])
      assert.deepEqual(
        view(who).map((s) => s.text),
        [answer, aside],
      );
    assert(!viewNow(h) && !viewNow(h, "kit"));
    h.model.chatComplete = async (messages) => {
      calls++;
      const history = messages.findLast((m) => m.role === "assistant")!.content;
      assert(history.includes(answer) && history.includes(aside));
      assert(!history.includes(hidden));
      return {
        content: "Mara, reading kit’s note: “All yours.”\n\nMara, kit: “Together.”\n\n" + hidden,
        finishReason: "stop",
      };
    };
    await send(h, "note", "And the note?");
    const saved = episode(h, "note");
    assert.equal(calls, 2);
    assert(saved.e.segments.every((s) => !s.respondentId));
    assert.deepEqual(
      saved.view("kit").map((s) => s.text),
      ["Mara, reading kit’s note: “All yours.”", "Mara, kit: “Together.”"],
    );
    assert(!viewNow(h) && !viewNow(h, "kit"));
  } finally {
    await h.stop();
  }
});

await runCase("scene-passage/player-name", async () => {
  for (const name of ["Rin", "Rin Bell", "Kit"]) {
    const h = await assessmentRoom(name);
    const changed = name === "Kit";
    const thought = "I trust them less after that.";
    let calls = 0;
    try {
      h.model.chatComplete = async (messages) => {
        calls++;
        assert(messages.some((m) => m.content.includes('Use "player" for player speech.')));
        return {
          content:
            'Mara: “You took credit?”\n\n[Light falls across the desk.]\n[memories]: [{"owner":"mara","about":"rin","perspective":"' +
            thought +
            '"},{"owner":"kit","perspective":"I admire the way she asked."}]',
          finishReason: "stop",
        };
      };
      const shown = await send(h, "credit", "I signed your work.");
      assert.equal(calls, 1);
      assert.equal(viewNow(h), changed ? thought : undefined);
      assert(!viewNow(h, "mara", "kit"));
      assert(!viewNow(h, "kit") && !viewNow(h, "kit", "mara"));
      const { e, view } = episode(h, "credit");
      assert.equal(e.commandReceipts.length, 0);
      assert(!JSON.stringify(shown.lines).includes(thought));
      for (const who of ["player", "mara", "kit"])
        assert.deepEqual(
          view(who).map((row) => row.text),
          ["You took credit?"],
        );
      h.model.chatComplete = async (messages) => {
        calls++;
        assert.equal(
          messages.some((m) => m.content.includes(thought)),
          changed,
        );
        assert(!messages.some((m) => m.content.includes("I admire the way she asked.")));
        return { content: "Mara looks down.", finishReason: "stop" };
      };
      await send(h, "answer", "What happens now?");
      assert.equal(calls, 2);
    } finally {
      await h.stop();
    }
  }
});

await runCase("scene-passage/placeholder", async () => {
  for (const name of ["Kit", "Name"]) {
    const h = await packagedSceneServer({
      rawCompletion: true,
      configure(world) {
        const mara = world.villagers[0];
        world.villagers.push({
          ...structuredClone(mara),
          characterId: "kit",
          incarnation: "kit:first",
          cardSnapshot: { ...mara.cardSnapshot!, id: "kit", name },
        });
      },
    });
    const words = "One more song?";
    const label = "Name: “" + words + "”";
    const mixed = 'Name: "Just one." The music stops.';
    const sign = "The form reads Name: “Rin”.";
    const field = "Name: “Rin” is written here.";
    const player = "Name: “Mara” is already written there.";
    try {
      h.model.chatComplete = async () => ({ content: [label, mixed, sign, field].join("\n\n"), finishReason: "stop" });
      const shown = await send(h, "label", player);
      const { e, view } = episode(h, "label");
      const before = structuredClone(e.segments);
      assert.equal(e.commandReceipts.length, 0);
      if (name === "Kit") {
        assert(e.segments.every((s) => s.kind === "narration" && !s.contributorId && !s.performedBy));
        assert(shown.lines.some((l: { content: string }) => l.content === label));
        for (const who of ["player", "mara", "kit"])
          assert.deepEqual(
            view(who).map((s) => s.text),
            [label, mixed, sign, field],
          );
      } else {
        assert.equal(e.segments[0].speakerId, "kit");
        assert.equal(e.segments[0].content, words);
      }
      let past = "";
      let input = "";
      h.model.chatComplete = async (messages) => {
        past = messages.findLast((m) => m.role === "assistant" && m.cacheBreakpoint)?.content ?? "";
        input = messages
          .filter((m) => m.role === "user")
          .map((m) => m.content)
          .join("\n");
        return { content: "Mara waits.", finishReason: "stop" };
      };
      await send(h, "song", "Which one?");
      assert(past.includes(sign), past);
      assert(
        input.includes(JSON.stringify(player)),
        input
          .split("\n")
          .filter((line) => line.includes("already"))
          .join("\n"),
      );
      if (name === "Kit") {
        assert.doesNotMatch(past, /^Name:/mu);
        for (const line of [label, mixed, field])
          assert(past.includes("Unattributed text: " + JSON.stringify(line)), past);
      } else assert(past.includes(label), past);
      assert.deepEqual(episode(h, "label").e.segments, before);
    } finally {
      await h.stop();
    }
  }
});

await runCase("scene-passage/trailer", async () => {
  const room = { kind: "room" as const, actors: ["mara"] };
  const words = "Mara nods. “You can ask. I haven’t decided.”";
  const ordinary = {
    ...room,
    actors: ["mara", "kit"],
    contributions: { words: 1, attempt: false, linked: true as const },
  };
  const resolve = (name: string) => name.toLowerCase();
  for (const prefix of ["[kit -> mara private]: ", "[Kit -> Mara change] ", "[Kit -> Mara whisper]: "])
    assert.equal(readScenePassage(prefix + words, ordinary, resolve, true).value, null);
  for (const trailer of [" [memories] : broken", " [memories]: broken"])
    assert.deepEqual(readScenePassage(words + trailer, ordinary, undefined, true).value, {
      segments: [{ kind: "narration", text: words }],
    });
  const note = '[memories]: [{"owner":"mara","perspective":"I feel betrayed."}]';
  const current = {
    ...room,
    actors: ["mara", "kit"],
    contributions: { words: 1, attempt: false },
    publicLines: true as const,
    boundedNotes: true as const,
  };
  const names = (name: string) => name.toLowerCase();
  const deed = '\n[memories]: [{"owner":"kit","about":"mara","perspective":"I trust them."}]';
  const invite = "Mara: “Join me?”";
  const yes = "Kit: She drops her spoon. “Yes! Absolutely yes.”";
  const group = { ...current, contributions: { ...current.contributions, exchange: true as const } };
  // A separate speaker must not become evidence of the preceding actor's deed.
  const planning = { ...group, planners: ["kit"] };
  for (const heading of ["Mara:\n“Ask me first.”", 'Mara:\r\n  "Ask me first."']) {
    assert.deepEqual(
      readScenePassage(heading + deed, group, names, true).value,
      readScenePassage("Mara: “Ask me first.”" + deed, group, names, true).value,
    );
    assert.equal(readScenePassage(heading, group, names, true).value?.segments[0].speakerId, "mara");
    for (const scope of [current, { ...group, privateReply: true }, { ...group, privateGuidance: true }]) {
      assert(!readScenePassage(heading, scope, names, true).value?.segments.some((s) => s.speakerId));
    }
    assert(!readScenePassage(heading, group, () => undefined, true).value?.segments.some((s) => s.speakerId));
    assert(!readScenePassage(heading, group, names, true, undefined, false).value?.segments.some((s) => s.speakerId));
  }
  for (const text of [
    "Mara:\n\n“Wait.”",
    "Mara:\n“Wait.” Kit waves.",
    "Kit:\n“[plan] Noon?”",
    "Mara:\n“Kit: yes.”",
    "Nell:\n“Wait.”",
    "Mara:\n“Unfinished",
    "Mara:\n“Wait.”\n“Two.”",
    "Mara copies the card:\nKit:\n“Wait.”",
    "[action mara]: Mara nods.\nKit:\n“Wait.”",
  ]) {
    const reply = readScenePassage(text, planning, names, true).value;
    assert(!reply?.segments.some((s) => s.speakerId || s.suggestsPlan), text);
  }
  assert.equal(readScenePassage('Mara:\n"I *did* ask."', group, names, true).value?.segments[0].text, "I *did* ask.");
  for (const quote of [
    '"*She sighs.*"',
    '"*Sighs*"',
    '"*Sighs*."',
    '"**Shrugs**…"',
    '"*Nods* — *smiles*."',
    '"12:*Mara*34"',
    '"*Kit:* Wait."',
  ]) {
    const reply = readScenePassage("Mara:\n" + quote + deed, group, names, true).value;
    assert(!reply?.segments.some((s) => s.speakerId) && !reply?.keep);
  }
  const namedExchange = { ...group, contributions: { ...group.contributions, exchange: "named" as const } };
  const short = (name: string, exact?: boolean) => (exact && name === "Mara" ? undefined : names(name));
  for (const [text, resolver, player] of [
    ['Mara:\n"Yes."', short, undefined],
    ['Mara:\n"Yes."', names, { name: "MARA", unique: false }],
    ['Mara:\n\u2028"Yes."', names, undefined],
    ['Mara:\r\n\u2029"Yes."', names, undefined],
  ] as const) {
    const reply = readScenePassage(text + deed, namedExchange, resolver, true, player).value;
    assert(!reply?.segments.some((s) => s.speakerId) && !reply?.keep, text);
  }
  const gesture = "[action mara]: Mara opens the box.";
  const next = "Kit: [plan] “Meet at noon?”\nMara: “Good.”" + deed;
  for (const action of [gesture, gesture.replace("the", "Kit's"), gesture.replace("the", "Kit’s")]) {
    const separate = readScenePassage(action + "\n\n" + next, planning, names, true);
    assert(separate.value?.keep);
    assert.equal(separate.value.segments[1].suggestsPlan, true);
    for (const gap of ["\n", "\r\n"])
      assert.deepEqual(readScenePassage(action + gap + next, planning, names, true), separate);
  }
  const unlisted = readScenePassage(gesture + "\n" + next, { ...group, planners: ["mara"] }, names, true);
  assert.deepEqual(unlisted.value?.segments[1], { kind: "dialogue", speakerId: "kit", text: "Meet at noon?" });
  assert(!JSON.stringify(unlisted.value).includes("[plan]"));
  for (const literal of [
    'Mara recites «A note.\nKit: "Meet at noon?"\nEnd.»',
    "Mara copies the card:\nKit: “Meet at noon?”",
    'Mara reads “A note.\nKit: "Meet at noon?"\nEnd.”',
    "Mara happens to have\nKit: “Meet at noon?”",
    "Mara opens the box.\nA line of text wraps here.",
  ]) {
    const line = readScenePassage("[action mara]: " + literal, planning, names, true).value;
    assert.deepEqual(line?.segments, [{ kind: "narration", text: literal, actors: ["mara"] }]);
  }
  const bold = deed.replace("[memories]", "**[memories]**");
  assert.deepEqual(
    readScenePassage(invite + bold, group, names, true),
    readScenePassage(invite + deed, group, names, true),
  );
  assert(!readScenePassage(invite + bold, group, names, false).value?.keep);
  assert(!readScenePassage(invite + bold, group, names, true, undefined, false).value?.keep);
  for (const suffix of [bold + " words", bold + "\n" + yes, bold + deed, bold.replace("**:", "*:")])
    assert.equal(readScenePassage(invite + suffix, group, names, true).value, null);
  const echo = "Mara (witnessed action): Mara folds a note.";
  assert.deepEqual(readScenePassage(echo + bold, group, names, true).value, {
    segments: [{ kind: "narration", text: "Mara folds a note." }],
  });
  for (const text of [
    echo.replace("Mara folds", "Kit folds"),
    echo.replaceAll("Mara", "Nell"),
    "[action kit]: " + echo,
    "[action kit]: " + echo + "\nThe room stills." + bold,
    "[action kit]: The room stills.\n  " + echo + bold,
    "Rin (player) (witnessed action): You fold a note.",
    echo + " [plan] “Tea?”",
  ])
    assert.equal(readScenePassage(text, group, names, true).value, null);
  const quoted = "Kit: “" + echo + "”";
  assert.equal(readScenePassage(quoted, group, names, true).value?.segments[0].text, echo);
  const reading = "She reads “" + echo + "”";
  assert.equal(readScenePassage(reading, group, names).value?.segments[0].text, reading);
  const whisper = "“" + echo + "”";
  assert.equal(readScenePassage(whisper, { ...current, privateReply: true }, names).value?.segments[0].text, whisper);
  for (const text of [
    'Mara: "Red" is on the label.',
    'Mara: "Wait—" was Kit’s reply.',
    'Mara: "Wait—" Kit: "No."',
    'Mara: "—" Kit waves.',
    'Mara: "*Sighs.*" Kit waits.',
    'Mara: "*Sighs*—" Kit waits.',
    'Mara: "This," she mutters.',
    'Mara: "This," *she mutters.*',
    'Mara: "Closed." *is written on the label.*',
    'Mara: "Yes." *was Kit’s reply.*',
    'Mara: "Yes." *Kit: "No."*',
    'Mara: "Yes." *An unfinished direction',
    'Mara: "Yes. *She runs.*" *Kit nods.*',
    'Mara: *Kit steps forward.* "Yes."',
    'Mara: "Fine." Kit: "I object."',
    'Mara: "Fine." [plan] "Later?"',
    'Mara: Kit answers. "Fine."',
    'A nod. "Fine."',
  ]) {
    const reply = readScenePassage(text + deed, group, names, true);
    assert(reply.value && !reply.value.keep, text);
  }
  const exchangeAtNoon = readScenePassage(
    "Mara: “But at 12:30 I—” Kit looks up. “I know.”\nKit: “Sorry.”\nMara: “Let me finish.”",
    group,
    names,
    true,
  ).value!;
  assert.deepEqual(
    exchangeAtNoon.segments.map((s) => [s.speakerId, s.text]),
    [
      ["mara", "But at 12:30 I—"],
      [undefined, "Kit looks up. “I know.”"],
      ["kit", "Sorry."],
      ["mara", "Let me finish."],
    ],
  );
  const emphasized = "Mara: “I *did* ask!” *Kit shrugs.* “I heard.”";
  const styledReply = readScenePassage(emphasized + deed, group, names, true).value!;
  assert(styledReply.keep?.length);
  assert.deepEqual(
    styledReply.segments.map((s) => [s.kind, s.text]),
    [
      ["dialogue", "I *did* ask!"],
      ["narration", "*Kit shrugs.* “I heard.”"],
    ],
  );
  const leading = 'Mara: "I agree." She smiles. "Of course."';
  const parts = readScenePassage(leading + deed, group, names, true).value!;
  assert(parts.keep?.length);
  assert.deepEqual(
    parts.segments.map((s) => [s.kind, s.text]),
    [
      ["dialogue", "I agree."],
      ["narration", 'She smiles. "Of course."'],
    ],
  );
  assert(!readScenePassage(leading + deed, { ...group, privateGuidance: true }, names, true).value?.keep);
  assert(!readScenePassage(leading + deed, group, names, true, undefined, false).value?.keep);
  const wrappedLead = "Mara: " + "a".repeat(2000) + ' "I agree." She smiles.';
  const wrappedReply = readScenePassage(wrappedLead + deed, group, names, true).value!;
  assert(wrappedReply.segments.every((s) => s.kind === "narration") && !wrappedReply.keep);
  const full = readScenePassage(Array(64).fill(leading).join("\n\n"), group, names, true).value!;
  assert.equal(full.segments.length, 64);
  assert(full.segments.every((s) => s.kind === "narration"));
  const explicit = deed.replace('"about":"mara"', '"about":"player"');
  const implicit = deed.replace('"about":"mara",', "");
  const heard = readScenePassage(invite + explicit, group, names, true);
  assert(heard.value?.keep?.length);
  assert.deepEqual(heard, readScenePassage(invite + implicit, group, names, true));
  const subjectRequired = { ...group, contributions: { ...group.contributions, exchange: "named" as const } };
  assert(!readScenePassage(invite + implicit, subjectRequired, names, true).value?.keep);
  assert.deepEqual(heard, readScenePassage(invite + explicit, subjectRequired, names, true));
  assert(readScenePassage(invite + deed, subjectRequired, names, true).value?.keep?.length);
  for (const count of [8, 9]) {
    const lines = Array.from({ length: count }, (_, i) => "Mara: “Line " + i + ".”");
    const turn = readScenePassage(lines.join("\n") + deed, subjectRequired, names, true).value!;
    assert.equal(turn.segments.length, count);
    // The existing eight-source bound applies only to a private assessment.
    assert.equal(!!turn.keep, count === 8);
  }
  const player = { name: "Rin", unique: true };
  const addressed = explicit.replace('"about":"player"', '"about":"Rin"');
  assert.deepEqual(heard, readScenePassage(invite + addressed, group, names, true, player));
  const stage = "\n\n[The shutters rattle.]";
  assert.deepEqual(heard, readScenePassage(invite + stage + addressed, group, names, true, player));
  for (const label of [
    "[move 1]",
    "[ move 1]",
    "[ａｃｔｉｏｎ player]",
    "[whisper kit]",
    "[private]",
    "[plan]",
    "[meet Kai]",
    "[Stage direction: light falls.]",
  ]) {
    assert(!readScenePassage(invite + "\n\n" + label + addressed, group, names, true, player).value?.keep);
  }
  assert(!readScenePassage(invite + stage + addressed, group, names, true, player, false).value?.keep);
  assert(!readScenePassage(invite + stage + deed, { ...group, actors: ["kit"] }, names, true, player).value?.keep);
  assert(!readScenePassage(invite + addressed, group, names, true, player, false).value?.keep);
  assert(!readScenePassage(invite + addressed, { ...group, privateReply: true }, names, true, player).value?.keep);
  assert(!readScenePassage(invite + addressed, { ...group, privateGuidance: true }, names, true, player).value?.keep);
  for (const contributions of [
    { ...group.contributions, words: 0, attempt: false },
    { ...group.contributions, words: 2, attempt: false },
    { ...group.contributions, words: 1, attempt: true },
  ]) {
    for (const note of [explicit, addressed]) {
      const reply = readScenePassage(invite + note, { ...group, contributions }, names, true, player);
      assert(reply.value && !reply.value.keep);
    }
  }
  assert(!readScenePassage(invite + explicit, { ...group, privateGuidance: true }, names, true).value?.keep);
  const long = Array.from({ length: 48 }, (_, i) => "Kit: “Line " + i + ".”");
  assert.equal(readScenePassage(long.join("\n\n"), group, names, true).value?.segments.length, 48);
  assert.equal(readScenePassage([...long, ...long].join("\n\n"), group, names, true).issue, "reply_limits");
  const hidden = '\n[motivations]: {"mara":"A private plan.","kit":"A private doubt."}\n';
  const doubled = readScenePassage(invite + hidden + deed, group, names, true);
  assert.deepEqual(
    doubled.value?.segments.map((s) => s.text),
    ["Join me?"],
  );
  assert.equal(doubled.issue, "invalid_private_record");
  assert(!doubled.value?.keep);
  for (const bad of [hidden + yes, hidden.replace("mara", "absent"), hidden + "More text."])
    assert.equal(readScenePassage(invite + bad + deed, group, names, true).value, null);
  const neutral = readScenePassage(invite + "\n[memories]: []", group, names, true);
  assert(neutral.value && !neutral.value.keep && !neutral.issue);
  assert.deepEqual(readScenePassage(invite, group, names, true), neutral);
  const misdirected = deed.replace('"about":"mara"', '"about":"player"');
  const mixedTurn = { ...group, contributions: { ...group.contributions, attempt: true } };
  const unfounded = readScenePassage(invite + misdirected, mixedTurn, names, true);
  assert(unfounded.value && !unfounded.value.keep);
  assert.deepEqual(unfounded.value.segments, neutral.value.segments);
  const wrongLabel = deed.replace("[memories]", "[assessment]");
  const isolated = readScenePassage(invite + wrongLabel, group, names, true);
  const named = '\n[assessment]: [{"owner":"Mara","about":"Rin","perspective":"I trust them."}]';

  assert.deepEqual(readScenePassage(invite + named, group, names, true, player), isolated);
  for (const extra of ["", deed])
    assert.equal(readScenePassage(invite + " " + named.trim() + extra, group, names, true, player).value, null);
  for (const bad of [named + " “Wait!”", named + "\n" + yes, named.replace(/Mara|mara/u, "Unknown")])
    assert.equal(readScenePassage(invite + bad, group, names, true, player).value, null);
  assert.equal(readScenePassage(invite + named, current, names, true, player).value, null);
  assert.equal(readScenePassage(invite + named, group, names, false, player).value, null);
  assert.equal(readScenePassage(invite + named, group, names, true).value, null);
  assert.equal(readScenePassage(invite + named, group, () => undefined, true, player).value, null);
  assert.equal(readScenePassage(invite + "\n[mara toward player]: warmer", group, names, true).value, null);
  const emptyFooter = readScenePassage(invite + "\n\n[assessment]: []", group, names, true);
  assert.deepEqual(emptyFooter, isolated);
  assert.deepEqual(readScenePassage(invite + "\n[assessment]: []" + deed, group, names, true), isolated);
  assert.equal(readScenePassage(invite + "\n[assessment]: []\n" + yes, group, names, true).value, null);
  assert.deepEqual(
    isolated.value?.segments.map((s) => s.text),
    ["Join me?"],
  );
  assert(!isolated.value?.keep);
  assert.equal(isolated.issue, "invalid_private_record");
  const typo = '\n[m memories]: [{"owner":"mara","about":"player","perspective":"I trust them."}]';
  assert.deepEqual(readScenePassage(invite + typo, group, names, true), isolated);
  assert.equal(readScenePassage(invite + typo + "\n" + yes, group, names, true).value, null);
  for (const tail of ["[Kit's shoulders relax.]", "[Mara doesn’t look back.]"])
    assert.deepEqual(readScenePassage(invite + "\n\n" + tail, group, names, true).value, isolated.value);
  for (const tail of ["[Kit’s voice: ‘Wait.’]", "[Mara says 'don't'.]", "[Kit’s voice: “Wait.”]"])
    assert.equal(readScenePassage(invite + "\n\n" + tail, group, names, true).value, null);
  const privateList = '\n\n["I hope nobody else knows."]';
  for (const ending of ["", "\n[memories]: []", named]) {
    const masked = invite + '\n\nKit: [ "Unspoken" ]' + ending;
    assert.equal(readScenePassage(masked, group, names, true, player).value, null);
    // Duplicate display names can leave the room without any usable caption.
    assert.equal(readScenePassage(masked, { ...group, publicLines: undefined }, () => undefined, true).value, null);
  }
  assert.deepEqual(readScenePassage(invite + privateList + "\n" + deed, group, names, true), isolated);
  for (const ambiguous of [
    privateList,
    privateList + "\n\n" + yes + deed,
    '\n\nKit: [ "Unspoken" ]' + privateList + deed,
    '\n\n["one","two"]' + deed,
    '\n\n["broken]' + deed,
    privateList + " more" + deed,
  ])
    assert.equal(readScenePassage(invite + ambiguous, group, names, true).value, null);
  assert.equal(readScenePassage(invite + privateList + deed, current, names, true).value, null);
  for (const row of [wrongLabel + "\n" + yes, wrongLabel + " “Wait!”", '\n[other]: [{"owner":"mara","text":"Hey."}]'])
    assert.equal(readScenePassage(invite + row, group, names, true).value, null);
  assert.equal(readScenePassage(invite + wrongLabel, current, names, true).value, null);
  const malformed = '\n[memories]: [{"owner":"mara","perspective" "I trust them."}]';
  const preserved = readScenePassage(invite + malformed, group, names, true);
  assert.deepEqual(
    preserved.value?.segments.map((s) => s.text),
    ["Join me?"],
  );
  assert.equal(preserved.issue, "invalid_private_record");
  assert(!preserved.value?.keep);
  for (const suffix of [" " + yes, "\n" + yes, " “One more thing.”", " “Wait.” [{“owner”:“kit”}]"])
    assert.equal(readScenePassage(invite + malformed + suffix, group, names, true).value, null);
  assert.equal(readScenePassage(invite + malformed, current, names, true).value, null);
  const styled = invite + "\n\n*" + note + "*";
  const aside = "\n\n[Scene: Kit hasn't looked away.]";
  const cast = (name: string) => (names(name) === "scene" ? undefined : names(name));
  for (const suffix of ["", aside, "\n\n" + yes]) {
    const result = readScenePassage(styled + suffix, current, cast, true);
    assert.deepEqual(
      result.value?.segments.map((s) => s.text),
      suffix.includes(yes) ? ["Join me?", yes.slice(5)] : ["Join me?"],
    );
    assert(!result.value?.keep);
  }
  for (const suffix of [
    "[Scene: “Yes!”]",
    "[Scene: «Yes!»]",
    "[Scene: 「Yes!」]",
    "[Kit: Yes!]",
    "[Scene: Kit: Yes!]",
    "An unlabeled continuation.",
  ])
    assert.equal(readScenePassage(styled + "\n\n" + suffix, current, cast, true).value, null);
  assert.equal(readScenePassage(styled + aside, current, () => "mara", true).value, null);
  const misplaced = invite + "\n" + note + "\n\n" + yes;
  const restored = readScenePassage(misplaced, current, names, true).value;
  assert.deepEqual(
    restored?.segments.map((s) => s.text),
    ["Join me?", yes.slice(5)],
  );
  assert(!restored?.keep);
  assert(readScenePassage(invite + deed, current, names, true).value?.keep);
  for (const prose of [
    invite + "\n" + invite,
    "Mara: Kit passes the cup.",
    "A quiet pause.",
    "[impression]: A doubt.",
  ]) {
    const unproved = readScenePassage(prose + deed, current, names, true);
    assert(unproved.value && !unproved.value.keep);
  }
  for (const tail of [
    "private continuation",
    "Other: “I know.”",
    "Kit: [private] My secret.",
    note + "\nUnknown text",
  ]) {
    assert.equal(readScenePassage(invite + "\n" + note + "\n" + tail, current, names, true).value, null);
  }
  assert.equal(readScenePassage(invite + "\n[memories]: {broken\n" + yes, current, names, true).value, null);
  assert.equal(readScenePassage(invite + "\n" + note + " " + yes, current, names, true).value, null);
  assert.equal(readScenePassage(misplaced, ordinary, names, true).value?.segments.length, 1);
  assert.deepEqual(
    readScenePassage(words + " " + note, ordinary, undefined, true),
    readScenePassage(words + "\n" + note, ordinary, undefined, true),
  );
  for (const raw of ["[private -> mara warmer]: " + words, words + " [kit -> mara warmer]: Mara waits."])
    assert.equal(readScenePassage(raw, ordinary, undefined, true).value, null);
  assert.equal(readScenePassage(words + "\n[move bad]", room).issue, "invalid_action_option");
  const signal = '{"owner":"mara","perspective":"I trust them."}';
  assert.equal(readScenePassage(words + "\n\n[Mara Vale: Yes.]", room, () => "mara").value, null);
  assert.equal(readScenePassage(words + "\n\n[Mara: Yes.]", room, () => undefined).value, null);
  for (const note of [
    "[She is privately relieved.]",
    "[She is privately relieved.]\n[memories]: " + signal,
    "[memories: " + signal + "]",
    "[ memories]: " + signal,
    "[\tmemories]: " + signal + "\nprivate text",
    "  [ memories ]: " + signal,
    "[memories " + signal,
    "[memories] " + signal,
    "[memories]: " + signal + "\nprivate text",
  ]) {
    const parsed = readScenePassage(words + "\n\n" + note, room, undefined, true);
    assert.equal(parsed.issue, "invalid_private_record");
    assert.deepEqual(parsed.value, { segments: [{ kind: "narration", text: words }] });
  }
  for (const raw of [
    "[A private aside.]",
    "Kit waits. [action mara -> kit cooler]: Mara returns the gift.",
    "[action mara]: [action mara -> kit cooler]: Mara returns the gift.",
    words + "\n\n[Mara says “Maybe.”]",
    words + "\n\n[Mara says ‘Maybe.’]",
    words + "\n\n[Mara says 'Maybe.']",
    words + "\n\n[Mara: Yes.]",
    words + "\n\n[Aside]\n\nMara leaves.",
    words + "\n\n[Speaker]: More words.",
    "[move 2]",
    "[memories]: {}",
    words + " [whisper player]: Upstairs.\n[move bad]",
    words + " [impression]: A bluff.\n[memories]: {broken",
    words + "\n[move 2]\nTess answers.",
    words + "\n[whisper]: Wait.",
    words + '\n{"choice":"agree"}',
  ]) {
    assert.equal(readScenePassage(raw, room).value, null);
  }
  const h = await packagedSceneServer({ rawCompletion: true });
  try {
    let calls = 0;
    h.model.chatComplete = async () => {
      calls++;
      return { content: words + "\n[move 99]\n[memories]: {broken", finishReason: "stop" };
    };
    const play = await send(h, "trailer", "Would you come along?");
    assert.equal(calls, 1);
    const { e, view } = episode(h, "trailer");
    assert.equal(e.commandReceipts.length, 0);
    assert(play.lines.some((l: { content: string }) => l.content === words));
    assert(view("mara").some((l) => l.text === words));
    assert.doesNotMatch(JSON.stringify([play.lines, e.segments, view("mara")]), /private continuation|move 99|broken/);
    const cold = await packagedSceneServer({ rawCompletion: true, records: structuredClone(h.records) });
    try {
      cold.model.chatComplete = async (messages) => {
        assert(messages.some((m) => m.role === "assistant" && m.content === words));
        assert.doesNotMatch(JSON.stringify(messages), /private continuation|move 99|broken/);
        return { content: "Mara considers it.\n\n[An inward pause: she is privately relieved.]", finishReason: "stop" };
      };
      await send(cold, "trailer-next", "Take your time.");
      const next = episode(cold, "trailer-next");
      assert.deepEqual(
        next.e.segments.map((line) => line.content),
        ["Mara considers it."],
      );
      assert.doesNotMatch(JSON.stringify(next.view("mara")), /privately relieved/);
      const continuation = "She fumbles her cup. “Yes, before I lose my nerve!”";
      cold.model.chatComplete = async () => ({
        content: "The kettle whistles.\n" + note + "\n\nMara: " + continuation,
        finishReason: "stop",
      });
      const restored = await send(cold, "mid-reply", "How about now?");
      assert(restored.lines.some((l: { content: string }) => l.content === continuation));
      const saved = episode(cold, "mid-reply");
      for (const who of ["player", "mara"]) assert(saved.view(who).some((l) => l.text === continuation));
      assert.doesNotMatch(JSON.stringify(saved.e.segments), /memories|cooler/);
      assert.equal(viewNow(cold), undefined);
      cold.model.chatComplete = async (messages) => {
        assert(messages.some((m) => m.role === "assistant" && m.content.includes(continuation)));
        assert(!messages.some((m) => m.content.includes(note)));
        return { content: "Mara smiles.", finishReason: "stop" };
      };
      await send(cold, "mid-reply-return", "Shall we?");
    } finally {
      await cold.stop();
    }
  } finally {
    await h.stop();
  }
});

await runCase("scene-passage/doorway", async () => {
  const h = await packagedSceneServer({
    rawCompletion: true,
    configure(w, now) {
      const neighbor = structuredClone(w.villagers[0]);
      neighbor.characterId = "aqua";
      neighbor.incarnation = "aqua:packaged";
      neighbor.cardSnapshot!.id = "aqua";
      neighbor.cardSnapshot!.name = "Aqua";
      w.villagers.push(neighbor);
      const day = [
        { startMinute: 0, endMinute: 1440, venueId: "mill", zoneId: "exterior", activity: "Free time", flexible: true },
      ];
      neighbor.agenda = agendaFixture({
        generatedAt: now,
        day,
        activeDay: { dateKey: now.slice(0, 10), weekday: "Thursday", scheduleInformed: false, blocks: day },
      });
      const distant = structuredClone(neighbor);
      distant.characterId = "tess";
      distant.incarnation = "tess:out-of-range";
      distant.cardSnapshot!.id = "tess";
      distant.cardSnapshot!.name = "Tess";
      const away = [{ ...day[0], venueId: w.venues[1].id }];
      distant.agenda = agendaFixture({
        generatedAt: now,
        day: away,
        activeDay: { dateKey: now.slice(0, 10), weekday: "Thursday", scheduleInformed: false, blocks: away },
      });
      w.villagers.push(distant);
      for (const [id, text] of [
        ["question", "I want someone to tell me whether the group is ready."],
        ["deed", "I want to polish the gate."],
      ]) {
        retainNativeFact(
          w,
          { id, kind: "initialization", targetId: "aqua", revision: 1, text, witnesses: ["aqua"] },
          now,
          { class: "desire", owner: continuityActor(w, "aqua")!, current: true },
        );
        const aim = w.continuity.versions.find((v) => v.text === text)!;
        if (id === "question") aim.wishPartner = "personal";
        else aim.wishDeed = true;
      }
      w.venues[0].zones!.find((z) => z.id === "common")!.description = "A cobalt crate sits beside a lavender key.";
    },
    configureScene(s) {
      s.sceneAttendance!.occupants.push({ characterId: "aqua", name: "Aqua", zoneId: "exterior", doing: "Listening" });
      s.doorwayContacts = [];
    },
  });
  try {
    const seen = "The cobalt crate rises. A lavender key slides underneath.";
    const heard = "On three, mind the corner!";
    const sound = "A clink as she slides the lavender key aside with her knuckles.";
    const quiet = "Under the saucer.";
    h.model.chatComplete = async (m) => {
      const prompt = m.map((r) => r.content).join("\n");
      assert(!prompt.includes("tell me whether the group"));
      assert(!prompt.includes("Start every public line"));
      assert(!prompt.includes("listeningBeyond"));
      return { content: [seen, "Mara: “" + heard + "”", quiet, sound].join("\n\n"), finishReason: "stop" };
    };
    const shown = await send(h, "door-lift", "Help me lift it.");
    const lift = episode(h, "door-lift");
    assert.deepEqual(lift.view("tess"), []);
    assert.deepEqual(lift.view("aqua"), []);
    assert(!lift.e.grounding.some((row) => row.perceptions.some((p) => p.actorId === "aqua")));
    for (const word of [seen, heard, quiet, sound]) {
      assert(lift.view("mara").some((row) => row.text.includes(word)));
      assert(shown.lines.some((line: { content: string }) => line.content.includes(word)));
    }
    const answer = "Wait for one tap.";
    h.model.chatComplete = async (m) => {
      const text = m.map((r) => r.content).join("\n");
      assert(!text.includes(heard));
      assert(!/cobalt|lavender/i.test(text));
      assert(text.includes("Only the addressed character replies"));
      assert(!text.includes("polish the gate"));
      const fulfilled = /"owner":"aqua","ref":"(h:\d+)"/.exec(text)?.[1];
      assert(fulfilled && text.includes("tell me whether the group"));
      return { content: JSON.stringify({ words: answer, fulfilled }), finishReason: "stop" };
    };
    const contacted = await send(h, "first-call", "We are ready. Can anyone hear me?", "say", "", "exterior");
    assert.equal(contacted.zoneId, "common");
    const { e, view } = episode(h, "first-call");
    const saved = fixtureVillageState(h.records.get("villages-village").data, h.records);
    const result = saved.continuity.versions.findLast((v) => v.text.includes("tell me whether the group"));
    assert.equal(result?.closed?.reason, "fulfilled");
    assert(
      result.sources.some((s) => s.kind === "speech" && s.actorId === "player" && s.excerpt.includes("We are ready.")),
    );
    assert(!saved.continuity.versions.findLast((v) => v.text.includes("polish the gate"))?.closed);
    assert(!JSON.stringify(contacted.lines).includes("tell me whether the group"));
    assert(!JSON.stringify(contacted.lines).includes("fulfilled"));
    assert(
      !saved.continuity.versions.some(
        (v) => v.rootId === result.rootId && v.sources.some((s) => s.kind === "observation"),
      ),
    );
    assert.deepEqual(
      view("aqua").map((x) => x.text),
      [answer],
    );
    assert.deepEqual(view("mara"), []);
    assert.deepEqual(e.commandReceipts, []);
    assert(
      e.grounding.some((row) =>
        row.perceptions.some((p) => p.actorId === "aqua" && p.text.includes("Can anyone hear me?")),
      ),
    );
    const local = "“Easy,” Mara says, nudging the crate. “I have it.”";
    const clear = "Give it a moment.";
    const movement = "Mara hoists the crate.";
    const again = "There it goes!";
    h.model.chatComplete = async (m) => {
      assert(!m.at(-1)?.content.includes("Aqua"));
      return {
        content: local + "\n\nMara: “" + clear + "”\n" + movement + "\nMara: “" + again + "”",
        finishReason: "stop",
      };
    };
    await send(h, "door-prose", "Is it safe?");
    const prose = episode(h, "door-prose");
    assert.deepEqual(prose.view("aqua"), []);
    assert(prose.view("mara").some((row) => row.text.includes(movement)));
    const cold = await packagedSceneServer({ rawCompletion: true, records: structuredClone(h.records) });
    try {
      cold.model.chatComplete = async (m) => {
        const text = m.map((row) => row.content).join("\n");
        assert(text.includes(answer));
        assert(!text.includes(heard));
        assert(!text.includes(clear));
        assert(!text.includes(again));
        assert(!text.includes(movement));
        assert(!text.includes(local));
        assert(!text.includes(sound));
        assert(!text.includes(quiet));
        assert(!/cobalt|lavender/i.test(text));
        const voice = JSON.parse(text.split("\n").find((row) => row.startsWith('{"venue":'))!);
        assert.equal(voice.callOnly, "aqua");
        assert.notEqual(voice.zone, "Common");
        assert(!voice.listening);
        assert(text.includes("Only the addressed character replies"));
        assert(!text.includes("The wall blocks"));
        assert(m.at(-1)!.content.includes("Only these words arrived this turn."));
        assert(!text.includes("Write a social scene"));
        assert(!m.some((row) => row.role === "assistant"));
        assert.match(m.at(-1)!.content, /calls to Aqua \(hearing only, no view\): "What did you hear\?"/);
        assert(text.includes('Return {"words":"…"}'));
        return {
          content: JSON.stringify({ words: 'Just you calling. What did "hear" mean?' }),
          finishReason: "stop",
        };
      };
      const active = (await cold.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
      for (const [target, kind] of [
        ["mara", "say"],
        ["aqua", "do"],
      ] as const) {
        const refused = await cold.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            mode: "chat",
            sessionId: active.id,
            expectedSceneRevision: active.sceneRevision,
            submissionId: "bad-" + kind,
            sceneAction: { kind: "address", actorId: target },
            targetId: target,
            ...sceneChatDraft(kind === "say" ? '"Come here."' : "I move a box.", kind),
          },
        });
        assert([400, 409].includes(refused.statusCode), refused.body);
      }
      await send(cold, "door-answer", "What did you hear?", "say", "aqua");
      assert(
        episode(cold, "door-answer")
          .view("player")
          .some((row) => row.speakerId === "aqua" && row.text === 'Just you calling. What did "hear" mean?'),
      );
      cold.model.chatComplete = async () => {
        throw new Error("Duplicate addressed Send purchased another reply");
      };
      await send(cold, "door-answer", "What did you hear?", "say", "aqua");
      const repository = createVillageRepository(() => cold.documents as never);
      const cue = e.segments.find((line) => line.content === answer)!;
      await repository.mutateAuthority(
        (state) =>
          repairSceneLine(state, e.id + ":" + cue.id, "Wait for two taps.", "repair-call", new Date().toISOString()),
        { memories: true },
      );
      cold.model.chatComplete = async (messages) => {
        const text = messages.map((m) => m.content).join("\n");
        assert(text.includes("Wait for two taps."));
        assert(!text.includes(answer));
        assert(!text.includes(heard));
        assert(!text.includes(sound));
        assert(!text.includes(seen));
        return { content: '{"words":"I said to wait for two taps."}', finishReason: "stop" };
      };
      await send(cold, "after-call-repair", "What did you say?", "say", "aqua");
    } finally {
      await cold.stop();
    }
  } finally {
    await h.stop();
  }
});
