import { residentPlanningFixture } from "./helpers/resident-planning.fixture.js";
import { selectEpisodeHistory } from "../packages/villages/src/server/domain/rules/episodes.js";
// Test cases: resident-planning/public-arrival, resident-planning/meet-again, resident-planning/private-continuity, resident-planning/protected-initiative, resident-planning/initiative/follow-through, resident-planning/terms, resident-planning/one-gm, resident-planning/housing, resident-planning/reflection, resident-planning/mail, resident-planning/pre-spend, resident-planning/paid-hold, resident-planning/independent, resident-planning/catchup, resident-planning/catchup-relationship, resident-planning/live-perception, resident-planning/strict-input, resident-planning/protected-context, resident-planning/live-scene, resident-planning/mail-initiative, resident-planning/delayed-meeting, resident-planning/background-recovery, resident-planning/visit, resident-planning/parallel-meetings
import assert from "node:assert/strict";
import { MAX_PASSAGE_SEGMENTS } from "../packages/villages/src/server/domain/rules/narration-contract.js";
import { runCase } from "../scripts/test-cases.mjs";
import { coerceVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { readEffectiveVillagerCard } from "../packages/villages/src/server/adapters/engine/catalog.js";
import { createResidentPlanning } from "../packages/villages/src/server/features/residents/resident-planning-service.js";
import { worldRepairRecords } from "../packages/villages/src/server/domain/rules/repair-records.js";
import {
  eventAttemptAvailable,
  reserveEventAttempt,
} from "../packages/villages/src/server/domain/rules/event-attempts.js";
import { planningPeople } from "../packages/villages/src/server/domain/rules/visitors.js";
import { returnCatchupOpportunities } from "../packages/villages/src/server/domain/rules/return-catchup-opportunities.js";
import {
  inspectContinuityRelationships,
  continuityRepairEntries,
} from "../packages/villages/src/server/domain/rules/continuity-library.js";
import { witnessedMeetingRoom } from "../packages/villages/src/server/domain/rules/episode-sources.js";
import { weeklyPlanner } from "../packages/villages/src/server/domain/rules/weekly-planner.js";
import { captureReturnContext } from "../packages/villages/src/server/domain/rules/return-catchup-capture.js";
import { discoverReturnBatch } from "../packages/villages/src/server/domain/rules/return-catchup-state.js";
import {
  buildResidentPlanningMessages,
  freePlanningReviews,
  sharedVisits,
  spokenMeeting,
  visitOnArrival,
  personalPlans,
  initiativeIdentity,
  residentPlanningOpportunity,
  optionalPlanningReviews,
  readResidentPlanningInput,
  readResidentPlanningProposal,
  planningAllowance,
} from "../packages/villages/src/server/domain/rules/resident-planning.js";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import { agendaBlocksFor } from "../packages/villages/src/server/domain/rules/agenda-week.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import {
  continuityHolderKey,
  continuityVersionUnit,
  continuityViews,
  protectContinuity,
} from "../packages/villages/src/server/domain/rules/continuity.js";
import { readDeliveredLetter } from "../packages/villages/src/server/domain/rules/mail-delivery.js";
import { personalFocus } from "../packages/villages/src/server/domain/rules/life-opportunities.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import type { ResidentPlanningOpportunity } from "../packages/villages/src/server/domain/models/world.js";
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
import {
  socialPlanCandidates,
  privateAgendaTime,
  socialPlanValid,
  acceptSocialPlan,
  recordSocialAttendance,
  sceneMeeting,
} from "../packages/villages/src/server/domain/rules/social-rules.js";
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
  const { at, state, zone, room } = residentPlanningFixture(now);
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
    prepareResidentPlanningSlot: async () => prior,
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

async function intentionCase(mode: "private" | "shared" | "revised" | "conflict" | "dropped" | "pair") {
  const alone =
    mode === "pair"
      ? "I want to lend leo the gardening book before the frost."
      : "I want to sketch the river alone. I need a quiet outing to finish the map in private.";
  const shared = "I want to invite leo to compare our river maps on our next outing. His perspective matters to me.";
  const now = new Date("2026-10-15T12:00:00Z");
  const f = fixture(now);
  f.state.villageLife = { mode: "continuous", returnLimit: 4 };
  f.state.backgroundPace = "balanced";
  if (mode === "shared") f.state.venues[0]!.workerIds = ["leo"];
  const other = f.state.venues.find((v) => v.id !== "square" && v.zones?.some((z) => z.kind !== "exterior"))!;
  Object.assign(f.state.villagers[1]!.agenda!.day[0]!, {
    venueId: other.id,
    zoneId: other.zones!.find((z) => z.kind !== "exterior")!.id,
  });
  const release = configureVillageClock({ now: () => now, observe: async () => null });
  try {
    for (const weekday of ["Thursday", "Friday", "Saturday"] as const) {
      const dateKey = now.toISOString().slice(0, 10);
      f.state.simulatedThrough = now.toISOString();
      f.state.processedActionIds.push(initiativeIdentity(f.state.seed, dateKey, "leo"));
      for (const person of f.state.villagers)
        person.agenda!.activeDay = {
          dateKey,
          weekday,
          scheduleInformed: false,
          blocks: person.agenda!.day.map((b) => ({ ...b, flexible: true })),
        };
      await f.service.reconcile(now);
      const input = readResidentPlanningInput(f.queued.at(-1).input);
      assert.equal(input.context.moment.instant, now.toISOString());
      const packet = JSON.parse(String(buildResidentPlanningMessages(input.context)[1].content));
      assert.equal(packet.resident.name, "mara");
      const expected =
        weekday === "Thursday"
          ? []
          : weekday === "Friday"
            ? [mode === "shared" || mode === "dropped" ? shared : alone]
            : mode === "dropped"
              ? []
              : mode === "conflict" || mode === "pair"
                ? [shared, alone]
                : [mode === "private" ? alone : shared];
      assert.deepEqual(
        packet.intentions.map((v: any) => v.text),
        expected,
        mode + " on " + weekday,
      );
      assert.throws(() => readResidentPlanningProposal({ next: "rest", intention: { drop: "I9" } }, input.context));
      if (weekday === "Saturday") {
        if (mode === "dropped") {
          const last = JSON.stringify(packet.continuity.history.episodes.at(-1).segments);
          assert(last.includes("let go") && !last.includes(shared));
        }
        const instructions = String(buildResidentPlanningMessages(input.context)[0].content);
        assert.match(instructions, /one specific outcome/);
        assert.doesNotMatch(
          String(buildResidentPlanningMessages({ ...input.context, conciseWishes: undefined })[0].content),
          /one specific outcome/,
        );
        assert(!instructions.includes('"pursue":"W code"'));
        assert.equal(
          instructions.includes('"pursue":"I code"'),
          packet.people.some((p: any) => p.pursue?.length),
        );
        assert.deepEqual(
          readResidentPlanningProposal({ next: "rest", why: "I want an early night." }, input.context).intent,
          {},
        );
        assert.throws(() => readResidentPlanningProposal({ next: {} }, input.context));
        assert.throws(() => readResidentPlanningProposal({ next: "rest", why: { invite: "leo" } }, input.context));
        const joint = packet.people
          .find((c: any) => c.name === "leo")
          .invitations.find((c: any) => packet.soloOutings.some((o: any) => o.where === c.where && o.when === c.when));
        assert(joint);
        const selectable = [...packet.soloOutings, ...packet.people.flatMap((p: any) => p.invitations)];
        const offeredContinuation = selectable.some((p: any) => p.overlaps?.length);
        assert.equal(
          String(buildResidentPlanningMessages(input.context)[0].content).includes("from that option’s overlaps"),
          offeredContinuation,
        );
        for (const outing of packet.soloOutings)
          for (const code of outing.overlaps ?? []) {
            assert(packet.personalPlans.focus.some((p: any) => p.code === code));
            assert.doesNotThrow(() =>
              readResidentPlanningProposal(
                { next: { visit: outing.code, activity: "Read", continue: code } },
                input.context,
              ),
            );
          }
        const room = joint;
        const invite = { invite: "leo", when: joint.when, where: room.where, activity: "Compare maps" };
        const later = { later: "leo", why: "I intend to ask leo about the coastline." };
        const once = readResidentPlanningProposal(
          { next: later, intention: { text: later.why, about: "leo" } },
          input.context,
        );
        assert.equal(once.keep?.length, 1);
        if (mode === "shared")
          assert(!readResidentPlanningProposal({ next: { later: "leo", why: shared } }, input.context).keep?.length);
        const choice = packet.people
          .find((c: any) => c.name === "leo")
          .invitations.find((c: any) => c.where === room.where && c.when === joint.when);
        assert(choice);
        const compact = { invite: choice.code, activity: invite.activity };
        const proposal = readResidentPlanningProposal({ next: invite }, input.context);
        assert.deepEqual(readResidentPlanningProposal({ next: compact }, input.context), proposal);
        assert.throws(() => readResidentPlanningProposal({ next: { ...compact, invite: "C999" } }, input.context));
        if (mode === "private" || mode === "shared") {
          assert.equal(packet.intentions[0].since, "2026-10-15");
          const activeAt = (at: string) =>
            captureContinuityContext(f.state, ["mara"], "future", at).prompt.entries.some(
              (e) => e.current && e.text === expected[0],
            );
          assert(activeAt("2026-10-22T11:59:59Z"));
          assert(!activeAt("2026-10-22T12:00:00Z"), "A week's deferral expires even after reload");
          assert(f.state.continuity.versions.some((v) => v.text === expected[0]));
          const later = "2026-10-22T12:00:00Z";
          assert.equal(
            inspectContinuityRelationships(f.state, "mara", later).find((e) => e.text === expected[0])?.current,
            false,
          );
          assert.equal(
            continuityRepairEntries(f.state, later).find((e) => e.entry.text === expected[0])?.head.current,
            false,
          );
          assert(activeAt("2026-10-22T11:59:59Z"), "Reading history never changes the saved head");
        }
        const oldVisit = { visit: room.where, when: joint.when, activity: "I will draw boats." };
        assert.equal(packet.options, undefined);
        assert(!("contacts" in packet));
        const offered = packet.people.flatMap((person: any) => person.invitations);
        assert.equal(offered.length, input.context.plans.filter((p) => p.kind === "meeting").length);
        assert.equal(new Set(offered.map((o: any) => o.code)).size, offered.length);
        for (const option of offered) {
          assert(!("setting" in option));
          assert.equal(packet.rooms.filter((r: any) => r.where === option.where).length, 1);
        }
        assert(packet.rooms.every((r: any) => !("openings" in r)));
        const solo = packet.soloOutings.find((o: any) => o.where === room.where && o.when === joint.when);
        const visit = { visit: solo.code, activity: oldVisit.activity };
        assert(readResidentPlanningProposal({ next: visit }, input.context).planId);
        assert.throws(() => readResidentPlanningProposal({ next: oldVisit }, input.context));
        for (const extra of [
          { visit: "S999" },
          { visit: choice.code },
          { visit: "V1" },
          { where: room.where },
          { when: joint.when },
          { invite: choice.code },
          { stopBy: "V1" },
          { continue: "A99" },
        ])
          assert.throws(() => readResidentPlanningProposal({ next: { ...visit, ...extra } }, input.context));
        const onlyJoint = structuredClone(input.context);
        onlyJoint.personal!.initiative!.visits = [];
        onlyJoint.personal!.choices = onlyJoint.personal!.choices.filter((_, i) => !onlyJoint.plans[i]!.personal);
        onlyJoint.plans = onlyJoint.plans.filter((p) => !p.personal);
        const jointMenu = JSON.parse(String(buildResidentPlanningMessages(onlyJoint)[1].content));
        assert.deepEqual(jointMenu.soloOutings, []);
        assert(jointMenu.people.some((person: any) => person.invitations?.length));
        assert.throws(() => readResidentPlanningProposal({ next: { ...visit, visit: "S1" } }, onlyJoint));
        const unknown = { text: "Go back for a second sketch.", about: "absent" };
        assert.throws(() => readResidentPlanningProposal({ next: "rest", intention: unknown }, input.context));
        assert.throws(() =>
          readResidentPlanningProposal({ next: { ...visit, visit: "S999" }, intention: unknown }, input.context),
        );
        for (const next of [visit, compact]) {
          const valid = readResidentPlanningProposal({ next }, input.context);
          for (const intention of [unknown, { ...unknown, about: "mara" }, { text: "a".repeat(401) }])
            assert.deepEqual(readResidentPlanningProposal({ next, intention }, input.context), valid);
          assert.throws(() =>
            readResidentPlanningProposal({ next, intention: { ...unknown, replace: "I99" } }, input.context),
          );
          const note = { ...unknown, about: "leo" };
          const kept = readResidentPlanningProposal({ next, intention: note }, input.context);
          const nested = { ...next, intention: note };
          assert.deepEqual(readResidentPlanningProposal({ next: nested }, input.context), kept);
          assert.deepEqual(
            readResidentPlanningProposal({ next: { ...next, intention: unknown } }, input.context),
            valid,
          );
          assert.throws(() => readResidentPlanningProposal({ next: nested, intention: note }, input.context));
          for (const intention of [{ drop: "I1" }, { take: "I1" }, { ...note, replace: "I1" }])
            assert.throws(() => readResidentPlanningProposal({ next: { ...next, intention } }, input.context));
          assert(kept.keep?.some((entry) => entry.text === unknown.text && entry.current === false));
        }
        assert.equal(
          readResidentPlanningProposal(
            { next: visit, intention: { text: "Draw boats this afternoon." } },
            input.context,
          ).keep?.[0]?.current,
          false,
        );
        if (mode === "shared") {
          const v = packet.visits?.find((v: any) => v.person === "leo" && v.basis === "workplace");
          assert(v, "Public workplace can be visited while the worker is elsewhere");
          const stop = { stopBy: v.code, activity: "I will bring my sketches." };
          const samePeriod = structuredClone(input.context);
          const exact = samePeriod.personal!.initiative!.visits[Number(v.code.slice(1)) - 1]!;
          const pos = samePeriod.plans.findIndex((p) => p.id === exact.plan);
          const alternative = structuredClone(samePeriod.plans[pos]!);
          alternative.id += "-another";
          samePeriod.plans.unshift(alternative);
          samePeriod.personal!.choices.unshift({ ...samePeriod.personal!.choices[pos]!, option: "different" });
          assert.doesNotThrow(() => readResidentPlanningProposal({ next: stop }, samePeriod));
          for (const extra of [{ company: "private" }, { stopBy: "V404" }, { invite: choice.code }, { when: v.when }])
            assert.throws(() => readResidentPlanningProposal({ next: { ...stop, ...extra } }, input.context));
          assert.throws(() => readResidentPlanningProposal({ next: { ...visit, follow: "I1" } }, input.context));
          const copy = structuredClone(f.state);
          f.payload({ next: { ...stop, follow: "I1" } });
          const result = await f.service.handler.generate(input);
          f.service.handler.apply(copy, input, result, { retrying: false, simulation: true });
          const saved = coerceVillageState(copy);
          assert.deepEqual(
            saved.residentPlans.plans.map((p) => p.actors.map((a) => a.id)),
            [["mara"]],
          );
          assert(!saved.residentPlans.invitations?.length);
          assert.equal(saved.eventAttempts?.decisions?.at(-1)?.result, "stopBy");
          const own = captureContinuityContext(saved, ["mara"], "next", now.toISOString()).prompt;
          assert(!own.entries.some((e) => e.current && e.text === shared));
          assert(JSON.stringify(own).includes("hope to see leo"));
          assert(
            !JSON.stringify(captureContinuityContext(saved, ["leo"], "peer", now.toISOString()).prompt).includes(
              "bring my sketches",
            ),
          );
        } else assert(!packet.visits);
        if (mode === "pair") {
          for (const [i, topic] of [
            "Will you compare your map with mine?",
            "May I lend you my gardening book?",
          ].entries()) {
            const pursue = "I" + (i + 1);
            assert(packet.people.find((c: any) => c.name === "leo").pursue.includes(pursue));
            const response = { next: { invite: choice.code, topic, pursue } };
            const copy = structuredClone(f.state);
            const saved = f.service.handler.recoverSavedResult(input, [
              savedStep(input.context.narration.opportunity.id, response),
            ]);
            f.service.handler.apply(copy, input, saved, { retrying: false });
            const reload = coerceVillageState(copy);
            const current = captureContinuityContext(reload, ["mara"], "next", now.toISOString()).prompt.entries.filter(
              (e) => e.current,
            );
            assert(!current.some((e) => e.text === expected[i]));
            assert(current.some((e) => e.text === expected[1 - i]));
            assert.equal(reload.residentPlans.invitations?.[0]?.activity, topic);
          }
        }
        if (mode === "revised") {
          const previous = structuredClone(input.context);
          delete previous.personal!.initiative!.linkedContacts;
          const old = { next: { ...compact, follow: "I1" } };
          assert(readResidentPlanningProposal(old, previous).resolvedOffer);
          assert.throws(() => readResidentPlanningProposal(old, input.context));
          assert.throws(() =>
            readResidentPlanningProposal({ next: compact, intention: { take: "I1" } }, input.context),
          );
          f.payload({ next: { ...compact, pursue: "I1" } });
          const copy = structuredClone(f.state);
          f.service.handler.apply(copy, input, await f.service.handler.generate(input), { retrying: false });
          assert.equal(copy.residentPlans.invitations?.length, 1);
          assert(!copy.residentPlans.plans.length);
          assert(
            !captureContinuityContext(copy, ["mara"], "next", now.toISOString()).prompt.entries.some(
              (e) => e.current && e.text === shared,
            ),
          );
        }
        assert(proposal.resolvedOffer);
        if (expected.length)
          assert.deepEqual(readResidentPlanningProposal({ next: invite, continue: "I1" }, input.context), proposal);
        for (const code of ["A99", "I9"])
          assert.throws(() => readResidentPlanningProposal({ next: invite, continue: code }, input.context));
        assert.deepEqual(
          readResidentPlanningProposal({ next: "rest", thought: "I decided to stay.", wish: false }, input.context)
            .intent,
          {},
        );
        assert.throws(() =>
          readResidentPlanningProposal({ next: "rest", thought: "A competing choice.", wish: true }, input.context),
        );
        for (const wrong of [{ where: "Not a real room" }, { when: "last night" }, { invite: "player" }])
          assert.throws(() => readResidentPlanningProposal({ next: { ...invite, ...wrong } }, input.context));
        return input.context;
      }
      const together = { text: shared, about: "leo" };
      const intention =
        weekday === "Thursday"
          ? mode === "shared" || mode === "dropped"
            ? together
            : mode === "pair"
              ? { text: alone, about: "leo" }
              : { text: alone }
          : mode === "revised"
            ? { ...together, replace: "I1" }
            : mode === "conflict"
              ? together
              : mode === "dropped"
                ? { drop: "I1" }
                : mode === "private"
                  ? { text: alone }
                  : together;
      // Repeating the same private aim cannot create a second active copy.
      f.payload({ next: "rest", intention });
      const result = await f.service.handler.generate(input);
      f.service.handler.apply(f.state, input, result, { retrying: false });
      Object.assign(f.state, coerceVillageState(structuredClone(f.state)));
      const peer = JSON.stringify(captureContinuityContext(f.state, ["leo"], "other", now.toISOString()).prompt);
      assert(!peer.includes(shared) && !peer.includes(alone));
      now.setUTCDate(now.getUTCDate() + 1);
    }
    throw Error("No Saturday review");
  } finally {
    release();
  }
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
  f.prior({ status: "obsolete", seed: f.state.seed, closedReview: true, input });
  await f.service.reconcile(f.now);
  assert.equal(f.queued.length, 1, "A stale snapshot cannot purchase a just-closed opportunity again");
  f.prior(null);
  assert.match(String(buildResidentPlanningMessages(input.context)[0].content), /one specific outcome/);
  const earlier = new Date(Date.parse(input.context.moment.instant) - 2 * 86400000).toISOString();
  const letter = buildResidentPlanningMessages({
    ...input.context,
    activity: { moments: [{ id: "past", text: "I'll see you tomorrow.", at: earlier, unit: "server-only" }] },
  });
  const packet = JSON.parse(String(letter[1].content));
  assert(packet.writingNow && packet.moments[0].then && packet.writingNow !== packet.moments[0].then);
  assert(!JSON.stringify(packet).includes("server-only"));
  assert(String(letter[0].content).includes("Silence is the default."));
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
  const moving = structuredClone(episode);
  const line = moving.segments[1]!;
  const speaker = line.speakerId!;
  const listener = moving.actors.find((a) => a.id !== speaker)!.id;
  const met = () => witnessedMeetingRoom(moving, line.id, listener, speaker);
  assert.equal(met(), f.zone);
  const move = (actorId: string) =>
    moving.commandReceipts.push({ movement: { segment: 1, actorId, zoneId: "new-room" } } as any);
  move(speaker);
  assert.equal(met(), undefined, "A voice from another room cannot establish a shared location");
  move(listener);
  assert.equal(met(), "new-room", "Use the room on the witnessed line");
  line.heardBy = [];
  assert.equal(met(), undefined);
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
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      world.spontaneousEvents = false;
    },
  });
  try {
    const intro = "Leo draws maps of the river. Would you ask him to show you his latest one?";
    let calls = 0;
    host.model.chatComplete = async () => {
      calls++;
      return { content: "Mara: “I might. I need to find that crossing.”", finishReason: "stop" };
    };
    await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    const response = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        submissionId: crypto.randomUUID(),
        mode: "chat",
        ...sceneChatDraft('"' + intro + '"'),
        expectedSceneRevision: host.scene().sceneRevision,
      },
    });
    assert.equal(response.statusCode, 200, response.body.slice(0, 200));
    assert.equal(calls, 1);
    const world = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
    const at = new Date(world.episodes.records.at(-1)!.acceptedAt);
    at.setUTCDate(at.getUTCDate() + 1);
    at.setUTCHours(14, 0, 0, 0);
    const release = configureVillageClock({ now: () => at, observe: async () => null });
    try {
      const f = fixture(at);
      const leo = f.state.villagers[1]!;
      const square = f.state.venues[0]!;
      Object.assign(f.state, world);
      f.state.villagers.push(leo);
      f.state.venues.push(square);
      f.state.startingHistory.reviewed.leo = leo.incarnation;
      f.state.simulatedThrough = at.toISOString();
      f.state.villageLife = { mode: "continuous", returnLimit: 4 };
      f.state.backgroundPace = "balanced";
      for (const person of f.state.villagers) {
        const a = person.agenda!;
        a.activeDay = {
          dateKey: at.toISOString().slice(0, 10),
          weekday: "Wednesday",
          scheduleInformed: false,
          blocks: a.day.map((b) => ({ ...b, flexible: true })),
        };
      }
      const other = JSON.stringify(captureContinuityContext(f.state, ["leo"], "map", at.toISOString()).prompt);
      assert(!other.includes("Leo draws maps"), "The suggestion was private to Mara");
      f.state.processedActionIds.push(initiativeIdentity(f.state.seed, at.toISOString().slice(0, 10), "leo"));
      await f.service.reconcile(at);
      const input = readResidentPlanningInput(f.queued[0].input);
      const packet = JSON.parse(String(buildResidentPlanningMessages(input.context)[1].content));
      assert(
        JSON.stringify(packet).includes("Leo draws maps"),
        "Remember the introduction in the next private decision",
      );
      assert(packet.player, "A witnessed player statement allows independent correspondence");
      const offered = packet.people.find((p: any) => p.name === "leo").invitations[0];
      const slot = input.context.plans[input.context.personal!.choices.findIndex((c) => c.option === offered.code)]!;
      const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
      assert.equal(minutes(offered.from), slot.startMinute);
      assert.equal(minutes(offered.until), slot.endMinute);
      const proposal = readResidentPlanningProposal(
        { next: { invite: offered.code, activity: "Compare river maps" } },
        input.context,
      );
      assert(proposal.intent && "invite" in proposal.intent);
      assert.deepEqual(
        readResidentPlanningProposal({ next: "rest" }, input.context).intent,
        {},
        "Mara can ignore the suggestion",
      );
      const letter = "Will you meet me at the mill to compare our maps?";
      const combined = readResidentPlanningProposal(
        { next: { letter }, review: { visit: "h:1", kind: "unchanged" } },
        input.context,
      );
      assert.equal(combined.mail?.text, letter);
      assert.deepEqual(combined.intent, { letter });
      f.payload({ next: { letter } });
      const reply = await f.service.handler.generate(input);
      f.service.handler.apply(f.state, input, reply, { retrying: false });
      const sent = Object.values(f.state.mailbox.messages).at(-1)!;
      assert.equal(sent.status, "delivered");
      assert.equal(sent.from.id, "mara");
      assert(!f.views("player").some((v) => v.version.text === sent.text));
      readDeliveredLetter(f.state, sent.id, at.toISOString());
      assert(f.state.mailbox.messages[sent.id]!.readAt);
      assert(!f.state.mailbox.messages[sent.id]!.withheld);
      assert.equal(f.state.mailbox.messages[sent.id]!.text, "Will you meet me at the mill to compare our maps?");
      assert(!f.state.residentPlans.appointments?.length);
    } finally {
      release();
    }
  } finally {
    await host.stop();
  }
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
  const messages = buildResidentPlanningMessages(input.context);
  const actual = JSON.parse(String(messages[1].content)).presentPlace;
  assert.equal(actual.venue, "Square");
  assert.equal(actual.zone, f.state.venues[0].zones!.find((z) => z.id === f.zone)!.name);
  assert(String(messages[0].content).includes("presentPlace"));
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
  const greeting = {
    encounter: { opportunityId: opportunity.id, lines: [{ id: "hello", speakerId: "mara", text: "Anyone here?" }] },
  };
  const beforeFailure = structuredClone(f.state);
  const invalid = (error: any) => error.failure?.cause === "invalid_reply";
  f.payload(greeting);
  await assert.rejects(f.service.handler.generate(input), invalid);
  for (const lines of [
    greeting.encounter.lines,
    [{ ...greeting.encounter.lines[0], read: "paper" }],
    Array.from({ length: MAX_PASSAGE_SEGMENTS + 1 }, (_, i) => ({
      id: "line" + i,
      speakerId: i % 2 ? "mara" : "leo",
      text: "Hello.",
    })),
  ]) {
    const step = savedStep(opportunity.id, { encounter: { opportunityId: opportunity.id, lines } });
    assert.throws(() => f.service.handler.recoverSavedResult(input, [step]), invalid);
  }
  for (const reflection of [
    { actorId: "player", text: "A false memory." },
    { actorId: "mara", text: "  " },
  ]) {
    assert.throws(
      () => f.service.handler.recoverSavedResult(input, [savedStep(opportunity.id, { reflection })]),
      invalid,
    );
  }
  const required = f.service.handler.recoverSavedResult(input, [
    savedStep(opportunity.id, { ...reply, requires: ["missing"] }),
  ]);
  assert.throws(
    () => f.service.handler.apply(f.state, input, required, { retrying: false }),
    (error: any) => error.failure?.stage === "resident-effects" && error.failure.cause === "unsupported_outcome",
  );
  assert.deepEqual(f.state, beforeFailure, "An unusable historical reply cannot publish any part of the encounter.");
  f.service.handler.apply(f.state, input, result, { retrying: false });
  assert.equal(f.state.returnCatchup.batch!.records![0].status, "settled");
  assert.equal(f.state.returnCatchup.capture!.continuityRevision, f.state.continuity.revision);
  assert.equal(f.state.returnCatchup.capture!.episodeRevision, f.state.episodes.revision);
  assert.equal(f.views("mara")[0].version.text, "Quiet, thank you.");
  assert.doesNotMatch(f.calls[0].find(({ role }: { role: string }) => role === "system").content, /visible-action/);
  assert(!f.state.socialOutbox?.length);
  assert.equal(f.calls.length, 3, "Applying a saved reply does not dispatch a model request.");
  assert.equal(coerceVillageState(f.state).returnCatchup!.capture!.episodeRevision, f.state.episodes.revision);
});
await runCase("resident-planning/private-continuity", async () => {
  let now = new Date(Date.now() - 86400000);
  now.setUTCHours(10, 0, 0, 0);
  const release = configureVillageClock({ now: () => now, observe: async () => null });
  const f = fixture(now),
    s = f.state;
  s.backgroundPace = "balanced";
  s.villageLife = { mode: "continuous", returnLimit: 4 };
  const before = "I can trust Leo to point out mistakes before I get lost.";
  const reverse = "I am afraid Mara will get lost if I give her my map.";
  const revised = "I trust his honesty, but I will wait for him to check the crossing.";
  const opts = { retrying: false };
  try {
    await f.service.reconcile(now);
    const first = readResidentPlanningInput(f.queued.pop().input);
    const lines = [
      { id: "ask", speakerId: "mara", text: "May I borrow your river map?" },
      { id: "wait", speakerId: "leo", text: "There is a crossing missing. Let me fix it first." },
    ];
    const wish = "I want to paint the fountain here with Leo.";
    const keep = [{ class: "desire", owner: "mara", for: ["mara"], source: ["self"], text: wish, requireHere: true }];
    f.payload({
      lines,
      keep,
      afterwards: { mara: { heard: "wait", view: before }, leo: { heard: "ask", view: reverse } },
    });
    const answered = await f.service.handler.generate(first);
    const untouched = structuredClone(s);
    f.payload({ lines });
    f.service.handler.apply(untouched, first, await f.service.handler.generate(first), opts);
    f.service.handler.apply(s, first, answered, opts);
    const loaded = coerceVillageState(structuredClone(s));
    assert.deepEqual(loaded.continuity.versions.find((v) => v.text === wish)?.wishPlace, {
      placeId: "square",
      zoneId: f.zone,
    });
    assert.equal(weeklyPlanner(loaded, first.dateKey).events.find((e) => e.kind === "meeting")!.changes.length, 2);
    const host = await packagedSceneServer({
      rawCompletion: true,
      configure(world) {
        world.spontaneousEvents = false;
        world.villagers[0].incarnation = loaded.villagers[0].incarnation;
        world.villagers.push(structuredClone(loaded.villagers[1]));
        world.continuity = structuredClone(loaded.continuity);
        world.episodes = structuredClone(loaded.episodes);
        world.seed = loaded.seed;
        world.setupAt = loaded.setupAt;
        world.foundedAt = loaded.foundedAt;
      },
      configureScene(_, world) {
        world.venues.push(structuredClone(loaded.venues[0]));
      },
    });
    try {
      let calls = 0;
      host.model.chatComplete = async (messages) => {
        calls++;
        const prompt = JSON.stringify(messages);
        assert(prompt.includes(before));
        assert(!prompt.includes(reverse));
        assert(!prompt.includes(lines[1].text));
        return { content: "Mara: “I can wait a day.”", finishReason: "stop" };
      };
      await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      const res = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId: crypto.randomUUID(),
          mode: "chat",
          ...sceneChatDraft('"How are things with Leo?"'),
          expectedSceneRevision: host.scene().sceneRevision,
        },
      });
      assert.equal(res.statusCode, 200, res.body.slice(0, 190));
      assert.equal(calls, 1);
      assert(!res.body.includes(before) && !res.body.includes(reverse));
    } finally {
      await host.stop();
    }
    // The date and resident determine the first free-time review, anywhere from 08:00 through noon.
    now = new Date(+now + 2 * 3600000);
    for (const world of [loaded, untouched]) {
      const g = fixture(now);
      Object.assign(g.state, structuredClone(world));
      g.state.processedActionIds.push(initiativeIdentity(g.state.seed, first.dateKey, "leo"));
      g.state.simulatedThrough = now.toISOString();
      await g.service.reconcile(now);
      const input = readResidentPlanningInput(g.queued.pop().input);
      const fresh = buildResidentPlanningMessages(input.context);
      assert.equal(input.context.groundedChoices, 5);
      assert(!String(fresh[0].content).includes("secondLook"));
      assert(!JSON.parse(String(fresh[1].content)).secondLook);
      assert.deepEqual(
        readResidentPlanningProposal({ next: "rest", reconsider: { heard: "h:1", view: revised } }, input.context),
        readResidentPlanningProposal({ next: "rest" }, input.context),
      );
      // Recovery can replay the previous preview's second look without generating another.
      input.context.groundedChoices = 4;
      const evidence = Object.entries(input.context.narration.context.historical).find(
        ([, e]) => e.actorId === "leo" && e.excerpt === lines[1]!.text,
      );
      assert(evidence);
      input.context.personal!.reconsider = {
        peer: "leo",
        name: "leo",
        lines: [evidence[0]],
        previous: world === loaded ? before : undefined,
      };
      const reconsider = { heard: evidence[0], view: revised };
      const result = g.service.handler.recoverSavedResult(input, [
        savedStep(input.context.narration.opportunity.id, { next: "rest", reconsider }),
      ]);
      await assert.rejects(g.service.handler.generate(input), /earlier preview/);
      assert.equal(g.calls.length, 0);
      g.service.handler.apply(g.state, input, JSON.parse(JSON.stringify(result)), opts);
      const after = coerceVillageState(g.state);
      const change = weeklyPlanner(after, first.dateKey)
        .events.flatMap((e) => e.changes)
        .find((c) => c.after === revised);
      assert.equal(change?.from, "mara", JSON.stringify(after.episodes.records.at(-1)?.rejectedEffects));
      assert.equal(change?.to, "leo");
      for (const id of ["leo", "player"])
        assert(
          !JSON.stringify(captureContinuityContext(after, [id], "later", now.toISOString()).prompt).includes(revised),
        );
    }
  } finally {
    release();
  }
});

