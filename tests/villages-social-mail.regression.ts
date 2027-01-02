import { agendaFixture } from "./helpers/agenda.fixture.js";
import { accessExits, captureSceneAttendance } from "../packages/villages/src/server/domain/rules/scene-attendance.js";
import { sceneAudienceMatches } from "../packages/villages/src/server/domain/rules/scene-send-audience.js";
import { villagePresence } from "../packages/villages/src/server/domain/rules/village-projections.js";
import { evaluateZoneAccess } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { ZonedDate } from "../packages/villages/src/shared/helpers/zoned-date.js";
import {
  agendaWeek,
  confirmAgendaAppointment,
  scenePlanDestination,
  mailPlanningOptions,
  cancelAgendaAppointment,
} from "../packages/villages/src/server/domain/rules/agenda-overview.js";
import { sharedVenuesFixture } from "./helpers/venues.fixture.js";
// Test cases: social-mail/one-request, social-mail/romantic-interest, social-mail/saved-recovery, social-mail/authority, social-mail/admission, social-mail/fail-before-spend, social-mail/background-recovery, social-mail/visitor, social-mail/neutral-visitor
import assert from "node:assert/strict";
import type { CapabilityDocumentStore } from "@marinara-engine/shared";
import { runCase } from "../scripts/test-cases.mjs";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { createSocialMail } from "../packages/villages/src/server/features/residents/social-mail-service.js";
import type {
  PersonalMailInput,
  PersonalMailResult,
} from "../packages/villages/src/server/domain/models/social-mail.js";
import type {
  BackgroundInput,
  BackgroundSummary,
  Job,
} from "../packages/villages/src/server/domain/models/background-model.js";
import { continuityRelationships } from "../packages/villages/src/server/domain/rules/continuity-library.js";
import { villageWorldScope } from "../packages/villages/src/server/domain/rules/village-identity.js";
import { canAutomaticallyRetryBackgroundJob } from "../packages/villages/src/server/domain/rules/work-recovery.js";
import { readPersonalMailInput } from "../packages/villages/src/server/domain/decoding/mailbox-codec.js";
import { copyBackgroundWork } from "../packages/villages/src/server/domain/rules/world-context-copy.js";
import { createBackgroundContext } from "../packages/villages/src/server/adapters/operations/background-context-service.js";
import { createBackgroundWork } from "../packages/villages/src/server/jobs/background-service.js";
import { readCapturedInput } from "../packages/villages/src/server/adapters/storage/captured-admissions.js";
import { createResidentRoster } from "../packages/villages/src/server/features/residents/resident-roster-service.js";

