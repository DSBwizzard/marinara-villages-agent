import { sharedVenuesFixture } from "./helpers/venues.fixture.js";
import { defaultVillageFixture as defaultVillageState } from "./helpers/venues.fixture.js";
// Test cases: resident-planning/protected-initiative, resident-planning/initiative, resident-planning/one-gm, resident-planning/housing, resident-planning/reflection, resident-planning/mail, resident-planning/pre-spend, resident-planning/paid-hold, resident-planning/independent, resident-planning/catchup, resident-planning/catchup-relationship, resident-planning/live-perception, resident-planning/strict-input, resident-planning/protected-context, resident-planning/live-scene, resident-planning/mail-initiative, resident-planning/delayed-meeting, resident-planning/background-recovery
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { coerceVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import {
  readEffectiveVillagerCard,
  readVillagerCard,
} from "../packages/villages/src/server/adapters/engine/catalog.js";
import { snapshotFromCard } from "../packages/villages/src/server/domain/rules/resident-card-snapshot.js";
import { createResidentPlanning } from "../packages/villages/src/server/features/residents/resident-planning-service.js";
import { worldRepairRecords } from "../packages/villages/src/server/domain/rules/repair-records.js";
import { weeklyPlanner } from "../packages/villages/src/server/domain/rules/weekly-planner.js";
import { captureReturnContext } from "../packages/villages/src/server/domain/rules/return-catchup-capture.js";
import {
  appendReturnRelationshipRefresh,
  discoverReturnBatch,
} from "../packages/villages/src/server/domain/rules/return-catchup-state.js";
import {
  continuityRelationships,
  perceptionPrompt,
} from "../packages/villages/src/server/domain/rules/continuity-library.js";
import { reserveEventAttempt } from "../packages/villages/src/server/domain/rules/event-attempts.js";
import {
  buildResidentPlanningMessages,
  freePlanningReviews,
  residentPlanningOpportunity,
  optionalPlanningReviews,
  readResidentPlanningInput,
  readResidentPlanningProposal,
} from "../packages/villages/src/server/domain/rules/resident-planning.js";
import { agendaBlocksFor } from "../packages/villages/src/server/domain/rules/agenda-week.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import {
  continuityHolderKey,
  continuityViews,
  protectContinuity,
} from "../packages/villages/src/server/domain/rules/continuity.js";
import { readDeliveredLetter } from "../packages/villages/src/server/domain/rules/mail-delivery.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import type { VillageState, ResidentPlanningOpportunity } from "../packages/villages/src/server/domain/models/world.js";
import {
  readFoundingCircumstances,
  seedFoundingCircumstances,
} from "../packages/villages/src/server/domain/rules/founding-circumstances.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import {
  applyArrangementRepair,
  arrangementRepairRecords,
} from "../packages/villages/src/server/domain/rules/repair-arrangements.js";
import { socialPlanCandidates, acceptSocialPlan } from "../packages/villages/src/server/domain/rules/social-rules.js";
import { ZonedDate } from "../packages/villages/src/shared/helpers/zoned-date.js";
import { createBackgroundContext } from "../packages/villages/src/server/adapters/operations/background-context-service.js";
import { createBackgroundWork } from "../packages/villages/src/server/jobs/background-service.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { sceneHistoryFixture } from "./helpers/scene-history-store.fixture.js";
import { captureContinuityContext } from "../packages/villages/src/server/domain/rules/continuity-context.js";
import { collectRetainedStorage } from "../packages/villages/src/server/features/repair/retained-storage-cleanup.js";
import { configureVillageClock } from "../packages/villages/src/server/adapters/time/clock-gate.js";
import { venue as homeFixture } from "./fixtures/villages-resident-world.fixture.js";
import { narrationAccessPrompt } from "../packages/villages/src/server/domain/rules/narration-access.js";
import { narrationResidencePrompt } from "../packages/villages/src/server/domain/rules/narration-residence.js";
import { requestResidenceMove } from "../packages/villages/src/server/domain/rules/residence-move.js";

function fixture(now = new Date(), maxOutputTokens = 4096) {
  const at = now.toISOString(),
    state = defaultVillageState();
  Object.assign(state, {
    seed: "native-planner",
    name: "Test village",
    setting: "A shared village",
    setupAt: at,
    foundedAt: new Date(now.getTime() - 86400000).toISOString(),
    simulatedThrough: at,
    timeZone: "UTC",
    backgroundPace: "lively",
  });
  state.venues = [...[venueFixture({ id: "square", name: "Square", category: "public" })], ...sharedVenuesFixture()];
  const zone = state.venues[0].zones!.find((row) => row.kind !== "exterior")!.id,
    room = { kind: "room" as const, placeId: "square", zoneId: zone };
  state.villagers = ["mara", "leo"].map((id) => ({
    incarnation: "one",
    characterId: id,
    letterFontId: "caveat",
    addedAt: at,
    cardSnapshot: snapshotFromCard(
      readVillagerCard({ id, comment: "", data: { name: id, description: "A distinctive complete character." } }),
      1,
    ),
    agenda: agendaFixture({
      day: [
        { startMinute: 0, endMinute: 1440, activity: "Free time", venueId: "square", zoneId: zone, flexible: true },
      ],
    }),
  })) as VillageState["villagers"];
  retainNativeFact(
    state,
    {
      id: "room",
      kind: "structure",
      targetId: JSON.stringify([room.placeId, room.zoneId]),
      revision: 1,
      text: "A room with a blue cup on the shelf.",
      witnesses: [],
    },
    at,
    { room },
  );
  const queued: any[] = [],
    calls: any[] = [],
    outputLimits: number[] = [],
    reasoningHints: Array<string | null | undefined> = [],
    background = createBackgroundContext();
  let payload: any = {},
    prior: any = null,
    activeScene: any = null;
  const model: any = {
    connectionId: "fixture",
    model: "fixture",
    maxOutputTokens,
    maxContext: 100000,
    chatComplete: async () => ({ finishReason: "stop", content: JSON.stringify(payload) }),
    fitContext: (messages: any, options: any) => ({ messages, ...options }),
  };
  const service = createResidentPlanning({
    activeVenueSession: async () => activeScene,
    mutateVillageState: async (change) => {
      change(state);
      return state;
    },
    readVillageState: async () => state,
    readEffectiveVillagerCard,
    queueBackgroundJob: async (input) => {
      queued.push(input);
    },
    backgroundJobSnapshot: async () => prior,
    villagesLanguageModels: () => ({ resolveForRequest: async () => model }) as any,
    villagesConnectionIdFor: async () => "fixture",
    completeWithRoom: async (_model, messages, _tokens, options) => {
      assert.equal(options?.responseFormat?.type, "json_object");
      assert(messages.some((row) => row.role === "system" && /\bJSON\b/i.test(String(row.content))));
      await options?.beforeBackgroundDispatch?.();
      calls.push(messages);
      outputLimits.push(_tokens);
      reasoningHints.push(options.reasoningEffort);
      const complete = background.backgroundCalls.getStore();
      return complete ? complete(_model, messages, _tokens, options) : model.chatComplete(messages, options);
    },
  });
  const views = (id: string) => continuityViews(state.continuity, continuityActor(state, id)!, at, new Set());
  function correct() {
    const key = continuityHolderKey(room),
      record = state.continuity.records.find((row) => row.heads[key])!;
    state.continuity = protectContinuity(
      state.continuity,
      { id: record.id, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } },
      [room],
      "correct-room",
      at,
      { text: "An empty shelf." },
    );
  }
  const encounter = (input: any) => ({
    encounter: {
      opportunityId: input.context.narration.opportunity.id,
      lines: [
        { id: "hello", speakerId: "mara", text: "How was your afternoon?" },
        { id: "answer", speakerId: "leo", text: "Quiet, thank you." },
      ],
    },
  });
  return {
    now,
    at,
    state,
    zone,
    room,
    queued,
    calls,
    outputLimits,
    model,
    reasoningHints,
    service,
    background,
    views,
    correct,
    encounter,
    payload: (value: any) => (payload = value),
    prior: (value: any) => (prior = value),
    scene: (value: any) => (activeScene = value),
  };
}

await runCase("resident-planning/one-gm", async () => {
  const held = fixture();
  await held.service.reconcile(held.now);
  const previouslyQueued = held.queued.pop()!.input;
  const founders = held.state.villagers.map((p) => p.incarnation);
  held.state.founderIncarnations = founders;
  held.state.startingHistory.reviewed = {};
  held.state.startingHistory.deferredFounders = founders;
  await held.service.reconcile(held.now);
  assert.equal(held.queued.length, 0, "Deferred founders cannot start social activity");
  await assert.rejects(held.service.handler.generate(previouslyQueued), /history is pending/);
  assert.equal(held.calls.length, 0);
  const f = fixture();
  await f.service.reconcile(f.now);
  assert.equal(f.calls.length, 0);
  const input = f.queued[0].input;
  assert.equal(input.context.narration.opportunity.kind, "encounter");
  f.payload(f.encounter(input));
  const result = await f.service.handler.generate(input);
  assert.equal(f.calls.length, 1);
  assert.equal(f.service.handler.valid(f.state, input), true);
  f.service.handler.apply(f.state, input, result, { retrying: false });
  const episode = f.state.episodes.records.at(-1)!;
  assert.deepEqual(
    f.service.handler.recoverSavedResult!(input, [
      {
        key: "resident-planning:gm:" + input.context.narration.opportunity.id,
        status: "completed",
        response: { finishReason: "stop", content: JSON.stringify(f.encounter(input)) },
      },
    ] as any),
    result,
    "saved response recovery uses the same native parser without a new request",
  );
  assert(!episode.sceneId);
  assert.equal(episode.opportunity!.id, input.context.narration.opportunity.id);
  assert.equal(episode.segments.length, 2);
  assert(!f.state.socialOutbox?.length && !f.state.socialMailOutbox?.length);
  assert.equal(f.state.planningUsage.count, 1);
  f.service.handler.apply(f.state, input, result, { retrying: true });
  assert.equal(f.state.planningUsage.count, 1);
  assert.equal(f.calls.length, 1);
});

