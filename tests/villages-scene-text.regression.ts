// Test cases: scene-text/order, scene-text/inline-aside, scene-text/private-witnesses, scene-text/rejection, scene-text/header-format, scene-text/ambient-opening, scene-text/ordered-parts, scene-text/declared-words
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { lineStagingCues } from "../packages/villages/src/shared/helpers/scene-staging.js";
import { completeSceneObject } from "../packages/villages/src/server/domain/rules/scene-writing-contract.js";
import { readNarrationReply } from "../packages/villages/src/server/domain/rules/narration-contract.js";
import { narrationLines } from "../packages/villages/src/server/domain/rules/narration-lines.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { sceneReadingSteps } from "../packages/villages/src/client/features/scenes/scene-dialogue.js";
import { publicSceneResponse } from "../packages/villages/src/server/domain/rules/scene-public.js";
import { groupSceneMoments } from "../packages/villages/src/shared/helpers/scene-speech.js";
import { decodeTaggedSceneReply } from "../packages/villages/src/server/domain/rules/tagged-scene-reply.js";
import type { NarrationReadset } from "../packages/villages/src/server/domain/models/narration-model.js";
const actors = ["reserved", "outgoing", "bystander"],
  venue = venueFixture({ id: "home", name: "Home" });
const people = actors.map((characterId) => ({ characterId, name: characterId, doing: "Talking", zoneId: "common" }));
const scene = zoneEventScene(
  coerceSession({
    version: 5,
    id: "text",
    villageSeed: "text-world",
    placeId: venue.id,
    zoneId: "common",
    status: "active",
    startedAt: "2026-11-09T12:00:00.000Z",
    participants: people,
    activeIds: actors,
    sceneAttendance: { capturedAt: "2026-11-09T12:00:00.000Z", layout: captureSceneLayout(venue), occupants: people },
  }),
  venue,
);
const route = (segments: unknown[]) =>
  narrationLines(readNarrationReply({ segments }, actors), scene, "text-episode", scene.startedAt, []).lines;
