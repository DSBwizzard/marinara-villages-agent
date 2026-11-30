// Test cases: narration-acceptance/redesign-evidence, narration-acceptance/atomic-episode, narration-acceptance/important-retention, narration-acceptance/independent-failure, narration-acceptance/ordinary-dialogue, narration-acceptance/requested-memory, narration-acceptance/lost-ack, narration-acceptance/protection-race, narration-acceptance/conflicting-head, narration-acceptance/combined-source-order, narration-acceptance/frozen-source-scope, narration-acceptance/shared-room-provenance, narration-acceptance/player-movement, narration-acceptance/dropped-movement, narration-acceptance/inherited-private-context, narration-acceptance/inherited-room-context, narration-acceptance/anonymous-metadata, narration-acceptance/anonymous-experience, narration-acceptance/private-relationship-replay, narration-acceptance/romantic-interest, narration-acceptance/unspoken-relationship-answer, narration-acceptance/unwitnessed-relationship-and-room-target, narration-acceptance/passive-actor-notes, narration-acceptance/visitor-introduction
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { defaultVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import type { VillageState } from "../packages/villages/src/server/domain/models/world.js";
import { readVillagerCard } from "../packages/villages/src/server/adapters/engine/catalog.js";
import { snapshotFromCard } from "../packages/villages/src/server/domain/rules/resident-card-snapshot.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import { establishPlace } from "./helpers/places.fixture.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import {
  continuityHolderKey,
  protectContinuity,
  continuityViews,
  continuityProtectionUnits,
  continuityKnowledge,
  continuitySourceUnit,
  continuityProtectionFingerprint,
} from "../packages/villages/src/server/domain/rules/continuity.js";
import {
  episodeSourceGraph,
  readAcceptedEpisode,
  episodeUnit,
} from "../packages/villages/src/server/domain/decoding/episode-codec.js";
import {
  narrationContinuityContext,
  fittedNarrationReadset,
  narrationProtectionFingerprint,
} from "../packages/villages/src/server/domain/rules/narration-context.js";
import {
  acceptNarrationContinuity,
  acceptedNarrationEpisode,
  type NarrationPublication,
} from "../packages/villages/src/server/domain/rules/narration-acceptance.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { decodeTaggedSceneReply } from "../packages/villages/src/server/domain/rules/tagged-scene-reply.js";
import { addRepairMemory } from "../packages/villages/src/server/domain/rules/repair-memory.js";
import { describeSceneReplyValidation } from "../packages/villages/src/server/features/scenes/error-details.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import {
  encodeContinuityPages,
  decodeContinuityPagesSync,
} from "../packages/villages/src/server/adapters/storage/continuity-pages.js";
import { gmEpisodeView, actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { assertContinuityRetention } from "../packages/villages/src/server/domain/rules/continuity-retention.js";
import { captureContinuityContext } from "../packages/villages/src/server/domain/rules/continuity-context.js";
import { acceptResidentLetter } from "../packages/villages/src/server/domain/rules/mail-delivery.js";
import {
  continuityRelationships,
  dueRelationshipAnswers,
  recordClosedRelationshipScene,
} from "../packages/villages/src/server/domain/rules/continuity-library.js";

const at = "2026-11-09T12:00:00.000Z",
  later = "2026-11-09T12:01:00.000Z";
function fixture(
  input = "I think privately that I am nervous. I say, “My mother taught me weaving.”\n  🪑",
  visitor = false,
) {
  const state: VillageState = { ...defaultVillageState(), seed: "world", setupAt: at, foundedAt: at };
  const place = establishPlace(
    state,
    {
      name: "Lantern",
      description: "A restaurant.",
      controllers: ["mara"],
      people: [{ ref: "mara", name: "Mara", characterization: "A reserved host.", role: "Proprietor" }],
      zones: [{ id: "parlor", name: "Parlor", kind: "public", description: "Wooden tables." }],
    },
    "lantern",
    "map",
    "request:place",
    at,
    true,
  );
  const id = visitor ? "visitor-mara" : Object.keys(state.worldPlaces.npcs)[0];
  if (visitor) {
    const card = readVillagerCard({ id, comment: "", data: { name: "Mara" } });
    state.visitors = [
      {
        characterId: id,
        incarnation: "visiting-mara",
        addedAt: at,
        letterFontId: "caveat",
        cardSnapshot: { ...snapshotFromCard(card, 1), capturedAt: at },
        visitsRevision: "visits-enabled",
        visitsEnabled: true,
      },
    ];
  }
  const scene = zoneEventScene(
    coerceSession({
      version: 5,
      id: "scene",
      placeId: place.id,
      placeName: "Lantern",
      zoneId: "parlor",
      villageSeed: state.seed,
      sceneRevision: 1,
      startedAt: at,
      lastActivityAt: at,
      status: "active",
      activeIds: [id],
      participants: [{ characterId: id, name: "Mara", doing: "Talking" }],
      sceneAttendance: {
        capturedAt: at,
        layout: captureSceneLayout(place.location),
        occupants: [{ characterId: id, name: "Mara", doing: "Talking", zoneId: "parlor" }],
      },
    }),
    place.location,
  );
  const source = { input: "My mother taught me weaving.", ground: { kind: "spoken", to: [id] } };
  const keep = {
    id: "remember",
    for: [id],
    text: "The player said their mother taught them weaving.",
    source: [source],
  };
  function publication(
    raw: Record<string, unknown>,
    operation = "operation",
    separateRecallFromEvidence = false,
    rememberFor?: string,
  ): NarrationPublication {
    const context = narrationContinuityContext(
      state,
      scene,
      place.location,
      operation,
      input,
      at,
      separateRecallFromEvidence,
      false,
      rememberFor,
    );
    const readset = fittedNarrationReadset(
      state,
      context,
      context.parts.flatMap((part) => (part.block.evidenceId ? [part.block.evidenceId] : [])),
    );
    return {
      readset,
      raw,
      responseDigest: memoryHash(raw),
      native: { effects: [], receipts: {}, sources: {}, moves: [], playerMoves: [], admissions: [] },
    };
  }
  return {
    state,
    scene,
    id,
    input,
    keep,
    publication,
    response: (requires: string[] = []) => [
      { kind: "dialogue", speakerId: id, id: "reply", text: "I will remember what you told me.", requires },
    ],
  };
}

await runCase("narration-acceptance/redesign-evidence", () => {
  const said = "The blue kettle is ready.";
  const f = fixture('*I wave.* "' + said + '" (I think "The buried gold is in the shed.")');
  const speech = { input: said, ground: { kind: "spoken", to: [f.id], at: "start" } };
  const note = "Player said the blue kettle is ready.";
  const raw = {
    segments: [{ kind: "dialogue", speakerId: f.id, text: "You will find the stash in the outbuilding." }],
    keep: [
      { id: "kettle", for: [f.id, "player"], class: "information", text: note, source: [speech], independent: true },
      {
        id: "unfounded",
        for: [f.id],
        class: "information",
        text: "There is a stash.",
        source: [speech],
        independent: true,
      },
    ],
  };
  const publication = f.publication(raw, "fresh-initial");
  publication.readset.taggedSceneReply = true;
  publication.readset.playerNavigation = "explicit";
  publication.readset.source.classifyPlayerSpeech = true;
  const outcome = acceptNarrationContinuity(f.state, publication, "fresh-initial", later);
  assert.equal(outcome.held, false);
  const episode = outcome.episode!;
  assert.equal(episode.segments.length, 1, "the published exchange still has its dialogue");
  const witness = continuityActor(f.state, f.id)!;
  const player = continuityActor(f.state, "player")!;
  const seen = actorEpisodeView(episode, f.state.continuity, witness, f.state.episodes)!;
  assert.deepEqual([...new Set(seen.input.map((row) => row.text))], [said]);
  assert.deepEqual(seen.segments, [], "an unverified paraphrase stays out of character recall");
  assert.equal(f.state.continuity.records.length, 1);
  assert(Object.hasOwn(f.state.continuity.records[0].heads, continuityHolderKey(witness)));
  assert(!Object.hasOwn(f.state.continuity.records[0].heads, continuityHolderKey(player)));
  const replay = acceptNarrationContinuity(f.state, publication, "fresh-initial", later);
  assert.equal(replay.replayed, true);
  assert.equal(f.state.episodes.records.length, 1);
  const diagnostic = describeSceneReplyValidation({
    acceptance: { status: "applied", rejected: outcome.rejected },
  } as Parameters<typeof describeSceneReplyValidation>[0]);
  assert.deepEqual(diagnostic?.checks, [{ code: "memory_source_ineligible", path: ["source"] }]);

  for (const [input, eligible, distant = false, meaning = note, excerpt = said] of [
    [`*I wave.* "${said}" (I think about a hidden stash.)`, true],
    [
      '"I have more cups in the kitchen."',
      true,
      false,
      "Player said they have more cups in the kitchen.",
      "I have more cups in the kitchen.",
    ],
    [
      '"I leave at 6 a.m. Monday if skies clear."',
      false,
      false,
      "Player said they leave at 6 a.m.",
      "I leave at 6 a.m.",
    ],
    [
      '"I will sell it... If you find my dog first."',
      false,
      false,
      "Player said they will sell it...",
      "I will sell it...",
    ],
    [`"${said}"`, false, false, said],
    [
      `"${said}" I think the hidden stash is in the shed.`,
      false,
      false,
      "Player said the hidden stash is in the shed.",
    ],
    [
      '"I never left Mara near the docks."',
      false,
      false,
      "Player said they left Mara near the docks.",
      "I never left Mara near the docks.",
    ],
    ['"I never said the blue kettle is ready."', false, false, note, "the blue kettle is ready."],
    [`I privately think "${said}"`, false],
    [`*I privately repeat ${said}* "${said}"`, false],
    [`"${said}"`, false, true],
  ] as const) {
    const tagged = fixture(input);
    if (distant) tagged.scene.sceneAttendance!.occupants[0].zoneId = "exterior";
    const saved = tagged.publication({}, "tagged-exact-input");
    if (eligible)
      addRepairMemory(tagged.state, "unrelated-repair", tagged.id, "Mara keeps her coat by the door.", later);
    saved.readset.taggedSceneReply = true;
    saved.readset.playerNavigation = "explicit";
    saved.readset.source.classifyPlayerSpeech = true;
    const reply = [
      distant ? "Narration: Rain taps against the window." : `[${tagged.id}]: I'll bring some cups.`,
      "[memory]: " + JSON.stringify({ for: tagged.id, text: meaning, source: { input: excerpt } }),
    ].join("\n");
    const parsed = decodeTaggedSceneReply(reply, saved.readset).value;
    assert.ok(parsed);
    saved.raw = parsed;
    saved.responseDigest = memoryHash(reply);
    const result = acceptNarrationContinuity(tagged.state, saved, "tagged-exact-input", later);
    assert.equal(result.held, false);
    assert.equal(result.episode?.segments.length, 1);
    assert.equal(result.rejected.length, eligible ? 0 : 1, input);
    const written = tagged.state.continuity.versions.filter((version) => !version.administrative);
    assert.equal(written.length, eligible ? 1 : 0, input);
    if (!eligible) continue;
    const [version] = written;
    assert.equal(version.text, meaning);
    assert.equal(version.sources[0].unitId, "input");
    assert.equal(version.sources[0].excerpt, excerpt);
    assert.deepEqual(
      version.sources[0].perceptions.map(({ actorId }) => actorId),
      [tagged.id],
    );
    const holder = continuityActor(tagged.state, tagged.id)!;
    const accepted = result.episode!;
    if (input.includes("think"))
      assert.deepEqual(
        actorEpisodeView(accepted, tagged.state.continuity, holder, tagged.state.episodes)?.segments,
        [],
      );
    assert.equal(acceptNarrationContinuity(tagged.state, saved, "tagged-exact-input", later).replayed, true);
    const record = tagged.state.continuity.records.find((row) => row.id === version.rootId)!;
    const key = continuityHolderKey(holder);
    tagged.state.continuity = protectContinuity(
      tagged.state.continuity,
      { id: record.id, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } },
      [holder],
      "forget-exact-input",
      later,
      { forget: true },
    );
    assert.deepEqual(actorEpisodeView(accepted, tagged.state.continuity, holder, tagged.state.episodes)?.input, []);
  }

  const older = fixture('"The chapel doors are open."');
  function taggedPublication(operation: string, raw: Record<string, unknown> = {}) {
    const publication = older.publication(raw, operation);
    publication.readset.taggedSceneReply = true;
    publication.readset.playerNavigation = "explicit";
    publication.readset.source.classifyPlayerSpeech = true;
    return publication;
  }
  const past = acceptNarrationContinuity(
    older.state,
    taggedPublication("earlier-source", { segments: older.response() }),
    "earlier-source",
    at,
  );
  const heard = past.episode!.grounding.find((source) => source.unitId === "input" && source.kind === "speech")!;
  const resident = continuityActor(older.state, older.id)!;
  function olderProposal(operation: string) {
    const publication = taggedPublication(operation);
    publication.readset.source.historical["h:prior"] = heard;
    publication.readset.admission.provenance = {
      [continuityHolderKey(resident)]: [continuitySourceUnit(heard)],
    };
    publication.raw = decodeTaggedSceneReply(
      `[${older.id}]: The lighthouse is closed.\n` +
        "[memory]: " +
        JSON.stringify({ for: older.id, text: "Player said the chapel doors are open.", source: "h:prior" }) +
        "\n[keep]: " +
        JSON.stringify({
          id: "generated-beat",
          for: [older.id],
          class: "information",
          text: "Heard that the lighthouse is closed.",
          source: [{ segment: 1 }],
          independent: true,
        }),
      publication.readset,
    ).value!;
    publication.responseDigest = memoryHash(publication.raw);
    return publication;
  }
  const recalled = acceptNarrationContinuity(older.state, olderProposal("older-note"), "older-note", later);
  assert.equal(recalled.held, false);
  assert.deepEqual(
    recalled.rejected.map((effect) => effect.id),
    ["generated-beat"],
  );
  assert.equal(older.state.continuity.versions[0].sources[0].episodeId, past.episode!.id);
  const pending = olderProposal("older-stale");
  const record = older.state.continuity.records[0];
  const key = continuityHolderKey(resident);
  older.state.continuity = protectContinuity(
    older.state.continuity,
    { id: record.id, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } },
    [resident],
    "forget-past-source",
    later,
    { forget: true },
  );
  const stale = acceptNarrationContinuity(older.state, pending, "older-stale", later);
  assert.equal(stale.held, false);
  assert.equal(stale.episode?.segments.length, 1);
  assert.equal(stale.rejected.length, 2);
  assert.equal(older.state.continuity.records.length, 1);

  const qualified = fixture('"I leave at 6 a.m. Monday if skies clear."');
  const initial = qualified.publication({ segments: qualified.response() }, "qualified");
  initial.readset.taggedSceneReply = true;
  initial.readset.playerNavigation = "explicit";
  initial.readset.source.classifyPlayerSpeech = true;
  const qualifiedEpisode = acceptNarrationContinuity(qualified.state, initial, "qualified", at).episode!;
  const original = qualifiedEpisode.grounding.find((source) => source.unitId === "input" && source.kind === "speech")!;
  const clipped = "I leave at 6 a.m.";
  const laterRequest = qualified.publication({}, "qualified-recall");
  laterRequest.readset.taggedSceneReply = true;
  laterRequest.readset.source.historical["h:clipped"] = {
    ...original,
    excerpt: clipped,
    range: { start: original.range!.start, end: original.range!.start + clipped.length },
  };
  laterRequest.raw = decodeTaggedSceneReply(
    `[${qualified.id}]: I see.\n` +
      "[memory]: " +
      JSON.stringify({ for: qualified.id, text: "Player said they leave at 6 a.m.", source: "h:clipped" }),
    laterRequest.readset,
  ).value!;
  laterRequest.responseDigest = memoryHash(laterRequest.raw);
  const clippedProposal = acceptNarrationContinuity(qualified.state, laterRequest, "qualified-recall", later);
  assert.equal(clippedProposal.held, false);
  assert.equal(clippedProposal.rejected.length, 1);
  assert.equal(qualified.state.continuity.records.length, 0);

  const privateAccount = fixture(`"${said}"`, true);
  const other = Object.keys(privateAccount.state.worldPlaces.npcs)[0];
  const privateId = addRepairMemory(
    privateAccount.state,
    "private-account",
    other,
    "A hidden purse is in the shed.",
    at,
  );
  const savedPrivate = privateAccount.state.continuity.records[0];
  const privateKey = continuityHolderKey(continuityActor(privateAccount.state, other)!);
  const attempted = privateAccount.publication(
    {
      segments: privateAccount.response(),
      keep: [
        {
          id: "inherit-private-text",
          replace: privateId,
          for: [privateAccount.id],
          class: "information",
          source: [{ input: said, ground: { kind: "spoken", to: [privateAccount.id], at: "start" } }],
          independent: true,
        },
        {
          id: "words-as-action",
          for: [privateAccount.id],
          class: "information",
          text: note,
          source: [{ input: said, ground: { kind: "visible-action", to: [privateAccount.id], at: "start" } }],
          independent: true,
        },
      ],
    },
    "private-conflicts",
  );
  attempted.readset.taggedSceneReply = true;
  attempted.readset.playerNavigation = "explicit";
  attempted.readset.source.classifyPlayerSpeech = true;
  attempted.readset.admission.supplied = [
    {
      id: privateId,
      recordRevision: savedPrivate.revision,
      heads: { [privateKey]: savedPrivate.heads[privateKey].revision },
    },
  ];
  const rejected = acceptNarrationContinuity(privateAccount.state, attempted, "private-conflicts", later);
  assert.equal(rejected.held, false);
  assert.deepEqual(
    rejected.rejected.map((effect) => effect.id),
    ["inherit-private-text", "words-as-action"],
  );
  assert.equal(privateAccount.state.continuity.versions.length, 1);
});

