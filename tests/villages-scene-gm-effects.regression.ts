import { readScenePassage } from "../packages/villages/src/server/domain/rules/scene-passage.js";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
// Test cases: gm-effects/npc, gm-effects/wish, gm-effects/wish-new, gm-effects/wish-deed, gm-effects/wish-claim, gm-effects/wish-speech, gm-effects/wish-whisper, gm-effects/wish-report, gm-effects/wish-pair, gm-effects/wish-incomplete, gm-effects/relationship, gm-effects/relationship-answer, gm-effects/capacity, gm-effects/empty-leave, gm-effects/past-appointment, gm-effects/circumstance, gm-effects/room-appearance, gm-effects/provider-reply, gm-effects/tagged-memory-and-wish, gm-effects/wish-fit, gm-effects/wish-share
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { fixtureVillageState } from "./helpers/village-storage.fixture.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { continuityViews, continuityGuidesHolder } from "../packages/villages/src/server/domain/rules/continuity.js";
import { continuityWishes } from "../packages/villages/src/server/domain/rules/continuity-library.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { ensureNarrative, admitNarrative } from "../packages/villages/src/server/domain/rules/narrative-development.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import type { VillageState } from "../packages/villages/src/server/domain/models/world.js";
import { currentRoomViews } from "../packages/villages/src/server/domain/rules/continuity-retrieval.js";
import {
  observableRoomDescription,
  zoneAppearanceContext,
} from "../packages/villages/src/server/domain/rules/zone-picture.js";
import { createLocationImages } from "../packages/villages/src/server/features/media/location-image-service.js";
import { createVenueCommands } from "../packages/villages/src/server/features/venues/venue-service.js";

const scenarios = [
  "npc",
  "wish",
  "wish-new",
  "wish-deed",
  "wish-claim",
  "wish-speech",
  "wish-whisper",
  "wish-report",
  "wish-pair",
  "wish-incomplete",
  "relationship",
  "capacity",
  "empty-leave",
  "past-appointment",
  "circumstance",
] as const;
const said = (text: string) => ({ id: "said", kind: "dialogue", speakerId: "mara", text });
const seen = (segment: string) => ({ segment, perceive: { kind: "seen", by: ["player"] } });
const views = (world: VillageState, id: string) =>
  continuityViews(world.continuity, continuityActor(world, id)!, world.foundedAt, new Set());
const supplied = (messages: { content: string }[]) =>
  messages
    .flatMap((row) => row.content.split("\n"))
    .filter((row) => row.startsWith('{"privateContinuity":'))
    .flatMap((row) => JSON.parse(row).privateContinuity);

await runCase("gm-effects/provider-reply", async () => {
  const host = await packagedSceneServer();
  const note = "Mara likes the morning light because it reveals hairline cracks.";
  const keep = [
    {
      id: "light",
      for: ["mara"],
      owner: "mara",
      class: "perspective",
      facet: "stance",
      text: note,
      source: [
        { segment: 1, perceive: { kind: "private", by: ["mara"] } },
        { segment: 2, perceive: { kind: "words", by: ["mara"] } },
      ],
    },
  ];
  let calls = 0;
  host.model.chatComplete = async () => ({
    content:
      ++calls === 1
        ? JSON.stringify({
            beats: [
              { who: "mara", parts: [{ words: "I'll tell you why I prefer this spot." }] },
              {
                who: "mara",
                parts: [
                  {
                    words: note,
                    keep: [
                      keep[0],
                      {
                        class: "experience",
                        for: ["mara"],
                        text: "Private malformed field",
                        source: [{ spoken: 999 }],
                      },
                    ],
                  },
                ],
              },
            ],
          })
        : calls === 2
          ? " ".repeat(149)
          : JSON.stringify({
              beats: [
                {
                  parts: [
                    {
                      visible: "Another person steps through the door.",
                      choice: "npc.admit",
                      terms: { localKey: "bad key", name: "Private Invented Name" },
                    },
                  ],
                },
                { who: "bad key", parts: [{ words: "Unadmitted speech." }] },
              ],
            }),
    finishReason: "stop",
    usage: { inputTokens: 10, outputTokens: 10 },
  });
  const send = async (submissionId: string) => {
    const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(active.statusCode, 200, active.body);
    return host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        submissionId,
        message: "I try to open the window.",
        sceneAction: { kind: "room", operation: "change" },
        mode: "chat",
        targetId: "",
        expectedSceneRevision: active.json().session.sceneRevision,
      },
    });
  };
  try {
    const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(active.statusCode, 200, active.body);
    const response = await send("provider-reply");
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(host.scene().submissions.at(-1)?.acceptance.status, "applied");
    assert.equal(host.scene().submissions.at(-1)?.acceptance.rejected.length, 1);
    assert(!JSON.stringify(response.json().session.lines).includes("Private malformed field"));
    const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
    const kept = views(world, "mara").find((row) => row.version.text === note)?.version;
    assert(kept);
    assert.equal(kept.facet, undefined);
    assert.deepEqual(
      kept.sources.flatMap((source) => source.perceptions.map((row) => [row.actorId, row.channel])),
      [
        ["mara", "private"],
        ["mara", "words"],
      ],
    );
    assert(!views(world, "player").some((row) => row.version.text === note));
    assert.equal(calls, 1);

    const empty = await send("provider-empty");
    assert.equal(empty.statusCode, 502, empty.body);
    assert.match(empty.json().error, /model returned no answer/iu);
    const details = await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/error-details" });
    assert(details.json().errors.some((row: { details: string }) => JSON.parse(row.details).cause === "empty_output"));

    const malformed = await send("provider-bad-admission");
    assert.equal(malformed.statusCode, 502, malformed.body);
    assert(
      !fixtureVillageState(host.records.get("villages-village").data, host.records).episodes.records.some(
        (row) => row.submissionId === "provider-bad-admission",
      ),
    );
    assert(!malformed.body.includes("Private Invented Name"));
    assert.equal(calls, 3);
  } finally {
    await host.stop();
  }
});