await runCase("scene-text/order", () => {
  const parsed = completeSceneObject(
    JSON.stringify({
      segments: [
        { kind: "narration", text: "She moves the chair." },
        { kind: "dialogue", speakerId: "reserved", text: 'I called it "mine".' },
        { kind: "dialogue", speakerId: "reserved", text: "Want a seat?" },
      ],
    }),
    "stop",
  );
  const lines = narrationLines(readNarrationReply(parsed, actors), scene, "mixed", scene.startedAt, []).lines;
  assert.deepEqual(
    lines.map((line) => line.kind),
    ["narration", "dialogue", "dialogue"],
  );
  assert.equal(lines[1].content, 'I called it "mine".');
  assert.equal(
    completeSceneObject(
      '{"segments":[{"kind":"dialogue","speakerId":"reserved","text":"Hello." She turns. "Again."}]}',
      "stop",
    ),
    null,
  );
});
await runCase("scene-text/private-witnesses", () => {
  const whisper = route([
    { kind: "dialogue", speakerId: "reserved", text: "An answer." },
    { kind: "dialogue", speakerId: "reserved", delivery: "whisper", targetId: "outgoing", text: "A private aside." },
  ])[1];
  assert.equal(whisper.kind, "whisper");
  assert.equal(whisper.targetId, "outgoing");
  assert(whisper.heardBy.includes("reserved") && whisper.heardBy.includes("outgoing"));
  assert(!whisper.heardBy.includes("bystander") && !whisper.heardBy.includes("player"));
  const toPlayer = route([
    { kind: "dialogue", speakerId: "reserved", delivery: "whisper", targetId: "player", text: "Just between us." },
  ])[0];
  assert.equal(toPlayer.kind, "whisper");
  assert.equal(toPlayer.targetId, "player");
  assert(toPlayer.heardBy.includes("player") && !toPlayer.heardBy.includes("bystander"));
  assert.deepEqual(lineStagingCues(toPlayer), [{ characterId: "reserved", look: { target: "player" } }]);

  const aside = { kind: "dialogue", speakerId: "reserved", presentation: "aside" };
  const crowded = route([
    { kind: "narration", text: "Everyone gathers at the rail." },
    { ...aside, text: "One." },
    { ...aside, text: "Private.", delivery: "whisper", targetId: "outgoing" },
    { ...aside, text: "Two." },
    { ...aside, text: "Three.", delivery: "whisper", targetId: "player" },
    { ...aside, text: "Four." },
  ]);
  const visible = groupSceneMoments(crowded.filter((line) => line.heardBy.includes("player")));
  assert.deepEqual(
    visible.map(({ asides }) => asides.map((line) => line.content)),
    [["One.", "Two."], ["Four."]],
  );
  assert.equal(visible[1].line.content, "Three.");
  assert.equal(visible[1].line.delivery, "whisper");
  assert.deepEqual(visible[1].line.heardBy.toSorted(), ["player", "reserved"]);
});
await runCase("scene-text/inline-aside", () => {
  const parse = (reply: string) =>
    decodeTaggedSceneReply(reply, {
      source: { scene },
      npcCandidates: [],
      authoritativeSceneBeats: true,
    } as NarrationReadset).value!;
  const privateLine = '[reserved] [whisper outgoing]: "Just us." [aside] "Keep this close."';
  const literal = '[reserved]: "I wrote [aside] in the margin."';
  const cited = '[reserved]: "The rail is oak." [aside] "I know the carpenter."';
  const keep = '[keep]: {"for":["reserved"],"class":"information","text":"The rail is oak.","source":[{"segment":3}]}';
  const result = parse([privateLine, literal, cited, keep].join("\n"));
  const spoken = "[reserved]: A\u200bB";
  assert.deepEqual(parse("\u200b" + spoken + "\n\u200b" + privateLine), parse(spoken + "\n" + privateLine));
  assert.equal(route(parse("\u200b" + spoken).segments as unknown[])[0].content, "A\u200bB");
  const captured = {
    source: { scene },
    npcCandidates: [],
    decisionBeats: true,
    namedSpeechActions: true,
    authoritativeSceneBeats: true,
  } as NarrationReadset;
  const decode = (reply: string) => decodeTaggedSceneReply(reply, captured);
  const current = (reply: string) => decodeTaggedSceneReply(reply, { ...captured, normalizedSceneHeaders: true });
  for (const words of [
    '"Never" is what the sign said.',
    '"Soon," she told me, "was the only answer I got."',
    '"She called it "old" yesterday."',
    "“The Mill” is what I call it.",
  ]) {
    const beats = current("[reserved]: " + words).value!.segments as { kind: string; text: string }[];
    assert.deepEqual(
      beats.map((beat) => [beat.kind, beat.text]),
      [["dialogue", words]],
    );
  }
  const mixed = '[reserved]: "Good evening." The latch clicks. "Come in."';
  for (const separator of ["[aside]", "[aside]:", "[aside]："]) {
    const reply = current(mixed + " " + separator + ' "Mind the hinge."');
    assert.deepEqual(
      (reply.value!.segments as { kind: string; text: string; presentation?: string }[]).map(
        ({ kind, text, presentation }) => [kind, text, presentation],
      ),
      [
        ["dialogue", '"Good evening."', undefined],
        ["narration", "The latch clicks.", undefined],
        ["dialogue", '"Come in."', undefined],
        ["dialogue", '"Mind the hinge."', "aside"],
      ],
    );
  }
  for (const text of ['"Wait." She folds her arms.', "The latch clicks. “Wait.”"]) {
    const chatter = current("[reserved]: " + text).value!.segments as { localPassage?: boolean; text: string }[];
    assert.deepEqual(
      chatter.map((row) => [row.localPassage, row.text]),
      [[true, text]],
    );
    assert.equal(current("[!reserved]: " + text).issue, "invalid_dialogue_tag");
    assert.equal(
      current(
        "[reserved]: " +
          text +
          '\n[keep]: {"class":"commitment","offer":{"proposer":"reserved","participants":["reserved","player"]},"source":[{"segment":1}]}',
      ).issue,
      "invalid_dialogue_tag",
    );
  }
  const nearLimit = [privateLine, ...Array<string>(20).fill("[reserved]: Another question."), mixed];
  const full = current(nearLimit.join("\n")).value!.segments as { kind: string; text: string }[];
  assert.equal(full.length, 24);
  assert.deepEqual(
    full.slice(-3).map((beat) => beat.kind),
    ["dialogue", "narration", "dialogue"],
  );
  assert.equal(current([...nearLimit, "[reserved]: Enough."].join("\n")).issue, "reply_limits");
  const citedMixed = current(mixed + '\n[keep]: {"class":"information","for":["reserved"],"source":[{"segment":1}]}');
  assert.ok(citedMixed.value);
  assert.ok(!(citedMixed.value.segments as { id: string }[]).some((beat) => beat.id === "beat-1"));
  assert.deepEqual(
    decode("Narration [reserved]: A nod.\nreserved: Of course."),
    decode("Narration [actors reserved]: A nod.\n[reserved]: Of course."),
  );
  assert.equal(decode("Narration [absent]: A nod.\nabsent: Of course.").value, null);
  const doorway = structuredClone(scene);
  for (const person of [...doorway.sceneAttendance!.occupants, ...(doorway.accompanying ?? [])]) {
    if (person.characterId === "reserved") person.zoneId = "exterior";
  }
  const visibleAction = (header: string, from: typeof scene, moves: Parameters<typeof narrationLines>[4]) => {
    const value = decode("Narration [" + header + "]: A gesture.").value!;
    return narrationLines(
      readNarrationReply(value, actors),
      from,
      "observed-gesture",
      scene.startedAt,
      moves,
      [],
      undefined,
      undefined,
      { explicitSceneEvidence: true },
    ).lines;
  };
  for (const tag of ["actors reserved", "reserved", "actors outgoing reserved"]) {
    assert.throws(() => visibleAction(tag, doorway, []), /outside the player's view/);
    assert.equal(visibleAction(tag, doorway, [{ characterId: "reserved", zoneId: "common", segment: 0 }]).length, 1);
    assert.equal(visibleAction(tag, scene, [{ characterId: "reserved", zoneId: "exterior", segment: 0 }]).length, 1);
  }
  for (const header of ["[grant-entry]", "[follow one]", "[grant-entry 1]", "[action 1]"]) {
    assert.equal(decode("[reserved]: Hello.\n" + header + ": Come through.").value, null);
  }
  assert.equal(decode("[reserved]: Hello.\ngrant-entry 1: Come through.").value, null);
  const choices: NarrationReadset = {
    ...captured,
    sceneVisitOptions: [{ actorId: "reserved", venueId: "mill", zoneId: "common" }],
    sceneSpeechActions: [
      { kind: "follow", actorId: "reserved", agrees: true },
      { kind: "follow", actorId: "reserved", agrees: true, to: "private", trespass: true },
      { kind: "visit", actorId: "reserved", option: 1 },
    ],
  };
  const decisionReply = (text: string) => decodeTaggedSceneReply(text, choices);
  const currentDecision = (text: string) => decodeTaggedSceneReply(text, { ...choices, normalizedSceneHeaders: true });
  for (const separator of ["[aside]", "[aside]:", "[aside]："]) {
    const words = '"Step inside." ' + separator + ' "Use the rail."';
    assert.equal(currentDecision("[grant-entry 3]: " + words).value, null);
    const information = currentDecision(
      "[reserved]: " + words + '\n[keep]: {"for":["reserved"],"class":"information","source":[{"segment":1}]}',
    ).value!;
    assert.equal((information.segments as { text: string }[])[0].text, '"Step inside." "Use the rail."');
    assert.deepEqual((information.keep as { source: unknown }[])[0].source, [{ segment: "beat-1" }]);
  }
  for (const option of ["grant-entry 3", "grant-entry 3 escort", "follow 1", "follow 1 gesture"]) {
    assert.deepEqual(currentDecision(`[reserved] [${option}]: My answer.`), currentDecision(`[${option}]: My answer.`));
  }
  for (const option of ["grant-entry 3", "follow 1"]) {
    const spoken = currentDecision(`[${option}] [whisper player]: My answer.`);
    assert(spoken.value);
    assert.deepEqual(currentDecision(`[reserved] [${option}] [whisper player]: My answer.`), spoken);
  }
  for (const invalid of [
    "[outgoing] [grant-entry 3]",
    "[unknown] [follow 1]",
    "[player] [follow 1]",
    "[reserved] [grant-entry 1]",
    "[reserved] [follow 99]",
    "[reserved] [follow 1] [whisper outgoing]",
    "[reserved] [follow 1 gesture] [whisper player]",
    "[reserved] [follow 1] [follow 1]",
    "[reserved] [grant-entry 3 gesture]",
  ])
    assert.equal(currentDecision(invalid + ": My answer.").value, null, invalid);
  const sign = "The sign hangs from the door frame.";
  const decision = currentDecision(
    "Narration: The shop light flickers.\n\n" + sign + "\n[reserved] [grant-entry 3]: Come through.",
  );
  assert(decision.value);
  assert.equal((decision.value.segments as { text: string }[])[0].text, "The shop light flickers.\n\n" + sign);
  const grant = (decision.value.commands as { at: string; decision: { visitor: string }; zone: string }[]).find(
    (row) => row.at === "beat-2",
  );
  assert.equal(grant?.decision.visitor, "player");
  assert.equal(grant.zone, "common");
  assert.equal(currentDecision('Narration: The room is still.\nStranger: "Come in."').value, null);
  for (const tail of ["\u200BPrivate: A concealed label.", '\u2060"Spoken in secret."', "\u200B[absent]: A voice."]) {
    assert.equal(currentDecision("Narration: The room is still.\n" + tail).value, null);
  }
  assert.equal(
    (currentDecision("Narration: The room is still.\nThe clock reads 17:30.").value?.segments as { text: string }[])[0]
      .text,
    "The room is still.\n\nThe clock reads 17:30.",
  );
  assert.deepEqual(
    currentDecision("[!reserved] [grant-entry 3]: My answer."),
    currentDecision("[grant-entry 3]: My answer."),
  );
  for (const header of ["enter 1:", "[enter 0]:", "[enter tomorrow]:", "[enter 1] [shout]:", "[enter 1:"]) {
    const result = decodeTaggedSceneReply(header + " A boot scuffs the threshold.\n[reserved]: Hello.", {
      ...choices,
      sceneArrivals: [],
    });
    assert.equal(result.value, null, header);
    assert.equal(result.issue, "invalid_action_option", header);
  }
  const sight = "Narration [actors reserved]: A sleeve brushes the rail.";
  const after =
    '[outgoing]: I saw you.\n[keep]: {"for":["outgoing"],"class":"information","text":"I saw you.","source":[{"segment":3}]}';
  for (const decision of ["follow 1", "grant-entry 3", "grant-entry 3 escort"]) {
    const single = decisionReply([sight, "[" + decision + "]: My answer.", after].join("\n"));
    assert(single.value, decision);
    const split = [sight, "[!reserved]: My answer.", "\u200b[" + decision + "]", after].join("\r\n\r\n");
    assert.deepEqual(decisionReply(split), single);
  }
  for (const pair of [
    "[!outgoing]: My answer.\n[follow 1]",
    "[reserved]: My answer.\n[follow 1]",
    "[!reserved] [whisper outgoing]: My answer.\n[follow 1]",
    "[!reserved]: My answer.\n[outgoing]: I see.\n[follow 1]",
    "[!reserved]: My answer.\n[grant-entry 1]",
    "[!reserved]: My answer.\n[follow 3]",
    "[!reserved]: My answer.\n[follow 99]",
    "[!reserved]: My answer.\n[follow 1 gesture]",
    "[!reserved]: My answer.\n[follow 1]\n[follow 1]",
  ])
    assert.equal(decisionReply(sight + "\n" + pair).value, null, pair);
  for (const line of [
    "[follow 2 gesture]: A nod.",
    "[grant-entry 3 gesture]: A nod.",
    "[follow 1 gesture] [whisper outgoing]: A nod.",
    "[follow 1 gesture]: A nod toward [npc:unadmitted].",
    "[follow 1 gesture]: [outgoing]: A nod.",
    "[grant-entry 3]: Come see [new:stranger].",
  ])
    assert.equal(decodeTaggedSceneReply("[reserved]: Hello.\n" + line, choices).value, null, line);
  assert.equal(
    decode(
      'Narration! [actors outgoing]: Lane waits.\n[command]: {"type":"move.decide","who":"reserved","agrees":true}',
    ).value,
    null,
  );
  const names = structuredClone(captured);
  names.source.scene.participants.find((person) => person.characterId === "reserved")!.name = "outgoing";
  names.source.scene.participants.find((person) => person.characterId === "outgoing")!.name = "Lane";
  const aliases = decodeTaggedSceneReply("outgoing: Here.\n[outgoing]: There.", names);
  assert.deepEqual(
    (aliases.value!.segments as { speakerId: string }[]).map((beat) => beat.speakerId),
    ["reserved", "outgoing"],
  );
  names.source.scene.participants.find((person) => person.characterId === "reserved")!.name = "Action Jackson";
  assert.deepEqual(
    decodeTaggedSceneReply("Action Jackson: Here.", names),
    decodeTaggedSceneReply("[Action Jackson]: Here.", names),
  );
  assert.equal(
    (decodeTaggedSceneReply("[Action Jackson]: Here.", names).value!.segments as { speakerId: string }[])[0].speakerId,
    "reserved",
  );
  const lines = route(result.segments as unknown[]);
  assert.deepEqual(
    lines.map((line) => line.content),
    [
      '"Just us."',
      '"Keep this close."',
      '"I wrote [aside] in the margin."',
      '"The rail is oak." [aside] "I know the carpenter."',
    ],
  );
  assert.equal(lines[1].presentation, "aside");
  assert.deepEqual(lines[1].heardBy.toSorted(), ["outgoing", "reserved"]);
  assert.deepEqual(lines[1].heardBy, lines[0].heardBy);
  assert.deepEqual((result.keep as { source: unknown }[])[0].source, [{ segment: "beat-3" }]);
  assert.equal((result.segments as { id: string }[])[3].id, "beat-3");
  for (const segment of [2, "beat-1-aside"]) {
    const unresolved = keep.replace('"segment":3', '"segment":' + JSON.stringify(segment));
    const reply = parse([cited, unresolved].join("\n"));
    assert.equal((reply.segments as unknown[]).length, 1);
    assert.deepEqual((reply.keep as { source: unknown }[])[0].source, [{ segment }]);
  }

  const next = "[reserved]: The rail is oak.";
  assert.deepEqual(
    route(parse([next, "[reserved] [aside]: I know the carpenter."].join("\n")).segments as unknown[]).map(
      ({ content, presentation }) => [content, presentation],
    ),
    [
      ["The rail is oak.", undefined],
      ["I know the carpenter.", "aside"],
    ],
  );
  assert.equal((parse(Array(24).fill(privateLine).join("\n")).segments as unknown[]).length, 24);
});
await runCase("scene-text/header-format", () => {
  const captured = {
    source: { scene },
    npcCandidates: [],
    namedSpeechActions: true,
    decisionBeats: true,
    normalizedSceneHeaders: true,
    authoritativeSceneBeats: true,
    explicitSceneEvidence: true,
    explicitNpcIntroduction: true,
    npcSpeakerNames: { reserved: "Lane" },
    sceneSpeechActions: [
      { kind: "follow", actorId: "reserved", agrees: true },
      { kind: "visit", actorId: "reserved", option: 1 },
    ],
    sceneVisitOptions: [{ actorId: "reserved", venueId: "home", zoneId: "common" }],
    sceneArrivals: ["neighbor"],
    agendaOptions: [
      { actorId: "reserved", time: { date: "2026-12-01", startMinute: 600, endMinute: 660, venueId: "home" } },
    ],
  } as NarrationReadset;
  const parse = (value: string) => decodeTaggedSceneReply(value, captured);
  const current = (raw: string) =>
    decodeTaggedSceneReply(raw, { ...captured, normalizedSceneHeaders: 2, orderedSceneBeats: 2 });
  const words = '{"words":"Another thought."}';
  const sameSpeaker = current("[Lane]: " + words + "\n" + words);
  assert(sameSpeaker.value, sameSpeaker.issue);
  assert.deepEqual(
    (sameSpeaker.value.segments as { speakerId: string; readingBeat: string }[]).map(({ speakerId, readingBeat }) => [
      speakerId,
      readingBeat,
    ]),
    [
      ["reserved", "beat-1"],
      ["reserved", "beat-1"],
    ],
  );
  for (const prefix of [
    "[Lane] [whisper player]: " + words,
    "[follow 1]: " + words,
    "[Lane]: " + words + "\n[beat]",
    "[Lane]: " + words + "\n[cue]: {}",
    "Narration: The floor creaks.",
  ])
    assert.equal(current(prefix + "\n" + words).value, null, prefix);
  assert.equal(current("[Lane]: " + words + '\n{"look":"expectant"}').value?.cueRejected, true);
  assert.equal(current("[Lane] [enter 1]: The door opens.\n" + words).value, null);
  assert.equal(current("[Lane]: " + words + '\n{"words":"Hi","secret":"private"}').value, null);
  {
    const opaque = "d751".repeat(16);
    const id = "npc:" + opaque;
    const seller = { characterId: id, name: "Vendor", doing: "At work" };
    const activeScene = {
      ...scene,
      activeIds: [...scene.activeIds, id],
      participants: [...scene.participants, seller],
      contactGeneration: { ...scene.contactGeneration, actorIds: [...scene.contactGeneration!.actorIds!, id] },
    };
    const options = {
      ...captured,
      normalizedSceneHeaders: 2,
      orderedSceneBeats: 2,
      source: { scene: activeScene },
      npcSpeakerNames: { [id]: "Emil" },
    };
    const line = (speaker: string) => "[" + speaker + ']: {"words":"The label says name=Emil."}';
    const decode = (speaker: string, data = options) => decodeTaggedSceneReply(line(speaker), data as typeof captured);
    const saved = decode(id);
    assert(saved.value);
    for (const speaker of ["Emil", "name=" + opaque, "id=" + id, "name=Emil"]) assert.deepEqual(decode(speaker), saved);
    assert.equal(decode("name=" + opaque.slice(1)).issue, "unknown_speaker");
    const roleLabels = { ...options, npcSpeakerLabels: { [id]: "Stallholder" } };
    assert.deepEqual(decode("Stallholder", roleLabels), saved);
    assert.equal(decode("Stallholder").issue, "unknown_speaker");
    assert.equal(decode("Unlisted role", roleLabels).issue, "unknown_speaker");
    const sharedRole = { ...roleLabels, npcSpeakerLabels: { ...roleLabels.npcSpeakerLabels, offstage: "Stallholder" } };
    assert.equal(decode("Stallholder", sharedRole).issue, "unknown_speaker");
    assert.deepEqual(decode(id, sharedRole), saved);
    for (const display of ["Emil", "Emil Rye"]) {
      const actions = {
        ...options,
        npcSpeakerNames: { [id]: display },
        sceneSpeechActions: [{ kind: "follow", actorId: id, agrees: true }],
      };
      const qualified = (header: string) =>
        decodeTaggedSceneReply(header + ': {"words":"Count me in."}', actions as typeof captured);
      const separate = qualified("[" + id + "] [follow 1]");
      assert(separate.value, separate.issue);
      assert.deepEqual(qualified("[" + display + " follow 1]"), separate);
      assert.deepEqual(qualified("[" + display + " whisper player]"), qualified("[" + id + "] [whisper player]"));
    }
    const collision = {
      ...options,
      source: {
        scene: {
          ...activeScene,
          participants: [...activeScene.participants, { ...seller, characterId: "offstage", name: opaque }],
        },
      },
    };
    assert.equal(decode("name=" + opaque, collision).issue, "unknown_speaker");
    const otherEmil = {
      ...options,
      source: {
        scene: {
          ...activeScene,
          participants: [...activeScene.participants, { ...seller, characterId: "offstage", name: "Emil" }],
        },
      },
    };
    assert.equal(decode("Emil", otherEmil).issue, "unknown_speaker");
    assert.deepEqual(decode(id, otherEmil), saved);
    const absent = {
      ...options,
      source: {
        scene: {
          ...activeScene,
          contactGeneration: { ...activeScene.contactGeneration, actorIds: scene.contactGeneration!.actorIds! },
        },
      },
    };
    assert.equal(decode("name=" + opaque, absent).issue, "unknown_speaker");
  }
  for (const [tag, body] of [
    ["follow 1", '{"words":"Count me in."}'],
    ["follow 1 gesture", "Lane reaches for a coat."],
    ["grant-entry 2", '{"words":"Come in."}'],
    ["whisper player", '{"words":"Just you."}'],
    ["WHISPER player", '{"words":"Just you."}'],
    ["shout", '{"words":"Wait!"}'],
    ["agenda", '{"slot":1,"line":"I will be there at ten."}'],
  ]) {
    const canonical = current("[reserved] [" + tag + "]: " + body);
    assert(canonical.value, canonical.issue);
    assert.deepEqual(current("[reserved " + tag + "]: " + body), canonical);
  }
  for (const raw of [
    '[outgoing follow 1]: {"words":"Yes."}',
    '[player follow 1]: {"words":"Yes."}',
    '[absent follow 1]: {"words":"Yes."}',
    '[reserved follow 99]: {"words":"Yes."}',
    '[reserved follow 1] [whisper outgoing]: {"words":"Yes."}',
    '[reserved unlisted]: {"words":"Hello."}',
  ])
    assert.equal(current(raw).value, null, raw);
  assert.equal(parse("[reserved follow 1]: Still frozen.").value, null);
  const overlapping = "reserved follow 1";
  const person = { ...scene.participants[0], characterId: overlapping, name: "Leon" };
  const before = {
    ...captured,
    orderedSceneBeats: 2 as const,
    source: {
      ...captured.source,
      scene: {
        ...scene,
        activeIds: [...scene.activeIds, overlapping],
        participants: [...scene.participants, person],
        contactGeneration: {
          ...scene.contactGeneration!,
          actorIds: [...scene.contactGeneration!.actorIds, overlapping],
        },
      },
    },
  };
  for (const marker of ["", "!"]) {
    const words =
      "[" +
      marker +
      overlapping +
      ']: {"words":"Yes."}' +
      (marker ? '\n[keep]: {"for":["player"],"class":"information","source":[{"segment":1}]}' : "");
    const original = decodeTaggedSceneReply(words, before);
    assert(original.value, original.issue);
    assert.deepEqual(decodeTaggedSceneReply(words, { ...before, normalizedSceneHeaders: 2 }), original);
    for (const unavailable of [person, { ...person, characterId: "other-id", name: overlapping }]) {
      const inactive = {
        ...before,
        normalizedSceneHeaders: 2 as const,
        source: { ...before.source, scene: { ...scene, participants: [...scene.participants, unavailable] } },
      };
      assert.equal(decodeTaggedSceneReply(words, inactive).value, null);
    }
  }
  const scoped = "[scene]: Rain beads on the window.\n[actors reserved]: Lane takes a coat.\n[follow 1]: I’m coming.";
  const full =
    "Narration [scene]: Rain beads on the window.\nNarration [actors reserved]: Lane takes a coat.\n[follow 1]: I’m coming.";
  for (const groundedEntrance of [false, true]) {
    const source = { ...captured, groundedEntrance };
    const normalized = decodeTaggedSceneReply(scoped, source);
    assert(normalized.value);
    assert.deepEqual(normalized, decodeTaggedSceneReply(full, source));
    for (const prefix of ["", "Narration "]) {
      for (const cast of ["unknown", "reserved reserved"]) {
        const invalid = `${prefix}[actors ${cast}]: A nod.\n[follow 1]: I’m coming.`;
        assert.equal(decodeTaggedSceneReply(invalid, source).issue, "invalid_dialogue_tag");
      }
    }
  }
  for (const groundedEntrance of [false, true]) {
    const resident = { ...scene.sceneAttendance!.occupants[0], characterId: "scene", name: "Fern", zoneId: "common" };
    const residentId = zoneEventScene(
      {
        ...scene,
        activeIds: [...scene.activeIds, resident.characterId],
        participants: [...scene.participants, resident],
        sceneAttendance: { ...scene.sceneAttendance!, occupants: [...scene.sceneAttendance!.occupants, resident] },
      },
      venue,
    );
    const source = { ...captured, source: { ...captured.source, scene: residentId }, groundedEntrance };
    const beats = decodeTaggedSceneReply(
      "Narration [scene]: Rain falls.\n[scene]: Rain again.\nNarration [actors scene]: She opens her umbrella.",
      source,
    ).value?.segments as { kind: string; actors?: string[]; speakerId?: string }[];
    assert.deepEqual(
      beats.map((beat) => [beat.kind, beat.actors, beat.speakerId]),
      [
        ["narration", undefined, undefined],
        ["dialogue", undefined, "scene"],
        ["narration", ["scene"], undefined],
      ],
    );
  }
  const sceneAlias = { ...captured, npcSpeakerNames: { reserved: "Scene" } };
  const aliasBeat = decodeTaggedSceneReply("[Scene]: I know the way.", sceneAlias).value?.segments as
    { kind: string; speakerId?: string }[] | undefined;
  assert.equal(aliasBeat?.[0]?.kind, "dialogue");
  assert.equal(aliasBeat?.[0]?.speakerId, "reserved");
  const ambiguousScene = { ...captured, npcSpeakerNames: { reserved: "Scene", outgoing: "Scene" } };
  assert.equal(decodeTaggedSceneReply("[Scene]: I know the way.", ambiguousScene).issue, "unknown_speaker");
  for (const invalid of ["player", "1", "speaker-id"]) {
    assert.equal(parse(`[reserved]: Here you go.\n[${invalid}]: A copper well spent.`).issue, "unknown_speaker");
  }
  assert.equal(parse('[appointment]: {"activity":"Meet again"}').issue, "unknown_update_kind");
  assert.ok(parse("[grant-entry 2]: Step inside when you are ready.").value);
  assert.equal(parse('[grant-entry 2]: "Come in." That was his exact warning.').issue, "invalid_dialogue_tag");
  for (const header of ["follow 1", "grant-entry 2"]) {
    for (const combined of [
      '"Go on ahead." Those were his words. "I remember them well."',
      "‘I’ll walk.’ Those were his words. ‘Go on ahead.’",
      "'I'll walk.' Those were his words. 'Go on ahead.'",
      "“‘I’ll walk.’ Those were his words. ‘Go on ahead.’”",
    ]) {
      assert.equal(parse(`[reserved]: Wait.\n[${header}]: ${combined}`).issue, "invalid_dialogue_tag");
    }
    const reply = parse(
      [
        "Narration [actors reserved]: Lane pulls on a coat.",
        `[${header}]: At my pace, then.`,
        "[reserved]: Mind the step.",
      ].join("\n"),
    ).value!;
    const beats = reply.segments as { id: string; requires: string[]; text: string }[];
    assert.deepEqual(
      beats.map(({ text }) => text),
      ["Lane pulls on a coat.", "At my pace, then.", "Mind the step."],
    );
    assert.deepEqual(
      beats.map(({ requires }) => requires.length),
      [0, 1, 0],
    );
    if (header === "follow 1") {
      const [command] = reply.commands as { at: string; source: unknown }[];
      assert.equal(command.at, beats[1].id);
      assert.deepEqual(command.source, [{ segment: beats[1].id }]);
    } else assert.equal((reply.commands as { at: string }[])[0].at, beats[1].id);
  }
  const aloud = "“‘I’ll walk.’ Those were his words. ‘Go on ahead.’”";
  const [report] = parse("[reserved]: " + aloud).value!.segments as { text: string; localPassage?: boolean }[];
  assert.equal(report.text, aloud);
  assert.equal(report.localPassage, undefined);
  const cue = '\n[cue]: {"expression":"smile","look":{"target":"player"}}\n[reserved]: Hello.';
  for (const [header, target] of [
    ["Narration [actors reserved]", "reserved"],
    ["Narration [actors reserved outgoing]", undefined],
    ["Narration [actors player]", undefined],
    ["Narration", undefined],
  ] as const) {
    const reply = decodeTaggedSceneReply(header + ": A chair shifts." + cue, {
      ...captured,
      narrationSpriteTarget: true,
    }).value!;
    if (target) {
      const first = readNarrationReply(reply, actors).segments[0];
      assert.deepEqual(first.staging, [{ characterId: target, expression: "smile", look: { target: "player" } }]);
      assert(!reply.cueRejected);
    } else assert.equal(reply.cueRejected, true);
  }
  assert.equal(parse("Narration [actors reserved]: A chair shifts." + cue).value?.cueRejected, true);
  const soloScene = {
    ...scene,
    activeIds: ["reserved"],
    accompanying: ["outgoing", "bystander"].map((characterId) => ({ characterId, zoneId: "exterior" })),
  };
  const soloCue = (header: string) =>
    decodeTaggedSceneReply(header + ": A chair shifts." + cue, {
      ...captured,
      source: { ...captured.source, scene: soloScene },
      narrationSpriteTarget: true,
    }).value!;
  assert.deepEqual(readNarrationReply(soloCue("Narration"), actors).segments[0].staging, [
    { characterId: "reserved", expression: "smile", look: { target: "player" } },
  ]);
  assert.equal(soloCue("Narration [actors outgoing]").cueRejected, true);
  for (const [header, body, before = ""] of [
    ["[enter 1]", "A boot crosses the threshold."],
    ["[grant-entry 2 escort]", "Take my arm."],
    ["[follow 1 gesture]", "Lane reaches for a coat."],
    ["[reserved] [introduce]", "My name is Lane."],
    ["[reserved] [whisper outgoing]", "Only you can hear this."],
    ["Narration [actors reserved]", "Lane turns."],
    ["[reserved] [agenda]", '{"slot":1,"line":"I work then."}'],
    ["[keep]", '{"owner":"reserved","class":"desire","text":"I want it."}', "[reserved]: I want it.\n"],
    ["[command]", '{"type":"move","who":"neighbor","to":"common"}', "Narration!: A boot crosses the threshold.\n"],
    ["[command]", '{"type":"move","who":"neighbor","to":"common","line":"A boot crosses the threshold."}'],
    ["[cue]", '{"expression":"smile"}', "[reserved]: Right here.\n"],
  ]) {
    const baseline = before + header + ": " + body + "\n[outgoing]: See you.";
    const expected = parse(baseline);
    assert(expected.value, header);
    const variants = [
      header + " " + body,
      header + body,
      header + "： " + body,
      header.replace(/\[([^\]]+)\]/gu, "[ $1 ]") + ": " + body,
      "**" + header + " :** " + body,
      header + ":\n  " + body,
    ];
    if (body.startsWith("{")) variants.push(header + "\n" + JSON.stringify(JSON.parse(body), null, 2));
    for (const variant of variants)
      assert.deepEqual(parse(before + variant + "\n[outgoing]: See you."), expected, variant);
    assert.deepEqual(parse("```text\n" + baseline + "\n```"), expected);
  }
  const pair = "[!reserved]: I will walk with you.\n[follow 1]";
  for (const decision of [
    { type: "move", who: "neighbor", to: "common" },
    { type: "depart", who: "reserved" },
    {
      type: "npc.admit",
      localKey: "new:seller",
      name: "Tess",
      label: "Seller",
      characterization: "A watchful seller.",
    },
  ]) {
    const line = "Boots scuff the threshold.";
    const expected = parse("Narration!: " + line + "\n[command]: " + JSON.stringify(decision));
    assert.ok(expected.value);
    assert.deepEqual(parse("[command]: " + JSON.stringify({ ...decision, line })), expected);
  }
  assert.deepEqual(parse(pair + ":"), parse(pair));
  for (const bad of [
    "[ follow 99 ] No such option.",
    "[grant-entry 1] Wrong family.",
    "[grant-entry 2]:\nShe turns away.",
    "[grant-entry 2]\nShe turns away.",
    "[!outgoing]: I will come.\n[follow 1]:",
    "**[grant-entry 2] Unclosed decoration.",
    "```text\n[grant-entry 2]: An example.\n```",
    '[command] {\n  "type":"move",\n  "type":"depart"\n}',
    '[command]: {"type":"move","who":"neighbor","to":"common","line":"[player]: Yes."}',
    ...["\\u2028", "\\u2029"].map(
      (separator) => `[command]: {"type":"depart","who":"neighbor","line":"They turn.${separator}They leave."}`,
    ),
    '[command]: {"type":"depart","who":"neighbor","line":"", "at":"beat-1"}',
    '[command]: {"type":"move.decide","agrees":true,"who":"reserved","line":"A boot scuffs."}',
  ])
    assert.equal(parse("[reserved]: Hello.\n" + bad).value, null, bad);
  for (const sep of ["\n", "\r\n", "\r", "\u2028", "\u2029"]) {
    const lines = parse(
      "[reserved]: Hello." + sep + '[keep]: {"owner":"reserved","class":"desire","text":"Private wish."}',
    );
    assert.deepEqual(
      (lines.value!.segments as { text: string }[]).map((beat) => beat.text),
      ["Hello."],
    );
    assert.equal((lines.value!.keep as { text: string }[])[0].text, "Private wish.");
  }
  const incomplete = parse('[reserved]: Hello.\n[cue]: {\n "bad":true\n[outgoing]: Goodbye.');
  assert.equal(incomplete.value!.cueRejected, true);
  assert.deepEqual(
    (incomplete.value!.segments as { text: string }[]).map((beat) => beat.text),
    ["Hello.", "Goodbye."],
  );
  const old = { ...captured, normalizedSceneHeaders: undefined };
  const frozen = "[reserved]: Morning.\n[reserved] I will stay.";
  assert.equal((decodeTaggedSceneReply(frozen, old).value!.segments as unknown[]).length, 1);
  assert.equal((parse(frozen).value!.segments as unknown[]).length, 2);
});
await runCase("scene-text/rejection", () => {
  for (const reply of [
    { segments: [{ kind: "dialogue", speakerId: "player", text: "Invented consent." }] },
    {
      segments: [
        { kind: "dialogue", speakerId: "reserved", delivery: "whisper", targetId: "unknown", text: "Private." },
      ],
    },
    { heardPlayerBy: ["reserved"], segments: [] },
    { segments: [{ kind: "dialogue", speakerId: "reserved", text: "Invented audience.", heardBy: ["bystander"] }] },
    { lines: [{ speakerId: "reserved", text: "Retired response" }] },
  ])
    assert.throws(
      () => readNarrationReply(reply, actors),
      "untrusted speech/audience metadata cannot enter the current reply",
    );
});

