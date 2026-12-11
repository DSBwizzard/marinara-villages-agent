import { fixtureBeats } from "./helpers/scene-beats.fixture.mjs";
// Test cases: scene-travel/prepared-place, scene-travel/unprepared-place, scene-travel/invitation, scene-travel/revoked, scene-travel/restore, scene-travel/prose-only, scene-travel/group-visit, scene-travel/overheard, scene-travel/boundary, scene-travel/open-park-boundary, scene-travel/trespass, scene-travel/crossing-rejected, scene-travel/departure-rejected, scene-travel/resident-crossing, scene-travel/resident-departure, scene-travel/follow-after-move, scene-travel/local-permission, scene-travel/doorway-after-hours, scene-travel/mixed-speech-actions, scene-travel/declined-room, scene-travel/permission-across-doorway, scene-travel/adjacent-arrival, scene-travel/flat-doorway-witness, scene-travel/reading-steps, scene-travel/multiple-invitations, scene-travel/final-crossing-recovery, scene-travel/move-with, scene-travel/focused-access-and-disclosure
import { sceneDraftMessage } from "../packages/villages/src/shared/helpers/scene-composer.js";
import { sceneChatDraft, fixtureCrossing, crossingRows } from "./helpers/tagged-scene.fixture.js";
import { scenePromptPacket } from "./fixtures/villages-scene-writing.fixture.js";
import { sceneReadingSteps } from "../packages/villages/src/client/features/scenes/scene-dialogue.js";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { generationActorViews } from "../packages/villages/src/server/domain/rules/continuity-retrieval.js";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { defaultVenueSpace } from "../packages/villages/src/server/domain/rules/venue-model.js";
import {
  initializeVenueAccess,
  evaluateZoneAccess,
} from "../packages/villages/src/server/domain/rules/venue-access.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { fixtureSceneState } from "./helpers/village-storage.fixture.js";
import { establishPlace } from "../packages/villages/src/server/domain/rules/place-discovery.js";
import { findLocation } from "../packages/villages/src/server/domain/rules/places.js";
import { initializeRoomContinuity } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { sceneResend } from "../packages/villages/src/client/features/scenes/villages-venue-send.js";

function visitOptions(prompt: string) {
  const data = prompt.match(/^Visit choices .*?: (\[.*\])\. Move/mu);
  if (!data) return [];
  return (JSON.parse(data[1]!) as [number, string, string, string, string, string, boolean][]).map(
    ([option, actorId, venueId, zoneId, , , afterHours]) => ({ option, actorId, venueId, zoneId, afterHours }),
  );
}
const writer = (...beats: { who?: string; parts: object[] }[]) => JSON.stringify({ beats });
const mara = (...parts: object[]) => ({ who: "mara", parts });

const localCrossings = {
  boundary: {
    venue: "Crossing Hall",
    origin: "Hall",
    originDescription: "A wooden bench stands against a plaster wall.",
    destination: "Kitchen",
    destinationId: "kitchen",
    destinationDescription: "The Kitchen has a sink and a tea tray.",
    departure: '"Hey Ella, I\'ll be right back." I walk to the kitchen',
    activity: "In the kitchen, I prepare some tea.",
    approach: "Ella watches you approach the Kitchen doorway.",
    arrival: "You set the tea on the Kitchen counter.",
  },
  "open-park-boundary": {
    venue: "Riverside Park",
    origin: "Picnic Lawn",
    originDescription: "An open lawn slopes toward a pond. The grass runs continuously down to the water.",
    destination: "Pond",
    destinationId: "pond",
    destinationDescription: "Reeds grow at the open shoreline.",
    departure: '"I’ll be right back, Ella." I walk down to the pond.',
    activity: "At the pond, I crouch to watch the tadpoles.",
    approach: "Ella waves as you start down the grassy slope toward the pond.",
    arrival: "A cluster of tadpoles darts away from your reflection.",
  },
};