await runCase("narration-acceptance/visitor-introduction", () => {
  const f = fixture("Hello, I'm glad I caught you.", true);
  const silent = f.publication(
    { segments: [{ id: "silent", kind: "narration", text: "Footsteps cross the room." }] },
    "silent",
  );
  assert.equal(acceptNarrationContinuity(f.state, silent, "silent", later).held, false);
  assert.equal(f.state.visitors![0].firstMetAt, undefined);
  const introduction = f.publication({ segments: f.response() }, "introduction");
  assert.equal(acceptNarrationContinuity(f.state, introduction, "introduction", later).held, false);
  assert.equal(f.state.visitors![0].firstMetAt, at);
  assert.equal(acceptNarrationContinuity(f.state, introduction, "introduction", later).replayed, true);
});

await runCase("narration-acceptance/requested-memory", () => {
  const fact = "My mother taught me weaving";
  const input = `"Mara, please remember this for future visits: ${fact}."`;
  const frozen = (publication: NarrationPublication, f: ReturnType<typeof fixture>, start = f.input.indexOf(fact)) => {
    publication.readset.requestedMemory = { start, end: start + fact.length, recipientId: f.id };
    publication.readset.codeRequestedMemory = true;
    return publication;
  };
  for (const variant of ["missing", "wrong-text", "wrong-recipient", "wrong-source", "valid", "legacy"] as const) {
    const f = fixture(input);
    const keep = {
      ...f.keep,
      class: "information",
      text: variant === "wrong-text" ? "Player said: I hate weaving" : "Player said: " + fact + ".",
      for: variant === "wrong-recipient" ? ["player"] : [f.id],
      source: [
        {
          input: variant === "wrong-source" ? "please remember this for future visits" : fact,
          ground: { kind: "spoken", to: [f.id, "player"] },
        },
      ],
    };
    const publication = f.publication(
      {
        segments: f.response(variant === "valid" ? ["remember"] : []),
        ...(variant === "missing" || variant === "legacy" ? {} : { keep: [keep] }),
      },
      "operation",
      true,
    );
    frozen(publication, f);
    assert.deepEqual(publication.readset.requestedMemory, {
      start: input.indexOf(fact),
      end: input.indexOf(fact) + fact.length,
      recipientId: f.id,
    });
    assert.equal(publication.readset.codeRequestedMemory, true);
    delete publication.readset.codeRequestedMemory;
    if (variant === "legacy") delete publication.readset.requestedMemory;
    const result = acceptNarrationContinuity(f.state, publication, "memory", later);
    assert.equal(result.held, variant !== "valid" && variant !== "legacy", variant);
    assert.equal(f.state.continuity.versions.length, variant === "valid" ? 1 : 0);
    assert.equal(f.state.episodes.records.length, result.held ? 0 : 1);
    if (variant === "valid")
      assert.equal(acceptNarrationContinuity(f.state, publication, "memory", later).episode?.id, result.episode?.id);
  }
  for (const casual of [
    `Mara, please remember this for future visits: ${fact}.`,
    `"Mara, "please remember this: ${fact}"`,
    `“Mara, please remember this: ${fact}"`,
    "Mara, please remember that weaving memory.",
    "Mara, do you remember this: the weaving?",
    "Mara, remember this: I weave. How are you?",
    'Mara, I think "please remember this: I weave".',
  ]) {
    assert.equal(fixture(casual).publication({}, "operation", true).readset.requestedMemory, undefined);
  }
  const repeated = fixture(`  “Mara, remember this for ${fact}: ${fact}. ”  `);
  const raw = { segments: repeated.response(["remember-fact"]) };
  const publication = frozen(repeated.publication(raw, "operation", true), repeated, repeated.input.lastIndexOf(fact));
  const result = acceptNarrationContinuity(repeated.state, publication, "remember", later);
  assert.equal(result.held, false);
  const [version] = repeated.state.continuity.versions;
  assert.equal(version.text, "Player said: " + fact);
  assert.equal(version.sources[0].range?.start, repeated.input.lastIndexOf(fact));
  assert.deepEqual(
    version.sources[0].perceptions.map((row) => row.actorId),
    [repeated.id],
  );
  assert.equal(Object.hasOwn(raw, "keep"), false);
  acceptNarrationContinuity(repeated.state, publication, "remember", later);
  assert.equal(repeated.state.continuity.versions.length, 1);
  const direct = fixture("  L’été, je tricote.  ");
  const explicit = direct.publication({ segments: direct.response(["remember-fact"]) }, "operation", true, direct.id);
  assert.equal(explicit.readset.codeRequestedMemory, true);
  const outsider = {
    ...explicit,
    raw: { segments: [{ kind: "dialogue", speakerId: "other", text: "L’été, je tricote." }] },
  };
  assert.throws(
    () => acceptNarrationContinuity(direct.state, outsider, "memory", later),
    /only the reminder recipient/,
  );
  assert.equal(direct.state.continuity.versions.length, 0);
  const savedReminder = acceptNarrationContinuity(direct.state, explicit, "memory", later);
  assert.equal(savedReminder.held, false);
  assert.equal(savedReminder.episode!.segments[0].kind, "whisper");
  assert.equal(savedReminder.episode!.segments[0].targetId, "player");
  const [savedDirect] = direct.state.continuity.versions;
  assert.equal(savedDirect.text, "Player said: L’été, je tricote.");
  assert.deepEqual(
    savedDirect.sources[0].perceptions.map(({ actorId }) => actorId),
    [direct.id],
  );
  const noisy = fixture("I’ll mark the index with a blue ribbon. Please keep that between us.");
  const noisyReply = noisy.publication(
    {
      segments: [
        {
          kind: "dialogue",
          speakerId: noisy.id,
          text: "I've remembered it and passed it on.",
          requires: ["extra-note"],
        },
      ],
      keep: [{ ...noisy.keep, id: "extra-note", for: ["player"] }],
    },
    "noisy-reminder",
    true,
    noisy.id,
  );
  assert.equal(noisyReply.readset.codeRequestedMemory, true);
  const recoveredReminder = acceptNarrationContinuity(noisy.state, noisyReply, "noisy-reminder", later);
  assert.equal(recoveredReminder.held, false);
  assert.deepEqual(
    recoveredReminder.episode!.segments.map(({ kind, speakerId, targetId, content }) => ({
      kind,
      speakerId,
      targetId,
      content,
    })),
    [{ kind: "whisper", speakerId: noisy.id, targetId: "player", content: "I'll remember that." }],
  );
  assert.deepEqual(
    noisy.state.continuity.versions.map(({ text }) => text),
    ["Player said: " + noisy.input],
  );
  assert.deepEqual(
    noisy.state.continuity.versions[0].sources[0].perceptions.map(({ actorId }) => actorId),
    [noisy.id],
  );
  assert.throws(() => direct.publication({}, "operation", true, "absent"), /someone in this Zone/);
  const group = fixture(`"Remember this: ${fact}."`, true);
  const other = Object.keys(group.state.worldPlaces.npcs)[0];
  const attending = { characterId: other, name: "Another resident", doing: "Listening" };
  group.scene.participants.push(attending);
  group.scene.activeIds.push(other);
  group.scene.sceneAttendance!.occupants.push({ ...attending, zoneId: group.scene.zoneId! });
  group.scene.contactGeneration!.actorIds!.push(other);
  const question = { ...group.response()[0], text: "Which of us would you like to remember this?" };
  const groupRequest = group.publication({ segments: [question] }, "operation", true);
  assert.equal(groupRequest.readset.requestedMemory, undefined);
  assert.equal(groupRequest.readset.codeRequestedMemory, undefined);
  assert.equal(acceptNarrationContinuity(group.state, groupRequest, "ask-recipient", later).held, false);
  assert.equal(group.state.continuity.versions.length, 0);
  for (const aside of ["*I use the west peg*", "I think privately that I use the west peg", "[I use the west peg]"])
    assert.equal(
      fixture(`"Mara, remember this: ${aside}"`).publication({}, "operation", true).readset.codeRequestedMemory,
      undefined,
    );
  const admitted = fixture(`Mara, remember this: ${fact}.`);
  const captured = admitted.publication({ segments: admitted.response(["remember-fact"]) }, "saved-operation", true);
  captured.readset.requestedMemory = {
    start: admitted.input.indexOf(fact),
    end: admitted.input.indexOf(fact) + fact.length,
    recipientId: admitted.id,
  };
  captured.readset.codeRequestedMemory = true;
  assert.equal(
    acceptNarrationContinuity(admitted.state, captured, "saved-memory", later).held,
    false,
    "an older admitted request retains its captured speech and exact evidence",
  );
  assert.equal(admitted.state.continuity.versions[0].text, "Player said: " + fact);
  const protectedWorld = fixture(input);
  acceptNarrationContinuity(
    protectedWorld.state,
    protectedWorld.publication(
      {
        segments: protectedWorld.response(),
        keep: [protectedWorld.keep],
      },
      "seed-memory",
    ),
    "seed-memory",
    later,
  );
  const holder = continuityActor(protectedWorld.state, protectedWorld.id)!;
  const root = protectedWorld.state.continuity.records[0];
  const key = continuityHolderKey(holder);
  protectedWorld.state.continuity = protectContinuity(
    protectedWorld.state.continuity,
    { id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } },
    [holder],
    "forget",
    later,
    { forget: true },
  );
  const screened = protectedWorld.publication(
    { segments: protectedWorld.response() },
    "screened",
    true,
    protectedWorld.id,
  );
  assert(screened.readset.requestedMemory && screened.readset.admission.protectedRoots.length);
  assert.equal(screened.readset.codeRequestedMemory, true);
  assert.equal(acceptNarrationContinuity(protectedWorld.state, screened, "screened", later).held, false);
  const collision = fixture(input);
  const collisionPublication = collision.publication(
    { segments: collision.response(), keep: [{ ...collision.keep, id: "remember-fact" }] },
    "operation",
    true,
  );
  frozen(collisionPublication, collision);
  assert.throws(() => acceptNarrationContinuity(collision.state, collisionPublication, "remember", later), /reserved/u);
  assert.equal(collision.state.continuity.versions.length, 0);
  const echo = {
    id: "remember-fact",
    for: [collision.id],
    class: "information",
    text: "The player uses the west peg.",
    source: [{ input: fact + ".", ground: { kind: "spoken", to: [collision.id] } }],
  };
  const echoed = collision.publication(
    {
      segments: [
        ...collision.response(["remember-fact"]),
        { kind: "dialogue", speakerId: collision.id, text: "The other peg stays free.", delivery: "aside" },
      ],
      keep: [echo],
    },
    "echoed",
    true,
  );
  frozen(echoed, collision);
  echoed.readset.recoverCodeMemoryEcho = true;
  for (const keep of [
    [{ ...echo, for: ["player"] }],
    [{ ...echo, replace: "elsewhere" }],
    [{ ...echo, source: [] }],
    [echo, collision.keep],
  ])
    assert.throws(
      () => acceptNarrationContinuity(collision.state, { ...echoed, raw: { ...echoed.raw, keep } }, "echo", later),
      /reserved/u,
    );
  const saved = acceptNarrationContinuity(collision.state, echoed, "echo", later);
  assert.equal(saved.held, false);
  assert.equal(collision.state.continuity.versions.length, 1);
  assert.equal(collision.state.continuity.versions[0].text, "Player said: " + fact);
  assert.equal(saved.episode?.segments[1].presentation, "aside");
  assert.deepEqual(echoed.raw.keep, [echo]);
});

