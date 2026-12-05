import assert from "node:assert/strict";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.ts";
import { fixtureVillageState } from "./helpers/village-storage.fixture.ts";
import { sceneDraftMessage } from "../packages/villages/src/shared/helpers/scene-composer.ts";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.ts";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.ts";
import { sceneAppointmentChoices } from "../packages/villages/src/server/domain/rules/agenda-overview.ts";
import { runCase } from "../scripts/test-cases.mjs";

const spoken = '[mara]: {"words":"The kettle is blue."}';
const action = "Narration [actors player]: You set the kettle on the bench.";
const secret = "I hid the silver token.";
const reported = "Mara believes the player hid the silver token.";
const note = (value) => "[keep]: " + JSON.stringify(value);
const fact = { class: "experience", for: ["mara"] };
const perspective = { owner: "mara", for: ["mara"], class: "perspective", current: true, about: ["player"] };

async function exchange(lines, check, follow, options = {}) {
  const h = await packagedSceneServer({ ...options, rawCompletion: true });
  try {
    const api = (method, path, payload) => h.app.inject({ method, url: "/api/villages" + path, payload });
    assert.equal((await api("GET", "/rooms/active")).statusCode, 200);
    const world = () => fixtureVillageState(h.records.get("villages-village").data, h.records);
    const before = new Set(world().continuity.versions.map((v) => v.id));
    let calls = 0,
      prompt = "";
    h.model.chatComplete = async (messages) => {
      calls++;
      prompt = messages.map((m) => m.content).join("\n");
      return { content: calls === 1 ? lines.join("\n") : '[mara]: {"words":"Good afternoon."}', finishReason: "stop" };
    };
    const turn = (id, text) =>
      api("POST", "/rooms/turn", {
        ...sceneDraftMessage([{ kind: "say", text }]),
        mode: "chat",
        sessionId: "browser",
        submissionId: id,
        expectedSceneRevision: h.scene().sceneRevision,
      });
    const first = await turn("first", '"Hello." ' + secret + ' "The blue kettle is mine."');
    if (first.statusCode !== 200) assert.fail((await api("GET", "/rooms/browser/changes")).body);
    assert.equal(calls, 1);
    assert.ok(prompt.includes(secret));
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
      ["[mara]: " + JSON.stringify({ words: passage })],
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
      ...[
        "[beat]",
        '[mara]: {"words":"Evening."}',
        "Narration: A sleeve catches on the latch.",
        '[mara]: {"words":"Sit down."}',
      ],
      '[mara]: {"words":"I call it \\"my place\\"."}',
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
      ...[
        "[beat]",
        '[mara]: {"words":"Evening."}',
        "Narration: A sleeve catches on the latch.",
        '[mara]: {"words":"Sit down."}',
      ],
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
        spoken,
        note({
          ...perspective,
          ...fields,
          text: reported,
          relationship: { impact: "small-positive" },
          source: [{ spoken: 2 }],
        }),
      ],
      ({ versions, episode, continuity }) => {
        assert.deepEqual(episode.rejectedEffects ?? [], []);
        assert.equal(versions.length, 1);
        const [change] = versions;
        assert.ok(change.relationshipScore > 0);
        assert.equal(change.text, "The blue kettle is mine.");
        const record = continuity.records.find((row) => row.id === change.rootId);
        assert.deepEqual(
          Object.values(record.heads).map((head) => head.holder.id),
          ["mara"],
        );
      },
      (prompt) => {
        assert.ok(prompt.includes("The blue kettle is mine."));
        assert.ok(!prompt.includes(reported));
      },
    );
  }
  await exchange(
    [
      spoken,
      ...[["player"], ["mara", "player", "stranger"], ["mara", "mara"]].map((recipients) =>
        note({ ...perspective, for: recipients, relationship: { impact: "small-positive" }, source: [{ spoken: 2 }] }),
      ),
      note({ ...perspective, for: ["mara", "player"], relationship: { impact: "small-positive" }, source: ["self"] }),
      note({ ...perspective, current: undefined, for: ["mara", "player"], relationship: { impact: "small-positive" } }),
      note({ ...perspective, current: false, relationship: { impact: "small-positive" }, source: [{ spoken: 2 }] }),
    ],
    ({ versions, episode }) => {
      assert.equal(episode.rejectedEffects.length, 6);
      assert.equal(versions.length, 0);
    },
  );
  await exchange(
    [
      spoken,
      note({ ...perspective, text: reported, source: ["self"] }),
      note({ ...perspective, text: reported, for: ["mara", "player"] }),
      note({ ...perspective, text: reported, relationship: { impact: "small-positive" } }),
      note({ ...perspective, text: reported, relationship: { romance: "grows" } }),
      note({ ...perspective, text: reported, source: [{ spoken: 1 }, "self"] }),
    ],
    ({ versions, episode, session }) => {
      assert.equal(episode.rejectedEffects.length, 3);
      assert.ok(session.replyWarningDiagnostic.checks.length);
      assert.deepEqual(
        versions.map((v) => v.text),
        ["The kettle is blue.", "The kettle is blue.", "Hello."],
      );
      assert.ok(versions.every((v) => v.relationshipScore === undefined && v.romanticInterest === undefined));
    },
    (prompt) => assert.ok(!prompt.includes(reported)),
  );
});

