// Test cases: gm-effects/npc, gm-effects/project-chat, gm-effects/project-leave, gm-effects/project-greet, gm-effects/wish, gm-effects/wish-new, gm-effects/relationship, gm-effects/relationship-answer, gm-effects/capacity, gm-effects/empty-leave, gm-effects/past-appointment, gm-effects/circumstance, gm-effects/room-appearance, gm-effects/provider-reply, gm-effects/tagged-memory-and-wish, gm-effects/tagged-crossing-and-lasting-changes, gm-effects/tagged-zone-rejection, gm-effects/witnesses-and-zone-follow-up
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { fixtureVillageState } from "./helpers/village-storage.fixture.js";
import { draftRenovationProject } from "../packages/villages/src/server/features/projects/project-drafts.js";
import { initializeVenueAccess } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { continuityViews, continuityGuidesHolder } from "../packages/villages/src/server/domain/rules/continuity.js";
import { continuityWishes } from "../packages/villages/src/server/domain/rules/continuity-library.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import {
  ensureNarrative,
  admitNarrative,
  admitDueWorldDevelopment,
  applyNarrativeDevelopment,
} from "../packages/villages/src/server/domain/rules/narrative-development.js";
import { backgroundRevision } from "../packages/villages/src/server/domain/rules/background-revision.js";
import {
  captureVisitedZone,
  knownZoneStatuses,
} from "../packages/villages/src/server/domain/rules/zone-observation.js";
import { returnCatchupOpportunities } from "../packages/villages/src/server/domain/rules/return-catchup-opportunities.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import type { VillageState } from "../packages/villages/src/server/domain/models/world.js";
import type { VillageVenue } from "../packages/villages/src/shared/contracts/village.js";
import { currentRoomViews } from "../packages/villages/src/server/domain/rules/continuity-retrieval.js";
import {
  observableRoomDescription,
  zoneAppearanceContext,
} from "../packages/villages/src/server/domain/rules/zone-picture.js";
import { createLocationImages } from "../packages/villages/src/server/features/media/location-image-service.js";
import { createVenueCommands } from "../packages/villages/src/server/features/venues/venue-service.js";

const scenarios = [
  "npc",
  "project-chat",
  "project-leave",
  "project-greet",
  "wish",
  "wish-new",
  "relationship",
  "capacity",
  "empty-leave",
  "past-appointment",
  "circumstance",
] as const;
const said = (text: string) => ({ id: "said", kind: "dialogue", speakerId: "mara", text });
const seen = (segment: string) => ({ segment, perceive: { kind: "seen", by: ["player"] } });
const views = (world: VillageState, id: string) =>
  continuityViews(world.continuity, continuityActor(world, id)!, world.foundedAt, new Set());
const supplied = (messages: { content: string }[]) =>
  messages
    .flatMap((row) => row.content.split("\n"))
    .filter((row) => row.startsWith('{"privateContinuity":'))
    .flatMap((row) => JSON.parse(row).privateContinuity);

await runCase("gm-effects/provider-reply", async () => {
  const host = await packagedSceneServer();
  const note = "Mara likes the morning light because it reveals hairline cracks.";
  const keep = [
    {
      id: "light",
      for: ["mara"],
      owner: "mara",
      class: "perspective",
      facet: "stance",
      text: note,
      source: [
        { segment: 1, perceive: { kind: "private", by: ["mara"] } },
        { segment: 2, perceive: { kind: "words", by: ["mara"] } },
      ],
    },
  ];
  let calls = 0;
  host.model.chatComplete = async () => ({
    content:
      ++calls === 1
        ? [
            "[mara]: I'll tell you why I prefer this spot.",
            "[mara]: " + note,
            "[keep]: " + JSON.stringify(keep[0]),
            '[keep]: {"text":"Private malformed field"',
          ].join("\n")
        : calls === 2
          ? " ".repeat(149)
          : [
              "Narration!: Another person steps through the door.",
              '[command]: {"type":"npc.admit","localKey":"bad key","name":"Private Invented Name"}',
              "[bad key]: Unadmitted speech.",
            ].join("\n"),
    finishReason: "stop",
    usage: { inputTokens: 10, outputTokens: 10 },
  });
  const send = (submissionId: string) =>
    host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        submissionId,
        message: "What do you like about the window?",
        mode: "chat",
        targetId: "",
        expectedSceneRevision: host.scene().sceneRevision,
      },
    });
  try {
    const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(active.statusCode, 200, active.body);
    const response = await send("provider-reply");
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(host.scene().submissions.at(-1)?.acceptance.status, "applied");
    assert.equal(host.scene().submissions.at(-1)?.acceptance.rejected.length, 1);
    assert(!JSON.stringify(response.json().session.lines).includes("Private malformed field"));
    const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
    const kept = views(world, "mara").find((row) => row.version.text === note)?.version;
    assert(kept);
    assert.equal(kept.facet, undefined);
    assert.deepEqual(
      kept.sources.flatMap((source) => source.perceptions.map((row) => [row.actorId, row.channel])),
      [
        ["mara", "private"],
        ["mara", "words"],
      ],
    );
    assert(!views(world, "player").some((row) => row.version.text === note));
    assert.equal(calls, 1);

    const empty = await send("provider-empty");
    assert.equal(empty.statusCode, 502, empty.body);
    assert.match(empty.json().error, /model returned no answer/iu);
    const details = await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/error-details" });
    assert(details.json().errors.some((row: { details: string }) => JSON.parse(row.details).cause === "empty_output"));

    const malformed = await send("provider-bad-admission");
    assert.equal(malformed.statusCode, 502, malformed.body);
    assert.deepEqual(malformed.json().sceneFailure.diagnostic.checks, [{ code: "invalid_format", path: ["localKey"] }]);
    assert(!malformed.body.includes("Private Invented Name"));
    assert.equal(calls, 3);
  } finally {
    await host.stop();
  }
});