await runCase("narration-acceptance/ordinary-dialogue", () => {
  for (const [variant, held] of [
    ["exact", false],
    ["wrong-speaker", true],
    ["ambiguous", true],
    ["legacy", true],
  ] as const) {
    const f = fixture();
    const segments = [{ kind: "dialogue", speakerId: f.id, text: "I'll bring the lantern at dusk." }];
    if (variant === "ambiguous") segments.push({ ...segments[0] });
    const raw = {
      segments,
      keep: [
        {
          ...f.keep,
          owner: f.id,
          class: "commitment",
          text: "Mara will bring the lantern at dusk.",
          source: [{ speakerId: variant === "wrong-speaker" ? "player" : f.id, quote: "bring the lantern at dusk" }],
        },
      ],
    };
    const p = f.publication(raw);
    p.readset.positionedSceneSources = true;
    if (variant !== "legacy") p.readset.quotedSceneSources = true;
    const result = acceptNarrationContinuity(f.state, p, "quoted", later);
    assert.equal(result.held, held, variant);
    assert.equal(f.state.continuity.versions[0]?.sources[0].actorId, held ? undefined : f.id);
    assert.equal(raw.keep[0].source[0].quote, "bring the lantern at dusk");
  }
  {
    const f = fixture();
    const raw = { segments: [{ kind: "dialogue", speakerId: f.id, text: "A brief aside.", delivery: "aside" }] };
    const p = f.publication(raw);
    assert.throws(() => acceptNarrationContinuity(f.state, p, "old-aside", later), /delivery/u);
    p.readset.ordinaryFormatRecovery = true;
    assert.throws(
      () =>
        acceptNarrationContinuity(
          f.state,
          { ...p, raw: { segments: [{ ...raw.segments[0], targetId: "player" }] } },
          "targeted-aside",
          later,
        ),
      /delivery/u,
    );
    const result = acceptNarrationContinuity(f.state, p, "aside", later);
    assert.equal(result.held, false);
    assert.deepEqual(result.episode?.segments[0]?.heardBy?.toSorted(), [f.id, "player"].toSorted());
    assert.equal(raw.segments[0].delivery, "aside");
  }
  {
    const f = fixture();
    const aside = { kind: "dialogue", speakerId: f.id, text: "A brief aside.", delivery: "aside" };
    const mixed = { segments: [aside], keep: [f.keep] };
    const p = f.publication(mixed);
    p.readset.ordinaryFormatRecovery = 5;
    assert.throws(() => acceptNarrationContinuity(f.state, p, "saved-mixed-aside", later), /delivery/u);
    p.readset.ordinaryFormatRecovery = 6;
    assert.throws(
      () =>
        acceptNarrationContinuity(
          f.state,
          { ...p, raw: { ...mixed, segments: [{ ...aside, targetId: "player" }] } },
          "mixed-targeted-aside",
          later,
        ),
      /delivery/u,
    );
  }
  {
    const f = fixture();
    const line = { ...f.response()[0], witnessedWords: { ref: "h:1515.1" } };
    const { requires: _requires, ...ordinary } = line;
    const p = f.publication({ segments: [ordinary] });
    p.readset.positionedSceneSources = true;
    assert.throws(() => acceptNarrationContinuity(f.state, p, "old", later), /witnessedWords/u);
    p.readset.stripSceneHistoryDecoration = true;
    assert.equal(acceptNarrationContinuity(f.state, p, "fixed", later).held, false);
    assert.equal(f.state.continuity.versions.length, 0);
    assert.deepEqual(p.raw, { segments: [ordinary] });
    const effect = f.publication({ segments: [line], keep: [f.keep] }, "effect-operation");
    effect.readset.positionedSceneSources = true;
    effect.readset.stripSceneHistoryDecoration = true;
    assert.throws(() => acceptNarrationContinuity(f.state, effect, "effect", later), /witnessedWords/u);
  }
  {
    const f = fixture();
    const line = { kind: "narration", text: "Mara tilts the rack.", place: "by the shelf" };
    const raw = { segments: [line] };
    const p = f.publication(raw);
    assert.throws(() => acceptNarrationContinuity(f.state, p, "old-place-label", later), /place/u);
    p.readset.stripSceneReplyDecorations = true;
    for (const unexpected of [
      { ...line, place: "another Zone" },
      { ...line, requires: ["move"] },
    ])
      assert.throws(
        () => acceptNarrationContinuity(f.state, { ...p, raw: { segments: [unexpected] } }, "place-change", later),
        /place/u,
      );
    assert.throws(
      () => acceptNarrationContinuity(f.state, { ...p, raw: { ...raw, keep: [f.keep] } }, "cited-place", later),
      /place/u,
    );
    const result = acceptNarrationContinuity(f.state, p, "local-place-label", later);
    assert.equal(result.held, false);
    assert.equal(result.episode?.segments[0].content, line.text);
    assert.equal(result.episode?.segments[0].zoneId, f.scene.zoneId);
    assert.equal(f.state.continuity.versions.length, 0);
    assert.deepEqual(p.raw, raw);
  }
  {
    const f = fixture();
    const raw = { segments: [f.response()[0]], leadSpeakerId: f.id };
    const p = f.publication(raw);
    p.readset.stripSceneReplyDecorations = 2;
    assert.throws(() => acceptNarrationContinuity(f.state, p, "prior-lead-speaker", later), /leadSpeakerId/u);
    p.readset.stripSceneReplyDecorations = 3;
    for (const extra of [{ leadSpeakerId: "player" }, { keep: [f.keep] }, { commands: [] }])
      assert.throws(
        () => acceptNarrationContinuity(f.state, { ...p, raw: { ...raw, ...extra } }, "unclear-lead-speaker", later),
        /leadSpeakerId/u,
      );
    const result = acceptNarrationContinuity(f.state, p, "lead-speaker-echo", later);
    assert.equal(result.held, false);
    assert.equal(result.episode?.segments[0].speakerId, f.id);
    assert.deepEqual(p.raw, raw);
  }
  {
    const f = fixture();
    const raw = { segments: [f.response()[0]], _placeholder: "" };
    const p = f.publication(raw);
    p.readset.stripSceneReplyDecorations = 3;
    assert.throws(() => acceptNarrationContinuity(f.state, p, "prior-placeholder", later), /_placeholder/u);
    p.readset.stripSceneReplyDecorations = 4;
    for (const extra of [
      { _placeholder: "keep this" },
      { keep: [] },
      { segments: [...raw.segments, { kind: "keep", ...f.keep }] },
    ])
      assert.throws(() =>
        acceptNarrationContinuity(f.state, { ...p, raw: { ...raw, ...extra } }, "unknown-placeholder", later),
      );
    const result = acceptNarrationContinuity(f.state, p, "empty-placeholder", later);
    assert.equal(result.held, false);
    assert.equal(result.episode?.segments[0].content, raw.segments[0].text);
    assert.deepEqual(p.raw, raw);
  }
  {
    const f = fixture();
    const line = { ...f.response(["remember"])[0], truncated: false };
    const raw = { segments: [line], keep: [f.keep] };
    const p = f.publication(raw);
    p.readset.ordinaryFormatRecovery = 2;
    assert.throws(() => acceptNarrationContinuity(f.state, p, "prior-format", later), /truncated/u);
    p.readset.ordinaryFormatRecovery = 3;
    assert.throws(
      () =>
        acceptNarrationContinuity(
          f.state,
          { ...p, raw: { ...raw, segments: [{ ...line, truncated: true }] } },
          "actual-truncation",
          later,
        ),
      /truncated/u,
    );
    assert.equal(acceptNarrationContinuity(f.state, p, "format", later).held, false);
    assert.deepEqual(p.raw, raw);
    assert.equal(f.state.continuity.versions.length, 1);
  }
  {
    const f = fixture();
    const line = { ...f.response()[0], delivery: "normal", textNote: "" };
    const raw = { segments: [line] };
    const p = f.publication(raw);
    p.readset.ordinaryFormatRecovery = 6;
    p.readset.stripSceneReplyDecorations = 4;
    assert.throws(() => acceptNarrationContinuity(f.state, p, "old-empty-note", later), /textNote/u);
    p.readset.stripSceneReplyDecorations = 5;
    for (const rejected of [
      { segments: [{ ...line, textNote: "Something to keep." }] },
      { ...raw, keep: [f.keep] },
      { segments: [{ ...line, unrelated: "" }] },
    ])
      assert.throws(() => acceptNarrationContinuity(f.state, { ...p, raw: rejected }, "unrecognized-note", later));
    const result = acceptNarrationContinuity(f.state, p, "empty-dialogue-note", later);
    assert.equal(result.held, false);
    assert.equal(result.episode?.segments[0]?.content, line.text);
    assert.deepEqual(p.raw, raw);
  }
  for (const delivery of ["normal", null]) {
    const f = fixture();
    const line = { ...f.response(["remember"])[0], delivery };
    const raw = {
      segments: [{ kind: "narration", text: "Mara sets down the cup.", text_extra: "" }, line],
      keep: [f.keep],
    };
    const p = f.publication(raw);
    p.readset.ordinaryFormatRecovery = 3;
    assert.throws(() => acceptNarrationContinuity(f.state, p, "old-delivery", later), /delivery/u);
    p.readset.ordinaryFormatRecovery = 4;
    if (delivery === null) {
      assert.throws(() => acceptNarrationContinuity(f.state, p, "old-null-delivery", later), /delivery/u);
      p.readset.stripSceneReplyDecorations = true;
    }
    assert.throws(
      () =>
        acceptNarrationContinuity(
          f.state,
          { ...p, raw: { ...raw, segments: [{ ...line, targetId: "player" }] } },
          "targeted",
          later,
        ),
      /delivery/u,
    );
    assert.throws(
      () =>
        acceptNarrationContinuity(
          f.state,
          { ...p, raw: { ...raw, segments: [{ ...raw.segments[0], delivery: "shout" }] } },
          "no-spoken-shout",
          later,
        ),
      /delivery/u,
    );
    const result = acceptNarrationContinuity(f.state, p, "normal-speech", later);
    assert.equal(result.held, false);
    assert.deepEqual(result.episode?.segments[1]?.heardBy?.toSorted(), [f.id, "player"].toSorted());
    assert.deepEqual(p.raw, raw);
  }
  for (const [ordinary, speech, held] of [
    [true, "I'll be by the door at dawn.", false],
    [true, "Nell will be by the door at dawn.", true],
    [true, "I heard Nell will be by the door at dawn.", true],
    [true, "Nell said, “I'll be by the door at dawn.”", true],
    [true, "Nell said, 'Sure. I'll be by the door at dawn.'", true],
    [false, "I'll be by the door at dawn.", true],
  ] as const) {
    const f = fixture();
    const p = f.publication({
      segments: [{ ...f.response()[0], text: speech }],
      keep: [{ ...f.keep, class: "commitment", text: speech, source: ["reply"] }],
    });
    if (ordinary) p.readset.ordinaryDialogue = true;
    const result = acceptNarrationContinuity(f.state, p, "owner", later);
    assert.equal(result.held, held);
    assert.equal(f.state.continuity.records[0]?.owner?.id, held ? undefined : f.id);
  }
  for (const [ordinary, required, held] of [
    [true, false, false],
    [true, true, true],
    [false, false, true],
  ] as const) {
    const f = fixture();
    const p = f.publication({
      segments: [
        { kind: "narration", id: "fold", text: "Mara folds the cloth." },
        { ...f.response(required ? ["remember"] : [])[0], text: "Which side would you like?" },
      ],
      keep: [
        { ...f.keep, class: "open-matter", text: "Mara asked which side they would like.", source: ["fold", "reply"] },
      ],
    });
    if (ordinary) p.readset.ordinaryDialogue = true;
    const result = acceptNarrationContinuity(f.state, p, "note", later);
    assert.equal(result.held, held);
    assert.equal(result.rejected[0]?.id, "remember");
    assert.deepEqual(f.state.continuity.records, []);
    assert.equal(f.state.episodes.records.length, held ? 0 : 1);
  }
  for (const [recover, ref, text, held, direct] of [
    [true, "reply", "Come to the bench and I'll show you.", false],
    [true, "reply", "No, I won't show you.", true],
    [true, "h:old", "Come to the bench and I'll show you.", true],
    [false, "reply", "Come to the bench and I'll show you.", true],
    [true, "reply", "Then say the word and I'll walk you through.", false, true],
    [true, "reply", "Then say the word and I'll walk you through.", true],
    [true, "reply", "Then say the word and I'll never help you again.", true, true],
    [true, "reply", '"Then say the word and I\'ll walk you through," she said.', true, true],
  ] as const) {
    const f = fixture();
    const p = f.publication({
      segments: [{ ...f.response()[0], text }],
      keep: [
        {
          ...f.keep,
          for: [f.id, "player"],
          class: "commitment",
          text,
          offer: { proposer: f.id, participants: [f.id, "player"] },
          source: [ref],
        },
      ],
    });
    if (recover) p.readset.ordinaryReplyRecovery = true;
    if (direct) p.readset.recognizeDirectOfferSpeech = true;
    const result = acceptNarrationContinuity(f.state, p, "offer", later);
    assert.equal(result.held, held);
    assert.equal(f.state.continuity.records[0]?.offer?.events[0].act, held ? undefined : "offer");
  }
  for (const layout of [
    "embedded",
    "effects",
    "wrapped",
    "wrapped-conflict",
    "whisper",
    "mixed",
    "redundant-owner",
    "different-owner",
  ]) {
    const f = fixture();
    const text = "Come to the bench and I'll show you.";
    const reply = {
      ...f.response()[0],
      text,
      color: "",
      ...(layout.startsWith("wrapped") ? { requires: [f.keep.id] } : {}),
      ...(layout === "whisper" ? { delivery: "whisper", targetId: "player" } : {}),
    };
    const proposal = {
      kind: "keep",
      ...f.keep,
      for: [f.id, "player"],
      class: "commitment",
      text,
      offer: { proposer: f.id, participants: [f.id, "player", ...(layout === "whisper" ? ["unheard"] : [])] },
      source: layout.endsWith("-owner") ? [{ segment: "reply", act: "offer" }] : ["reply"],
      ...(layout.endsWith("-owner") ? { owner: layout === "redundant-owner" ? f.id : "player" } : {}),
    };
    const { kind, id, ...wrapped } = proposal;
    const p = f.publication({
      segments: [reply, ...(layout === "embedded" || layout === "mixed" ? [proposal] : [])],
      ...(layout !== "embedded"
        ? {
            effects: [
              layout.startsWith("wrapped")
                ? { kind, id, keep: [{ ...wrapped, ...(layout === "wrapped-conflict" ? { id: "other" } : {}) }] }
                : proposal,
            ],
          }
        : {}),
    });
    p.readset.ordinaryReplyRecovery = true;
    if (layout === "mixed" || layout === "wrapped-conflict") {
      assert.throws(() => acceptNarrationContinuity(f.state, p, "layout", later));
      continue;
    }
    const result = acceptNarrationContinuity(f.state, p, "layout", later);
    assert.equal(result.held, layout === "whisper" || layout === "different-owner");
    if (!result.held) {
      assert.equal(result.episode?.segments[0].content, text);
      assert.equal(result.episode?.continuityVersionIds.length, 2);
    }
  }
  for (const variant of [
    "exact",
    "legacy",
    "quoted",
    "reported",
    "earlier-quoted-label",
    "earlier-quoted-label-legacy",
    "earlier-quoted-label-repeated",
    "earlier-unclosed-quote",
    "wrong-proposer",
    "own-words",
    "by-number",
    "sole-proposer",
    "sole-proposer-legacy",
    "unheard-proposer",
    "missing-holders",
    "missing-holders-legacy",
    "missing-holders-unheard",
    "missing-holders-decision",
    "null-holders",
  ]) {
    const f = fixture("Yes, I accept.");
    const witness = { ...f.state.worldPlaces.npcs[f.id], id: "npc:leo", name: "Leo", label: "Leo" };
    if (variant === "missing-holders-unheard") {
      f.state.worldPlaces.npcs[witness.id] = witness;
      f.scene.activeIds.push(witness.id);
      f.scene.contactGeneration!.actorIds!.push(witness.id);
      f.scene.participants.push({ characterId: witness.id, name: witness.name, doing: "Listening" });
      f.scene.sceneAttendance!.occupants.push({
        characterId: witness.id,
        name: witness.name,
        doing: "Listening",
        zoneId: "parlor",
      });
    }
    const quote = "come and look at this leg with me. I'll keep my hands off it until you've said.";
    const text =
      variant === "quoted"
        ? `She said, “${quote}”`
        : variant === "reported"
          ? `Her note—'${quote}'`
          : variant.startsWith("earlier-quoted-label")
            ? `The 'blue post' is out of sight. ${quote}${variant.endsWith("repeated") ? ` ${quote}` : ""}`
            : variant === "earlier-unclosed-quote"
              ? `She said 'The blue post is out of sight. ${quote}`
              : "So " + quote;
    const soleProposer = variant.startsWith("sole-proposer") || variant === "unheard-proposer";
    const missingHolders = variant.startsWith("missing-holders");
    const raw = {
      segments: [
        {
          kind: "dialogue",
          speakerId: f.id,
          text,
          ...(["unheard-proposer", "missing-holders-unheard"].includes(variant)
            ? { delivery: "whisper", targetId: "player" }
            : {}),
        },
      ],
      keep: [
        {
          ...(missingHolders
            ? {}
            : { for: variant === "null-holders" ? null : soleProposer ? [f.id] : [f.id, "player"] }),
          ...(soleProposer ? { owner: f.id } : {}),
          ...(variant === "missing-holders-decision" ? { accept: "player" } : {}),
          class: "commitment",
          text: "Look at the stool leg together.",
          offer: {
            proposer: variant === "wrong-proposer" ? "player" : f.id,
            participants: [
              f.id,
              "player",
              ...(variant === "unheard-proposer"
                ? ["unheard"]
                : variant === "missing-holders-unheard"
                  ? [witness.id]
                  : []),
            ],
          },
          source: [
            variant === "by-number"
              ? { segment: 1 }
              : {
                  speakerId: f.id,
                  quote,
                  ...(variant === "own-words" ? { perceive: { kind: "words", by: [f.id] } } : {}),
                  ...(variant === "unheard-proposer" ? { act: "offer" } : {}),
                },
          ],
        },
      ],
    };
    const p = f.publication(raw);
    if (variant === "missing-holders-unheard") assert(p.readset.admission.actors.some(({ id }) => id === witness.id));
    p.readset.ordinaryReplyRecovery = true;
    p.readset.positionedSceneSources = true;
    p.readset.quotedSceneSources = true;
    p.readset.recognizeDirectOfferSpeech =
      variant === "legacy"
        ? true
        : variant === "sole-proposer-legacy"
          ? 2
          : variant === "missing-holders-legacy"
            ? 3
            : variant === "earlier-quoted-label-legacy"
              ? 4
              : 5;
    const result = acceptNarrationContinuity(f.state, p, "quote-offer", later);
    assert.equal(
      result.held,
      !["exact", "sole-proposer", "missing-holders", "earlier-quoted-label"].includes(variant),
      variant,
    );
    if (!result.held) {
      const source = f.state.continuity.records[0]?.offer?.events[0].sources[0];
      assert.equal(source?.excerpt, text);
      assert.equal(source?.act, "offer");
      assert.equal(result.episode?.continuityVersionIds.length, variant === "sole-proposer" ? 1 : 2);
      assert.equal(f.state.continuity.records[0]?.owner, undefined);
      assert(!Object.hasOwn(raw.keep[0].source[0], "act"));
      if (missingHolders) {
        const [offer] = f.state.continuity.records;
        assert.deepEqual(
          Object.values(offer.heads)
            .map(({ holder }) => holder.id)
            .sort(),
          [f.id, "player"].sort(),
        );
        assert.deepEqual(
          offer.offer?.events.map(({ act }) => act),
          ["offer"],
        );
        const accepted = f.publication(
          {
            segments: [{ ...f.response()[0], text: "See you there." }],
            keep: [
              {
                for: [f.id, "player"],
                accept: "player",
                replace: offer.id,
                source: [{ input: f.input, ground: { kind: "spoken", to: [f.id, "player"] }, act: "accept" }],
              },
            ],
          },
          "later-decision",
        );
        const saved = acceptNarrationContinuity(f.state, accepted, "accept-offer", later);
        assert.equal(saved.held, false, JSON.stringify(saved.rejected));
        assert.deepEqual(
          f.state.continuity.records[0].offer?.events.map(({ act }) => act),
          ["offer", "accept"],
        );
      }
    }
  }
  for (const [ref, positions, heard, held] of [
    [2, true, true, false],
    [2, true, false, true],
    [2, false, true, true],
    [0, true, true, true],
    [3, true, true, true],
    [1.5, true, true, true],
    ["2", true, true, true],
  ] as const) {
    const f = fixture();
    const text = "Come to the bench and I'll show you.";
    const p = f.publication({
      segments: [
        { kind: "narration", text: "Mara puts the cloth down." },
        { kind: "dialogue", speakerId: f.id, text },
      ],
      keep: [
        {
          ...f.keep,
          for: [f.id, "player"],
          class: "commitment",
          text,
          offer: { proposer: f.id, participants: [f.id, "player"] },
          source: [{ segment: ref, act: "offer", ...(!heard ? { perceive: { kind: "words", by: [f.id] } } : {}) }],
        },
      ],
    });
    if (positions) p.readset.positionedSceneSources = true;
    const original = structuredClone(p.raw);
    const result = acceptNarrationContinuity(f.state, p, "position", later);
    assert.equal(result.held, held);
    assert.deepEqual(p.raw, original);
    if (!result.held) {
      const source = f.state.continuity.records[0].offer?.events[0].sources[0];
      assert.equal(source?.unitId, result.episode?.segments[1].id);
      assert.equal(source?.actorId, f.id);
      assert.equal(acceptNarrationContinuity(f.state, p, "position", later).replayed, true);
    }
  }
  for (const positions of [true, false]) {
    const f = fixture();
    const text = "Come to the bench and I'll show you.";
    const p = f.publication({
      segments: [{ kind: "dialogue", speakerId: f.id, text }],
      effects: [
        {
          kind: "keep",
          ...f.keep,
          for: [f.id, "player"],
          class: "commitment",
          text,
          offer: { proposer: f.id, participants: [f.id, "player"] },
          source: [{ segment: 1, act: "offer" }],
        },
      ],
    });
    p.readset.ordinaryReplyRecovery = true;
    if (positions) p.readset.positionedSceneSources = true;
    assert.equal(acceptNarrationContinuity(f.state, p, "position-effects", later).held, !positions);
  }
});

