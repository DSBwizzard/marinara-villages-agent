import { fixtureBeats } from "./helpers/scene-beats.fixture.mjs";
import assert from "node:assert/strict";
import { mock } from "node:test";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.ts";
import { fixtureVillageState } from "./helpers/village-storage.fixture.ts";
import { sceneDraftMessage } from "../packages/villages/src/shared/helpers/scene-composer.ts";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.ts";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.ts";
import { sceneAppointmentChoices } from "../packages/villages/src/server/domain/rules/agenda-overview.ts";
import { runCase } from "../scripts/test-cases.mjs";

const says = (who, words, extra = {}) => ({ who, words, ...extra });
const seen = (visible, who) => ({ who, visible });
const decision = (who, choice, { line, ...terms }) => says(who, line, { choice, terms });
const scene = (...items) => {
  const beats = [];
  for (const item of structuredClone(items)) {
    if (Object.keys(item).length === 1 && item.keep) {
      const part = beats.at(-1);
      (part.keep ??= []).push(item.keep);
    } else beats.push(item);
  }
  return JSON.stringify({ beats: fixtureBeats(beats) });
};
const spoken = says("mara", "The kettle is blue.");
const action = seen("You set the kettle on the bench.", "player");
const observedKettle = { segment: 1, perceive: { kind: "seen" } };
const secret = "I hid the silver token.";
const reported = "Mara believes the player hid the silver token.";
const note = (keep) => ({ keep });
const fact = { class: "experience", for: ["mara"] };
const perspective = { owner: "mara", for: ["mara"], class: "perspective", current: true, about: ["player"] };

async function exchange(lines, check, follow, options = {}, plan, askAvailability = false) {
  const h = await packagedSceneServer({ ...options, rawCompletion: true });
  try {
    const api = (method, path, payload) => h.app.inject({ method, url: "/api/villages" + path, payload });
    assert.equal((await api("GET", "/rooms/active")).statusCode, 200);
    const world = () => fixtureVillageState(h.records.get("villages-village").data, h.records);
    const before = new Set(world().continuity.versions.map((v) => v.id));
    const today = askAvailability ? (await api("GET", "/rooms/browser/planning?actorId=mara")).json().today : undefined;
    const date =
      askAvailability === "tomorrow" ? new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10) : today;
    let calls = 0,
      prompt = "";
    h.model.chatComplete = async (messages) => {
      calls++;
      prompt = messages.map((m) => m.content).join("\n");
      return {
        content:
          calls === 1
            ? typeof lines === "string"
              ? lines
              : scene(...(typeof lines === "function" ? lines(prompt) : lines))
            : "Good afternoon.",
        finishReason: "stop",
      };
    };
    const turn = (id, text) =>
      api("POST", "/rooms/turn", {
        ...(id === "first" && askAvailability
          ? {
              message: "When are you free?",
              targetId: "mara",
              sceneAction: { kind: "availability", actorId: "mara", date },
            }
          : id === "first" && plan
            ? { message: plan.activity, targetId: plan.actorId, plan }
            : id === "first"
              ? {
                  message: "I try to set the blue kettle on the bench.",
                  targetId: "",
                  sceneAction: { kind: "room", operation: "change" },
                }
              : sceneDraftMessage([{ kind: "say", text }])),
        mode: "chat",
        ...(options.across &&
          id === "first" && {
            mode: "contact",
            targetId: "mara",
            message: "I call through the door.",
            contact: { kind: "call", boundaryZoneId: "common" },
            sceneAction: undefined,
          }),
        sessionId: "browser",
        submissionId: id,
        expectedSceneRevision: h.scene().sceneRevision,
      });
    if (askAvailability === "rollover") mock.timers.tick(60_000);
    const first = await turn("first", '"Hello." ' + secret + ' "The blue kettle is mine."');
    if (askAvailability === "rollover") {
      assert.equal(first.statusCode, 409, first.body);
      assert.equal(calls, 0);
      return;
    }
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(calls, 1);
    assert.ok(!prompt.includes(secret));
    if (plan) assert.ok(prompt.includes(plan.activity));
    const current = world();
    const episode = current.episodes.records.find((e) => e.submissionId === "first");
    assert.ok(episode);
    const versions = current.continuity.versions.filter((v) => !before.has(v.id));
    await check({
      versions,
      episode,
      session: first.json().session,
      storedScene: h.scene(),
      api,
      readWorld: world,
      continuity: current.continuity,
      world: current,
    });
    if (follow) {
      const reply = await turn("next", '"What now?"');
      assert.equal(reply.statusCode, 200, reply.body);
      assert.equal(calls, 2);
      assert.ok(!prompt.includes(secret), "private submission escaped into the next request");
      follow(prompt);
    }
  } finally {
    await h.stop();
  }
}

