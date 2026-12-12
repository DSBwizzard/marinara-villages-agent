import {
  fittedNarrationReadset,
  narrationContinuityContext,
} from "../../packages/villages/src/server/domain/rules/narration-context.js";
import {
  residentMovementOptions,
  sceneCrossingOptions,
} from "../../packages/villages/src/server/domain/rules/resident-movement.js";
import { contactNeighbors, contactPosition } from "../../packages/villages/src/server/domain/rules/venue-contact.js";
import { zoneEventScene } from "../../packages/villages/src/server/domain/rules/zone-events.js";
import type { NarrationReadset } from "../../packages/villages/src/server/domain/models/narration-model.js";
import type { VenueScene } from "../../packages/villages/src/server/domain/models/scene-model.js";
import type { VillageState } from "../../packages/villages/src/server/domain/models/world.js";
import { decodeTaggedSceneReply } from "../../packages/villages/src/server/domain/rules/tagged-scene-reply.js";
import { acceptNarration } from "../../packages/villages/src/server/domain/rules/narration-native.js";
import { applyAcceptedSceneDelta } from "../../packages/villages/src/server/domain/rules/scene-delta.js";
import { memoryHash } from "../../packages/villages/src/server/domain/rules/memory-integrity.js";
import assert from "node:assert/strict";

export function replayArchivedScene(
  world: VillageState,
  session: VenueScene,
  readset: NarrationReadset,
  operation: string,
  content: string,
) {
  const { value: raw, issue, repaired } = decodeTaggedSceneReply(content, readset);
  assert(raw, operation + " " + issue);
  const accepted = acceptNarration(
    world,
    { readset, raw, responseDigest: memoryHash([content, "stop"]) },
    operation,
    readset.capturedAt,
  );
  assert(!accepted.held && accepted.episode, operation + JSON.stringify(accepted.rejected));
  applyAcceptedSceneDelta(session, accepted.episode);
  session.lines.push(...accepted.episode.segments);
  return { episode: accepted.episode, issue, repaired };
}

/** Domain fixture for previously admitted flat replies. New HTTP Sends cannot request this format. */
export function archivedSceneCapture(
  world: VillageState,
  session: VenueScene,
  input: string,
  operation: string,
): NarrationReadset {
  const venue = world.venues.find((v) => v.id === session.placeId)!;
  const scene = zoneEventScene(session, venue);
  // This older writer was admitted with connected hearing, including adjacent speakers.
  const generation = scene.contactGeneration!;
  generation.hearing = "connected";
  const neighbors = contactNeighbors(venue, session.zoneId!, session);
  const adjacent = session.sceneAttendance!.occupants.filter((row) =>
    neighbors.includes(contactPosition(session, row.characterId)),
  );
  generation.remoteIds = adjacent.map((row) => row.characterId);
  generation.doorwayVoiceIds = generation.remoteIds;
  generation.actorIds = [...new Set([...generation.localIds, ...generation.remoteIds])];
  scene.participants = [...scene.participants, ...adjacent];
  const at = new Date();
  const context = narrationContinuityContext(world, scene, venue, operation, input, at.toISOString(), true, true);
  const readset = fittedNarrationReadset(
    world,
    context,
    context.parts.flatMap(({ block }) => (block.evidenceId ? [block.evidenceId] : [])),
  );
  const movement = residentMovementOptions(
    world,
    venue,
    session,
    session.sceneAttendance!.occupants.map((row) => row.characterId),
    at,
  );
  return {
    ...readset,
    source: { ...readset.source, composition: [{ kind: "say", end: input.length }] },
    taggedSceneReply: true,
    strictSceneReply: true,
    writerBeats: 5,
    sceneReplyContract: true,
    decisionBeats: true,
    namedSpeechActions: true,
    normalizedSceneHeaders: 2,
    authoritativeSceneBeats: true,
    orderedSceneBeats: 2,
    witnessedSceneNarration: true,
    actorBeatParts: true,
    retainVisibleActions: true,
    explicitSceneEvidence: true,
    readableOrdinaryReply: true,
    ordinaryWitnessEchoRecovery: true,
    playerNavigation: "explicit",
    scopedSceneActions: true,
    compactSceneDecisions: true,
    privateRelationshipAudience: true,
    personalSceneNotes: "optional",
    sceneResidentMovement: true,
    sceneCrossings: sceneCrossingOptions(world, venue, session, movement, at, false, true),
    proseSceneReply: true,
    finalResidentCrossings: true,
    prosePlayerName: "Player",
  };
}
