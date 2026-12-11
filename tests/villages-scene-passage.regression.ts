// Test cases: scene-passage/shared-date, scene-passage/cup, scene-passage/doorway, scene-passage/private-history, scene-passage/private-guidance, scene-passage/late-arrival, scene-passage/shared-trip
import assert from "node:assert/strict";
import { mock } from "node:test";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { villageWorldScope } from "../packages/villages/src/server/domain/rules/village-identity.js";
import { repairSceneLine } from "../packages/villages/src/server/domain/rules/scene-line-repair.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { fixtureVillageState } from "./helpers/village-storage.fixture.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";

mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-10T20:00:00Z") });
type Host = Awaited<ReturnType<typeof packagedSceneServer>>;
async function send(h: Host, id: string, message: string, kind: "say" | "do" = "say", targetId = "") {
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

await runCase("scene-passage/shared-date", async () => {
  const h = await packagedSceneServer({ rawCompletion: true });
  const passage =
    'Mara: "Yes." She steadies her cup. "Yes, I would like that very much." Then, quieter: "What was your other idea?"';
  const secret = "A private suspicion about the almanac.";
  try {
    h.model.chatComplete = async () => ({ content: passage + "\n\n[impression]: " + secret, finishReason: "stop" });
    const play = await send(h, "passage-date", "Would you like a date?");
    assert(play.lines.some((row: { content: string }) => row.content === passage));
    const { e, view } = episode(h, "passage-date");
    assert.equal(e.commandReceipts.length, 0);
    for (const who of ["mara", "player"]) {
      assert(view(who).some((row) => row.text === passage && row.channel === "sight"));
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
      assert(history.json().lines.some((line: { content: string }) => line.content === passage));
    } finally {
      await repaired.stop();
    }
  } finally {
    await h.stop();
  }
});

await runCase("scene-passage/private-history", async () => {
  const host = await packagedSceneServer({ rawCompletion: true });
  try {
    const active = (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
    const secret = "The moonstone is cracked.";
    host.model.chatComplete = async () => ({
      content: JSON.stringify({ scene: [{ kind: "speech", text: "I will keep the moonstone safe." }] }),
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
  } finally {
    await host.stop();
  }
});

await runCase("scene-passage/private-guidance", async () => {
  const h = await packagedSceneServer({ rawCompletion: true });
  const thought = "The last letter was a forgery.";
  const reply = "Mara looks up from the letter and waves.";
  try {
    const active = (await h.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
    h.model.chatComplete = async (messages) => {
      assert(messages.at(-1)!.content.includes(thought));
      return { content: reply, finishReason: "stop" };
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
    assert(
      !episode(h, "guided")
        .view("mara")
        .some((row) => row.text === reply),
    );
    const cold = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
    try {
      cold.model.chatComplete = async (messages) => {
        const text = messages.map((m) => m.content).join("\n");
        assert(!text.includes(thought));
        assert(!text.includes(reply));
        assert(text.includes("Hello, Mara."));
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

await runCase("scene-passage/cup", async () => {
  const h = await packagedSceneServer({ rawCompletion: true });
  try {
    const failed = "The cup catches on the warped board and stays where it was. Mara catches the saucer.";
    h.model.chatComplete = async () => ({ content: "[action]: " + failed, finishReason: "stop" });
    await send(h, "failed-cup", "I try to slide the cup to Mara.", "do");
    const { e, view } = episode(h, "failed-cup");
    assert(!e.commandReceipts.length);
    assert(view("mara").some((row) => row.text === failed));
    assert(e.segments.every((row) => !row.performedBy));
  } finally {
    await h.stop();
  }
});

await runCase("scene-passage/shared-trip", async () => {
  const h = await packagedSceneServer({ rawCompletion: true });
  const words = "Yes, I could use some air.";
  try {
    const s = (await h.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
    const destination = s.moveWithDestinations.find((r: { actorId: string }) => r.actorId === "mara").zoneIds[0];
    h.model.chatComplete = async () => ({
      content: JSON.stringify({ scene: [{ kind: "speech", who: "mara", text: words, choice: "agree" }] }),
      finishReason: "stop",
    });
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
        message: "Shall we walk over together?",
      },
    });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal(changed.json().session.zoneId, destination);
    const cold = await packagedSceneServer({ records: structuredClone(h.records), rawCompletion: true });
    try {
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
    const before = "Mara sets the thimble beneath the amber cup.";
    host.model.chatComplete = async () => ({ content: before, finishReason: "stop" });
    const first = await send(host, "before-arrival", "I saved it for you.");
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
        assert(!text.includes("I saved it for you"));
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
      w.venues[0].zones!.find((z) => z.id === "common")!.description = "A cobalt crate sits beside a lavender key.";
    },
    configureScene(s) {
      s.sceneAttendance!.occupants.push({ characterId: "aqua", name: "Aqua", zoneId: "exterior", doing: "Listening" });
      s.doorwayContacts = [{ characterId: "aqua", playerZoneId: "common", characterZoneId: "exterior" }];
    },
  });
  try {
    const seen = "The cobalt crate rises. A lavender key slides underneath.";
    const heard = "On three, mind the corner!";
    const sound = "Three quick ratchet clicks.";
    const quiet = "Under the saucer.";
    h.model.chatComplete = async (m) => {
      assert(m.some((row) => row.content.includes("Only spoken words carry")));
      return {
        content: JSON.stringify({
          scene: [
            { kind: "visible", text: seen },
            { kind: "speech", who: "mara", text: heard },
            { kind: "quiet", who: "mara", text: quiet },
            { kind: "sound", who: "mara", text: sound },
          ],
        }),
        finishReason: "stop",
      };
    };
    await send(h, "door-lift", "Help me lift it.");
    const { e, view } = episode(h, "door-lift");
    assert.equal(view("tess").length, 0);
    assert(view("mara").some((row) => row.text === seen));
    assert(view("aqua").some((row) => row.text === heard && row.speakerId === "mara"));
    assert(!view("aqua").some((row) => row.text === seen || row.text === quiet));
    assert(view("aqua").some((row) => row.text === sound && row.channel === "sound-only"));
    const cold = await packagedSceneServer({ rawCompletion: true, records: structuredClone(h.records) });
    try {
      cold.model.chatComplete = async (m) => {
        const text = m.map((row) => row.content).join("\n");
        assert(text.includes(heard));
        assert(text.includes(sound));
        assert(!text.includes(quiet));
        assert(!/cobalt|lavender/i.test(text));
        assert(text.includes("Only the addressed character replies"));
        return {
          content: JSON.stringify({ words: "I heard Mara call out about the corner. What were you carrying?" }),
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
          .some((row) => row.speakerId === "aqua"),
      );
      cold.model.chatComplete = async () => {
        throw new Error("Duplicate addressed Send purchased another reply");
      };
      await send(cold, "door-answer", "What did you hear?", "say", "aqua");
      const repository = createVillageRepository(() => cold.documents as never);
      const cue = e.segments.find((line) => line.content === sound)!;
      await repository.mutateAuthority(
        (state) =>
          repairSceneLine(state, e.id + ":" + cue.id, "Two taps sounded.", "repair-sound", new Date().toISOString()),
        { memories: true },
      );
      cold.model.chatComplete = async (messages) => {
        const text = messages.map((m) => m.content).join("\n");
        assert(text.includes("Two taps sounded."));
        assert(!text.includes(sound));
        assert(!text.includes(seen));
        return { content: '{"words":"I heard two taps."}', finishReason: "stop" };
      };
      await send(cold, "after-sound-repair", "How many taps?", "say", "aqua");
    } finally {
      await cold.stop();
    }
  } finally {
    await h.stop();
  }
});
