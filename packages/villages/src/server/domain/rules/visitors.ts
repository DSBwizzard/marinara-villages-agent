import type {
  VillageAgenda,
  VillageAgendaBlock,
  VillagePlaceView,
  VillageState,
  VillageVisitor,
  VisitorTrip,
} from "../models/world.js";
import { calendarAt, calendarDate, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { calendarReplay, repeatingWeek } from "./clock-state.js";
import { agendaAt, restingAgendaBlock, scheduledAgendaActivity } from "./agenda-plan.js";
import { agendaDateKey } from "./agenda-week.js";
import { historyReviewed } from "./starting-history.js";
import { badRequest, conflict } from "./errors.js";
import { memoryHash } from "./memory-integrity.js";
import { mayHostLodging } from "./venue-access.js";
import { MAX_ZONE_VILLAGERS } from "./venue-model.js";
import { accessibleVenueRoute } from "./venue-path.js";
import { venueZones, zoneClosed } from "./venue-zones.js";
import { PROFESSOR_MARI_ID } from "../../../shared/helpers/professor-mari.js";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const EVENING = 17;
const BEDTIME = 22;
const MORNING = 7;
const VISIT_CHANCE = { ordinary: 0.12, first: 0.55, invited: 0.75 };

export const cardCharacters = (state: Pick<VillageState, "villagers" | "visitors">) => [
  ...state.villagers,
  ...(state.visitors ?? []),
];

export const findCardCharacter = (state: Pick<VillageState, "villagers" | "visitors">, id: string) =>
  state.villagers.find((person) => person.characterId === id) ??
  state.visitors?.find((person) => person.characterId === id);

export const knownCardCharacters = (state: VillageState) => [
  ...state.villagers,
  ...(state.visitors ?? []).filter((person) => person.firstMetAt),
];

const draw = (parts: unknown[]) => parseInt(memoryHash(parts).slice(0, 8), 16) / 0x100000000;
const local = (state: VillageState, now: Date | string) =>
  new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
const onDay = (at: Date, hour: number, offset = 0) =>
  calendarDate(at, at.getFullYear(), at.getMonth(), at.getDate() + offset, hour);
const afterHours = (at: Date) => at.getHours() >= BEDTIME || at.getHours() < MORNING;
// A night arrival keeps evening and overnight hours for the whole stay.
function visitHours(state: VillageState, trip: VisitorTrip) {
  return afterHours(local(state, trip.arrivedAt))
    ? ([
        [0, MORNING],
        [EVENING, 24],
      ] as const)
    : ([[MORNING, BEDTIME]] as const);
}
function visitPhaseStart(state: VillageState, trip: VisitorTrip, at: Date) {
  const hours = visitHours(state, trip);
  const change = hours.length === 2 ? EVENING : BEDTIME;
  return at.getHours() < MORNING ? onDay(at, change, -1) : onDay(at, at.getHours() < change ? MORNING : change);
}
const stayUntil = (at: Date) =>
  afterHours(at) ? onDay(at, MORNING, at.getHours() >= BEDTIME ? 3 : 2) : onDay(at, BEDTIME, 2);

// Before the first confirmed step the checkpoint may be years behind the last trusted
// date. A reload must not expire its lodging or draw another arrival.
const awaitingFirstStep = (state: VillageState) => {
  const run = state.eventAttempts?.simulation;
  return run?.step === 0 && run.repeatOf && !run.restored && state.clock?.simulationAt !== undefined;
};
const inRepeat = (state: VillageState) => !!repeatingWeek(state, state.clock?.lastAdvance?.actionId);
const replaying = (state: VillageState, now: Date) => !inRepeat(state) && calendarReplay(state, now);
const trusted = (state: VillageState, now: Date) =>
  inRepeat(state)
    ? Math.max(now.getTime(), state.clock!.simulationAt!)
    : Math.max(now.getTime(), Date.parse(state.clock?.trustedAt ?? now.toISOString()));

export const introductoryVisitorStay = (state: VillageState, person: VillageVisitor) =>
  person.characterId === PROFESSOR_MARI_ID &&
  !!person.trip &&
  person.trip.arrivedAt === state.visitorIntroduction?.completedAt;

export const MAX_ACTIVE_VISITS = 2;
export function visitingCharacters(state: VillageState, now: Date) {
  if ((state.visitorIntroduction && !state.visitorIntroduction.completedAt) || replaying(state, local(state, now)))
    return [];
  const at = now.toISOString();
  return (state.visitors ?? []).filter(
    (person): person is VillageVisitor & { trip: VisitorTrip } =>
      !!person.trip &&
      person.visitsEnabled &&
      person.trip.arrivedAt <= at &&
      Date.parse(person.trip.leavesAt) > trusted(state, now),
  );
}

// Every increase in occupancy occurs at an arrival. Adjacent stays share no time.
export function visitFits(state: VillageState, person: VillageVisitor, arrivedAt: string, leavesAt: string) {
  const others = (state.visitors ?? []).filter(
    (p): p is VillageVisitor & { trip: VisitorTrip } =>
      p !== person && p.visitsEnabled && !!p.trip && p.trip.arrivedAt < leavesAt && p.trip.leavesAt > arrivedAt,
  );
  if (!others.length) return true;
  if (
    (person.characterId === PROFESSOR_MARI_ID && arrivedAt === state.visitorIntroduction?.completedAt) ||
    others.some((p) => introductoryVisitorStay(state, p))
  )
    return false;
  return others.every(
    ({ trip }) =>
      others.filter((other) => other.trip.arrivedAt <= trip.arrivedAt && other.trip.leavesAt > trip.arrivedAt).length <
      MAX_ACTIVE_VISITS,
  );
}

// One stable 24-hour chance inside the invitation's 72 hours, independent of opening time or reloads.
function invitationStart(state: VillageState, person: VillageVisitor) {
  const preference = person.visitPreference;
  if (preference?.kind !== "invite") return;
  return Date.parse(preference.from) + Math.floor(draw([state.seed, preference.sourceId]) * 3) * DAY;
}

function potentialArrival(state: VillageState, at: Date, missedInvitation = false) {
  if (
    (state.visitorIntroduction && !state.visitorIntroduction.completedAt) ||
    !state.foundedAt ||
    replaying(state, at) ||
    (!missedInvitation && at.getTime() + 60_000 < trusted(state, at))
  )
    return;
  const active = visitingCharacters(state, at);
  if (active.length >= MAX_ACTIVE_VISITS || active.some((person) => introductoryVisitorStay(state, person))) return;
  const day = agendaDateKey(at);
  const arrivedAt = at.toISOString(),
    leavesAt = stayUntil(at).toISOString();
  const ordinary =
    !active.length &&
    !missedInvitation &&
    (!afterHours(at) ||
      state.villagers.some((resident) => {
        const block = agendaAt(resident.agenda, at.getHours() * 60 + at.getMinutes(), at);
        return block && scheduledAgendaActivity(block) && !restingAgendaBlock(block);
      }));
  const candidates = (state.visitors ?? []).flatMap((person) => {
    if (
      !person.visitsEnabled ||
      !historyReviewed(state.startingHistory, person) ||
      person.addedAt > arrivedAt ||
      (person.trip && Date.parse(person.trip.leavesAt) + DAY > at.getTime())
    )
      return [];
    const preference = person.visitPreference;
    if (preference?.kind === "space" && preference.from <= arrivedAt && preference.until > arrivedAt) return [];
    const start = invitationStart(state, person);
    const invited =
      start !== undefined && at.getTime() >= start && at.getTime() < start + DAY && preference!.until > arrivedAt;
    if (invited && draw([state.seed, preference!.sourceId, "visit"]) >= VISIT_CHANCE.invited) return [];
    if (!invited && !ordinary) return [];
    const kind = invited ? "invited" : !person.firstMetAt ? "first" : "ordinary";
    const weight = kind === "first" ? 3 : 1;
    return [
      {
        person,
        kind,
        rank: draw([state.seed, invited ? preference!.sourceId : day, person.characterId]) ** (1 / weight),
      },
    ];
  });
  const chosen = candidates.sort(
    (a, b) => Number(b.kind === "invited") - Number(a.kind === "invited") || b.rank - a.rank,
  )[0];
  if (!chosen) return;
  if (
    (chosen.kind === "invited" || draw([state.seed, day, "visit"]) < VISIT_CHANCE[chosen.kind]) &&
    visitFits(state, chosen.person, arrivedAt, leavesAt)
  )
    return { person: chosen.person, trip: { arrivedAt, leavesAt } };
}

/** Only invitations can start a stay while the player is away. */
export function settleMissedInvitedVisit(state: VillageState, from: string, now: Date): void {
  if (visitingCharacters(state, now).length >= MAX_ACTIVE_VISITS || replaying(state, local(state, now))) return;
  const times = (state.visitors ?? []).flatMap((person) => {
    const start = invitationStart(state, person);
    return start === undefined ? [] : [Math.max(start, Date.parse(from))];
  });
  for (const time of [...new Set(times)].sort((a, b) => a - b)) {
    if (time >= now.getTime()) continue;
    const at = local(state, new Date(time));
    if (stayUntil(at).getTime() > trusted(state, now)) admitArrivals(state, at, true);
  }
}

function lodgingRoom(state: VillageState, actor: string, choice: NonNullable<VisitorTrip["lodging"]>, at: Date) {
  const venue = state.venues.find((row) => row.id === choice.venueId);
  const zone = venue && venueZones(venue).find((row) => row.id === choice.zoneId);
  if (
    !venue ||
    !zone ||
    zone.kind === "exterior" ||
    zoneClosed(zone) ||
    Object.values(venue.destinations ?? {}).some((row) => row.sleep === zone.id) ||
    !accessibleVenueRoute(state, venue, actor, zone.id, at)
  )
    return;
  if (choice.hostId) {
    if (
      !mayHostLodging(venue, zone, choice.hostId) ||
      !venue.access?.permissions.some(
        (grant) =>
          grant.zoneId === zone.id &&
          grant.visitorId === actor &&
          grant.issuerId === choice.hostId &&
          !grant.revoked &&
          !grant.accompaniedBy &&
          (grant.duration === "standing" ||
            (grant.duration === "lodging" && grant.expiresAt && grant.expiresAt > at.toISOString())),
      )
    )
      return;
  } else if (zone.ownerId) return;
  return { venue, zone };
}

/** Retain already saved lodging only while its native permission remains valid. */
export function visitorLodging(state: VillageState, person: VillageVisitor | undefined, now: Date) {
  if (
    !person?.trip?.lodging ||
    !person.visitsEnabled ||
    person.trip.arrivedAt > now.toISOString() ||
    Date.parse(person.trip.leavesAt) <= trusted(state, now) ||
    introductoryVisitorStay(state, person)
  )
    return;
  return lodgingRoom(state, person.characterId, person.trip.lodging, local(state, now));
}

function lodgingUpdate(state: VillageState, person: VillageVisitor & { trip: VisitorTrip }, at: Date) {
  if (introductoryVisitorStay(state, person)) return;
  const hours = visitHours(state, person.trip);
  const nights = [at, ...[0, 1, 2].map((offset) => onDay(at, hours[0][1], offset))].filter(
    (time) =>
      time >= at &&
      time.toISOString() < person.trip.leavesAt &&
      !hours.some(([from, to]) => time.getHours() >= from && time.getHours() < to),
  );
  if (!nights.length) return;
  const current = person.trip.lodging;
  const usable = current && nights.every((night) => lodgingRoom(state, person.characterId, current, night));
  return current && !usable ? null : undefined;
}

function lodgingExpired(grant: { duration: string; expiresAt?: string }, instant: number) {
  return grant.duration === "lodging" && !(Date.parse(grant.expiresAt ?? "") > instant);
}

/** Apply only after rechecking inside the world mutation. */
export function visitorTripNeedsSettlement(state: VillageState, now: Date) {
  if (awaitingFirstStep(state)) return false;
  const instant = trusted(state, now);
  if (state.venues.some((venue) => venue.access?.permissions.some((grant) => lodgingExpired(grant, instant))))
    return true;
  const at = local(state, now);
  return (
    visitingCharacters(state, now).some((person) => lodgingUpdate(state, person, at) !== undefined) ||
    !!potentialArrival(state, at)
  );
}

export function settleVisitorTrip(state: VillageState, now: Date) {
  if (awaitingFirstStep(state)) return;
  const instant = trusted(state, now);
  for (const venue of state.venues) {
    if (venue.access)
      venue.access.permissions = venue.access.permissions.filter((grant) => !lodgingExpired(grant, instant));
  }
  const at = local(state, now);
  for (const active of visitingCharacters(state, now)) {
    if (lodgingUpdate(state, active, at) !== undefined) clearVisitorLodging(state, active);
  }
  admitArrivals(state, at, false);
}

function admitArrivals(state: VillageState, at: Date, missed: boolean) {
  for (let i = 0; i < MAX_ACTIVE_VISITS; i++) {
    const arrival = potentialArrival(state, at, missed);
    if (!arrival) break;
    clearVisitorLodging(state, arrival.person);
    arrival.person.trip = arrival.trip;
  }
}

export function clearVisitorLodging(state: VillageState, person: VillageVisitor) {
  for (const venue of state.venues) {
    if (!venue.access) continue;
    venue.access.permissions = venue.access.permissions.filter(
      (grant) => grant.duration !== "lodging" || grant.visitorId !== person.characterId,
    );
  }
  if (person.trip) delete person.trip.lodging;
}

export function setVisitorVisits(
  state: VillageState,
  person: VillageVisitor,
  enabled: boolean,
  revision: string,
  at: string,
) {
  if (person.characterId === PROFESSOR_MARI_ID && state.visitorIntroduction && !state.visitorIntroduction.completedAt)
    throw badRequest("Professor Mari will introduce Visitors on her first visit.");
  if (person.visitsEnabled === enabled) return;
  person.visitsEnabled = enabled;
  person.visitsRevision = revision;
  if (enabled) return;
  delete person.visitPreference;
  clearVisitorLodging(state, person);
  if (person.trip && person.trip.leavesAt > at) {
    if (person.trip.arrivedAt >= at) delete person.trip;
    else person.trip.leavesAt = at;
  }
}

/** Old clients may acknowledge an existing grant, but cannot create new lodging. */
export function offerVisitorLodging(state: VillageState, id: string, trip: string, now: Date) {
  const person = visitingCharacters(state, now).find((p) => p.characterId === id);
  if (!person || person.trip.arrivedAt !== trip) throw conflict("That visit has ended. Refresh People.");
  if (person.trip.lodging?.hostId === "player" && visitorLodging(state, person, now)) return;
  throw conflict("Visitor hosting is unavailable until sleeping arrangements are defined.");
}

/** A visit is one time-limited identity. A later stay never inherits an old booking. */
export function tripRevision(person: VillageVisitor) {
  return memoryHash([person.incarnation, person.visitsRevision, person.trip?.arrivedAt, person.trip?.leavesAt]);
}
export function tripParticipants(state: VillageState, now: Date) {
  return visitingCharacters(state, now).filter(
    (person) => !introductoryVisitorStay(state, person) && historyReviewed(state.startingHistory, person),
  );
}
export function tripWindows(state: VillageState, person: VillageVisitor, day: Date): VillageAgendaBlock[] {
  if (!person.trip || !person.visitsEnabled) return [];
  const arrived = local(state, person.trip.arrivedAt),
    leaves = local(state, person.trip.leavesAt),
    date = agendaDateKey(day);
  if (date < agendaDateKey(arrived) || date > agendaDateKey(leaves)) return [];
  return visitHours(state, person.trip).flatMap(([from, to]) => {
    const startMinute = Math.max(
      from * 60,
      date === agendaDateKey(arrived)
        ? arrived.getHours() * 60 + arrived.getMinutes() + Number(!!(arrived.getSeconds() || arrived.getMilliseconds()))
        : 0,
    );
    const endMinute = Math.min(
      to * 60,
      date === agendaDateKey(leaves) ? leaves.getHours() * 60 + leaves.getMinutes() : 1440,
    );
    return endMinute <= startMinute
      ? []
      : [
          {
            startMinute,
            endMinute,
            activity: "Visiting",
            venueId: person.trip!.venueId ?? "",
            flexible: true,
            purpose: "ordinary" as const,
          },
        ];
  });
}
/** Temporary availability is never saved as an owned Agenda or counted toward Pace. */
export function planningPeople(state: VillageState, now: Date) {
  const guests = tripParticipants(state, now);
  if (!guests.length) return state.villagers;
  const today = local(state, now),
    tomorrow = onDay(today, 12, 1);
  return [
    ...state.villagers,
    ...guests.map((guest) => {
      const agenda: VillageAgenda = {
        generatedAt: guest.trip.arrivedAt,
        routineSummary: "Visiting",
        reservations: state.residentPlans.plans
          .filter(
            (p) =>
              p.followThrough &&
              ["planned", "completed"].includes(p.status) &&
              p.actors.some((a) => a.id === guest.characterId && a.incarnation === guest.incarnation) &&
              p.revisions[guest.characterId] === tripRevision(guest),
          )
          .map((p) => ({
            id: p.id,
            source: "social",
            replaces: "flexible",
            dateKey: p.dateKey,
            startMinute: p.startMinute,
            endMinute: p.endMinute,
            venueId: p.venueId,
            zoneId: p.zoneId,
            activity: p.kind === "meeting" ? "Shared time" : "Personal outing",
          })),
        day: [],
        plannedDays: {
          [agendaDateKey(today)]: tripWindows(state, guest, today),
          [agendaDateKey(tomorrow)]: tripWindows(state, guest, tomorrow),
        },
      };
      return { ...guest, agenda };
    }),
  ];
}
export function tripBooking(state: VillageState, person: VillageVisitor, now: Date) {
  const at = local(state, now),
    m = at.getHours() * 60 + at.getMinutes();
  return state.residentPlans.plans.find(
    (p) =>
      p.followThrough &&
      (p.status === "planned" || p.status === "completed") &&
      p.dateKey === agendaDateKey(at) &&
      m >= p.startMinute &&
      m < p.endMinute &&
      p.actors.some((a) => a.id === person.characterId && a.incarnation === person.incarnation) &&
      p.revisions[person.characterId] === tripRevision(person),
  );
}

export function withVisitorPresence(state: VillageState, at: Date, presence: Map<string, VillagePlaceView>) {
  for (const guest of visitorPositions(state, at, presence))
    if (
      !guest.sleeping &&
      !introductoryVisitorStay(state, guest.person) &&
      historyReviewed(state.startingHistory, guest.person)
    )
      presence.set(guest.person.characterId, {
        id: guest.venueId,
        zoneId: guest.zoneId,
        name: guest.name,
        image: null,
        kind: "venue",
      });
  return presence;
}

function roaming(state: VillageState, person: VillageVisitor & { trip: VisitorTrip }) {
  const run = state.eventAttempts?.simulation;
  return (
    (!!state.villageLife || !!(run && !run.finishedAt && run.pace !== "off")) &&
    !person.trip.venueId &&
    !introductoryVisitorStay(state, person)
  );
}
function visitPhase(state: VillageState, person: VillageVisitor & { trip: VisitorTrip }, at: Date) {
  return !roaming(state, person) || at.getHours() < 12 ? 0 : at.getHours() < 17 ? 1 : 2;
}
function bookingBoundaries(state: VillageState, person: VillageVisitor, at: Date) {
  return state.residentPlans.plans
    .filter(
      (p) =>
        p.dateKey === agendaDateKey(at) &&
        p.followThrough &&
        (p.status === "planned" || p.status === "completed") &&
        p.revisions[person.characterId] === tripRevision(person),
    )
    .flatMap((p) => [p.startMinute, p.endMinute].map((m) => calendarAt(at, p.dateKey, m).getTime()));
}
export function visitorPositions(
  state: VillageState,
  now: Date,
  presence: ReadonlyMap<string, VillagePlaceView>,
  positions?: ReadonlyMap<string, VillagePlaceView>,
) {
  const occupied = new Map(presence);
  // Seat booked Visitors before roaming guests. Every seat counts toward capacity.
  return visitingCharacters(state, now)
    .sort((a, b) => Number(!!tripBooking(state, b, now)) - Number(!!tripBooking(state, a, now)))
    .flatMap((person) => {
      const pos = visitorPosition(person, state, now, occupied, positions);
      if (!pos) return [];
      occupied.set(person.characterId, {
        id: pos.venueId,
        zoneId: pos.zoneId,
        name: pos.name,
        kind: "venue",
        image: null,
      });
      return [pos];
    });
}
function visitorPosition(
  person: VillageVisitor & { trip: VisitorTrip },
  state: VillageState,
  now: Date,
  presence: ReadonlyMap<string, VillagePlaceView>,
  positions?: ReadonlyMap<string, VillagePlaceView>,
) {
  const at = local(state, now);
  const hasRoom = (id: string, zoneId: string) =>
    [...presence.values()].filter((row) => row.id === id && row.zoneId === zoneId).length < MAX_ZONE_VILLAGERS;
  if (!visitHours(state, person.trip).some(([from, to]) => at.getHours() >= from && at.getHours() < to)) {
    if (introductoryVisitorStay(state, person)) return;
    const room = person.trip.lodging && lodgingRoom(state, person.characterId, person.trip.lodging, at);
    if (room && hasRoom(room.venue.id, room.zone.id))
      return { person, venueId: room.venue.id, zoneId: room.zone.id, name: room.venue.name, sleeping: true };
    return;
  }
  const requested = positions?.get(person.characterId);
  // A full destination ends the override. Resolve the same ordinary visit as on reload.
  const placed = requested?.zoneId && hasRoom(requested.id, requested.zoneId) ? requested : undefined;
  const booking = tripBooking(state, person, at);
  if (!requested && booking) {
    const venue = state.venues.find((v) => v.id === booking.venueId),
      zone = venue && venueZones(venue).find((z) => z.id === booking.zoneId);
    if (
      venue &&
      zone &&
      !zoneClosed(zone) &&
      hasRoom(venue.id, zone.id) &&
      accessibleVenueRoute(state, venue, person.characterId, zone.id, at)
    )
      return { person, venueId: venue.id, zoneId: zone.id, name: venue.name, sleeping: false };
  }
  // Prefer a different public stop in the morning, afternoon and evening.
  const phase = visitPhase(state, person, at);
  const start = !roaming(state, person)
    ? 0
    : (Math.floor(draw([state.seed, person.incarnation, agendaDateKey(at)]) * state.venues.length) + phase) %
      Math.max(1, state.venues.length);
  const venues = [...state.venues.slice(start), ...state.venues.slice(0, start)].toSorted(
    (a, b) => Number(b.id === person.trip.venueId) - Number(a.id === person.trip.venueId),
  );
  for (const venue of venues) {
    const zones = venueZones(venue);
    for (const zone of [
      ...zones.filter((row) => row.kind !== "exterior"),
      ...zones.filter((row) => row.kind === "exterior"),
    ]) {
      const alreadyHere = placed?.id === venue.id && placed.zoneId === zone.id;
      if (placed && !alreadyHere) continue;
      if (!alreadyHere && zone.kind !== "exterior" && (zone.access?.mode !== "public" || zone.access.accompanied))
        continue;
      if (
        !hasRoom(venue.id, zone.id) ||
        zoneClosed(zone) ||
        (!alreadyHere && !accessibleVenueRoute(state, venue, person.characterId, zone.id, at))
      )
        continue;
      return { person, venueId: venue.id, zoneId: zone.id, name: venue.name, sleeping: false };
    }
  }
}

export function sameVisitorPhase(state: VillageState, id: string, before: Date, now: Date) {
  const current = visitingCharacters(state, now).find((p) => p.characterId === id);
  if (!current || Date.parse(current.trip.arrivedAt) > before.getTime()) return false;
  const a = local(state, before),
    b = local(state, now);
  const phase = (at: Date) => visitPhaseStart(state, current.trip, at);
  return (
    phase(a).getTime() === phase(b).getTime() &&
    visitPhase(state, current, a) === visitPhase(state, current, b) &&
    !bookingBoundaries(state, current, b).some((t) => t > a.getTime() && t <= b.getTime())
  );
}

export function nextVisitorTransition(state: VillageState, now: Date): number {
  if (state.visitorIntroduction && !state.visitorIntroduction.completedAt) return Infinity;
  const guests = visitingCharacters(state, now);
  const at = local(state, now);
  const upcoming = (state.visitors ?? []).flatMap((person) => {
    if (!person.visitsEnabled) return [];
    const start = invitationStart(state, person);
    return [start, person.trip && Date.parse(person.trip.arrivedAt)].filter(
      (time): time is number => time !== undefined && time > at.getTime(),
    );
  });
  return Math.min(
    ...upcoming,
    !guests.length && state.visitors?.some((person) => person.visitsEnabled)
      ? onDay(at, at.getHours() < MORNING ? MORNING : 0, at.getHours() < MORNING ? 0 : 1).getTime()
      : Infinity,
    ...guests.map((active) => {
      const hour = at.getHours();
      const change = visitHours(state, active.trip).length === 2 ? EVENING : BEDTIME;
      const phaseEnd = hour < MORNING ? onDay(at, MORNING) : hour < change ? onDay(at, change) : onDay(at, MORNING, 1);
      const moves = roaming(state, active) ? [onDay(at, 12).getTime(), onDay(at, 17).getTime()] : [];
      return Math.min(
        phaseEnd.getTime(),
        Date.parse(active.trip.leavesAt),
        ...[...moves, ...bookingBoundaries(state, active, at)].filter((t) => t > now.getTime()),
      );
    }),
  );
}

export function applyVisitPreference(
  visitor: VillageVisitor,
  kind: "invite" | "space",
  source: { id: string; at: string },
  acceptedAt: string,
) {
  const prior = visitor.visitPreference;
  if (prior && (prior.sentAt > source.at || (prior.sentAt === source.at && prior.latestSourceId === source.id))) return;
  // A second letter of the same kind during the window cannot extend or reroll it.
  if (prior?.kind === kind && prior.until > acceptedAt) {
    visitor.visitPreference = { ...prior, sentAt: source.at, latestSourceId: source.id };
    return;
  }
  visitor.visitPreference = {
    kind,
    sourceId: source.id,
    latestSourceId: source.id,
    sentAt: source.at,
    from: acceptedAt,
    until: new Date(Date.parse(acceptedAt) + (kind === "invite" ? 72 : 168) * HOUR).toISOString(),
  };
}