await runCase("scene-text/ambient-opening", () => {
  const readset = {
    source: { scene },
    npcCandidates: [],
    decisionBeats: true,
    namedSpeechActions: true,
    normalizedSceneHeaders: true,
    orderedSceneBeats: true,
    authoritativeSceneBeats: true,
  } as unknown as NarrationReadset;
  const prefix = "Rain taps on the awning.\n\nSteam lifts from the cobbles.\n";
  const answer = "[reserved]: Good morning.\n[reserved]: How are you?";
  const plain = decodeTaggedSceneReply(prefix + answer, readset).value!;
  const beats = plain.segments as { id: string; kind: string; text: string }[];
  assert.deepEqual(
    beats.map((row) => row.text),
    ["Rain taps on the awning.", "Steam lifts from the cobbles.", "Good morning.", "How are you?"],
  );
  for (const reference of [2, 3, "preface-1"]) {
    const keep = {
      for: ["reserved"],
      class: "information",
      text: "A local conversation.",
      source: [{ segment: reference }],
    };
    const result = decodeTaggedSceneReply(prefix + answer + "\n[keep]: " + JSON.stringify(keep), readset).value!;
    const [saved] = result.keep as { source: { segment: string }[] }[];
    assert.equal(saved.source[0].segment, reference === 2 ? "beat-2" : "unresolved-source");
  }
  assert.equal(decodeTaggedSceneReply(prefix + answer, { ...readset, groundedEntrance: true }).value, null);
  const capturedEntrance = { ...readset, groundedEntrance: true as const, witnessedSceneNarration: true as const };
  assert(decodeTaggedSceneReply(prefix + answer, capturedEntrance).value);
  const entrance = { ...capturedEntrance, groundedEntrance: 2 as const };
  for (const prose of [prefix + answer, "Narration: Rain beads on the window.", "[beat]\nRain falls."]) {
    assert.equal(decodeTaggedSceneReply(prose, entrance).issue, "missing_entrance_viewpoint");
  }
  const doorstep = "Narration [scene]: Rain beads on the window.";
  const besideDoor = decodeTaggedSceneReply(doorstep + "\nTo the left: a bench.", {
    ...entrance,
    relaxedNarrationProse: true,
  });
  assert(besideDoor.value, besideDoor.issue);
  const remainder = "The latch rattles.";
  const shadowed = { ...entrance, npcSpeakerNames: { unavailable: "Scene" } };
  assert.equal(decodeTaggedSceneReply("[Scene]: Rain falls.\n" + remainder, shadowed).value, null);
  assert(decodeTaggedSceneReply(doorstep + "\n" + remainder, shadowed).value);
  const run = decodeTaggedSceneReply(
    [doorstep, remainder, "[beat]", "Narration: Light spills through the gap.", remainder].join("\n\n"),
    entrance,
  );
  assert.deepEqual(
    (run.value?.segments as { text: string; actors?: string[] }[]).map((beat) => [beat.text, beat.actors]),
    [
      ["Rain beads on the window.", undefined],
      [remainder, undefined],
      ["Light spills through the gap.", undefined],
      [remainder, undefined],
    ],
  );
  for (const boundary of [
    answer,
    "Narration [actors player]: You tap twice.",
    "Narration [impression]: The wait feels long.",
    '[cue]: {"sound":"rain"}',
  ]) {
    assert.equal(decodeTaggedSceneReply([doorstep, boundary, "[beat]", remainder].join("\n"), entrance).value, null);
  }
  for (const invalid of [
    '"Come in."',
    'A voice calls, "Come in."',
    'Narration: A voice calls, "Come in."',
    "[npc:unseen] slips the latch.",
    '[command]: {"type":"move"',
  ]) {
    assert.equal(decodeTaggedSceneReply([doorstep, invalid].join("\n"), entrance).value, null);
  }
  assert.equal(decodeTaggedSceneReply("Unknown: Hello.\n" + answer, readset).value, null);
  assert.equal(decodeTaggedSceneReply('Unknown — "Hello."\n' + answer, readset).value, null);
  const current = { ...capturedEntrance, groundedEntrance: undefined, relaxedNarrationProse: true as const };
  const opening = (prose: string, withSpeaker: boolean) =>
    decodeTaggedSceneReply(prose + (withSpeaker ? "\n\n" + answer : ""), current);
  for (const prose of [
    "The lid makes a desk. On it: a slate.",
    "Shopkeeper: six coppers.",
    "Keep in mind: the step tilts.",
    "Enter the hall: a bench waits.",
    "The stencil ends with ]: a broken edge.",
    "Light falls\non the slate.\n\nThe tag reads: six coppers.",
    Array(25).fill("Rain taps.").join("\n"),
  ]) {
    const alone = opening(prose, false);
    const mixed = opening(prose, true);
    assert(alone.value, alone.issue);
    assert(mixed.value, mixed.issue);
    const surroundings = (result: Record<string, unknown>) =>
      readNarrationReply(result, actors)
        .segments.filter((s) => s.kind === "narration")
        .map((s) => s.text);
    assert.deepEqual(surroundings(alone.value), prose.split("\n\n"));
    assert.deepEqual(surroundings(mixed.value), surroundings(alone.value));
  }
  for (const prose of [
    "command: private record",
    "[absent]: Yes.",
    'proposal 1: {"decision":"agree"}',
    'Stranger: "Come in."',
    "Rain taps. [return npc:absent]: Internal record.",
    "return npc:absent: Internal record.",
    "Rain taps [whisper reserved].",
  ])
    for (const withSpeaker of [false, true]) assert.equal(opening(prose, withSpeaker).value, null, prose);
  for (const suffix of ["", "\n" + answer])
    assert.equal(
      decodeTaggedSceneReply("On the sill: a key." + suffix, { ...current, groundedEntrance: 2 }).issue,
      "missing_entrance_viewpoint",
    );
});