await runCase("gm-effects/tagged-memory-and-wish", async () => {
  const host = await packagedSceneServer();
  const wish = "I want to restore the old bench by the mill.";
  let calls = 0;
  host.model.chatComplete = async (messages, options) => {
    assert.equal(options?.responseFormat, undefined);
    const prompt = messages.map(({ content }) => content).join("\n");
    const response = ++calls;
    if (response === 1)
      assert.match(prompt, /"owner":"resident-id","for":\["resident-id","player"\],"class":"desire"/u);
    if (response === 2) {
      assert.match(prompt, /The game records the exact requested fact/u);
      assert.doesNotMatch(prompt, /Following decisions available|\[action N\]|"type":"npc\.admit"/u);
    }
    if (response === 3) assert.doesNotMatch(prompt, /game records the exact requested fact/u);
    return {
      content:
        response === 1
          ? `[mara]: ${wish}\n[keep]: ${JSON.stringify({ owner: "mara", class: "desire", text: wish })}`
          : response === 2
            ? "[mara] [remember]: I’ll remember where you like to sit."
            : "[mara]: That sounds pleasant.",
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 10 },
    };
  };
  const send = (submissionId: string, message: string, rememberFor?: string) =>
    host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        submissionId,
        message,
        mode: "chat",
        ...(rememberFor ? { rememberFor } : {}),
        expectedSceneRevision: host.scene().sceneRevision,
      },
    });
  try {
    assert.equal((await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).statusCode, 200);
    for (const [id, message, rememberFor] of [
      ["wish", '"What would you like to do someday?"'],
      ["single-listener", "I like to sit near the window.", "mara"],
      ["quoted-request", '"Please remember this for next visit: I prefer that we meet by the pond."'],
    ]) {
      const response = await send(id, message, rememberFor);
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(host.scene().submissions.at(-1)?.acceptance.rejected.length, 0);
    }
    const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
    const resident = views(world, "mara").map(({ version }) => version.text);
    assert(resident.includes(wish));
    assert(resident.includes("Player said: I like to sit near the window."));
    assert(!resident.some((text) => text.includes("meet by the pond")));
    assert(!views(world, "player").some(({ version }) => version.text === wish));
    assert.equal(calls, 3);
  } finally {
    await host.stop();
  }
});

await runCase("gm-effects/tagged-crossing-and-lasting-changes", async () => {
  const host = await packagedSceneServer();
  try {
    const read = () => createVillageRepository(() => host.documents as any).readAuthority({ memories: true });
    const before = await read();
    const room = { kind: "room" as const, placeId: "mill", zoneId: "common" };
    const [bench] = currentRoomViews(before.continuity, before.episodes, room, before.foundedAt);
    const promise = "I promise to bring you a cushion tomorrow.";
    const crossing = (to: string) => ["Narration!:", "[command]: " + JSON.stringify({ type: "move", who: "mara", to })];
    let calls = 0;
    host.model.chatComplete = async (messages, options) => {
      assert.equal(options?.responseFormat, undefined);
      assert(++calls <= 2, "each Scene exchange makes one GM request");
      const reply = crossing(calls === 1 ? "exterior" : "common");
      if (calls === 2) {
        const target = messages
          .flatMap(({ content }) => content.split("\n"))
          .filter((line) => line.startsWith('{"roomEntry":'))
          .map((line) => JSON.parse(line).roomEntry)
          .find(({ text }) => text === bench.version.text);
        assert(target, "the exact saved Zone detail is available for editing");
        reply.push(
          `[!mara]: ${promise}`,
          "[keep]: " + JSON.stringify({ for: ["mara", "player"], owner: "mara", class: "commitment", text: promise }),
          "Narration: Mara repositions the bench beside the window.",
          "[keep]: " +
            JSON.stringify({
              for: "room",
              replace: target.id,
              before: "against a plaster wall",
              text: "beside the window",
            }),
        );
      }
      return { content: reply.join("\n"), finishReason: "stop", usage: { inputTokens: 10, outputTokens: 10 } };
    };
    const send = async (submissionId: string, message: string, arrival: string) => {
      const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(active.statusCode, 200, active.body);
      const response = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId,
          message,
          mode: "chat",
          expectedSceneRevision: host.scene().sceneRevision,
        },
      });
      assert.equal(response.statusCode, 200, response.body);
      const scene = host.scene();
      assert.equal(scene.accompanying?.find(({ characterId }) => characterId === "mara")?.zoneId, arrival);
      assert.equal(scene.submissions.at(-1)?.acceptance.status, "applied");
      assert.deepEqual(scene.submissions.at(-1)?.acceptance.rejected, []);
      return read();
    };
    const moved = await send("routine-crossing", '"I’ll stay here while you check the entrance."', "exterior");
    assert.deepEqual(views(moved, "mara"), views(before, "mara"), "the crossing needs no extra memory");
    assert.equal(moved.episodes.records.at(-1)?.commandReceipts.length, 1);
    assert.equal(calls, 1);

    const saved = await send("promise-and-zone-edit", '"Mara, come back when you’re done."', "common");
    const episode = saved.episodes.records.at(-1)!;
    assert.equal(calls, 2);
    for (const id of ["mara", "player"]) {
      const commitment = views(saved, id).find(({ version }) => version.text === promise)?.version;
      assert.equal(commitment?.class, "commitment");
      assert(commitment.sources.some(({ excerpt }) => excerpt === promise));
    }
    assert.equal(
      observableRoomDescription(saved, "mill", "common", episode.capturedAt),
      "A wooden bench stands beside the window.",
    );
    assert(
      host
        .scene()
        .submissions.at(-1)
        ?.recordEvents?.some(({ text }) => text === "Zone changed"),
    );
  } finally {
    await host.stop();
  }
});

