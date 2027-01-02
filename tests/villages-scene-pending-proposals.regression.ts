// Test cases: scene-proposals/sharing, scene-proposals/gesture-before-cue, scene-proposals/planning, scene-proposals/continued-invitation, scene-proposals/room-offer, scene-proposals/counter
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { runCase } from "../scripts/test-cases.mjs";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { captureSceneAttendance } from "../packages/villages/src/server/domain/rules/scene-attendance.js";
import {
  sceneAppointmentChoices,
  sceneAgendaContext,
  suggestedPlanning,
  scenePlanningContext,
  confirmAgendaAppointment,
  agendaWeek,
  playerAgenda,
  repairSceneAppointment,
} from "../packages/villages/src/server/domain/rules/agenda-overview.js";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { repairSceneLine } from "../packages/villages/src/server/domain/rules/scene-line-repair.js";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { venue as residence } from "./fixtures/villages-resident-world.fixture.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";

// The packaged fixture uses UTC. Keep native Date getters aligned under node:test mock timers.
process.env.TZ = "UTC";

const terms = {
  characterId: "mara",
  activity: "Mind the counter",
  zoneId: "common",
  accessZoneIds: ["common"],
  days: ["Friday" as const],
  startMinute: 540,
  endMinute: 600,
};
import { agendaFixture } from "./helpers/agenda.fixture.js";
function checkWithdrawal(state: Parameters<typeof playerAgenda>[0], meetingTime: Date, bookingId: string) {
  const during = playerAgenda(state, meetingTime).days[0]!.entries;
  // The resident wrote a withdrawal, but the player has not read it yet.
  const unread = structuredClone(state);
  const booking = unread.residentPlans.appointments!.find((a) => a.id === bookingId)!;
  const live = unread.continuity.records.find((r) => r.id === bookingId)!.offer!;
  live.events.push({ id: "unread", act: "withdraw", by: "mara", sources: [] });
  booking.cancelled = true;
  assert.deepEqual(playerAgenda(unread, meetingTime).days[0].entries, during);
  for (const version of unread.continuity.versions)
    if (version.offerEvents?.some((id) => live.events.some((e) => e.id === id))) version.offerEvents.push("unread");
  const after = playerAgenda(unread, meetingTime).days[0]!.entries;
  assert(after.some((e) => e.source === "cancelled" && e.activity === booking.activity));
  return after;
}
async function fixture(outings = false) {
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      world.spontaneousEvents = false;
      if (outings) {
        const mill = world.venues[0]!;
        mill.category = "Grain mill";
        mill.zones!.find((z) => z.id === "common")!.access!.mode = "public";
        world.villagers[0]!.agenda = agendaFixture({
          generatedAt: new Date().toISOString(),
          day: [
            {
              startMinute: 0,
              endMinute: 720,
              activity: "At the mill",
              venueId: "mill",
              zoneId: "common",
              flexible: true,
              purpose: "ordinary",
            },
            {
              startMinute: 720,
              endMinute: 780,
              activity: "Hidden household errand",
              venueId: "",
              purpose: "ordinary",
              flexible: true,
            },
            {
              startMinute: 780,
              endMinute: 900,
              activity: "Carve a weather vane",
              venueId: "mill",
              zoneId: "common",
              flexible: true,
              purpose: "ordinary",
            },
            {
              startMinute: 900,
              endMinute: 1440,
              activity: "Sleeping",
              venueId: "",
              restKind: "sleep",
              purpose: "rest",
              essential: true,
            },
          ],
        });
      }
      world.venues[0].access!.managerIds = ["player"];
      const home = residence("guesthouse", "residence");
      for (const zone of home.zones!) zone.description ||= "A clean place to rest.";
      home.residentIds = [];
      home.access!.managerIds = ["player"];
      world.venues.push(home);
    },
  });
  const repo = createVillageRepository(() => host.documents as never);
  const world = () => repo.readAuthority({ memories: true });
  const post = (path: string, payload: object) =>
    host.app.inject({ method: "POST", url: "/api/villages" + path, payload });
  let publicPrefix: unknown;
  async function send(
    input: string,
    reply: string | ((prompt: string) => string),
    expected: string[],
    excluded: string[] = [],
    success = true,
    during?: () => Promise<void>,
    privateInput = false,
    plan?: import("../packages/villages/src/shared/contracts/agenda.js").ScenePlan,
    offer?: { terms: string },
  ) {
    let calls = 0;
    let prompt = "";
    host.model.chatComplete = async (messages) => {
      calls++;
      if (input === "Would you like to compare maps?") {
        publicPrefix = messages.slice(0, 2);
        assert(messages.at(-2)!.content.endsWith(JSON.stringify(input)));
        assert(messages.at(-1)!.content.includes("Match the player"));
        assert(!messages.at(-1)!.content.includes("[plan]"));
      }
      if (input === "Tomorrow at noon?") {
        assert.deepEqual(messages.slice(0, 2), publicPrefix);
        assert.equal(messages.filter((m) => m.cacheBreakpoint).length, 2);
        assert(
          messages.findIndex((m) => m.content.includes("The player proposes this appointment")) >
            messages.findLastIndex((m) => m.cacheBreakpoint),
        );
        assert(!JSON.stringify(messages).includes("[memories]"));
      }
      prompt = messages.map((row) => row.content).join("\n");
      if (during) await during();
      return { content: typeof reply === "string" ? reply : reply(prompt), finishReason: "stop" };
    };
    const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(active.statusCode, 200, active.body);
    let token: string | undefined;
    if (offer) {
      const list = await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/offers" });
      assert.equal(list.statusCode, 200, list.body);
      const { offers, appointments } = list.json();
      const cards = [...offers, ...appointments].filter((row) => row.terms.includes(offer.terms));
      assert.equal(cards.length, 1, JSON.stringify({ terms: offer.terms, offers, appointments }));
      token = cards[0].token;
    }
    const response = await post("/rooms/turn", {
      sessionId: "browser",
      submissionId: randomUUID(),
      mode: "chat",
      ...(plan && { plan, targetId: plan.actorId }),
      ...(offer && { targetId: "mara", sceneAction: { kind: "offer", actorId: "mara", token } }),
      ...(offer || plan ? { message: input } : sceneChatDraft(privateInput ? input : '"' + input + '"')),
      expectedSceneRevision: host.scene().sceneRevision,
    });
    assert.equal(calls, 1, response.body.slice(0, 1200));
    for (const text of expected) assert(prompt.includes(text), "Missing fitted prompt evidence " + text);
    for (const text of excluded) assert(!prompt.includes(text), "Unexpected fitted entry " + text);
    if (success) {
      assert.equal(response.statusCode, 200, input + ": " + response.body.slice(0, 900));
      assert.deepEqual(host.scene().submissions.at(-1)!.acceptance.rejected, []);
      assert(host.scene().lines.every((row) => !row.content.includes("[proposal")));
    } else {
      assert(response.statusCode >= 400, "Invalid answer published: " + response.body.slice(0, 650));
      assert(!host.scene().lines.some((row) => row.content.includes("Shutters at sunrise")));
    }
    return response;
  }
  const discuss = (
    terms: string,
    input: string,
    reply: Parameters<typeof send>[1],
    expected: string[],
    excluded: string[] = [],
    success = true,
    during?: () => Promise<void>,
  ) => send(input, reply, expected, excluded, success, during, false, undefined, { terms });
  return { host, repo, world, send, discuss, post };
}
const mara = (words: string, choice?: string, terms?: unknown, keep?: unknown) =>
  JSON.stringify({ beats: [{ who: "mara", parts: [{ words, choice, terms, keep }] }] });