await runCase("optional-updates/room-fact", async () => {
  await exchange(
    ["Narration!: The kettle whistles.", note({ for: "room", text: "The window is boarded shut." })],
    ({ versions }) =>
      assert.deepEqual(
        versions.map((v) => v.text),
        ["The kettle whistles."],
      ),
    (prompt) => {
      assert.ok(!prompt.includes("The window is boarded shut."));
      assert.ok(prompt.includes("The kettle whistles."));
    },
  );
});

await runCase("optional-updates/unknown-kind-retry", async () => {
  for (const [update, issue] of [
    [
      note({ class: "unknown-kind", for: ["mara"], source: [{ segment: 1 }], independent: true }),
      "unknown_update_kind",
    ],
    ['[command]: {"type":"unknown-kind","independent":true}', "unknown_update_kind"],
    [note({ kind: "new-kind", for: ["mara"] }), "unknown_update_kind"],
    [note({ type: "new-kind", for: ["mara"] }), "unknown_update_kind"],
    ['[booking]: {"time":720}', "unknown_update_kind"],
    ['[mara] [booking]: {"time":720}', "unknown_update_kind"],
    ["[reserve 3]: See you then.", "unknown_speaker"],
    ['[mara] [unlisted]: {"words":"See you then."}', "invalid_dialogue_tag"],
    ['[keep]: {"class":"unknown-kind",}', "invalid_private_record"],
    ['keep: {"class":"unknown-kind"}', "unknown_update_kind"],
    ['{"class":"unknown-kind"}', "invalid_private_record"],
    ['booking: {"time":720}', "invalid_private_record"],
    ['{"expression":"smile","class":"unknown-kind"}', "invalid_private_record"],
  ]) {
    const host = await packagedSceneServer({ rawCompletion: true });
    try {
      const api = (method, path, payload) => host.app.inject({ method, url: "/api/villages" + path, payload });
      await api("GET", "/rooms/active");
      let calls = 0;
      host.model.chatComplete = async () => ({
        content:
          ++calls === 1
            ? '[mara]: {"words":"We\'ll meet at dawn."}' + "\n" + update
            : '[mara]: {"words":"I can help you now."}',
        finishReason: "stop",
      });
      const draft = sceneDraftMessage([
        { kind: "say", text: '"Could you teach me?" I hope she has time.' },
        { kind: "do", text: "I set down the kettle." },
      ]);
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
      assert.deepEqual(held.input.composition, draft.composition);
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
  const npcPerspective = {
    owner: baker,
    for: [baker],
    class: "perspective",
    about: ["player"],
    text: "The baker privately decided the player would be a perfect apprentice.",
    source: [{ spoken: 2 }],
    relationship: { impact: "small-positive" },
  };
  for (const extra of [
    {},
    { class: "viewpoint", current: false, relationship: { impact: "small-positive", perception: true } },
    { relationship: { romance: "grows", answer: "I feel respected." } },
  ])
    await exchange(
      [
        "[" + baker + "]: " + JSON.stringify({ words: "Bring the kettle closer." }),
        note({ ...npcPerspective, ...extra }),
      ],
      ({ episode, continuity, versions }) => {
        assert.deepEqual(episode.rejectedEffects ?? [], []);
        assert.equal(versions.length, 1);
        const [memory] = versions;
        assert.equal(memory.text, "The blue kettle is mine.");
        assert.equal(memory.relationshipScore, undefined);
        assert.equal(memory.romanticInterest, undefined);
        assert.equal(memory.perceptionChanged, undefined);
        assert.equal(memory.relationshipAnswer, undefined);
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
        assert.ok(
          recall.some((row) => row.for === baker && row.text === "The blue kettle is mine."),
          JSON.stringify(recall),
        );
        assert.ok(!prompt.includes(npcPerspective.text));
      },
      mixedCast,
    );
  await exchange(
    [
      '[mara] [whisper player]: {"words":"Leave the back door unlocked."}',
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
    [
      `[${baker}] [agenda]: ` + JSON.stringify({ available: time, line: "I have that time free." }),
      "speaker_has_no_agenda",
    ],
    [
      `[${baker}] [appointment]: ` +
        JSON.stringify({ activity: "Bake", time: { ...time, destination: 1 }, line: "I'll meet you then." }),
      "speaker_has_no_agenda",
    ],
    [
      "[!" +
        baker +
        "]: " +
        JSON.stringify({ words: "I'll meet you then." }) +
        "\n[command]: " +
        JSON.stringify({ type: "appointment", by: baker, when: { dayOffset: 1 }, minute: 600 }),
      undefined,
    ],
    [
      "[" +
        baker +
        "]: " +
        JSON.stringify({ words: "Come back tomorrow and I will show you how." }) +
        "\n" +
        note({ owner: baker, for: [baker, "player"], class: "offer", text: "A lesson tomorrow morning." }),
      undefined,
    ],
    [
      "[" +
        baker +
        "]: " +
        JSON.stringify({ words: "Meet me here tomorrow at ten." }) +
        "\n" +
        note({
          class: "commitment",
          independent: true,
          for: [baker, "player"],
          offer: { proposer: baker, participants: [baker, "player"] },
          source: [{ segment: 1, act: "offer" }],
        }),
      "informal_npc_offer",
    ],
    [
      '[!mara]: {"words":"The baker and I will meet you tomorrow."}' +
        "\n" +
        note({
          class: "commitment",
          for: ["mara", "player", baker],
          offer: { proposer: "mara", participants: ["mara", "player", baker] },
          source: [{ segment: 1, act: "offer" }],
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
        assert.ok(prompt.includes("Relationship score owners in this Scene: Mara [mara]."));
        assert.ok(prompt.includes("Keep future plans and favors conversational"));
        return { content: invalid, finishReason: "stop" };
      };
      const res = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          ...sceneDraftMessage([{ kind: "say", text: '"Could we bake together tomorrow?"' }]),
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
      assert.equal(held?.status, "held");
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
      '[mara]: {"words":"I can bring the kettle if you bring the cups."}',
      "keep: " +
        JSON.stringify({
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
      "[" + baker + "]: " + JSON.stringify({ words: "Show me how you hold the kettle. We can start right here." }),
      note({ class: "experience", for: [baker], source: [{ spoken: 2 }] }),
    ],
    ({ episode, versions }) => {
      assert.deepEqual(episode.rejectedEffects ?? [], []);
      assert.deepEqual(episode.commandReceipts, []);
      assert.ok(versions.some((version) => version.text.includes("The blue kettle is mine.")));
      assert.ok(versions.every((version) => !version.agenda));
    },
    undefined,
    mixedCast,
  );
  await exchange(
    [
      "[mara] [appointment]: " +
        JSON.stringify({
          activity: "Look for the baker",
          time: { ...time, destination: 1 },
          line: "Meet me here and we can look for the baker together.",
        }),
    ],
    ({ versions, episode }) => {
      assert.deepEqual(episode.rejectedEffects ?? [], []);
      const terms = versions.find((version) => version.agenda?.kind === "offer");
      assert.equal(terms.agenda.actorId, "mara");
      assert.equal(terms.agenda.activity, "Look for the baker");
    },
    undefined,
    mixedCast,
  );
  const meeting =
    "[mara] [appointment]: " +
    JSON.stringify({ activity: "Drink tea", time: { ...time, destination: 1 }, line: "I saved you a chair." });
  await exchange(
    [
      spoken,
      meeting,
      note({
        class: "perspective",
        owner: "mara",
        for: ["mara"],
        current: true,
        text: "Mara misses the sea.",
        source: ["self"],
      }),
      note({ ...fact, source: [{ segment: 1 }] }),
    ],
    async ({ episode, versions, session, storedScene, world, api }) => {
      assert.deepEqual(episode.rejectedEffects ?? [], []);
      assert.ok(versions.some((v) => v.text === "Mara misses the sea."));
      assert.ok(versions.some((v) => v.text === "The kettle is blue."));
      const detail = session.lines.find((l) => l.content === "I saved you a chair.")?.agendaDetail;
      assert.ok(detail?.includes(date));
      const visible = (await api("GET", "/rooms/browser/offers")).json();
      assert.deepEqual(visible.offers, []);
      assert.equal(visible.appointments.length, 1);
      const [choice] = visible.appointments;
      assert.equal(choice.terms, detail);
      assert.equal(choice.actorId, "mara");
      const held = structuredClone(storedScene);
      held.submissions.at(-1).acceptance.status = "held";
      assert.deepEqual(sceneAppointmentChoices(world, held, new Date()), []);
      const agenda = (await api("GET", "/agendas?characterId=mara")).json();
      assert.equal(agenda.pending[0].token, choice.token);
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await api("POST", "/agendas/mara/appointments", { token: choice.token });
        assert.equal(result.statusCode, 200, result.body);
        assert.deepEqual(
          result.json().confirmed.map((entry) => entry.id),
          [choice.id],
        );
      }
      assert.deepEqual((await api("GET", "/rooms/browser/offers")).json().appointments, []);
    },
    (prompt) => {
      assert.ok(prompt.includes("Mara misses the sea."));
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
      assert.deepEqual(
        new Set(rows.flatMap((row) => row.holders?.map((holder) => holder.for) ?? [row.for])),
        new Set(["mara", "player"]),
      );
      for (const row of rows) {
        assert.equal(row.appointment.status, "confirmed");
        assert.equal(row.appointment.activity, "Drink tea");
        assert.equal(row.appointment.time.date, date);
        assert.equal(row.offer, undefined);
      }
    },
  );
  await exchange(
    [
      meeting,
      "[mara] [appointment]: " +
        JSON.stringify({
          activity: "Play cards",
          time: { ...time, destination: 1 },
          line: "Or bring your cards along.",
        }),
    ],
    async ({ api }) => {
      const before = (await api("GET", "/rooms/browser/offers")).json().appointments;
      assert.equal(before.length, 2);
      const book = (token) => api("POST", "/agendas/mara/appointments", { token });
      assert.equal((await book(before[0].token)).statusCode, 200);
      assert.deepEqual((await api("GET", "/rooms/browser/offers")).json().appointments, []);
      assert.deepEqual((await api("GET", "/agendas?characterId=mara")).json().pending ?? [], []);
      assert.equal((await book(before[1].token)).statusCode, 409);
    },
  );
  for (const selected of [{ available: time }, { slot: 1 }]) {
    await exchange(
      [
        "[mara] [agenda]: " + JSON.stringify({ ...selected, line: "The kettle is blue." }),
        ...(selected.slot
          ? [
              '[mara]: {"words":"Bring the blue mug."}',
              note({ class: "experience", for: ["player"], source: [{ segment: 2 }] }),
            ]
          : []),
      ],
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
          selected.slot ? ["Memory saved"] : [],
        );
        assert.equal(
          notebook.entries.some((entry) => entry.text.includes("Bring the blue mug.")),
          !!selected.slot,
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
          assert.ok(notebook.entries.some((entry) => entry.text.includes("Bring the blue mug.")));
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
          assert.ok(speech.includes("The kettle is blue.") && speech.includes("Bring the blue mug."));
        }
      },
      (prompt) => {
        if (selected.slot) assert.ok(prompt.includes("Bring the blue mug."));
        else assert.ok(prompt.includes('"kind":"told"'));
      },
    );
  }
});
