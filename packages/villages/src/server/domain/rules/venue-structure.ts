import { createHash } from "node:crypto";
import type { VillageVenue, VillageZoneDraft } from "../models/world.js";
export function shape(zone: VillageZoneDraft) {
  return [
    zone.id,
    zone.name,
    zone.purpose ?? "",
    zone.kind,
    zone.ownerId ?? "",
    [...(zone.controllerIds ?? [])].sort(),
    [...(zone.connectedTo ?? [])].sort(),
    zone.description,
    zone.roomSpecification ?? "",
  ];
}
/** Current physical prose can change without changing the recorded structure. */
export function structuralShape(zone: VillageZoneDraft) {
  return shape({ ...zone, description: "" });
}
export function venueDesignHash(venue: VillageVenue, zoneIds: readonly string[] = []): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        (venue.zones ?? []).map((zone) => zone.id).sort(),
        zoneIds
          .slice()
          .sort()
          .map((id) => {
            const zone = venue.zones?.find((zone) => zone.id === id);
            if (!zone) return [id, null];
            const privateInterior = ["personal", "restricted"].includes(zone.kind);
            return structuralShape(privateInterior ? { ...zone, name: "" } : zone);
          }),
      ]),
    )
    .digest("hex");
}
