// Test cases: episodes/natural-private-chronology, episodes/perception-arrivals, episodes/protection, episodes/identity, episodes/cold-pages-scale, episodes/shared-followup, episodes/ancestry, episodes/private-narration, episodes/scene-speaker-spans, episodes/self-native-retention, episodes/independent-spans, episodes/repeated-correction, episodes/shared-pair-budget, episodes/offstage-context, episodes/generated-memory-ancestry
import { emptyMailbox } from "../packages/villages/src/server/domain/decoding/mailbox-codec.js";
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import type { AcceptedEpisode } from "../packages/villages/src/server/domain/models/episode-model.js";
import type {
  ContinuityEvidence,
  ContinuityHolder,
} from "../packages/villages/src/server/domain/models/continuity-model.js";
import { readAcceptedEpisode, readEpisodes } from "../packages/villages/src/server/domain/decoding/episode-codec.js";
import {
  actorEpisodeView as projectActorEpisode,
  appendEpisode,
  emptyEpisodes,
  gmEpisodeView as projectGmEpisode,
  selectEpisodeHistory,
} from "../packages/villages/src/server/domain/rules/episodes.js";
import {
  applyContinuityWrite,
  continuityHolderKey,
  continuityProtectionUnits,
  continuityViews,
  emptyContinuity,
  protectContinuity,
  continuityKnowledge,
  continuitySourceUnit,
} from "../packages/villages/src/server/domain/rules/continuity.js";
import { defaultVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import {
  retainNativeFact,
  initializeRoomContinuity,
} from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import {
  currentRoomViews,
  generationActorViews,
  unavailableEvidenceVersions,
  generationRoomViews,
  selectRoomContinuity,
} from "../packages/villages/src/server/domain/rules/continuity-retrieval.js";
import {
  continuityPreparationContext,
  continuityWishes,
} from "../packages/villages/src/server/domain/rules/continuity-library.js";
import type { VillageState } from "../packages/villages/src/server/domain/models/world.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { emptyPlaceRegistry } from "../packages/villages/src/server/domain/rules/places.js";
import { projectEpisodeRecall } from "../packages/villages/src/server/domain/rules/episode-recall.js";
import {
  encodeContinuityPages,
  decodeContinuityPages,
} from "../packages/villages/src/server/adapters/storage/continuity-pages.js";
import { episodeSourceGraph, episodeUnit } from "../packages/villages/src/server/domain/decoding/episode-codec.js";
import { assertContinuityRetention } from "../packages/villages/src/server/domain/rules/continuity-retention.js";
import {
  narrationContinuityContext,
  fittedNarrationReadset,
} from "../packages/villages/src/server/domain/rules/narration-context.js";
import { acceptNarration } from "../packages/villages/src/server/domain/rules/narration-native.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { defaultVenueSpace } from "../packages/villages/src/server/domain/rules/venue-model.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import {
  captureRoomObservation,
  observedPictureKey,
  usableRoomObservation,
} from "../packages/villages/src/server/domain/rules/zone-observation.js";

const at = "2026-11-09T12:00:00.000Z";
const actor = (id: string): Extract<ContinuityHolder, { kind: "actor" }> => ({ kind: "actor", id, incarnation: "one" });
const mara = actor("mara"),
  leo = actor("leo"),
  player = actor("player");
function episode(id = "one", input = "Why?", reply = "Because I hoped you would come."): AcceptedEpisode {
  return {
    format: 1,
    id,
    seed: "world",
    sceneId: "scene-" + id,
    submissionId: "submit-" + id,
    operationId: "operation-" + id,
    capturedAt: at,
    acceptedAt: at,
    responseDigest: memoryHash([id, input, reply]),
    admittedContinuityRevision: 0,
    privateInput: input,
    actors: [player, mara].map((actor) => ({ id: actor.id, incarnation: actor.incarnation, zoneId: "parlor" })),
    segments: [
      {
        id: "reply-" + id,
        role: "assistant",
        speakerId: "mara",
        name: "Mara",
        kind: "dialogue",
        content: reply,
        at,
        heardBy: ["mara", "player"],
        zoneId: "parlor",
      },
    ],
    grounding: [],
    continuityVersionIds: [],
    offered: [],
    commandReceipts: [],
    dependencies: {},
  };
}
await runCase("episodes/shared-pair-budget", () => {
  const old = [
    episode("mara-one", "A prior question.", "A".repeat(600)),
    episode("mara-two", "Another question.", "B".repeat(600)),
  ];
  const latest = episode("leo-latest", "Why, Leo?", "C".repeat(850));
  latest.actors = [player, leo, mara].map(({ id, incarnation }) => ({
    id,
    incarnation,
    zoneId: id === "mara" ? "outside" : "parlor",
  }));
  latest.segments[0] = { ...latest.segments[0], speakerId: "leo", name: "Leo", heardBy: ["player", "leo"] };
  const history = readEpisodes({ format: 1, revision: 3, records: [...old, latest] }, "world"),
    continuity = emptyContinuity(),
    holders = [player, mara, leo];
  const oldBytes = Buffer.byteLength(
    JSON.stringify(projectGmEpisode(history.records[0], continuity, holders, history)),
  );
  const latestBytes = Buffer.byteLength(
    JSON.stringify(projectGmEpisode(history.records[2], continuity, holders, history)),
  );
  assert(latestBytes > oldBytes);
  const selected = selectEpisodeHistory(history, continuity, holders, "Why?", oldBytes + latestBytes + 10);
  assert(
    selected.episodes.some((row) => row.id === latest.id),
    "older exchanges for another resident cannot exhaust the budget before the actual latest answer",
  );
  assert.equal(selected.episodes.length, 2);
  const arrival = selectEpisodeHistory(history, continuity, [player, mara], "Hello.", 12000, "new-scene");
  assert.equal(
    arrival.sharedRecall?.[0]?.id,
    "mara-two",
    "An admitted but offstage resident does not displace the latest exchange they actually shared",
  );
});

function inputSource(episode: AcceptedEpisode, text: string): ContinuityEvidence {
  const start = episode.privateInput.indexOf(text);
  return {
    id: "grounded-input",
    seed: "world",
    episodeId: episode.id,
    fingerprint: memoryHash(episode.privateInput),
    unitId: "input",
    excerpt: text,
    kind: "speech",
    actorId: "player",
    range: { start, end: start + text.length },
    perceptions: [{ actorId: "mara", channel: "words", text }],
  };
}

await runCase("episodes/scene-speaker-spans", () => {
  const prior = episode("mixed-audience", "One for Mara. One for Leo.");
  prior.actors.push({ id: leo.id, incarnation: leo.incarnation, zoneId: "parlor" });
  const first = inputSource(prior, "One for Mara.");
  const second = {
    ...inputSource(prior, "One for Leo."),
    id: "second-span",
    perceptions: [{ actorId: leo.id, channel: "words" as const, text: "One for Leo." }],
  };
  prior.grounding = [first, second];
  const history = readEpisodes({ format: 1, revision: 1, records: [prior] }, "world");
  const continuity = emptyContinuity();
  const select = (speakers: string[]) =>
    selectEpisodeHistory(
      history,
      continuity,
      [player, mara, leo],
      "",
      12000,
      prior.sceneId,
      undefined,
      undefined,
      new Set(speakers),
    );
  const forLeo = select([leo.id]);
  assert.deepEqual([...forLeo.heardPlayerSpeech], [continuitySourceUnit(second)]);
  assert.deepEqual(new Set(forLeo.episodes[0].groundedInput.map((row) => row.text)), new Set([second.excerpt]));
  assert.equal(select([player.id]).episodes[0].groundedInput.length, 0);
  assert.equal(select([mara.id, leo.id]).heardPlayerSpeech.size, 2);
  assert.deepEqual(
    projectActorEpisode(prior, continuity, player, history)?.input.map((row) => row.text),
    [first.excerpt, second.excerpt],
  );
  const context = {
    seed: prior.seed,
    operationId: prior.operationId,
    episodeId: prior.id,
    at,
    actors: prior.actors,
    sources: [first],
    supplied: [],
    protectedRoots: [],
  };
  const saved = applyContinuityWrite(
    continuity,
    { id: "player-note", holders: [player], sourceIds: [first.id], text: first.excerpt, class: "information" },
    context,
  );
  const [note] = continuityViews(saved, player, at, new Set());
  const later = episode("remembered-later");
  const source = continuityKnowledge(note, prior.seed, later.id);
  const derived = applyContinuityWrite(
    saved,
    { id: "second-note", holders: [player], sourceIds: [source.id], text: first.excerpt, class: "information" },
    {
      ...context,
      operationId: later.operationId,
      episodeId: later.id,
      sources: [source],
      continuityRevision: saved.revision,
    },
  );
  const reordered = { ...derived, versions: derived.versions.toReversed() };
  assert.equal(
    generationActorViews(
      reordered,
      history,
      [player],
      at,
      undefined,
      unavailableEvidenceVersions(reordered, history, [leo], forLeo.heardPlayerSpeech),
    ).length,
    0,
  );
  assert.equal(
    generationActorViews(
      reordered,
      history,
      [player],
      at,
      undefined,
      unavailableEvidenceVersions(reordered, history, [mara], select([mara.id]).heardPlayerSpeech),
    ).length,
    2,
  );
  // A later independent observation remains available. A freeform summary written
  // from the same observation and the unheard words cannot reopen that input.
  later.actors = prior.actors;
  later.privateInput = "The cups are ready.";
  const current = {
    ...inputSource(later, later.privateInput),
    perceptions: [{ actorId: leo.id, channel: "words" as const, text: later.privateInput }],
  };
  later.grounding = [current];
  let memories = emptyContinuity();
  for (const [id, text] of [
    ["summary", first.excerpt],
    ["observed", current.excerpt],
  ]) {
    memories = applyContinuityWrite(
      memories,
      { id, holders: [player], sourceIds: [current.id], text, class: "information" },
      { ...context, operationId: later.operationId, episodeId: later.id, sources: [current] },
    );
  }
  later.continuityVersionIds = memories.versions.map((version) => version.id);
  later.holderDependencies = {
    [continuityHolderKey(player)]: Object.fromEntries(
      later.continuityVersionIds.map((id) => ["version:" + id, [continuitySourceUnit(first)]]),
    ),
  };
  const withLater = appendEpisode(history, later, "world");
  const audible = new Set([...forLeo.heardPlayerSpeech, continuitySourceUnit(current)]);
  assert.deepEqual(
    generationActorViews(
      memories,
      withLater,
      [player],
      at,
      undefined,
      unavailableEvidenceVersions(memories, withLater, [leo], audible),
    ).map((row) => row.version.text),
    [current.excerpt],
  );
});
const actorEpisodeView = (
  episode: AcceptedEpisode,
  continuity: ReturnType<typeof emptyContinuity>,
  holder: typeof mara,
  history = { format: 1 as const, revision: 1, records: [episode] },
) => projectActorEpisode(episode, continuity, holder, history);
const gmEpisodeView = (
  episode: AcceptedEpisode,
  continuity: ReturnType<typeof emptyContinuity>,
  holders: (typeof mara)[],
  history = { format: 1 as const, revision: 1, records: [episode] },
) => projectGmEpisode(episode, continuity, holders, history);

await runCase("episodes/natural-private-chronology", () => {
  const first = episode("first", "Would you like to visit the fair?", "Yes, I have been looking forward to it.");
  const second = episode("second", "Why?", "I want to show you the lantern boats.");
  let history = appendEpisode(emptyEpisodes(), first, "world");
  history = appendEpisode(history, second, "world");
  const context = selectEpisodeHistory(history, emptyContinuity(), [mara, player], "Why?", 16000);
  assert.deepEqual(
    context.episodes.map((row) => row.gmPrivateInput),
    [{ text: first.privateInput }, { text: "Why?" }],
  );
  assert.deepEqual(
    context.episodes.map((row) => row.sceneId),
    [first.sceneId, second.sceneId],
    "retired Scene owners are not required for chronological history",
  );
  assert.deepEqual(
    actorEpisodeView(first, emptyContinuity(), mara)?.input,
    [],
    "ordinary private GM input is not an invented resident transcript",
  );
  assert.equal(first.grounding.length, 0, "routine questions need no classification or grounding records");
});
await runCase("episodes/offstage-context", async () => {
  for (const historyOnly of [false, true])
    for (const present of [false, true]) {
      const state = { ...defaultVillageState(), seed: "world", setupAt: at };
      state.villagers = [
        { characterId: "mara", incarnation: "one", cardSnapshot: { name: "Mara" } },
      ] as VillageState["villagers"];
      retainNativeFact(
        state,
        {
          id: "private-garden",
          kind: "initialization",
          targetId: "mara",
          revision: 1,
          text: "Mara privately hopes to restore a SECRET GARDEN.",
          witnesses: ["mara"],
        },
        at,
      );
      const key = continuityHolderKey(mara),
        known = continuityViews(state.continuity, mara, at, new Set())[0],
        reference = episode("reference", "Hello.", "A SECRET GARDEN may matter to the next visitor.");
      reference.actors = [player, leo, ...(present ? [mara] : [])].map((holder) => ({
        id: holder.id,
        incarnation: holder.incarnation,
        zoneId: "parlor",
      }));
      reference.segments[0] = {
        ...reference.segments[0],
        speakerId: "__venue_scene__",
        name: "Narration",
        kind: "narration",
        heardBy: ["player", "leo"],
      };
      reference.segments.push({
        ...reference.segments[0],
        id: "derived-words",
        speakerId: "leo",
        name: "Leo",
        kind: "dialogue",
        content: "I heard about a SECRET GARDEN.",
      });
      const snapshot = continuityKnowledge(known, "world", reference.id),
        origin = state.episodes.records[0].grounding[0];
      reference.grounding = historyOnly ? [] : [snapshot];
      reference.admittedContinuityRevision = state.continuity.revision;
      reference.holderDependencies = {
        [key]: Object.fromEntries(
          reference.segments.map((line) => [line.id, [continuitySourceUnit(historyOnly ? origin : snapshot)]]),
        ),
      };
      state.episodes = appendEpisode(state.episodes, reference, "world");
      assertContinuityRetention(state.continuity, state.episodes);
      const saved = state.episodes.records.at(-1)!;
      const later = episode("retelling", "Anything new?", "Somebody here is looking for a secret garden.");
      const independent = episode("ordinary", "Hello.", "This is ordinary local conversation.");
      for (const next of [later, independent]) {
        next.actors = reference.actors.filter(({ id }) => id !== "mara");
        next.segments[0] = { ...next.segments[0], speakerId: "leo", name: "Leo", heardBy: ["player", "leo"] };
      }
      later.holderDependencies = {
        [continuityHolderKey(player)]: { [later.segments[0].id]: [episodeUnit(saved, "derived-words")] },
      };
      state.episodes = appendEpisode(state.episodes, later, "world");
      state.episodes = appendEpisode(state.episodes, independent, "world");
      if (!present)
        assert.equal(
          projectActorEpisode(saved, state.continuity, mara, state.episodes),
          null,
          "an offstage reference never admits that NPC to the Scene or its dialogue",
        );
      assert(
        projectGmEpisode(saved, state.continuity, [player, leo], state.episodes)!.segments.some((line) =>
          line.gmOnlyText?.includes("SECRET GARDEN"),
        ),
      );
      const root = state.continuity.records[0],
        target = { id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } };
      for (const correction of [{ forget: true as const }, { text: "Mara now wants to tend a small pond." }]) {
        const changed = protectContinuity(
          state.continuity,
          target,
          [mara],
          "protect-" + historyOnly + "-" + Boolean("forget" in correction),
          at,
          correction,
        );
        assertContinuityRetention(changed, state.episodes);
        const view = projectGmEpisode(saved, changed, [player, leo], state.episodes)!;
        assert(
          !JSON.stringify(view).includes("SECRET GARDEN"),
          "unused offstage context is still governed by Correct and Forget",
        );
        assert(
          projectActorEpisode(saved, changed, player, state.episodes)?.segments.some(
            (line) => line.text === "I heard about a SECRET GARDEN.",
          ),
          "the Player's historical witness projection retains words they actually heard",
        );
        assert(
          projectGmEpisode(state.episodes.records.at(-1)!, changed, [player, leo], state.episodes)?.segments.some(
            (line) => line.text === "This is ordinary local conversation.",
          ),
          "unaffected residents retain what they actually heard",
        );
        const selected = selectEpisodeHistory(state.episodes, changed, [player, leo], "SECRET GARDEN", 100000);
        assert(!JSON.stringify(selected).includes("SECRET GARDEN"));
        let alias = 0;
        const recall = projectEpisodeRecall(
          { ...state, continuity: changed },
          saved,
          view,
          [player, leo],
          [player, leo],
          new Map(),
          () => `h:${++alias}`,
        );
        assert(!Object.values(recall.sources).some(({ unitId }) => unitId === "derived-words"));
        assert(!Object.values(recall.provenance).flat().includes(episodeUnit(saved, "derived-words")));
        const recalledLater = projectGmEpisode(state.episodes.records.at(-2)!, changed, [player, leo], state.episodes);
        assert(!recalledLater?.segments.length, "the correction follows generated retellings across holders");
        const encoded = encodeContinuityPages(
          { continuity: changed, episodes: state.episodes, worldPlaces: emptyPlaceRegistry(), mailbox: emptyMailbox() },
          memoryHash("world").slice(0, 32),
        );
        const cold = await decodeContinuityPages(
          encoded.manifest,
          memoryHash("world").slice(0, 32),
          "world",
          async (id) => encoded.pages.get(id) ?? null,
        );
        assert(
          !JSON.stringify(
            projectGmEpisode(
              cold.value.episodes.records.find(({ id }) => id === saved.id)!,
              cold.value.continuity,
              [player, leo],
              cold.value.episodes,
            ),
          ).includes("SECRET GARDEN"),
        );
      }
      const wrong = JSON.parse(JSON.stringify(saved));
      delete wrong.holderDependencies[key];
      wrong.holderDependencies[JSON.stringify(["actor", "mara", "another-incarnation"])] =
        saved.holderDependencies![key];
      assert.throws(
        () =>
          assertContinuityRetention(state.continuity, {
            ...state.episodes,
            records: [state.episodes.records[0], readAcceptedEpisode(wrong, "world")],
          }),
        present
          ? /invalid private episode context holder/
          : historyOnly
            ? /incarnation or source/
            : /canonical meaning or holder/,
      );
      if (!historyOnly && !present) {
        const forged = JSON.parse(JSON.stringify(saved));
        forged.grounding[0].kind = "speech";
        assert.throws(() => readAcceptedEpisode(forged, "world"), /unknown episode source actor/);
      }
      const input = JSON.parse(JSON.stringify(saved));
      input.holderDependencies[key].input = [continuitySourceUnit(origin)];
      assert.throws(() => readAcceptedEpisode(input, "world"), /authored input/);
    }
});