await runCase("gm-effects/tagged-zone-rejection", async () => {
  const host = await packagedSceneServer();
  try {
    const input = "I jostle the lantern stand beside the bench.";
    const prefix = "Mara looks up from her book.";
    const damage = "The bench is left with a charred edge.";
    const reaction = "We should sand that scorch mark down tomorrow.";
    const update = {
      for: "room",
      text: damage,
      source: [{ input, ground: { kind: "visible-action", to: ["player"] } }],
    };
    const replies = [
      ["Narration: The lantern wobbles, but Mara steadies it before it spills."],
      [`Narration: ${prefix}`, `Narration: ${damage}`, "[keep]: " + JSON.stringify(update), `[mara]: ${reaction}`],
      [`Narration: ${damage}`, "[keep]: " + JSON.stringify({ ...update, independent: false })],
    ];
    let calls = 0;
    host.model.chatComplete = async () => ({
      content: replies[calls++].join("\n"),
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 10 },
    });
    const send = async (submissionId: string) => {
      const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(active.statusCode, 200, active.body);
      return host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId,
          message: input,
          mode: "chat",
          expectedSceneRevision: active.json().session.sceneRevision,
        },
      });
    };
    const nearMiss = await send("lantern-near-miss");
    assert.equal(nearMiss.statusCode, 200, nearMiss.body);
    assert.match(nearMiss.body, /Mara steadies it before it spills/u);
    assert.deepEqual(host.scene().submissions.at(-1)?.acceptance.rejected, []);
    const denied = await send("unverified-zone-change");
    assert.equal(denied.statusCode, 200, denied.body);
    assert(denied.body.includes(prefix));
    assert(!denied.body.includes(damage) && !denied.body.includes(reaction));
    const turn = host.scene().submissions.at(-1)!;
    assert.match(turn.acceptance.rejected[0]?.reason, /room condition needs an actual outcome/u);
    assert(!turn.recordEvents?.some(({ text }) => text === "Zone changed"));

    const empty = await send("malformed-zone-change");
    assert.equal(empty.statusCode, 502, empty.body);
    assert.equal(calls, 3, "rejecting and trimming never makes a second model request");
    const scene = host.scene();
    assert(!scene.lines.some(({ content }) => content.includes(damage) || content.includes(reaction)));
    const world = await createVillageRepository(() => host.documents as any).readAuthority({ memories: true });
    assert.equal(
      observableRoomDescription(world, "mill", "common", turn.at),
      "A wooden bench stands against a plaster wall.",
    );
  } finally {
    await host.stop();
  }
});

