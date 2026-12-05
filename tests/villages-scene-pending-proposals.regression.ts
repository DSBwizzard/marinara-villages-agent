// Test cases: scene-proposals/work, scene-proposals/housing, scene-proposals/invalid, scene-proposals/stale, scene-proposals/continuity, scene-proposals/overlap, scene-proposals/player-arrangements, scene-proposals/room-offer, scene-proposals/presentation
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { runCase } from "../scripts/test-cases.mjs";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { agendaWeek } from "../packages/villages/src/server/domain/rules/agenda-overview.js";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { venue as residence } from "./fixtures/villages-resident-world.fixture.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";

import { applyAccessCommand } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { requestResidenceMove } from "../packages/villages/src/server/domain/rules/residence-move.js";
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
    const response = await post("/rooms/turn", {
      sessionId: "browser",
      submissionId: randomUUID(),
      mode: "chat",
      ...sceneChatDraft(privateInput ? input : '"' + input + '"'),
      expectedSceneRevision: host.scene().sceneRevision,
    });
    assert.equal(calls, 1, response.body.slice(0, 1200));
    for (const text of expected) assert(prompt.includes(text), "Missing fitted prompt evidence " + text);
    for (const text of excluded) assert(!prompt.includes(text), "Unexpected fitted entry " + text);
    if (success) {
      assert.equal(response.statusCode, 200, response.body.slice(0, 900));
      assert.deepEqual(host.scene().submissions.at(-1)!.acceptance.rejected, []);
      assert(host.scene().lines.every((row) => !row.content.includes("[proposal")));
    } else {
      assert(response.statusCode >= 400, "Invalid answer published: " + response.body.slice(0, 650));
      assert(!host.scene().lines.some((row) => row.content.includes("Shutters at sunrise")));
    }
    return response;
  }
  async function proposeWork() {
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
        "player",
        state.setupAt,
        ["player", "mara"],
        [],
        ["mara"],
      );
    });
  }
  async function proposeHome() {
    await repo.mutateAuthority((state) => {
      requestResidenceMove(
        state,
        "mara",
        "guesthouse",
        "player",
        "common",
        "prior-household-offer",
        new Date(state.setupAt),
      );
    });
  }
  return { host, repo, world, send, proposeWork, proposeHome, post };
}
const menu = "Open resident proposals ";
const workRow = '[1,"mara","work","mill","friday-counter",["agree","decline","question","defer"]]';
const homeRow = '[1,"mara","housing","guesthouse","mara",["agree","decline","question","defer"]]';
await runCase("scene-proposals/work", async () => {
  for (const accept of [true, false]) {
    const { host, world, send, proposeWork } = await fixture();
    try {
      await proposeWork();
      for (const [input, reply] of [
        ["How was your day?", '[mara]: {"words":"The wind knocked over my flowerpots."}'],
        ["Would Fridays suit?", '[mara]: {"words":"You can count on me."}'],
        ["Would Fridays suit?", '[proposal 1 question]: {"words":"When do you open the shutters?"}'],
        ["I open them at nine.", '[mara] [proposal 1 defer]: {"words":"Let me check with my sister first."}'],
      ]) {
        await send(input, reply, [workRow, terms.activity]);
        assert((await world()).venues[0].access!.workOffers?.some((row) => row.id === offerId));
      }
      const spoken = accept ? "Save the apron on the peg for me." : "I need to keep that morning free.";
      await send(
        "Where did you land?",
        "[proposal 1 " + (accept ? "agree" : "decline") + "]: " + JSON.stringify({ words: spoken }),
        [workRow],
      );
      const current = await world();
      assert.equal(current.venues[0].access!.work?.some((row) => row.activity === terms.activity) ?? false, accept);
      assert(!current.venues[0].access!.workOffers?.some((row) => row.id === offerId));
      assert(host.scene().lines.some((row) => row.content === spoken));
      assert(current.episodes.records.some((episode) => episode.segments.some((seg) => seg.content === spoken)));
      await send("Shall we walk?", '[mara]: {"words":"My coat is on the chair."}', [spoken], [menu]);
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
    await existing.send("How was the market?", '[mara]: {"words":"They sold the last loaf."}', [], [menu]);
    assert.equal((await existing.world()).residences.find((r) => r.characterId === "mara")?.status, "current");
    await existing.send("What's for supper?", '[mara]: {"words":"Soup."}', ["They sold the last loaf."], [menu]);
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
    const { host, world, send, proposeHome, proposeWork } = await fixture();
    try {
      await proposeWork();
      await proposeHome();
      const rows = [workRow, homeRow.replace("[1", "[2")];
      await send(
        "What do you think of the room?",
        '[proposal 2 question]: {"words":"Does the window face the yard?"}',
        rows,
      );
      assert.equal((await world()).residences.find((r) => r.characterId === "mara")?.status, "pending");
      const line = approved ? "Set the bed by the window for me." : "I prefer the quiet at my own house.";
      await send(
        "The window opens to the garden.",
        "[proposal 2 " + (approved ? "agree" : "decline") + "]: " + JSON.stringify({ words: line }),
        rows,
      );
      const current = await world();
      assert.equal(current.residences.find((r) => r.characterId === "mara")?.status, approved ? "moving" : undefined);
      assert(!current.venues.find((r) => r.id === "guesthouse")!.residentIds?.includes("mara"));
      assert(current.venues[0].access!.workOffers?.some((row) => row.id === offerId));
      await send(
        "Will you mind the counter?",
        '[!mara]: {"words":"Save me the stool by the till."}' +
          "\n[command]: " +
          JSON.stringify({
            type: "access.decide",
            by: "mara",
            venue: "mill",
            zone: null,
            decision: { outcome: "access-management", management: { action: "work-decide", offerId, accept: true } },
          }),
        [workRow, line],
        [rows[1]],
      );
      assert((await world()).venues[0].access!.work?.some((row) => row.activity === terms.activity));
    } finally {
      await host.stop();
    }
  }
});
await runCase("scene-proposals/overlap", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T10:00:00.000Z") });
  const { host, world, send, post, proposeWork, proposeHome } = await fixture();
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
    await send(
      invitation,
      '[mara]: {"words":"Let me think about it."}\n[keep]: ' +
        JSON.stringify({
          id: "maps",
          for: ["player", "mara"],
          about: ["mara"],
          class: "commitment",
          text: invitation,
          source: [{ input: invitation, ground: { kind: "spoken", to: ["mara"] }, act: "offer" }],
          offer: { proposer: "player", participants: ["player", "mara"] },
          agenda: { actorId: "mara", kind: "offer", time, activity: "Compare maps" },
        }),
      [],
      [menu],
    );
    await proposeWork();
    await proposeHome();

    const proposals = (prompt: string) => {
      const reminder = prompt.slice(prompt.lastIndexOf("## Scene reply reminder"));
      assert(reminder.includes(menu) && !reminder.includes("[proposals]: other"));
      const blocks = prompt.split("\n").filter((line) => line.startsWith(menu));
      assert.equal(blocks.length, 1, "one shared decision list covers all three gameplay systems");
      const packet = blocks[0].slice(menu.length).split(". ", 1)[0];
      const rows = JSON.parse(packet) as [number, string, string, ...string[]][];
      assert.equal(rows.length, 3);
      assert.equal(new Set(rows.map(([number]) => number)).size, 3);
      assert(rows.every(([, actor]) => actor === "mara"));
      assert.deepEqual(rows.map(([, , kind]) => kind).sort(), ["appointment", "housing", "work"]);
      return rows;
    };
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
      (prompt) => {
        proposals(prompt);
        return '[mara]: {"words":"Do you mean the maps or the counter?"}';
      },
      [invitation, terms.activity],
    );
    const undecided = await open();
    assert.deepEqual(
      undecided.continuity.records.find((row) => row.offer)?.offer?.events.map((event) => event.act),
      ["offer"],
    );

    const assent = "Bring the river chart. I'll take the older ones.";
    const reply = await send(
      "The maps. I'll have that chart with me.",
      (prompt) => {
        const appointment = proposals(prompt).find(([, , kind]) => kind === "appointment")!;
        return "[proposal " + appointment[0] + " agree]: " + JSON.stringify({ words: assent });
      },
      [invitation, terms.activity, "Do you mean the maps or the counter?"],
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
    await send(
      "I'll see you there.",
      '[proposals]: other\n[mara]: {"words":"Friday morning, then."}',
      [assent, terms.activity],
      ['"mara","appointment"'],
    );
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
    '[proposal 8 agree]: {"words":"Shutters at sunrise."}',
    '[proposal 1 defer]: {"words":"Shutters at sunrise."}' +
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
    const { host, world, send, proposeWork } = await fixture();
    try {
      await proposeWork();
      await send("Can you work Fridays?", reply, [workRow], [], false);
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
  const { host, repo, world, send, proposeWork } = await fixture();
  try {
    await proposeWork();
    const change = async () => {
      await repo.mutateAuthority((state) => {
        const access = state.venues[0].access!;
        const offer = access.workOffers!.find((o) => o.id === offerId)!;
        offer.terms!.startMinute += 15;
      });
    };
    await send(
      "Will you take the morning shift?",
      '[proposal 1 agree]: {"words":"Shutters at sunrise."}',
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
    await send("Do those hours still suit?", '[mara]: {"words":"Let me check my calendar."}', [], [menu, offerId]);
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
      const { host, world, send, post } = await fixture();
      try {
        assert.equal((await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).statusCode, 200);
        const text = appointment
          ? "Meet me by the mill doors tomorrow from noon until one to compare maps."
          : "Let us take turns tending the garden.";
        const time = { date: "2026-11-11", startMinute: 720, endMinute: 780, venueId: "mill", zoneId: "exterior" };
        const keep = {
          id: "plan",
          for: ["player", "mara"],
          about: ["mara"],
          class: "commitment",
          text,
          source: [{ input: text, ground: { kind: "spoken", to: ["mara"] }, act: "offer" }],
          offer: { proposer: "player", participants: ["player", "mara"] },
          ...(appointment ? { agenda: { actorId: "mara", kind: "offer", time, activity: "Compare maps" } } : {}),
        };
        await send(
          text,
          '[mara]: {"words":"Give me a minute to think."}' + "\n[keep]: " + JSON.stringify(keep),
          [],
          [menu],
        );
        const visit = () => world().then((w) => agendaWeek(w, "mara", new Date(), false));
        assert.equal((await visit()).pending, undefined);
        const entry = '[1,"mara","' + (appointment ? "appointment" : "offer") + '",';
        if (scenario === "retire" || scenario === "deactivate") {
          await send(
            "How is the weather?",
            (prompt) => {
              const ref = /\[1,"mara","offer","(h:\d+)"/u.exec(prompt)?.[1];
              assert(ref);
              return (
                "[proposals]: other" +
                '\n[mara]: {"words":"Shutters at sunrise."}' +
                "\n[keep]: " +
                JSON.stringify({
                  replace: ref,
                  for: ["mara", "player"],
                  source: [{ segment: 1 }],
                  ...(scenario === "retire" ? { retire: "ended" } : { current: false }),
                })
              );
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
          await send("Back to the garden.", '[proposal 1 decline]: {"words":"My plot already keeps me busy."}', [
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
            (prompt) => {
              const packetLine = prompt.split("\n").find((line) => line.startsWith('{"agendaOptions":'))!;
              const packet = JSON.parse(packetLine);
              const destination = packet.agendaDestinations.find(
                ([, place, zone]: [number, string, string]) => place === "The Mill" && zone === "Common",
              )[0];
              return (
                "[proposals]: other\n[mara] [appointment]: " +
                JSON.stringify({
                  activity: "Repair the bench",
                  line: "Meet me by the bench at noon tomorrow.",
                  time: { date: time.date, startMinute: 720, endMinute: 780, destination },
                })
              );
            },
            [entry],
          );
          const pending = (await visit()).pending!;
          assert.equal(pending.length, 1);
          const booked = await post("/agendas/mara/appointments", { token: pending[0].token });
          assert.equal(booked.statusCode, 200, booked.body);
          await send(
            "Can we still compare maps?",
            '[proposal 1 agree]: {"words":"Shutters at sunrise."}',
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
        await send("Have you had a chance to think?", '[proposal 1 defer]: {"words":"I\'m still considering it."}', [
          entry,
          text,
        ]);
        await send(
          "What do you think now?",
          scenario === "multi-source"
            ? (prompt) => {
                const ref = /\[1,"mara","offer","(h:\d+)"/u.exec(prompt)?.[1];
                assert(ref);
                return (
                  '[mara]: {"words":"I can take the first shift."}' +
                  '\n[!mara]: {"words":"Count me in."}' +
                  "\n[keep]: " +
                  JSON.stringify({
                    for: ["player", "mara"],
                    replace: ref,
                    accept: "mara",
                    source: [
                      { segment: 1, act: "accept" },
                      { segment: 2, act: "accept" },
                    ],
                  })
                );
              }
            : '[proposal 1 agree]: {"words":"Count me in."}',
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
        await send("I have to go now.", '[mara]: {"words":"See you soon."}', ["Count me in."], [menu]);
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
      const { host, world, post, send } = await fixture();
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
        const response =
          kind === "work"
            ? "[mara] [work]: " + JSON.stringify({ ...terms, line })
            : "[!mara]: " +
              JSON.stringify({ words: line }) +
              "\n[command]: " +
              JSON.stringify({ type: "residence.request", by: "mara", venue: "guesthouse", zone: "common" });
        await send("What arrangement would suit you?", response, []);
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
  for (const kind of ["spoken", "private", "other-owner", "occupied", "uncited"] as const) {
    const { host, repo, world, send, post } = await fixture();
    try {
      await repo.mutateAuthority((state) => {
        const home = state.venues.find((v) => v.id === "guesthouse")!;
        home.occupancy.playerHome = true;
        if (kind === "other-owner") home.residentIds = ["other"];
        home.destinations = { player: { sleep: "common" } };
        const common = home.zones!.find((z) => z.id === "common")!;
        home.zones!.push({
          ...structuredClone(common),
          name: "Garden bedroom",
          id: "garden",
          kind: "personal",
          ownerId: kind === "other-owner" ? "other" : "player",
          connectedTo: ["common"],
        });
        common.connectedTo = [...common.connectedTo!, "garden"];
        if (kind === "occupied") home.destinations.player.sleep = "garden";
      });
      const request = {
        type: "residence.request",
        by: "mara",
        venue: "guesthouse",
        zone: "garden",
        ...(kind !== "uncited" && { source: [{ spoken: 1 }] }),
      };
      const reply = '[!mara]: {"words":"I would love the garden bedroom."}\n[command]: ' + JSON.stringify(request);
      await send(
        "Would you like to live in my garden bedroom?",
        reply,
        [],
        [],
        kind === "spoken",
        undefined,
        kind === "private",
      );
      const state = await world();
      const move = state.residences.find((m) => m.characterId === "mara");
      if (kind !== "spoken") {
        assert(!move?.agreement);
        continue;
      }
      assert.equal(move!.agreement!.sleepZoneId, "garden");
      assert.equal(move!.agreement!.approvals.mara, true);
      assert(!move!.agreement!.approvals.player);
      const choices = async () =>
        (await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/offers" })).json().offers;
      const [card] = await choices();
      assert.match(card.terms, /Garden bedroom/);
      const ep = state.episodes.records.find((e) =>
        e.commandReceipts.some((r) => r.id === move!.agreement!.requestId),
      )!;
      const speech = ep.grounding.find((s) => s.unitId === "input" && s.kind === "speech")!;
      const { repairSceneLine } = await import("../packages/villages/src/server/domain/rules/scene-line-repair.js");
      await repo.mutateAuthority(
        (w) =>
          repairSceneLine(
            w,
            ep.id + ":" + speech.id,
            "We discussed the garden, not a move.",
            "correct-room-offer",
            state.setupAt,
          ),
        { memories: true },
      );
      assert.deepEqual(await choices(), []);
      assert.equal((await post("/rooms/browser/offers", { token: card.token, act: "accept" })).statusCode, 409);
      assert(!(await world()).residences.some((m) => m.agreement?.requestId === move!.agreement!.requestId));
    } finally {
      await host.stop();
    }
  }
});
await runCase("scene-proposals/presentation", async () => {
  for (const kind of ["housing", "work"] as const) {
    const { host, repo, world, send, post } = await fixture();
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
      await send("Did you want to talk about something?", '[proposal 1 defer]: {"words":"Maybe later."}', [
        "already signed",
        '["present","question","defer"]',
      ]);
      assert.deepEqual(await options(), []);
      const line =
        kind === "work"
          ? "I can work the mill counter every Friday, nine to ten."
          : "Could I live in the common room at the guesthouse?";
      await send("What did you have in mind?", "[proposal 1 present]: " + JSON.stringify({ words: line }), [
        "already signed",
        '["present","question","defer"]',
      ]);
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
