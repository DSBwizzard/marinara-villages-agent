import type { VenueScene } from "../models/scene-model.js";
import type { VillageState, VillageVenue } from "../models/world.js";
import { capturePlaceContext } from "./places.js";
import { requireSceneZoneId, sceneLayoutVenue } from "./scene-layout.js";
import { contactNeighbors, contactPosition } from "./venue-contact.js";
import { venueZones } from "./venue-zones.js";
import { immutableMemoryValue } from "./memory-integrity.js";

/** Current writer context, never evidence or a public attendance/room disclosure. */
export function sceneLocationContext(
  scene: VenueScene,
  venue: VillageVenue,
  actorIds: readonly string[],
  activities: readonly { actorId: string; doing: string }[] = [],
) {
  const current = sceneLayoutVenue(venue, scene);
  const zones = venueZones(current);
  const origin = requireSceneZoneId(scene);
  const adjacent = contactNeighbors(venue, origin, scene);
  const knownZone = (id: string) => {
    const zone = zones.find((row) => row.id === id);
    return zone && (id === origin || zone.seen) ? { id: zone.id, name: zone.name, kind: zone.kind } : undefined;
  };
  return {
    venue: scene.placeName,

    ...(current.constructionStatus === "worksite" ? { construction: "worksite" } : {}),
    player: { zone: knownZone(origin) ?? { id: origin } },
    residents: [...new Set(actorIds)]
      .filter((id) => !scene.departedIds?.includes(id))
      .map((characterId) => {
        const position = contactPosition(scene, characterId) || (scene.activeIds.includes(characterId) ? origin : "");
        const doing = activities.find((activity) => activity.actorId === characterId)?.doing;
        return {
          characterId,
          name: scene.participants.find((row) => row.characterId === characterId)?.name ?? characterId,
          location: !position
            ? "unrecorded"
            : position === origin
              ? "with player"
              : adjacent.includes(position)
                ? "adjacent Zone, apart from player"
                : "offstage, apart from player",
          ...(scene.arrival?.outing?.party[characterId]?.incarnation &&
          scene.arrival.outing.party[characterId].incarnation ===
            scene.continuity?.facts.villagers.find((row) => row.characterId === characterId)?.incarnation
            ? { arrivedWithPlayer: { from: scene.arrival.outing.from, at: scene.startedAt } }
            : {}),
          ...(knownZone(position) ? { zone: knownZone(position) } : {}),
          ...(doing ? { doing } : {}),
        };
      }),
  };
}

// Request snapshots contain native circumstances; continuity and accepted history retain their own immutable evidence.
export const sceneContinuityFields = [
  "name",
  "setting",
  "worldName",
  "worldRules",
  "narrative",
  "foundedAt",
  "seed",
  "timeZone",
  "playerName",
  "playerDescription",
  "playerPersonaId",
  "playerPersonaName",
  "playerPersonaIdentity",
  "playerIdentityRepair",
  "playerBackground",
  "villagers",
  "visitors",
  "venues",
  "residences",
  "projects",
  "residentPlans",
  "opening",
] as const satisfies readonly (keyof VillageState)[];

export type SceneContinuity = {
  version: 4;
  seed: string;
  setupAt: string;
  capturedAt: string;
  facts: Pick<VillageState, (typeof sceneContinuityFields)[number]> & { worldPlaces?: VillageState["worldPlaces"] };
};
export function cloneSceneFacts(facts: SceneContinuity["facts"]): SceneContinuity["facts"] {
  return structuredClone(facts);
}
export function captureSceneContinuity(state: VillageState, scene: VenueScene, now: number): SceneContinuity {
  const facts = cloneSceneFacts(
    Object.fromEntries(sceneContinuityFields.map((key) => [key, state[key]])) as unknown as SceneContinuity["facts"],
  );
  const attending = new Set([
    ...scene.participants.map((person) => person.characterId),
    ...(scene.sceneAttendance?.occupants ?? []).map((person) => person.characterId),
  ]);
  if (facts.visitors) facts.visitors = facts.visitors.filter((person) => attending.has(person.characterId));
  else delete facts.visitors;
  facts.worldPlaces = capturePlaceContext(
    state,
    scene.placeId,
    scene.participants.map((person) => person.characterId),
  );
  return immutableMemoryValue({
    version: 4,
    seed: state.seed,
    setupAt: state.setupAt,
    capturedAt: new Date(now).toISOString(),
    facts,
  });
}

/** Frozen native request circumstances never replace live write authority or individual continuity. */
export function sceneContinuityView(current: VillageState, scene: VenueScene): VillageState {
  const context = scene.continuity;
  if (!context || context.seed !== current.seed || scene.villageSeed !== current.seed) return current;
  return {
    ...current,
    ...cloneSceneFacts(context.facts),
    playerIdentityRepair: context.facts.playerIdentityRepair,
    visitors: context.facts.visitors ?? [],
  };
}