await runCase("episodes/perception-arrivals", () => {
  const mixed = episode("mixed", "I worry she will leave.  ‘Good morning, Mara.’ 🌅 é", "Good morning!");
  mixed.grounding = [inputSource(mixed, "Good morning, Mara.")];
  const saved = readAcceptedEpisode(mixed, "world");
  assert.equal(
    gmEpisodeView(saved, emptyContinuity(), [mara])?.gmPrivateInput.text,
    mixed.privateInput,
    "exact Unicode and whitespace survive",
  );
  assert.deepEqual(
    actorEpisodeView(saved, emptyContinuity(), mara)?.input.map((row) => row.text),
    ["Good morning, Mara."],
  );
  assert.equal(JSON.stringify(actorEpisodeView(saved, emptyContinuity(), mara)).includes("worry"), false);
  assert.equal(
    actorEpisodeView(saved, emptyContinuity(), leo),
    null,
    "a later arrival cannot hear an earlier exchange",
  );
  assert.equal(actorEpisodeView(saved, emptyContinuity(), { ...mara, incarnation: "replacement" }), null);
  const sound = episode("sound");
  sound.actors.push({ id: "leo", incarnation: "one", zoneId: "hall" });
  sound.segments[0].soundOnly = { characterIds: ["leo"], player: false, text: "Indistinct voices from another room." };
  const heard = actorEpisodeView(readAcceptedEpisode(sound, "world"), emptyContinuity(), leo)!;
  assert.equal(heard.segments[0].text, sound.segments[0].soundOnly.text);
  assert.equal(heard.segments[0].speakerId, "__venue_scene__");
  assert.equal(JSON.stringify(heard).includes(sound.segments[0].content), false);
});