const at = "2026-11-09T12:00:00.000Z";
async function fixture() {
  const background = createBackgroundContext();
  const rows = new Map<string, any>(),
    queued: BackgroundInput[] = [],
    jobs: BackgroundSummary[] = [],
    retries: unknown[][] = [];
  let failPages = false,
    failAdmission = false,
    fitProblem = false,
    requests = 0;
  let beforePage: (() => void) | undefined;
  let answer = {
    content: JSON.stringify({ reply: { text: "Thank you. I enjoyed the garden too." } }),
    finishReason: "stop",
  };
  const captured: { messages: any[]; options: any }[] = [];
  const documents = {
    async getById(_pkg: string, id: string) {
      return structuredClone(rows.get(id) ?? null);
    },
    async list(_pkg: string, kind: string) {
      return [...rows.values()].filter((row) => row.kind === kind).map((row) => structuredClone(row));
    },
    async create(input: any) {
      if (failPages && input.kind === "memory-page") throw Error("injected page failure");
      if (input.kind === "memory-page") {
        const change = beforePage;
        beforePage = undefined;
        change?.();
      }
      assert(!rows.has(input.id));
      const row = { ...structuredClone(input), revision: 1 };
      rows.set(row.id, row);
      return structuredClone(row);
    },
    async update(input: any) {
      const before = rows.get(input.id);
      if (!before || before.revision !== input.expectedRevision) return null;
      const row = { ...before, ...structuredClone(input), revision: before.revision + 1 };
      rows.set(row.id, row);
      return structuredClone(row);
    },
    async remove(_pkg: string, id: string, revision: number) {
      return rows.get(id)?.revision === revision && rows.delete(id);
    },
  } as CapabilityDocumentStore;
  const repository = createVillageRepository(() => documents),
    read = () => repository.readAuthority({ memories: true });
  await repository.mutateAuthority(
    (state) => {
      state.venues = sharedVenuesFixture();
      Object.assign(state, { seed: "mail", setupAt: at, foundedAt: at });
      state.villagers = [
        {
          characterId: "ada",
          incarnation: "one",
          letterFontId: "caveat",
          addedAt: at,
          cardSnapshot: {
            id: "ada",
            name: "Ada",
            capturedAt: at,
            sourceStatus: "available",
            tags: [],
            revision: 1,
            systemPrompt: "Authored system sentinel",
            description: "Authored description sentinel",
            personality: "Authored personality sentinel",
            backstory: "Authored backstory sentinel",
            appearance: "Authored appearance sentinel",
            scenario: "Authored scenario sentinel",
            exampleDialogue: "Authored example sentinel",
            postHistoryInstructions: "Authored post-history sentinel",
          },
        },
      ] as typeof state.villagers;
      state.startingHistory.reviewed.ada = "one";
    },
    { memories: true },
  );
  const mutate = async (work: any, options: any = { memories: true }) => {
    await repository.mutateAuthority(work, options);
    return read();
  };
  const service = createSocialMail({
    withWork: async (work: any) => work(),
    withVillageSceneAcceptance: (work: any) => repository.withAuthorityLock(async () => work(await read())),
    readVillageSnapshot: read,
    mutateVillageState: mutate,
    queueBackgroundJob: async (work: BackgroundInput) => {
      const source = (await read()).mailbox.messages[(work.input as PersonalMailInput).incoming.id];
      assert.equal(source.status, "pending", "exact source is durable before any job admission");
      if (failAdmission) throw Error("injected admission failure");
      if (!queued.some((row) => row.revision === work.revision)) {
        const copied = copyBackgroundWork(work);
        copied.input = readCapturedInput(work.kind, copied.input, work.seed);
        queued.push(copied);
      }
    },
    retryBackgroundJob: async (...args: unknown[]) => {
      retries.push(args);
    },
    backgroundWorkSummaries: async () => structuredClone(jobs),
    villagesConnectionIdFor: async (role: string) => {
      assert.equal(role, "narration");
      return "saved-connection";
    },
    villagesLanguageModels: () => ({
      resolveForRequest: async () => ({
        connectionId: "saved-connection",
        model: "unchanged-model",
        maxOutputTokens: 4096,
        fitContext: (messages: any[], options: any) => ({
          messages,
          maxTokens: options.maxTokens,
          trimmed: fitProblem,
        }),
        chatComplete: async () => {
          requests++;
          return structuredClone(answer);
        },
      }),
    }),
    completeWithRoom: async (model: any, messages: any[], tokens: number, options: any) => {
      await options.beforeBackgroundDispatch();
      captured.push({ messages: structuredClone(messages), options });
      const complete = background.backgroundCalls.getStore();
      return complete ? complete(model, messages, tokens, options) : model.chatComplete(messages, options);
    },
  } as any);
  const scope = villageWorldScope(await read());
  const send = (
    requestId = "original",
    text = "  I appreciated your café garden. 🌼\n  ",
    visitRequest?: "invite" | "space",
  ) => service.send({ scope, residentId: "ada", requestId, text, visitRequest });
  const apply = (input: unknown, result: unknown) =>
    mutate((state: any) => {
      assert(service.handler.valid(state, input));
      service.handler.apply(state, input, result, { retrying: false });
    });
  return {
    service,
    documents,
    rows,
    background,
    repository,
    read,
    mutate,
    queued,
    jobs,
    retries,
    captured,
    scope,
    send,
    apply,
    input: (index = 0) => readPersonalMailInput(queued[index].input),
    get requests() {
      return requests;
    },
    failPages(value: boolean) {
      failPages = value;
    },
    beforePage(work: () => void) {
      beforePage = work;
    },
    failAdmission(value: boolean) {
      failAdmission = value;
    },
    failFit(value: boolean) {
      fitProblem = value;
    },
    answer(value: typeof answer) {
      answer = value;
    },
  };
}