await runCase("scene-text/ordered-parts", () => {
  const readset = {
    source: { scene },
    npcCandidates: [],
    orderedSceneBeats: true,
    normalizedSceneHeaders: true,
    explicitSceneEvidence: true,
    authoritativeSceneBeats: true,
    namedSpeechActions: true,
    decisionBeats: true,
  } as unknown as NarrationReadset;
  const parse = (raw: string) => decodeTaggedSceneReply(raw, readset);
  const visible = (raw: string) => {
    const decoded = parse(raw);
    assert(decoded.value, decoded.issue);
    const parts = readNarrationReply(decoded.value, actors);
    const { lines } = narrationLines(
      parts,
      scene,
      "reading-episode",
      scene.startedAt,
      [],
      [],
      undefined,
      undefined,
      readset,
    );
    const saved = coerceSession({ ...scene, lines: JSON.parse(JSON.stringify(lines)) }).lines;
    return publicSceneResponse(saved);
  };
  for (const words of ["Oh", "…", "¿Sí?", "She said ‘stay’", '"No." Her exact words. "Never."']) {
    const published = visible("[reserved]: " + words);
    assert.deepEqual(
      published.map((row) => [row.kind, row.content]),
      [["dialogue", words]],
    );
    assert.equal(sceneReadingSteps(published, "r")[0].text, words);
  }
  assert.equal(sceneReadingSteps(visible("Rain falls.\n\nThe windows darken."), "r").length, 1);
  const open =
    "[beat]\nNarration: The door swings.\n[reserved]: Oh.\n[outgoing]: What?\n[reserved] [whisper outgoing]: Leave the parcel.\n[reserved] [whisper player]: With you.\n[beat]\nNarration: Wind rattles the latch.";
  const published = visible(open);
  const agendaLine = published.find((line) => line.content === "Oh.");
  assert(agendaLine);
  agendaLine.agendaDetail = "Patrol, 20:00–21:00, Workshop";
  const steps = sceneReadingSteps(published, "r");
  assert.doesNotMatch(steps[0].text, /Patrol/);
  assert.equal(steps.length, 2);
  assert.equal(published.length, 5);
  assert.doesNotMatch(JSON.stringify(published), /Leave the parcel/);
  assert.match(
    steps[0].text,
    /door swings[\s\S]*reserved[\s\S]*Oh\.[\s\S]*outgoing[\s\S]*What\?[\s\S]*whispering to you[\s\S]*With you\./,
  );
  assert.equal(steps[1].text, "Wind rattles the latch.");
  const hiddenFirst = visible("[beat]\n[reserved] [whisper outgoing]: Secret.\nNarration: Rain.");
  assert.equal(hiddenFirst[0].readingBeat, hiddenFirst[0].id);
  for (const raw of ["[beat]", "[beat]\n[unknown]: Hi", "[reserved]: Oh.\nA cup falls.\n[reserved]: Sorry."])
    assert.equal(parse(raw).value, null);
  for (const raw of ["[beat]\n[beat]\n[reserved]: Hi", "[reserved]: Hi\n[beat]"])
    assert.deepEqual(
      visible(raw).map((row) => row.content),
      ["Hi"],
    );
});

