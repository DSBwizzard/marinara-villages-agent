import { archivedSceneCapture, replayArchivedScene } from "./helpers/archived-scene.fixture.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { readAcceptedEpisode } from "../packages/villages/src/server/domain/decoding/episode-codec.js";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { publicSceneLiveReply } from "../packages/villages/src/server/domain/rules/scene-public.js";
import { sceneReadingSteps } from "../packages/villages/src/client/features/scenes/scene-dialogue.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { generationActorViews } from "../packages/villages/src/server/domain/rules/continuity-retrieval.js";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { configureSceneCostWorld } from "./fixtures/scene-cost.fixture.js";
import { fixture as residentWorldFixture } from "./fixtures/villages-resident-world.fixture.js";

const host = await packagedSceneServer({
  rawCompletion: true,
  configure(world, now) {
    configureSceneCostWorld(world, now, "invitation");
    world.maps = structuredClone(residentWorldFixture().state().maps);
    world.venues[0].presentation.mapId = world.maps[0].id;
    world.spontaneousEvents = false;
    world.venues[0].access!.managerIds = ["mara"];
  },
});
const repo = createVillageRepository(() => host.documents as never);
const world = () => repo.readAuthority({ memories: true });
async function send(
  input: string,
  beats:
    | { who?: string | object; cross?: number; parts: object[] }[]
    | ((prompt: string) => { who?: string; parts: object[] }[]),
  expectedStatus: "published" | "held" | "partial" = "published",
  memories?: object[],
  frame?: (scene: string) => string,
  approach: boolean | "visit" = false,
) {
  let calls = 0;
  let prompt = "";
  host.model.chatComplete = async (messages) => {
    calls++;
    prompt = messages.map((m) => m.content).join("\n");
    const scene = JSON.stringify({
      beats: typeof beats === "function" ? beats(prompt) : beats,
      ...(memories && { memories }),
    });
    return { content: frame ? frame(scene) : scene, finishReason: "stop" };
  };
  const current = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
  assert.equal(current.statusCode, 200, current.body);
  const submissionId = randomUUID();
  const res = await host.app.inject({
    method: "POST",
    url: "/api/villages/rooms/turn",
    payload: {
      mode: "chat",
      sessionId: "browser",
      submissionId,
      expectedSceneRevision: host.scene().sceneRevision,
      ...(approach === "visit"
        ? {
            message: input,
            targetId: "mara",
            accessRequest: { actorId: "mara", venueId: "mill", zoneId: "workshop", duration: "visit" },
          }
        : {
            message: input,
            targetId: "",
            sceneAction: approach ? { kind: "approach" } : { kind: "room", operation: "change" },
          }),
    },
  });
  assert.equal(calls, 1, res.body);
  assert(prompt.includes(approach === "visit" ? "[grant access]" : approach ? '{"scene":[' : "[room]"));
  const episode = (await world()).episodes.records.find((e) => e.submissionId === submissionId);
  if (expectedStatus !== "held") {
    assert.equal(res.statusCode, 200, res.body);
    assert(episode);
    assert.equal(episode.rejectedEffects?.length ?? 0, expectedStatus === "partial" ? 1 : 0);
  } else {
    assert(res.statusCode >= 400, res.body);
    assert(!episode);
  }
  return { episode, prompt };
}
try {
  // Recovery rules apply only to requests that captured the earlier flat writer.
  await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
  const oldWorld = structuredClone(await world()),
    prior = host.scene();
  function archived(input: string, content: string) {
    const id = randomUUID(),
      capture = archivedSceneCapture(oldWorld, prior, input, id);
    return replayArchivedScene(oldWorld, prior, capture, id, content);
  }
  const recovered = archived(
    '"Tell me quietly."',
    JSON.stringify({
      scene: [
        { kind: "narration", text: "A pause seems to last a lifetime." },
        { kind: "spoken", who: "mara", text: "I heard you." },
        { kind: "dialogue", text: "The wheel is running." },
      ],
    }) + '\n{"memories":[]}',
  );
  assert.deepEqual(
    recovered.episode.segments.map(({ content, speakerId }) => [content, speakerId]),
    [
      ["A pause seems to last a lifetime.", "__venue_scene__"],
      ["I heard you.", "mara"],
      ["The wheel is running.", "mara"],
    ],
  );
  assert(recovered.episode.segments[0].narratorOnly);
  assert.deepEqual(recovered.episode.segments[0].heardBy, ["player"]);
  const echo = archived(
    '"The red key is called Larkspur."',
    JSON.stringify({
      scene: [
        { witnessedWords: { ref: "h:29.5" }, source: { spoken: 1 } },
        { kind: "speech", text: "Larkspur. You named the key.", witnessedWords: { ref: "e21.1" } },
      ],
    }),
  ).episode;
  assert.deepEqual(
    echo.segments.map((s) => [s.speakerId, s.content]),
    [["mara", "Larkspur. You named the key."]],
  );
  assert.deepEqual(echo.commandReceipts, []);
  for (const actor of ["mara", "player"]) {
    const view = actorEpisodeView(echo, oldWorld.continuity, continuityActor(oldWorld, actor)!, oldWorld.episodes);
    assert(view?.segments.some((row) => row.text === "Larkspur. You named the key."));
  }
  for (const unsafe of [
    { witnessedWords: { ref: "h:29.5", by: ["player"] } },
    { witnessedWords: { ref: "h:29.5" }, source: { spoken: 1, act: "accept" } },
    { kind: "speech", who: "mara", text: "I agree.", witnessedWords: { ref: "h:29.5" }, choice: 1 },
    { kind: "visible", text: "She steps out.", choices: [{ id: 1 }, { id: 2 }] },
  ]) {
    await send('"What now?"', [], "held", undefined, () =>
      JSON.stringify({ scene: [{ kind: "speech", who: "mara", text: "Tea?" }, unsafe] }),
    );
  }
  for (const tail of ['{"memories":[],"memories":[]}', '{"memories":[]}{}', '{"commands":[]}']) {
    await send(
      '"What now?"',
      [],
      "held",
      undefined,
      () => '{"scene":[{"kind":"speech","who":"mara","text":"Tea."}]}' + tail,
    );
  }
  const wording = "You can look after the mill.";
  const plain = await send('"How is the old place?"', [
    {
      who: "Mara",
      parts: [
        { words: wording },
        { visible: "She sets a cup down. She pauses." },
        { words: "Tea?" },
        { private: "There is something wistful about the sound." },
      ],
    },
  ]);
  assert.deepEqual(plain.episode!.commandReceipts, []);
  const liveSteps = () => {
    const live = publicSceneLiveReply(host.scene());
    return sceneReadingSteps(live.lines, live.id).map((step) => step.text);
  };
  assert.deepEqual(liveSteps(), [
    "“" + wording + "” She sets a cup down. She pauses.",
    "Tea?",
    "There is something wistful about the sound.",
  ]);
  const paced = await send('"And then?"', [
    { who: "Mara", parts: [{ words: wording }] },
    { who: "mara", parts: [{ visible: "She sets a cup down.\r\n \r\nShe pauses." }] },
    { who: "Mara", parts: [{ words: "Tea?" }, { private: "There is something wistful about the sound." }] },
  ]);
  assert.deepEqual(liveSteps(), [
    "“" + wording + "” She sets a cup down.",
    "She pauses.",
    "Tea?",
    "There is something wistful about the sound.",
  ]);
  const evidence = (episode: NonNullable<typeof plain.episode>) =>
    episode.segments.map(({ kind, speakerId, performedBy, content, heardBy, narratorOnly }) => ({
      kind,
      speakerId,
      performedBy,
      content,
      heardBy,
      narratorOnly,
    }));
  assert.deepEqual(evidence(paced.episode!), evidence(plain.episode!));
  assert.deepEqual(paced.episode!.commandReceipts, plain.episode!.commandReceipts);
  const remembered = paced.prompt
    .split("\n")
    .filter((line) => line.startsWith('{"interaction":'))
    .flatMap((line) => {
      const { historyLines, pastDialogue } = JSON.parse(line).interaction;
      return historyLines ?? pastDialogue.map(([kind, who, text]: string[]) => ({ kind, who, text }));
    });
  assert(
    paced.prompt.includes("[action mara]: She sets a cup down. She pauses.") ||
      remembered.some((line) => line.text === "She sets a cup down. She pauses." && line.who === "mara"),
  );
  assert(remembered.every((line) => line.kind !== "speech" || !line.performedBy));
  assert((await world()).venues[0].access!.managerIds.includes("mara"));
  const speech = {
    kind: "speech",
    who: "mara",
    text: "Tea is ready.",
    expression: "smile",
    look: { target: "player" },
  };
  const gesture = {
    kind: "visible",
    who: "mara",
    text: "She sets the cup down.",
    staging: [{ characterId: "absent", expression: "smile" }],
  };
  const decorated = await send('"Is it ready?"', [], "published", undefined, () =>
    JSON.stringify({ scene: [speech, gesture] }),
  );
  assert.deepEqual(
    decorated.episode!.segments.map((s) => s.content),
    [speech.text, gesture.text],
  );
  assert.deepEqual(decorated.episode!.commandReceipts, []);
  const savedCues = () =>
    publicSceneLiveReply(host.scene())
      .lines.filter((line) => line.content === speech.text || line.content === gesture.text)
      .slice(-2)
      .map((line) => ({ text: line.content, staging: line.staging ?? [] }));
  const decoratedCues = savedCues();
  assert.deepEqual(
    decoratedCues.map((line) => line.text),
    [speech.text, gesture.text],
  );
  await send('"Is it ready?"', [], "published", undefined, () =>
    JSON.stringify({
      scene: [speech, gesture].map(({ kind, who, text }) => ({ kind, who, text })),
    }),
  );
  assert.deepEqual(decoratedCues, savedCues(), "Loose hints have no effect on saved sprite playback.");

  for (const bad of [
    { who: "absent" },
    { choice: "unlisted" },
    { private: "unbound text" },
    { booking: { time: 720 } },
  ]) {
    await send('"What else?"', [], "held", undefined, () => JSON.stringify({ scene: [{ ...speech, ...bad }] }));
  }
  for (const who of [undefined, null, "", { id: "mara" }]) {
    await send(
      '"Can I go in?"',
      [{ parts: [{ choice: "agree" }] }],
      "held",
      undefined,
      (scene) =>
        JSON.stringify({
          scene: [{ kind: "speech", text: "Of course.", who, choice: JSON.parse(scene).beats[0].parts[0].choice }],
        }),
      "visit",
    );
    assert(!(await world()).venues[0].access!.permissions.some((p) => p.zoneId === "workshop"));
  }
  for (const invalid of [
    "[grant access] Yes. [keep closed] Wait.",
    "[grant access] <aside>Maybe.</aside>",
    "[grant access]   ",
    "[move together] Yes.",
    "[agree] Yes.",
  ]) {
    await send('"May I enter?"', [], "held", undefined, () => invalid, "visit");
    assert(!(await world()).venues[0].access!.permissions.some((p) => p.zoneId === "workshop"));
  }
  const invite = await send(
    '"Shall we?"',
    [],
    "published",
    undefined,
    () => "[grant access] Of course.\n\nCome in.",
    "visit",
  );
  assert(invite.prompt.includes("Workshop"));
  const access = (await world()).venues[0].access!.permissions;
  assert(!access.some((p) => p.zoneId === "workshop"));
  assert(invite.episode!.segments.some((s) => s.kind === "narration" && s.content.includes("Of course.")));
  assert.deepEqual(invite.episode!.commandReceipts, []);
  const url = "/api/villages/rooms/browser/offers";
  const permission = (await host.app.inject({ method: "GET", url }))
    .json()
    .offers.find((row: { permission?: true }) => row.permission);
  assert(permission);
  const approved = await host.app.inject({ method: "POST", url, payload: { token: permission.token, act: "accept" } });
  assert.equal(approved.statusCode, 200, approved.body);
  assert(
    (await world()).venues[0].access!.permissions.some(
      (p) => p.visitorId === "player" && p.zoneId === "workshop" && !p.accompaniedBy,
    ),
  );
  assert.deepEqual(liveSteps(), ["Of course.\n\nCome in."]);
  const granted = await send('"What about tomorrow?"', [
    {
      who: "mara",
      parts: [{ words: wording }],
    },
  ]);
  assert.deepEqual(granted.episode!.commandReceipts, []);
  assert.deepEqual((await world()).venues[0].access!.managerIds, ["mara"]);
  const authority = await world();
  const witnessed = actorEpisodeView(
    plain.episode!,
    authority.continuity,
    continuityActor(authority, "mara")!,
    authority.episodes,
  );
  assert(!witnessed?.segments.some((s) => s.text.includes("wistful")));
  assert(plain.episode!.segments.some((s) => s.narratorOnly && s.content.includes("wistful")));
  assert(!granted.prompt.includes("There is something wistful about the sound."));
  assert(!invite.prompt.includes("agree to cross to Workshop with the player when the player moves"));
  assert(granted.prompt.includes("Tea?"));
  const motive = "She wants to hear the old mill bell ring again.";
  const suspicion = "Her smile seems rehearsed.";
  const privateReply = await send('"Is that your old mill?"', [
    {
      who: "mara",
      parts: [{ visible: "She nods.", keep: { class: "desire", current: true, text: motive, source: ["self"] } }],
    },
    { parts: [{ private: suspicion }] },
  ]);
  const stored = await world();
  assert(privateReply.prompt.includes(wording));
  assert(!privateReply.prompt.includes("unavailable-puddle"));
  const own = generationActorViews(
    stored.continuity,
    stored.episodes,
    [continuityActor(stored, "mara")!],
    new Date().toISOString(),
  );
  const players = generationActorViews(
    stored.continuity,
    stored.episodes,
    [continuityActor(stored, "player")!],
    new Date().toISOString(),
  );
  assert(own.some((v) => v.version.text === motive && v.version.sources.every((s) => s.kind === "self")));
  assert(!players.some((v) => v.version.text === motive || v.version.text === suspicion));
  assert(privateReply.episode!.segments.some((s) => s.narratorOnly && s.content === suspicion));
  assert(!privateReply.episode!.segments.some((s) => s.content.includes(motive)));
  const spoken = "The bell clapper fell into my soup.";
  const information = await send('"How was lunch?"', [
    { who: "mara", parts: [{ words: spoken.replace(" fell", "\n\nfell"), keep: { class: "information" } }] },
  ]);
  const after = await world();
  assert(information.prompt.includes(motive));
  assert(!information.prompt.includes(suspicion));
  const memories = after.continuity.versions.filter((v) => information.episode!.continuityVersionIds.includes(v.id));
  assert(
    memories.some((v) => v.sources.some((p) => p.kind === "speech" && p.actorId === "mara" && p.excerpt === spoken)),
  );
  const holders = after.continuity.records
    .filter((r) => memories.some((v) => v.rootId === r.id))
    .flatMap((r) => Object.values(r.heads).map((h) => h.holder));
  assert(holders.some((h) => h.kind === "actor" && h.id === "mara"));
  const final = await send('"Really?"', [{ who: "Mara", parts: [{ words: "Yes." }] }]);
  assert(final.prompt.includes(spoken));
  const discovery = await send('"Where does this trail go?"', (prompt) => {
    assert(!prompt.includes('choice:"place.discover"'));
    return [{ who: "mara", parts: [{ visible: "Mara unfolds a trail map and points out the Hideaway." }] }];
  });
  assert.deepEqual(discovery.episode!.commandReceipts, []);
  assert(!Object.values((await world()).worldPlaces.places).some((place) => place.location.name === "Hideaway"));
  assert.equal(discovery.episode!.segments[0].performedBy, "mara");
  await send(
    '"Can you show me?"',
    [
      {
        who: "mara",
        parts: [
          {
            visible: "Mara unfolds a trail map and points out the Hideaway.",
            choice: "place.discover",
            terms: { place: { name: "Hideaway", description: "A shelter beside the old path." } },
          },
        ],
      },
    ],
    "held",
  );
  await send(
    '"About that smile?"',
    [{ who: "mara", parts: [{ words: "Did I smile?" }, { private: suspicion }] }],
    "partial",
    [{ class: "perspective", owner: "mara", source: [] }],
  );
  await send(
    '"Can someone else run it?"',
    [{ who: "mara", parts: [{ words: wording, choice: "handover", terms: { venue: "mill", managerIds: ["mara"] } }] }],
    "held",
  );
  assert.deepEqual((await world()).venues[0].access!.managerIds, ["mara"]);
  const ownerOnly = "She wants to ring the mill bell herself.";
  const privateResult = await send(
    '"Your bell sounds lovely."',
    [{ who: "mara", parts: [{ words: "It carries." }] }],
    "published",
    [{ class: "desire", owner: "mara", source: ["self"], text: ownerOnly }],
  );
  const privateWorld = await world();
  const motiveVersion = privateWorld.continuity.versions.find(
    (v) => privateResult.episode!.continuityVersionIds.includes(v.id) && v.text === ownerOnly,
  );
  assert(motiveVersion);
  const motiveHolders = privateWorld.continuity.records.find((r) => r.id === motiveVersion.rootId)!;
  assert.deepEqual(
    Object.values(motiveHolders.heads).map((head) => head.holder.id),
    ["mara"],
  );
  await send('"What did you say?"', [{ who: "mara", parts: [{ words: "Only the bell." }] }], "held", [
    { class: "perspective", owner: "mara", source: ["self"], choice: "handover" },
  ]);
  await send('"Keep the bell?"', [{ who: "mara", parts: [{ words: "Of course." }] }], "held", [
    { class: "desire", owner: "mara", replace: motiveVersion.rootId, text: null, source: ["self"] },
  ]);
  await send('"Still listening?"', [{ who: "mara", parts: [{ words: "Yes." }] }], "partial", [
    { class: "perspective", owner: "mara", text: "A passing impression.", source: ["self"], confidence: 0.8 },
  ]);
  const sentence = [{ who: "mara", parts: [{ words: "Just the bell." }] }];
  const annotation = JSON.stringify({
    memories: [{ class: "desire", owner: "mara", source: ["self"], text: "She wants to learn the carillon." }],
  });
  await send('"What would you like to learn?"', sentence, "held", undefined, (scene) => scene + "\n" + annotation);
  await send(
    '"Again?"',
    sentence,
    "held",
    undefined,
    (scene) =>
      scene +
      "\n" +
      JSON.stringify({ memories: [{ class: "perspective", owner: "absent", source: ["self"], text: "Unbound." }] }),
  );
  for (const tail of [
    '{"memories":[],"choice":"handover"}',
    '{"memories":[{"class":"desire","choice":"depart"}]}',
    '{"memories":[',
    '{"beats":[]}',
  ]) {
    await send('"One more?"', sentence, "held", undefined, (scene) => scene + "\n" + tail);
  }
  const warmth = {
    class: "perspective",
    owner: "mara",
    about: ["player"],
    text: "It matters that they listened.",
    relationship: { impact: "small-positive" },
    source: [{ spoken: 1 }],
  };
  const scored = await send(
    "I move over to make space on the bench.",
    [
      { who: "player", parts: [{ visible: "You make space at the bench." }] },
      { who: "mara", parts: [{ words: "Thanks for making room." }] },
    ],
    "published",
    [
      {
        ...warmth,
        text: "It matters that they made room.",
        source: [{ segment: 1, perceive: { kind: "seen", by: ["mara"] } }],
      },
    ],
  );
  const scoredWorld = await world();
  assert(
    scoredWorld.continuity.versions.some(
      (v) =>
        scored.episode!.continuityVersionIds.includes(v.id) &&
        (v.relationshipScore ?? 0) > 0 &&
        v.sources.some(
          (s) => s.actorId === "player" && s.perceptions.some((p) => p.actorId === "mara" && p.channel === "sight"),
        ),
    ),
  );
  await send(
    "I privately hope she'll like my compliment.",
    [{ who: "mara", parts: [{ words: "Listen." }] }],
    "partial",
    [warmth],
  );
  const entrance = {
    who: "new:pat",
    parts: [
      {
        visible: "A woman with a parcel comes in.",
        choice: "npc.admit",
        terms: { name: "Pat", label: "Mara", characterization: "A parcel carrier." },
      },
    ],
  };
  await send(
    '"Who is at the door?"',
    [entrance, { who: "Mara", parts: [{ words: "I live by the pear tree.", keep: { class: "information" } }] }],
    "held",
  );
  assert(!Object.values((await world()).worldPlaces.npcs).some((n) => n.name === "Pat"));
  await send(
    '"Who is arriving?"',
    [{ ...entrance, parts: [{ ...entrance.parts[0], terms: { ...entrance.parts[0].terms, localKey: "new:other" } }] }],
    "held",
  );
  const together = "Together they lift the parcel onto the bench.";
  const joint = await send(
    "I approach the parcel carrier and offer a hand.",
    [
      {
        who: { name: "Pat", label: "parcel carrier", characterization: "A parcel carrier." },
        parts: [{ words: "One end each." }],
      },
      { parts: [{ actors: ["player", "Pat"], visible: together }] },
    ],
    "published",
    undefined,
    undefined,
    true,
  );
  const settled = await world();
  const pat = Object.values(settled.worldPlaces.npcs).find((n) => n.name === "Pat")!;
  assert(
    joint.episode!.segments.some(
      (s) => s.content === "One end each." && s.speakerId === pat.id && s.heardBy.includes("player"),
    ),
  );
  for (const change of ["zone", "moment", "audience"]) {
    const corrupt = structuredClone(joint.episode!);
    const receipt = corrupt.commandReceipts.find((r) => r.admission)!;
    const source = corrupt.grounding.find(
      (s) => s.unitId === corrupt.segments[receipt.admission!.segment].id && s.kind === "speech",
    )!;
    if (change === "zone") source.positions!.player = "exterior";
    else if (change === "moment") source.moment!.side = "before";
    else receipt.witnesses = receipt.witnesses.filter((id) => id !== "mara");
    assert.throws(() => readAcceptedEpisode(corrupt, settled.seed));
  }
  const arrivalView = actorEpisodeView(
    joint.episode!,
    settled.continuity,
    continuityActor(settled, pat.id)!,
    settled.episodes,
  );
  assert(!arrivalView?.input.some((part) => JSON.stringify(part).includes("Can I help?")));
  for (const id of ["mara", "player", pat.id]) {
    const view = actorEpisodeView(joint.episode!, settled.continuity, continuityActor(settled, id)!, settled.episodes);
    assert(
      view?.segments.some((s) => s.channel === "sight" && s.text === together),
      id,
    );
  }
  const aside = "There is a tear in the paper.";
  const whispered = await send('"Is the parcel all right?"', [
    { who: "mara", parts: [{ words: "One moment." }] },
    { who: "Pat", parts: [{ words: aside + "\n\n", whisper: "mara" }] },
    { who: "mara", parts: [{ visible: "She lifts the parcel." }, { visible: "\n\nShe steps away." }] },
  ]);
  assert.deepEqual(liveSteps(), ["“One moment.” She lifts the parcel.", "She steps away."]);
  const whisper = whispered.episode!.segments.find((part) => part.content === aside)!;
  assert.equal(whisper.targetId, "mara");
  assert.deepEqual(whisper.heardBy.toSorted(), ["mara", pat.id].toSorted());
  const afterWhisper = await world();
  const playerView = actorEpisodeView(
    whispered.episode!,
    afterWhisper.continuity,
    continuityActor(afterWhisper, "player")!,
    afterWhisper.episodes,
  );
  assert(!playerView?.segments.some((part) => part.text === aside));

  await repo.mutateAuthority((state) => {
    const mill = state.venues[0];
    mill.access!.managerIds = [];
    mill.zones!.find((zone) => zone.id === "common")!.access!.managerIds = ["mara"];
  });
  const release = "I’m stepping down as manager of the common room.";
  const clear = await send(
    '"Does anyone still manage this room?"',
    [
      {
        who: "mara",
        parts: [
          {
            words: release,
            choice: "zone-policy",
            terms: { venue: "mill", zone: "common", changes: { managerIds: [] } },
          },
        ],
      },
    ],
    "held",
  );
  assert(!clear.prompt.includes("Scoped native access"));
  const followup = await send('"Shall we finish our tea?"', [{ who: "mara", parts: [{ words: "Of course." }] }]);
  assert(!followup.prompt.includes(release));
  const venue = (await world()).venues[0];
  assert.deepEqual(venue.access!.managerIds, []);
  assert.deepEqual(venue.zones!.find((zone) => zone.id === "common")!.access!.managerIds, ["mara"]);
  const natural = await send('"May I sit?"', [], "partial", undefined, () =>
    JSON.stringify({
      scene: [
        { kind: "visible", performedBy: "mara", text: "Mara moves the basket.", choice: null },
        { kind: "speech", who: "mara", text: "Of course, sit down." },
      ],
      memories: [
        { class: "feeling", owner: "mara", text: "I feel at home.", source: ["self"] },
        { class: "desire", owner: "mara", text: "I want to make tea.", source: ["self"] },
      ],
    }),
  );
  assert.equal(natural.episode!.segments[0].performedBy, "mara");
  assert.deepEqual(natural.episode!.commandReceipts, []);
  await send('"May I sit?"', [], "held", undefined, () =>
    JSON.stringify({
      scene: [{ kind: "visible", who: "mara", performedBy: "nobody", text: "Mara moves the basket." }],
    }),
  );
} finally {
  await host.stop();
}