await runCase("narration-acceptance/inherited-private-context", () => {
  const f = fixture("Hello."),
    offId = "npc:offstage";
  f.state.worldPlaces.npcs[offId] = { ...structuredClone(f.state.worldPlaces.npcs[f.id]), id: offId, name: "Lena" };
  const off = continuityActor(f.state, offId)!,
    key = continuityHolderKey(off);
  retainNativeFact(
    f.state,
    {
      id: "private-garden",
      kind: "initialization",
      targetId: offId,
      revision: 1,
      text: "Lena privately wants a SECRET GARDEN.",
      witnesses: [offId],
    },
    at,
  );
  const first = f.publication({
      segments: [
        { id: "hint", kind: "narration", text: "Lena privately wants a SECRET GARDEN." },
        { id: "words", kind: "dialogue", speakerId: f.id, text: "Welcome." },
      ],
    }),
    own = continuityViews(f.state.continuity, off, at, new Set())[0],
    anchor = continuityKnowledge(own, f.state.seed, first.readset.source.episodeId);
  first.readset.source.historical["h:private"] = anchor;
  first.readset.admission.provenance![key] = [continuitySourceUnit(anchor)];
  first.readset.admission.protectionFingerprint = narrationProtectionFingerprint(f.state, [
    ...first.readset.source.actors,
    first.readset.admission.room!,
    off,
  ]);
  const accepted = acceptNarrationContinuity(f.state, first, "first", later).episode!;
  const context = narrationContinuityContext(
      f.state,
      f.scene,
      first.readset.source.venue,
      "next-operation",
      "Why?",
      later,
    ),
    readset = fittedNarrationReadset(
      f.state,
      context,
      context.parts.flatMap((part) => (part.block.evidenceId ? [part.block.evidenceId] : [])),
    );
  assert.deepEqual(readset.admission.provenance![key], [episodeUnit(accepted, accepted.segments[0].id)]);
  assert(
    !fittedNarrationReadset(f.state, context, []).admission.provenance![key],
    "pruned context has no inherited scope",
  );
  assert(!readset.source.actors.some((actor) => actor.id === offId));
  const next: NarrationPublication = {
    ...first,
    readset,
    raw: {
      segments: [{ id: "local", kind: "dialogue", speakerId: f.id, text: "Would you like tea?" }],
    },
  };
  const second = acceptNarrationContinuity(f.state, next, "next", later).episode!;
  assert.equal(actorEpisodeView(second, f.state.continuity, off, f.state.episodes), null);
  const root = f.state.continuity.records[0],
    target = { id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } },
    holders = readset.source.actors;
  for (const change of [{ forget: true as const }, { text: "Lena prefers a small pond." }]) {
    const changed = protectContinuity(
      f.state.continuity,
      target,
      [off],
      "protect-" + Boolean("forget" in change),
      later,
      change,
    );
    assertContinuityRetention(changed, f.state.episodes);
    const encoded = encodeContinuityPages(
        { continuity: changed, episodes: f.state.episodes, worldPlaces: f.state.worldPlaces, mailbox: f.state.mailbox },
        "a".repeat(32),
      ),
      cold = decodeContinuityPagesSync(
        encoded.manifest,
        "a".repeat(32),
        f.state.seed,
        (id) => encoded.pages.get(id) ?? null,
      ).value;
    for (const ep of cold.episodes.records.slice(1)) {
      const view = gmEpisodeView(ep, cold.continuity, holders, cold.episodes);
      assert(
        !JSON.stringify(view).includes("SECRET GARDEN"),
        "private protection follows two generated exchanges after cold reload",
      );
      assert(
        ep.segments.some((line) => line.speakerId === f.id && line.heardBy.includes("player")),
        "actual local words remain in witnessed playback",
      );
    }
    const race = {
      ...f.state,
      continuity: changed,
      episodes: {
        ...f.state.episodes,
        revision: f.state.episodes.revision - 1,
        records: f.state.episodes.records.slice(0, -1),
      },
    };
    assert.equal(acceptNarrationContinuity(race, next, "next", later).held, false);
  }
  retainNativeFact(
    f.state,
    {
      id: "private-other",
      kind: "initialization",
      targetId: offId,
      revision: 1,
      text: "A separate private concern.",
      witnesses: [offId],
    },
    later,
  );
  const other = f.state.continuity.records.at(-1)!;
  f.state.continuity = protectContinuity(
    f.state.continuity,
    { id: other.id, recordRevision: other.revision, heads: { [key]: other.heads[key].revision } },
    [off],
    "protect-other",
    later,
    { forget: true },
  );
  const constrained = narrationContinuityContext(
    f.state,
    f.scene,
    readset.source.venue,
    "third-operation",
    "Why?",
    later,
  );
  assert(
    constrained.protections.some((row) => row.id === other.id && row.for === offId && row.forgotten),
    "retained offstage scopes receive their other protection constraints before purchase",
  );
});

