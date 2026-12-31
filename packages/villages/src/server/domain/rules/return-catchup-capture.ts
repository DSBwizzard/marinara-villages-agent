import type { ResidentPlanningOpportunity, ReturnCatchupCapture, VillageState } from "../models/world.js";
import { continuityContextRevision } from "./continuity-library.js";
import { continuityHolderKey } from "./continuity.js";
import { foundingHistoryReady, historyReviewed } from "./starting-history.js";
import { memoryHash } from "./memory-integrity.js";
import { venueZones } from "./venue-zones.js";

const residentKey = (id: string) => JSON.stringify(["resident", id]);
const roomKey = (placeId: string, zoneId: string) => JSON.stringify(["room", placeId, zoneId]);

function evidenceFor(state: VillageState, key: string): string {
  const [kind, id, zoneId] = JSON.parse(key) as [string, string, string];
  if (kind === "resident")
    return memoryHash([
      continuityContextRevision(state, id),
      state.episodes.records
        .filter((episode) => episode.actors.some((actor) => actor.id === id))
        .map((episode) => episode.id),
    ]);
  const holder = continuityHolderKey({ kind: "room", placeId: id, zoneId });
  return memoryHash(
    state.continuity.records.flatMap((row) =>
      Object.hasOwn(row.heads, holder) ? [[row.id, row.heads[holder], row.protection[holder]]] : [],
    ),
  );
}

export function matchingReturnEvidence(capture: ReturnCatchupCapture, state: VillageState): string[] {
  return Object.keys(capture.evidence ?? {}).filter((key) => capture.evidence![key] === evidenceFor(state, key));
}

export function advanceReturnEvidence(capture: ReturnCatchupCapture, state: VillageState, verified: readonly string[]) {
  capture.continuityRevision = state.continuity.revision;
  capture.episodeRevision = state.episodes.revision;
  for (const key of verified) capture.evidence![key] = evidenceFor(state, key);
}
import { tripParticipants } from "./visitors.js";
import { cloneWorldContext } from "./world-context-copy.js";

/** Capture native departure facts; common history stays under its existing authority. */
export function captureReturnContext(state: VillageState, at: Date): ReturnCatchupCapture {
  const guests = tripParticipants(state, at);
  const villagers = foundingHistoryReady(state)
    ? state.villagers.filter((person) => historyReviewed(state.startingHistory, person))
    : state.villagers;
  return {
    at: at.toISOString(),
    continuityRevision: state.continuity.revision,
    episodeRevision: state.episodes.revision,
    evidence: Object.fromEntries(
      [
        ...villagers.map(({ characterId }) => residentKey(characterId)),
        ...guests.map((guest) => residentKey(guest.characterId)),
        ...state.venues.flatMap((venue) => venueZones(venue).map((zone) => roomKey(venue.id, zone.id))),
      ].map((key) => [key, evidenceFor(state, key)]),
    ),
    world: cloneWorldContext({
      seed: state.seed,
      setupAt: state.setupAt,
      foundedAt: state.foundedAt,
      timeZone: state.timeZone,
      name: state.name,
      setting: state.setting,
      worldName: state.worldName,
      worldRules: state.worldRules,
      narrative: state.narrative,
      narrativeConsequence: state.narrativeConsequence,
      // Planner history never contributes to historical scheduling or generation.
      eventAttempts: state.eventAttempts && { ...state.eventAttempts, decisions: undefined },
      playerBackground: state.playerBackground,
      playerPersonaId: state.playerPersonaId,
      playerPersonaName: state.playerPersonaName,
      playerPersonaIdentity: state.playerPersonaIdentity,
      ...(state.playerIdentityRepair ? { playerIdentityRepair: state.playerIdentityRepair } : {}),
      playerPersonaMissing: state.playerPersonaMissing,
      villagers,
      ...(guests.length ? { visitors: guests } : {}),
      venues: state.venues,
      residences: state.residences,
      residentPlans: state.residentPlans,
      worldPlaces: state.worldPlaces,
      opening: state.opening,
    }),
  };
}

/** A revision alone cannot reconstruct changed private knowledge. */
export function departureContinuityAvailable(
  capture: ReturnCatchupCapture,
  current: VillageState,
  opportunity?: ResidentPlanningOpportunity,
): boolean {
  if (current.seed !== capture.world.seed || current.setupAt !== capture.world.setupAt) return false;
  if (opportunity && capture.evidence) {
    const keys = opportunity.actorIds.map(residentKey);
    if (opportunity.sleepingZoneResidentId) keys.push(residentKey(opportunity.sleepingZoneResidentId));
    if (opportunity.venueId && opportunity.zoneId) keys.push(roomKey(opportunity.venueId, opportunity.zoneId));
    return keys.length > 0 && keys.every((key) => capture.evidence![key] === evidenceFor(current, key));
  }
  return (
    current.continuity.revision === capture.continuityRevision && current.episodes.revision === capture.episodeRevision
  );
}