await runCase("resident-planning/housing", async () => {
  const f = fixture();
  const open = homeFixture("open", "residence");
  open.residentIds = [];
  open.access!.managerIds = [];
  const occupied = homeFixture("occupied", "residence");
  occupied.residentIds = ["leo"];
  const reserved = { ...structuredClone(open), id: "reserved" };
  f.state.venues.push(open, occupied, reserved);
  requestResidenceMove(f.state, "leo", "reserved", "player", "", "leo-reservation", f.now);

  await f.service.reconcile(f.now);
  const input = readResidentPlanningInput(f.queued[0].input);
  assert.deepEqual(input.context.housing, [
    {
      characterId: "mara",
      destinations: [
        { id: "square", name: "Square" },
        { id: "fixture-public-1", name: "Fixture commons 1" },
        { id: "fixture-public-2", name: "Fixture commons 2" },
        { id: "open", name: "open" },
      ],
    },
  ]);
  const housingRequests = [{ characterId: "mara", venueId: "open" }];
  for (const venueId of ["occupied", "reserved"]) {
    assert.throws(
      () => readResidentPlanningProposal({ housingRequests: [{ characterId: "mara", venueId }] }, input.context),
      /housing choice was not offered/,
    );
  }
  for (const characterId of ["leo", "stranger"]) {
    assert.throws(
      () => readResidentPlanningProposal({ housingRequests: [{ characterId, venueId: "open" }] }, input.context),
      /housing choice was not offered/,
    );
  }
  f.payload({ housingRequests });
  const result = await f.service.handler.generate(input);
  const occupiedAfterPurchase = structuredClone(f.state);
  occupiedAfterPurchase.venues.find((venue) => venue.id === "open")!.residentIds = ["leo"];
  assert.throws(
    () => f.service.handler.apply(occupiedAfterPurchase, input, result, { retrying: false }),
    /housing destination changed/,
  );
  assert(!occupiedAfterPurchase.residences.some((row) => row.characterId === "mara"));
  f.service.handler.apply(f.state, input, result, { retrying: false });
  assert.equal(f.state.residences.find((row) => row.characterId === "mara")?.status, "pending");
  assert.deepEqual(open.residentIds, []);
});

