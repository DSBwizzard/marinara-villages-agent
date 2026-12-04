import type { VillageState, VillageVenue } from "../models/world.js";
import { workTime, type VenueWork, type WorkOfferView } from "../../../shared/helpers/venue-work.js";
import { readPlayerIdentity } from "./player-identity.js";
import { memoryHash } from "./memory-integrity.js";

export function arrangementPerson(world: VillageState, id: string) {
  return id === "player"
    ? readPlayerIdentity(world).name || "Player"
    : (world.villagers.find((r) => r.characterId === id)?.cardSnapshot.name ?? id);
}
export function workTermsKey(venueId: string, offer: WorkOfferView) {
  return memoryHash([venueId, offer.id, offer.characterId, offer.requiredIds, offer.terms]);
}
const roomName = (venue: VillageVenue, id: string) => venue.zones?.find((room) => room.id === id)?.name;
export function arrangementWorkTerms(venue: VillageVenue, worker: string, terms: VenueWork | null) {
  if (!terms) return "End " + worker + "’s work at " + venue.name;
  return [
    worker + " at " + venue.name,
    terms.activity,
    roomName(venue, terms.zoneId),
    ...(terms.inviteGuests ? ["May invite guests during the shift"] : []),
    terms.days.join(", ") + " " + workTime(terms.startMinute) + "–" + workTime(terms.endMinute),
    terms.accessZoneIds.length
      ? "Shift access: " + terms.accessZoneIds.map((id) => roomName(venue, id)).join(", ")
      : "",
  ]
    .filter(Boolean)
    .join(" / ");
}
export function arrangementHomeTerms(venue: VillageVenue, mover: string, zoneId: string) {
  return mover + " to live at " + venue.name + " and sleep in " + roomName(venue, zoneId);
}