for (const scenario of [
  "invitation",
  "multiple-invitations",
  "prepared-place",
  "unprepared-place",
  "revoked",
  "restore",
  "prose-only",
  "group-visit",
  "overheard",
  "boundary",
  "open-park-boundary",
  "trespass",
  "crossing-rejected",
  "departure-rejected",
  "resident-crossing",
  "resident-departure",
  "follow-after-move",
] as const)
  await runCase("scene-travel/" + scenario, async () => {
    const crossing = scenario === "boundary" || scenario === "open-park-boundary" ? localCrossings[scenario] : null;
    const follow = scenario === "follow-after-move";
    const trespass = scenario === "trespass";
    const focusedVisit = [
      "invitation",
      "prepared-place",
      "unprepared-place",
      "revoked",
      "restore",
      "overheard",
      "multiple-invitations",
    ].includes(scenario);
    const location = trespass ? localCrossings["open-park-boundary"] : follow ? localCrossings.boundary : crossing;
    const remoteWalk = "I head over to Willow Hotel.";
    const beforeMove = crossing ? [crossing.departure, crossing.activity, remoteWalk] : [];
    const host = await packagedSceneServer({
      configure(world, now) {
        world.spontaneousEvents = true;
        if (location) {
          const venue = world.venues[0];
          venue.name = location.venue;
          const common = venue.zones.find((zone) => zone.id === "common")!;
          common.name = location.origin;
          common.description = location.originDescription;
          common.connectedTo.push(location.destinationId);
          venue.zones.push({
            ...defaultVenueSpace("other", location.destinationDescription),
            id: location.destinationId,
            name: location.destination,
            kind: "public",
            seen: true,
            connectedTo: ["common"],
          });
          world.venues[0] = venueFixture(venue);
          if (trespass) {
            const pond = world.venues[0].zones.find((zone) => zone.id === "pond")!;
            pond.access = { ...pond.access!, mode: "permission-required", managerIds: ["mara"] };
          }
        }
        const speaker = world.villagers[0];
        speaker.cardSnapshot.name = "Gidget";
        world.villagers.push({
          ...structuredClone(speaker),
          characterId: "ella",
          incarnation: "ella:travel",
          cardSnapshot: { ...speaker.cardSnapshot, id: "ella", name: "Ella" },
        });
        const hotel = venueFixture({
          id: "hotel",
          name: "Willow Hotel",
          zones: [
            {
              ...defaultVenueSpace("other", "A quiet spot at Willow Hotel."),
              id: "exterior",
              name: "Entrance",
              kind: "exterior",
              connectedTo: ["room"],
            },
            {
              ...defaultVenueSpace("other", "A quiet spot at Willow Hotel."),
              id: "room",
              name: "Gidget’s Room",
              kind: "restricted",
              seen: true,
              connectedTo: ["exterior"],
            },
          ],
        });
        initializeVenueAccess(hotel);
        hotel.access!.managerIds = ["mara"];
        if (scenario === "prepared-place" || scenario === "unprepared-place") {
          world.maps = [
            {
              id: "village",
              name: "Village",
              revision: 0,
              width: 100,
              height: 100,
              artwork: { id: "map-art", ref: "global-gallery:map-art", url: "/api/global-gallery/file/map-art.png" },
            },
          ];
          hotel.presentation.mapId = "village";
          for (const venue of world.venues) venue.presentation.mapId = "village";
          hotel.capabilities = [];
          hotel.category = "";
          const place = establishPlace(
            world,
            { name: hotel.name, description: "An existing hotel." },
            hotel.id,
            "village",
            "saved-place",
            now,
            scenario === "prepared-place",
          );
          place.location = hotel;
          place.knownBy.push("mara");
          for (const zone of hotel.zones!)
            initializeRoomContinuity(world, hotel.id, zone.id, zone.description, "saved-place", now);
        } else world.venues.push(hotel);
        if (scenario === "multiple-invitations") {
          const inn = structuredClone(hotel);
          Object.assign(inn, { id: "inn", name: "The Inn" });
          world.venues.push(inn);
        }
      },
      configureScene(scene) {
        if (location) scene.placeName = location.venue;
        scene.participants[0].name = "Gidget";
        scene.sceneAttendance!.occupants[0].name = "Gidget";
        scene.activeIds.push("ella");
        const witness = { characterId: "ella", name: "Ella", doing: "Listening" };
        scene.participants.push(witness);
        scene.sceneAttendance!.occupants.push({ ...witness, zoneId: "common" });
      },
    });
    let calls = 0;
    let classifications = 0;
    const walk = "I walk to the Entrance.";
    const ellaFarewell = "Sure thing, star! We'll be right here.";
    const departure = "I leave now.";
    const residentCrossing = scenario === "resident-crossing";
    const residentDeparture = scenario === "resident-departure";
    const invitation = '"Ella, would you join me in the kitchen to slice this up before Gidget eats the entire thing?"';
    const afterMoveInput = "I step into the Kitchen.";
    const waitInKitchen = "I hold out a plate.";
    const ellaArrivalLine = "Point me at the knife and I’ll slice the cake.";
    host.model.chatComplete = async (messages) => {
      const prompt = messages.map(({ content }) => content).join("\n");
      if (prompt.includes("The player asks the resident for one visit")) {
        calls++;
        assert.doesNotMatch(prompt, /Crossing choices|Resident routes|Visit choices|Scoped native access authority/);
        return {
          content: JSON.stringify({
            scene: [
              {
                kind: "speech",
                who: "mara",
                text: "You’re welcome to visit.",
                choice: "agree",
                ...(scenario === "overheard" && { whisper: "ella" }),
              },
            ],
          }),
          finishReason: "stop",
        };
      }
      if (messages[0].content.startsWith('Return only {"classes"')) {
        classifications++;
        return { content: JSON.stringify({}), finishReason: "stop" };
      }
      calls++;
      if (calls === 1) {
        const prompt = messages.map(({ content }) => content).join("\n");
        assert(!visitOptions(prompt).some((row) => row.venueId === "hotel"));
        assert.doesNotMatch(prompt, /Company choices/u);
      }
      if (follow) {
        const prompt = messages.map(({ content }) => content).join("\n");
        const speakerIds = ['["ella","mara"]', "[]", '["ella"]'][calls - 1];
        assert(
          prompt.includes('"dialogueSpeakers":' + speakerIds),
          "The fitted cast matches the current exchange " + prompt.match(/"dialogueSpeakers":\[[^\]]*\]/u)?.[0],
        );
        const submission = JSON.parse(messages.at(-2)!.content);
        assert.deepEqual(
          submission,
          calls === 1
            ? [{ kind: "speech", text: invitation, source: { spoken: 1 } }]
            : [{ kind: "private", text: calls === 2 ? afterMoveInput : waitInKitchen }],
        );
        const segments =
          calls === 1
            ? [
                { kind: "dialogue", speakerId: "mara", text: "I haven’t even had a slice yet!" },
                { kind: "dialogue", speakerId: "ella", text: "Of course. I’ll come help." },
              ]
            : calls === 2
              ? [
                  { kind: "dialogue", speakerId: "ella", text: ellaArrivalLine },
                  { kind: "crossing", who: "ella", to: "kitchen", text: "Ella comes into the Kitchen after you." },
                ]
              : [{ kind: "visible", who: "ella", text: "Ella takes the plate." }];
        if (calls === 3) return { content: JSON.stringify({ scene: segments }), finishReason: "stop" };
        return {
          content: JSON.stringify({ segments }),
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 10 },
        };
      }
      if (crossing) {
        const submitted = messages.at(-2)?.content;

        const afterMove = calls > beforeMove.length;
        const zone = afterMove ? crossing.destination : crossing.origin;
        assert.equal(
          JSON.parse(submitted!)
            .map((part: { text: string }) => part.text)
            .join(""),
          afterMove ? crossing.activity : beforeMove[calls - 1],
        );
        const location = messages
          .flatMap(({ content }) => content.split("\n"))
          .find((line) => line.startsWith('{"location":'));
        assert(location, "The Scene supplies its current location");
        const sceneLocation = JSON.parse(location).location;
        assert.equal((sceneLocation.zone ?? sceneLocation.player.zone).name, zone);
        const segments =
          calls === 1
            ? [
                { kind: "dialogue", speakerId: "ella", text: ellaFarewell },
                { kind: "narration", text: crossing.approach },
              ]
            : [
                {
                  kind: "narration",
                  ...(afterMove && { actors: ["player"] }),
                  text: afterMove ? crossing.arrival : crossing.approach,
                },
              ];
        return {
          content: JSON.stringify({ segments }),
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 10 },
        };
      }
      if (residentCrossing || residentDeparture) {
        const routes = crossingRows(messages.at(-1)!.content);
        assert(routes.some(([, actor, destination]) => actor === "mara" && destination === "exterior"));
        assert(routes.some(([, actor, destination]) => actor === "mara" && destination === null));
        return {
          content: JSON.stringify({
            segments: [
              { kind: "dialogue", speakerId: "mara", text: "I'll go check on something." },
              ...(residentCrossing
                ? [{ kind: "dialogue", speakerId: "ella", text: "Bring us something good.", presentation: "aside" }]
                : []),
              ...(residentCrossing
                ? [{ kind: "dialogue", speakerId: "mara", text: "There is a breeze outside." }]
                : []),
              { kind: "dialogue", speakerId: "ella", text: "We can stay here a while." },
              residentCrossing
                ? { kind: "crossing", who: "mara", to: "exterior", text: "Gidget slips out through the door." }
                : { kind: "departure", who: "mara", text: "Gidget waves and heads home." },
            ],
            ...(residentCrossing
              ? {
                  keep: [
                    {
                      id: "resident-move-0",
                      for: ["mara"],
                      owner: "mara",
                      class: "desire",
                      text: "I want to spend more time outdoors.",
                      independent: true,
                      source: ["self"],
                    },
                    {
                      for: ["mara"],
                      owner: "mara",
                      class: "perspective",
                      current: true,
                      about: ["player"],
                      text: "Gidget is pleased the player asked.",
                      source: [{ segment: "missing-note-source" }],
                    },
                  ],
                }
              : {}),
          }),
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 10 },
        };
      }
      if (scenario === "crossing-rejected" || scenario === "departure-rejected") {
        const attempted =
          scenario === "crossing-rejected"
            ? {
                type: "move",
                id: "cross",
                who: "player",
                to: "exterior",
                at: "door",
                independent: true,
                source: [
                  { input: walk, ground: { kind: "visible-action", to: ["mara", "ella"], at: "start" } },
                  { segment: "door", perceive: { kind: "seen", by: ["player"] } },
                ],
              }
            : {
                type: "scene.end",
                id: "cross",
                at: "door",
                independent: true,
                source: [{ input: departure, ground: { kind: "visible-action", to: ["mara", "ella"] } }],
              };
        return {
          content:
            scenario === "crossing-rejected"
              ? JSON.stringify({
                  beats: [{ who: "player", parts: [{ visible: "You step out of the Mill.", choice: "cross 99999" }] }],
                })
              : JSON.stringify({
                  segments: [{ kind: "narration", id: "door", text: "You step out of the Mill." }],
                  commands: [attempted],
                }),
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 10 },
        };
      }
      return {
        content: JSON.stringify(
          calls === 1
            ? scenario === "group-visit" || scenario === "overheard"
              ? {
                  segments: [
                    {
                      kind: "dialogue",
                      speakerId: "mara",
                      text: "Come on — both of you, come with me, it's the Willow. I'll walk you over right now to my room.",
                      ...(scenario === "overheard" ? { delivery: "whisper", targetId: "ella" } : {}),
                    },
                    ...(scenario === "group-visit"
                      ? [{ kind: "departure", who: "ella", text: "Ella waves goodbye and heads out." }]
                      : []),
                  ],
                  ...(scenario === "group-visit"
                    ? {
                        keep: [
                          {
                            id: "collection-desire",
                            for: ["mara"],
                            owner: "mara",
                            class: "desire",
                            text: "I want to share my collection.",
                            independent: true,
                            source: ["self"],
                          },
                        ],
                      }
                    : {}),
                }
              : {
                  segments: [
                    { id: "assent", kind: "dialogue", speakerId: "mara", text: "My room? Oh — yeah, sure!" },
                    {
                      id: "offer",
                      kind: "dialogue",
                      speakerId: "mara",
                      text: "Come on, then — I'll walk you over.",
                    },
                  ],
                  commands:
                    scenario === "prose-only"
                      ? undefined
                      : [
                          {
                            id: "invite",
                            type: "access.decide",
                            at: "offer",
                            source: [{ segment: "assent" }, { segment: "offer" }],
                            by: "mara",
                            venue: "hotel",
                            zone: "room",
                            decision: { outcome: "invite-later", visitor: "player" },
                          },
                        ],
                }
            : { segments: [{ id: "welcome", kind: "narration", text: "Light falls across the floor." }] },
        ),
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    };
    const getActive = () => host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    const turn = (id: string, revision: number, submissionId: string, message: string, destination?: string) =>
      host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: id,
          submissionId,
          ...(destination
            ? { message, accessRequest: { actorId: "mara", venueId: destination, zoneId: "room", duration: "visit" } }
            : sceneChatDraft(message)),
          mode: "chat",
          targetId: location ? undefined : "mara",
          expectedSceneRevision: revision,
        },
      });
    try {
      const before = (await getActive()).json().session;
      if (trespass) {
        const cross = {
          sessionId: before.id,
          zoneId: "pond",
          operationId: "cross-pond",
          expectedSceneRevision: before.sceneRevision,
          trespass: true,
        };
        const move = (payload: typeof cross | Omit<typeof cross, "trespass">) =>
          host.app.inject({ method: "POST", url: "/api/villages/rooms/zone", payload });
        const crossed = await move(cross);
        assert.equal(crossed.statusCode, 200, crossed.body);
        assert.equal(crossed.json().session.zoneId, "pond");
        assert.equal(crossed.json().session.trespassing, true);
        assert.equal((await getActive()).json().session.trespassing, true);
        assert.equal((await move(cross)).statusCode, 200);
        const { trespass: _, ...ordinary } = cross;
        assert.equal((await move(ordinary)).statusCode, 409, "A move receipt cannot be replayed in a different mode.");
        const left = await move({
          ...ordinary,
          zoneId: "common",
          operationId: "leave-pond",
          expectedSceneRevision: (await getActive()).json().session.sceneRevision,
        });
        assert.equal(left.statusCode, 200, left.body);
        assert.equal(left.json().session.zoneId, "common");
        assert.equal(left.json().session.trespassing, undefined);
        assert.equal((await move(cross)).json().session.zoneId, "common", "A late replay cannot cross again.");
        assert.equal(calls, 0, "Crossing and departure purchase no Scene reply.");
        return;
      }
      if (follow) {
        const hallReply = await turn(before.id, before.sceneRevision, "invite-ella", invitation);
        assert.equal(hallReply.statusCode, 200, hallReply.body);
        assert.equal(hallReply.json().session.zoneId, "common");
        const move = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/zone",
          payload: {
            sessionId: before.id,
            zoneId: "kitchen",
            operationId: "move-to-kitchen",
            expectedSceneRevision: hallReply.json().session.sceneRevision,
          },
        });
        assert.equal(move.statusCode, 200, move.body);
        const moved = move.json().session;
        assert.equal(moved.zoneId, "kitchen");
        assert.deepEqual(moved.activeIds, []);
        assert.equal(calls, 1, "Player Move makes no model call and leaves resident choices open");
        const afterMove = await turn(moved.id, moved.sceneRevision, "after-move", afterMoveInput);
        assert.equal(afterMove.statusCode, 200, afterMove.body);
        const arrived = afterMove.json().session;
        assert.deepEqual(arrived.activeIds, ["ella"]);
        const kitchenSpeech = host.scene().lines.find((line) => line.content === ellaArrivalLine);
        assert.equal(kitchenSpeech?.zoneId, "common");
        assert.deepEqual(kitchenSpeech.heardBy.toSorted(), ["ella", "mara", "player"]);
        assert.equal(calls, 2);
        const current = (await getActive()).json().session;
        const next = await turn(current.id, current.sceneRevision, "plate", waitInKitchen);
        assert.equal(next.statusCode, 200, next.body);
        assert.equal(calls, 3);
        return;
      }
      if (residentCrossing || residentDeparture) {
        const outcome = await turn(before.id, before.sceneRevision, "resident-leaves", "I've got some time to chat.");
        assert.equal(outcome.statusCode, 200, outcome.body);
        const after = outcome.json().session;
        assert.equal(after.id, before.id);
        assert.equal(after.zoneId, before.zoneId);
        assert.deepEqual(after.activeIds, ["ella"]);
        assert.deepEqual((await getActive()).json().session.activeIds, ["ella"]);
        assert.equal(calls, 1);
        const saved = host.scene();
        assert(saved.lines.find((line) => line.content === "I'll go check on something.")?.heardBy.includes("player"));
        const world = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
        const receipt = world.episodes.records.at(-1)!.commandReceipts[0];
        if (residentCrossing) {
          assert.equal(receipt.movement?.zoneId, "exterior");
          const aside = saved.lines.find((line) => line.content === "Bring us something good.");
          assert.equal(aside?.presentation, "aside");
          assert.equal(aside.asideFor, saved.lines.find((line) => line.content === "I'll go check on something.")?.id);
          assert.deepEqual(aside.heardBy.toSorted(), ["ella", "mara", "player"]);
          assert(!world.continuity.versions.some(({ text }) => text === "Gidget is pleased the player asked."));
          assert(outcome.body.includes("There is a breeze outside."));
          assert(saved.lines.find((line) => line.content === "There is a breeze outside.")?.heardBy.includes("player"));
          const move = await host.app.inject({
            method: "POST",
            url: "/api/villages/rooms/zone",
            payload: {
              sessionId: after.id,
              zoneId: "exterior",
              operationId: "follow-resident",
              expectedSceneRevision: after.sceneRevision,
            },
          });
          assert.equal(move.statusCode, 200, move.body);
          const followed = move.json().session;
          assert.equal(followed.zoneId, "exterior");
          assert.deepEqual(followed.activeIds, ["mara"]);
          assert.equal(calls, 1, "The destination cast is returned before another turn");
        } else {
          assert.equal(receipt.departure?.actorId, "mara");
          assert(saved.departedIds?.includes("mara"));
        }
        return;
      }
      if (scenario === "crossing-rejected" || scenario === "departure-rejected") {
        const local = await turn(
          before.id,
          before.sceneRevision,
          "walk-out",
          scenario === "departure-rejected" ? departure : walk,
        );
        assert.equal(local.statusCode, 502, scenario + ": " + local.body);
        const recovered = await getActive();
        const source = recovered.json().session;
        assert.equal(source.id, before.id);
        assert.equal(source.zoneId, before.zoneId);
        assert.equal(source.status, "active");
        assert.equal(calls, 1);
        assert.notEqual(source.latestTurn?.published, true);
        assert.equal(source.operation.stage, "draft");
        const operation = await host.app.inject({
          method: "GET",
          url: "/api/villages/rooms/browser/operations/walk-out",
        });
        assert.equal(operation.json().operation.input.message, scenario === "departure-rejected" ? departure : walk);
        const world = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
        assert(!world.episodes.records.some((e) => e.submissionId === "walk-out"));
        assert(!recovered.body.includes("The crossing didn't go through."));
        assert(!host.scene().navigationReceipts?.length);
        assert(!recovered.body.includes("You step out of the Mill."));
        return;
      }
      if (crossing) {
        let current = before;
        for (const [index, message] of beforeMove.entries()) {
          const result = await turn(current.id, current.sceneRevision, "before-move-" + index, message);
          assert.equal(result.statusCode, 200, result.body);
          current = result.json().session;
          assert.equal(current.id, before.id);
          assert.equal(current.zoneId, before.zoneId);
          assert.equal(current.latestTurn.published, true);
          assert.equal(current.travel, undefined);
        }
        const farewell = host.scene().lines.find((line) => line.content === ellaFarewell);
        assert.equal(farewell?.zoneId, before.zoneId);
        assert(farewell.heardBy.includes("ella"));
        assert.equal(calls, beforeMove.length);
        assert(!host.scene().lines.some((line) => line.content === crossing.arrival));
        const move = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/zone",
          payload: {
            sessionId: before.id,
            zoneId: crossing.destinationId,
            operationId: "explicit-move",
            expectedSceneRevision: current.sceneRevision,
          },
        });
        assert.equal(move.statusCode, 200, move.body);
        const moved = move.json().session;
        assert.equal(moved.id, before.id);
        assert.equal(moved.zoneId, crossing.destinationId);
        const reused = await turn(before.id, moved.sceneRevision, "explicit-move", crossing.departure);
        assert.equal(reused.statusCode, 409, reused.body);
        assert.equal(calls, beforeMove.length, "Explicit Move and rejected ID reuse both skip generation");
        const arrived = await turn(moved.id, moved.sceneRevision, "after-move", crossing.activity);
        assert.equal(arrived.statusCode, 200, arrived.body);
        const arrival = host.scene().lines.find((line) => line.content === crossing.arrival);
        assert.equal(arrival?.zoneId, crossing.destinationId);
        assert(!arrival.heardBy.includes("ella"));
        assert.equal(calls, beforeMove.length + 1);
        return;
      }
      const request = await turn(
        before.id,
        before.sceneRevision,
        "ask-hotel",
        "Gidget, could I visit your room at Willow Hotel?",
        focusedVisit ? "hotel" : undefined,
      );
      if (scenario === "overheard") {
        assert.equal(request.statusCode, 502, request.body);
        assert(!request.body.includes("both of you"));
        const saved = await createVillageRepository(() => host.documents as never).readAuthority();
        assert.deepEqual(saved.venues.find((row) => row.id === "hotel")?.access?.permissions, []);
        assert.equal(calls, 1);
        return;
      }
      assert.equal(request.statusCode, 200, request.body);
      let source = request.json().session;
      assert.equal(source.placeId, "mill");
      if (scenario === "prose-only" || scenario === "group-visit") {
        assert.equal(source.travel, undefined);
        const saved = await createVillageRepository(() => host.documents as never).readAuthority();
        assert.deepEqual(saved.venues.find((row) => row.id === "hotel")?.access?.permissions, []);
        assert.equal(calls, 1);
        return;
      }
      if (scenario === "multiple-invitations") {
        const next = await turn(source.id, source.sceneRevision, "ask-inn", "Could I also visit the inn?", "inn");
        assert.equal(next.statusCode, 200, next.body);
        source = next.json().session;
        assert.equal(source.travel?.label, "The Inn");
        const chosen = source.travel;
        const entered = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms",
          payload: {
            expectedSceneRevision: source.sceneRevision,
            travel: { sourceId: source.id, offerId: chosen.id },
          },
        });
        assert.equal(entered.statusCode, 200, entered.body);
        const arrived = entered.json().session;
        assert.deepEqual([arrived.placeId, arrived.zoneId], ["inn", "room"]);
        const world = await createVillageRepository(() => host.documents as never).readAuthority();
        assert.equal(findLocation(world, "inn")!.access!.permissions[0].sceneId, arrived.id);
        assert.equal(findLocation(world, "hotel")!.access!.permissions[0].sceneId, null);
        assert.equal(calls, 2);
        return;
      }
      if (scenario === "unprepared-place") {
        assert.equal(source.travel, undefined);
        const world = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
        assert.equal(findLocation(world, "hotel")!.access!.permissions.length, 1, "the future invitation survives");
        assert.equal(calls, 1);
        return;
      }
      assert.equal(source.travel?.label, "Willow Hotel");
      assert.deepEqual(Object.keys(source.travel).sort(), ["id", "label"]);
      assert(!request.body.includes("grantId"));
      assert(host.scene().lines.some((line) => line.heardBy.includes("ella")));
      const travel = (revision = source.sceneRevision) =>
        host.app.inject({
          method: "POST",
          url: "/api/villages/rooms",
          payload: {
            travel: { sourceId: source.id, offerId: source.travel.id },
            expectedSceneRevision: revision,
          },
        });

      const stale = await travel(source.sceneRevision + 1);
      assert.equal(stale.statusCode, 409, stale.body);
      assert.equal((await getActive()).json().session.id, source.id);
      const repository = createVillageRepository(() => host.documents as never);
      if (scenario === "revoked") {
        await repository.mutateAuthority(
          (world) => {
            world.venues.find((row) => row.id === "hotel")!.access!.permissions[0].revoked = true;
          },
          { memories: true },
        );
        const refused = await travel();
        assert.equal(refused.statusCode, 409, refused.body);
        assert.equal((await getActive()).json().session.id, source.id);
        assert.equal(host.scene().status, "active");
        assert.equal((await getActive()).json().session.travel, undefined);
        assert.equal(calls, 1);
        return;
      }
      if (scenario === "restore") {
        const update = host.documents.update;
        let fail = true;
        host.documents.update = async (input) => {
          if (input.id === "villages-venue-visit-browser" && input.data?.status === "closed" && fail) {
            fail = false;
            throw Error("Interrupted after the destination became active.");
          }
          return update(input);
        };
        const interrupted = await travel();
        assert.equal(interrupted.statusCode, 500, interrupted.body);
      }
      const response = await travel();
      assert.equal(response.statusCode, 200, response.body);
      const arrived = response.json().session;
      assert.notEqual(arrived.id, source.id);
      assert.equal(arrived.status, "active");
      assert.equal(arrived.visitEventOpening, undefined);
      assert.equal(arrived.placeId, "hotel");
      assert.equal(arrived.zoneId, "room");
      assert.deepEqual(arrived.activeIds, [], "an invitation grants entry without transporting the resident");
      assert.deepEqual(arrived.lines, []);
      assert.equal(host.scene().status, "closed");
      assert.equal(calls, 1, "travel itself makes no model call");
      assert.equal((await travel()).json().session.id, arrived.id);
      const world = await repository.readAuthority({ memories: true });
      assert.equal(findLocation(world, "hotel")!.access!.permissions[0].sceneId, arrived.id);
      assert.equal(classifications, 0, "A prepared Place needs no Class generation");
      if (scenario === "prepared-place") assert.equal(world.worldPlaces.places.hotel.prepared, true);
      assert.equal(world.recentVisitRolls?.hotel, undefined, "Invited Visit skips the spontaneous opening roll");
      const next = await turn(arrived.id, arrived.sceneRevision, "arrived", "Thanks for bringing me up.");
      assert.equal(next.statusCode, 200, next.body);
      const saved = fixtureSceneState(host.records.get("villages-venue-visit-" + arrived.id).data, host.records);
      assert(!saved.lines.some((line) => line.heardBy.includes("mara")));
      assert(saved.lines.every((line) => !line.heardBy.includes("ella")));
      assert.equal(calls, 2);
    } finally {
      await host.stop();
    }
  });