const doorway = await packagedSceneServer({
  rawCompletion: true,
  configure(world) {
    world.spontaneousEvents = false;
    world.venues[0].access!.managerIds = ["mara"];
    world.venues[0].zones!.find(({ id }) => id === "common")!.access!.mode = "permission-required";
  },
  configureScene(scene) {
    scene.zoneId = "exterior";
    scene.area = "outside";
    scene.activeIds = [];
  },
});
try {
  let calls = 0;
  doorway.model.chatComplete = async (messages) => {
    calls++;
    const prompt = messages.map(({ content }) => content).join("\n");
    const choices = prompt.match(/^Visit choices .*?: (\[.*\])\. Move/mu);
    assert(choices);
    const [choice] = JSON.parse(choices[1]).find((row) => row[1] === "mara" && row[3] === "common");
    const part = { words: "The door is open for you.", choice };
    return {
      content: JSON.stringify({
        beats: [
          {
            who: "Mara",
            parts: [
              {
                visible: "She smooths her sleeve behind the door.",
                cue: { expression: "neutral" },
                keep: { class: "desire", text: "She wants more time for the bell.", source: ["self"] },
              },
              part,
            ],
          },
        ],
      }),
      finishReason: "stop",
    };
  };
  const current = await doorway.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
  assert.equal(current.statusCode, 200, current.body);
  const submissionId = randomUUID();
  const answer = await doorway.app.inject({
    method: "POST",
    url: "/api/villages/rooms/turn",
    payload: {
      mode: "contact",
      sessionId: "browser",
      submissionId,
      expectedSceneRevision: doorway.scene().sceneRevision,
      message: "Mara, are you there?",
      targetId: "mara",
      contact: { kind: "call", boundaryZoneId: "common" },
    },
  });
  assert.equal(answer.statusCode, 200, answer.body);
  assert.equal(calls, 1);
  const saved = await createVillageRepository(() => doorway.documents as never).readAuthority({ memories: true });
  const episode = saved.episodes.records.find((row) => row.submissionId === submissionId)!;
  assert.equal(episode.segments[0].targetId, "player");
  assert(!episode.segments.some((line) => line.content.includes("smooths her sleeve")));
  assert(
    saved.continuity.versions.some(
      (version) =>
        episode.continuityVersionIds.includes(version.id) &&
        version.text === "She wants more time for the bell." &&
        version.sources.every((source) => source.kind === "self"),
    ),
  );
  assert.deepEqual(
    episode.commandReceipts.map((row) => row.kind),
    ["access"],
  );
  assert.equal(doorway.scene().doorwayContacts?.[0]?.characterId, "mara");
  assert.equal(doorway.scene().zoneId, "exterior");
} finally {
  await doorway.stop();
}