await runCase("optional-updates/real-witness-and-shared-meaning", async () => {
  for (const [passage, adjacent] of [
    ['"Wait." That was his exact warning.', false],
    ['"Wait." That was his exact warning.', true],
    ["‘I’ll walk.’ That was his exact warning. ‘Wait outside.’", false],
    ["‘I’ll walk.’ That was his exact warning. ‘Wait outside.’", true],
  ]) {
    await exchange(
      [says("mara", passage)],
      async ({ episode, session, versions, api, world }) => {
        assert.equal(episode.segments.length, 1);
        const [line] = episode.segments;
        assert.equal(line.kind, "dialogue");
        assert.equal(line.content, passage);
        assert.ok(line.heardBy.includes("player"));
        assert.ok(line.heardBy.includes("mara"));
        assert.ok(session.lines.some((row) => row.content === passage));
        assert.deepEqual(versions, []);
        const history = await api("GET", "/rooms/" + session.id + "/history?scope=" + session.playback.scope);
        assert.equal(history.statusCode, 200, history.body);
        assert.ok(JSON.stringify(history.json()).includes("exact warning"));
        const view = actorEpisodeView(episode, world.continuity, continuityActor(world, "player"), world.episodes);
        assert.ok(view?.segments.some((row) => row.channel === "words" && row.text === passage));
      },
      undefined,
      adjacent
        ? {
            across: true,
            configureScene(scene) {
              scene.zoneId = "exterior";
              scene.area = "outside";
              scene.activeIds = [];
            },
          }
        : {},
    );
  }
  await exchange(
    [
      ...[says("mara", "Evening."), seen("A sleeve catches on the latch."), says("mara", "Sit down.")],
      says("mara", 'I call it "my place".'),
    ],
    ({ episode, session }) => {
      const expected = [
        ["dialogue", "Evening."],
        ["narration", "A sleeve catches on the latch."],
        ["dialogue", "Sit down."],
        ["dialogue", 'I call it "my place".'],
      ];
      assert.deepEqual(
        episode.segments.map((line) => [line.kind, line.content]),
        expected,
      );
      assert.deepEqual(
        session.lines.map((line) => [line.kind, line.content]),
        expected,
      );
      assert.equal(episode.segments[1].performedBy, undefined);
    },
  );
  await exchange(
    [
      ...[says("mara", "Evening."), seen("A sleeve catches on the latch."), says("mara", "Sit down.")],
      note({ ...fact, source: [{ segment: 8 }] }),
      note({ ...fact, source: [{ segment: 9 }] }),
      note({ ...fact, source: [{ quote: "Words that were never spoken.", speakerId: "mara" }] }),
      note({ ...fact, source: ["beat-1-part-1"] }),
      spoken,
      note({ ...fact, source: [{ segment: 4 }] }),
    ],
    ({ episode, versions, session }) => {
      assert.equal(episode.segments.length, 4);
      assert.equal(episode.rejectedEffects.length, 4);
      assert.ok(
        session.replyWarningDiagnostic.checks.some(
          (check) => check.code === "invalid_union" && check.path?.includes("source"),
        ),
        JSON.stringify(session.replyWarningDiagnostic.checks),
      );
      assert.deepEqual(
        versions.map((change) => change.text),
        ["The kettle is blue."],
      );
    },
  );
  await exchange(
    [
      action,
      note(fact),
      spoken,
      ...["desire", "motivation", "commitment", "open-matter"].map((kind) =>
        note({
          class: kind,
          ...(kind === "open-matter" ? {} : { owner: "mara" }),
          for: ["mara", "player"],
          text: reported,
        }),
      ),
    ],
    ({ versions, episode }) => {
      assert.deepEqual(episode.rejectedEffects ?? [], []);
      assert.equal(versions.length, 9);
      assert.equal(versions[0].text, "You set the kettle on the bench.");
      assert.ok(versions.slice(1).every((v) => v.text === "The kettle is blue."));
    },
    (prompt) => {
      assert.ok(!prompt.includes(reported));
      assert.ok(prompt.includes("You set the kettle on the bench."));
    },
  );
});