await runCase("scene-travel/local-permission", async () => {
  for (const mode of [
    "invite",
    "whisper",
    "conditional",
    "choice-owner",
    "wrong-owner",
    "wrong-kind",
    "unlisted",
    "unrelated",
  ]) {
    const host = await packagedSceneServer({
      configure(world) {
        world.spontaneousEvents = false;
        const venue = world.venues[0];
        venue.access!.managerIds = ["mara"];
        venue.zones!.find((zone) => zone.id === "common")!.connectedTo!.push("airstrip");
        venue.zones!.push({
          ...defaultVenueSpace("other"),
          id: "airstrip",
          name: "Airstrip",
          description: "An unfenced grass airstrip.",
          kind: "restricted",
          connectedTo: ["common"],
          seen: true,
        });
        venue.zones!.find((zone) => zone.id === "common")!.connectedTo!.push("unseen-room");
        venue.zones!.push({
          ...defaultVenueSpace("other"),
          id: "unseen-room",
          name: "Unseen private room",
          description: "A private room beside the entrance.",
          kind: "restricted",
          connectedTo: ["common"],
          seen: false,
        });
        initializeVenueAccess(venue);
        venue.zones!.find((zone) => zone.id === "airstrip")!.access!.mode = "permission-required";
        venue.zones!.find((zone) => zone.id === "unseen-room")!.access!.mode = "permission-required";
        if (mode === "whisper") {
          const resident = structuredClone(world.villagers[0]);
          resident.characterId = "leo";
          resident.incarnation = "leo:local-invite";
          resident.cardSnapshot.id = "leo";
          resident.cardSnapshot.name = "Leo";
          world.villagers.push(resident);
        }
      },
      configureScene(scene) {
        if (mode !== "whisper") return;
        const person = { characterId: "leo", name: "Leo", doing: "Listening" };
        scene.activeIds.push("leo");
        scene.participants.push(person);
        scene.sceneAttendance!.occupants.push({ ...person, zoneId: "common" });
      },
    });
    let calls = 0;
    host.model.chatComplete = async (messages) => {
      calls++;
      const prompt = messages.map((message) => message.content).join("\n");
      const choices = visitOptions(prompt);
      const option = choices.find((choice: { zoneId: string }) => choice.zoneId === "airstrip")?.option;
      assert(option, "The actual fitted reply includes the host's same-Venue invitation option");
      assert(prompt.includes("[speaker] [choice N]:"));
      if (mode === "unrelated")
        assert(
          !choices.some((choice: { zoneId: string }) => choice.zoneId === "unseen-room"),
          "Unrelated ordinary chat does not list unseen local Zones",
        );
      return {
        content:
          mode === "conditional" || mode === "unrelated"
            ? writer(mara({ words: mode === "conditional" ? "Ask me after lunch first." : "Just a quiet afternoon." }))
            : writer(
                { parts: [{ visible: "A breeze stirs the grass." }] },
                {
                  who: mode === "choice-owner" ? undefined : mode === "wrong-owner" ? "player" : "mara",
                  parts: [
                    {
                      words: "Yes, go take a look at the Airstrip.",
                      choice: mode === "unlisted" ? 99 : mode === "wrong-kind" ? "move" : option,
                      ...(mode === "whisper" && { whisper: "leo" }),
                    },
                  ],
                },
              ),
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    };
    try {
      const before = (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
      const input = {
        sessionId: before.id,
        ...sceneChatDraft(mode === "unrelated" ? "How is your afternoon?" : "May I look around the Airstrip?"),
        mode: "chat",
        submissionId: "local-invite",
        expectedSceneRevision: before.sceneRevision,
      };
      const response = await host.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload: input });
      if (["unlisted", "whisper", "wrong-owner", "wrong-kind"].includes(mode)) {
        assert.equal(response.statusCode, 502, response.body);
        assert(!response.body.includes("Yes, go take a look at the Airstrip."));
        const world = await createVillageRepository(() => host.documents as never).readAuthority();
        assert.equal(world.venues[0].access!.permissions.length, 0);
        continue;
      }
      assert.equal(response.statusCode, 200, response.body);
      const scene = response.json().session;
      assert.equal(scene.id, before.id);
      assert.equal(scene.travel, undefined, "A local permission uses ordinary Move in the same Scene");
      const world = await createVillageRepository(() => host.documents as never).readAuthority();
      const venue = world.venues[0],
        zone = venue.zones!.find((zone) => zone.id === "airstrip")!;
      const granted = mode === "invite" || mode === "choice-owner";
      assert.equal(venue.access!.permissions.length, granted ? 1 : 0);
      if (!granted) continue;
      const grant = venue.access!.permissions[0];
      assert.equal(grant.sceneId, scene.id);
      assert.equal(grant.duration, "visit");
      assert.equal(grant.accompaniedBy, null);
      assert.equal(evaluateZoneAccess(venue, zone, "player", { sceneId: scene.id }).allowed, true);
      assert.equal(evaluateZoneAccess(venue, zone, "player", { sceneId: "another-scene" }).allowed, false);
      const replay = await host.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload: input });
      assert.equal(replay.statusCode, 200, replay.body);
      assert.equal(calls, 1, "A saved invitation replay buys no reply and adds no new permission");
      const moved = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/zone",
        payload: {
          sessionId: scene.id,
          zoneId: "airstrip",
          operationId: "use-local-permission",
          expectedSceneRevision: scene.sceneRevision,
          follow: true,
        },
      });
      assert.equal(moved.statusCode, 200, moved.body);
      assert.equal(moved.json().session.zoneId, "airstrip");
      assert.equal(moved.json().session.trespassing, undefined);
      assert.equal(calls, 1, "Walking an invited safe route makes no model call");
    } finally {
      await host.stop();
    }
  }
});

