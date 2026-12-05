// Test cases: group-venue-travel/player, group-venue-travel/residents, group-venue-travel/recovery, group-venue-travel/identity, group-venue-travel/bystander, group-venue-travel/blocked, group-venue-travel/blocked-header, group-venue-travel/resident-only, group-venue-travel/gesture, group-venue-travel/full, group-venue-travel/fills, group-venue-travel/trip-overflow, group-venue-travel/one-seat, group-venue-travel/declined-route
import assert from "node:assert/strict";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { villagePresence } from "../packages/villages/src/server/domain/rules/village-projections.js";
import { liveSceneEncounterConflicts } from "../packages/villages/src/server/domain/rules/scene-attendance.js";
import { sceneLocationContext } from "../packages/villages/src/server/domain/rules/scene-continuity.js";
import { fixtureSceneState } from "./helpers/village-storage.fixture.js";
import { outingPartyFits, type outingPresence } from "../packages/villages/src/server/domain/rules/venue-outing.js";
import { ZonedDate } from "../packages/villages/src/shared/helpers/zoned-date.js";
import { activeOuting } from "../packages/villages/src/server/domain/rules/outing-presence.js";
import { followingMovementParty } from "../packages/villages/src/server/domain/rules/resident-movement.js";

for (const scenario of [
  "player",
  "residents",
  "recovery",
  "identity",
  "bystander",
  "blocked",
  "blocked-header",
  "resident-only",
  "gesture",
  "full",
  "fills",
  "trip-overflow",
  "one-seat",
  "declined-route",
])
  await runCase("group-venue-travel/" + scenario, async () => {
    const group =
      scenario === "residents" ||
      scenario === "blocked" ||
      scenario === "resident-only" ||
      scenario === "declined-route"
        ? "residents"
        : "player";
    const host = await packagedSceneServer({
      configure(world, now) {
        world.spontaneousEvents = false;
        const leo = structuredClone(world.villagers[0]);
        Object.assign(leo, { characterId: "leo", incarnation: "leo:packaged" });
        Object.assign(leo.cardSnapshot, { id: "leo", name: "Leo" });
        world.villagers.push(leo);
        world.venues.push(venueFixture({ id: "orchard", name: "The Orchard", category: "public" }));
        if (["full", "fills", "one-seat"].includes(scenario)) {
          for (let index = 0; index < (scenario === "one-seat" ? 3 : 4); index++) {
            const actor = structuredClone(leo);
            Object.assign(actor, { characterId: "bystander-" + index, incarnation: "bystander:" + index });
            actor.cardSnapshot.id = actor.characterId;
            world.villagers.push(actor);
          }
        }
        if (scenario === "resident-only") {
          const source = world.venues[0],
            common = source.zones!.find((row) => row.id === "common")!,
            entrance = source.zones!.find((row) => row.id === "exterior")!;
          source.zones!.push({
            ...structuredClone(common),
            id: "passage",
            name: "Passage",
            connectedTo: ["common", "exterior"],
          });
          common.connectedTo = ["passage"];
          entrance.connectedTo = ["passage"];
          source.access!.bans.push({
            id: "closed-to-player",
            zoneId: "passage",
            visitorId: "player",
            issuerId: "mara",
            active: true,
            issuedAt: now,
            sourceLineIds: [],
          });
        }
      },
      configureScene(scene, world) {
        if (["full", "fills", "one-seat"].includes(scenario)) {
          for (const resident of world.villagers.filter((row) => row.characterId.startsWith("bystander-"))) {
            resident.agenda = structuredClone(resident.agenda!);
            for (const block of resident.agenda.activeDay!.blocks)
              Object.assign(block, { venueId: scenario === "fills" ? "mill" : "orchard", zoneId: "exterior" });
          }
        }
        if (scenario === "declined-route") {
          scene.companyRefusals = [
            {
              actorId: "mara",
              incarnation: world.villagers[0].incarnation!,
              refusedAt: { exterior: world.venues[0].access!.revision },
            },
          ];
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
        }
        if (scenario === "residents") {
          scene.movementAgreements = ["mara", "leo"].map((actorId) => ({
            actorId,
            incarnation: actorId === "mara" ? world.villagers[0].incarnation! : "superseded",
            from: "common",
            zoneId: "common",
            following: true,
            outingVenue: "orchard",
          }));
        }
        scene.activeIds.push("leo");
        scene.participants.push({ ...scene.participants[0], characterId: "leo", name: "Leo" });
        scene.sceneAttendance!.occupants.push({
          ...scene.sceneAttendance!.occupants[0],
          characterId: "leo",
          name: "Leo",
        });
      },
    });
    const repository = createVillageRepository(() => host.documents as never);
    const active = async () => {
      const response = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(response.statusCode, 200, response.body);
      return response.json().session;
    };
    let calls = 0;
    host.model.chatComplete = async (messages) => {
      calls++;
      const format = messages.map((row) => row.content).join("\n");
      const entry = format.match(/^Venue company choices[^\n]*? (\{"speakers".*\})$/mu);
      assert(entry, "named destinations use the same option numbers as local following");
      const menu = JSON.parse(entry[1]);
      const destination = menu.destinations.find(
        ([name]: [string]) => name === (scenario === "resident-only" ? "The Orchard (Villagers only)" : "The Orchard"),
      );
      if (scenario === "full") {
        assert.equal(destination, undefined, "a full Entrance cannot be offered for company");
        return {
          content: JSON.stringify({ beats: [{ who: "mara", parts: [{ words: "I can stay and talk awhile." }] }] }),
          finishReason: "stop",
        };
      }
      assert(destination);
      const option = (id: string) => destination[menu.speakers.indexOf(id) + 1];
      const mara = option("mara"),
        leo = option("leo");
      assert(mara && leo && mara !== leo);
      if (scenario === "residents") {
        assert.deepEqual(menu.tripOnly, [mara]);
        assert(menu.multiStop[menu.speakers.indexOf("mara")], "a wider outing is still a new choice");
        assert(format.includes('"actor":"mara","scope":{"venue":"The Orchard"}'));
        assert(!format.includes('"actor":"leo","scope":{"venue":"The Orchard"}'));
      }
      if (scenario === "declined-route") {
        assert(menu.tripOnly.includes(mara) && !menu.tripOnly.includes(leo));
        assert.equal(menu.multiStop[menu.speakers.indexOf("mara")], null);
      }
      if (scenario === "one-seat") {
        const presence: ReturnType<typeof outingPresence> = new Map();
        const exterior = { kind: "venue" as const, id: "orchard", name: "The Orchard", zoneId: "exterior" };
        for (const id of ["mara", "bystander-0", "bystander-1"]) presence.set(id, exterior);
        assert(
          outingPartyFits(presence, "orchard", ["mara"], "leo"),
          "a traveler already counted at the Entrance uses only one place",
        );
        presence.set("bystander-2", exterior);
        assert(!outingPartyFits(presence, "orchard", ["mara"], "leo"));
        assert.equal(menu.newCompanionLimits[menu.destinations.indexOf(destination)], 1);
        return {
          content: JSON.stringify({
            beats: [
              { who: "mara", parts: [{ words: "I'll pick apples with you.", choice: mara }] },
              { who: "leo", parts: [{ words: "I'll come along too.", choice: leo }] },
            ],
          }),
          finishReason: "stop",
        };
      }
      if (scenario === "fills")
        await repository.mutateAuthority((state) => {
          for (const resident of state.villagers.filter((row) => row.characterId.startsWith("bystander-")))
            for (const block of resident.agenda!.activeDay!.blocks)
              Object.assign(block, { venueId: "orchard", zoneId: "exterior" });
        });
      if (scenario === "blocked")
        await repository.mutateAuthority((state) => {
          for (const block of state.villagers[1].agenda!.activeDay!.blocks) block.essential = true;
        });
      return {
        content: JSON.stringify({
          beats:
            scenario === "blocked-header"
              ? [{ parts: [{ choice: mara }, { visible: "They disappear through the entrance together." }] }]
              : group === "player" && scenario !== "trip-overflow"
                ? scenario === "gesture"
                  ? [{ who: "mara", parts: [{ visible: "Mara nods and reaches for her basket.", choice: mara }] }]
                  : [
                      { parts: [{ visible: "Rain dots the window.", view: "scene" }] },
                      {
                        who: "mara",
                        parts: [
                          { visible: "Mara picks up her basket." },
                          { words: "Apples straight from the tree? Count me in.", choice: mara },
                        ],
                      },
                    ]
                : [
                    {
                      who: "mara",
                      parts: [
                        ...(scenario === "trip-overflow"
                          ? Array.from({ length: 24 }, (_, i) => ({ words: "Remark " + i + "." }))
                          : []),
                        { words: "Let's see how the harvest is coming, Leo.", choice: "trip " + mara },
                      ],
                    },
                    { who: "leo", parts: [{ words: "I'll bring my basket, Mara.", choice: "trip " + (leo ?? mara) }] },
                    { parts: [{ visible: "They disappear through the entrance together." }] },
                  ],
        }),
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    };
    try {
      const before = await active();
      const travel = (revision: number, companions: string[]) =>
        host.app.inject({
          method: "POST",
          url: "/api/villages/rooms",
          payload: { travel: { sourceId: "browser", venueId: "orchard", companions }, expectedSceneRevision: revision },
        });
      if (scenario === "declined-route") {
        const companion = before.outingVenues
          .find((row: { id: string }) => row.id === "orchard")
          .companions.find((row: { id: string }) => row.id === "mara");
        assert.equal(
          companion.available,
          false,
          "The saved promise remains but the companion will not take this route.",
        );
      }
      const refused = await travel(before.sceneRevision, [scenario === "residents" ? "leo" : "mara"]);
      assert.equal(refused.statusCode, 409, refused.body);
      assert.equal((await active()).id, "browser");
      const turn = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId: "trip-proposal",
          ...sceneChatDraft(
            group === "player"
              ? '"Come apple picking with me, Mara?"'
              : '"It should be a fine day for you two to pick apples."',
          ),
          mode: "chat",
          expectedSceneRevision: before.sceneRevision,
        },
      });
      if (scenario === "full") {
        assert.equal(turn.statusCode, 200, turn.body);
        assert.equal(host.scene().movementAgreements?.length ?? 0, 0, scenario);
        assert.equal(calls, 1);
        return;
      }
      if (["blocked", "blocked-header", "fills", "trip-overflow", "one-seat"].includes(scenario)) {
        assert.equal(host.scene().movementAgreements?.length ?? 0, 0);
        assert(!host.scene().lines.some((line) => line.content.includes("disappear")));
        assert(!host.scene().submissions.some((row) => row.acceptance.status === "applied"));
        assert(!(await repository.readAuthority()).residentPlans.outings);
        assert.equal(calls, 1);
        return;
      }
      assert.equal(turn.statusCode, 200, turn.body);
      const saved = await active();
      assert.equal(saved.id, "browser");
      if (group === "player") {
        assert.equal(host.scene().movementAgreements?.find((row) => row.actorId === "mara")?.outingVenue, "orchard");
        assert(
          saved.lines.some(
            (row: { content: string }) =>
              row.content ===
              (scenario === "gesture"
                ? "Mara nods and reaches for her basket."
                : "Apples straight from the tree? Count me in."),
          ),
        );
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
      } else {
        assert(!saved.activeIds.includes("leo") && !saved.activeIds.includes("mara"), "both left the player's Scene");
        assert.equal(saved.placeId, "mill");
      }
      const world = await repository.readAuthority({ memories: true });
      const moment = new ZonedDate(world.residentPlans.outings!.mara.from, world.timeZone);
      const presence = villagePresence(world, moment.getHours() * 60 + moment.getMinutes(), moment);
      assert.equal(presence.get("mara")?.id, "orchard");
      assert.equal(presence.get("leo")?.id, group === "player" && scenario !== "bystander" ? "mill" : "orchard");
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
      if (group === "residents") {
        const conflicts = liveSceneEncounterConflicts(world, host.scene(), moment);
        assert(!conflicts.has("mara") && !conflicts.has("leo"));
        assert.deepEqual(
          world.episodes.records
            .at(-1)
            ?.commandReceipts.find((r) => r.outing)
            ?.witnesses.toSorted(),
          ["leo", "mara"],
        );
      } else {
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
      }
      assert.equal(calls, 1, "native movement, active reads and duplicate submits do not call the GM");
    } finally {
      await host.stop();
    }
  });
