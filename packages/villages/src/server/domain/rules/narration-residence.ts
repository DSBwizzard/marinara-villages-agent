import { arrangementHomeTerms, arrangementPerson } from "./arrangement-terms.js";
import { venueSleepers } from "./venue-model.js";
import { venueManagers, zoneManagers } from "./venue-access.js";
import { narrationWitnesses } from "./narration-sources.js";
import { z } from "zod";
import type { VillageState, VillageVenue, VillageVenueZone } from "../models/world.js";
import type { NarrationReadset } from "../models/narration-model.js";
import type { ContinuityEvidence } from "../models/continuity-model.js";
import type { AcceptedEpisode } from "../models/episode-model.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { venueZones, zoneClosed } from "./venue-zones.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { requestResidenceMove, decideResidenceMove } from "./residence-move.js";
import { assertResidenceAgreement, householdIds, matchesResidenceCapture } from "./residence-agreement.js";

/** Native requests and availability only; remote room contents never enter the prompt. */
function playerSpareRoom(venue: VillageVenue, zone: VillageVenueZone) {
  return (
    zone.kind === "personal" &&
    !venueSleepers(venue, zone.id).length &&
    (!zone.ownerId || zone.ownerId === "player") &&
    (zone.ownerId === "player" || (venue.occupancy.playerHome && zoneManagers(venue, zone).includes("player")))
  );
}
function bedroomSpeakers(venue: VillageVenue, zone: VillageVenueZone) {
  if (zone.kind !== "personal") return zoneManagers(venue, zone);
  const spare = playerSpareRoom(venue, zone);
  return [
    ...new Set([
      ...(zone.ownerId ? [zone.ownerId] : []),
      ...venueSleepers(venue, zone.id),
      ...(zone.access?.managerIds ?? []),
      ...(spare ? ["player"] : []),
    ]),
  ].filter((id) => id !== "player" || spare);
}
export function narrationResidenceContext(state: VillageState, actors: string[], at: string) {
  return {
    homes: state.venues
      .map((venue) => ({
        id: venue.id,
        name: venue.name,
        householdIds: householdIds(venue),
        managerIds: [...venueManagers(venue)],
        sleepZones: venueZones(venue)
          .filter(
            (zone) =>
              zone.kind !== "exterior" &&
              !zoneClosed(zone) &&
              (zone.kind !== "personal" || bedroomSpeakers(venue, zone).some((id) => actors.includes(id))),
          )
          .map((zone) => ({ id: zone.id, name: zone.name, kind: zone.kind, managerIds: bedroomSpeakers(venue, zone) })),
        fingerprint: memoryHash([
          householdIds(venue).map((id) => [id, venue.destinations?.[id]?.sleep]),
          venueManagers(venue),
          venue.access?.bans,
          venue.access?.permissions,
          venue.access?.exceptions,
          venue.access?.visitorHours,
          venue.access?.work,
          venue.access?.visitDenials,
          venue.workerIds,
          venueZones(venue).map((z) => [z.id, z.kind, z.ownerId, z.connectedTo, z.closed, zoneClosed(z), z.access]),
        ]),
      }))
      .filter((home) => home.sleepZones.length),
    requests: state.residences
      .filter(
        (move) =>
          move.agreement &&
          ["pending", "moving"].includes(move.status) &&
          (actors.includes(move.characterId) || move.agreement.requiredIds.some((id) => actors.includes(id))),
      )
      .filter((move) => {
        if (move.status === "moving") return true;
        if (move.holdReason) return false;
        try {
          assertResidenceAgreement(state, move, false, at);
          return true;
        } catch {
          return false;
        }
      })
      .map((move) => ({
        person: move.characterId,
        venue: move.proposedVenueId,
        status: move.status,
        requestId: move.agreement!.requestId,
        scope: move.agreement!.scope,
        requiredIds: [...move.agreement!.requiredIds],
        approvals: { ...move.agreement!.approvals },
        householdIds: [...move.agreement!.householdIds],
        sleepZone: (() => {
          const zone = state.venues
            .find((venue) => venue.id === move.proposedVenueId)
            ?.zones?.find((zone) => zone.id === move.agreement!.sleepZoneId);
          return zone ? { id: zone.id, name: zone.name, kind: zone.kind } : null;
        })(),
        fingerprint: memoryHash(move),
      })),
  };
}
const id = z.string().min(1).max(200),
  ids = z.array(id).max(100),
  digest = z.string().regex(/^[a-f0-9]{64}$/);