await runCase("scene-travel/doorway-after-hours", async () => {
  const host = await packagedSceneServer({
    configure(world, now) {
      const venue = world.venues[0];
      venue.access!.managerIds = ["mara"];
      const weekday = new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(new Date(now));
      venue.zones!.find((zone) => zone.id === "common")!.access!.visitorHours = [
        { days: [weekday === "Monday" ? "Tuesday" : "Monday"], start: "07:00", end: "16:00" },
      ];
    },
    configureScene(scene) {
      scene.zoneId = "exterior";
      scene.activeIds = [];
      scene.participants = [];
      scene.accompanying = [];
    },
  });
  let calls = 0;
  host.model.chatComplete = async (messages, options) => {
    calls++;
    assert.equal((options as { responseFormat?: unknown }).responseFormat, undefined);
    const prompt = messages.map(({ content }) => content).join("\n");
    assert.ok(prompt.includes("Write plain paragraphs.") || prompt.includes('{"scene":['));
    const choices = visitOptions(prompt);
    const choice = choices.find(
      (row: { actorId: string; zoneId: string }) => row.actorId === "mara" && row.zoneId === "common",
    );
    assert(choice?.afterHours);
    return {
      content:
        calls === 3
          ? writer(mara({ words: "Quiet words spoken elsewhere." }))
          : writer(
              mara({
                words: "Come into the Common room.",
                choice: calls === 1 ? 999 : choice.option,
                ...(calls === 2 && { whisper: "unavailable-listener" }),
              }),
            ),
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 10 },
    };
  };
  const world = () => createVillageRepository(() => host.documents as never).readAuthority();
  const input = () => ({
    sessionId: "browser",
    mode: "contact",
    targetId: "mara",
    contact: { kind: "call", boundaryZoneId: "common" },
    message: 'I call, "Mara, may I come in?"',
    expectedSceneRevision: host.scene().sceneRevision,
  });
  const send = async (id: string, payload = input(), replace?: string) => {
    const current = replace
      ? await host.app.inject({ method: "GET", url: `/api/villages/rooms/browser/operations/${replace}` })
      : undefined;
    if (current) assert.equal(current.statusCode, 200, current.body);
    return host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: { ...payload, ...sceneResend(current?.json().operation ?? null, payload, id) },
    });
  };
  try {
    const initial = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(initial.statusCode, 200, initial.body);
    assert.deepEqual(initial.json().session.activeIds, []);
    const declined = await send("invalid-doorway-invitation");
    assert.equal(declined.statusCode, 502, declined.body);
    assert(!declined.body.includes("Come into the Common room."));
    assert.deepEqual((await world()).venues[0].access!.permissions, []);
    const unheard = await send("unheard-doorway-invitation", input(), "invalid-doorway-invitation");
    assert.equal(unheard.statusCode, 502, unheard.body);
    assert(!unheard.body.includes("Come into the Common room."));
    assert.deepEqual((await world()).venues[0].access!.permissions, []);
    const silent = await send("unheard-doorway-dialogue", input(), "unheard-doorway-invitation");
    assert.equal(silent.statusCode, 200, silent.body);
    assert(
      silent.json().session.lines.some((line: { content: string }) => line.content === "Quiet words spoken elsewhere."),
    );
    assert.deepEqual((await world()).venues[0].access!.permissions, []);
    const invitation = input();
    const spoken = await send("valid-doorway-invitation", invitation);
    assert.equal(spoken.statusCode, 200, spoken.body);
    assert.equal(spoken.json().session.zoneId, "exterior");
    const saved = (await world()).venues[0];
    assert.deepEqual(
      spoken.json().session.lines.map(({ content }: { content: string }) => content),
      ["Come into the Common room."],
    );
    assert.equal(saved.access!.permissions[0]?.outsideHours, true);
    assert.equal((await send("valid-doorway-invitation", invitation)).statusCode, 200);
    const moved = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/zone",
      payload: {
        sessionId: "browser",
        zoneId: "common",
        operationId: "move-after-invitation",
        expectedSceneRevision: host.scene().sceneRevision,
      },
    });
    assert.equal(moved.statusCode, 200, moved.body);
    assert.equal(moved.json().session.zoneId, "common");
    assert.equal(calls, 4);
  } finally {
    await host.stop();
  }
});

await runCase("scene-travel/mixed-speech-actions", async () => {
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      const venue = world.venues[0];
      venue.access!.managerIds = ["mara"];
      venue.zones!.find((zone) => zone.id === "common")!.connectedTo.push("workshop");
      venue.zones!.push({
        ...defaultVenueSpace("other"),
        id: "workshop",
        name: "Workshop",
        description: "A workbench beside a wall of tools.",
        kind: "restricted",
        connectedTo: ["common"],
        seen: true,
      });
      initializeVenueAccess(venue);
      venue.zones!.find((zone) => zone.id === "workshop")!.access!.mode = "permission-required";
    },
  });
  let calls = 0;
  host.model.chatComplete = async (messages) => {
    calls++;
    const prompt = messages.map(({ content }) => content).join("\n");
    assert.doesNotMatch(prompt, /Company choices/u);
    const grant = visitOptions(prompt).find(({ actorId, zoneId }) => actorId === "mara" && zoneId === "workshop");
    assert(grant);
    return {
      content: writer(
        mara({ words: "Come into the Workshop.", choice: grant.option }, { words: "I can show you the workbench." }),
      ),
      finishReason: "stop",
    };
  };
  try {
    const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    const reply = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        submissionId: "mixed-speech",
        expectedSceneRevision: active.json().session.sceneRevision,
        ...sceneChatDraft('"Mara, may I enter the Workshop, and will you come with me?"'),
        mode: "chat",
      },
    });
    assert.equal(reply.statusCode, 200, reply.body);
    assert.equal(reply.json().session.zoneId, "common");
    const repository = createVillageRepository(() => host.documents as never);
    const world = await repository.readAuthority({ memories: true });
    assert.equal(world.venues[0].access!.permissions.length, 1);
    assert.deepEqual(
      world.episodes.records.at(-1)!.commandReceipts.map(({ kind }) => kind),
      ["access"],
    );
    assert.equal(calls, 1);
  } finally {
    await host.stop();
  }
});

await runCase("scene-travel/declined-room", async () => {
  for (const route of ["declined", "elsewhere", "via-declined", "alternate", "permission"]) {
    const invitation = route === "permission";
    const host = await packagedSceneServer({
      rawCompletion: true,
      configure(world) {
        const venue = world.venues[0];
        const common = venue.zones!.find((row) => row.id === "common")!;
        const entrance = venue.zones!.find((row) => row.id === "exterior")!;
        common.connectedTo = ["back", "porch"];
        entrance.connectedTo = route === "alternate" ? ["back", "porch"] : ["back"];
        for (const id of ["back", "porch"]) {
          venue.zones!.push({
            ...structuredClone(common),
            id,
            name: id === "back" ? "Back Room" : "Porch",
            connectedTo: ["common", ...(entrance.connectedTo.includes(id) ? ["exterior"] : [])],
          });
        }
        initializeVenueAccess(venue);
        if (invitation) {
          venue.access!.managerIds = ["mara"];
          const policy = venue.zones!.find((zone) => zone.id === "back")!.access!;
          policy.mode = "permission-required";
        }
      },
      configureScene(scene, world) {
        const incarnation = world.villagers[0].incarnation!;
        scene.movementAgreements = [
          { actorId: "mara", incarnation, from: "common", zoneId: "common", following: true },
        ];
        scene.companyRefusals = [
          { actorId: "mara", incarnation, refusedAt: { back: world.venues[0].access!.revision } },
        ];
      },
    });
    let calls = 0;
    try {
      const active = async () =>
        (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
      host.model.chatComplete = async (messages) => {
        calls++;
        const prompt = messages.at(-1)!.content;
        assert.doesNotMatch(prompt, /Company choices|Declined Zones for company/u);
        const choice = invitation
          ? visitOptions(prompt).find((row) => row.actorId === "mara" && row.zoneId === "back")?.option
          : undefined;
        if (invitation) assert(choice);
        return {
          content: writer(mara({ words: invitation ? "You can go in." : "I'll wait nearby.", choice })),
          finishReason: "stop",
        };
      };
      const turn = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId: "continue",
          mode: "chat",
          expectedSceneRevision: (await active()).sceneRevision,
          ...sceneChatDraft('"Shall we take a look around?"'),
        },
      });
      assert.equal(turn.statusCode, 200, turn.body);
      const zoneId =
        route === "elsewhere" ? "porch" : ["via-declined", "alternate"].includes(route) ? "exterior" : "back";
      const move = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/zone",
        payload: {
          sessionId: "browser",
          zoneId,
          operationId: "take-route",
          expectedSceneRevision: (await active()).sceneRevision,
          follow: true,
        },
      });
      assert.equal(move.statusCode, 200, move.body);
      const joined = ["elsewhere", "alternate"].includes(route);
      assert.equal(move.json().session.zoneId, zoneId);
      assert.equal(move.json().session.activeIds.includes("mara"), joined, route);
      const navigation = host.scene().navigationReceipts!.at(-1)!;
      assert.equal(navigation.companions?.includes("mara") ?? false, joined);
      if (route === "alternate") assert.deepEqual(navigation.path, ["common", "porch", "exterior"]);
      assert.equal(calls, 1);
    } finally {
      await host.stop();
    }
  }
});

