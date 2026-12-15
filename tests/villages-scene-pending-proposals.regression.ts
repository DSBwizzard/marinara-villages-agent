import {
  narrationContinuityContext,
  fittedNarrationReadset,
} from "../packages/villages/src/server/domain/rules/narration-context.js";
import { acceptNarration } from "../packages/villages/src/server/domain/rules/narration-native.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
// Test cases: scene-proposals/planning, scene-proposals/work, scene-proposals/housing, scene-proposals/invalid, scene-proposals/stale, scene-proposals/continuity, scene-proposals/overlap, scene-proposals/player-arrangements, scene-proposals/room-offer, scene-proposals/presentation, scene-proposals/counter
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { runCase } from "../scripts/test-cases.mjs";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { captureSceneAttendance } from "../packages/villages/src/server/domain/rules/scene-attendance.js";
import { agendaWeek, repairSceneAppointment } from "../packages/villages/src/server/domain/rules/agenda-overview.js";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { venue as residence } from "./fixtures/villages-resident-world.fixture.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";

import { applyAccessCommand } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { requestResidenceMove } from "../packages/villages/src/server/domain/rules/residence-move.js";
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
const offerId = "friday-counter";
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
  async function send(
    input: string,
    reply: string | ((prompt: string) => string),
    expected: string[],
    excluded: string[] = [],
    success = true,
    during?: () => Promise<void>,
    privateInput = false,
    plan?: import("../packages/villages/src/shared/contracts/agenda.js").ScenePlan,
    offer?: "ask" | { terms: string },
  ) {
    let calls = 0;
    let prompt = "";
    host.model.chatComplete = async (messages) => {
      calls++;
      prompt = messages.map((row) => row.content).join("\n");
      if (during) await during();
      return { content: typeof reply === "string" ? reply : reply(prompt), finishReason: "stop" };
    };
    const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(active.statusCode, 200, active.body);
    let token: string | undefined;
    if (offer && offer !== "ask") {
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
    if (expected.some((text) => text.includes(',"offer",') || text.includes(',"appointment",')))
      assert(!prompt.includes("choose its fitted offer ID"));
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
  async function proposeWork(proposer = "player") {
    await repo.mutateAuthority((state) => {
      const venue = state.venues[0];
      applyAccessCommand(
        venue,
        {
          action: "work-propose",
          zoneId: null,
          operationId: offerId,
          characterId: "mara",
          terms,
          expectedRevision: venue.access!.revision,
        },
        proposer,
        state.setupAt,
        ["player", "mara"],
        [],
        ["mara"],
      );
    });
  }
  async function proposeHome(proposer: "player" | "villager" = "player") {
    await repo.mutateAuthority((state) => {
      requestResidenceMove(
        state,
        "mara",
        "guesthouse",
        proposer,
        "common",
        "prior-household-offer",
        new Date(state.setupAt),
      );
    });
  }
  async function seedOldOffer(
    input: string,
    time?: import("../packages/villages/src/shared/contracts/agenda.js").AgendaTime,
  ) {
    await repo.mutateAuthority(
      (state) => {
        const venue = state.venues[0],
          scene = zoneEventScene(host.scene(), venue),
          at = new Date().toISOString();
        const context = narrationContinuityContext(state, scene, venue, "older-plan", input, at);
        const capture = fittedNarrationReadset(
          state,
          context,
          context.parts.flatMap(({ block }) => (block.evidenceId ? [block.evidenceId] : [])),
        );
        const raw = {
          segments: [{ id: "answer", kind: "dialogue", speakerId: "mara", text: "Let me think about it." }],
          keep: [
            {
              id: "plan",
              for: ["player", "mara"],
              about: ["mara"],
              class: "commitment",
              text: input,
              source: [{ input, ground: { kind: "spoken", to: ["mara"] }, act: "offer" }],
              offer: { proposer: "player", participants: ["player", "mara"] },
              ...(time && { agenda: { actorId: "mara", kind: "offer", time, activity: "Compare maps" } }),
            },
          ],
        };
        const result = acceptNarration(
          state,
          {
            raw,
            responseDigest: memoryHash(raw),
            readset: { ...capture, agendaVenues: [{ id: venue.id, zones: ["common", "exterior"] }] },
          },
          "older-plan",
          at,
        );
        assert.equal(result.held, false, JSON.stringify(result.rejected));
      },
      { memories: true },
    );
  }
  const ask = (input: string, reply: Parameters<typeof send>[1], expected: string[] = []) =>
    send(input, reply, expected, [], true, undefined, false, undefined, "ask");
  const discuss = (
    terms: string,
    input: string,
    reply: Parameters<typeof send>[1],
    expected: string[],
    excluded: string[] = [],
    success = true,
    during?: () => Promise<void>,
  ) => send(input, reply, expected, excluded, success, during, false, undefined, { terms });
  return { host, repo, world, send, ask, discuss, seedOldOffer, proposeWork, proposeHome, post };
}
const mara = (words: string, choice?: string, terms?: unknown, keep?: unknown) =>
  JSON.stringify({ beats: [{ who: "mara", parts: [{ words, choice, terms, keep }] }] });
const menu = "Open resident proposals ";
const workRow = '[1,"mara","work","mill","friday-counter",["agree","decline","question","defer"]]';
const homeRow = '[1,"mara","housing","guesthouse","mara",["agree","decline","question","defer"]]';
await runCase("scene-proposals/work", async () => {
  for (const accept of [true, false]) {
    const { host, world, send, ask, discuss, proposeWork } = await fixture();
    try {
      await proposeWork();
      await send("Would Fridays suit?", "Mara says, “You can count on me.”", [], [menu, terms.activity]);
      await ask(
        "Is there something you wanted to discuss?",
        mara("Let’s talk over the Friday counter shift.", "proposal 1 present"),
        ['["present"]'],
      );
      await discuss(
        terms.activity,
        "How was your day?",
        mara("The wind knocked over my flowerpots."),
        [workRow],
        [],
        false,
      );
      for (const [input, reply] of [
        ["Would Fridays suit?", mara("When do you open the shutters?", "proposal 1 question")],
        ["I open them at nine.", mara("Let me check with my sister first.", "proposal 1 defer")],
      ]) {
        await discuss(terms.activity, input, reply, [workRow, terms.activity]);
        assert((await world()).venues[0].access!.workOffers?.some((row) => row.id === offerId));
      }
      const spoken = accept ? "Save the apron on the peg for me." : "I need to keep that morning free.";
      await discuss(
        terms.activity,
        "Where did you land?",
        mara(spoken, "proposal 1 " + (accept ? "agree" : "decline")),
        [workRow],
      );
      const current = await world();
      assert.equal(current.venues[0].access!.work?.some((row) => row.activity === terms.activity) ?? false, accept);
      assert(!current.venues[0].access!.workOffers?.some((row) => row.id === offerId));
      assert(host.scene().lines.some((row) => row.content === spoken));
      assert(current.episodes.records.some((episode) => episode.segments.some((seg) => seg.content === spoken)));
      await send("Shall we walk?", "Mara says, “My coat is on the chair.”", [spoken], [menu]);
    } finally {
      await host.stop();
    }
  }
});
await runCase("scene-proposals/housing", async () => {
  const existing = await fixture();
  try {
    await existing.proposeHome();
    await existing.repo.mutateAuthority((state) => {
      const home = state.venues.find((v) => v.id === "guesthouse")!;
      home.residentIds = ["mara"];
      home.destinations = { mara: { sleep: "common" } };
      home.knownSleepDestinations = {};
      const room = home.zones!.find((z) => z.id === "common")!;
      home.zones!.push({ ...structuredClone(room), id: "loft", name: "Loft", connectedTo: ["common"] });
      room.connectedTo = [...room.connectedTo!, "loft"];
    });
    const same = await existing.post("/residences/proposals", {
      characterId: "mara",
      venueId: "guesthouse",
      privateZoneId: "common",
    });
    assert.equal(same.statusCode, 404, same.body);
    const other = await existing.post("/residences/proposals", {
      characterId: "mara",
      venueId: "guesthouse",
      privateZoneId: "loft",
    });
    assert.equal(other.statusCode, same.statusCode);
    assert.deepEqual(other.json(), same.json(), "Trying either bedroom gives the same public response.");
    await existing.send("How was the market?", "Mara says, “They sold the last loaf.”", [], [menu]);
    assert.equal((await existing.world()).residences.find((r) => r.characterId === "mara")?.status, "current");
    await existing.send("What's for supper?", "Mara says, “Soup.”", ["They sold the last loaf."], [menu]);
    const anotherHome = await existing.post("/residences/proposals", {
      characterId: "mara",
      venueId: "mill",
      privateZoneId: "common",
    });
    assert.equal(anotherHome.statusCode, 404, anotherHome.body);
  } finally {
    await existing.host.stop();
  }
  for (const approved of [true, false]) {
    const { host, world, ask, discuss, proposeHome, proposeWork } = await fixture();
    try {
      await proposeWork();
      await proposeHome();
      await ask("Anything to discuss?", mara("You mentioned the common room in the guesthouse.", "proposal 2 present"));
      await discuss(
        "guesthouse",
        "What do you think of the room?",
        mara("Does the window face the yard?", "proposal 1 question"),
        [homeRow],
        [workRow],
      );
      assert.equal((await world()).residences.find((r) => r.characterId === "mara")?.status, "pending");
      const line = approved ? "Set the bed by the window for me." : "I prefer the quiet at my own house.";
      await discuss(
        "guesthouse",
        "The window opens to the garden.",
        mara(line, "proposal 1 " + (approved ? "agree" : "decline")),
        [homeRow],
        [workRow],
      );
      const current = await world();
      assert.equal(current.residences.find((r) => r.characterId === "mara")?.status, approved ? "moving" : undefined);
      assert(!current.venues.find((r) => r.id === "guesthouse")!.residentIds?.includes("mara"));
      assert(current.venues[0].access!.workOffers?.some((row) => row.id === offerId));
      await ask("What about the counter?", mara("You asked me to mind it on Fridays.", "proposal 1 present"));
      await discuss(
        terms.activity,
        "Will you mind the counter?",
        mara("Save me the stool by the till.", "proposal 1 agree"),
        [workRow, line],
        [homeRow],
      );
      assert((await world()).venues[0].access!.work?.some((row) => row.activity === terms.activity));
    } finally {
      await host.stop();
    }
  }
});
await runCase("scene-proposals/overlap", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T10:00:00.000Z") });
  const { host, world, send, discuss, post, seedOldOffer, proposeWork, proposeHome } = await fixture();
  try {
    assert.equal((await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).statusCode, 200);
    const invitation = "Could we compare maps on Friday from nine to ten?";
    const time = {
      date: "2026-11-13",
      startMinute: terms.startMinute,
      endMinute: terms.endMinute,
      venueId: "mill",
      zoneId: "exterior",
    };
    await seedOldOffer(invitation, time);
    await proposeWork();
    await proposeHome();

    const open = async () => {
      const state = await world();
      assert(state.venues[0].access!.workOffers?.some((offer) => offer.id === offerId));
      assert(!state.venues[0].access!.work?.some((shift) => shift.activity === terms.activity));
      assert.equal(state.residences.find((row) => row.characterId === "mara")?.status, "pending");
      assert.equal(state.residentPlans.appointments?.length ?? 0, 0);
      return state;
    };

    await send(
      "Are we still doing the thing on Friday?",
      "Mara says, “Do you mean the maps or the counter?”",
      [],
      [menu, terms.activity, invitation],
    );
    const undecided = await open();
    assert.deepEqual(
      undecided.continuity.records.find((row) => row.offer)?.offer?.events.map((event) => event.act),
      ["offer"],
    );

    const cards = await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/offers" });
    assert.equal(cards.statusCode, 200, cards.body);
    const [legacy] = cards.json().offers;
    assert.equal(legacy.terms, invitation);
    assert.equal(legacy.canDecide, false);
    assert.equal((await post("/rooms/browser/offers", { token: legacy.token, act: "accept" })).statusCode, 409);
    const assent = "Bring the river chart. I'll take the older ones.";
    const reply = await discuss(
      invitation,
      "The maps. I'll have that chart with me.",
      mara(assent, "proposal 1 agree"),
      ['[1,"mara","appointment",', "Do you mean the maps or the counter?"],
      [workRow, homeRow],
    );
    assert(reply.json().session.lines.some((line: { content: string }) => line.content === assent));
    const accepted = await open();
    const episode = accepted.episodes.records.at(-1)!;
    const line = episode.segments.find(({ content }) => content === assent)!;
    assert.equal(line.speakerId, "mara");
    assert(line.heardBy.includes("player"));
    assert.deepEqual(
      accepted.continuity.records.find((row) => row.offer)?.offer?.events.map((event) => event.act),
      ["offer", "accept"],
    );

    const pending = agendaWeek(accepted, "mara", new Date(), false).pending;
    assert.equal(pending?.length, 1);
    assert.deepEqual(pending[0].time, time);
    const confirmed = await post("/agendas/mara/appointments", { token: pending[0].token });
    assert.equal(confirmed.statusCode, 200, confirmed.body);
    await send("I'll see you there.", "Mara says, “Friday morning, then.”", [assent], [menu, terms.activity]);
    const current = await world();
    assert.equal(agendaWeek(current, "mara", new Date(), false).confirmed?.length, 1);
    assert(current.venues[0].access!.workOffers?.some((offer) => offer.id === offerId));
    assert.equal(current.residences.find((row) => row.characterId === "mara")?.status, "pending");
  } finally {
    await host.stop();
    mock.timers.reset();
  }
});
await runCase("scene-proposals/invalid", async () => {
  for (const reply of [
    '[proposal 1]: {"words":"Shutters at sunrise."}',
    "[proposals]: other" + '\n[proposal 1 agree]: {"words":"Shutters at sunrise."}',
    '[nobody] [proposal 1 agree]: {"words":"Shutters at sunrise."}',
    mara("Shutters at sunrise.", "proposal 8 agree"),
    mara("Shutters at sunrise.", "proposal 1 defer") +
      '\n[!mara]: {"words":"Of course."}' +
      "\n[command]: " +
      JSON.stringify({
        type: "access.decide",
        by: "mara",
        venue: "mill",
        zone: null,
        decision: { outcome: "access-management", management: { action: "work-decide", offerId, accept: true } },
      }),
  ]) {
    const { host, world, ask, discuss, proposeWork } = await fixture();
    try {
      await proposeWork();
      await ask("What did we propose?", mara("The Friday counter shift.", "proposal 1 present"));
      await discuss(terms.activity, "Can you work Fridays?", reply, [workRow], [], false);
      const state = await world();
      assert(state.venues[0].access!.workOffers?.some((row) => row.id === offerId));
      assert(!state.venues[0].access!.work?.some((row) => row.activity === terms.activity));
      assert(!state.episodes.records.some((ep) => ep.segments.some((s) => s.content.includes("Shutters at sunrise"))));
    } finally {
      await host.stop();
    }
  }
});
await runCase("scene-proposals/stale", async () => {
  const { host, repo, world, send, ask, discuss, proposeWork } = await fixture();
  try {
    await proposeWork();
    const change = async () => {
      await repo.mutateAuthority((state) => {
        const access = state.venues[0].access!;
        const offer = access.workOffers!.find((o) => o.id === offerId)!;
        offer.terms!.startMinute += 15;
      });
    };
    await ask("What did we propose?", mara("The Friday counter shift.", "proposal 1 present"));
    await discuss(
      terms.activity,
      "Will you take the morning shift?",
      mara("Shutters at sunrise.", "proposal 1 agree"),
      [workRow],
      [],
      false,
      change,
    );
    const current = (await world()).venues[0].access!;
    assert.equal(current.workOffers?.find((o) => o.id === offerId)?.terms?.startMinute, 555);
    assert(!current.work?.some((row) => row.activity === terms.activity));
    await repo.mutateAuthority((state) => {
      state.venues[0].access!.managerIds = ["mara"];
    });
    await send("Do those hours still suit?", "Mara says, “Let me check my calendar.”", [], [menu, offerId]);
    assert(!(await world()).venues[0].access!.work?.length);
  } finally {
    await host.stop();
  }
});
await runCase("scene-proposals/continuity", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T10:00:00.000Z") });
  try {
    for (const scenario of ["offer", "appointment", "retire", "deactivate", "unavailable", "multi-source"]) {
      const appointment = scenario === "appointment" || scenario === "unavailable";
      const { host, world, send, discuss, post, seedOldOffer } = await fixture();
      try {
        assert.equal((await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).statusCode, 200);
        const text = appointment
          ? "Meet me by the mill doors tomorrow from noon until one to compare maps."
          : "Let us take turns tending the garden.";
        const time = { date: "2026-11-11", startMinute: 720, endMinute: 780, venueId: "mill", zoneId: "exterior" };
        await seedOldOffer(text, appointment ? time : undefined);
        const visit = () => world().then((w) => agendaWeek(w, "mara", new Date(), false));
        assert.equal((await visit()).pending, undefined);
        const entry = '[1,"mara","' + (appointment ? "appointment" : "offer") + '",';
        if (scenario === "retire" || scenario === "deactivate") {
          const ref = (await world()).continuity.records.find((row) => row.offer)!.id;
          await discuss(
            text,
            "How is the weather?",
            () => {
              return mara("Shutters at sunrise.", undefined, undefined, {
                replace: ref,
                for: ["mara", "player"],
                source: [{ segment: 1 }],
                ...(scenario === "retire" ? { retire: "ended" } : { current: false }),
              });
            },
            [entry],
            [],
            false,
          );
          const state = await world();
          const root = state.continuity.records.find((row) => row.offer)!;
          assert.deepEqual(
            root.offer!.events.map((event) => event.act),
            ["offer"],
          );
          for (const head of Object.values(root.heads)) {
            const version = state.continuity.versions.find((v) => v.id === head.versionId)!;
            assert(!version.closed);
          }
          await discuss(text, "Back to the garden.", mara("My plot already keeps me busy.", "proposal 1 decline"), [
            entry,
            text,
          ]);
          assert(
            (await world()).continuity.records
              .find((row) => row.offer)
              ?.offer?.events.some((e) => e.by === "mara" && e.act === "refuse"),
          );
          continue;
        }
        if (scenario === "unavailable") {
          await send(
            "What else is on?",
            "[offer time] Meet me by the bench at noon tomorrow.",
            ["The player proposes this appointment"],
            [],
            true,
            undefined,
            false,
            { actorId: "mara", activity: "Repair the bench", time: { ...time, zoneId: "common" } },
          );
          const pending = (await visit()).pending!;
          assert.equal(pending.length, 1);
          const booked = await post("/agendas/mara/appointments", { token: pending[0].token });
          assert.equal(booked.statusCode, 200, booked.body);
          await discuss(
            text,
            "Can we still compare maps?",
            mara("Shutters at sunrise.", "proposal 1 agree"),
            [entry, '"slot unavailable",["decline","question","defer"]'],
            [],
            false,
          );
          assert.equal((await visit()).pending, undefined);
          assert(
            !(await world()).continuity.records.find((row) => row.offer)?.offer?.events.some((e) => e.act === "accept"),
          );
          continue;
        }
        await discuss(text, "Have you had a chance to think?", mara("I'm still considering it.", "proposal 1 defer"), [
          entry,
          text,
        ]);
        await discuss(
          text,
          "What do you think now?",
          scenario === "multi-source"
            ? () => {
                return JSON.stringify({
                  beats: [
                    { who: "mara", parts: [{ words: "I can take the first shift." }] },
                    { who: "mara", parts: [{ words: "Count me in.", choice: "proposal 1 agree" }] },
                  ],
                });
              }
            : mara("Count me in.", "proposal 1 agree"),
          [entry, text],
        );
        const state = await world();
        const events = state.continuity.records.find((r) => r.offer)?.offer?.events ?? [];
        assert.equal(events.filter((e) => e.by === "mara" && e.act === "accept").length, 1);
        assert.equal(state.residentPlans.appointments?.length ?? 0, 0);
        if (appointment) {
          const pending = (await visit()).pending;
          assert.equal(pending?.length, 1);
          assert.deepEqual(pending[0].time, time);
          const sceneOffers = await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/offers" });
          assert.equal(sceneOffers.statusCode, 200, sceneOffers.body);
          const [choice] = sceneOffers.json().appointments;
          assert.equal(choice?.token, pending[0].token);
          assert(choice.terms.includes("Compare maps"));
          const confirmed = await post("/agendas/mara/appointments", { token: choice.token });
          assert.equal(confirmed.statusCode, 200, confirmed.body);
          assert.equal((await visit()).confirmed?.length, 1);
        }
        await send("I have to go now.", "Mara says, “See you soon.”", ["Count me in."], appointment ? [] : [menu]);
      } finally {
        await host.stop();
      }
    }
  } finally {
    mock.timers.reset();
  }
});