const menu = "Open resident proposals ";
await runCase("scene-proposals/room-offer", async () => {
  const { host, send, world } = await fixture();
  try {
    for (const [choice, fields] of [
      ["work", terms],
      ["residence.request", { venue: "guesthouse", zone: "common" }],
    ] as const) {
      await send("Would you like to discuss a change?", mara("Shutters at sunrise.", choice, fields), [], [], false);
    }
    const state = await world();
    assert(!state.venues[0].access!.workOffers?.length);
    assert(!state.residences.some((move) => move.agreement));
  } finally {
    await host.stop();
  }
});
await runCase("scene-proposals/sharing", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T10:00:00.000Z") });
  const { host, world, send } = await fixture(true);
  try {
    const entries = async () => playerAgenda(await world(), new Date()).days[0]!.entries;
    const restricted = await world();
    const room = restricted.venues[0]!.zones!.find((z) => z.id === "common")!;
    room.kind = "personal";
    assert.ok(
      scenePlanningContext(restricted, host.scene(), ["mara"], new Date())[0]!.shares.every((s) => s.available),
    );
    room.kind = "public";
    room.ownerId = "mara";
    assert.ok(
      scenePlanningContext(restricted, host.scene(), ["mara"], new Date())[0]!.shares.every((s) => s.available),
    );
    await send(
      "What are you up to?",
      "Mara: “I might carve something later.”",
      ["[share N]", "Carve a weather vane"],
      ["Hidden household errand"],
    );
    assert.equal((await entries()).length, 0);
    await send("What time?", "Mara: [share 1] “I’m free from one to two.”", []);
    assert.equal((await entries()).length, 0);
    await send("This afternoon?", "Mara: “My plan? [share 2].”", ["1:00 PM to 3:00 PM"]);
    assert.match(
      host.scene().lines.at(-1)!.content,
      /My plan\? Carve a weather vane at .* today from 1:00 PM to 3:00 PM\./u,
    );
    const entry = (await entries()).find((e) => e.source === "told")!;
    assert.equal(entry.venueId, "mill");
    const changed = await world();
    const changedRoom = changed.venues[0]!.zones!.find((z) => z.id === "common")!;
    changedRoom.kind = "restricted";
    const unavailable = playerAgenda(changed, new Date()).days[0]!.entries[0]!;
    assert.ok(unavailable.place && !unavailable.venueId);
    changedRoom.kind = "public";
    changedRoom.seen = false;
    assert.equal(playerAgenda(changed, new Date()).days[0]!.entries[0]!.venueId, undefined);
    assert.deepEqual(
      [entry.actorId, entry.startMinute, entry.endMinute, entry.activity],
      ["mara", 780, 900, "Carve a weather vane"],
    );
    const line = host.scene().lines.at(-1)!;
    assert(!line.content.includes("[share"));
    assert.equal(line.suggestsPlan, undefined);
    const saved = await world();
    assert.equal(saved.residentPlans.appointments?.length ?? 0, 0);
    repairSceneLine(
      saved,
      saved.episodes.records.at(-1)!.id + ":" + line.id,
      "Mara never gave an hour.",
      "correct-share",
      new Date().toISOString(),
    );
    assert.equal(playerAgenda(saved, new Date()).days[0]!.entries.length, 0);
    await send("Could I stop by?", "Mara: [plan] “I’m [share 1]. Tea?”", ["free today from 10:01 AM to 3:00 PM"]);
    const invitation = host.scene().lines.at(-1)!;
    assert.equal(invitation.content, "I’m free today from 10:01 AM to 3:00 PM. Tea?");
    assert.equal(suggestedPlanning(await world(), host.scene(), "mara")?.id, invitation.id);
    assert.equal((await world()).residentPlans.appointments?.length ?? 0, 0);
    const free = (await entries()).find((e) => e.source === "free")!;
    assert.deepEqual([free.startMinute, free.endMinute], [601, 900]);
    assert(!free.venueId && !free.place);
    assert.equal((await entries()).length, 2);
    await send("And later?", "Mara: [share 99] “I haven’t decided.”", []);
    assert.equal((await entries()).length, 2);
    assert(!host.scene().lines.some((l) => l.content.includes("[share")));
    const plan = {
      actorId: "mara",
      activity: "Private lunch",
      time: { date: "2026-11-10", startMinute: 720, endMinute: 750, venueId: "mill", zoneId: "common" },
    };
    await send("Lunch with me?", "[accept] See you there.", [], [], true, undefined, false, plan);
    const booked = await world();
    const [meeting] = sceneAppointmentChoices(booked, host.scene(), new Date());
    assert(meeting);
    confirmAgendaAppointment(booked, "mara", meeting.token, new Date());
    const known = playerAgenda(booked, new Date()).days[0]!.entries;
    assert(known.some((e) => e.source === "agreed"));
    assert.deepEqual(
      known.filter((e) => e.source === "free").map((e) => [e.startMinute, e.endMinute]),
      [
        [601, 720],
        [750, 900],
      ],
    );
    const choices = sceneAgendaContext(
      booked,
      [{ characterId: "mara", doing: "Waiting" }],
      new Date("2026-11-10T12:10:00Z"),
      "mill",
      [{ id: "mill", zones: [{ id: "common" }] }],
    );
    assert(!choices.agendaOptions.some((e) => e.activity === plan.activity));
    const read = checkWithdrawal(booked, new Date(), known.find((e) => e.source === "agreed")!.action!.id);
    assert.deepEqual(
      read.filter((e) => e.source === "free").map((e) => [e.startMinute, e.endMinute]),
      [[601, 900]],
    );
  } finally {
    await host.stop();
    mock.timers.reset();
  }
});
await runCase("scene-proposals/gesture-before-cue", async () => {
  const { host, world, send } = await fixture();
  try {
    const first = '"I found the map." *She unfolds it.*';
    const question = '"Want to meet later?"';
    const visible = first + " " + question;
    await send("Any news?", "Mara: " + first + " [plan] " + question, ["Mara: [plan]"]);
    const state = await world();
    const episode = state.episodes.records.at(-1)!;
    assert.deepEqual(
      episode.segments.map((s) => s.content),
      [visible],
    );
    assert(host.scene().lines.some((s) => s.content === visible));
    assert(!suggestedPlanning(state, host.scene(), "mara"));
    assert.equal(state.residentPlans.appointments?.length ?? 0, 0);
    for (const id of ["player", "mara"]) {
      const view = actorEpisodeView(episode, state.continuity, continuityActor(state, id)!, state.episodes);
      assert(view?.segments.some((s) => "text" in s && s.text === visible));
    }
    await send("Maybe.", "Mara waits.", [visible], ["[plan] " + question]);
  } finally {
    await host.stop();
  }
});
await runCase("scene-proposals/continued-invitation", async () => {
  const { host, world, send } = await fixture();
  try {
    const words = "“I got the maps.” She grins. “At last.”";
    const question = "“Want to meet later?”";
    const action = "Mara unfolds a map.";
    await send("Any news?", "Mara:smile\n\n" + action + "\n\nMara: " + words + " [plan] " + question, ["Mara: [plan]"]);
    const state = await world();
    const episode = state.episodes.records.at(-1)!;
    const invitation = suggestedPlanning(state, host.scene(), "mara")!;
    assert.equal(invitation.content, words + " " + question);
    assert.deepEqual(
      episode.segments.map((s) => s.content),
      ["smile", action, invitation.content],
    );
    assert(host.scene().lines.every((s) => !s.content.includes("[plan]") && !s.content.includes("Mara:smile")));
    for (const id of ["player", "mara"]) {
      const view = actorEpisodeView(episode, state.continuity, continuityActor(state, id)!, state.episodes);
      assert(view?.segments.some((s) => "text" in s && s.text === invitation.content));
    }
    assert.equal(state.residentPlans.appointments?.length ?? 0, 0);
    await send("Maybe.", "Mara nods.", [action, invitation.content], ["Mara:smile", " [plan] " + question]);
    await send("Another idea?", "[plan] Mara: “Tea next week?”", ["Mara: [plan]"]);
    const later = await world();
    const tea = suggestedPlanning(later, host.scene(), "mara")!;
    assert.equal(tea.content, "Tea next week?");
    assert.equal(later.residentPlans.appointments?.length ?? 0, 0);
    const last = later.episodes.records.at(-1)!;
    for (const id of ["player", "mara"]) {
      const view = actorEpisodeView(last, later.continuity, continuityActor(later, id)!, later.episodes);
      assert(view?.segments.some((s) => s.id === tea.id && "text" in s && s.text === tea.content));
    }
    await send("Let me think.", "Mara waits.", [tea.content], ["[plan] Mara:"]);
    await send("Perhaps later?", "Mara [plan]: “After the rain?”", ["Mara: [plan]"]);
    const rain = await world();
    assert.equal(suggestedPlanning(rain, host.scene(), "mara")?.content, "After the rain?");
    assert.equal(rain.residentPlans.appointments?.length ?? 0, 0);
    await send("I’ll check.", "Mara nods.", ["After the rain?"], ["Mara [plan]:"]);
  } finally {
    await host.stop();
  }
});
await runCase("scene-proposals/planning", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T10:00:00.000Z") });
  const { host, world, send, post } = await fixture();
  try {
    const plan = {
      actorId: "mara",
      activity: "Compare maps",
      time: { date: "2026-11-11", startMinute: 720, endMinute: 750, venueId: "mill", zoneId: "common" },
    };
    const options = await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/planning" });
    assert.equal(options.statusCode, 200, options.body);
    assert(options.json().residents.some((r: { id: string }) => r.id === "mara"));
    await send(
      "Would you like to compare maps?",
      "Mara: [plan] “Shall we meet tomorrow and spread them out?”",
      ["Mara: [plan]", '"confirmedAppointments":[]', "even with details open"],
      ["agendaDestinations", "Work proposers", "Native housing requests"],
    );
    assert.equal(agendaWeek(await world(), "mara", new Date(), false).pending?.length ?? 0, 0);
    const read = async (suffix: string) =>
      (await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/" + suffix })).json();
    assert(host.scene().lines.every((line) => !line.content.includes("[plan]")));
    assert.equal((await read("offers")).residents.find((x: { id: string }) => x.id === "mara").suggestsPlan, true);
    assert.equal((await read("planning?actorId=mara")).suggestions, undefined);
    assert.equal((await read("offers")).appointments.length, 0);
    const sample = await world();
    const invitation = suggestedPlanning(sample, host.scene(), "mara")!;
    const ep = sample.episodes.records.at(-1)!;
    for (const status of ["pending", "held", "abandoned"] as const) {
      const scene = structuredClone(host.scene());
      scene.submissions.push({
        ...scene.submissions.at(-1)!,
        id: "attempt",
        replyLineIds: [],
        acceptance: { status, rejected: [] },
      });
      assert.equal(suggestedPlanning(sample, scene, "mara")?.id, invitation.id);
    }
    assert(!JSON.stringify(ep).includes("[plan]"));
    assert.equal(invitation.content, "Shall we meet tomorrow and spread them out?");
    for (const id of ["player", "mara"]) {
      const view = actorEpisodeView(ep, sample.continuity, continuityActor(sample, id)!, sample.episodes);
      assert(
        view?.segments.some(
          (segment) => segment.id === invitation.id && "text" in segment && segment.text === invitation.content,
        ),
      );
    }
    const agenda = sample.villagers[0].agenda!;
    const room = sample.venues[0].zones!.find((z) => z.id === "common")!;
    room.access!.visitorHours = [{ days: ["Wednesday"], start: "07:00", end: "16:00" }];
    agenda.reservations = [
      {
        source: "work",
        id: "mill-shift",
        dateKey: plan.time.date,
        startMinute: 420,
        endMinute: 960,
        venueId: "mill",
        zoneId: room.id,
        activity: "Secret work description",
        replaces: "routine",
      },
    ];
    const { opening, text: hours } = scenePlanningContext(sample, host.scene(), ["mara"], new Date())[0];
    assert.match(hours, /Wed work 07:00–16:00/);
    assert.match(opening, /Public hours here: Wed 07:00–16:00/);
    assert(!hours.includes("Secret work description"));
    Object.assign(agenda, { calendarVersion: 1, personalizationPending: true });
    assert(!scenePlanningContext(sample, host.scene(), ["mara"], new Date())[0].text.includes(" free "));
    repairSceneLine(
      sample,
      ep.id + ":" + invitation.id,
      "Mara was reading aloud.",
      "correct-invitation",
      new Date().toISOString(),
    );
    assert.equal(suggestedPlanning(sample, host.scene(), "mara"), undefined);
    await send(
      "Sounds good.",
      "Mara: “Bring your compass.”",
      ["Suggested, not booked.", '"confirmedAppointments":[]', "Shall we meet tomorrow and spread them out?"],
      ["[plan] “Shall"],
    );
    assert.equal((await read("offers")).residents[0].suggestsPlan, undefined);
    assert((await read("planning")).residents.some((r: { id: string }) => r.id === "mara"));
    assert(
      host.scene().lines.some((l) => l.id === invitation.id && l.content === invitation.content && l.suggestsPlan),
    );
    assert.equal((await read("offers")).appointments.length, 0);
    await send("I'd like to see you.", "Mara: [plan] “How about three?”", []);
    assert.equal((await read("offers")).residents[0].suggestsPlan, true);
    await send(
      "Actually, no. I need some time on my own. Please don't wait for me.",
      "Mara: “Fair enough. No waiting.”",
      ["Suggested, not booked."],
    );
    assert.equal((await read("offers")).residents[0].suggestsPlan, undefined);
    await send(
      "Where did you find this map?",
      "Mara: “The attic.”",
      ["Please don't wait for me.", "How about three?"],
      ["Suggested, not booked."],
    );
    await send("Did we settle on a time?", "Mara: “I suggested three. Would that work?”", [
      "How about three?",
      "Where did you find this map?",
      "No current booking shared here",
      "until both accept it",
    ]);
    assert.equal((await read("offers")).appointments.length, 0);
    assert.equal((await world()).residentPlans.appointments?.length ?? 0, 0);
    await send(
      "Tomorrow at noon?",
      "[decline] I'd prefer to leave that open.",
      [
        "The player proposes this appointment",
        "[decline] = no",
        "First line: one bracketed decision",
        "[accept] = yes to those exact terms",
        '"date":"2026-11-11","from":"12:00","to":"12:30","place":"The Mill","zone":"Common"',
      ],
      [],
      true,
      undefined,
      false,
      plan,
    );
    assert.equal(agendaWeek(await world(), "mara", new Date(), false).pending?.length ?? 0, 0);
    assert.equal((await read("offers")).residents[0].suggestsPlan, undefined);
    await send("Noon?", "Maybe. [accept] I must check first.", [], [], true, undefined, false, plan);
    const mismatch = await send("Noon?", "[decline] I will be there.", [], [], true, undefined, false, plan);
    assert(
      mismatch
        .json()
        .recordEvents.some((row: { text: string }) => row.text === "No appointment to confirm. Nothing booked."),
    );
    assert(host.scene().lines.some((row) => row.content === "I will be there."));
    assert.equal(agendaWeek(await world(), "mara", new Date(), false).pending?.length ?? 0, 0);
    await send("Noon?", "[decline] Tomorrow might work.", [], [], true, undefined, false, plan);
    assert.equal(agendaWeek(await world(), "mara", new Date(), false).pending?.length ?? 0, 0);
    for (const ambiguous of [
      '"Noon works." You: I agree.',
      '"Noon," you say.',
      '"Noon" is written across the calendar.',
      '"Noon." Mara points to «Noon».',
      "\"Noon.\" Kit adds 'Good.'.",
    ]) {
      await send("Is noon any good?", ambiguous, [], [], true, undefined, false, plan);
      assert.equal(agendaWeek(await world(), "mara", new Date(), false).pending?.length ?? 0, 0);
    }
    const mixed = '"Jam." Mara laughs. "At noon?"';
    await send("Would noon work?", "[accept]\nThe clock chimes.\n\n" + mixed, [], [], true, undefined, false, plan);
    const exchange = (await world()).episodes.records.at(-1)!.segments;
    assert(exchange.some((line) => line.kind === "narration" && line.content === mixed && line.speakerId !== "mara"));
    const choices = sceneAppointmentChoices(await world(), host.scene(), new Date());
    assert.equal(choices.length, 1);
    assert.equal(choices[0].actorId, "mara");
    assert.match(
      scenePlanningContext(await world(), host.scene(), ["mara"], new Date())[0].text,
      /Awaiting player confirmation/,
    );
    const [offer] = agendaWeek(await world(), "mara", new Date(), false).pending ?? [];
    assert(offer);
    assert.deepEqual(offer.time, plan.time);
    assert.equal(offer.activity, plan.activity);
    const submitted = host.scene().submissions.at(-1)!;
    assert.deepEqual(submitted.plan, plan);
    assert.equal(choices[0].token, offer.token);
    const repaired = structuredClone(await world());
    const accepted = repaired.episodes.records.at(-1)!;
    assert.equal(accepted.segments.length, 2);
    repairSceneLine(
      repaired,
      accepted.id + ":" + accepted.segments[1].id,
      "Mara declined the invitation.",
      "correct-plan",
      new Date().toISOString(),
    );
    assert.equal(sceneAppointmentChoices(repaired, host.scene(), new Date()).length, 0);
    assert.throws(() => confirmAgendaAppointment(repaired, "mara", offer.token, new Date()), /changed/);

    assert.equal((await post("/agendas/mara/appointments", { token: offer.token + "0" })).statusCode >= 400, true);
    assert.equal(choices[0].name, "Mara");
    const status = await host.app.inject({
      method: "GET",
      url: "/api/villages/rooms/browser/operations/" + submitted.id,
    });
    assert.deepEqual(status.json().operation.submittedPlan, plan);
    assert.equal((await world()).residentPlans.appointments?.length ?? 0, 0);
    assert.equal((await post("/agendas/mara/appointments", { token: offer.token })).statusCode, 200);
    assert.equal((await world()).residentPlans.appointments?.length, 1);
    await send(
      "What did we arrange?",
      "Mara: “Next week, I think.”",
      [
        '"status":"upcoming"',
        '"when":"tomorrow 12:00',
        '"activity":"Compare maps"',
        "A booking does not prove attendance",
      ],
      ['"confirmedAppointments":[]', "No current booking shared here"],
    );
    mock.timers.setTime(Date.parse("2026-11-11T10:00:00.000Z"));
    await send("When was that again?", "Mara: “Today at noon.”", ['"when":"today 12:00', "Next week, I think."]);
    await send(
      "What about later?",
      "Let me check.",
      ['"when":"today 12:00', '"status":"upcoming"'],
      [],
      true,
      undefined,
      false,
      { ...plan, time: { ...plan.time, startMinute: 780, endMinute: 810 } },
    );
    mock.timers.setTime(Date.parse("2026-11-11T13:00:00.000Z"));
    await send("Did we go?", "Mara: “We planned to.”", [
      '"status":"slot ended"',
      '"confirmedAppointments":[]',
      "A booking does not prove attendance",
    ]);
    const fit = host.model.fitContext;
    host.model.fitContext = (messages, options) => {
      mock.timers.setTime(Date.parse("2026-11-12T10:00:00.000Z"));
      return fit(messages, options);
    };
    let dispatches = 0;
    host.model.chatComplete = async () => {
      dispatches++;
      throw Error("Expired proposal reached the model");
    };
    for (const mixed of [{ message: "OK", sayLength: 2 }, sceneChatDraft('"Tea later?"')]) {
      const response = await post("/rooms/turn", {
        sessionId: "browser",
        submissionId: randomUUID(),
        mode: "chat",
        targetId: "mara",
        plan,
        ...mixed,
        expectedSceneRevision: host.scene().sceneRevision,
      });
      const quoted = mixed.message.includes("Tea");
      assert.equal(response.statusCode, quoted ? 409 : 400, response.body);
      assert.match(response.body, quoted ? /appointment is unavailable/ : /Quote your words/);
    }
    const stale = await post("/rooms/turn", {
      sessionId: "browser",
      submissionId: randomUUID(),
      mode: "chat",
      targetId: "mara",
      message: "Tea later?",
      plan: { ...plan, time: { ...plan.time, startMinute: 780, endMinute: 810 } },
      expectedSceneRevision: host.scene().sceneRevision,
    });
    assert.equal(dispatches, 0);
    assert.match(stale.body, /appointment is unavailable/);
  } finally {
    await host.stop();
    mock.timers.reset();
  }
});