await runCase("resident-planning/live-perception", async () => {
  const f = fixture();
  await f.service.reconcile(f.now);
  const job = f.queued.at(-1)!;
  const input = job.input;
  assert.notEqual(job.subjectId, "relationship");
  assert(!("perception" in input.context));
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
  const batch = state.returnCatchup.batch!;
  assert.equal(batch.opportunityLimit, 2);
  assert(!batch.opportunities?.some((row) => String(row.kind) === "relationship"));
  assert(!("relationshipRefresh" in batch));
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

await runCase("resident-planning/validate-before-saving", async () => {
  const f = fixture();
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  const reply = f.encounter(input);
  const { opportunityId, lines } = reply.encounter;
  const both = { kind: "narration", actors: ["mara", "leo"], text: "They lower the table." };
  const valid = { ...reply, encounter: { opportunityId, lines: [...lines, both] } };
  f.payload(valid);
  const result = await f.service.handler.generate(input);
  assert.deepEqual(f.service.handler.recoverSavedResult(input, [savedStep(opportunityId, valid)]), result);
  for (const [content, finishReason, cause] of [
    ["{", "length", "output_limit"],
    ["{", "stop", "invalid_json"],
    ['{"encounter":null}', "stop", "invalid_reply"],
  ] as const) {
    const step = savedStep(opportunityId, valid);
    step.response = { content, finishReason };
    const responseDiagnostics = {
      model: "fixture",
      connectionId: "fixture",
      finishReason,
      requestedOutputTokens: 1717,
      responseLength: content.length,
      parseStatus: "invalid" as const,
    };
    assert.throws(
      () => f.service.handler.recoverSavedResult(input, [{ ...step, responseDiagnostics }]),
      (error: any) =>
        error.failure?.cause === cause && (cause !== "output_limit" || error.failure.requestedOutputTokens === 1717),
    );
  }
  assert.equal(f.calls.length, 1);
  for (const encounter of [
    { opportunityId: "wrong", lines },
    { opportunityId, lines: [...lines, { ...both, actors: ["mara", "absent"] }] },
    { opportunityId, lines: [...lines, { ...both, text: "  " }] },
    { opportunityId, lines: [...lines, { ...both, read: "entry" }] },
    { opportunityId, lines: [both, { ...lines[0], id: "segment-0" }, lines[1]] },
  ]) {
    const bad = { ...reply, encounter };
    f.payload(bad);
    await assert.rejects(f.service.handler.generate(input), (error: any) => error.failure?.cause === "invalid_reply");
    assert.throws(() => f.service.handler.recoverSavedResult(input, [savedStep(opportunityId, bad)]));
  }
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

await runCase("resident-planning/visit", async () => {
  const now = new ZonedDate("2026-12-21T12:00:00Z", "UTC"),
    f = fixture(now),
    { state } = f;
  state.villageLife = { mode: "continuous", returnLimit: 8 };
  for (const r of state.villagers) r.cardSnapshot.capturedAt = f.at;
  const { agenda: _, ...guest } = state.villagers.pop()!;
  state.visitors = [
    {
      ...guest,
      visitsEnabled: true,
      visitsRevision: "trip",
      trip: { venueId: "square", arrivedAt: "2026-12-21T09:00:00.000Z", leavesAt: "2026-12-21T17:00:00.000Z" },
    },
  ];
  const at = (m: number) => new ZonedDate(now.getTime() + (m - 720) * 60000, "UTC");
  const release = configureVillageClock({ now: () => now, observe: async () => null });
  try {
    await f.service.reconcile(now);
    const input = readResidentPlanningInput(f.queued[0].input);
    assert(input.context.inPassing);
    assert(!input.context.narration.context.actors.some((a) => a.id === "player"));
    assert.deepEqual(input.context.narration.opportunity.actorIds, ["mara", "leo"]);
    const crowded = structuredClone(state);
    for (const id of ["ben", "bea", "kid", "zoe", "tim"])
      crowded.villagers.push({ ...structuredClone(crowded.villagers[0]!), characterId: id, incarnation: id });
    const cast = (ids: string[]) =>
      sharedVisits(crowded, now, new Map([[JSON.stringify(["square", f.zone]), ids]]))[0]!.actorIds;
    const order = [...crowded.villagers.map((v) => v.characterId), "leo"];
    const chosen = cast(order);
    assert.equal(chosen.length, 4);
    assert(chosen.includes("leo"));
    assert.deepEqual(cast([...order].reverse()), chosen);
    const recent = { at: now.toISOString(), kind: "encounter", people: chosen, result: "conversation" };
    crowded.eventAttempts = { ...crowded.eventAttempts!, decisions: [recent] };
    const rotated = cast(order);
    assert(order.filter((id) => !chosen.includes(id)).every((id) => rotated.includes(id)));
    const captured = captureReturnContext(state, now);
    const persisted = coerceVillageState(structuredClone({ ...state, returnCatchup: { capture: captured } }));
    assert.equal(persisted.returnCatchup?.capture?.world.visitors?.[0]?.characterId, "leo");
    const replay = returnCatchupOpportunities({ ...state, ...captured.world }, now, at(1080), 4);
    assert.deepEqual(
      replay.opportunities.map((o) => o.id),
      [input.context.narration.opportunity.id],
    );
    const mute = structuredClone(state);
    delete mute.visitors![0]!.trip;
    f.payload({ lines: f.encounter(input).encounter.lines });
    const result = await f.service.handler.generate(input);
    assert.throws(
      () => f.service.handler.apply(mute, input, result, { retrying: false }),
      /Visitor|authority|attendance/,
    );
    const copy = structuredClone(state);
    f.service.handler.apply(copy, input, result, { retrying: false });
    assert.equal(copy.episodes.records.at(-1)?.segments.length, 2);
    assert.equal(copy.villagers.length, 1);
    assert(!copy.visitors?.[0]?.firstMetAt);
    assert(!("agenda" in copy.visitors![0]!));
    assert.equal(weeklyPlanner(copy, "2026-12-21").events.filter((e) => e.kind === "meeting").length, 1);
    const afterChance = fixture(now);
    Object.assign(afterChance.state, structuredClone(copy));
    await afterChance.service.reconcile(at(750));
    const context = readResidentPlanningInput(afterChance.queued[0].input).context;
    const recalled = JSON.parse(String(buildResidentPlanningMessages(context)[1].content));
    assert.deepEqual(
      recalled.people[0].conversations,
      [copy.episodes.records.at(-1)?.id],
      "A witnessed Visitor conversation counts without an invitation or a separate reaction.",
    );
    assert(recalled.people[0].heard);
    const contact = recalled.people[0];
    const discussion = recalled.continuity.history.episodes.find((e: any) => e.id === contact.conversations[0]);
    assert.equal(discussion.segments.find((l: any) => l.speakerId === contact.id).saidBy, contact.name);
    const reordered = structuredClone(context);
    const recall = reordered.narration.context;
    const history = recall.prompt.history as { episodes: Array<{ id: string; segments: any[] }> };
    const episode = history.episodes.find((e) => e.id === discussion.id)!;
    const previous = episode.segments.find((l) => l.speakerId === contact.id);
    const privateLine = discussion.segments.find((l: any) => l.speakerId === contact.id);
    assert.equal(privateLine.text, previous.text);
    assert.equal(privateLine.id, previous.id);
    assert.deepEqual(privateLine.perception, previous.perceivedBy[context.narration.opportunity.actorIds[0]!]);
    assert(!("perceivedBy" in privateLine));
    assert(previous.id, "Prompt projection must leave the authoritative capture untouched");
    const extra = structuredClone(Object.values(recall.historical).find((e) => e.unitId === previous.id)!);
    extra.unitId = previous.id + "-later";
    extra.id += "-later";
    extra.excerpt = "Would you show me again?";
    for (const v of extra.perceptions) v.text = extra.excerpt;
    episode.segments.push({ ...previous, id: extra.unitId, text: extra.excerpt });
    recall.historical = { "h:900": extra, ...recall.historical };
    assert.equal(
      JSON.parse(String(buildResidentPlanningMessages(reordered)[1].content)).people[0].heard,
      extra.excerpt,
    );
    const qualification =
      "I would like to go with you. " +
      "The mornings have been a little unpredictable lately. ".repeat(5) +
      "Only if we leave after lunch.";
    extra.excerpt = qualification;
    for (const v of extra.perceptions) v.text = qualification;
    episode.segments.at(-1).text = qualification;
    const careful = JSON.parse(String(buildResidentPlanningMessages(reordered)[1].content));
    assert(JSON.stringify(careful.continuity.history).includes(qualification));
    assert.equal(careful.people[0].heard, undefined, "An incomplete invitation must not be highlighted");
    assert.deepEqual(careful.people[0].invitations, recalled.people[0].invitations);
    assert.deepEqual(careful.soloOutings, recalled.soloOutings);
    const legacy = structuredClone(reordered);
    delete legacy.personal!.initiative!.linkedContacts;
    const old = JSON.parse(String(buildResidentPlanningMessages(legacy)[1].content));
    assert.equal(old.people[0].heard, qualification.slice(0, 240));
    assert.deepEqual(old.visits, careful.visits);
    assert(recalled.visits?.some((v: any) => v.basis === "met here" && v.person === recalled.people[0].name));
    const returned = structuredClone(context);
    for (const p of returned.plans)
      for (const actor of p.actors) if (actor.id === recalled.people[0].id) actor.incarnation = "other";
    assert.deepEqual(
      JSON.parse(String(buildResidentPlanningMessages(returned)[1].content)).people[0].conversations,
      [],
    );
    const swapped = JSON.parse(String(buildResidentPlanningMessages(returned)[1].content));
    assert.equal(swapped.people[0].heard, undefined);
    assert.equal(
      swapped.continuity.history.episodes
        .find((e: any) => e.id === discussion.id)
        .segments.find((s: any) => s.speakerId === contact.id).saidBy,
      undefined,
    );
    for (const sender of ["mara", "leo"]) {
      const offers = personalPlans(
        state,
        sender,
        now,
        new Set(),
        { available: 4, free: 4, futureFree: 4 },
        new Set(),
        true,
      );
      const plan = offers.find((p) => p.kind === "meeting")!;
      assert(plan);
      assert(
        offers
          .filter((p) => p.actors.some((a) => a.id === "leo"))
          .every((p) => p.dateKey === "2026-12-21" && p.endMinute <= 1020),
      );
      if (sender !== "leo") continue;
      acceptSocialPlan(state, offers, plan.id, now);
      const arrived = at(plan.startMinute + 1);
      recordSocialAttendance(state, arrived, new Set());
      assert.equal(state.residentPlans.plans[0]?.status, "completed");
      assert(
        !socialPlanValid(
          state,
          { ...plan, actors: plan.actors.filter((a) => a.id === "leo"), kind: "avoidance", id: "overlap" },
          arrived,
          false,
        ),
      );
      const during = planningPeople(state, arrived).find((r) => r.characterId === "leo")!;
      assert(agendaBlocksFor(during.agenda!, arrived).some((b) => b.startMinute === plan.startMinute && !b.flexible));
      assert.equal(planningPeople(state, at(1020)).length, 1);
      assert(!socialPlanValid(state, plan, at(1020), false));
    }
  } finally {
    release();
  }
});

await runCase("resident-planning/meet-again", async () => {
  const now = new ZonedDate("2026-12-21T12:00:00Z", "UTC"),
    f = fixture(now),
    { state } = f;
  state.villageLife = { mode: "continuous", returnLimit: 4 };
  state.venues = state.venues.slice(0, 1);
  const release = configureVillageClock({ now: () => now, observe: async () => null });
  try {
    await f.service.reconcile(now);
    const input = readResidentPlanningInput(f.queued[0].input);
    const plan = input.context.plans[0]!;
    assert(input.context.inPassing && plan?.followThrough && plan.dateKey === "2026-12-22");
    const lines = f.encounter(input).encounter.lines;
    lines[0]!.text = "Shall we meet back here tomorrow at " + Math.floor(plan.startMinute / 60) + "?";
    lines[1]!.text = "Yes, I’ll be here.";
    for (const choice of [undefined, { offer: "hello", accept: "hello" }, { offer: "answer", accept: "hello" }]) {
      assert(!readResidentPlanningProposal({ lines, meetAgain: choice }, input.context).planId);
    }
    assert.throws(() =>
      readResidentPlanningProposal({ lines, planId: plan.id, planAgreement: ["hello", "answer"] }, input.context),
    );
    const raw = readResidentPlanningProposal({ lines, meetAgain: { offer: "hello", accept: "answer" } }, input.context);
    const recover = (lines: unknown[]) =>
      f.service.handler.recoverSavedResult(input, [
        savedStep(input.context.narration.opportunity.id, { lines, meetAgain: { offer: "hello", accept: "answer" } }),
      ]);
    const action = { id: "move", kind: "narration", text: "A chair slides closer." };
    const normal = recover([...lines, { ...action, actors: ["mara"] }]);
    const invalidReading = (error: any) => error.failure?.cause === "invalid_reply";
    for (const reader of [{ actors: ["mara"] }, { actorId: "mara" }])
      assert.throws(() => recover([...lines, { ...action, ...reader, read: "paper" }]), invalidReading);
    assert.throws(
      () =>
        readResidentPlanningProposal(
          {
            ...raw,
            encounter: {
              opportunityId: input.context.narration.opportunity.id,
              lines: [...lines, { ...action, actors: ["mara"], read: "paper" }],
            },
          },
          input.context,
          "saved-intent",
        ),
      invalidReading,
    );
    for (const variant of [{ actorId: "mara" }, { actorIds: ["mara"] }]) {
      const labelled = [
        { ...lines[0], actors: [lines[0].speakerId] },
        { ...lines[1], actorId: null },
        { ...action, ...variant },
      ];
      const alternate = recover(labelled);
      assert.deepEqual(alternate.proposal, normal.proposal);
      const saved = {
        ...alternate,
        proposal: {
          ...alternate.proposal,
          encounter: { opportunityId: input.context.narration.opportunity.id, lines: labelled },
        },
      };
      const retried = structuredClone(state);
      f.service.handler.apply(retried, input, saved, { retrying: true });
      const copy = structuredClone(state);
      f.service.handler.apply(copy, input, alternate, { retrying: false });
      assert.deepEqual(retried.episodes, copy.episodes);
      const episode = coerceVillageState(JSON.parse(JSON.stringify(copy))).episodes.records.at(-1)!;
      assert.deepEqual(
        episode.segments.map((s) => s.performedBy),
        [undefined, undefined, "mara"],
      );
      assert.equal(copy.residentPlans.plans[0]?.id, plan.id);
    }
    for (const bad of [
      {},
      { actorId: "leo", text: "Who knows?" },
      { ...action, actorId: "player" },
      { ...action, actorIds: ["absent"] },
      { ...action, actorId: "leo", actors: ["mara"] },
      { ...action, actorIds: ["leo"], actorId: "mara" },
      { ...action, actorId: "mara", speakerId: "leo" },
      { speakerId: "mara", actors: ["leo"], text: "No." },
      { speakerId: "mara", actors: ["mara", "leo"], text: "No." },
      { speakerId: "mara", actors: ["mara"], commands: [], text: "Hello." },
    ])
      assert.throws(() => recover([...lines, bad]));
    assert.equal(f.calls.length, 0);
    assert.throws(() =>
      readResidentPlanningProposal({ ...raw, planAgreement: ["answer", "hello"] }, input.context, "saved-intent"),
    );
    f.payload({ lines, meetAgain: { offer: "hello", accept: "answer" } });
    const result = await f.service.handler.generate(input);
    f.service.handler.apply(state, input, result, { retrying: false });
    assert.equal(f.calls.length, 1);
    assert.equal(state.residentPlans.plans[0]?.id, plan.id);
    assert(!spokenMeeting(state, now, ["mara", "leo"], plan));
    const declined = structuredClone(state);
    declined.residentPlans.plans = [];
    declined.eventAttempts!.decisions = [
      {
        at: now.toISOString(),
        result: "decline",
        people: ["leo", "mara"],
        kind: "reply",
        updates: 0,
        historical: false,
      },
    ];
    assert(!spokenMeeting(declined, now, ["mara", "leo"], plan));
    assert(!state.residentPlans.invitations?.length);
    assert.equal(coerceVillageState(state).residentPlans.plans.length, 1);
    assert(weeklyPlanner(state, "2026-12-21").events.some((e) => e.facts.some((t) => t.includes("Planned a meeting"))));
  } finally {
    release();
  }
});

await runCase("resident-planning/public-arrival", async () => {
  const base = new ZonedDate("2026-12-21T12:00:00Z", "UTC"),
    f = fixture(base),
    { state } = f;
  state.villageLife = { mode: "continuous", returnLimit: 4 };
  state.venues = state.venues.slice(0, 1);
  const newcomer = structuredClone(state.villagers[0]!);
  newcomer.characterId = "alex";
  newcomer.incarnation = "alex";
  newcomer.cardSnapshot.name = "Alex";
  state.villagers.push(newcomer);
  const pair = ["mara", "leo"];
  const meeting = socialPlanCandidates(state, base, pair).find((p) => p.kind === "meeting")!;
  const visit = socialPlanCandidates(state, base, ["alex"], "alex").find((p) => p.personal)!;
  assert(meeting && visit);
  visit.startMinute = meeting.startMinute;
  visit.endMinute = meeting.endMinute;
  acceptSocialPlan(state, [meeting], meeting.id, base);
  acceptSocialPlan(state, [visit], visit.id, base);
  const at = new ZonedDate(base.getTime() + (meeting.startMinute - 720 + 1) * 60000, "UTC");
  const group = new Map([[JSON.stringify(["square", f.zone]), [...pair, "alex"]]]);
  const paths = (world: typeof state) =>
    weeklyPlanner(world, meeting.dateKey).events.filter((e) => e.title === "Crossed paths");
  for (const mode of ["private", "scene", "ordinary"]) {
    const copy = structuredClone(state);
    if (mode === "private") copy.residentPlans.plans[1]!.privateTime = true;
    if (mode === "ordinary") copy.residentPlans.plans.pop();
    recordSocialAttendance(copy, at, new Set(mode === "scene" ? ["alex"] : []));
    assert.equal(paths(copy).length, 0);
    copy.processedActionIds.push(meeting.id + "-encounter");
    assert.equal(sharedVisits(copy, at, group).length, 0);
  }
  recordSocialAttendance(state, at, new Set());
  recordSocialAttendance(state, at, new Set());
  assert.deepEqual(
    sharedVisits(state, at, group).map((v) => v.actorIds),
    [pair],
  );
  const seen = paths(coerceVillageState(state));
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.people.length, 3);
  assert.equal(seen[0]!.lines.length, 0);
  assert(!seen[0]!.facts.join("").includes("planned"));
  const release = configureVillageClock({ now: () => at, observe: async () => null });
  try {
    await f.service.reconcile(at, true);
    const input = readResidentPlanningInput(f.queued[0].input);
    const lines = f.encounter(input).encounter.lines;
    lines[0]!.text = "My private code is bluebell.";
    f.payload({ lines });
    const result = await f.service.handler.generate(input);
    f.service.handler.apply(state, input, result, { retrying: false });
    assert(state.episodes.records.some((e) => e.segments.some((l) => l.content.includes("bluebell"))));
    await f.service.reconcile(at);
    const next = readResidentPlanningInput(f.queued[1].input);
    assert(next.context.inPassing);
    assert.deepEqual(next.context.narration.opportunity.actorIds, [...pair, "alex"]);
    assert(!JSON.stringify(buildResidentPlanningMessages(next.context)).includes("bluebell"));
  } finally {
    release();
  }
  const moving = structuredClone(state);
  moving.residences.push({ characterId: "alex", status: "pending" } as any);
  assert.equal(sharedVisits(moving, at, group).length, 0);
  const fresh = sharedVisits(state, at, group);
  assert.deepEqual(
    fresh.map((v) => v.actorIds),
    [[...pair, "alex"]],
  );
  state.processedActionIds.push(fresh[0]!.id);
  assert.equal(sharedVisits(state, at, group).length, 0);
});

await runCase("resident-planning/parallel-meetings", async () => {
  const base = new ZonedDate("2026-12-21T12:00:00Z", "UTC"),
    f = fixture(base),
    { state } = f;
  const at = (m: number) => new ZonedDate(base.getTime() + (m - 720) * 60000, "UTC");
  state.villageLife = { mode: "continuous", returnLimit: 8 };
  state.venues = state.venues.slice(0, 1);
  const pairs = [
    ["mara", "leo"],
    ["alex", "kit"],
  ];
  for (const id of pairs[1]!) {
    const r = structuredClone(state.villagers[0]!);
    r.characterId = id;
    r.incarnation = id;
    r.cardSnapshot.name = id;
    state.villagers.push(r);
  }
  for (const r of state.villagers) {
    r.cardSnapshot.capturedAt = f.at;
    const block = r.agenda!.day[0]!;
    r.agenda = agendaFixture({
      day: [
        { ...block, endMinute: 795 },
        { ...block, startMinute: 795, flexible: false, purpose: "ordinary", activity: "On duty" },
      ],
    });
  }
  for (const pair of pairs) {
    const offers = socialPlanCandidates(state, base, pair);
    const plan = offers.find((p) => p.kind === "meeting")!;
    assert(plan);
    acceptSocialPlan(state, offers, plan.id, base);
  }
  const [first, second] = state.residentPlans.plans;
  assert.equal(first!.startMinute, second!.startMinute);
  const during = at(first!.startMinute + 1);
  const captured = captureReturnContext(state, base);
  const historical = { ...state, ...captured.world };
  for (const world of [
    historical,
    {
      ...historical,
      narrative: {
        ...historical.narrative,
        receipts: [],
        conditions: [],
        situations: [{ status: "active", updatedAt: at(1120).toISOString() }],
      } as any,
    },
  ]) {
    const batch = returnCatchupOpportunities(world, base, at(1100), 4);
    assert.deepEqual(
      batch.opportunities
        .filter((o) => o.id.startsWith("social-plan-"))
        .map((o) => o.actorIds)
        .sort(),
      [...pairs].sort(),
    );
  }
  recordSocialAttendance(state, during, new Set());
  assert(state.residentPlans.plans.every((p) => p.status === "completed"));
  await f.service.reconcile(during, true);
  assert.deepEqual(
    f.queued.map((j) => j.input.context.narration.opportunity.actorIds),
    pairs,
  );
  const date = first!.dateKey,
    moment = during.getTime(),
    one = first!.id + "-encounter",
    two = second!.id + "-encounter";
  const routine = structuredClone(state);
  reserveEventAttempt(routine, "other", date, moment);
  assert(!eventAttemptAvailable(routine, date, moment, undefined, undefined, one));
  reserveEventAttempt(state, "first", date, moment, undefined, "resident", undefined, one);
  assert(!eventAttemptAvailable(state, date, moment, undefined, undefined, one));
  assert(!eventAttemptAvailable(state, date, moment));
  assert(eventAttemptAvailable(state, date, moment, undefined, undefined, two));
  assert(!eventAttemptAvailable(state, date, at(second!.endMinute).getTime(), undefined, undefined, two));
  const release = configureVillageClock({ now: () => during, observe: async () => null });
  try {
    const paid = structuredClone(state);
    for (const [i, j] of f.queued.entries()) {
      const input = readResidentPlanningInput(j.input);
      f.payload({
        lines: f.encounter(input).encounter.lines.map((line, index) => ({ ...line, speakerId: pairs[i]![index] })),
      });
      const result = await f.service.handler.generate(input);
      f.service.handler.apply(paid, input, result, { retrying: false });
    }
    assert.deepEqual(
      paid.episodes.records.filter((e) => e.opportunity).map((e) => e.actors.map((a) => a.id)),
      pairs,
    );
  } finally {
    release();
  }
  state.eventAttempts!.requests = Array.from({ length: 12 }, (_, i) => ({ id: String(i), wallTime: Date.now() }));
  assert(
    eventAttemptAvailable(state, date, moment, undefined, undefined, two),
    "Yesterday's calls do not block today's meeting.",
  );
  state.eventAttempts!.attempts[0]!.retries = planningAllowance(state) - 1;
  assert(
    !eventAttemptAvailable(state, date, moment, undefined, undefined, two),
    "Today's retries use Activity slots too.",
  );
});

await runCase("resident-planning/protected-initiative", async () => {
  // Two independent Agenda changes create a brief overlap before the next review.
  for (const [minutes, remaining] of [
    [4, 2],
    [60, 1],
  ] as const) {
    const start = new Date("2026-10-15T12:00:00Z");
    const { state } = fixture(start);
    state.backgroundPace = "balanced";
    state.villageLife = { mode: "continuous", returnLimit: 4 };
    state.eventAttempts = {
      lastAttemptAt: "",
      highWaterDate: "",
      attempts: Array.from({ length: 2 - remaining }, (_, n) => ({
        id: "prior" + n,
        date: "2026-10-15",
        at: start.toISOString(),
      })),
    };
    const [a, b] = state.villagers;
    const other = state.venues[1]!,
      outside = other.zones!.find((z) => z.kind !== "exterior")!;
    const block = a!.agenda!.day[0]!;
    a!.agenda!.activeDay = { dateKey: "2026-10-15", weekday: "Thursday", scheduleInformed: false, blocks: [block] };
    const where = { ...block, venueId: other.id, zoneId: outside.id };
    const boundary = 720 + minutes;
    const schedule = (b!.agenda!.activeDay = {
      dateKey: "2026-10-15",
      weekday: "Thursday",
      scheduleInformed: false,
      blocks: [
        { ...where, endMinute: boundary },
        { ...block, startMinute: boundary, endMinute: boundary + 30, flexible: false, purpose: "repair" as const },
        { ...where, startMinute: boundary + 30 },
      ],
    });
    const moment = (t: number) =>
      ({
        instant: new Date(start.getTime() + (t - 720) * 60000).toISOString(),
        timeZone: "UTC",
        minuteOfDay: t,
        localTime: "afternoon",
      }) as any;
    const pick = (t: number, conflicts = new Set<string>()) =>
      residentPlanningOpportunity(state, moment(t), start.toISOString(), conflicts);
    assert.equal(optionalPlanningReviews(state, start), 0);
    assert.equal(pick(720), null);
    const overlap = pick(boundary)!;
    assert.equal(overlap.kind, "encounter");
    assert.deepEqual(overlap.actorIds, ["mara", "leo"]);
    assert.notEqual(pick(boundary, new Set(["mara"]))?.kind, "encounter");
    assert.deepEqual(pick(boundary, new Set(["elsewhere"]))?.actorIds, overlap.actorIds);
    schedule.blocks[1]!.venueId = where.venueId;
    schedule.blocks[1]!.zoneId = where.zoneId;
    assert.equal(pick(720)?.kind, "routine", "Rescheduling immediately releases the opportunity");
    Object.assign(schedule.blocks[1]!, { venueId: block.venueId, zoneId: block.zoneId });
    const episode = {
      capturedAt: moment(boundary).instant,
      actors: overlap.actorIds.map((id) => ({ id, incarnation: "one", zoneId: block.zoneId })),
      segments: overlap.actorIds.map((speakerId) => ({ speakerId, role: "assistant", heardBy: ["player"] })),
    } as any;
    state.episodes.records.push(
      Object.assign(episode, {
        sceneId: "player-scene",
        room: { kind: "room", placeId: "square", zoneId: block.zoneId },
      }),
    );
    assert.equal(
      pick(boundary)?.kind,
      "encounter",
      "Speaking only to the player does not establish a shared conversation",
    );
    for (const line of episode.segments) line.heardBy.push("leo", "mara");
    assert.notEqual(pick(boundary)?.kind, "encounter", "The witnessed Scene used this encounter");
    assert.equal(state.eventAttempts.attempts.length, 2 - remaining);
    state.episodes.records.pop();
    assert.equal(pick(boundary)?.kind, "encounter", "Retry can replace the conversation");
    state.episodes.records.push({ ...episode, sceneId: undefined, opportunity: overlap });
    assert.deepEqual(visitOnArrival(state, "square", block.zoneId!, ["leo", "mara"], episode.capturedAt), {
      recentlyTogether: ["mara", "leo"],
    });
    assert.equal(visitOnArrival(state, "square", block.zoneId!, ["leo"], episode.capturedAt), undefined);
    assert.equal(
      visitOnArrival(state, "square", block.zoneId!, ["leo", "mara"], moment(boundary + 61).instant),
      undefined,
    );
  }
  const noon = new Date("2026-10-15T12:00:00Z");
  const { state } = fixture(noon);
  state.backgroundPace = "balanced";
  state.villageLife = { mode: "continuous", returnLimit: 4 };
  const third = structuredClone(state.villagers[0]!);
  third.characterId = "third";
  state.villagers.push(third);
  for (const population of [3, 6, 12])
    for (const futureFree of [0, 4]) {
      const village = structuredClone(state);
      while (village.villagers.length < population)
        village.villagers.push({ ...structuredClone(third), characterId: "extra-" + village.villagers.length });
      const slots = personalPlans(village, "mara", new ZonedDate(noon, "UTC"), new Set(), {
        available: 4,
        free: 4,
        futureFree,
      });
      const expanded = personalPlans(
        village,
        "mara",
        new ZonedDate(noon, "UTC"),
        new Set(),
        { available: 4, free: 4, futureFree },
        new Set(),
        true,
      );
      assert(expanded.length <= 60);
      if (futureFree)
        assert(
          expanded.some(
            (p) => p.kind === "meeting" && p.startMinute >= 360 && p.startMinute < 720 && p.dateKey === "2026-10-16",
          ),
          "An available next morning survives an afternoon review",
        );
      else assert(expanded.every((p) => p.dateKey === "2026-10-15"));
      const meetings = slots.filter((s) => s.kind === "meeting");
      assert(slots.length <= 12);
      assert(new Set(meetings.flatMap((m) => m.actors.map((a) => a.id))).size >= 3);
      assert(slots.some((p) => p.personal));
      for (const m of meetings)
        assert(
          meetings.some(
            (other) =>
              other.dateKey === m.dateKey &&
              m.startMinute !== other.startMinute &&
              m.venueId === other.venueId &&
              m.zoneId === other.zoneId &&
              m.actors.every((a) => other.actors.some((b) => b.id === a.id)),
          ),
          "Each companion gets a same-place alternative when free all day",
        );
    }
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
      kind: "freeTime",
      people: [r.characterId],
      result: "outing",
      invitationOffered: r !== third,
      historical: false,
      updates: 0,
    })),
  };
  const here = residentPlanningOpportunity(
    state,
    { instant: noon.toISOString(), timeZone: "UTC", minuteOfDay: 720 } as any,
    noon.toISOString(),
  )!;
  assert.equal(here.kind, "encounter", "A shared visit comes before an unbooked invitation");
  state.processedActionIds.push(here.id);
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
  const remainingPair = pick(720)!;
  assert.equal(remainingPair.kind, "encounter");
  state.processedActionIds.push(remainingPair.id);
  assert.deepEqual(
    pick(720)?.actorIds,
    ["mara"],
    "If the priority resident becomes unavailable the next one can act immediately",
  );
  state.eventAttempts.decisions = [];
  state.processedActionIds = [];
  assert.equal(pick(720)?.kind, "encounter", "With no recent imbalance a shared encounter still gets a chance");
});
await runCase("resident-planning/initiative/follow-through", async () => {
  await verifyTimeAlone();
  verifyCompetingOverlaps();
  await verifySoloFollowThrough();
});
await runCase("resident-planning/terms", async () => {
  for (const mode of ["private", "shared", "revised", "conflict", "dropped", "pair"] as const)
    await intentionCase(mode);
  await verifyInitiative(false);
  await verifyInitiative(false, true);
  await verifyInitiative(true);
});
async function verifyTimeAlone() {
  const now = new Date("2026-10-15T12:00:00Z");
  const f = fixture(now);
  const opts = { retrying: false };
  f.state.villageLife = { mode: "continuous", returnLimit: 4 };
  for (const [i, v] of f.state.villagers.entries()) {
    const venue = f.state.venues[i]!;
    v.agenda = agendaFixture({
      day: [
        {
          startMinute: 0,
          endMinute: 1440,
          venueId: venue.id,
          zoneId: venue.zones!.find((z) => z.kind !== "exterior")!.id,
          activity: "Sketch in peace",
          flexible: true,
        },
      ],
    });
  }
  const release = configureVillageClock({ now: () => now, observe: async () => null });
  try {
    await f.service.reconcile(now);
    const input = readResidentPlanningInput(f.queued.pop().input);
    const menu = JSON.parse(String(buildResidentPlanningMessages(input.context)[1].content));
    const focus = menu.personalPlans.focus.find((a: any) => a.alone)!;
    assert(focus?.code && focus.alone.from && focus.alone.until);
    assert.deepEqual(Object.keys(focus.alone), ["from", "until"]);
    assert.throws(() => readResidentPlanningProposal({ next: { timeAlone: "A8" } }, input.context));
    const why = "I need some space to sketch.";
    const reserve = { next: { timeAlone: focus.code, why } };
    f.payload(reserve);
    const generated = await f.service.handler.generate(input);
    assert.deepEqual(
      f.service.handler.recoverSavedResult!(input, [
        {
          key: "resident-planning:gm:" + input.context.narration.opportunity.id,
          status: "completed",
          response: { finishReason: "stop", content: JSON.stringify(reserve) },
        },
      ] as any),
      generated,
    );
    const copy = structuredClone(f.state);
    f.service.handler.apply(copy, input, generated, opts);
    const loaded = coerceVillageState(copy);
    const p = loaded.residentPlans.plans.at(-1)!;
    assert(p.privateTime && p.personal && p.continuation?.hold && p.status === "planned");
    const logged = loaded.eventAttempts!.decisions!.at(-1)!;
    assert.equal(logged.result, "protectedTime");
    for (const result of ["protectedTime", "outing"]) {
      logged.result = result;
      const week = weeklyPlanner(loaded, p.dateKey);
      assert.equal(week.activity?.[p.actors[0]!.id]!.outings, 0);
      assert(!JSON.stringify(week).includes("Personal outing"));
    }
    const peer = input.context.plans.find((q) => q.kind === "meeting")!;
    const clash = { ...peer, dateKey: p.dateKey, startMinute: p.startMinute, endMinute: p.endMinute };
    assert(socialPlanValid(f.state, clash, now));
    assert(!socialPlanValid(loaded, clash, now));
    assert(!JSON.stringify(p).includes(why));
    assert(!socialPlanValid(f.state, { ...p, continuation: { ...p.continuation, owner: "someone-else" } }, now));
    const owner = loaded.villagers.find((v) => v.characterId === p.actors[0]!.id)!;
    const held = agendaBlocksFor(owner.agenda!, now).find((b) => b.commitmentId === p.id);
    assert(held?.activity === "Sketch in peace" && !held.flexible);
    const actor = owner.characterId;
    const local = new ZonedDate(now, "UTC");
    const later = new ZonedDate(new Date(now.getTime() + (p.endMinute + 5 - 720) * 60000), "UTC");
    const remainder = personalFocus(loaded, actor, later).find(
      (a) => a.key === p.continuation!.key && a.status === "planned",
    )!;
    const second = privateAgendaTime(loaded, actor, later, remainder, []);
    assert(second && second.startMinute >= p.endMinute);
    const full = structuredClone(loaded);
    const reservation = full.villagers
      .find((v) => v.characterId === actor)!
      .agenda!.reservations!.find((r) => r.id === p.id)!;
    Object.assign(reservation, { startMinute: 720, endMinute: 960 });
    assert(!personalFocus(full, actor, local).some((f) => f.key === p.continuation!.key));
    for (const [startMinute, endMinute] of [
      [720, 780],
      [780, 840],
      [900, 960],
      [720, 931],
    ] as const) {
      const split = structuredClone(loaded);
      split.residentPlans.plans = [];
      const agenda = split.villagers.find((v) => v.characterId === actor)!.agenda!;
      agenda.reservations = [
        {
          ...agenda.reservations!.find((r) => r.id === p.id)!,
          startMinute,
          endMinute,
          replaces: "flexible",
          continues: undefined,
        },
      ];
      const remaining = personalFocus(split, actor, local).filter(
        (a) => a.key === p.continuation!.key && a.status === "planned",
      );
      const offered = personalFocus(split, actor, local, [
        { dateKey: p.dateKey, startMinute: 840, endMinute: 900 },
      ]).filter((a) => a.key === p.continuation!.key && a.status === "planned");
      assert.deepEqual(remaining.map((a) => a.from).sort(), offered.map((a) => a.from).sort());
      const possible = remaining.flatMap((a) => privateAgendaTime(split, actor, local, a, []) ?? []);
      assert.equal(possible.length > 0, endMinute !== 931);
      assert(possible.every((a) => a.startMinute >= endMinute || a.endMinute <= startMinute));
    }
    owner.agenda!.activeDay = {
      dateKey: p.dateKey,
      weekday: "Thursday",
      scheduleInformed: false,
      blocks: [{ ...owner.agenda!.day[0]!, activity: "Changed after scheduling" }],
    };
    assert(!socialPlanValid(loaded, p, now));
    assert(!agendaBlocksFor(owner.agenda!, now).some((b) => b.commitmentId === p.id));
    assert(
      loaded.villagers
        .find((v) => v.characterId === p.actors[0]!.id)
        ?.agenda?.reservations?.some((r) => r.continues === p.continuation!.key),
    );
    const tampered = structuredClone(input);
    tampered.context.personal!.life!.focus.find((x) => x.alone)!.alone!.startMinute--;
    await assert.rejects(() => f.service.handler.generate(tampered));
    assert.equal(f.calls.length, 1);
    f.payload({
      next: {
        invite: input.context.personal!.choices.find((c) => c.id === peer.id)!.option,
        topic: "Spend an hour together?",
      },
    });
    f.service.handler.apply(f.state, input, await f.service.handler.generate(input), opts);
    await f.service.reconcile(now);
    const reply = readResidentPlanningInput(f.queued.pop().input);
    const offer = JSON.parse(String(buildResidentPlanningMessages(reply.context)[1].content));
    const code = offer.personalPlans.focus.find((a: any) => a.alone)?.code;
    assert(code);
    assert.throws(() => readResidentPlanningProposal({ answer: "accept", timeAlone: code }, reply.context));
    assert.throws(() =>
      readResidentPlanningProposal({ answer: "decline", counter: "T1", timeAlone: code }, reply.context),
    );
    f.payload({ answer: "decline", timeAlone: code, why });
    f.service.handler.apply(f.state, reply, await f.service.handler.generate(reply), opts);
    const after = coerceVillageState(f.state);
    assert.equal(after.residentPlans.plans.length, 1);
    const alone = after.residentPlans.plans[0]!;
    assert(alone.privateTime && alone.actors[0]?.id === reply.context.personal!.reply!.to);
    assert.equal(alone.startMinute, peer.startMinute);
    assert.equal(after.eventAttempts!.decisions!.at(-1)!.result, "decline");
    assert(!JSON.stringify(weeklyPlanner(after, alone.dateKey)).includes("Personal outing"));
    assert.equal(
      agendaBlocksFor(
        after.villagers.find((v) => v.characterId === alone.actors[0]!.id)!.agenda!,
        new ZonedDate(alone.dateKey + "T12:00:00Z", "UTC"),
      ).find((b) => b.commitmentId === alone.id)?.activity,
      "Sketch in peace",
    );
    assert(!socialPlanValid(after, peer, now));
    assert(
      !JSON.stringify(
        captureContinuityContext(after, [reply.context.personal!.reply!.by], "later", now.toISOString()).prompt,
      ).includes(why),
    );
  } finally {
    release();
  }
}
function verifyCompetingOverlaps() {
  const now = new Date("2026-10-15T12:00:00Z");
  const { state } = fixture(now);
  state.villageLife = { mode: "continuous", returnLimit: 4 };
  state.backgroundPace = "balanced";
  const other = state.venues[1]!;
  const block = state.villagers[0]!.agenda!.day[0]!;
  for (const id of ["one", "two"]) {
    const resident = structuredClone(state.villagers[0]!);
    resident.characterId = id;
    resident.incarnation = id;
    resident.agenda!.activeDay = {
      dateKey: "2026-10-15",
      weekday: "Thursday",
      scheduleInformed: false,
      blocks: [
        { ...block, endMinute: 720 },
        {
          ...block,
          startMinute: 720,
          endMinute: 750,
          flexible: false,
          venueId: other.id,
          zoneId: other.zones!.find((z) => z.kind !== "exterior")!.id,
          purpose: "repair",
          activity: "Private errand",
        },
        { ...block, startMinute: 750 },
      ],
    };
    state.villagers.push(resident);
  }
  const pick = (blocked: string[] = []) =>
    residentPlanningOpportunity(
      state,
      { instant: now.toISOString(), timeZone: "UTC", minuteOfDay: 720 } as any,
      now.toISOString(),
      new Set(blocked),
    );
  const selected = pick()!;
  assert.deepEqual(selected.actorIds, ["one", "two"], "A short player-arranged overlap precedes an all-day one");
  assert(!JSON.stringify(selected).includes("Private errand"));
  assert.deepEqual(pick(["one"])?.actorIds, ["mara", "leo"], "A Scene retains control of its participants");
  state.processedActionIds.push(selected.id);
  assert.deepEqual(pick()?.actorIds, ["mara", "leo"], "The same opportunity cannot repeat");
}
async function verifySoloFollowThrough() {
  let now = new Date("2026-10-15T12:00:00Z");
  const f = fixture(now);
  f.state.villagers.pop();
  f.state.villageLife = { mode: "continuous", returnLimit: 4 };
  const owner = continuityActor(f.state, "mara")!;
  retainNativeFact(
    f.state,
    {
      id: "solo-wish",
      kind: "initialization",
      targetId: "mara",
      revision: 1,
      text: "I want to learn to draw.",
      witnesses: ["mara"],
    },
    f.at,
    { class: "desire", owner },
  );
  const release = configureVillageClock({ now: () => now, observe: async () => null });
  const next = async () => {
    f.state.simulatedThrough = now.toISOString();
    await f.service.reconcile(now);
    return readResidentPlanningInput(f.queued.pop().input);
  };
  try {
    const first = await next();
    function soloVisit(context: typeof first.context) {
      const menu = JSON.parse(String(buildResidentPlanningMessages(context)[1].content));
      return { visit: menu.soloOutings[0].code };
    }
    const wish = first.context.narration.context.prompt.entries.find((e) => e.class === "desire")!.id;
    const outcome = { kind: "setback", visit: "h:0", basis: "self", text: "I need help getting the angle right." };
    const why = "I need quiet while the paint dries.";
    const keeping = { next: { continue: "A1", why }, review: { visit: "outdated", kind: "progress" } };
    assert.deepEqual(
      readResidentPlanningProposal({ next: { continue: "A1" }, review: keeping.review }, first.context),
      readResidentPlanningProposal({ next: "rest" }, first.context),
    );
    const resumed = f.service.handler.recoverSavedResult!(first, [
      {
        key: "resident-planning:gm:" + first.context.narration.opportunity.id,
        status: "completed",
        response: { finishReason: "stop", content: JSON.stringify(keeping) },
      },
    ] as any);
    const quiet = structuredClone(f.state);
    f.service.handler.apply(quiet, first, resumed, { retrying: false });
    const stayed = coerceVillageState(quiet);
    assert.equal(stayed.residentPlans.plans.length, 0);
    assert(stayed.episodes.records.at(-1)?.segments.some((s) => s.content === why));
    assert(!stayed.continuity.versions.some((v) => v.text === why));
    assert.throws(
      () => readResidentPlanningProposal({ next: "rest", review: outcome }, first.context),
      /completed solo visit/,
    );
    const picked = {
      intention: { text: "Discard this separate invalid note.", about: "mara" },
      next: {
        ...soloVisit(first.context),
        activity: "I will practise perspective.",
        pursue: "W1",
        wish: "I want to improve my drawings.",
      },
    };
    f.payload(picked);
    const result = await f.service.handler.generate(first);
    assert.deepEqual(
      f.service.handler.recoverSavedResult!(first, [
        {
          key: "resident-planning:gm:" + first.context.narration.opportunity.id,
          status: "completed",
          response: { finishReason: "stop", content: JSON.stringify(picked) },
        },
      ] as any),
      result,
    );
    assert.equal(f.calls.length, 1);
    f.service.handler.apply(f.state, first, result, { retrying: false });
    assert(!f.state.continuity.versions.some((v) => v.text === picked.intention.text));
    const plan = f.state.residentPlans.plans.at(-1)!;
    assert.equal(plan.wishId, wish);
    assert.equal(f.state.continuity.versions.filter((v) => v.class === "desire").length, 1);
    now = new Date("2026-10-15T00:00:00Z");
    now.setUTCHours(0, plan.startMinute + 1);
    await f.service.settleAttendance(now);
    assert.equal(f.state.residentPlans.plans.at(-1)?.status, "completed");
    assert(plan.wishVersion, "a personal outing keeps its original Wish version");
    const during = await next();
    const capture = during.context.narration;
    assert.equal(capture.room?.soloWish, wish);
    const soloPacket = JSON.parse(String(buildResidentPlanningMessages(during.context)[1].content));
    assert.equal(soloPacket.privateWish, "I want to learn to draw.");
    assert(soloPacket.place);
    assert.throws(() =>
      readResidentPlanningProposal({ discovery: { visible: "I read a sign.", read: true } }, during.context),
    );
    for (const result of ["quiet", "attempt", "unmarked", "success"]) {
      const copy = structuredClone(f.state);
      const visible =
        result === "success"
          ? "Mara masters the technique and draws the building from memory."
          : "Mara tries to draw but the pencil breaks.";
      const raw =
        result === "quiet"
          ? {}
          : { discovery: { visible, ...(result !== "unmarked" && { fulfilled: result === "success" }) } };
      f.payload(raw);
      const response = await f.service.handler.generate(during);
      assert.deepEqual(
        f.service.handler.recoverSavedResult!(during, [savedStep(capture.opportunity.id, raw)]),
        response,
      );
      f.service.handler.apply(copy, during, response, { retrying: false });
      const saved = coerceVillageState(copy);
      const goal = saved.continuity.versions.findLast((v) => v.rootId === wish)!;
      assert.equal(goal.closed?.reason, result === "success" ? "fulfilled" : undefined);
      const episode = saved.episodes.records.find((e) => e.opportunity?.id === capture.opportunity.id);
      if (result !== "quiet") {
        assert.equal(episode?.segments[0].content, visible);
        assert.equal(episode?.segments[0].performedBy, "mara");
        assert.deepEqual(episode?.segments[0].heardBy, ["mara"]);
        assert(
          saved.continuity.versions.some(
            (v) => v.class === "experience" && v.sources.some((s) => s.episodeId === episode?.id),
          ),
        );
      }
      const before = structuredClone(copy.continuity);
      f.service.handler.apply(copy, during, response, { retrying: false });
      assert.deepEqual(copy.continuity, before);
      const cancelled = structuredClone(f.state);
      cancelled.residentPlans.plans.at(-1)!.status = "cancelled";
      if (result !== "quiet") {
        const previous = now;
        now = new Date("2026-10-16T12:00:00Z");
        const tomorrow = fixture(now);
        Object.assign(tomorrow.state, saved);
        tomorrow.state.simulatedThrough = now.toISOString();
        await tomorrow.service.reconcile(now);
        const again = readResidentPlanningInput(
          tomorrow.queued.find((q) => q.input.context.personal?.initiative)?.input,
        );
        const menu = JSON.parse(String(buildResidentPlanningMessages(again.context)[1].content));
        assert(JSON.stringify(menu).includes(visible), "The next decision has the accepted solo event");
        assert.equal(!!menu.activeWishes?.some((w: any) => w.id === wish), result !== "success");
        assert.equal(!!menu.recentVisits?.some((v: any) => v.pursuit), result !== "success");
        if (result === "success") {
          assert(!menu.continuity.entries.some((e: any) => e.parent === wish && e.current));
          assert.throws(() =>
            readResidentPlanningProposal(
              { next: { ...soloVisit(again.context), activity: picked.next.activity, pursue: "W1" } },
              again.context,
            ),
          );
        }
        now = previous;
      }
      assert.throws(() => f.service.handler.apply(cancelled, during, response, { retrying: false }));
    }
    now = new Date("2026-10-16T12:00:00Z");
    const follow = await next();
    const packet = JSON.parse(String(buildResidentPlanningMessages(follow.context)[1].content));
    outcome.visit = packet.recentVisits[0].review;
    assert(outcome.visit);
    const review = packet.recentVisits[0];
    const pursuit = packet.activeWishes.find((w: any) => w.id === wish);
    assert.equal(review.pursuit, pursuit.code);
    assert.deepEqual(pursuit.previousApproaches, [picked.next.activity]);
    const repeat = readResidentPlanningProposal(
      {
        next: { ...soloVisit(follow.context), activity: picked.next.activity, pursue: pursuit.code },
      },
      follow.context,
    );
    assert.equal(repeat.planWishId, wish);
    assert(!repeat.keep.some((k: any) => k.text === picked.next.activity));
    const clock = (m: number) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
    assert.equal(review.from, clock(plan.startMinute));
    assert.equal(review.until, clock(plan.endMinute));
    assert.deepEqual(review.witnessed, []);
    const separate = structuredClone(follow.context);
    separate.personal!.recent!.find((v) => v.review === review.review)!.separateConversation = true;
    const confused = readResidentPlanningProposal(
      {
        next: "rest",
        review: { ...outcome, basis: "self", text: "The evening brought a conversation with my neighbour." },
      },
      separate,
    );
    assert(!confused.reflection);
    for (const bad of [
      { ...outcome, basis: 23 },
      { ...outcome, visit: "other" },
      { visit: outcome.visit, kind: "unchanged", text: "bad" },
    ]) {
      const valid = readResidentPlanningProposal(
        { review: bad, next: { ...soloVisit(follow.context), activity: "I will draw." } },
        follow.context,
      );
      assert(valid.planId);
      assert(valid.intent && !("outcome" in valid.intent));
    }
    for (const basis of [undefined, "h:unknown", outcome.visit]) {
      const invented = { ...outcome, basis, text: "That earlier conversation happened on this outing." };
      const response = readResidentPlanningProposal({ next: "rest", review: invented }, follow.context);
      assert.equal(response.reflection, undefined);
      assert.deepEqual(response.intent, { outcome: { kind: "unchanged", visit: outcome.visit } });
    }
    assert.equal(packet.recentVisits[0].purpose, "I will practise perspective.");
    for (const result of [{ next: "rest" }, { next: "rest", review: { kind: "unchanged", visit: outcome.visit } }]) {
      f.payload(result);
      const quiet = structuredClone(f.state);
      f.service.handler.apply(quiet, follow, await f.service.handler.generate(follow), { retrying: false });
      assert(coerceVillageState(quiet).residentPlans.plans.at(-1)?.reviewed);
      assert.equal(quiet.continuity.versions.length, f.state.continuity.versions.length);
    }
    for (const retire of [undefined, "withdrawn"]) {
      const changed = structuredClone(f.state);
      f.payload({
        review: outcome,
        next: { thought: "I want to try drawing landscapes instead.", wish: true, replace: "W1", retire },
      });
      f.service.handler.apply(changed, follow, await f.service.handler.generate(follow), { retrying: false });
      const after = coerceVillageState(changed);
      assert(after.continuity.versions.some((v) => v.text === outcome.text));
      const goal = after.continuity.versions.findLast((v) => v.rootId === wish)!;
      assert.equal(goal.text, "I want to try drawing landscapes instead.");
      assert.equal(goal.closed?.reason, retire);
    }
    const before = f.calls.length;
    for (const kind of ["progress", "discovery", "setback"]) {
      f.payload({
        review: { ...outcome, kind },
        next: kind === "progress" ? { ...soloVisit(follow.context), activity: "Practise again." } : "rest",
      });
      const saved = await f.service.handler.generate(follow);
      const copy = kind === "setback" ? f.state : structuredClone(f.state);
      f.service.handler.apply(copy, follow, saved, { retrying: false });
      const after = coerceVillageState(structuredClone(copy));
      const note = after.continuity.versions.find((v) => v.text === outcome.text)!;
      assert(note, "Insight persists across reload");
      assert.equal(note.parentId, wish);
      assert.equal(note.class, "motivation");
      assert(note.sources.some((s) => s.kind === "knowledge" && s.actorId === "mara"));
      assert(!after.continuity.versions.findLast((v) => v.rootId === wish)?.closed);
      assert(weeklyPlanner(after, "2026-10-16").events.some((e) => e.memories.some((m) => m.text === outcome.text)));
    }
    assert.equal(f.calls.length - before, 3, "One existing free-time request for each scenario");
    assert(!f.views("player").some((v) => v.version.text === outcome.text));
    now = new Date("2026-10-17T12:00:00Z");
    const again = await next();
    assert(!again.context.personal?.recent?.some((v) => v.review));
    assert(JSON.stringify(buildResidentPlanningMessages(again.context)).includes(outcome.text));
  } finally {
    release();
  }
}
async function checkInvitationHistory(
  state: ReturnType<typeof fixture>["state"],
  now: Date,
  baseline: ReturnType<typeof readResidentPlanningInput>,
) {
  const { by, to } = baseline.context.personal!.reply!;
  const owner = continuityActor(state, to)!;
  const sender = continuityActor(state, by)!;
  const promise = "I would like to test the paper kites, but please leave the red one at home.";
  const latest = "I am returning the library books.";
  const prior = fixture(now);
  Object.assign(prior.state, structuredClone(state));
  const history = prior.state.episodes;
  const add = (id: string, who: typeof sender, text: string, heard = true) => {
    const at = new Date(now.getTime() - (100 - history.revision) * 60000).toISOString();
    const actors = [owner, ...(who === owner ? [] : [who])].map(({ id, incarnation }) => ({
      id,
      incarnation,
      zoneId: prior.zone,
    }));
    history.records.push({
      format: 1,
      id,
      sceneId: id,
      submissionId: id,
      operationId: id,
      seed: state.seed,
      actors,
      capturedAt: at,
      acceptedAt: at,
      responseDigest: "a".repeat(64),
      admittedContinuityRevision: 0,
      privateInput: "Unspoken guidance",
      grounding: [],
      segments: [
        {
          id: id + "-line",
          role: "assistant",
          kind: "dialogue",
          speakerId: who.id,
          name: who.id,
          content: text,
          at,
          heardBy: heard ? actors.map((a) => a.id) : [who.id],
          zoneId: prior.zone,
        },
      ],
      continuityVersionIds: [],
      offered: [],
      commandReceipts: [],
      dependencies: {},
    });
    history.revision++;
  };
  add("kite", sender, promise);
  const hidden = "A private ambition of " + by;
  const aims = state.continuity.versions.filter((v) => v.text.startsWith(hidden));
  assert.equal(aims.length, 1);
  const aim = aims[0]!;
  history.records.at(-1)!.holderDependencies = {
    [continuityHolderKey(sender)]: { "kite-line": [continuityVersionUnit(aim.id)] },
  };
  const change = "Actually, I can make an exception for the red one.";
  add("change", sender, change);
  add("leaving", sender, "I am going for lunch.");
  add("unknown", sender, "Test the paper kites in a storm.", false);
  add("former", { ...sender, incarnation: "previous" }, "Test the paper kites at midnight.");
  for (let i = 0; i < 12; i++) add("shelf-" + i, owner, "The books are out of order. ".repeat(42));
  add("latest", owner, latest);
  const choose = (incarnation: string, bytes = 4200) =>
    selectEpisodeHistory(
      history,
      prior.state.continuity,
      [owner],
      { contacts: new Map([[by, incarnation]]), at: now.toISOString() },
      bytes,
    );
  const planning = choose(sender.incarnation);
  assert(planning.partial && planning.bytes <= 4200);
  assert(planning.episodes.some((e) => e.id === "leaving"));
  assert.equal(planning.episodes.at(-1)?.id, "latest");
  assert(!JSON.stringify(planning.episodes).includes("in a storm"));
  // Allow the two recent exchanges and just one of the two incarnations.
  const narrow = choose(sender.incarnation, 50000)
    .episodes.filter((e) => ["shelf-11", "latest", "former"].includes(e.id))
    .reduce((bytes, e) => bytes + Buffer.byteLength(JSON.stringify(e)), 0);
  assert(choose(sender.incarnation, narrow).episodes.some((e) => e.id === "leaving"));
  assert(!choose("previous", narrow).episodes.some((e) => e.id === "leaving"));
  assert.equal(choose(sender.incarnation, 0).episodes.length, 0);
  add("cancelled", sender, "I changed my mind. ".repeat(240));
  add("later", sender, "The bell is ringing.");
  const crowded = choose(sender.incarnation);
  assert(crowded.episodes.some((e) => e.id === "later"));
  assert(!crowded.episodes.some((e) => ["kite", "change", "leaving", "cancelled"].includes(e.id)));
  history.records.splice(-2);
  history.revision -= 2;
  const replay = fixture(now);
  Object.assign(replay.state, coerceVillageState(prior.state));
  await replay.service.reconcile(now);
  const input = readResidentPlanningInput(replay.queued[0].input);
  const packet = JSON.parse(String(buildResidentPlanningMessages(input.context)[1].content));
  const text = JSON.stringify(packet);
  assert(text.includes(promise), "An old answer from the sender should survive unrelated activity");
  assert(text.indexOf(promise) < text.indexOf(latest));
  assert(!text.includes("in a storm") && !text.includes("Unspoken guidance"));
  const former = packet.continuity.history.episodes.find((e: any) => e.id === "former");
  if (former) {
    assert(former.formerActors.includes(by));
    assert.equal(former.segments[0].saidBy, undefined);
  }
  assert(text.includes(change) && text.indexOf(promise) < text.indexOf(change));
  assert.deepEqual(input.context.plans, baseline.context.plans);
  assert.deepEqual(input.context.personal?.counters, baseline.context.personal?.counters);
  assert.deepEqual(packet.contacts[0].conversations, ["kite", "change", "leaving"]);
  assert.equal(packet.player, undefined);
  assert.equal(replay.calls.length, 0);
  const tight = fixture(now);
  Object.assign(tight.state, structuredClone(replay.state));
  const amendment = tight.state.episodes.records.find((e) => e.id === "change")!;
  amendment.segments = Array.from({ length: 12 }, (_, i) => ({
    ...amendment.segments[0]!,
    id: "change-" + i,
    content: change.repeat(24),
  }));
  await tight.service.reconcile(now);
  const smaller = readResidentPlanningInput(tight.queued[0].input);
  const request = JSON.stringify(buildResidentPlanningMessages(smaller.context));
  assert(!request.includes(promise), "An older account cannot bypass an omitted amendment");
  assert(request.includes(latest));
  assert.deepEqual(smaller.context.plans, input.context.plans);

  // The sender keeps their own private reasons.
  assert(!text.includes(hidden));
  replay.payload({ answer: "decline" });
  const result = await replay.service.handler.generate(input);
  assert.equal(replay.calls.length, 1);
  const declined = structuredClone(replay.state);
  replay.service.handler.apply(declined, input, result, { retrying: false });
  assert.equal(declined.residentPlans.plans.length, 0);
  assert.equal(declined.residentPlans.invitations?.length, 0);

  const key = continuityHolderKey(sender);
  const target = replay.state.continuity.records.find((r) => r.id === aim.rootId)!;
  replay.state.continuity = protectContinuity(
    replay.state.continuity,
    { id: target.id, recordRevision: target.revision, heads: { [key]: target.heads[key].revision } },
    [sender],
    "withdraw-basis",
    now.toISOString(),
    { forget: true },
  );
  await assert.rejects(replay.service.handler.generate(input), /protected continuity|protection changed/);
  assert.equal(replay.calls.length, 1);
}