await runCase("episodes/protection", () => {
  const first = episode("secret", "My father Rowan taught me chair repair.");
  first.grounding = [inputSource(first, first.privateInput)];
  const saved = readAcceptedEpisode(first, "world"),
    evidence = saved.grounding[0];
  const learned = applyContinuityWrite(
    emptyContinuity(),
    { id: "remember", holders: [mara], text: evidence.excerpt, sourceIds: [evidence.id] },
    {
      seed: "world",
      operationId: "remember",
      episodeId: first.id,
      at,
      actors: first.actors,
      sources: [evidence],
      supplied: [],
      protectedRoots: [],
    },
  );
  const root = learned.records[0],
    key = continuityHolderKey(mara),
    target = { id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } };
  const fixed = protectContinuity(learned, target, [mara], "repair", at, { text: "Rowan taught finishing work." });
  const view = gmEpisodeView(saved, fixed, [mara])!;
  assert.deepEqual(view.gmPrivateInput, { withheld: true });
  assert.deepEqual(actorEpisodeView(saved, fixed, mara)?.input, []);
  const forgotten = protectContinuity(learned, target, [mara], "forget", at, { forget: true });
  assert.deepEqual(gmEpisodeView(saved, forgotten, [mara])?.gmPrivateInput, { withheld: true });
  assert.deepEqual(
    gmEpisodeView(saved, forgotten, [player])?.gmPrivateInput,
    { text: first.privateInput },
    "Mara's protection does not delete the player's knowledge",
  );
});

