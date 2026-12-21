import { readPlayerIdentity } from "./player-identity.js";
import type { VillageState, VillageVenue } from "../models/world.js";
import { badRequest } from "./errors.js";
import { MAX_IMAGE_PROMPT_LENGTH } from "./image-generation-rules.js";
import { VILLAGE_SHARED_SETTING_RULE } from "./narrative-grounding.js";
import { RESIDENT_CONTINUITY_RULE } from "./resident-admission.js";
import { resolveVenueZone } from "./venue-zones.js";
import { familiarWithZone } from "./venue-model.js";
import { observableRoomDescription } from "./zone-picture.js";
import { usableRoomObservation } from "./zone-observation.js";

export const DEFAULT_SCENERY_STYLE =
  "Painted storybook illustration, coherent brushwork, soft lighting, and a consistent color palette.";
export function readSceneryStyle(value: unknown): string {
  if (typeof value !== "string" || value.length > 600)
    throw badRequest("Scenery art style must be at most 600 characters.");
  return value.trim();
}
export function sceneryPrompt(
  required: string[],
  optional: string[],
  style = "",
  essential: string[] = [],
  settingRule = VILLAGE_SHARED_SETTING_RULE,
): string {
  const framing = [settingRule, style ? `Art style for this scenery: ${style}.` : ""].filter(Boolean).join("\n");
  const preserved = essential.filter(Boolean).join("\n");
  const parts = required.filter(Boolean);
  const budget = MAX_IMAGE_PROMPT_LENGTH - framing.length - preserved.length - parts.length - 2;
  if (budget < 0)
    throw badRequest("The complete starting situations do not fit the image prompt. No image was requested.");
  // Keep short scene instructions intact and share the remaining room between long descriptions.
  let low = 0;
  let high = Math.max(0, budget);
  while (low < high) {
    const limit = Math.ceil((low + high) / 2);
    if (parts.reduce((length, part) => length + Math.min(part.length, limit), 0) <= budget) low = limit;
    else high = limit - 1;
  }
  let prompt = [
    ...parts.map((part) =>
      part.length <= low ? part : part.slice(0, Math.max(0, low - 1)).replace(/[\uD800-\uDBFF]$/u, "") + "…",
    ),
    framing,
    preserved,
  ].join("\n");
  for (const part of optional)
    if (part && prompt.length + part.length + 1 <= MAX_IMAGE_PROMPT_LENGTH) prompt += "\n" + part;
  return prompt;
}
export function sceneryCardsContext(
  cards: readonly {
    name: string;
    admission?: import("../../../shared/helpers/resident-admission.js").ResidentAdmission;
    summary?: string;
    personality?: string;
    backstory?: string;
    description?: string;
    appearance?: string;
  }[],
): string {
  const allowance = Math.min(600, Math.floor(1100 / Math.max(1, cards.length)));
  return cards
    .map((card) => {
      const name = card.name.slice(0, Math.min(60, Math.floor(allowance / 4)));
      const remaining = Math.max(0, allowance - name.length - 12);
      return [
        name,
        card.personality?.slice(0, Math.floor(remaining * 0.35)),
        card.summary?.slice(0, Math.floor(remaining * 0.2)),
        card.description?.slice(0, Math.floor(remaining * 0.2)),
        card.backstory?.slice(0, Math.floor(remaining * 0.15)),
        card.appearance?.slice(0, Math.floor(remaining * 0.1)),
      ]
        .filter(Boolean)
        .join("; ");
    })
    .join("\n");
}
function sceneryResidents(village: VillageState, venue: VillageVenue, zoneId: string, ownerId?: string) {
  return village.villagers.filter(({ characterId }) => {
    if (ownerId) return characterId === ownerId;
    if (zoneId !== "exterior") return familiarWithZone(venue, zoneId, characterId);
    return venue.residentIds?.includes(characterId) || venue.workerIds?.includes(characterId);
  });
}

export function sceneryCharacterContext(village: VillageState, venue: VillageVenue, zoneId: string): string {
  const zone = resolveVenueZone(venue, zoneId);
  const ownerId = zone?.kind === "personal" ? zone.ownerId : "";
  if (!ownerId && !(venue.imageContext?.useAssignedVillagerContext ?? village.personalizeVenueImagesByDefault))
    return "";
  if (ownerId === "player")
    return [readPlayerIdentity(village).name, readPlayerIdentity(village).description.slice(0, 900)]
      .filter(Boolean)
      .join("; ");
  return sceneryCardsContext(
    sceneryResidents(village, venue, zoneId, ownerId).map((person) => ({
      ...person.cardSnapshot,
      admission: person.admission,
    })),
  );
}

export function knownExteriorDescription(state: VillageState, venue: VillageVenue) {
  const exterior = resolveVenueZone(venue, "exterior");
  return exterior && usableRoomObservation(state, venue.id, exterior) ? exterior.observed?.description : undefined;
}

export function sceneryImageKey(village: VillageState, venue: VillageVenue, at: string, zoneId = "exterior"): string {
  const zone = resolveVenueZone(venue, zoneId);
  const ownerId = zone?.kind === "personal" ? zone.ownerId : "";
  const personality =
    !!ownerId || (venue.imageContext?.useAssignedVillagerContext ?? village.personalizeVenueImagesByDefault);
  return JSON.stringify([
    village.seed,
    village.foundedAt,
    zoneId,
    village.zonePictureEpoch ?? 0,
    zone?.pictureRevision ?? 0,
    zone?.freezePicture ?? false,
    zone?.dayNight ?? false,
    village.sceneryArtStyle,
    village.sceneryStyleProfileId ?? null,
    village.setting,
    village.worldRules,
    village.worldName,
    village.selectedLorebookIds,
    personality && ownerId === "player"
      ? [village.playerPersonaId, readPlayerIdentity(village).name, readPlayerIdentity(village).description]
      : [],
    personality
      ? sceneryResidents(village, venue, zoneId, ownerId).map((person) =>
          person.admission ? { ...person.cardSnapshot, admission: person.admission } : person.cardSnapshot,
        )
      : [],
    venue.name,
    venue.venueType,
    venue.form,
    venue.layoutVersion,
    venue.zones?.map((area) => [area.id, area.kind]),
    venue.residentIds,
    venue.workerIds,
    venue.imageContext,
    zoneId !== "exterior" ? knownExteriorDescription(village, venue) : undefined,
    zone
      ? [
          zone.name,
          zone.purpose,
          zone.roomSpecification,
          observableRoomDescription(village, venue.id, zoneId, at),
          zone.image,
        ]
      : null,
  ]);
}

export function sceneryAdmissionContext(village: VillageState, venue: VillageVenue, zoneId: string): string[] {
  if (!(venue.imageContext?.useAssignedVillagerContext ?? village.personalizeVenueImagesByDefault)) return [];
  const people = sceneryResidents(village, venue, zoneId);
  if (!people.length) return [];
  return [
    RESIDENT_CONTINUITY_RULE,
    ...people.map((person) => person.cardSnapshot.name + ": " + JSON.stringify(person.admission)),
  ];
}