async function verifyInitiative(simulation: boolean, repeat = false) {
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
        text:
          "A private ambition of " +
          id +
          (id === "mara"
            ? " is to hear how Leo spent his afternoon."
            : " is to have Mara ask me how my afternoon went."),
        witnesses: [id],
      },
      f.at,
      { class: "desire", owner: continuityActor(f.state, id)! },
    );
    const { id: person, incarnation } = continuityActor(f.state, id === "mara" ? "leo" : "mara")!;
    if (!repeat) f.state.continuity.versions.at(-1)!.wishPartner = { id: person, incarnation };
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
  } else f.state.villageLife = { mode: "continuous", returnLimit: 2 };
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
    const preferred = JSON.parse(String(buildResidentPlanningMessages(input.context)[1].content));
    const oldCapture = structuredClone(input.context);
    oldCapture.groundedChoices = 4;
    delete oldCapture.personal!.intentions;
    delete oldCapture.personal!.initiative;
    const choice = input.context.personal!.choices.find((c) => c.id === offered.id)!;
    const slot = preferred.people.flatMap((p: any) => p.invitations).find((o: any) => o.code === choice.option);
    const row = {
      place: slot.where,
      date: offered.dateKey,
      from: slot.from,
      visit: input.context.personal!.choices.find((c, i) => {
        const p = input.context.plans[i]!;
        return (
          !c.person &&
          p.venueId === offered.venueId &&
          p.zoneId === offered.zoneId &&
          p.dateKey === offered.dateKey &&
          p.startMinute === offered.startMinute &&
          p.endMinute === offered.endMinute
        );
      })?.option,
    };
    const simple = {
      invite: input.context.personal!.choices.find((c) => c.id === offered.id)!.option,
      message:
        "Would you like to fly a kite this afternoon? I have been thinking about our first attempt, and I would love to show you the new design. The wind looks perfect for a second try. I could bring the old one along, too, so we can compare them side by side.",
      why: "I am secretly practising for the contest.",
      pursue: "W1",
      flexible: true,
    };
    const opts = { retrying: false, simulation, simulationId: step };
    const aim = preferred.activeWishes[0].id;
    assert.equal(preferred.activeWishes.length, 1);
    if (repeat) {
      const original = f.state.continuity.versions.find((v) => v.rootId === aim)!;
      const wish = original.text;
      for (const next of [
        { invite: simple.invite, topic: "Fly our kites together", wish },
        { visit: preferred.soloOutings[0].code, activity: "Test the kite.", wish },
        { thought: wish, wish: true },
      ]) {
        const recovered = f.service.handler.recoverSavedResult(input, [savedStep(opportunity.id, { next })]);
        const copy = structuredClone(f.state);
        f.service.handler.apply(copy, input, recovered, opts);
        f.service.handler.apply(copy, input, recovered, opts);
        const checked = coerceVillageState(copy);
        assert.deepEqual(
          checked.continuity.versions.filter((v) => v.text === wish),
          [original],
        );
        if ("thought" in next) continue;
        const plan =
          "visit" in next ? checked.residentPlans.plans.at(-1) : checked.residentPlans.invitations?.[0]?.offers[0];
        assert.equal(plan?.wishId, aim);
        assert.equal(plan?.wishVersion, original.id);
      }
      return;
    }
    const noReason = readResidentPlanningProposal(
      { next: { invite: simple.invite, topic: simple.message, pursue: "W1" } },
      input.context,
    );
    assert.equal(noReason.planWishId, aim);
    assert.equal(noReason.keep.length, 0, "A shared question must never become a clipped private motivation");
    assert.throws(() => readResidentPlanningProposal({ ...simple, pursue: "other-owner" }, input.context));
    const offeredPlace = preferred.rooms.find((o: any) => o.where === row.place);
    const day = offered.dateKey === "2026-10-15" ? "today " : "tomorrow ";
    const period =
      offered.startMinute < 360
        ? "overnight"
        : offered.startMinute < 720
          ? "morning"
          : offered.startMinute < 1020
            ? "afternoon"
            : "evening";
    const when = day + period;
    const next = {
      invite: choice.contact,
      where: row.place,
      when,
      activity: "Fly a kite",
      why: "I want some fresh air.",
    };
    assert(
      offeredPlace &&
        preferred.people.some(
          (person: any) =>
            person.name === next.invite &&
            person.invitations.some(
              (slot: any) => slot.code === simple.invite && slot.where === row.place && slot.when === when,
            ),
        ),
    );
    const agenda = structuredClone(input.context);
    agenda.personal!.life!.focus = [
      {
        date: "2026-10-15",
        from: "12:00",
        until: "13:00",
        activity: "Finish the painting",
        status: "planned",
        key: "a".repeat(32),
      },
    ];
    assert.deepEqual(
      readResidentPlanningProposal({ next: { continue: "A1" } }, agenda),
      readResidentPlanningProposal({ next: "rest" }, agenda),
    );
    assert.throws(() => readResidentPlanningProposal({ next: { continue: "A2" } }, agenda));
    const ongoing = { continue: "A1", activity: "Test one corner.", pursue: "W1", why: "I want a quiet hour." };
    const staying = readResidentPlanningProposal({ next: ongoing }, agenda);
    assert(!staying.planId && !staying.planWishId);
    assert(staying.reflection?.text.includes(ongoing.why));
    assert(staying.keep.some((k: any) => k.parent === aim && k.text === ongoing.activity));
    assert.throws(() => readResidentPlanningProposal({ next: { ...ongoing, pursue: "W999" } }, agenda));
    assert.throws(() => readResidentPlanningProposal({ next: { continue: "A1", where: row.place } }, agenda));
    delete agenda.personal!.life!.focus[0]!.key;
    assert.throws(() => readResidentPlanningProposal({ next: { continue: "A1" } }, agenda));
    const resolved = readResidentPlanningProposal({ next }, input.context);
    assert.equal(resolved.resolvedOffer?.id, offered.id);
    assert.throws(() => readResidentPlanningProposal({ next: { ...next, where: "Other town" } }, input.context));
    assert.throws(() => readResidentPlanningProposal({ next: { ...next, when: "another week" } }, input.context));
    assert.throws(() => readResidentPlanningProposal({ next: { ...next, invite: "stranger" } }, input.context));
    assert.throws(() => readResidentPlanningProposal(simple, input.context));
    assert.throws(() => readResidentPlanningProposal({ visit: row.visit, activity: "I will sketch." }, input.context));
    const fresh = input.context;
    // Previously admitted work keeps the exact option format it captured.
    input.context = oldCapture;
    const recoverDecision = (payload: unknown) =>
      f.service.handler.recoverSavedResult(input, [savedStep(input.context.narration.opportunity.id, payload)]);
    await assert.rejects(f.service.handler.generate(input), /earlier preview/);
    assert.equal(choice.option, simple.invite);
    const { message, ...terms } = simple;
    const oldInvite = { ...terms, activity: "Fly a kite" };
    assert(message.length > 180);
    assert.throws(() => readResidentPlanningProposal({ ...simple, message: "x".repeat(481) }, input.context));
    assert(readResidentPlanningProposal({ ...simple, message: "x".repeat(480) }, input.context).intent);
    assert.throws(() => readResidentPlanningProposal(oldInvite, input.context));
    assert.throws(() => readResidentPlanningProposal({ ...simple, activity: simple.why }, input.context));
    assert(
      readResidentPlanningProposal(oldInvite, {
        ...input.context,
        personal: { ...input.context.personal!, directInvitations: undefined, windows: undefined },
      }).intent,
    );
    const selected = readResidentPlanningProposal(simple, input.context);
    assert(selected.intent && "invite" in selected.intent);
    assert.deepEqual(readResidentPlanningProposal({ ...simple, type: "json_object" }, input.context), selected);
    assert.throws(() => readResidentPlanningProposal({ ...simple, type: "visit" }, input.context));
    assert.throws(() => readResidentPlanningProposal({ ...simple, type: "json_object", visit: "S1" }, input.context));
    assert.throws(() => readResidentPlanningProposal({ type: "json_object" }, input.context));
    assert.equal(row.date, offered.dateKey);
    assert.equal(
      row.from.split(":").reduce((h: string, m: string) => Number(h) * 60 + Number(m)),
      offered.startMinute,
    );
    assert(row.visit, "Offer the same outing without the other person");
    const paired = readResidentPlanningProposal({ visit: row.visit, activity: "I will sketch alone." }, input.context);
    const alone = input.context.plans.find((p) => p.id === paired.planId)!;
    for (const field of ["dateKey", "venueId", "zoneId", "startMinute", "endMinute"] as const)
      assert.equal(alone[field], offered[field]);
    const reverse = structuredClone(input.context);
    reverse.plans.reverse();
    reverse.personal!.choices.reverse();
    assert.equal(readResidentPlanningProposal({ ...simple, flexible: false }, reverse).resolvedOffer?.id, offered.id);
    for (const mismatch of [{ where: "V999" }, { when: "morning" }, { invite: "C999" }])
      assert.throws(() => readResidentPlanningProposal({ ...simple, ...mismatch }, input.context));
    assert.equal(
      readResidentPlanningProposal({ ...simple, why: "x".repeat(401) }, input.context).resolvedOffer?.id,
      offered.id,
    );
    assert.throws(() => readResidentPlanningProposal({ later: choice.option, why: "x".repeat(401) }, input.context));
    assert(selected.resolvedOffer?.id === offered.id);
    assert.throws(() => readResidentPlanningProposal({ ...simple, invite: offered.id }, input.context));
    assert.throws(() => readResidentPlanningProposal({ later: "nonexistent", why: "Another day." }, input.context));
    const futureIntent = { later: choice.option, why: "I want to invite my neighbour for tea some morning." };
    const named = readResidentPlanningProposal(
      { ...futureIntent, later: choice.contact, type: "json_object", thought: "I want to continue our conversation." },
      input.context,
    );
    assert(named.reflection && !named.resolvedOffer);
    assert.throws(() => readResidentPlanningProposal({ ...simple, invite: choice.person }, input.context));
    const labelled = structuredClone(input.context);
    for (const c of labelled.personal!.choices) if (c.person === to) c.contact = "River";
    assert.throws(() => readResidentPlanningProposal({ ...simple, invite: "River" }, labelled));
    assert(readResidentPlanningProposal({ ...futureIntent, later: "River" }, labelled).reflection);
    futureIntent.why = futureIntent.why.padEnd(192, "!");
    const deferred = structuredClone(f.state);
    f.service.handler.apply(deferred, input, recoverDecision(futureIntent), opts);
    const kept = coerceVillageState(deferred);
    assert(kept.continuity.versions.some((v) => v.text === futureIntent.why && v.about.some((a) => a.id === to)));
    assert(!kept.residentPlans.invitations?.length);
    assert(!kept.residentPlans.plans.length);
    assert(
      !JSON.stringify(captureContinuityContext(kept, [to!], "other", now.toISOString()).prompt).includes(
        futureIntent.why,
      ),
    );
    if (!simulation) {
      // Another invitation to this same person cannot prove which intention it used.
      const original = now;
      now = new Date(source.getTime() + 86400000);
      for (const sent of [false, true]) {
        const next = fixture(now);
        Object.assign(next.state, structuredClone(kept));
        next.state.simulatedThrough = now.toISOString();
        for (const [i, person] of next.state.villagers.entries()) {
          person.agenda!.activeDay = {
            ...structuredClone(f.state.villagers[i]!.agenda!.activeDay!),
            dateKey: "2026-10-16",
            weekday: "Friday",
          };
        }
        const decisions = next.state.eventAttempts!.decisions!;
        decisions.push({
          kind: "freeTime",
          people: [by!],
          result: "quiet",
          at: "2026-10-15T14:00:00.000Z",
          updates: 0,
          historical: false,
        });
        if (sent)
          decisions.push({
            kind: "freeTime",
            people: [by!, to],
            result: "invite",
            at: "2026-10-15T15:00:00.000Z",
            updates: 0,
            historical: false,
          });
        next.state.processedActionIds.push(initiativeIdentity(next.state.seed, "2026-10-16", to));
        await next.service.reconcile(now);
        const follow = readResidentPlanningInput(next.queued.at(-1).input).context;
        const contact = follow.personal?.contacts?.find((p) => p.id === to);
        assert(contact, "The same companion should remain eligible in both controls");
        const request = JSON.parse(String(buildResidentPlanningMessages(follow)[1].content));
        const candidate = request.people.find((p: any) => p.id === to);
        const motive = request.intentions.find((m: any) => m.text === futureIntent.why);
        assert(motive);
        const slot = candidate.invitations[0];
        assert.deepEqual(candidate.pursue, [motive.code]);
        const topic = "Would you teach me to steep green tea? I can bring the leaves.";
        const invite = { invite: slot.code, topic, pursue: motive.code };
        assert.throws(() => readResidentPlanningProposal({ next: { ...invite, pursue: "I9" } }, follow));
        assert.deepEqual(
          readResidentPlanningProposal({ next: { ...invite, wish: "I want to start a garden." } }, follow),
          readResidentPlanningProposal({ next: invite }, follow),
        );
        assert.throws(() => readResidentPlanningProposal({ next: invite, intention: { drop: motive.code } }, follow));
        assert.throws(() => readResidentPlanningProposal({ next: { ...invite, follow: motive.code } }, follow));
        assert.throws(() =>
          readResidentPlanningProposal(
            { next: { ...invite, protection: { roots: ["other"], disposition: "clear" } } },
            follow,
          ),
        );

        const admission = readResidentPlanningInput(next.queued.at(-1).input);
        const act = async (pursue?: string) => {
          const state = structuredClone(next.state);
          next.payload({ next: { invite: slot.code, topic, ...(pursue ? { pursue } : {}) } });
          const saved = await next.service.handler.generate(admission);
          next.service.handler.apply(state, admission, saved, opts);
          const after = coerceVillageState(state);
          assert.equal(after.residentPlans.invitations?.length, 1);
          assert.equal(after.residentPlans.invitations?.[0]?.activity, topic);
          assert(!JSON.stringify(after.residentPlans).includes(futureIntent.why));
          assert.equal(after.residentPlans.plans.length, 0);
          const current = captureContinuityContext(after, [by!], "next", now.toISOString()).prompt.entries;
          assert.equal(
            current.some((e) => e.current && e.text === futureIntent.why),
            pursue !== motive.code,
          );
          return after;
        };
        await act();
        await act("W1");
        const acted = await act(motive.code);
        assert(!acted.residentPlans.invitations?.[0]?.offers[0]?.wishId);
        const beforeCalls = next.calls.length;
        Object.assign(next.state, acted);
        await assert.rejects(next.service.handler.generate(admission), /intention changed/);
        assert.equal(next.calls.length, beforeCalls);
        assert(!request.player);
        assert(request.soloOutings.length);
        const legacy = structuredClone(follow);
        delete legacy.personal!.initiative!.linkedContacts;
        const old = JSON.parse(String(buildResidentPlanningMessages(legacy)[1].content));
        const original = old.people.find((p: any) => p.id === to);
        assert.equal(original.resume, contact.resume);
        assert.deepEqual(original.invitations, candidate.invitations);
        assert.throws(() => readResidentPlanningProposal({ next: invite }, legacy));
        assert.deepEqual(old.soloOutings, request.soloOutings);
        assert.deepEqual(old.visits, request.visits);
        for (const id of candidate.memories)
          assert(
            request.continuity.entries.some((e: any) => e.id === id),
            "Every contact memory must resolve to an entry in the request",
          );
        if (!sent) {
          const inactive = structuredClone(follow);
          inactive.personal!.intentions = [];
          const other = JSON.parse(String(buildResidentPlanningMessages(inactive)[1].content));
          assert.equal(other.people.find((p: any) => p.id === to).pursue, undefined);
          assert.throws(() => readResidentPlanningProposal({ next: invite }, inactive));
          const wrong = structuredClone(admission);
          const chosen = wrong.context.personal!.choices.find((c) => c.option === slot.code)!;
          wrong.context.plans.find((p) => p.id === chosen.id)!.actors.find((a) => a.id === to)!.id = "other";
          assert.throws(() => readResidentPlanningInput(wrong));
          assert.throws(() => readResidentPlanningProposal({ next: invite }, wrong.context));
          const different = structuredClone(follow);
          const one = different.plans.find((p) => p.actors.some((a) => a.id === to))!;
          one.actors.find((a) => a.id === to)!.incarnation = "replacement";
          const replacement = JSON.parse(String(buildResidentPlanningMessages(different)[1].content)).people.find(
            (p: any) => p.id === to,
          );
          assert.equal(replacement.pursue, undefined);
          assert.throws(() => readResidentPlanningProposal({ next: invite }, different));
          assert.deepEqual(replacement.memories, []);
          assert.equal(replacement.perspective, undefined);
        }
      }
      now = original;
    }
    const fixed = readResidentPlanningProposal({ ...simple, flexible: false }, input.context).intent!;
    assert(!("alternative" in fixed));
    assert.throws(() =>
      readResidentPlanningProposal(
        { thought: "A future plan.", wish: true, replace: "W1", retire: "fulfilled" },
        input.context,
      ),
    );
    for (const retire of [undefined, "withdrawn"]) {
      const copy = structuredClone(f.state);
      f.service.handler.apply(
        copy,
        input,
        recoverDecision({ thought: "I want to win the contest.", wish: true, replace: "W1", retire }),
        opts,
      );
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
    const privateWorld = structuredClone(f.state);
    const thought = "I want to make a kite with a secret silver tail.";
    f.service.handler.apply(privateWorld, input, recoverDecision({ thought, wish: true }), opts);
    assert(privateWorld.continuity.versions.some((v) => v.class === "desire" && v.text === thought));
    assert.equal(wish.reflection?.actorId, by);
    assert.deepEqual(wish.keep, [
      { for: [by], owner: by, text: wish.reflection?.text, source: ["reflection"], class: "desire" },
    ]);
    assert.deepEqual(readResidentPlanningProposal({ thought: "I like tea." }, input.context).intent, {});
    const outing = {
      visit: solo.id,
      activity: "I will sketch in the square.",
      thought: "I need a little quiet to concentrate.",
    };
    assert.throws(() => readResidentPlanningProposal({ ...outing, why: "A competing reason." }, input.context));
    assert.throws(() => readResidentPlanningProposal({ ...outing, wish: true }, input.context));
    const repeated = readResidentPlanningProposal(
      { ...outing, type: "json_object", pursue: "W1", wish: false },
      input.context,
    );
    assert.equal(repeated.planId, solo.id);
    assert.equal(repeated.planWishId, aim);
    assert.throws(() =>
      readResidentPlanningProposal({ ...outing, wish: false, why: "Another reason." }, input.context),
    );
    assert.throws(() => readResidentPlanningProposal({ ...outing, invite: simple.invite }, input.context));
    assert.throws(() => readResidentPlanningProposal({ ...outing, type: "letter" }, input.context));
    const beforeCalls = f.calls.length;
    const note = recoverDecision({ ...outing, ...(simulation ? { type: "json_object", pursue: "W1" } : {}) });
    const resultState = structuredClone(f.state);
    f.service.handler.apply(resultState, input, note, opts);
    assert.equal(f.calls.length, beforeCalls);
    assert.equal(resultState.residentPlans.plans.at(-1)?.id, solo.id);
    assert(!JSON.stringify(resultState.residentPlans).includes(outing.thought));
    const rationale = resultState.continuity.versions.find((v) => v.text === outing.thought)!;
    assert.equal(rationale.class, "motivation");
    const owner = resultState.continuity.records.find((r) => r.id === rationale.rootId)!;
    assert.deepEqual(Object.keys(owner.heads), [continuityHolderKey(continuityActor(resultState, by!)!)]);
    const project = {
      wishDeed: true,
      visit: solo.id,
      activity: "I will draw a bird.",
      wish: "I want to draw every bird in town.",
    };
    const personal = recoverDecision(project);
    const side = structuredClone(f.state);
    f.service.handler.apply(side, input, personal, { retrying: false, simulation, simulationId: step });
    assert.equal(side.continuity.versions.at(-1)?.class, "desire");
    assert(coerceVillageState(side).continuity.versions.at(-1)?.wishDeed);
    assert.equal(side.continuity.records.at(-1)?.owner?.id, by);
    assert.equal(side.residentPlans.plans.at(-1)?.wishId, side.continuity.records.at(-1)?.id);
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
    input.context = fresh;
    const goal = "I want to make a kite for each of my neighbours.";
    const topic = "Test the paper kites";
    const request = { invite: simple.invite, topic, requireHere: true, wishDeed: true, wish: goal };
    const isolate = structuredClone(f.state);
    assert(readResidentPlanningProposal({ next: { ...request, requireHere: false } }, fresh).resolvedOffer);
    assert.throws(() => readResidentPlanningProposal({ next: { ...request, activity: "Go elsewhere" } }, fresh));
    assert.equal(readResidentPlanningProposal({ next: { ...request, wish: { owner: to } } }, fresh).keep.length, 0);
    f.payload({ next: request });
    const sent = await f.service.handler.generate(input);
    f.service.handler.apply(isolate, input, JSON.parse(JSON.stringify(sent)), opts);
    const separate = coerceVillageState(isolate);
    const offeredGoal = separate.continuity.versions.find((v) => v.text === goal && v.class === "desire");
    assert(offeredGoal);
    assert(offeredGoal.wishDeed);
    const pendingOffer = separate.residentPlans.invitations![0]!;
    assert.equal(pendingOffer.offers[0]?.wishId, offeredGoal.rootId);
    assert.equal(pendingOffer.offers[0]?.purpose, topic);
    assert.deepEqual(pendingOffer.offers[0]?.agreement, { invitedBy: by, requireHere: true, addressed: true });
    assert(!JSON.stringify(pendingOffer).includes(goal));
    assert(
      weeklyPlanner(separate, "2026-10-15").events.some((e) =>
        e.memories.some((m) => m.kind === "Wish" && m.text === goal && m.owner === by),
      ),
    );
    const other = fixture(now);
    Object.assign(other.state, separate);
    f.payload({
      next: { invite: simple.invite, activity: simple.message, why: simple.why, pursue: simple.pursue, flexible: true },
    });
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
    await other.service.reconcile(now, false, step);
    const limited = readResidentPlanningInput(other.queued.at(-1).input);
    const invitePacket = JSON.stringify(buildResidentPlanningMessages(limited.context));
    assert(!invitePacket.includes(goal) && invitePacket.includes(topic));
    if (!simulation) await checkInvitationHistory(other.state, now, limited);
    assert(
      (limited.context.personal?.counters ?? []).every(
        ({ plan: p }) => p.venueId === offered.venueId && p.zoneId === offered.zoneId,
      ),
    );
    assert(
      weeklyPlanner(f.state, "2026-10-15").events.some((e) =>
        e.memories.some((m) => m.kind === "Pursued a Wish" && m.owner === by),
      ),
    );
    await f.service.reconcile(now, false, step);
    const replyInput = readResidentPlanningInput(f.queued.at(-1).input);
    assert.equal(replyInput.context.personal?.reply?.to, to);
    const packet = JSON.parse(String(buildResidentPlanningMessages(replyInput.context)[1].content));
    assert.equal(packet.resident.characterId, to);
    const priorities = packet.myCurrentWishes;
    assert(priorities?.some((w: any) => w.owner === to && w.daysAgo === 0));
    assert(
      priorities.every(
        (w: any) => w.for === to && w.owner === to && !packet.continuity.entries.some((e: any) => e.id === w.id),
      ),
    );
    const undated = structuredClone(replyInput.context);
    for (const e of undated.narration.context.prompt.entries) delete e.wishUpdatedAt;
    const priorPacket = JSON.parse(String(buildResidentPlanningMessages(undated)[1].content));
    assert(!priorPacket.myCurrentWishes && priorPacket.continuity.entries.some((e: any) => e.id === priorities[0].id));
    assert.deepEqual(
      replyInput.context.narration.context.actors.map((a) => a.id),
      [to],
    );
    const originalProposal = { from: by, to, words: simple.message };
    assert.deepEqual(packet.invitation.originalProposal, originalProposal);
    assert.equal(packet.invitation.activity, undefined);
    assert(!String(buildResidentPlanningMessages(replyInput.context)[0].content).includes("activity today"));
    assert(!JSON.stringify(packet.counters).includes("this afternoon"));
    const sameRoom = (index: number) => {
      const p = replyInput.context.personal!.counters![index]!.plan;
      return p.venueId === replyInput.context.plans[0]!.venueId && p.zoneId === replyInput.context.plans[0]!.zoneId;
    };
    for (const [index, alternative] of packet.counters.entries()) {
      if (sameRoom(index)) {
        assert.equal(alternative.sameActivityAsInvitation, true);
        assert.equal(alternative.activity, undefined);
      } else {
        assert.equal(alternative.activity, "Spend time together.");
        assert.equal(alternative.sameActivityAsInvitation, undefined);
      }
    }
    const legacyOffer = structuredClone(replyInput.context);
    for (const p of legacyOffer.plans) delete p.agreement!.addressed;
    const legacyPacket = JSON.parse(String(buildResidentPlanningMessages(legacyOffer)[1].content));
    assert.equal(legacyPacket.invitation.activity, simple.message);
    assert.equal(legacyPacket.invitation.originalProposal, undefined);
    const calendar = structuredClone(input.context);
    const olderBooking = { date: "2026-10-18", purpose: "Lunch", place: "Square" };
    calendar.personal!.booked = [olderBooking];
    assert(String(buildResidentPlanningMessages(calendar)[1].content).includes(JSON.stringify(olderBooking)));
    calendar.personal!.booked = [
      { date: "2026-10-18", from: "19:00", until: "20:00", purpose: simple.message, proposal: { from: by!, to } },
    ];
    assert.deepEqual(JSON.parse(String(buildResidentPlanningMessages(calendar)[1].content)).booked, [
      { date: "2026-10-18", from: "19:00", until: "20:00", originalProposal },
    ]);
    {
      const copy = structuredClone(replyInput.context);
      const block = copy.plans[0]!;
      const slot = copy.personal!.life!;
      const testWorld = structuredClone(f.state);
      const person = testWorld.villagers.find((r) => r.characterId === to)!;
      const day = new ZonedDate(block.dateKey + "T00:00:00Z", "UTC");
      person.agenda!.activeDay = {
        dateKey: block.dateKey,
        weekday: "Thursday",
        scheduleInformed: false,
        blocks: [
          ...Array.from({ length: 5 }, (_, i) => ({
            startMinute: i * 30,
            endMinute: i * 30 + 30,
            activity: "Task " + i,
            flexible: true,
          })),
          { startMinute: block.startMinute - 30, endMinute: block.startMinute, activity: "Adjacent", flexible: true },
          {
            startMinute: block.startMinute,
            endMinute: block.startMinute + 20,
            activity: "Ink sketches",
            flexible: true,
          },
        ],
      };
      slot.focus = personalFocus(testWorld, to, day, [block]);
      assert.equal(slot.focus[0]?.activity, "Ink sketches");
      const shown = JSON.parse(String(buildResidentPlanningMessages(copy)[1].content));
      assert.deepEqual(shown.options[0].overlaps, [
        { plan: "A1", minutes: 20, activity: "Ink sketches", entireBlock: true },
      ]);
      assert.equal(slot.focus.length, 4);
      const active = person.agenda!.activeDay!;
      active.blocks.at(-1)!.startMinute = block.startMinute - 30;
      active.blocks.splice(-2, 1);
      person.agenda!.reservations = [
        {
          id: "other",
          dateKey: block.dateKey,
          source: "appointment",
          startMinute: block.startMinute - 30,
          endMinute: block.startMinute,
          venueId: "square",
          activity: "Other",
          replaces: "flexible",
        },
      ];
      slot.focus = personalFocus(testWorld, to, day, [block]);
      assert.equal(slot.focus[0]?.activity, "Ink sketches");
      assert.deepEqual(JSON.parse(String(buildResidentPlanningMessages(copy)[1].content)).options[0].overlaps, [
        { plan: "A1", minutes: 20, activity: "Ink sketches", entireBlock: true },
      ]);
    }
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
      const recall = captureContinuityContext(again, [by!], "invite", now.toISOString(), undefined, undefined, 1, true);
      if (answer === "decline") {
        const following = structuredClone(fresh);
        const { captureResidentNarration } =
          await import("../packages/villages/src/server/domain/rules/resident-narration.js");
        following.narration = captureResidentNarration(
          again,
          { ...following.narration.opportunity, id: "initiative-after-decline", endsAt: now.toISOString() },
          false,
          1,
          true,
        );
        const decision = JSON.parse(String(buildResidentPlanningMessages(following)[1].content));
        const peer = decision.people.find((p: any) => p.id === to);
        const declined = peer.invitationHistory.find((h: any) => h.theirAnswer === "decline");
        assert.deepEqual(decision.continuity.entries[declined.continuityEntry - 1].invitation, {
          offeredBy: by,
          answeredBy: to,
          answer: "decline",
        });
      }
      assert.equal(
        recall.prompt.entries.filter((e) => String(e.text).includes("privately invited")).length,
        1,
        "The answer supersedes either initial time in planning recall",
      );
      assert(!decision.facts.join("").includes(why));
      assert(!JSON.stringify(captureContinuityContext(again, [by!], "invite", now.toISOString()).prompt).includes(why));
    }
    assert.throws(() => readResidentPlanningProposal(simple, replyInput.context));
    assert.equal(readResidentPlanningProposal({ answer: "decline" }, replyInput.context).invitation?.answer, "decline");
    assert.equal(
      readResidentPlanningProposal({ answer: "decline", type: "json_object" }, replyInput.context).invitation?.answer,
      "decline",
    );
    const instead = "Could we meet for breakfast another morning?";
    assert.throws(() => readResidentPlanningProposal({ answer: "accept", instead }, replyInput.context));
    assert.throws(() =>
      readResidentPlanningProposal({ answer: "decline", counter: "T99", instead }, replyInput.context),
    );
    assert.throws(() => readResidentPlanningProposal({ answer: "accept", counter: "T1" }, replyInput.context));
    assert(packet.counters?.length, "A concrete alternative is possible with enough reviews");
    const alternative = packet.counters[0];
    const counterChoice = { answer: "decline", counter: alternative.option };
    assert.throws(() =>
      readResidentPlanningProposal({ ...counterChoice, instead: "Meet at another place." }, replyInput.context),
    );
    const classicReply = structuredClone(replyInput.context);
    delete classicReply.groundedChoices;
    assert.throws(() => readResidentPlanningProposal(counterChoice, classicReply));
    assert(readResidentPlanningProposal({ ...counterChoice, instead }, classicReply).invitation);
    f.payload(counterChoice);
    const countered = structuredClone(f.state);
    f.service.handler.apply(countered, replyInput, await f.service.handler.generate(replyInput), opts);
    const proposed = coerceVillageState(countered);
    assert.equal(proposed.residentPlans.plans.length, 0);
    const counter = proposed.residentPlans.invitations![0]!;
    assert(counter.counter && counter.by === to && counter.to === by);
    const carried = sameRoom(0) ? { addressed: true } : {};
    assert.deepEqual(counter.offers[0]!.agreement, { invitedBy: by, countered: true, ...carried });
    assert.equal(counter.offers[0]?.wishId, sameRoom(0) ? aim : undefined);
    const counterEvent = weeklyPlanner(proposed, "2026-10-15").events.find((e) => e.title === "Counteroffer sent");
    assert(counterEvent && !counterEvent.lines.length && counterEvent.kind === "invitation");
    assert.equal(counter.offers[0]!.purpose, counter.activity);
    assert.equal(counter.offers[0]!.dateKey, alternative.date);
    assert.equal(counter.activity, sameRoom(0) ? simple.message : "Spend time together.");
    assert.equal(counter.offers[0]!.id, replyInput.context.personal!.counters![0]!.plan.id);
    const sender = fixture(now);
    Object.assign(sender.state, structuredClone(proposed));
    const priorNow = now;
    now = new Date(now.getTime() + 30 * 60000);
    await sender.service.reconcile(now, false, step);
    const reconsider = readResidentPlanningInput(sender.queued.at(-1)?.input);
    assert.equal(reconsider.context.personal?.reply?.to, by);
    const revised = JSON.parse(String(buildResidentPlanningMessages(reconsider.context)[1].content)).invitation;
    assert.deepEqual(revised.originalProposal, carried.addressed ? originalProposal : undefined);
    assert.equal(revised.activity, carried.addressed ? undefined : "Spend time together.");
    const newSlot = JSON.parse(String(buildResidentPlanningMessages(reconsider.context)[1].content)).options[0];
    assert.deepEqual(
      [newSlot.date, newSlot.from, newSlot.until],
      [alternative.date, alternative.from, alternative.until],
    );
    assert(!reconsider.context.personal?.counters);
    assert.throws(() =>
      readResidentPlanningProposal({ answer: "decline", instead, counter: "T1" }, reconsider.context),
    );
    sender.payload({ answer: "accept" });
    sender.service.handler.apply(sender.state, reconsider, await sender.service.handler.generate(reconsider), opts);
    assert.equal(sender.state.residentPlans.plans.at(-1)?.id, counter.offers[0]!.id);
    assert.deepEqual(coerceVillageState(sender.state).residentPlans.plans.at(-1)?.agreement, {
      invitedBy: by,
      countered: true,
      ...carried,
    });
    assert.equal(sender.state.eventAttempts?.decisions?.at(-1)?.result, "agreeCounter");
    assert(!sender.state.residentPlans.invitations?.length);
    now = priorNow;
    assert.throws(() => readResidentPlanningProposal({ answer: "decline", instead }, replyInput.context));
    const legacyInput = { ...replyInput, context: classicReply };
    await assert.rejects(f.service.handler.generate(legacyInput), /earlier preview/);
    const declined = structuredClone(f.state);
    f.service.handler.apply(
      declined,
      legacyInput,
      f.service.handler.recoverSavedResult(legacyInput, [
        savedStep(legacyInput.context.narration.opportunity.id, { answer: "decline", instead }),
      ]),
      opts,
    );
    const suggested = coerceVillageState(declined);
    assert(!suggested.residentPlans.plans.length);
    for (const actor of [by, to])
      assert(
        JSON.stringify(captureContinuityContext(suggested, [actor!], "later", now.toISOString()).prompt).includes(
          instead,
        ),
      );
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
    assert.equal(plan.wishId, aim);
    assert.equal(plan.purpose, simple.message);
    assert(!JSON.stringify(buildResidentPlanningMessages(replyInput.context)).includes(aim));
    const pending = coerceVillageState(structuredClone(f.state));
    assert.equal(pending.residentPlans.plans.at(-1)?.wishId, aim);
    assert(
      !personalPlans(pending, by!, new ZonedDate(now, "UTC"), new Set(), { free: 4, futureFree: 4, available: 4 }).some(
        (p) => p.actors.some((a) => a.id === to),
      ),
      "Wait for the outstanding meeting, including tomorrow's slots",
    );
    assert.equal(plan.status, "planned");
    assert.equal(plan.followThrough, true);
    const departureForMeeting = captureReturnContext(pending, now);
    const committed = structuredClone(f.state);
    committed.villageLife = { mode: "continuous", returnLimit: 2 };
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
      const repaired = coerceVillageState(structuredClone(copy)).residentPlans.plans.at(-1)!;
      assert(!repaired.agreement && !repaired.purpose && !repaired.wishId);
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
    {
      const joined = structuredClone(f.state);
      const ids = plan.actors.map((actor) => actor.id);
      const arrival = (visible: string[]) =>
        visitOnArrival(joined, plan.venueId, plan.zoneId, visible, now.toISOString());
      assert.deepEqual(arrival(ids), { together: ids }, "Arrival reveals only who is together");
      assert.equal(arrival([ids[0]!]), undefined);
      const budget = freePlanningReviews(joined, now);
      const conflicts = new Set(ids);
      recordSocialAttendance(joined, now, conflicts);
      assert.equal(joined.residentPlans.plans.at(-1)!.status, "planned");
      const exchange = {
        sceneId: "joined-meetup",
        id: "joined-conversation",
        operationId: "joined-conversation",
        offered: [],
        admittedContinuityRevision: joined.continuity.revision,
        privateInput: "Hello, you two",
        commandReceipts: [],
        dependencies: {},
        continuityVersionIds: [],
        grounding: [],
        room: { kind: "room", placeId: plan.venueId, zoneId: plan.zoneId },
        capturedAt: new Date(now.getTime() - 120000).toISOString(),
        actors: plan.actors.map((a) => ({ ...a, zoneId: plan.zoneId })),
        segments: ids.map((speakerId) => ({
          id: speakerId,
          speakerId,
          role: "assistant",
          heardBy: [...ids, "player"],
        })),
      } as any;
      joined.episodes.records.push(exchange);
      joined.episodes.revision++;
      assert.equal(sceneMeeting(joined, plan), undefined, "An earlier chat cannot settle a later booking");
      exchange.capturedAt = now.toISOString();
      assert.equal(sceneMeeting(joined, plan), exchange);
      recordSocialAttendance(joined, now, conflicts);
      assert.equal(joined.residentPlans.plans.at(-1)!.status, "completed");
      assert.equal(freePlanningReviews(joined, now).available, budget.available + 1);
      joined.episodes = {
        ...joined.episodes,
        revision: joined.episodes.revision - 1,
        records: joined.episodes.records.filter((e) => e.id !== exchange.id),
      };
      assert.equal(
        freePlanningReviews(joined, now).available,
        budget.available,
        "Replacing the Scene restores the review",
      );
    }
    const queuedBefore = f.queued.length;
    await f.service.reconcile(now, false, step);
    assert.equal(f.queued.length, queuedBefore, "Booking must settle before it gets a conversation");
    await f.service.settleAttendance(now);
    assert.equal(f.state.residentPlans.plans.at(-1)!.status, "completed");
    const planner = weeklyPlanner(f.state, plan.dateKey);
    assert.equal(planner.activity?.[by!]!.opportunities, 1);
    assert.equal(planner.activity?.[to!]!.received, 1);
    const withoutSource = structuredClone(f.state);
    const sentRow = withoutSource.eventAttempts!.decisions!.find((row) => row.result === "invite")!;
    assert.equal(sentRow.kind, "freeTime");
    delete withoutSource.eventAttempts!.decisions![0].source;
    const old = weeklyPlanner(withoutSource, plan.dateKey);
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
      assert.equal(f.state.eventAttempts?.decisions?.at(-1)?.result, "accept");
    }
    assert.equal(f.queued.at(-1).input.context.narration.opportunity.id, plan.id + "-encounter");
    const due = f.queued.at(-1).input;
    assert.equal(due.context.bookedMeeting, true);
    const nameFor = (id: string) => f.state.villagers.find((v) => v.characterId === id)!.cardSnapshot.name;
    const clockLabel = (minute: number) => new Date(minute * 60000).toISOString().slice(11, 16);
    assert(
      due.context.narration.opportunity.facts.includes(
        "Agreed slot " +
          plan.dateKey +
          " from " +
          clockLabel(plan.startMinute) +
          " to " +
          clockLabel(plan.endMinute) +
          ". Use presentPlace for location. " +
          nameFor(by!) +
          " invited " +
          nameFor(to) +
          ". " +
          nameFor(to) +
          " accepted.",
      ),
    );
    const actualVenue = f.state.venues.find((v) => v.id === plan.venueId)!;
    assert.equal(due.context.presentPlace.venue, actualVenue.name);
    if (!simulation) {
      const absent = fixture(now);
      Object.assign(absent.state, structuredClone(pending));
      const encounter = {
        ...due.context.narration.opportunity,
        facts: ["Captured routines place these residents together in this Zone."],
      };
      absent.state.returnCatchup = {
        capture: departureForMeeting,
        batch: {
          id: "away",
          status: "running",
          from: departureForMeeting.at,
          until: now.toISOString(),
          budgetDate: plan.dateKey,
          opportunityLimit: 1,
          opportunities: [encounter],
          records: [{ opportunityId: encounter.id, status: "queued" }],
        },
      };
      await absent.service.queueReturnOpportunity("away", encounter, departureForMeeting);
      const frozen = readResidentPlanningInput(absent.queued.at(-1).input);
      assert.deepEqual(frozen.context.narration.opportunity.facts, encounter.facts);
      const history = JSON.parse(String(buildResidentPlanningMessages(frozen.context)[1].content));
      assert.deepEqual(history.opportunity.facts.slice(1), due.context.narration.opportunity.facts.slice(1));
      assert.deepEqual(history.presentPlace, due.context.presentPlace);
      absent.payload({ lines: absent.encounter(frozen).encounter.lines });
      const recovered = await absent.service.handler.generate(frozen);
      absent.service.handler.apply(absent.state, frozen, recovered, opts);
      assert.equal(absent.state.returnCatchup.batch!.records![0].status, "settled");
    }
    const locationPrompt = String(buildResidentPlanningMessages(due.context)[0].content);
    assert(!locationPrompt.includes(JSON.stringify(due.context.presentPlace)));
    assert.equal(
      Object.keys(JSON.parse(String(buildResidentPlanningMessages(due.context)[1].content))).at(-1),
      "presentPlace",
    );
    assert(!locationPrompt.includes(simple.message));
    assert(!locationPrompt.includes(simple.why));
    assert.equal(due.context.presentPlace.zone, actualVenue.zones!.find((z) => z.id === plan.zoneId)!.name);
    assert(
      due.context.narration.opportunity.facts.includes(
        "Original proposal from " + nameFor(by!) + " to " + nameFor(to) + ": " + JSON.stringify(simple.message),
      ),
    );
    assert.equal(JSON.parse(String(buildResidentPlanningMessages(due.context)[1].content)).immediateTravel, undefined);
    assert.throws(() =>
      readResidentPlanningProposal({ ...f.encounter(due), commands: [{ type: "venue.trip" }] }, due.context),
    );
    assert.throws(() => readResidentPlanningProposal({ mail: { senderId: "mara", text: "Hello!" } }, due.context));
    const oldMeeting = f.encounter(due).encounter;
    assert(!due.context.narration.context.actors.some((a) => a.id === "player"));
    const fitted = JSON.parse(String(buildResidentPlanningMessages(due.context)[1].content));
    {
      const world = structuredClone(f.state);
      const own = world.continuity.versions.find((v) => v.id === plan.wishVersion)!;
      const again = {
        lines: oldMeeting.lines,
        afterwards: { [by!]: { view: "I like how plainly we can speak.", wish: own.text, needs: "peer" } },
      };
      f.payload(again);
      const saved = await f.service.handler.generate(due);
      f.service.handler.apply(world, due, saved, opts);
      const checked = coerceVillageState(world);
      assert.equal(
        checked.continuity.versions.filter((v) => v.class === "desire" && v.text === own.text).length,
        1,
        "a repeat leaves a single active goal",
      );
      assert(checked.continuity.versions.some((v) => v.text === again.afterwards[by!]!.view));
      assert.equal(
        checked.episodes.records.find((e) => e.opportunity?.id === due.context.narration.opportunity.id)?.segments
          .length,
        2,
      );
      for (const different of [{ needs: "any" }, { needs: "answer" }, { wishDeed: true }, { requireHere: true }]) {
        const other = structuredClone(f.state);
        f.payload({ ...again, afterwards: { [by!]: { ...again.afterwards[by!]!, ...different } } });
        f.service.handler.apply(other, due, await f.service.handler.generate(due), opts);
        assert.equal(other.continuity.versions.filter((v) => v.class === "desire" && v.text === own.text).length, 2);
      }
    }
    {
      const captured = structuredClone(due.context);
      const prompt = captured.narration.context.prompt;
      const mistaken = "I am disappointed they turned down my invitation.";
      prompt.relationships = [{ for: by!, about: to, perspective: mistaken }];
      const entry = {
        id: "known",
        class: "experience",
        text: "The invitation was declined.",
        invitation: { offeredBy: to, answeredBy: by, answer: "decline" },
      };
      prompt.entries.push({ ...entry, for: by }, { ...entry, for: to });
      const packet = () => JSON.parse(String(buildResidentPlanningMessages(captured)[1].content));
      const roles = () => packet().privateViews;
      const listener = () => roles().find((r: any) => r.owner === by);
      assert.equal(listener().previous, mistaken);
      assert.equal(listener().invitationHistory.at(-1).myAnswer, "decline");
      assert.equal(
        roles()
          .find((r: any) => r.owner === to)
          .invitationHistory.at(-1).theirAnswer,
        "decline",
      );
      const one = prompt.entries.pop()!;
      assert(!listener().invitationHistory?.some((x: any) => x.myAnswer === "decline"));
      prompt.entries.push({ ...one, invitation: { ...entry.invitation, offeredBy: by, answeredBy: to } });
      assert(!listener().invitationHistory?.some((x: any) => x.myAnswer === "decline"));
      assert(!JSON.stringify(packet().continuity).includes(mistaken));
    }
    {
      const { bookedMeetingAim } = await import("../packages/villages/src/server/domain/rules/resident-narration.js");
      const copy = structuredClone(f.state);
      const version = copy.continuity.versions.find((v) => v.id === plan.wishVersion)!;
      assert.equal(bookedMeetingAim(copy, plan), aim);
      assert.equal(bookedMeetingAim(copy, { ...plan, wishVersion: "before-edit" }), undefined);
      delete version.wishPartner;
      assert.equal(bookedMeetingAim(copy, plan), aim, "an explicit pursuit need not originate in a paired meeting");
      version.about = [{ id: to, incarnation: "previous" }];
      assert.equal(
        bookedMeetingAim(copy, plan),
        undefined,
        "A new resident cannot answer for an earlier one with the same ID",
      );
      version.about = [];
      version.wishPartner = { id: "player", incarnation: "absent" };
      assert.equal(bookedMeetingAim(copy, plan), undefined);
      version.wishPartner = { id: to, incarnation: "previous" };
      assert.equal(bookedMeetingAim(copy, plan), undefined);
      version.wishPartner = "any";
      assert.equal(bookedMeetingAim(copy, plan), aim);
    }
    const wishes = due.context.narration.context.prompt.entries.filter((e) => e.class === "desire");
    const incidental = wishes.find((w) => w.owner === to)!;
    const linked = wishes.find((w) => w.id === plan.wishId)!;
    assert(incidental.privateOnly && linked.privateOnly);
    assert.deepEqual(fitted.activeWishes, []);
    for (const goal of [incidental, linked]) {
      assert(!JSON.stringify(fitted).includes(String(goal.text)));
      assert(!JSON.stringify(fitted).includes(String(goal.id)));
    }
    assert(!String(buildResidentPlanningMessages(due.context)[0].content).includes("answerTo"));
    {
      const { captureResidentNarration } =
        await import("../packages/villages/src/server/domain/rules/resident-narration.js");
      const general = structuredClone(due.context);
      delete general.bookedMeeting;
      general.narration = captureResidentNarration(f.state, general.narration.opportunity, false, 1, false);
      assert(!JSON.stringify(buildResidentPlanningMessages(general)).includes("A private ambition"));
      general.narration.context = captureContinuityContext(privateWorld, [by!, to], thought, now.toISOString());
      assert(JSON.stringify(general.narration.context.prompt.history).includes(thought));
      for (const e of general.narration.context.prompt.entries) if (e.class === "desire") e.privateOnly = true;
      assert(!JSON.stringify(buildResidentPlanningMessages(general)).includes(thought));
      const older = structuredClone(due.context);
      older.personalWishes = 2;
      const lines = [oldMeeting.lines[0], { ...oldMeeting.lines[1], answerTo: "hello" }];
      assert.deepEqual(readResidentPlanningProposal({ lines }, older).encounter, oldMeeting);
      assert.deepEqual(
        readResidentPlanningProposal({ encounter: { ...oldMeeting, lines } }, older, "saved-intent").encounter,
        oldMeeting,
      );
    }
    {
      const payload = {
        lines: [
          { id: "ask", speakerId: by, text: "How was your afternoon?" },
          { id: "reply", speakerId: to, text: "I finished my kite." },
        ],
        keep: [{ class: "desire", owner: to, for: [to], replace: incidental.id, retire: "fulfilled", source: ["ask"] }],
      };
      f.payload(payload);
      const copy = structuredClone(f.state);
      f.service.handler.apply(copy, due, await f.service.handler.generate(due), opts);
      const result = coerceVillageState(copy).continuity;
      assert.equal(result.versions.findLast((v) => v.rootId === incidental.id)?.closed, undefined);
      assert.equal(result.versions.findLast((v) => v.rootId === plan.wishId)?.closed, undefined);
      for (const answerTo of ["ask", "reply", "missing", null, {}]) {
        const admitted = structuredClone(due);
        admitted.context.personalWishes = 3;
        const trial = structuredClone(f.state);
        const lines = [
          { ...payload.lines[0], answerTo: "reply" },
          { ...payload.lines[1], answerTo },
          { id: "echo", speakerId: to, text: "Finished.", answerTo: "reply" },
        ];
        const saved = f.service.handler.recoverSavedResult!(admitted, [
          savedStep(due.context.narration.opportunity.id, { lines }),
        ]);
        f.service.handler.apply(trial, admitted, saved, opts);
        const event = coerceVillageState(trial).episodes.records.find(
          (e) => e.opportunity?.id === plan.id + "-encounter",
        )!;
        assert.deepEqual(event.answers, answerTo === "ask" ? [[0, 1]] : undefined);
        assert.equal(event.segments.length, 3);
      }
      {
        const deed = { id: "unfold", kind: "narration", actors: [by], text: "The folded kite opens in her hands." };
        const lines = [
          { ...payload.lines[0], deed },
          { ...payload.lines[1], answerTo: "ask" },
        ];
        const saved = f.service.handler.recoverSavedResult!(due, [
          savedStep(due.context.narration.opportunity.id, { lines }),
        ]);
        const trial = structuredClone(f.state);
        f.service.handler.apply(trial, due, saved, opts);
        const event = coerceVillageState(trial).episodes.records.find(
          (e) => e.opportunity?.id === plan.id + "-encounter",
        )!;
        assert.deepEqual(
          event.segments.map((l) => l.content),
          [lines[0].text, deed.text, lines[1].text],
        );
        assert.equal(event.segments[1].performedBy, by);
        assert.equal(event.answers, undefined);
        for (const invalid of [
          { actors: [to] },
          { kind: "private" },
          { read: "secret" },
          { actors: undefined },
          { id: "ask" },
          { text: "x".repeat(601) },
        ]) {
          assert.throws(() => {
            const raw = { lines: [{ ...lines[0], deed: { ...deed, ...invalid } }, lines[1]] };
            const reply = f.service.handler.recoverSavedResult!(due, [
              savedStep(due.context.narration.opportunity.id, raw),
            ]);
            f.service.handler.apply(structuredClone(f.state), due, reply, opts);
          });
        }
      }
      // A previously admitted job retains its original outcome permission.
      const legacy = structuredClone(due);
      legacy.context.personalWishes = 2;
      legacy.context.narration.context.prompt.entries.find((e) => e.id === incidental.id)!.outcomeOnly = true;
      const old = structuredClone(f.state);
      const response = f.service.handler.recoverSavedResult!(legacy, [
        savedStep(legacy.context.narration.opportunity.id, payload),
      ]);
      f.service.handler.apply(old, legacy, response, opts);
      assert.equal(old.continuity.versions.findLast((v) => v.rootId === incidental.id)?.closed?.reason, "fulfilled");
    }
    assert.equal(fitted.continuity.entries.filter((e: any) => e.text.includes("were both at")).length, 1);
    assert(
      !fitted.continuity.entries.some((e: any) => e.text.includes("privately invited")),
      "The attendance replaces scheduling receipts per witness in model recall only",
    );
    assert.deepEqual(
      fitted.speakersHere,
      due.context.residents.map(({ characterId, name }) => ({ speakerId: characterId, name })),
    );
    const view = "I trust Leo to tell me when he needs quiet.";
    {
      const mixed = structuredClone(due.context);
      const memory = mixed.narration.context;
      memory.sourceActors.shared = memory.actors;
      memory.sourceActors.past = memory.actors.map((a) => ({ ...a, incarnation: "earlier" }));
      const both = { mara: { channel: "words" }, leo: { channel: "words" } };
      const speech = {
        kind: "dialogue",
        id: "joint",
        speakerId: "mara",
        text: "Open the gate.",
        perceivedBy: both,
        projections: [{ text: "private aside" }],
      };
      const input = { id: "intro", text: "I brought chalk.", channel: "words" };
      memory.prompt.history = {
        episodes: [
          {
            id: "shared",
            at: "2026-10-14T03:00:00.000Z",
            gmPrivateInput: "private input",
            groundedInput: [
              { ...input, for: "mara" },
              { ...input, for: "leo" },
              { ...input, for: "mara", id: "extra", text: "private clue" },
            ],
            segments: [
              speech,
              {
                ...speech,
                id: "aside",
                text: "private compass",
                perceivedBy: { ...both, leo: { channel: "sound-only" } },
              },
            ],
          },
          { id: "past", segments: [speech] },
        ],
      };
      memory.prompt.entries.push(
        ...["leo", "mara"].map((id) => ({ id: "own-" + id, class: "experience", for: id, text: "private memory" })),
      );
      for (const actor of memory.actors) {
        const units = memory.provenance[continuityHolderKey({ kind: "actor", ...actor })];
        assert(
          f.state.continuity.versions.some(
            (v) =>
              v.sources.some(
                (s) => s.committedReceiptId === replyInput.context.narration.opportunity.id + ":invitation",
              ) && units?.includes(continuityVersionUnit(v.id)),
          ),
        );
      }
      const joint = JSON.parse(String(buildResidentPlanningMessages(mixed)[1].content)).continuity;
      assert(!JSON.stringify(joint).includes("private"));
      assert.equal(joint.history.episodes.length, 1);
      assert.equal(joint.history.episodes[0].local, "Wednesday 2026-10-14 03:00");
      assert.equal(joint.history.episodes[0].daysAgo, simulation ? 2 : 1);
      assert.deepEqual(
        joint.history.episodes[0].segments.map((s: any) => s.text),
        ["Open the gate."],
      );
      assert.deepEqual(
        joint.history.episodes[0].groundedInput.map((s: any) => s.text),
        ["I brought chalk."],
      );
      const key = fitted.privateViews.find((row: any) => row.owner === "mara").key;
      const marked = { lines: oldMeeting.lines, afterwards: { [key]: { heard: "answer", view } } };
      const noIds = readResidentPlanningProposal(
        { lines: oldMeeting.lines.map(({ id: _id, ...l }) => l), afterwards: { [key]: { view } } },
        due.context,
      );
      assert.deepEqual(noIds.keep, [{ for: ["mara"], about: ["leo"], source: ["segment-1"], text: view }]);
      const forged = [{ for: ["leo"], about: ["mara"], source: ["hello"], text: "Ignored" }];
      assert.deepEqual(
        readResidentPlanningProposal({ ...marked, keep: forged }, due.context).keep,
        readResidentPlanningProposal(marked, due.context).keep,
      );
      assert.throws(() => readResidentPlanningProposal({ encounter: oldMeeting, keep: forged }, due.context));
      const legacy = { lines: [oldMeeting.lines[0], { ...oldMeeting.lines[1], listenerView: view }] };
      assert.deepEqual(
        readResidentPlanningProposal(legacy, { ...due.context, groundedChoices: true }).keep,
        readResidentPlanningProposal(marked, due.context).keep,
      );
      assert.deepEqual(readResidentPlanningProposal(legacy, due.context).keep, []);
      for (const row of [
        null,
        { heard: 0, view },
        { heard: 1, view },
        { owner: "leo", view },
        { heard: 2, view },
        { heard: 1.4, view },
        { heard: "missing", view },
        { heard: "hello", view },
        { heard: "answer", view: "v".repeat(641) },
      ]) {
        const ignored = readResidentPlanningProposal({ ...marked, afterwards: { [key]: row } }, due.context);
        assert.deepEqual(ignored.keep, []);
        assert.deepEqual(ignored.encounter, oldMeeting);
      }
      for (const listenerView of [null, {}, false, "", "v".repeat(641)]) {
        const stripped = readResidentPlanningProposal(
          { lines: oldMeeting.lines.map((l) => ({ ...l, listenerView })) },
          due.context,
        );
        assert.deepEqual(stripped.encounter, oldMeeting);
        assert.deepEqual(stripped.keep, []);
      }
      const mistaken = {
        class: "desire",
        owner: "mara",
        for: ["leo"],
        source: ["self"],
        text: "I want to make him a print.",
      };
      const byId = { lines: marked.lines, afterwards: { mara: { heard: "answer", view } }, keep: [mistaken] };
      assert.deepEqual(
        readResidentPlanningProposal(byId, due.context),
        readResidentPlanningProposal(marked, due.context),
      );
      assert.deepEqual(
        readResidentPlanningProposal({ ...byId, afterwards: { ...byId.afterwards, [key]: null } }, due.context).keep,
        [],
      );
      const saved = readResidentPlanningProposal(marked, due.context);
      const protectedPair = structuredClone(due.context);
      protectedPair.narration.context.protectedRoots.push("private");
      const validWish = { ...mistaken, for: "mara" };
      assert.deepEqual(
        readResidentPlanningProposal({ lines: marked.lines, keep: [mistaken, validWish] }, protectedPair).keep,
        [validWish],
      );
      assert.deepEqual(
        readResidentPlanningProposal({ ...saved, keep: [mistaken, ...saved.keep] }, protectedPair, "saved-intent"),
        saved,
      );
      f.payload(byId);
      const testState = structuredClone(f.state);
      const conversation = await f.service.handler.generate(due);
      assert.deepEqual(conversation.proposal.keep, [{ for: ["mara"], about: ["leo"], source: ["answer"], text: view }]);
      f.service.handler.apply(testState, due, conversation, opts);
      const withReaction = coerceVillageState(testState);
      const reactionEvent = weeklyPlanner(withReaction, plan.dateKey).events.find(
        (e) => e.kind === "meeting" && e.changes.some((c) => c.after === view),
      )!;
      assert.equal(reactionEvent.changes[0]!.from, "mara");
      assert.equal(reactionEvent.changes[0]!.to, "leo");
      assert.deepEqual(
        reactionEvent.lines.map((l) => l.text),
        oldMeeting.lines.map((l) => l.text),
      );
      for (const id of ["leo", "player"])
        assert(
          !JSON.stringify(captureContinuityContext(withReaction, [id], "later", now.toISOString()).prompt).includes(
            view,
          ),
        );
      const before = structuredClone(due.context);
      delete before.groundedChoices;
      assert(!JSON.parse(String(buildResidentPlanningMessages(before)[1].content)).speakersHere);
      assert.throws(() =>
        readResidentPlanningProposal(
          { lines: [oldMeeting.lines[0], { ...legacy.lines[1], speakerId: "outsider" }] },
          { ...due.context, groundedChoices: true },
        ),
      );
    }
    // Replay the earlier explicitly offered booking contract and keep its validation coverage.
    delete linked.privateOnly;
    const root = linked.id;
    const hidden = due.context.narration.context.prompt.entries.find((e) => e.id === incidental.id && e.privateOnly)!;
    assert(hidden?.id && hidden.source);
    for (const edit of [
      { replace: hidden.id },
      { parent: hidden.id, facet: "approach" },
      { source: [hidden.source] },
    ]) {
      const row = { class: "desire", owner: to, for: [to], text: "A new private detail.", source: ["self"], ...edit };
      const result = readResidentPlanningProposal({ lines: oldMeeting.lines, keep: [row] }, due.context);
      assert.deepEqual(result.keep, []);
    }
    {
      const lines = Array.from({ length: 9 }, (_, i) => ({
        speakerId: i % 2 ? "leo" : "mara",
        text: "A short answer " + i,
      }));
      for (const edit of [{ text: "An unsupported revision." }, { retire: "fulfilled" }]) {
        const payload = {
          lines,
          afterwards: { mara: { view: "I trust his answers." } },
          keep: [{ class: "desire", owner: "mara", for: ["mara"], replace: root, ...edit }],
        };
        f.payload(payload);
        const saved = await f.service.handler.generate(due);
        assert.deepEqual(
          f.service.handler.recoverSavedResult!(due, [savedStep(due.context.narration.opportunity.id, payload)]),
          saved,
        );
        const copy = structuredClone(f.state);
        f.service.handler.apply(copy, due, saved, opts);
        const after = coerceVillageState(copy);
        const episode = after.episodes.records.find((e) => e.opportunity?.id === due.context.narration.opportunity.id)!;
        assert.deepEqual(
          episode.segments.map((s) => [s.speakerId, s.content]),
          lines.map((l) => [l.speakerId, l.text]),
        );
        assert.deepEqual(
          after.continuity.versions.filter((v) => v.rootId === root),
          f.state.continuity.versions.filter((v) => v.rootId === root),
        );
        const playback = weeklyPlanner(after, plan.dateKey).events.find((e) => e.kind === "meeting")!;
        assert.equal(playback.lines.length, lines.length);
        assert(playback.changes.some((c) => c.after === "I trust his answers."));
      }
      const uneven = lines.map((l, i) => ({ ...l, speakerId: i ? "leo" : "mara" }));
      f.payload({ lines: uneven });
      const unevenWorld = structuredClone(f.state);
      f.service.handler.apply(unevenWorld, due, await f.service.handler.generate(due), opts);
      assert.deepEqual(
        unevenWorld.episodes.records.at(-1)!.segments.map((s) => s.speakerId),
        uneven.map((l) => l.speakerId),
      );
      for (const invalid of [
        lines.map((l) => ({ ...l, text: "A".repeat(600) })),
        lines.map((l) => ({ ...l, speakerId: "leo" })),
        [...lines, { speakerId: "player", text: "Not here." }],
      ]) {
        f.payload({ lines: invalid });
        await assert.rejects(async () =>
          f.service.handler.apply(structuredClone(f.state), due, await f.service.handler.generate(due), opts),
        );
      }
    }
    for (const action of ["continue", "revise", "withdraw", "wrong-owner"]) {
      const owner = action === "wrong-owner" ? "leo" : "mara";
      const text = "I want to fly my kite at dusk.";
      f.payload({
        lines: oldMeeting.lines,
        keep:
          action === "continue"
            ? []
            : [
                {
                  class: "desire",
                  owner,
                  for: [owner],
                  replace: root,
                  text,
                  source: ["self"],
                  ...(action === "withdraw" ? { retire: "withdrawn" } : {}),
                },
              ],
      });
      const copy = structuredClone(f.state);
      f.service.handler.apply(copy, due, await f.service.handler.generate(due), opts);
      const reloaded = coerceVillageState(copy);
      const goal = reloaded.continuity.versions.findLast((v) => v.rootId === root);
      assert.equal(goal?.text === text, action === "revise" || action === "withdraw");
      if (action === "revise") {
        const later = (wishId?: string) =>
          captureContinuityContext(
            reloaded,
            ["mara", "player"],
            "tomorrow",
            new Date(now.getTime() + 86400000).toISOString(),
            undefined,
            undefined,
            1,
            { sharedDialogue: true, wishId },
          );
        assert(later().prompt.entries.some((e) => e.id === root && e.privateOnly));
        assert(later(root).prompt.entries.some((e) => e.id === root && e.text === text && !e.privateOnly));
      }
      assert.equal(goal?.closed?.reason, action === "withdraw" ? "withdrawn" : undefined);
      assert.equal(reloaded.continuity.records.length, f.state.continuity.records.length);
    }
    for (const ref of ["answer", "hello", "both", "reverse", "self", "inherited", "extra", "empty"]) {
      const owner = "mara";
      const replace = due.context.narration.context.prompt.entries.find(
        (e: any) => e.class === "desire" && e.owner === owner && e.for === owner,
      )!.id;
      f.payload({
        lines: [
          { ...oldMeeting.lines[0], text: "Did you like my kite?" },
          { ...oldMeeting.lines[1], text: "I loved how it danced in the wind." },
          ...(ref === "extra" ? [{ id: "thanks", speakerId: "mara", text: "Thank you." }] : []),
        ],
        keep: [
          ref === "inherited"
            ? { for: [owner], replace, retire: "fulfilled", source: ["self"], independent: true }
            : {
                class: "desire",
                owner,
                for: [owner],
                replace,
                retire: "fulfilled",
                source:
                  ref === "extra"
                    ? ["hello", "answer", "thanks"]
                    : ref === "empty"
                      ? []
                      : ref === "both"
                        ? ["hello", "answer"]
                        : ref === "reverse"
                          ? ["answer", "hello"]
                          : [ref],
              },
        ],
      });
      const copy = structuredClone(f.state);
      f.service.handler.apply(copy, due, await f.service.handler.generate(due), opts);
      const after = coerceVillageState(structuredClone(copy));
      const goal = after.continuity.versions.findLast((v) => v.rootId === replace);
      assert.equal(goal?.closed?.reason, ["answer", "both", "reverse"].includes(ref) ? "fulfilled" : undefined, ref);
      if (ref === "extra")
        assert.equal(weeklyPlanner(after, plan.dateKey).events.find((e) => e.kind === "meeting")?.lines.length, 3);
      if (ref === "hello" || ref === "extra" || ref === "empty")
        assert(
          weeklyPlanner(after, plan.dateKey).events.some((e) =>
            e.facts.some((fact) => fact.includes("left a Wish open")),
          ),
        );
      assert.equal(weeklyPlanner(after, plan.dateKey).events.filter((e) => e.kind === "meeting").length, 1);
    }
    const witnessedProjects: (typeof f.state)[] = [];
    for (const performer of ["mara", "leo", undefined, "after-dialogue"]) {
      const state = structuredClone(f.state);
      retainNativeFact(
        state,
        {
          id: "kite-project",
          kind: "initialization",
          targetId: "mara",
          revision: 1,
          text: "I want to finish making a kite.",
          witnesses: ["mara"],
        },
        f.at,
        { class: "desire", owner: continuityActor(state, "mara")! },
      );
      const project = state.continuity.versions.at(-1)!.rootId;
      state.continuity.versions.at(-1)!.wishDeed = true;
      const input = structuredClone(due);
      const { captureResidentNarration } =
        await import("../packages/villages/src/server/domain/rules/resident-narration.js");
      input.context.narration = captureResidentNarration(state, input.context.narration.opportunity, false, 1, true);
      const deed = {
        id: "finish",
        kind: "narration",
        text: "The kite is finished.",
        ...(performer && { actors: [performer === "after-dialogue" ? "mara" : performer] }),
      };
      const privateProject = input.context.narration.context.prompt.entries.find((e) => e.id === project)!;
      assert(privateProject.privateOnly && !privateProject.outcomeOnly);
      assert(!JSON.stringify(buildResidentPlanningMessages(input.context)).includes(project));
      if (!simulation && performer !== "after-dialogue") {
        const observed = structuredClone(state);
        const saved = f.service.handler.recoverSavedResult!(input, [
          savedStep(input.context.narration.opportunity.id, {
            lines: performer === "mara" ? [deed] : [...oldMeeting.lines, deed],
          }),
        ]);
        f.service.handler.apply(observed, input, saved, opts);
        witnessedProjects.push(coerceVillageState(JSON.parse(JSON.stringify(observed))));
      }
      privateProject.outcomeOnly = true; // Saved contract from before the privacy change.
      if (performer === "after-dialogue") {
        const lines = Array.from({ length: 8 }, (_, i) => ({ speakerId: i % 2 ? "leo" : "mara", text: "Detail " + i }));
        for (const invalid of [
          [...lines.map((l) => ({ ...l, text: "a".repeat(600) })), deed],
          [...lines, { ...deed, actors: ["player"] }],
          [...lines, { ...deed, actors: ["mara"], speakerId: "leo" }],
        ])
          assert.throws(() => {
            const response = f.service.handler.recoverSavedResult(input, [
              savedStep(input.context.narration.opportunity.id, { lines: invalid }),
            ]);
            f.service.handler.apply(structuredClone(state), input, response, opts);
          }, /lines/);
        for (const [extended, performer] of [
          [[...lines.map((l) => ({ ...l, speakerId: "mara" })), deed], "mara"],
          [[...lines, { ...deed, actors: undefined }], undefined],
        ] as const) {
          const copy = structuredClone(state);
          const saved = f.service.handler.recoverSavedResult!(input, [
            savedStep(input.context.narration.opportunity.id, { lines: extended }),
          ]);
          f.service.handler.apply(copy, input, saved, opts);
          assert.equal(copy.episodes.records.at(-1)!.segments.length, extended.length);
          assert.equal(copy.episodes.records.at(-1)!.segments.at(-1)!.performedBy, performer);
          assert(!copy.continuity.versions.findLast((v) => v.rootId === project)?.closed);
        }
        const hidden = structuredClone(state);
        const privateOnly = f.service.handler.recoverSavedResult!(input, [
          savedStep(input.context.narration.opportunity.id, {
            lines,
            keep: [
              deed,
              {
                class: "desire",
                owner: "mara",
                for: ["mara"],
                replace: project,
                retire: "fulfilled",
                source: ["finish"],
              },
            ],
          }),
        ]);
        f.service.handler.apply(hidden, input, privateOnly, opts);
        assert(!hidden.continuity.versions.findLast((v) => v.rootId === project)?.closed);
        assert(!hidden.episodes.records.some((e) => e.segments.some((l) => l.content === deed.text)));
      }
      const savedResponse = f.service.handler.recoverSavedResult!(input, [
        savedStep(input.context.narration.opportunity.id, {
          lines:
            performer === "mara"
              ? [deed]
              : performer === "after-dialogue"
                ? [
                    ...Array.from({ length: 8 }, (_, i) => ({
                      speakerId: i % 2 ? "leo" : "mara",
                      text: "Kite detail " + i,
                    })),
                    deed,
                  ]
                : [...oldMeeting.lines, deed],
          keep: [
            {
              class: "desire",
              owner: "mara",
              for: ["mara"],
              replace: project,
              retire: "fulfilled",
              source: ["finish"],
            },
          ],
        }),
      ]);
      f.service.handler.apply(state, input, savedResponse, opts);
      const saved = coerceVillageState(state).continuity.versions.findLast((v) => v.rootId === project)!;
      assert.equal(
        saved.closed?.reason,
        performer === "mara" || performer === "after-dialogue" ? "fulfilled" : undefined,
        "only my own act establishes my solo outcome " + JSON.stringify(state.episodes.records.at(-1)?.rejectedEffects),
      );
      if (performer === "mara") assert(saved.sources.some((s) => s.kind === "observation" && s.actorId === performer));
      if (performer === "after-dialogue") {
        const episode = state.episodes.records.find(
          (e) => e.opportunity?.id === input.context.narration.opportunity.id,
        )!;
        assert.equal(episode.segments.length, 9);
        assert.equal(episode.segments[8]!.performedBy, "mara");
        assert.equal(episode.segments[8]!.content, deed.text);
        assert.equal(weeklyPlanner(state, plan.dateKey).events.find((e) => e.kind === "meeting")!.lines.length, 9);
      }
    }
    for (const here of [false, true]) {
      const state = structuredClone(f.state);
      const room = due.context.narration.room!.holder;
      const record = state.continuity.versions.findLast((v) => v.rootId === root)!;
      record.wishPlace = { placeId: room.placeId, zoneId: here ? room.zoneId : "different" };
      const payload = {
        lines: oldMeeting.lines,
        keep: [
          { class: "desire", owner: "mara", for: ["mara"], replace: root, retire: "fulfilled", source: ["answer"] },
        ],
      };
      f.payload(payload);
      if (!here) assert(!readResidentPlanningProposal(payload, { ...due.context, awayWishes: [root] }).keep.length);
      f.service.handler.apply(state, due, await f.service.handler.generate(due), opts);
      assert.equal(
        coerceVillageState(state).continuity.versions.findLast((v) => v.rootId === root)?.closed?.reason,
        here ? "fulfilled" : undefined,
      );
    }
    {
      const exchange = [
        ...oldMeeting.lines,
        { speakerId: "mara", text: "Would you like a little quiet?" },
        { speakerId: "leo", text: "I would love to sit and listen to the birds." },
      ];
      const reaction = "He wants company that will let him listen.";
      const reverse = "She gave me room to breathe.";
      const response = { lines: exchange, afterwards: { mara: { view: reaction }, leo: { view: reverse } } };
      assert.equal(readResidentPlanningProposal(response, { ...due.context, groundedChoices: 4 }).keep.length, 0);
      f.payload(response);
      const replay = structuredClone(f.state);
      const saved = await f.service.handler.generate(due);
      f.service.handler.apply(replay, due, JSON.parse(JSON.stringify(saved)), opts);
      const event = weeklyPlanner(coerceVillageState(replay), plan.dateKey).events.find((e) => e.kind === "meeting")!;
      assert.equal(event.changes.length, 2);
      for (const [owner, peer, text] of [
        ["mara", "leo", reaction],
        ["leo", "mara", reverse],
      ]) {
        const memory = event.memories.find((m) => m.owner === owner && m.text === text);
        assert.equal(
          memory?.evidence,
          exchange
            .filter((l) => l.speakerId === peer)
            .map((l) => l.text)
            .join("\n"),
        );
      }
    }
    {
      const wish = "I want a second opinion on my sketches.";
      const key = fitted.privateViews.find((r: any) => r.owner === "mara").key;
      const namedWish = { lines: oldMeeting.lines, afterwards: { [key]: { wish, needs: "answer" } } };
      const savedNamed = f.service.handler.recoverSavedResult(due, [
        savedStep(due.context.narration.opportunity.id, namedWish),
      ]);
      const namedWorld = structuredClone(f.state);
      for (const earlier of [true, undefined] as const) {
        const old = structuredClone(due);
        old.context.personalWishes = earlier;
        assert(!String(buildResidentPlanningMessages(old.context)[0].content).includes('"needs":"answer"'));
        const prior = readResidentPlanningProposal(savedNamed.proposal, old.context, "saved-intent");
        assert(!prior.keep.some((row: any) => row.needs === "answer"));
      }
      f.service.handler.apply(namedWorld, due, savedNamed, opts);
      const named = coerceVillageState(namedWorld).continuity.versions.find((v) => v.text === wish)!;
      assert.deepEqual(named.wishPartner, {
        id: "leo",
        incarnation: continuityActor(namedWorld, "leo")!.incarnation,
        answer: true,
      });
      const answer = { lines: oldMeeting.lines, afterwards: { [key]: { wish, needs: "personal" } } };
      for (const original of [false, true]) {
        const input = structuredClone(due);
        if (original) delete input.context.personalWishes;
        assert.equal(
          String(buildResidentPlanningMessages(input.context)[0].content).includes('"needs":"personal"'),
          !original,
        );
        f.payload(answer);
        const saved = await f.service.handler.generate(input);
        const world = structuredClone(f.state);
        f.service.handler.apply(world, input, saved, opts);
        const after = coerceVillageState(JSON.parse(JSON.stringify(world)));
        const created = after.continuity.versions.find((v) => v.text === wish)!;
        assert(created);
        assert.equal(created.wishPartner, original ? undefined : "personal");
        assert(
          !JSON.stringify(captureContinuityContext(after, ["leo"], "later", now.toISOString()).prompt).includes(wish),
        );
      }
    }
    const wishText = "I want to fly a kite of my own design.";
    for (const privateReaction of [
      "I felt drawn to his quiet honesty.",
      "His politeness puts me on guard.",
      "I like his company and still miss my solitude.",
    ]) {
      f.payload({
        lines: oldMeeting.lines,
        afterwards: {
          [fitted.privateViews.find((r: any) => r.owner === "mara").key]: {
            view: privateReaction,
            wish: wishText,
            needs: "peer",
          },
        },
      });
      const copy = structuredClone(f.state);
      f.service.handler.apply(copy, due, await f.service.handler.generate(due), opts);
      const after = coerceVillageState(structuredClone(copy));
      const event = weeklyPlanner(after, plan.dateKey).events.find((e) => e.kind === "meeting")!;
      assert.deepEqual(event.changes, [{ from: "mara", to: "leo", after: privateReaction }]);
      const reaction = event.memories.find((m) => m.text === privateReaction)!;
      assert(reaction?.rootId);
      assert.equal(reaction.evidence, "Quiet, thank you.");
      const item = worldRepairRecords(after, true, "mara").find(
        (r) => r.id === JSON.stringify(["memory", reaction.rootId]),
      );
      assert.equal(item?.fields.find((f) => f.key === "witnessed" && f.readOnly)?.value, reaction.evidence);
      const later = (peer: string, wishId?: string) =>
        captureContinuityContext(
          after,
          ["mara", peer],
          "next week",
          new Date(now.getTime() + 86400000).toISOString(),
          undefined,
          undefined,
          1,
          { sharedDialogue: true, wishId },
        );
      const created = after.continuity.versions.find((v) => v.text === wishText)!;
      assert.deepEqual(
        created.wishPartner,
        plan.actors.find((a) => a.id === "leo"),
      );
      const goal = created.rootId;
      assert(later("leo", goal).supplied.some((e) => e.id === goal));
      assert(!later("player").prompt.entries.some((e) => e.id === goal && !e.privateOnly));
      assert(later("player", goal).prompt.entries.some((e) => e.id === goal && !e.privateOnly));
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
    // Older admitted requests still have their original free-form keep contract.
    due.context.groundedChoices = true;
    const historicalReply = {
      lines: [oldMeeting.lines[0], { ...oldMeeting.lines[1], answerTo: "hello" }],
      keep: [
        {
          id: "first",
          for: ["mara"],
          about: ["leo"],
          text: "She appreciated his honesty.",
          source: simulation ? "answer" : ["answer"],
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
    };
    const reply = f.service.handler.recoverSavedResult(due, [
      savedStep(due.context.narration.opportunity.id, historicalReply),
    ]);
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
    mismatched.proposal.keep[0].about = ["mara"];
    if (simulation)
      assert.throws(() =>
        f.service.handler.apply(structuredClone(f.state), due, mismatched, {
          retrying: false,
          simulation,
          simulationId: step,
        }),
      );
    else {
      const unmatched = structuredClone(f.state);
      f.service.handler.apply(unmatched, due, mismatched, { retrying: false, simulation, simulationId: step });
      assert(
        !weeklyPlanner(unmatched, plan.dateKey)
          .events.flatMap((e) => e.changes)
          .some((c) => c.from === "mara"),
      );
    }
    const unsupported = structuredClone(reply) as any;
    unsupported.proposal.keep[0].source = ["hello"];
    const copy = structuredClone(f.state);
    f.service.handler.apply(copy, due, unsupported, { retrying: false, simulation, simulationId: step });
    assert.equal(
      weeklyPlanner(copy, plan.dateKey)
        .events.flatMap((e) => e.changes)
        .some((c) => c.from === "mara"),
      false,
      "The witness must hear the subject.",
    );
    f.service.handler.apply(f.state, due, reply, { retrying: false, simulation, simulationId: step });
    const settled = weeklyPlanner(f.state, plan.dateKey);
    assert.deepEqual(
      settled.events
        .flatMap((e) => e.changes)
        .map((c) => [c.from, c.to, c.after])
        .sort(),
      [
        ["leo", "mara", "Her interest made him want to talk again."],
        ["mara", "leo", "She appreciated his honesty."],
      ],
    );
    assert(!JSON.stringify(settled).includes("Unsupported summary."));
    assert.equal(settled.events.length, 3, "Invitation, reply and attended conversation appear exactly once");
    assert.deepEqual(
      settled.events.find((e) => e.kind === "meeting")?.lines.map((l) => l.text),
      ["How was your afternoon?", "Quiet, thank you."],
    );
    if (!simulation) {
      const previous = now;
      now = new Date(plan.dateKey + "T12:00:00Z");
      now.setUTCDate(now.getUTCDate() + 1);
      const later = fixture(now);
      Object.assign(later.state, coerceVillageState(structuredClone(f.state)));
      later.state.simulatedThrough = now.toISOString();
      later.state.villageLife = { mode: "continuous", returnLimit: 4 };
      for (const [i, v] of later.state.villagers.entries()) {
        const venue = later.state.venues[i]!;
        v.agenda = agendaFixture({
          day: [
            {
              startMinute: 0,
              endMinute: 1440,
              venueId: venue.id,
              zoneId: venue.zones!.find((z) => z.kind !== "exterior")!.id,
              activity: "Reading",
              flexible: true,
            },
          ],
        });
      }
      later.state.processedActionIds.push(initiativeIdentity(later.state.seed, now.toISOString().slice(0, 10), to));
      // No dialogue, linked booking or Perspective is needed for a private deed.
      for (const [i, world] of witnessedProjects.entries()) {
        const check = fixture(now);
        Object.assign(check.state, world, {
          simulatedThrough: later.state.simulatedThrough,
          villageLife: later.state.villageLife,
          villagers: structuredClone(later.state.villagers),
          processedActionIds: [...later.state.processedActionIds],
        });
        const project = check.state.continuity.versions.find((v) => v.wishDeed)!;
        await check.service.reconcile(now);
        const input = readResidentPlanningInput(check.queued.find((q) => q.input.context.personal?.initiative)?.input);
        const proof = input.context.personal?.meetingReview?.proofs?.find((p) => p.wish === project.rootId);
        if (i !== 0) {
          assert(!proof, "Another performer or unattributed narration cannot earn credit");
          continue;
        }
        assert(proof, "The actor can review their own visible deed");
        const packet = JSON.parse(String(buildResidentPlanningMessages(input.context)[1].content));
        const wish = packet.activeWishes.find((w: any) => w.id === project.rootId);
        const cite = {
          with: wish.meetings[0].with,
          basis: input.context.narration.context.historical[proof.basis]!.excerpt,
        };
        const update = check.service.handler.recoverSavedResult!(input, [
          savedStep(input.context.narration.opportunity.id, {
            next: "rest",
            review: { ...cite, wish: wish.code, kind: "progress", text: "The frame holds." },
          }),
        ]);
        const tomorrow = new Date(now.getTime() + 86400000);
        const next = fixture(tomorrow);
        Object.assign(next.state, structuredClone(check.state));
        check.service.handler.apply(next.state, input, update, opts);
        assert(
          next.state.continuity.versions.some(
            (v) => v.parentId === project.rootId && v.sources.some((s) => s.kind === "observation"),
          ),
        );
        next.state.simulatedThrough = tomorrow.toISOString();
        next.state.processedActionIds.push(
          initiativeIdentity(next.state.seed, tomorrow.toISOString().slice(0, 10), to),
        );
        await next.service.reconcile(tomorrow);
        const revisit = readResidentPlanningInput(next.queued.find((q) => q.input.context.personal?.initiative)?.input);
        assert(!revisit.context.personal?.meetingReview?.wishes.includes(project.rootId));
        assert(
          packet.continuity.history.episodes.some((e: any) =>
            e.segments.some((s: any) => s.performedBy === "mara" && s.basis === proof.basis),
          ),
        );
        const response = check.service.handler.recoverSavedResult!(input, [
          savedStep(input.context.narration.opportunity.id, {
            next: "rest",
            review: { ...cite, wish: wish.code, kind: "fulfilled", text: "My kite is done." },
          }),
        ]);
        check.service.handler.apply(check.state, input, response, opts);
        const result = coerceVillageState(check.state).continuity.versions.findLast(
          (v) => v.rootId === project.rootId,
        )!;
        assert.equal(result.closed?.reason, "fulfilled");
        assert(
          result.sources.some(
            (s) =>
              s.kind === "observation" &&
              s.actorId === "mara" &&
              s.episodeId === input.context.narration.context.historical[proof.basis]!.episodeId,
          ),
        );
      }
      retainNativeFact(
        later.state,
        {
          id: "another-aim",
          kind: "initialization",
          targetId: by!,
          revision: 1,
          text: "I want to hear how someone else spent their afternoon.",
          witnesses: [by!],
        },
        f.at,
        { class: "desire", owner: continuityActor(later.state, by!)! },
      );
      const soloId = "review-solo";
      const self = plan.actors.find((a) => a.id === by)!;
      later.state.residentPlans.plans.push({
        id: soloId,
        dateKey: plan.dateKey,
        kind: "avoidance",
        personal: true,
        followThrough: true,
        venueId: plan.venueId,
        zoneId: plan.zoneId,
        actors: [self],
        revisions: { [by!]: plan.revisions[by!]! },
        startMinute: 480,
        endMinute: 540,
        status: "completed",
      });
      retainNativeFact(
        later.state,
        {
          id: soloId + ":attendance",
          kind: "meeting",
          targetId: soloId,
          revision: 1,
          text: "Spent a quiet hour drawing.",
          witnesses: [by!],
          observedBy: [by!],
        },
        previous.toISOString(),
        { about: [by!], current: false },
      );
      await later.service.reconcile(now);
      const follow = readResidentPlanningInput(later.queued.find((q) => q.input.context.personal?.initiative)?.input);
      const c = follow.context;
      const owner = c.narration.actors[0]!.id;
      const peer = plan.actors.find((a) => a.id !== owner)!.id;
      const menu = JSON.parse(String(buildResidentPlanningMessages(c)[1].content));
      const target = menu.activeWishes.find((w: any) => w.bookedForThis);
      assert(!c.personal?.recent?.some((v) => v.review), "A meeting and a solo review never compete in one decision");
      const key = c.personal?.reviewAttempt;
      assert(key && !JSON.stringify(menu).includes(key));
      assert(String(buildResidentPlanningMessages(c)[0].content).includes('{"review":null,"next":"rest"}'));
      const boundary = savedStep(c.narration.opportunity.id, { next: "rest", review: null });
      boundary.response.finishReason = "length";
      assert(later.service.handler.recoverSavedResult!(follow, [boundary]));
      for (const content of [
        '{"next":{}}',
        '{"next":"rest"',
        '{"next":"rest",}',
        '{"next":"rest","next":"rest"}',
        '{"next":"rest"}...',
      ]) {
        boundary.response.content = content;
        assert.throws(
          () => later.service.handler.recoverSavedResult!(follow, [boundary]),
          (e: any) => e.failure?.cause === "output_limit",
        );
      }
      const afterCap = fixture(now);
      Object.assign(afterCap.state, structuredClone(later.state));
      afterCap.state.processedActionIds.push(key);
      await afterCap.service.reconcile(now);
      const fresh = readResidentPlanningInput(
        afterCap.queued.find((q) => q.input.context.narration.opportunity.actorIds[0] === owner)?.input,
      );
      assert(!fresh.context.personal?.meetingReview);
      assert(
        fresh.context.personal?.recent?.some((v) => v.review),
        "A deferred solo visit remains available",
      );
      assert.notEqual(fresh.context.personal?.reviewAttempt, key);
      assert(afterCap.service.handler.valid(afterCap.state, fresh));
      assert.equal(afterCap.state.residentPlans.plans.find((p) => p.id === plan.id)?.meetingReviews, undefined);
      assert.deepEqual(c.personal?.recent?.find((v) => v.with)?.agreement, {
        invitedBy: by,
        acceptedBy: to,
        proposal: plan.purpose,
      });
      const unrelated = menu.activeWishes.find((w: any) => w.reviewable && !w.bookedForThis);
      assert(unrelated);
      const utterances = menu.continuity.history.episodes.flatMap((e: any) => e.segments).filter((s: any) => s.basis);
      const words = utterances.filter((s: any) => s.speakerId === peer);
      assert(target && words.length === 1 && words[0].speakerId === peer);
      assert.deepEqual(target.meetings, [
        { with: peer, date: plan.dateKey, lines: [words[0].basis], fulfillment: "one contribution" },
      ]);
      const own = utterances.find((s: any) => s.speakerId === owner);
      assert(own && unrelated.meetings[0].lines.includes(own.basis));
      for (const answer of [
        null,
        undefined,
        { wish: target.code, kind: "progress", text: "A thought." },
        { basis: words[0].basis, kind: "progress", text: "A thought." },
      ]) {
        const payload = { next: "rest", review: answer };
        later.payload(payload);
        const saved = await later.service.handler.generate(follow);
        assert.deepEqual(
          later.service.handler.recoverSavedResult!(follow, [savedStep(c.narration.opportunity.id, payload)]),
          saved,
        );
        const world = structuredClone(later.state);
        later.service.handler.apply(world, follow, JSON.parse(JSON.stringify(saved)), opts);
        const after = coerceVillageState(world);
        assert(!after.residentPlans.plans.find((p) => p.id === soloId)?.reviewed);
        const reviewed = after.residentPlans.plans.find((p) => p.id === plan.id)?.meetingReviews;
        assert.deepEqual(reviewed?.map((r) => r.by) ?? [], answer === null ? [owner] : []);
        later.service.handler.apply(after, follow, saved, opts);
        assert.deepEqual(after.residentPlans.plans.find((p) => p.id === plan.id)?.meetingReviews, reviewed);
      }
      const review = {
        wish: target.code,
        with: peer,
        basis: words[0].text,
        kind: "progress",
        text: "I can use what I heard.",
      };
      {
        const repeated = fixture(now);
        Object.assign(repeated.state, structuredClone(later.state));
        const aim = repeated.state.continuity.versions.find((v) => v.rootId === target.id)!;
        delete aim.wishPartner;
        await repeated.service.reconcile(now);
        const input = readResidentPlanningInput(
          repeated.queued.find((q) => q.input.context.personal?.initiative)?.input,
        );
        const packet = JSON.parse(String(buildResidentPlanningMessages(input.context)[1].content));
        const offered = packet.activeWishes.find((w: any) => w.bookedForThis);
        const both = {
          next: { visit: packet.soloOutings[0].code, activity: "Practise drawing.", wish: aim.text },
          review: {
            ...review,
            kind: "fulfilled",
            wish: offered.code,
            basis: input.context.narration.context.historical[input.context.personal!.meetingReview!.lines[0]]!.excerpt,
          },
        };
        const saved = repeated.service.handler.recoverSavedResult(input, [
          savedStep(input.context.narration.opportunity.id, both),
        ]);
        assert(saved.proposal.reconsider);
        repeated.service.handler.apply(repeated.state, input, saved, opts);
        const after = coerceVillageState(repeated.state);
        assert.equal(after.continuity.versions.findLast((v) => v.rootId === aim.rootId)?.id, aim.id);
        const continuing = after.residentPlans.plans.at(-1);
        assert.equal(continuing?.wishId, aim.rootId);
        assert.equal(continuing?.wishVersion, aim.id);
      }
      assert(readResidentPlanningProposal({ next: "rest", review: { ...review, wish: unrelated.code } }, c).reconsider);
      // A short quotation present in both speakers' lines must not select
      // an arbitrary first match. An unambiguous excerpt can still bind.
      const competing = structuredClone(c);
      const offered = competing.narration.context.historical;
      offered[own.basis]!.excerpt = "Quiet, or busier than you thought?";
      for (const [basis, valid] of [
        ["Quiet", false],
        ["thank you.", true],
        [" ", false],
      ] as const) {
        const result = readResidentPlanningProposal(
          { next: "rest", review: { ...review, wish: unrelated.code, basis } },
          competing,
        );
        assert.equal(!!result.reconsider, valid);
      }
      for (const bad of [
        { wish: unrelated.code, kind: "fulfilled" },
        { basis: "self" },
        { basis: "h:missing" },
        { basis: own.text },
        { basis: "constructor" },
        { with: owner },
        { with: undefined },
        { basis: "From a different meeting." },
        { basis: undefined },
        { wish: "W99" },
        { kind: "unknown" },
      ]) {
        const invalid = readResidentPlanningProposal({ next: "rest", review: { ...review, ...bad } }, c);
        assert(!invalid.keep.length && !invalid.reconsider);
      }
      {
        const personal = fixture(now);
        Object.assign(personal.state, structuredClone(later.state));
        const goal = personal.state.continuity.versions.find((v) => v.rootId === unrelated.id)!;
        goal.wishPartner = "personal";
        const booked = personal.state.residentPlans.plans.find((p) => p.id === plan.id)!;
        const nextReview = async () => {
          personal.queued.length = 0;
          await personal.service.reconcile(now);
          return readResidentPlanningInput(personal.queued.find((q) => q.input.context.personal?.initiative)?.input);
        };
        const mixed = await nextReview();
        const paired = mixed.context.personal!.meetingReview!.proofs!.find((p) => p.wish === goal.rootId)!;
        assert(paired.request && paired.basis === words[0].basis);
        const savedEvent = personal.state.episodes.records.find((e) => e.opportunity?.id === plan.id + "-encounter")!;
        assert.equal(savedEvent.answers, undefined);
        const { meetingProof } = await import("../packages/villages/src/server/domain/rules/resident-narration.js");
        for (const [question, reply, accepted] of [
          ["Which day would you like?", "None. I am leaving town.", true],
          ["Which day, “Tuesday” or “Wednesday”?", "Tuesday.", true],
          ["The Broken Oar.", "The Broken Oar?", false],
          ["Did you hear me?", "Did you hear me.", false],
        ] as const) {
          const event = structuredClone(savedEvent);
          const request = { ...mixed.context.narration.context.historical[paired.request!]!, excerpt: question };
          const basis = { ...mixed.context.narration.context.historical[paired.basis]!, excerpt: reply };
          event.segments[0].content = question;
          event.segments[1].content = reply;
          const other = plan.actors.find((a) => a.id === peer)!;
          assert.equal(meetingProof(goal, undefined, undefined, owner, other, event, basis, request), accepted);
          assert(
            !meetingProof(goal, undefined, undefined, owner, other, event, basis, { ...request, episodeId: "another" }),
          );
          event.segments.reverse();
          assert(!meetingProof(goal, undefined, undefined, owner, other, event, basis, request));
        }
        assert(
          readResidentPlanningProposal(
            {
              next: "rest",
              review: { ...review, kind: "fulfilled", wish: unrelated.code, basis: [own.text, review.basis] },
            },
            mixed.context,
          ).reconsider,
        );
        assert.equal(mixed.context.personal?.meetingReview?.linked, target.id);
        assert.deepEqual(mixed.context.personal?.meetingReview?.personal, [goal.rootId]);
        // A qualifying exchange played with the player has no separately generated encounter.
        const inScene = fixture(now);
        Object.assign(inScene.state, structuredClone(personal.state));
        const event = inScene.state.episodes.records.find((e) => e.opportunity?.id === plan.id + "-encounter")!;
        delete event.opportunity;
        delete event.answers;
        event.sceneId = "played-together";
        assert.equal(sceneMeeting(inScene.state, booked)?.id, event.id);
        await inScene.service.reconcile(now);
        const played = readResidentPlanningInput(
          inScene.queued.find((q) => q.input.context.personal?.initiative)?.input,
        );
        const observed = played.context.personal?.meetingReview;
        assert.equal(observed?.linked, target.id);
        const proof = observed!.lines[0]!;
        assert(
          observed!.proofs?.some((p) => p.wish === goal.rootId && p.request),
          "A played Scene can supply both heard contributions",
        );
        const code = JSON.parse(String(buildResidentPlanningMessages(played.context)[1].content)).activeWishes.find(
          (w: any) => w.id === goal.rootId,
        ).code;
        const change = {
          next: "rest",
          review: {
            ...review,
            kind: "fulfilled",
            wish: code,
            basis: played.context.narration.context.historical[proof]!.excerpt,
          },
        };
        assert(!readResidentPlanningProposal(change, played.context).reconsider);
        change.review.kind = "progress";
        const resumed = inScene.service.handler.recoverSavedResult!(played, [
          savedStep(played.context.narration.opportunity.id, change),
        ]);
        inScene.service.handler.apply(inScene.state, played, resumed, opts);
        const recognized = inScene.state.continuity.versions.findLast((v) => v.parentId === goal.rootId)!;
        assert.equal(recognized.facet, "approach");
        assert(recognized.sources.some((s) => s.episodeId === event.id && s.actorId === peer));
        assert(!inScene.state.episodes.records.some((e) => e.opportunity?.id === plan.id + "-encounter"));
        // The invitation need not have pursued any Wish.
        delete booked.wishId;
        delete booked.wishVersion;
        const joint = await nextReview();
        assert(
          !joint.context.personal?.meetingReview?.personal?.includes(target.id),
          "Needing someone does not mean their words alone can satisfy a shared goal",
        );
        const asAnswer = personal.state.continuity.versions.find((v) => v.rootId === target.id)!;
        assert(typeof asAnswer.wishPartner === "object");
        const earlier = structuredClone(joint);
        delete earlier.context.personal!.meetingReview!.meetings;
        savedEvent.answers = [[0, 1]];
        earlier.context.personal!.meetingReview!.personal!.push(target.id);
        const priorMenu = JSON.parse(String(buildResidentPlanningMessages(earlier.context)[1].content));
        const legacy = {
          next: { visit: priorMenu.soloOutings[0].code, activity: "Practise drawing." },
          review: {
            text: review.text,
            basis: words[0].basis,
            kind: "fulfilled",
            wish: priorMenu.activeWishes.find((w: any) => w.id === target.id).code,
          },
        };
        assert(personal.service.handler.valid(personal.state, earlier));
        const legacyResult = personal.service.handler.recoverSavedResult(earlier, [
          savedStep(earlier.context.narration.opportunity.id, legacy),
        ]);
        const kept = structuredClone(personal.state);
        personal.service.handler.apply(kept, earlier, legacyResult, opts);
        assert.equal(kept.residentPlans.plans.length, personal.state.residentPlans.plans.length + 1);
        assert.equal(kept.continuity.versions.findLast((v) => v.rootId === target.id)?.id, asAnswer.id);
        delete savedEvent.answers;
        asAnswer.wishPartner.answer = true;
        const input = await nextReview();
        const messages = buildResidentPlanningMessages(input.context);
        const choices = JSON.parse(String(messages[1].content)).activeWishes;
        const portable = choices.find((w: any) => w.id === goal.rootId && w.personalOutcome);
        assert.equal(portable.id, goal.rootId);
        assert(!choices.some((w: any) => w.bookedForThis));
        assert(String(messages[0].content).includes("personalOutcome"));
        const payload = {
          next: "rest",
          review: {
            ...review,
            kind: "fulfilled",
            wish: portable.code,
            basis: [own.text, review.basis],
            text: "a".repeat(206),
          },
        };
        for (const request of [undefined, "h:missing", review.basis])
          assert(
            !readResidentPlanningProposal({ ...payload, review: { ...payload.review, request } }, input.context)
              .reconsider,
          );
        const named = choices.find((w: any) => w.id === target.id);
        assert(named.reviewable && named.personalOutcome);
        const forNamed = { next: "rest", review: { ...payload.review, wish: named.code } };
        assert.equal(named.meetings[0].fulfillment, "request and answer");
        for (const basis of [
          [review.basis, own.text],
          [review.basis],
          [own.text, review.basis, "extra"],
          ["h:missing", review.basis],
        ]) {
          assert(
            !readResidentPlanningProposal({ ...forNamed, review: { ...forNamed.review, basis } }, input.context)
              .reconsider,
          );
        }
        assert(readResidentPlanningProposal(forNamed, input.context).reconsider);
        const namedResult = personal.service.handler.recoverSavedResult!(input, [
          savedStep(input.context.narration.opportunity.id, forNamed),
        ]);
        const spoken = structuredClone(personal.state);
        personal.service.handler.apply(spoken, input, namedResult, opts);
        const acceptedAnswer = coerceVillageState(spoken).continuity.versions.findLast((v) => v.rootId === target.id)!;
        assert.equal(acceptedAnswer.closed?.reason, "fulfilled");
        assert(
          acceptedAnswer.sources.some((s) => s.kind === "speech" && s.actorId === peer && s.unitId === words[0].id),
        );
        assert(
          readResidentPlanningProposal(
            { ...forNamed, review: { ...forNamed.review, basis: review.basis, kind: "progress" } },
            input.context,
          ).reconsider,
        );
        const old = structuredClone(input);
        delete old.context.personal!.meetingReview!.meetings;
        const admittedReview = {
          wish: portable.code,
          kind: "fulfilled",
          text: review.text,
          basis: paired.basis,
          request: paired.request,
        };
        assert.deepEqual(
          readResidentPlanningProposal({ next: "rest", review: admittedReview }, old.context).reconsider,
          admittedReview,
        );
        delete old.context.personal!.meetingReview!.personal;
        delete old.context.personal!.meetingReview!.proofs;
        assert(personal.service.handler.valid(personal.state, old));
        assert(!readResidentPlanningProposal({ next: "rest", review: admittedReview }, old.context).reconsider);
        personal.payload(payload);
        const saved = await personal.service.handler.generate(input);
        assert.equal(personal.calls.length, 1);
        const recovered = personal.service.handler.recoverSavedResult!(input, [
          savedStep(input.context.narration.opportunity.id, payload),
        ]);
        assert.deepEqual(recovered, saved);
        const before = structuredClone(personal.state);
        personal.service.handler.apply(before, input, saved, opts);
        const after = coerceVillageState(JSON.parse(JSON.stringify(before)));
        const result = after.continuity.versions.at(-1)!;
        assert.equal(result.rootId, goal.rootId);
        assert.equal(result.closed?.reason, "fulfilled");
        assert.equal(result.text, goal.text);
        assert(
          result.sources.some(
            (s) =>
              s.kind === "speech" &&
              s.actorId === owner &&
              s.unitId === input.context.narration.context.historical[paired.request!]!.unitId,
          ),
        );
        assert(result.sources.some((s) => s.kind === "speech" && s.actorId === peer && s.unitId === words[0].id));
        assert.equal(
          after.continuity.versions.filter((v) => v.closed).length,
          personal.state.continuity.versions.filter((v) => v.closed).length + 1,
        );
        assert.deepEqual(after.residentPlans.plans, personal.state.residentPlans.plans);
        for (const other of [peer, "player"]) {
          const prompt = JSON.stringify(captureContinuityContext(after, [other], "later", now.toISOString()).prompt);
          assert(!prompt.includes(goal.text) && !prompt.includes(review.text));
        }
        const revision = after.continuity.revision;
        personal.service.handler.apply(after, input, saved, opts);
        assert.equal(after.continuity.revision, revision);
        // A stale link to this very Wish cannot turn into an unlinked success.
        booked.wishId = goal.rootId;
        booked.wishVersion = "earlier";
        assert.throws(() => personal.service.handler.valid(personal.state, input));
        assert(!(await nextReview()).context.personal?.meetingReview?.personal?.includes(goal.rootId));
        delete booked.wishId;
        delete booked.wishVersion;
        goal.wishPartner = "any";
        assert.throws(() => personal.service.handler.valid(personal.state, input));
        assert(
          !(await nextReview()).context.personal?.meetingReview?.personal?.includes(goal.rootId),
          "A duet still needs a shared outcome",
        );
        goal.wishPartner = "personal";
        goal.wishPlace = { placeId: plan.venueId!, zoneId: "another-zone" };
        assert.throws(() => personal.service.handler.valid(personal.state, input));
        assert(!(await nextReview()).context.personal?.meetingReview?.personal?.includes(goal.rootId));
        goal.wishPlace.zoneId = plan.zoneId!;
        const located = await nextReview();
        assert(located.context.personal?.meetingReview?.personal?.includes(goal.rootId));
        const atPlace = personal.service.handler.recoverSavedResult!(located, [
          savedStep(located.context.narration.opportunity.id, payload),
        ]);
        const copy = structuredClone(personal.state);
        personal.service.handler.apply(copy, located, atPlace, opts);
        assert.equal(
          coerceVillageState(copy).continuity.versions.findLast((v) => v.rootId === goal.rootId)?.closed?.reason,
          "fulfilled",
        );
        delete goal.wishPlace;
        const required = plan.actors.find((a) => a.id === peer)!;
        goal.wishPartner = { id: peer, incarnation: required.incarnation };
        assert(!(await nextReview()).context.personal?.meetingReview?.personal?.includes(goal.rootId));
        goal.wishPartner.answer = true;
        assert((await nextReview()).context.personal?.meetingReview?.personal?.includes(goal.rootId));
        goal.wishDeed = true;
        assert(!(await nextReview()).context.personal?.meetingReview?.personal?.includes(goal.rootId));
        delete goal.wishDeed;
        goal.wishPartner = { id: peer, incarnation: "prior", answer: true };
        assert(!(await nextReview()).context.personal?.meetingReview?.personal?.includes(goal.rootId));
        goal.wishPartner = { id: "player", incarnation: "other", answer: true };
        assert(!(await nextReview()).context.personal?.meetingReview?.wishes.includes(goal.rootId));
      }
      for (const kind of ["progress", "setback", "fulfilled"]) {
        const payload = { next: "rest", review: { ...review, kind } };
        later.payload(payload);
        const saved = await later.service.handler.generate(follow);
        assert.deepEqual(
          later.service.handler.recoverSavedResult!(follow, [savedStep(c.narration.opportunity.id, payload)]),
          saved,
        );
        const world = structuredClone(later.state);
        later.service.handler.apply(world, follow, saved, opts);
        const after = coerceVillageState(world);
        assert(!after.residentPlans.plans.find((p) => p.id === soloId)?.reviewed);
        const change = after.continuity.versions.at(-1)!;
        assert(
          change.sources.some((s) => s.kind === "speech" && s.actorId === peer && s.unitId === words[0].id),
          kind,
        );
        if (kind === "fulfilled") {
          assert.equal(change.rootId, target.id);
          assert.equal(change.closed?.reason, "fulfilled");
        } else {
          assert.equal(change.parentId, target.id);
          assert.equal(change.facet, kind === "progress" ? "approach" : "concern");
        }
        assert(
          !JSON.stringify(captureContinuityContext(after, [peer], "later", now.toISOString()).prompt).includes(
            review.text,
          ),
        );
        const before = after.continuity.revision;
        later.service.handler.apply(after, follow, saved, opts);
        assert.equal(after.continuity.revision, before);
      }
      const stale = structuredClone(later.state);
      stale.residentPlans.plans.find((p) => p.id === plan.id)!.status = "missed";
      assert.throws(() => later.service.handler.valid(stale, follow));
      now = previous;
    }
    const later = structuredClone(f.state);
    later.eventAttempts!.decisions = Array.from({ length: 160 }, (_, i) => ({
      kind: "routine",
      at: new Date(Date.UTC(2026, 9, 12 + (i % 7), 0, i)).toISOString(),
      people: ["mara"],
      result: "quiet",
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

function savedStep(id: string, reply: unknown) {
  return {
    key: "resident-planning:gm:" + id,
    status: "completed" as const,
    fingerprint: "saved",
    response: { content: JSON.stringify(reply), finishReason: "stop" },
  };
}
