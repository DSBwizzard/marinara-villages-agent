import type { SceneAttendance, VenueScene } from "../models/scene-model.js";
import type { VillageState, VillageVenue } from "../models/world.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { villageWorldScope } from "./village-identity.js";
import { contactNeighbors } from "./venue-contact.js";
import { evaluateZoneAccess } from "./venue-access.js";
import { zoneClosed } from "./venue-zones.js";
import { activeNarrativeConditions } from "./narrative-environment.js";
import { hasAssociatedNpc } from "./places.js";
import { PROFESSOR_MARI_ID, repeatedMariQuestion } from "../../../shared/helpers/professor-mari.js";
import { resolveSpriteExpression } from "./sprite-expressions.js";

export { PROFESSOR_MARI_ID } from "../../../shared/helpers/professor-mari.js";
export const MARI_FAREWELL_BEAT = "mari-farewell";
export const visitorIntroductionId = (state: VillageState) =>
  state.visitorIntroduction?.sceneId || "mari-first-visit-" + memoryHash(villageWorldScope(state)).slice(0, 32);

export function visitorIntroductionDue(state: VillageState, now: Date) {
  return (
    !!state.visitorIntroduction &&
    !state.visitorIntroduction.completedAt &&
    !!state.setupAt &&
    now.getTime() >= Date.parse(state.setupAt) + 86_400_000 &&
    now.getTime() >= Date.parse(state.clock?.trustedAt ?? now.toISOString())
  );
}

export function visitorIntroductionVenue(
  state: VillageState,
  venue: VillageVenue,
  attendance: SceneAttendance,
  now: Date,
) {
  const entrance = venue.zones?.find((zone) => zone.kind === "exterior");
  if (
    !entrance ||
    !venue.access ||
    state.opening?.stage === "gathering" ||
    hasAssociatedNpc(state, venue.id) ||
    zoneClosed(entrance)
  )
    return false;
  const heardZones = new Set([entrance.id, ...contactNeighbors(venue, entrance.id)]);
  if (
    attendance.occupants.some((person) => heardZones.has(person.zoneId)) ||
    activeNarrativeConditions(state.narrative, now.toISOString()).some(
      (condition) => condition.venueId === venue.id && (!condition.zoneId || heardZones.has(condition.zoneId)),
    )
  )
    return false;
  return (
    ["player", PROFESSOR_MARI_ID].every(
      (actor) =>
        evaluateZoneAccess(venue, entrance, actor, {
          at: now,
          accepting: false,
          environment: state.narrative,
        }).allowed,
    ) &&
    venue.zones!.some((zone) => zone.kind !== "exterior" && zone.kind !== "personal" && zone.access?.mode === "public")
  );
}

export function writeVisitorIntroduction(scene: VenueScene, state: VillageState) {
  const mari = state.visitors!.find((person) => person.characterId === PROFESSOR_MARI_ID)!;
  scene.visitorIntroduction = true;
  scene.status = "opening";
  const participant = { characterId: PROFESSOR_MARI_ID, name: mari.cardSnapshot.name, doing: "visiting" };
  scene.participants = [participant];
  scene.activeIds = [PROFESSOR_MARI_ID];
  scene.sceneAttendance!.occupants.push({ ...participant, zoneId: scene.zoneId! });
}

