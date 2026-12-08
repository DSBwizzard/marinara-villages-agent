// Test cases: group-venue-travel/flexible-break, group-venue-travel/player, group-venue-travel/recovery, group-venue-travel/identity, group-venue-travel/bystander, group-venue-travel/withdrawn, group-venue-travel/ordinary
import assert from "node:assert/strict";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { villagePresence } from "../packages/villages/src/server/domain/rules/village-projections.js";
import { sameSceneRoutine } from "../packages/villages/src/server/domain/rules/scene-attendance.js";
import { sceneLocationContext } from "../packages/villages/src/server/domain/rules/scene-continuity.js";
import { fixtureSceneState } from "./helpers/village-storage.fixture.js";
import { ZonedDate } from "../packages/villages/src/shared/helpers/zoned-date.js";
import { activeOuting, outingPositionAt } from "../packages/villages/src/server/domain/rules/outing-presence.js";
import { followingMovementParty } from "../packages/villages/src/server/domain/rules/resident-movement.js";

await runCase("group-venue-travel/flexible-break", async () => {
  const host = await packagedSceneServer({});
  try {
    const world = await createVillageRepository(() => host.documents as never).readAuthority();
    const person = world.villagers[0]!;
    const day = person.agenda!.activeDay!;
    const at = (minute: number) => new Date(Date.parse(day.dateKey + "T00:00:00Z") + minute * 60_000);
    const current = { ...day.blocks[0]!, endMinute: 915 };
    const tea = {
      ...current,
      startMinute: 915,
      endMinute: 930,
      activity: "Tea",
      flexible: true,
      venueId: "",
      zoneId: "",
      purpose: "ordinary" as const,
    };
    const meeting = { ...current, startMinute: 930, endMinute: 945, activity: "Meeting", essential: true };
    day.blocks = [current, tea, meeting, { ...tea, startMinute: 945, endMinute: 1440 }];
    const source = host.scene();
    source.sceneAttendance!.capturedAt = at(914).toISOString();
    delete source.continuity;
    world.residentPlans.outings = { mara: outingPositionAt(world, person, "mill", "exterior", at(914), true) };
    for (const minute of [914, 915, 929, 930, 945]) {
      assert.equal(sameSceneRoutine(world, source, "mara", at(minute)), minute < 930);
      assert.equal(!!activeOuting(world, person, at(minute)), minute < 930);
    }
    for (const changes of [
      { zoneId: "common" },
      { venueId: "mill" },
      { essential: true },
      { purpose: "work" as const },
      { flexible: false },
    ]) {
      day.blocks[1] = { ...tea, ...changes };
      assert.equal(sameSceneRoutine(world, source, "mara", at(915)), false);
      assert.equal(activeOuting(world, person, at(915)), undefined);
    }
    day.blocks = [{ ...current, endMinute: 1440 }];
    const captured = structuredClone(source);
    captured.continuity = { facts: { villagers: structuredClone(world.villagers) } } as typeof captured.continuity;
    world.residentPlans.outings.mara = outingPositionAt(world, person, "mill", "exterior", at(914), true);
    day.blocks = [{ ...current, endMinute: 930 }, meeting, { ...current, startMinute: 945, endMinute: 1440 }];
    for (const minute of [920, 930, 950]) {
      assert.equal(
        sameSceneRoutine(world, captured, "mara", at(minute)),
        minute < 930,
        "booking a future meeting only releases the resident when it starts",
      );
      assert.equal(!!activeOuting(world, person, at(minute)), minute < 930);
    }
  } finally {
    await host.stop();
  }
});