async function checkPostedMeeting(home = false) {
  const f = await fixture();
  const now = new Date();
  const date = new Date(now.getTime() + 86400000).toISOString().slice(0, 10);
  await f.mutate((s: Awaited<ReturnType<typeof f.read>>) => {
    s.timeZone = "UTC";
    if (home) {
      const house = s.venues[0]!;
      house.occupancy.playerHome = true;
      house.destinations = { player: { home: "community", sleep: "community" } };
      const living = house.zones!.find((z) => z.id === "community")!;
      living.kind = "restricted";
      living.access!.mode = "permission-required";
      living.access!.memberRoles = ["residents"];
    }
    s.villagers[0].agenda = agendaFixture({
      generatedAt: now.toISOString(),
      day: [
        {
          venueId: s.venues[0].id,
          zoneId: "exterior",
          startMinute: 0,
          endMinute: 1440,
          activity: "Free time",
          flexible: true,
        },
      ],
    });
  });
  const venueId = (await f.read()).venues[0].id;
  const plan = {
    actorId: "ada",
    activity: "Share lunch",
    time: { venueId, zoneId: home ? "community" : "exterior", date, startMinute: 720, endMinute: 750 },
  };
  const send = { scope: f.scope, residentId: "ada", requestId: "post-date", text: "Lunch on the steps?", plan };
  await f.service.send(send);
  await assert.rejects(f.service.send({ ...send, plan: { ...plan, activity: "Change lunch" } }));
  await assert.rejects(f.service.send({ ...send, requestId: "foreign", plan: { ...plan, actorId: "other" } }));
  f.answer({
    content: JSON.stringify({
      reply: {
        text: "I'll bring bread. " + "好".repeat(900),
        meet: true,
        keep: Array.from({ length: 32 }, (_, i) => ({
          id: `extra-${i}`,
          for: ["player"],
          text: "test".repeat(300),
          source: ["letter"],
          independent: true,
        })),
      },
    }),
    finishReason: "stop",
  });
  const input = f.input();
  assert.deepEqual(input.incoming.proposal?.plan, plan);
  assert.match(input.identity, /reply.meet/);
  assert(input.canMeet);
  const result = await f.service.handler.generate(input);
  const changed = structuredClone(await f.read());
  delete changed.villagers[0].agenda;
  f.service.handler.apply(changed, input, result, { retrying: false });
  assert(!changed.continuity.versions.some((v) => v.agenda), "A stale slot must not create an offer");
  assert.equal(changed.mailbox.messages[input.incoming.id].status, "delivered");
  const saved = await f.apply(input, result);
  assert(!agendaWeek(saved, "ada", now, false).pending?.length, "Unread letters cannot grant appointment controls");
  const get = async () => {
    const row = (await f.service.readMailbox({ scope: f.scope })).letters[0];
    return f.service.getLetter(row.thread.id, row.message.id, f.scope, row.message.token);
  };
  const unread = await get();
  assert(!unread.meeting && !unread.proposal);
  await f.service.readLetter(unread.thread.id, unread.message.id, f.scope, unread.message.token);
  const seen = await get();
  assert(seen.meeting, JSON.stringify(seen));
  assert.deepEqual(seen.meeting.time, plan.time);
  assert.equal(seen.meeting.activity, plan.activity);
  assert(!(await f.read()).residentPlans.appointments?.length);
  await f.mutate((s: Awaited<ReturnType<typeof f.read>>) => {
    assert.throws(() => confirmAgendaAppointment(s, "ada", "a".repeat(64), now));
    assert(confirmAgendaAppointment(s, "ada", seen.meeting!.token, now));
    assert(!confirmAgendaAppointment(s, "ada", seen.meeting!.token, now));
  });
  assert(!(await get()).meeting);
  const booked = await f.read();
  assert.equal(booked.residentPlans.appointments?.length, 1);
  const confirmed = agendaWeek(booked, "ada", now, false).confirmed![0]!;
  assert.equal(confirmed.activity, plan.activity);
  if (home) {
    const room = (s: typeof booked) => s.venues[0]!.zones!.find((z) => z.id === "community")!;
    const present = (s: typeof booked, m: number) =>
      villagePresence(s, m, new ZonedDate(new Date(date + "T12:00:00Z").getTime() + (m - 720) * 60000, "UTC")).get(
        "ada",
      )?.zoneId;
    const offered = (s: typeof booked) =>
      mailPlanningOptions(s, "ada", now)
        .places.find((v) => v.id === venueId)
        ?.zones.some((z) => z.id === "community");
    assert(offered(saved));
    assert(!evaluateZoneAccess(booked.venues[0]!, room(booked), "ada").allowed);
    assert.notEqual(present(saved, 720), "community");
    assert.notEqual(present(booked, 719), "community");
    assert.equal(present(booked, 720), "community");
    assert.equal(present(booked, 749), "community");
    assert.notEqual(present(booked, 750), "community");
    for (const policy of [
      { accompanied: true },
      { managerIds: ["other"], memberRoles: [], memberIds: ["player"] },
      { visitorHours: [] },
    ]) {
      const denied = structuredClone(saved);
      Object.assign(room(denied).access!, policy);
      assert(!scenePlanDestination(denied, undefined, plan, now));
      assert.throws(() => confirmAgendaAppointment(denied, "ada", seen.meeting!.token, now));
    }
    const at = new ZonedDate(date + "T12:04:00Z", "UTC");
    const venue = booked.venues[0]!;
    const scene = {
      id: "home",
      placeId: venue.id,
      zoneId: "community",
      activeIds: ["ada"],
      startedAt: at.toISOString(),
      sceneAttendance: captureSceneAttendance(booked, venue.id, at),
    } as any;
    const readset = { setupAt: booked.setupAt, source: { seed: booked.seed, scene, actors: [] } } as any;
    assert(scene.sceneAttendance.occupants.some((row: any) => row.characterId === "ada" && row.zoneId === "community"));
    assert.deepEqual(accessExits(scene, booked, venue), []);
    assert(sceneAudienceMatches(booked, scene, readset, at));
    assert(!sceneAudienceMatches(booked, scene, readset, new ZonedDate(date + "T12:30:00Z", "UTC")));
    const denied = structuredClone(booked);
    denied.venues[0]!.access!.visitDenials.push({ sceneId: "home", zoneId: "community", visitorId: "ada" } as any);
    assert(!sceneAudienceMatches(denied, scene, readset, at));
    const shared = structuredClone(saved);
    shared.venues[0]!.residentIds = ["other"];
    room(shared).access!.inviterIds = ["player"];
    assert(!offered(shared));
    const fold = structuredClone(booked);
    fold.timeZone = "America/Los_Angeles";
    const time = { date: "2027-11-07", startMinute: 60, endMinute: 90 };
    Object.assign(fold.residentPlans.appointments![0]!.time, time);
    const booking = fold.villagers[0]!.agenda!.reservations!.find((r) => r.source === "appointment")!;
    Object.assign(booking, { dateKey: time.date, startMinute: 60, endMinute: 90 });
    const repeat = (hour: string) =>
      villagePresence(fold, 75, new ZonedDate(time.date + "T" + hour + ":15:00Z", fold.timeZone)).get("ada")?.zoneId;
    assert.equal(repeat("08"), "community");
    assert.notEqual(repeat("09"), "community");
    const banned = structuredClone(booked);
    banned.venues[0]!.access!.bans.push({ active: true, visitorId: "ada", zoneId: null } as any);
    assert(!offered(banned));
    assert.notEqual(present(banned, 720), "community");
    cancelAgendaAppointment(booked, "ada", confirmed.token, now);
    assert.notEqual(present(booked, 720), "community");
  }
  assert.equal(f.requests, 1);
}