await runCase("scene-travel/permission-across-doorway", async () => {
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      const venue = world.venues[0];
      venue.access!.managerIds = ["mara"];
      venue.zones!.find((zone) => zone.id === "common")!.connectedTo!.push("back-room");
      venue.zones!.push({
        ...defaultVenueSpace("other"),
        id: "back-room",
        name: "Back Room",
        description: "A chair sits beside the window.",
        kind: "restricted",
        seen: true,
        connectedTo: ["common"],
      });
      initializeVenueAccess(venue);
      venue.zones!.find((zone) => zone.id === "back-room")!.access!.mode = "permission-required";
    },
  });
  let calls = 0;
  host.model.chatComplete = async (messages) => {
    calls++;
    if (calls === 1) return { content: writer(mara({ words: "I can hear you." })), finishReason: "stop" };
    const reminder = messages.at(-1)!.content;
    assert(reminder.includes("Audible one Zone away"));
    const choices = visitOptions(reminder);
    const grant = choices.find((row: { zoneId: string }) => row.zoneId === "back-room");
    assert(grant);
    return {
      content: writer(
        mara({ visible: "She rests her shoulder against the frame.", ...(calls === 2 && { choice: grant.option }) }),
        { parts: [{ visible: "A scratchy voice carries through the opening." }] },
        { who: "player", parts: [{ visible: "You fold the note into your sleeve." }] },
        mara(
          { words: "The chair in there belonged to my aunt." },
          ...(calls === 2 ? [] : [{ words: "You can use the back room today.", choice: grant.option }]),
        ),
      ),
      finishReason: "stop",
    };
  };
  try {
    const active = () => host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    const send = (id: string, text: string, old?: any, attempt = "") => {
      const input = {
        mode: "chat",
        sessionId: "browser",
        expectedSceneRevision: host.scene().sceneRevision,
        ...sceneDraftMessage([
          { kind: "say", text },
          { kind: "do", text: attempt },
        ]),
      };
      return host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: { ...input, ...sceneResend(old ?? null, input, id) },
      });
    };
    await active();
    const greet = await send("speak-in-common", '"Hello, Mara."');
    assert.equal(greet.statusCode, 200, greet.body);
    const move = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/zone",
      payload: {
        sessionId: "browser",
        zoneId: "back-room",
        operationId: "cross-alone",
        expectedSceneRevision: host.scene().sceneRevision,
        trespass: true,
      },
    });
    assert.equal(move.statusCode, 200, move.body);
    assert.equal(move.json().session.trespassing, true);
    assert.equal(host.scene().trespass?.zoneId, "back-room");
    assert(!move.json().session.activeIds.includes("mara"));
    const words = '"Can I stay here?"';
    const attempt = "I tuck the note away.";
    const unseen = await send("impossible-gesture", words, undefined, attempt);
    assert.equal(unseen.statusCode, 502, unseen.body);
    assert(!unseen.body.includes("rests her shoulder"));
    const world = () => createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
    assert(!(await world()).venues[0].access!.permissions.some((p) => p.zoneId === "back-room"));
    const op = (await active()).json().session.operation;
    assert.equal(op.stage, "draft");
    const heard = await send("heard-through-door", words, op, attempt);
    assert.equal(heard.statusCode, 200, heard.body);
    assert(
      (await world()).venues[0].access!.permissions.some((p) => p.zoneId === "back-room" && p.visitorId === "player"),
    );
    const now = (await active()).json().session;
    assert(!now.trespassing);
    assert.equal(host.scene().trespass, undefined);
    assert(!now.activeIds.includes("mara"));
    const ep = (await world()).episodes.records.at(-1)!;
    const answer = ep.segments.find((line) => line.content.includes("my aunt"));
    assert(answer?.heardBy.includes("player"));
    assert(answer.viaDoorway);
    const action = ep.segments.find((line) => line.content.includes("fold the note"))!;
    assert(!ep.segments.some((line) => line.content.includes("scratchy voice")));
    assert.equal(action.performedBy, "player");
    const committed = await world();
    for (const id of ["player", "mara"]) {
      const actor = continuityActor(committed, id)!;
      const recalled = actorEpisodeView(ep, committed.continuity, actor, committed.episodes)!.segments;
      assert(recalled.some((part) => part.text === answer.content));
      assert.equal(
        recalled.some((part) => part.text === action.content),
        id === "player",
      );
      assert(!recalled.some((part) => part.text.includes("scratchy voice")));
    }
    assert(!ep.segments.some((line) => line.content.includes("shoulder")));
    assert.equal(calls, 3);
  } finally {
    await host.stop();
  }
});

await runCase("scene-travel/adjacent-arrival", async () => {
  for (const scenario of [
    "ordinary",
    "contact",
    "return-first",
    "opposite",
    "declined",
    "truncated-after-crossing",
    "extra-root-choice",
    "unknown-wrapper",
    "unmarked-crossing",
    "ownerless-anchor",
    "unheard-anchor",
    "contradictory-actor",
    "stale",
    "overridden",
    "spoken-crossing",
  ]) {
    const established = scenario === "contact";
    const localListeners = scenario === "unheard-anchor" ? ["leo", "eve"] : scenario === "opposite" ? ["leo"] : [];
    const host = await packagedSceneServer({
      rawCompletion: true,
      configure(world) {
        for (const id of localListeners) {
          const resident = structuredClone(world.villagers[0]);
          resident.characterId = resident.cardSnapshot.id = id;
          resident.incarnation = id + ":doorway";
          resident.cardSnapshot.name = id;
          world.villagers.push(resident);
        }
        const venue = world.venues[0];
        venue.zones!.find((zone) => zone.id === "common")!.connectedTo!.push("back-room");
        venue.zones!.push({
          ...defaultVenueSpace("other"),
          id: "back-room",
          name: "Back Room",
          description: "Shelves line the walls.",
          kind: "public",
          seen: true,
          connectedTo: ["common"],
        });
        initializeVenueAccess(venue);
      },
      configureScene(scene, world) {
        scene.zoneId = "back-room";
        scene.area = "public";
        scene.activeIds = [];
        for (const id of localListeners) {
          const day = world.villagers.find((row) => row.characterId === id)!.agenda!.activeDay!;
          day.blocks = day.blocks.map((block) => ({ ...block, zoneId: "back-room" }));
          const person = { characterId: id, name: id, doing: "Listening" };
          scene.activeIds.push(id);
          scene.participants.push(person);
          scene.sceneAttendance!.occupants.push({ ...person, zoneId: "back-room" });
        }
        scene.doorwayContacts = established
          ? [{ characterId: "mara", playerZoneId: "back-room", characterZoneId: "common", delivery: "voice" }]
          : [];
      },
    });
    const words = "Could you give me a hand?";
    const arrival = "A flour-dusted sleeve brushes the doorframe as she steps through.";
    const handoff = "She places the sealed envelope in your palm.";
    const departure = "She goes back through the doorway.";
    let calls = 0;
    host.model.chatComplete = async (messages) => {
      calls++;
      const reminder = messages.at(-1)!.content;
      if (!localListeners.length) assert(messages.some(({ content }) => content.includes('"dialogueSpeakers":[]')));
      else for (const id of localListeners) assert(reminder.includes(id));
      const routes = crossingRows(reminder);
      assert.equal(routes.filter(([, id, to]) => id === "mara" && to === "back-room").length, 1);
      assert(!reminder.includes('choice:"enter N"'));
      if (!localListeners.length) assert(reminder.includes("Initial listeners: " + JSON.stringify(["mara"])));
      const selected = fixtureCrossing(reminder, "mara", "back-room");
      assert(messages.some(({ content }) => content.includes("The game narrates resident crossings afterward.")));
      assert(reminder.includes("After prose, one [move N] line per moving resident."));
      const crossing = { visible: arrival, cross: selected };
      if (scenario === "declined") {
        return { content: writer(mara({ words: "I’ll keep the envelope here for you." })), finishReason: "stop" };
      }
      if (scenario === "opposite") {
        const outward = fixtureCrossing(reminder, "leo", "common");
        return {
          content: JSON.stringify({
            beats: [
              { who: "leo", parts: [{ words: "For your eyes only.", whisper: "player" }] },
              { who: "leo", parts: [{ visible: handoff }] },
              { cross: selected, parts: [{ visible: arrival }] },
              { cross: outward, parts: [{ visible: "Leo steps through to the other side." }] },
            ],
          }),
          finishReason: "stop",
        };
      }
      if (scenario === "truncated-after-crossing" || scenario === "extra-root-choice") {
        const content = JSON.stringify({ beats: fixtureBeats([crossing]), choice: selected, terms: { actor: "mara" } });
        return scenario === "extra-root-choice"
          ? { content, finishReason: "stop" }
          : { content: content.slice(0, -4), finishReason: "length" };
      }
      if (scenario === "return-first") {
        assert(!routes.some(([, , , label]) => label === "return"), "no reciprocal crossing on this Send");
        return { content: writer(mara({ visible: departure, choice: 99999 })), finishReason: "stop" };
      }
      const invalid =
        scenario === "contradictory-actor"
          ? [{ ...crossing, who: "player" }]
          : scenario === "stale"
            ? [crossing, crossing]
            : scenario === "overridden"
              ? [{ ...crossing, terms: { to: "back-room" } }]
              : scenario === "spoken-crossing"
                ? [{ words: arrival, choice: selected }]
                : undefined;
      if (invalid) return { content: JSON.stringify({ beats: fixtureBeats(invalid) }), finishReason: "stop" };
      if (scenario === "unknown-wrapper")
        return {
          content: "[MOVE] " + JSON.stringify({ type: "move", who: "mara", to: "back-room", line: arrival }),
          finishReason: "stop",
        };
      if (["unmarked-crossing", "ownerless-anchor", "unheard-anchor"].includes(scenario)) {
        const extra =
          scenario === "ownerless-anchor"
            ? [{ parts: [{ visible: "Mara steps into the room beside you." }] }]
            : scenario === "unheard-anchor"
              ? [{ who: "leo", parts: [{ words: "Between the two of us.", whisper: "eve" }] }]
              : [];
        return {
          content: writer(mara({ words: "Give me a moment." }, { visible: arrival }), ...extra),
          finishReason: "stop",
        };
      }
      return {
        content: JSON.stringify({
          beats: fixtureBeats([
            ...(established ? [] : [{ who: "mara", words: "Give me a moment." }]),
            { who: "mara", words: "Is the weather holding?" },
            crossing,
          ]),
        }),
        finishReason: "stop",
      };
    };
    try {
      const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(active.statusCode, 200, active.body);
      const input = {
        mode: "chat",
        sessionId: "browser",
        expectedSceneRevision: active.json().session.sceneRevision,
        ...sceneChatDraft('"' + words + '"'),
      };
      const payload = { ...input, ...sceneResend(null, input, "step-inside") };
      const send = () => host.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload });
      const result = await send();
      if (["unmarked-crossing", "ownerless-anchor", "unheard-anchor"].includes(scenario)) {
        assert.equal(result.statusCode, 200, result.body);
        assert(!host.scene().activeIds.includes("mara"));
        assert(host.scene().lines.some((line) => line.content === "Give me a moment."));
        assert(!result.body.includes("Between the two of us."));
        if (scenario === "unheard-anchor") {
          const whisper = host.scene().lines.find((line) => line.content === "Between the two of us.")!;
          assert.deepEqual(whisper.heardBy.toSorted(), ["eve", "leo"]);
        }
        assert(
          !host
            .scene()
            .lines.some((line) => line.content === arrival || line.content === "Mara steps into the room beside you."),
        );
        assert.equal(calls, 1);
        continue;
      }
      if (scenario === "declined" || scenario === "opposite") {
        assert.equal(result.statusCode, 200, result.body);
        assert.equal((await send()).statusCode, 200);
        assert.equal(calls, 1);
        const world = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
        const episodes = world.episodes.records.filter((row) => row.submissionId === payload.submissionId);
        assert.equal(episodes.length, 1);
        const ep = episodes[0]!;
        const seen = (id: string) =>
          actorEpisodeView(ep, world.continuity, continuityActor(world, id)!, world.episodes)!.segments;
        if (scenario === "declined") {
          assert.equal(ep.commandReceipts.length, 0);
          assert(!host.scene().activeIds.includes("mara"));
          assert(seen("player").some((row) => row.channel === "words" && row.text.includes("keep the envelope")));
          assert(!seen("player").some((row) => row.text === handoff));
        } else {
          assert.deepEqual(
            ep.commandReceipts.map((row) => [row.movement?.actorId, row.movement?.from, row.movement?.zoneId]),
            [
              ["mara", "common", "back-room"],
              ["leo", "back-room", "common"],
            ],
          );
          assert(seen("player").some((row) => row.text === handoff));
          assert(seen("leo").some((row) => row.channel === "sight" && row.text === handoff));
          assert(!seen("mara").some((row) => row.text === handoff || row.text === "For your eyes only."));
        }
        continue;
      }
      if (scenario !== "ordinary" && scenario !== "contact") {
        assert.equal(result.statusCode, 502, scenario + " " + result.body);
        const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
        assert.equal(active.statusCode, 200, active.body);
        assert.equal(active.json().session.operation.stage, "draft");
        const recovered = await host.app.inject({
          method: "GET",
          url: "/api/villages/rooms/browser/operations/" + payload.submissionId,
        });
        assert.equal(recovered.statusCode, 200, recovered.body);
        const held = recovered.json().operation;
        assert.equal(held.input.message, input.message);
        assert.deepEqual(held.input.composition, input.composition);
        if (scenario === "truncated-after-crossing") assert.match(result.body, /output limit/i);
        else
          assert.equal(
            held.diagnostic.replyIssue,
            ["unknown-wrapper", "stale"].includes(scenario) ? "invalid_action_option" : "structured_reply",
            scenario,
          );
        assert(!host.scene().activeIds.includes("mara"));
        const state = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
        assert(!state.episodes.records.some((episode) => episode.submissionId === payload.submissionId));
        assert.equal(calls, 1);
        continue;
      }
      assert.equal(result.statusCode, 200, result.body);
      assert.equal((await send()).statusCode, 200);
      const world = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
      const ep = world.episodes.records.at(-1)!;
      assert(host.scene().activeIds.includes("mara"));
      assert.deepEqual(
        ep.commandReceipts
          .filter((row) => row.movement)
          .map((row) => [row.movement!.actorId, row.movement!.from, row.movement!.zoneId]),
        [["mara", "common", "back-room"]],
      );
      if (!established) {
        assert.equal(ep.segments[0]!.content, "Give me a moment.");
        assert(ep.segments[0]!.viaDoorway && ep.segments[0]!.heardBy.includes("player"));
      }
      const [speech, crossing] = ep.segments.slice(-2);
      assert.match(crossing.content, /steps into Back Room/);
      assert.equal(speech.speakerId, "mara");
      assert(speech.heardBy.includes("player") && speech.viaDoorway);
      const inputEvidence = ep.grounding.find(
        (row) => row.kind === "speech" && row.actorId === "player" && row.excerpt === words,
      );
      assert(inputEvidence);
      assert.equal(
        inputEvidence.perceptions.some((p) => p.actorId === "mara"),
        true,
      );
      assert.equal(calls, 1);
      const bluff = "I saw you put that note in your pocket before I came in.";
      const followup = async (id: string, text: string) => {
        const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
        assert.equal(active.statusCode, 200);
        const next = { ...input, expectedSceneRevision: active.json().session.sceneRevision, ...sceneChatDraft(text) };
        const res = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: { ...next, ...sceneResend(null, next, id) },
        });
        assert.equal(res.statusCode, 200, res.body);
      };
      host.model.chatComplete = async (messages) => {
        calls++;
        const prompt = messages.map((m) => m.content).join("\n");
        const past = prompt
          .split("\n")
          .filter((line) => line.startsWith('{"interaction":'))
          .flatMap((line) => {
            const { historyLines, pastDialogue } = JSON.parse(line).interaction;
            return historyLines ?? pastDialogue.map(([kind, who, text]: string[]) => ({ kind, who, text }));
          });
        assert.deepEqual(past.find((line) => line.text === crossing.content)?.zoneCrossing, [
          { actor: "mara", couldSeePlayerBefore: false, couldSeePlayerAfter: true },
        ]);
        if (calls === 2)
          return {
            content: writer(
              mara({
                words: bluff,
                keep: { for: ["player"], class: "information", text: "Mara watched the note being hidden." },
              }),
            ),
            finishReason: "stop",
          };
        const claim = past.find((line) => line.text === bluff);
        assert(
          claim?.witnessedWords ||
            messages.some(({ role, content }) => role === "assistant" && content.includes("Mara: “" + bluff + "”")),
        );
        assert(!claim?.zoneCrossing);
        assert(!prompt.includes("Mara watched the note being hidden."));
        return { content: writer(mara({ words: "You can ask me again if you like." })), finishReason: "stop" };
      };
      await followup("doorway-bluff", '"What could you see from in there?"');
      const saved = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
      const claimed = saved.episodes.records.at(-1)!;
      const notes = saved.continuity.versions.filter((v) => claimed.continuityVersionIds.includes(v.id));
      assert.deepEqual(
        notes.map((v) => [v.text, v.sources.map((s) => [s.kind, s.actorId, s.perceptions.map((p) => p.channel)])]),
        [[bluff, [["speech", "mara", ["words"]]]]],
      );
      await followup("recall-doorway-bluff", '"Who told you about the note?"');
      assert.equal(calls, 3);
    } finally {
      await host.stop();
    }
  }
});

