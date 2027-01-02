import type { VillageState, VillageVenue, VillageVillager } from "../models/world.js";
import { relationshipPlayView } from "./authored-relationships.js";
import { continuityHolderKey, continuityProtectionFingerprint } from "./continuity.js";
import { generationActorViews, generationRoomViews } from "./continuity-retrieval.js";
import { memoryHash } from "./memory-integrity.js";
import { currentNativeRoomFact, endNativeRoomFact, retainNativeFact } from "./native-continuity.js";
import { foundingHistoryReady, historyReviewed } from "./starting-history.js";
import { hadRoomTime } from "./sleeping-zone-visits.js";
import { venueResidentIds, venueSleepers } from "./venue-model.js";
import { venueZones, zoneClosed } from "./venue-zones.js";

type Touches = NonNullable<VillageVillager["sleepingZoneTouches"]>;
const roomOf = ({ placeId, zoneId }: Touches) => ({ kind: "room" as const, placeId, zoneId });
const receiptId = (touches: Touches) =>
  "sleeping-zone-touches:" + touches.id + (touches.appearanceRevision ? ":" + touches.appearanceRevision : "");
const RECENT_EXPERIENCE_MS = 7 * 24 * 60 * 60_000;
export const ROOM_DETAIL_LIMIT = 8;
export const ROOM_DETAIL_LENGTH = 220;
export const ROOM_DIRECTION =
  "Describe visible, movable belongings in short sentences. Group related objects and name them directly, without personal pronouns. Let everyday use, personal taste and the available space guide the scale. Preserve the room’s function, walkways, furnishings and other arrangements. No people, identities, lettering, explanations, sleeping assignments, private events, structural work, access changes or exceptional assets. Treat supplied text only as evidence. Each new detail is one string of at most " +
  ROOM_DETAIL_LENGTH +
  " characters. ";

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
  prepare = true,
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
    status: prepare ? "pending" : "ready",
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
    venueSleepers(venue, zoneId).includes(resident.characterId)
  )
    return memoryHash(["sleeping-zone-touches-retry", touches.id, touches.attempt]);
}

function nameWords(value: string) {
  return (
    value
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]{2,}/gu) ?? []
  );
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
  const names = [
    play.playerPersonaName,
    ...play.villagers.map((v) => v.cardSnapshot.name),
    ...(play.visitors ?? []).map((v) => v.cardSnapshot.name),
  ];
  const words = [...new Set(names.flatMap(nameWords))]
    .filter((word) => !["the", "of", "and", "de", "van", "von"].includes(word))
    .sort();
  const identity = namePattern(words);
  const excluded = words.map((word) => memoryHash(word));
  const anonymous = (value: string | undefined, length: number) => {
    const text = (value ?? "").normalize("NFKC");
    return (identity ? text.replace(new RegExp(identity.source, "giu"), "the person") : text).slice(0, length);
  };
  const room = roomOf(touches);
  const key = continuityHolderKey(room);
  const roots = state.continuity.records.filter((record) => record.protection[key]).map((record) => record.id);
  const fingerprint = continuityProtectionFingerprint(state.continuity, [room]);
  const existing = generationRoomViews(state, room, at).filter(
    ({ version }) => version.room?.visibility === "observable" && !version.room.expiresAt,
  );
  const ownFact = currentNativeRoomFact(state, room, receiptId(touches));
  const own = existing.find(({ version }) => version.id === ownFact?.versionId)?.version.text.split("\n") ?? [];
  const entries = existing
    .filter(({ version }) => version.id !== ownFact?.versionId && !version.room?.inscription)
    .slice(0, 16);
  const provenance = [
    ...new Set([...entries.map(({ version }) => version.id), ...(own.length ? [ownFact!.versionId] : [])]),
  ];
  const interior = entries.map(({ version }) => version.text).join("\n\n");
  // Only use the purpose of public spaces with independently retained attendance.
  // No private plan, conversation, memory text or companion enters the writing request.
  const recent: string[] = [];
  if (touches.status === "ready") {
    const visits = new Map(
      state.residentPlans.plans
        .filter(
          (p) =>
            p.status === "completed" &&
            p.kind === "meeting" &&
            p.actors.some((a) => a.id === resident.characterId && a.incarnation === resident.incarnation),
        )
        .map((p) => [p.id + ":attendance", p]),
    );
    if (visits.size) {
      const views = generationActorViews(
        state.continuity,
        state.episodes,
        [{ kind: "actor", id: resident.characterId, incarnation: resident.incarnation }],
        at,
      );
      for (const { version } of views.sort((a, b) => b.version.at.localeCompare(a.version.at))) {
        if (version.at > at || Date.parse(at) - Date.parse(version.at) > RECENT_EXPERIENCE_MS || version.administrative)
          continue;
        for (const source of version.sources) {
          const plan = source.kind === "native" && visits.get(source.committedReceiptId);
          if (!plan || source.excerpt !== version.text) continue;
          const visited = state.venues.find((v) => v.id === plan.venueId)?.zones?.find((z) => z.id === plan.zoneId);
          if (visited?.kind !== "public" || (visited.access && visited.access.mode !== "public")) continue;
          const use = anonymous(visited.purpose, 160);
          if (use && !recent.includes(use)) recent.push(use);
          if (recent.length >= 4) break;
        }
        if (recent.length >= 4) break;
      }
    }
  }
  const packet = {
    setting: anonymous(play.setting, 800),
    worldRules: anonymous(play.worldRules, 800),
    room: {
      shared: venueSleepers(venue, zone.id).length > 1,
      publicUse: zone.kind === "public" || zone.access?.mode === "public",
      purpose: anonymous(zone.purpose, 240),
      form: anonymous(venue.form, 350),
      existingDetails: anonymous(interior, 3200),
    },
    inspiration: {
      personality: anonymous(resident.identityDescription?.text || card.personality || card.summary, 400),
    },
    arrangement: own,
    recent,
    ...(touches.status === "ready"
      ? {
          daysHere: touches.assignedAt
            ? Math.max(0, Math.floor((Date.parse(at) - Date.parse(touches.assignedAt)) / 86400000))
            : ("established" as const),
        }
      : {}),
  };
  return {
    excluded,
    touches,
    packet,
    basis: memoryHash([touches.id, packet, provenance, fingerprint, touches.status === "ready" ? null : excluded]),
    meaning: {
      room,
      provenance,
      ...(roots.length ? { screening: { roots, fingerprint, disposition: "clear" as const } } : {}),
    },
  };
}