await runCase("gm-effects/witnesses-and-zone-follow-up", async () => {
  const host = await packagedSceneServer({
    configure(world) {
      const mara = world.villagers[0];
      world.villagers.push({
        ...mara,
        characterId: "bryn",
        incarnation: "bryn:packaged",
        cardSnapshot: { ...mara.cardSnapshot, id: "bryn", name: "Bryn" },
      });
    },
    configureScene(scene) {
      const bryn = { characterId: "bryn", zoneId: "common", name: "Bryn", doing: "Sorting tools" };
      scene.participants.push(bryn);
      scene.activeIds.push(bryn.characterId);
      scene.accompanying!.push(bryn);
      scene.sceneAttendance!.occupants.push(bryn);
    },
  });
  try {
    const fact = "The wool shipment is due on Friday.";
    const secondFact = "The mill closes early on Mondays.";
    const summary = "Workers cleared the aisle. The loose awning still hung over the stall.";
    const title = "Loose awning";
    const damage = "The north stall has a bent awning support.";
    let situationId = "";
    let calls = 0;
    host.model.chatComplete = async (messages) => {
      const prompt = messages.map(({ content }) => content).join("\n");
      const reply =
        ++calls === 1
          ? [
              `[mara] [whisper player]: ${fact}`,
              "[keep]: " + JSON.stringify({ for: "witnesses", text: fact }),
              `[mara]: ${secondFact}`,
              "[keep]: " + JSON.stringify({ for: "witnesses", text: secondFact }),
              "Narration: The north stall's awning support bends and the fabric drops into the aisle. Workers pull the crates clear, then stop to assess the loose awning.",
              "[keep]: " + JSON.stringify({ for: "room", text: damage }),
              "[command]: " + JSON.stringify({ type: "zone.follow-up", title, summary, status: "active" }),
            ]
          : [
              "Narration: Workers take down the loose awning and stack the canvas beside the stall.",
              "[command]: " +
                JSON.stringify({
                  type: "zone.follow-up",
                  situationId,
                  title,
                  summary: "Workers took down the loose awning.",
                  status: "resolved",
                }),
            ];
      if (calls === 2) assert(prompt.includes(situationId) && prompt.includes(summary));
      return { content: reply.join("\n"), finishReason: "stop", usage: { inputTokens: 10, outputTokens: 10 } };
    };
    const send = async (submissionId: string, message: string) => {
      const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(active.statusCode, 200, active.body);
      const response = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId,
          message,
          mode: "chat",
          expectedSceneRevision: active.json().session.sceneRevision,
        },
      });
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(host.scene().submissions.at(-1)?.acceptance.rejected, []);
      return createVillageRepository(() => host.documents as any).readAuthority({ memories: true });
    };
    const saved = await send("witnesses-and-open-zone", "I talk with Mara and look towards the stall.");
    assert.equal(calls, 1);
    for (const actor of ["mara", "player", "bryn"]) {
      assert.equal(
        views(saved, actor).some(({ version }) => version.text === fact),
        actor !== "bryn",
      );
      assert(views(saved, actor).some(({ version }) => version.text === secondFact));
    }
    const [open] = saved.narrative!.situations;
    situationId = open.id;
    assert.equal(open.status, "active");
    assert.equal(open.summary, summary);
    assert.equal(saved.narrative!.conditions.length, 0);
    assert(observableRoomDescription(saved, "mill", "common", open.updatedAt).includes(damage));
    assert(!observableRoomDescription(saved, "mill", "common", open.updatedAt).includes(summary));
    const snapshot = await host.app.inject({ method: "GET", url: "/api/villages" });
    assert.equal(snapshot.statusCode, 200);
    const publicVenue: VillageVenue = snapshot.json().settings.venues[0];
    const current = publicVenue.zones!.find(({ id }) => id === "common")!;
    assert.deepEqual(current.statuses, [{ id: situationId, text: summary }]);
    assert(current.description.includes(damage));
    assert(!current.description.includes(summary));
    const from = Date.parse(open.updatedAt) + 1;
    const catchUp = (world: VillageState) =>
      returnCatchupOpportunities(world, new Date(from), new Date(from + 3 * 3_600_000), 2, false).opportunities;
    const opportunity = catchUp(saved).find(({ kind, zoneId }) => kind === "world" && zoneId === "common");
    assert(opportunity);
    const offscreen = await createVillageRepository(() => host.documents as any).readAuthority({ memories: true });
    const grant = admitDueWorldDevelopment(offscreen, opportunity.startsAt, opportunity.id);
    assert(grant?.situations.some(({ id }) => id === situationId));
    offscreen.narrative!.claims = [
      {
        id: grant.id,
        attemptId: grant.sourceId,
        venueId: "mill",
        zoneId: "common",
        fingerprint: backgroundRevision(grant),
      },
    ];
    const ongoing = structuredClone(offscreen);
    applyNarrativeDevelopment(ongoing, grant, {
      severity: "gentle",
      occurrence: "The crew is still working on the awning.",
      situation: {
        scope: "zone",
        id: situationId,
        expectedRevision: open.revision,
        title,
        summary: "The crew expects to finish after dark.",
        status: "active",
      },
      room: [],
      conditions: [],
      weather: null,
    });
    const ongoingVenue = ongoing.venues[0],
      ongoingZone = ongoingVenue.zones!.find(({ id }) => id === "common")!;
    ongoingZone.observed = captureVisitedZone(ongoing, ongoingVenue, ongoingZone, grant.at);
    assert.deepEqual(knownZoneStatuses(ongoingZone, grant.at), [
      { id: situationId, text: summary, lastObserved: true },
    ]);
    applyNarrativeDevelopment(offscreen, grant, {
      severity: "gentle",
      occurrence: "The aisle lies clear beside the stall.",
      situation: {
        scope: "zone",
        id: situationId,
        expectedRevision: open.revision,
        title,
        summary: "The awning lies folded beside the stall.",
        status: "resolved",
      },
      room: [{ text: "The folded awning lies beside the north stall." }],
      conditions: [],
      weather: null,
    });
    assert.equal(offscreen.narrative!.situations[0]?.status, "resolved");
    assert(
      observableRoomDescription(offscreen, "mill", "common", grant.at).includes(
        "The folded awning lies beside the north stall.",
      ),
    );
    const venue = offscreen.venues[0],
      zone = venue.zones!.find(({ id }) => id === "common")!;
    assert.deepEqual(knownZoneStatuses(zone, grant.at), [{ id: situationId, text: summary }]);
    zone.observed = captureVisitedZone(offscreen, venue, zone, grant.at);
    assert.equal(knownZoneStatuses(zone, grant.at), undefined);
    assert(zone.observed.description.includes("The folded awning lies beside the north stall."));
    const resolved = await send("resolve-zone-follow-up", "I check what happened to the awning.");
    assert.equal(calls, 2, "save and resolution each use one GM reply");
    assert.deepEqual(
      resolved.narrative!.situations.map(({ id, status, revision }) => ({ id, status, revision })),
      [{ id: situationId, status: "resolved", revision: 2 }],
    );
    assert(!catchUp(resolved).some(({ kind }) => kind === "world"));
  } finally {
    await host.stop();
  }
});