const sleepZoneSchema = z
  .object({ id, name: z.string().max(200), kind: z.enum(["public", "personal", "restricted"]) })
  .strict();
export const narrationResidenceContextSchema = z
  .object({
    homes: z
      .array(
        z
          .object({
            id,
            name: z.string().max(200),
            householdIds: ids,
            managerIds: ids,
            fingerprint: digest,
            sleepZones: z.array(sleepZoneSchema.extend({ managerIds: ids.nullable().optional() }).strict()).max(256),
          })
          .strict(),
      )
      .max(256),
    requests: z
      .array(
        z
          .object({
            person: id,
            venue: id,
            status: z.enum(["pending", "moving"]),
            requestId: id,
            scope: id,
            requiredIds: ids,
            approvals: z.record(id, z.boolean()),
            householdIds: ids,
            sleepZone: sleepZoneSchema.nullable(),
            fingerprint: digest,
          })
          .strict(),
      )
      .max(256),
  })
  .strict();
export function narrationResidencePrompt(
  context: ReturnType<typeof narrationResidenceContext>,
  commands = true,
  includeHomeAuthorities = true,
) {
  if (!context.homes.length && !context.requests.length) return "";
  return (
    "Native housing requests (not room descriptions or character knowledge): " +
    JSON.stringify({
      homes: context.homes.map(({ id, name, sleepZones, householdIds, managerIds }) => ({
        id,
        name,
        sleepZones: sleepZones.map(({ id, name, kind, managerIds }) => ({
          id,
          name,
          kind,
          ...(includeHomeAuthorities && { managerIds }),
        })),
        ...(includeHomeAuthorities && { householdIds, managerIds }),
      })),
      requests: context.requests.map(({ person, venue, requiredIds, approvals, status, sleepZone, householdIds }) => ({
        person,
        venue,
        requiredIds,
        approvals,
        status,
        sleepZone: sleepZone ? { id: sleepZone.id, name: sleepZone.name, kind: sleepZone.kind } : null,
        householdIds,
      })),
    }) +
    ". Each required person decides their own participation. A request alone does not move anyone." +
    (commands
      ? " Choose the exact supplied sleeping Zone and mover. Each resident can request their own room or offer one in their home. The player confirms their own decision in the Scene."
      : "")
  );
}
type Request =
  | { type: "residence.request"; by: string; person?: string; venue: string; zone?: string }
  | { type: "residence.decide"; by: string; person: string; venue: string; approved: boolean };
