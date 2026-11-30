import { zoneDayNightDefault } from "./zone-day-night.js";
import type { VillageVenue } from "../contracts/village.js";
import type { FoundingVenueSuggestion } from "../contracts/founding.js";
import { draftZonePolicy } from "./founding-zone-policy.js";
import { resolveZoneLayout } from "./zone-layout.js";

export function foundingVenueDraftSource(venue: VillageVenue): VillageVenue {
  return { ...venue, presentation: { ...venue.presentation, x: null, y: null } };
}

/** Old preview drafts may hold two descriptions. Preserve both in the single authored account. */
export function foundingZoneDescription(description: string, overview?: string): string {
  const legacy = overview?.trim();
  return legacy && legacy !== description.trim() ? [legacy, description].filter(Boolean).join("\n\n") : description;
}

export function patchFoundingEntrance(
  venue: VillageVenue,
  change: { name?: string; description?: string },
): VillageVenue {
  const entrance = venue.zones?.find((zone) => zone.id === "exterior");
  const description = change.description ?? venue.description;
  return {
    ...venue,
    description,
    zones: [
      {
        id: "exterior",
        kind: "exterior",
        name: "Entrance",
        purpose: "Arrival and approach",
        seen: true,
        ...entrance,
        description,
        image: venue.presentation.image,
        ...(change.description === undefined ? {} : { overview: undefined }),
        ...change,
      },
      ...(venue.zones ?? []).filter((zone) => zone.id !== "exterior"),
    ],
  };
}

export function applyFoundingVenueDraft(venue: VillageVenue, plan: FoundingVenueSuggestion): VillageVenue {
  if (!plan.zones) throw new Error("The Venue draft has no Zone plan.");
  const existing = [...(venue.spaces ?? []), ...(venue.privateSpaces ?? [])];
  const zones = plan.zones.map((zone) => {
    const prior = existing.find((old) => old.id === zone.id);
    const base = prior ?? {
      id: zone.id,
      ownerId: zone.ownerId,
      image: null,
      description: "",
      access: draftZonePolicy(venue, { ownerId: zone.ownerId }, zone.private),
    };
    return {
      ...base,
      ownerId: prior?.ownerId ?? "",
      access: prior?.access ?? zone.access ?? draftZonePolicy(venue, {}, zone.private),
      ...zoneDayNightDefault(zone.dayNight),
      name: zone.name,
      purpose: zone.purpose,
      description: foundingZoneDescription(zone.description, zone.overview),
      overview: undefined,
      connectedTo: zone.connectedTo,
    };
  });
  const privateSpaces = zones
    .filter((zone) => plan.zones!.find((draft) => draft.id === zone.id)!.private)
    .map((zone) => ({ ...zone, ownerId: zone.ownerId ?? "" }));
  const spaces = zones.filter((zone) => !plan.zones!.find((draft) => draft.id === zone.id)!.private);
  const drafted: VillageVenue = {
    ...venue,
    ...zoneDayNightDefault(plan.dayNight),
    name: plan.name,
    venueType: plan.venueType,
    form: plan.form,
    description: plan.description,
    spaces,
    privateSpaces,
    layout: spaces.length ? (privateSpaces.length ? "both" : "common") : privateSpaces.length ? "private" : "exterior",
    zoneLayout: resolveZoneLayout(["exterior", ...zones.map((zone) => zone.id)], venue.zoneLayout),
  };
  return venue.zones?.some((zone) => zone.id === "exterior") || plan.entranceOverview
    ? patchFoundingEntrance(drafted, { description: foundingZoneDescription(plan.description, plan.entranceOverview) })
    : drafted;
}
