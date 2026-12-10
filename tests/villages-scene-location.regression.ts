import assert from "node:assert/strict";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import {
  coerceVillageState,
  defaultVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import {
  captureSceneContinuity,
  sceneLocationContext,
} from "../packages/villages/src/server/domain/rules/scene-continuity.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import { defaultVenueSpace } from "../packages/villages/src/server/domain/rules/venue-model.js";
import { readVillagerCard } from "../packages/villages/src/server/adapters/engine/catalog.js";
import { snapshotFromCard } from "../packages/villages/src/server/domain/rules/resident-card-snapshot.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import {
  fittedNarrationReadset,
  narrationContinuityContext,
} from "../packages/villages/src/server/domain/rules/narration-context.js";
import { acceptNarration } from "../packages/villages/src/server/domain/rules/narration-native.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { currentScenePrompt, scenePromptPacket } from "./fixtures/villages-scene-writing.fixture.js";
import { venueFixture } from "./helpers/venues.fixture.js";

const at = "2026-10-23T12:00:00.000Z";
const card = readVillagerCard({
  id: "mari",
  data: {
    name: "Mari",
    scenario: "Mari is already seated beside the player in the booth.",
    description: "A tutor.",
    personality: "Direct.",
  },
} as any);
const world = coerceVillageState({
  ...defaultVillageState(),
  seed: "location-regression",
  setupAt: at,
  foundedAt: at,
  villagers: [
    {
      characterId: "mari",
      incarnation: "mari-one",
      letterFontId: "caveat",
      addedAt: at,
      cardSnapshot: snapshotFromCard(card, 1),
    },
    {
      characterId: "hidden",
      incarnation: "hidden-one",
      letterFontId: "caveat",
      addedAt: at,
      cardSnapshot: { id: "hidden", name: "HIDDEN OCCUPANT", revision: 1, capturedAt: at, sourceStatus: "available" },
    },
  ],
  venues: [
    venueFixture({
      id: "nook",
      name: "Booth Nook",
      residentIds: ["mari"],
      zones: [
        {
          ...defaultVenueSpace("residence"),
          id: "exterior",
          name: "Entrance",
          kind: "exterior",
          seen: true,
          connectedTo: ["bar"],
        },
        {
          ...defaultVenueSpace("residence"),
          id: "bar",
          name: "Prompt Bar",
          kind: "public",
          seen: true,
          connectedTo: ["exterior", "secret-room"],
        },
        {
          ...defaultVenueSpace("residence"),
          id: "secret-room",
          name: "HIDDEN ROOM NAME",
          kind: "personal",
          ownerId: "mari",
          seen: false,
          connectedTo: ["bar"],
        },
      ],
    }),
  ],
});
const venue = world.venues[0];
const scene = coerceSession({
  version: 5,
  id: "location",
  villageSeed: world.seed,
  placeId: venue.id,
  placeName: venue.name,
  status: "active",
  startedAt: at,
  area: "shared",
  zoneId: "bar",
  participants: [{ characterId: "mari", name: "Mari", doing: "Talking" }],
  activeIds: [],
  sceneAttendance: {
    capturedAt: at,
    layout: captureSceneLayout(venue),
    occupants: [
      { characterId: "mari", name: "Mari", doing: "Talking", zoneId: "exterior" },
      { characterId: "hidden", name: "HIDDEN OCCUPANT", doing: "HIDDEN ACTIVITY", zoneId: "secret-room" },
    ],
  },
  lines: [
    {
      id: "old",
      role: "assistant",
      speakerId: "__venue_scene__",
      kind: "narration",
      content: "Mari slides the sketch across the booth table between you.",
      heardBy: [],
      at,
    },
  ],
  submissions: [],
});
scene.contactGeneration = {
  zoneEvents: true,
  venue,
  instruction: "",
  localIds: [],
  remoteIds: ["mari"],
  actorIds: ["mari"],
};
const before = structuredClone(scene);
const currentActivity = [{ actorId: "mari", doing: "Talking" }];
const remote = sceneLocationContext(scene, venue, ["mari"], currentActivity);
assert.deepEqual(remote.player.zone, { id: "bar", name: "Prompt Bar", kind: "public" });
assert.deepEqual(remote.residents, [
  {
    characterId: "mari",
    name: "Mari",
    location: "adjacent Zone, apart from player",
    zone: { id: "exterior", name: "Entrance", kind: "exterior" },
    doing: "Talking",
  },
]);
assert.doesNotMatch(JSON.stringify(remote), /HIDDEN|secret-room|hidden/);
assert.deepEqual(scene, before, "building writing context never repairs or rewrites saved positions");

