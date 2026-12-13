import type { VenueRecordEvent, VenueScene } from "../models/scene-model.js";
import type { VillageState } from "../models/world.js";
import { findLocation } from "./places.js";
import { captureSceneAttendance, sameSceneRoutine } from "./scene-attendance.js";
import { MAX_ZONE_VILLAGERS } from "./venue-model.js";
import { contactPath, contactPosition } from "./venue-contact.js";
import { memoryHash } from "./memory-integrity.js";
import { z } from "zod";
import type { NarrationReadset } from "../models/narration-model.js";
import type { readNarrationReply } from "./narration-contract.js";
import { asRecord } from "./coerce.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { zoneClosed } from "./venue-zones.js";
import { evaluateZoneAccess, managesAccess, mayInvite, withinVisitorHours } from "./venue-access.js";
import type { SceneAccessDestination } from "../../../shared/contracts/village.js";
import { badGateway } from "./errors.js";
import type { VillageVenue } from "../models/world.js";

export function isPlayerVisitInvitation(value: unknown) {
  const { visitor, outcome } = asRecord(value);
  return (
    visitor === "player" &&
    (outcome === "invite-now" || outcome === "invite-later" || outcome === "invite-outside-hours")
  );
}

/** A new ordinary invitation cannot override a ban or open an unfinished Room. */
export function canOfferPlayerVisit(venue: VillageVenue, zoneId: string) {
  const zone = venue.zones?.find((row) => row.id === zoneId);
  return (
    !!zone &&
    !zone.closed &&
    !zoneClosed(zone) &&
    !venue.access?.bans.some(
      (ban) => ban.active && ban.visitorId === "player" && (ban.zoneId === null || ban.zoneId === zoneId),
    )
  );
}

export function accessOfferToken(scene: VenueScene, turn: VenueScene["submissions"][number]) {
  return memoryHash([
    scene.villageSeed,
    scene.continuity?.setupAt,
    scene.id,
    turn.episodeId,
    turn.invitation,
    turn.accessRequest,
  ]);
}

export function sceneAccessDestinations(
  state: Pick<VillageState, "venues" | "narrative"> & { worldPlaces?: VillageState["worldPlaces"] },
  scene: VenueScene,
  actorId: string,
  at: Date,
): SceneAccessDestination[] {
  if (
    scene.status !== "active" ||
    !scene.activeIds.includes(actorId) ||
    contactPosition(scene, actorId) !== scene.zoneId
  )
    return [];
  const known = Object.values(state.worldPlaces?.places ?? {})
    .filter((row) => !row.disabled && row.knownBy.includes("player"))
    .map((row) => row.location);
  return [...state.venues, ...known]
    .filter((venue, index, all) => all.findIndex(({ id }) => id === venue.id) === index)
    .flatMap((venue) =>
      (venue.zones ?? []).flatMap((zone) => {
        if (
          !zone.seen ||
          !zone.access ||
          zone.access.accompanied ||
          !mayInvite(venue, zone, actorId) ||
          !canOfferPlayerVisit(venue, zone.id)
        )
          return [];
        const access = evaluateZoneAccess(venue, zone, "player", {
          at,
          environment: state.narrative,
          ...(venue.id === scene.placeId && { sceneId: scene.id }),
        });
        if (access.allowed || !["permission-required", "refused", "outside-hours"].includes(access.reason)) return [];
        // Access by invitation still follows normal visitor hours. An always-public room needs no grant.
        if (access.reason === "refused" && !managesAccess(venue, zone.id, actorId)) return [];
        if (access.reason === "outside-hours" && zone.access.mode === "public") return [];
        const standing = venue.access?.permissions.some(
          (grant) =>
            !grant.revoked &&
            grant.visitorId === "player" &&
            grant.zoneId === zone.id &&
            grant.duration === "standing" &&
            (venue.zones ?? []).some(
              (candidate) => candidate.id === zone.id && mayInvite(venue, candidate, grant.issuerId),
            ),
        );
        return standing && access.reason !== "refused"
          ? []
          : [
              {
                venueId: venue.id,
                zoneId: zone.id,
                label: venue.name + " / " + zone.name,
                durations: (standing ? ["visit"] : ["visit", "standing"]) as SceneAccessDestination["durations"],
              },
            ];
      }),
    );
}