await runCase("optional-updates/private-guidance-and-subject", async () => {
  for (const fields of [
    { current: undefined, for: undefined },
    { current: true, for: undefined },
    { current: undefined, for: ["player", "mara"] },
  ]) {
    await exchange(
      [
        action,
        spoken,
        note({
          ...perspective,
          ...fields,
          text: reported,
          relationship: true,
          source: [observedKettle],
        }),
      ],
      ({ versions, episode, continuity }) => {
        assert.deepEqual(episode.rejectedEffects ?? [], []);
        assert.equal(versions.length, 1);
        const [change] = versions;
        assert.equal(change.relationship, true);
        assert.equal(change.text, reported);
        const record = continuity.records.find((row) => row.id === change.rootId);
        assert.deepEqual(
          Object.values(record.heads).map((head) => head.holder.id),
          ["mara"],
        );
      },
      (prompt) => {
        assert.ok(prompt.includes("You set the kettle on the bench."));
        assert.ok(prompt.includes(reported));
      },
    );
  }
  await exchange(
    [
      action,
      spoken,
      ...[["player"], ["mara", "player", "stranger"], ["mara", "mara"]].map((recipients) =>
        note({ ...perspective, for: recipients, relationship: true, source: [observedKettle] }),
      ),
      note({ ...perspective, for: ["mara", "player"], relationship: true, source: ["self"] }),
      note({ ...perspective, current: undefined, for: ["mara", "player"], relationship: true }),
      note({ ...perspective, current: false, relationship: true, source: [observedKettle] }),
    ],
    ({ versions, episode }) => {
      assert.equal(episode.rejectedEffects.length, 6);
      assert.equal(versions.length, 0);
    },
  );
  await exchange(
    [
      action,
      spoken,
      note({ ...perspective, text: reported, source: ["self"] }),
      note({ ...perspective, text: reported, for: ["mara", "player"] }),
      note({ ...perspective, text: reported, relationship: true }),
      note({ ...perspective, text: reported, relationship: { invalid: true } }),
      note({ ...perspective, text: reported, source: [observedKettle, "self"] }),
    ],
    ({ versions, episode, session }) => {
      assert.equal(episode.rejectedEffects.length, 3);
      assert.ok(session.replyWarningDiagnostic.checks.length);
      assert.deepEqual(
        versions.map((v) => v.text),
        ["The kettle is blue.", "The kettle is blue.", "You set the kettle on the bench."],
      );
      assert.ok(versions.every((v) => !v.relationship));
    },
    (prompt) => assert.ok(!prompt.includes(reported)),
  );
});

await runCase("optional-updates/room-fact", async () => {
  await exchange(
    [seen("The kettle whistles."), note({ for: "room", text: "The window is boarded shut." })],
    ({ versions }) =>
      assert.deepEqual(
        versions.map((v) => v.text),
        [],
      ),
    (prompt) => {
      assert.ok(!prompt.includes("The window is boarded shut."));
      assert.ok(prompt.includes("The kettle whistles."));
    },
  );
});

