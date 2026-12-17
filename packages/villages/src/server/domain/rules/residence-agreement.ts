import { memoryHash } from "./memory-integrity.js";
import { MAX_VILLAGERS } from "./village-limits.js";
import { createHash } from "node:crypto";
import type { VillageResidence, VillageState, VillageVenue, VillageVenueZone } from "../models/world.js";
import { conflict, badGateway } from "./errors.js";
import { venueResidentIds, venueSleepers } from "./venue-model.js";
import { venueManagers, zoneManagers } from "./venue-access.js";
import { venueZones, zoneClosed } from "./venue-zones.js";
import { accessibleVenueRoute } from "./venue-path.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";

export function accessibleSleepingRoute(
  state: Pick<VillageState, "narrative">,
  venue: VillageVenue,
  actor: string,
  sleepZoneId: string,
  at: Date,
  founding = false,
): boolean {
  const provisional = structuredClone(venue);
  if (!founding) {
    if (actor === "player") provisional.occupancy.playerHome = true;
    else provisional.residentIds = [...new Set([...venueResidentIds(provisional), actor])];
  }
  provisional.destinations ??= {};
  provisional.destinations[actor] = { ...provisional.destinations[actor], sleep: sleepZoneId };
  return accessibleVenueRoute(state, provisional, actor, sleepZoneId, at, founding);
}

export function householdIds(venue: VillageVenue): string[] {
  return [...venueResidentIds(venue), ...(venue.occupancy.playerHome ? ["player"] : [])].sort();
}

const membersOfVenue = (venue: VillageVenue, actor: string) => householdIds(venue).includes(actor);

export function readResidenceAgreement(value: unknown): NonNullable<VillageResidence["agreement"]> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw badGateway("Saved move agreements are missing.");
  const row = value as Record<string, unknown>;
  if (
    typeof row.requestId !== "string" ||
    !row.requestId ||
    row.requestId.length > 300 ||
    !Array.isArray(row.requiredIds) ||
    row.requiredIds.length > 100 ||
    row.requiredIds.some((id) => typeof id !== "string" || !id) ||
    new Set(row.requiredIds).size !== row.requiredIds.length ||
    typeof row.scope !== "string" ||
    !/^[a-f0-9]{64}$/u.test(row.scope) ||
    typeof row.sleepZoneId !== "string" ||
    !row.sleepZoneId ||
    !Array.isArray(row.householdIds) ||
    row.householdIds.length > MAX_VILLAGERS + 1 ||
    row.householdIds.some((id) => typeof id !== "string" || !id) ||
    new Set(row.householdIds).size !== row.householdIds.length ||
    !row.approvals ||
    typeof row.approvals !== "object" ||
    Array.isArray(row.approvals) ||
    Object.values(row.approvals).some((answer) => typeof answer !== "boolean")
  )
    throw badGateway("Saved move agreements are invalid; restore or repair their source.");
  return structuredClone(value) as NonNullable<VillageResidence["agreement"]>;
}

function residenceScope(
  state: VillageState,
  venue: VillageVenue,
  actor: string,
  sleep: VillageVenueZone,
  requestId: string,
  roomTerm: string | { kind: VillageVenueZone["kind"] } = { kind: sleep.kind },
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        requestId,
        actor,
        venue.id,
        householdIds(venue),
        sleep.id,
        venueSleepers(venue, sleep.id),
        state.venues
          .filter((row) => membersOfVenue(row, actor))
          .map((row) => [row.id, row.destinations?.[actor]?.sleep]),
        sleep.ownerId ?? null,
        roomTerm,
        sleep.access,
        [...venueManagers(venue), ...zoneManagers(venue, sleep)].sort(),
        venue.access?.bans.filter(
          (ban) => ban.active && ban.visitorId === actor && (!ban.zoneId || ban.zoneId === sleep.id),
        ),
      ]),
    )
    .digest("hex");
}

export function matchesResidenceScope(state: VillageState, move: VillageResidence, expected: string) {
  const a = move.agreement;
  if (!a) return false;
  if (a.scope === expected) return true;
  const venue = state.venues.find((v) => v.id === move.proposedVenueId);
  const room = venue && venueZones(venue).find((z) => z.id === a.sleepZoneId);
  return (
    !!venue &&
    !!room &&
    residenceScope(state, venue, move.characterId, room, a.requestId) === a.scope &&
    residenceScope(state, venue, move.characterId, room, a.requestId, room.description) === expected
  );
}

/** A previously captured answer must still identify the same request, terms and approvals. */
export function matchesResidenceCapture(
  state: VillageState,
  move: VillageResidence,
  admitted: { scope: string; fingerprint: string },
) {
  if (!move.agreement || !matchesResidenceScope(state, move, admitted.scope)) return false;
  return memoryHash({ ...move, agreement: { ...move.agreement, scope: admitted.scope } }) === admitted.fingerprint;
}