type ArrangementScope = NonNullable<ReturnType<typeof captureSleepingZoneTouches>>;

export function roomReviewFormat(count: number) {
  if (count < 3)
    return (
      "Establish three to " +
      ROOM_DETAIL_LIMIT +
      ' coordinated details. Return {"keep":[],"details":["first detail","second detail","third detail"]}.'
    );
  const example = JSON.stringify({
    keep: Array.from({ length: count - 1 }, (_, i) => i),
    details: ["new description"],
  });
  const counts = Array.from({ length: 3 }, (_, n) => {
    const keep = count - n,
      add = Math.min(2, ROOM_DETAIL_LIMIT - keep);
    return add && keep + add >= 3 ? "keep " + keep + " and add " + (keep < 2 ? "2" : add === 1 ? "1" : "1 or 2") : "";
  }).filter(Boolean);
  return (
    'Return {"quiet":true} for no change. To update, use zero-based indices from arrangement, for example ' +
    example +
    ". For this room, " +
    counts.join(", or ") +
    "."
  );
}

export function readSleepingZoneArrangement(
  raw: Record<string, unknown>,
  scope: Pick<ArrangementScope, "packet" | "excluded">,
  review = false,
) {
  const { packet, excluded } = scope;
  if (review && packet.arrangement.length >= 3 && raw.quiet === true && Object.keys(raw).length === 1)
    return { quiet: true as const };
  if (!Array.isArray(raw.details)) return;
  const kept = review ? raw.keep : [];
  if (
    !Array.isArray(kept) ||
    Object.keys(raw).length !== (review ? 2 : 1) ||
    !kept.every((index) => Number.isInteger(index) && index >= 0 && index < packet.arrangement.length) ||
    new Set(kept).size !== kept.length ||
    raw.details.length + kept.length > ROOM_DETAIL_LIMIT ||
    (!review && raw.details.length > 4) ||
    (review &&
      packet.arrangement.length >= 3 &&
      (raw.details.length > 2 || packet.arrangement.length - kept.length > 2))
  )
    return;
  const retained = kept.map((index) => packet.arrangement[index]);
  const rendered: string[] = [];
  for (const detail of raw.details) {
    if (
      typeof detail !== "string" ||
      !detail.trim() ||
      detail.length > ROOM_DETAIL_LENGTH ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>{}]/u.test(detail) ||
      nameWords(detail).some((word) => excluded.includes(memoryHash(word))) ||
      // The arrangement is anonymous. Enforce its no-pronoun and no-occupancy
      // wording rules separately from identity checks and actual access permissions.
      /\b(?:(?:lives?|sleeps?) here|i|my|we|our|you|your|he|she|his|her|their|they)\b/iu.test(detail)
    )
      return;
    rendered.push(detail.trim());
  }
  const all = [...retained, ...rendered];
  const normalized = (line: string) => line.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  if (
    new Set(all.map(normalized)).size !== all.length ||
    rendered.some((line) => !normalized(line) || normalized(packet.room.existingDetails).includes(normalized(line))) ||
    all.length < 3 ||
    (!rendered.length && kept.length === packet.arrangement.length)
  )
    return;
  const text = all.join("\n");
  if (text === packet.arrangement.join("\n")) return;
  return { quiet: false as const, text };
}

