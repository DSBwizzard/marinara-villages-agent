import { sharedVenuesFixture } from "./helpers/venues.fixture.js";
import AdmZip from "adm-zip";
import Fastify from "fastify";
import assert from "node:assert/strict";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import {
  coerceVillageState,
  defaultVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { continuityViews } from "../packages/villages/src/server/domain/rules/continuity.js";
import { initializeRoomContinuity } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { initialOpening } from "../packages/villages/src/server/domain/rules/opening-gathering.js";
import { captureSceneContinuity } from "../packages/villages/src/server/domain/rules/scene-continuity.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import { applyAccessCommand } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { defaultVenueSpace } from "../packages/villages/src/server/domain/rules/venue-model.js";
import {
  SCENE_TERMINAL_PREFIX,
  terminalForScene,
} from "../packages/villages/src/server/features/scenes/scene-terminal.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import { sceneChatDraft, sceneFixtureText, fixtureCrossing } from "./helpers/tagged-scene.fixture.js";
import {
  authorSceneFixture,
  authorVillageFixture,
  fixtureSceneState,
  storedVillage,
} from "./helpers/village-storage.fixture.js";

// Use the exact packaged server with real HTTP handlers and synthetic host I/O.
const receipt = JSON.parse(await readFile(".build-tmp/package-build.json", "utf8"));
const zip = new AdmZip(receipt.retainedArchivePath ?? receipt.archivePath ?? receipt.archive);
const packagedServer = zip.getEntries().find((entry) => entry.entryName.endsWith("server.mjs"));
assert(packagedServer);
assert.deepEqual(packagedServer.getData(), await readFile("packages/villages/server.mjs"));
const { activate } = await import(pathToFileURL(resolve("packages/villages/server.mjs")).href);
// Load the archive's Date subclasses before installing MockDate.
mock.timers.enable({ apis: ["Date"], now: Date.now() });
const at = new Date().toISOString();
const people = [
  { characterId: "aqua", name: "Aqua", zoneId: "terrace" },
  { characterId: "feddy", name: "Feddy Fastbayer", zoneId: "terrace" },
  { characterId: "neighbor", name: "Neighbor", zoneId: "kitchen" },
  { characterId: "distant", name: "Distant Resident", zoneId: "bedroom" },
];
const placeId = "harbour",
  sceneId = "harbour-scene";
const venue = venueFixture({
  id: placeId,
  name: "The Harbour Terrace",
  zones: [
    {
      ...defaultVenueSpace("other", "An outdoor approach."),
      id: "exterior",
      name: "Entrance",
      kind: "exterior",
      seen: true,
      connectedTo: ["terrace"],
    },
    {
      ...defaultVenueSpace("other", "A terrace facing the harbour."),
      id: "terrace",
      name: "Terrace",
      kind: "public",
      seen: true,
      connectedTo: ["exterior", "kitchen"],
    },
    {
      ...defaultVenueSpace("other", "A kitchen with stone counters."),
      id: "kitchen",
      name: "Kitchen",
      kind: "public",
      connectedTo: ["terrace", "bedroom"],
    },
    {
      ...defaultVenueSpace("other", "UNSEEN BEDROOM FURNITURE."),
      id: "bedroom",
      name: "Bedroom",
      kind: "restricted",
      connectedTo: ["kitchen"],
      access: {
        mode: "permission-required",
        managerIds: ["distant"],
        memberIds: ["distant"],
        memberRoles: [],
        inviterIds: [],
        visitorHours: "always",
        accompanied: false,
      },
    },
  ],
});
const village = coerceVillageState({
  ...defaultVillageState(),
  seed: "packaged-zone-events",
  foundedAt: at,
  setupAt: at,
  automaticZonePictures: false,
  timeZone: "UTC",
  playerPersonaId: "persona",
  playerPersonaName: "Player",
  playerPersonaIdentity: "A visitor",
  startingHistory: {
    ...defaultVillageState().startingHistory,
    reviewed: Object.fromEntries(people.map(({ characterId }) => [characterId, "resident-" + characterId])),
  },
  venues: [
    venue,
    venueFixture({
      id: "old-greens",
      name: "The Old Greens",
      zones: [
        {
          ...defaultVenueSpace("other", "An iron gate."),
          id: "exterior",
          name: "Entrance",
          kind: "exterior",
          seen: true,
          connectedTo: ["trail"],
        },
        {
          ...defaultVenueSpace("other", "A hiking trail."),
          id: "trail",
          name: "Hiking Trail",
          kind: "public",
          seen: true,
          connectedTo: ["exterior"],
        },
      ],
    }),
    ...sharedVenuesFixture(),
  ],
  villagers: people.map(({ characterId, name, zoneId }) => {
    const block = {
      startMinute: 0,
      endMinute: 1440,
      activity: "Passing the time",
      venueId: placeId,
      zoneId,
      status: "online" as const,
      flexible: true,
    };
    const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(new Date(at));
    const agenda = agendaFixture({
      day: [block],
      generatedAt: at,
      personalizationPending: false,
      activeDay: {
        dateKey: at.slice(0, 10),
        weekday: weekday as NonNullable<ReturnType<typeof agendaFixture>["activeDay"]>["weekday"],
        blocks: [block],
        scheduleInformed: false,
      },
    });
    return {
      characterId,
      incarnation: "resident-" + characterId,
      letterFontId: "caveat",
      addedAt: at,
      cardSnapshot: {
        id: characterId,
        name,
        description: "An authored resident.",
        sourceStatus: "available",
        capturedAt: at,
        revision: 1,
      },
      agenda,
    };
  }),
});
const location = village.venues[0]!;
for (const zone of location.zones!)
  initializeRoomContinuity(village, location.id, zone.id, zone.description, "authored", at);
const occupants = people.map((person) => ({ ...person, doing: "Passing the time" }));
const scene = coerceSession({
  version: 5,
  sceneRevision: 1,
  id: sceneId,
  placeId,
  placeName: location.name,
  zoneId: "terrace",
  area: "public",
  villageSeed: village.seed,
  status: "active",
  startedAt: at,
  lastActivityAt: at,
  activeIds: ["aqua", "feddy"],
  participants: occupants.filter(({ zoneId }) => zoneId === "terrace"),
  sceneAttendance: { capturedAt: at, layout: captureSceneLayout(location), occupants },
  accompanying: people.map(({ characterId, zoneId }) => ({ characterId, zoneId })),
});
scene.continuity = captureSceneContinuity(village, scene, Date.parse(at));

const villageRecordId = "villages-village";
const sceneRecordId = "villages-venue-visit-" + sceneId;
const records = new Map<string, any>();
function seed(id: string, kind: string, data: unknown) {
  records.set(id, { id, kind, packageId: "villages", data, revision: 1, createdAt: at, updatedAt: at });
}
seed(villageRecordId, "village", authorVillageFixture(records, village));
seed(sceneRecordId, "venue-visit", authorSceneFixture(records, scene, village));
seed("villages-active-venue", "venue-active", { sessionId: sceneId, placeId });
const savedScene = () => fixtureSceneState(records.get(sceneRecordId).data, records);
const turnOf = (id: string) => savedScene().submissions.find((turn) => turn.id === id);
const episodeOf = (id: string) =>
  storedVillage(records).episodes.records.find((episode) => episode.submissionId === id);
type Fault = { id: string; owner: "outbox" | "world"; time: "before" | "after" };
let fault: Fault | undefined;
let failGatheringCompletion = false;
const clone = structuredClone;
const documents = {
  getById: async (_package: string, id: string) => clone(records.get(id) ?? null),
  list: async (_package: string, kind: string) =>
    [...records.values()].filter((row) => row.kind === kind).map((row) => clone(row)),
  async create(input: any) {
    assert(!records.has(input.id), input.id);
    const row = { ...clone(input), revision: 1 };
    records.set(input.id, row);
    return clone(row);
  },
  async update(input: any) {
    const prior = records.get(input.id);
    if (!prior || prior.revision !== input.expectedRevision) return null;
    const row = { ...prior, data: clone(input.data), revision: prior.revision + 1 };
    if (failGatheringCompletion && input.id === villageRecordId && row.data.opening?.stage === "complete") {
      failGatheringCompletion = false;
      throw Error("Injected failure before gathering completion");
    }
    let injected: Fault | undefined;
    if (fault) {
      const outbox =
        fault.owner === "outbox" &&
        input.id === sceneRecordId &&
        !turnOf(fault.id) &&
        fixtureSceneState(row.data, records).submissions.some((entry) => entry.id === fault!.id);
      const world =
        fault.owner === "world" &&
        input.id === villageRecordId &&
        row.data.memoryHead?.id !== prior.data.memoryHead?.id &&
        turnOf(fault.id)?.acceptance.status === "pending";
      if (outbox || world) {
        injected = fault;
        fault = undefined;
      }
    }
    if (injected?.time === "before") throw Error("Injected failure before " + injected.owner + " save");
    records.set(input.id, row);
    if (injected?.time === "after") throw Error("Injected acknowledgement loss after " + injected.owner + " save");
    return clone(row);
  },
  remove: async (_package: string, id: string, revision: number) =>
    records.get(id)?.revision === revision && records.delete(id),
};

let completions = 0;
let answer: { content: string | ((prompt: string) => string); finishReason: string } | undefined;
let lastInput = "";
let lastPrompt = "";
const contactMessage = "I call out across the terrace.";
const model = {
  connectionId: "synthetic",
  model: "fixture",
  maxContext: 64000,
  maxOutputTokens: 4096,
  fitContext: (messages: any[], options: any) => ({ messages, ...options, trimmed: false }),
  async chatComplete(messages: { role: string; content: string }[], options?: { responseFormat?: unknown }) {
    completions++;
    assert.match(messages[0].content, /GM of Villages/);
    const prompt = messages.map(({ content }) => content).join("\n");
    lastPrompt = prompt;
    if (!prompt.includes("Show a brief moment already in progress")) assert.equal(messages.at(-2)?.role, "user");
    lastInput = messages.at(-2)?.content ?? "";
    if (lastInput === contactMessage) {
      assert.match(prompt, /Contact context: .*"boundaryZoneId":"kitchen"/u);
      assert.doesNotMatch(prompt, /"kind":"knock"|doorway contact/iu);
    }
    if (prompt.includes("return an empty beats array")) {
      assert(prompt.includes('{"scene":['));
      assert.doesNotMatch(messages.at(-1)!.content, /one JSON object/);
      assert.doesNotMatch(prompt, /"localNpc":|new:baker/);
      assert.equal(options?.responseFormat, undefined);
    }
    assert(answer, "Only an explicitly supplied synthetic response may dispatch");
    const selected = answer;
    answer = undefined;
    return {
      ...selected,
      content: sceneFixtureText(
        messages,
        typeof selected.content === "string" ? selected.content : selected.content(prompt),
      ),
      usage: { inputTokens: 10, outputTokens: 10 },
    };
  },
};
const writer = (...beats: { who?: string | object; cross?: number; parts: object[] }[]) => JSON.stringify({ beats });
const person = (who: string, ...parts: object[]) => ({ who, parts });
const setting = (visible: string) => ({ parts: [{ visible, view: "scene" }] });
const runtime = {
  persistence: { documents },
  resources: {
    listCharacters: async () =>
      people.map(({ characterId: id, name }) => ({
        id,
        revision: 1,
        data: { id, name, description: "An authored resident." },
      })),
    listPersonas: async () => [{ id: "persona", data: { name: "Player", description: "A visitor" } }],
    listLorebooks: async () => [],
    listEligibleLorebookEntries: async () => [],
  },
  languageModels: { resolve: async () => model, resolveForRequest: async () => model },
  json: { parseJsonish: JSON.parse },
  logger: { info() {}, warn() {}, error() {}, debug() {}, debugOverride() {} },
  isDebugAgentsEnabled: () => false,
  getAgentConfig: async () => ({ settings: {} }),
};
let app = Fastify();
let stop: (() => Promise<void>) | undefined;
async function start() {
  stop = await activate({
    api: {
      runtime,
      registerPrivilegedRoutes: async (routes: any, options: any) => {
        await app.register(
          async (instance) =>
            routes(
              Object.fromEntries(
                ["get", "post", "put", "patch", "delete", "addContentTypeParser"].map((method) => [
                  method,
                  (instance as any)[method].bind(instance),
                ]),
              ),
            ),
          options,
        );
        return () => app.close();
      },
    },
  });
}
async function restart(baseline?: typeof records) {
  await stop?.();
  stop = undefined;
  await app.close();
  if (baseline) {
    records.clear();
    for (const [id, row] of clone(baseline)) records.set(id, row);
  }
  app = Fastify();
  await start();
}
const roomUrl = "/rooms/" + sceneId;
async function request(url: string, payload?: object, status = 200) {
  const response = await app.inject({
    method: payload === undefined ? "GET" : "POST",
    url: "/api/villages" + url,
    ...(payload === undefined ? {} : { payload }),
  });
  assert.equal(response.statusCode, status, url + " " + response.body);
  return response.json();
}
async function setSpontaneousEvents(value: boolean) {
  const response = await app.inject({
    method: "PATCH",
    url: "/api/villages/settings",
    payload: { spontaneousEvents: value },
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().settings.spontaneousEvents, value);
}
const submit = (id: string, message = "I watch the water.") => ({
  sessionId: sceneId,
  submissionId: id,
  ...sceneChatDraft(message),
  mode: "chat",
  targetId: "",
  expectedSceneRevision: savedScene().sceneRevision,
});
const provide = (raw: object) => (answer = { content: JSON.stringify(raw), finishReason: "stop" });
async function turn(id: string, raw: object, message?: string, contacted?: string) {
  const payload = {
    ...submit(id, message),
    ...(contacted
      ? { composition: undefined, mode: "contact", contact: { kind: "call", boundaryZoneId: contacted } }
      : {}),
  };
  provide(raw);
  const before = completions;
  const result = await request("/rooms/turn", payload);
  if (contacted) assert.equal(lastInput, payload.message);
  else {
    const parts = JSON.parse(lastInput) as { kind: string; text: string }[];
    assert(parts.every((part) => payload.message.includes(part.text)));
    if (id === "mixed") {
      assert.deepEqual(
        parts.map((part) => part.kind),
        ["private", "speech", "private"],
      );
      assert.equal(parts[1]!.text, "“We can discuss the harbour tomorrow.”");
    }
  }
  assert.equal(completions, before + 1);
  assert.equal(turnOf(id)?.acceptance.status, "applied");
  const episode = episodeOf(id);
  assert.equal(episode?.privateInput, payload.message);
  assert.equal(turnOf(id)?.episodeId, episode?.id);
  await request("/rooms/turn", payload);
  assert.equal(completions, before + 1, "Committed replay cannot purchase a replacement");
  return result;
}
async function history(scope: string) {
  return request(roomUrl + "/history?" + new URLSearchParams({ scope }));
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async () => Response.json([]);
try {
  await start();
  await request("");
  const opening = await request("/rooms/active");
  assert.equal(opening.session.id, sceneId);
  assert.deepEqual(opening.session.activeIds.toSorted(), ["aqua", "feddy"]);
  assert.equal(completions, 0, "Activation and reading prepare no model work");
  const baseline = clone(records);
  await request("/rooms/zone", { sessionId: sceneId, expectedSceneRevision: savedScene().sceneRevision }, 400);
  await request("/rooms/enter-private", { sessionId: sceneId, ownerId: "distant" }, 404);
  for (const mode of ["ask", "act", "fulfill", "leave", undefined])
    await request("/rooms/turn", { ...submit("unsupported-" + String(mode)), mode }, 400);
  assert.deepEqual(records, baseline);
  assert.equal(completions, 0);

  const spoken = "We can discuss the harbour tomorrow.";
  const original = "  I privately think of the hidden brass key.\nI say, “" + spoken + "”  🪑";
  const ordinary = await turn(
    "mixed",
    {
      segments: [{ id: "reply", kind: "dialogue", speakerId: "aqua", text: "Tomorrow sounds good." }],
      keep: [
        {
          id: "remember",
          for: ["aqua", "player"],
          class: "information",
          text: spoken,
          source: [{ input: spoken, ground: { kind: "spoken", to: ["aqua"] } }],
        },
      ],
    },
    original,
  );
  const mixed = episodeOf("mixed")!;
  const savedInput = savedScene().lines.find((line) => line.kind === "input")!;
  assert.equal(savedInput.content, original);
  assert.deepEqual(savedInput.heardBy, []);
  assert(mixed.grounding.some((source) => source.excerpt === spoken && source.kind === "speech"));
  assert(!JSON.stringify(mixed.grounding).includes("hidden brass key"));
  const logicalWorld = storedVillage(records);
  assert(
    continuityViews(logicalWorld.continuity, continuityActor(logicalWorld, "aqua")!, at, new Set()).some(
      (view) => view.version.text === spoken,
    ),
  );
  for (const [id, canHear] of [
    ["neighbor", true],
    ["distant", false],
  ] as const) {
    const view = actorEpisodeView(
      mixed,
      logicalWorld.continuity,
      continuityActor(logicalWorld, id)!,
      logicalWorld.episodes,
    );
    const recalled = JSON.stringify(view);
    assert.equal(recalled.includes(spoken), canHear);
    assert.equal(recalled.includes("Tomorrow sounds good."), canHear);
    assert(!recalled.includes("hidden brass key"));
  }
  const scope = ordinary.session.playback.scope;
  for (const url of ["/history", "/playback"]) {
    const response = await request(roomUrl + url + "?" + new URLSearchParams({ scope }));
    const input = response.lines.find((line: any) => line.kind === "input");
    assert.equal(input.content, original);
    assert.deepEqual(input.heardBy ?? [], []);
    assert.doesNotMatch(JSON.stringify(response), /"readset"|"grounding"|"checkpoints"|"attempts"/);
  }
  await request("/rooms/turn", submit("mixed", original + " changed"), 409);
  const gathering = clone(records);
  const openingRecord = initialOpening(["aqua", "feddy"], placeId, "founding");
  openingRecord.gatheringSceneId = sceneId;
  gathering.get(villageRecordId).data.opening = openingRecord;
  gathering.get(sceneRecordId).data.openingGatheringId = openingRecord.id;

  const beforeContact = completions;
  provide({ segments: [{ kind: "dialogue", speakerId: "aqua", text: "I am here." }] });
  const contact = {
    ...submit("contact", contactMessage),
    composition: undefined,
    mode: "contact",
    contact: { boundaryZoneId: "kitchen" },
  };
  await request("/rooms/turn", contact);
  await request("/rooms/turn", {
    ...contact,
    contact: { ...contact.contact, kind: "knock" },
  });
  assert.equal(completions, beforeContact + 1);
  assert.equal(turnOf("contact")?.mode, "contact");
  const doorway = await turn(
    "doorway-call",
    {
      segments: [
        { kind: "dialogue", speakerId: "neighbor", text: "I can hear you from the Kitchen.", delivery: "shout" },
      ],
    },
    "Anyone there?",
    "kitchen",
  );
  const doorwayPublic = JSON.stringify(await history(scope));
  assert.match(doorwayPublic, /I can hear you from the Kitchen/);
  assert.doesNotMatch(JSON.stringify(doorway) + doorwayPublic, /Distant Resident|UNSEEN BEDROOM FURNITURE|"soundOnly"/);
  await turn("local", {
    segments: [{ kind: "dialogue", speakerId: "aqua", text: "The tide is coming in." }],
  });
  const local = episodeOf("local")!.segments[0];
  assert.deepEqual(local.heardBy.toSorted(), ["aqua", "feddy", "neighbor", "player"]);
  assert.equal(local.soundOnly, undefined);
  const beforeRestart = completions;
  await restart();
  assert.doesNotMatch(JSON.stringify(await history(scope)), /indistinct|Distant Resident/);
  assert.equal(completions, beforeRestart);

  const arrival = await turn(
    "crossing",
    {
      segments: [
        { id: "before", kind: "dialogue", speakerId: "neighbor", text: "I can hear the gulls from here." },
        {
          id: "cross",
          kind: "narration",
          text: "Neighbor steps out of the Kitchen onto the Terrace beside you.",
          requires: ["arrive"],
        },
        {
          id: "after",
          kind: "dialogue",
          speakerId: "neighbor",
          text: "I work in the harbour workshop.",
          delivery: "whisper",
          targetId: "player",
        },
      ],
      commands: [
        {
          id: "arrive",
          type: "move",
          who: "neighbor",
          to: "terrace",
          at: "cross",
          source: [{ segment: "cross", perceive: { kind: "seen", by: ["player"] } }],
        },
      ],
      keep: [
        {
          for: ["player"],
          class: "information",
          text: "Neighbor works in the harbour workshop.",
          source: [{ segment: "after", perceive: { kind: "heard", by: ["player"] } }],
        },
      ],
    },
    "I ask Neighbor to come onto the Terrace.",
    "kitchen",
  );
  const moved = episodeOf("crossing")!;
  assert(moved.segments[0].heardBy.includes("player"));
  assert.deepEqual(moved.segments[2].heardBy.toSorted(), ["neighbor", "player"]);
  assert.equal(moved.commandReceipts[0].movement?.zoneId, "terrace");
  const arrivedPublic = JSON.stringify(arrival) + JSON.stringify(await history(scope));
  assert.match(arrivedPublic, /harbour workshop/);
  assert(arrivedPublic.includes("I can hear the gulls from here."));

  await restart(baseline);
  await request("/rooms/end", { sessionId: sceneId, expectedSceneRevision: savedScene().sceneRevision });
  await setSpontaneousEvents(true);
  const beforeEmpty = completions;
  const green = (await request("/rooms", { venueId: "old-greens", zoneId: "exterior" })).session;
  assert.equal(green.status, "active");
  assert.equal(green.visitEventOpening, undefined);
  assert.equal((await request("/rooms/greet", { sessionId: green.id })).session.status, "active");
  const trail = (
    await request("/rooms/zone", {
      sessionId: green.id,
      zoneId: "trail",
      expectedSceneRevision: green.sceneRevision,
    })
  ).session;
  assert.equal(trail.status, "active");
  assert.equal(trail.visitEventOpening, undefined);
  assert(trail.lines.some((line: { content: string }) => line.content === "You arrive at Hiking Trail."));
  const entrance = (
    await request("/rooms/zone", {
      sessionId: green.id,
      zoneId: "exterior",
      expectedSceneRevision: trail.sceneRevision,
    })
  ).session;
  assert(entrance.lines.some((line: { content: string }) => line.content === "You arrive at The Old Greens."));
  assert.equal(completions, beforeEmpty, "An empty Old Greens visit and Zone crossing use zero GM calls");
  answer = {
    content: "Wind rustles the leaves.",
    finishReason: "stop",
  };
  const sent = (
    await request("/rooms/turn", {
      sessionId: green.id,
      submissionId: "greens-first-send",
      expectedSceneRevision: entrance.sceneRevision,
      mode: "chat",
      ...sceneChatDraft("I stop by the wall.", "do"),
    })
  ).session;
  assert.equal(completions, beforeEmpty + 1);
  assert(sent.lines.some((line: { content: string }) => line.content === "Wind rustles the leaves."));
  await request("/rooms/end", { sessionId: green.id, expectedSceneRevision: sent.sceneRevision });

  for (const reply of ["speech", "forbidden-writing", "quiet", "connection-error"] as const) {
    const visit = (await request("/rooms", { venueId: placeId, zoneId: "kitchen" })).session;
    assert.deepEqual(visit.activeIds, ["neighbor"]);
    assert.equal(visit.visitEventOpening, true);
    const before = completions;
    const content =
      reply === "speech"
        ? JSON.stringify({
            scene: [
              { kind: "visible", who: "neighbor", text: "Neighbor turns over a seed packet." },
              { kind: "speech", who: "neighbor", text: "These should have gone in last week." },
            ],
          })
        : reply === "forbidden-writing"
          ? JSON.stringify({
              scene: [
                { kind: "visible", text: "The room is bright." },
                { kind: "writing", text: "A placard hangs on the door.", inscription: "The kitchen is closed." },
              ],
            })
          : '{"scene":[]}';
    answer =
      reply === "connection-error"
        ? {
            content: () => {
              throw Error("Provider unavailable");
            },
            finishReason: "stop",
          }
        : { content, finishReason: "stop" };
    const greet = () => request("/rooms/greet", { sessionId: visit.id });
    if (reply === "connection-error") {
      await request("/rooms/greet", { sessionId: visit.id }, 500);
      assert.equal(completions, before + 1);
      const held = (await request("/rooms/active")).session;
      assert.equal(held.status, "opening");
      assert.equal(held.operation.status, "interrupted");
      const continued = (await request("/rooms/continue", { sessionId: visit.id })).session;
      assert.equal(completions, before + 1);
      await request("/rooms/end", { sessionId: visit.id, expectedSceneRevision: continued.sceneRevision });
      continue;
    }
    const [first, concurrent] = await Promise.all([greet(), greet()]);
    const opened = first.session;
    assert.deepEqual(opened.lines, concurrent.session.lines);
    assert.equal(opened.status, "active");
    assert.equal(completions, before + 1);
    assert.match(lastPrompt, /Show a brief moment already in progress/u);
    assert.doesNotMatch(lastPrompt, /Feddy Fastbayer|Distant Resident|Room result|Company choices|inscription/u);
    assert.equal(
      opened.lines.some((line: { content: string }) => line.content === "These should have gone in last week."),
      reply === "speech",
    );
    assert(!opened.lines.some((line: { content: string }) => line.content.includes("placard")));
    await greet();
    assert.equal(completions, before + 1, "The same Scene can never purchase a second spontaneous opening");
    await request("/rooms/end", { sessionId: visit.id, expectedSceneRevision: opened.sceneRevision });
  }

  await setSpontaneousEvents(false);
  const placeArrival = (await request("/rooms", { venueId: placeId, zoneId: "exterior" })).session;
  const entranceId = placeArrival.id;
  const savedEntrance = () => fixtureSceneState(records.get("villages-venue-visit-" + entranceId)!.data, records);
  async function entranceTurn(
    submissionId: string,
    message: string,
    content: string | ((prompt: string) => string),
    contact: boolean | "approach" = false,
    status = 200,
  ) {
    const { session: current } = await request("/rooms/active");
    assert.equal(current.id, entranceId);
    const payload = {
      sessionId: entranceId,
      submissionId,
      ...(contact ? { message: message } : sceneChatDraft(message)),
      mode: contact === true ? "contact" : "chat",
      expectedSceneRevision: current.sceneRevision,
      ...(current.operation?.kind === "turn" && !!current.operation.error && current.operation.status !== "running"
        ? { replaceOfOperationId: current.operation.id, retryOfAttemptId: current.operation.attemptId }
        : {}),
      ...(contact === true ? { targetId: "aqua", contact: { kind: "call", boundaryZoneId: "terrace" } } : {}),
      ...(contact === "approach" ? { targetId: "", sceneAction: { kind: "approach" } } : {}),
    };
    answer = { content, finishReason: "stop" };
    const before = completions;
    const result = await request("/rooms/turn", payload, status);
    if (status === 200) await request("/rooms/turn", payload);
    assert.equal(completions, before + 1);
    return status === 200 ? result.session : result;
  }

  const untagged = await entranceTurn(
    "entrance-untagged",
    "I throw a rock at the window.",
    writer(person("aqua", { visible: "Aqua opens the door and stands in the doorway." })),
    false,
    502,
  );
  assert.doesNotMatch(JSON.stringify(untagged), /Aqua opens the door/);
  assert.equal(episodeOf("entrance-untagged"), undefined);
  assert.deepEqual(savedEntrance().activeIds, []);
  assert.deepEqual(savedEntrance().doorwayContacts, []);
  assert.equal(
    savedEntrance().sceneAttendance?.occupants.find(({ characterId }) => characterId === "aqua")?.zoneId,
    "terrace",
  );

  assert.match(JSON.stringify(untagged), /missing_entrance_viewpoint/);

  const unbound = await entranceTurn(
    "entrance-unbound",
    "I tap the window and wait.",
    writer(
      setting("The tap makes the glass rattle once."),
      person("aqua", { words: "One moment." }, { visible: "Aqua opens the door and stands beside you." }),
    ),
  );
  assert.match(JSON.stringify(unbound.lines), /One moment/);
  assert.doesNotMatch(JSON.stringify(unbound.lines), /opens the door|glass rattle/);
  assert.deepEqual(episodeOf("entrance-unbound")!.commandReceipts, []);
  assert.deepEqual(savedEntrance().activeIds, []);
  const windowParagraphs = ["Rain beads on the glass.", "A bolt scrapes.", "Light spills across the sill."];
  const visible = await entranceTurn(
    "entrance-visible",
    "I wait by the window.",
    writer(...windowParagraphs.map((text) => ({ parts: [{ private: text }] }))),
  );
  assert(lastPrompt.includes("The viewpoint is the player’s side"));
  assert.deepEqual(
    visible.lines.slice(-3).map((line: { content: string }) => line.content),
    windowParagraphs,
  );
  assert.equal(savedEntrance().zoneId, "exterior");
  const weather = episodeOf("entrance-visible")!;
  for (const line of weather.segments) {
    assert(line.narratorOnly, "unattributed split-view scenery is playback only");
    assert(!weather.grounding.some((record) => record.unitId === line.id && record.kind === "observation"));
  }
  assert.deepEqual(weather.commandReceipts, []);
  await entranceTurn(
    "entrance-unscoped-room",
    "I check the windowsill.",
    writer({ parts: [{ room: "Rain pools beneath the window." }] }),
    false,
    502,
  );
  assert.equal(episodeOf("entrance-unscoped-room"), undefined);
  const ordinaryRain = await entranceTurn(
    "entrance-observed-rain",
    "I look at the windowsill again.",
    writer({ parts: [{ private: "Rain pools beneath the window." }] }),
  );
  assert.equal(ordinaryRain.lines.at(-1).content, "Rain pools beneath the window.");
  assert(
    windowParagraphs.every((paragraph) => !lastPrompt.includes(paragraph)),
    "the next Scene omits split-view scenery from witness recall",
  );
  const weatherObservation = episodeOf("entrance-observed-rain")!;
  assert.deepEqual(weatherObservation.continuityVersionIds, []);
  assert.deepEqual(weatherObservation.commandReceipts, []);
  await entranceTurn(
    "entrance-impossible-gesture",
    "Did anybody notice?",
    writer(
      setting("A floorboard creaks across the threshold."),
      person("aqua", { visible: "Aqua is still leaning beside you." }),
    ),
    false,
    502,
  );
  assert.equal(episodeOf("entrance-impossible-gesture"), undefined);
  await entranceTurn(
    "entrance-cue",
    "Did anybody notice?",
    writer({ parts: [{ private: "A floorboard creaks across the threshold." }] }),
  );
  assert.deepEqual(savedEntrance().doorwayContacts, []);
  assert.deepEqual(episodeOf("entrance-cue")!.segments[0].heardBy, ["player"]);

  const privateWords = await entranceTurn(
    "entrance-private-continuation",
    "I wait outside the entrance.",
    "[aqua] [whisper feddy]: Keep this quiet.\n" +
      "[move 999999]\n[unknown]: Impossible.\n[action aqua]: An unseen gesture.\n" +
      'This stays between us. [aqua]: "The blue ledger is under the mat."\n\n[aqua]: "I can hear you."',
  );
  assert.match(JSON.stringify(privateWords.lines), /I can hear you/);
  assert.doesNotMatch(JSON.stringify(privateWords.lines), /ledger|Keep this quiet/);
  const privateEpisode = episodeOf("entrance-private-continuation")!;
  assert(!privateEpisode.segments.some((line) => line.content.includes("blue ledger")));
  assert.deepEqual(privateEpisode.segments.find((line) => line.content === "Keep this quiet.")!.heardBy.toSorted(), [
    "aqua",
    "feddy",
  ]);

  const audible = await entranceTurn(
    "entrance-ordinary",
    "I listen at the entrance.",
    writer(person("aqua", { words: "The tide will turn soon." })),
  );
  assert(audible.lines.some((line: { content: string }) => line.content === "The tide will turn soon."));
  assert(episodeOf("entrance-ordinary")!.segments[0].heardBy.includes("player"));
  assert.deepEqual(savedEntrance().doorwayContacts, []);

  const offstage = await entranceTurn(
    "entrance-offstage",
    "I listen for movement.",
    writer(
      person(
        "distant",
        { visible: "Distant Resident saunters up to you.", choice: "move", terms: { to: "exterior" } },
        { words: "You found me." },
      ),
    ),
    false,
    502,
  );
  assert.doesNotMatch(JSON.stringify(offstage), /Distant Resident|You found me/);
  assert.equal(episodeOf("entrance-offstage"), undefined);

  const blockedCrossing = await entranceTurn(
    "entrance-invalid-crossing",
    "I wait in the entrance.",
    writer(
      setting("Rain drips from the eaves."),
      person(
        "aqua",
        {
          visible: "Aqua pushes past the threshold and stands next to you.",
          choice: "move",
          terms: { to: "exterior", trespass: true },
        },
        { visible: "Aqua shakes rain from an umbrella beside you." },
        { words: "I made it." },
      ),
    ),
    false,
    502,
  );
  assert.doesNotMatch(JSON.stringify(blockedCrossing), /Rain drips|Aqua pushes/);
  assert.equal(episodeOf("entrance-invalid-crossing"), undefined);

  const missingCrossingProse = await entranceTurn(
    "entrance-crossing-without-prose",
    "I wait outside the entrance.",
    (prompt) =>
      writer(
        setting("Water drips off the entrance post."),
        { cross: fixtureCrossing(prompt, "aqua", "exterior"), parts: [{ visible: "" }] },
        person("distant", { visible: "Distant Resident stops beside you." }),
        person("aqua", { words: "I can talk out here." }),
      ),
    false,
    502,
  );
  assert.doesNotMatch(JSON.stringify(missingCrossingProse), /Water drips|I can talk out here/);
  assert.equal(episodeOf("entrance-crossing-without-prose"), undefined);

  const beforeAnswer = clone(records);
  await entranceTurn(
    "entrance-contact-other-listener",
    'I call toward the terrace, "Is anyone there?"',
    writer(person("aqua", { words: "Feddy, can you hear that?", to: "Feddy Fastbayer" })),
    true,
  );
  const overheard = episodeOf("entrance-contact-other-listener")!.segments[0];
  assert.equal(overheard.targetId, "feddy");
  assert(overheard.heardBy.includes("player"));
  assert.deepEqual(savedEntrance().doorwayContacts, []);
  await restart(beforeAnswer);
  const contactAnswer = await entranceTurn(
    "entrance-contact-answer",
    'I call toward the terrace, "Is anyone there?"',
    writer(setting("The terrace falls quiet."), person("aqua", { words: "I hear you from here." })),
    true,
  );
  assert.match(JSON.stringify(contactAnswer.lines), /I hear you from here/);
  assert.match(JSON.stringify(contactAnswer.lines), /The terrace falls quiet/);
  assert.doesNotMatch(JSON.stringify(contactAnswer.lines), /Aqua joins you/);
  assert.deepEqual(contactAnswer.activeIds, []);
  assert.equal(savedEntrance().doorwayContacts?.[0]?.characterZoneId, "terrace");
  assert.equal(episodeOf("entrance-contact-answer")!.commandReceipts.length, 0);
  const continuedAnswer = await entranceTurn(
    "entrance-contact-continues",
    'I ask, "Can you still hear me?"',
    writer(person("aqua", { words: "Yes, from the terrace." })),
  );
  assert.doesNotMatch(JSON.stringify(continuedAnswer.lines), /Aqua sits beside you/);
  assert.match(JSON.stringify(continuedAnswer.lines), /Yes, from the terrace/);
  assert.deepEqual(continuedAnswer.activeIds, []);
  await restart(beforeAnswer);

  await entranceTurn(
    "entrance-unknown-actor",
    "I wait beside the entrance.",
    writer(person("distant", { visible: "Distant Resident joins the conversation." })),
    false,
    502,
  );
  assert.equal(episodeOf("entrance-unknown-actor"), undefined);
  const steppedOut = await entranceTurn("entrance-crossing", "I wait beside the entrance.", (prompt) =>
    writer(person("aqua", { words: "Words from before the crossing." }, { words: "I’ll step outside." }), {
      cross: fixtureCrossing(prompt, "aqua", "exterior"),
      parts: [{ visible: "Aqua rounds the corner of the terrace and stops beside the entrance post." }],
    }),
  );
  assert.equal(steppedOut.zoneId, "exterior");
  assert.deepEqual(steppedOut.activeIds, ["aqua"]);
  assert.deepEqual(
    steppedOut.participants.map((person: { characterId: string }) => person.characterId),
    ["aqua"],
  );
  assert.match(JSON.stringify(steppedOut.lines), /Aqua steps into/);
  assert.match(JSON.stringify(steppedOut.lines), /step outside/);
  assert.match(JSON.stringify(steppedOut), /Words from before the crossing/);
  assert.doesNotMatch(JSON.stringify(steppedOut), /Distant Resident/);
  const crossing = episodeOf("entrance-crossing")!;
  assert.equal(crossing.commandReceipts[0].movement?.from, "terrace");
  assert.deepEqual(crossing.segments[0].heardBy.toSorted(), ["aqua", "feddy", "neighbor", "player"]);
  assert.deepEqual(crossing.segments[1].heardBy.toSorted(), ["aqua", "feddy", "neighbor", "player"]);
  assert.equal(crossing.commandReceipts[0].movement?.segment, 2);
  assert(crossing.segments[2].heardBy.includes("player"));
  const steppedBack = await entranceTurn(
    "entrance-crossing-back",
    "I wait while Aqua heads back to the terrace.",
    (prompt) =>
      writer({
        cross: fixtureCrossing(prompt, "aqua", "terrace"),
        parts: [{ visible: "Aqua lifts a hand in farewell and heads back onto the terrace." }],
      }),
  );
  assert.deepEqual(steppedBack.activeIds, []);
  assert.deepEqual(steppedBack.participants, []);
  assert.match(JSON.stringify(steppedBack.lines), /Aqua steps into/);
  assert.equal(savedEntrance().doorwayContacts?.[0]?.characterZoneId, "terrace");

  await restart(beforeAnswer);
  const admittedShopkeeper = await entranceTurn(
    "entrance-npc-admission",
    "I tap the window and wait outside.",
    writer(
      {
        who: { name: "Mera", label: "Shopkeeper", characterization: "A shopkeeper finishing her work." },
        parts: [{ visible: "A shopkeeper comes around from the side of the building and stops by the window." }],
      },
      person("Mera", { visible: "She folds the cloth over her arm." }, { words: "We shut at six." }),
    ),
    "approach",
  );
  assert.equal(admittedShopkeeper.activeIds.length, 1);
  const [shopkeeper] = admittedShopkeeper.activeIds;
  assert.match(shopkeeper, /^npc:/u);
  assert.equal(
    episodeOf("entrance-npc-admission")?.segments.find((line) => line.content === "She folds the cloth over her arm.")
      ?.performedBy,
    shopkeeper,
  );
  await entranceTurn(
    "entrance-npc-ungrounded-departure",
    "I raise the parcel.",
    writer(person("Mera", { words: "Let me see." }), {
      parts: [{ visible: "The shopkeeper slips behind the chained door." }],
    }),
  );
  assert.deepEqual(episodeOf("entrance-npc-ungrounded-departure")?.commandReceipts, []);
  assert.deepEqual(savedEntrance().activeIds, [shopkeeper]);
  const stillOutside = await entranceTurn(
    "entrance-npc-follow-up",
    "I raise the parcel toward the glass, keeping my feet outside.",
    writer(
      { parts: [{ private: "The parcel catches the light from the window." }] },
      person(
        shopkeeper,
        {
          visible:
            "She looks at the parcel, then at your face, and doesn't reach for it. Her cloth goes into her apron pocket.",
        },
        { words: "That's not from my shelves." },
      ),
    ),
  );
  assert.equal(stillOutside.zoneId, "exterior");
  assert.deepEqual(stillOutside.activeIds, [shopkeeper]);
  assert.deepEqual(stillOutside.doorwayContacts, []);
  assert.equal(
    savedEntrance().sceneAttendance?.occupants.find(({ characterId }) => characterId === shopkeeper)?.zoneId,
    "exterior",
  );
  const followUp = episodeOf("entrance-npc-follow-up")!;
  assert.equal(followUp.commandReceipts.length, 0);
  assert.deepEqual(
    followUp.segments.map(({ content, zoneId }) => [content, zoneId]),
    [
      ["The parcel catches the light from the window.", "exterior"],
      [
        "She looks at the parcel, then at your face, and doesn't reach for it. Her cloth goes into her apron pocket.",
        "exterior",
      ],
      ["That's not from my shelves.", "exterior"],
    ],
  );
  assert(followUp.segments[0].narratorOnly);
  assert(!followUp.grounding.some(({ excerpt }) => excerpt === followUp.segments[0].content));
  assert(followUp.segments.slice(1).every(({ heardBy }) => heardBy.includes("player") && heardBy.includes(shopkeeper)));

  await restart(baseline);
  const validKeep = {
    id: "news",
    for: ["player"],
    class: "information",
    text: "The harbour workshop is open.",
    source: [{ segment: "news" }],
  };
  const rejectedKeep = { ...validKeep, id: "discard", source: [{ segment: "missing" }], independent: true };
  await turn("optional-effect", {
    segments: [{ id: "news", kind: "dialogue", speakerId: "aqua", text: validKeep.text }],
    keep: [validKeep, rejectedKeep],
  });
  const optionalEpisode = episodeOf("optional-effect")!;
  assert.equal(optionalEpisode.continuityVersionIds.length, 1);
  assert.deepEqual(
    optionalEpisode.rejectedEffects?.map(({ id }) => id),
    ["discard"],
  );
  assert.deepEqual(turnOf("optional-effect")?.acceptance.rejected, optionalEpisode.rejectedEffects);

  const thought = "I secretly suspect the old compass is stolen.",
    attempt = "I try to push the cup away.",
    observation = "The cup slides across the table and settles beside Aqua.",
    composed = {
      ...submit("composed-evidence", thought + "\n\n" + attempt),
      composition: [
        { kind: "say", end: thought.length },
        { kind: "do", end: thought.length + 2 + attempt.length },
      ],
    };
  answer = {
    content: writer(
      person("player", { visible: observation, keep: { id: "observed", for: ["aqua"], class: "experience" } }),
      person("aqua", {
        words: "Easy there.",
        keep: [
          {
            id: "attempt",
            for: ["aqua"],
            class: "experience",
            source: [{ input: attempt, ground: { kind: "visible-action", to: ["aqua"] } }],
          },
          {
            id: "thought",
            class: "perspective",
            for: ["player"],
            owner: "player",
            text: thought,
            source: [{ input: thought, ground: { kind: "private" } }],
          },
        ],
      }),
    ),
    finishReason: "stop",
  };
  const beforeComposed = completions;
  await request("/rooms/turn", composed);
  assert.match(lastPrompt, /Write plain paragraphs/);
  assert.doesNotMatch(lastPrompt, /visible-action/);
  assert.equal(turnOf(composed.submissionId)?.acceptance.status, "applied");
  const composedEpisode = episodeOf(composed.submissionId)!;
  assert.equal(composedEpisode.continuityVersionIds.length, 1);
  assert.deepEqual(
    composedEpisode.rejectedEffects?.map(({ id }) => id),
    ["attempt", "thought"],
  );
  assert.equal(
    storedVillage(records).continuity.versions.find(({ id }) => id === composedEpisode.continuityVersionIds[0])?.text,
    observation,
  );
  assert(!composedEpisode.grounding.some(({ excerpt }) => excerpt === thought || excerpt === attempt));
  await restart();
  assert.equal((await request("/rooms/active")).session.replyWarning, "detail");
  await request("/rooms/turn", composed);
  assert.equal(completions, beforeComposed + 1);
  await turn("composed-next", { segments: [{ kind: "dialogue", speakerId: "aqua", text: "The table is dry." }] });
  assert(!lastPrompt.includes(thought));
  assert(!lastPrompt.includes(attempt));

  const held = submit("unoffered-effect", "  I privately reconsider my plans.  ");
  const beforeHeld = completions;
  provide({
    beats: [{ parts: [{ room: "The room reopens." }] }],
  });
  const rejected = await request("/rooms/turn", held, 502);
  assert.equal(rejected.sceneFailure.diagnostic.replyIssue, "structured_reply");
  assert.equal(episodeOf(held.submissionId), undefined);
  await restart();
  const interrupted = (await request("/rooms/active")).session.operation;
  assert.equal(interrupted.stage, "draft");
  assert.equal(completions, beforeHeld + 1, "Restart and refresh do not buy another reply");
  const replacement = submit("replacement");
  await request(
    "/rooms/turn",
    { ...replacement, replaceOfOperationId: held.submissionId, retryOfAttemptId: "wrong-attempt" },
    409,
  );
  assert.equal(completions, beforeHeld + 1);
  answer = { content: "[impression]: You watch the light on the water.", finishReason: "stop" };
  await request("/rooms/active");
  await request("/rooms/turn", { ...replacement, expectedSceneRevision: savedScene().sceneRevision });
  assert.equal(completions, beforeHeld + 2);
  assert.equal(episodeOf(held.submissionId), undefined);
  assert.equal(episodeOf(replacement.submissionId)?.privateInput, replacement.message);

  const beforeGathering = completions;
  const activeRecordId = "villages-active-venue";
  for (const state of ["active", "closed-with-pointer", "closed-without-pointer"] as const) {
    const interrupted = clone(gathering);
    const interruptedScene = interrupted.get(sceneRecordId).data;
    if (state !== "active") Object.assign(interruptedScene, { status: "closed", endedAt: at, endReason: "player" });
    if (state !== "closed-with-pointer") interrupted.delete(activeRecordId);
    await restart(interrupted);
    if (state === "closed-with-pointer") {
      assert.equal((await request("/rooms/active")).session, null);
    } else {
      const recovered = (await request("/rooms", { venueId: placeId, zoneId: "terrace" })).session;
      assert.equal(recovered.id, sceneId);
      assert.equal(recovered.status, state === "active" ? "active" : "closed");
    }
    assert.equal((await request("/rooms/active")).session?.id, state === "active" ? sceneId : undefined);
    assert.equal(storedVillage(records).opening?.stage, state === "active" ? "gathering" : "complete");
    assert.equal(savedScene().lines.find((line) => line.kind === "input")?.content, original);
    assert.equal(completions, beforeGathering, "Gathering recovery cannot dispatch new narration");
  }

  const wrongGathering = clone(gathering);
  wrongGathering.get(sceneRecordId).data.openingGatheringId = "different-founding";
  wrongGathering.delete(activeRecordId);
  await restart(wrongGathering);
  await request("/rooms", { venueId: placeId, zoneId: "terrace" }, 409);
  assert.equal((await request("/rooms/active")).session, null);
  assert.equal(storedVillage(records).opening?.stage, "gathering");
  assert.equal(completions, beforeGathering);

  await restart(gathering);
  failGatheringCompletion = true;
  await request("/rooms/end", { sessionId: sceneId, expectedSceneRevision: savedScene().sceneRevision }, 500);
  assert.equal(failGatheringCompletion, false);
  assert.equal(savedScene().status, "closed");
  assert.equal(savedScene().operation?.status, "interrupted");
  assert.equal(storedVillage(records).opening?.stage, "gathering");
  const failedClose = clone(records);
  await request("/rooms/end", {
    sessionId: sceneId,
    expectedSceneRevision: savedScene().sceneRevision,
    retryOfAttemptId: savedScene().operation?.attemptId,
  });
  assert.equal(storedVillage(records).opening?.stage, "complete");
  assert.equal(savedScene().operation?.status, "complete");
  assert.equal((await request("/rooms/active")).session, null);
  await restart(failedClose);
  assert.equal(storedVillage(records).opening?.stage, "complete", "Startup settles the marker from the saved close");
  assert.equal(savedScene().operation?.status, "complete");
  assert.equal(completions, beforeGathering);

  const retiredGathering = clone(gathering);
  retiredGathering.delete(activeRecordId);
  retiredGathering.delete(sceneRecordId);
  const terminalId = SCENE_TERMINAL_PREFIX + sceneId;
  const terminal = terminalForScene(savedScene(), records.get(sceneRecordId).revision);
  retiredGathering.set(terminalId, { id: terminalId, kind: "scene-terminal", packageId: "villages", data: terminal });
  await restart(retiredGathering);
  await request("/rooms", { venueId: placeId, zoneId: "terrace" }, 409);
  assert(!records.has(sceneRecordId), "A terminal receipt rules out reusing a retired Scene identity");
  assert.equal(completions, beforeGathering);

  const freshGathering = clone(baseline);
  freshGathering.delete(activeRecordId);
  freshGathering.delete(sceneRecordId);
  const gatheringVillage = freshGathering.get(villageRecordId).data;
  gatheringVillage.opening = initialOpening(["aqua", "feddy"], placeId, "fresh-founding");
  for (const person of gatheringVillage.villagers) {
    if (person.characterId === "distant") continue;
    for (const block of person.agenda.activeDay.blocks)
      block.zoneId = person.characterId === "neighbor" ? "terrace" : "kitchen";
  }
  await restart(freshGathering);
  await request("/rooms", { venueId: placeId, zoneId: "bedroom" }, 409);
  assert.equal(
    storedVillage(records).opening?.gatheringSceneId,
    "",
    "An explicit private target cannot start a gathering",
  );
  const founded = (await request("/rooms", { venueId: placeId })).session;
  assert.equal(founded.zoneId, "terrace", "Opening entry chooses a qualifying public Zone");
  assert.equal(founded.status, "opening");
  assert.equal(storedVillage(records).opening?.gatheringSceneId, founded.id);
  assert.deepEqual(
    founded.activeIds,
    ["aqua", "feddy"],
    "The gathering admits its founders regardless of their routine",
  );
  const overwrittenGathering = clone(records);
  const oldOpening = overwrittenGathering.get("villages-venue-visit-" + founded.id).data;
  oldOpening.sceneAttendance.occupants = people
    .filter(({ characterId }) => characterId !== "distant")
    .map((person) => ({ ...person, zoneId: person.characterId === "neighbor" ? "terrace" : "kitchen" }));
  oldOpening.activeIds = ["neighbor"];
  await restart(overwrittenGathering);
  const beforeGreeting = (await request("/rooms/active")).session;
  assert.equal(beforeGreeting?.id, founded.id);
  assert.deepEqual(beforeGreeting.activeIds, founded.activeIds);
  assert.equal(completions, beforeGathering);
  provide({ segments: [{ kind: "dialogue", speakerId: "aqua", text: "Will you help set out the plates?" }] });
  const greeted = (await request("/rooms/greet", { sessionId: founded.id })).session;
  assert.equal(greeted.status, "active");
  assert.equal(greeted.lines.find((line) => line.speakerId === "aqua")?.content, "Will you help set out the plates?");
  assert.equal(completions, beforeGathering + 1);
  const resumed = (await request("/rooms/active")).session;
  assert.deepEqual(resumed.activeIds, founded.activeIds, "The admitted cast is still present for the player's reply");
  provide({ segments: [{ kind: "dialogue", speakerId: "aqua", text: "Two by the window, please." }] });
  const answered = (
    await request("/rooms/turn", {
      sessionId: founded.id,
      expectedSceneRevision: resumed.sceneRevision,
      submissionId: "first-gathering-response",
      mode: "chat",
      targetId: "aqua",
      ...sceneChatDraft('"Where do you want the plates?"'),
    })
  ).session;
  assert.equal(answered.lines.at(-1)?.content, "Two by the window, please.");
  assert.equal(completions, beforeGathering + 2);
  assert.deepEqual((await request("/rooms/active")).session.activeIds, ["neighbor"], "Routine attendance resumes");

  const pendingEntry = clone(baseline);
  const authority = storedVillage(pendingEntry);
  const home = authority.venues[0];
  const actorIds = ["player", ...people.map(({ characterId }) => characterId)];
  for (const operationId of ["pending-entry", "other-invitation"])
    applyAccessCommand(
      home,
      {
        action: "invite",
        operationId,
        expectedRevision: home.access!.revision,
        zoneId: "bedroom",
        visitorId: "player",
        duration: "visit",
        accompanied: false,
        outsideHours: true,
      },
      "distant",
      at,
      actorIds,
    );
  const pendingOwner = pendingEntry.get(sceneRecordId);
  const pending = fixtureSceneState(pendingOwner.data, pendingEntry);
  pending.zoneId = "bedroom";
  pending.activeIds = [];
  pending.participants = [];
  pending.pendingAccessClaim = "pending-entry";
  pending.continuity = captureSceneContinuity(authority, pending, Date.parse(at));
  pendingOwner.data = authorSceneFixture(pendingEntry, pending, authority);
  pendingEntry.get(villageRecordId).data = authorVillageFixture(pendingEntry, authority);
  await restart(pendingEntry);
  const admitted = (await request("/rooms/active")).session;
  assert.equal(admitted.zoneId, "bedroom");
  assert.deepEqual(admitted.activeIds, ["distant"]);
  assert.equal(admitted.participants[0].name, "Distant Resident");
  assert.deepEqual(
    storedVillage(records).venues[0].access!.permissions.map((grant) => grant.sceneId),
    [sceneId, null],
  );
  assert.equal(savedScene().pendingAccessClaim, undefined);

  applyAccessCommand(
    home,
    {
      action: "revoke",
      operationId: "withdraw-before-entry",
      expectedRevision: home.access!.revision,
      zoneId: "bedroom",
      permissionId: "pending-entry",
    },
    "distant",
    at,
    actorIds,
  );
  pendingEntry.get(villageRecordId).data = authorVillageFixture(pendingEntry, authority);
  await restart(pendingEntry);
  const hiddenHistory = await request(roomUrl + "/history?" + new URLSearchParams({ scope }), undefined, 409);
  assert.doesNotMatch(JSON.stringify(hiddenHistory), /Distant Resident|UNSEEN BEDROOM FURNITURE/);
  const closedDenied = await request("/rooms/end", {
    sessionId: sceneId,
    expectedSceneRevision: savedScene().sceneRevision,
  });
  assert.equal(closedDenied.session.zoneId, "exterior");
  assert.deepEqual(closedDenied.session.participants, []);
  assert.doesNotMatch(JSON.stringify(closedDenied), /Distant Resident|UNSEEN BEDROOM FURNITURE/);
  assert(storedVillage(records).venues[0].access!.permissions.every((grant) => grant.sceneId === null));
  assert.equal(completions, beforeGathering + 2);

  // Restore only the synthetic documents between independent failure scenarios.
  for (const owner of ["outbox", "world"] as const) {
    for (const time of ["before", "after"] as const) {
      await restart(baseline);
      const id = owner + "-" + time;
      const payload = submit(id);
      const text = "Exactly once prose " + id;
      const before = completions;
      answer = { content: "[impression]: " + text, finishReason: "stop" };
      fault = { id, owner, time };
      await request("/rooms/turn", payload, 500);
      assert.equal(fault, undefined, "The intended storage boundary was exercised");
      assert.equal(completions, before + 1);
      const committed = owner === "world" && time === "after";
      assert.equal(!!episodeOf(id), committed);
      await restart();
      assert.equal(completions, before + 1, "Restart does not buy another reply");
      const saved = savedScene();
      const acceptedId = id;
      await request("/rooms/turn", {
        ...payload,
        expectedSceneRevision: saved.sceneRevision,
        retryOfAttemptId: saved.operation?.attemptId,
      });
      assert.equal(completions, before + 1, "Saved model work takes the original request through publication");
      assert.equal(savedScene().lines.filter((line) => line.content === text).length, 1);
      assert.equal(savedScene().submissions.filter((entry) => entry.id === acceptedId).length, 1);
      assert.equal(
        storedVillage(records).episodes.records.filter((entry) => entry.submissionId === acceptedId).length,
        1,
      );
    }
  }
} finally {
  await stop?.();
  await app.close();
  globalThis.fetch = originalFetch;
  mock.timers.reset();
}