await runCase("gm-effects/tagged-memory-and-wish", async () => {
  const host = await packagedSceneServer({
    configure(world, now) {
      // An unrelated resident's missing week must not hold Mara's conversation.
      const neighbor = structuredClone(world.villagers[0]!);
      neighbor.characterId = neighbor.cardSnapshot.id = "neighbor";
      neighbor.incarnation = "neighbor:packaged";
      neighbor.agenda = agendaFixture({
        calendarVersion: 1,
        starterWeekThrough: "2000-01-01",
        repairedWeek: agendaFixture({
          day: [
            {
              startMinute: 0,
              endMinute: 1440,
              activity: "Tend the yard",
              venueId: world.venues[1]!.id,
              zoneId: "exterior",
              essential: true,
            },
          ],
        }).week,
        reservations: [
          {
            id: "shift",
            source: "work",
            dateKey: now.slice(0, 10),
            startMinute: 0,
            endMinute: 1440,
            venueId: world.venues[1]!.id,
            zoneId: "exterior",
            activity: "Tend the yard",
            replaces: "routine",
          },
        ],
      });
      world.villagers.push(neighbor);
    },
    configureScene(scene) {
      scene.sceneAttendance!.occupants.push({
        characterId: "neighbor",
        name: "Neighbor",
        doing: "Visiting",
        zoneId: "common",
      });
    },
  });
  const wish = "I want to restore the old bench by the mill.";
  let calls = 0;
  host.model.chatComplete = async (messages, options) => {
    assert.equal(options?.responseFormat, undefined);
    const prompt = messages.map(({ content }) => content).join("\n");
    const response = ++calls;
    if (response > 1) {
      assert.equal(prompt.split("[memories]:").length, 2);
      assert.match(prompt, /my complete current view/u);
      assert(!prompt.includes('"memories":['));
      assert(!prompt.includes('"owner":"neighbor"'));
      return {
        content: response === 2 ? "I’ll remember where you like to sit." : "That sounds pleasant.",
        finishReason: "stop",
      };
    }
    assert.doesNotMatch(prompt, /The game records the exact requested fact/u);
    return {
      content: JSON.stringify({
        beats: [
          {
            who: "mara",
            parts: [
              {
                words: wish,
                keep: { owner: "mara", class: "desire", text: wish },
              },
            ],
          },
        ],
      }),
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 10 },
    };
  };
  const send = (submissionId: string, message: string) =>
    host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        submissionId,
        message,
        mode: "chat",
        ...(submissionId === "wish"
          ? { targetId: "", sceneAction: { kind: "room", operation: "change" } }
          : { sayLength: message.length }),
        expectedSceneRevision: host.scene().sceneRevision,
      },
    });
  try {
    assert.equal((await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).statusCode, 200);
    assert(
      !host.scene().sceneAttendance?.occupants.some((row) => row.characterId === "neighbor" && row.zoneId === "common"),
      "refresh removes stale witnesses while plans are pending",
    );
    for (const [id, message] of [
      ["wish", "I try to mend the old bench."],
      ["single-listener", '"I like to sit near the window."'],
      ["quoted-request", '"Please remember this for next visit: I prefer that we meet by the pond."'],
    ]) {
      const response = await send(id, message);
      assert.equal(
        response.statusCode,
        200,
        id + ": " + response.body + " " + JSON.stringify(host.scene().submissions.at(-1)?.acceptance),
      );
      assert.equal(host.scene().submissions.at(-1)?.acceptance.rejected.length, 0);
    }
    const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
    const resident = views(world, "mara").map(({ version }) => version.text);
    assert(resident.includes(wish));
    assert(!resident.includes("I like to sit near the window."));
    assert(
      world.episodes.records.some(
        (e) =>
          e.submissionId === "single-listener" &&
          e.grounding.some((g) => g.excerpt === "I like to sit near the window."),
      ),
    );
    assert(!resident.some((text) => text.includes("meet by the pond")));
    assert(!views(world, "player").some(({ version }) => version.text === wish));
    assert.equal(calls, 3);
  } finally {
    await host.stop();
  }
});

await runCase("gm-effects/relationship-answer", async () => {
  for (const variant of ["conclude", "authored-farewell"]) {
    const host = await packagedSceneServer();
    const native = variant !== "conclude";
    const answer = "I enjoy how curious you are when we talk.";
    const departure = "I leave now.";
    let calls = 0;
    host.model.chatComplete = async (messages: { content: string }[]) => {
      const ending = ++calls === 2;
      const fit = messages.map(({ content }) => content).join("\n");
      assert(!fit.includes('"relationshipAnswersDue"'));
      assert.equal(fit.includes('["mara","player","I like how they made room for me."]'), ending);
      if (!ending) {
        return {
          content: JSON.stringify({
            scene: [
              {
                kind: "visible",
                who: "player",
                text: "You make space at the bench.",
                keep: {
                  for: ["mara"],
                  owner: "mara",
                  about: ["player"],
                  class: "perspective",
                  current: true,
                  relationship: true,
                  text: "I like how they made room for me.",
                  source: [{ segment: 1, perceive: { kind: "seen", by: ["mara"] } }],
                },
              },
              { kind: "speech", who: "mara", text: "It's good to talk." },
            ],
          }),
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 10 },
        };
      }
      return {
        content: JSON.stringify({
          segments: [
            said(ending ? "See you around." : "It's good to talk."),
            ...(ending && native
              ? [
                  { id: "exit", kind: "narration", text: "You head out." },
                  { id: "last", kind: "narration", text: "Behind you, the light falls across the bench." },
                ]
              : []),
          ],
          keep: [
            {
              for: ["mara"],
              owner: "mara",
              about: ["player"],
              class: "perspective",
              current: true,
              text: ending ? answer : "I feel a little more at ease with the player.",
              source: ending ? ["self"] : [{ spoken: 1 }],
              relationship: true,
              independent: true,
            },
          ],
        }),
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    };
    const send = (ending: boolean) => {
      const conclude = ending;
      return host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/" + (conclude ? "leave" : "turn"),
        payload: {
          sessionId: "browser",
          submissionId: ending ? "finish-meeting" : "first-meeting",
          ...(conclude
            ? { message: ending ? (native ? departure : "") : "I'd like to hear about your work." }
            : {
                message: "I try to set up a workbench beside Mara.",
                sceneAction: { kind: "room", operation: "change" },
              }),
          mode: conclude ? "leave" : "chat",
          targetId: "",
          expectedSceneRevision: host.scene().sceneRevision,
        },
      });
    };
    const edge = async () => {
      const response = await host.app.inject({ method: "GET", url: "/api/villages/relationships" });
      assert.equal(response.statusCode, 200, response.body);
      assert(!response.body.includes("I like how they made room for me."));
      return fixtureVillageState(host.records.get("villages-village").data, host.records).continuity.versions.filter(
        (v) => v.relationship,
      );
    };
    try {
      assert.equal((await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).statusCode, 200);
      const turn = await send(false);
      assert.equal(turn.statusCode, 200, turn.body);
      const firstEdge = await edge();
      assert.deepEqual(
        firstEdge.map((v) => v.text),
        ["I like how they made room for me."],
      );
      const cold = await packagedSceneServer({ records: structuredClone(host.records), rawCompletion: true });
      try {
        const scene = (await cold.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
        cold.model.chatComplete = async (messages) => {
          const text = messages.map((row) => row.content).join("\n");
          assert.doesNotMatch(text, /relationshipScore|romanticInterest/);
          const attitudes = text.split("\n").find((line) => line.includes("Private Perspectives"));
          assert(attitudes && attitudes.includes('["mara","player","I like how they made room for me."]'));
          assert.doesNotMatch(attitudes, /\["player","mara"/);
          return { content: "Mara makes room beside her.", finishReason: "stop" };
        };
        const response = await cold.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: scene.id,
            submissionId: "chat-after-reload",
            expectedSceneRevision: scene.sceneRevision,
            mode: "chat",
            targetId: "",
            ...sceneChatDraft('"Still room for one more?"'),
          },
        });
        assert.equal(response.statusCode, 200, response.body);
        assert(!response.body.includes("I like how they made room for me."));
      } finally {
        await cold.stop();
      }
      const ending = await send(true);
      assert.equal(ending.statusCode, 200, ending.body);
      assert.equal(host.scene().status, "closed");
      if (native) assert(host.scene().lines.some((line) => line.content.includes("the light falls across the bench")));
      const closingEdge = await edge();
      assert.deepEqual(closingEdge, firstEdge);
      assert.equal(calls, 2);
      assert(!host.scene().lines.some((line) => line.content.includes(answer)));
    } finally {
      await host.stop();
    }
  }
});

