import type { VillageState, VillageVenue, VillageVillager } from "../models/world.js";
import { relationshipPlayView } from "./authored-relationships.js";
import { continuityHolderKey, continuityProtectionFingerprint } from "./continuity.js";
import { generationActorViews, generationRoomViews } from "./continuity-retrieval.js";
import { memoryHash } from "./memory-integrity.js";
import { currentNativeRoomFact, endNativeRoomFact, retainNativeFact } from "./native-continuity.js";
import { venueResidentIds, venueSleepers } from "./venue-model.js";
import { venueZones, zoneClosed } from "./venue-zones.js";

type Touches = NonNullable<VillageVillager["sleepingZoneTouches"]>;
const roomOf = ({ placeId, zoneId }: Touches) => ({ kind: "room" as const, placeId, zoneId });
const receiptId = (touches: Touches) =>
  "sleeping-zone-touches:" + touches.id + (touches.appearanceRevision ? ":" + touches.appearanceRevision : "");
const WEEK = 7 * 24 * 60 * 60_000;
export const SLEEPING_ZONE_CHOICE =
  '{"item":"one supplied item","accent":"one supplied accent","placement":"one supplied placement"}';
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
  "rolled woven mat",
  "folded patchwork blanket",
  "lidded mending basket",
  "small lap desk",
  "folded tool wrap",
  "soft cushion",
  "small task lamp",
  "lidded wooden box",
  "bundle of drawing sticks",
  "packet of saved seeds",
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
  assignedAt?: string,
) {
  const previous = resident.sleepingZoneTouches;
  if (previous?.placeId === venue.id && previous.zoneId === zoneId) return;
  clearSleepingZoneTouches(state, resident);
  resident.sleepingZoneTouches = {
    id: memoryHash([state.seed, resident.incarnation, venue.id, zoneId, assignmentId]).slice(0, 32),
    placeId: venue.id,
    zoneId,
    knownToPlayer,
    ...(assignedAt ? { assignedAt } : {}),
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

export function captureSleepingZoneTouches(
  state: VillageState,
  resident: VillageVillager,
  at: string,
  touches = resident.sleepingZoneTouches,
) {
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
  const ownFact = currentNativeRoomFact(state, room, receiptId(touches));
  const own = existing.find(({ version }) => version.id === ownFact?.versionId)?.version.text.split("\n") ?? [];
  const entries = existing.slice(0, 12);
  const existingText = existing
    .filter(({ version }) => version.id !== ownFact?.versionId)
    .map(({ version }) => version.text.toLowerCase())
    .join("\n");
  const provenance = [
    ...new Set([...entries.map(({ version }) => version.id), ...(own.length ? [ownFact!.versionId] : [])]),
  ];
  const interior = entries.map(({ version }) => version.text).join("\n\n");
  const capacity =
    zone.kind === "personal" && venueSleepers(venue, zone.id).length === 1 ? 7 : zone.kind === "public" ? 4 : 5;
  const recent =
    touches.status === "ready"
      ? generationActorViews(
          state.continuity,
          state.episodes,
          [
            {
              kind: "actor",
              id: resident.characterId,
              incarnation: resident.incarnation,
            },
          ],
          at,
        )
          .filter(
            ({ version }) =>
              version.class === "experience" && version.at <= at && Date.parse(at) - Date.parse(version.at) <= WEEK,
          )
          .sort((a, b) => b.version.at.localeCompare(a.version.at))
          .slice(0, 4)
          .map(({ version }) => anonymous(version.text, 210))
      : [];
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
    arrangement: own,
    capacity,
    recent,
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
  };
}

type ArrangementPacket = NonNullable<ReturnType<typeof captureSleepingZoneTouches>>["packet"];

export function readSleepingZoneArrangement(raw: Record<string, unknown>, packet: ArrangementPacket, review = false) {
  const render = (value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return "";
    const { item, accent, placement } = value as Record<string, unknown>;
    if (
      Object.keys(value).length !== 3 ||
      typeof item !== "string" ||
      !packet.choices.items.includes(item) ||
      typeof accent !== "string" ||
      !accents.includes(accent) ||
      typeof placement !== "string" ||
      !packet.choices.placements.includes(placement)
    )
      return "";
    return "A " + item + (accent ? " in " + accent : "") + " is " + placements[placement] + ".";
  };
  if (review && packet.arrangement.length >= 3 && raw.quiet === true && Object.keys(raw).length === 1)
    return { quiet: true as const };
  if (!Array.isArray(raw.details)) return;
  const kept = review ? raw.keep : [];
  if (
    !Array.isArray(kept) ||
    Object.keys(raw).length !== (review ? 2 : 1) ||
    !kept.every((index) => Number.isInteger(index) && index >= 0 && index < packet.arrangement.length) ||
    new Set(kept).size !== kept.length ||
    raw.details.length + kept.length > packet.capacity ||
    (!review && raw.details.length > 4) ||
    (review &&
      packet.arrangement.length >= 3 &&
      (raw.details.length > 2 || packet.arrangement.length - kept.length > 2))
  )
    return;
  const rendered = raw.details.map(render);
  const names = raw.details.map((row) => row?.item);
  const retained = kept.map((index) => packet.arrangement[index]);
  if (
    rendered.some((text) => !text) ||
    new Set(names).size !== names.length ||
    names.some((name) =>
      retained.some((line) => line.startsWith("A " + name + " is ") || line.startsWith("A " + name + " in ")),
    ) ||
    rendered.length + kept.length < 3 ||
    (!rendered.length && kept.length === packet.arrangement.length)
  )
    return;
  const text = [...retained, ...rendered].join("\n");
  if (text === packet.arrangement.join("\n")) return;
  return { quiet: false as const, text };
}

/** Resolve an elapsed assignment from saved residence and occupancy, without guessing a move date. */
export function dueSleepingZoneReview(state: VillageState, resident: VillageVillager, at: string) {
  const prior = resident.sleepingZoneTouches;
  if (prior && prior.status !== "ready") return;
  const venue = state.venues.find((row) => venueResidentIds(row).includes(resident.characterId));
  const zoneId = venue?.destinations?.[resident.characterId]?.sleep;
  if (!venue || !zoneId || (prior && (prior.placeId !== venue.id || prior.zoneId !== zoneId))) return;
  const zone = venueZones(venue).find(({ id }) => id === zoneId);
  if (!zone || zoneClosed(zone) || (zone.preparation && zone.preparation.status !== "ready")) return;
  const assignedAt = prior?.assignedAt;
  const reviewedAt = prior?.reviewedAt;
  if ((reviewedAt || assignedAt) && Date.parse(at) - Date.parse((reviewedAt ?? assignedAt)!) < WEEK) return;
  const touches: Touches = prior ?? {
    id: memoryHash([state.seed, resident.incarnation, venue.id, zoneId, "existing-assignment"]).slice(0, 32),
    placeId: venue.id,
    zoneId,
    knownToPlayer: false,
    status: "ready",
    attempt: 0,
    ...(assignedAt ? { assignedAt } : {}),
  };
  return { touches, resident };
}

export function dueSleepingZoneReviews(state: VillageState, at: string) {
  return state.villagers
    .flatMap((resident) => {
      const due = dueSleepingZoneReview(state, resident, at);
      return due && !state.narrative?.claims?.some((row) => row.roomArrangement === due.touches.id) ? [due] : [];
    })
    .sort((a, b) =>
      (a.touches.reviewedAt ?? a.touches.assignedAt ?? "").localeCompare(
        b.touches.reviewedAt ?? b.touches.assignedAt ?? "",
      ),
    );
}

export function postponeSleepingZoneReview(state: VillageState, assignmentId: string, at: string) {
  for (const resident of state.villagers) {
    const due = dueSleepingZoneReview(state, resident, at);
    if (due?.touches.id !== assignmentId) continue;
    due.touches.reviewedAt = at;
    resident.sleepingZoneTouches = due.touches;
    return;
  }
}

export function publishSleepingZoneTouches(
  state: VillageState,
  scope: NonNullable<ReturnType<typeof captureSleepingZoneTouches>>,
  text: string,
  at: string,
  review = false,
) {
  const { touches, meaning } = scope;
  const { room } = meaning;
  if (review) {
    endNativeRoomFact(state, room, receiptId(touches));
    touches.appearanceRevision = (touches.appearanceRevision ?? 0) + 1;
  }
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
  touches.reviewedAt = at;
}
