// Test cases: narration-writing/departed-speaker, narration-writing/connection-failure, narration-writing/single-request, narration-writing/open-offer-guidance, narration-writing/saved-replay, narration-writing/required-overflow, narration-writing/fitted-evidence, narration-writing/scoped-cold-provenance, narration-writing/advanced-clock-expiry, narration-writing/pending-request-model, narration-writing/arrival-routing, narration-writing/explicit-player-delivery, narration-writing/optional-facets, narration-writing/long-followup, narration-writing/history-prefix, narration-writing/required-evidence-bound, narration-writing/circumstance-provenance, narration-writing/learned-wish-initiative, narration-writing/subject-scope, narration-writing/activation-owner, narration-writing/empty-cast-npc, narration-writing/new-encounter, narration-writing/ambiguous-recall-fallback, narration-writing/recent-shared-recall-budget
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import {
  activationScope,
  createActivationScope,
} from "../packages/villages/src/server/adapters/engine/activation-scope.js";
import { defaultVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import {
  episodeSourceGraph,
  episodeUnit,
  readAcceptedEpisode,
} from "../packages/villages/src/server/domain/decoding/episode-codec.js";
import type { AcceptedEpisode } from "../packages/villages/src/server/domain/models/episode-model.js";
import { establishPlace } from "./helpers/places.fixture.js";
import {
  CHARACTER_DIALOGUE_DIRECTION,
  readNarrationReply,
} from "../packages/villages/src/server/domain/rules/narration-contract.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import {
  applyContinuityWrite,
  continuityHolderKey,
  continuityVersionUnit,
  continuityViews,
  protectContinuity,
} from "../packages/villages/src/server/domain/rules/continuity.js";
import {
  bindNarrationSource,
  readSceneNarrationReply,
} from "../packages/villages/src/server/domain/rules/narration-sources.js";
import { routeZoneEvents, zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import { fitVenueWritingMessages } from "../packages/villages/src/server/domain/rules/venue-writing.js";
import type { VenueReplyLine } from "../packages/villages/src/server/domain/models/scene-model.js";
import {
  fittedNarrationReadset,
  narrationContinuityContext,
} from "../packages/villages/src/server/domain/rules/narration-context.js";
import { actorEpisodeView, appendEpisode } from "../packages/villages/src/server/domain/rules/episodes.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import {
  seedFoundingCircumstances,
  readFoundingCircumstances,
} from "../packages/villages/src/server/domain/rules/founding-circumstances.js";
import { acceptNarration } from "../packages/villages/src/server/domain/rules/narration-native.js";
import { npcEncounterIndex } from "../packages/villages/src/server/domain/rules/npc-encounters.js";
import { capturePlaceContext } from "../packages/villages/src/server/domain/rules/places.js";
import { applyAcceptedSceneDelta } from "../packages/villages/src/server/domain/rules/scene-delta.js";
import {
  createSceneWriting,
  type SceneWritingPorts,
} from "../packages/villages/src/server/features/scenes/writing-service.js";
import { createEmbeddingRecall } from "../packages/villages/src/server/features/scenes/embedding-recall-service.js";
import { configureSceneWriting, generate } from "../packages/villages/src/server/features/scenes/writing.js";
import {
  encodeContinuityPages,
  decodeContinuityPagesSync,
} from "../packages/villages/src/server/adapters/storage/continuity-pages.js";

const at = "2026-11-09T12:00:00.000Z";
function fixture(
  beforeRead?: () => void | Promise<void>,
  modelId = "fixture",
  embeddingRecall?: SceneWritingPorts["embeddingRecall"],
) {
  const state = { ...defaultVillageState(), seed: "world", setupAt: at, foundedAt: at };
  const place = establishPlace(
    state,
    {
      name: "Lantern",
      description: "A restaurant.",
      controllers: ["mara"],
      people: [
        {
          ref: "mara",
          name: "Mara",
          characterization: "AUTHORED IDENTITY: a reserved host who speaks plainly.",
          role: "Proprietor",
        },
      ],
      zones: [{ id: "parlor", name: "Parlor", kind: "public", description: "Wooden tables." }],
    },
    "lantern",
    "map",
    "request:place",
    at,
    true,
  );
  const id = Object.keys(state.worldPlaces.npcs)[0];
  const scene = coerceSession({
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
  });
  const checkpoints = new Map<string, unknown>(),
    calls = { purchases: 0, resolutions: 0, reads: 0 };
  const formats: unknown[] = [];
  let response: Record<string, unknown> | string | undefined;
  let operationId = "operation";
  let messages: any[] = [],
    unavailable = false,
    overflow = false,
    hiddenRequest = false,
    configuredConnection: string | null = "narration",
    usedModel = "";
  let resolutionFailure: Error | undefined;
  const model = {
    model: modelId,
    connectionId: "narration",
    maxOutputTokens: 4096,
    fitContext(input: any[], options: any) {
      return { messages: overflow ? input.slice(1) : input, maxTokens: options.maxTokens, trimmed: overflow };
    },
  };
  const writing = createSceneWriting({
    venueOperationId: () => operationId,
    embeddingRecall,
    venueCheckpoint: async (stage: string, work: () => Promise<unknown>) => {
      if (!checkpoints.has(stage)) checkpoints.set(stage, structuredClone(await work()));
      return structuredClone(checkpoints.get(stage));
    },
    venueSavedCheckpoint: (stage: string) =>
      hiddenRequest && stage.startsWith("writing-request:") ? undefined : structuredClone(checkpoints.get(stage)),
    readVillageState: async () => {
      calls.reads++;
      assert(!unavailable);
      await beforeRead?.();
      return state;
    },
    villagesConnectionIdFor: async () => configuredConnection,
    villagesLanguageModels: () => ({
      resolveForRequest: async ({ connectionId }: { connectionId: string }) => {
        calls.resolutions++;
        assert(!unavailable);
        if (resolutionFailure) throw resolutionFailure;
        return { ...model, connectionId, model: connectionId === "changed" ? "different-model" : model.model };
      },
    }),
    readEffectiveVillagerCard: () => {
      throw new Error("Only NPC identity expected");
    },
    readVillageLore: async () => {
      assert(!unavailable);
      return [];
    },
    completeWithRoom: async (selected: { model: string }, input: any[], _tokens: number, options: any) => {
      calls.purchases++;
      usedModel = selected.model;
      messages = structuredClone(input);
      formats.push(options.responseFormat);
      return {
        content:
          typeof response === "string"
            ? response
            : JSON.stringify(
                response ?? {
                  segments: [
                    { kind: "dialogue", speakerId: scene.activeIds[0] ?? id, text: "Because it matters to me." },
                  ],
                },
              ),
        finishReason: "stop",
      };
    },
    rejectVenueCompletion: async () => {
      throw new Error("Unexpected rejection");
    },
    measurePipeline: async (_name: unknown, _context: unknown, work: () => Promise<unknown>) => work(),
    runtimeDebug: () => {},
  } as unknown as SceneWritingPorts);
  return {
    state,
    scene,
    venue: place.location,
    id,
    checkpoints,
    calls,
    formats,
    writing,
    respondWith: (raw: Record<string, unknown> | string) => {
      response = raw;
    },
    messages: () => messages,
    disable: () => {
      unavailable = true;
    },
    overflow: () => {
      overflow = true;
    },
    hideRequestAndChangeConnection: () => {
      hiddenRequest = true;
      configuredConnection = "changed";
    },
    usedModel: () => usedModel,
    failConnection: (cause: Error, connectionId: string | null = "narration") => {
      resolutionFailure = cause;
      configuredConnection = connectionId;
    },
    nextOperation: (id: string) => {
      operationId = id;
      checkpoints.clear();
    },
  };
}

await runCase("narration-writing/empty-cast-npc", async () => {
  for (const positions of [true, false]) {
    const f = fixture();
    f.scene.activeIds = [];
    f.scene.participants = [];
    f.scene.sceneAttendance!.occupants = [];
    const raw: any = {
      segments: [
        { kind: "narration", text: "A baker steps up beside you with a basket." },
        { kind: "dialogue", speakerId: "new:person", text: "I'm Mira. I'd like to share today's bread." },
      ],
      commands: [
        {
          type: "npc.admit",
          at: 1,
          localKey: "new:person",
          name: "Mira",
          characterization: "A friendly local baker.",
          source: [{ segment: 1, perceive: { kind: "seen", by: ["player"] } }],
        },
        { type: "npc.introduce", at: 2, who: "new:person", name: "Mira", source: [{ segment: 2 }] },
      ],
      keep: [
        {
          for: ["new:person"],
          owner: "new:person",
          class: "desire",
          text: "I want to share today's bread.",
          source: [{ segment: 2 }],
        },
      ],
    };
    if (!positions) {
      Object.assign(f.scene, zoneEventScene(f.scene, f.venue));
      f.scene.contactGeneration!.instruction = "Resolve this Contact.";
      raw.segments[0].id = "arrival";
      raw.segments[1].id = "greeting";
      raw.commands[0].at = raw.commands[0].source[0].segment = "arrival";
      raw.commands[1].at = raw.commands[1].source[0].segment = "greeting";
      raw.keep[0].source[0].segment = "greeting";
    }
    f.respondWith(raw);
    const publication = await f.writing.generate(
      f.scene,
      positions ? '"Hello, is anyone here?"' : '"Please remember that I like bread."',
      "chat",
    );
    assert.equal(publication.readset.positionedSceneSources === true, positions);
    const result = acceptNarration(f.state, publication, "first-meeting", publication.readset.capturedAt);
    assert.equal(result.held, false, JSON.stringify(result.rejected));
    const episode = result.episode!,
      npc = episode.commandReceipts.find((row) => row.kind === "npc")!.admission!.npc;
    assert.equal(npc.name, "Mira");
    assert.equal(npcEncounterIndex(f.state).get(npc.id)?.personality, "A friendly local baker.");
    assert.equal(episode.segments[1].speakerId, npc.id);
    assert.equal(episode.segments[1].content, raw.segments[1].text);
    assert.equal(
      continuityViews(f.state.continuity, continuityActor(f.state, npc.id)!, at, new Set())[0].version.text,
      "I want to share today's bread.",
    );
    readAcceptedEpisode(episode, f.state.seed);
    applyAcceptedSceneDelta(f.scene, episode);
    assert(f.scene.activeIds.includes(npc.id));
    assert.deepEqual(publication.raw, raw, "position binding leaves the received response unchanged");
    const prompt = f
      .messages()
      .map(({ content }) => content)
      .join("\n");
    assert.doesNotMatch(prompt, /nobody who can hear or answer|Return narration only/u);
    assert.match(prompt, /newcomer/u);
    assert.equal(f.calls.purchases, 1);
  }
});