await runCase("gm-effects/wish-share", async () => {
  const room = {
    kind: "room" as const,
    actors: ["mara", "bryn"],
    publicLines: true as const,
    boundedNotes: true as const,
    planners: ["bryn"],
    wishSpeakers: ["mara", "bryn"],
    contributions: { words: 1, attempt: false, exchange: true as const },
  };
  const decode = (text: string, aware = true, inline: boolean | 2 | 3 | 4 = true) =>
    readScenePassage(
      text,
      inline ? { ...room, inlineWishes: inline } : room,
      (label) => (["Mara", "Bryn"].includes(label) ? label.toLowerCase() : undefined),
      true,
      undefined,
      aware,
      { "h:7": "mara" },
    ).value;
  for (const line of [
    'Mara: [wish] {"aim":"private"}',
    'Mara: [wish] [plan] "A dream."',
    'Mara: [plan] [wish] "A dream."',
    'Mara: [wish: h:7] "A dream."',
    'Mara: [ wish h:7] "A dream."',
    'Mara: [wish] "A dream." {"aim":"private"}',
  ])
    assert.equal(decode(line), null, line);
  const marked = 'Mara: [wish h:7] "A dream."';
  const legacy = 'Mara: "A dream."\n\n[memories]: [{"owner":"mara","shared":"h:7","quote":"A dream."}]';
  assert.deepEqual(decode(marked), decode(legacy, true, false));
  const cart =
    "So the cart gets a new axle pin and a straight wheel, before market day, and the uncle can keep his wagon.";
  const heard = "Mara [wish h:7]: “" + cart + "”";
  const standard = "Mara: [wish h:7] “" + cart + "”";
  const spokenGoal = (line: string) => decode(line, true, 3) as { keep?: { text: string }[] } | null;
  assert.deepEqual(spokenGoal(heard), spokenGoal(standard));
  assert.equal(spokenGoal(heard)?.keep?.[0]?.text, cart);
  for (const bad of [heard.replace("Mara", "Bryn"), heard.replace("7", "8"), heard + "\n\n" + standard])
    assert(!spokenGoal(bad)?.keep?.length);
  for (const bad of [heard.replace("Mara", "Gone"), heard.replace("“", "[plan] “"), heard + " She shrugs."])
    assert.equal(spokenGoal(bad), null);
  assert.equal(decode(heard, false, 3), null);
  assert.equal(decode(heard, true, 2), null);
  const journal = (text: string, aware = true) =>
    (decode(text, aware, 2) as { keep?: { text: string }[] } | null)?.keep ?? [];
  const natural =
    'Mara: [wish h:7 | Find someone to walk with regularly] "Funny how I keep saving up stories for the walk home."';
  assert.equal(journal(natural)[0]?.text, "Find someone to walk with regularly");
  assert.equal(decode(natural), null);
  assert.deepEqual(journal(marked), []);
  assert.deepEqual(journal(natural, false), []);
  assert.deepEqual(journal(natural.replace("Mara", "Bryn")), []);
  assert.deepEqual(journal(natural.replace("h:7", "h:8")), []);
  assert.deepEqual(journal(natural.replace("Find someone to walk with regularly", "…")), []);
  assert.deepEqual(journal(natural.replace("Find someone to walk with regularly", "public goal")), []);
  assert.deepEqual(journal(natural.replace("Find someone to walk with regularly", "talking")), []);
  assert.equal(
    journal(natural.replace("Find someone to walk with regularly", '"Walk together"'))[0]?.text,
    "Walk together",
  );
  assert.equal(
    journal(natural.replace("Find someone to walk with regularly", "一緒に散歩したい"))[0]?.text,
    "一緒に散歩したい",
  );
  assert.deepEqual(journal(natural.replace("Find", "x".repeat(301))), []);
  assert.deepEqual(journal(natural + "\n\n" + natural), []);
  assert.deepEqual(
    journal(natural + '\n\n[memories]: [{"owner":"mara","fulfilled":"h:7","by":"player","via":"words"}]').filter((x) =>
      Object.hasOwn(x, "current"),
    ),
    [],
  );
  for (const nested of ["[plan]", "{private}", "＜note＞", "extra | field"])
    assert.equal(decode(natural.replace("Find", nested), true, 2), null);
  const results = (text: string, aware = true) => (decode(text, aware) as { keep?: unknown[] } | null)?.keep ?? [];
  assert.equal(results(legacy).length, 0);
  assert.equal(results(marked, false).length, 0);
  assert.equal(results("Mara: [wish] “…”").length, 0);
  assert.equal(results('Bryn: [wish h:7] "A dream."').length, 0);
  assert.equal(results(marked + '\n\nBryn: [wish] "Another dream."\n\n[memories]: []').length, 2);
  assert.equal(
    results(marked + '\n\n[memories]: [{"owner":"mara","fulfilled":"h:7","by":"player","via":"words"}]').length,
    1,
  );
  assert.equal(
    results(marked + '\n\n[memories]: [{"owner":"mara","fulfilled":"h:7","by":"player","via":"words"}]').some((note) =>
      Object.hasOwn(note as object, "current"),
    ),
    false,
  );
  const aim = "I want to learn the fiddle because my brother could never afford lessons. 我想一起散步因为我害怕回家";
  const spoken = "Two fiddles collecting dust. What if we sounded awful together all winter?";
  const goal = spoken;
  const drawer = "The drawer first. One thing at a time.";
  const mismatch =
    "Mara: [wish ref | “I'll be back at that handcart by morning, before my sister starts asking when she's getting her apples to market.”] “" +
    drawer +
    "”";
  const gloves =
    "Kit: [wish | wants to be asked plainly for things and to be counted on for them] “And I mean it about the looking. If I'm going to be the one you come to about gloves, then ask me plain and I'll do it right, and don't go thinking it's too small a thing to bother me with.”";
  const stray = decode(
    "Bryn: [wish h:7] “A working cart before market day means my sister stops borrowing our uncle's wagon and stops owing him favors.”",
    true,
    3,
  );
  assert(stray && !("keep" in stray) && stray.segments[0].speakerId === "bryn");
  const longReply =
    "Mara: [wish h:7] “Then the handcart. My sister's apples go to the quay on market day, and she's been borrowing our uncle's big wagon and owing him for it. I'd like the cart rolling before the next market so she doesn't have to ask him again. Wheel's true, it's the bed that's split. New boards, proper joints, and no more favors.”";
  // Never cut a possible condition off a long speech to invent a shorter goal.
  for (const reply of [mismatch.replace("ref", "h:7"), gloves.replace("Kit:", "Mara:"), longReply]) {
    const result = decode(reply, true, 3);
    assert(result && !("keep" in result));
    assert.equal(result.segments.length, 1);
    assert.equal(result.segments[0].text, reply.split("] “").at(-1)!.slice(0, -1));
  }
  const captured =
    "The drawer's for the cart. Old handcart out back — one of the wheels has gone slack and the whole box rattles like a bucket of nails. My sister's apples need to get to the quay on market days, and she's been borrowing our uncle's big wagon to do it. That's a favor every single week. I'd rather she owed nobody.";
  const privateAim =
    "I would like to fix up the old handcart so my sister can get her apples to the quay on market days without having to borrow the big wagon from our uncle and owe him yet another favor.";
  assert.equal(captured.length, 311);
  const current = (words: string) =>
    decode("Mara: [wish h:7] “" + words + "”", true, 4) as { keep?: { text: string }[]; segments: { text: string }[] };
  for (const words of [captured.slice(0, 300), captured.slice(0, 301), captured, "苹".repeat(799) + " x!"]) {
    assert.equal(current(words).keep?.[0]?.text, words);
  }
  // A gesture between two quotes ends the explicitly named speech. The first
  // quote alone describes a problem. Neither the gesture nor the unlabelled
  // ending authorizes a journal entry. The second quote can stand on its own.
  const mixedWish =
    "Mara: [wish h:7] “The old handcart's been rotting by the shed since spring. My sister hauls her apples to the quay with our uncle's wagon, and every trip costs her a favor she'll be repaying at Christmas.” The sandpaper stops. She turns the drawer front to the lamp, checking the edge. “Cart's sound underneath. New axle pins, a wheel re-spoked, and she's got a cart of her own and no one to thank for it but a strange woman with sandpaper.”";
  const mixedResult = decode(mixedWish, true, 4);
  assert(mixedResult && !("keep" in mixedResult));
  const problem =
    "The old handcart's been rotting by the shed since spring. My sister hauls her apples to the quay with our uncle's wagon, and every trip costs her a favor she'll be repaying at Christmas.";
  const gesture = "The sandpaper stops. She turns the drawer front to the lamp, checking the edge.";
  const outcome =
    "Cart's sound underneath. New axle pins, a wheel re-spoked, and she's got a cart of her own and no one to thank for it but a strange woman with sandpaper.";
  assert.deepEqual(
    mixedResult.segments.map((s) => s.text),
    [problem, gesture + " “" + outcome + "”"],
  );
  const separate = decode(
    "Mara: “" + problem + "”\n\n" + gesture + "\n\nMara: [wish h:7] “" + outcome + "”",
    true,
    4,
  ) as { keep: { text: string }[] };
  assert.deepEqual(
    separate.keep.map((k) => k.text),
    [outcome],
  );
  const tooLarge = "苹".repeat(800) + " x!";
  assert.equal(current(tooLarge).segments[0].text, tooLarge);
  assert(!current(tooLarge).keep?.length);
  assert(!spokenGoal("Mara: [wish h:7] “" + captured + "”")?.keep?.length, "pending v3 still uses its original limit");
  const plain =
    "I've an old handcart out in the loft that my father built. I mean to have it rolling again before market day, so my sister can get her apples down to the quay without borrowing our uncle's wagon and owing him for the privilege.";
  const markedPlain = "Mara: [wish h:7] " + plain;
  assert.deepEqual(decode(markedPlain, true, 4), decode("Mara: [wish h:7] “" + plain + "”", true, 4));
  assert.equal(decode(markedPlain, true, 3), null);
  assert.equal(decode(markedPlain, false, 4), null);
  assert(!("keep" in decode(markedPlain.replace("Mara:", "Bryn:"), true, 4)!));
  for (const bad of [
    "Kit: I can help.",
    "A cart. “Stop.”",
    "A cart. [plan] Tomorrow.",
    "Private: A cart.",
    "| A separate summary",
    "Private line — I don't trust Robin.",
    "Private line - Keep this to yourself.",
    "An axle. *She waves.*",
    "“A wheel",
    "A cart. {hidden}",
    "A cart. «Help.»",
  ])
    assert.equal(decode("Mara: [wish h:7] " + bad, true, 4), null, bad);
  for (const mode of ["unmarked", "shared", "trimmed", "plain"] as const) {
    const line = mode === "plain" ? plain : captured;
    const sharing = mode === "shared" || mode === "plain";
    const sample = await packagedSceneServer({
      rawCompletion: true,
      configure(world, now) {
        retainNativeFact(
          world,
          { id: "cart", kind: "initialization", targetId: "mara", revision: 1, text: privateAim, witnesses: ["mara"] },
          now,
          { class: "desire", owner: continuityActor(world, "mara")!, current: true },
        );
      },
    });
    try {
      const fit = sample.model.fitContext;
      if (mode === "trimmed")
        sample.model.fitContext = (messages, options) => {
          const result = fit(messages, options);
          return messages.some((m) => m.content.includes(privateAim))
            ? { ...result, messages: [], trimmed: true }
            : result;
        };
      let sent = 0;
      sample.model.chatComplete = async (messages) => {
        const prompt = messages.map((m) => m.content).join("\n");
        const mark = /Mara: (\[wish h:\d+\])/.exec(prompt)?.[1];
        assert.equal(!!mark, mode !== "trimmed");
        assert.equal(prompt.includes(privateAim), !!mark);
        assert(!prompt.includes("[wish h:N]"));
        assert(prompt.includes("new goal put [wish]"));
        if (sent++) {
          assert(prompt.includes(line));
          assert.equal(prompt.includes('"mentionedToPlayer":true'), sharing);
          return { content: "Mara: “Wheel first.”", finishReason: "stop" };
        }
        return {
          content: "Mara: " + (sharing ? mark + " " : "") + (mode === "plain" ? line : "“" + line + "”"),
          finishReason: "stop",
        };
      };
      for (const [i, message] of [
        "Never mind. Mara, what are you hoping to get done before market day?",
        "Where do you start?",
      ].entries()) {
        const active = (await sample.app.inject("/api/villages/rooms/active")).json().session;
        const reply = await sample.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: active.id,
            mode: "chat",
            targetId: "",
            submissionId: "cart-" + i,
            expectedSceneRevision: active.sceneRevision,
            ...sceneChatDraft(JSON.stringify(message)),
          },
        });
        assert.equal(reply.statusCode, 200, reply.body.slice(0, 300));
        assert.equal(sent, i + 1);
        const world = fixtureVillageState(sample.records.get("villages-village").data, sample.records);
        assert.deepEqual(
          continuityWishes(world, "mara", false, world.foundedAt).map((w) => w.text),
          sharing ? [line] : [],
        );
        assert.deepEqual(
          continuityWishes(world, "mara", true, world.foundedAt).map((w) => w.text),
          [privateAim],
        );
        if (!i)
          for (const id of ["player", "mara"])
            assert.deepEqual(
              actorEpisodeView(
                world.episodes.records.at(-1)!,
                world.continuity,
                continuityActor(world, id)!,
                world.episodes,
              )?.segments.map((s) => s.text),
              [line],
            );
      }
    } finally {
      await sample.stop();
    }
  }
  const newAim = "I want to plant a pear tree this spring.";
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world, now) {
      retainNativeFact(
        world,
        { id: "fiddle", kind: "initialization", targetId: "mara", revision: 1, text: aim, witnesses: ["mara"] },
        now,
        { class: "desire", owner: continuityActor(world, "mara")!, current: true },
      );
    },
  });
  let calls = 0;
  const send = async (
    server: typeof host,
    line: string,
    notes: (ref: string) => unknown[],
    follow = false,
    expected = aim,
  ) => {
    const before = calls;
    server.model.chatComplete = async (messages) => {
      calls++;
      const prompt = messages.map((r) => r.content).join("\n");
      assert(!prompt.includes("[wish h:N]") && prompt.includes("Skip routine favors"));
      assert(prompt.includes("after the speaker’s colon, before the opening quote"));
      assert(!prompt.includes("Mara: [wish h:N]"), "An example speaker cannot own another resident's goal");
      assert(prompt.includes("one short spoken line"));
      assert(prompt.includes("the outcome and any conditions. Keep other remarks separate."));
      assert(!prompt.includes("sum up only"));
      if (follow) assert(prompt.includes('"mentionedToPlayer":true'));
      assert(!prompt.includes('"shared":"new"'));
      const ref = /"owner":"mara","ref":"(h:\d+)"/.exec(prompt)?.[1];
      assert(ref && prompt.includes(expected));
      assert(prompt.includes("a line of its own.\nMara: [wish " + ref + "] “…”"));
      if (expected === newAim) assert(prompt.includes('"aim":"' + newAim + '"'));
      if (follow) assert(prompt.includes(spoken), "the witnessed exchange survives reopening");
      const footer = notes(ref);
      return {
        content:
          line.replace("[wish ref", "[wish " + ref) +
          (footer.length ? "\n\n[memories]: " + JSON.stringify(footer) : ""),
        finishReason: "stop",
      };
    };
    const response = await server.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        mode: "chat",
        targetId: "",
        submissionId: "disclose-" + before,
        expectedSceneRevision: server.scene().sceneRevision,
        ...sceneChatDraft(
          expected === newAim ? "“Can you repeat that?”" : "“What do you want to do together this winter?”",
        ),
      },
    });
    assert.equal(response.statusCode, 200, response.body.slice(0, 300));
    assert.equal(calls, before + 1);
    assert(
      !response.body.includes("brother") && !response.body.includes("[memories]") && !response.body.includes("[wish"),
    );
    return fixtureVillageState(server.records.get("villages-village").data, server.records);
  };
  const known = (w: VillageState) => continuityWishes(w, "mara", false, w.foundedAt);
  try {
    await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    const speech = 'Mara: "' + spoken + '"';
    for (const [line, notes] of [
      [speech, []],
      ['Mara: [wish ref | 我害怕回家] "我们走吧。"', []],
      ['Mara: [wish ref | Learn the fiddle because my brother could never afford lessons] "Maybe someday."', []],
      ['Mara: [wish | I want to learn the fiddle because my brother could never afford lessons.] "Maybe someday."', []],
      [speech, [{ owner: "mara", shared: "new", quote: spoken }]],
      ['Mara: [wish h:9999 | Learn the fiddle] "' + spoken + '"', []],
      ['Mara: [wish | Learn fiddle] "' + spoken + '"\n\nMara: [wish | Another goal] "Another goal."', []],
      ['Mara: [plan] "Come by the mill after supper."\n\nName: [wish | Learn fiddle] "' + spoken + '"', []],
      ['Mara says, "' + spoken + '"', []],
    ] as const) {
      assert.deepEqual(known(await send(host, line, () => [...notes])), []);
    }
    const withheld = await send(host, mismatch, () => []);
    assert.deepEqual(known(withheld), []);
    const episodeWithDrawer = withheld.episodes.records.at(-1)!;
    for (const id of ["player", "mara"])
      assert.deepEqual(
        actorEpisodeView(
          episodeWithDrawer,
          withheld.continuity,
          continuityActor(withheld, id)!,
          withheld.episodes,
        )?.segments.map((s) => s.text),
        [drawer],
      );
    const condition = "I want to learn the fiddle. Only if you can teach me in private.";
    const isolated = await packagedSceneServer({ records: structuredClone(host.records), rawCompletion: true });
    try {
      await isolated.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      const shared = await send(
        isolated,
        "Mara: [wish ref] “" + condition + '”\n\nMara: [plan] "Come by the mill tomorrow."',
        () => [],
      );
      assert.deepEqual(
        known(shared).map((w) => w.text),
        [condition],
      );
      assert.deepEqual(
        continuityWishes(shared, "mara", true, shared.foundedAt).map((w) => w.text),
        [aim],
      );
    } finally {
      await isolated.stop();
    }
    const lines = ["I will carry two. Save me the crust.", "She steadies the loaves.", spoken, "We should get inside."];
    const world = await send(
      host,
      'Mara: "' + lines[0] + '"\n\n' + lines[1] + '\n\nMara [wish ref]: "' + spoken + '"\n\nMara: "' + lines[3] + '"',
      () => [{ owner: "mara", about: "player", perspective: "I trust their patience." }],
    );
    const owner = continuityWishes(world, "mara", true, world.foundedAt);
    assert.equal(owner.length, 1);
    assert.equal(owner[0].text, aim);
    assert.equal(owner[0].facts.length, 1);
    assert.equal(owner[0].status, "open");
    assert.deepEqual(
      known(world).map((row) => [row.wishId, row.text, row.status]),
      [[owner[0].wishId, goal, "open"]],
      JSON.stringify(host.scene().submissions.at(-1)?.acceptance),
    );
    assert(world.continuity.versions.some((v) => v.text === "I trust their patience."));
    const episode = world.episodes.records.find((e) => e.id === host.scene().submissions.at(-1)!.episodeId)!;
    assert.deepEqual(
      episode.segments.map((s) => s.content),
      lines,
    );
    for (const id of ["player", "mara"]) {
      const view = actorEpisodeView(episode, world.continuity, continuityActor(world, id)!, world.episodes);
      assert.deepEqual(
        view?.segments.map((s) => s.text),
        lines,
      );
    }
    const cold = await packagedSceneServer({ records: structuredClone(host.records), rawCompletion: true });
    try {
      await cold.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      for (const path of ["villagers/mara/wishes", "relationships"]) {
        const notebook = await cold.app.inject({ method: "GET", url: "/api/villages/" + path });
        assert.equal(notebook.statusCode, 200);
        assert(
          notebook.body.includes(goal) &&
            !notebook.body.includes("crust") &&
            !notebook.body.includes("brother") &&
            !notebook.body.includes("patience"),
        );
      }
      const clarified = "I want to learn the fiddle with you in December.";
      const again = await send(cold, "Mara: [wish ref | " + clarified + '] "' + clarified + '"', () => [], true);
      assert.deepEqual(
        known(again).map((w) => [w.wishId, w.text, w.facts.length]),
        [[owner[0].wishId, clarified, 2]],
      );
      assert.deepEqual(continuityWishes(again, "mara", true, again.foundedAt), owner);
      const next = await send(cold, 'Mara: "Thank you."\n\nMara: [wish] "' + newAim + '"', () => [], true);
      assert.deepEqual(
        known(next)
          .map((w) => w.text)
          .sort(),
        [clarified, newAim].sort(),
      );
      assert.deepEqual(
        continuityWishes(next, "mara", true, next.foundedAt)
          .map((w) => w.text)
          .sort(),
        [aim, newAim].sort(),
      );
      const updated = await send(cold, 'Mara: [wish ref] "A pear tree in the garden."', () => [], false, newAim);
      assert(known(updated).some((w) => w.text === "A pear tree in the garden."));
      const follow = await send(cold, 'Mara: "The pear tree."', () => [], false, newAim);
      assert.deepEqual(known(follow), known(updated));
    } finally {
      await cold.stop();
    }
  } finally {
    await host.stop();
  }
});