await runCase("gm-effects/relationship-answer", async () => {
  for (const variant of ["conclude", "native", "missing-command-beat"]) {
    const host = await packagedSceneServer();
    const native = variant !== "conclude";
    const answer = "I enjoy how curious you are when we talk.";
    const departure = "I leave now.";
    let calls = 0;
    host.model.chatComplete = async (messages: { content: string }[]) => {
      const ending = ++calls === 2;
      const fit = messages.map(({ content }) => content).join("\n");
      assert(!fit.includes('"relationshipAnswersDue"'));
      assert.equal(fit.includes('{"relationships":[{"for":"mara","about":"player","score":3}]}'), ending);
      return {
        content: JSON.stringify({
          segments: [
            said(ending ? "See you around." : "It's good to talk."),
            ...(ending && native
              ? [
                  { id: "exit", kind: "narration", text: "You head out.", requires: ["close"] },
                  { id: "last", kind: "narration", text: "Behind you, the light falls across the bench." },
                ]
              : []),
          ],
          ...(ending && native
            ? {
                commands: [
                  {
                    id: "close",
                    type: "scene.end",
                    at: variant === "missing-command-beat" ? "invented-segment" : "exit",
                    source: [{ input: departure, ground: { kind: "visible-action", to: ["mara"] } }],
                  },
                ],
              }
            : {}),
          keep: [
            {
              for: ["mara"],
              owner: "mara",
              about: ["player"],
              class: "perspective",
              current: true,
              text: ending ? answer : "I feel a little more at ease with the player.",
              source: ending ? ["self"] : ["said", "self"],
              relationship: ending ? { answer } : { impact: "small-positive", answer },
              independent: true,
            },
          ],
        }),
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    };
    const send = (ending: boolean) => {
      const conclude = ending;
      return host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/" + (conclude ? "leave" : "turn"),
        payload: {
          sessionId: "browser",
          submissionId: ending ? "finish-meeting" : "first-meeting",
          message: ending ? (native ? departure : "") : "I'd like to hear about your work.",
          mode: conclude ? "leave" : "chat",
          targetId: "",
          expectedSceneRevision: host.scene().sceneRevision,
        },
      });
    };
    const edge = async () => {
      const response = await host.app.inject({ method: "GET", url: "/api/villages/relationships" });
      assert.equal(response.statusCode, 200, response.body);
      return response.json().profiles.find((row: { characterId: string }) => row.characterId === "mara").scores[0];
    };
    try {
      assert.equal((await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).statusCode, 200);
      const turn = await send(false);
      assert.equal(turn.statusCode, 200, turn.body);
      const firstEdge = await edge();
      assert.equal(firstEdge.score, 3);
      assert.equal(firstEdge.answer, undefined);
      const ending = await send(true);
      assert.equal(ending.statusCode, 200, ending.body);
      assert.equal(host.scene().status, "closed");
      if (native) assert(host.scene().lines.some((line) => line.content.includes("the light falls across the bench")));
      const closingEdge = await edge();
      assert.equal(closingEdge.answer, undefined);
      assert.equal(closingEdge.score, 3);
      const saved = fixtureVillageState(host.records.get("villages-village").data, host.records);
      assert.equal(saved.villagers[0].relationshipScene?.id, host.scene().id);
      assert.equal(calls, 2);
      assert(!host.scene().lines.some((line) => line.content.includes(answer)));
    } finally {
      await host.stop();
    }
  }
});