await runCase("social-mail/romantic-interest", async () => {
  await checkPostedMeeting();
  await checkPostedMeeting(true);
  const f = await fixture();
  await f.send("ask-out", "I would love to take you on a date.");
  f.answer({
    content: JSON.stringify({
      incoming: {
        keep: [
          {
            id: "interest",
            for: ["ada"],
            owner: "ada",
            about: ["player"],
            class: "perspective",
            current: true,
            text: "PRIVATE: Ada feels the start of a crush.",
            relationship: true,
            source: ["letter", "self"],
            independent: true,
          },
        ],
      },
      reply: { text: "I’d love to." },
    }),
    finishReason: "stop",
  });
  const input = f.input();
  const result = await f.service.handler.generate(input);
  const saved = await f.apply(input, result);
  const profiles = continuityRelationships(saved, at);
  assert(saved.continuity.versions.some((v) => v.relationship && v.text.includes("crush")));
  assert(!JSON.stringify(profiles).includes("PRIVATE"));
  assert.equal(f.requests, 1);
});

await runCase("social-mail/neutral-visitor", async () => {
  const f = await fixture();
  await f.mutate((state: Awaited<ReturnType<typeof f.read>>) => {
    state.visitors = [{ ...state.villagers[0], firstMetAt: at, visitsEnabled: true, visitsRevision: "initial-visits" }];
    state.villagers = [];
  });
  const text = "Please stay away.";
  await f.send("letter-only", text);
  const invented = { kind: "invite", requestQuote: text, replyQuote: "I understand." };
  f.answer({
    content: JSON.stringify({ reply: { text: invented.replyQuote, visitPreference: invented } }),
    finishReason: "stop",
  });
  const input = f.input();
  const answer = (await f.service.handler.generate(input)) as PersonalMailResult;
  const saved = await f.apply(input, { ...answer, visitPreference: invented });
  assert.equal(saved.visitors?.[0].visitPreference, undefined);
  assert.equal(saved.mailbox.messages[input.incoming.id + ":reply"].text, invented.replyQuote);
  assert.equal(f.captured.length, 1);
});