await runCase("gm-effects/wish-fit", async () => {
  for (const group of [false, true]) {
    const before: Buffer[] = [];
    for (const eligible of [false, true]) {
      const text = "I want to dance in this room.";
      const host = await packagedSceneServer({
        configure(world, now) {
          if (group)
            world.villagers.push({
              ...structuredClone(world.villagers[0]),
              characterId: "bryn",
              incarnation: "bryn:packaged",
              cardSnapshot: { ...world.villagers[0].cardSnapshot, id: "bryn", name: "Bryn" },
            });
          retainNativeFact(
            world,
            { id: "dance", kind: "initialization", targetId: "mara", revision: 1, text, witnesses: ["mara"] },
            now,
            { class: "desire", owner: continuityActor(world, "mara")!, current: true },
          );
          const version = world.continuity.versions.find((v) => v.text === text)!;
          version.wishDeed = true;
          version.wishPlace = { placeId: "mill", zoneId: eligible ? "common" : "exterior" };
        },
        configureScene(scene) {
          if (!group) return;
          scene.accompanying!.push({ characterId: "bryn", zoneId: "common" });
          scene.sceneAttendance!.occupants.push({
            characterId: "bryn",
            zoneId: "common",
            name: "Bryn",
            doing: "Listening",
          });
          scene.activeIds.push("bryn");
          scene.participants = scene.sceneAttendance!.occupants.slice();
        },
      });
      let calls = 0;
      try {
        host.model.chatComplete = async (messages: { role: string; content: string }[]) => {
          const packet = Buffer.from(JSON.stringify(messages.map(({ role, content }) => ({ role, content }))));
          assert.equal(packet.toString().includes(text), eligible, "only offer a Wish in the required room");
          if (!eligible) before.push(packet);
          else {
            const old = before[calls]!;
            let prefix = 0;
            while (prefix < old.length && old[prefix] === packet[prefix]) prefix++;
            console.log("Fitted Wish sizes", group, calls, old.length, packet.length, prefix);
            assert(packet.length > old.length && prefix > 0);
          }
          calls++;
          const ref = /"owner":"mara","ref":"(h:\d+)"/.exec(messages.map((m) => m.content).join("\n"))?.[1];
          const prompt = messages.map((m) => m.content).join("\n");
          assert.equal(prompt.includes("Mara: [wish " + ref + "]"), eligible);
          assert(!prompt.includes("Bryn: [wish h:"));
          // Reject a wrong owner and a stale alias, then accept a real public deed.
          const valid = group && calls === 2;
          const deed = valid ? "Mara dances across the room." : "Mara taps her foot.";
          return {
            content:
              "[action mara]: " +
              deed +
              (eligible
                ? "\n\n[memories]: " +
                  JSON.stringify([
                    {
                      owner: group && !valid ? "bryn" : "mara",
                      fulfilled: group ? ref : "h:9999",
                      by: "mara",
                      via: "deed",
                    },
                  ])
                : ""),
            finishReason: "stop",
          };
        };
        const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
        assert.equal(active.statusCode, 200, active.body.slice(0, 300));
        for (const i of [0, 1]) {
          const reply = await host.app.inject({
            method: "POST",
            url: "/api/villages/rooms/turn",
            payload: {
              sessionId: "browser",
              mode: "chat",
              targetId: "",
              submissionId: "wish-fit-" + i,
              expectedSceneRevision: host.scene().sceneRevision,
              ...sceneChatDraft(i ? "“Another step?”" : "“How is the music?”"),
            },
          });
          assert.equal(reply.statusCode, 200, JSON.stringify([group, eligible, i, calls, reply.body.slice(0, 300)]));
        }
        assert.equal(calls, 2);
        const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
        assert.equal(
          continuityWishes(world, "mara", true, world.foundedAt)[0].status,
          group && eligible ? "fulfilled" : "open",
        );
        assert(!JSON.stringify(host.scene().lines).includes(text));
        assert.equal(
          world.continuity.versions.filter((v) => v.closed && v.text === text).length,
          Number(group && eligible),
        );
        assert.deepEqual(continuityWishes(world, "mara", false, world.foundedAt), []);
        if (group) assert(!continuityWishes(world, "bryn", true, world.foundedAt).length);
      } finally {
        await host.stop();
      }
    }
  }
});

