import type { VillageState } from "../models/world.js";
import { continuityActor } from "./continuity-actors.js";
import { actorEpisodeViews } from "./episodes.js";
import { venueResidentIds } from "./venue-model.js";
import { venueZones } from "./venue-zones.js";

export function bedroomChoices(state: VillageState, speakers: readonly string[]) {
  return speakers.flatMap((actor) => {
    const person = state.villagers.find((resident) => resident.characterId === actor);
    if (!person) return [];
    const homes = state.venues.filter((venue) => venueResidentIds(venue).includes(actor));
    if (homes.length !== 1) return [];
    const home = homes[0];
    const room = venueZones(home).find(
      (zone) => zone.id === home.destinations?.[actor]?.sleep && zone.kind !== "exterior",
    );
    return room
      ? [
          {
            actor,
            incarnation: person.incarnation,
            venueId: home.id,
            venueName: home.name,
            zoneId: room.id,
            zoneName: room.name,
            ...(person.homeKnowledgeRevision ? { homeRevision: person.homeKnowledgeRevision } : {}),
          },
        ]
      : [];
  });
}

/** Home and player controls see only the last fact the player can still recall. */
export function knownBedrooms(state: VillageState) {
  const known = new Map<string, { venueId: string; zoneId: string }>();
  for (const venue of state.venues)
    for (const [actor, zoneId] of Object.entries(venue.knownSleepDestinations ?? {}))
      known.set(actor, { venueId: venue.id, zoneId });
  if (!state.episodes.records.some((episode) => episode.bedroomDisclosures?.length)) return known;
  const player = continuityActor(state, "player")!;
  for (const { episode, view } of actorEpisodeViews(state.episodes, state.continuity, player)) {
    for (const fact of episode.bedroomDisclosures ?? []) {
      const line = view?.segments.find((part) => part.id === fact.lineId && part.channel === "words");
      const person = line && state.villagers.find((resident) => resident.characterId === line.speakerId);
      if (
        person &&
        person.homeKnowledgeRevision === fact.homeRevision &&
        episode.actors.some((actor) => actor.id === person.characterId && actor.incarnation === person.incarnation)
      )
        known.set(person.characterId, { venueId: fact.venueId, zoneId: fact.zoneId });
    }
  }
  return known;
}