await runCase("narration-acceptance/anonymous-metadata", () => {
  for (const identify of [false, true]) {
    const f = fixture("What was that? Кафе 🪑");
    f.scene.sceneAttendance!.occupants[0].zoneId = "exterior";
    const publication = f.publication({
      segments: [{ kind: "dialogue", id: "remote", speakerId: f.id, text: "My secret words.", requires: [] }],
      keep: [
        {
          id: "listen",
          independent: true,
          for: ["player"],
          text: "I heard indistinct voices outside.",
          ...(identify ? { about: [f.id] } : {}),
          source: ["remote"],
        },
      ],
    });
    publication.readset.source.scene.contactGeneration!.hearing = undefined;
    const result = acceptNarrationContinuity(f.state, publication, "submission", later);
    assert.equal(result.held, false, "an ineligible personal note does not block the heard sound");
    assert.equal(f.state.continuity.versions.length, 0, "a player account never gains identity from anonymous sound");
    assert.equal(result.episode!.privateInput, f.input);
  }
});

await runCase("narration-acceptance/atomic-episode", () => {
  const f = fixture(),
    publication = f.publication({ segments: f.response(["remember"]), keep: [f.keep] });
  const result = acceptNarrationContinuity(f.state, publication, "submission", later);
  assert.equal(result.held, false);
  assert.equal(f.state.episodes.records.length, 1);
  assert.equal(f.state.continuity.versions.length, 1);
  assert.equal(result.episode!.privateInput, f.input);
  assert.equal(result.episode!.segments[0].content, "I will remember what you told me.");
  assert(result.episode!.segments.every((row) => row.role === "assistant"));
  assert.deepEqual(
    result.episode!.grounding.filter((row) => row.unitId === "input").map((row) => row.excerpt),
    ["My mother taught me weaving."],
  );
  const encoded = encodeContinuityPages(
    {
      continuity: f.state.continuity,
      episodes: f.state.episodes,
      worldPlaces: f.state.worldPlaces,
      mailbox: f.state.mailbox,
    },
    "a".repeat(32),
  );
  const cold = decodeContinuityPagesSync(
    encoded.manifest,
    "a".repeat(32),
    f.state.seed,
    (id) => encoded.pages.get(id) ?? null,
  ).value;
  assert.equal(cold.episodes.records[0].privateInput, f.input);
  assert.equal(cold.continuity.versions[0].text, f.keep.text);
});