for (const scenario of scenarios)
  await runCase("gm-effects/" + scenario, async () => {
    const leave = scenario === "empty-leave",
      held = scenario === "past-appointment" || scenario === "circumstance";
    const spoken = scenario === "wish-speech" || scenario === "wish-whisper";
    const paired = scenario === "wish-pair" || scenario === "wish-incomplete";
    const claim = scenario === "wish-claim" || scenario === "wish-report" || scenario === "wish-incomplete";
    const direct = spoken || claim || scenario === "wish-deed" || paired;
    const host = await packagedSceneServer({
      configure(world, now) {
        if (scenario === "npc")
          world.worldPlaces.npcs["npc:nell"] = {
            id: "npc:nell",
            revision: 1,
            name: "Nell",
            label: "Courier",
            characterization: "A cheerful courier who collects leaves.",
            facts: [],
            associations: [{ placeId: world.venues[0].id, role: "Courier" }],
            availability: "",
            disabled: false,
            source: "fixture",
            updatedAt: new Date(now).toISOString(),
          };
        if (scenario === "capacity")
          world.villagers = ["mara", "bryn", "cora", "dev", "eli"].map((characterId) => ({
            ...structuredClone(world.villagers[0]),
            characterId,
            incarnation: characterId + ":packaged",
            cardSnapshot: { ...world.villagers[0].cardSnapshot, id: characterId, name: characterId },
          }));
        const retain = (id: string, text: string, kind: "desire" | "perspective") =>
          retainNativeFact(
            world,
            {
              id,
              kind: "initialization",
              targetId: "mara",
              revision: 1,
              text,
              witnesses: ["mara"],
            },
            now,
            {
              class: kind,
              owner: continuityActor(world, "mara")!,
              current: true,
              ...(kind === "perspective" ? { about: ["player"] } : {}),
            },
          );
        if (scenario === "wish") retain("recipe", "I want to share my complete leek-soup recipe.", "desire");
        if (direct && !spoken) {
          const text = paired
            ? "I want to eat a giant cheesecake when Player gives the signal."
            : "I want to eat a giant cheesecake.";
          retain("cake", text, "desire");
          const saved = world.continuity.versions.find((v) => v.text === text)!;
          saved.wishDeed = true;
          if (paired) saved.wishPartner = { id: "player", incarnation: continuityActor(world, "player")!.incarnation };
        }
        if (spoken) retain("recipe", "I want to share my complete leek-soup recipe.", "desire");
        if (scenario === "wish-speech") {
          retain("piano", "I want to learn piano.", "desire");
          retain("harvest", "I want to harvest apples.", "desire");
        }
        if (scenario === "relationship") {
          retain("connection", "I count Player as a friend.", "perspective");
          retain("stance", "I feel wary around Player.", "perspective");
          retain("concern", "I remain concerned about our earlier disagreement.", "perspective");
        }
        if (scenario === "circumstance") {
          world.backgroundPace = "balanced";
          for (const zone of world.venues[0].zones!) zone.description = "A wooden sign hangs beside the doorway.";
          ensureNarrative(world, now);
        }
      },
      configureScene(scene, world) {
        if (scenario === "circumstance") {
          scene.zoneId = admitNarrative(world, world.foundedAt, "fixture-selection")!.targets[0]!.zoneId;
          scene.accompanying![0].zoneId = scene.zoneId;
          scene.sceneAttendance!.occupants[0].zoneId = scene.zoneId;
        }
        if (scenario !== "capacity") return;
        scene.accompanying = ["mara", "bryn", "cora", "dev", "eli"].map((characterId, index) => ({
          characterId,
          zoneId: index < 2 ? "common" : "exterior",
        }));
        scene.sceneAttendance!.occupants = scene.accompanying.map(({ characterId, zoneId }) => ({
          characterId,
          zoneId,
          name: characterId,
          doing: "Listening",
        }));
        scene.activeIds = ["mara", "bryn"];
        scene.participants = scene.sceneAttendance!.occupants.slice(0, 2);
      },
    });
    let calls = 0,
      raw: any;
    host.model.chatComplete = async (messages: { content: string }[]) => {
      calls++;
      if (direct) {
        const input = messages.map((m) => m.content).join("\n");
        if (scenario === "wish-speech") {
          assert(!input.includes("learn piano") && !input.includes("harvest apples"));
          if (calls === 1) assert(input.includes("complete leek-soup recipe"));
        }
        if (calls > 1) {
          assert.equal(input.includes("Private Wishes for each owner alone"), claim);
          assert.equal(input.includes("cheesecake") || input.includes("leeks"), scenario !== "wish-whisper", scenario);
          return { content: "Mara: “Good evening.”", finishReason: "stop" };
        }
        const ref = /"owner":"mara","ref":"(h:\d+)"/.exec(input)?.[1];
        const prose =
          paired || scenario === "wish-deed"
            ? "[action mara]: Mara eats the whole giant cheesecake."
            : spoken
              ? "Mara: “Simmer leeks, potatoes and broth together. That’s my whole recipe.”"
              : "Mara: “I ate a giant cheesecake last year.”";
        assert(ref, "ordinary Send should fit the current Wish");
        return {
          content:
            prose +
            "\n\n[memories]: " +
            JSON.stringify([
              {
                owner: "mara",
                fulfilled: ref,
                by: "mara",
                ...(scenario === "wish-pair" && { also: { by: "player", via: "words" } }),
                via: spoken || scenario === "wish-report" ? "words" : "deed",
              },
            ]),
          finishReason: "stop",
        };
      }
      if (scenario === "npc")
        raw = {
          segments: [
            {
              id: "arrival",
              kind: "narration",
              text: "A courier enters and introduces herself as Nell.",
              requires: ["arrive"],
            },
            { id: "leaves", kind: "dialogue", speakerId: "new:nell", text: "I enjoy collecting pressed leaves." },
          ],
          commands: [
            {
              id: "arrive",
              type: "npc.admit",
              at: "arrival",
              localKey: "new:nell",
              existingId: "npc:nell",
              source: [seen("arrival")],
            },
          ],
          keep: [
            {
              id: "hobby",
              for: ["mara", "player", "new:nell"],
              class: "information",
              about: ["new:nell"],
              text: "Nell says she enjoys collecting pressed leaves.",
              source: ["leaves"],
            },
          ],
        };
      else if (scenario === "wish" || scenario === "wish-new") {
        const desire = scenario === "wish" ? supplied(messages).find((row) => row.class === "desire") : undefined;
        if (scenario === "wish") assert.match(desire?.id ?? "", /^h:\d+$/, "the saved update uses a fitted short ID");
        raw = {
          segments: [
            said(
              "I've wanted to share my recipe with you. My leek soup uses leeks, potatoes and broth, simmered until tender. That's the complete recipe.",
            ),
          ],
          keep: [
            {
              id: "recipe",
              for: scenario === "wish" ? ["mara"] : ["mara", "player"],
              owner: "mara",
              class: "desire",
              ...(desire ? { replace: desire.id } : {}),
              text: "I wanted to share my complete leek-soup recipe with Player and have now shared it.",
              retire: "fulfilled",
              current: false,
              source: ["said"],
            },
          ],
        };
      } else if (scenario === "relationship") {
        const stance = supplied(messages).find((row) => row.text === "I feel wary around Player.");
        assert(stance, "the changed stance is actually fitted");
        raw = {
          segments: [said("Thank you for hearing me. I feel more at ease.")],
          keep: [
            {
              id: "stance",
              for: ["mara"],
              replace: stance.id,
              text: "I feel more at ease with Player after being heard.",
              current: true,
              source: ["said"],
            },
          ],
        };
      } else if (scenario === "capacity") {
        assert(!messages.some((message) => message.content.includes("Resident routes")));
        return { content: "Mara glances at Bryn. “There’s only room for one of us out there.”", finishReason: "stop" };
      } else if (scenario === "past-appointment")
        raw = {
          beats: [
            {
              who: "mara",
              parts: [
                {
                  words: "Meet me yesterday at 19:30.",
                  choice: "appointment",
                  terms: {
                    activity: "Meet",
                    time: { date: "2001-01-01", startMinute: 1170, endMinute: 1200, destination: 1 },
                  },
                },
              ],
            },
          ],
        };
      else if (scenario === "circumstance")
        raw = {
          segments: [{ id: "event", kind: "narration", text: "A gust rattles the wooden sign.", requires: ["sign"] }],
          commands: [
            {
              id: "sign",
              type: "circumstance",
              at: "event",
              situation: { title: "Rattling sign", summary: "The sign rattles in the breeze." },
              conditions: [
                {
                  observation: "The wooden sign rattles in the breeze.",
                  restriction: "none",
                  remedy: "Secure the bracket.",
                  durationMinutes: 10,
                },
              ],
              source: [seen("event")],
            },
          ],
        };
      else raw = { segments: [said("Good evening. Take care.")] };
      return { content: JSON.stringify(raw), finishReason: "stop", usage: { inputTokens: 10, outputTokens: 10 } };
    };
    try {
      const before = fixtureVillageState(host.records.get("villages-village").data, host.records);
      const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(active.statusCode, 200, active.body);
      const payload = {
        sessionId: "browser",
        submissionId: "b1111111-1111-4111-8111-111111111111",
        ...(leave
          ? { message: "" }
          : scenario === "npc"
            ? { message: "I approach the courier.", sceneAction: { kind: "approach" } }
            : ["wish", "wish-new", "relationship"].includes(scenario)
              ? {
                  message: "I try to prepare the table for a meal.",
                  sceneAction: { kind: "room", operation: "change" },
                }
              : sceneChatDraft(
                  scenario === "wish-speech"
                    ? "“Would you share your leek-soup recipe?”"
                    : paired
                      ? "“Go! That is the signal.”"
                      : direct
                        ? "“How is the dessert?”"
                        : scenario === "relationship"
                          ? "How do you feel around Player?"
                          : scenario === "capacity"
                            ? "Mara and Bryn, come outside now."
                            : "Hello.",
                )),
        mode: leave ? "leave" : "chat",
        targetId: "",
        expectedSceneRevision: host.scene().sceneRevision,
        ...(scenario === "wish-whisper" ? { targetId: "mara", sceneAction: { kind: "whisper", actorId: "mara" } } : {}),
      };
      const url = leave ? "/api/villages/rooms/leave" : "/api/villages/rooms/turn";
      const response = await host.app.inject({ method: "POST", url, payload });
      if (held) assert(response.statusCode >= 400, scenario + ": " + response.body.slice(0, 300));
      else assert.equal(response.statusCode, 200, scenario + ": " + response.body);
      assert.equal(calls, 1, "one GM purchase for the whole exchange");
      const world = await createVillageRepository(() => host.documents as any).readAuthority({ memories: true }),
        scene = host.scene(),
        turn = scene.submissions.at(-1)!;
      if (held) {
        const operation = await host.app.inject({
          method: "GET",
          url: "/api/villages/rooms/browser/operations/" + payload.submissionId,
        });
        assert.equal(operation.statusCode, 200, operation.body);
        assert.equal(operation.json().operation.input.message, payload.message);
        assert(!turn || turn.acceptance.status === "held");
        assert.equal(
          scene.lines.filter((line) => line.role === "assistant").length,
          0,
          "failed assertions never become displayed fiction",
        );
        assert.equal(world.episodes.records.filter((episode) => episode.sceneId === "browser").length, 0);
        assert.equal(response.statusCode, 502);
        assert(response.json().sceneFailure || turn?.progressError);
      } else {
        assert.equal(turn.acceptance.status, "applied");
        const episode = world.episodes.records.find((row) => row.id === turn.episodeId)!;
        assert(episode, "the public reply has its canonical accepted Episode");
        if (scenario === "capacity") {
          for (const actor of ["mara", "bryn"])
            assert.equal(scene.accompanying!.find((row) => row.characterId === actor)!.zoneId, "common");
          assert.equal(episode.commandReceipts.filter((r) => r.movement).length, 0);
          assert.deepEqual(turn.acceptance.rejected, []);
        }
        if (leave) {
          assert.equal(scene.status, "closed");
          const selected = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
          assert.equal(selected.json().session, null);
        }
        if (scenario === "npc") {
          const npc = Object.values(world.worldPlaces.npcs).find((row) => row.name === "Nell")!;
          assert(npc);
          const firstContact = actorEpisodeView(
            episode,
            world.continuity,
            continuityActor(world, npc.id)!,
            world.episodes,
          );
          assert.deepEqual(firstContact?.input, []);
          assert(episode.segments.some((line) => line.speakerId === npc.id));
          for (const id of ["mara", "player", npc.id])
            assert.equal(
              views(world, id).filter((row) => row.version.text === "I enjoy collecting pressed leaves.").length,
              1,
            );
          assert(!views(world, npc.id).some((row) => row.version.text.includes("important letter")));
          assert(
            !JSON.stringify(world.continuity).includes("new:nell"),
            "provisional references never enter canonical knowledge",
          );
        }
        if (direct) {
          const goals = continuityWishes(world, "mara", true, world.foundedAt);
          const goal = goals.find((g) =>
            world.continuity.versions.some(
              (v) => v.rootId === g.wishId && (v.text.includes("leek-soup") || v.text.includes("cheesecake")),
            ),
          )!;
          if (scenario === "wish-speech") assert.equal(goals.filter((g) => g.status === "open").length, 2);
          assert.equal(goal.status, claim ? "open" : "fulfilled", JSON.stringify(episode.rejectedEffects));
          assert.deepEqual(continuityWishes(world, "mara", false, world.foundedAt), []);
          assert(!JSON.stringify(episode.segments).includes("fulfilled"));
          assert.equal(episode.segments.filter((l) => l.role === "assistant").length, 1);
        }
        if (scenario === "wish" || scenario === "wish-new") {
          const wishes = continuityWishes(world, "mara", true, world.foundedAt);
          assert.equal(wishes.length, 1);
          assert.equal(wishes[0].status, "fulfilled");
          const root = world.continuity.records.find((record) => record.id === wishes[0].wishId)!;
          if (scenario === "wish")
            assert.equal(
              world.continuity.versions.findLast((v) => v.rootId === root.id)?.text,
              "I want to share my complete leek-soup recipe.",
            );
          assert(
            !views(world, "mara").some((row) => row.id === root.id && row.current && continuityGuidesHolder(row)),
            "fulfilled desires never remain in the standing initiative lane",
          );
          if (scenario === "wish-new") {
            const versions = world.continuity.versions.filter((version) => version.rootId === root.id);
            assert.equal(versions.length, 2, "a fresh completed meaning has one final version per knower");
            assert.equal(Object.keys(root.heads).length, 2);
            for (const version of versions) {
              assert.equal(version.closed?.reason, "fulfilled");
              assert.equal(version.sources.length, 1);
              assert.equal(version.sources[0].excerpt, raw.segments[0].text);
              assert.equal(version.sources[0].unitId, episode.segments[0].id);
            }
            assert.equal(continuityWishes(world, "mara", false, world.foundedAt)[0].status, "fulfilled");
          }
        }
        if (scenario === "relationship") {
          assert(
            views(world, "mara").some((row) => row.version.text === "Thank you for hearing me. I feel more at ease."),
          );
          for (const text of ["I count Player as a friend.", "I remain concerned about our earlier disagreement."]) {
            assert.equal(
              views(world, "mara").find((row) => row.version.text === text)!.version.id,
              views(before, "mara").find((row) => row.version.text === text)!.version.id,
              "a stance change preserves unrelated complete meanings",
            );
          }
        }
      }
      const replay = await host.app.inject({
        method: "POST",
        url,
        payload: { ...payload, ...(held ? { retryOfAttemptId: scene.operation?.attemptId } : {}) },
      });
      if (held) assert(replay.statusCode >= 400, replay.body);
      else assert.equal(replay.statusCode, 200, replay.body);
      assert.equal(calls, 1, "replay never purchases another response");
      const cold = await createVillageRepository(() => host.documents as any).readAuthority({ memories: true });
      assert.deepEqual(cold.continuity, world.continuity, "replay neither duplicates nor changes common versions");
      assert.deepEqual(cold.episodes, world.episodes);
      if (direct) {
        const again = await host.app.inject({
          method: "POST",
          url,
          payload: {
            ...payload,
            sceneAction: undefined,
            targetId: "",
            ...sceneChatDraft("“And then?”"),
            submissionId: "b2111111-1111-4111-8111-111111111111",
            expectedSceneRevision: scene.sceneRevision,
          },
        });
        assert.equal(again.statusCode, 200, again.body);
        assert.equal(calls, 2);
      }
    } finally {
      await host.stop();
    }
  });

