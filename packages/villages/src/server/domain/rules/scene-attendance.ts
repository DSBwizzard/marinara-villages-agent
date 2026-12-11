import { historyReviewed, foundingHistoryReady } from "./starting-history.js";
import { findLocation, findNpc } from "./places.js";
import { captureSceneLayout } from "./scene-layout.js";
import type { SceneAttendance, VenueScene } from "../models/scene-model.js";
import type { VillageState, VillageVenue, VillagePlaceView } from "../models/world.js";
import { agendaAt } from "./agenda-plan.js";
import { agendaBlocksFor, agendaDateKey, agendaPersonalPlansPending } from "./agenda-week.js";
import { calendarAt, calendarDate, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { activeOuting, positionUntil, routineIdentity } from "./outing-presence.js";
import { evaluateZoneAccess } from "./venue-access.js";
import { contactNeighborIds } from "../../../shared/helpers/zone-contact.js";
import {
  contactPath,
  contactPosition,
  physicalVenuePath,
  physicallyUsableZone,
  sceneAccessContext,
} from "./venue-contact.js";
import { sceneAccessState, sceneLayoutVenue } from "./scene-layout.js";
import { MAX_ZONE_VILLAGERS } from "./venue-model.js";
import { conflict } from "./errors.js";
import { openingPlayspace } from "./opening-playspace.js";
import { gatheringCast, matchesOpeningGathering } from "./opening-gathering.js";
import { venueResidentIds } from "./venue-model.js";
import { chooseAgendaZone, resolveVenueZone, zoneClosed } from "./venue-zones.js";
import { deriveVillageMoment } from "./village-clock.js";
import { villagePresence } from "./village-projections.js";
import { findCardCharacter, sameVisitorPhase, visitorPosition } from "./visitors.js";

export function sameSceneRoutine(village: VillageState, scene: VenueScene, actorId: string, now: Date): boolean {
  const resident = village.villagers.find((row) => row.characterId === actorId);
  if (!resident)
    return sameVisitorPhase(village, actorId, new Date(scene.sceneAttendance?.capturedAt ?? scene.startedAt), now);
  const previous = scene.continuity?.facts.villagers.find((row) => row.characterId === actorId) ?? resident;
  const timeZone = village.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const before = new ZonedDate(scene.sceneAttendance?.capturedAt ?? scene.startedAt, timeZone);
  const after = new ZonedDate(now, timeZone);
  const minute = (at: Date) => at.getHours() * 60 + at.getMinutes();
  const block = (person: typeof resident, at: Date) => agendaAt(person.agenda, minute(at), at);
  if (
    after < before ||
    previous.incarnation !== resident.incarnation ||
    routineIdentity(block(previous, before)) !== routineIdentity(block(resident, before))
  )
    return false;
  if (!resident.agenda) return true;
  let start = before;
  const lastDay = agendaDateKey(after);
  while (agendaDateKey(start) !== lastDay) {
    if (positionUntil(resident, start) < 1440) return false;
    const nextDay = new ZonedDate(
      calendarDate(start, start.getFullYear(), start.getMonth(), start.getDate() + 1),
      timeZone,
    );
    const lastBeforeMidnight = new ZonedDate(nextDay.getTime() - 1, timeZone);
    // A repeated local hour may have already crossed an attendance boundary.
    if (
      nextDay <= start ||
      start.getTimezoneOffset() !== lastBeforeMidnight.getTimezoneOffset() ||
      routineIdentity(block(resident, lastBeforeMidnight)) !== routineIdentity(block(resident, nextDay))
    )
      return false;
    start = nextDay;
  }
  return (
    start.getTimezoneOffset() === after.getTimezoneOffset() &&
    minute(after) >= minute(start) &&
    minute(after) < positionUntil(resident, start)
  );
}

/** Do not invent an NPC encounter in a resident's scheduled Zone while evidenced movement puts them elsewhere. */
export function liveSceneEncounterConflicts(village: VillageState, scene: VenueScene | null, now: Date): Set<string> {
  if (!scene || scene.status === "closed" || scene.villageSeed !== village.seed) return new Set();
  const at = new ZonedDate(now, village.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const scheduled = villagePresence(village, at.getHours() * 60 + at.getMinutes(), at);
  const positions = sceneAccessContext(scene).positions ?? {};
  const moved = village.villagers
    .filter((row) => {
      const trip = scene.departedIds?.includes(row.characterId) && activeOuting(village, row, now);
      if (trip && trip.venue.id !== scene.placeId) return false;
      return (
        Object.hasOwn(positions, row.characterId) ||
        (scheduled.get(row.characterId)?.id === scene.placeId &&
          scene.continuity?.facts.villagers.some((saved) => saved.characterId === row.characterId))
      );
    })
    .map((row) => row.characterId);
  return new Set(
    moved.filter(
      (id) =>
        sameSceneRoutine(village, scene, id, now) &&
        (!positions[id] || scheduled.get(id)?.id !== scene.placeId || scheduled.get(id)?.zoneId !== positions[id]),
    ),
  );
}

export function captureSceneAttendance(
  village: VillageState,
  placeId: string,
  now: Date,
  positions?: ReadonlyMap<string, VillagePlaceView>,
): SceneAttendance {
  const venue = findLocation(village, placeId)!;
  const moment = deriveVillageMoment({
    foundedAt: village.foundedAt,
    environment: village.narrative,
    seed: village.seed,
    timeZone: village.timeZone || undefined,
    now,
  });
  const presence = villagePresence(village, moment.minuteOfDay, now, positions);
  const visitor = visitorPosition(village, now, presence, positions);
  const foundersReady = foundingHistoryReady(village);
  return {
    layout: captureSceneLayout(venue),
    capturedAt: now.toISOString(),
    occupants: [
      ...village.villagers.flatMap((villager) => {
        const position = presence.get(villager.characterId);
        if (position?.id !== placeId || (foundersReady && !historyReviewed(village.startingHistory, villager)))
          return [];
        const block = agendaAt(villager.agenda, moment.minuteOfDay, now);
        const zone =
          resolveVenueZone(venue, position.zoneId ?? "") ??
          chooseAgendaZone(venue, villager.characterId, block, block?.zoneId, village, {
            at: now,
          });
        return [
          {
            characterId: villager.characterId,
            name: villager.cardSnapshot.name,
            doing:
              (block?.zoneId && block.zoneId !== zone.id) || (block?.venueId && block.venueId !== venue.id)
                ? "Taking care of their own affairs"
                : (block?.activity ?? ""),
            zoneId: zone.id,
          },
        ];
      }),
      ...(visitor?.venueId === placeId && historyReviewed(village.startingHistory, visitor.person)
        ? [
            {
              characterId: visitor.person.characterId,
              name: visitor.person.cardSnapshot.name,
              doing: visitor.sleeping ? "Turning in for the night" : "Visiting",
              zoneId: visitor.zoneId,
            },
          ]
        : []),
    ],
  };
}
export function sceneZoneOccupants(session: VenueScene, venue: VillageVenue, zoneId: string) {
  const positions = (session.accompanying ?? []).filter((entry) => {
    const destination = resolveVenueZone(venue, entry.zoneId);
    return !!destination; // Captured positions change only through recorded movement.
  });
  const accompanying = positions.filter((entry) => entry.zoneId === zoneId).map((entry) => entry.characterId);
  return (session.sceneAttendance?.occupants ?? []).filter(
    (person) =>
      (person.zoneId === zoneId || accompanying.includes(person.characterId)) &&
      !session.departedIds?.includes(person.characterId) &&
      !positions.some((entry) => entry.characterId === person.characterId && entry.zoneId !== zoneId),
  );
}

export function projectLiveAttendance(village: VillageState, scene: VenueScene, venue: VillageVenue, now: Date) {
  const foundingRoster =
    matchesOpeningGathering(village, scene) &&
    !scene.submissions.some((turn) => turn.id !== "greeting" && turn.acceptance.status === "applied")
      ? village.opening!.residentIds
      : [];
  const gatheringIds = foundingRoster.filter((id) => {
    const resident = village.villagers.find((person) => person.characterId === id);
    const admitted = scene.continuity?.facts.villagers.find((person) => person.characterId === id);
    return (
      resident &&
      Date.parse(resident.addedAt || scene.startedAt) <= Date.parse(scene.startedAt) &&
      (!admitted || admitted.incarnation === resident.incarnation)
    );
  });
  const sameRoutine = (id: string) => {
    const arrival = scene.arrival?.outing?.party[id];
    if (arrival) {
      const resident = village.villagers.find((row) => row.characterId === id);
      const trip = resident && activeOuting(village, resident, now);
      if (!trip || trip.row.from !== arrival.from || trip.venue.id !== scene.placeId) return false;
    }
    return (
      (!foundingRoster.includes(id) || gatheringIds.includes(id)) &&
      (!!findNpc(village, id) || sameSceneRoutine(village, scene, id, now))
    );
  };
  const continuing = (scene.accompanying ?? []).filter((row) => sameRoutine(row.characterId));
  const positions = new Map(
    continuing.flatMap((row) => {
      const zone = resolveVenueZone(venue, row.zoneId);
      return zone
        ? [
            [
              row.characterId,
              {
                id: venue.id,
                name: venue.name,
                kind: "venue" as const,
                zoneId: zone.id,
                zoneName: zone.name,
                image: zone.image,
              },
            ] as const,
          ]
        : [];
    }),
  );
  const attendance = captureSceneAttendance(village, venue.id, now, positions);
  // Capacity can displace a companion. NPCs and founders retain the original admission below.
  const accompanying = continuing.filter(({ characterId, zoneId }) => {
    if (!positions.has(characterId) || scene.departedIds?.includes(characterId)) return false;
    if (findNpc(village, characterId) || gatheringIds.includes(characterId))
      return scene.sceneAttendance?.occupants.some((row) => row.characterId === characterId);
    return attendance.occupants.some((row) => row.characterId === characterId && row.zoneId === zoneId);
  });
  // During an unprepared week a free interval can continue at the last witnessed place.
  // A fixed activity between captures ends that evidence even when the resident is free again.
  const after = new ZonedDate(now, village.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const before = new ZonedDate(scene.sceneAttendance?.capturedAt ?? scene.startedAt, after.zone);
  const nextDay = calendarDate(before, before.getFullYear(), before.getMonth(), before.getDate() + 1);
  const today = agendaDateKey(after);
  const recent =
    before <= after &&
    before.getTimezoneOffset() === after.getTimezoneOffset() &&
    (agendaDateKey(before) === today || agendaDateKey(nextDay) === today);
  const candidates: SceneAttendance["occupants"] = [];
  for (const old of recent && !foundingRoster.length ? (scene.sceneAttendance?.occupants ?? []) : []) {
    const resident = village.villagers.find((person) => person.characterId === old.characterId);
    const agenda = resident?.agenda;
    if (
      !resident ||
      !agenda ||
      !agendaPersonalPlansPending(agenda, today) ||
      positions.has(old.characterId) ||
      scene.departedIds?.includes(old.characterId) ||
      activeOuting(village, resident, now) ||
      !scene.continuity?.facts.villagers.some(
        (person) => person.characterId === old.characterId && person.incarnation === resident.incarnation,
      )
    )
      continue;
    const freeThrough = (day: Date, start: number, end: number) =>
      agendaBlocksFor(agenda, day)
        .filter((row) => row.endMinute > start && row.startMinute <= end)
        .every(
          (row) =>
            row.purpose === "unplanned" &&
            row.flexible &&
            !row.venueId &&
            !row.zoneId &&
            !row.essential &&
            !row.commitmentId &&
            !row.restKind,
        );
    const firstMinute = before.getHours() * 60 + before.getMinutes(),
      lastMinute = after.getHours() * 60 + after.getMinutes();
    if (
      agendaDateKey(before) === today
        ? !freeThrough(after, firstMinute, lastMinute)
        : !freeThrough(before, firstMinute, 1439) || !freeThrough(after, 0, lastMinute)
    )
      continue;
    candidates.push({ ...old, name: resident.cardSnapshot.name, doing: "Taking care of their own affairs" });
  }
  // A restored escort can make a waiting guest eligible in the same room.
  let admitted = true;
  while (admitted && candidates.length) {
    admitted = false;
    for (const old of [...candidates]) {
      const zone = resolveVenueZone(venue, old.zoneId);
      if (
        !zone ||
        !physicallyUsableZone(village, venue, zone, now) ||
        !evaluateZoneAccess(venue, zone, old.characterId, {
          ...sceneAccessContext({ ...scene, sceneAttendance: attendance, accompanying }, after),
          environment: village.narrative,
        }).allowed ||
        attendance.occupants.filter(
          (row) => row.zoneId === zone.id && row.characterId !== old.characterId && !findNpc(village, row.characterId),
        ).length >= MAX_ZONE_VILLAGERS
      )
        continue;
      attendance.occupants = attendance.occupants.filter((row) => row.characterId !== old.characterId);
      attendance.occupants.push(old);
      candidates.splice(candidates.indexOf(old), 1);
      admitted = true;
    }
  }
  const zoneId = scene.zoneId;
  if (
    scene.status === "opening" &&
    zoneId &&
    !scene.submissions.length &&
    gatheringIds.length &&
    openingPlayspace(village, gatheringIds, now).some((row) => row.venueId === venue.id && row.zoneIds.includes(zoneId))
  ) {
    // An unstarted gathering admits its own cast, including saves whose routine refresh already displaced it.
    attendance.occupants = gatheringCast(village, zoneId).filter(
      (person) => gatheringIds.includes(person.characterId) && !scene.departedIds?.includes(person.characterId),
    );
  } else {
    // Keep the admitted positions until the first reply or an actual Agenda transition.
    if (foundingRoster.length)
      attendance.occupants = attendance.occupants.filter(
        (person) => gatheringIds.includes(person.characterId) && !sameRoutine(person.characterId),
      );
    attendance.occupants.push(
      ...(scene.sceneAttendance?.occupants ?? []).filter(
        (person) =>
          !scene.departedIds?.includes(person.characterId) &&
          (!!findNpc(village, person.characterId) ||
            (gatheringIds.includes(person.characterId) && sameRoutine(person.characterId))),
      ),
    );
  }
  const departedIds = (scene.departedIds ?? []).filter(sameRoutine);
  const projected = { sceneAttendance: attendance, accompanying, departedIds };
  const doorwayContacts = (scene.doorwayContacts ?? []).filter((contact) => {
    const id = contact.characterId;
    if (
      contact.playerZoneId !== scene.zoneId ||
      contactPosition(scene, id) !== contact.characterZoneId ||
      contactPosition(projected, id) !== contact.characterZoneId ||
      !contactNeighborIds(attendance.layout ?? [], contact.playerZoneId).includes(contact.characterZoneId)
    )
      return false;
    const past = scene.continuity?.facts && findCardCharacter(scene.continuity.facts, id);
    const current = findCardCharacter(village, id);
    if ((past || current) && (!past || !current || past.incarnation !== current.incarnation)) return false;
    if (sameRoutine(id)) return true;
    const resident = village.villagers.find((person) => person.characterId === id);
    if (!resident?.agenda) return false;
    // Both endpoints can match after a resident left and returned. Check intervening activities too.
    const zone = village.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const before = new ZonedDate(scene.sceneAttendance?.capturedAt ?? scene.startedAt, zone),
      after = new ZonedDate(now, zone);
    const day = agendaDateKey(before),
      start = before.getHours() * 60 + before.getMinutes(),
      end = after.getHours() * 60 + after.getMinutes();
    if (day !== agendaDateKey(after) || after < before || end < start) return false;
    const priorAgenda = scene.continuity?.facts.villagers.find((person) => person.characterId === id)?.agenda;
    const interval = (agenda: NonNullable<typeof priorAgenda>) =>
      agendaBlocksFor(agenda, before).filter((row) => row.endMinute > start && row.startMinute <= end);
    if (!priorAgenda || JSON.stringify(interval(priorAgenda)) !== JSON.stringify(interval(resident.agenda)))
      return false;
    let block = agendaAt(resident.agenda, start, before);
    while (block && block.endMinute <= end) {
      const minute = block.endMinute;
      const boundary = calendarAt(before, day, minute);
      block = agendaAt(resident.agenda, minute, boundary);
      if (
        !block ||
        block.endMinute <= minute ||
        captureSceneAttendance(village, venue.id, boundary).occupants.find((actor) => actor.characterId === id)
          ?.zoneId !== contact.characterZoneId
      )
        return false;
    }
    return !!block;
  });
  return { attendance, accompanying, departedIds, sameRoutine, doorwayContacts };
}
export function departureWitnesses(village: VillageState, scene: VenueScene, now: Date) {
  const venue = village.venues.find((place) => place.id === scene.placeId);
  if (!venue || !scene.zoneId) return [];
  const { attendance, accompanying, departedIds } = projectLiveAttendance(village, scene, venue, now);
  return sceneZoneOccupants({ ...scene, sceneAttendance: attendance, accompanying, departedIds }, venue, scene.zoneId)
    .map((person) => person.characterId)
    .filter((id) => {
      const admitted = scene.continuity?.facts.villagers.find((person) => person.characterId === id);
      return (
        !admitted ||
        village.villagers.some((person) => person.characterId === id && person.incarnation === admitted.incarnation)
      );
    });
}
/** Iterate escort dependencies using actual Scene positions, never background schedules. */
export function accessExits(session: VenueScene, village: VillageState, venue: VillageVenue) {
  village = sceneAccessState(village, session);
  venue = sceneLayoutVenue(venue, session);
  const context = sceneAccessContext(session, undefined, village.timeZone),
    positions = { ...context.positions };
  const exits: { actor: string; from: string; to: string; destinationVenueId?: string }[] = [];
  const departures = new Map<string, number>();
  for (const destination of Object.values(session.departureDestinations ?? {}))
    departures.set(destination.venueId, (departures.get(destination.venueId) ?? 0) + 1);
  for (let pass = 0; pass <= Object.keys(positions).length; pass++) {
    let changed = false;
    for (const [actor, from] of Object.entries(positions)) {
      if (!from || from === "exterior") continue;
      const zone = resolveVenueZone(venue, from);
      const decision =
        zone &&
        evaluateZoneAccess(venue, zone, actor, {
          ...context,
          positions,
          unavailable: zone.closed || zoneClosed(zone),
        });
      const trespass =
        actor === "player" ? session.trespass : session.actorTrespasses?.find((row) => row.actorId === actor);
      if (
        decision?.allowed ||
        (trespass?.zoneId === from &&
          zone &&
          trespass.reason === decision?.reason &&
          physicallyUsableZone(village, venue, zone, context.at ?? new Date(session.startedAt)))
      )
        continue;
      const previous = actor === "player" ? session.enteredFromZoneId : session.accessPreviousZones?.[actor];
      const fallback = previous && previous !== from ? resolveVenueZone(venue, previous) : undefined;
      const candidates = [fallback, resolveVenueZone(venue, "exterior"), ...(venue.zones ?? [])];
      const to =
        candidates.find(
          (target) =>
            target &&
            target.id !== from &&
            (actor === "player" ||
              actor.startsWith("npc:") ||
              Object.entries(positions).filter(
                ([id, position]) => id !== "player" && !id.startsWith("npc:") && id !== actor && position === target.id,
              ).length < MAX_ZONE_VILLAGERS) &&
            evaluateZoneAccess(venue, target, actor, {
              ...context,
              positions,
              unavailable: zoneClosed(target),
              environment: village.narrative,
            }).allowed &&
            // Forced access removal keeps physical egress; voluntary Move still checks every entered Zone.
            !!(
              contactPath(village, venue, from, target.id, actor, session, context.at) ||
              (target.id === "exterior" &&
                physicalVenuePath(
                  { ...village, narrative: undefined },
                  venue,
                  { ...session, zoneId: from },
                  target.id,
                  context.at ?? new Date(session.startedAt),
                ))
            ),
        )?.id ?? "";
      if (!to && actor === "player") continue;
      let destinationVenueId: string | undefined;
      if (!to) {
        const at = context.at ?? new Date(session.startedAt);
        const capturedIds = new Set((session.sceneAttendance?.occupants ?? []).map((person) => person.characterId));
        const otherPositions = [...villagePresence(village, at.getHours() * 60 + at.getMinutes(), at)]
          .filter(([id]) => !capturedIds.has(id))
          .map(([, position]) => position);
        const candidates = [...village.venues].sort(
          (a, b) => Number(venueResidentIds(b).includes(actor)) - Number(venueResidentIds(a).includes(actor)),
        );
        const destination = candidates.find(
          (other) =>
            other.id !== venue.id &&
            otherPositions.filter((position) => position.id === other.id && position.zoneId === "exterior").length +
              (departures.get(other.id) ?? 0) <
              MAX_ZONE_VILLAGERS,
        );
        if (!destination)
          throw conflict("No permitted destination has room for this villager. Scene positions are preserved.");
        destinationVenueId = destination.id;
        departures.set(destination.id, (departures.get(destination.id) ?? 0) + 1);
      }
      positions[actor] = to;
      exits.push({ actor, from, to, ...(destinationVenueId ? { destinationVenueId } : {}) });
      changed = true;
    }
    if (!changed) break;
  }
  return exits;
}
