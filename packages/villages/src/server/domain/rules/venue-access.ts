import { zoneVisitingHours } from "../../../shared/helpers/venue-access.js";
import { venueWorkSchema, workOfferSchema, workOverlap, type WorkOffer } from "../../../shared/helpers/venue-work.js";
import { validateVenueWork } from "./venue-work.js";
import { venueSleepers } from "./venue-model.js";
import { ordinaryUseRestricted } from "./narrative-environment.js";
import type {
  AccessCommand,
  VenueAccessState,
  ZoneAccessDecision,
  ZoneAccessPolicy,
} from "../../../shared/helpers/venue-access.js";
import type { VillageState, VillageVenue, VillageVenueZone } from "../models/world.js";
import { badRequest, conflict, VillagesRequestError } from "./errors.js";
import { z } from "zod";

const id = z.string().trim().min(1).max(200);
const ids = z
  .array(id)
  .max(100)
  .transform((rows) => [...new Set(rows)]);
const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);
export const hoursSchema = z
  .array(z.object({ days: z.array(z.enum(days)).min(1).max(7), start: clock, end: clock }).strict())
  .max(28);
export const zonePolicySchema = z
  .object({
    mode: z.enum(["public", "permission-required"]),
    managerIds: ids.nullable(),
    memberIds: ids,
    memberRoles: z.array(z.enum(["residents", "workers"])).max(2),
    inviterIds: ids,
    visitorHours: z.union([z.literal("inherit"), z.literal("always"), hoursSchema]),
    accompanied: z.boolean(),
  })
  .strict();