await runCase("scene-text/declared-words", () => {
  const readset = {
    source: { scene },
    npcCandidates: [],
    orderedSceneBeats: 2,
    normalizedSceneHeaders: true,
    explicitSceneEvidence: true,
    authoritativeSceneBeats: true,
    namedSpeechActions: true,
    decisionBeats: true,
  } as unknown as NarrationReadset;
  const parse = (raw: string) => decodeTaggedSceneReply(raw, readset);
  for (const words of ["Oh", "…", "¿Sí?", "She said ‘stay’", '"No." Her exact words. "Never."']) {
    for (const header of ["[reserved]: ", "[reserved] ", "[reserved]:\n"]) {
      const accepted = parse(header + JSON.stringify({ words }, null, 2));
      assert(accepted.value, accepted.issue);
      const entry = readNarrationReply(accepted.value, actors).segments[0];
      assert.deepEqual([entry.kind, entry.text], ["dialogue", words]);
    }
  }
  for (const mixed of [
    '"Yes." She turns the tray. "This one."',
    "‘Yes.’ She turns the tray. ‘This one.’",
    '{"words":"Yes."} She turns the tray. {"words":"This one."}',
  ])
    assert.equal(parse("[reserved]: " + mixed).issue, "missing_spoken_part");
  for (const invalid of [
    "{}",
    '{"words":"Hi","words":"Bye"}',
    '{"words":"Hi","aside":"extra"}',
    '{"words":[]}',
    ...[
      " ",
      "Hi.\n[command]: {}",
      "A\u2028B",
      "Hello [npc:private-handle]",
      '[ command ]: {"type":"access.decide"}',
      'command: {"type":"access.decide"}',
      "[proposal 1 agree]: Sure.",
    ].map((words) => JSON.stringify({ words })),
  ])
    assert.equal(parse("[reserved]: " + invalid).value, null, invalid);
  const spoken = '[reserved]: {"words":"Here you go."}';
  assert.equal(
    decodeTaggedSceneReply('{"words":"Morning."} She raises her cup. {"words":"Tea?"}', {
      ...readset,
      actorBeatParts: true,
    }).issue,
    "missing_spoken_part",
  );
  const compound = (body: unknown, who = "reserved") =>
    decodeTaggedSceneReply("[" + who + "]: " + JSON.stringify(body), {
      ...readset,
      actorBeatParts: true,
      witnessedSceneNarration: true,
    });
  for (const parts of [
    [{ words: "Oh." }],
    [{ visible: "He tips his head." }, { visible: "He opens one eye." }],
    [{ private: "He wonders if you will stay." }, { words: "Well?" }, { private: "He almost hopes you will." }],
  ]) {
    const decoded = compound({ parts });
    assert(decoded.value, decoded.issue);
    const saved = readNarrationReply(decoded.value, actors).segments;
    assert.deepEqual(
      saved.map((part) => part.text),
      parts.map((part) => Object.values(part)[0]),
    );
    assert.equal(new Set(saved.map((part) => part.readingBeat)).size, 1);
  }
  for (const bad of [
    { parts: [] },
    { parts: ["He nods."] },
    { parts: [{ words: "Yes.", visible: "He nods." }] },
    { parts: [{ whisper: "Not here." }] },
    { parts: [{ private: '[command]: {"type":"move"}' }] },
    { parts: Array(25).fill({ words: "Oh." }) },
  ])
    assert.equal(compound(bad).value, null);
  for (const line of ["...", "One moment."]) {
    const decoded = compound({ parts: [{ words: "One moment." }], line });
    assert(decoded.value, decoded.issue);
    assert.deepEqual(
      readNarrationReply(decoded.value, actors).segments.map((part) => part.text),
      ["One moment."],
    );
  }
  for (const extra of [{ line: "Come in." }, { type: "move" }]) {
    const result = compound({ parts: [{ words: "One moment." }, { visible: "He checks the weight." }], ...extra });
    assert.equal(result.issue, "extra_beat_field");
    assert.equal(result.value, null);
  }
  for (const who of ["player", "absent", "!reserved", "reserved] [whisper outgoing", "proposals", "follow 1"])
    assert.equal(compound({ parts: [{ words: "Yes." }] }, who).value, null, who);
  const reply = '[outgoing]: {"words":"Thanks."}';
  const action = "He takes the parcel.";
  const marked = { ...readset, relaxedNarrationProse: true as const };
  const continuation = (line: string) => decodeTaggedSceneReply("Narration: A sign hangs here.\n\n" + line, marked);
  const opening = decodeTaggedSceneReply("Narration:\nOn the bench: a folded map.", marked);
  assert.equal(readNarrationReply(opening.value, actors).segments[0].text, "On the bench: a folded map.");
  for (const prose of [
    'The chalkboard reads: "Six coppers."',
    "To the left: a bench.",
    "Keep in mind: the step tilts.",
  ])
    assert.equal(
      readNarrationReply(continuation(prose).value, actors).segments[0].text,
      "A sign hangs here.\n\n" + prose,
    );
  for (const line of [
    "command: internal detail",
    "proposals: other",
    "[unknown]: Hi.",
    "reserved: Untyped words.",
    "npc:unknown: Hi.",
    "note: <span>private</span>",
  ])
    assert.equal(continuation(line).value, null, line);
  for (const prefix of ["", "Narration: ", "Narration [scene]: "]) {
    const parsed = parse(spoken + "\n" + prefix + action);
    assert(parsed.value, parsed.issue);
    const parts = readNarrationReply(parsed.value, actors).segments;
    assert(parts[1].kind === "narration" && parts[1].afterSpeech === parts[0].id && !parts[1].actors);
  }
  for (const prefix of ["", "Narration: ", "Narration [scene]: "]) {
    const atEntrance = decodeTaggedSceneReply([spoken, prefix + action].join("\n"), {
      ...readset,
      groundedEntrance: true,
    });
    assert(atEntrance.value, atEntrance.issue);
    assert.equal(readNarrationReply(atEntrance.value, actors).segments.length, 2);
  }
  const emptyCue = parse([spoken, "Narration: " + action, '[cue]: {"staging":[]}'].join("\n"));
  assert(emptyCue.value, emptyCue.issue);
  const emptyPart = readNarrationReply(emptyCue.value, actors).segments[1];
  assert(emptyPart.kind === "narration" && emptyPart.afterSpeech);
  const withCue = parse(
    spoken + "\nNarration: The cup rings.\n" + '[cue]: {"sound":{"sourceId":"reserved","text":"A ring.","loud":true}}',
  );
  assert(withCue.value, withCue.issue);
  const cued = readNarrationReply(withCue.value, actors).segments[1];
  assert(cued.kind === "narration" && cued.sound && !cued.afterSpeech);
  for (const prefix of ["", "Narration: "]) {
    const grouped = parse([spoken, "[beat]", prefix + action, reply].join("\n"));
    assert(grouped.value, grouped.issue);
    const [before, observed, after] = readNarrationReply(grouped.value, actors).segments;
    assert(observed.kind === "narration" && observed.afterSpeech === before.id && !observed.actors);
    assert(observed.readingBeat !== before.readingBeat && observed.readingBeat === after.readingBeat);
    for (const stop of ["[cue]: {}", '[reserved] [whisper outgoing]: {"words":"A secret."}'])
      assert.equal(parse([spoken, stop, "[beat]", action].join("\n")).value, null);
  }
  const addressed = parse('[reserved] [to outgoing]: {"words":"Catch."}\n' + action);
  assert(addressed.value, addressed.issue);
  for (const gap of ["\n", "\n\n"]) {
    const result = parse([spoken, action, reply, '[keep]: {"for":["reserved"],"source":[{"segment":2}]}'].join(gap));
    assert(result.value, result.issue);
    const decoded = readNarrationReply(result.value, actors);
    assert.deepEqual(
      decoded.segments.map(({ kind, text }) => [kind, text]),
      [
        ["dialogue", "Here you go."],
        ["narration", action],
        ["dialogue", "Thanks."],
      ],
    );
    const ambient = decoded.segments[1];
    assert(ambient.kind === "narration" && !ambient.actors && ambient.afterSpeech === decoded.segments[0].id);
    assert.deepEqual((result.value.keep as { source: unknown }[])[0].source, [{ segment: decoded.segments[2].id }]);
  }
  for (const raw of [
    spoken + "\n" + "She says “yes”.",
    spoken + "\n" + action + "\n" + "She says “yes”.",
    '[reserved] [whisper outgoing]: {"words":"A secret."}\n' + action,
    spoken + "\n[cue]: {}\n" + action,
    '[!reserved]: {"words":"Come in."}\n' + action,
    spoken + '\n[keep]: {"text":"unfinished"\n' + action,
  ])
    assert.equal(parse(raw).value, null, raw);
  for (const grouped of [false, true]) {
    const playback = (withHidden: boolean) => {
      const raw = [
        ...(grouped ? ["[beat]"] : []),
        '[reserved]: {"words":"Main."}',
        ...(withHidden ? ['[reserved] [whisper outgoing]: {"words":"Hidden."}'] : []),
        '[reserved] [aside]: {"words":"An aside."}',
      ].join("\n");
      const decoded = parse(raw);
      assert(decoded.value, decoded.issue);
      const { lines } = narrationLines(
        readNarrationReply(decoded.value, actors),
        scene,
        "episode",
        scene.startedAt,
        [],
        [],
        undefined,
        undefined,
        readset,
      );
      const steps = sceneReadingSteps(
        publicSceneResponse(coerceSession({ ...scene, lines: JSON.parse(JSON.stringify(lines)) }).lines),
        "reply",
      );
      return steps.map(({ text, asides }) => [text, asides.map((part) => part.content)]);
    };
    const expected = grouped
      ? [["Main.", ["An aside."]]]
      : [
          ["Main.", []],
          ["reserved (aside) An aside.", []],
        ];
    assert.deepEqual(playback(false), expected);
    assert.deepEqual(playback(true), expected);
  }
  for (let size = 1; size <= 6; size++)
    for (let mask = 0; mask < 2 ** size; mask++)
      for (const grouped of [true, false]) {
        const sequence = Array.from({ length: size }, (_, i) => (mask & (1 << i) ? "dialogue" : "narration"));
        const raw = sequence.map((kind, i) =>
          kind === "dialogue" ? "[reserved]: " + JSON.stringify({ words: "Word " + i }) : "Narration: Gesture " + i,
        );
        const decoded = parse([...(grouped ? ["[beat]"] : []), ...raw].join("\n"));
        assert(decoded.value, decoded.issue);
        const { lines } = narrationLines(
          readNarrationReply(decoded.value, actors),
          scene,
          "episode",
          scene.startedAt,
          [],
          [],
          undefined,
          undefined,
          readset,
        );
        const saved = coerceSession({ ...scene, lines: JSON.parse(JSON.stringify(lines)) }).lines;
        const visible = publicSceneResponse(saved);
        assert.deepEqual(
          visible.map((line) => line.kind),
          sequence,
        );
        assert.equal(sceneReadingSteps(visible, "turn").length, grouped ? 1 : size);
      }
});