const moved = coerceSession({
  ...scene,
  activeIds: ["mari"],
  accompanying: [{ characterId: "mari", zoneId: "bar" }],
});
assert.equal(sceneLocationContext(moved, venue, ["mari"]).residents[0].location, "with player");
assert.equal(sceneLocationContext(moved, venue, ["mari"]).residents[0].zone?.id, moved.zoneId);
const reloaded = coerceSession(structuredClone(moved));
assert.deepEqual(sceneLocationContext(reloaded, venue, ["mari"]), sceneLocationContext(moved, venue, ["mari"]));

const privateScene = coerceSession({
  ...scene,
  accompanying: [{ characterId: "mari", zoneId: "secret-room" }],
});
const privateContext = sceneLocationContext(privateScene, venue, ["mari"]);
assert.equal(privateContext.residents[0].location, "adjacent Zone, apart from player");
assert.equal(privateContext.residents[0].zone, undefined, "an unseen occupied Zone's identity stays private");
assert.doesNotMatch(JSON.stringify(privateContext), /HIDDEN|secret-room/);
assert.equal(sceneLocationContext({ ...scene, departedIds: ["mari"] }, venue, ["mari"]).residents.length, 0);
const changedVenue = structuredClone(venue);
changedVenue.zones![0].name = "LATER RENAMED ROOM";
changedVenue.zones![1].connectedTo = [];
assert.deepEqual(
  sceneLocationContext(scene, changedVenue, ["mari"], currentActivity),
  remote,
  "captured Scene layout outranks later background changes",
);

const input = '"Why not come join me here?"';
const marker = '{"location":';
for (const mode of ["greet", "chat", "leave"] as const) {
  const prompt = await currentScenePrompt(world, card, mode, mode === "greet" ? "" : input, scene);
  assert.deepEqual(scenePromptPacket(prompt, "location").location, remote);
  assert.ok(
    prompt.indexOf(marker) > prompt.indexOf(card.scenario),
    "current physical authority follows card scenarios",
  );
  assert(
    !prompt.includes(scene.lines[0].content),
    "A loose saved line without an accepted episode supplies no historical evidence",
  );
  assert.doesNotMatch(prompt, /HIDDEN OCCUPANT|HIDDEN ACTIVITY/);
  assert.doesNotMatch(JSON.stringify(scenePromptPacket(prompt, "location").location), /HIDDEN ROOM NAME/);
}
for (const context of [
  { ...scene, zoneId: "exterior", area: "outside" as const, activeIds: ["mari"] },
  moved,
  privateScene,
]) {
  const prompt = await currentScenePrompt(world, card, "chat", input, {
    ...context,
    contactGeneration: scene.contactGeneration,
  });
  const location = sceneLocationContext(context, venue, ["mari"], currentActivity);
  assert.deepEqual(
    scenePromptPacket(prompt, "location").location,
    context === moved
      ? { venue: location.venue, zone: location.player.zone, withPlayer: [{ who: "mari", doing: "Talking" }] }
      : location,
    "the actual writer refreshes positions on arrival and movement, in the current GM context",
  );
}
const empty = {
  ...scene,
  zoneId: "exterior",
  area: "outside" as const,
  activeIds: [],
  participants: [],
  sceneAttendance: { ...scene.sceneAttendance!, occupants: [] },
  lines: [{ ...scene.lines[0], content: 'A message appears on the laptop: "one minute".' }],
  contactGeneration: { ...scene.contactGeneration!, localIds: [], remoteIds: [], actorIds: [] },
};
for (const mode of ["greet", "chat", "leave"] as const) {
  const prompt = await currentScenePrompt(world, card, mode, mode === "greet" ? "" : '"Mari?"', empty);
  assert.deepEqual(scenePromptPacket(prompt, "location").location.residents, []);
  assert(!prompt.includes(card.description), "an absent resident's profile cannot supply an invented response");
  assert.doesNotMatch(prompt, /HIDDEN ROOM NAME|HIDDEN OCCUPANT|HIDDEN ACTIVITY/);
  if (mode === "chat") {
    assert.match(prompt, /Write plain paragraphs/);
    assert.doesNotMatch(prompt, /Present speakers:|Audible one Zone away:/);
    continue;
  }
  const example = prompt.split("\n").find((line) => line.startsWith('{"scene":'));
  assert(example);
  assert.deepEqual(
    JSON.parse(example).scene.map(({ kind, who, view }: Record<string, unknown>) => ({ kind, who, view })),
    [{ kind: "visible", who: undefined, view: undefined }],
    "With nobody present, the format example opens from the player's side without a speaker",
  );
}
console.log(
  "Scene writing locations match captured/current positions across doorway contact, movement and reload without revealing unseen rooms or occupants (provider-free).",
);