await runCase("scene-proposals/player-arrangements", async () => {
  for (const kind of ["work", "housing"] as const) {
    for (const act of ["accept", "refuse"] as const) {
      const { host, world, ask, post, proposeWork, proposeHome } = await fixture();
      try {
        await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
        const url = "/rooms/browser/offers";
        const choices = async () => {
          const r = await host.app.inject({ method: "GET", url: "/api/villages" + url });
          assert.equal(r.statusCode, 200, r.body);
          return r.json().offers;
        };
        const line =
          kind === "work"
            ? "I could mind the counter Friday from nine to ten."
            : "Could I sleep in the common room at the guesthouse?";
        if (kind === "work") await proposeWork("mara");
        else await proposeHome("villager");
        await ask("What arrangement would suit you?", mara(line, "proposal 1 present"), ["already signed"]);
        const before = await world();
        assert(!before.venues[0].access!.work?.length);
        assert(!before.venues.find((v) => v.id === "guesthouse")!.residentIds?.includes("mara"));
        const options = await choices();
        assert.equal(options.length, 1, JSON.stringify(options));
        assert.match(options[0].terms, kind === "work" ? /Friday.*09:00.*10:00/ : /common/i);
        const payload = { token: options[0].token, act };
        const result = await post(url, payload);
        assert.equal(result.statusCode, 200, result.body);
        assert.deepEqual(await choices(), []);
        assert.equal((await post(url, payload)).statusCode, 200);
        const after = await world();
        const decisions = after.episodes.records.flatMap((ep) =>
          ep.commandReceipts.filter((r) => r.id.startsWith("player-arrangement-")),
        );
        assert.equal(decisions.length, 1);
        assert(decisions[0].text.includes(options[0].terms));
        assert.deepEqual([...decisions[0].witnesses].sort(), ["mara", "player"]);
        if (kind === "work") {
          assert.equal(!!after.venues[0].access!.work?.some((w) => w.activity === terms.activity), act === "accept");
          const agenda = after.villagers.find((r) => r.characterId === "mara")?.agenda;
          assert.equal(
            !!agenda?.reservations?.some(
              (row) =>
                row.source === "work" &&
                row.venueId === "mill" &&
                row.zoneId === terms.zoneId &&
                row.startMinute === terms.startMinute &&
                row.endMinute === terms.endMinute,
            ),
            act === "accept",
          );
        } else
          assert.equal(
            after.residences.find((r) => r.characterId === "mara")?.status,
            act === "accept" ? "moving" : undefined,
          );
        const menuWrite = await post("/venues/mill/access", {
          action: "work-propose",
          operationId: "menu-write",
          expectedRevision: after.venues[0].access!.revision,
          zoneId: null,
          characterId: "mara",
          terms,
        });
        assert.equal(menuWrite.statusCode, 400);
        assert.equal(
          (await post("/residences/proposals", { characterId: "mara", venueId: "guesthouse", privateZoneId: "common" }))
            .statusCode,
          404,
        );
      } finally {
        await host.stop();
      }
    }
  }
});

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
await runCase("scene-proposals/presentation", async () => {
  for (const kind of ["housing", "work"] as const) {
    const { host, repo, world, ask, post } = await fixture();
    try {
      await repo.mutateAuthority((state) => {
        if (kind === "housing")
          requestResidenceMove(
            state,
            "mara",
            "guesthouse",
            "villager",
            "common",
            "offscreen-home",
            new Date(state.setupAt),
          );
        else {
          const venue = state.venues[0];
          applyAccessCommand(
            venue,
            {
              action: "work-propose",
              operationId: "offscreen-work",
              expectedRevision: venue.access!.revision,
              zoneId: null,
              characterId: "mara",
              terms,
            },
            "mara",
            state.setupAt,
            ["mara", "player"],
          );
        }
      });
      const options = async () =>
        (await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/offers" })).json().offers;
      await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      const snapshot = await host.app.inject({ method: "GET", url: "/api/villages/" });
      assert.equal(snapshot.statusCode, 200, snapshot.body);
      assert(!Object.hasOwn(snapshot.json(), "residences"));
      assert(
        snapshot.json().settings.venues.every((v: any) => !v.accessView || !Object.hasOwn(v.accessView, "workOffers")),
      );
      assert.deepEqual(await options(), []);
      await ask("Did you want to talk about something?", mara("Maybe later."), ["already signed", '["present"]']);
      assert.deepEqual(await options(), []);
      const line =
        kind === "work"
          ? "I can work the mill counter every Friday, nine to ten."
          : "Could I live in the common room at the guesthouse?";
      await ask("What did you have in mind?", mara(line, "proposal 1 present"), ["already signed", '["present"]']);
      const [choice] = await options();
      assert(choice);
      assert.equal((await post("/rooms/browser/offers", { token: choice.token, act: "accept" })).statusCode, 200);
      const saved = await world();
      if (kind === "work") assert(saved.venues[0].access!.work?.some((w) => w.activity === terms.activity));
      else assert.equal(saved.residences.find((m) => m.characterId === "mara")?.status, "moving");
    } finally {
      await host.stop();
    }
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
      "Mara says, “That sounds interesting.”",
      [],
      ["agendaDestinations", "Work proposers", "Native housing requests"],
    );
    assert.equal(agendaWeek(await world(), "mara", new Date(), false).pending?.length ?? 0, 0);
    await send(
      "Tomorrow at noon?",
      "[leave open] I'd prefer to leave that open.",
      [
        "The player proposes this appointment",
        "Only if you choose to offer the player the selected appointment on 2026-11-11 from 12:00 to 12:30 at The Mill / Common",
      ],
      [],
      true,
      undefined,
      false,
      plan,
    );
    assert.equal(agendaWeek(await world(), "mara", new Date(), false).pending?.length ?? 0, 0);
    await send("Noon?", "[offer time] You: Tomorrow sounds perfect.", [], [], true, undefined, false, plan);
    assert.equal(agendaWeek(await world(), "mara", new Date(), false).pending?.length ?? 0, 0);
    for (const ambiguous of [
      '"Noon works." You: I agree.',
      '"Noon," you say.',
      '"Noon" is written across the calendar.',
      '"Noon." Mara points to «Noon».',
      "\"Noon.\" Kit adds 'Good.'.",
    ]) {
      await send("Is noon any good?", "[offer time] " + ambiguous, [], [], true, undefined, false, plan);
      assert.equal(agendaWeek(await world(), "mara", new Date(), false).pending?.length ?? 0, 0);
    }
    const mixed = '"Jam." Mara laughs. "At noon?"';
    await send("Would noon work?", "[offer time]\n" + mixed, [], [], true, undefined, false, plan);
    const exchange = (await world()).episodes.records.at(-1)!.segments;
    assert(exchange.some((line) => line.kind === "narration" && line.content === mixed && line.speakerId !== "mara"));
    assert.equal(agendaWeek(await world(), "mara", new Date(), false).pending?.length ?? 0, 0);
    await send(
      "How about tomorrow?",
      '[offer time]\n"I would enjoy that." Mara folds the corner of the page.',
      ["The player proposes this appointment"],
      ["agendaDestinations"],
      true,
      undefined,
      false,
      plan,
    );
    const [offer] = agendaWeek(await world(), "mara", new Date(), false).pending ?? [];
    assert(offer);
    assert.deepEqual(offer.time, plan.time);
    assert.equal(offer.activity, plan.activity);
    const submitted = host.scene().submissions.at(-1)!;
    assert.deepEqual(submitted.plan, plan);
    const lines = (await world()).episodes.records.at(-1)!.segments;
    assert(lines.some((line) => line.content === "I would enjoy that." && line.speakerId === "mara"));
    assert(lines.some((line) => line.content === "Mara folds the corner of the page." && line.kind === "narration"));
    const status = await host.app.inject({
      method: "GET",
      url: "/api/villages/rooms/browser/operations/" + submitted.id,
    });
    assert.deepEqual(status.json().operation.submittedPlan, plan);
    assert.equal((await world()).residentPlans.appointments?.length ?? 0, 0);
    assert.equal((await post("/agendas/mara/appointments", { token: offer.token })).statusCode, 200);
    assert.equal((await world()).residentPlans.appointments?.length, 1);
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
      send("Could we meet tomorrow?", "[offer time] I'd like that.", [], [], true, undefined, false, {
        actorId: "mara",
        activity,
        time: { ...schedule, startMinute, endMinute: startMinute + 30 },
      });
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