await runCase("optional-updates/unknown-kind-retry", async () => {
  for (const [update, issue] of [
    [{ keep: { class: "unknown-kind", for: ["mara"], source: [{ segment: 1 }] } }, "unknown_update_kind"],
    [{ keep: { kind: "new-kind" } }, "unknown_update_kind"],
    [{ keep: { type: "new-kind" } }, "unknown_update_kind"],
    [{ choice: "unlisted", terms: { time: 720 } }, "structured_reply"],
    [{ booking: { time: 720 } }, "structured_reply"],
    [{ words: "Two channels", visible: "She waves.", choice: "handover" }, "structured_reply"],
    [{ cue: { expression: "smile" }, extraDecision: true }, "structured_reply"],
  ]) {
    const host = await packagedSceneServer({ rawCompletion: true });
    try {
      const api = (method, path, payload) => host.app.inject({ method, url: "/api/villages" + path, payload });
      await api("GET", "/rooms/active");
      let calls = 0;
      host.model.chatComplete = async () => ({
        content:
          ++calls === 1
            ? scene(says("mara", "We'll meet at dawn.", update))
            : scene(says("mara", "I can help you now.")),
        finishReason: "stop",
      });
      const draft = {
        message: "I set down the kettle.",
        targetId: "",
        sceneAction: { kind: "room", operation: "change" },
      };
      const payload = {
        ...draft,
        mode: "chat",
        sessionId: "browser",
        submissionId: "unknown",
        expectedSceneRevision: host.scene().sceneRevision,
      };
      const failed = await api("POST", "/rooms/turn", payload);
      assert.equal(failed.statusCode, 502, failed.body);
      const world = () => fixtureVillageState(host.records.get("villages-village").data, host.records);
      assert.ok(!world().episodes.records.some((row) => row.submissionId === "unknown"));
      const reloaded = (await api("GET", "/rooms/active")).json().session;
      assert.ok(!reloaded.lines.some((line) => line.content.includes("at dawn")));
      const held = (await api("GET", "/rooms/browser/operations/unknown")).json().operation;
      assert.equal(held.stage, "draft");
      assert.equal(held.input.message, draft.message);
      assert.deepEqual(held.input.sceneAction, draft.sceneAction);
      assert.ok(JSON.stringify(held).includes(issue), JSON.stringify(held));
      assert.equal(calls, 1);
      const retry = {
        ...payload,
        expectedSceneRevision: reloaded.sceneRevision,
        submissionId: "retry-unknown",
      };
      const saved = await api("POST", "/rooms/turn", retry);
      assert.equal(saved.statusCode, 200, saved.body);
      assert.equal(calls, 2);
      const replay = await api("POST", "/rooms/turn", retry);
      assert.equal(replay.statusCode, 200, replay.body);
      assert.equal(calls, 2);
      assert.equal(world().episodes.records.filter((row) => row.submissionId === retry.submissionId).length, 1);
    } finally {
      await host.stop();
    }
  }
});