await runCase("episodes/identity", () => {
  const first = episode(),
    state = appendEpisode(emptyEpisodes(), first, "world");
  assert.strictEqual(appendEpisode(state, first, "world"), state);
  assert.throws(() => appendEpisode(state, { ...first, privateInput: "Changed input" }, "world"), /identity reused/);
  assert.throws(() => readAcceptedEpisode(first, "another-world"), /world or time/);
  assert.throws(() => readEpisodes({ format: 0, revision: 0, records: [] }, "world"));
  const oldBytes = JSON.stringify({ format: 0, records: [first] });
  assert.throws(() => readEpisodes(JSON.parse(oldBytes), "world"));
  assert.equal(JSON.stringify(JSON.parse(oldBytes)), oldBytes, "rejection never rewrites stored data");
  const invalid = episode("invalid");
  invalid.grounding = [{ ...inputSource(invalid, invalid.privateInput), fingerprint: memoryHash("other input") }];
  assert.throws(() => readAcceptedEpisode(invalid, "world"), /source identity/);
  const privateLeak = episode("private-leak", "I worry she will leave.");
  privateLeak.grounding = [{ ...inputSource(privateLeak, privateLeak.privateInput), kind: "private" }];
  assert.throws(() => readAcceptedEpisode(privateLeak, "world"), /foreign audience/);
  assert.deepEqual(
    actorEpisodeView(privateLeak, emptyContinuity(), mara)?.input,
    [],
    "ordinary projection also fails closed on private-source foreign audiences",
  );
  const forgedWitness = episode("forged-witness");
  forgedWitness.actors.push({ id: "leo", incarnation: "one", zoneId: "hall" });
  forgedWitness.grounding = [
    {
      id: "forged",
      seed: "world",
      episodeId: forgedWitness.id,
      unitId: forgedWitness.segments[0].id,
      fingerprint: memoryHash(forgedWitness.segments[0]),
      excerpt: forgedWitness.segments[0].content,
      kind: "speech",
      actorId: "mara",
      perceptions: [{ actorId: "leo", channel: "words", text: forgedWitness.segments[0].content }],
    },
  ];
  assert.throws(() => readAcceptedEpisode(forgedWitness, "world"), /widened the routed perception/);
  const unicode = episode("unicode", "🌅");
  unicode.grounding = [{ ...inputSource(unicode, "🌅"), excerpt: "\uD83C", range: { start: 0, end: 1 } }];
  assert.throws(() => readAcceptedEpisode(unicode, "world"), /excerpt changed/);
  unicode.grounding = [{ ...inputSource(unicode, "🌅"), range: { start: 0, end: 99 } }];
  assert.throws(() => readAcceptedEpisode(unicode, "world"), /excerpt changed/);
});

await runCase("episodes/shared-followup", async () => {
  const first = episode("fair", "Would you like to visit the fair?", "Yes, I have been looking forward to it.");
  first.room = { kind: "room", placeId: "mill", zoneId: "parlor" };
  let history = appendEpisode(emptyEpisodes(), first, "world");
  for (const id of ["leo-one", "leo-two"]) {
    const other = episode(id, "How is the garden?", "The beans are growing well.");
    other.actors = other.actors.map((actor) => (actor.id === "mara" ? { ...actor, id: "leo" } : actor));
    other.segments[0] = { ...other.segments[0], speakerId: "leo", name: "Leo", heardBy: ["leo", "player"] };
    history = appendEpisode(history, other, "world");
  }
  const packet = encodeContinuityPages(
    { continuity: emptyContinuity(), episodes: history, worldPlaces: emptyPlaceRegistry(), mailbox: emptyMailbox() },
    memoryHash("world").slice(0, 32),
  );
  const cold = await decodeContinuityPages(
    packet.manifest,
    memoryHash("world").slice(0, 32),
    "world",
    async (id) => packet.pages.get(id) ?? null,
  );
  const selected = selectEpisodeHistory(cold.value.episodes, cold.value.continuity, [player, mara], "Why?", 1800);
  assert.ok(
    selected.episodes.some((row) => row.id === first.id),
    "intervening player–Leo conversations cannot displace Mara's last shared question and answer",
  );
  const returning = (listeners: (typeof mara)[]) =>
    selectEpisodeHistory(
      cold.value.episodes,
      cold.value.continuity,
      [player, ...listeners],
      "",
      1800,
      "later",
      undefined,
      { sharedRoom: true, zoneId: "parlor", ids: listeners.map(({ id }) => id) },
      undefined,
      null,
    );
  const newVisit = returning([mara]);
  assert.deepEqual(newVisit.episodes, []);
  assert(newVisit.sceneSources?.has("fair"), "Earlier words remain eligible for a historical callback.");
  assert.deepEqual(newVisit.encounterRecall, []);
  assert.deepEqual(returning([mara, leo]).episodes, []);
  assert.deepEqual(returning([{ ...mara, incarnation: "replacement" }]).episodes, []);
});

await runCase("episodes/ancestry", () => {
  const a = episode("ancestor", "Rowan taught me chair repair.");
  a.grounding = [inputSource(a, a.privateInput)];
  const b = episode("echo-one", "Remind me.", "You told me Rowan taught you chair repair.");
  b.dependencies[b.segments[0].id] = [episodeUnit(a, "input")];
  const c = episode("echo-two", "And then?", "I still remember the chair repair lesson from Rowan.");
  c.dependencies[c.segments[0].id] = [episodeUnit(b, b.segments[0].id)];
  let history = emptyEpisodes();
  for (const row of [a, b, c]) history = appendEpisode(history, row, "world");
  history = readEpisodes(JSON.parse(JSON.stringify(history)), "world");
  assert.equal(
    history.records[2].dependencies[c.segments[0].id].length,
    1,
    "source graph remains linear rather than duplicating every ancestor",
  );
  const evidence = a.grounding[0];
  const learned = applyContinuityWrite(
    emptyContinuity(),
    { id: "remember", holders: [mara], text: evidence.excerpt, sourceIds: [evidence.id] },
    {
      seed: "world",
      operationId: "remember",
      episodeId: a.id,
      at,
      actors: a.actors,
      sources: [evidence],
      supplied: [],
      protectedRoots: [],
    },
  );
  const root = learned.records[0],
    key = continuityHolderKey(mara),
    target = { id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } };
  for (const action of [{ forget: true as const }, { text: "Rowan taught finishing work." }]) {
    const protectedState = protectContinuity(learned, target, [mara], "protect", at, action);
    assert.deepEqual(actorEpisodeView(history.records[2], protectedState, mara, history)?.segments, []);
    assert.deepEqual(gmEpisodeView(history.records[2], protectedState, [mara], history)?.segments, []);
  }
  const missing = episode("missing");
  missing.dependencies[missing.segments[0].id] = ["missing-source"];
  assert.throws(() => appendEpisode(history, missing, "world"), /missing or future/);
  const cycle = episode("cycle");
  cycle.dependencies.input = [episodeUnit(cycle, cycle.segments[0].id)];
  cycle.dependencies[cycle.segments[0].id] = [episodeUnit(cycle, "input")];
  assert.throws(() => appendEpisode(history, cycle, "world"), /cyclic/);
  assert.throws(() => actorEpisodeView(c, learned, mara, emptyEpisodes()), /outside.*scope/);
  assert.throws(
    () => gmEpisodeView({ ...c, privateInput: "Different episode" }, learned, [mara], history),
    /outside.*scope/,
  );
});