await runCase("resident-planning/reflection", async () => {
  const f = fixture();
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  const pristine = structuredClone(f.state);
  const reflection =
    "She turns over the afternoon's noise and what it meant for her music. ".repeat(9) +
    "Mara privately decides she wants a quieter studio.";
  f.payload({
    reflection: { actorId: "mara", text: reflection },
    keep: [
      {
        id: "wish",
        for: ["mara"],
        owner: "mara",
        class: "desire",
        text: "Mara wants a quieter studio.",
        source: [{ segment: "reflection", perceive: { kind: "private", by: ["mara"] } }],
      },
    ],
    requires: ["wish"],
  });
  const result = await f.service.handler.generate(input);
  f.service.handler.apply(f.state, input, structuredClone(result), { retrying: true });
  assert.equal(f.state.episodes.records.at(-1)?.segments[0]?.content, reflection);
  const page = weeklyPlanner(f.state, input.context.narration.opportunity.endsAt.slice(0, 10));
  assert.equal(page.events.length, 1);
  assert.deepEqual(page.events[0].people, ["mara"]);
  assert.deepEqual(page.events[0].lines, [{ author: "mara", text: reflection }]);
  assert(page.events[0].memories.some((m) => m.kind === "Wish" && m.text === "Mara wants a quieter studio."));
  assert(!JSON.stringify(page).includes("responseDigest"));
  assert(f.views("mara").some((row) => row.version.class === "desire"));
  assert.equal(f.views("leo").length, 0);
  assert.equal(f.views("player").length, 0);
  assert.equal(f.calls.length, 1);
  // Apply a reply saved by the older initiative prompt without generating a replacement.
  const keep = { for: ["mara"], owner: "mara", class: "desire", current: true, text: "Mara wants a quieter studio." };
  const saved = (source: unknown, forWhom = "mara") => ({
    ...result,
    proposal: {
      ...result.proposal,
      requires: [],
      keep: [{ ...keep, for: [forWhom], owner: forWhom, source: [source] }],
    },
  });
  for (const [source, owner] of [
    ["segment:reflection", "leo"],
    ["segment:other", "mara"],
    [{ segment: "reflection", perceive: { kind: "seen", by: ["leo"] } }, "mara"],
  ] as const) {
    assert.throws(
      () => f.service.handler.apply(structuredClone(pristine), input, saved(source, owner), { retrying: true }),
      /held|private reflection/,
    );
  }
  for (const ref of ["reflection", "segment:reflection"]) {
    const state = structuredClone(pristine);
    f.service.handler.apply(state, input, saved(ref), { retrying: true, simulation: true });
    assert.deepEqual(state.episodes.records.at(-1)?.segments[0]?.heardBy, ["mara"]);
    assert.equal(state.continuity.versions.at(-1)?.class, "desire");
  }
  assert.equal(f.calls.length, 1);
  f.payload({ reflection: { actorId: "mara", text: "x".repeat(2001) } });
  await assert.rejects(f.service.handler.generate(input), /at most 2000|<=2000/);
});
await runCase("resident-planning/mail", async () => {
  const f = fixture();
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  f.payload({
    mail: { senderId: "mara", text: "Dear friend, the common room has a blue cup on its shelf. — Mara" },
    keep: [
      {
        id: "remember",
        for: ["mara", "player"],
        class: "information",
        source: ["letter"],
      },
    ],
    requires: ["remember"],
  });
  const result = await f.service.handler.generate(input);
  f.service.handler.apply(f.state, input, result, { retrying: false });
  const letter = Object.values(f.state.mailbox.messages)[0];
  const page = weeklyPlanner(f.state, letter.at.slice(0, 10));
  assert.deepEqual(
    page.events.map((e) => e.lines),
    [[{ author: letter.from.id, text: letter.text }]],
  );
  assert.equal(letter.status, "delivered");
  assert.equal(f.views("player").length, 0);
  readDeliveredLetter(f.state, letter.id, new Date().toISOString());
  assert.equal(f.views("player").length, 1);
  assert.equal(f.views("player")[0].version.text, letter.text);
  assert.equal(f.calls.length, 1);
  const storage = sceneHistoryFixture(),
    repository = createVillageRepository(() => storage.gate.documents);
  try {
    await repository.mutateAuthority((state) => Object.assign(state, f.state), { memories: true });
    const before = await repository.readAuthority({ memories: true });
    await collectRetainedStorage(storage.gate);
    const cold = await createVillageRepository(() => storage.gate.documents).readAuthority({ memories: true });
    assert.deepEqual(
      cold.mailbox,
      before.mailbox,
      "native mailbox and original artifacts survive real owned-history collection",
    );
  } finally {
    storage.release();
  }
  const protectedMail = fixture();
  await protectedMail.service.reconcile(protectedMail.now);
  const protectedInput = protectedMail.queued[0].input;
  protectedMail.payload({ mail: { senderId: "mara", text: "A cobalt vessel is on my shelf. — Mara" } });
  const protectedResult = await protectedMail.service.handler.generate(protectedInput);
  protectedMail.service.handler.apply(protectedMail.state, protectedInput, protectedResult, { retrying: false });
  const unread = Object.values(protectedMail.state.mailbox.messages)[0];
  assert.equal(unread.reading!.keep.length, 0);
  protectedMail.correct();
  const beforeOpening = structuredClone(protectedMail.state.episodes);
  readDeliveredLetter(protectedMail.state, unread.id, new Date().toISOString());
  const withheld = protectedMail.state.mailbox.messages[unread.id];
  assert.equal(withheld.withheld, "protection-changed");
  assert.equal(withheld.readAt, undefined);
  assert.equal(withheld.text, unread.text);
  assert.deepEqual(withheld.reading, unread.reading);
  assert.deepEqual(protectedMail.state.episodes, beforeOpening);
  const lastRevision = protectedMail.state.mailbox.revision;
  readDeliveredLetter(protectedMail.state, unread.id, new Date().toISOString());
  assert.equal(protectedMail.state.mailbox.revision, lastRevision);
  assert.equal(protectedMail.calls.length, 1);
});
await runCase("resident-planning/pre-spend", async () => {
  for (const changed of ["room", "attendance"]) {
    const f = fixture();
    await f.service.reconcile(f.now);
    const input = f.queued[0].input;
    if (changed === "room") f.correct();
    else f.state.villagers[0].incarnation = "replacement";
    await assert.rejects(f.service.handler.generate(input));
    assert.equal(f.calls.length, 0);
  }
});
await runCase("resident-planning/paid-hold", async () => {
  const f = fixture();
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  f.payload(f.encounter(input));
  const result = await f.service.handler.generate(input);
  f.correct();
  const before = structuredClone(f.state);
  assert.throws(
    () => f.service.handler.apply(f.state, input, result, { retrying: false }),
    /protection changed|room context changed/,
  );
  assert.deepEqual(f.state, before);
  assert.equal(f.calls.length, 1);
});
await runCase("resident-planning/independent", async () => {
  const protectedRoom = fixture();
  protectedRoom.correct();
  await protectedRoom.service.reconcile(protectedRoom.now);
  const supplied = protectedRoom.queued[0].input;
  assert(supplied.context.narration.room.protections.length);
  protectedRoom.payload({
    ...protectedRoom.encounter(supplied),
    keep: [{ class: "desire", owner: "mara", for: ["mara"], text: "A screened aim is needed.", source: ["self"] }],
  });
  const outcome = await protectedRoom.service.handler.generate(supplied);
  protectedRoom.service.handler.apply(protectedRoom.state, supplied, outcome, { retrying: false });
  assert.equal(protectedRoom.state.episodes.records.at(-1)!.segments.length, 2);
  assert(!protectedRoom.views("mara").some((v) => v.version.class === "desire"));
  const f = fixture();
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  f.payload({
    ...f.encounter(input),
    keep: [{ id: "bad", for: ["mara"], text: "", source: ["hello"], independent: true }],
  });
  const result = await f.service.handler.generate(input);
  f.service.handler.apply(f.state, input, result, { retrying: false });
  assert.equal(f.state.episodes.records.at(-1)!.segments.length, 2);
  assert.equal(f.views("mara").length, 0);
  assert.equal(f.calls.length, 1);
});
await runCase("resident-planning/catchup", async () => {
  const f = fixture(new Date(), 6000),
    departure = new Date(f.now.getTime() - 2 * 3600000),
    capture = captureReturnContext(f.state, departure),
    eventAt = new Date(f.now.getTime() - 3600000).toISOString(),
    opportunity: ResidentPlanningOpportunity = {
      id: "historical",
      kind: "encounter",
      startsAt: eventAt,
      endsAt: eventAt,
      actorIds: ["mara", "leo"],
      venueId: "square",
      zoneId: f.zone,
      facts: ["Residents shared this Zone during the absence."],
    };
  f.state.returnCatchup = {
    capture,
    batch: {
      id: "return",
      status: "running",
      from: capture.at,
      until: f.at,
      budgetDate: f.at.slice(0, 10),
      opportunityLimit: 1,
      opportunities: [opportunity],
      records: [{ opportunityId: opportunity.id, status: "queued" }],
    },
  };
  await f.service.queueReturnOpportunity("return", opportunity, capture);
  const input = f.queued[0].input;
  assert.throws(
    () => readResidentPlanningProposal({ keep: [{ for: ["mara"], source: ["older-episode"] }] }, input.context),
    /lasting resident meaning needs its actual encounter or reflection/,
    "a model cannot file lastingly shared knowledge without the actual source",
  );
  await f.service.handler.generate(input);
  assert.deepEqual(f.outputLimits, [4096], "ordinary catch-up keeps its existing output allowance");
  const previousFailure = {
    cause: "output_limit",
    stage: "resident-planning",
    message: "The reply reached its limit.",
  } as const;
  await assert.rejects(
    f.service.handler.beforeRetry!(input, { previousFailure: { ...previousFailure, requestedOutputTokens: 6000 } }),
    /higher output limit/,
  );
  await f.service.handler.beforeRetry!(input, { previousFailure });
  const emptyAtLimit = {
    ...previousFailure,
    responseDiagnostics: {
      model: "fixture",
      connectionId: "fixture",
      finishReason: "length",
      requestedOutputTokens: 6000,
      responseLength: 0,
      parseStatus: "invalid" as const,
    },
  };
  await assert.rejects(
    f.service.handler.beforeRetry!(input, { previousFailure: emptyAtLimit, previousReasoning: "none" }),
    /higher output limit/,
  );
  await f.service.handler.beforeRetry!(input, { previousFailure: emptyAtLimit });
  assert.deepEqual(f.outputLimits, [4096], "retry preflight does not send another request");
  const reply = {
    ...f.encounter(input),
    keep: [
      {
        id: "learn",
        for: ["mara"],
        class: "information",
        source: ["answer"],
      },
    ],
    requires: ["learn"],
  };
  assert.throws(() => readResidentPlanningProposal({ ...reply, type: "encounter" }, input.context));
  assert.throws(() => readResidentPlanningProposal({ ...reply, unexpected: true }, input.context));
  const wrappedReply = { ...reply, type: "json_object", source: ["encounter"] };
  assert.deepEqual(
    readResidentPlanningProposal({ ...reply, source: "encounter" }, input.context),
    readResidentPlanningProposal(reply, input.context),
  );
  for (const source of ["reflection", ["mail"], ["encounter", "reflection"], ["invented"]]) {
    assert.throws(() => readResidentPlanningProposal({ ...reply, source }, input.context));
  }
  assert.throws(() => readResidentPlanningProposal({ source: ["encounter"] }, input.context));
  f.payload(wrappedReply);
  const result = await f.service.handler.generate(input, { previousFailure: emptyAtLimit });
  assert.deepEqual(f.outputLimits, [4096, 6000], "the explicit retry honors the model’s smaller output ceiling");
  assert.deepEqual(f.reasoningHints, ["none", "none"], "resident reviews request a direct answer on both attempts");
  assert.deepEqual(result.proposal, readResidentPlanningProposal(reply, input.context));
  const recovered = f.service.handler.recoverSavedResult(input, [
    {
      key: "resident-planning:gm:" + opportunity.id,
      status: "completed",
      fingerprint: "saved",
      response: { content: JSON.stringify(wrappedReply), finishReason: "stop" },
    },
  ]);
  assert.deepEqual(recovered, result, "the same purchased reply validates for recovery");
  f.service.handler.apply(f.state, input, result, { retrying: false });
  assert.equal(f.state.returnCatchup.batch!.records![0].status, "settled");
  assert.equal(f.state.returnCatchup.capture!.continuityRevision, f.state.continuity.revision);
  assert.equal(f.state.returnCatchup.capture!.episodeRevision, f.state.episodes.revision);
  assert.equal(f.views("mara")[0].version.text, "Quiet, thank you.");
  assert.doesNotMatch(f.calls[0].find(({ role }: { role: string }) => role === "system").content, /visible-action/);
  assert(!f.state.socialOutbox?.length);
  assert.equal(f.calls.length, 2);
  assert.equal(coerceVillageState(f.state).returnCatchup!.capture!.episodeRevision, f.state.episodes.revision);
});
await runCase("resident-planning/live-perception", async () => {
  const f = fixture();
  for (const resident of f.state.villagers) resident.relationshipScene = { id: "closed-together", endedAt: f.at };
  await f.service.reconcile(f.now);
  const job = f.queued.at(-1)!;
  const input = job.input;
  assert.equal(job.subjectId, "relationship");
  assert.equal(job.automaticDate, f.at.slice(0, 10));
  assert.deepEqual(
    input.context.perception.map(({ id }: { id: string }) => id),
    ["mara", "leo"],
  );
  const line = "I feel at ease when you are here.";
  f.payload({
    keep: [
      { owner: "mara", answer: [line] },
      { owner: "leo", answer: ["I am curious about you."] },
    ],
  });
  const result = await f.service.handler.generate(input);
  assert.equal(f.calls.length, 1);
  const changedSetting = structuredClone(f.state);
  changedSetting.setting = "A changed Village setting";
  assert.equal(f.service.handler.valid(changedSetting, input), false);
  f.service.handler.apply(changedSetting, input, result, { retrying: false });
  assert(!changedSetting.processedActionIds.includes(input.context.narration.opportunity.id));
  assert.equal(perceptionPrompt(changedSetting, ["mara", "leo"]).length, 2);
  f.service.handler.apply(f.state, input, result, { retrying: false });
  assert.equal(continuityRelationships(f.state, f.at)[0].scores[0].answer, line);
  assert.equal(perceptionPrompt(f.state, ["mara", "leo"]).length, 0);
  f.state.villagers[0].perceptionDue = { id: "b".repeat(64), at: f.at };
  await f.service.reconcile(f.now);
  const refresh = f.queued.at(-1)!.input;
  f.payload({ keep: [{ owner: "mara", unchanged: true }] });
  const unchanged = await f.service.handler.generate(refresh);
  f.service.handler.apply(f.state, refresh, unchanged, { retrying: false });
  assert.equal(perceptionPrompt(f.state, ["mara"]).length, 0);
  assert.equal(continuityRelationships(coerceVillageState(f.state), f.at)[0].scores[0].answer, line);
});
await runCase("resident-planning/catchup-relationship", async () => {
  const returned = new Date(),
    f = fixture(new Date(returned.getTime() - 2 * 60 * 60_000));
  const state = f.state;
  state.backgroundPace = "quiet";
  for (const resident of state.villagers) resident.cardSnapshot.capturedAt = f.at;
  const departure = captureReturnContext(state, f.now);
  state.returnCatchup = { capture: departure };
  discoverReturnBatch(state, returned, "before-first-scene");
  assert.equal(state.returnCatchup.batch?.relationshipRefresh, undefined);
  state.villagers[0].relationshipScene = { id: "completed-scene", endedAt: f.at };
  const capture = captureReturnContext(state, f.now);
  state.returnCatchup = { capture };
  discoverReturnBatch(state, returned, "after-first-scene");
  const batch = state.returnCatchup.batch!;
  assert.equal(batch.relationshipRefresh, true);
  assert.equal(batch.opportunityLimit, 2);
  assert(batch.opportunities!.length <= 1, "the final write reserves part of Quiet's existing allowance");
  batch.status = "running";
  for (const record of batch.records!) {
    reserveEventAttempt(state, record.opportunityId, batch.budgetDate, returned.getTime(), batch.id);
    record.status = "settled";
  }
  const afterHistory = "Mara appreciated being asked about her craft.";
  for (const [id, text, witnesses] of [
    ["settled-history", afterHistory, ["mara"]],
    ["private-player-input", "PLAYER ONLY SENTINEL", ["player"]],
  ] as const)
    retainNativeFact(
      state,
      { id, kind: "initialization", targetId: id, revision: 1, text, witnesses: [...witnesses] },
      returned.toISOString(),
      { about: ["player"] },
    );
  assert(appendReturnRelationshipRefresh(state, batch));
  assert(!appendReturnRelationshipRefresh(state, batch));
  const final = batch.opportunities!.at(-1)!;
  assert.equal(final.kind, "relationship");
  assert.deepEqual(final.actorIds, ["mara"]);
  assert.equal(coerceVillageState(state).returnCatchup!.batch!.opportunities!.at(-1)!.kind, "relationship");
  await f.service.queueReturnOpportunity(batch.id, final, capture);
  const input = f.queued.at(-1).input;
  assert.equal(input.context.narration.historical, undefined);
  assert.equal(input.catchup.batchId, batch.id);
  const line = "I liked how curious you were.";
  f.payload({
    keep: [
      {
        owner: "mara",
        answer: [line],
      },
    ],
  });
  reserveEventAttempt(state, "paid-final", batch.budgetDate, returned.getTime(), batch.id);
  const result = await f.service.handler.generate(input);
  const prompt = JSON.stringify(f.calls[0]);
  assert(prompt.includes(afterHistory), "capture uses post-history continuity");
  assert(!prompt.includes("PLAYER ONLY SENTINEL"));
  assert(!prompt.includes('"gmPrivateInput"'));
  const stale = structuredClone(state);
  stale.villagers[0].cardSnapshot.name = "Changed identity";
  f.service.handler.apply(stale, input, result, { retrying: false });
  assert.deepEqual(stale.returnCatchup!.batch!.records!.at(-1)!.outcome, { relationshipBlurbs: 0 });
  f.service.handler.apply(state, input, result, { retrying: false });
  f.service.handler.apply(state, input, result, { retrying: false });
  assert.equal(f.calls.length, 1);
  assert.deepEqual(state.returnCatchup!.batch!.records!.at(-1)!.outcome, { relationshipBlurbs: 1 });
  assert.equal(state.episodes.records.at(-1)?.segments.length, 0);
  assert.equal(state.episodes.records.at(-1)?.opportunity?.kind, "relationship");
  const profiles = continuityRelationships(coerceVillageState(state), returned.toISOString());
  assert.equal(profiles[0].scores[0].answer, line);
  assert.equal(profiles[0].scores[0].score, 0);
  assert.equal(profiles[1].scores[0].answer, undefined);
});