for (const scenario of scenarios)
  await runCase("gm-effects/" + scenario, async () => {
    const project = scenario.startsWith("project-"),
      leave = scenario.endsWith("-leave"),
      held = scenario === "past-appointment";
    const host = await packagedSceneServer({
      configure(world, now) {
        if (scenario === "npc")
          world.worldPlaces.npcs["npc:nell"] = {
            id: "npc:nell",
            revision: 1,
            name: "Nell",
            label: "Courier",
            characterization: "A cheerful courier who collects leaves.",
            facts: [],
            associations: [{ placeId: world.venues[0].id, role: "Courier" }],
            availability: "",
            disabled: false,
            source: "fixture",
            updatedAt: new Date(now).toISOString(),
          };
        if (scenario === "capacity")
          world.villagers = ["mara", "bryn", "cora", "dev", "eli"].map((characterId) => ({
            ...structuredClone(world.villagers[0]),
            characterId,
            incarnation: characterId + ":packaged",
            cardSnapshot: { ...world.villagers[0].cardSnapshot, id: characterId, name: characterId },
          }));
        if (project) {
          initializeVenueAccess(world.venues[0]);
          world.venues[0].access!.managerIds = ["mara"];
          draftRenovationProject(
            world,
            "mill",
            {
              title: "Larger Common room",
              detail: "Enlarge the shared room.",
              form: "A larger building with a shared room.",
            },
            "project:common",
          );
        }
        const retain = (id: string, text: string, kind: "desire" | "perspective") =>
          retainNativeFact(
            world,
            {
              id,
              kind: "initialization",
              targetId: "mara",
              revision: 1,
              text,
              witnesses: ["mara"],
            },
            now,
            { class: kind, owner: continuityActor(world, "mara")!, current: true },
          );
        if (scenario === "wish") retain("recipe", "I want to share my complete leek-soup recipe.", "desire");
        if (scenario === "relationship") {
          retain("connection", "I count Player as a friend.", "perspective");
          retain("stance", "I feel wary around Player.", "perspective");
          retain("concern", "I remain concerned about our earlier disagreement.", "perspective");
        }
        if (scenario === "circumstance") {
          world.backgroundPace = "balanced";
          for (const zone of world.venues[0].zones!) zone.description = "A wooden sign hangs beside the doorway.";
          ensureNarrative(world, now);
        }
      },
      configureScene(scene, world) {
        if (scenario === "project-greet") scene.status = "opening";
        if (scenario === "circumstance") {
          scene.zoneId = admitNarrative(world, world.foundedAt, "fixture-selection")!.targets[0]!.zoneId;
          scene.accompanying![0].zoneId = scene.zoneId;
          scene.sceneAttendance!.occupants[0].zoneId = scene.zoneId;
        }
        if (scenario !== "capacity") return;
        scene.accompanying = ["mara", "bryn", "cora", "dev", "eli"].map((characterId, index) => ({
          characterId,
          zoneId: index < 2 ? "common" : "exterior",
        }));
        scene.sceneAttendance!.occupants = scene.accompanying.map(({ characterId, zoneId }) => ({
          characterId,
          zoneId,
          name: characterId,
          doing: "Listening",
        }));
        scene.activeIds = ["mara", "bryn"];
        scene.participants = scene.sceneAttendance!.occupants.slice(0, 2);
      },
    });
    let calls = 0,
      raw: any;
    host.model.chatComplete = async (messages: { content: string }[]) => {
      calls++;
      if (scenario === "npc")
        raw = {
          segments: [
            {
              id: "arrival",
              kind: "narration",
              text: "A courier enters and introduces herself as Nell.",
              requires: ["arrive"],
            },
            { id: "leaves", kind: "dialogue", speakerId: "new:nell", text: "I enjoy collecting pressed leaves." },
          ],
          commands: [
            {
              id: "arrive",
              type: "npc.admit",
              at: "arrival",
              localKey: "new:nell",
              existingId: "npc:nell",
              source: [seen("arrival")],
            },
          ],
          keep: [
            {
              id: "earlier",
              for: ["mara"],
              text: "Player said they were waiting for an important letter.",
              source: [
                {
                  input: "I am waiting for an important letter.",
                  ground: { kind: "spoken", to: ["mara"], at: "start" },
                },
              ],
            },
            {
              id: "hobby",
              for: ["mara", "player", "new:nell"],
              class: "information",
              about: ["new:nell"],
              text: "Nell says she enjoys collecting pressed leaves.",
              source: ["leaves"],
            },
          ],
        };
      else if (project)
        raw = {
          segments: [said("I approve the exact Larger Common room design, and I want to lead its construction.")],
          commands: ["approval", "builder"].map((decision) => ({
            id: decision,
            type: "project.decide",
            by: "mara",
            project: "project:common",
            decision,
            at: "said",
            source: ["said"],
          })),
        };
      else if (scenario === "wish" || scenario === "wish-new") {
        const desire = scenario === "wish" ? supplied(messages).find((row) => row.class === "desire") : undefined;
        if (scenario === "wish") assert.match(desire?.id ?? "", /^h:\d+$/, "the saved update uses a fitted short ID");
        raw = {
          segments: [
            said(
              "I've wanted to share my recipe with you. My leek soup uses leeks, potatoes and broth, simmered until tender. That's the complete recipe.",
            ),
          ],
          keep: [
            {
              id: "recipe",
              for: scenario === "wish" ? ["mara"] : ["mara", "player"],
              owner: "mara",
              class: "desire",
              ...(desire ? { replace: desire.id } : {}),
              text: "I wanted to share my complete leek-soup recipe with Player and have now shared it.",
              retire: "fulfilled",
              current: false,
              source: ["said"],
            },
          ],
        };
      } else if (scenario === "relationship") {
        const stance = supplied(messages).find((row) => row.text === "I feel wary around Player.");
        assert(stance, "the changed stance is actually fitted");
        raw = {
          segments: [said("Thank you for hearing me. I feel more at ease.")],
          keep: [
            {
              id: "stance",
              for: ["mara"],
              replace: stance.id,
              text: "I feel more at ease with Player after being heard.",
              current: true,
              source: ["said"],
            },
          ],
        };
      } else if (scenario === "capacity")
        raw = {
          segments: [
            {
              id: "cross",
              kind: "narration",
              text: "Mara and Bryn leave the room for the entrance.",
              requires: ["mara-move", "bryn-move"],
            },
          ],
          commands: ["mara", "bryn"].map((who) => ({
            id: who + "-move",
            type: "move",
            who,
            to: "exterior",
            at: "cross",
            source: [seen("cross")],
          })),
        };
      else if (scenario === "past-appointment")
        raw = {
          segments: [{ ...said("Meet me yesterday at 19:30."), requires: ["meeting"] }],
          commands: [
            {
              id: "meeting",
              type: "appointment",
              by: "mara",
              at: "said",
              when: { dayOffset: -1 },
              minute: 1170,
              source: ["said"],
            },
          ],
        };
      else if (scenario === "circumstance")
        raw = {
          segments: [{ id: "event", kind: "narration", text: "A gust rattles the wooden sign.", requires: ["sign"] }],
          commands: [
            {
              id: "sign",
              type: "circumstance",
              at: "event",
              situation: { title: "Rattling sign", summary: "The sign rattles in the breeze." },
              conditions: [
                {
                  observation: "The wooden sign rattles in the breeze.",
                  restriction: "none",
                  remedy: "Secure the bracket.",
                  durationMinutes: 10,
                },
              ],
              source: [seen("event")],
            },
          ],
        };
      else raw = { segments: [said("Good evening. Take care.")] };
      return { content: JSON.stringify(raw), finishReason: "stop", usage: { inputTokens: 10, outputTokens: 10 } };
    };
    try {
      const before = fixtureVillageState(host.records.get("villages-village").data, host.records);
      const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(active.statusCode, 200, active.body);
      const payload = {
        sessionId: "browser",
        submissionId: "b1111111-1111-4111-8111-111111111111",
        message: project
          ? "Would you approve the Larger Common room design?"
          : scenario === "wish"
            ? "Would you share your leek-soup recipe?"
            : scenario === "relationship"
              ? "How do you feel around Player?"
              : leave
                ? ""
                : scenario === "npc"
                  ? "I am waiting for an important letter."
                  : scenario === "capacity"
                    ? "Mara and Bryn, come outside now."
                    : "Hello.",
        mode: leave ? "leave" : "chat",
        targetId: "",
        expectedSceneRevision: host.scene().sceneRevision,
      };
      const url =
        scenario === "project-greet"
          ? "/api/villages/rooms/greet"
          : leave
            ? "/api/villages/rooms/leave"
            : "/api/villages/rooms/turn";
      const requestPayload = scenario === "project-greet" ? { sessionId: "browser" } : payload;
      const response = await host.app.inject({ method: "POST", url, payload: requestPayload });
      if (held) assert(response.statusCode >= 400, response.body);
      else assert.equal(response.statusCode, 200, scenario + ": " + response.body);
      assert.equal(calls, 1, "one GM purchase for the whole exchange");
      const world = await createVillageRepository(() => host.documents as any).readAuthority({ memories: true }),
        scene = host.scene(),
        turn = scene.submissions.at(-1)!;
      if (held) {
        assert.equal(turn.acceptance.status, "abandoned");
        assert.equal(turn.narration, undefined, "a failed reply does not retain the provider output");
        assert.equal(
          scene.lines.filter((line) => line.role === "assistant").length,
          0,
          "failed assertions never become displayed fiction",
        );
        assert.equal(world.episodes.records.filter((episode) => episode.sceneId === "browser").length, 0);
        assert.equal(response.statusCode, 502);
        assert.match(turn.progressError ?? "", /past|nonexistent/);
      } else {
        assert.equal(turn.acceptance.status, "applied");
        const episode = world.episodes.records.find((row) => row.id === turn.episodeId)!;
        assert(episode, "the public reply has its canonical accepted Episode");
        if (scenario !== "project-greet") assert.equal(episode.privateInput, payload.message);
        if (scenario === "capacity") {
          assert.deepEqual(
            episode.segments.map(({ content }) => content),
            ["The crossing didn't go through."],
          );
          assert.equal(episode.commandReceipts.length, 0);
          assert(episode.rejectedEffects?.some(({ reason }) => /overcrowd/u.test(reason)));
          for (const id of ["mara", "bryn"])
            assert.equal(scene.accompanying!.find((row) => row.characterId === id)!.zoneId, "common");
        }
        if (leave) {
          assert.equal(scene.status, "closed");
          const selected = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
          assert.equal(selected.json().session, null);
        }
        if (scenario === "npc") {
          const npc = Object.values(world.worldPlaces.npcs).find((row) => row.name === "Nell")!;
          assert(npc);
          const earlier = episode.grounding.find(
            (source) => source.kind === "speech" && source.actorId === "player" && source.excerpt === payload.message,
          );
          assert(earlier, "the original spoken excerpt has actual canonical grounding");
          assert(earlier.perceptions.some((row) => row.actorId === "mara"));
          assert(
            !earlier.perceptions.some((row) => row.actorId === npc.id),
            "a later arrival cannot hear the original speech",
          );
          assert(episode.segments.some((line) => line.speakerId === npc.id));
          for (const id of ["mara", "player", npc.id])
            assert.equal(
              views(world, id).filter((row) => row.version.text === "Nell says she enjoys collecting pressed leaves.")
                .length,
              1,
            );
          assert(!views(world, npc.id).some((row) => row.version.text.includes("important letter")));
          assert(
            !JSON.stringify(world.continuity).includes("new:nell"),
            "provisional references never enter canonical knowledge",
          );
        }
        if (project) {
          const saved = world.projects.find((row) => row.id === "project:common")!;
          assert.equal(saved.status, "planning", "speech does not start construction");
          assert(saved.lifecycle!.approvals.some((row) => row.residentId === "mara"));
          assert(saved.lifecycle!.candidates.some((row) => row.residentId === "mara"));
          assert.equal(episode.commandReceipts.filter((row) => row.kind === "project").length, 2);
          const proofs = episode.grounding.filter((source) => source.kind === "speech");
          assert(proofs.length > 0, "Project decisions retain actual spoken proof");
          assert(proofs.every((source) => episode.segments.some((line) => line.id === source.unitId)));
        }
        if (scenario === "wish" || scenario === "wish-new") {
          const wishes = continuityWishes(world, "mara", true, world.foundedAt);
          assert.equal(wishes.length, 1);
          assert.equal(wishes[0].status, "fulfilled");
          const root = world.continuity.records.find((record) => record.id === wishes[0].wishId)!;
          assert(
            !views(world, "mara").some((row) => row.id === root.id && row.current && continuityGuidesHolder(row)),
            "fulfilled desires never remain in the standing initiative lane",
          );
          if (scenario === "wish-new") {
            const versions = world.continuity.versions.filter((version) => version.rootId === root.id);
            assert.equal(versions.length, 2, "a fresh completed meaning has one final version per knower");
            assert.equal(Object.keys(root.heads).length, 2);
            for (const version of versions) {
              assert.equal(version.closed?.reason, "fulfilled");
              assert.equal(version.sources.length, 1);
              assert.equal(version.sources[0].excerpt, raw.segments[0].text);
              assert.equal(version.sources[0].unitId, episode.segments[0].id);
            }
            assert.equal(continuityWishes(world, "mara", false, world.foundedAt)[0].status, "fulfilled");
          }
        }
        if (scenario === "relationship") {
          assert(
            views(world, "mara").some(
              (row) => row.version.text === "I feel more at ease with Player after being heard.",
            ),
          );
          for (const text of ["I count Player as a friend.", "I remain concerned about our earlier disagreement."]) {
            assert.equal(
              views(world, "mara").find((row) => row.version.text === text)!.version.id,
              views(before, "mara").find((row) => row.version.text === text)!.version.id,
              "a stance change preserves unrelated complete meanings",
            );
          }
        }
        if (scenario === "circumstance") {
          assert.equal(world.narrative!.conditions.length, 1);
          assert.equal(world.narrative!.receipts.length, 1);
          assert.equal(episode.commandReceipts.filter((row) => row.kind === "circumstance").length, 1);
        }
      }
      const replay = await host.app.inject({
        method: "POST",
        url,
        payload: { ...requestPayload, ...(held ? { retryOfAttemptId: scene.operation?.attemptId } : {}) },
      });
      if (held) assert(replay.statusCode >= 400, replay.body);
      else assert.equal(replay.statusCode, 200, replay.body);
      assert.equal(calls, 1, "replay never purchases another response");
      const cold = await createVillageRepository(() => host.documents as any).readAuthority({ memories: true });
      assert.deepEqual(cold.continuity, world.continuity, "replay neither duplicates nor changes common versions");
      assert.deepEqual(cold.episodes, world.episodes);
    } finally {
      await host.stop();
    }
  });