export function applyNarrationResidence(
  state: VillageState,
  before: VillageState,
  command: Request,
  readset: Pick<NarrationReadset, "calendar" | "residence" | "explicitSceneEvidence"> & {
    source: Pick<NarrationReadset["source"], "actors">;
  },
  sources: ContinuityEvidence[],
  receiptId: string,
  at: string,
  dependencies: AcceptedEpisode["commandReceipts"],
): AcceptedEpisode["commandReceipts"][number] {
  memoryRequire(
    sources.every((source) => source.perceptions.some((row) => row.channel === "words" && row.actorId !== command.by)),
    "the native request or decision must actually be communicated",
  );
  memoryRequire(
    !readset.explicitSceneEvidence || command.type !== "residence.decide" || command.by !== "player",
    "confirm the player's residence decision in the Scene",
  );
  const now = new ZonedDate(at, readset.calendar.timeZone),
    witnesses = narrationWitnesses(sources);
  const snapshot = readset.residence,
    current = narrationResidenceContext(
      before,
      readset.source.actors.map((actor) => actor.id),
      at,
    );
  function matchesHome(home: (typeof snapshot.homes)[number]) {
    if (home.fingerprint === current.homes.find((row) => row.id === home.id)?.fingerprint) return true;
    const venue = before.venues.find((v) => v.id === home.id);
    return (
      !!venue &&
      home.fingerprint === memoryHash([venue, before.residences.filter((row) => row.proposedVenueId === home.id)])
    );
  }
  let statement: string;
  const venue = state.venues.find((v) => v.id === command.venue);
  memoryRequire(venue, "the proposed home must exist");
  if (command.type === "residence.request") {
    const home = snapshot.homes.find((home) => home.id === command.venue);
    memoryRequire(home && matchesHome(home), "the supplied Residence availability changed");
    const person = command.person ?? command.by;
    const playerOffer = sources.find(
      (proof) =>
        proof.actorId === "player" &&
        proof.kind === "speech" &&
        proof.unitId === "input" &&
        proof.perceptions.some((listener) => listener.actorId === command.by && listener.channel === "words"),
    );
    const shared = home.sleepZones.filter((room) => room.kind !== "personal");
    const bedroom = command.zone
      ? home.sleepZones.find((zone) => zone.id === command.zone)
      : shared.length === 1
        ? shared[0]
        : undefined;
    const liveRoom = bedroom && venueZones(venue).find((zone) => zone.id === bedroom.id);
    memoryRequire(
      bedroom &&
        liveRoom &&
        (bedroom.kind !== "personal" ||
          bedroom.managerIds?.includes(command.by) ||
          (playerOffer &&
            person === command.by &&
            bedroom.managerIds?.includes("player") &&
            playerSpareRoom(venue, liveRoom))) &&
        (!readset.explicitSceneEvidence || command.by !== "player") &&
        (person === command.by ||
          home.householdIds.includes(command.by) ||
          home.managerIds.includes(command.by) ||
          bedroom.managerIds?.includes(command.by)),
      "the resident must propose a specific available bedroom for themselves or their household",
    );
    statement = " proposed " + arrangementHomeTerms(venue, arrangementPerson(state, person), bedroom.id) + ".";
    requestResidenceMove(
      state,
      person,
      command.venue,
      command.by === "player" ? "player" : "villager",
      bedroom.id,
      receiptId,
      now,
      command.by,
    );
  } else {
    let move = snapshot.requests.find((move) => move.person === command.person && move.venue === command.venue);
    if (move) {
      const live = before.residences.find(
        (row) => row.characterId === command.person && row.proposedVenueId === command.venue,
      );
      memoryRequire(
        move.sleepZone && live && matchesResidenceCapture(before, live, move),
        "the exact current move request was not supplied",
      );
    } else {
      const pending = state.residences.find(
        (row) => row.characterId === command.person && row.proposedVenueId === command.venue,
      );
      const request = dependencies.find(
        (receipt) =>
          receipt.kind === "residence" &&
          receipt.targetId === command.person &&
          receipt.id === pending?.agreement?.requestId &&
          receipt.witnesses.includes(command.by),
      );
      const home = snapshot.homes.find((home) => home.id === command.venue);
      memoryRequire(
        request &&
          pending?.agreement &&
          home &&
          matchesHome(home) &&
          home.sleepZones.some((zone) => zone.id === pending.agreement!.sleepZoneId),
        "a same-response agreement needs the earlier witnessed request and its supplied exact shared-home terms",
      );
      move = narrationResidenceContext(
        state,
        readset.source.actors.map((actor) => actor.id),
        at,
      ).requests.find((move) => move.person === command.person);
    }
    memoryRequire(move, "the exact current move request is unavailable");
    statement = command.approved ? " agreed to the move." : " declined the move.";
    decideResidenceMove(
      state,
      command.person,
      command.approved,
      command.by === "player" ? "player" : "villager",
      command.by,
      move.scope,
      now,
    );
  }
  return {
    id: receiptId,
    kind: "residence",
    targetId: command.type === "residence.request" ? (command.person ?? command.by) : command.person,
    revision: 0,
    text: arrangementPerson(state, command.by) + statement,
    witnesses,
  };
}