await runCase("resident-planning/protected-context", async () => {
  const f = fixture(),
    secret = "FORGOTTEN CIRCUMSTANCE SENTINEL",
    corrected = "The village is peaceful.",
    holders = ["player", "mara", "leo"].map((id) => continuityActor(f.state, id)!);
  seedFoundingCircumstances(
    f.state,
    readFoundingCircumstances([{ scope: "village", summary: secret }], [], f.at),
    holders.map((row) => row.id),
    f.at,
  );
  const record = f.state.continuity.records.at(-1)!,
    heads = Object.fromEntries(
      holders.map((holder) => [continuityHolderKey(holder), record.heads[continuityHolderKey(holder)].revision]),
    );
  f.state.continuity = protectContinuity(
    f.state.continuity,
    { id: record.id, recordRevision: record.revision, heads },
    holders,
    "correct-circumstance",
    f.at,
    { text: corrected },
  );
  for (const resident of f.state.villagers)
    for (const activity of resident.agenda!.routineProfile!.activities)
      activity.activity = "FORGOTTEN ROUTINE SENTINEL";
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  f.payload({});
  await f.service.handler.generate(input);
  const packet = JSON.parse(f.calls[0][1].content);
  assert(packet.continuity.protections.some((row: { id: string }) => row.id === record.id));
  const prompt = String(f.calls[0][0].content) + JSON.stringify(packet);
  assert(!prompt.includes(secret), "the model receives none of the protected old wording");
  assert(!prompt.includes("FORGOTTEN ROUTINE SENTINEL"));
  assert(prompt.includes(corrected), "canonical corrected circumstances are required common context");
  assert.equal(
    f.state.narrative!.situations[0].summary,
    secret,
    "administrative continuity edits preserve native mechanics",
  );
  for (const onlyUnrelated of [false, true]) {
    const next = fixture();
    if (onlyUnrelated) {
      const outside = structuredClone(next.state.villagers[0]);
      outside.characterId = "outside";
      outside.cardSnapshot = { ...outside.cardSnapshot, id: "outside", name: "Outside" };
      outside.agenda = null;
      next.state.villagers.push(outside);
    }
    const ids = onlyUnrelated ? ["outside"] : ["player", "mara", "leo"],
      situations = readFoundingCircumstances([{ scope: "village", summary: secret }], [], next.at);
    seedFoundingCircumstances(next.state, situations, ids, next.at);
    if (!onlyUnrelated) {
      const row = next.state.continuity.records.at(-1)!,
        owners = ids.map((id) => continuityActor(next.state, id)!);
      next.state.continuity = protectContinuity(
        next.state.continuity,
        {
          id: row.id,
          recordRevision: row.revision,
          heads: Object.fromEntries(
            owners.map((owner) => [continuityHolderKey(owner), row.heads[continuityHolderKey(owner)].revision]),
          ),
        },
        owners,
        "forget-all",
        next.at,
        { forget: true },
      );
    }
    const mail = captureContinuityContext(next.state, ["player", "mara"], "An unrelated greeting", next.at);
    assert(
      !JSON.stringify(mail.prompt.entries).includes(secret),
      "unavailable circumstances neither block shared mail capture nor become learned context",
    );
    await next.service.reconcile(next.now);
    await next.service.handler.generate(next.queued[0].input);
    assert.equal(
      next.calls.length,
      1,
      "all-holder Forget and unrelated-holder-only facts do not block ordinary new opportunities",
    );
  }
});

await runCase("resident-planning/live-scene", async () => {
  function scene(f: ReturnType<typeof fixture>, zoneId: string, startedAt = f.at) {
    return zoneEventScene(
      coerceSession({
        version: 5,
        id: "active-scene",
        placeId: "square",
        placeName: "Square",
        villageSeed: f.state.seed,
        zoneId,
        sceneRevision: 1,
        startedAt,
        lastActivityAt: startedAt,
        status: "active",
        activeIds: ["mara", "leo"],
        participants: ["mara", "leo"].map((characterId) => ({ characterId, name: characterId, doing: "Free time" })),
        sceneAttendance: {
          capturedAt: startedAt,
          layout: captureSceneLayout(f.state.venues[0]),
          occupants: ["mara", "leo"].map((characterId) => ({
            characterId,
            name: characterId,
            doing: "Free time",
            zoneId: f.zone,
          })),
        },
      }),
      f.state.venues[0],
    );
  }
  const local = fixture();
  local.scene(scene(local, local.zone));
  await local.service.reconcile(local.now);
  assert.equal(local.queued.length, 0, "same-zone active local cast is not an absent-player opportunity");
  const queued = fixture();
  await queued.service.reconcile(queued.now);
  queued.scene(scene(queued, queued.zone));
  await assert.rejects(queued.service.handler.generate(queued.queued[0].input), /live Scene/);
  assert.equal(queued.calls.length, 0);
  const remote = fixture();
  remote.scene(scene(remote, "exterior"));
  await remote.service.reconcile(remote.now);
  assert.equal(
    remote.queued[0].input.context.narration.opportunity.kind,
    "encounter",
    "ordinary offscreen dialogue in another actual Zone stays separate",
  );
  const later = fixture();
  await later.service.reconcile(later.now);
  later.scene(scene(later, later.zone, new Date(later.now.getTime() + 60000).toISOString()));
  await later.service.handler.generate(later.queued[0].input);
  assert.equal(later.calls.length, 1, "a later arrival cannot change the earlier admitted audience");
});