await runCase("social-mail/visitor", async () => {
  const f = await fixture();
  await f.mutate((state: Awaited<ReturnType<typeof f.read>>) => {
    state.visitors = [{ ...state.villagers[0], visitsEnabled: true, visitsRevision: "initial-visits" }];
    state.villagers = [];
  });
  await assert.rejects(f.send("unmet"), /someone you've met/);
  assert.equal(f.queued.length, 0);
  await f.mutate((state: Awaited<ReturnType<typeof f.read>>) => {
    state.visitors![0].firstMetAt = at;
  });
  const requestQuote = "Would you come visit?";
  const replyQuote = "I'd love to come by if I can.";
  await f.send("visit", requestQuote, "invite");
  assert.equal((await f.read()).visitors?.[0].visitPreference?.kind, "invite");
  await assert.rejects(f.send("visit", requestQuote, "space"), /request ID/);
  f.answer({
    content: JSON.stringify({
      incoming: {
        keep: [
          {
            id: "interest",
            for: ["ada"],
            owner: "ada",
            about: ["player"],
            class: "perspective",
            current: true,
            text: "Ada feels the start of a crush.",
            relationship: true,
            source: ["letter", "self"],
            independent: true,
          },
        ],
      },
      reply: {
        text: replyQuote,
        visitPreference: { kind: "space", requestQuote, replyQuote },
        requires: ["shared-invitation"],
        keep: [
          {
            id: "shared-invitation",
            for: ["ada", "player"],
            owner: "ada",
            about: ["player"],
            class: "perspective",
            current: true,
            text: replyQuote,
            source: ["letter", "self"],
          },
        ],
      },
    }),
    finishReason: "stop",
  });
  const input = f.input();
  assert.equal(input.visitor, "initial-visits");
  const result = await f.service.handler.generate(input);
  const saved = await f.apply(input, result);
  assert.equal(saved.visitors?.[0].visitPreference?.kind, "invite");
  const delivered = saved.mailbox.messages[input.incoming.id + ":reply"];
  assert.equal(delivered.text, replyQuote);
  assert.equal(delivered.readAt, undefined);
  assert(saved.continuity.versions.some((v) => v.relationship));
  assert.deepEqual(await f.apply(input, result), saved, "recovery cannot extend the invitation");
  const writerVersion = saved.continuity.versions.find((entry) => entry.text === replyQuote)!;
  assert(
    writerVersion.sources.some(
      (proof) => proof.kind === "written" && proof.actorId === "ada" && proof.excerpt === replyQuote,
    ),
  );
  const heads = (state: typeof saved) =>
    Object.values(state.continuity.records.find(({ id }) => id === writerVersion.rootId)!.heads);
  assert(!heads(saved).some(({ holder }) => holder.kind === "actor" && holder.id === "player"));
  const replySummary = (await f.service.readMailbox({ scope: f.scope })).letters.find(
    ({ message }) => message.id === delivered.id,
  )!;
  await f.service.readLetter(replySummary.thread.id, delivered.id, f.scope, replySummary.message.token);
  const read = await f.read();
  const playerHead = heads(read).find(({ holder }) => holder.kind === "actor" && holder.id === "player")!;
  const playerVersion = read.continuity.versions.find(({ id }) => id === playerHead.versionId)!;
  assert(!playerVersion.sources.some((proof) => proof.kind === "self"));
  assert(playerVersion.sources.some((proof) => proof.kind === "written" && proof.excerpt === replyQuote));
  const distanceRequest = "Please give me a week to myself.";
  const distanceReply = "I will stay away this week.";
  await f.send("misplaced-preference", distanceRequest);
  f.answer({
    content: JSON.stringify({
      reply: { text: distanceReply },
      replyVisitPreference: { kind: "invite", requestQuote: distanceRequest, replyQuote: distanceReply },
    }),
    finishReason: "stop",
  });
  const next = f.input(1);
  const recoveredLetter = (await f.service.handler.generate(next)) as PersonalMailResult;
  assert.equal(recoveredLetter.replyText, distanceReply);
  assert.equal(next.incoming.visitRequest, undefined);
  const invalid = await f.apply(next, recoveredLetter);
  assert.deepEqual(invalid.visitors?.[0].visitPreference, saved.visitors?.[0].visitPreference);
  await f.send("a-newer-choice", distanceRequest, "space");
  f.answer({
    content: JSON.stringify({
      reply: { text: distanceReply },
      replyVisitPreference: { kind: "space", requestQuote: distanceRequest, replyQuote: distanceReply },
    }),
    finishReason: "stop",
  });
  const verifiedInput = f.input(2);
  const verifiedReply = (await f.service.handler.generate(verifiedInput)) as PersonalMailResult;
  assert.equal(verifiedInput.incoming.visitRequest, "space");
  assert.equal(f.captured.length, 3);
  const latest = await f.apply(verifiedInput, verifiedReply);
  assert.equal(latest.visitors?.[0].visitPreference?.kind, "space");
  const roster = createResidentRoster({
    readVillageState: f.read,
    mutateVillageState: f.mutate,
    findVillagerCard: async () => null,
    queueVillagerAgenda: async () => {},
    retireBackgroundResident: () => {},
  });
  await roster.addVillager("ada", undefined, undefined, { kind: "visitor", scope: f.scope });
  const promoted = await f.read();
  assert.equal(promoted.visitors?.length, 0);
  assert.equal(promoted.villagers[0].incarnation, input.incarnation);
  assert.equal(promoted.startingHistory.reviewed.ada, input.incarnation);
  assert(promoted.continuity.versions.some((v) => v.relationship));
  assert.deepEqual(promoted.mailbox, latest.mailbox);
  assert.equal((await f.service.readMailbox({ scope: f.scope })).letters[0].thread.residentName, "Ada");
  assert.equal(f.requests, 3);
});

await runCase("social-mail/one-request", async () => {
  const f = await fixture(),
    sent = await f.send(),
    input = f.input();
  assert.equal(f.requests, 0);
  assert.equal(input.incoming.text, "  I appreciated your café garden. 🌼\n  ");
  const letterText = "Ada walks each morning. The new route (looks promising!) runs by the garden.";
  f.answer({
    content: JSON.stringify({
      reply: {
        text: letterText,
        keep: [{ for: ["ada", "player"], class: "information", source: ["letter"] }],
      },
    }),
    finishReason: "stop",
  });
  const result = (await f.service.handler.generate(input)) as PersonalMailResult;
  assert.equal(f.requests, 1);
  const prompt = JSON.stringify(f.captured[0].messages);
  assert.match(prompt, /give for and source and omit text/u);
  for (const field of [
    "system",
    "description",
    "personality",
    "backstory",
    "appearance",
    "scenario",
    "example",
    "post-history",
  ])
    assert(prompt.includes("Authored " + field + " sentinel"), field);
  assert(!Object.hasOwn(f.captured[0].options, "reasoningEffort"), "retain the user's model settings");
  await f.apply(input, result);
  const inbox = await f.service.readMailbox({ scope: f.scope });
  assert.equal(inbox.total, 1);
  const reply = inbox.letters[0],
    token = reply.message.token;
  assert.equal(
    (await f.service.getLetter(reply.thread.id, reply.message.id, f.scope, token)).message.text,
    "",
    "unread body waits for successful reading",
  );
  await f.service.readLetter(reply.thread.id, reply.message.id, f.scope, token);
  const opened = await f.service.getLetter(reply.thread.id, reply.message.id, f.scope, token);
  assert.equal(opened.message.text, letterText);
  assert(opened.message.read);
  const state = await f.read();
  assert.equal(state.episodes.records.length, 4);
  assert(state.episodes.records.every((row) => !row.sceneId && !row.segments.length));
  assert(state.continuity.versions.some(({ text }: { text: string }) => text === letterText));
  await f.service.readLetter(reply.thread.id, reply.message.id, f.scope, token);
  await f.apply(input, result);
  assert.deepEqual(await f.read(), state, "lost acknowledgement adds no learning, source or reply");
  assert.deepEqual(await f.send(), sent);
  assert.equal(f.requests, 1);
});

await runCase("social-mail/independent-reply-and-quoted-words", async () => {
  const f = await fixture();
  await f.send();
  assert.deepEqual((await f.service.readMailbox()).pendingCorrespondents, ["ada"]);
  const text = 'I called it "dusk" once. I want to walk at dusk.';
  const raw = JSON.stringify({
    reply: {
      text,
      keep: [
        {
          id: "feeling",
          class: "perspective",
          owner: "ada",
          for: ["ada"],
          about: ["player"],
          relationship: true,
          current: true,
          source: ["self", "letter"],
          text: "I trust the player.",
        },
        {
          class: "desire",
          owner: "ada",
          for: ["ada"],
          about: ["player"],
          source: ["letter"],
          text: "I want to walk at dusk.",
        },
      ],
    },
  });
  const content = raw.replace(JSON.stringify(text), '"' + text + '"');
  f.answer({ content, finishReason: "stop" });
  const input = f.input();
  const result = await f.service.handler.generate(input);
  const saved = await f.apply(input, result);
  assert.equal((await f.service.readMailbox()).letters.length, 1);
  assert.deepEqual((await f.service.readMailbox()).pendingCorrespondents, []);
  assert.equal(saved.mailbox.messages[input.incoming.id + ":reply"].text, text);
  assert(saved.episodes.records.some((e: any) => e.rejectedEffects?.some((r: any) => r.id === "feeling")));
  assert(saved.continuity.versions.some((v) => v.class === "desire" && v.text.includes("I want to walk at dusk.")));
  assert.equal(f.requests, 1);
});

await runCase("social-mail/saved-recovery", async () => {
  const f = await fixture();
  await f.send();
  const input = f.input(),
    result = await f.service.handler.generate(input),
    before = await f.read();
  f.failPages(true);
  await assert.rejects(f.apply(input, result), /injected page failure/);
  assert.deepEqual(await f.read(), before, "failed publication exposes no source/reply/partial keeps");
  f.failPages(false);
  await f.apply(input, result);
  assert.equal(f.requests, 1, "saved-response application has no model work");
  const { messages: _messages, options } = f.captured[0];
  const recovered = f.service.handler.recoverSavedResult!(input, [
    {
      key: options.checkpointId,
      fingerprint: "exact",
      status: "completed",
      response: {
        content: JSON.stringify({ reply: { text: "Thank you. I enjoyed the garden too." } }),
        finishReason: "stop",
      },
    },
  ] as any);
  assert.deepEqual(recovered, result);
  for (const [content, cause] of [
    ['{"reply":{"text":"A "phrase" here.","meet":true,"meet":false}}', "invalid_json"],
    ['{"reply":{"text":"A "phrase" here.","keep":[{"text":"A "phrase" here."}]}}', "invalid_json"],
    ['{"reply":{"text":"A "phrase" here.",}}', "invalid_json"],
    ['{"reply":{"text":"Yes"},"meet":true}', "invalid_reply"],
    ['{"reply":{"text":"Yes"},"meet":true}}', "invalid_json"],
  ]) {
    assert.throws(
      () =>
        f.service.handler.recoverSavedResult!(input, [
          {
            key: options.checkpointId,
            fingerprint: "exact",
            status: "completed",
            response: { content, finishReason: "stop" },
          },
        ] as any),
      (err: any) => err.failure?.cause === cause,
    );
  }
  assert.equal(f.requests, 1);
  assert.equal(
    f.service.handler.recoverSavedResult!(input, [
      { key: "unrelated", status: "completed", response: { content: "{}" } },
    ] as any),
    undefined,
  );
  const inbox = await f.service.readMailbox(),
    reply = inbox.letters[0];
  f.failPages(true);
  await assert.rejects(
    f.service.readLetter(reply.thread.id, reply.message.id, f.scope, reply.message.token),
    /injected page failure/,
  );
  assert.equal(
    (await f.service.getLetter(reply.thread.id, reply.message.id, f.scope, reply.message.token)).message.text,
    "",
  );
  f.failPages(false);
  await f.service.readLetter(reply.thread.id, reply.message.id, f.scope, reply.message.token);
  assert.equal(f.requests, 1);
});

await runCase("social-mail/authority", async () => {
  const f = await fixture(),
    sent = await f.send(),
    input = f.input(),
    result = await f.service.handler.generate(input);
  await assert.rejects(f.send("original", "different original"), /request ID/);
  await assert.rejects(
    f.service.send(
      { scope: f.scope, residentId: "ada", requestId: "original", text: input.incoming.text },
      "personal:other",
    ),
    /recipient/,
  );
  const before = await f.read();
  await assert.rejects(f.apply(input, { ...(result as object), replyText: 5 }));
  assert.deepEqual(await f.read(), before, "malformed saved result fails before mutation");
  await f.mutate((state: any) => {
    state.villagers[0].incarnation = "replacement";
    state.startingHistory.reviewed = {};
  });
  assert.throws(
    () =>
      f.service.handler.valid(
        { ...before, villagers: [{ ...before.villagers[0], incarnation: "replacement" }] },
        input,
      ),
    /correspondent changed/,
  );
  await assert.rejects(f.apply(input, result), /correspondent changed/);
  assert.equal((await f.read()).mailbox.messages[sent.messageId].status, "pending");
  const accepted = await fixture(),
    acceptedSent = await accepted.send(),
    savedInput = accepted.input();
  await accepted.apply(savedInput, await accepted.service.handler.generate(savedInput));
  await accepted.mutate((state: any) => {
    state.villagers = [];
    state.startingHistory.reviewed = {};
    state.formerLetterFonts = { ada: "caveat" };
  });
  assert.deepEqual(
    await accepted.send(),
    acceptedSent,
    "exact accepted send replay precedes current-resident/readiness gates",
  );
  await accepted.mutate((state: any) => {
    state.setupAt = "2026-11-10T00:00:00.000Z";
  });
  await assert.rejects(
    accepted.service.send({ scope: accepted.scope, residentId: "ada", requestId: "other", text: "Hello" }),
    /Village changed/,
  );
  assert.equal(f.requests, 1);
});

await runCase("social-mail/admission", async () => {
  const f = await fixture();
  f.failAdmission(true);
  await assert.rejects(f.send(), /admission failure/);
  const state = await f.read(),
    source = Object.values(state.mailbox.messages)[0];
  assert.equal(source.text, "  I appreciated your café garden. 🌼\n  ");
  assert(source.admissionFailed);
  const recovery = (await f.service.readMailbox()).recovery[0];
  f.failAdmission(false);
  await f.service.retry(recovery.threadId, source.id, "admit-again", f.scope, recovery.token);
  assert.equal(f.queued.length, 1);
  const job = {
    id: "job",
    instanceId: "00000000-0000-4000-8000-000000000000",
    kind: "personal-mail",
    subjectId: source.id,
    status: "failed",
    attempt: 3,
    updatedAt: at,
  } as BackgroundSummary;
  f.jobs.push(job);
  await f.service.retry(recovery.threadId, source.id, "saved-retry", f.scope, recovery.token);
  assert.deepEqual(f.retries, [[job.id, 3, "saved-retry", job.instanceId]]);
  // Recoverable replies and uncertain sends can only use recovery.
  assert(!(await f.service.getLetter(recovery.threadId, source.id, f.scope, recovery.token)).stopToken);
  job.canStopMail = true;
  const stop = (await f.service.getLetter(recovery.threadId, source.id, f.scope, recovery.token)).stopToken!;
  assert(stop);
  const cancel = (token: string) =>
    f.service.retry(recovery.threadId, source.id, "stop-mail", f.scope, recovery.token, token);
  job.status = "running";
  await assert.rejects(cancel(stop));
  await assert.rejects(
    f.service.retry(recovery.threadId, source.id, "busy-retry", f.scope, recovery.token),
    /already being processed/,
  );
  job.status = "failed";
  job.attempt++;
  await assert.rejects(cancel(stop));
  await assert.rejects(f.send("new-letter"), /pending letter/);
  await cancel((await f.service.getLetter(recovery.threadId, source.id, f.scope, recovery.token)).stopToken!);
  const cancelled = (await f.read()).mailbox.messages[source.id];
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.text, source.text);
  await assert.rejects(f.send(), /stopped this delivery/);
  await f.send("new-letter");
  assert.equal(f.queued.length, 2);
  assert.equal(f.requests, 0);
});