await runCase("episodes/private-narration", () => {
  const thought = episode("thought", "Good morning.", "Mara may be worried; privately she hopes the player will stay.");
  thought.segments[0] = { ...thought.segments[0], speakerId: "__venue_scene__", name: "Narration", kind: "narration" };
  const saved = readAcceptedEpisode(thought, "world");
  assert.deepEqual(
    actorEpisodeView(saved, emptyContinuity(), player)?.segments,
    [],
    "local narration is not automatically witnessed truth",
  );
  const context = gmEpisodeView(saved, emptyContinuity(), [mara, player])!;
  assert.equal(context.segments[0].gmOnlyText, thought.segments[0].content);
  assert.deepEqual(context.segments[0].perceivedBy, {});
});

await runCase("episodes/self-native-retention", async () => {
  const own = episode("motive", "", "Good morning.");
  const key = continuityHolderKey(mara),
    versionId = "continuity-version-" + memoryHash(["world", own.operationId + ":motive", key]).slice(0, 32);
  const motive = "Sail a boat of my own, choosing the destination myself.";
  const self: ContinuityEvidence = {
    id: "private-motive",
    seed: "world",
    episodeId: own.id,
    unitId: versionId,
    fingerprint: memoryHash([versionId, "desire", motive, key]),
    excerpt: motive,
    kind: "self",
    actorId: "mara",
    perceptions: [],
  };
  const continuity = applyContinuityWrite(
    emptyContinuity(),
    { id: "motive", holders: [mara], owner: mara, class: "desire", text: motive, sourceIds: [self.id] },
    {
      seed: "world",
      operationId: own.operationId,
      episodeId: own.id,
      at,
      actors: own.actors,
      sources: [self],
      supplied: [],
      protectedRoots: [],
    },
  );
  own.continuityVersionIds = [versionId];
  own.grounding = [self];
  const history = appendEpisode(emptyEpisodes(), own, "world");
  assertContinuityRetention(continuity, history);
  const packet = encodeContinuityPages(
    { continuity, episodes: history, worldPlaces: emptyPlaceRegistry(), mailbox: emptyMailbox() },
    memoryHash("world").slice(0, 32),
  );
  const cold = await decodeContinuityPages(
    packet.manifest,
    memoryHash("world").slice(0, 32),
    "world",
    async (id) => packet.pages.get(id) ?? null,
  );
  assert.equal(cold.value.continuity.versions[0].text, motive);
  assert.equal(
    JSON.stringify(actorEpisodeView(cold.value.episodes.records[0], cold.value.continuity, player)).includes(motive),
    false,
    "an unspoken motive never becomes player knowledge",
  );
  assert.throws(() => assertContinuityRetention(continuity, emptyEpisodes()), /lost its.*owner/);
  const native = episode("native");
  const receipt: AcceptedEpisode["commandReceipts"][number] = {
    id: "grant",
    kind: "access",
    targetId: "parlor",
    revision: 1,
    text: "Mara grants the player permission to enter the parlor.",
    witnesses: ["mara", "player"],
  };
  native.commandReceipts = [receipt];
  native.grounding = [
    {
      id: "native-source",
      seed: "world",
      episodeId: native.id,
      unitId: "native:" + receipt.id,
      fingerprint: memoryHash(receipt),
      excerpt: receipt.text,
      kind: "native",
      committedReceiptId: receipt.id,
      perceptions: [{ actorId: "mara", channel: "private", text: receipt.text }],
    },
  ];
  readAcceptedEpisode(native, "world");
  assert.throws(() => readAcceptedEpisode({ ...native, commandReceipts: [] }, "world"), /committed receipt/);
  assert.throws(
    () => readAcceptedEpisode({ ...native, commandReceipts: [{ ...receipt, witnesses: [] }] }, "world"),
    /committed receipt/,
  );
  const nonWitness = {
    ...native,
    actors: [...native.actors, { id: "leo", incarnation: "one", zoneId: "hall" }],
    grounding: [{ ...native.grounding[0], actorId: "leo", perceptions: [] }],
  };
  assert.throws(() => readAcceptedEpisode(nonWitness, "world"), /non-witness author/);
  assert.throws(
    () =>
      applyContinuityWrite(
        emptyContinuity(),
        { id: "teach", holders: [leo], text: receipt.text, sourceIds: [nonWitness.grounding[0].id] },
        {
          seed: "world",
          operationId: "teach",
          episodeId: native.id,
          at,
          actors: nonWitness.actors,
          sources: nonWitness.grounding,
          supplied: [],
          protectedRoots: [],
        },
      ),
    /unwitnessed continuity/,
  );
});