await runCase("scene-travel/reading-steps", async () => {
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      const neighbor = structuredClone(world.villagers[0]);
      Object.assign(neighbor, {
        characterId: "bryn",
        incarnation: "bryn:packaged",
        cardSnapshot: { ...neighbor.cardSnapshot, id: "bryn", name: "Bryn" },
      });
      world.villagers.push(neighbor);
      world.spontaneousEvents = false;
    },
    configureScene(scene) {
      scene.sceneAttendance!.occupants.push({
        characterId: "bryn",
        name: "Bryn",
        doing: "Listening",
        zoneId: "exterior",
      });
      scene.accompanying!.push({ characterId: "bryn", zoneId: "exterior" });
    },
  });
  const lift = "Together you lift the crate clear of the floor.";
  const words = [
    "Hey, how are you doing?",
    "She walks to the counter.",
    "She sips her tea and looks up.",
    "I hate this tea.",
  ];
  let calls = 0;
  host.model.chatComplete = async (messages) => {
    assert(messages.some((msg) => msg.content.includes("Write plain paragraphs.")));
    calls++;
    return {
      content: writer(
        mara({ words: words[0] }, { visible: words[1], keep: { for: ["player"], class: "information" } }),
        mara({ visible: "\n\n" + words[2] }, { words: words[3] }),
        { parts: [{ visible: lift, actors: ["player", "mara"] }] },
      ),
      finishReason: "stop",
    };
  };
  try {
    const active = () => host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    const payload = {
      sessionId: "browser",
      submissionId: "typed-reading",
      mode: "chat",
      expectedSceneRevision: (await active()).json().session.sceneRevision,
      ...sceneChatDraft('"Hello."'),
    };
    const send = () => host.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload });
    const first = await send();
    assert.equal(first.statusCode, 200, first.body);
    for (const response of [first, await active(), await send()]) {
      const lines = response.json().session.lines;
      assert.deepEqual(
        lines.map((line: { content: string }) => line.content),
        [...words, lift],
      );
      assert.deepEqual(
        lines.map((part: { readingBeat: string }) => part.readingBeat),
        [lines[0].id, lines[0].id, lines[2].id, lines[3].id, lines[4].id],
      );
      assert.deepEqual(
        sceneReadingSteps(lines, "reply").map((step) => step.text),
        ["“" + words[0] + "” " + words[1], words[2], words[3], lift],
      );
      assert(!lines.some((line: object) => "performedBy" in line || "heardBy" in line));
    }
    const state = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
    const episode = state.episodes.records.find((row) => row.submissionId === payload.submissionId)!;
    assert.equal(host.scene().submissions.at(-1)?.acceptance.rejected.length, 0);
    assert.deepEqual(
      episode.segments.map((row) => row.kind),
      ["dialogue", "narration", "narration", "dialogue", "narration"],
    );
    for (const [actor, expected] of [
      ["player", [...words, lift]],
      ["mara", [...words, lift]],
      ["bryn", [words[0], words[3]]],
    ] as const) {
      const view = actorEpisodeView(episode, state.continuity, continuityActor(state, actor)!, state.episodes)!;
      assert.deepEqual(
        view.segments.map((row) => row.text),
        expected,
      );
    }
    const request = async (path: string, payload?: Record<string, unknown>) => {
      const res = await host.app.inject({
        method: payload ? "POST" : "GET",
        url: "/api/villages" + path,
        ...(payload ? { payload } : {}),
      });
      assert.equal(res.statusCode, 200, res.body);
      return res.json();
    };
    const scope = first.json().session.playback.scope;
    await request("/rooms/end", { sessionId: "browser", expectedSceneRevision: host.scene().sceneRevision });
    const options = await request("/repair/records?topic=world&section=scenes");
    const action = options.records.find((row: { summary: string }) => row.summary === words[1]);
    assert(action);
    const correction = "She stayed beside the window.";
    const review = await request("/repair/review", {
      recordId: action.id,
      action: "correct",
      operationId: randomUUID(),
      values: { text: correction },
      knowers: [],
      expectedRecord: action.token,
    });
    await request("/repair/apply", { id: review.id, token: review.token });
    for (const path of ["history", "playback"]) {
      const history = await request("/rooms/browser/" + path + "?" + new URLSearchParams({ scope }));
      assert.equal(history.lines.find((row: { content: string }) => row.content === words[1])?.correction, correction);
    }
    const fixed = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
    for (const actor of ["player", "mara", "bryn"]) {
      const holder = continuityActor(fixed, actor)!;
      const recalled = actorEpisodeView(episode, fixed.continuity, holder, fixed.episodes)?.segments ?? [];
      assert(!recalled.some((row) => row.text === words[1]));
      assert(!recalled.some((row) => row.text === words[2]));
      if (actor === "bryn") assert(recalled.some((row) => row.text === words[3]));
      const memories = generationActorViews(fixed.continuity, fixed.episodes, [holder], fixed.foundedAt).map(
        (row) => row.version.text,
      );
      assert.equal(memories.includes(correction), actor !== "bryn");
      assert(!memories.includes(words[1]));
    }
    assert.equal(calls, 1);
  } finally {
    await host.stop();
  }
});