export const permissionSchema = z.object({
  id,
  zoneId: id,
  visitorId: id,
  issuerId: id,
  duration: z.enum(["visit", "standing", "lodging"]),
  expiresAt: z
    .string()
    .refine((at) => Number.isFinite(Date.parse(at)))
    .optional(),
  sceneId: id.nullable(),
  excludedSceneId: id.optional(),
  accompaniedBy: id.nullable(),
  outsideHours: z.boolean(),
  revoked: z.boolean(),
  issuedAt: id,
  sourceLineIds: ids,
});
export const banSchema = z.object({
  id,
  zoneId: id.nullable(),
  visitorId: id,
  issuerId: id,
  active: z.boolean(),
  issuedAt: id,
  sourceLineIds: ids,
});
const stateSchema = z.object({
  work: z.array(venueWorkSchema).max(100).optional(),
  workOffers: z.array(workOfferSchema).max(100).optional(),
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  managerIds: ids,
  visitorHours: hoursSchema.nullable(),
  permissions: z.array(permissionSchema),
  bans: z.array(banSchema),
  exceptions: z.array(z.object({ id, banIds: ids, permissionId: id, issuerId: id, issuedAt: id })),
  changes: z.array(
    z.object({
      id,
      revision: z.number().int(),
      actorId: id,
      zoneId: id.nullable(),
      action: id,
      at: id,
      sourceLineIds: ids,
    }),
  ),
  visitDenials: z.array(z.object({ zoneId: id, visitorId: id, sceneId: id, issuerId: id })).default([]),
  receipts: z.record(
    z.string(),
    z
      .object({
        fingerprint: z.string(),
        revision: z.number().int(),
        outcome: z.literal("rejected").optional(),
      })
      .strict(),
  ),
});
const base = { operationId: id, expectedRevision: z.number().int().nonnegative(), zoneId: id.nullable() };
const commandSchema = z.discriminatedUnion("action", [
  z.object({ ...base, action: z.literal("work-propose"), characterId: id, terms: venueWorkSchema.nullable() }).strict(),
  z.object({ ...base, action: z.literal("work-decide"), offerId: id, accept: z.boolean() }).strict(),
  z.object({ ...base, action: z.literal("recover-managers"), managerIds: ids }).strict(),
  z
    .object({
      ...base,
      action: z.literal("destinations"),
      visitorId: id,
      home: id.optional(),
      sleep: id.optional(),
      work: id.optional(),
    })
    .strict(),
  z.object({ ...base, action: z.literal("refuse-entry"), visitorId: id, sceneId: id.optional() }).strict(),
  z.object({ ...base, action: z.literal("leave-now"), visitorId: id, sceneId: id.optional() }).strict(),
  z
    .object({
      ...base,
      action: z.literal("venue-policy"),
      managerIds: ids,
      visitorHours: hoursSchema.nullable().optional(),
    })
    .strict(),
  z.object({ ...base, action: z.literal("zone-policy"), policy: zonePolicySchema }).strict(),
  z
    .object({
      ...base,
      action: z.literal("invite"),
      visitorId: id,
      duration: z.enum(["visit", "standing"]),
      accompanied: z.boolean(),
      outsideHours: z.boolean(),
      visitTiming: z.enum(["this", "next"]).optional(),
      sceneId: id.optional(),
    })
    .strict(),
  z.object({ ...base, action: z.literal("revoke"), permissionId: id }).strict(),
  z.object({ ...base, action: z.literal("ban"), visitorId: id }).strict(),
  z.object({ ...base, action: z.literal("lift-ban"), banId: id }).strict(),
  z.object({ ...base, action: z.literal("exception"), permissionId: id, banIds: ids }).strict(),
]);
export function readAccessCommand(value: unknown): AccessCommand {
  const result = commandSchema.safeParse(value);
  if (!result.success) throw badRequest("Invalid access command. Reload the access panel and check its fields.");
  return result.data as AccessCommand;
}
export function readZonePolicy(value: unknown): ZoneAccessPolicy {
  const result = zonePolicySchema.safeParse(value);
  if (!result.success) throw badRequest("Invalid Zone access policy.");
  return result.data as ZoneAccessPolicy;
}
export function readVenueAccess(value: unknown): VenueAccessState | undefined {
  if (value === undefined) return undefined; // New drafts acquire their ledger before admission.
  const result = stateSchema.safeParse(value);
  if (!result.success)
    throw conflict("This Venue's access record is invalid. Restore a valid saved copy before continuing.");
  return result.data as VenueAccessState;
}
export function defaultZonePolicy(venue: VillageVenue, zone: VillageVenueZone): ZoneAccessPolicy {
  const personal = zone.ownerId ? [zone.ownerId] : null;
  const managerIds = personal ?? (zone.controllerIds?.length ? zone.controllerIds : null);
  const mode = zone.kind === "personal" || zone.kind === "restricted" ? "permission-required" : "public";
  return {
    mode,
    managerIds,
    memberIds: personal ?? [],
    memberRoles: [],
    inviterIds: [],
    visitorHours: "always",
    accompanied: false,
  };
}
/** Initialize a new Venue before admitting it to saved authority. */
export function initializeVenueAccess(venue: VillageVenue): void {
  venue.access ??= {
    version: 1,
    revision: 0,
    managerIds: [],
    visitorHours: null,
    permissions: [],
    bans: [],
    exceptions: [],
    changes: [],
    visitDenials: [],
    receipts: {},
  };

  for (const zone of venue.zones ?? []) {
    if (zone.kind === "exterior") {
      if (!zone.name || zone.name === "Exterior") zone.name = "Entrance";
      zone.access = undefined;
      continue;
    }
    zone.access ??= defaultZonePolicy(venue, zone);
    zone.access.visitorHours = structuredClone(zoneVisitingHours(zone.access.visitorHours, venue.access.visitorHours));
  }
  venue.access.visitorHours = null;
  venue.destinations ??= {};
  for (const actor of [
    ...(venue.residentIds ?? []),
    ...(venue.occupancy.playerHome ? ["player"] : []),
    ...(venue.workerIds ?? []),
  ]) {
    const suitable = (venue.zones ?? []).filter(
      (zone) => zone.kind !== "exterior" && (!zone.ownerId || zone.ownerId === actor),
    );
    const home = suitable;
    const owned = home.filter((zone) => zone.ownerId === actor),
      shared = home.filter((zone) => !zone.ownerId);
    const homeChoices = shared.length ? shared : home,
      sleepChoices = owned.length ? owned : home;
    const work = suitable.filter((zone) => zone.kind !== "personal");
    venue.destinations[actor] ??= {};
    const resident = venue.residentIds?.includes(actor) || (actor === "player" && venue.occupancy.playerHome);
    if (resident && homeChoices.length === 1) venue.destinations[actor].home ??= homeChoices[0].id;
    if (resident && sleepChoices.length === 1) venue.destinations[actor].sleep ??= sleepChoices[0].id;
    if (venue.workerIds?.includes(actor) && work.length === 1) venue.destinations[actor].work ??= work[0].id;
  }
}
export function venueManagers(venue: VillageVenue): string[] {
  return venue.access ? (venue.access.managerIds.length ? venue.access.managerIds : ["player"]) : [];
}
/** Lodging lets a Visitor use a room. It does not make them a Venue or room controller. */
export function canAssignVenueControl(state: Pick<VillageState, "visitors">, personId: string): boolean {
  return !state.visitors?.some((visitor) => visitor.characterId === personId);
}

export function assertNewVenueControllers(state: VillageState, ids?: string[] | null, prior?: string[] | null) {
  if (ids?.some((id) => !prior?.includes(id) && !canAssignVenueControl(state, id)))
    throw badRequest("Visitors can stay as guests. Choose another person to manage the Venue or room.");
}

