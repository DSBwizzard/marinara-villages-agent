import assert from "node:assert/strict";
import { fixture as residentWorldFixture } from "./fixtures/villages-resident-world.fixture.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import {
  fittedNarrationReadset,
  narrationContinuityContext,
} from "../packages/villages/src/server/domain/rules/narration-context.js";
import { acceptNarration } from "../packages/villages/src/server/domain/rules/narration-native.js";
import { applyAcceptedSceneDelta } from "../packages/villages/src/server/domain/rules/scene-delta.js";
import { captureSceneContinuity } from "../packages/villages/src/server/domain/rules/scene-continuity.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import { repairSceneLine } from "../packages/villages/src/server/domain/rules/scene-line-repair.js";
import { stagingTranscriptEvents } from "../packages/villages/src/shared/helpers/scene-staging.js";
import { replayStaging } from "./helpers/scene-staging.fixture.js";

const at = "2026-11-09T21:00:00.000Z";
const state = residentWorldFixture().state();
const venue = state.venues[0];
const person = { characterId: "a", name: "a", doing: "Reading" };
const base = coerceSession({
  version: 5,
  id: "doorway",
  villageSeed: state.seed,
  sceneRevision: 1,
  placeId: venue.id,
  zoneId: "exterior",
  status: "active",
  startedAt: at,
  activeIds: [],
  participants: [person],
  sceneAttendance: {
    capturedAt: at,
    layout: captureSceneLayout(venue),
    occupants: [{ ...person, zoneId: "common" }],
  },
});
{
  const saved = structuredClone(state);
  saved.timeZone = "UTC";
  saved.simulatedThrough = "2026-10-19T21:00:00.000Z";
  const place = saved.venues[0]!;
  place.workerIds = ["a"];
  place.access!.work = [
    {
      characterId: "a",
      zoneId: "common",
      activity: "Reading",
      days: ["Monday"],
      startMinute: 420,
      endMinute: 630,
      accessZoneIds: [],
    },
  ];
  const continuity = captureSceneContinuity(saved, base, Date.parse(at));
  const shifts = continuity.facts.villagers[0]!.agenda!.reservations!;
  assert.equal(shifts[0]?.dateKey, "2026-11-09");
  assert.equal(saved.villagers[0]!.agenda!.reservations?.length ?? 0, 0);
  const historical = structuredClone(continuity);
  historical.facts.villagers[0]!.agenda!.reservations![0]!.dateKey = "2026-10-19";
  const reload = (context: typeof continuity) => coerceSession({ ...base, continuity: context }).continuity!;
  for (const c of [continuity, historical])
    assert.deepEqual(
      reload(reload(c)).facts.villagers[0]!.agenda!.reservations,
      c.facts.villagers[0]!.agenda!.reservations,
    );
  historical.facts.villagers[0]!.agenda!.reservations![0]!.endMinute = 0;
  assert.throws(() => reload(historical), /reservations/);
}
const arrival = {
  segments: [
    { kind: "dialogue", speakerId: "a", targetId: "player", text: "Hold on.", delivery: "shout" },
    { kind: "narration", id: "cross", text: "A steps outside to talk with you.", requires: ["move"] },
    {
      kind: "dialogue",
      speakerId: "a",
      text: "Nice to meet you.",
      staging: [{ characterId: "a", position: "center" }],
    },
  ],
  commands: [
    {
      id: "move",
      type: "move",
      who: "a",
      to: "exterior",
      at: "cross",
      source: [{ segment: "cross", perceive: { kind: "seen", by: ["player"] } }],
    },
  ],
};
function accept(raw: unknown, turn: string, startingScene = base) {
  const scene = zoneEventScene(startingScene, venue, { targetId: "a", contactKind: "call" });
  const context = narrationContinuityContext(state, scene, venue, "operation-" + turn, "Hello from outside.", at);
  const readset = fittedNarrationReadset(
    state,
    context,
    context.parts.map((part) => part.block.evidenceId!),
  );
  return acceptNarration(state, { raw, readset, responseDigest: memoryHash(raw) }, turn, at);
}
const result = accept(arrival, "arrive");
assert.equal(result.held, false, JSON.stringify(result.rejected));
const lines = result.episode!.segments;
assert.equal(lines[0].viaDoorway, true);
assert.deepEqual(lines[1].physicalIdsAfter, ["a"]);
assert.deepEqual(lines[1].heardBy, ["a", "player"], "arrival at the narration segment determines its witnesses");
assert(!lines[2].viaDoorway);
assert.equal(lines[2].staging?.length ?? 0, 0, "A resident without sprites has no concrete cue");
const reloaded = coerceSession({ ...base, lines });
assert.deepEqual(reloaded.lines[1].physicalIdsAfter, ["a"], "paragraph timing survives reload");
const frames = replayStaging(
  [],
  stagingTranscriptEvents(reloaded.lines, [
    { activeIdsAtTurn: [], activeIdsAfterTurn: ["a"], replyLineIds: reloaded.lines.map((line) => line.id) },
  ]),
);
assert.deepEqual(
  frames.map((frame) => frame.activeIds),
  [[], ["a"], ["a"]],
);

const local = zoneEventScene(reloaded, venue);
applyAcceptedSceneDelta(local, result.episode!);
const leaving = accept(
  {
    segments: [
      { kind: "dialogue", speakerId: "a", text: "I am heading back inside." },
      { kind: "narration", id: "cross", text: "A steps back into the common room.", requires: ["move"] },
      { kind: "narration", text: "You straighten your sleeve outside." },
    ],
    commands: [{ ...arrival.commands[0], to: "common" }],
  },
  "leave",
  local,
);
assert.equal(leaving.held, false, JSON.stringify(leaving.rejected));
assert.deepEqual(leaving.episode!.segments[1].physicalIdsAfter, []);
assert.deepEqual(leaving.episode!.segments[2].heardBy, ["player"], "a departed resident cannot witness later actions");
const recalledLines = () =>
  narrationContinuityContext(state, local, venue, "next-operation", "What did you see?", at)
    .parts.filter(({ block }) => block.transcript)
    .flatMap(({ block }) => JSON.parse(block.text).interaction.historyLines);
const departure = leaving.episode!.segments[1];
assert.deepEqual(recalledLines().find((row) => row.text === departure.content)?.zoneCrossing, [
  { actor: "a", couldSeePlayerBefore: true, couldSeePlayerAfter: false },
]);
const markerCount = () => recalledLines().filter((row) => row.zoneCrossing).length;
assert.equal(markerCount(), 2);
repairSceneLine(
  state,
  leaving.episode!.id + ":" + departure.id,
  "The earlier account of the exit was mistaken.",
  "correct-exit",
  at,
);
assert.equal(markerCount(), 1);
assert(leaving.episode!.commandReceipts.some((receipt) => receipt.movement));
console.log("Native doorway movement, paragraph staging and witnesses passed.");