await runCase("social-mail/fail-before-spend", async () => {
  const f = await fixture();
  await f.send();
  const input = f.input(),
    wrongActors = structuredClone(input),
    wrongTime = structuredClone(input);
  wrongActors.capture.actors[1] = { id: "leo", incarnation: "one" };
  wrongTime.capture.at = "2026-11-01T00:00:00.000Z";
  await assert.rejects(f.service.handler.generate(wrongActors));
  await assert.rejects(f.service.handler.generate(wrongTime));
  assert.equal(f.requests, 0, "impossible frozen correspondents/timing fail before purchase");
  f.failFit(true);
  await assert.rejects(f.service.handler.generate(f.input()), /does not fit/);
  assert.equal(f.requests, 0);
  f.failFit(false);
  f.answer({ content: "{}", finishReason: "length" });
  await assert.rejects(f.service.handler.generate(f.input()), /output limit/);
  assert.equal(f.requests, 1);
  const eligible = {
    id: "job",
    instanceId: "00000000-0000-4000-8000-000000000000",
    seed: "mail",
    kind: "agenda",
    subjectId: "ada",
    status: "failed",
    requests: 1,
    hasResult: false,
    failedStep: 0,
    failure: { cause: "invalid_json" },
    steps: [{ fingerprint: "one", status: "completed", response: { content: "{}" }, timing: { outcome: "complete" } }],
  } as Job;
  assert.equal(canAutomaticallyRetryBackgroundJob(eligible), true, "control has otherwise sufficient retry evidence");
  assert.equal(
    canAutomaticallyRetryBackgroundJob({ ...eligible, kind: "personal-mail" }),
    false,
    "mail requires deliberate retry",
  );
});