await runCase("narration-acceptance/important-retention", () => {
  const f = fixture(),
    before = structuredClone(f.state);
  const publication = f.publication({
    segments: f.response(["remember"]),
    keep: [{ ...f.keep, text: "x".repeat(2401), independent: true }],
  });
  const result = acceptNarrationContinuity(f.state, publication, "submission", later);
  assert.equal(result.held, true, "an asserted promise cannot silently lose its required Memory");
  assert.deepEqual(f.state, before);
  assert.equal(result.rejected[0].id, "remember");
});

await runCase("narration-acceptance/independent-failure", () => {
  const f = fixture();
  const publication = f.publication({
    segments: f.response(["remember"]),
    keep: [f.keep, { ...f.keep, id: "unrelated", class: "not-a-class", independent: true }],
  });
  const result = acceptNarrationContinuity(f.state, publication, "submission", later);
  assert.equal(result.held, false);
  assert.deepEqual(result.acceptedIds, ["remember"]);
  assert.equal(result.rejected[0].id, "unrelated");
  assert.equal(f.state.continuity.versions.length, 1);
  assert.equal(f.state.episodes.records[0].segments.length, 1);
  for (const variant of [
    "fallback",
    "legacy",
    "asserted",
    "dependency",
    "remember",
    "consent",
    "valid",
    "private",
    "current-information",
    "current-promise",
    "current-legacy",
    "open-matter-self",
    "open-matter-self-shared",
    "open-matter-self-asserted",
    "open-matter-self-legacy",
    "open-matter-room-subject",
    "open-matter-room-subject-legacy",
    "open-matter-room-subject-asserted",
    "missing-owner",
    "missing-owner-legacy",
    "missing-owner-asserted",
  ]) {
    const f = fixture(variant === "remember" ? '"Mara, please remember this: I use the west peg."' : undefined);
    const line = "I mean to read the two entries tonight.";
    const current = variant.startsWith("current-");
    const openMatter = variant.startsWith("open-matter-");
    const roomSubject = variant.startsWith("open-matter-room-subject");
    const missingOwner = variant.startsWith("missing-owner");
    const raw = {
      segments: [{ ...f.response(variant.endsWith("asserted") ? ["promise"] : [])[0], text: line }],
      keep: [
        {
          id: "promise",
          for: openMatter && !variant.endsWith("shared") ? [f.id] : [f.id, "player"],
          class: openMatter ? "open-matter" : current && variant !== "current-promise" ? "information" : "commitment",
          ...(current ? { current: true } : {}),
          ...(roomSubject ? { current: true, about: [f.id, "room"] } : {}),
          ...(missingOwner ? {} : { owner: f.id }),
          text:
            variant === "valid"
              ? "Mara intends to read the two entries tonight."
              : "Mara will read the two entries before dusk.",
          source:
            variant === "private"
              ? [{ segment: "reply", perceive: { kind: "private", by: [f.id] } }]
              : [
                  {
                    speakerId: f.id,
                    quote: variant === "valid" || openMatter || missingOwner ? line : "I will read both before dusk.",
                  },
                  ...(openMatter && !roomSubject ? ["self"] : []),
                ],
          ...(variant === "consent" ? { offer: { proposer: f.id, participants: [f.id, "player"] } } : {}),
        },
        ...(variant === "dependency" ? [{ ...f.keep, requires: ["promise"] }] : []),
      ],
    };
    const p = f.publication(raw, "operation", variant === "remember");
    if (variant === "remember") {
      const start = f.input.indexOf("I use the west peg.");
      p.readset.requestedMemory = { start, end: start + "I use the west peg".length, recipientId: f.id };
    }
    p.readset.ordinaryDialogue = true;
    p.readset.positionedSceneSources = true;
    p.readset.quotedSceneSources = true;
    if (variant !== "legacy")
      p.readset.optionalActorMemories =
        variant === "current-legacy"
          ? true
          : variant === "open-matter-self-legacy"
            ? 2
            : variant === "missing-owner-legacy"
              ? 3
              : roomSubject && !variant.endsWith("legacy")
                ? 5
                : 4;
    const result = acceptNarrationContinuity(f.state, p, "submission", later);
    const discarded = [
      "fallback",
      "current-information",
      "open-matter-self",
      "open-matter-room-subject",
      "missing-owner",
    ].includes(variant);
    assert.equal(result.held, !discarded && variant !== "valid", variant);
    if (missingOwner) assert.match(result.rejected[0].reason, /private state has no owner/u);
    if (discarded) {
      assert.equal(result.episode?.segments[0].content, line);
      assert.equal(result.episode?.grounding.length, 0);
      assert.equal(result.rejected[0]?.id, "promise");
      assert.deepEqual(acceptNarrationContinuity(f.state, p, "submission", later).rejected, result.rejected);
    }
    assert.equal(f.state.continuity.versions.length, variant === "valid" ? 2 : 0, variant);
    assert.deepEqual(p.raw, raw);
  }
});

await runCase("narration-acceptance/anonymous-experience", () => {
  for (const variant of ["optional", "required", "named", "witnessed"]) {
    const f = fixture();
    const publication = f.publication({
      segments: [
        {
          ...f.response(variant === "required" ? ["keep-0"] : [])[0],
          text: "Weaving takes real patience.",
        },
      ],
      keep: [
        {
          ...(variant === "named" ? { id: "experience" } : {}),
          for: [f.id, "player"],
          text: "Mara and the player talked about weaving.",
          class: "experience",
          source:
            variant === "witnessed"
              ? f.keep.source
              : ["reply", { input: "I am nervous.", ground: { kind: "private" } }],
        },
      ],
    });
    const before = structuredClone(f.state);
    const result = acceptNarrationContinuity(f.state, publication, "submission", later);
    assert.equal(result.held, variant === "required" || variant === "named");
    if (result.held) {
      assert.deepEqual(f.state, before);
      continue;
    }
    assert.equal(result.episode!.segments[0].content, "Weaving takes real patience.");
    assert.equal(f.state.continuity.versions.length, variant === "witnessed" ? 1 : 0);
    assert.equal(result.rejected.length, variant === "optional" ? 1 : 0);
    if (variant === "optional") {
      assert.match(result.rejected[0].reason, /unwitnessed continuity support/);
      assert.equal(result.episode!.grounding.length, 0);
    }
  }
});

await runCase("narration-acceptance/private-relationship-replay", () => {
  for (const required of [false, true]) {
    const f = fixture();
    f.state.villagers = [
      { characterId: f.id, incarnation: "one", cardSnapshot: { name: "Mara" } },
    ] as typeof f.state.villagers;
    const publication = f.publication({
      segments: [{ ...f.response(required ? ["attitude"] : [])[0], text: "Weaving takes real patience." }],
      keep: [
        {
          id: "attitude",
          for: [f.id, "player"],
          owner: f.id,
          about: ["player"],
          class: "perspective",
          current: true,
          text: "I feel closer to the player after that story.",
          relationship: { impact: "small-positive", answer: "I feel closer to you now." },
          source: [...f.keep.source, "self"],
        },
      ],
    });
    const before = structuredClone(f.state);
    const result = acceptNarrationContinuity(f.state, publication, "submission", later);
    assert.equal(result.held, required, JSON.stringify(result.rejected));
    if (required) {
      assert.deepEqual(f.state, before);
      continue;
    }
    assert.equal(result.episode!.segments[0].content, "Weaving takes real patience.");
    const [version] = f.state.continuity.versions;
    assert.equal(f.state.continuity.versions.length, 1);
    assert.deepEqual(Object.keys(f.state.continuity.records[0].heads), [
      continuityHolderKey(continuityActor(f.state, f.id)!),
    ]);
    assert.equal(version.relationshipScore, 3);
    assert.equal(version.relationshipAnswer, undefined);
    assert.equal(acceptNarrationContinuity(f.state, publication, "submission", later).replayed, true);
    assert.equal(f.state.continuity.versions.length, 1);
  }
});

await runCase("narration-acceptance/unwitnessed-relationship-and-room-target", () => {
  const action = "I knock the cup out of Mara’s hand.";
  for (const variant of [
    "standalone",
    "required",
    "legacy",
    "witnessed",
    "score-only",
    "score-only-unwitnessed",
    "wrong-witness",
    "wrong-subject",
    "room-fact",
    "room-required",
  ]) {
    const f = fixture(action);
    f.state.villagers = [
      { characterId: f.id, incarnation: "one", cardSnapshot: { name: "Mara" } },
    ] as typeof f.state.villagers;
    const roomFact = variant === "room-fact";
    const hasImpact = !roomFact && variant !== "room-required";
    const witnessed = variant === "witnessed" || variant === "score-only";
    const scoreOnly = variant.startsWith("score-only");
    const required = variant === "required" ? ["attitude"] : variant === "room-required" ? ["keep-0"] : [];
    const body = {
      segments: [
        { kind: "narration", text: "The cup strikes the tiles." },
        { ...f.response(required)[0], text: "Give me some space." },
      ],
      keep: [
        ...(hasImpact
          ? [
              {
                id: "attitude",
                class: "perspective",
                current: true,
                owner: f.id,
                for: [f.id],
                about: variant === "wrong-subject" ? ["player", f.id] : ["player"],
                ...(scoreOnly ? {} : { text: "Mara trusts the player less." }),
                relationship: { impact: "turning-negative" },
                source:
                  witnessed || variant === "wrong-witness" || variant === "score-only-unwitnessed"
                    ? [
                        {
                          input: action,
                          ground: { kind: "visible-action", to: [witnessed ? f.id : "player"] },
                        },
                        ...(scoreOnly ? [] : ["self"]),
                      ]
                    : [{ segment: 1 }],
              },
            ]
          : []),
        {
          for: ["room"],
          text: "A fallen cup is on the tiles.",
          ...(roomFact ? {} : { class: "experience" }),
          source: [{ segment: 1 }],
        },
      ],
    };
    const publication = f.publication(body);
    publication.readset.ordinaryDialogue = true;
    publication.readset.positionedSceneSources = true;
    if (scoreOnly) publication.readset.ordinaryReplyRecovery = true;
    if (variant !== "legacy") publication.readset.continuityEffectRecovery = true;
    const result = acceptNarrationContinuity(f.state, publication, "submission", later);
    assert.equal(
      result.held,
      ["required", "legacy", "room-required"].includes(variant),
      variant + " " + JSON.stringify(result.rejected),
    );
    if (!result.held) assert.equal(result.episode?.segments[1].content, "Give me some space.");
    assert.deepEqual(
      result.rejected.map(({ reason }) => reason).sort(),
      [
        ...(!witnessed && hasImpact ? ["Memory: unwitnessed continuity support"] : []),
        ...(!roomFact
          ? ["Memory: " + (variant === "legacy" ? "continuity actor was not admitted" : "actor memory targeted Room")]
          : []),
      ].sort(),
      variant,
    );
    assert.equal(f.state.continuity.versions.length, witnessed || roomFact ? 1 : 0, variant);
    if (witnessed) assert.equal(f.state.continuity.versions[0].relationshipScore, -10);
    if (variant === "score-only") {
      const changed = structuredClone(f.state.continuity);
      const [source] = changed.versions[0].sources;
      assert.equal(source.kind, "observation");
      assert.equal(changed.versions[0].sources.length, 1);
      source.perceptions = [];
      assert.throws(() => assertContinuityRetention(changed, f.state.episodes), /lost its initial evidence/);
    }
    if (roomFact)
      assert.equal(
        f.state.continuity.records[0].heads[continuityHolderKey(publication.readset.admission.room!)].current,
        true,
      );
  }
});