/** A new escorted invitation covers its Room; other declined Rooms on the way still apply. */
export function canEscortFromScene(
  state: VillageState,
  source: VenueScene,
  actor: string,
  targetVenue: string,
  targetZone: string,
  at: Date,
  newOffer = false,
) {
  if (!source.companyRefusals?.some((row) => row.actorId === actor)) return true;
  const origin = findLocation(state, source.placeId);
  if (!origin || !source.zoneId || contactPosition(source, actor) !== source.zoneId) return false;
  const local = targetVenue === origin.id;
  const to = local ? targetZone : "exterior";
  const policy = newOffer && local ? "offered-escort" : true;
  const live = {
    ...source,
    continuity: undefined,
    sceneAttendance: source.sceneAttendance && { ...source.sceneAttendance, layout: undefined },
  };
  return (
    !!contactPath(state, origin, source.zoneId, to, actor, source, at, false, policy) &&
    !!contactPath(state, origin, source.zoneId, to, actor, live, at, false, policy)
  );
}

/** Check the saved grant and its actual route before offering the Visit control. */
export function usableSceneVisit(
  state: VillageState,
  source: VenueScene,
  event: VenueRecordEvent,
  now: Date,
  byVenue = new Map<string, ReturnType<typeof captureSceneAttendance>>(),
) {
  const travel = event.travel;
  if (!travel || source.villageSeed !== state.seed) return false;
  const venue = findLocation(state, travel.venueId);
  const zone = venue?.zones?.find((room) => room.id === travel.zoneId);
  const discovery = state.worldPlaces.places[travel.venueId];
  const grant = venue?.access?.permissions.find(
    (row) =>
      row.id === travel.grantId &&
      row.zoneId === travel.zoneId &&
      row.visitorId === "player" &&
      (row.duration === "visit" || row.duration === "standing") &&
      !row.revoked &&
      row.sceneId === null,
  );
  if (
    !venue ||
    !zone ||
    !grant ||
    zone.closed ||
    zoneClosed(zone) ||
    (discovery && (!discovery.prepared || !discovery.knownBy.includes("player")))
  )
    return false;
  const at = new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const escort = grant.accompaniedBy ?? (zone.access?.accompanied ? grant.issuerId : null);
  if (escort && !canEscortFromScene(state, source, escort, venue.id, zone.id, at)) return false;
  const attendance = byVenue.get(venue.id) ?? captureSceneAttendance(state, venue.id, at);
  byVenue.set(venue.id, attendance);
  if (
    escort &&
    (contactPosition(source, escort) !== source.zoneId ||
      !sameSceneRoutine(state, source, escort, at) ||
      !contactPath(state, venue, "exterior", zone.id, escort, undefined, at) ||
      attendance.occupants.filter((row) => row.zoneId === zone.id && row.characterId !== escort).length >=
        MAX_ZONE_VILLAGERS)
  )
    return false;
  const id = "travel-" + memoryHash([source.id, event.id]).slice(0, 32);
  const arrival = {
    id,
    startedAt: at.toISOString(),
    zoneId: "exterior",
    sceneAttendance: attendance,
    accompanying: escort ? [{ characterId: escort, zoneId: zone.id }] : [],
  } as VenueScene;
  const positions = Object.fromEntries([
    ...attendance.occupants.map((row) => [row.characterId, row.zoneId]),
    ...arrival.accompanying!.map((row) => [row.characterId, row.zoneId]),
  ]);
  return (
    evaluateZoneAccess(venue, zone, "player", {
      sceneId: id,
      at,
      accepting: true,
      permissionId: grant.id,
      positions,
      environment: state.narrative,
    }).allowed && !!contactPath(state, venue, "exterior", zone.id, "player", arrival, at)
  );
}