await runCase("gm-effects/room-appearance", async () => {
  const host = await packagedSceneServer({
    configure(world) {
      world.automaticZonePictures = true;
      const venue = world.venues[0];
      const zone = venue.zones!.find((zone) => zone.id === "common")!;
      zone.dayNight = false;
      zone.image = { id: "old-art", ref: "global-gallery:old-art", url: "/old-art.png" };
      zone.picture = { base: zone.image, daylight: true, context: zoneAppearanceContext(zone.description, venue.form) };
    },
  });
  try {
    const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(active.statusCode, 200, active.body);
    const read = () => createVillageRepository(() => host.documents as any).readAuthority({ memories: true });
    const before = await read();
    const holder = { kind: "room" as const, placeId: "mill", zoneId: "common" };
    const prior = currentRoomViews(before, holder, before.foundedAt)[0];
    const visible = "The wooden bench now faces the window.";
    const temporary = "An independent bright patch from a lantern falls on the floor.";
    const secret = "A violet envelope is hidden beneath the bench.";
    let reply: unknown;
    host.model.chatComplete = async () => ({
      content: JSON.stringify(reply),
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 10 },
    });
    const send = async (
      submissionId: string,
      message: string,
      action?: { kind: "room"; operation: "change"; target?: string },
      status = 200,
    ) => {
      const result = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId,
          ...(action ? { message, sceneAction: action } : sceneChatDraft(message)),
          mode: "chat",
          targetId: "",
          expectedSceneRevision: host.scene().sceneRevision,
        },
      });
      assert.equal(result.statusCode, status, result.body);
    };
    const roomOptions = await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/room-actions" });
    assert.equal(roomOptions.statusCode, 200, roomOptions.body);
    const target = roomOptions.json().details.find((row: { text: string }) => row.text === prior.version.text)?.id;
    assert(target);
    reply = { beats: [{ parts: [{ room: visible, replace: prior.id }] }] };
    await send("a1111111-1111-4111-8111-111111111111", "I turn the bench toward the window.", {
      kind: "room",
      operation: "change",
      target,
    });
    reply = { beats: [{ parts: [{ room: temporary, expiresInMinutes: 60 }] }] };
    await send("a1111112-1111-4111-8111-111111111111", "I light a lantern.", { kind: "room", operation: "change" });
    const edited = await read();
    const acceptedAt = edited.episodes.records.at(-1)!.capturedAt;
    const description = visible + "\n\n" + temporary;
    assert.equal(observableRoomDescription(edited, "mill", "common", acceptedAt), description);
    assert.equal(
      observableRoomDescription(edited, "mill", "common", new Date(Date.parse(acceptedAt) + 3600000).toISOString()),
      visible,
      "an independent temporary entry expires without restoring earlier prose",
    );
    const inspect = async () => {
      const snapshot = await host.app.inject({ method: "GET", url: "/api/villages" });
      assert.equal(snapshot.statusCode, 200, snapshot.body);
      const body = snapshot.json();
      for (const venue of [body.settings.venues[0], body.sceneVenue.venue]) {
        const zone = venue.zones.find((zone: { id: string }) => zone.id === "common");
        assert.equal(zone.description, description);
        assert.equal(zone.pictureOutdated, true, "Only known appearance makes existing artwork stale");
      }
      assert.doesNotMatch(JSON.stringify(body.settings.venues), /violet envelope|bench stands against/);
      return (await read()).venues[0].zones!.find((zone) => zone.id === "common")!.observed!.context;
    };
    const observed = await inspect();
    reply = {
      beats: [{ parts: [{ room: secret, hidden: true }] }],
    };
    await send("a2222222-2222-4222-8222-222222222222", "I hide the envelope under the bench.", undefined, 502);
    assert.equal(await inspect(), observed, "concealed-only changes leave observable appearance unchanged");
    const cold = await read();
    assert(!currentRoomViews(cold, holder, acceptedAt).some(({ version }) => version.text === secret));
    assert.equal(cold.zonePictureBudget?.used ?? 0, 0);
    assert.equal(cold.venues[0].zones!.find((zone) => zone.id === "common")!.image?.id, "old-art");

    const readVillageState = async () => structuredClone(cold);
    const mutateVillageState = async (update: (state: VillageState) => unknown) => {
      await update(cold);
      return structuredClone(cold);
    };
    const buildVillageSnapshot = async () => ({}) as never;
    const commands = createVenueCommands({
      readVillageState,
      mutateVillageState,
      buildVillageSnapshot,
      withSceneNavigation: (operation) => operation(),
      sceneQueries: () => ({ activeVenueSession: async () => null }),
    });
    const prompts: string[] = [];
    const images = createLocationImages({
      readVillageState,
      mutateVillageState,
      buildVillageSnapshot,
      canGenerateZonePicture: async () => true,
      assertVenueImageAccess: commands.assertVenueImageAccess,
      setVillageVenueImage: commands.setVillageVenueImage,
      readVillageImageLore: async () => "",
      generateVillageImage: async ({ prompt, beforeDispatch }) => {
        await beforeDispatch?.();
        prompts.push(prompt);
        return { bytes: Buffer.from("fixture"), mime: "image/png", base64: "" };
      },
      uploadVillageGalleryImage: async () => ({ id: "new-art", ref: "global-gallery:new-art", url: "/new-art.png" }),
      decodeImageDataUrl: () => {
        throw new Error("Unexpected reference upload");
      },
      villagesLogger: () => ({ warn() {} }),
    });
    await images.generateVillageLocationImage("mill", "common");
    assert.equal(prompts.length, 1);
    assert(prompts[0].includes(visible) && prompts[0].includes(temporary));
    assert.doesNotMatch(prompts[0], /violet envelope|bench stands against/);
    const pictured = cold.venues[0].zones!.find((zone) => zone.id === "common")!;
    assert.equal(pictured.picture?.context, observed);
    assert.equal(pictured.image?.id, "new-art");
  } finally {
    await host.stop();
  }
});