await runCase("scene-travel/flat-doorway-witness", async () => {
  for (const mode of ["missing-view", "split-view", "crossing", "departure"] as const) {
    const host = await packagedSceneServer({
      rawCompletion: true,
      configure(world) {
        world.spontaneousEvents = false;
      },
      configureScene(scene) {
        if (mode === "departure") return;
        scene.zoneId = "exterior";
        scene.area = "outside";
        scene.activeIds = [];
        scene.doorwayContacts = [
          { characterId: "mara", playerZoneId: "exterior", characterZoneId: "common", delivery: "voice" },
        ];
      },
    });
    const claim = "Mara watches you from the back of the shop.";
    const speaks = "I can hear you from here.";
    const arrives = "Mara steps outside and lets the door swing shut.";
    const local = "She wipes a spot of flour off her cuff.";
    const afterDeparture = "A gust blows an empty wrapper onto the floor.";
    let calls = 0;
    try {
      host.model.chatComplete = async (messages) => {
        calls++;
        const prompt = messages.map((m) => m.content).join("\n");
        assert(!prompt.includes('view:"scene"'));
        if (calls === 2) {
          assert(prompt.includes(speaks));
          assert(!prompt.includes(claim), "playback-only surroundings reached recall");
          return {
            content: JSON.stringify({ scene: [{ kind: "speech", who: "mara", text: "Take your time." }] }),
            finishReason: "stop",
          };
        }
        return {
          content: JSON.stringify({
            scene:
              mode === "departure"
                ? [
                    { kind: "speech", who: "mara", text: speaks },
                    { kind: "visible", text: afterDeparture, view: "scene" },
                    {
                      kind: "visible",
                      text: "Mara walks out of the shop.",
                      choice: fixtureCrossing(prompt, "mara", null),
                    },
                  ]
                : mode === "crossing"
                  ? [
                      { kind: "speech", who: "mara", text: speaks },
                      { kind: "visible", who: "mara", text: local },
                      { kind: "visible", text: arrives, choice: fixtureCrossing(prompt, "mara", "exterior") },
                    ]
                  : [
                      { kind: "visible", text: claim, ...(mode === "split-view" && { view: "scene" }) },
                      { kind: "speech", who: "mara", text: speaks },
                    ],
          }),
          finishReason: "stop",
        };
      };
      const send = async (submissionId: string) => {
        const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
        assert.equal(active.statusCode, 200, active.body);
        return host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: "browser",
            submissionId,
            mode: "chat",
            ...sceneChatDraft('"Mara, are you there?"'),
            expectedSceneRevision: active.json().session.sceneRevision,
          },
        });
      };
      const first = await send("flat-doorway-first");
      const state = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
      const episode = state.episodes.records.find((row) => row.submissionId === "flat-doorway-first");
      assert.equal(calls, 1);
      assert.equal(first.statusCode, 200, first.body);
      assert(episode);
      const view = (id: string) =>
        actorEpisodeView(episode, state.continuity, continuityActor(state, id)!, state.episodes);
      assert(view("player")?.segments.some((part) => part.text === speaks && part.channel === "words"));
      if (mode === "missing-view" || mode === "split-view") {
        assert(!first.json().session.lines.some((line: { content: string }) => line.content === claim));
        assert(!episode.segments.some((part) => part.content === claim));
        assert(!episode.grounding.some((proof) => proof.excerpt === claim));
        for (const id of ["player", "mara"]) assert(!view(id)?.segments.some((part) => part.text === claim));
        assert.equal((await send("flat-doorway-next")).statusCode, 200);
        assert.equal(calls, 2);
      } else if (mode === "departure") {
        assert(episode.commandReceipts.some((receipt) => receipt.kind === "departure"));
        assert(episode.segments.some((part) => part.content === afterDeparture));
        assert(view("player")?.segments.some((part) => part.text === afterDeparture));
        assert(view("mara")?.segments.some((part) => part.text === afterDeparture));
      } else {
        assert.equal(episode.commandReceipts.filter((receipt) => receipt.kind === "movement").length, 1);
        assert(
          episode.commandReceipts.some(
            (receipt) => receipt.movement?.segment === 1 && receipt.movement.zoneId === "exterior",
          ),
        );
        assert(!view("player")?.segments.some((part) => part.text === local && part.channel === "sight"));
        assert(host.scene().activeIds.includes("mara"));
      }
    } finally {
      await host.stop();
    }
  }
});

await runCase("scene-travel/final-crossing-recovery", async () => {
  for (const variant of [
    "malformed",
    "inline",
    "duplicate",
    "quoted",
    "wrapped",
    "only-invalid",
    "last-slot",
    "mixed-dialogue",
  ] as const) {
    const residents = ["bryn", "eve", "leo", "sela"];
    const host = await packagedSceneServer({
      rawCompletion: true,
      configure(world) {
        world.spontaneousEvents = false;
        if (variant !== "last-slot" && variant !== "mixed-dialogue") return;
        if (variant === "mixed-dialogue") {
          const venue = world.venues[0];
          venue.zones!.find(({ id }) => id === "common")!.connectedTo.push("back-room");
          venue.zones!.push({
            ...defaultVenueSpace("other"),
            id: "back-room",
            name: "Back Room",
            description: "A small room beyond the doorway.",
            kind: "public",
            seen: true,
            connectedTo: ["common"],
          });
          initializeVenueAccess(venue);
        }
        const original = world.villagers[0];
        for (const [index, id] of residents.entries()) {
          const copy = structuredClone(original);
          copy.characterId = id;
          copy.incarnation = id + ":crossing-recovery";
          copy.cardSnapshot = { ...copy.cardSnapshot, id, name: id };
          if (index > 0 && copy.agenda?.activeDay)
            for (const block of copy.agenda.activeDay.blocks)
              block.zoneId = variant === "mixed-dialogue" && id === "eve" ? "back-room" : "exterior";
          world.villagers.push(copy);
        }
      },
      configureScene(scene) {
        if (variant !== "last-slot" && variant !== "mixed-dialogue") return;
        for (const [index, id] of residents.entries()) {
          const zoneId = variant === "mixed-dialogue" && id === "eve" ? "back-room" : index ? "exterior" : "common";
          const person = { characterId: id, name: id, doing: "Listening", zoneId };
          scene.sceneAttendance!.occupants.push(person);
          scene.participants.push(person);
          scene.accompanying!.push({ characterId: id, zoneId });
          if (!index) scene.activeIds.push(id);
        }
      },
    });
    let calls = 0;
    const words = "I can tell you about the millstones.";
    try {
      host.model.chatComplete = async (messages) => {
        calls++;
        const prompt = messages.at(-1)!.content;
        const route = fixtureCrossing(prompt, "mara", "exterior");
        const mark = "[move " + route + "]";
        const speech = '[mara]: "' + words + '"';
        const content = {
          malformed: mark.slice(0, -1) + " mara exterior]\n\n" + speech,
          inline: mark + "\n" + speech,
          duplicate: speech + "\n\n" + mark + "\n" + mark,
          quoted: '[mara]: "There is a sign.\n' + mark + '\nThat is what it says."\n' + speech,
          wrapped: "**" + mark + "**\n" + speech,
          "only-invalid": "[move 99999]",
          "mixed-dialogue":
            '[mara]: [to player] "I hear you." She tilts her head. [mara]: "' +
            words +
            '"\n\n' +
            "[narration] The visitor crosses without permission.\n\n" +
            'From across the doorway, [eve]: "I heard you." A pause. "I could not see the millstones."\n\n' +
            '[eve] [whisper absent]: "Private example."\n\n' +
            "[mara]: [whisper eve] Private example inside a public label.\n\n" +
            '[mara]: "Public lead-in." [mara] [whisper absent]: "Private example in an inline Whisper."\n\n' +
            '[eve]: "I am standing here." She whispers to Leo. "Private example in a second quote."\n\n' +
            '[eve]: "Mind the gate." Leo speaks. "Do not give this line to Eve."\n\n' +
            '[speaker mara]: [whisper eve] "Private example first sentence." A pause. "Private example opener\n' +
            '[mara]: Private example continuation\nClosing private."\n\n' +
            '[mara] [whisper player]: "Private example first sentence." A pause. "Private example opener\n' +
            '[mara]: Private example continuation\nClosing private."\n\n' +
            '[mara]: "There is a sign that reads [mara]: Stop."',
          "last-slot":
            variant === "last-slot"
              ? speech +
                "\n[bryn]: I heard the question.\n\n" +
                mark +
                "\n[move " +
                fixtureCrossing(prompt, "bryn", "exterior") +
                "]"
              : "",
        }[variant];
        return { content, finishReason: "stop" };
      };
      const active = async () =>
        (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
      const first = await active();
      const payload = {
        sessionId: first.id,
        submissionId: "replay-" + variant,
        mode: "chat",
        expectedSceneRevision: first.sceneRevision,
        ...sceneChatDraft('"What do you like about your work?"'),
      };
      const send = () => host.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload });
      const reply = await send();
      assert.equal(reply.statusCode, variant === "only-invalid" ? 502 : 200, reply.body);
      assert.equal(calls, 1);
      const world = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
      const episode = world.episodes.records.find(({ submissionId }) => submissionId === payload.submissionId);
      if (variant === "only-invalid") {
        assert(!episode);
        assert.equal(host.scene().operation?.status, "interrupted");
        assert.equal(host.scene().operation?.input?.message, payload.message);
        continue;
      }
      assert(episode);
      assert(episode.segments.some((line) => line.speakerId === "mara" && line.content.includes(words)));
      assert(!episode.segments.some((line) => line.content.includes("[move")));
      if (variant === "mixed-dialogue") {
        const heard = episode.segments.find((line) => line.speakerId === "eve");
        assert(heard?.heardBy.includes("player"));
        assert.match(heard.content, /I heard you\. I could not see the millstones\./u);
        assert(episode.segments.some((line) => line.content.includes("sign that reads [mara]: Stop.")));
        assert(episode.segments.some((line) => line.content.includes("Public lead-in.")));
        assert(
          !episode.segments.some((line) =>
            /Private example|Do not give this line to Eve|crosses without permission|\[to player\]/u.test(line.content),
          ),
        );
      }
      const moves = episode.commandReceipts.flatMap(({ movement }) => (movement ? [movement.actorId] : []));
      assert.deepEqual(moves, variant === "last-slot" ? ["mara"] : []);
      assert((await active()).activeIds.includes("mara") === (variant !== "last-slot"));
      assert.equal((await send()).statusCode, 200);
      assert.equal(calls, 1);
      if (variant === "last-slot") {
        assert.equal(host.scene().submissions.at(-1)?.responseDiagnostics?.residentCrossings?.committed, 1);
        assert.equal(host.scene().submissions.at(-1)?.acceptance.rejected.length, 1);
      }
    } finally {
      await host.stop();
    }
  }
});