await runCase("narration-writing/new-encounter", async () => {
  const request = '"Point me toward a face I wouldn’t recognize," I say as I drift toward the row of carts.';

  const f = fixture();
  const turn = async (id: string, input: string, content: string, legacy = false) => {
    f.nextOperation(id);
    f.respondWith(content);
    const before = f.calls.purchases;
    const publication = await f.writing.generate(f.scene, input, "chat", undefined, undefined, undefined, true);
    assert.equal(f.calls.purchases, before + 1);
    if (legacy) for (const candidate of publication.readset.npcCandidates) delete candidate.met;
    return {
      publication,
      prompt: f
        .messages()
        .map(({ content }) => content)
        .join("\n"),
      result: acceptNarration(f.state, publication, id, publication.readset.capturedAt),
    };
  };
  const admit = (person: Record<string, unknown>, speaker: string) =>
    [
      "Narration: The market is busy.",
      "Narration!: Someone steps out from behind a cart.",
      "[command]: " + JSON.stringify({ type: "npc.admit", ...person }),
      "[" + speaker + "]: Good afternoon.",
    ].join("\n");
  const known = await turn("met-mara", '"Hello!"', "[Mara]: Hello.");
  assert(!known.result.held);
  assert(npcEncounterIndex(f.state).has(f.id));

  const newWithMaraPresent = await turn("mara-present", request, "Narration: Shoppers mill about.");
  assert(newWithMaraPresent.publication.readset.source.scene.contactGeneration?.actorIds?.includes(f.id));
  assert(newWithMaraPresent.prompt.includes(request));
  assert.match(newWithMaraPresent.prompt, /If they seek an unfamiliar person/u);

  f.scene.activeIds = [];
  f.scene.participants = [];
  f.scene.sceneAttendance!.occupants = [];
  const repeated = await turn("not-new", request, admit({ existingId: f.id }, f.id));
  assert.equal(repeated.publication.readset.npcCandidates.find(({ npc }) => npc.id === f.id)?.met, true);
  assert.match(repeated.prompt, /"npcReturnCandidate":/u);
  assert(!repeated.result.held);
  assert.deepEqual(
    repeated.result.episode?.segments.map(({ content }) => content),
    ["The market is busy."],
  );
  assert(!repeated.result.episode?.commandReceipts.some(({ kind }) => kind === "npc"));
  assert(repeated.result.rejected.some(({ reason }) => /explicit returning encounter/u.test(reason)));

  const newNpc = await turn(
    "new-invented",
    "None of these faces look familiar. I stop by the next cart to say hello.",
    admit({ localKey: "new:tess", name: "Tess", label: "Flower seller" }, "new:tess"),
  );
  assert(!newNpc.result.held);
  const tess = newNpc.result.episode?.commandReceipts.find(({ kind }) => kind === "npc")?.targetId;
  assert(tess && tess !== f.id && npcEncounterIndex(f.state).has(tess));

  for (const name of ["Hale", "Brea"]) {
    const id = "npc:" + name.toLowerCase();
    f.state.worldPlaces.npcs[id] = {
      ...structuredClone(f.state.worldPlaces.npcs[f.id]),
      id,
      name,
      label: name,
    };
    f.scene.activeIds.push(id);
    f.scene.participants.push({ characterId: id, name, doing: "Shopping" });
    f.scene.sceneAttendance!.occupants.push({ characterId: id, name, doing: "Shopping", zoneId: "parlor" });
  }
  f.state.worldPlaces.revision++;
  const greetings = await turn("met-shoppers", "I greet the people nearby.", "[Hale]: Hi.\n[Brea]: Morning.");
  assert(!greetings.result.held);
  assert.equal(npcEncounterIndex(f.state).size, 4);
  f.scene.activeIds = [];
  f.scene.participants = [];
  f.scene.sceneAttendance!.occupants = [];

  const unseenId = "npc:unmet";
  f.state.worldPlaces.npcs[unseenId] = {
    ...structuredClone(f.state.worldPlaces.npcs[f.id]),
    id: unseenId,
    name: "Nell",
    label: "Nell",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  f.state.worldPlaces.revision++;
  assert(!npcEncounterIndex(f.state).has(unseenId));
  const ranked = Object.keys(capturePlaceContext(f.state, f.scene.placeId, [], request).npcs);
  assert(!ranked.slice(0, 4).includes(unseenId), "the fixture needs the stranger ranked behind four familiar NPCs");
  const falseReturn = await turn("false-return", request, admit({ existingId: unseenId, returning: true }, unseenId));
  assert(falseReturn.result.rejected.some(({ reason }) => /has not met the Player/u.test(reason)));
  const firstMeeting = await turn("new-existing", request, admit({ existingId: unseenId }, unseenId));
  assert(!firstMeeting.result.held);
  assert.equal(firstMeeting.publication.readset.npcCandidates.length, 4);
  assert.equal(firstMeeting.publication.readset.npcCandidates.find(({ npc }) => npc.id === unseenId)?.met, false);
  assert.match(firstMeeting.prompt, /"npcArrivalCandidate":/u);
  assert.equal(firstMeeting.result.episode?.commandReceipts.find(({ kind }) => kind === "npc")?.targetId, unseenId);
  assert(npcEncounterIndex(f.state).has(unseenId));

  const returning = await turn("returning", "I look for Mara.", admit({ existingId: f.id, returning: true }, f.id));
  assert(!returning.result.held);
  assert(returning.publication.readset.npcCandidates.some(({ npc }) => npc.id === f.id));
  assert.equal(returning.result.episode?.commandReceipts.find(({ kind }) => kind === "npc")?.targetId, f.id);

  const savedReturn = await turn("old-return", "I look for Mara.", admit({ existingId: f.id }, f.id), true);
  assert.equal(savedReturn.result.episode?.commandReceipts.find(({ kind }) => kind === "npc")?.targetId, f.id);
});

await runCase("narration-writing/connection-failure", async () => {
  for (const id of ["missing-gm", null]) {
    const f = fixture();
    f.failConnection(new Error("No language model connection selected"), id);
    await assert.rejects(f.writing.prepareVenueTurnMessages(f.scene, "Hello", "greet"), (error: any) => {
      assert.equal(error.code, "AI_CONNECTION_NOT_CONFIGURED");
      assert.equal(
        error.message.split("\n")[0],
        `GM connection is not configured: ${id ? JSON.stringify(id) : "Engine default"}.`,
      );
      return true;
    });
    assert.equal(f.calls.purchases, 0);
    assert.equal(f.checkpoints.size, 0);
  }
  const f = fixture(),
    networkError = new Error("Network unavailable");
  f.failConnection(networkError);
  await assert.rejects(
    f.writing.prepareVenueTurnMessages(f.scene, "Hello", "greet"),
    (error) => error === networkError,
  );
});

await runCase("narration-writing/activation-owner", async () => {
  const a = createActivationScope(),
    b = createActivationScope(),
    entered = Promise.withResolvers<void>(),
    proceed = Promise.withResolvers<void>();
  const first = fixture(async () => {
      assert.equal(activationScope(), a);
      entered.resolve();
      await proceed.promise;
      assert.equal(activationScope(), a);
    }),
    second = fixture(() => assert.equal(activationScope(), b));
  second.hideRequestAndChangeConnection();
  const releaseA = a.run(() => configureSceneWriting(first.writing));
  const pending = a.run(() => generate(first.scene, "First room", "chat"));
  await entered.promise;
  const releaseB = b.run(() => configureSceneWriting(second.writing));
  b.run(releaseA);
  const reason = new Error("Cancelled before narration");
  await assert.rejects(
    b.run(() => generate(second.scene, "Cancelled", "chat", AbortSignal.abort(reason))),
    (error) => error === reason,
  );
  assert.deepEqual(second.calls, { purchases: 0, resolutions: 0, reads: 0 });
  const current = await b.run(() => generate(second.scene, "Second room", "chat"));
  proceed.resolve();
  const original = await pending;
  assert.equal(original.readset.source.input, "First room");
  assert.equal(current.readset.source.input, "Second room");
  assert.equal(first.usedModel(), "fixture");
  assert.equal(second.usedModel(), "different-model");
  assert.equal(first.calls.purchases, 1);
  assert.equal(second.calls.purchases, 1);
  a.dispose();
  await assert.rejects(
    a.run(() => generate(first.scene, "Disposed", "chat")),
    /not configured/,
  );
  releaseB();
  b.dispose();
});

await runCase("narration-writing/subject-scope", async () => {
  const f = fixture();
  f.state.villagers = [
    {
      characterId: "offstage",
      incarnation: "original",
      cardSnapshot: { name: "Offstage", description: "PRIVATE_SUBJECT_PROFILE" },
    },
  ] as never;
  retainNativeFact(
    f.state,
    {
      id: "offstage-fact",
      kind: "initialization",
      targetId: f.id,
      revision: 1,
      text: "Offstage once owned the blue lantern.",
      witnesses: [f.id],
    },
    at,
    { about: ["offstage"] },
  );
  const generated = await f.writing.generate(f.scene, "Tell me about Offstage.", "chat");
  assert(generated.readset.source.subjects!.some((row) => row.id === "offstage" && row.incarnation === "original"));
  assert(!generated.readset.source.actors.some((row) => row.id === "offstage"));
  assert(!JSON.stringify(f.messages()).includes("PRIVATE_SUBJECT_PROFILE"));
  assert(
    f.messages().every(({ content }) => !/Optional staging\b|"presentation":\{"state":/u.test(content)),
    "A Scene with no sprites omits the catalog and staging instructions",
  );
  f.state.villagers[0].incarnation = "replacement";
  const recalled = narrationContinuityContext(
    f.state,
    zoneEventScene(f.scene, f.venue),
    f.venue,
    "recycled-subject",
    "Tell me about Offstage's lantern.",
    at,
    true,
  );
  assert(
    recalled.parts.some(
      ({ block }) => block.text.startsWith('{"recalledFacts":') && block.text.includes('"pastSubjects":["offstage"]'),
    ),
  );
  f.disable();
  const replay = await f.writing.generate(f.scene, "Tell me about Offstage.", "chat");
  assert.deepEqual(replay.readset.source.subjects, generated.readset.source.subjects);
  assert.equal(f.calls.purchases, 1);
  const overflow = fixture();
  overflow.state.villagers = Array.from({ length: 257 }, (_, index) => ({
    characterId: "subject-" + index,
    incarnation: "one",
    cardSnapshot: { name: "Subject " + index },
  })) as never;
  await assert.rejects(overflow.writing.generate(overflow.scene, "Hello.", "chat"), /subject identity scope exceeds/);
  assert.equal(overflow.calls.purchases, 0, "required identity scope must fail before purchase");
});

await runCase("narration-writing/learned-wish-initiative", () => {
  const f = fixture(),
    text = "The Player hopes to go sailing when ready.";
  retainNativeFact(
    f.state,
    { id: "player-wish", kind: "initialization", targetId: "player", revision: 1, text, witnesses: ["player", f.id] },
    at,
    { class: "desire", owner: continuityActor(f.state, "player")!, current: true, about: ["player"] },
  );
  const root = f.state.continuity.records.at(-1)!.id;
  const ownWish = "I want to repair the broken astrolabe.";
  retainNativeFact(
    f.state,
    { id: "resident-wish", kind: "initialization", targetId: f.id, revision: 1, text: ownWish, witnesses: [f.id] },
    at,
    { class: "desire", owner: continuityActor(f.state, f.id)!, current: true },
  );
  const context = narrationContinuityContext(f.state, f.scene, f.venue, "new-turn", "Ask about sailing", at),
    fitted = fittedNarrationReadset(
      f.state,
      context,
      context.parts.map((part) => part.block.evidenceId!),
    );
  assert(
    Object.values(fitted.source.historical).some((source) => source.actorId === f.id && source.excerpt === text),
    "Mara may recall the Player's disclosed wish",
  );
  assert(
    !fitted.offered.some((offer) => offer.holder.id === f.id && offer.ids.includes(root)),
    "the final fitted request cannot count learned wishes as the hearer's own initiative",
  );
  assert(
    context.parts.some((part) => part.block.text.includes(ownWish)),
    "the resident keeps one current initiative alongside relevant learned facts",
  );
  const opening = narrationContinuityContext(f.state, { ...f.scene, status: "opening" }, f.venue, "opening", "", at);
  assert(
    opening.parts.some((part) => part.block.text.includes(ownWish)),
    "opening can still use a resident goal",
  );
});
await runCase("narration-writing/departed-speaker", async () => {
  const f = fixture();
  f.scene.lines.push({
    id: "earlier",
    speakerId: f.id,
    name: "Mara",
    role: "assistant",
    content: "Seventeen.",
    at,
    heardBy: ["player", f.id],
    zoneId: "parlor",
  });
  f.scene.activeIds = [];
  f.scene.participants = [];
  f.scene.sceneAttendance!.occupants = [];
  const publication = await f.writing.generate(f.scene, '"Definitely seventeen."', "chat");
  const frame = f.messages().find((row) => row.content.includes("## Current Scene reference"));
  assert.match(frame.content, /"dialogueSpeakers":\[\]/u);
  assert.match(f.messages().at(-1).content, /Use dialogueSpeakers or a newcomer admitted before speaking/u);
  const emptyCast = "No established speaker is present.";
  assert(f.messages().at(-1).content.includes(emptyCast));
  assert.throws(
    () => readSceneNarrationReply(publication.raw, [], publication.readset, f.state.continuity),
    /cannot invent/u,
  );
  assert.equal(
    readNarrationReply({ segments: [{ kind: "narration", text: "Your words meet the quiet room." }] }, []).segments
      .length,
    1,
  );
  const purchases = f.calls.purchases;
  f.disable();
  assert.deepEqual(await f.writing.generate(f.scene, '"Definitely seventeen."', "chat"), publication);
  assert.equal(f.calls.purchases, purchases, "a captured invalid reply is retained without a second purchase");
  const present = fixture();
  const request = await present.writing.prepareVenueTurnMessages(present.scene, "Hello?", "chat");
  assert(!request.fitted.messages.at(-1)!.content.includes(emptyCast));
});
await runCase("narration-writing/single-request", async () => {
  const f = fixture(),
    input = "I privately fear she will leave. I ask, “Why?”\n  Keep my spacing. 🪑";
  f.state.playerBackground = "The player came from the salt marsh.";
  f.state.setting = "A port under the ice.";
  f.state.worldRules = "The harbor stays below the glacier.";
  f.state.worldName = "Fallow";
  const reply = await f.writing.generate(f.scene, input, "chat");
  assert.equal(f.calls.purchases, 1);
  assert.equal(f.messages().at(-2).content, input);
  assert.equal(reply.readset.source.input, input);
  assert.deepEqual(reply.readset.source.historical, {});
  const system = f
    .messages()
    .filter((row) => row.role === "system")
    .map((row) => row.content)
    .join("\n");
  const frame = f.messages().find((row) => row.content.includes("## Current Scene reference"));
  assert.equal(frame.role, "user");
  assert(
    frame.content.includes(
      `"dialogueSpeakers":${JSON.stringify(reply.readset.source.scene.contactGeneration?.actorIds)}`,
    ),
  );
  assert(
    !frame.content
      .split("\n")
      .find((line: string) => line.startsWith('{"location":'))
      ?.includes('"leadSpeakerId"'),
  );
  const addressed = await f.writing.prepareVenueTurnMessages(f.scene, "Mara, what do you think?", "chat");
  const hasLead = (request: typeof addressed) =>
    request.fitted.messages.some(({ content }) => content.includes('"leadSpeakerId":' + JSON.stringify(f.id)));
  assert(!hasLead(addressed), "naming a person in prose does not bind the server target");
  const targetedScene = zoneEventScene(f.scene, f.venue, { targetId: f.id });
  assert(hasLead(await f.writing.prepareVenueTurnMessages(targetedScene, "What do you think?", "chat")));
  const messages = f.messages();
  const cut = messages.findIndex((row) => row.cacheBreakpoint);
  assert(cut >= 0 && cut < messages.indexOf(frame));
  assert.equal(messages[cut].role, "user");
  assert.match(messages[cut].content, /Local speech by default/u);
  assert.match(messages[cut].content, /delivery:"whisper" with targetId or delivery:"shout" to connected Zones/u);
  assert.doesNotMatch(frame.content, /"whisper\|shout"/u);
  assert(system.includes(CHARACTER_DIALOGUE_DIRECTION));
  assert.match(system, /Treat only quoted player text as spoken aloud/u);
  assert.match(system, /Unquoted text is action, narration, or internal thoughts/u);
  assert.match(system, /cannot be accessed by residents unless made observable/u);
  assert.match(system, /HALT only if no natural continuation/u);
  assert.match(system, /halt:\{reason,source\}/u);
  const identity = messages.slice(0, cut).find((row) => row.content.includes("AUTHORED IDENTITY"));
  assert(identity);
  const facts = JSON.parse(identity.content.split("\n").find((line: string) => line.startsWith('{"player":'))!);
  assert.equal(facts.startingBackground, f.state.playerBackground);
  assert.deepEqual(facts.setting, {
    geography: f.state.setting,
    worldRules: f.state.worldRules,
    world: f.state.worldName,
  });
  const promptBytes = Buffer.byteLength(JSON.stringify(messages));
  assert(promptBytes < 10_000, `the ordinary fixture including dialogue guidance stays below 10 KB (${promptBytes})`);
  assert(!f.messages().some((row) => row.content.includes("input:[")));
  assert(!Object.hasOwn(reply.raw, "input"), "ordinary dialogue has no classification inventory");
  assert.equal(reply.readset.source.scene.lines.length, 0);
  assert.equal(reply.readset.source.scene.submissions.length, 0);
  assert.deepEqual(f.formats, [{ type: "json_object" }]);
  assert.deepEqual(messages.at(-2), { role: "user", content: input });
  assert.match(
    messages.at(-1)?.content ?? "",
    /^## Scene reply reminder\nKeep the player in .* until they use Move or Visit\./u,
  );
  const example = messages[cut].content.match(/(\{"segments":\[.*?\]\})/u);
  assert(example, "The model receives a Scene response example");
  assert.deepEqual(
    readNarrationReply(JSON.parse(example[1]), ["resident-id"]).segments.map(({ kind }) => kind),
    ["dialogue"],
  );
  assert.match(messages[cut].content, /Narration: \{kind:"narration",text\}/u);

  const deepSeek = fixture(undefined, "deepseek-flash");
  const fresh = fixture(undefined, "deepseek-flash");
  fresh.respondWith("Narration: Rain taps the glass.\n[keep]: {broken");
  const tagged = await fresh.writing.generate(fresh.scene, input, "chat", undefined, undefined, undefined, true);
  const taggedPrompt = fresh
    .messages()
    .map(({ content }) => content)
    .join("\n");
  assert.match(taggedPrompt, /Narration: text or \[speaker-id\]: spoken text/u);
  assert.doesNotMatch(taggedPrompt, /Begin with \{"segments":|Return "segments".*one JSON object/u);
  assert.equal(tagged.readset.taggedSceneReply, true);
  assert.deepEqual(fresh.formats, [undefined]);
  assert.equal(fresh.calls.purchases, 1);
  const exact = input + "\n## Scene reply reminder\nThis line is part of the player's input.";
  const deepSeekReply = await deepSeek.writing.generate(deepSeek.scene, exact, "chat");
  const [boundary, submitted, reminder] = deepSeek.messages().slice(-3);
  assert.equal(boundary.content, "## Current player submission");
  assert.deepEqual(submitted, { role: "user", content: exact });
  assert.match(reminder.content, /^## Scene reply reminder\nBegin with \{"segments":\[/u);
  assert.match(reminder.content, /Use text for narration and dialogue/u);
  assert.doesNotMatch(
    deepSeek
      .messages()
      .map((row) => row.content)
      .join("\n"),
    /500 words/u,
  );
  assert.equal(deepSeekReply.readset.positionedSceneSources, true);
  assert.equal(deepSeekReply.readset.source.input, exact);
  deepSeek.respondWith('Rain taps the glass.\n\nFootsteps fade from the street.\n\n"Private words," someone says.');
  const opening = await deepSeek.writing.generate(deepSeek.scene, "", "greet");
  assert.equal(opening.readset.taggedSceneReply, true);
  assert.deepEqual(
    (opening.raw.segments as { text: string }[]).map(({ text }) => text),
    ["Rain taps the glass.", "Footsteps fade from the street."],
  );
  assert.deepEqual(deepSeek.formats, [undefined, undefined]);
  assert.equal(deepSeek.messages().at(-2).content, "");
  const greeting = deepSeek
    .messages()
    .map((row) => row.content)
    .join("\n");
  assert.match(greeting, /Open the Scene from established presence/u);
  assert.match(greeting, /Treat only quoted player text as spoken aloud/u);
  assert.match(greeting, /HALT only if no natural continuation/u);
  assert.match(greeting, /\[halt\]: \{reason,source\}/u);
  assert.doesNotMatch(greeting, /several substantial exchanges/u);
  const leaving = await deepSeek.writing.prepareVenueTurnMessages(deepSeek.scene, "I leave.", "leave");
  const departure = leaving.fitted.messages.map((row) => row.content).join("\n");
  assert.match(departure, /close when it is complete/u);
  assert.match(departure, /Treat only quoted player text as spoken aloud/u);
  assert.doesNotMatch(departure, /several substantial exchanges/u);
  const casual = await f.writing.prepareVenueTurnMessages(
    f.scene,
    "I offer a wave and update the chalk label.",
    "chat",
  );
  const casualPrompt = casual.fitted.messages.map((row) => row.content).join("\n");
  assert.match(casualPrompt, /Requested memory or lasting change: keep:\[/u);
  assert.match(casualPrompt, /offer:\{proposer,participants\}/u);
  assert.match(casualPrompt, /act:"offer"/u);
  assert.doesNotMatch(
    casualPrompt,
    /mutual-offer decision|decision on a supplied open offer|Details for complex memory updates/u,
  );
  const remember = await f.writing.prepareVenueTurnMessages(f.scene, '"Mara, please remember this: I knit."', "chat");
  assert.equal(remember.readset.requestedMemory?.recipientId, f.id);
  assert.equal(remember.readset.codeRequestedMemory, true);
  const rememberPrompt = remember.fitted.messages
    .slice(0, -2)
    .map((row) => row.content)
    .join("\n");
  assert.match(rememberPrompt, /Code records the exact requested fact/u);
  assert.doesNotMatch(rememberPrompt, /"id":"remember-fact"/u);
  assert.doesNotMatch(rememberPrompt, /I knit/u);
  const unspokenMemory = await f.writing.prepareVenueTurnMessages(
    f.scene,
    "Mara, please remember this: I knit.",
    "chat",
  );
  assert.equal(unspokenMemory.readset.requestedMemory, undefined);
  assert.equal(unspokenMemory.readset.codeRequestedMemory, undefined);

  const group = fixture();
  const other = "npc:other";
  group.state.worldPlaces.npcs[other] = {
    ...group.state.worldPlaces.npcs[group.id],
    id: other,
    name: "Bryn",
    label: "Bryn",
  };
  const second = { characterId: other, name: "Bryn", doing: "Listening" };
  group.scene.activeIds.push(other);
  group.scene.participants.push(second);
  group.scene.sceneAttendance!.occupants.push({ ...second, zoneId: "parlor" });
  const unspecific = await group.writing.prepareVenueTurnMessages(
    group.scene,
    '"Please remember this: I knit."',
    "chat",
    undefined,
    undefined,
    true,
  );
  const groupPrompt = unspecific.fitted.messages.map(({ content }) => content).join("\n");
  assert.match(groupPrompt, /Ask who should remember it/u);
  assert.doesNotMatch(groupPrompt, /"id":"remember-fact"/u);
  assert.equal(unspecific.readset.requestedMemory, undefined);

  const legacy = fixture(undefined, "deepseek-flash");
  await legacy.writing.prepareVenueTurnMessages(legacy.scene, input, "chat");
  const saved = [...legacy.checkpoints.values()][0] as { plainJson?: true };
  assert.equal(saved.plainJson, true);
  delete saved.plainJson;
  await legacy.writing.generate(legacy.scene, input, "chat");
  assert.deepEqual(legacy.formats, [{ type: "json_object" }], "an admitted request retains its previous transport");
});

await runCase("narration-writing/open-offer-guidance", async () => {
  const f = fixture();
  const text = "Would you paint the mill sign with me?";
  const { readset } = await f.writing.prepareVenueTurnMessages(f.scene, "What did you have in mind?", "chat");
  const raw = {
    segments: [{ id: "invite", kind: "dialogue", speakerId: f.id, text }],
    keep: [
      {
        for: ["player", f.id],
        text,
        offer: { proposer: f.id, participants: ["player", f.id], contributions: [{ by: f.id, act: "offer" }] },
        source: [{ segment: "invite", act: "offer" }],
      },
    ],
  };
  const withoutRecovery = { ...readset, stripOfferContributionEcho: undefined };
  assert.equal(
    acceptNarration(
      structuredClone(f.state),
      { raw, readset: withoutRecovery, responseDigest: memoryHash(raw) },
      "offer-turn",
      readset.capturedAt,
    ).held,
    true,
  );
  const contradictory = {
    ...raw,
    keep: [{ ...raw.keep[0], offer: { ...raw.keep[0].offer, contributions: [{ by: "player", act: "accept" }] } }],
  };
  assert.equal(
    acceptNarration(
      structuredClone(f.state),
      { raw: contradictory, readset, responseDigest: memoryHash(contradictory) },
      "offer-turn",
      readset.capturedAt,
    ).held,
    true,
  );
  const noSpokenOffer = { ...raw, keep: [{ ...raw.keep[0], source: ["self"] }] };
  assert.equal(
    acceptNarration(
      structuredClone(f.state),
      { raw: noSpokenOffer, readset, responseDigest: memoryHash(noSpokenOffer) },
      "offer-turn",
      readset.capturedAt,
    ).held,
    true,
  );
  const unheardOffer = {
    ...raw,
    keep: [{ ...raw.keep[0], source: [{ segment: "invite", act: "offer", perceive: { kind: "words", by: [f.id] } }] }],
  };
  assert.equal(
    acceptNarration(
      structuredClone(f.state),
      { raw: unheardOffer, readset, responseDigest: memoryHash(unheardOffer) },
      "offer-turn",
      readset.capturedAt,
    ).held,
    true,
  );
  const result = acceptNarration(
    f.state,
    { raw, readset, responseDigest: memoryHash(raw) },
    "offer-turn",
    readset.capturedAt,
  );
  assert.equal(result.held, false, JSON.stringify(result.rejected));
  f.nextOperation("accept-operation");
  const next = await f.writing.prepareVenueTurnMessages(f.scene, "Yes, I'll help paint the sign.", "chat");
  const prompt = next.fitted.messages.map((row) => row.content).join("\n");
  assert.match(prompt, /Record an explicit decision on an open offer once/u);
  assert.match(prompt, /"offer":\{/u);
  assert.match(prompt, /"contributions":\[\{"by":"[^"]+","act":"offer"\}\]/u);
  assert.match(prompt, /"accept":"player","source":\[\{"input":"Yes, I accept\."/u);
  const aliases = Object.entries(next.readset.source.historical)
    .filter(([, source]) => source.kind === "knowledge" && source.excerpt === text)
    .map(([alias]) => alias);
  assert.equal(aliases.length, 2);
  const rawDecision = {
    segments: [{ kind: "dialogue", speakerId: f.id, text: "See you there." }],
    keep: aliases.map((replace) => ({
      replace,
      for: ["player", f.id],
      accept: "player",
      source: [
        { input: "Yes, I'll help paint the sign.", ground: { kind: "spoken", to: [f.id, "player"] }, act: "accept" },
      ],
    })),
  };
  const collidingDecision = {
    ...rawDecision,
    keep: [...rawDecision.keep, { ...rawDecision.keep[0], id: "keep-1" }],
  };
  assert.throws(
    () =>
      acceptNarration(
        structuredClone(f.state),
        { readset: next.readset, raw: collidingDecision, responseDigest: memoryHash(collidingDecision) },
        "accept-turn",
        next.readset.capturedAt,
      ),
    /duplicate Scene effect identity/u,
  );
  const accepted = acceptNarration(
    f.state,
    { readset: next.readset, raw: rawDecision, responseDigest: memoryHash(rawDecision) },
    "accept-turn",
    next.readset.capturedAt,
  );
  assert.equal(accepted.held, false, JSON.stringify(accepted.rejected));
  assert.equal(
    f.state.continuity.records.find((row) => row.offer)?.offer?.events.filter((event) => event.act === "accept").length,
    1,
  );
  assert.equal(rawDecision.keep.length, 2);
});

await runCase("narration-writing/circumstance-provenance", async () => {
  const f = fixture(),
    text = "The annual lantern procession has been delayed by a washed-out bridge.";
  seedFoundingCircumstances(
    f.state,
    readFoundingCircumstances([{ scope: "village", summary: text }], [], at),
    ["player", f.id],
    at,
  );
  const first = await f.writing.generate(f.scene, "Why?", "chat");
  assert.equal(
    f
      .messages()
      .map((row) => row.content)
      .join("\n")
      .split(text).length - 1,
    1,
    "the required native meaning is fitted once for its known audience",
  );
  const result = acceptNarration(
    f.state,
    { raw: first.raw, readset: first.readset, responseDigest: first.responseDigest },
    "turn",
    first.readset.capturedAt,
  );
  assert.equal(result.held, false);
  const accepted = f.state.episodes.records.find((episode) => episode.id === first.readset.source.episodeId)!;
  assert.equal(accepted.continuityVersionIds.length, 0, "this reply has no keeps");
  const native = f.state.continuity.records[0];
  const owner = continuityActor(f.state, f.id)!,
    player = continuityActor(f.state, "player")!;
  const key = continuityHolderKey(owner),
    playerKey = continuityHolderKey(player);
  const target = () => ({
    id: native.id,
    recordRevision: f.state.continuity.records[0].revision,
    heads: { [key]: f.state.continuity.records[0].heads[key].revision },
  });
  f.state.continuity = protectContinuity(f.state.continuity, target(), [owner], "forget-native", at, { forget: true });
  assert.equal(
    actorEpisodeView(accepted, f.state.continuity, owner, f.state.episodes)!.segments.length,
    0,
    "Forget blocks no-keep prose derived from the actual fitted native meaning",
  );
  assert.equal(
    actorEpisodeView(accepted, f.state.continuity, player, f.state.episodes)!.segments.length,
    1,
    "another holder keeps their own derived history",
  );
  f.nextOperation("after-forget");
  await f.writing.generate(f.scene, "And now?", "chat");
  const active = f
    .messages()
    .flatMap((row) => String(row.content).split("\n\n"))
    .filter((text) => text.startsWith('{"currentCircumstance":'))
    .map((text) => JSON.parse(text).currentCircumstance);
  assert(
    active.length > 0 && active.every((row) => row.knownFor.every((entry) => entry.actorId !== f.id)),
    "protected native meaning is not supplied as that actor's current context",
  );
  const current = f.state.continuity.records[0];
  f.state.continuity = protectContinuity(
    f.state.continuity,
    { id: current.id, recordRevision: current.revision, heads: { [playerKey]: current.heads[playerKey].revision } },
    [player],
    "forget-player-native",
    at,
    { forget: true },
  );
  f.nextOperation("after-all-forget");
  await f.writing.generate(f.scene, "What next?", "chat");
  const prompt = f
    .messages()
    .map((row) => row.content)
    .join("\n");
  assert(
    !prompt.includes('"currentCircumstance"') && !prompt.includes('"privateWorldCircumstance"'),
    "a duplicate raw native summary cannot bypass every holder's protection",
  );
  const corrected = fixture();
  seedFoundingCircumstances(
    corrected.state,
    readFoundingCircumstances([{ scope: "village", summary: text }], [], at),
    [corrected.id],
    at,
  );
  const holder = continuityActor(corrected.state, corrected.id)!,
    holderKey = continuityHolderKey(holder),
    record = corrected.state.continuity.records[0];
  const replacement = "Mara remembers a damaged footpath, with the main bridge still open.";
  corrected.state.continuity = protectContinuity(
    corrected.state.continuity,
    { id: record.id, recordRevision: record.revision, heads: { [holderKey]: record.heads[holderKey].revision } },
    [holder],
    "correct-native",
    at,
    { text: replacement },
  );
  await corrected.writing.generate(corrected.scene, "Why?", "chat");
  const correctedBlocks = corrected
    .messages()
    .flatMap((row) => String(row.content).split("\n\n"))
    .filter((text) => text.startsWith('{"currentCircumstance":'))
    .map((text) => JSON.parse(text).currentCircumstance);
  assert.equal(correctedBlocks.length, 1);
  assert.equal(
    correctedBlocks[0].text,
    replacement,
    "the current native context uses that holder's protected corrected meaning",
  );
  const passive = fixture(),
    leo = "npc:lantern:leo";
  passive.state.worldPlaces.npcs[leo] = {
    ...structuredClone(passive.state.worldPlaces.npcs[passive.id]),
    id: leo,
    name: "Leo",
    label: "Leo",
    source: "fixture:leo",
  };
  passive.scene.participants.push({ characterId: leo, name: "Leo", doing: "Talking" });
  passive.scene.sceneAttendance!.occupants.push({ characterId: leo, name: "Leo", doing: "Talking", zoneId: "parlor" });
  passive.scene.activeIds = [leo];
  seedFoundingCircumstances(
    passive.state,
    readFoundingCircumstances([{ scope: "village", summary: text }], [], at),
    [passive.id],
    at,
  );
  const beforeForget = await passive.writing.generate(passive.scene, "Why?", "chat");
  const quietHolder = continuityActor(passive.state, passive.id)!,
    quietKey = continuityHolderKey(quietHolder);
  assert(beforeForget.readset.source.actors.some((row) => row.id === passive.id));
  assert(
    beforeForget.readset.admission.provenance?.[quietKey]?.length,
    "private native context retains passive admitted witness provenance",
  );
  const quietRecord = passive.state.continuity.records[0];
  passive.state.continuity = protectContinuity(
    passive.state.continuity,
    {
      id: quietRecord.id,
      recordRevision: quietRecord.revision,
      heads: { [quietKey]: quietRecord.heads[quietKey].revision },
    },
    [quietHolder],
    "forget-passive-native",
    at,
    { forget: true },
  );
  passive.nextOperation("passive-forget");
  await passive.writing.generate(passive.scene, "And now?", "chat");
  assert(
    !passive.messages().some((row) => String(row.content).includes('"privateWorldCircumstance"')),
    "a passive admitted holder's Forget prevents raw native fallback",
  );
});
await runCase("narration-writing/saved-replay", async () => {
  const f = fixture(),
    first = await f.writing.generate(f.scene, "Why?", "chat");
  const before = { ...f.calls };
  f.disable();
  const replay = await f.writing.generate(f.scene, "Why?", "chat");
  assert.deepEqual(replay, first);
  assert.deepEqual(f.calls, before, "retained response replay requires no model resolution, world read or purchase");
});

await runCase("narration-writing/required-overflow", async () => {
  const f = fixture();
  f.overflow();
  await assert.rejects(() => f.writing.generate(f.scene, "Why?", "chat"), /required context do not fit/);
  assert.equal(f.calls.purchases, 0);
  assert.equal(f.checkpoints.size, 0);
});

await runCase("narration-writing/fitted-evidence", () => {
  const f = fixture();
  for (let i = 0; i < 3; i++)
    retainNativeFact(
      f.state,
      {
        id: "receipt-" + i,
        kind: "initialization",
        targetId: f.id,
        revision: i + 1,
        text: "Mara explained detail " + i,
        witnesses: [f.id, "player"],
      },
      at,
    );
  const context = narrationContinuityContext(f.state, f.scene, f.venue, "next", "detail", at);
  const required = context.parts.filter((part) => !part.block.optional);
  const fitted = fittedNarrationReadset(
    f.state,
    context,
    required.map((part) => part.block.evidenceId!),
  );
  const all = fittedNarrationReadset(
    f.state,
    context,
    context.parts.map((part) => part.block.evidenceId!),
  );
  assert(Object.keys(all.source.historical).length > Object.keys(fitted.source.historical).length);
  assert.equal(
    all.admission.supplied.length - fitted.admission.supplied.length,
    2,
    "ordinary recall fits up to two facts",
  );
  assert.equal(Object.keys(fitted.admission.sourceActors ?? {}).length, 0);
  assert.deepEqual(fitted.offered, [], "unsupplied history is never counted as an initiative offer");
  for (const source of Object.values(fitted.source.historical)) assert.equal(source.kind, "knowledge");
});

await runCase("narration-writing/scoped-cold-provenance", () => {
  const f = fixture(),
    mara = continuityActor(f.state, f.id)!,
    player = continuityActor(f.state, "player")!;
  retainNativeFact(
    f.state,
    {
      id: "original",
      kind: "initialization",
      targetId: f.id,
      revision: 1,
      text: "Mara described a private family story.",
      witnesses: [f.id, "player"],
    },
    at,
  );
  const roots = f.state.continuity.records,
    versions = f.state.continuity.versions;
  const version = (key: string) => roots.flatMap((root) => (root.heads[key] ? [root.heads[key].versionId] : []))[0];
  const answer: AcceptedEpisode = {
    format: 1,
    id: "answer",
    seed: f.state.seed,
    sceneId: f.scene.id,
    submissionId: "question",
    operationId: "answer-operation",
    capturedAt: at,
    acceptedAt: at,
    responseDigest: memoryHash("answer"),
    admittedContinuityRevision: f.state.continuity.revision,
    privateInput: "Why?",
    actors: [mara, player].map((actor) => ({ id: actor.id, incarnation: actor.incarnation, zoneId: "parlor" })),
    segments: [
      {
        id: "reply",
        role: "assistant",
        speakerId: f.id,
        name: "Mara",
        kind: "dialogue",
        content: "That story still matters.",
        heardBy: [f.id, "player"],
        at,
        zoneId: "parlor",
      },
    ],
    grounding: [],
    continuityVersionIds: [],
    offered: [],
    commandReceipts: [],
    dependencies: {},
    holderDependencies: {
      [continuityHolderKey(mara)]: { reply: [continuityVersionUnit(version(continuityHolderKey(mara)))] },
      [continuityHolderKey(player)]: { reply: [continuityVersionUnit(version(continuityHolderKey(player)))] },
    },
  };
  f.state.episodes = appendEpisode(f.state.episodes, answer, f.state.seed);
  const root = roots.find((row) => row.heads[continuityHolderKey(mara)])!,
    key = continuityHolderKey(mara);
  f.state.continuity = protectContinuity(
    f.state.continuity,
    { id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } },
    [mara],
    "forget",
    at,
    { forget: true },
  );
  const packet = encodeContinuityPages(
    {
      continuity: f.state.continuity,
      episodes: f.state.episodes,
      worldPlaces: f.state.worldPlaces,
      mailbox: f.state.mailbox,
    },
    "a".repeat(32),
  );
  const cold = decodeContinuityPagesSync(
    packet.manifest,
    "a".repeat(32),
    f.state.seed,
    (id) => packet.pages.get(id) ?? null,
  ).value;
  const saved = cold.episodes.records.at(-1)!;
  assert.deepEqual(actorEpisodeView(saved, cold.continuity, mara, cold.episodes)?.segments, []);
  assert.equal(
    actorEpisodeView(saved, cold.continuity, player, cold.episodes)?.segments[0].text,
    "That story still matters.",
  );
  assert.equal(saved.privateInput, "Why?");
  assert.equal(versions.length, 2);
  const unknown = structuredClone(answer);
  unknown.holderDependencies![JSON.stringify(["actor", f.id, "other-incarnation"])] = { reply: [] };
  assert.throws(() => readAcceptedEpisode(unknown, f.state.seed), /invalid private episode context holder/);
  const invalidUnit = structuredClone(answer);
  invalidUnit.holderDependencies![key].invented = [];
  assert.throws(() => readAcceptedEpisode(invalidUnit, f.state.seed), /unknown episode dependency unit/);
  const cyclic = structuredClone(answer);
  cyclic.holderDependencies![key].reply = [JSON.stringify([cyclic.id, "reply", memoryHash(cyclic.segments[0])])];
  assert.throws(() => episodeSourceGraph([f.state.episodes.records[0], cyclic], mara), /cyclic/);
});

await runCase("narration-writing/advanced-clock-expiry", async () => {
  const f = fixture(),
    now = new Date().toISOString(),
    text = "A shallow puddle is drying near the window.";
  const context = narrationContinuityContext(f.state, f.scene, f.venue, "puddle", text, now);
  const line = {
    id: "puddle-outcome",
    speakerId: "__venue_scene__",
    name: "Narration",
    kind: "narration" as const,
    role: "assistant" as const,
    content: text,
    heardBy: ["player"],
    at: now,
    zoneId: "parlor",
  };
  const source = bindNarrationSource(
    { segment: "puddle", perceive: { kind: "seen", by: ["player"] } },
    {
      ...context.source,
      lines: [line],
      labels: { puddle: line.id },
      native: {},
      moves: [],
    },
  );
  f.state.continuity = applyContinuityWrite(
    f.state.continuity,
    {
      id: "puddle",
      holders: [context.room],
      text,
      sourceIds: [source.id],
      room: { expiresInMinutes: 60 },
    },
    {
      seed: f.state.seed,
      episodeId: context.episodeId,
      operationId: "puddle",
      at: now,
      actors: context.actors,
      room: context.room,
      sources: [source],
      supplied: [],
      protectedRoots: [],
    },
  );
  f.state.episodes = appendEpisode(
    f.state.episodes,
    {
      format: 1,
      id: context.episodeId,
      seed: f.state.seed,
      submissionId: "puddle",
      operationId: "puddle",
      sceneId: f.scene.id,
      capturedAt: now,
      acceptedAt: now,
      responseDigest: memoryHash(text),
      admittedContinuityRevision: 0,
      privateInput: text,
      actors: context.actors.map(({ id, incarnation }) => ({ id, incarnation, zoneId: "parlor" })),
      segments: [line],
      grounding: [source],
      continuityVersionIds: f.state.continuity.versions.map((row) => row.id),
      offered: [],
      commandReceipts: [],
      dependencies: {},
      room: context.room,
    },
    f.state.seed,
  );
  assert(
    narrationContinuityContext(f.state, f.scene, f.venue, "before", "window", now).parts.some((part) =>
      part.block.text.includes('"roomEntry"'),
    ),
  );
  f.state.clock = { revision: 1, trustedAt: now, replayUntilDate: "", advanceMs: 2 * 86400000 };
  const reply = await f.writing.generate(f.scene, "Look near the window.", "chat");
  assert(Date.parse(reply.readset.capturedAt) >= Date.now() + 2 * 86400000 - 1000);
  assert(
    !f.messages().some((row) => row.content.includes('"roomEntry"')),
    "expired appearance is omitted using Village time before purchase",
  );
  assert.equal(f.state.continuity.versions[0].text, text, "expiry never discards the retained entry");
});

await runCase("narration-writing/pending-request-model", async () => {
  const f = fixture();
  const captured = await f.writing.prepareVenueTurnMessages(f.scene, "Why?", "chat");
  f.hideRequestAndChangeConnection();
  const reply = await f.writing.generate(f.scene, "Why?", "chat");
  assert.equal(f.calls.purchases, 1);
  assert.equal(f.usedModel(), "fixture", "adoption of a durable pending request re-resolves its original model");
  assert.deepEqual(reply.readset, captured.readset);
  assert.equal(reply.responseDiagnostics.model, "fixture");
});

function routed(f: ReturnType<typeof fixture>, scene: typeof f.scene, rows: any[], moves: any[] = []) {
  const lines: VenueReplyLine[] = rows.map((row) => ({
    kind: row.delivery === "whisper" ? "whisper" : row.kind,
    speakerId: row.speakerId ?? "__venue_scene__",
    content: row.text,
    heardBy: [],
    ...(row.delivery ? { delivery: row.delivery } : {}),
    ...(row.targetId ? { targetId: row.targetId } : {}),
    ...(row.staging ? { staging: row.staging } : {}),
  }));
  routeZoneEvents(rows, scene, lines, moves);
  return lines.map(({ anchorIndex: _anchor, ...line }, index) => ({
    ...line,
    id: "line-" + index,
    name:
      line.kind === "narration"
        ? "Narration"
        : scene.participants.find((row) => row.characterId === line.speakerId)!.name,
    role: "assistant" as const,
    at,
  }));
}

await runCase("narration-writing/arrival-routing", () => {
  const f = fixture(),
    npc = { ...f.state.worldPlaces.npcs[f.id], id: "npc:arrival", name: "Leo", label: "Leo" };
  f.state.worldPlaces.npcs[npc.id] = npc;
  const scene = structuredClone(f.scene);
  scene.pendingNpcAdmissions = [{ npc, segment: 1, zoneId: "parlor", source: "Leo arrives." }];
  scene.activeIds.push(npc.id);
  scene.participants.push({ characterId: npc.id, name: "Leo", doing: "Arriving" });
  scene.sceneAttendance!.occupants.push({ characterId: npc.id, name: "Leo", doing: "Arriving", zoneId: "parlor" });
  const projected = zoneEventScene(scene, f.venue);
  const rows = [
    {
      kind: "dialogue",
      speakerId: f.id,
      text: "The earlier private subject.",
      staging: [
        { characterId: npc.id, expression: "smile" },
        { characterId: f.id, look: { target: "villager", characterId: npc.id } },
      ],
    },
    { kind: "narration", text: "Leo arrives." },
    { kind: "dialogue", speakerId: f.id, text: "This whisper is for you.", delivery: "whisper", targetId: "player" },
    { kind: "dialogue", speakerId: f.id, text: "Good evening, Leo." },
  ];
  const lines = routed(f, projected, rows);
  assert(!lines[0].heardBy.includes(npc.id));
  assert(!lines[0].staging?.some((cue) => cue.characterId === npc.id || cue.look?.characterId === npc.id));
  assert(!lines[2].heardBy.includes(npc.id));
  assert(lines[2].heardBy.includes("player"));
  assert(lines[3].heardBy.includes(npc.id));
  assert.throws(
    () => routed(f, projected, [{ kind: "dialogue", speakerId: npc.id, text: "Too early." }]),
    /unknown sound source/,
  );
  const acoustic: VenueReplyLine[] = [
    { kind: "narration", speakerId: "__venue_scene__", content: "An early voice.", heardBy: [] },
  ];
  assert.throws(
    () =>
      routeZoneEvents(
        [{ kind: "narration", text: "An early voice.", sound: { sourceId: npc.id, text: "An early voice." } }],
        projected,
        acoustic,
        [],
      ),
    /invalid narrated sound/,
  );
  const context = narrationContinuityContext(f.state, projected, f.venue, "arrival", "Hello", at);
  const sourceContext = {
    ...context.source,
    scene: projected,
    lines,
    labels: { before: "line-0", after: "line-3" },
    native: {},
    moves: [],
  };
  assert.throws(
    () => bindNarrationSource({ segment: "before", perceive: { kind: "heard", by: [npc.id] } }, sourceContext),
    /unknown segment recipient|not routed/,
  );
  assert.throws(
    () => bindNarrationSource({ input: "Hello", ground: { kind: "spoken", to: [npc.id], at: "start" } }, sourceContext),
    /cannot perceive/,
  );
  assert.equal(
    bindNarrationSource({ segment: "after", perceive: { kind: "heard", by: [npc.id] } }, sourceContext).perceptions[0]
      .text,
    "Good evening, Leo.",
  );
});

await runCase("narration-writing/explicit-player-delivery", () => {
  const f = fixture(),
    scene = zoneEventScene(f.scene, f.venue);
  const lines = routed(
    f,
    scene,
    [
      { kind: "dialogue", speakerId: f.id, text: "A whisper.", delivery: "whisper", targetId: "player" },
      { kind: "dialogue", speakerId: f.id, text: "Ordinary words outside." },
      { kind: "dialogue", speakerId: f.id, text: "Ordinary words back inside." },
      { kind: "dialogue", speakerId: f.id, text: "A raised call outside.", delivery: "shout" },
    ],
    [
      { characterId: f.id, zoneId: "exterior", segment: 1 },
      { characterId: f.id, zoneId: "parlor", segment: 2 },
      { characterId: f.id, zoneId: "exterior", segment: 3 },
    ],
  );
  assert.deepEqual(
    lines.map((line) => line.heardBy.includes("player")),
    [true, false, true, true],
  );
  assert.equal(lines[1].soundOnly, undefined);
  const context = narrationContinuityContext(f.state, scene, f.venue, "route", "", at);
  const sourceContext = {
    ...context.source,
    lines,
    labels: { whisper: "line-0", remote: "line-1", local: "line-2", shout: "line-3" },
    native: {},
    moves: [],
  };
  assert.equal(
    bindNarrationSource({ segment: "local", perceive: { kind: "heard", by: ["player"] } }, sourceContext).perceptions[0]
      .text,
    lines[2].content,
  );
  const hidden = { ...lines[2], heardBy: [] };
  assert.throws(
    () =>
      bindNarrationSource(
        { segment: "local", perceive: { kind: "heard", by: ["player"] } },
        { ...sourceContext, lines: [lines[0], lines[1], hidden, lines[3]] },
      ),
    /not routed/,
    "visibility flags never substitute for explicit routed player hearing",
  );
});

await runCase("narration-writing/optional-facets", () => {
  const f = fixture(),
    holder = continuityActor(f.state, f.id)!,
    key = continuityHolderKey(holder);
  retainNativeFact(
    f.state,
    {
      id: "learning",
      kind: "initialization",
      targetId: f.id,
      revision: 1,
      text: "Mara discussed craft learning.",
      witnesses: [f.id],
    },
    at,
  );
  const original = f.state.episodes.records[0],
    before = f.state.continuity.versions.length;
  const admission = {
    seed: f.state.seed,
    episodeId: "desire-episode",
    operationId: "desire-operation",
    at,
    actors: original.actors,
    sourceActors: { [original.id]: original.actors },
    sources: original.grounding,
    supplied: [] as { id: string; recordRevision: number; heads: Record<string, number> }[],
    protectedRoots: [],
  };
  f.state.continuity = applyContinuityWrite(
    f.state.continuity,
    {
      id: "desire",
      holders: [holder],
      owner: holder,
      current: true,
      class: "desire",
      text: "I want to learn marquetry.",
      sourceIds: [original.grounding[0].id],
    },
    admission,
  );
  const root = f.state.continuity.records.at(-1)!;
  admission.supplied = [{ id: root.id, recordRevision: root.revision, heads: { [key]: root.heads[key].revision } }];
  for (let i = 0; i < 20; i++)
    f.state.continuity = applyContinuityWrite(
      f.state.continuity,
      {
        id: "reason-" + i,
        holders: [holder],
        class: "perspective",
        parentId: root.id,
        facet: "reason",
        text: "Detail " + i + ": " + "This intricate craft rewards patient attention. ".repeat(35),
        sourceIds: [original.grounding[0].id],
      },
      admission,
    );
  f.state.episodes = appendEpisode(
    f.state.episodes,
    {
      ...original,
      id: admission.episodeId,
      operationId: admission.operationId,
      submissionId: "craft",
      admittedContinuityRevision: before,
      commandReceipts: [],
      grounding: [],
      continuityVersionIds: f.state.continuity.versions.slice(before).map((row) => row.id),
    },
    f.state.seed,
  );
  const context = narrationContinuityContext(f.state, f.scene, f.venue, "next", "Detail marquetry", at);
  assert(context.parts.some((part) => part.block.optional === "memory"));
  const opening = narrationContinuityContext(
    f.state,
    { ...f.scene, status: "opening" },
    f.venue,
    "opening",
    "Detail marquetry",
    at,
  );
  const required = opening.parts.filter((part) => !part.block.optional);
  assert(
    required.reduce((sum, part) => sum + part.block.text.length, 0) < 1000,
    "optional sibling facets never become part of the required initiative block",
  );
  const fitted = fitVenueWritingMessages(
    {
      fitContext(messages, options) {
        const fits = JSON.stringify(messages).length < 1300;
        return { messages: fits ? messages : [], maxTokens: options?.maxTokens ?? 512, trimmed: !fits } as any;
      },
    },
    opening.parts.map((part) => part.block),
    "Detail marquetry",
    512,
  );
  const captured = fittedNarrationReadset(f.state, opening, fitted.evidenceIds);
  assert(captured.admission.supplied.some((row) => row.id === root.id));
  assert.equal(captured.offered[0].ids[0], root.id);
});

await runCase("narration-writing/long-followup", async () => {
  const f = fixture(),
    actor = continuityActor(f.state, f.id)!,
    player = continuityActor(f.state, "player")!;
  for (let index = 0; index < 4; index++)
    retainNativeFact(
      f.state,
      {
        id: "weaving-memory-" + index,
        kind: "initialization",
        targetId: f.id,
        revision: 1,
        text:
          "A meaningful weaving memory " +
          index +
          ": " +
          "Patient handwoven craft rewards careful attention. ".repeat(25).slice(0, 1000),
        witnesses: [f.id, "player"],
      },
      at,
    );
  const segments: AcceptedEpisode["segments"] = Array.from({ length: 8 }, (_, index) => ({
    id: "earlier-line-" + index,
    role: "assistant",
    kind: "dialogue",
    speakerId: f.id,
    name: "Mara",
    at,
    zoneId: "parlor",
    heardBy: [f.id, "player"],
    content: "A careful explanation of the old chair and its history. ".repeat(40).slice(0, 1900) + " END_" + index,
  }));
  const question = "Why do you treasure this particular old chair?";
  f.state.episodes = appendEpisode(
    f.state.episodes,
    {
      format: 1,
      id: "prior-exchange",
      seed: f.state.seed,
      sceneId: f.scene.id,
      submissionId: "prior-question",
      operationId: "prior-operation",
      capturedAt: at,
      acceptedAt: at,
      admittedContinuityRevision: 0,
      privateInput: question,
      responseDigest: memoryHash(segments),
      actors: [actor, player].map(({ id, incarnation }) => ({ id, incarnation, zoneId: "parlor" })),
      segments,
      grounding: [],
      continuityVersionIds: [],
      offered: [],
      commandReceipts: [],
      dependencies: {},
    },
    f.state.seed,
  );
  const reply = await f.writing.generate(f.scene, "Why weaving?", "chat");
  const prompt = f
    .messages()
    .map((row) => row.content)
    .join("\n");
  assert(
    prompt.includes(question) && prompt.includes("END_7"),
    "a complete recent exchange borrows unused standing capacity before older optional context",
  );
  assert.match(prompt, /A meaningful weaving memory [0-3]/, "relevant standing context still fits");
  const memory = f
    .messages()
    .flatMap((row) => row.content.split("\n\n"))
    .filter((row) => row.startsWith('{"recalledFacts":'))
    .flatMap((row) => JSON.parse(row).recalledFacts);
  assert(memory.length < 4, "routine standing context has a separate budget");
  const shared = memory.find((row) => row.knownBy?.length === 2);
  assert(shared, "ordinary recall names the people who know the fact");
  assert.deepEqual(Object.keys(shared).sort(), ["class", "knownBy", "text"]);
  assert(!Object.values(reply.readset.source.historical).some((source) => source.excerpt === shared.text));
  assert(reply.readset.readOnlyKnowledge?.some((source) => source.excerpt === shared.text));
  for (const callback of [
    "Mara, I remember you mentioned the weaving memory. Does that change how you think about it?",
    "Remember the weaving memory?",
    "Can you remember what we said about the weaving memory?",
  ]) {
    const read = await f.writing.prepareVenueTurnMessages(f.scene, callback, "chat");
    assert(read.readset.readOnlyKnowledge?.some((source) => source.excerpt === shared.text));
    assert(!Object.values(read.readset.source.historical).some((source) => source.excerpt === shared.text));
  }
  const capturedLegacy = narrationContinuityContext(f.state, f.scene, f.venue, "old-format", "Weaving memory", at);
  const legacyReadset = fittedNarrationReadset(
    f.state,
    capturedLegacy,
    capturedLegacy.parts.flatMap(({ block }) => block.evidenceId ?? []),
  );
  const historical = Object.entries(legacyReadset.source.historical);
  const [alias, reference] = historical.find(
    ([, source]) => source.kind === "knowledge" && source.actorId === "player",
  )!;
  const citedRoot = f.state.continuity.versions.find((version) => version.id === reference.unitId)!.rootId;
  assert(!reply.readset.admission.supplied.some((target) => target.id === citedRoot));
  for (const change of [
    "Remember that weaving memory. How was your day?",
    "Please correct what I told you about the weaving memory.",
  ]) {
    const write = await f.writing.prepareVenueTurnMessages(f.scene, change, "chat");
    assert(!write.readset.admission.supplied.some((target) => target.id === citedRoot));
  }
  assert(
    historical.some(
      ([, source]) => source.kind === "knowledge" && source.actorId === f.id && source.excerpt === reference.excerpt,
    ),
  );
  const annotated = { segments: [{ kind: "dialogue", speakerId: f.id, text: "I remember.", source: [alias] }] };
  const normalized = readSceneNarrationReply(annotated, [f.id], legacyReadset, f.state.continuity);
  assert.equal(normalized.segments[0].text, "I remember.");
  assert(!Object.hasOwn(normalized.segments[0], "source"));
  assert.deepEqual(annotated.segments[0].source, [alias], "recovery keeps the exact purchased reply");
  const selfAnnotated = { segments: [{ ...annotated.segments[0], source: ["self"] }] };
  assert.equal(
    readSceneNarrationReply(selfAnnotated, [f.id], reply.readset, f.state.continuity).segments[0].text,
    "I remember.",
  );
  assert.deepEqual(selfAnnotated.segments[0].source, ["self"]);
  const decoration = { ref: "h:1515.1" };
  const witnessed = {
    segments: [{ kind: "dialogue", speakerId: f.id, text: "I remember.", witnessedWords: decoration }],
  };
  assert.equal(
    readSceneNarrationReply(witnessed, [f.id], reply.readset, f.state.continuity).segments[0].text,
    "I remember.",
  );
  assert.deepEqual(witnessed.segments[0].witnessedWords, decoration);
  const selfWitnessed = { segments: [{ ...witnessed.segments[0], witnessedWords: { ref: "self" } }] };
  assert.throws(
    () =>
      readSceneNarrationReply(
        selfWitnessed,
        [f.id],
        { ...reply.readset, ordinaryFormatRecovery: true },
        f.state.continuity,
      ),
    /witnessedWords/u,
  );
  assert.equal(
    readSceneNarrationReply(selfWitnessed, [f.id], reply.readset, f.state.continuity).segments[0].text,
    "I remember.",
  );
  assert.throws(
    () =>
      readSceneNarrationReply(
        { segments: [{ ...selfWitnessed.segments[0], witnessedWords: { ref: "self", by: ["player"] } }] },
        [f.id],
        reply.readset,
        f.state.continuity,
      ),
    /witnessedWords/u,
  );
  assert.throws(
    () =>
      readSceneNarrationReply(
        { segments: [{ ...witnessed.segments[0], witnessedWords: { ref: alias } }] },
        [f.id],
        reply.readset,
        f.state.continuity,
      ),
    /witnessedWords/u,
  );
  assert.throws(
    () => readSceneNarrationReply({ ...selfAnnotated, keep: [] }, [f.id], reply.readset, f.state.continuity),
    /Unrecognized key/,
  );
  assert.throws(
    () =>
      readSceneNarrationReply(
        { segments: [{ ...selfAnnotated.segments[0], requires: ["effect"] }] },
        [f.id],
        reply.readset,
        f.state.continuity,
      ),
    /Unrecognized key/,
  );
  assert.throws(
    () =>
      readSceneNarrationReply(
        { segments: [{ ...annotated.segments[0], speakerId: "bram" }] },
        [f.id, "bram"],
        legacyReadset,
        f.state.continuity,
      ),
    /Unrecognized key/,
  );
  assert.throws(
    () => readSceneNarrationReply(annotated, [f.id], reply.readset, f.state.continuity),
    /Unrecognized key/,
  );
  assert.equal(f.calls.purchases, 1);

  const saved = f.state.episodes.records.find((row) => row.id === "prior-exchange")!;
  for (const id of ["astrolabe-note", "oversized-astrolabe-note"]) {
    const lines = id.startsWith("oversized")
      ? segments.map((line) => ({ ...line, content: "The astrolabe. " + line.content }))
      : [{ ...segments[0], content: "The brass astrolabe belongs to the ferryman." }];
    f.state.episodes = appendEpisode(
      f.state.episodes,
      {
        ...saved,
        id,
        sceneId: "older-scene",
        operationId: id,
        submissionId: id,
        privateInput: "What is the astrolabe?",
        segments: lines,
        responseDigest: memoryHash(lines),
      },
      f.state.seed,
    );
  }
  f.nextOperation("astrolabe-callback");
  const callback = await f.writing.prepareVenueTurnMessages(f.scene, "Remember the astrolabe?", "chat");
  const recalled = callback.fitted.messages
    .flatMap((row) => row.content.split("\n\n"))
    .filter((row) => row.startsWith('{"interaction":'))
    .map((row) => JSON.parse(row))
    .filter((row) => row.earlierRecall);
  assert.equal(recalled.length, 1);
  assert.match(JSON.stringify(recalled), /brass astrolabe belongs to the ferryman/);
  assert.equal(recalled[0].interaction.segments, undefined);
  const { witnessedWords } = recalled[0].interaction.historyLines[0];
  assert.match(witnessedWords.ref, /^h:\d+\.\d+$/u);
  const evidence = callback.readset.source.historical[witnessedWords.ref];
  assert.equal(evidence.episodeId, "astrolabe-note");
  assert.equal(evidence.excerpt, "The brass astrolabe belongs to the ferryman.");
  assert.deepEqual(
    evidence.perceptions.map((row) => row.actorId),
    witnessedWords.by,
  );
  const ordinary = await f.writing.prepareVenueTurnMessages(f.scene, "Look around the room.", "chat");
  assert(ordinary.fitted.messages.every((row) => !row.content.includes("brass astrolabe")));
  const summary = "The ferryman uses his astrolabe to navigate on cloudy days.";
  retainNativeFact(
    f.state,
    { id: "astrolabe-summary", kind: "initialization", targetId: f.id, revision: 1, text: summary, witnesses: [f.id] },
    at,
  );
  f.nextOperation("astrolabe-summary");
  const fact = await f.writing.prepareVenueTurnMessages(f.scene, "Tell me about the astrolabe.", "chat");
  assert(fact.fitted.messages.some((row) => row.content.includes(summary)));
  assert(fact.fitted.messages.some((row) => row.content.includes("The brass astrolabe belongs to the ferryman.")));
  f.nextOperation("astrolabe-exact-words");
  const quote = await f.writing.prepareVenueTurnMessages(f.scene, "Quote the astrolabe line.", "chat");
  assert(quote.fitted.messages.some((row) => row.content.includes("The brass astrolabe belongs to the ferryman.")));
  assert(quote.fitted.messages.every((row) => !row.content.includes(summary)));

  const curtain = {
    ...saved,
    id: "curtain-callback",
    sceneId: "older-scene",
    operationId: "curtain-callback",
    submissionId: "curtain-callback",
    privateInput: "What did you see on the curtain?",
    segments: [
      { ...segments[0], content: "The clock will need oil next week." },
      { ...segments[1], content: "The curtain has a seam under the patch." },
      { ...segments[2], content: "The curtain patch is paler on the back." },
      { ...segments[3], content: "The copper kettle is cold." },
    ],
  };
  curtain.responseDigest = memoryHash(curtain.segments);
  f.state.episodes = appendEpisode(f.state.episodes, curtain, f.state.seed);
  const excerpt = await f.writing.prepareVenueTurnMessages(f.scene, "Remember the curtain patch?", "chat");
  const callbackBlock = excerpt.fitted.messages
    .flatMap((row) => row.content.split("\n\n"))
    .filter((row) => row.startsWith('{"interaction":'))
    .map((row) => JSON.parse(row))
    .find((row) => row.excerpt);
  assert(callbackBlock);
  assert.deepEqual(
    callbackBlock.interaction.historyLines.map((line: { text: string }) => line.text),
    curtain.segments.slice(1, 3).map((line) => line.content),
  );
  assert.deepEqual(
    [
      ...new Set(
        Object.values(excerpt.readset.source.historical)
          .filter((source) => source.episodeId === curtain.id)
          .map((source) => source.unitId),
      ),
    ].sort(),
    curtain.segments
      .slice(1, 3)
      .map((line) => line.id)
      .sort(),
  );
  const units = Object.values(excerpt.readset.admission.provenance ?? {}).flat();
  assert(!units.includes(episodeUnit(curtain, "input")), "raw private input is outside older recall provenance");
  assert.deepEqual(
    curtain.segments.map((line) => units.includes(episodeUnit(curtain, line.id))),
    [false, true, true, false],
  );
});

await runCase("narration-writing/history-prefix", async () => {
  const f = fixture();
  const actors = [f.id, "player"].map((id) => ({
    id,
    incarnation: continuityActor(f.state, id)!.incarnation,
    zoneId: "parlor",
  }));
  const quote = "The bronze astrolabe’s needle points toward the old ferry.";
  const privateLine = "The ferryman’s private sign is a blue lantern.";
  const callback = "Quote the bronze astrolabe line.";
  const prepareCallback = async () => {
    const request = await f.writing.prepareVenueTurnMessages(f.scene, callback, "chat");
    const recall = request.fitted.messages
      .flatMap(({ content }) => content.split("\n\n"))
      .filter((row) => row.startsWith('{"interaction":'))
      .map((row) => JSON.parse(row))
      .find((row) => row.earlierRecall);
    assert.equal(recall?.interaction.pastExchange, "e1");
    assert.equal(recall.interaction.at, at);
    const [line] = recall.interaction.historyLines;
    assert.equal(line.text, quote);
    const evidence = request.readset.source.historical[line.witnessedWords.ref];
    assert.equal(evidence.episodeId, "exchange-1");
    assert.equal(evidence.excerpt, quote);
    assert.deepEqual(evidence.perceptions.map(({ actorId }) => actorId).sort(), [f.id, "player"].sort());
    assert(
      !Object.values(request.readset.source.historical).some(
        (source) => source.excerpt === privateLine && source.perceptions.some(({ actorId }) => actorId === "player"),
      ),
      "an older callback cannot grant the player words they did not hear",
    );
    const retained = f.state.episodes.records[0];
    assert.equal(retained.segments[1].content, privateLine, "rollover preserves the canonical private source");
    assert.equal(
      actorEpisodeView(
        retained,
        f.state.continuity,
        continuityActor(f.state, "player")!,
        f.state.episodes,
      )?.segments.some((entry) => entry.text === privateLine),
      false,
    );
  };
  let savedReply: Awaited<ReturnType<typeof f.writing.generate>> | undefined;
  let savedCheckpoints: Map<string, unknown> | undefined;
  let previous: string[] = [],
    resets = 0;
  for (let count = 1; count <= 108; count++) {
    const id = "exchange-" + count;
    const keyword = count % 2 ? "cedar" : "maple";
    const longExchange = count === 13;
    const segments: AcceptedEpisode["segments"] = Array.from({ length: longExchange ? 24 : 1 }, (_, index) => ({
      id: id + "-answer-" + index,
      role: "assistant",
      kind: "dialogue",
      speakerId: f.id,
      name: "Mara",
      at,
      zoneId: "parlor",
      heardBy: [f.id, "player"],
      content: (keyword + " weathered wood catches the afternoon light. ")
        .repeat(longExchange ? 60 : count > 12 ? 28 : 7)
        .slice(0, 1999),
    }));
    if (count === 1) {
      segments[0].content = quote;
      segments.push({ ...segments[0], id: "private-ferry-line", content: privateLine, heardBy: [f.id] });
    }
    if (count === 2)
      segments.unshift({
        ...segments[0],
        id: "gm-only",
        kind: "narration",
        speakerId: "__venue_scene__",
        name: "Narration",
        content: "Rain taps the window.",
        heardBy: ["player"],
      });
    f.state.episodes = appendEpisode(
      f.state.episodes,
      {
        format: 1,
        id,
        seed: f.state.seed,
        sceneId: f.scene.id,
        submissionId: id,
        operationId: id,
        capturedAt: at,
        acceptedAt: at,
        admittedContinuityRevision: 0,
        privateInput: "What do you like about " + keyword + "?",
        responseDigest: memoryHash(segments),
        actors,
        segments,
        grounding: [],
        continuityVersionIds: [],
        offered: [],
        commandReceipts: [],
        dependencies: {},
      },
      f.state.seed,
    );
    f.nextOperation("after-" + id);
    const request = await f.writing.prepareVenueTurnMessages(f.scene, keyword, "chat");
    const blocks = request.fitted.messages
      .flatMap((row) => row.content.split("\n\n"))
      .filter((row) => row.startsWith('{"interaction":'));
    const active = blocks.filter((row) => !JSON.parse(row).earlierRecall);
    assert(active.reduce((tokens, row) => tokens + Math.ceil(Buffer.byteLength(row, "utf8") / 4), 0) <= 6_144);
    assert.equal(JSON.parse(active.at(-1)!).interaction.pastExchange, "e" + (count === 13 ? 12 : count));
    assert.deepEqual(blocks.slice(0, active.length), active);
    const cacheBoundary = request.fitted.messages.findLast((row) => row.cacheBreakpoint);
    assert(cacheBoundary?.content.endsWith(active.at(-1)!));
    assert.equal(cacheBoundary.role, "user");
    assert(
      request.fitted.messages
        .filter((row) => row.role === "system")
        .every((row) => !row.content.includes('{"interaction":')),
    );
    const tail = request.fitted.messages.slice(request.fitted.messages.indexOf(cacheBoundary!) + 1);
    assert(tail.some((row) => row.role === "user" && row.content.includes('"movements":')));
    assert(tail.some((row) => row.role === "user" && row.content.includes("## Current Scene circumstances")));
    assert.equal(tail.at(-3)?.content, "## Current player submission");
    assert.equal(tail.at(-2)?.content, keyword);
    if (count <= 12) assert.equal(active.length, count, "ordinary growth retains the stable transcript");
    if (count === 2) {
      const [narration, dialogue] = JSON.parse(active.at(-1)!).interaction.historyLines;
      assert.equal(narration.gmOnlyText, "Rain taps the window.");
      assert.equal(narration.witnessedWords, undefined);
      assert(dialogue.witnessedWords.ref && !dialogue.witnessedWords.by);
    }
    if (count === 13) assert.deepEqual(active, previous, "an oversized exchange leaves the previous window available");
    else if (previous.length && active[0] === previous[0])
      assert.deepEqual(active.slice(0, -1), previous, "new turns append to the byte-identical history prefix");
    else if (previous.length) {
      resets++;
      assert(!active.some((row) => row.includes(quote)), "the callback has aged out of the transcript");
      f.nextOperation("callback-after-rollover-" + resets);
      await prepareCallback();
      if (resets === 2) break;
      savedReply = await f.writing.generate(f.scene, callback, "chat");
      savedCheckpoints = structuredClone(f.checkpoints);
    }
    previous = active;
  }
  assert.equal(resets, 2, "a continuous Scene rebuilds the bounded transcript twice");
  assert(savedReply && savedCheckpoints);
  const calls = { ...f.calls };
  f.disable();
  f.nextOperation("callback-after-rollover-1");
  for (const [key, value] of savedCheckpoints) f.checkpoints.set(key, value);
  assert.deepEqual(await f.writing.generate(f.scene, callback, "chat"), savedReply);
  assert.equal(calls.purchases, 1, "only the original stubbed completion ran");
  assert.deepEqual(f.calls, calls, "saved replay keeps the fitted evidence without a new read or completion");
});

await runCase("narration-writing/required-evidence-bound", async () => {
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
      text: "Mara described her craft boundaries.",
      witnesses: [f.id],
    },
    at,
  );
  const original = f.state.episodes.records[0],
    before = f.state.continuity.versions.length;
  const admission = {
    seed: f.state.seed,
    operationId: "boundaries",
    episodeId: "boundaries-episode",
    at,
    actors: original.actors,
    sourceActors: { [original.id]: original.actors },
    sources: original.grounding,
    protectedRoots: [],
    supplied: [] as { id: string; recordRevision: number; heads: Record<string, number> }[],
  };
  f.state.continuity = applyContinuityWrite(
    f.state.continuity,
    {
      id: "purpose",
      holders: [holder],
      owner: holder,
      text: "I want to preserve my craft boundaries.",
      class: "desire",
      current: true,
      sourceIds: [original.grounding[0].id],
    },
    admission,
  );
  const parent = f.state.continuity.records.at(-1)!;
  admission.supplied = [
    { id: parent.id, recordRevision: parent.revision, heads: { [key]: parent.heads[key].revision } },
  ];
  for (let index = 0; index < 625; index++)
    f.state.continuity = applyContinuityWrite(
      f.state.continuity,
      {
        id: "boundary-" + index,
        holders: [holder],
        text: "A lasting personal craft boundary " + index,
        class: "perspective",
        current: true,
        parentId: parent.id,
        facet: "boundary",
        sourceIds: [original.grounding[0].id],
      },
      admission,
    );
  f.state.episodes = appendEpisode(
    f.state.episodes,
    {
      ...original,
      id: admission.episodeId,
      operationId: admission.operationId,
      submissionId: "boundaries",
      admittedContinuityRevision: before,
      grounding: [],
      commandReceipts: [],
      continuityVersionIds: f.state.continuity.versions.slice(before).map((row) => row.id),
    },
    f.state.seed,
  );
  await assert.rejects(
    () => f.writing.generate(f.scene, "Hello.", "chat"),
    /evidence exceeds the retained request bound before generation/,
  );
  assert.equal(f.calls.purchases, 0, "a fit that cannot retain all required provenance never reaches the provider");
  assert.equal(f.checkpoints.size, 0);
});

await runCase("narration-writing/ambiguous-recall-fallback", async () => {
  const off = fixture();
  const failed = createEmbeddingRecall(async () => null);
  failed.select("local");
  const fallback = fixture(undefined, "fixture", failed.ranking);
  for (const f of [off, fallback]) {
    f.respondWith({ segments: [{ kind: "dialogue", speakerId: f.id, text: "Which promise did you mean?" }] });
    const reply = await f.writing.generate(f.scene, '"What about that thing?"', "chat");
    assert.equal(f.calls.purchases, 1);
    assert.deepEqual(reply.readset.source.historical, {});
    assert(!reply.readset.projects.length);
    assert.match(
      f
        .messages()
        .map(({ content }) => content)
        .join("\n"),
      /ask a short in-character question/u,
    );
  }
  const normalized = (f: typeof off) =>
    f.messages().map(({ content }) => content.replace(/"calendar":\{[^}]*\}/u, '"calendar":{}'));
  assert.deepEqual(normalized(off), normalized(fallback));
  failed.dispose();

  const f = fixture();
  const earlier = "The awning should clear the Hearth doors.";
  const privateWords = "A private ledger records a hidden commission.";
  const privateReport = "A doorway report is kept for the current exchange.";
  const shown = "I unfold a drawing of a roof over the church entrance.";
  for (const [id, sceneId, rows] of [
    [
      "sketch",
      "hearth",
      [
        [earlier, [f.id, "player"]],
        [privateWords, [f.id]],
        [privateReport, [f.id, "player"]],
      ],
    ],
    ["recent-lodging", "earlier-trail", [["The alms rooms are near the stair.", [f.id, "player"]]]],
    ["lodging", f.scene.id, [["The room has been warm enough.", [f.id, "player"]]]],
  ] as const) {
    const segments: AcceptedEpisode["segments"] = rows.map(([content, heardBy], index) => ({
      id: id + "-" + index,
      role: "assistant",
      kind: "dialogue",
      speakerId: f.id,
      name: "Mara",
      at,
      zoneId: "parlor",
      content,
      heardBy: [...heardBy],
      ...(content === privateReport ? { contactReport: true } : {}),
    }));
    const show = id === "sketch";
    const privateInput = show ? shown + " Earlier private draft." : "Current private draft.";
    const capture = narrationContinuityContext(f.state, { ...f.scene, id: sceneId }, f.venue, id, privateInput, at);
    const grounding = show
      ? [
          bindNarrationSource(
            {
              input: shown,
              ground: { kind: "visible-action", to: [f.id, "player"] },
            },
            { ...capture.source, episodeId: id, labels: {}, lines: [], native: {}, moves: [] },
          ),
        ]
      : [];
    f.state.episodes = appendEpisode(
      f.state.episodes,
      {
        format: 1,
        id,
        seed: f.state.seed,
        sceneId,
        submissionId: id,
        operationId: id,
        capturedAt: at,
        acceptedAt: at,
        admittedContinuityRevision: 0,
        privateInput,
        responseDigest: memoryHash(segments),
        actors: [f.id, "player"].map((id) => ({
          id,
          incarnation: continuityActor(f.state, id)!.incarnation,
          zoneId: "parlor",
        })),
        segments,
        grounding,
        continuityVersionIds: [],
        offered: [],
        commandReceipts: [],
        dependencies: {},
      },
      f.state.seed,
    );
  }
  f.respondWith(`[${f.id}]: Are you asking about the awning at the Hearth?`);
  const reply = await f.writing.generate(
    f.scene,
    '"What would it take to get it started?"',
    "chat",
    undefined,
    undefined,
    undefined,
    true,
  );
  const prompt = f
    .messages()
    .map(({ content }) => content)
    .join("\n");
  assert(prompt.includes(earlier));
  assert(prompt.includes(shown));
  assert(!prompt.includes(privateWords));
  assert(!prompt.includes(privateReport));
  assert(!prompt.includes("Earlier private draft."));
  assert(!Object.values(reply.readset.source.historical).some(({ episodeId }) => episodeId === "sketch"));
  assert(!reply.readset.projects.length, "recalled conversation cannot supply native Project authority");
  const accepted = acceptNarration(f.state, reply, "callback", reply.readset.capturedAt);
  assert.equal(accepted.held, false);
  assert.deepEqual(accepted.rejected, []);
  assert.equal(f.calls.purchases, 1);
});

await runCase("narration-writing/recent-shared-recall-budget", async () => {
  const failed = createEmbeddingRecall(async () => null);
  failed.select("local");
  try {
    for (const f of [fixture(), fixture(undefined, "fixture", failed.ranking)]) {
      for (const item of ["candles", "linens"]) {
        retainNativeFact(
          f.state,
          {
            id: "supplies-" + item,
            kind: "initialization",
            targetId: f.id,
            revision: 1,
            text:
              `Mara keeps ${item} in the village store. ` +
              "The inventory records where each bundle belongs. ".repeat(24),
            witnesses: [f.id],
          },
          at,
        );
      }
      const pawnShop =
        "I know the pawn shop by the bridge. I see it on my way home, and there's always something in the window. " +
        "Last month it was a brass telescope and a pile of painted tins. People stop on the bridge to look. " +
        "The owner changes the display every week and leaves the shutters open until the last ferry comes in.";
      const privateLine = "The owner keeps a second ledger in the cellar.";
      const sharedName = "I only know his name. Sneak McKnickit.";
      const hiddenName = "He uses the name Lookout at the back door.";
      const playerOnly = "I overheard a separate bargain at another counter.";
      const actor = (id: string) => ({ id, incarnation: continuityActor(f.state, id)!.incarnation, zoneId: "parlor" });
      for (const [id, sceneId, lines] of [
        [
          "name-visit",
          "earlier",
          [
            [sharedName, [f.id, "player"]],
            [hiddenName, [f.id]],
          ],
        ],
        [
          "pawn-visit",
          "earlier",
          [
            [pawnShop, [f.id, "player"]],
            [
              "That's the coyote's shop, by the river crossing. It's the same name from that notice. My sister used to take that way home " +
                "just to glance at the maps in the window. She liked the old ones with the river still drawn in blue ink.",
              [f.id, "player"],
            ],
            [privateLine, [f.id]],
            [playerOnly, ["player"]],
          ],
        ],
        ["lodging-visit", f.scene.id, [["The rooms are at the top of the stairs.", [f.id, "player"]]]],
      ] as const) {
        saveVisit(id, sceneId, lines);
      }
      function saveVisit(id: string, sceneId: string, lines: readonly (readonly [string, readonly string[]])[]) {
        const segments: AcceptedEpisode["segments"] = lines.map(([content, heardBy], index) => ({
          id: id + "-" + index,
          role: "assistant",
          kind: content === playerOnly ? "narration" : "dialogue",
          speakerId: content === playerOnly ? "__venue_scene__" : f.id,
          name: content === playerOnly ? "Narration" : "Mara",
          at,
          zoneId: "parlor",
          content,
          heardBy: [...heardBy],
        }));
        f.state.episodes = appendEpisode(
          f.state.episodes,
          {
            format: 1,
            id,
            seed: f.state.seed,
            sceneId,
            submissionId: id,
            operationId: id,
            capturedAt: at,
            acceptedAt: at,
            admittedContinuityRevision: f.state.continuity.revision,
            privateInput: sceneId === f.scene.id ? "I listen to her directions." : "A private thought left unspoken.",
            responseDigest: memoryHash(segments),
            actors: [actor(f.id), actor("player")],
            segments,
            grounding: [],
            continuityVersionIds: [],
            offered: [],
            commandReceipts: [],
            dependencies: {},
          },
          f.state.seed,
        );
      }

      f.respondWith(`[${f.id}]: Do you mean the pawn shop by the bridge?`);
      const reply = await f.writing.generate(
        f.scene,
        '"You know, the store."',
        "chat",
        undefined,
        undefined,
        undefined,
        true,
      );
      const prompt = f
        .messages()
        .map(({ content }) => content)
        .join("\n");
      assert(prompt.includes(pawnShop));
      assert(prompt.includes(sharedName), "the nearby turn supplies the name even without query terms in common");
      assert(prompt.indexOf(sharedName) < prompt.indexOf(pawnShop), "the turns appear in the order they happened");
      assert(!prompt.includes(privateLine));
      assert(!prompt.includes(hiddenName));
      assert(!prompt.includes(playerOnly));
      assert(!prompt.includes("A private thought left unspoken."));
      assert(
        !Object.values(reply.readset.source.historical).some(({ episodeId }) =>
          ["name-visit", "pawn-visit"].includes(episodeId),
        ),
      );
      const accepted = acceptNarration(f.state, reply, "store-callback", reply.readset.capturedAt);
      assert.equal(accepted.held, false);
      assert.deepEqual(accepted.rejected, []);
      assert.equal(f.calls.purchases, 1);

      const laterScene = { ...f.scene, id: "later-visit" };
      const lateUncertainty = "The coyote? I haven't got a name for him.";
      saveVisit("latest-shop", laterScene.id, [["I know the shop near the bridge.", [f.id, "player"]]]);
      saveVisit("latest-name-miss", laterScene.id, [[lateUncertainty, [f.id, "player"]]]);
      const returnScene = { ...f.scene, id: "return-visit" };
      const question = '"What was that coyote’s name again?"';
      f.nextOperation("ask-after-return");
      f.respondWith(`[${f.id}]: I remember the name from the notice. Sneak McKnickit.`);
      const laterReply = await f.writing.generate(returnScene, question, "chat", undefined, undefined, undefined, true);
      const laterPrompt = f
        .messages()
        .map(({ content }) => content)
        .join("\n");
      assert(laterPrompt.includes(lateUncertainty));
      assert(laterPrompt.includes(sharedName), "recent uncertainty leaves room for the earlier witnessed answer");
      assert(
        laterPrompt.includes("That's the coyote's shop"),
        "the search excerpt ties the name to the right question",
      );
      assert(!laterPrompt.includes(hiddenName));
      assert(!Object.values(laterReply.readset.source.historical).some(({ episodeId }) => episodeId === "name-visit"));
      const afterReturn = acceptNarration(f.state, laterReply, "name-callback", laterReply.readset.capturedAt);
      assert.equal(afterReturn.held, false);
      assert.deepEqual(afterReturn.rejected, []);
      assert.equal(f.calls.purchases, 2, "each Scene turn made one GM request");

      const historyBefore = f.state.episodes.records.filter(({ sceneId }) => sceneId !== returnScene.id);
      f.state.episodes = { ...f.state.episodes, records: historyBefore };
      const context = narrationContinuityContext(f.state, returnScene, f.venue, "fit-return", question, at, true, true);
      const extraMemory = { text: "An optional unconnected fact.", optional: "memory" as const, evidenceId: "extra" };
      const constrained = fitVenueWritingMessages(
        {
          fitContext(messages, options) {
            const fits = messages.every(({ content }) => !content.includes(extraMemory.text));
            return { messages: fits ? messages : [], maxTokens: options?.maxTokens ?? 512, trimmed: !fits } as any;
          },
        },
        [extraMemory, ...context.parts.map(({ block }) => block)],
        question,
        512,
      );
      assert(constrained.evidenceIds.includes("episode-context:name-visit"));
      assert(constrained.evidenceIds.includes("episode-context:pawn-visit"));
      assert(!constrained.evidenceIds.includes("extra"));
    }
  } finally {
    failed.dispose();
  }

  const fit = fitVenueWritingMessages(
    {
      fitContext(messages, options) {
        const fits = messages.every(({ content }) => !content.includes("First exchange"));
        return { messages: fits ? messages : [], maxTokens: options?.maxTokens ?? 512, trimmed: !fits } as any;
      },
    },
    [
      { text: "First exchange", evidenceId: "earlier", optional: "history", requiresEvidence: [["later"]] },
      { text: "Second exchange", evidenceId: "later", optional: "history", requiresEvidence: [["earlier"]] },
      { text: "Lore found using that exchange", evidenceId: "lore", optional: "lore", requiresEvidence: [["later"]] },
    ],
    "Any news?",
    512,
  );
  assert.deepEqual(fit.evidenceIds, [], "lore and both exchanges leave the prompt together when the first cannot fit");
});