await runCase("narration-acceptance/passive-actor-notes", () => {
  for (const dependency of ["none", "segment", "effect"] as const) {
    const f = fixture("I ask if I may help.");
    const publication = f.publication({
      segments: f.response(dependency === "segment" ? ["plan"] : []),
      keep: [
        {
          id: "plan",
          for: [f.id],
          class: "open-matter",
          text: "The player offered to help.",
          source: ['{"segment":2}'],
        },
        ...(dependency === "effect" ? [{ ...f.keep, requires: ["plan"] }] : []),
      ],
    });
    publication.readset.ordinaryDialogue = true;
    publication.readset.positionedSceneSources = true;
    publication.readset.continuityEffectRecovery = true;
    const result = acceptNarrationContinuity(f.state, publication, "submission", later);
    assert.equal(result.held, dependency !== "none");
    assert.equal(result.rejected[0].id, "plan");
    assert.equal(f.state.continuity.versions.length, 0);
    if (dependency === "none") assert(result.episode?.segments.length);
  }
});

await runCase("narration-acceptance/romantic-interest", () => {
  const f = fixture("I say, “I’ve been hoping we could go out sometime.”");
  f.state.villagers = [
    { characterId: f.id, incarnation: "one", cardSnapshot: { name: "Mara" } },
  ] as typeof f.state.villagers;
  const publication = f.publication({
    segments: [{ ...f.response()[0], text: "I’d like that." }],
    keep: [
      {
        id: "attraction",
        for: [f.id],
        owner: f.id,
        about: ["player"],
        class: "perspective",
        current: true,
        text: "PRIVATE: Mara is newly interested in a date.",
        relationship: { romance: "grows" },
        independent: true,
        source: [{ input: "I’ve been hoping we could go out sometime.", ground: { kind: "spoken", to: [f.id] } }],
      },
    ],
  });
  const result = acceptNarrationContinuity(f.state, publication, "submission", later);
  assert.deepEqual(result.rejected, []);
  const score = continuityRelationships(f.state, later)[0].scores[0];
  assert.equal(score.romanticInterest, 1);
  assert.equal(score.score, 0);
  assert.equal(score.answer, undefined);
  assert(acceptNarrationContinuity(f.state, publication, "submission", later).replayed);
  assert.equal(f.state.continuity.versions.length, 1);
  const unrelated = f.publication(
    {
      segments: [{ id: "candle", kind: "narration", text: "The candle flickers." }],
      keep: [
        {
          id: "cooling",
          for: [f.id],
          owner: f.id,
          about: ["player"],
          class: "perspective",
          current: true,
          text: "Mara feels less attracted.",
          relationship: { romance: "fades" },
          independent: true,
          source: [{ segment: "candle", perceive: { kind: "seen", by: [f.id] } }, "self"],
        },
      ],
    },
    "unrelated",
  );
  const rejected = acceptNarrationContinuity(f.state, unrelated, "submission-unrelated", later);
  assert.match(rejected.rejected[0].reason, /witness this interaction/);
  assert.equal(continuityRelationships(f.state, later)[0].scores[0].romanticInterest, 1);
});

await runCase("narration-acceptance/unspoken-relationship-answer", () => {
  const f = fixture("Would you like to sit here?");
  f.state.villagers = [
    { characterId: f.id, incarnation: "one", cardSnapshot: { name: "Mara" } },
  ] as typeof f.state.villagers;
  const answer = "I’m comfortable around you, and I’m curious to see where this goes.";
  const first = f.publication(
    { segments: [{ ...f.response()[0], text: "Sure, there's a seat by the window." }] },
    "first",
  );
  assert.equal(acceptNarrationContinuity(f.state, first, "first", at).held, false);
  assert.deepEqual(dueRelationshipAnswers(f.state, first.readset.calendar, [f.id]).owners, []);
  const publication = f.publication({
    segments: [{ ...f.response()[0], text: "Sure, there's a seat by the window." }],
    keep: [
      {
        for: [f.id],
        owner: f.id,
        about: ["player"],
        class: "perspective",
        current: true,
        text: "PRIVATE: Mara feels increasingly comfortable around the player.",
        source: ["self"],
        relationship: { answer },
        independent: true,
      },
    ],
  });
  publication.readset.admission.relationshipAnswers = dueRelationshipAnswers(
    f.state,
    publication.readset.calendar,
    [f.id],
    f.scene.id,
  );
  const result = acceptNarrationContinuity(f.state, publication, "submission", later);
  assert.equal(result.held, false);
  assert.equal(result.episode!.segments[0].content, "Sure, there's a seat by the window.");
  assert.equal(continuityRelationships(f.state, later)[0].scores[0].answer, undefined);
  recordClosedRelationshipScene(f.state, { id: f.scene.id, endedAt: later });
  const profile = continuityRelationships(f.state, later)[0];
  assert.deepEqual(profile.entries, []);
  assert.deepEqual(
    profile.scores.map(({ score, answer }) => ({ score, answer })),
    [{ score: 0, answer }],
  );
  const encoded = encodeContinuityPages(
    {
      continuity: f.state.continuity,
      episodes: f.state.episodes,
      worldPlaces: f.state.worldPlaces,
      mailbox: f.state.mailbox,
    },
    "a".repeat(32),
  );
  const decoded = decodeContinuityPagesSync(
    encoded.manifest,
    "a".repeat(32),
    f.state.seed,
    (id) => encoded.pages.get(id) ?? null,
  );
  assert.equal(decoded.value.continuity.versions.at(-1)?.relationshipAnswer, answer);
});

await runCase("narration-acceptance/lost-ack", () => {
  const f = fixture(),
    publication = f.publication({
      segments: f.response(["remember"]),
      keep: [f.keep, { ...f.keep, id: "unrelated", class: "not-a-class", independent: true }],
    });
  const committed = acceptNarrationContinuity(f.state, publication, "submission", later);
  const first = committed.episode!;
  assert.equal(committed.rejected[0]?.id, "unrelated");
  f.state.episodes.records[0] = readAcceptedEpisode(JSON.parse(JSON.stringify(first)), f.state.seed);
  const holder = continuityActor(f.state, f.id)!,
    root = f.state.continuity.records[0],
    key = continuityHolderKey(holder);
  f.state.continuity = protectContinuity(
    f.state.continuity,
    { id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } },
    [holder],
    "correct",
    later,
    { text: "An administrative correction." },
  );
  f.state.worldPlaces.npcs[f.id].disabled = true;
  assert.deepEqual(
    acceptedNarrationEpisode(
      f.state,
      { raw: publication.raw, readset: publication.readset, responseDigest: publication.responseDigest },
      "submission",
    ),
    first,
    "recovery can resolve the committed episode before any native preparation",
  );
  const replay = acceptNarrationContinuity(f.state, publication, "submission", later);
  assert.deepEqual(replay.episode, first);
  assert.deepEqual(replay.rejected, committed.rejected);
  assert.equal(f.state.episodes.records.length, 1);
  assert.equal(f.state.continuity.versions.length, 2, "replay never undoes the later correction");
  assert.throws(
    () =>
      acceptNarrationContinuity(
        f.state,
        { ...publication, raw: { ...publication.raw, keep: [] } },
        "submission",
        later,
      ),
    /identity reused/,
  );
});

await runCase("narration-acceptance/protection-race", () => {
  for (const forget of [true, false]) {
    const f = fixture();
    retainNativeFact(
      f.state,
      {
        id: "prior",
        kind: "initialization",
        targetId: f.id,
        revision: 1,
        text: "A remembered old detail.",
        witnesses: [f.id],
      },
      at,
    );
    const publication = f.publication({
      segments: [{ kind: "dialogue", speakerId: f.id, text: "An ordinary answer without keep." }],
    });
    const holder = continuityActor(f.state, f.id)!,
      key = continuityHolderKey(holder),
      root = f.state.continuity.records[0];
    f.state.continuity = protectContinuity(
      f.state.continuity,
      { id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } },
      [holder],
      "admin",
      later,
      forget ? { forget: true } : { text: "The corrected detail." },
    );
    const before = structuredClone(f.state.continuity);
    const accepted = acceptNarrationContinuity(f.state, publication, "submission", later);
    assert.equal(accepted.held, false, "an unrelated Repair leaves dialogue playable");
    assert.equal(accepted.episode?.segments.length, 1);
    assert.deepEqual(f.state.continuity, before);
  }
});

await runCase("narration-acceptance/conflicting-head", () => {
  const f = fixture();
  retainNativeFact(
    f.state,
    {
      id: "prior",
      kind: "initialization",
      targetId: f.id,
      revision: 1,
      text: "An earlier weaving story.",
      witnesses: [f.id],
    },
    at,
  );
  const root = f.state.continuity.records[0];
  const publication = f.publication({
    segments: f.response(["remember"]),
    keep: [
      { ...f.keep, replace: root.id },
      { ...f.keep, id: "second", replace: root.id, text: "An unrelated alternative version.", independent: true },
    ],
  });
  const result = acceptNarrationContinuity(f.state, publication, "submission", later);
  assert.equal(result.held, false);
  assert.deepEqual(result.acceptedIds, ["remember"]);
  assert.equal(result.rejected[0].id, "second");
  assert.equal(result.episode!.continuityVersionIds.length, 1);
  assert.equal(f.state.continuity.versions.at(-1)!.text, f.keep.text);
});

await runCase("narration-acceptance/combined-source-order", () => {
  for (const kind of ["explicit", "passive", "required"] as const) {
    const f = fixture();
    const publication = f.publication({
      segments: [
        { kind: "dialogue", id: "first", speakerId: f.id, text: "I understand." },
        { kind: "dialogue", id: "last", speakerId: f.id, text: "Thank you for telling me.", requires: ["remember"] },
      ],
      keep: [
        {
          id: "earlier",
          for: ["player"],
          text: "I felt privately nervous.",
          class: "perspective",
          ...(kind === "explicit" ? { independent: true } : {}),
          source: [
            { input: "I think privately that I am nervous.", ground: { kind: "private", at: { after: "last" } } },
          ],
        },
        {
          ...f.keep,
          source: [
            { input: "My mother taught me weaving.", ground: { kind: "spoken", to: [f.id], at: { before: "first" } } },
          ],
        },
      ],
    });
    if (kind === "passive") {
      publication.readset.ordinaryDialogue = true;
      publication.readset.continuityEffectRecovery = true;
    }
    const before = structuredClone(f.state),
      result = acceptNarrationContinuity(f.state, publication, "submission", later);
    assert.equal(result.held, kind === "required");
    if (kind !== "required") {
      assert.deepEqual(result.acceptedIds, ["remember"]);
      assert.equal(
        result.rejected[0].id,
        "earlier",
        "an independent conflicting addition cannot displace the required valid effect",
      );
      assert.match(result.rejected[0].reason, /source order/);
    } else assert.deepEqual(f.state, before);
  }
});