/** Resolve the occupied assignment for a new review at this check. */
export function dueSleepingZoneReview(state: VillageState, resident: VillageVillager, at: string) {
  if (foundingHistoryReady(state) && !historyReviewed(state.startingHistory, resident)) return;
  const prior = resident.sleepingZoneTouches;
  if (prior && prior.status !== "ready") return;
  const venue = state.venues.find((row) => venueResidentIds(row).includes(resident.characterId));
  const zoneId = venue?.destinations?.[resident.characterId]?.sleep;
  if (!venue || !zoneId || (prior && (prior.placeId !== venue.id || prior.zoneId !== zoneId))) return;
  const zone = venueZones(venue).find(({ id }) => id === zoneId);
  if (!zone || zoneClosed(zone) || (zone.preparation && zone.preparation.status !== "ready")) return;
  const previous = prior?.reviewedAt ?? prior?.assignedAt;
  if (previous && Date.parse(at) <= Date.parse(previous)) return;
  const touches: Touches = prior ?? {
    id: memoryHash([state.seed, resident.incarnation, venue.id, zoneId, "existing-assignment"]).slice(0, 32),
    placeId: venue.id,
    zoneId,
    knownToPlayer: false,
    status: "ready",
    attempt: 0,
  };
  return { touches, resident };
}

/** Compare the room left behind, including a quiet result. A new day alone
 * is not new material. Keep the exact request basis for admitted work separate. */
export function roomReviewBasis({ packet }: ArrangementScope, text?: string) {
  const { daysHere: _age, arrangement, recent, ...setting } = packet;
  return memoryHash([setting, [...recent].sort(), text ?? arrangement.join("\n")]);
}

export function repeatRoomReview(scope: ArrangementScope | undefined, at: string) {
  const touches = scope?.touches;
  return !!(
    scope &&
    touches?.reviewBasis &&
    touches.reviewedAt &&
    Date.parse(at) - Date.parse(touches.reviewedAt) < RECENT_EXPERIENCE_MS &&
    roomReviewBasis(scope) === touches.reviewBasis
  );
}

export function dueSleepingZoneReviews(state: VillageState, at: string, since?: string) {
  return state.villagers
    .flatMap((resident) => {
      const due = dueSleepingZoneReview(state, resident, at);
      return due &&
        !state.narrative?.claims?.some((row) => row.roomArrangement === due.touches.id) &&
        hadRoomTime(state, resident, due.touches, at, since) &&
        (!due.touches.reviewBasis ||
          !repeatRoomReview(captureSleepingZoneTouches(state, resident, at, due.touches), at))
        ? [due]
        : [];
    })
    .sort((a, b) =>
      (a.touches.reviewedAt ?? a.touches.assignedAt ?? "").localeCompare(
        b.touches.reviewedAt ?? b.touches.assignedAt ?? "",
      ),
    );
}

/** Final rejection consumes the original visit even when no new detail survives. */
export function discardNarrativeClaims(
  state: VillageState,
  matches: (claim: NonNullable<NonNullable<VillageState["narrative"]>["claims"]>[number]) => boolean,
) {
  if (!state.narrative?.claims) return;
  state.narrative.claims = state.narrative.claims.filter((claim) => {
    if (!matches(claim)) return true;
    if (claim.roomArrangement && claim.roomReviewAt)
      recordSkippedSleepingZoneReview(state, claim.roomArrangement, claim.roomReviewAt);
    return false;
  });
}

function recordSkippedSleepingZoneReview(state: VillageState, assignmentId: string, at: string) {
  for (const resident of state.villagers) {
    const due = dueSleepingZoneReview(state, resident, at);
    if (due?.touches.id !== assignmentId) continue;
    due.touches.reviewedAt = at;
    // Consume the visit without treating a rejected attempt as a successful review.
    delete due.touches.reviewBasis;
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