{
  const history = zoneEventScene({ ...moved, id: "earlier-visit", lines: [], contactGeneration: undefined }, venue);
  history.continuity = captureSceneContinuity(world, history, Date.parse(at));
  const witnessed = "Moonflower tea tastes bitter to me.";
  const submitted = `"${witnessed}" I privately think about my favorite blend.`;
  const context = narrationContinuityContext(world, history, venue, "earlier-turn", submitted, at);
  const readset = fittedNarrationReadset(
    world,
    context,
    context.parts.map((part) => part.block.evidenceId!),
  );
  readset.source.composition = [{ kind: "say", end: submitted.length }];
  const raw = {
    segments: [{ kind: "dialogue", speakerId: "mari", text: "I'll steep the next pot differently." }],
    keep: [
      {
        for: ["player", "mari"],
        class: "information",
        text: witnessed,
        source: [{ input: witnessed, ground: { kind: "spoken", to: ["mari"] } }],
      },
    ],
  };
  const accepted = acceptNarration(world, { raw, readset, responseDigest: memoryHash(raw) }, "earlier-submission", at);
  assert.equal(accepted.held, false, JSON.stringify(accepted.rejected));
  const before = memoryHash(world.episodes);
  const rankRecall: NonNullable<Parameters<typeof currentScenePrompt>[6]> = async (_query, build) =>
    build((text) => Number(text.includes(witnessed)));
  const fact = await currentScenePrompt(
    world,
    card,
    "chat",
    "Was the moonflower tea bitter to me?",
    scene,
    undefined,
    rankRecall,
  );
  assert(fact.includes(witnessed));
  assert(!fact.includes(submitted));
  const prompt = await currentScenePrompt(
    world,
    card,
    "chat",
    "Quote what I said about moonflower tea.",
    scene,
    undefined,
    rankRecall,
  );
  const interaction = scenePromptPacket(prompt, "interaction").interaction;
  assert.equal(interaction.gmPrivateInput, undefined);
  assert.equal(interaction.inputWithheld, true);
  assert.equal(interaction.groundedInput.length, 1);
  const [heard] = interaction.groundedInput;
  assert.equal(heard.text, witnessed);
  assert.deepEqual(heard.perceivedBy.map(([id]: [string, string[]]) => id).sort(), ["mari", "player"]);
  assert.equal(new Set(heard.perceivedBy.flatMap(([, refs]: [string, string[]]) => refs)).size, 2);
  assert.equal(memoryHash(world.episodes), before, "Retrieval never rewrites saved evidence");
  const currentThought = "I quietly wonder whether the kettle still works.";
  const ranked: string[] = [];
  const alone = await currentScenePrompt(world, card, "chat", currentThought, empty, undefined, async (_query, build) =>
    build((text) => {
      ranked.push(text);
      return 1;
    }),
  );
  assert(alone.includes(currentThought));
  assert(!alone.includes(witnessed), "Neither the transcript nor the player's Memory supplies unheard words");
  assert(
    ranked.every((text) => !text.includes(witnessed)),
    "Ranking cannot recover a withheld speech source",
  );
  assert.equal(world.episodes.records.at(-1)?.privateInput, submitted);
  assert.equal(memoryHash(world.episodes), before);
}