await runCase("episodes/generated-memory-ancestry", () => {
  const state = { ...defaultVillageState(), seed: "world", setupAt: at, foundedAt: at, timeZone: "UTC" };
  state.villagers = [mara, leo].map(({ id, incarnation }) => ({
    characterId: id,
    incarnation,
    cardSnapshot: { name: id },
  })) as VillageState["villagers"];
  const text = "Own the hidden Key of Azure.";
  retainNativeFact(
    state,
    {
      id: "private-wish",
      kind: "initialization",
      targetId: mara.id,
      revision: 1,
      text,
      witnesses: [mara.id],
    },
    at,
    { owner: mara, current: true, class: "desire" },
  );
  const venue = venueFixture({
    id: "home",
    name: "Home",
    zones: [
      {
        ...defaultVenueSpace("other"),
        id: "parlor",
        name: "Parlor",
        kind: "public",
        description: "A room with a bench.",
        connectedTo: ["exterior"],
      },
    ],
  });
  state.venues = [venue];
  for (const zone of venue.zones!)
    initializeRoomContinuity(state, venue.id, zone.id, zone.description, "copy-room", at);
  const cast = [mara, leo].map(({ id }) => ({ characterId: id, name: id, doing: "Talking", zoneId: "parlor" }));
  const scene = zoneEventScene(
    coerceSession({
      version: 5,
      id: "copy-scene",
      placeName: "Old Parlor",
      villageSeed: state.seed,
      placeId: venue.id,
      zoneId: "parlor",
      startedAt: at,
      status: "active",
      activeIds: cast.map(({ characterId }) => characterId),
      participants: cast,
      sceneAttendance: { capturedAt: at, layout: captureSceneLayout(venue), occupants: cast },
    }),
    venue,
  );
  const context = narrationContinuityContext(state, scene, venue, "copy-wish", "What would you both like to do?", at);
  assert(context.parts.some(({ block }) => block.text.includes(text)));
  const readset = fittedNarrationReadset(
    state,
    context,
    context.parts.map(({ block }) => block.evidenceId!),
  );
  {
    const branch = structuredClone(state);
    const words = "I've put two cups out for supper every night. Would you join me sometime?";
    const raw = {
      segments: [{ id: "offer", kind: "dialogue", speakerId: leo.id, text: words }],
      keep: [
        {
          for: [leo.id, "player"],
          owner: leo.id,
          class: "desire",
          current: true,
          text: "Share supper with a friend.",
          source: [{ segment: "offer" }],
          independent: true,
        },
      ],
    };
    const result = acceptNarration(
      branch,
      { raw, readset: structuredClone(readset), responseDigest: memoryHash(raw) },
      "copy-wish",
      at,
    );
    assert(result.episode && !result.rejected.length, JSON.stringify(result.rejected));
    const learn = () => continuityWishes(branch, leo.id, false, at, "journal")[0]?.recollection;
    assert.equal(learn()?.words, words);
    assert.equal(learn()?.place, "Old Parlor");
    assert.equal(continuityWishes(branch, leo.id, true, at, "journal")[0].recollection, undefined);
    assert.equal(continuityWishes(branch, leo.id, false, at)[0].recollection, undefined);
    const learner = continuityActor(branch, "player")!,
      key = continuityHolderKey(learner);
    const memory = branch.continuity,
      root = memory.records.find((r) => r.id === continuityWishes(branch, leo.id, false, at)[0].wishId)!;
    const target = { id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } };
    branch.continuity = protectContinuity(memory, target, [learner], "repair-known", at, { text: "Have supper." });
    assert.equal(learn(), undefined);
    assert.equal(continuityWishes(branch, leo.id, false, at, "journal")[0].text, "Have supper.");
    branch.continuity = protectContinuity(memory, target, [learner], "forget-known", at, { forget: true });
    assert.deepEqual(continuityWishes(branch, leo.id, false, at, "journal"), []);
  }
  const raw = {
    segments: [
      { id: "answer", kind: "dialogue", speakerId: "leo", text: "I might stay here a while.", requires: [] },
      { id: "shelf", kind: "narration", text: "You notice a plain shelf.", requires: ["room-copy"] },
    ],
    keep: [
      {
        id: "private-copy",
        for: [leo.id],
        owner: leo.id,
        class: "desire",
        current: true,
        text,
        source: ["self"],
        independent: true,
      },
      {
        id: "room-copy",
        for: "room",
        text: "A note on the shelf reads: " + text,
        source: [{ segment: "shelf", perceive: { kind: "seen", by: ["player"] } }],
      },
    ],
  };
  const result = acceptNarration(state, { raw, readset, responseDigest: memoryHash(raw) }, "copy-wish", at);
  assert(result.episode && !result.rejected.length, JSON.stringify(result.rejected));
  assert(
    generationActorViews(state.continuity, state.episodes, [leo], at).some(({ version }) => version.text === text),
  );
  const room = { kind: "room" as const, placeId: venue.id, zoneId: "parlor" };
  const zone = venue.zones!.find(({ id }) => id === room.zoneId)!;
  zone.observed = captureRoomObservation(state, venue, zone, at);
  const pictureRequest = observedPictureKey(state, venue.id, zone);
  assert(usableRoomObservation(state, venue.id, zone));
  const copy = currentRoomViews(state.continuity, state.episodes, room, at).find((view) =>
    view.version.text.includes(text),
  )!;
  const selection = selectRoomContinuity(state.continuity, state.episodes, room, at, {
    query: "",
    bytes: 12000,
    requiredIds: [],
    wholeRoom: false,
    withheldVersions: new Set([copy.version.id]),
    recall(prose) {
      assert(!prose.includes(text));
      return 1;
    },
  });
  assert(selection.packet.partial);
  assert.deepEqual(
    selection.packet.entries.map((entry) => entry.text),
    ["A room with a bench."],
  );
  assert(
    generationRoomViews(state.continuity, state.episodes, room, at).some(({ version }) => version.text.includes(text)),
  );
  const root = state.continuity.records[0],
    key = continuityHolderKey(mara);
  state.continuity = protectContinuity(
    state.continuity,
    { id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } },
    [mara],
    "change-wish",
    at,
    { text: "Raise wild flowers." },
  );
  assert(continuityViews(state.continuity, leo, at, new Set()).some(({ version }) => version.text === text));
  assert(
    !generationActorViews(state.continuity, state.episodes, [leo], at).some(({ version }) => version.text === text),
  );
  assert(!continuityPreparationContext(state, leo.id, at).wishes.includes(text));
  assert(
    currentRoomViews(state.continuity, state.episodes, room, at).some(({ version }) => version.text.includes(text)),
  );
  const next = narrationContinuityContext(state, scene, venue, "after-correction", "What can I see?", at);
  assert(!next.parts.some(({ block }) => block.text.includes(text)));
  assert(next.parts.some(({ block }) => block.text.includes("A room with a bench.")));
  assert(zone.observed.context.includes(text));
  assert(!usableRoomObservation(state, venue.id, zone));
  assert.notEqual(observedPictureKey(state, venue.id, zone), pictureRequest);
});