export function sceneVisitOptions(
  access: NarrationReadset["access"],
  placeId: string,
  localIds: string[],
  localZoneIds: string[],
  calendar: NarrationReadset["calendar"] | undefined,
  venueFor: (id: string) => VillageVenue | undefined,
) {
  return access
    .flatMap(({ venueId, name, authorities }) =>
      authorities.flatMap(({ actorId, zones, venuePolicy }) =>
        actorId !== "player" && localIds.includes(actorId)
          ? zones
              .filter(
                (zone) =>
                  zone.invites &&
                  (venueId !== placeId || localZoneIds.includes(zone.id)) &&
                  (venueId !== placeId ||
                    zone.policy?.mode !== "public" ||
                    zone.policy.accompanied ||
                    Array.isArray(zone.policy.visitorHours) ||
                    (zone.policy.visitorHours === "inherit" && !!venuePolicy?.visitorHours)),
              )
              .flatMap(({ id, name: room, policy, manages }) => {
                const destination = venueFor(venueId);
                if (!destination || !canOfferPlayerVisit(destination, id)) return [];
                const localVenue = venueId === placeId ? destination : undefined;
                const current = localVenue?.zones?.find((zone) => zone.id === id);
                const hours = (current?.access ?? policy)?.visitorHours;
                const inherited = localVenue?.access?.visitorHours ?? venuePolicy?.visitorHours;
                const schedule = Array.isArray(hours) ? hours : hours === "inherit" ? inherited : null;
                const afterHours =
                  venueId === placeId &&
                  !!calendar &&
                  !!schedule &&
                  !withinVisitorHours(schedule, new ZonedDate(calendar.instant, calendar.timeZone));
                return afterHours && !manages
                  ? []
                  : [
                      {
                        venueId,
                        name,
                        actorId,
                        zoneId: id,
                        room,
                        ...(afterHours ? { afterHours: true as const } : {}),
                      },
                    ];
              })
          : [],
      ),
    )
    .sort((a, b) => Number(b.venueId === placeId) - Number(a.venueId === placeId))
    .slice(0, 12)
    .map((entry, index) => ({ option: index + 1, ...entry }));
}

const visitReply = z
  .object({
    option: z.number().int().min(1).max(12),
    segment: z.number().int().min(1).max(24),
    escort: z.boolean(),
  })
  .strict();

/** Bind the GM's explicit invitation to a supplied destination and its actual spoken line. */
export function sceneVisitCommand(
  reply: ReturnType<typeof readNarrationReply>,
  readset: NarrationReadset,
  value: unknown,
) {
  if (value === undefined) return undefined;
  const refuse = () => {
    if (readset.strictSceneReply && !readset.taggedSceneReply)
      throw badGateway("The invitation needs a listed option and its spoken line.");
    return undefined;
  };
  if (!readset.sceneVisitOptions) return refuse();
  if (!readset.strictSceneReply && reply.commands.some((row) => asRecord(row).type !== "npc.introduce"))
    return undefined;
  const tagged = readset.taggedSceneReply ? asRecord(value) : undefined;
  const parsed = visitReply.safeParse(
    tagged && typeof tagged.segment === "string"
      ? { ...tagged, segment: reply.segments.findIndex((line) => line.id === tagged.segment) + 1 }
      : value,
  );
  if (!parsed.success) return refuse();
  const choice = readset.sceneVisitOptions[parsed.data.option - 1];
  const line = reply.segments[parsed.data.segment - 1];
  if (
    !choice ||
    line?.kind !== "dialogue" ||
    line.speakerId !== choice.actorId ||
    line.presentation === "aside" ||
    (line.delivery === "whisper" && line.targetId !== "player")
  )
    return refuse();
  if (
    reply.commands.some((value) => {
      const command = asRecord(value);
      return (
        (command.type === "access.decide" || command.type === "permission.grant") &&
        command.by === choice.actorId &&
        command.at === line.id
      );
    })
  )
    return refuse();
  const ids = new Set([...reply.keep, ...reply.commands].map((row) => asRecord(row).id));
  let id = "scene-visit";
  for (let index = 1; ids.has(id); index++) id = "scene-visit-" + index;
  return numberedVisitCommand(choice, readset.source.scene.placeId, id, line.id, parsed.data.escort);
}

export function numberedVisitCommand(
  choice: NonNullable<NarrationReadset["sceneVisitOptions"]>[number],
  placeId: string,
  id: string,
  segment: string,
  escort: boolean,
  gesture = false,
) {
  return {
    id,
    type: "access.decide",
    at: segment,
    source: [{ segment, ...(gesture ? { perceive: { kind: "seen", by: ["player"] } } : {}) }],
    by: choice.actorId,
    venue: choice.venueId,
    zone: choice.zoneId,
    decision: {
      outcome: choice.afterHours ? "invite-outside-hours" : choice.venueId === placeId ? "invite-now" : "invite-later",
      visitor: "player",
      accompanies: escort,
    },
  };
}