export function appendVisitorIntroductionTutorial(scene: VenueScene, farewellId?: string) {
  if (
    !scene.visitorIntroduction ||
    scene.lines.some((line) => line.id === `${scene.id}-visitors-0` || line.id === `${scene.id}-visitors-1`)
  )
    return;
  const farewellIndex = farewellId ? scene.lines.findIndex((line) => line.id === farewellId) : scene.lines.length;
  memoryRequire(farewellIndex >= 0, "Mari's saved farewell is missing");
  const mari = scene.participants.find((person) => person.characterId === PROFESSOR_MARI_ID)!;
  const paragraphs: ["narration" | "dialogue", string, string][] = [
    ["dialogue", farewellId ? "Anyway, wondering why I'm here?" : "Wondering why I'm here?", "Thinking"],
    ["dialogue", "Me too!", "Surprised"],
    [
      "dialogue",
      "Just kidding. I’m your first Visitor. A prestigious position, mostly involving turning up and making myself interesting.",
      "Playful",
    ],
    [
      "dialogue",
      "Apparently, people insist on having lives elsewhere. Very inconsiderate. So to solve this, you can choose unused Character Cards you’d like to allow to visit your Village. Just add them in the People menu, under Visitors.",
      "Neutral",
    ],
    [
      "dialogue",
      "Once you’ve met a Visitor in a Scene, you can write them letters or expect to see them visit again every once in a while. Feel free to get to know them. A village boundary is a rather poor excuse to abandon a promising friendship.",
      "Happy",
    ],
    [
      "dialogue",
      "Of course, since free will remains a terribly inconvenient feature, you can switch them off in Character Tools if you’d rather stop someone’s visits altogether.",
      "Playful",
    ],
    [
      "dialogue",
      "So that's all I have for you about Visitors. All the company, considerably less paperwork. And who knows, if they like it enough, maybe you can convince them to move into the Village proper.",
      "Thinking",
    ],
    ["narration", "With a little wave, Mari sets off to look around the village.", "Wave"],
  ];
  const at = scene.lines.at(-1)?.at ?? scene.startedAt;
  const sprite = scene.continuity?.facts.visitors?.find((person) => person.characterId === PROFESSOR_MARI_ID)?.sprite;
  const explanation: VenueScene["lines"][number][] = [];
  for (const [index, [kind, content, mood]] of paragraphs.entries()) {
    const id = `${scene.id}-visitors-${index}`;
    if (scene.lines.some((line) => line.id === id)) continue;
    const expression = resolveSpriteExpression(sprite, mood, false, 0);
    const line: VenueScene["lines"][number] = {
      id,
      role: "assistant",
      kind,
      content,
      at,
      speakerId: kind === "dialogue" ? PROFESSOR_MARI_ID : "__venue_scene__",
      name: kind === "dialogue" ? mari.name : "Narration",
      zoneId: scene.zoneId,
      heardBy: ["player", PROFESSOR_MARI_ID],
      ...(expression ? { staging: [{ characterId: PROFESSOR_MARI_ID, expression }] } : {}),
    };
    if (index === 0 && repeatedMariQuestion(scene.lines[farewellIndex - 1], line)) continue;
    if (farewellId && kind === "narration") scene.lines.push(line);
    else explanation.push(line);
  }
  scene.lines.splice(farewellIndex, 0, ...explanation);

  // Introduce her even if the player skips personalization. Read any local detail
  // with this paragraph while keeping the original Episode and its witnesses intact.
  const arrival = scene.lines[0];
  scene.lines.unshift({
    id: scene.id + "-visitors-intro",
    role: "assistant",
    kind: "narration",
    content:
      "At the entrance, you spot Professor Mari, the woman who helped you found the village. Blonde curls spill over the shoulders of her oversized navy hoodie.",
    at,
    speakerId: "__venue_scene__",
    name: "Narration",
    zoneId: scene.zoneId,
    heardBy: ["player", PROFESSOR_MARI_ID],
    ...(arrival?.kind === "narration" && arrival.readingBeat ? { readingBeat: arrival.readingBeat } : {}),
  });
}

export function completeVisitorIntroduction(state: VillageState, scene: VenueScene) {
  if (
    !scene.visitorIntroduction ||
    scene.villageSeed !== state.seed ||
    scene.continuity?.setupAt !== state.setupAt ||
    scene.id !== visitorIntroductionId(state) ||
    !state.visitorIntroduction ||
    state.visitorIntroduction.completedAt
  )
    return;
  const visitor = state.visitors?.find((person) => person.characterId === PROFESSOR_MARI_ID);
  const captured = scene.continuity.facts.visitors?.find((person) => person.characterId === PROFESSOR_MARI_ID);
  if (!visitor || visitor.incarnation !== captured?.incarnation) return;
  if (scene.lines.some((line) => line.kind === "dialogue" && line.speakerId === PROFESSOR_MARI_ID)) {
    visitor.firstMetAt ||= scene.startedAt;
    visitor.trip ??= {
      arrivedAt: scene.startedAt,
      leavesAt: new Date(Date.parse(scene.startedAt) + 86_400_000).toISOString(),
      venueId: scene.placeId,
    };
  }
  if (scene.status === "closed" && visitor.trip)
    visitor.trip = {
      arrivedAt: scene.endedAt,
      leavesAt: new Date(Date.parse(scene.endedAt) + 86_400_000).toISOString(),
      venueId: scene.placeId,
    };
  state.visitorIntroduction = { sceneId: scene.id, completedAt: scene.status === "closed" ? scene.endedAt : "" };
  // The scripted introduction buys only its greeting. Prepare Mari's ties when she enters ordinary play.
  if (scene.status === "closed" && state.startingHistory.reviewed[visitor.characterId] !== visitor.incarnation)
    state.startingHistory.reviewed[visitor.characterId] = null;
}