await runCase("narration-acceptance/frozen-source-scope", () => {
  const f = fixture();
  retainNativeFact(
    f.state,
    {
      id: "prior",
      kind: "initialization",
      targetId: f.id,
      revision: 1,
      text: "An earlier weaving story.",
      witnesses: [f.id],
    },
    at,
  );
  const publication = f.publication({ segments: f.response(["remember"]), keep: [{ ...f.keep, source: ["h:extra"] }] });
  const actual = Object.values(publication.readset.source.historical)[0];
  assert(actual);
  const injected = {
    ...publication,
    source: {
      ...publication.readset.source,
      historical: { ...publication.readset.source.historical, "h:extra": actual },
    },
  };
  const result = acceptNarrationContinuity(f.state, injected, "submission", later);
  assert.equal(result.held, true, "a second source context cannot widen the fitted alias bag");
  assert.match(result.rejected[0].reason, /not supplied/);
});

await runCase("narration-acceptance/shared-room-provenance", () => {
  const f = fixture(),
    holder = continuityActor(f.state, f.id)!,
    key = continuityHolderKey(holder);
  retainNativeFact(
    f.state,
    {
      id: "prior",
      kind: "initialization",
      targetId: f.id,
      revision: 1,
      text: "Mara described a weaving preference.",
      witnesses: [f.id],
    },
    at,
  );
  const root = f.state.continuity.records[0];
  const publication = f.publication({
    segments: [{ kind: "narration", text: "The renovated room has woven blue panels.", requires: ["description"] }],
    commands: [{ id: "native-room" }],
    keep: [
      {
        id: "description",
        for: "room",
        text: "Woven blue panels line the walls.",
        knownBy: [f.id],
        source: ["native:native-room"],
      },
    ],
  });
  const room = publication.readset.admission.room!;
  publication.native.effects = [{ id: "native-room", requires: [] }];
  publication.native.receipts = {
    "native-room": {
      id: "native-structure-receipt",
      kind: "structure",
      targetId: JSON.stringify([room.placeId, room.zoneId]),
      revision: 1,
      text: "The validated Renovation installed woven blue panels.",
      witnesses: [f.id],
      observedBy: [f.id],
    },
  };
  const result = acceptNarrationContinuity(f.state, publication, "submission", later);
  assert.equal(result.held, false);
  const roomVersion = f.state.continuity.versions.at(-1)!;
  const widened = structuredClone(result.episode!);
  widened.commandReceipts[0].observedBy = [];
  for (const source of widened.grounding.filter((source) => source.kind === "native"))
    source.fingerprint = memoryHash(widened.commandReceipts[0]);
  assert.throws(
    () => readAcceptedEpisode(widened, f.state.seed),
    /widened its committed witnesses/,
    "a notification never becomes sight without code-recorded observation",
  );
  assert.equal(
    result.episode!.holderDependencies![key]["version:" + roomVersion.id].length,
    1,
    "an independent native receipt does not inherit a fitted private Memory",
  );
  f.state.continuity = protectContinuity(
    f.state.continuity,
    { id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } },
    [holder],
    "forget",
    later,
    { forget: true },
  );
  const encoded = encodeContinuityPages(
    {
      continuity: f.state.continuity,
      episodes: f.state.episodes,
      worldPlaces: f.state.worldPlaces,
      mailbox: f.state.mailbox,
    },
    "a".repeat(32),
  );
  const cold = decodeContinuityPagesSync(
    encoded.manifest,
    "a".repeat(32),
    f.state.seed,
    (id) => encoded.pages.get(id) ?? null,
  ).value;
  const actorViews = continuityViews(
    cold.continuity,
    holder,
    later,
    continuityProtectionUnits(cold.continuity, holder, episodeSourceGraph(cold.episodes.records, holder)),
  );
  assert(actorViews.some((view) => view.version.id === roomVersion.id));
  const roomViews = continuityViews(
    cold.continuity,
    room,
    later,
    continuityProtectionUnits(cold.continuity, room, episodeSourceGraph(cold.episodes.records, room)),
  );
  assert.equal(
    roomViews[0].version.text,
    "Woven blue panels line the walls.",
    "Mara's Forget never rewrites authoritative room truth",
  );
});

function walkingFixture() {
  const f = fixture("I leave the parlor for the exterior and say, “My mother taught me weaving.”");
  const leo = { ...f.state.worldPlaces.npcs[f.id], id: "npc:leo", name: "Leo", label: "Leo" };
  f.state.worldPlaces.npcs[leo.id] = leo;
  f.scene.sceneAttendance!.occupants.push({ characterId: leo.id, name: "Leo", doing: "Waiting", zoneId: "exterior" });
  return { ...f, leo };
}

await runCase("narration-acceptance/player-movement", () => {
  for (const afterMove of [true, false]) {
    const f = walkingFixture(),
      recipient = afterMove ? f.leo.id : f.id;
    const publication = f.publication({
      segments: [
        {
          kind: "narration",
          id: "walk",
          text: "You step outside and tell the waiting person about weaving.",
          requires: ["walk"],
        },
      ],
      commands: [{ id: "walk" }],
      keep: [
        {
          ...f.keep,
          for: [recipient],
          source: [
            {
              input: "My mother taught me weaving.",
              ground: { kind: "spoken", to: [recipient], at: { after: "walk" } },
            },
          ],
        },
      ],
    });
    publication.native.effects = [{ id: "walk", requires: [] }];
    publication.native.receipts = {
      walk: {
        id: "walk-receipt",
        kind: "movement",
        targetId: "exterior",
        revision: 1,
        text: "The player moves outside.",
        witnesses: ["player"],
        movement: {
          actorId: "player",
          from: publication.readset.source.scene.zoneId!,
          zoneId: "exterior",
          segment: 0,
          path: [publication.readset.source.scene.zoneId!, "exterior"],
          area: "outside",
          privateOwnerId: "",
        },
      },
    };
    publication.native.playerMoves = [{ effectId: "walk", zoneId: "exterior", segment: 0 }];
    publication.native.sceneEffects = [{ effectId: "walk", contactEndedIds: [] }];
    const before = structuredClone(f.state),
      result = acceptNarrationContinuity(f.state, publication, "submission", later);
    assert.equal(result.held, !afterMove);
    if (afterMove) {
      const source = result.episode!.grounding.find((source) => source.unitId === "input")!;
      assert.equal(source.positions!.player, "exterior");
      assert.equal(source.perceptions[0].actorId, f.leo.id);
      assert(
        !result.episode!.segments[0].heardBy.includes(f.id),
        "the same final position timeline drives prose routing and retained input evidence",
      );
    } else assert.deepEqual(f.state, before, "a former room's listener cannot hear post-movement input");
  }
});

await runCase("narration-acceptance/inherited-room-context", () => {
  const callback = "Remember the shelf?",
    f = fixture(callback),
    room = { kind: "room" as const, placeId: "former-place", zoneId: "parlor" },
    key = continuityHolderKey(room);
  for (const [id, text] of [
    ["cup", "A blue cup stands on the shelf."],
    ["other", "SECRET RED BENCH"],
  ])
    retainNativeFact(
      f.state,
      {
        id,
        kind: "structure",
        targetId: JSON.stringify([room.placeId, room.zoneId]),
        revision: 1,
        text,
        witnesses: [],
      },
      at,
      { room },
    );
  const other = f.state.continuity.records.at(-1)!;
  f.state.continuity = protectContinuity(
    f.state.continuity,
    { id: other.id, recordRevision: other.revision, heads: { [key]: other.heads[key].revision } },
    [room],
    "correct-unrelated",
    at,
    { text: "PRIVATE GREEN CABINET" },
  );
  const cup = f.state.continuity.records[0],
    capture = captureContinuityContext(f.state, ["player", f.id], "blue cup", at);
  acceptResidentLetter(
    f.state,
    capture,
    { id: "room-note", at, from: continuityActor(f.state, f.id)!, to: continuityActor(f.state, "player")! },
    "A blue cup stands on the shelf.",
    "room-note",
    { keep: [], requires: [] },
    memoryHash("existing letter"),
    later,
    {
      holder: room,
      provenance: [JSON.stringify(["version", cup.heads[key].versionId])],
      fingerprint: continuityProtectionFingerprint(f.state.continuity, [room]),
      protectedRoots: [other.id],
    },
  );
  const pub = f.publication({
    segments: [{ id: "echo", kind: "narration", text: "A blue cup stands on the shelf." }],
  });
  assert(pub.readset.admission.provenance![key]?.length, "the Scene really fits remote-room-derived history");
  assert.notEqual(pub.readset.admission.room!.placeId, room.placeId);
  const context = narrationContinuityContext(f.state, f.scene, pub.readset.source.venue, "next", callback, at),
    markers = JSON.stringify(context.roomReferences);
  assert(markers.includes(other.id));
  assert(
    !markers.includes("SECRET RED BENCH") && !markers.includes("PRIVATE GREEN CABINET"),
    "opaque Room scopes never fetch remote descriptions or correction text",
  );
  const result = acceptNarrationContinuity(f.state, pub, "room-descendant", later);
  assert(!result.held, JSON.stringify(result));
  const second = result.episode!;
  const current = f.state.continuity.records.find((row) => row.id === cup.id)!;
  f.state.continuity = protectContinuity(
    f.state.continuity,
    { id: current.id, recordRevision: current.revision, heads: { [key]: current.heads[key].revision } },
    [room],
    "correct-cup",
    later,
    { text: "An empty shelf." },
  );
  const encoded = encodeContinuityPages(
      {
        continuity: f.state.continuity,
        episodes: f.state.episodes,
        worldPlaces: f.state.worldPlaces,
        mailbox: f.state.mailbox,
      },
      "a".repeat(32),
    ),
    cold = decodeContinuityPagesSync(
      encoded.manifest,
      "a".repeat(32),
      f.state.seed,
      (id) => encoded.pages.get(id) ?? null,
    ).value;
  assert(
    !JSON.stringify(gmEpisodeView(second, cold.continuity, pub.readset.source.actors, cold.episodes)).includes(
      "blue cup",
    ),
    "Room protection also filters player-perceived Scene text after reload",
  );
  assert(
    cold.episodes.records.find((episode) => episode.id === second.id)?.segments[0].content.includes("blue cup"),
    "the exact accepted playback remains available",
  );
});

await runCase("narration-acceptance/dropped-movement", () => {
  const f = walkingFixture();
  const publication = f.publication({
    segments: [{ kind: "narration", id: "walk", text: "You step outside." }],
    commands: [{ id: "walk", independent: true, requires: ["invalid"] }],
    keep: [{ ...f.keep, id: "invalid", text: "x".repeat(2401), independent: true }],
  });
  publication.native.effects = [{ id: "walk", independent: true, requires: ["invalid"] }];
  publication.native.playerMoves = [{ effectId: "walk", zoneId: "exterior", segment: 0 }];
  const before = structuredClone(f.state),
    result = acceptNarrationContinuity(f.state, publication, "submission", later);
  assert.equal(
    result.held,
    true,
    "a routed movement cannot be dropped while its resulting fiction or witnesses remain accepted",
  );
  assert.deepEqual(f.state, before);
});
