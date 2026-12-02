import assert from "node:assert/strict";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.ts";
import { fixtureVillageState } from "./helpers/village-storage.fixture.ts";
import { sceneDraftMessage } from "../packages/villages/src/shared/helpers/scene-composer.ts";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.ts";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.ts";
import { runCase } from "../scripts/test-cases.mjs";

const spoken = "[mara]: The kettle is blue.";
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
      return { content: calls === 1 ? lines.join("\n") : "[mara]: Good afternoon.", finishReason: "stop" };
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
    assert.equal(first.statusCode, 200, first.body);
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
      api,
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
      ["[mara]: " + passage],
      async ({ episode, session, versions, api, world }) => {
        assert.equal(episode.segments.length, 1);
        const [line] = episode.segments;
        assert.equal(line.kind, "narration");
        assert.equal(line.content, passage);
        assert.equal(line.heardBy.includes("player"), !adjacent);
        assert.ok(line.heardBy.includes("mara"));
        assert.equal(
          session.lines.some((row) => row.content.includes(passage)),
          !adjacent,
        );
        assert.deepEqual(versions, []);
        const history = await api("GET", "/rooms/" + session.id + "/history?scope=" + session.playback.scope);
        assert.equal(history.statusCode, 200, history.body);
        assert.equal(JSON.stringify(history.json()).includes("exact warning"), !adjacent);
        const view = actorEpisodeView(episode, world.continuity, continuityActor(world, "player"), world.episodes);
        assert.ok(view);
        assert.ok(!view.segments.some((row) => row.channel === "words" && row.text.includes("exact warning")));
        if (adjacent) assert.ok(!JSON.stringify(view).includes("exact warning"));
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
    ['[mara]: "Evening." A sleeve catches on the latch. "Sit down."', '[mara]: I call it "my place".'],
    ({ episode, session }) => {
      const expected = [
        ["dialogue", '"Evening."'],
        ["narration", "A sleeve catches on the latch."],
        ["dialogue", '"Sit down."'],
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
      '[mara]: "Evening." A sleeve catches on the latch. "Sit down."',
      note({ ...fact, source: [{ segment: 1 }] }),
      note({ ...fact, source: [{ segment: 3 }] }),
      note({ ...fact, source: [{ quote: "Words that were never spoken.", speakerId: "mara" }] }),
      note({ ...fact, source: ["beat-1-part-1"] }),
      spoken,
      note({ ...fact, source: [{ segment: 2 }] }),
    ],
    ({ episode, versions, session }) => {
      assert.equal(episode.segments.length, 4);
      assert.equal(episode.rejectedEffects.length, 4);
      assert.equal(session.replyWarningDiagnostic.checks[0]?.code, "unknown_scene_line");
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
      `[!${baker}]: I'll meet you then.\n[command]: ` +
        JSON.stringify({ type: "appointment", by: baker, when: { dayOffset: 1 }, minute: 600 }),
      undefined,
    ],
    [
      `[!${baker}]: Meet me here tomorrow at ten.\n` +
        note({
          class: "commitment",
          for: [baker, "player"],
          offer: { proposer: baker, participants: [baker, "player"] },
          source: [{ segment: 1, act: "offer" }],
        }),
      "informal_npc_offer",
    ],
    [
      "[!mara]: The baker and I will meet you tomorrow.\n" +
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
        assert.ok(prompt.includes("Mara [mara]"));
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
      `[${baker}]: Show me how you hold the kettle. We can start right here.`,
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
    ({ episode, versions, session }) => {
      assert.deepEqual(episode.rejectedEffects ?? [], []);
      assert.ok(versions.some((v) => v.text === "Mara misses the sea."));
      assert.ok(versions.some((v) => v.text === "The kettle is blue."));
      assert.ok(session.lines.find((l) => l.content === "I saved you a chair.")?.agendaDetail?.includes(date));
    },
    (prompt) => assert.ok(prompt.includes("Mara misses the sea.")),
  );
  for (const selected of [{ available: time }, { slot: 1 }]) {
    await exchange(
      ["[mara] [agenda]: " + JSON.stringify({ ...selected, line: "The kettle is blue." })],
      ({ versions, episode, session }) => {
        const [version] = versions;
        assert.equal(version.agenda.kind, "told");
        const detail = session.lines.find((l) => l.content === "The kettle is blue.")?.agendaDetail;
        assert.ok(detail?.includes(version.agenda.time.date) && detail.includes(version.agenda.activity));
        assert.equal(episode.segments[0].agendaDetail, detail);
      },
      (prompt) => assert.ok(prompt.includes('"kind":"told"')),
    );
  }
});