await runCase("scene-proposals/counter", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T10:00:00.000Z") });
  const { host, repo, world, send, discuss, post } = await fixture();
  const offers = async () =>
    (await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/offers" })).json().appointments;
  try {
    const schedule = { date: "2026-11-11", startMinute: 750, endMinute: 780, venueId: "mill", zoneId: "exterior" };
    const propose = (activity: string, startMinute: number) =>
      send("Could we meet tomorrow?", "[accept] I'd like that.", [], [], true, undefined, false, {
        actorId: "mara",
        activity,
        time: { ...schedule, startMinute, endMinute: startMinute + 30 },
      });
    await propose("Compare maps", 750);
    const next = await offers();
    assert.equal(next.length, 1);
    const response = await host.app.inject({ method: "GET", url: "/api/villages/agendas?player=true&inspect=true" });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(
      response.json(),
      playerAgenda(await world(), new Date()),
      "The player route never returns the private inspector",
    );
    const stale = structuredClone(await world());
    const proposed = stale.continuity.records.find((r) => r.id === next[0].id)!.offer!;
    proposed.events.push({ id: "unread", act: "withdraw", by: "mara", sources: [] });
    assert(playerAgenda(stale, new Date()).days[1].entries.some((e) => e.source === "invitation"));
    assert.throws(() => confirmAgendaAppointment(stale, "mara", next[0].token, new Date()), /changed/);
    await discuss(
      "Compare maps",
      "A little later?",
      mara("Half past would suit me.", "proposal 1 counter", { startMinute: 780 }),
      ["already signed"],
      [],
      false,
    );
    assert.equal((await offers())[0].token, next[0].token);
    await discuss(
      "Compare maps",
      "Remind me which time you meant?",
      mara("Half past, by the door.", "proposal 1 present"),
      ["already signed"],
    );
    assert.equal((await post("/agendas/mara/appointments", { token: next[0].token })).statusCode, 200);
    assert.equal((await offers()).length, 0);
    assert.equal((await world()).residentPlans.appointments?.length, 1);
    await send("What would you like to talk about?", "Mara says, “Those pencil marks in the margins.”", [], [menu]);
    await propose("Tea", 840);
    const [tea] = await offers();
    assert(tea);
    await discuss(
      "Tea",
      "Shall we keep tea too?",
      mara("I had better leave that afternoon free.", "proposal 1 withdraw"),
      ["already signed"],
    );
    assert.equal((await post("/agendas/mara/appointments", { token: tea.token })).statusCode, 409);
    assert.equal((await world()).residentPlans.appointments?.length, 1);
    const booked = (await world()).residentPlans.appointments![0]!;
    const attended = async () =>
      captureSceneAttendance(await world(), booked.time.venueId, new Date("2026-11-11T12:35:00Z")).occupants.some(
        (o) => o.characterId === "mara" && o.doing === "Compare maps",
      );
    assert(await attended());
    await discuss(
      "Compare maps",
      "Still on?",
      mara("Shutters at sunrise.", "proposal 1 withdraw"),
      ['"booking"'],
      [],
      false,
      async () => {
        await repo.mutateAuthority((state) => {
          repairSceneAppointment(
            state,
            booked.id,
            { activity: "Compare atlases", time: booked.time },
            new Date(Date.now() - 1).toISOString(),
            "changed-appointment",
          );
        });
      },
    );
    assert.equal(agendaWeek(await world(), "mara", new Date(), false).confirmed?.[0]?.activity, "Compare atlases");
    const meetingTime = new Date("2026-11-11T12:35:00Z");
    assert.deepEqual(
      playerAgenda(await world(), new Date()).days[0]!.entries,
      [],
      "Tomorrow's meeting stays on tomorrow's page",
    );
    const moved = structuredClone(await world());
    repairSceneAppointment(
      moved,
      booked.id,
      { activity: "Compare atlases", time: { ...schedule, date: "2026-11-10" } },
      new Date().toISOString(),
      "move-to-today",
    );
    assert.equal(playerAgenda(moved, new Date()).days[0]!.entries[0]?.activity, "Compare atlases");
    assert.deepEqual(playerAgenda(moved, meetingTime).days[0]!.entries, []);
    const during = playerAgenda(await world(), meetingTime).days[0]!.entries;
    assert.equal(during.length, 1);
    assert.equal(during[0].activity, "Compare atlases");
    assert.equal(during[0].source, "agreed");
    assert.equal(during[0].action?.id, booked.id);
    checkWithdrawal(await world(), meetingTime, booked.id);
    await discuss(
      "Compare atlases",
      "What about the atlases?",
      mara("I have to look after my sister.", "proposal 1 withdraw"),
      ['"booking"', "Compare atlases"],
    );
    const cancelled = await world();
    assert(!agendaWeek(cancelled, "mara", new Date(), false).confirmed?.length);
    assert.deepEqual(
      playerAgenda(cancelled, meetingTime).days[0]!.entries.map((e) => [e.source, e.activity, e.action]),
      [["cancelled", "Compare atlases", undefined]],
    );
    assert(cancelled.residentPlans.appointments?.find((a) => a.id === booked.id)?.cancelled);
    assert(
      !captureSceneAttendance(cancelled, booked.time.venueId, new Date("2026-11-11T12:35:00Z")).occupants.some(
        (o) => o.doing === "Compare atlases",
      ),
    );
    await send("How is your sister?", "Mara says, “Better this morning.”", [], ['"booking",']);
  } finally {
    await host.stop();
    mock.timers.reset();
  }
});