await runCase("social-mail/background-recovery", async () => {
  const f = await fixture();
  await f.send();
  let mailReads = 0;
  const worker = createBackgroundWork({
    villagesDocuments: () => f.documents,
    villagesLogger: () => ({ warn() {}, info() {}, error() {} }),
    readVillageAuthority: (options: any) => {
      if (options?.memories === true) mailReads++;
      return f.repository.readAuthority(options);
    },
    mutateVillageAuthority: (update: any, options: any) => {
      assert.equal(options.memories, true);
      return f.repository.mutateAuthority(update, options);
    },
    readVillageState: () => {
      throw Error("mail jobs require raw authority");
    },
    mutateVillageState: () => {
      throw Error("mail jobs require raw publication");
    },
    withUsagePurpose: (_purpose: string, work: any) => work(),
    measurePipeline: (_name: string, _facts: unknown, work: any) => work(),
    runtimeDebug() {},
    backgroundCalls: f.background.backgroundCalls,
    withCurrentJobWrite: (work: any) => f.repository.withAuthorityLock(work),
    handlers: [["personal-mail", f.service.handler]],
  } as any);
  f.failPages(true);
  await worker.queueBackgroundJob(f.queued[0]);
  await worker.settleBackgroundWork();
  const failed = (await worker.backgroundWorkSummaries())[0];
  assert.equal(failed.status, "failed");
  assert.equal(failed.requests, 1);
  assert.equal(f.requests, 1);
  const saved = [...f.rows.values()].find((row) => row.kind === "background-work");
  assert(saved.data.hasResult, "the real background runner retains its result before native page failure");
  assert.equal((await f.read()).mailbox.messages[f.input().incoming.id].status, "pending");
  f.failPages(false);
  const previous = structuredClone(saved.data),
    input = f.input(),
    result = await f.service.handler.recoverSavedResult!(input, [
      {
        key: f.captured[0].options.checkpointId,
        fingerprint: "original",
        status: "completed",
        response: {
          content: JSON.stringify({ reply: { text: "Thank you. I enjoyed the garden too." } }),
          finishReason: "stop",
        },
      },
    ] as any);
  saved.data.status = "queued";
  const source = {
    slot: saved.id,
    id: saved.data.id,
    instanceId: saved.data.instanceId,
    attempt: saved.data.attempt,
    owner: saved.data.owner,
  };
  f.beforePage(() => {
    saved.data.owner = "new-activation";
    saved.revision++;
  });
  await assert.rejects(
    f.repository.mutateAuthority(
      (state) => {
        f.service.handler.apply(state, input, result, { retrying: true });
      },
      { memories: true, sourceJobs: [source] },
    ),
    /source job changed before publication/,
  );
  assert.equal(
    (await f.read()).mailbox.messages[input.incoming.id].status,
    "pending",
    "a worker replaced during page writes cannot publish its candidate",
  );
  saved.data = previous;
  saved.revision++;
  await worker.retryBackgroundJob(failed.id, failed.attempt, "recover-saved", failed.instanceId);
  await worker.settleBackgroundWork();
  const done = (await worker.backgroundWorkSummaries())[0];
  assert.equal(done.status, "completed", done.error);
  assert.equal(done.requests, 1);
  assert.equal(f.requests, 1);
  assert(mailReads > 0, "the actual mail job loads common continuity and native mailbox");
  assert.equal((await f.read()).mailbox.messages[f.input().incoming.id + ":reply"].status, "delivered");
});