await runCase("gm-effects/room-appearance", async () => {
  const host = await packagedSceneServer({
    configure(world) {
      world.automaticZonePictures = true;
      const venue = world.venues[0];
      const zone = venue.zones!.find((zone) => zone.id === "common")!;
      zone.dayNight = false;
      zone.image = { id: "old-art", ref: "global-gallery:old-art", url: "/old-art.png" };
      zone.picture = { base: zone.image, daylight: true, context: zoneAppearanceContext(zone.description, venue.form) };
    },
  });
  try {
    const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(active.statusCode, 200, active.body);
    const read = () => createVillageRepository(() => host.documents as any).readAuthority({ memories: true });
    const before = await read();
    const holder = { kind: "room" as const, placeId: "mill", zoneId: "common" };
    const prior = currentRoomViews(before.continuity, before.episodes, holder, before.foundedAt)[0];
    const visible = "The wooden bench now faces the window.";
    const temporary = "An independent bright patch from a lantern falls on the floor.";
    const secret = "A violet envelope is hidden beneath the bench.";
    let reply: unknown = {
      segments: [{ id: "change", kind: "narration", text: visible + " " + temporary }],
      keep: [
        { for: "room", replace: prior.id, text: visible, source: [seen("change")] },
        { for: "room", text: temporary, source: [seen("change")], expiresInMinutes: 60 },
      ],
    };
    host.model.chatComplete = async () => ({
      content: JSON.stringify(reply),
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 10 },
    });
    const send = async (submissionId: string, message: string) => {
      const result = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId,
          message,
          mode: "chat",
          targetId: "",
          expectedSceneRevision: host.scene().sceneRevision,
        },
      });
      assert.equal(result.statusCode, 200, result.body);
    };
    await send("a1111111-1111-4111-8111-111111111111", "I turn the bench toward the window and light a lantern.");
    const edited = await read();
    const acceptedAt = edited.episodes.records.at(-1)!.capturedAt;
    const description = visible + "\n\n" + temporary;
    assert.equal(observableRoomDescription(edited, "mill", "common", acceptedAt), description);
    assert.equal(
      observableRoomDescription(edited, "mill", "common", new Date(Date.parse(acceptedAt) + 3600000).toISOString()),
      visible,
      "an independent temporary entry expires without restoring earlier prose",
    );
    const inspect = async () => {
      const snapshot = await host.app.inject({ method: "GET", url: "/api/villages" });
      assert.equal(snapshot.statusCode, 200, snapshot.body);
      const body = snapshot.json();
      for (const venue of [body.settings.venues[0], body.sceneVenue.venue]) {
        const zone = venue.zones.find((zone: { id: string }) => zone.id === "common");
        assert.equal(zone.description, description);
        assert.equal(zone.pictureOutdated, true, "Only known appearance makes existing artwork stale");
      }
      assert.doesNotMatch(JSON.stringify(body.settings.venues), /violet envelope|bench stands against/);
      return (await read()).venues[0].zones!.find((zone) => zone.id === "common")!.observed!.context;
    };
    const observed = await inspect();
    reply = {
      segments: [{ id: "change", kind: "narration", text: "Something slides quietly beneath the bench." }],
      keep: [{ for: "room", text: secret, visibility: "concealed", source: [seen("change")] }],
    };
    await send("a2222222-2222-4222-8222-222222222222", "I hide the envelope under the bench.");
    assert.equal(await inspect(), observed, "concealed-only changes leave observable appearance unchanged");
    const cold = await read();
    assert(
      currentRoomViews(cold.continuity, cold.episodes, holder, acceptedAt).some(
        ({ version }) => version.text === secret,
      ),
    );
    assert.equal(cold.zonePictureBudget?.used ?? 0, 0);
    assert.equal(cold.venues[0].zones!.find((zone) => zone.id === "common")!.image?.id, "old-art");

    const readVillageState = async () => structuredClone(cold);
    const mutateVillageState = async (update: (state: VillageState) => unknown) => {
      await update(cold);
      return structuredClone(cold);
    };
    const buildVillageSnapshot = async () => ({}) as never;
    const commands = createVenueCommands({
      readVillageState,
      mutateVillageState,
      buildVillageSnapshot,
      withSceneNavigation: (operation) => operation(),
      sceneQueries: () => ({ activeVenueSession: async () => null }),
    });
    const prompts: string[] = [];
    const images = createLocationImages({
      readVillageState,
      mutateVillageState,
      buildVillageSnapshot,
      canGenerateZonePicture: async () => true,
      assertVenueImageAccess: commands.assertVenueImageAccess,
      setVillageVenueImage: commands.setVillageVenueImage,
      readVillageImageLore: async () => "",
      generateVillageImage: async ({ prompt, beforeDispatch }) => {
        await beforeDispatch?.();
        prompts.push(prompt);
        return { bytes: Buffer.from("fixture"), mime: "image/png", base64: "" };
      },
      uploadVillageGalleryImage: async () => ({ id: "new-art", ref: "global-gallery:new-art", url: "/new-art.png" }),
      decodeImageDataUrl: () => {
        throw new Error("Unexpected reference upload");
      },
      villagesLogger: () => ({ warn() {} }),
    });
    await images.generateVillageLocationImage("mill", "common");
    assert.equal(prompts.length, 1);
    assert(prompts[0].includes(visible) && prompts[0].includes(temporary));
    assert.doesNotMatch(prompts[0], /violet envelope|bench stands against/);
    const pictured = cold.venues[0].zones!.find((zone) => zone.id === "common")!;
    assert.equal(pictured.picture?.context, observed);
    assert.equal(pictured.image?.id, "new-art");
  } finally {
    await host.stop();
  }
});
