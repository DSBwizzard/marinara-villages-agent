// Test cases: native-scene-open/prepared, native-scene-open/unprepared, native-scene-open/pending-arrival, native-scene-open/returning-npc, native-scene-open/entrance-resident, native-scene-open/entrance-condition, native-scene-open/entrance-place, native-scene-open/empty-event, native-scene-open/local-event, native-scene-open/quiet-roll
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { fixture as residentWorldFixture } from "./fixtures/villages-resident-world.fixture.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import { sceneHistoryFixture } from "./helpers/scene-history-store.fixture.js";
import { configureVillageClock } from "../packages/villages/src/server/adapters/time/clock-gate.js";
import { createSceneCommands } from "../packages/villages/src/server/features/scenes/command-service.js";
import { publicSceneAuthority } from "../packages/villages/src/server/domain/rules/scene-public.js";

const at = "2026-11-10T12:00:00.000Z";
for (const scenario of [
  "prepared",
  "unprepared",
  "pending-arrival",
  "returning-npc",
  "entrance-resident",
  "entrance-condition",
  "entrance-place",
  "empty-event",
  "local-event",
  "quiet-roll",
] as const)
  await runCase("native-scene-open/" + scenario, async () => {
    const state = residentWorldFixture().state(),
      storage = sceneHistoryFixture();
    const releaseClock = configureVillageClock({ now: () => new Date(at), observe: async () => null });
    try {
      state.timeZone = "UTC";
      for (const resident of state.villagers) resident.agenda!.personalizationPending = false;
      const opensAtEntrance = scenario.startsWith("entrance-");
      const event =
        scenario === "entrance-place" ? "place" : opensAtEntrance || scenario.endsWith("-event") ? "local" : "quiet";
      const spontaneousVisit = event !== "quiet" || scenario === "quiet-roll";
      if (spontaneousVisit) state.spontaneousEvents = true;
      if (scenario !== "unprepared")
        state.startingHistory.reviewed = Object.fromEntries(
          state.villagers.map((row) => [row.characterId, row.incarnation]),
        );
      state.villagers[0].agenda = agendaFixture({
        generatedAt: at,
        day: [],
        activeDay: {
          dateKey: "2026-11-10",
          weekday: "Tuesday",
          scheduleInformed: false,
          blocks:
            scenario === "empty-event"
              ? []
              : [
                  {
                    startMinute: 0,
                    endMinute: 1440,
                    venueId: "cafe",
                    zoneId: scenario === "entrance-resident" ? "exterior" : "common",
                    activity: "Talking",
                  },
                ],
        },
      });
      if (scenario === "entrance-condition") {
        state.narrative = {
          ...state.narrative!,
          conditions: [
            {
              id: "loose-cart",
              revision: 1,
              situationId: "market",
              venueId: "cafe",
              zoneId: "exterior",
              observation: "A loose cart is rolling down the approach.",
              restriction: "none",
              remedy: "",
              startsAt: at,
              endsAt: null,
              clearedAt: null,
            },
          ],
        };
      }
      if (scenario === "pending-arrival") {
        const founder = state.villagers[0]!;
        state.foundingPreparation = {
          status: "ready",
          completedIds: state.villagers.map((p) => p.characterId),
          currentId: "",
          error: "",
        };
        state.villagers.push({
          ...founder,
          characterId: "incoming",
          incarnation: "new",
          cardSnapshot: { ...founder.cardSnapshot, id: "incoming", name: "Incoming" },
        });
        state.visitors = [{ ...founder, characterId: "guest", incarnation: "guest-one", visitsEnabled: true }];
        state.startingHistory.reviewed.guest = "";
      }
      if (scenario === "returning-npc") {
        state.villagers = [];
        state.worldPlaces.npcs["npc:welder"] = {
          id: "npc:welder",
          revision: 1,
          name: "Rasha Dunmore",
          label: "Night-shift welder",
          characterization: "A night-shift welder.",
          facts: [],
          associations: [{ placeId: "cafe", role: "Encountered here" }],
          availability: "",
          disabled: false,
          source: "fixture",
          updatedAt: at,
        };
      }
      let selected = "",
        moveId = "stay-at-entrance",
        rolls = 0,
        modelCalls = 0;
      const service = createSceneCommands({
        rollVisitEvent: () => {
          rolls++;
          return event;
        },
        activationScope: () => undefined,
        sceneWork: () => ({
          serializeNavigation: (work: () => unknown) => work(),
          markMovement() {},
          clearMovement() {},
        }),
        readActive: async () => ({ sessionId: selected, placeId: selected ? "cafe" : "" }),
        activeVenueSession: async () => null,
        hasVenueOperation: () => false,
        rollActiveAgendas: async () => {},
        readVillageState: async () => state,
        withVillageSceneAcceptance: (work: (world: typeof state) => Promise<unknown>) => work(state),
        mutateVillageState: async (update: (next: typeof state) => void) => {
          update(state);
          return state;
        },
        mutateDocument: storage.mutateDocument,
        selectActiveScene: async (id: string) => {
          selected = id;
        },
        refreshZoneParticipants: async (scene: unknown) => scene,
        readSession: storage.repository.readSession,
        changeSession: storage.repository.changeSession,
        requireLiveVenueSession: storage.repository.readSession,
        assertVenueOwnership() {},
        outsideVenueOperation() {},
        venueOperationId: () => moveId,
        coordinateVenue: async (...args: any[]) => args[6](),
        generate: async () => {
          modelCalls++;
          throw Error("Scene admission must not dispatch a provider");
        },
      } as any);
      if (scenario === "unprepared") {
        await assert.rejects(service.enterVenue("cafe", "common"), /Starting relationship history/);
        assert.equal(selected, "");
        assert.equal([...storage.rows.values()].filter((row) => row.kind === "venue-visit").length, 0);
      } else {
        const fromEntrance = spontaneousVisit;
        const scene = await service.enterVenue("cafe", fromEntrance ? "exterior" : "common");
        assert.equal(scene.version, 5);
        assert.equal(scene.id, selected);
        assert.equal(scene.status, scenario === "returning-npc" || opensAtEntrance ? "opening" : "active");
        const cold = await storage.repository.readSession(scene.id);
        assert.equal(cold.villageSeed, state.seed);
        assert.equal(cold.zoneId, fromEntrance ? "exterior" : "common");
        if (scenario === "pending-arrival") {
          assert(cold.sceneAttendance!.occupants.some((p) => p.characterId === "a"));
          assert(
            !cold.sceneAttendance!.occupants.some((p) => p.characterId === "incoming" || p.characterId === "guest"),
          );
        }
        if (scenario === "returning-npc") {
          assert.deepEqual(cold.activeIds, []);
          assert.deepEqual(cold.participants, [], "association permits an opening but supplies no attendance");
        } else if (!fromEntrance) {
          assert(cold.participants.some((row) => row.characterId === "a"));
        }
        if (opensAtEntrance) {
          assert.deepEqual(cold.activeIds, scenario === "entrance-resident" ? ["a"] : []);
          assert.equal(cold.visitEvent, "place");
          assert.equal(publicSceneAuthority(cold).visitEventOpening, true);
        } else if (spontaneousVisit) {
          assert.deepEqual(cold.activeIds, []);
          assert.equal(cold.visitEvent, event === "local" ? "waiting" : undefined);
          assert.equal(publicSceneAuthority(cold).visitEventOpening, undefined);
          const stayed = await service.moveVenueZone(scene.id, "exterior", cold.sceneRevision);
          assert.equal(stayed.status, "active");
          assert.equal(stayed.visitEvent, cold.visitEvent, "A same-Zone request does not consume the event");
          moveId = "move-to-common";
          const moved = await service.moveVenueZone(scene.id, "common", stayed.sceneRevision);
          assert.equal(moved.status, event === "local" ? "opening" : "active");
          assert.equal(publicSceneAuthority(moved).visitEventOpening, event === "local" ? true : undefined);
          assert.equal(moved.activeIds.includes("a"), scenario !== "empty-event");
          if (scenario === "empty-event") assert.deepEqual(moved.activeIds, []);
        }
        if (spontaneousVisit) {
          assert.equal(rolls, 1);
          const second = await service.enterVenue("cafe", "common");
          assert.equal(second.status, "active");
          assert.equal(second.visitEvent, undefined);
          assert.equal(rolls, 1, "returning during the cooldown must not roll again, even after a miss");
        } else assert.equal(rolls, 0);
      }
      assert.equal(modelCalls, 0);
    } finally {
      releaseClock();
      storage.release();
    }
  });
