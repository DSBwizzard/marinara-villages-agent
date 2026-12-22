// Test cases: scene-proposals/planning, scene-proposals/room-offer, scene-proposals/counter
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { runCase } from "../scripts/test-cases.mjs";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { captureSceneAttendance } from "../packages/villages/src/server/domain/rules/scene-attendance.js";
import {
  sceneAppointmentChoices,
  canAnswerAppointment,
  meetingHere,
  playerTimes,
  suggestedPlanning,
  scenePlanningContext,
  suggestedMeetingTimes,
  confirmAgendaAppointment,
  agendaWeek,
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
async function fixture() {
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      world.spontaneousEvents = false;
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
      if (input === "Would you like to compare maps?") publicPrefix = messages.slice(0, 2);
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
      ["Mara: [plan]"],
      ["agendaDestinations", "Work proposers", "Native housing requests"],
    );
    assert.equal(agendaWeek(await world(), "mara", new Date(), false).pending?.length ?? 0, 0);
    const read = async (suffix: string) =>
      (await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/" + suffix })).json();
    assert(host.scene().lines.every((line) => !line.content.includes("[plan]")));
    assert.equal((await read("offers")).residents.find((x: { id: string }) => x.id === "mara").suggestsPlan, true);
    assert((await read("planning?actorId=mara")).suggestions.length > 0);
    assert.equal((await read("offers")).appointments.length, 0);
    const sample = await world();
    const invitation = suggestedPlanning(sample, host.scene(), "mara")!;
    const ep = sample.episodes.records.at(-1)!;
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
    const places = (await read("planning?actorId=mara")).places;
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
    const hours = scenePlanningContext(sample, host.scene(), ["mara"], new Date())[0].text;
    assert.match(hours, /Wed work 07:00–16:00/);
    assert.match(hours, /Public hours here: Wed 07:00–16:00/);
    assert(!hours.includes("Secret work description"));
    assert.equal(
      suggestedMeetingTimes(sample, host.scene(), "mara", new Date(), places).find((t) => t.date === plan.time.date)
        ?.zoneId,
      "exterior",
    );
    Object.assign(agenda, { calendarVersion: 1, personalizationPending: true });
    assert.deepEqual(suggestedMeetingTimes(sample, host.scene(), "mara", new Date(), places), []);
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
      ["Suggested, not booked.", "Shall we meet tomorrow and spread them out?"],
      ["[plan] “Shall"],
    );
    assert.equal((await read("offers")).residents[0].suggestsPlan, true);
    assert.equal((await read("offers")).appointments.length, 0);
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
    assert(mismatch.json().recordEvents.some((row: { text: string }) => row.text === "No agreement. Nothing booked."));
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
    assert.equal(choices.length, 0);
    const [offer] = agendaWeek(await world(), "mara", new Date(), false).confirmed ?? [];
    assert(offer);
    assert.deepEqual(offer.time, plan.time);
    assert.equal(offer.activity, plan.activity);
    const submitted = host.scene().submissions.at(-1)!;
    assert.deepEqual(submitted.plan, plan);
    assert.equal(agendaWeek(await world(), "mara", new Date(), false).pending, undefined);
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

    assert.equal(
      (await post("/agendas/mara/appointments", { sceneId: "browser", token: offer.token + "0" })).statusCode >= 400,
      true,
    );

    const status = await host.app.inject({
      method: "GET",
      url: "/api/villages/rooms/browser/operations/" + submitted.id,
    });
    assert.deepEqual(status.json().operation.submittedPlan, plan);
    assert.equal(
      (await post("/agendas/mara/appointments", { sceneId: "browser", token: offer.token })).statusCode,
      409,
    );
    assert.equal((await world()).residentPlans.appointments?.length, 1);
    await send("What did we arrange?", "Mara: “Next week, I think.”", [
      '"status":"upcoming"',
      '"when":"tomorrow 12:00',
      '"activity":"Compare maps"',
    ]);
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
    const earlier = agendaWeek(await world(), "mara", new Date(), false).confirmed![0];
    const competing = { ...plan, activity: "Draw a portrait" };
    await send(
      "Could we do portraits at noon?",
      "[accept] I'll bring charcoal.",
      ["privatePriorPromise"],
      [],
      true,
      undefined,
      false,
      competing,
    );
    const both = await world();
    assert.equal(playerTimes(both, new Date()).length, 2);
    const newDate = both.residentPlans.appointments!.find((row) => row.activity === competing.activity)!;
    const atNoon = new Date("2026-11-11T12:05:00Z");
    assert.equal(meetingHere(both, host.scene(), atNoon)?.booking, newDate.id);
    assert.equal(
      captureSceneAttendance(both, "mill", atNoon).occupants.find((a) => a.characterId === "mara")?.doing,
      competing.activity,
    );
    const change = { ...plan, replaces: earlier.token, time: { ...plan.time, startMinute: 840, endMinute: 870 } };
    await send("Move our map session to two?", "[decline] Let's keep it.", [], [], true, undefined, false, change);
    assert.equal((await world()).residentPlans.appointments!.filter((b) => !b.cancelled).length, 2);
    await send("How about two?", "[accept] All right, two.", [], [], true, undefined, false, change);
    const moved = await world();
    assert(moved.residentPlans.appointments?.some((b) => b.id === earlier.id && b.cancelled));
    assert.equal(moved.residentPlans.appointments?.filter((b) => !b.cancelled).length, 2);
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
        plan: { ...plan, time: { ...plan.time, date: "2026-11-10" } },
        ...mixed,
        expectedSceneRevision: host.scene().sceneRevision,
      });
      const quoted = mixed.message.includes("Tea");
      assert.equal(response.statusCode, quoted ? 409 : 400, response.body);
      assert.match(response.body, quoted ? /later start/ : /Quote your words/);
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
    assert.match(stale.body, /later start/);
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
      send(
        "Could we meet tomorrow?",
        "[counter 2] Could we try another time?",
        ["Counter options"],
        [],
        true,
        undefined,
        false,
        {
          actorId: "mara",
          activity,
          time: { ...schedule, startMinute, endMinute: startMinute + 30 },
        },
      );
    await send("Have you still got that book?", "Mara: [plan 2 | Read the atlas] “Bring it to the mill tomorrow?”", [
      "Mara options:",
    ]);
    const [invite] = await offers();
    assert.equal(invite?.activity, "Read the atlas");
    assert.equal(invite.time.date, "2026-11-11");
    const held = structuredClone(host.scene());
    const state = await world();
    assert(canAnswerAppointment(state, held, "mara"));
    assert(!canAnswerAppointment(state, { ...held, activeIds: [] }, "mara"));
    assert(!canAnswerAppointment(state, { ...held, zoneId: "elsewhere" }, "mara"));
    held.submissions.at(-1)!.acceptance!.status = "held";
    assert(!canAnswerAppointment(state, held, "mara"));
    assert.deepEqual(sceneAppointmentChoices(await world(), held, new Date()), [], "withhold unreleased invitations");
    assert.deepEqual(
      sceneAppointmentChoices(await world(), { ...host.scene(), activeIds: [] }, new Date()),
      [],
      "No invitation actions after leaving the conversation",
    );
    assert(!JSON.stringify((await world()).episodes.records.at(-1)).includes("[plan 2"));
    assert.equal((await world()).residentPlans.appointments?.length ?? 0, 0);
    await discuss("Read the atlas", "Another day?", mara("Let’s leave it.", "proposal 1 withdraw"), ["already signed"]);
    await send("What else?", "Mara: [plan 2 | Tea] “Tea at noon?”", ["Mara options:"]);
    const [declined] = await offers();
    for (const remote of [{ token: declined.token }, { token: declined.token, decline: true }]) {
      assert.equal((await post("/agendas/mara/appointments", remote)).statusCode, 400);
    }
    assert.equal(
      (await post("/agendas/mara/appointments", { sceneId: "browser", token: declined.token, decline: true }))
        .statusCode,
      200,
    );
    assert.equal((await offers()).length, 0);
    assert.equal(
      (await post("/agendas/mara/appointments", { sceneId: "browser", token: declined.token })).statusCode,
      409,
    );
    await propose("Compare maps", 750);
    const next = await offers();
    assert.equal(next.length, 1);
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
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await post("/agendas/mara/appointments", { sceneId: "browser", token: next[0].token });
      assert.equal(result.statusCode, 200, result.body);
      assert.deepEqual(
        result.json().confirmed.map((entry: { id: string }) => entry.id),
        [next[0].id],
      );
    }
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
    assert.equal((await post("/agendas/mara/appointments", { sceneId: "browser", token: tea.token })).statusCode, 409);
    assert.equal((await world()).residentPlans.appointments?.length, 1);
    const booked = (await world()).residentPlans.appointments![0]!;
    const meetingTime = new Date(Date.parse(booked.time.date + "T00:00:00Z") + (booked.time.startMinute + 5) * 60000);
    const attended = async () =>
      captureSceneAttendance(await world(), booked.time.venueId, meetingTime).occupants.some(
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
    await discuss(
      "Compare atlases",
      "What about the atlases?",
      mara("I have to look after my sister.", "proposal 1 withdraw"),
      ['"booking"', "Compare atlases"],
    );
    const cancelled = await world();
    assert(!agendaWeek(cancelled, "mara", new Date(), false).confirmed?.length);
    assert(cancelled.residentPlans.appointments?.find((a) => a.id === booked.id)?.cancelled);
    assert(
      !captureSceneAttendance(cancelled, booked.time.venueId, meetingTime).occupants.some(
        (o) => o.doing === "Compare atlases",
      ),
    );
    await send("How is your sister?", "Mara says, “Better this morning.”", [], ['"booking",']);
  } finally {
    await host.stop();
    mock.timers.reset();
  }
});
