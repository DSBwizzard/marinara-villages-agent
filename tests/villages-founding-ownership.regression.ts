import { venueFixture } from "./helpers/venues.fixture.js";
import assert from "node:assert/strict";
import { createActivationScope } from "../packages/villages/src/server/adapters/engine/activation-scope.js";
import { readEffectiveVillagerCard } from "../packages/villages/src/server/adapters/engine/catalog.js";
import { backgroundRevision } from "../packages/villages/src/server/domain/rules/background-revision.js";
import {
  coerceVillageState,
  defaultVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { unwrittenVillageAgenda } from "../packages/villages/src/server/domain/rules/agenda-plan.js";
import {
  completeFoundingTask,
  FOUNDING_AGENDA_SLOT,
  foundingCompletedIds,
  foundingSlot,
  foundingTaskRevision,
} from "../packages/villages/src/server/domain/rules/founding-tasks.js";
import { initialOpening } from "./helpers/venues.fixture.js";
import { routineVenues } from "../packages/villages/src/server/domain/rules/prompt-preset.js";
import {
  createFoundingPreparation,
  type FoundingPreparationPorts,
} from "../packages/villages/src/server/features/founding/preparation-service.js";
import {
  configureFoundingPreparation,
  foundingPreparationSnapshot,
  prepareFoundedVillage,
} from "../packages/villages/src/server/features/founding/preparation.js";

function deferred() {
  return Promise.withResolvers<void>();
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function until(ready: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (ready()) return;
    await tick();
  }
  throw new Error("Founding did not reach the expected checkpoint");
}
function fixture(name: string) {
  const stamp = new Date().toISOString();
  let state = coerceVillageState({
    ...defaultVillageState(),

    seed: "same-seed",
    name,
    setting: name,
    setupAt: stamp,
    foundedAt: stamp,
    foundingPreparation: { status: "pending", completedIds: [], currentId: "", error: "", venueDetailsSeeded: false },
    villagers: ["first", "second"].map((id) => ({
      letterFontId: "caveat",
      characterId: id,
      incarnation: "one",
      addedAt: stamp,
      cardSnapshot: { id, name: id, revision: 1, sourceStatus: "available", capturedAt: stamp },
    })),
    venues: [
      venueFixture({
        spaces: [{ id: "community", description: name, image: null }],
        id: "same-venue",
        name: "Hall",
        form: "Station",
        description: name,
        presentation: { mapId: "", image: null, x: null, y: null },
        occupancy: { playerHome: false, residentCharacterId: null, homeKind: null },
      }),
    ],
  });
  for (const resident of state.villagers) resident.agenda = unwrittenVillageAgenda();
  const gate = deferred(),
    entered = deferred();
  const calls: string[] = [],
    retries: string[] = [],
    stages: string[] = [];
  const jobs = new Map<string, any>();
  let fail = false;
  const seedRequests = 0;
  let preparationRequests = 0;
  let conflicts = 2;
  function finish(kind: "routine" | "wish", id: string, attempt = 2) {
    const revision = foundingTaskRevision(state, id, kind),
      slot = foundingSlot(kind, id);
    jobs.set(slot, {
      id: slot,
      instanceId: jobs.get(slot)?.instanceId ?? "40000000-0000-4000-8000-000000000000",
      kind: kind === "routine" ? "agenda" : "wish",
      subjectId: id,
      seed: state.seed,
      attempt,
      status: fail ? "interrupted" : "completed",
      error: fail ? "Unknown paid outcome" : "",
      input: { foundingContract: 1 },
      revision,
    });
    if (!fail) {
      if (kind === "routine") {
        const resident = state.villagers.find((row) => row.characterId === id)!;
        resident.agenda!.personalizationPending = false;
        resident.agenda!.generatedAt = stamp;
      }
      completeFoundingTask(state, id, kind, revision);
    }
  }
  function finishAgendas(ids: readonly string[], attempt = 1) {
    const members = ids.map((id) => {
      const task = state.foundingPreparation!.tasks![id]!.routine!;
      task.jobId = FOUNDING_AGENDA_SLOT;
      return { id, revision: task.revision };
    });
    jobs.set(FOUNDING_AGENDA_SLOT, {
      id: FOUNDING_AGENDA_SLOT,
      instanceId: "40000000-0000-4000-8000-000000000000",
      kind: "weekly-agenda",
      subjectId: "founding",
      seed: state.seed,
      attempt,
      status: fail ? "interrupted" : "completed",
      error: fail ? "Unknown paid outcome" : "",
      input: { foundingContract: 1, members },
      revision: backgroundRevision(members.map(({ id, revision }) => [id, revision])),
    });
    if (!fail) {
      for (const { id, revision } of members) {
        const agenda = state.villagers.find((resident) => resident.characterId === id)!.agenda!;
        agenda.personalizationPending = false;
        agenda.generatedAt = stamp;
        completeFoundingTask(state, id, "routine", revision);
      }
    }
  }
  const ports: FoundingPreparationPorts = {
    readVillageState: async () => structuredClone(state),
    mutateVillageState: async (mutator) => {
      if (conflicts-- > 0) mutator(structuredClone(state));
      const next = structuredClone(state);
      mutator(next);
      state = next;
      return structuredClone(state);
    },
    buildVillageSnapshot: async () =>
      ({ name: state.name, preparation: structuredClone(state.foundingPreparation) }) as any,
    villagesLogger: () => ({ debug() {}, info() {}, warn() {}, error() {}, debugOverride() {} }),
    reportFoundingProgress: async (seed, progress) => {
      assert.equal(seed, state.seed);
      assert.equal(state.foundingPreparation!.status, "pending");
      Object.assign(state.foundingPreparation!, progress);
      if (progress.stage) stages.push(progress.stage);
    },
    preparePrivateSpaces: async () => {
      preparationRequests++;
      entered.resolve();
      await gate.promise;
    },
    readFoundingResidentContext: async (id) =>
      ({
        sourceRevision: foundingTaskRevision(state, id, "routine"),
        card: readEffectiveVillagerCard(state.villagers.find((row) => row.characterId === id)!),
        venues: routineVenues(state.venues),
        circumstances: { worldRules: state.worldRules },
      }) as any,
    backgroundJobSnapshot: async (kind, id) =>
      structuredClone(
        jobs.get(
          kind === "weekly-agenda" ? FOUNDING_AGENDA_SLOT : foundingSlot(kind === "agenda" ? "routine" : "wish", id),
        ) ?? null,
      ),
    queueFoundingAgendas: async (ids, seed) => {
      assert.equal(seed, state.seed);
      calls.push(ids.join(","));
      finishAgendas(ids);
    },
    queueVillagerAgenda: async (id, finite) => {
      assert.equal(finite, true);
      calls.push(id);
      finish("routine", id);
    },
    queueFoundingWish: async (id) => {
      finish("wish", id);
    },
    settleBackgroundWork: async () => {},
    backgroundWorkSummaries: async () => structuredClone([...jobs.values()]),
    retryBackgroundJob: async (id, attempt, requestId, instanceId) => {
      const job = jobs.get(id);
      assert.equal(attempt, job.attempt);
      assert.equal(instanceId, job.instanceId);
      assert.ok(requestId);
      retries.push(id);
      if (job.kind === "weekly-agenda")
        finishAgendas(
          job.input.members.map(({ id }: { id: string }) => id),
          job.attempt + 1,
        );
      else finish(job.kind === "agenda" ? "routine" : "wish", job.subjectId, job.attempt + 1);
      return {} as any;
    },
  };
  const service = createFoundingPreparation(ports);
  return {
    service,
    jobs,
    finishAgendas,
    ports,
    state: () => state,
    calls,
    retries,
    stages,
    gate,
    entered,
    setFailure: (next: boolean) => {
      fail = next;
    },
    counts: () => ({ seedRequests, preparationRequests }),
  };
}
async function independentFounding() {
  {
    const old = fixture("Older group");
    old.gate.resolve();
    await old.service.prepareFoundedVillage();
    const world = old.state();
    world.founderIncarnations = world.villagers.map((p) => p.incarnation);
    for (const person of world.villagers) {
      person.agenda = unwrittenVillageAgenda();
      person.agenda.personalizationPending = false;
      world.foundingPreparation!.tasks![person.characterId].routine!.status = "failed";
    }
    old.setFailure(true);
    old.finishAgendas(["first", "second"]);
    const saved = old.jobs.get(FOUNDING_AGENDA_SLOT);
    saved.hasResult = true;
    const before = structuredClone(saved);
    const calls = old.calls.length;
    await assert.rejects(
      old.service.retryFoundedVillagePreparation({
        task: "routine",
        characterId: "first",
        expectedAttempt: world.foundingPreparation!.tasks!.first.routine!.attempt,
        actionId: "only-first",
      }),
      /saved group Agenda/,
    );
    assert.deepEqual(old.jobs.get(FOUNDING_AGENDA_SLOT), before);
    assert.equal(old.calls.length, calls);
    assert.equal(old.retries.length, 0);
    assert.equal(old.state().foundingPreparation?.status, "ready");
  }
  const a = fixture("A"),
    b = fixture("B");
  a.setFailure(true);
  const pendingA = a.service.prepareFoundedVillage();
  assert.equal(pendingA, a.service.prepareFoundedVillage(), "same owner returns its exact in-flight Promise");
  const pendingB = b.service.prepareFoundedVillage();
  assert.notEqual(pendingA, pendingB);
  try {
    await Promise.all([a.entered.promise, b.entered.promise]);
    b.gate.resolve();
    await pendingB;
    assert.equal(b.state().foundingPreparation?.status, "ready");
    assert.deepEqual(b.state().foundingPreparation?.completedIds, ["first", "second"]);
    assert.deepEqual(b.calls, ["first", "second"], "Founding requests each resident in order");
    assert.match(b.state().venues[0].zones!.find((zone) => zone.kind === "public")!.description, /B$/);
    assert.equal(a.state().foundingPreparation?.status, "pending");
    assert.equal(a.counts().preparationRequests, 1);
    a.gate.resolve();
    await pendingA;
    assert.equal(a.state().foundingPreparation?.status, "failed");
    assert.match(a.state().foundingPreparation!.error, /Resident preparation incomplete/);
    assert.deepEqual(a.calls, ["first", "second"], "request failure leaves both Wishes eligible");
    await a.service.foundingPreparationSnapshot();
    await a.service.prepareFoundedVillage();
    assert.deepEqual(a.calls, ["first", "second"], "discovery does not retry an interrupted paid request");
    await assert.rejects(a.service.assertFoundedVillageReady(), /Finish Founding preparation/);
    a.setFailure(false);
    await a.service.retryFoundedVillagePreparation();
    await a.service.prepareFoundedVillage();
    assert.deepEqual(a.retries, [
      foundingSlot("routine", "first"),
      foundingSlot("routine", "second"),
      foundingSlot("wish", "first"),
      foundingSlot("wish", "second"),
    ]);
    assert.deepEqual(a.calls, ["first", "second"]);
    assert.equal(a.counts().seedRequests, 0, "preparation never regenerates reviewed physical descriptions");
    assert.match(a.state().venues[0].zones!.find((zone) => zone.kind === "public")!.description, /A$/);
    assert.equal(a.state().foundingPreparation?.status, "ready");
    await a.service.assertFoundedVillageReady();
    await a.service.retryFoundedVillagePreparation();
    assert.deepEqual(
      a.retries,
      [
        foundingSlot("routine", "first"),
        foundingSlot("routine", "second"),
        foundingSlot("wish", "first"),
        foundingSlot("wish", "second"),
      ],
      "repeated retry after completion sends no request",
    );
    assert.deepEqual(b.calls, ["first", "second"], "another world's retry leaves this owner intact");
  } finally {
    a.gate.resolve();
    b.gate.resolve();
    await Promise.allSettled([pendingA, pendingB]);
  }
}
async function scopedAndDefaultDispatch() {
  const a = fixture("scoped-A"),
    b = fixture("scoped-B");
  const ownerA = createActivationScope(),
    ownerB = createActivationScope(),
    missing = createActivationScope();
  const releaseA = ownerA.run(() => configureFoundingPreparation(a.service));
  const releaseB = ownerB.run(() => configureFoundingPreparation(b.service));

  const pendingA = ownerA.run(() => prepareFoundedVillage());
  ownerA.run(() => assert.equal(pendingA, ownerA.run(prepareFoundedVillage)));

  const pendingB = ownerB.run(() => prepareFoundedVillage());
  try {
    ownerB.run(() => assert.throws(() => missing.run(prepareFoundedVillage), /founding preparation is not configured/));
    await Promise.all([a.entered.promise, b.entered.promise]);
    a.gate.resolve();
    await pendingA;
    ownerB.run(() =>
      assert.match(a.state().venues[0].zones!.find((zone) => zone.kind === "public")!.description, /scoped-A$/),
    );
    ownerB.run(() => releaseA());
    ownerA.dispose();

    ownerB.run(() => assert.throws(() => ownerA.run(prepareFoundedVillage), /founding preparation is not configured/));
    b.gate.resolve();
    await pendingB;
    ownerB.run(() =>
      assert.match(b.state().venues[0].zones!.find((zone) => zone.kind === "public")!.description, /scoped-B$/),
    );
    const snapshot = await ownerB.run(() => foundingPreparationSnapshot());
    assert.equal(snapshot.name, "scoped-B");
    await ownerB.run(() => prepareFoundedVillage());
    assert.deepEqual(b.calls, ["first", "second"]);
  } finally {
    a.gate.resolve();
    b.gate.resolve();
    await Promise.allSettled([pendingA, pendingB]);
    if (ownerA.active) {
      ownerB.run(() => releaseA());
      ownerA.dispose();
    }
    ownerB.run(() => releaseB());
    ownerB.dispose();
    missing.dispose();
  }
}
async function pendingSnapshotResumes() {
  const f = fixture("snapshot");
  await f.service.foundingPreparationSnapshot();
  assert.equal(f.counts().seedRequests, 0, "GET never starts provider work");
  assert.equal(f.state().foundingPreparation?.status, "pending", "GET is observational");
  await f.service.retryFoundedVillagePreparation();
  await until(() => f.counts().preparationRequests === 1);
  const pending = f.service.prepareFoundedVillage();
  f.gate.resolve();
  await pending;
  assert.equal(f.state().foundingPreparation?.status, "ready");
  assert.deepEqual(f.calls, ["first", "second"]);
}
async function partialOpeningCount() {
  const f = fixture("partial-opening");
  f.state().opening = initialOpening(["first", "second"], "same-venue", "partial-opening");
  f.gate.resolve();
  await f.service.prepareFoundedVillage();
  assert.equal(f.state().foundingPreparation!.status, "ready");
  assert.deepEqual(
    f.state().foundingPreparation!.completedIds,
    ["first", "second"],
    "Missing proposals cannot roll back successful task counts",
  );
  const marker = f.state().foundingPreparation!;
  marker.completedIds = [];
  marker.tasks!.second!.routine!.status = "failed";
  assert.deepEqual(
    foundingCompletedIds(f.state()),
    ["first"],
    "Visible count follows current task receipts even if saved aggregate is stale",
  );
}
async function interactiveOpeningNeedsNoIdeas() {
  const f = fixture("interactive-opening");
  f.state().opening = initialOpening(["first", "second"], "same-venue", "interactive-opening");
  let calls = 0;
  f.ports.proposeOpeningIdea = async () => {
    calls++;
    throw new Error("Interactive openings must not request a proposal");
  };
  f.gate.resolve();
  await createFoundingPreparation(f.ports).prepareFoundedVillage();
  assert.equal(calls, 0);
  assert.equal(f.state().foundingPreparation!.status, "ready");
  assert.equal("projects" in f.state(), false);
}
async function foundingDoesNotPopulateNpcs() {
  const f = fixture("no-npc-population");
  f.state().maps = [
    {
      id: "map",
      name: "Town",
      width: 1440,
      height: 900,
      revision: 1,
      view: { fit: "cover", focusX: 50, focusY: 50, zoom: 1 },
      artwork: { id: "map", ref: "global-gallery:map", url: "/map.png" },
    },
  ];
  f.state().venues[0].presentation.mapId = "map";
  f.gate.resolve();
  await f.service.prepareFoundedVillage();
  assert.equal(f.state().foundingPreparation!.status, "ready");
  assert.equal(
    Object.keys(f.state().worldPlaces.npcs).length,
    0,
    "founding a populated Map does not create an NPC cast",
  );
  assert.equal(
    Object.values(f.state().worldPlaces.operations).length,
    0,
    "there is no population purchase or recovery slot",
  );
}
async function main() {
  const history = fixture("starting-history-recovery");
  let historyAdmissions = 0;
  history.ports.queueStartingTies = async () => {
    if (++historyAdmissions === 1) throw new Error("Starting history could not be queued.");
  };
  history.gate.resolve();
  await history.service.prepareFoundedVillage();
  assert.equal(history.state().foundingPreparation?.status, "failed");
  assert.match(history.state().foundingPreparation!.error, /Starting history could not be queued/);
  assert.deepEqual(history.calls, [], "A failed admission gives Founding a retry without spending on later tasks");
  await history.service.retryFoundedVillagePreparation();
  await history.service.prepareFoundedVillage();
  assert.equal(history.state().foundingPreparation?.status, "ready");
  assert.equal(historyAdmissions, 2);
  await history.service.retryFoundedVillagePreparation();
  assert.equal(historyAdmissions, 3, "A saved ready marker can recover a missing history job");
  assert.deepEqual(history.calls, ["first", "second"], "Retrying history preserves successfully generated Agendas");
  await foundingDoesNotPopulateNpcs();
  await interactiveOpeningNeedsNoIdeas();
  await partialOpeningCount();
  await independentFounding();
  await scopedAndDefaultDispatch();
  await pendingSnapshotResumes();
  console.log(
    "Founding ownership passed: independent same-ID promises, phase/resident order, saved progress, deliberate retry, scoped/default dispatch and old cleanup (synthetic ports).",
  );
}
const watchdog = setTimeout(() => {
  throw new Error("Founding ownership scenarios did not finish");
}, 20000);
await main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => clearTimeout(watchdog));