for (const scenario of ["player", "recovery", "identity", "bystander", "withdrawn", "ordinary"])
  await runCase("group-venue-travel/" + scenario, async () => {
    const host = await packagedSceneServer({
      rawCompletion: true,
      configure(world) {
        world.spontaneousEvents = false;
        const leo = structuredClone(world.villagers[0]);
        Object.assign(leo, { characterId: "leo", incarnation: "leo:packaged" });
        Object.assign(leo.cardSnapshot, { id: "leo", name: "Leo" });
        world.villagers.push(leo);
        world.venues.push(venueFixture({ id: "orchard", name: "The Orchard", category: "public" }));
      },
      configureScene(scene, world) {
        if (scenario !== "ordinary")
          scene.movementAgreements = [
            {
              actorId: "mara",
              incarnation: world.villagers[0].incarnation!,
              from: "common",
              zoneId: "common",
              following: true,
              outingVenue: "orchard",
            },
          ];
      },
    });
    const repository = createVillageRepository(() => host.documents as never);
    const active = async () => {
      const response = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(response.statusCode, 200, response.body);
      return response.json().session;
    };
    const travel = (revision: number, companions: string[]) =>
      host.app.inject({
        method: "POST",
        url: "/api/villages/rooms",
        payload: { travel: { sourceId: "browser", venueId: "orchard", companions }, expectedSceneRevision: revision },
      });
    let calls = 0;
    host.model.chatComplete = async (messages) => {
      calls++;
      const fit = messages.at(-1)!.content;
      assert(!fit.includes("Venue company choices"));
      assert(!fit.includes("multiStop"));
      const choices = JSON.parse(fit.match(/^Company choices [^:]+: (\[.*\])\. Attach/mu)![1]);
      const stop = choices.find(
        ([, who, verb]: [number, string, string]) => who === "mara" && verb === "stop following",
      );
      assert.equal(!!stop, scenario !== "ordinary");
      return {
        content: JSON.stringify({
          scene: [
            {
              kind: "speech",
              who: "mara",
              text: scenario === "withdrawn" ? "I'll stay here." : "There might be apples there.",
              ...(scenario === "withdrawn" && { choice: stop[0] }),
            },
          ],
        }),
        finishReason: "stop",
      };
    };
    try {
      const before = await active();
      const reply = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          mode: "chat",
          submissionId: "discuss-orchard",
          ...sceneChatDraft('"What about the orchard?"'),
          expectedSceneRevision: before.sceneRevision,
        },
      });
      assert.equal(reply.statusCode, 200, reply.body);
      const saved = await active();
      if (scenario === "withdrawn" || scenario === "ordinary") {
        assert(!(host.scene().movementAgreements ?? []).some((a) => a.outingVenue));
        assert.equal((await travel(saved.sceneRevision, ["mara"])).statusCode, 409);
        assert.equal(calls, 1);
        return;
      }
      const orchard = saved.outingVenues.find((row: { id: string }) => row.id === "orchard");
      assert.deepEqual(
        orchard.companions.map((p: { id: string }) => p.id),
        ["mara"],
      );
      assert.equal((await travel(saved.sceneRevision, ["mara", "leo"])).statusCode, 409);
      if (scenario === "bystander") {
        await repository.mutateAuthority((state) => {
          const agenda = state.villagers.find((v) => v.characterId === "leo")!.agenda!;
          for (const block of agenda.activeDay!.blocks)
            Object.assign(block, { venueId: "orchard", zoneId: "exterior" });
        });
      }
      if (scenario === "recovery" || scenario === "identity") {
        const update = host.documents.update;
        let stopped = false;
        host.documents.update = async (input) => {
          const target =
            scenario === "identity"
              ? input.id === "villages-village" && input.data.residentPlans?.outings?.mara
              : input.data?.arrival?.settled;
          if (!stopped && target) {
            stopped = true;
            throw new Error("Simulated storage interruption");
          }
          return update(input);
        };
        const interrupted = await travel(saved.sceneRevision, ["mara"]);
        assert(stopped && interrupted.statusCode >= 400, interrupted.body);
        host.documents.update = update;
        await repository.mutateAuthority(
          (world) => {
            if (scenario === "identity")
              world.villagers.find((v) => v.characterId === "leo")!.incarnation = "leo:replacement";
            else {
              world.playerName = "Renamed player";
              world.residentPlans.outings!.mara.withPlayer = false;
            }
          },
          { memories: true },
        );
      }
      const crossed = await travel(saved.sceneRevision, ["mara"]);
      assert.equal(crossed.statusCode, 200, crossed.body);
      const arrived = await active();
      assert.equal(arrived.placeId, "orchard");
      assert(arrived.activeIds.includes("mara"));
      assert.equal(arrived.activeIds.includes("leo"), scenario === "bystander");
      const replay = await travel(saved.sceneRevision, ["mara"]);
      assert.equal(replay.statusCode, 200, replay.body);
      assert.equal(replay.json().session.id, arrived.id);
      const world = await repository.readAuthority({ memories: true });
      const moment = new ZonedDate(world.residentPlans.outings!.mara.from, world.timeZone);
      const presence = villagePresence(world, moment.getHours() * 60 + moment.getMinutes(), moment);
      assert.equal(presence.get("mara")?.id, "orchard");
      assert.equal(presence.get("leo")?.id, scenario !== "bystander" ? "mill" : "orchard");
      if (scenario === "bystander") {
        const events = world.episodes.records.flatMap((e) => e.commandReceipts);
        assert(events.some((r) => r.id.endsWith("-arrival") && r.witnesses.includes("leo")));
        assert(!events.some((r) => r.id.endsWith("-departure") && r.witnesses.includes("leo")));
      }
      const position = world.residentPlans.outings!.mara;
      assert(
        !activeOuting(
          world,
          world.villagers.find((row) => row.characterId === "mara")!,
          new Date(position.until),
        ),
        "the next Agenda boundary releases the resident",
      );
      if (scenario === "recovery")
        assert.equal(position.withPlayer, false, "recovery cannot overwrite a later world change");
      if (scenario === "identity")
        assert(
          !world.episodes.records.some((e) =>
            e.commandReceipts.some((receipt) => receipt.id.endsWith("-departure") && receipt.witnesses.includes("leo")),
          ),
          "replacement receives no prior departure Memory",
        );
      const arrival = await active();
      const visiting = fixtureSceneState(host.records.get("villages-venue-visit-" + arrival.id).data, host.records);
      const destination = world.venues.find((v) => v.id === "orchard")!;
      const context = sceneLocationContext(visiting, destination, ["leo"]);
      assert(!JSON.stringify(context).includes("The Mill"), "a later observer receives no origin from arrival");
      assert(JSON.stringify(sceneLocationContext(visiting, destination, ["mara"])).includes("The Mill"));
      const replaced = structuredClone(visiting);
      replaced.continuity!.facts.villagers.find((v) => v.characterId === "mara")!.incarnation = "mara:new";
      assert(!JSON.stringify(sceneLocationContext(replaced, destination, ["mara"])).includes("The Mill"));
      const source = host.scene();
      assert(
        !followingMovementParty(world, world.venues[0], source, "common").moves.some((row) => row.actorId === "mara"),
        "a named trip gives no general Zone-following authority",
      );
      assert.equal(calls, 1, "saved trips use native Move");
    } finally {
      await host.stop();
    }
  });