await runCase("optional-updates/agenda-and-independent-keeps", async () => {
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const time = { date, startMinute: 1435, endMinute: 1439 };
  const baker = "npc:baker";
  const participant = { characterId: baker, name: "Baker", doing: "Baking", zoneId: "common" };
  const mixedCast = {
    configure(world, at) {
      world.worldPlaces.npcs[baker] = {
        id: baker,
        name: "Baker",
        label: "Baker",
        characterization: "A baker.",
        revision: 1,
        facts: [],
        associations: [{ placeId: "mill", role: "Baker" }],
        availability: "",
        disabled: false,
        source: "fixture",
        updatedAt: at,
      };
    },
    configureScene(scene) {
      scene.activeIds.push(baker);
      scene.participants.push(participant);
      scene.sceneAttendance.occupants.push(participant);
      scene.accompanying.push({ characterId: baker, zoneId: "common" });
    },
  };
  // An eligible resident can react to someone else's gesture; a private whisper is different evidence.
  for (const variant of ["saw", "whispered", "unsupported", "malformed"]) {
    const h = await packagedSceneServer({
      rawCompletion: true,
      configure(world, at) {
        mixedCast.configure(world, at);
        const leo = structuredClone(world.villagers[0]);
        leo.characterId = leo.cardSnapshot.id = "leo";
        leo.cardSnapshot.name = "Leo";
        leo.incarnation = "leo:test";
        world.villagers.push(leo);
      },
      configureScene(scene) {
        mixedCast.configureScene(scene);
        scene.activeIds.push("leo");
        scene.participants.push({ characterId: "leo", name: "Leo", doing: "Listening" });
        scene.sceneAttendance.occupants.push({ characterId: "leo", name: "Leo", doing: "Listening", zoneId: "common" });
        scene.accompanying.push({ characterId: "leo", zoneId: "common" });
      },
    });
    try {
      let calls = 0;
      const text = variant === "whispered" ? "Keep this between us." : "Leo holds out his hand.";
      h.model.chatComplete = async () => {
        calls++;
        return {
          content: JSON.stringify({
            scene: [
              variant === "whispered"
                ? { kind: "speech", who: "leo", whisper: "player", text }
                : { kind: "visible", who: "leo", text },
              { kind: "speech", who: "mara", text: "Shall we sit?" },
            ],
            memories: [
              {
                owner: variant === "unsupported" ? baker : "mara",
                about: "leo",
                perspective: variant === "malformed" ? null : "I feel at ease with him.",
                source: [{ segment: 1 }],
              },
            ],
          }),
          finishReason: "stop",
        };
      };
      const get = await h.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      const payload = {
        message: "I set the kettle on the bench.",
        targetId: "",
        sceneAction: { kind: "room", operation: "change" },
        sessionId: "browser",
        submissionId: "hello",
        mode: "chat",
        expectedSceneRevision: get.json().session.sceneRevision,
      };
      const send = () => h.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload });
      const result = await send();
      assert.equal(result.statusCode, 200, result.body);
      assert.equal((await send()).statusCode, 200);
      assert.equal(calls, 1);
      const state = fixtureVillageState(h.records.get("villages-village").data, h.records);
      const changed = state.continuity.versions.filter((v) => v.relationship);
      assert.equal(changed.length, variant === "saw" ? 1 : 0, variant);
      if (changed.length) {
        assert.equal(changed[0].text, "I feel at ease with him.");
        assert.deepEqual(
          changed[0].about.map((a) => a.id),
          ["leo"],
        );
        assert.deepEqual(
          Object.values(state.continuity.records.find((r) => r.id === changed[0].rootId).heads).map((h) => h.holder.id),
          ["mara"],
        );
      }
    } finally {
      await h.stop();
    }
  }
  const npcPerspective = {
    owner: baker,
    for: [baker],
    class: "perspective",
    about: ["player"],
    text: "The baker privately decided the player would be a perfect apprentice.",
    source: [observedKettle],
  };
  for (const extra of [{}, { class: "viewpoint", current: false }])
    await exchange(
      [action, says(baker, "Bring the kettle closer."), note({ ...npcPerspective, ...extra })],
      ({ episode, continuity, versions }) => {
        assert.deepEqual(episode.rejectedEffects ?? [], []);
        assert.equal(versions.length, 1);
        const [memory] = versions;
        assert.equal(memory.text, "You set the kettle on the bench.");
        assert.equal(memory.relationship, undefined);
        assert.deepEqual(episode.continuityVersionIds, [memory.id]);
        const root = continuity.records.find((row) => row.id === memory.rootId);
        assert.deepEqual(
          Object.values(root.heads).map((head) => [head.holder.id, head.current]),
          [[baker, false]],
        );
      },
      (prompt) => {
        const recall = prompt
          .split("\n")
          .filter((line) => line.startsWith('{"privateContinuity":'))
          .flatMap((line) => JSON.parse(line).privateContinuity);
        assert.deepEqual(recall, [], "the ordinary follow-up cannot expose the private update");
        assert(prompt.includes("You set the kettle on the bench."));
        assert.ok(!prompt.includes(npcPerspective.text));
      },
      mixedCast,
    );
  await exchange(
    [
      says("mara", "Leave the back door unlocked.", { whisper: "player" }),
      note({ ...npcPerspective, about: ["mara"], source: [{ segment: 1 }] }),
      note({ ...npcPerspective, source: ["self"] }),
    ],
    ({ episode, versions }) => {
      assert.equal(episode.rejectedEffects.length, 2);
      assert.deepEqual(versions, []);
    },
    undefined,
    mixedCast,
  );
  for (const [invalid, diagnostic] of [
    [decision(baker, "agenda", { free: true, line: "I have that time free." }), undefined],
    [
      decision(baker, "appointment", {
        activity: "Bake",
        time: { ...time, destination: 1 },
        line: "I'll meet you then.",
      }),
      undefined,
    ],
    [says(baker, "I'll meet you then.", { choice: "unknown-booking", terms: { minute: 600 } }), undefined],
    [
      says(baker, "Come back tomorrow and I will show you how.", {
        keep: { owner: baker, for: [baker, "player"], class: "offer", text: "A lesson tomorrow morning." },
      }),
      undefined,
    ],
    [
      says(baker, "Meet me here tomorrow at ten.", {
        keep: {
          class: "commitment",
          independent: true,
          for: [baker, "player"],
          offer: { proposer: baker, participants: [baker, "player"] },
          source: [{ segment: 1, act: "offer" }],
        },
      }),
      "informal_npc_offer",
    ],
    [
      says("mara", "The baker and I will meet you tomorrow.", {
        keep: {
          class: "commitment",
          for: ["mara", "player", baker],
          offer: { proposer: "mara", participants: ["mara", "player", baker] },
          source: [{ segment: 1, act: "offer" }],
        },
      }),
      "informal_npc_offer",
    ],
  ]) {
    const host = await packagedSceneServer({ ...mixedCast, rawCompletion: true });
    try {
      const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(active.statusCode, 200, active.body);
      let calls = 0;
      host.model.chatComplete = async (messages) => {
        calls++;
        const prompt = messages.map((message) => message.content).join("\n");
        assert.ok(prompt.includes("Perspective owners in this Scene: Mara [mara]."));
        assert.ok(prompt.includes("Keep future plans and favors conversational"));
        return { content: scene(invalid), finishReason: "stop" };
      };
      const res = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          message: "I try to clear a spot by the oven.",
          targetId: "",
          sceneAction: { kind: "room", operation: "change" },
          mode: "chat",
          sessionId: "browser",
          submissionId: "npc-plan",
          expectedSceneRevision: host.scene().sceneRevision,
        },
      });
      assert.equal(res.statusCode, 502, res.body);
      assert.equal(calls, 1);
      const changes = await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/changes" });
      const held = changes.json().unresolved.find((entry) => entry.submissionId === "npc-plan");
      if (!held) {
        assert(!diagnostic, res.body);
        assert.equal(res.json().sceneFailure.phase ?? res.json().sceneFailure.failureStage, "scene-response");
      } else assert.equal(held.status, "held");
      if (diagnostic)
        assert.ok(
          held.diagnostic.checks.some((check) => check.code === diagnostic),
          JSON.stringify(held),
        );
      const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
      assert.ok(!world.episodes.records.some((episode) => episode.submissionId === "npc-plan"));
      assert.ok(!world.continuity.records.some((record) => record.offer));
    } finally {
      await host.stop();
    }
  }
  await exchange(
    [
      says("mara", "I can bring the kettle if you bring the cups."),
      note({
        class: "offer",
        for: ["mara", "player"],
        proposer: "mara",
        participants: ["mara", "player"],
        text: "Mara brings the kettle and the player brings the cups.",
        source: [{ segment: 1, act: "offer" }],
      }),
    ],
    ({ episode, continuity }) => {
      assert.deepEqual(episode.rejectedEffects ?? [], []);
      assert.ok(continuity.records.some((record) => record.offer?.proposer?.id === "mara"));
    },
    undefined,
    mixedCast,
  );
  await exchange(
    [
      action,
      says(baker, "Show me how you hold the kettle. We can start right here."),
      note({ class: "experience", for: [baker], source: [observedKettle] }),
    ],
    ({ episode, versions }) => {
      assert.deepEqual(episode.rejectedEffects ?? [], []);
      assert.deepEqual(episode.commandReceipts, []);
      assert.ok(versions.some((version) => version.text.includes("You set the kettle on the bench.")));
      assert.ok(versions.every((version) => !version.agenda));
    },
    undefined,
    mixedCast,
  );
  await exchange(
    "[accept] Meet me here and we can look for the baker together.",
    ({ versions, episode }) => {
      assert.deepEqual(episode.rejectedEffects ?? [], []);
      const terms = versions.find((version) => version.agenda?.kind === "offer");
      assert.equal(terms.agenda.actorId, "mara");
      assert.equal(terms.agenda.activity, "Look for the baker");
    },
    undefined,
    mixedCast,
    { actorId: "mara", activity: "Look for the baker", time: { ...time, venueId: "mill", zoneId: "common" } },
  );
  const meeting = "[accept] I saved you a chair.";
  await exchange(
    meeting,
    async ({ episode, versions, session, storedScene, world, api }) => {
      assert.deepEqual(episode.rejectedEffects ?? [], []);
      assert.ok(versions.every((v) => v.agenda?.kind === "offer"));
      const reply = session.lines.find((l) => l.content === "I saved you a chair.");
      assert.ok(reply && !reply.agendaDetail, "the prose stays separate from the appointment terms");
      const visible = (await api("GET", "/rooms/browser/offers")).json();
      assert.deepEqual(visible.appointments, [], "accepted terms need no further confirmation");
      assert.equal(visible.offers.length, 1, "the booked appointment remains available for discussion");
      const [discussion] = visible.offers;
      assert.deepEqual(discussion.actorIds, ["mara"]);
      assert.ok(discussion.terms.includes(date) && discussion.terms.includes("Drink tea"));
      const held = structuredClone(storedScene);
      held.submissions.at(-1).acceptance.status = "held";
      assert.deepEqual(sceneAppointmentChoices(world, held, new Date()), []);
      const agenda = (await api("GET", "/agendas?characterId=mara")).json();
      assert.equal(agenda.pending, undefined);
      assert.equal(agenda.confirmed.length, 1);
      const [choice] = agenda.confirmed;
      assert.equal(choice.activity, "Drink tea");
      assert.deepEqual(choice.time, { ...time, venueId: "mill", zoneId: "common" });
      const result = await api("POST", "/agendas/mara/appointments", { sceneId: "browser", token: discussion.token });
      assert.ok(result.statusCode >= 400, "a discussion cannot book a second appointment");
      assert.deepEqual((await api("GET", "/agendas?characterId=mara")).json().confirmed, [choice]);
      assert.deepEqual((await api("GET", "/rooms/browser/offers")).json().appointments, []);
    },
    (prompt) => {
      assert.ok(!prompt.includes("Mara misses the sea."));
      const calendar = JSON.parse(prompt.split("\n").find((line) => line.startsWith('{"confirmedAppointments"')));
      assert.equal(calendar.confirmedAppointments.length, 1);
      const [current] = calendar.confirmedAppointments;
      assert.equal(current.resident, "mara");
      assert.equal(current.activity, "Drink tea");
      assert.equal(current.time.date, date);
      assert.deepEqual(new Set(current.knownBy), new Set(["mara", "player"]));
      const rows = prompt
        .split("\n")
        .filter((line) => line.startsWith('{"privateContinuity"'))
        .flatMap((line) => JSON.parse(line).privateContinuity)
        .filter((row) => row.appointment);
      assert.deepEqual(rows, [], "the shared appointment needs no duplicate private record");
    },
    {},
    { actorId: "mara", activity: "Drink tea", time: { ...time, venueId: "mill", zoneId: "common" } },
  );
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-18T12:00:00Z") });
  try {
    for (const selected of [{ available: true }, { slot: 1 }]) {
      await exchange(
        (prompt) => {
          const line = prompt.split("\n").find((line) => line.includes('{"activities":') && line.includes('"free":'));
          const share = JSON.parse(line.slice(line.indexOf('{"activities":')));
          assert(share.free.length);
          return [
            decision("mara", "agenda", {
              ...(selected.slot ? selected : { free: true }),
              line: "The kettle is blue.",
            }),
          ];
        },
        async ({ versions, episode, session, api, readWorld }) => {
          const version = versions.find((entry) => entry.agenda?.kind === "told");
          assert.ok(version);
          const detail = session.lines.find((l) => l.content === "The kettle is blue.")?.agendaDetail;
          assert.ok(detail?.includes(version.agenda.time.date) && detail.includes(version.agenda.activity));
          assert.equal(episode.segments[0].agendaDetail, detail);
          const agenda = (await api("GET", "/agendas?characterId=mara")).json();
          const notebook = (await api("GET", "/memories")).json();
          assert.ok(!notebook.entries.some((entry) => entry.id === version.rootId));
          assert.equal((await api("GET", "/memories/" + version.rootId + "/evidence")).statusCode, 404);
          const inspected = (await api("GET", "/memories/inspect")).json();
          assert.ok(inspected.entries.some((entry) => entry.id === version.rootId));
          const changes = (await api("GET", "/rooms/browser/changes")).json().changes;
          const notices = changes.find((change) => change.submissionId === "first").notices;
          assert.deepEqual(
            notices.map((notice) => notice.text),
            [selected.slot ? "Shared schedule" : "Shared availability"],
          );
          const slot = version.agenda.time;
          if (version.agenda.available) {
            assert.ok(
              agenda.disclosures.some(
                (row) =>
                  row.date === slot.date && row.startMinute === slot.startMinute && row.endMinute === slot.endMinute,
              ),
            );
          } else {
            const day = agenda.days.find((row) => row.date === slot.date);
            assert.ok(
              day?.blocks.some(
                (block) =>
                  block.source === "told" &&
                  block.activity === version.agenda.activity &&
                  block.startMinute === slot.startMinute &&
                  block.endMinute === slot.endMinute,
              ),
            );
          }
          assert.deepEqual((await api("GET", "/rooms/browser/offers")).json().appointments, []);
          if (selected.slot) {
            const correction = "I meant a different afternoon.";
            const page = await api("GET", "/repair/records?topic=memories");
            assert.equal(page.statusCode, 200, page.body);
            const record = page.json().records.find((r) => r.id.includes(version.rootId));
            assert(record, "Repair exposes the selected existing record");
            const review = await api("POST", "/repair/review", {
              recordId: record.id,
              action: "correct",
              operationId: "calendar-correction",
              values: { text: correction },
              knowers: ["player"],
              expectedRecord: record.token,
            });
            assert.equal(review.statusCode, 200, review.body);
            const corrected = await api("POST", "/repair/apply", { id: review.json().id, token: review.json().token });
            assert.equal(corrected.statusCode, 200, corrected.body);
            assert.equal((await api("GET", "/memories/" + version.rootId + "/evidence")).statusCode, 404);
            const notebook = (await api("GET", "/memories")).json();
            assert.ok(!notebook.entries.some((entry) => entry.id === version.rootId));
            assert.equal((await api("GET", "/memories/inspect/" + version.rootId)).json().entry.text, correction);
            const revised = (await api("GET", "/agendas?characterId=mara")).json();
            assert.ok(!revised.days.flatMap((day) => day.blocks).some((block) => block.source === "told"));
            const world = readWorld();
            const recalled = actorEpisodeView(
              episode,
              world.continuity,
              continuityActor(world, "player"),
              world.episodes,
            );
            const speech = recalled.segments
              .filter((segment) => segment.channel === "words")
              .map((segment) => segment.text);
            assert.ok(speech.includes("The kettle is blue."));
          }
        },
        (prompt) => {
          assert(!prompt.includes('"privateContinuity"'));
        },
        {},
        undefined,
        true,
      );
    }
    mock.timers.setTime(new Date("2026-12-18T23:59:38Z").getTime());
    for (const when of ["today", "tomorrow", "rollover"]) {
      await exchange(
        (prompt) => {
          const line = prompt.split("\n").find((line) => line.includes('{"activities":') && line.includes('"free":'));
          const share = JSON.parse(line.slice(line.indexOf('{"activities":')));
          if (when === "today") {
            assert.deepEqual(share.free, []);
            return [says("mara", "It's too late today.")];
          }
          assert(share.free.length);
          return [decision("mara", "agenda", { free: true, line: "Tomorrow works." })];
        },
        ({ versions }) => {
          assert.equal(
            versions.some((v) => v.agenda?.available),
            when === "tomorrow",
          );
        },
        undefined,
        {},
        undefined,
        when,
      );
    }
  } finally {
    mock.timers.reset();
  }
});