await runCase("episodes/independent-spans", async () => {
  const original = episode("two-facts", "Rowan taught chair repair. Delia taught weaving.");
  const sources = [
    inputSource(original, "Rowan taught chair repair."),
    { ...inputSource(original, "Delia taught weaving."), id: "second-fact" },
  ];
  const overlapping = { ...inputSource(original, "Rowan taught chair repair"), id: "overlapping-first-fact" };
  original.grounding = [...sources, overlapping];
  let continuity = emptyContinuity();
  for (const [i, source] of sources.entries())
    continuity = applyContinuityWrite(
      continuity,
      { id: "fact-" + i, holders: [mara], text: source.excerpt, sourceIds: [source.id] },
      {
        seed: "world",
        operationId: original.operationId,
        episodeId: original.id,
        at,
        actors: original.actors,
        sources,
        supplied: [],
        protectedRoots: [],
      },
    );
  original.continuityVersionIds = continuity.versions.map((row) => row.id);
  const history = appendEpisode(emptyEpisodes(), original, "world");
  for (const protectedIndex of [0, 1]) {
    const record = continuity.records[protectedIndex],
      key = continuityHolderKey(mara),
      target = { id: record.id, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } };
    const protectedState = protectContinuity(continuity, target, [mara], "forget-" + protectedIndex, at, {
      forget: true,
    });
    const packet = encodeContinuityPages(
      { continuity: protectedState, episodes: history, worldPlaces: emptyPlaceRegistry(), mailbox: emptyMailbox() },
      memoryHash("world").slice(0, 32),
    );
    const cold = await decodeContinuityPages(
      packet.manifest,
      memoryHash("world").slice(0, 32),
      "world",
      async (id) => packet.pages.get(id) ?? null,
    );
    const blocks = continuityProtectionUnits(
      cold.value.continuity,
      mara,
      episodeSourceGraph(cold.value.episodes.records),
    );
    assert.deepEqual(
      continuityViews(cold.value.continuity, mara, at, blocks).map((row) => row.version.text),
      [sources[1 - protectedIndex].excerpt],
    );
    assert.deepEqual(
      actorEpisodeView(cold.value.episodes.records[0], cold.value.continuity, mara, cold.value.episodes)?.input.map(
        (row) => row.text,
      ),
      protectedIndex === 0 ? [sources[1].excerpt] : [sources[0].excerpt, overlapping.excerpt],
    );
    assert.deepEqual(
      gmEpisodeView(cold.value.episodes.records[0], cold.value.continuity, [mara], cold.value.episodes)?.gmPrivateInput,
      { withheld: true },
      "either protected span suppresses the whole raw submission",
    );
    const state = {
      ...defaultVillageState(),
      ...cold.value,
      seed: "world",
      setupAt: at,
      foundedAt: at,
      timeZone: "UTC",
    };
    state.villagers = [
      { characterId: "mara", incarnation: "one", cardSnapshot: { name: "Mara" } },
    ] as VillageState["villagers"];
    const venue = venueFixture({
      id: "home",
      name: "Home",
      zones: [
        {
          ...defaultVenueSpace("other"),
          id: "parlor",
          name: "Parlor",
          kind: "public",
          description: "A room with a bench.",
          connectedTo: ["exterior"],
        },
      ],
    });
    state.venues = [venue];
    for (const zone of venue.zones!)
      initializeRoomContinuity(state, venue.id, zone.id, zone.description, "span-room", at);
    const scene = zoneEventScene(
      coerceSession({
        version: 5,
        id: "fresh-span-scene",
        villageSeed: state.seed,
        placeId: venue.id,
        zoneId: "parlor",
        startedAt: at,
        status: "active",
        activeIds: ["mara"],
        participants: [{ characterId: "mara", name: "Mara", doing: "Remembering" }],
        sceneAttendance: {
          capturedAt: at,
          layout: captureSceneLayout(venue),
          occupants: [{ characterId: "mara", name: "Mara", doing: "Remembering", zoneId: "parlor" }],
        },
      }),
      venue,
    );
    const clean = sources[1 - protectedIndex];
    const context = narrationContinuityContext(
        state,
        scene,
        venue,
        "learn-other-span",
        "I'd like to revisit the detail about " + clean.excerpt,
        at,
        false,
        false,
        undefined,
        (text) => Number(text.includes(clean.excerpt)),
      ),
      readset = fittedNarrationReadset(
        state,
        context,
        context.parts.map((part) => part.block.evidenceId!),
      ),
      ref = Object.entries(readset.source.historical).find(
        ([, source]) =>
          source.episodeId === original.id && source.kind === "speech" && source.excerpt === clean.excerpt,
      )?.[0];
    assert(ref, "the unrelated exact historical excerpt is actually fitted after cold reopen");
    assert(
      !Object.values(readset.source.historical).some(
        (source) => source.kind === "speech" && source.excerpt === sources[protectedIndex].excerpt,
      ),
    );
    const raw = {
      segments: [
        { id: "answer", kind: "dialogue", speakerId: "mara", text: "I remember that lesson.", requires: ["learning"] },
      ],
      keep: [
        {
          id: "learning",
          for: ["mara"],
          replace: continuity.records[1 - protectedIndex].id,
          text: clean.excerpt,
          source: [ref],
          protection: { disposition: "clear", roots: [] },
        },
      ],
    };
    const accepted = acceptNarration(state, { raw, readset, responseDigest: memoryHash(raw) }, "learn-other-span", at);
    assert(!accepted.held && accepted.episode, JSON.stringify(accepted.rejected));
    assert.equal(
      state.continuity.records.find((row) => row.id === continuity.records[1 - protectedIndex].id)!.heads[key].revision,
      2,
      "a fresh screened keep can still update unrelated meaning from the same original submission",
    );
    assertContinuityRetention(state.continuity, state.episodes);
    const denied = structuredClone(raw);
    denied.keep[0].source = ["h:protected-not-fitted"];
    denied.keep[0].text = sources[protectedIndex].excerpt;
    const blockedContext = narrationContinuityContext(
        state,
        scene,
        venue,
        "blocked-span",
        "What do you remember about " + clean.excerpt,
        at,
      ),
      blockedReadset = fittedNarrationReadset(
        state,
        blockedContext,
        blockedContext.parts.map((part) => part.block.evidenceId!),
      );
    const beforeDenied = memoryHash(state);
    const rejected = acceptNarration(
      state,
      { raw: denied, readset: blockedReadset, responseDigest: memoryHash(denied) },
      "blocked-span",
      at,
    );
    assert(rejected.held);
    assert.match(rejected.rejected[0].reason, /source.*(fitted|supplied)|fitted.*source/);
    assert.equal(memoryHash(state), beforeDenied, "an unfitted protected excerpt cannot publish a new keep");
  }
});

await runCase("episodes/cold-pages-scale", async () => {
  const world = memoryHash("world").slice(0, 32);
  const history = readEpisodes(
    {
      format: 1,
      revision: 1200,
      records: Array.from({ length: 1200 }, (_, i) =>
        episode("episode-" + i, "A question about the fair " + i, "Mara answers with a detailed account. ".repeat(35)),
      ),
    },
    "world",
  );
  const payload = {
    continuity: emptyContinuity(),
    episodes: history,
    worldPlaces: emptyPlaceRegistry(),
    mailbox: emptyMailbox(),
  };
  const first = encodeContinuityPages(payload, world),
    pages = new Map(first.pages);
  const cold = await decodeContinuityPages(first.manifest, world, "world", async (id) => pages.get(id) ?? null);
  assert.equal(cold.value.episodes.records.length, 1200);
  assert.equal(cold.value.episodes.records[1199].privateInput, history.records[1199].privateInput);
  const context = selectEpisodeHistory(cold.value.episodes, cold.value.continuity, [mara], "Why?", 8000);
  assert.equal(context.partial, true);
  assert.ok(context.bytes <= 8000 && context.episodes.length > 0 && context.episodes.length < 1200);
  const next = appendEpisode(cold.value.episodes, episode("last"), "world");
  const appended = encodeContinuityPages({ ...cold.value, episodes: next }, world, cold.layout);
  assert.ok(appended.pages.size < 12, "one new exchange appends a bounded page path without repaging the archive");
  for (const [id, page] of appended.pages) pages.set(id, page);
  assert.equal(
    (await decodeContinuityPages(appended.manifest, world, "world", async (id) => pages.get(id) ?? null)).value.episodes
      .records.length,
    1201,
  );
  await assert.rejects(
    decodeContinuityPages(
      first.manifest,
      memoryHash("other").slice(0, 32),
      "world",
      async (id) => pages.get(id) ?? null,
    ),
    /page reference/,
  );
  await assert.rejects(
    decodeContinuityPages(first.manifest, world, "world", async () => null),
    /missing/,
  );
});