await runCase("resident-planning/mail-initiative", async () => {
  const f = fixture(new Date(Date.now() - 120000)),
    mara = continuityActor(f.state, "mara")!,
    leo = continuityActor(f.state, "leo")!;
  for (let index = 0; index < 20; index++)
    retainNativeFact(
      f.state,
      {
        id: "motive-" + index,
        kind: "initialization",
        targetId: "mara",
        revision: 1,
        text: "Mara wants a new studio theme " + index + ". " + "A detailed personal intention. ".repeat(65),
        witnesses: ["mara"],
      },
      f.at,
      { class: "desire", owner: mara },
    );
  retainNativeFact(
    f.state,
    {
      id: "leo-motive",
      kind: "initialization",
      targetId: "leo",
      revision: 1,
      text: "Leo wants a quiet afternoon.",
      witnesses: ["leo"],
    },
    f.at,
    { class: "desire", owner: leo },
  );
  await f.service.reconcile(f.now);
  const first = f.queued[0].input,
    offered = first.context.narration.context.offered.find((row: any) => row.holder.id === "mara").ids;
  assert(offered.length > 0 && offered.length < 20, "the actual bounded capture leaves some motives for later");
  f.payload({ mail: { senderId: "mara", text: "Dear friend, how have you been? — Mara" } });
  const result = await f.service.handler.generate(first);
  f.service.handler.apply(f.state, first, result, { retrying: false });
  const written = f.state.episodes.records.at(-1)!;
  assert.deepEqual(
    written.offered,
    [{ holder: mara, ids: offered }],
    "only the actual writer advances fitted initiative",
  );
  Object.assign(f.state, coerceVillageState(JSON.parse(JSON.stringify(f.state))));
  await f.service.reconcile(new Date(f.now.getTime() + 60000));
  assert.equal(f.queued.length, 1, "A settled shared visit is not repurchased on the next refresh");
  await f.service.reconcile(new Date(f.now.getTime() + 86_400_000));
  const second = f.queued[1].input.context.narration.context.offered.find((row: any) => row.holder.id === "mara").ids;
  assert(
    second.some((id: string) => !offered.includes(id)),
    "accepted mail rotates bounded motive coverage after cold reopen",
  );
});

await runCase("resident-planning/delayed-meeting", async () => {
  const source = new Date(Date.now() - 3 * 3600000);
  source.setUTCMinutes(0, 0, 0);
  const f = fixture(source);
  // This case tests delayed meeting recovery, without unrelated avoidance destinations in the candidate pool.
  f.state.venues = f.state.venues.filter((venue) => venue.id === "square");
  for (const resident of f.state.villagers)
    resident.agenda!.activeDay = {
      dateKey: source.toISOString().slice(0, 10),
      weekday: new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(source),
      scheduleInformed: false,
      blocks: resident.agenda!.day,
    };
  const local = new ZonedDate(source, "UTC"),
    plan = socialPlanCandidates(f.state, local).find((row) => row.kind === "meeting")!;
  assert(plan);
  acceptSocialPlan(f.state, [plan], plan.id, local);
  const at = new Date(source);
  at.setUTCHours(Math.floor(plan.startMinute / 60), (plan.startMinute % 60) + 1, 0, 0);
  await f.service.reconcile(at, true);
  const input = f.queued[0].input;
  f.payload(f.encounter(input));
  const result = await f.service.handler.generate(input);
  const releaseClock = configureVillageClock({
    now: () => new Date(Date.parse(input.context.narration.context.at) + 3600000),
    observe: async () => null,
  });
  try {
    f.service.handler.apply(f.state, input, result, { retrying: false });
  } finally {
    releaseClock();
  }
  assert.equal(
    f.state.residentPlans.plans.find((row) => row.id === plan.id)!.status,
    "completed",
    "provider delay beyond an unchanged meeting interval does not erase its captured event",
  );
  assert.equal(f.calls.length, 1);
});

await runCase("resident-planning/strict-input", async () => {
  const f = fixture(),
    home = homeFixture("home", "residence"),
    secret = "REMOTE_ROOM_SENTINEL_774";
  home.zones!.find((zone) => zone.kind === "public")!.description = secret;
  home.residentIds = ["mara"];

  home.occupancy.residentCharacterId = "mara";
  home.access!.managerIds = ["mara"];
  f.state.venues.push(home);
  f.state.venues[0].access!.managerIds = ["mara"];
  f.state.venues[0].zones!.find((zone) => zone.id === f.zone)!.access!.managerIds = ["mara"];
  requestResidenceMove(f.state, "leo", "home", "villager", "", "private-home-request", f.now);
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  assert.throws(() => readResidentPlanningInput({ ...input, admitted: { wishes: [] } }));
  f.payload({ ...f.encounter(input), meaning: { wishChanges: [] } });
  await assert.rejects(f.service.handler.generate(input));
  assert.equal(f.calls.length, 1);
  assert.equal(f.state.planningUsage.count, 0);
  assert(!JSON.stringify(f.calls[0]).includes(secret), "valid native scopes do not reveal remote room contents");
  for (const field of [
    "access-zone",
    "access-policy",
    "residence-zone",
    "duplicate-manager",
    "offstage-manager",
    "unrelated-request",
  ]) {
    const corrupt = structuredClone(input),
      capture = corrupt.context.narration;
    if (field === "access-zone") capture.access[0].authorities[0].zones[0].description = secret;
    if (field === "access-policy") capture.access[0].authorities[0].zones[0].policy.description = secret;
    if (field === "residence-zone") capture.residence.homes[0].sleepZones[0].description = secret;
    if (field === "duplicate-manager") capture.access[0].authorities[0].zones[0].policy.managerIds = ["mara", "mara"];
    if (field === "offstage-manager") capture.access[0].authorities[0].actorId = "unrelated";
    if (field === "unrelated-request") {
      capture.residence.requests[0].person = "unrelated";
      capture.residence.requests[0].requiredIds = ["unrelated"];
    }
    assert.throws(() => readResidentPlanningInput(corrupt), undefined, field);
    await assert.rejects(f.service.handler.generate(corrupt));
    assert.equal(f.calls.length, 1, "invalid stored scope is rejected before another provider admission");
    assert(!narrationAccessPrompt(capture.access).includes(secret));
    assert(!narrationResidencePrompt(capture.residence).includes(secret));
  }
});

await runCase("resident-planning/background-recovery", async () => {
  const f = fixture(),
    storage = sceneHistoryFixture(),
    repository = createVillageRepository(() => storage.gate.documents);
  let failPages = false;
  f.state.venues[0].access!.managerIds = ["mara"];
  f.state.venues[0].zones!.find((zone) => zone.id === f.zone)!.access!.managerIds = ["mara"];
  const create = storage.documents.create;
  storage.documents.create = async (input: any) => {
    if (failPages && input.kind === "memory-page") throw Error("injected native page failure");
    return create(input);
  };
  try {
    await repository.mutateAuthority((state) => Object.assign(state, f.state), { memories: true });
    Object.assign(f.state, await repository.readAuthority({ memories: true }));
    await f.service.reconcile(f.now);
    const work = f.queued[0];
    const response = f.encounter(work.input);
    response.encounter.lines[0].text = "Leo, you have standing permission to use this room.";
    f.payload({
      ...response,
      commands: [
        {
          id: "grant",
          type: "permission.grant",
          by: "mara",
          visitor: "leo",
          venue: "square",
          zone: f.zone,
          at: "hello",
          source: ["hello"],
        },
      ],
      requires: ["grant"],
    });
    const worker = createBackgroundWork({
      villagesDocuments: () => storage.gate.documents,
      villagesLogger: () => ({ warn() {}, info() {}, error() {} }),
      readVillageAuthority: (options: any) => repository.readAuthority(options),
      mutateVillageAuthority: (update: any, options: any) => {
        assert.equal(options.memories, true);
        return repository.mutateAuthority(update, options);
      },
      readVillageState: () => {
        throw Error("native planner must use raw authority");
      },
      mutateVillageState: () => {
        throw Error("native planner must publish in its raw root CAS");
      },
      withUsagePurpose: (_purpose: string, run: any) => run(),
      measurePipeline: (_name: string, _facts: any, run: any) => run(),
      runtimeDebug() {},
      backgroundCalls: f.background.backgroundCalls,
      withCurrentJobWrite: (run: any) => repository.withAuthorityLock!(run),
      handlers: [["resident-planning", f.service.handler]],
    } as any);
    await worker.villageBackgroundPresence("planner-test", true);
    failPages = true;
    await worker.queueBackgroundJob(work);
    await worker.settleBackgroundWork();
    const failed = (await worker.backgroundWorkSummaries())[0];
    assert.equal(failed.status, "failed");
    assert.equal(failed.requests, 1);
    assert.equal(f.calls.length, 1);
    assert(
      [...storage.rows.values()].some((row) => row.kind === "background-work" && row.data.hasResult),
      "the actual worker retains its purchased native result before page failure",
    );
    assert.equal((await repository.readAuthority({ memories: true })).planningUsage.count, 0);
    assert.equal(
      (await repository.readAuthority({ memories: true })).venues[0].access!.permissions.length,
      0,
      "a failed history write cannot publish an unaccepted native grant",
    );
    failPages = false;
    await worker.retryBackgroundJob(failed.id, failed.attempt, "retry-native", failed.instanceId);
    await worker.settleBackgroundWork();
    const completed = (await worker.backgroundWorkSummaries())[0],
      accepted = await repository.readAuthority({ memories: true });
    assert.equal(completed.status, "completed");
    assert.equal(accepted.planningUsage.count, 1);
    assert.equal(accepted.venues[0].access!.permissions.length, 1);
    assert.equal(accepted.venues[0].access!.permissions[0].sceneId, null);
    assert(
      ![...storage.rows.values()].some((row) => row.kind === "venue-visit"),
      "actual background native acceptance never creates a fake Scene",
    );
    assert(
      accepted.episodes.records.some((row) => row.opportunity?.id === work.input.context.narration.opportunity.id),
    );
    assert.equal(f.calls.length, 1, "page recovery reuses the saved result with zero further requests");
    await repository.mutateAuthority((state) => {
      state.processedActionIds = [];
      state.villagers[0].incarnation = "replacement";
    });
    await worker.queueBackgroundJob(work);
    await worker.settleBackgroundWork();
    assert.equal((await repository.readAuthority({ memories: true })).planningUsage.count, 1);
    assert.equal(
      f.calls.length,
      1,
      "durable background acceptance wins over bounded action-ID eviction and later identity changes",
    );
  } finally {
    storage.release();
  }
});