export function assertAccessManagerChoice(state: VillageState, venue: VillageVenue, command: AccessCommand) {
  if (command.action === "venue-policy" || command.action === "recover-managers" || command.action === "zone-policy") {
    const room = venue.zones?.find((row) => row.id === command.zoneId);
    assertNewVenueControllers(
      state,
      command.action === "zone-policy" ? command.policy.managerIds : command.managerIds,
      room ? room.access?.managerIds : venue.access?.managerIds,
    );
  }
}
function assignedZoneManagers(venue: VillageVenue, zone: VillageVenueZone): string[] {
  const sleepers = zone.kind === "personal" || zone.ownerId ? venueSleepers(venue, zone.id) : [];
  if (sleepers.length) return [...new Set([...sleepers, ...(zone.ownerId ? [zone.ownerId] : [])])];
  const assigned =
    zone.kind !== "personal" && !zone.ownerId
      ? [...new Set([...(venue.access?.managerIds ?? []), ...(zone.access?.managerIds ?? [])])]
      : (zone.access?.managerIds ?? venue.access?.managerIds ?? []);
  return assigned;
}
export function zoneManagers(venue: VillageVenue, zone: VillageVenueZone): string[] {
  const assigned = assignedZoneManagers(venue, zone);
  return assigned.length ? assigned : venue.access ? ["player"] : [];
}
export function managesAccess(venue: VillageVenue, zoneId: string | null, actor: string): boolean {
  if (zoneId === null) return venueManagers(venue).includes(actor);
  const zone = venue.zones?.find((row) => row.id === zoneId);
  return (
    !!zone &&
    zone.kind !== "exterior" &&
    (zoneManagers(venue, zone).includes(actor) || (!assignedZoneManagers(venue, zone).length && actor === "player"))
  );
}
export function mayInvite(venue: VillageVenue, zone: VillageVenueZone, actor: string): boolean {
  return (
    zone.kind !== "exterior" && (managesAccess(venue, zone.id, actor) || !!zone.access?.inviterIds.includes(actor))
  );
}
function validGrantIssuer(venue: VillageVenue, zone: VillageVenueZone, grant: VenueAccessState["permissions"][number]) {
  return (
    mayInvite(venue, zone, grant.issuerId) ||
    (grant.issuerId === "system" &&
      grant.id.startsWith("repair:") &&
      grant.duration === "standing" &&
      grant.sceneId === null &&
      grant.accompaniedBy === null &&
      !grant.outsideHours &&
      !grant.sourceLineIds.length)
  );
}
export function mayHostLodging(venue: VillageVenue, zone: VillageVenueZone, actor: string): boolean {
  const household = [...new Set([...(venue.residentIds ?? []), ...(venue.occupancy.playerHome ? ["player"] : [])])];
  return (
    household.length === 1 &&
    household[0] === actor &&
    (!zone.ownerId || zone.ownerId === actor) &&
    venue.destinations?.[actor]?.sleep !== zone.id &&
    !zone.access?.accompanied &&
    mayInvite(venue, zone, actor) &&
    zoneManagers(venue, zone).every((manager) => manager === actor)
  );
}
function members(venue: VillageVenue, zone: VillageVenueZone, at?: Date): string[] {
  const policy = zone.access;
  return [
    ...venueSleepers(venue, zone.id),
    ...(venue.access?.work ?? [])
      .filter(
        (work) =>
          work.accessZoneIds.includes(zone.id) &&
          !!at &&
          work.days.includes(days[at.getDay()]) &&
          at.getHours() * 60 + at.getMinutes() >= work.startMinute &&
          at.getHours() * 60 + at.getMinutes() < work.endMinute,
      )
      .map((work) => work.characterId),
    ...assignedZoneManagers(venue, zone),
    ...(policy?.memberIds ?? []),
    ...(policy?.memberRoles.includes("residents")
      ? [...(venue.residentIds ?? []), ...(venue.occupancy.playerHome ? ["player"] : [])]
      : []),
  ];
}
const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
export function withinVisitorHours(hours: VenueAccessState["visitorHours"], at: Date): boolean {
  if (hours === null) return true;
  if (!Number.isFinite(at.getTime())) return false;
  const today = days[at.getDay()],
    yesterday = days[(at.getDay() + 6) % 7],
    now = at.getHours() * 60 + at.getMinutes();
  return hours.some((row) => {
    const start = minutes(row.start),
      end = minutes(row.end);
    if (start === end) return row.days.includes(today); // Explicit all-day interval.
    return start < end
      ? row.days.includes(today) && now >= start && now < end
      : (row.days.includes(today) && now >= start) || (row.days.includes(yesterday) && now < end);
  });
}
function effectiveHours(venue: VillageVenue, zone: VillageVenueZone) {
  const hours = zone.access?.visitorHours;
  return hours === "inherit" ? (venue.access?.visitorHours ?? null) : Array.isArray(hours) ? hours : null;
}
function controlsHours(venue: VillageVenue, zone: VillageVenueZone, actor: string) {
  return managesAccess(venue, zone.id, actor);
}
function nextOpening(hours: NonNullable<VenueAccessState["visitorHours"]>, at: Date): string | undefined {
  const today = at.getDay();
  const now = at.getHours() * 60 + at.getMinutes();
  const openings = hours.flatMap(({ days: scheduled, start, end }) =>
    scheduled.map((day) => {
      const opens = start === end ? "00:00" : start;
      let offset = (days.indexOf(day as (typeof days)[number]) - today + 7) % 7;
      if (offset === 0 && minutes(opens) <= now) offset = 7;
      return { offset, start: opens, day };
    }),
  );
  const first = openings.sort((a, b) => a.offset - b.offset || a.start.localeCompare(b.start))[0];
  return first ? (first.offset ? `${first.day} ${first.start}` : first.start) : undefined;
}
/** Public visiting hours describe the schedule even when an individual has a separate grant. */
export function scheduledPublicHours(venue: VillageVenue, zone: VillageVenueZone, at: Date) {
  if (zone.kind === "exterior" || zone.access?.mode !== "public") return;
  const hours = effectiveHours(venue, zone);
  if (!hours) return;
  return withinVisitorHours(hours, at)
    ? { status: "open" as const }
    : { status: "closed" as const, nextOpening: nextOpening(hours, at) };
}
export type AccessContext = {
  environment?: import("../models/narrative-model.js").NarrativeState;
  at?: Date;
  sceneId?: string;
  positions?: Record<string, string>;
  /** Only deliberate entry may claim an invitation not yet bound to a Scene. */
  accepting?: boolean;
  permissionId?: string;
  /** Evaluate this specific escort offer even when membership gives the player independent entry. */
  escortGrant?: true;
  unavailable?: boolean;
};
/** Pure native access decision; invitations never mutate while evaluating. */
export function evaluateZoneAccess(
  venue: VillageVenue,
  zone: VillageVenueZone,
  actor: string,
  context: AccessContext = {},
): ZoneAccessDecision {
  const canManage = managesAccess(venue, zone.id, actor),
    canInvite = mayInvite(venue, zone, actor);
  const mode = zone.kind === "exterior" ? "unrestricted" : (zone.access?.mode ?? "permission-required");
  const result = (
    allowed: boolean,
    reason: ZoneAccessDecision["reason"],
    explanation: string,
    extra = {},
  ): ZoneAccessDecision => ({
    allowed,
    available: !context.unavailable,
    mode,
    reason,
    explanation,
    canManage,
    canInvite,
    ...extra,
  });
  if (zone.kind === "exterior")
    return { ...result(true, "entrance", "Entrance , Unrestricted, 24/7."), available: true };
  if (context.unavailable) return result(false, "unavailable", "This Zone is not physically available yet.");
  const ledger = venue.access,
    policy = zone.access;
  if (!ledger || !policy) return result(false, "permission-required", "This Zone needs a valid access policy.");
  if (
    ledger.visitDenials.some(
      (denial) => denial.sceneId === context.sceneId && denial.zoneId === zone.id && denial.visitorId === actor,
    )
  )
    return result(false, "refused", "Permission for this Zone was refused for the current visit.");
  const grants = ledger.permissions.filter(
    (grant) =>
      !grant.revoked &&
      (!context.permissionId || grant.id === context.permissionId) &&
      grant.zoneId === zone.id &&
      grant.visitorId === actor &&
      validGrantIssuer(venue, zone, grant) &&
      (grant.duration === "standing" ||
        (grant.duration === "lodging" &&
          Date.parse(grant.issuedAt) <= (context.at ?? new Date()).getTime() &&
          Date.parse(grant.expiresAt ?? "") > (context.at ?? new Date()).getTime() &&
          mayHostLodging(venue, zone, grant.issuerId)) ||
        (grant.duration === "visit" &&
          context.sceneId &&
          grant.excludedSceneId !== context.sceneId &&
          (grant.sceneId === context.sceneId || (context.accepting && grant.sceneId === null)))),
  );
  const bans = ledger.bans.filter(
    (ban) => ban.active && ban.visitorId === actor && (ban.zoneId === null || ban.zoneId === zone.id),
  );
  const permitted = grants.filter((grant) =>
    bans.every((ban) =>
      ledger.exceptions.some((exception) => exception.permissionId === grant.id && exception.banIds.includes(ban.id)),
    ),
  );
  if (bans.length && !permitted.length)
    return result(false, "banned", "Entry is prohibited. A manager of the ban's scope must approve an exception.");
  const member = members(venue, zone, context.at).includes(actor);
  const hours = effectiveHours(venue, zone);
  const open = withinVisitorHours(hours, context.at ?? new Date());
  // A ban exception supplies only its exact invitation; it does not restore general membership.
  const restricted = ordinaryUseRestricted(
    context.environment,
    (context.at ?? new Date()).toISOString(),
    venue.id,
    zone.id,
  );
  if (member && !context.escortGrant && !bans.length && (!restricted || canManage))
    return result(
      true,
      "member",
      restricted ? "Inspection and corrective work only." : "You have access as a designated member or Zone manager.",
    );
  const eligible = permitted.filter((grant) => open || grant.outsideHours);
  if (!open && !eligible.length)
    return result(
      false,
      "outside-hours",
      "Visitor hours are closed. An invitation needs explicit outside-hours approval.",
    );
  const escortPresent = (escort: string | null) => !!escort && context.positions?.[escort] === zone.id;
  for (const grant of eligible) {
    if (grant.duration === "lodging" && restricted) continue;
    const escort = grant.accompaniedBy ?? (policy.accompanied ? grant.issuerId : null);
    if (escort && !escortPresent(escort)) continue;
    return result(
      true,
      "invitation",
      grant.duration === "standing"
        ? "You have standing permission."
        : grant.duration === "lodging"
          ? "You are invited for an overnight stay."
          : "You are invited for this visit.",
      { permissionId: grant.id, ...(escort ? { accompaniedBy: escort } : {}) },
    );
  }
  if (!bans.length && policy.mode === "public" && !policy.accompanied)
    return restricted
      ? !assignedZoneManagers(venue, zone).length
        ? result(
            true,
            "public",
            "Ordinary use is restricted. Public access permits inspection and corrective work only.",
          )
        : result(
            false,
            "unavailable",
            "Ordinary use is restricted. A controller can authorize inspection or corrective work.",
          )
      : result(true, "public", "Public during visitor hours.");
  if (eligible.some((grant) => grant.accompaniedBy || policy.accompanied))
    return result(false, "accompaniment-required", "Your named escort must be here with you.");
  return result(false, "permission-required", "Permission is required for this Zone.");
}
/** Settlement is monotonic: losing invitation authority never resurrects an old grant. */
export function reconcileVenueAccess(venue: VillageVenue, knownActors?: string[]): void {
  if (!venue.access) return;
  const known = knownActors && new Set(knownActors);
  if (known) {
    venue.access.managerIds = venue.access.managerIds.filter((actor) => known.has(actor));
    for (const zone of venue.zones ?? [])
      if (zone.access) {
        if (zone.access.managerIds) zone.access.managerIds = zone.access.managerIds.filter((actor) => known.has(actor));
        zone.access.memberIds = zone.access.memberIds.filter((actor) => known.has(actor));
        zone.access.inviterIds = zone.access.inviterIds.filter((actor) => known.has(actor));
      }
    for (const ban of venue.access.bans) if (!known.has(ban.visitorId)) ban.active = false;
    venue.access.visitDenials = venue.access.visitDenials.filter((row) => known.has(row.visitorId));
  }
  for (const grant of venue.access.permissions) {
    const zone = venue.zones?.find((row) => row.id === grant.zoneId);
    if (
      !zone ||
      (known && !known.has(grant.visitorId)) ||
      !validGrantIssuer(venue, zone, grant) ||
      (grant.duration === "lodging" && !mayHostLodging(venue, zone, grant.issuerId))
    )
      grant.revoked = true;
  }
}
function workRequirements(
  venue: VillageVenue,
  characterId: string,
  terms: import("../../../shared/helpers/venue-work.js").VenueWork | null,
) {
  const previous = venue.access?.work?.find((row) => row.characterId === characterId);
  const scopes = [...new Set([...(terms?.accessZoneIds ?? []), ...(previous?.accessZoneIds ?? [])])];
  return [
    ...new Set([
      characterId,
      ...venueManagers(venue),
      ...scopes.flatMap((id) => {
        const target = venue.zones?.find((row) => row.id === id);
        return target ? zoneManagers(venue, target) : [];
      }),
    ]),
  ].sort();
}
function assertCurrentWorkOffer(venue: VillageVenue, offer: WorkOffer) {
  if (
    JSON.stringify(offer.previous) !==
      JSON.stringify(venue.access?.work?.find((row) => row.characterId === offer.characterId) ?? null) ||
    JSON.stringify(offer.requiredIds) !== JSON.stringify(workRequirements(venue, offer.characterId, offer.terms))
  )
    throw conflict("Work or visitor rules changed. Propose the current terms again.");
  if (offer.terms) validateVenueWork(venue, offer.terms);
}
/** Only propose answers that could take effect under the current workplace authority and schedule. */
export function currentWorkOffer(state: VillageState, venue: VillageVenue, offer: WorkOffer): boolean {
  const terms = offer.terms;
  if (!state.villagers.some((row) => row.characterId === offer.characterId)) return false;
  if (
    terms &&
    state.venues.some(
      (other) => other.id !== venue.id && other.access?.work?.some((shift) => workOverlap(terms, shift)),
    )
  )
    return false;
  try {
    assertCurrentWorkOffer(venue, offer);
    return true;
  } catch (error) {
    if (error instanceof VillagesRequestError) return false;
    throw error;
  }
}
export function applyAccessCommand(
  venue: VillageVenue,
  command: AccessCommand,
  actor: string,
  at: string,
  knownActors: string[],
  sourceLineIds: string[] = [],
  eligibleWorkers = knownActors.filter((id) => id !== "player"),
): void {
  const ledger = venue.access;
  if (!ledger) throw conflict("This Venue has no native access record.");
  const { expectedRevision: _revision, ...meaning } = command;
  const fingerprint = JSON.stringify({ actor, command: meaning });
  const previous = ledger.receipts[command.operationId];
  if (previous) {
    if (previous.fingerprint !== fingerprint)
      throw conflict("This operation ID was already used for a different access change.");
    if (previous.outcome === "rejected")
      throw conflict("This access change was already rejected; use a fresh proposal.");
    return;
  }
  if (command.expectedRevision !== ledger.revision)
    throw conflict("Access changed since you opened this panel. Reload before trying again.");
  const zone = venue.zones?.find((row) => row.id === command.zoneId);
  if (command.zoneId !== null && (!zone || zone.kind === "exterior"))
    throw badRequest("Entrance is always Unrestricted; choose another Zone.");
  const manager = managesAccess(venue, command.zoneId, actor);
  const forbidden = () => {
    throw new VillagesRequestError(403, "You do not manage access for this scope.");
  };
  const assertIds = (values: string[]) => {
    if (values.some((value) => !knownActors.includes(value)))
      throw badRequest("Choose people who belong to this Village.");
  };
  const protectsPrivateScopes = () =>
    command.zoneId === null &&
    (venue.zones ?? []).some(
      (room) =>
        (room.kind === "personal" || room.ownerId) &&
        venueSleepers(venue, room.id).length &&
        !managesAccess(venue, room.id, actor),
    );
  const protectsHome = (id: string) =>
    venue.residentIds?.includes(id) || (id === "player" && venue.occupancy.playerHome);
  switch (command.action) {
    case "work-propose": {
      if (command.zoneId !== null || (!manager && command.characterId !== actor && actor !== "player")) forbidden();
      assertIds([command.characterId]);
      if (!eligibleWorkers.includes(command.characterId)) throw badRequest("Choose a current Villager as the worker.");
      if (command.terms) {
        if (command.terms.characterId !== command.characterId)
          throw badRequest("The worker must match the arrangement.");
        validateVenueWork(venue, command.terms);
      }
      const requiredIds = workRequirements(venue, command.characterId, command.terms);
      ledger.workOffers = (ledger.workOffers ?? []).filter((row) => row.characterId !== command.characterId);
      ledger.workOffers.push({
        id: command.operationId,
        proposerId: actor,
        characterId: command.characterId,
        terms: command.terms,
        previous: ledger.work?.find((row) => row.characterId === command.characterId) ?? null,
        requiredIds,
        approvedIds: requiredIds.includes(actor) ? [actor] : [],
      });
      break;
    }
    case "work-decide": {
      const offer = ledger.workOffers?.find((row) => row.id === command.offerId);
      if (
        command.zoneId !== null ||
        !offer ||
        (!offer.requiredIds.includes(actor) && !(offer.proposerId === actor && !command.accept))
      )
        forbidden();
      if (!command.accept) {
        ledger.workOffers = ledger.workOffers!.filter((row) => row !== offer);
        break;
      }
      assertCurrentWorkOffer(venue, offer!);
      offer!.approvedIds = [...new Set([...offer!.approvedIds, actor])];
      break;
    }
    case "recover-managers": {
      const currentManagers = zone ? assignedZoneManagers(venue, zone) : ledger.managerIds;
      if (
        currentManagers.some((id) => knownActors.includes(id)) ||
        (zone ? !managesAccess(venue, null, actor) : actor !== "player")
      )
        forbidden();
      if (!command.managerIds.length) throw badRequest("Choose at least one person to change visitor rules.");
      assertIds(command.managerIds);
      if (zone) zone.access!.managerIds = command.managerIds;
      else ledger.managerIds = command.managerIds;
      break;
    }
    case "destinations": {
      if (command.zoneId !== null || (!manager && command.visitorId !== actor)) forbidden();
      assertIds([command.visitorId]);
      const currentSleep = venue.destinations?.[command.visitorId]?.sleep;
      if (command.sleep !== undefined && command.sleep !== currentSleep)
        throw conflict("Propose sleeping arrangements through Home.");
      const resident = [...(venue.residentIds ?? []), ...(venue.occupancy.playerHome ? ["player"] : [])].includes(
        command.visitorId,
      );
      for (const [role, destination] of Object.entries({
        home: command.home,
        sleep: command.sleep,
        work: command.work,
      })) {
        if (!destination) continue;
        const target = venue.zones?.find((row) => row.id === destination);
        if (
          !target ||
          target.kind === "exterior" ||
          (role !== "sleep" && target.ownerId && target.ownerId !== command.visitorId) ||
          (role === "work" ? !venue.workerIds?.includes(command.visitorId) : !resident)
        )
          throw badRequest("Choose a suitable Zone in this person's assigned home or workplace.");
      }
      venue.destinations ??= {};
      venue.destinations[command.visitorId] = { home: command.home, sleep: currentSleep, work: command.work };
      break;
    }
    case "refuse-entry":
    case "leave-now":
      if (!zone || !manager || !command.sceneId) forbidden();
      if (protectsHome(command.visitorId))
        throw conflict("Change this person’s Home arrangement to remove their home access.");
      assertIds([command.visitorId]);
      ledger.visitDenials = [
        ...ledger.visitDenials.filter(
          (row) => row.zoneId !== zone!.id || row.visitorId !== command.visitorId || row.sceneId !== command.sceneId,
        ),
        { zoneId: zone!.id, visitorId: command.visitorId, issuerId: actor, sceneId: command.sceneId! },
      ];
      break;
    case "venue-policy":
      if (command.zoneId !== null || !manager) forbidden();
      assertIds(command.managerIds);
      if (
        command.visitorHours !== undefined &&
        JSON.stringify(command.visitorHours) !== JSON.stringify(ledger.visitorHours)
      )
        throw badRequest("Set visiting hours for a specific Zone.");
      ledger.managerIds = command.managerIds;
      break;
    case "zone-policy":
      if (!zone || !manager) forbidden();
      assertIds([...(command.policy.managerIds ?? []), ...command.policy.memberIds, ...command.policy.inviterIds]);
      if (command.policy.managerIds?.length === 0)
        throw badRequest("Choose a person to change visitor rules or use Venue visitor rules.");
      zone!.access = {
        ...command.policy,
        visitorHours: structuredClone(zoneVisitingHours(command.policy.visitorHours, ledger.visitorHours)),
      };
      break;
    case "invite":
      if (!zone || !mayInvite(venue, zone, actor)) forbidden();
      assertIds([command.visitorId]);
      if (command.outsideHours && !controlsHours(venue, zone, actor)) forbidden();
      if (command.visitTiming === "this" && !command.sceneId) throw conflict("Open a Scene at this Venue first.");
      if (command.sceneId && command.visitTiming !== "next")
        ledger.visitDenials = ledger.visitDenials.filter(
          (denial) =>
            denial.zoneId !== zone!.id || denial.visitorId !== command.visitorId || denial.sceneId !== command.sceneId,
        );
      ledger.permissions.push({
        id: command.operationId,
        zoneId: zone!.id,
        visitorId: command.visitorId,
        issuerId: actor,
        duration: command.duration,
        sceneId: command.visitTiming === "next" ? null : (command.sceneId ?? null),
        ...(command.visitTiming === "next" && command.sceneId ? { excludedSceneId: command.sceneId } : {}),
        accompaniedBy: command.accompanied ? actor : null,
        outsideHours: command.outsideHours,
        revoked: false,
        issuedAt: at,
        sourceLineIds,
      });
      break;
    case "revoke": {
      const grant = ledger.permissions.find((row) => row.id === command.permissionId && row.zoneId === command.zoneId);
      if (!grant || (!manager && grant.issuerId !== actor)) forbidden();
      grant!.revoked = true;
      break;
    }
    case "ban":
      if (!manager || protectsPrivateScopes()) forbidden();
      if (protectsHome(command.visitorId))
        throw conflict("Change this person’s Home arrangement to remove their home access.");
      assertIds([command.visitorId]);
      if (command.visitorId === actor) throw badRequest("You cannot ban yourself from the scope you manage.");
      ledger.bans.push({
        id: command.operationId,
        zoneId: command.zoneId,
        visitorId: command.visitorId,
        issuerId: actor,
        active: true,
        issuedAt: at,
        sourceLineIds,
      });
      break;
    case "lift-ban": {
      const ban = ledger.bans.find((row) => row.id === command.banId && row.zoneId === command.zoneId);
      if (!manager || !ban) forbidden();
      ban!.active = false;
      break;
    }
    case "exception": {
      const grant = ledger.permissions.find((row) => row.id === command.permissionId && !row.revoked);
      if (!manager || !grant) forbidden();
      const bans = ledger.bans.filter((row) => command.banIds.includes(row.id));
      if (
        !command.banIds.length ||
        bans.length !== command.banIds.length ||
        bans.some(
          (row) =>
            !row.active ||
            row.zoneId !== command.zoneId ||
            row.visitorId !== grant!.visitorId ||
            (row.zoneId && row.zoneId !== grant!.zoneId),
        )
      )
        throw badRequest(
          "An exception must name current bans in this manager's scope and an invitation for the same visitor.",
        );
      ledger.exceptions.push({
        id: command.operationId,
        banIds: command.banIds,
        permissionId: grant!.id,
        issuerId: actor,
        issuedAt: at,
      });
      break;
    }
  }
  for (const offer of ledger.workOffers ?? []) {
    if (!offer.requiredIds.every((id) => offer.approvedIds.includes(id))) continue;
    ledger.work = (ledger.work ?? []).filter((row) => row.characterId !== offer.characterId);
    venue.workerIds = (venue.workerIds ?? []).filter((id) => id !== offer.characterId);
    if (offer.terms) {
      ledger.work.push(offer.terms);
      venue.workerIds.push(offer.characterId);
      venue.destinations ??= {};
      venue.destinations[offer.characterId] = { ...venue.destinations[offer.characterId], work: offer.terms.zoneId };
    } else if (venue.destinations?.[offer.characterId]) delete venue.destinations[offer.characterId].work;
    ledger.workOffers = ledger.workOffers!.filter((row) => row !== offer);
  }
  reconcileVenueAccess(venue);
  ledger.revision++;
  ledger.changes.push({
    id: command.operationId,
    revision: ledger.revision,
    actorId: actor,
    zoneId: command.zoneId,
    action: command.action,
    at,
    sourceLineIds,
  });
  ledger.receipts[command.operationId] = { fingerprint, revision: ledger.revision };
}
/** Atomic world claim is safe to repeat after a Scene commit fails. */
export function claimVisitPermission(venue: VillageVenue, permissionId: string | undefined, sceneId: string): void {
  const grant = venue.access?.permissions.find((row) => row.id === permissionId);
  if (!grant || grant.duration !== "visit") return;
  if (grant.revoked || grant.excludedSceneId === sceneId || (grant.sceneId && grant.sceneId !== sceneId))
    throw conflict("This invitation belongs to another visit.");
  grant.sceneId = sceneId;
}
export function projectVenueAccess(venue: VillageVenue, actor: string) {
  if (!venue.access) return undefined;
  const canManage = managesAccess(venue, null, actor);
  return {
    revision: venue.access.revision,
    canManage,
    runnerIds: venue.access.managerIds,
    work: (venue.access.work ?? []).filter((row) => canManage || row.characterId === actor),
    canRecover: actor === "player" && !venue.access.managerIds.length,
    ...(canManage
      ? {
          managerIds: venue.access.managerIds,
          visitorHours: venue.access.visitorHours,
          bans: venue.access.bans.filter((row) => row.zoneId === null),
          changes: venue.access.changes.filter(
            (row) => row.zoneId === null && row.action !== "work-propose" && row.action !== "work-decide",
          ),
          exceptionInvitations: venue.access.permissions
            .filter(
              (grant) =>
                !grant.revoked &&
                managesAccess(venue, grant.zoneId, actor) &&
                venue.access!.bans.some(
                  (ban) => ban.active && ban.zoneId === null && ban.visitorId === grant.visitorId,
                ),
            )
            .map(({ id, zoneId, visitorId, duration }) => ({ id, zoneId, visitorId, duration })),
        }
      : {}),
  };
}
export function projectZoneAccess(venue: VillageVenue, zone: VillageVenueZone, actor: string, context: AccessContext) {
  const decision = evaluateZoneAccess(venue, zone, actor, context);
  const { permissionId: _permission, accompaniedBy: _escort, ...safeDecision } = decision;
  safeDecision.canRecover =
    !assignedZoneManagers(venue, zone).length && managesAccess(venue, null, actor) && zone.kind !== "exterior";
  const hours = effectiveHours(venue, zone);
  const grant =
    venue.access?.permissions.find((row) => row.id === decision.permissionId) ??
    venue.access?.permissions.find(
      (row) =>
        !row.revoked &&
        row.zoneId === zone.id &&
        row.visitorId === actor &&
        (row.duration === "standing" || row.sceneId === null || row.sceneId === context.sceneId) &&
        mayInvite(venue, zone, row.issuerId),
    );
  return {
    decision: safeDecision,
    visitorHours:
      decision.mode === "public" || decision.canManage || decision.canInvite
        ? zoneVisitingHours(zone.access?.visitorHours, venue.access?.visitorHours)
        : undefined,
    ...(decision.mode === "public" || decision.canManage || decision.canInvite
      ? { visitorHours: zoneVisitingHours(zone.access?.visitorHours, venue.access?.visitorHours) }
      : {}),
    nextOpening:
      decision.reason === "outside-hours" && hours && context.at ? nextOpening(hours, context.at) : undefined,
    canAllowAfterHours: decision.canInvite && hours !== null && controlsHours(venue, zone, actor),
    ...(grant
      ? {
          invitation: {
            issuerId: grant.issuerId,
            duration: grant.duration,
            future:
              grant.duration === "visit" &&
              grant.sceneId === null &&
              (!context.sceneId ||
                context.sceneId === "next-visit-preview" ||
                grant.excludedSceneId === context.sceneId),
            accompanied: !!grant.accompaniedBy || !!zone.access?.accompanied,
            outsideHours: grant.outsideHours,
          },
        }
      : {}),
    ...(decision.canManage
      ? {
          policy: zone.access
            ? {
                ...zone.access,
                visitorHours: zoneVisitingHours(zone.access.visitorHours, venue.access?.visitorHours ?? null),
              }
            : undefined,
          permissions: venue.access?.permissions.filter((row) => row.zoneId === zone.id),
          bans: venue.access?.bans.filter((row) => row.zoneId === zone.id),
          changes: venue.access?.changes.filter((row) => row.zoneId === zone.id),
        }
      : decision.canInvite
        ? { permissions: venue.access?.permissions.filter((row) => row.zoneId === zone.id && row.issuerId === actor) }
        : {}),
  };
}