await runCase("episodes/repeated-correction", async () => {
  const state = { ...defaultVillageState(), seed: "world", setupAt: at };
  state.villagers = [
    { characterId: "mara", incarnation: "one", cardSnapshot: { name: "Mara" } },
  ] as VillageState["villagers"];
  const owner = continuityActor(state, "mara")!,
    player = continuityActor(state, "player")!;
  retainNativeFact(
    state,
    {
      id: "roof-completed",
      kind: "structure",
      targetId: "roof",
      revision: 1,
      text: "The roof repairs were completed.",
      witnesses: ["mara", "player"],
    },
    at,
  );
  const rootId = state.continuity.records[0].id,
    key = continuityHolderKey(owner);
  const target = () => {
    const record = state.continuity.records.find((record) => record.id === rootId)!;
    return { id: record.id, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } };
  };
  const correctedAt = "2026-11-09T12:01:00.000Z";
  state.continuity = protectContinuity(state.continuity, target(), [owner], "first-correction", correctedAt, {
    text: "Only the porch roof was repaired.",
  });
  const first = continuityViews(state.continuity, owner, correctedAt, new Set())[0];
  assert.equal(first.version.at, at, "correction preserves the original occurrence time");
  assert.equal(first.version.administrative?.at, correctedAt);
  assert.equal(state.episodes.records.length, 1, "administration has no fictional exchange");
  const derived = episode("derived", "Yes.", "Then only the porch roof was repaired.");
  derived.operationId = "derive";
  derived.capturedAt = derived.acceptedAt = correctedAt;
  derived.admittedContinuityRevision = state.continuity.revision;
  derived.actors = [owner, player].map((actor) => ({ id: actor.id, incarnation: actor.incarnation, zoneId: "parlor" }));
  const anchor = continuityKnowledge(first, "world", derived.id),
    input = inputSource(derived, "Yes.");
  derived.grounding = [anchor, input];
  const provenance = [continuitySourceUnit(anchor)],
    count = state.continuity.versions.length;
  for (const action of [{ text: "The porch still needs repair." }, { forget: true as const }]) {
    const changed = protectContinuity(
      state.continuity,
      target(),
      [owner],
      "changed-before-first-use",
      correctedAt,
      action,
    );
    const blocked = continuityProtectionUnits(changed, owner, episodeSourceGraph(state.episodes.records));
    assert.throws(
      () =>
        applyContinuityWrite(
          changed,
          {
            id: "pending-first-use",
            holders: [owner],
            class: "information",
            text: first.version.text,
            sourceIds: [input.id],
          },
          {
            seed: "world",
            operationId: derived.operationId,
            episodeId: derived.id,
            at: correctedAt,
            actors: derived.actors,
            sources: [input],
            supplied: [],
            protectedRoots: [],
            blockedSources: { [key]: [...blocked] },
            provenance: { [key]: provenance },
          },
        ),
      /source descendant|source replay/,
      "first-use captured knowledge is vetoed before any accepted anchor exists",
    );
  }
  state.continuity = applyContinuityWrite(
    state.continuity,
    {
      id: "derived-information",
      holders: [owner],
      class: "information",
      text: first.version.text,
      sourceIds: [input.id],
    },
    {
      seed: "world",
      operationId: derived.operationId,
      episodeId: derived.id,
      at: correctedAt,
      actors: derived.actors,
      continuityRevision: derived.admittedContinuityRevision,
      sources: [input],
      supplied: [],
      protectedRoots: [],
      provenance: { [key]: provenance },
    },
  );
  derived.continuityVersionIds = state.continuity.versions.slice(count).map((version) => version.id);
  derived.dependencies = Object.fromEntries([
    [derived.segments[0].id, provenance],
    ...derived.continuityVersionIds.map((id) => ["version:" + id, provenance]),
  ]);
  state.episodes = appendEpisode(state.episodes, derived, "world");
  assertContinuityRetention(state.continuity, state.episodes);
  const secondAt = "2026-11-09T12:02:00.000Z";
  state.continuity = protectContinuity(state.continuity, target(), [owner], "second-correction", secondAt, {
    text: "Mara now remembers that the porch still needs repair.",
  });
  const foreign = structuredClone(state.continuity);
  const foreignRoot = foreign.records.find((record) => record.id === rootId)!;
  foreignRoot.heads[continuityHolderKey(player)].versionId = foreignRoot.heads[key].versionId;
  const foreignPages = encodeContinuityPages(
    { continuity: foreign, episodes: state.episodes, worldPlaces: state.worldPlaces, mailbox: state.mailbox },
    "a".repeat(32),
  );
  await assert.rejects(
    decodeContinuityPages(
      foreignPages.manifest,
      "a".repeat(32),
      "world",
      async (id) => foreignPages.pages.get(id) ?? null,
    ),
    /another holder/,
    "digest-valid pages cannot attach Mara's source-less correction to the player's head",
  );
  assert.notEqual(
    continuitySourceUnit(anchor),
    continuitySourceUnit({ ...anchor, kind: "self", episodeId: "knowledge" }),
    "canonical knowledge anchors cannot collide with episode source units",
  );
  const packet = encodeContinuityPages(
    { continuity: state.continuity, episodes: state.episodes, worldPlaces: state.worldPlaces, mailbox: state.mailbox },
    "a".repeat(32),
  );
  const cold = (
    await decodeContinuityPages(packet.manifest, "a".repeat(32), "world", async (id) => packet.pages.get(id) ?? null)
  ).value;
  const graph = episodeSourceGraph(cold.episodes.records),
    blocked = continuityProtectionUnits(cold.continuity, owner, graph);
  const visible = continuityViews(cold.continuity, owner, secondAt, blocked);
  assert.deepEqual(
    visible.map((row) => row.version.text),
    ["Mara now remembers that the porch still needs repair."],
    "input-only support cannot resurrect generated meaning derived from a prior correction",
  );
  assert.deepEqual(
    actorEpisodeView(cold.episodes.records[1], cold.continuity, owner, cold.episodes)?.input.map((row) => row.text),
    ["Yes."],
    "authored input remains independent of the fitted correction",
  );
  assert.deepEqual(actorEpisodeView(cold.episodes.records[1], cold.continuity, owner, cold.episodes)?.segments, []);
  assert.equal(
    actorEpisodeView(cold.episodes.records[1], cold.continuity, player, cold.episodes)?.segments.length,
    1,
    "another holder keeps what they actually heard",
  );
  assert.equal(
    continuityViews(cold.continuity, player, secondAt, new Set())[0].version.text,
    "The roof repairs were completed.",
  );
  const latest = cold.continuity.records.find((record) => record.id === rootId)!;
  const forgotten = protectContinuity(
    cold.continuity,
    {
      id: rootId,
      recordRevision: latest.revision,
      heads: { [key]: latest.heads[key].revision },
    },
    [owner],
    "forget-corrected",
    secondAt,
    { forget: true },
  );
  assert.deepEqual(continuityViews(forgotten, owner, secondAt, continuityProtectionUnits(forgotten, owner, graph)), []);
  assertContinuityRetention(forgotten, cold.episodes);
  assert.throws(
    () =>
      applyContinuityWrite(
        cold.continuity,
        {
          id: "unrelated-input",
          holders: [owner],
          text: first.version.text,
          sourceIds: [input.id],
        },
        {
          seed: "world",
          operationId: "stale-fitted-prose",
          episodeId: derived.id,
          at: secondAt,
          actors: derived.actors,
          sources: [input],
          supplied: [],
          protectedRoots: [],
          blockedSources: { [key]: [...blocked] },
          provenance: { [key]: provenance },
        },
      ),
    /source descendant/,
    "stale fitted context is vetoed even when the cited input itself is independent",
  );
  const bad = structuredClone(derived);
  bad.admittedContinuityRevision = first.version.createdRevision - 1;
  assert.throws(
    () => assertContinuityRetention(cold.continuity, { ...cold.episodes, records: [cold.episodes.records[0], bad] }),
    /canonical meaning/,
  );
});

console.log(
  "Accepted episodes: private natural chronology, individual perception, protection, cold retention and bounded local context passed without providers.",
);