await runCase("resident-planning/protected-initiative", async () => {
  const noon = new Date("2026-10-15T12:00:00Z");
  const { state } = fixture(noon);
  state.backgroundPace = "balanced";
  state.villageLife = { mode: "continuous", requestLimit: 12, returnLimit: 4 };
  const third = structuredClone(state.villagers[0]!);
  third.characterId = "third";
  state.villagers.push(third);
  const block = third.agenda!.day[0]!;
  third.agenda!.activeDay = {
    dateKey: "2026-10-15",
    weekday: "Thursday",
    scheduleInformed: false,
    blocks: [
      { ...block, flexible: false, purpose: "work", activity: "Work", endMinute: 1020 },
      { ...block, startMinute: 1020 },
    ],
  };
  state.eventAttempts = {
    attempts: [],
    lastAttemptAt: "",
    highWaterDate: "",
    decisions: state.villagers.map((r) => ({
      at: "2026-10-14T12:00:00Z",
      kind: "Free time",
      people: [r.characterId],
      result: "Planned a personal outing",
      invitationOffered: r !== third,
      historical: false,
      updates: 0,
    })),
  };
  assert.equal(
    optionalPlanningReviews(state, noon),
    2,
    "Protect a later turn and reply even when catch-up may spend several reviews",
  );
  state.eventAttempts.attempts = [1, 2].map((i) => ({ id: "paid" + i, at: noon.toISOString(), date: "2026-10-15" }));
  const pick = (minute: number) => {
    const at = new Date(noon);
    at.setUTCMinutes(minute - 720);
    return residentPlanningOpportunity(
      state,
      { instant: at.toISOString(), timeZone: "UTC", minuteOfDay: minute } as any,
      at.toISOString(),
    );
  };
  assert.equal(optionalPlanningReviews(state, noon), 0);
  assert.equal(pick(720), null, "A morning encounter cannot consume the remaining two reviews");
  assert.deepEqual(pick(1020)?.actorIds, ["third"]);
  third.agenda = null;
  assert.deepEqual(
    pick(720)?.actorIds,
    ["mara"],
    "If the priority resident becomes unavailable the next one can act immediately",
  );
  state.eventAttempts.decisions = [];
  assert.equal(pick(720)?.kind, "encounter", "With no recent imbalance a shared encounter still gets a chance");
});
await runCase("resident-planning/initiative", async () => {
  await verifyInitiative(false);
  await verifyInitiative(true);
});
async function verifyInitiative(simulation: boolean) {
  const step = simulation ? "step" : undefined;
  const source = new Date("2026-10-15T12:00:00Z");
  const f = fixture(source);
  for (const r of f.state.villagers) {
    const id = r.characterId;
    retainNativeFact(
      f.state,
      {
        id: "private-aim-" + id,
        kind: "initialization",
        targetId: id,
        revision: 1,
        text: "A private ambition of " + id,
        witnesses: [id],
      },
      f.at,
      { class: "desire", owner: continuityActor(f.state, id)! },
    );
  }
  const starter = {
    day: [
      {
        startMinute: 0,
        endMinute: 1440,
        venueId: "",
        purpose: "unplanned",
        activity: "Taking care of their own affairs",
      },
    ],
    generatedAt: "",
    personalizationFailure: "unavailable",
    reservations: [
      {
        id: "night",
        source: "work",
        replaces: "flexible",
        dateKey: "2026-10-15",
        startMinute: 60,
        endMinute: 120,
        activity: "Night shift",
        venueId: "square",
      },
    ],
  } as any;
  starter.activeDay = { dateKey: "2026-10-15", weekday: "Thursday", blocks: [{ ...starter.day[0], flexible: true }] };
  const blocks = agendaBlocksFor(starter, source);
  assert.deepEqual(
    blocks.slice(0, 3).map((b) => [b.startMinute, b.endMinute, b.purpose]),
    [
      [0, 60, "rest"],
      [60, 120, "work"],
      [120, 420, "rest"],
    ],
  );
  assert.equal(agendaBlocksFor(starter, source, "original-starter")[0]!.purpose, "unplanned");
  if (simulation) {
    f.state.backgroundPace = "off";
    f.state.residentPlans.selectedDate = "2026-10-15";
    f.state.eventAttempts = {
      attempts: [],
      lastAttemptAt: "",
      highWaterDate: "",
      simulation: {
        id: "step",
        actionId: "step",
        steps: 336,
        step: 1,
        limit: 64,
        used: 0,
        pace: "balanced",
        advancedAt: Date.now(),
      },
    };
    await f.service.reconcile(source);
    assert.equal(f.queued.length, 0, "Normal Off cannot borrow the DEBUG Pace");
  } else f.state.villageLife = { mode: "continuous", requestLimit: 4, returnLimit: 2 };
  const other = f.state.venues.find(
    (venue) => venue.id !== "square" && venue.zones?.some((z) => z.kind !== "exterior"),
  )!;
  const second = f.state.villagers[1]!.agenda!.day[0]!;
  second.venueId = other.id;
  second.zoneId = other.zones!.find((z) => z.kind !== "exterior")!.id;
  for (const resident of f.state.villagers)
    resident.agenda!.activeDay = {
      dateKey: "2026-10-15",
      weekday: "Thursday",
      scheduleInformed: false,
      blocks: resident.agenda!.day,
    };
  let now = source;
  const release = configureVillageClock({ now: () => now, observe: async () => null });
  try {
    let first = true;
    if (simulation)
      f.model.fitContext = (messages: unknown[], options: unknown) => {
        const estimate = first ? 16001 : 3000;
        first = false;
        return { messages, ...(options as object), estimatedTokensBefore: estimate };
      };
    await f.service.reconcile(now, false, step);
    assert.equal(
      !!f.queued[0]?.input.reducedRecall,
      simulation,
      "An oversized estimate retries with less optional recall.",
    );
    assert.equal(f.queued[0]?.simulationStep, step);
    const input = readResidentPlanningInput(f.queued[0].input);
    const { opportunity } = input.context.narration;
    assert.match(opportunity.id, /^initiative-/);
    assert.equal(opportunity.venueId, "");
    assert.equal(input.context.plans.length > 0, true);
    const [by] = opportunity.actorIds;
    const offered = input.context.plans.find((p) => p.kind === "meeting")!;
    const to = offered.actors.find((a) => a.id !== by)!.id;
    assert.deepEqual(
      input.context.narration.context.actors.map((a) => a.id),
      [by],
    );
    assert.deepEqual(
      input.context.residents.map((r) => r.characterId),
      [by],
    );
    assert.equal(input.context.personal?.reply, undefined);
    const invitation = { by, to, offer: input.context.plans[0]!.id, answer: "accept" };
    assert.throws(() => readResidentPlanningProposal({ invitation: { ...invitation, to: by } }, input.context));
    assert.throws(() =>
      readResidentPlanningProposal({ invitation: { ...invitation, offer: "invented" } }, input.context),
    );
    assert.throws(() =>
      readResidentPlanningProposal({ invitation: { ...invitation, answer: "counter" } }, input.context),
    );
    assert.throws(() => readResidentPlanningProposal({ invitation, ...f.encounter(input) }, input.context));
    const simple = {
      invite: input.context.personal!.choices.find((c) => c.id === offered.id)!.option,
      activity: "Fly a kite",
      why: "I am secretly practising for the contest.",
      pursue: "W1",
      flexible: true,
    };
    const opts = { retrying: false, simulation, simulationId: step };
    const packetBefore = JSON.parse(String(buildResidentPlanningMessages(input.context)[1].content));
    const aim = packetBefore.activeWishes[0].id;
    assert.equal(packetBefore.activeWishes.length, 1);
    assert.throws(() => readResidentPlanningProposal({ ...simple, pursue: "other-owner" }, input.context));
    const choice = packetBefore.options.find((o: any) => o.option === simple.invite);
    assert(choice.alternative, "a sender can offer the other time");
    const fixed = readResidentPlanningProposal({ ...simple, flexible: false }, input.context).intent!;
    assert(!("alternative" in fixed));
    assert.throws(() =>
      readResidentPlanningProposal(
        { thought: "A future plan.", wish: true, replace: "W1", retire: "fulfilled" },
        input.context,
      ),
    );
    for (const retire of [undefined, "withdrawn"]) {
      f.payload({ thought: "I want to win the contest.", wish: true, replace: "W1", retire });
      const copy = structuredClone(f.state);
      f.service.handler.apply(copy, input, await f.service.handler.generate(input), opts);
      const version = coerceVillageState(structuredClone(copy)).continuity.versions.at(-1)!;
      assert.equal(version.rootId, aim);
      assert.equal(version.closed?.reason, retire);
      assert.equal(version.text, "I want to win the contest.");
    }
    assert.throws(() => readResidentPlanningProposal({ offer: invitation.offer, answer: "accept" }, input.context));
    assert.throws(() => readResidentPlanningProposal({ ...simple, alternative: simple.invite }, input.context));
    assert.throws(() => readResidentPlanningProposal({ answer: "accept" }, input.context));
    const solo = input.context.plans.find((p) => p.personal)!;
    assert.equal(
      readResidentPlanningProposal({ visit: solo.id, activity: "I will sketch." }, input.context).planId,
      solo.id,
    );
    assert.throws(() => readResidentPlanningProposal({ ...simple, invite: solo.id }, input.context));
    assert.throws(() => readResidentPlanningProposal({ ...simple, to: by }, input.context));
    assert.throws(() => readResidentPlanningProposal({ ...simple, thought: "Only me." }, input.context));
    assert.throws(() => readResidentPlanningProposal({ keep: [{ source: ["reflection"] }] }, input.context));
    const wish = readResidentPlanningProposal({ thought: "I want to make a kite.", wish: true }, input.context);
    assert.equal(wish.reflection?.actorId, by);
    assert.deepEqual(wish.keep, [
      { for: [by], owner: by, text: wish.reflection?.text, source: ["reflection"], class: "desire" },
    ]);
    assert.deepEqual(readResidentPlanningProposal({ thought: "I like tea." }, input.context).intent, {});
    const project = { visit: solo.id, activity: "I will draw a bird.", wish: "I want to draw every bird in town." };
    f.payload(project);
    const personal = await f.service.handler.generate(input);
    const side = structuredClone(f.state);
    f.service.handler.apply(side, input, personal, { retrying: false, simulation, simulationId: step });
    assert.equal(side.continuity.versions.at(-1)?.class, "desire");
    assert.equal(side.continuity.records.at(-1)?.owner?.id, by);
    const forgotten = structuredClone(side);
    const record = forgotten.continuity.records.at(-1)!;
    const holder = record.owner!;
    const key = continuityHolderKey(holder);
    forgotten.continuity = protectContinuity(
      forgotten.continuity,
      { id: record.id, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } },
      [holder],
      "remove-aim",
      now.toISOString(),
      { forget: true },
    );
    assert(!JSON.stringify(weeklyPlanner(forgotten, "2026-10-15")).includes(project.wish));
    assert.equal(weeklyPlanner(side, "2026-10-15").activity?.[by!]!.developments, 1);
    f.payload(simple);
    const result = await f.service.handler.generate(input);
    f.service.handler.apply(f.state, input, result, { retrying: false, simulation, simulationId: step });
    assert.equal(f.state.eventAttempts?.decisions?.at(-1)?.simulationId, step);
    assert.equal(f.state.residentPlans.plans.length, 0, "Invitation alone cannot reserve a meeting");
    assert.equal(coerceVillageState(structuredClone(f.state)).residentPlans.invitations?.length, 1);
    const motive = f.state.continuity.versions.find((v) => v.text === simple.why)!;
    assert.equal(motive.parentId, aim);
    assert.equal(motive.class, "motivation");
    assert.equal(
      f.views(to).some((v) => v.version.text === simple.why),
      false,
    );
    assert.equal(
      f.views("player").some((v) => v.version.text === simple.why),
      false,
    );
    now = new Date(source.getTime() + 30 * 60000);
    await f.service.reconcile(now, false, step);
    const replyInput = readResidentPlanningInput(f.queued.at(-1).input);
    assert.equal(replyInput.context.personal?.reply?.to, to);
    const packet = JSON.parse(String(buildResidentPlanningMessages(replyInput.context)[1].content));
    assert.equal(packet.resident.characterId, to);
    assert.deepEqual(
      replyInput.context.narration.context.actors.map((a) => a.id),
      [to],
    );
    assert.equal(packet.invitation.purpose, "Fly a kite");
    assert(!JSON.stringify(packet).includes(simple.why));
    assert(!JSON.stringify(packet).includes(aim));
    assert.equal(packet.options.length, 2);
    assert.equal(packet.options[0].place, packet.options[1].place);
    assert.notEqual(packet.options[0].from, packet.options[1].from);
    for (const answer of ["decline", "alternative"]) {
      const why = "I need the earlier hour for myself.";
      f.payload({ answer, why });
      const copy = structuredClone(f.state);
      f.service.handler.apply(copy, replyInput, await f.service.handler.generate(replyInput), opts);
      const again = coerceVillageState(structuredClone(copy));
      assert.equal(
        again.residentPlans.plans.at(-1)?.id,
        answer === "decline" ? undefined : replyInput.context.plans[1].id,
      );
      const decision = weeklyPlanner(again, "2026-10-15").events.find((e) =>
        e.memories.some((m) => m.text === why && m.owner === to),
      );
      assert(decision);
      assert.deepEqual(decision.people, [by, to]);
      assert(!decision.facts.join("").includes(why));
      assert(!JSON.stringify(captureContinuityContext(again, [by!], "invite", now.toISOString()).prompt).includes(why));
    }
    assert.throws(() => readResidentPlanningProposal(simple, replyInput.context));
    assert.equal(readResidentPlanningProposal({ answer: "decline" }, replyInput.context).invitation?.answer, "decline");
    f.payload({ answer: "accept" });
    const answer = await f.service.handler.generate(replyInput);
    const stale = structuredClone(f.state);
    stale.villagers.find((v) => v.characterId === by)!.incarnation += "-returned";
    assert.throws(() =>
      f.service.handler.apply(stale, replyInput, answer, { retrying: false, simulation, simulationId: step }),
    );
    const previous = now;
    now = new Date(replyInput.context.plans[0]!.dateKey + "T00:00:00Z");
    now.setUTCHours(0, replyInput.context.plans[0]!.startMinute);
    await assert.rejects(f.service.handler.generate(replyInput), /offered times changed/);
    now = previous;
    const missing = structuredClone(f.state);
    delete missing.residentPlans.invitations;
    assert.throws(() =>
      f.service.handler.apply(missing, replyInput, answer, { retrying: false, simulation, simulationId: step }),
    );
    f.service.handler.apply(f.state, replyInput, answer, { retrying: false, simulation, simulationId: step });
    assert.equal(f.state.residentPlans.invitations?.length, 0);
    const plan = f.state.residentPlans.plans.at(-1)!;
    assert.equal(plan.status, "planned");
    assert.equal(plan.followThrough, true);
    const committed = structuredClone(f.state);
    committed.villageLife = { mode: "continuous", requestLimit: 12, returnLimit: 2 };
    committed.backgroundPace = "balanced";
    committed.villagers.push({ ...committed.villagers[0]!, characterId: "third" });
    committed.eventAttempts!.attempts = [{ date: plan.dateKey }, { date: plan.dateKey }] as any;
    assert.equal(
      freePlanningReviews(committed, new Date(plan.dateKey + "T00:00:00Z")).free,
      1,
      "Reserve one remaining review for meeting follow-through",
    );
    assert.equal(
      f.views("player").some((row) => JSON.stringify(row).includes("privately invited")),
      false,
    );
    assert.equal(plan.dateKey, simulation ? "2026-10-16" : "2026-10-15");
    if (simulation) {
      assert.equal(freePlanningReviews(committed, source).futureFree, 1);
      const copy = structuredClone(f.state);
      const record = arrangementRepairRecords(copy).find((row) => row.id.includes(plan.id))!;
      const repair = () =>
        applyArrangementRepair(
          copy,
          record,
          { operationId: "test", recordId: record.id, action: "apply", values: {}, knowers: [], expectedRecord: "" },
          source.toISOString(),
        );
      repair();
      const venue = copy.venues.find((v) => v.id === plan.venueId)!;
      venue.access = {
        ...venue.access,
        work: [
          {
            characterId: by!,
            days: ["Friday"],
            startMinute: plan.startMinute,
            endMinute: plan.endMinute,
            activity: "Work",
            zoneId: plan.zoneId,
            accessZoneIds: [],
          },
        ],
      } as any;
      assert.throws(repair, /available time/);
      assert.equal(coerceVillageState(structuredClone(f.state)).residentPlans.plans.at(-1)?.id, plan.id);
    }
    now = new Date(plan.dateKey + "T00:00:00Z");
    now.setUTCHours(0, plan.startMinute + 1);
    f.state.simulatedThrough = now.toISOString();
    await f.service.settleAttendance(now);
    assert.equal(f.state.residentPlans.plans.at(-1)!.status, "completed");
    const planner = weeklyPlanner(f.state, plan.dateKey);
    assert.equal(planner.activity?.[by!]!.opportunities, 1);
    assert.equal(planner.activity?.[to!]!.received, 1);
    const legacy = structuredClone(f.state);
    delete legacy.eventAttempts!.decisions![0].source;
    const old = weeklyPlanner(legacy, plan.dateKey);
    assert.equal(old.events.length, 3);
    assert(
      old.events.some((e) => e.kind === "invitation" && e.facts.some((fact) => fact.includes("privately invited"))),
    );
    assert.equal(planner.events.filter((e) => e.kind === "invitation").length, 2);
    assert.equal(planner.events.filter((e) => e.title === "Meeting completed").length, 1);
    assert(planner.events.some((e) => e.facts.some((fact) => fact.includes("privately invited"))));
    assert.equal(captureReturnContext(f.state, now).world.eventAttempts?.decisions, undefined);
    await f.service.reconcile(now, true, step);
    if (simulation) {
      assert.equal(f.state.backgroundPace, "off");
      assert.equal(f.state.villageLife, undefined);
      assert.equal(f.state.eventAttempts?.decisions?.at(-1)?.result, "Accepted the invitation");
    }
    assert.equal(f.queued.at(-1).input.context.narration.opportunity.id, plan.id + "-encounter");
    const due = f.queued.at(-1).input;
    assert.equal(due.context.bookedMeeting, true);
    assert.equal(JSON.parse(String(buildResidentPlanningMessages(due.context)[1].content)).immediateTravel, undefined);
    assert.throws(() =>
      readResidentPlanningProposal({ ...f.encounter(due), commands: [{ type: "venue.trip" }] }, due.context),
    );
    assert.throws(() => readResidentPlanningProposal({ mail: { senderId: "mara", text: "Hello!" } }, due.context));
    const oldMeeting = f.encounter(due).encounter;
    for (const ref of ["answer", "hello", "self", "inherited"]) {
      const owner = "mara";
      const replace = due.context.narration.context.prompt.entries.find(
        (e: any) => e.class === "desire" && e.owner === owner && e.for === owner,
      )!.id;
      f.payload({
        lines: [
          { ...oldMeeting.lines[0], text: "Did you like my kite?" },
          { ...oldMeeting.lines[1], text: "I loved how it danced in the wind." },
        ],
        keep: [
          ref === "inherited"
            ? { for: [owner], replace, retire: "fulfilled", source: ["self"], independent: true }
            : { class: "desire", owner, for: [owner], replace, retire: "fulfilled", source: [ref] },
        ],
      });
      const copy = structuredClone(f.state);
      f.service.handler.apply(copy, due, await f.service.handler.generate(due), opts);
      const after = coerceVillageState(structuredClone(copy));
      const goal = after.continuity.versions.findLast((v) => v.rootId === replace);
      assert.equal(goal?.closed?.reason, ref === "answer" ? "fulfilled" : undefined);
      assert.equal(weeklyPlanner(after, plan.dateKey).events.filter((e) => e.kind === "meeting").length, 1);
    }
    const privateReaction = "I felt drawn to his quiet honesty.";
    const wishText = "I want to fly a kite of my own design.";
    for (const romance of ["grows", "unwelcome", "fades", undefined]) {
      f.payload({
        lines: oldMeeting.lines,
        keep: [
          {
            for: ["mara"],
            about: ["leo"],
            source: ["answer"],
            text: privateReaction,
            ...(romance ? { relationship: { romance } } : {}),
          },
          { for: ["mara"], owner: "mara", class: "desire", text: wishText, source: ["self"] },
        ],
      });
      const copy = structuredClone(f.state);
      f.service.handler.apply(copy, due, await f.service.handler.generate(due), opts);
      const after = coerceVillageState(structuredClone(copy));
      const event = weeklyPlanner(after, plan.dateKey).events.find((e) => e.kind === "meeting")!;
      assert.equal(event.changes.length, romance === "grows" || romance === "unwelcome" ? 1 : 0);
      if (event.changes.length) {
        assert.deepEqual(event.changes[0], {
          kind: "Romantic interest",
          from: "mara",
          to: "leo",
          before: 0,
          after: romance === "grows" ? 1 : -1,
        });
      }
      const reaction = event.memories.find((m) => m.text === privateReaction)!;
      assert(reaction?.rootId);
      assert.equal(reaction.evidence, "Quiet, thank you.");
      const item = worldRepairRecords(after, true, "mara").find(
        (r) => r.id === JSON.stringify(["memory", reaction.rootId]),
      );
      assert.equal(item?.fields.find((f) => f.key === "witnessed" && f.readOnly)?.value, reaction.evidence);
      for (const actor of ["mara", "leo", "player"]) {
        const recall = JSON.stringify(
          captureContinuityContext(after, [actor], "next week", new Date(now.getTime() + 86400000).toISOString())
            .prompt,
        );
        for (const privateText of [privateReaction, wishText]) {
          assert.equal(recall.includes(privateText), actor === "mara", "only the owner remembers " + privateText);
          assert(!JSON.stringify(event.lines).includes(privateText));
        }
      }
    }
    assert.throws(() => readResidentPlanningProposal({ lines: oldMeeting.lines, encounter: oldMeeting }, due.context));
    assert.throws(() => readResidentPlanningProposal({ lines: oldMeeting.lines, opportunityId: "other" }, due.context));
    f.payload({
      lines: oldMeeting.lines,
      keep: [
        {
          id: "first",
          for: ["mara"],
          about: ["leo"],
          text: "She appreciated his honesty.",
          source: simulation ? "answer" : ["answer"],
          relationship: { with: "leo", warmth: { grows: 4 } },
        },
        {
          id: "second",
          for: "leo",
          owner: "leo",
          current: true,
          class: "perspective",
          about: simulation ? "mara" : ["mara"],
          text: "Her interest made him want to talk again.",
          source: ["hello", "answer"],
          relationship: { impact: "small-positive" },
        },
        {
          id: "third",
          for: ["mara", "leo"],
          about: ["mara", "leo"],
          class: "experience",
          source: ["hello", "answer"],
          text: "Unsupported summary.",
          evidence: [{ kind: "native" }],
        },
      ],
    });
    const reply = await f.service.handler.generate(due);
    const oldReply = structuredClone(reply) as any;
    oldReply.proposal.encounter = { ...oldMeeting, commands: [], keep: [], requires: [] };
    const oldState = structuredClone(f.state);
    f.service.handler.apply(oldState, due, oldReply, { retrying: false, simulation, simulationId: step });
    assert.equal(weeklyPlanner(oldState, plan.dateKey).events.flatMap((e) => e.changes).length, 2);
    for (const bad of ["command", "witness", "citation", "nested", "subjects"]) {
      const altered = structuredClone(reply) as any;
      if (bad === "command") altered.proposal.encounter.commands = [{ id: "wrong" }];
      if (bad === "nested") altered.proposal.encounter.keep = [{ id: "unverified" }];
      if (bad === "subjects") altered.proposal.keep[1].about = ["mara", "leo"];
      if (bad === "witness") altered.proposal.keep[2].for.push("player");
      if (bad === "citation") altered.proposal.keep[2].source = ["missing"];
      assert.throws(() =>
        f.service.handler.apply(structuredClone(f.state), due, altered, {
          retrying: false,
          simulation,
          simulationId: step,
        }),
      );
    }
    const mismatched = structuredClone(reply) as any;
    mismatched.proposal.keep[0].relationship.with = "mara";
    assert.throws(() =>
      f.service.handler.apply(structuredClone(f.state), due, mismatched, {
        retrying: false,
        simulation,
        simulationId: step,
      }),
    );
    const unsupported = structuredClone(reply) as any;
    unsupported.proposal.keep[0].source = ["hello"];
    const copy = structuredClone(f.state);
    f.service.handler.apply(copy, due, unsupported, { retrying: false, simulation, simulationId: step });
    assert.equal(
      weeklyPlanner(copy, plan.dateKey)
        .events.flatMap((e) => e.changes)
        .some((c) => c.from === "mara"),
      false,
      "A witness's own speech cannot earn Warmth toward another resident",
    );
    f.service.handler.apply(f.state, due, reply, { retrying: false, simulation, simulationId: step });
    const settled = weeklyPlanner(f.state, plan.dateKey);
    assert.deepEqual(
      settled.events
        .flatMap((e) => e.changes)
        .map((c) => [c.from, c.to, c.after - c.before])
        .sort(),
      [
        ["leo", "mara", 3],
        ["mara", "leo", 3],
      ],
    );
    assert(!JSON.stringify(settled).includes("Unsupported summary."));
    assert.equal(settled.events.length, 3, "Invitation, reply and attended conversation appear exactly once");
    assert.deepEqual(
      settled.events.find((e) => e.kind === "meeting")?.lines.map((l) => l.text),
      ["How was your afternoon?", "Quiet, thank you."],
    );
    const later = structuredClone(f.state);
    later.eventAttempts!.decisions = Array.from({ length: 160 }, (_, i) => ({
      kind: "routine",
      at: new Date(Date.UTC(2026, 9, 12 + (i % 7), 0, i)).toISOString(),
      people: ["mara"],
      result: "No change",
      historical: false,
      updates: 0,
    }));
    const week = weeklyPlanner(later, "2026-10-15");
    assert.equal(week.events.filter((e) => e.kind === "quiet").length, 160);
    assert.equal(new Set(week.events.map((e) => e.date)).size, 7);
    assert.throws(() => weeklyPlanner(later, "2026-02-30"));
  } finally {
    release();
  }
}
