import type { VillageState, VillageVenue, VillageVillager } from "../models/world.js";
import { relationshipPlayView } from "./authored-relationships.js";
import { continuityHolderKey, continuityProtectionFingerprint } from "./continuity.js";
import { generationRoomViews } from "./continuity-retrieval.js";
import { memoryHash } from "./memory-integrity.js";
import { endNativeRoomFact, retainNativeFact } from "./native-continuity.js";
import { venueSleepers } from "./venue-model.js";
import { venueZones } from "./venue-zones.js";

type Touches = NonNullable<VillageVillager["sleepingZoneTouches"]>;
const roomOf = ({ placeId, zoneId }: Touches) => ({ kind: "room" as const, placeId, zoneId });
const receiptId = (touches: Touches) => "sleeping-zone-touches:" + touches.id;
const items = [
  "knotted cord sampler",
  "small clay bird",
  "coil of twine",
  "folded cloth",
  "woven mat",
  "carved wooden leaf",
  "cloth pincushion",
  "small bowl",
  "braided ribbon",
  "painted pebble",
  "whittled animal",
  "reed basket",
  "folded paper flower",
  "small landscape sketch",
  "sprig of dried flowers",
  "beaded strand",
  "woven coaster",
  "strip of embroidery",
  "cloth sachet",
  "pot with a small plant",
  "wire ornament",
  "pair of polished stones",
];
const accents = ["", "rust red", "muted blue", "soft green", "warm brown", "golden yellow", "cream", "charcoal gray"];
const placements: Record<string, string> = {
  aside: "tucked out of the way",
  shelf: "set at one end of the shelf",
  ledge: "set on the ledge",
  windowsill: "set in a corner of the windowsill",
  counter: "set at one end of the counter",
  table: "set to one side of the table",
};

export function clearSleepingZoneTouches(state: VillageState, resident: VillageVillager) {
  const touches = resident.sleepingZoneTouches;
  if (!touches) return;
  if (touches.status === "ready") endNativeRoomFact(state, roomOf(touches), receiptId(touches));
  delete resident.sleepingZoneTouches;
}

export function assignSleepingZoneTouches(
  state: VillageState,
  resident: VillageVillager,
  venue: VillageVenue,
  zoneId: string,
  assignmentId: string,
  knownToPlayer: boolean,
) {
  const previous = resident.sleepingZoneTouches;
  if (previous?.placeId === venue.id && previous.zoneId === zoneId) return;
  clearSleepingZoneTouches(state, resident);
  resident.sleepingZoneTouches = {
    id: memoryHash([state.seed, resident.incarnation, venue.id, zoneId, assignmentId]).slice(0, 32),
    placeId: venue.id,
    zoneId,
    knownToPlayer,
    status: "pending",
    attempt: 0,
  };
}

export function sleepingZoneTouchesRetryToken(resident: VillageVillager, venue: VillageVenue, zoneId: string) {
  const touches = resident.sleepingZoneTouches;
  if (
    touches?.status === "failed" &&
    touches.knownToPlayer &&
    touches.placeId === venue.id &&
    touches.zoneId === zoneId &&
    venue.knownSleepDestinations?.[resident.characterId] === zoneId
  )
    return memoryHash(["sleeping-zone-touches-retry", touches.id, touches.attempt]);
}

function namePattern(names: string[]): RegExp | undefined {
  const tokens = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  if (!tokens.length) return;
  const literals = tokens.map((name) => name.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&"));
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${literals.join("|")})(?![\\p{L}\\p{N}])`, "iu");
}

export function captureSleepingZoneTouches(state: VillageState, resident: VillageVillager, at: string) {
  const touches = resident.sleepingZoneTouches;
  if (!touches) return;
  const venue = state.venues.find(({ id }) => id === touches.placeId);
  if (!venue || !venueSleepers(venue, touches.zoneId).includes(resident.characterId)) return;
  const zone = venueZones(venue).find(({ id }) => id === touches.zoneId);
  if (!zone || (zone.preparation && zone.preparation.status !== "ready")) return;
  const play = relationshipPlayView(state);
  const card = play.villagers.find(({ characterId }) => characterId === resident.characterId)!.cardSnapshot;
  const identity = namePattern([card.name, ...card.name.split(/\s+/u).filter((name) => name.length >= 3)]);
  const anonymous = (value: string | undefined, length: number) => {
    const text = value ?? "";
    return (identity ? text.replace(new RegExp(identity.source, "giu"), "the person") : text).slice(0, length);
  };
  const room = roomOf(touches);
  const key = continuityHolderKey(room);
  const roots = state.continuity.records.filter((record) => record.protection[key]).map((record) => record.id);
  const fingerprint = continuityProtectionFingerprint(state.continuity, [room]);
  const existing = generationRoomViews(state.continuity, state.episodes, room, at).filter(
    ({ version }) => version.room?.visibility === "observable" && !version.room.expiresAt,
  );
  const entries = existing.slice(0, 12);
  const existingText = existing.map(({ version }) => version.text.toLowerCase()).join("\n");
  const provenance = entries.map(({ version }) => version.id);
  const interior = entries.map(({ version }) => version.text).join("\n\n");
  const packet = {
    setting: anonymous(play.setting, 800),
    worldRules: anonymous(play.worldRules, 800),
    room: {
      name: anonymous(zone.name, 100),
      purpose: anonymous(zone.purpose, 240),
      form: anonymous(venue.form, 350),
      existingDetails: anonymous(interior, 3200),
    },
    inspiration: {
      personality: anonymous(card.personality, 400),
      summary: anonymous(card.summary, 250),
      backstory: anonymous(card.backstory, 350),
    },
    choices: {
      items: items.filter((item) => !existingText.includes(item)),
      accents,
      placements: Object.keys(placements).filter((spot) => spot === "aside" || namePattern([spot])!.test(interior)),
    },
  };
  return {
    touches,
    packet,
    basis: memoryHash([touches.id, packet, provenance, fingerprint]),
    meaning: {
      room,
      provenance,
      ...(roots.length ? { screening: { roots, fingerprint, disposition: "clear" as const } } : {}),
    },
    render: (raw: Record<string, unknown>) => {
      const { item, accent, placement } = raw;
      if (
        Object.keys(raw).length !== 3 ||
        typeof item !== "string" ||
        !packet.choices.items.includes(item) ||
        typeof accent !== "string" ||
        !accents.includes(accent) ||
        typeof placement !== "string" ||
        !packet.choices.placements.includes(placement)
      )
        return "";
      return "A " + item + (accent ? " in " + accent : "") + " is " + placements[placement] + ".";
    },
  };
}

export function publishSleepingZoneTouches(
  state: VillageState,
  scope: NonNullable<ReturnType<typeof captureSleepingZoneTouches>>,
  text: string,
  at: string,
) {
  const { touches, meaning } = scope;
  const { room } = meaning;
  retainNativeFact(
    state,
    {
      id: receiptId(touches),
      kind: "room",
      targetId: JSON.stringify([room.placeId, room.zoneId]),
      revision: 1,
      text,
      witnesses: [],
    },
    at,
    meaning,
  );
  touches.status = "ready";
}