await runCase("scene-travel/move-with", async () => {
  for (const caseId of ["accept", "gesture", "decline", "omitted", "hallway", "dismiss", "stale"] as const) {
    const host = await packagedSceneServer({
      rawCompletion: true,
      configure(world) {
        world.spontaneousEvents = false;
        world.villagers[0].cardSnapshot!.name = "Clareece";
        const venue = world.venues[0];
        venue.zones!.find(({ id }) => id === "common")!.connectedTo.push("hallway");
        venue.zones!.push({
          ...defaultVenueSpace("other"),
          id: "hallway",
          name: "Hallway",
          description: "A narrow hall beside the mill room.",
          kind: "public",
          seen: true,
          connectedTo: ["common"],
        });
        initializeVenueAccess(venue);
      },
      configureScene(scene) {
        scene.participants[0].name = "Clareece";
        scene.sceneAttendance!.occupants[0].name = "Clareece";
      },
    });
    const active = async () => {
      const reply = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(reply.statusCode, 200, reply.body);
      return reply.json().session;
    };
    const accepted = caseId === "accept" || caseId === "gesture";
    const invite = ["accept", "gesture", "decline", "omitted", "stale"].includes(caseId);
    const question =
      caseId === "hallway"
        ? '"Clareece, please step into the hallway."'
        : caseId === "dismiss"
          ? '"Get out of here, you loser!"'
          : "Want to find somewhere quieter with me?";
    const answer = {
      accept: "I'd like that. It is stuffy in here.",
      gesture: "Yes. Lead on and I will follow.",
      decline: "I think I'll stay by the fire a while.",
      omitted: "I'd like that. It is stuffy in here.",
      hallway: "Of course. Call if you need me.",
      dismiss: "Fine. You can finish this conversation by yourself.",
      stale: "",
    }[caseId];
    let calls = 0;
    host.model.chatComplete = async (messages) => {
      calls++;
      const prompt = messages.map(({ content }) => content).join("\n");
      assert(prompt.includes(question.replaceAll('"', "")));
      assert.doesNotMatch(prompt, /Company choices|follow locally|stop following/u);
      assert.equal(prompt.includes("Move With invitation [character, destination]"), invite);
      const scene = [{ kind: "speech", who: "mara", text: answer }];
      if (invite && caseId !== "omitted") Object.assign(scene[0], { choice: accepted ? "agree" : "no agreement" });
      if (caseId === "gesture") scene.unshift({ kind: "gesture", who: "mara", text: "She smooths her cuffs." });
      if (!invite) {
        scene.push({
          kind: "visible",
          who: "mara",
          text: caseId === "hallway" ? "Clareece steps into the hall." : "Clareece turns and walks out.",
          ...{ choice: fixtureCrossing(prompt, "mara", caseId === "hallway" ? "hallway" : null) },
        });
      }
      return { content: JSON.stringify({ scene }), finishReason: "stop" };
    };
    try {
      const room = await active();
      assert(
        room.moveWithDestinations?.some(({ actorId, zoneIds }) => actorId === "mara" && zoneIds.includes("hallway")),
      );
      const payload = {
        sessionId: room.id,
        submissionId: "move-with-" + caseId,
        expectedSceneRevision: room.sceneRevision + Number(caseId === "stale"),
        mode: "chat",
        ...(invite ? { message: question, targetId: "mara", moveWithZoneId: "hallway" } : sceneChatDraft(question)),
      };
      const send = () => host.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload });
      const response = await send();
      if (caseId === "stale") {
        assert.equal(response.statusCode, 409, response.body);
        assert.equal(calls, 0);
        continue;
      }
      if (caseId === "omitted") {
        assert.equal(response.statusCode, 502, response.body);
        assert.match(response.body, /Move wasn’t confirmed/);
        assert.equal(host.scene().zoneId, "common");
        assert(!host.scene().lines.some(({ content }) => content === answer));
        assert.equal(calls, 1);
        continue;
      }
      assert.equal(response.statusCode, 200, response.body);
      const saved = host.scene();
      assert.equal(saved.zoneId, accepted ? "hallway" : "common");
      assert(!(saved.movementAgreements ?? []).length);
      if (caseId === "dismiss") assert(saved.departedIds?.includes("mara"));
      else
        assert.equal(
          saved.accompanying?.find(({ characterId }) => characterId === "mara")?.zoneId,
          caseId === "decline" ? "common" : "hallway",
        );
      const published = response.json().session;
      assert(
        published.lines.some(({ content }) => content === answer),
        response.body,
      );
      if (accepted) assert(published.lines.some(({ content }) => content === "You arrive at Hallway with Clareece."));
      const repository = createVillageRepository(() => host.documents as never);
      const { episodes } = await repository.readAuthority({ memories: true });
      const episode = episodes.records.find(({ submissionId }) => submissionId === payload.submissionId)!;
      assert(
        episode.grounding.some(
          ({ excerpt, perceptions }) =>
            excerpt === question.replaceAll('"', "") &&
            perceptions.some(({ actorId, channel }) => actorId === "mara" && channel === "words"),
        ),
      );
      assert.deepEqual(
        episode.commandReceipts.flatMap(({ movement }) => (movement ? [movement.actorId] : [])).sort(),
        accepted ? ["mara", "player"] : caseId === "hallway" ? ["mara"] : [],
      );
      assert.equal((await send()).statusCode, 200);
      assert.equal(calls, 1, "Replaying the invitation never asks again");
      if (accepted) {
        host.model.chatComplete = async (messages) => {
          const { location } = scenePromptPacket(messages.map(({ content }) => content).join("\n"), "location");
          const companion = location.residents.find(({ characterId }) => characterId === "mara");
          assert.equal(companion.arrivedWithPlayerFrom.id, "common");
          assert.equal(companion.zone.id, "hallway");
          return {
            content: JSON.stringify({
              scene: [{ kind: "speech", who: "mara", text: "The hall is quiet this afternoon." }],
            }),
            finishReason: "stop",
          };
        };
        const next = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: room.id,
            submissionId: "after-move-with",
            expectedSceneRevision: (await active()).sceneRevision,
            mode: "chat",
            ...sceneChatDraft('"Is it quieter here?"'),
          },
        });
        assert.equal(next.statusCode, 200, next.body);
      }
    } finally {
      await host.stop();
    }
  }
});

await runCase("scene-travel/focused-access-and-disclosure", async () => {
  for (const variant of ["decline", "omitted", "standing", "stale", "unknown"] as const) {
    const host = await packagedSceneServer({
      rawCompletion: true,
      configure(world) {
        world.spontaneousEvents = false;
        world.venues[0].name = "The Old Greens";
        const second = structuredClone(world.villagers[0]);
        Object.assign(second, {
          characterId: "ella",
          incarnation: "ella:access",
          cardSnapshot: { ...second.cardSnapshot, id: "ella", name: "Ella" },
        });
        world.villagers.push(second);
        const hearth = venueFixture({
          id: "hearth",
          name: "The Hearth",
          zones: [
            {
              ...defaultVenueSpace("other", "A wooden threshold opens onto the street."),
              id: "exterior",
              name: "Entrance",
              kind: "exterior",
              seen: true,
              connectedTo: ["quarters"],
            },
            {
              ...defaultVenueSpace("other", "There is a small cot by the wall."),
              id: "quarters",
              name: "Upstairs room",
              kind: "restricted",
              seen: variant !== "unknown",
              connectedTo: ["exterior"],
            },
          ],
        });
        initializeVenueAccess(hearth);
        hearth.access!.managerIds = ["mara", "ella"];
        hearth.zones![1].access!.mode = "permission-required";
        world.venues.push(hearth);
      },
      configureScene(scene) {
        const ella = { characterId: "ella", name: "Ella", doing: "Listening" };
        scene.participants.push(ella);
        scene.sceneAttendance!.occupants.push({ ...ella, zoneId: "common" });
        scene.activeIds.push("ella");
      },
    });
    const repository = createVillageRepository(() => host.documents as never);
    let calls = 0;
    const told = "I sleep in the upstairs room at The Hearth.";
    const yes = "Of course. Come by when the Hearth is open.";
    host.model.chatComplete = async (messages) => {
      calls++;
      const prompt = messages.map(({ content }) => content).join("\n");
      if (calls === 1)
        assert.doesNotMatch(
          prompt,
          /choice:"bedroom"|Private to each resident|Scoped native access authority|end-work|The Hearth/,
        );
      else if (calls === 2) assert(prompt.includes(told));
      else {
        assert.match(prompt, /standing permission/);
        assert.doesNotMatch(
          prompt,
          /Crossing choices|Resident routes|For a lasting change|To introduce a new supporting character|Open resident proposals/,
        );
        if (variant === "stale") {
          const root = await host.documents.getById("villages", "villages-village");
          root.data.venues.find(({ id }) => id === "hearth").zones[1].seen = false;
          assert(await host.documents.update({ ...root, expectedRevision: root.revision }));
        }
      }
      const row =
        calls === 1
          ? { kind: "speech", who: "mara", text: told }
          : calls === 2
            ? { kind: "speech", who: "mara", text: "Yes, that’s the room." }
            : {
                kind: "speech",
                who: "mara",
                text: variant === "decline" ? "I’d rather keep that private." : yes,
                ...(variant !== "omitted" && { choice: variant === "decline" ? "no agreement" : "agree" }),
              };
      return { content: JSON.stringify({ scene: [row] }), finishReason: "stop" };
    };
    const active = async () =>
      (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
    const send = async (id: string, input: object) =>
      host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          mode: "chat",
          submissionId: variant + "-" + id,
          sessionId: "browser",
          expectedSceneRevision: (await active()).sceneRevision,
          ...input,
        },
      });
    try {
      const sent = await send("told", sceneChatDraft('"Where do you usually stay?"'));
      assert.equal(sent.statusCode, 200, sent.body);
      assert(sent.json().session.lines.some(({ content }) => content === told));
      const recalled = await send("recall", sceneChatDraft('"Did I hear you right?"'));
      assert.equal(recalled.statusCode, 200, recalled.body);
      const before = await repository.readAuthority();
      assert.equal(findLocation(before, "hearth")!.access!.permissions.length, 0);
      const picker = (await active()).accessDestinations?.find(({ actorId }) => actorId === "mara")?.destinations ?? [];
      assert.equal(
        picker.some(({ zoneId }) => zoneId === "quarters"),
        variant !== "unknown",
      );
      const input = {
        message: "Could I have permission to visit?",
        targetId: "mara",
        accessRequest: { actorId: "mara", venueId: "hearth", zoneId: "quarters", duration: "standing" },
      };
      const reply = await send("ask", input);
      if (variant === "unknown") {
        assert.equal(reply.statusCode, 409, reply.body);
        assert.equal(calls, 2);
        continue;
      }
      if (variant === "omitted") {
        assert.equal(reply.statusCode, 502, reply.body);
        assert.match(reply.body, /Access wasn’t confirmed/);
      } else if (variant === "stale") assert.equal(reply.statusCode, 502, reply.body);
      else assert.equal(reply.statusCode, 200, reply.body);
      const after = await repository.readAuthority();
      const grants = findLocation(after, "hearth")!.access!.permissions;
      assert.equal(grants.length, variant === "standing" ? 1 : 0);
      assert.equal(host.scene().placeId, "mill");
      assert.equal(calls, 3);
      if (variant === "standing") {
        assert.equal(grants[0].sceneId, null);
        assert.equal(grants[0].duration, "standing");
        const source = reply.json().session;
        assert.equal(source.travel?.label, "The Hearth");
        const visit = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms",
          payload: {
            expectedSceneRevision: source.sceneRevision,
            travel: { sourceId: source.id, offerId: source.travel.id },
          },
        });
        assert.equal(visit.statusCode, 200, visit.body);
        assert.equal(visit.json().session.zoneId, "quarters");
        assert.equal(findLocation(await repository.readAuthority(), "hearth")!.access!.permissions[0].sceneId, null);
        assert.equal(calls, 3);
      }
    } finally {
      await host.stop();
    }
  }
});