/** The assignment in the Venue owns residence. A proposal may already have been fulfilled. */
export function restoreResidenceRequests(state: VillageState) {
  state.residences = state.residences.map((move) => {
    const agreement = move.agreement;
    if (!agreement || move.status === "current") return move;
    const venue = state.venues.find((v) => v.id === move.proposedVenueId);
    const room = venue && venueZones(venue).find((z) => z.id === agreement.sleepZoneId);
    if (!venue || !room) return move;
    if (venueSleepers(venue, room.id).includes(move.characterId))
      return {
        characterId: move.characterId,
        venueId: venue.id,
        status: "current",
        proposedVenueId: "",
        requestedAt: move.requestedAt,
      };
    // Preserve previously signed terms only when the old description-inclusive signature still verifies.
    const scope = residenceScope(state, venue, move.characterId, room, agreement.requestId);
    if (
      scope !== agreement.scope &&
      residenceScope(state, venue, move.characterId, room, agreement.requestId, room.description) === agreement.scope
    )
      agreement.scope = scope;
    return move;
  });
}

export function residenceApprovers(venue: VillageVenue, sleep: VillageVenueZone) {
  return [
    ...householdIds(venue),
    ...venueManagers(venue),
    ...zoneManagers(venue, sleep),
    ...(sleep.ownerId ? [sleep.ownerId] : []),
  ];
}

export function captureResidenceAgreement(
  state: VillageState,
  venue: VillageVenue,
  actor: string,
  sleepZoneId: string,
  requestId: string,
  at: string,
): NonNullable<VillageResidence["agreement"]> {
  const zones = venueZones(venue);
  const shared = zones.filter((zone) => zone.kind !== "exterior" && zone.kind !== "personal" && !zoneClosed(zone));
  const sleep = zones.find((zone) => zone.id === (sleepZoneId || (shared.length === 1 ? shared[0].id : "")));
  if (!sleep || sleep.kind === "exterior" || zoneClosed(sleep))
    throw conflict("Choose an available sleeping Zone in this Residence.");
  if (
    venue.access?.bans.some((ban) => ban.active && ban.visitorId === actor && (!ban.zoneId || ban.zoneId === sleep.id))
  )
    throw conflict("The destination's access rules prevent this move.");
  const members = householdIds(venue);
  if (!accessibleSleepingRoute(state, venue, actor, sleep.id, new ZonedDate(at, state.timeZone || "UTC")))
    throw conflict("No accessible route connects Entrance to this sleeping Zone.");
  const scope = residenceScope(state, venue, actor, sleep, requestId);
  return {
    requestId,
    scope,
    householdIds: members,
    requiredIds: [...new Set([actor, ...residenceApprovers(venue, sleep)])].sort(),
    sleepZoneId: sleep.id,
    approvals: {},
  };
}

export function assertResidenceAgreement(
  state: VillageState,
  move: VillageResidence,
  requireApprovals = true,
  at = move.requestedAt,
): void {
  const destination = state.venues.find((venue) => venue.id === move.proposedVenueId);
  const current =
    destination && move.agreement
      ? captureResidenceAgreement(
          state,
          destination,
          move.characterId,
          move.agreement.sleepZoneId,
          move.agreement.requestId,
          at,
        )
      : null;
  if (
    !destination ||
    !move.agreement ||
    current?.scope !== move.agreement.scope ||
    JSON.stringify(current.requiredIds) !== JSON.stringify(move.agreement.requiredIds)
  )
    throw conflict("The household or destination changed. Review this move and renew its agreements.");
  if (requireApprovals && !move.agreement.requiredIds.every((id) => move.agreement!.approvals[id] === true))
    throw conflict("The incoming person and every housemate must agree to this exact move.");
}

export function residenceProposal(
  state: VillageState,
  actor: string,
  venue: VillageVenue,
  requestedBy: "player" | "villager",
  at: string,
  sleepZoneId: string,
  requestId: string,
  proposerId = requestedBy === "player" ? "player" : actor,
): VillageResidence {
  const agreement = captureResidenceAgreement(state, venue, actor, sleepZoneId, requestId, at);
  if (agreement.requiredIds.includes(proposerId)) agreement.approvals[proposerId] = true;
  return {
    characterId: actor,
    venueId:
      state.venues.find((row) =>
        actor === "player" ? row.occupancy.playerHome : venueResidentIds(row).includes(actor),
      )?.id ?? "",
    proposedVenueId: venue.id,
    proposedPrivateZoneId: sleepZoneId,
    status: "pending",
    requestedAt: at,
    requestedBy,
    villagerDecision: "pending",
    agreement,
  };
}
