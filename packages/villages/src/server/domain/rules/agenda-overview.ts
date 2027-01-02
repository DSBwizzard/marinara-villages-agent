import type {
  AgendaAppointmentOffer,
  AgendaTime,
  AgendaWeek,
  PlayerPlan,
  PlayerWeek,
  ScenePlan,
  ScenePlanningOptions,
} from "../../../shared/contracts/agenda.js";
import { clockText, workTime } from "../../../shared/helpers/venue-work.js";
import { calendarAt, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { actorEpisodeViews, gmEpisodeView } from "./episodes.js";
import { episodeSourceGraph } from "../decoding/episode-codec.js";
import type { ContinuityEvidence, ContinuityView, ContinuityWrite } from "../models/continuity-model.js";
import type { NarrationReadset } from "../models/narration-model.js";
import { contactPosition } from "./venue-contact.js";
import type { VenueScene } from "../models/scene-model.js";
import { recentAgendaChanges } from "./agenda-changes.js";
import type { VillageAgendaBlock, VillageState } from "../models/world.js";
import { agendaBlocksFor, agendaDateKey, agendaPersonalPlansPending } from "./agenda-week.js";
import { generatedAgendaActivityLabel, restingAgendaBlock, scheduledAgendaActivity } from "./agenda-plan.js";
import { flexibleAgendaBlock } from "./agenda-flexibility.js";
import { continuityActor, supportsMutualOffer } from "./continuity-actors.js";
import { continuityProtectionUnits, continuityViews, sceneAppointmentOffer } from "./continuity.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { conflict, notFound } from "./errors.js";
import { findLocation } from "./places.js";
import {
  appointmentEntry,
  canHostAppointment,
  evaluateZoneAccess,
  effectiveHours,
  projectVenueAccess,
} from "./venue-access.js";
import { resolveVenueZone, zoneClosed } from "./venue-zones.js";
import { zoneActivityFits } from "./venue-presence.js";
import { roomRole } from "./life-opportunities.js";
import { refreshAgendaReservations } from "./agenda-reservations.js";
import { VILLAGE_WEEKDAYS } from "./village-clock.js";
import { villageWorldScope } from "./village-identity.js";
import { sceneLineVisibility } from "./scene-public.js";

export const NO_RESIDENT_AGENDA = "The speaker has no resident Agenda for this decision";
export const INFORMAL_NPC_OFFER = "Supporting NPCs participate in favors through ordinary conversation";
const dateAt = (world: VillageState, instant: Date) =>
  new ZonedDate(instant, world.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
const dayOffset = (now: ZonedDate, offset: number) => {
  const day = new ZonedDate(now, now.zone);
  day.setDate(day.getDate() + offset);
  return day;
};

function flexibleAgendaRanges(blocks: VillageAgendaBlock[], start: number) {
  const ranges: [number, number][] = [];
  for (const block of blocks) {
    const from = Math.max(start, block.startMinute);
    if (from >= block.endMinute || !flexibleAgendaBlock(block) || restingAgendaBlock(block)) continue;
    const last = ranges.at(-1);
    if (last && last[1] === from) last[1] = block.endMinute;
    else ranges.push([from, block.endMinute]);
  }
  return ranges;
}

/** Meeting choices share the town map. An Explore destination also needs a known identity for both parties. */
export function sceneAgendaPlaces(
  world: VillageState,
  scene: VenueScene | undefined,
  residents: string[],
  places: readonly { id: string }[],
  at: Date,
) {
  if (!residents.length) return [];
  const ids = new Set([
    ...(scene ? [scene.placeId] : []),
    ...world.venues.map((v) => v.id),
    ...places.map((p) => p.id),
  ]);
  return [...ids].flatMap((id) => {
    const venue = findLocation(world, id);
    const known = world.worldPlaces.places[id]?.knownBy;
    if (!venue || (known && !known.includes("player") && id !== scene?.placeId)) return [];
    const zones = (venue.zones ?? []).flatMap((zone) => {
      if (!(zone.kind === "exterior" || (id === scene?.placeId && zone.id === scene.zoneId) || zone.seen)) return [];
      const canVisit = (actor: string) => {
        const access = evaluateZoneAccess(venue, zone, actor, { at, environment: world.narrative });
        return (
          access.allowed ||
          (actor !== "player" && access.reason === "permission-required" && canHostAppointment(venue, zone)) ||
          (zone.access?.mode === "public" && !zone.access.accompanied && access.reason === "outside-hours")
        );
      };
      const speakers =
        zoneClosed(zone) || !canVisit("player")
          ? []
          : residents.filter((actor) => (!known || known.includes(actor) || id === scene?.placeId) && canVisit(actor));
      const publicHours = zone.access?.mode === "public" ? effectiveHours(venue, zone) : null;
      return [{ id: zone.id, name: zone.name, speakers, publicHours }];
    });
    return zones.length ? [{ id, name: venue.name, zones }] : [];
  });
}

export function mailPlanningOptions(world: VillageState, actorId: string, now: Date): ScenePlanningOptions {
  const resident = world.villagers.find((r) => r.characterId === actorId && r.agenda);
  if (!resident) throw conflict("Only residents with an Agenda can plan a time.");
  const places = sceneAgendaPlaces(world, undefined, [actorId], Object.values(world.worldPlaces.places), now)
    .map(({ id, name, zones }) => ({
      id,
      name,
      zones: zones.filter((z) => z.speakers.includes(actorId)).map(({ id, name }) => ({ id, name })),
    }))
    .filter((p) => p.zones.length);
  return {
    residents: [{ id: actorId, name: resident.cardSnapshot.name }],
    places,
    today: agendaDateKey(dateAt(world, now)),
  };
}

/** Suggestions open the planner. They never grant assent or reserve a time. */
export function suggestedPlanning(world: VillageState, scene: VenueScene, actorId: string) {
  const actor = world.villagers.find((v) => v.characterId === actorId);
  if (!actor?.agenda || !scene.activeIds.includes(actorId) || contactPosition(scene, actorId) !== scene.zoneId) return;
  // The shortcut belongs to the reply on screen. A pending or held attempt has no replacement reply.
  const turn = scene.submissions.findLast((submission) => submission.acceptance.status === "applied");
  if (
    !turn ||
    turn.zoneIdAtTurn !== scene.zoneId ||
    (turn.episodeId && turn.episodeId === scene.conversationThrough) ||
    turn.plan?.actorId === actorId ||
    (turn.activeIdsAtTurn && !turn.activeIdsAtTurn.includes(actorId))
  )
    return;
  const line = scene.lines.findLast(
    (line) =>
      line.suggestsPlan &&
      (line.contributorId ?? line.speakerId) === actorId &&
      turn.replyLineIds?.includes(line.id) &&
      !line.contactHidden &&
      line.heardBy.includes("player") &&
      line.heardBy.includes(actorId),
  );
  if (!line) return;
  const episode = world.episodes.records.find((e) => e.id === turn.episodeId);
  const player = continuityActor(world, "player"),
    speaker = continuityActor(world, actorId);
  if (!episode || !speaker || !player) return;
  const seen = gmEpisodeView(episode, world.continuity, [player, speaker], world.episodes)?.segments.find(
    (s) => s.id === line.id,
  );
  if (seen && "text" in seen && seen.text === line.content && seen.perceivedBy.player && seen.perceivedBy[actorId])
    return line;
}

// The same captured words go into the prompt and the witnessed line, even on recovery.
export function spokenAgendaOptions(
  world: VillageState,
  scene: VenueScene,
  now: Date,
  options: NonNullable<NarrationReadset["agendaOptions"]>,
) {
  const local = dateAt(world, now);
  const today = agendaDateKey(local),
    tomorrow = agendaDateKey(dayOffset(local, 1));
  return options.flatMap((option) => {
    const { time, actorId } = option;
    const day =
      time.date === today
        ? "today"
        : time.date === tomorrow
          ? "tomorrow"
          : "on " +
            new Date(time.date + "T12:00:00Z").toLocaleDateString("en-US", {
              weekday: "long",
              month: "long",
              day: "numeric",
              timeZone: "UTC",
            });
    const when =
      day +
      " from " +
      clockText(time.startMinute) +
      " to " +
      (time.endMinute === 1440 ? "midnight" : clockText(time.endMinute));
    if (option.available) return [{ ...option, spoken: "free " + when }];
    const place = findLocation(world, time.venueId);
    const room = place && resolveVenueZone(place, time.zoneId ?? "exterior");
    const known = world.worldPlaces.places[time.venueId]?.knownBy;
    if (
      !place ||
      !room ||
      roomRole(place, room, actorId) !== "public" ||
      room.ownerId ||
      room.access?.accompanied ||
      (known && (!known.includes("player") || !known.includes(actorId))) ||
      !(room.seen || (place.id === scene.placeId && room.id === scene.zoneId)) ||
      !evaluateZoneAccess(place, room, "player", {
        at: calendarAt(local, time.date, time.startMinute),
        environment: world.narrative,
      }).allowed
    )
      return [];
    const where = room.kind === "exterior" ? place.name : place.name + ", " + room.name;
    const spoken = option.activity + " at " + where + " " + when;
    if (spoken.length > 700 || /[\[\]{}<>*\x60"“”\p{Cc}\u2028\u2029]/u.test(spoken.normalize("NFKC"))) return [];
    return [{ ...option, spoken }];
  });
}

function planningDays(
  world: VillageState,
  agenda: NonNullable<VillageState["villagers"][number]["agenda"]>,
  now: Date,
) {
  const local = dateAt(world, now);
  return [0, 1, 2].map((offset) => {
    const day = dayOffset(local, offset);
    const blocks = agendaBlocksFor(agenda, day);
    return {
      date: agendaDateKey(day),
      weekday: VILLAGE_WEEKDAYS[(day.getDay() + 6) % 7]!,
      outings: blocks.filter(
        (b) =>
          b.venueId &&
          b.purpose === "ordinary" &&
          flexibleAgendaBlock(b) &&
          !restingAgendaBlock(b) &&
          (offset || b.startMinute > local.getHours() * 60 + local.getMinutes()),
      ),
      shifts: blocks.filter((block) => block.purpose === "work"),
      free: agendaPersonalPlansPending(agenda, agendaDateKey(day))
        ? []
        : flexibleAgendaRanges(blocks, offset ? 0 : local.getHours() * 60 + local.getMinutes() + 1),
    };
  });
}

/** Just time ranges. No tasks, destinations or other people's identities. */
export function scenePlanningContext(world: VillageState, scene: VenueScene, actors: readonly string[], now: Date) {
  const span = (from: number, to: number) => workTime(from) + "–" + workTime(to);
  const venue = findLocation(world, scene.placeId);
  const zone = venue && resolveVenueZone(venue, scene.zoneId ?? "exterior");
  let hoursHere =
    venue && zone?.access?.mode === "public" && zone.kind !== "exterior" ? effectiveHours(venue, zone) : null;

  return actors.flatMap((id) => {
    const resident = world.villagers.find((x) => x.characterId === id);
    if (!resident?.agenda) return [];
    const days = planningDays(world, resident.agenda, now);
    let opening = "";
    if (hoursHere?.length) {
      const windows = hoursHere.flatMap((row) => {
        const on = days.filter((d) => row.days.includes(d.weekday)).map((d) => d.weekday.slice(0, 3));
        return on.length ? [on.join("/") + " " + row.start + "–" + row.end] : [];
      });
      opening = "Public hours here: " + (windows.join(", ") || "closed these three days") + ".";
    }
    const hours = days
      .map((day) => {
        const work = day.shifts.map((block) => span(block.startMinute, block.endMinute)).join(", ");
        const free = day.free
          .slice(0, 2)
          .map((range) => span(...range))
          .join(", ");
        return day.weekday.slice(0, 3) + (work ? " work " + work : "") + (free ? " free " + free : "");
      })
      .join(". ");
    const pending =
      actors.length === 1 && scene.activeIds.length === 1 && world.continuity.records.some((row) => row.offer)
        ? knownAgenda(world, id, now, true)
            .pending.filter((x) => !x.booked)
            .slice(0, 2)
            .map(
              (x) =>
                x.time.date + " " + span(x.time.startMinute, x.time.endMinute) + " " + x.activity + " at " + x.place,
            )
        : [];
    const suggested = suggestedPlanning(world, scene, id);
    const status = pending.length
      ? " Awaiting player confirmation (unbooked): " + JSON.stringify(pending)
      : suggested && scene.activeIds.every((a) => suggested.heardBy.includes(a))
        ? " Suggested, not booked."
        : "";
    const text = hours + "." + status;
    hoursHere = null;
    const free = days.find((d) => d.free.length);
    const shares: NonNullable<NarrationReadset["agendaOptions"]> = [];
    if (free) {
      const [startMinute, endMinute] = free.free[0]!;
      shares.push(
        ...spokenAgendaOptions(world, scene, now, [
          {
            actorId: id,
            activity: "Free time",
            available: true,
            time: { date: free.date, startMinute, endMinute, venueId: "" },
          },
        ]),
      );
    }
    // Offer only a personal activity in an already known public room. An
    // appointment, a private room or somebody else's plan is never a choice.
    outing: for (const day of days) {
      if (agendaPersonalPlansPending(resident.agenda, day.date)) continue;
      for (const block of day.outings) {
        const { startMinute, endMinute, venueId, zoneId, activity } = block;
        const [outing] = spokenAgendaOptions(world, scene, now, [
          {
            actorId: id,
            activity,
            time: { date: day.date, startMinute, endMinute, venueId, ...(zoneId && { zoneId }) },
          },
        ]);
        if (!outing) continue;
        shares.push(outing);
        break outing;
      }
    }
    return [{ id, name: resident.cardSnapshot.name, opening, text, shares }];
  });
}

export function scenePlanDestination(world: VillageState, scene: VenueScene | undefined, plan: ScenePlan, at: Date) {
  if (!availableProposalAppointment(world, plan.actorId, plan.time, at.toISOString())) return;
  const venue = sceneAgendaPlaces(world, scene, [plan.actorId], [{ id: plan.time.venueId }], at).find(
    (v) => v.id === plan.time.venueId,
  );
  const zone = venue?.zones.find((z) => z.id === (plan.time.zoneId ?? "exterior") && z.speakers.includes(plan.actorId));
  if (venue && zone) return { venue, zone };
}

export function sceneAgendaContext(
  world: VillageState,
  speakers: readonly { characterId: string; doing: string; zoneId?: string }[],
  now: Date,
  currentVenueId: string,
  knownVenues: readonly { id: string; zones: readonly { id: string }[] }[],
) {
  const at = dateAt(world, now);
  const minute = at.getHours() * 60 + at.getMinutes();
  const today = agendaDateKey(at);
  const days = Array.from({ length: 7 }, (_, offset) => dayOffset(at, offset));
  const schedules = speakers.flatMap((speaker) => {
    const agenda = world.villagers.find((resident) => resident.characterId === speaker.characterId)?.agenda;
    return agenda ? [{ speaker, agenda }] : [];
  });
  const destinations = new Map(knownVenues.map(({ id, zones }) => [id, new Set(zones.map((zone) => zone.id))]));
  const knownSlot = ({ venueId, zoneId }: Pick<AgendaTime, "venueId" | "zoneId">) =>
    destinations.get(venueId)?.has(zoneId ?? "exterior") === true;
  const option = (actorId: string, block: VillageAgendaBlock, date: string) => ({
    actorId,
    activity: block.activity,
    ...(block.purpose === "work" ? { work: true as const } : {}),
    time: {
      date,
      startMinute: block.startMinute,
      endMinute: block.endMinute,
      venueId: block.venueId,
      ...(block.zoneId ? { zoneId: block.zoneId } : {}),
    },
  });
  // A visible room does not make someone else's booking public.
  const shareable = (block: VillageAgendaBlock) =>
    !block.commitmentId &&
    !restingAgendaBlock(block) &&
    (block.purpose === "work" || block.purpose === "ordinary" || !block.purpose);
  const current = schedules.flatMap(({ speaker, agenda }) => {
    const block = agendaBlocksFor(agenda, at).find(
      (entry) =>
        entry.startMinute <= minute &&
        entry.endMinute > minute &&
        entry.venueId === currentVenueId &&
        (!entry.zoneId || !speaker.zoneId || entry.zoneId === speaker.zoneId),
    );
    return block && shareable(block) && knownSlot(block) ? [option(speaker.characterId, block, today)] : [];
  });
  const calendar = days.map((day) => {
    const date = agendaDateKey(day);
    const start = date === today ? minute + 1 : 0;
    return {
      date,
      start,
      schedules: schedules.map(({ speaker, agenda }) => ({
        actorId: speaker.characterId,
        blocks: agendaBlocksFor(agenda, day).filter((block) => block.endMinute > start),
      })),
    };
  });
  const upcoming = calendar.map(({ date, start, schedules }) =>
    schedules
      .flatMap(({ actorId, blocks }) =>
        blocks
          .filter((block) => block.startMinute >= start && shareable(block))
          .map((block) => option(actorId, block, date)),
      )
      .toSorted((a, b) => a.time.startMinute - b.time.startMinute),
  );
  const venueActivities = upcoming.flatMap((day) => day.filter(({ time }) => knownSlot(time)).slice(0, 2));
  const homeActivities = upcoming.flatMap((day) => day.filter(({ time }) => !time.venueId).slice(0, 1));
  const available = Object.fromEntries(
    schedules.map(({ speaker, agenda }, index) => [
      speaker.characterId,
      Object.fromEntries(
        calendar
          .filter(({ date }) => !agendaPersonalPlansPending(agenda, date))
          .map(({ date, start, schedules }) => [date, flexibleAgendaRanges(schedules[index].blocks, start)]),
      ),
    ]),
  );
  const latest = schedules
    .flatMap(({ speaker, agenda }) =>
      recentAgendaChanges(agenda, at).map((change) => ({ actorId: speaker.characterId, ...change })),
    )
    .toSorted((a, b) => b.changedAt.localeCompare(a.changedAt))[0];
  const activities = speakers.flatMap(({ characterId, doing }) => (doing ? [{ actorId: characterId, doing }] : []));
  const { changedAt: _at, ...recentChange } = latest ?? {};
  return {
    agendaOptions: [...[...current, ...venueActivities].slice(0, 16), ...homeActivities],
    ...(activities.length ? { activities } : {}),
    ...(schedules.length ? { available } : {}),
    ...(latest ? { recentChange } : {}),
  };
}
export function agendaViews(world: VillageState, holder: NonNullable<ReturnType<typeof continuityActor>>, now: Date) {
  return continuityViews(
    world.continuity,
    holder,
    now.toISOString(),
    continuityProtectionUnits(world.continuity, holder, episodeSourceGraph(world.episodes.records, holder)),
  );
}

function knownAgenda(
  world: VillageState,
  actorId: string,
  now: Date,
  onlyBookable = false,
  visible?: ContinuityView[],
) {
  const resident = world.villagers.find((row) => row.characterId === actorId);
  const player = continuityActor(world, "player");
  if (!resident || !player) throw notFound("That villager does not live here.");
  const actor = { id: actorId, incarnation: resident.incarnation };
  const pending: (AgendaAppointmentOffer & { booked: boolean; termsVersionId: string; assentLines: string[] })[] = [];
  const disclosures: NonNullable<AgendaWeek["disclosures"]> = [];
  const at = dateAt(world, now);
  const known = (visible ?? agendaViews(world, player, now)).flatMap<{
    id: string;
    time: AgendaTime;
    activity: string;
    source: "told" | "agreed";
    work?: true;
  }>((row) => {
    const offer = row.offer && world.continuity.records.find((record) => record.id === row.id)?.offer;
    const fact = offer
      ? world.continuity.versions.find((version) => version.id === offer.termsVersionId)?.agenda
      : row.version.agenda;
    if (!fact || fact.kind === "seen" || row.repaired || row.version.closed || fact.actorId !== actorId) return [];
    if (fact.kind !== "offer") {
      if (!row.version.about.some((subject) => subject.id === actorId && subject.incarnation === actor.incarnation))
        return [];
      if (!fact.available) return [{ ...fact, id: row.id, source: fact.kind }];
      const { date, startMinute, endMinute } = fact.time;
      disclosures.push({ id: row.id, date, startMinute, endMinute });
      return [];
    }
    if (
      !row.offer?.participants.some((party) => party.id === actorId && party.incarnation === actor.incarnation) ||
      !row.offer.participants.some((party) => party.id === "player" && party.incarnation === player.incarnation) ||
      !offer ||
      !["offered", "accepted"].includes(row.offer.state) ||
      !row.offer.contributions.some(
        (event) =>
          event.by === actorId &&
          (event.act === "offer" || event.act === "accept") &&
          event.sources.some(
            (source) =>
              sceneAppointmentOffer(source) ||
              ((source.kind === "speech" || (event.act === "offer" && source.kind === "written")) &&
                source.perceptions.some((reader) => reader.actorId === "player" && reader.channel === "words")),
          ),
      )
    )
      return [];
    const appointment = world.residentPlans.appointments?.find(
      (appointment) =>
        appointment.id === row.id &&
        appointment.playerIncarnation === player.incarnation &&
        appointment.resident.id === actor.id &&
        appointment.resident.incarnation === actor.incarnation,
    );
    const sameTerms = !appointment?.termsVersionId || appointment.termsVersionId === offer.termsVersionId;
    if (world.residentPlans.appointmentRepairs?.[row.id] && sameTerms)
      return appointment && !appointment.cancelled
        ? [{ id: row.id, time: appointment.time, activity: appointment.activity, source: "agreed" as const }]
        : [];
    const reservation =
      appointment && memoryHash(appointment.time) === memoryHash(fact.time) && appointment.activity === fact.activity
        ? appointment
        : undefined;
    if (reservation?.cancelled && sameTerms) return [];
    const booked = !!reservation && !reservation.cancelled;
    const venue = findLocation(world, fact.time.venueId);
    const zone = venue && resolveVenueZone(venue, fact.time.zoneId ?? "exterior");
    const initialEpisodes = new Set(
      offer.events.find((event) => event.act === "offer")?.sources.map((source) => source.episodeId),
    );
    const assentLines =
      offer.proposer.id === "player"
        ? row.offer.contributions.flatMap((event) =>
            event.by === actorId && event.act === "accept"
              ? event.sources
                  .filter(
                    (proof) =>
                      proof.kind === "speech" &&
                      proof.actorId === actorId &&
                      !initialEpisodes.has(proof.episodeId) &&
                      proof.perceptions.some((reader) => reader.actorId === "player" && reader.channel === "words"),
                  )
                  .map((proof) => proof.unitId)
              : [],
          )
        : [];
    if (
      (fact.confirmable || assentLines.length || booked) &&
      venue &&
      zone &&
      calendarAt(at, fact.time.date, fact.time.startMinute) > now &&
      (!onlyBookable || booked || !appointmentConflict(world, resident, player, fact.time, at, appointment?.id))
    )
      pending.push({
        id: row.id,
        token: memoryHash([villageWorldScope(world), player, actor, offer.termsVersionId, fact.time, fact.activity]),
        time: fact.time,
        activity: fact.activity,
        place: zone.kind === "exterior" ? venue.name : `${venue.name}, ${zone.name}`,
        booked,
        assentLines,
        termsVersionId: offer.termsVersionId,
      });
    return booked ? [{ ...fact, id: row.id, source: "agreed" as const }] : [];
  });
  return { resident, actor, player, known, pending, disclosures };
}

/** Only the player’s current, read copy of this exact signed letter can expose the confirmation. */
export function letterAppointment(world: VillageState, actorId: string, sourceHash: string, now: Date) {
  if (!world.villagers.some((v) => v.characterId === actorId)) return;
  const row = knownAgenda(world, actorId, now, true).pending.find((p) =>
    world.continuity.versions
      .find((v) => v.id === p.termsVersionId)
      ?.sources.some((s) => s.kind === "written" && s.actorId === actorId && s.fingerprint === sourceHash),
  );
  if (!row || row.booked) return;
  const { booked: _booked, termsVersionId: _terms, assentLines: _lines, ...meeting } = row;
  return meeting;
}

export function sceneAppointmentChoices(world: VillageState, scene: VenueScene, now: Date) {
  if (
    scene.status !== "active" ||
    (scene.operation && scene.operation.status !== "complete") ||
    (scene.villageSeed && scene.villageSeed !== world.seed)
  )
    return [];
  const published = sceneLineVisibility(scene.submissions);
  const lines = scene.lines.filter(
    (line) => line.speakerId !== "player" && published(line) && !line.contactHidden && line.heardBy.includes("player"),
  );
  if (!lines.length) return [];
  const player = continuityActor(world, "player");
  let heard: ReturnType<typeof actorEpisodeViews> | undefined;
  const plans = scene.submissions.filter((turn) => turn.plan && turn.episodeId);
  return [...new Set([...lines.map((line) => line.speakerId), ...plans.map((turn) => turn.targetId)])].flatMap(
    (actorId) => {
      if (!world.villagers.some((resident) => resident.characterId === actorId)) return [];
      const { pending } = knownAgenda(world, actorId, now, true);
      return pending.flatMap(({ id, token, booked, termsVersionId, assentLines, activity, time, place }) => {
        if (booked) return [];
        const terms = world.continuity.versions.find((version) => version.id === termsVersionId);
        const decision = terms?.sources.find(sceneAppointmentOffer);
        const turn = decision && plans.find((row) => row.episodeId === decision.episodeId && row.targetId === actorId);
        const line = lines.find(
          (candidate) =>
            (turn?.replyLineIds?.includes(candidate.id) && candidate.heardBy.includes(actorId)) ||
            (candidate.speakerId === actorId &&
              (assentLines.includes(candidate.id) ||
                (heard ??= player ? actorEpisodeViews(world.episodes, world.continuity, player) : []).some(
                  ({ episode, view }) =>
                    episode.arrangementDiscussions?.some(
                      (row) =>
                        row.requestId === id &&
                        row.termsKey === memoryHash(termsVersionId) &&
                        row.lineId === candidate.id,
                    ) &&
                    view?.segments.some(
                      (s) =>
                        s.channel === "words" &&
                        s.speakerId === actorId &&
                        s.id === candidate.id &&
                        s.text === candidate.content,
                    ),
                ) ||
                (candidate.agendaDetail &&
                  terms?.sources.some(
                    (source) =>
                      source.kind === "speech" && source.actorId === actorId && source.unitId === candidate.id,
                  )))),
        );
        if (!line) return [];
        const detail =
          line.agendaDetail ??
          [activity, time.date, workTime(time.startMinute) + "–" + workTime(time.endMinute), place].join(", ");
        return [
          {
            id,
            actorId,
            name: turn
              ? (scene.participants.find((resident) => resident.characterId === actorId)?.name ?? line.name)
              : line.name,
            token,
            terms: detail,
            today: agendaDateKey(dateAt(world, now)),
            activity,
            place,
            time: { date: time.date, startMinute: time.startMinute, endMinute: time.endMinute },
          },
        ];
      });
    },
  );
}

export function sceneBookedDiscussions(world: VillageState, scene: VenueScene, now: Date) {
  if (scene.status !== "active" || (scene.villageSeed && world.seed !== scene.villageSeed)) return [];
  const player = continuityActor(world, "player");
  if (!player) return [];
  const at = dateAt(world, now);
  const bookings = currentAppointments(world, at).filter((booking) => !booking.cancelled);
  if (!bookings.length) return [];
  const playerViews = agendaViews(world, player, now);
  return bookings.flatMap((booking) => {
    const actor = continuityActor(world, booking.resident.id);
    if (
      !actor ||
      !scene.activeIds.includes(actor.id) ||
      contactPosition(scene, actor.id) !== scene.zoneId ||
      !playerViews.some(
        (view) => view.id === booking.id && recalledAppointment(world, view, at)?.status === "confirmed",
      ) ||
      !agendaViews(world, actor, now).some(
        (view) => view.id === booking.id && recalledAppointment(world, view, at)?.status === "confirmed",
      )
    )
      return [];
    const venue = findLocation(world, booking.time.venueId);
    const zone = venue && resolveVenueZone(venue, booking.time.zoneId ?? "exterior");
    if (!venue || !zone) return [];
    const place = zone.kind === "exterior" ? venue.name : venue.name + ", " + zone.name;
    return [
      {
        id: booking.id,
        actorId: actor.id,
        token: memoryHash([
          villageWorldScope(world),
          scene.id,
          scene.sceneRevision,
          booking,
          world.residentPlans.appointmentRepairs?.[booking.id] ?? null,
        ]),
        terms: [
          booking.activity,
          booking.time.date,
          workTime(booking.time.startMinute) + "–" + workTime(booking.time.endMinute),
          place,
        ].join(", "),
      },
    ];
  });
}

/** Attach the live booking only to a participant's surviving view of its original offer. */
/** The first in-person exchange during a confirmed booking counts once, even across reloads. */
export function meetingHere(world: VillageState, scene: VenueScene, now: Date) {
  if (!world.residentPlans.appointments?.length) return;
  const local = dateAt(world, now);
  const eligible = world.residentPlans.appointments.find(
    ({ time, id, cancelled }) =>
      !cancelled &&
      time.venueId === scene.placeId &&
      (time.zoneId ?? "exterior") === scene.zoneId &&
      time.date === agendaDateKey(local) &&
      calendarAt(local, time.date, time.startMinute) <= local &&
      local < calendarAt(local, time.date, time.endMinute) &&
      !world.episodes.records.some((e) => e.attended?.booking === id),
  );
  if (!eligible || !sceneBookedDiscussions(world, scene, now).some((row) => row.id === eligible.id)) return;
  return { actorId: eligible.resident.id, booking: eligible.id };
}

export function appointmentTerms(world: VillageState, id: string) {
  const termsId = world.continuity.records.find((row) => row.id === id)?.offer?.termsVersionId;
  return world.continuity.versions.find((row) => row.id === termsId);
}
export function recalledAppointment(world: VillageState, view: ContinuityView, now: ZonedDate) {
  const holder = view.holder;
  if (
    !view.current ||
    view.repaired ||
    view.version.closed ||
    holder.kind !== "actor" ||
    !view.offer?.participants.some((person) => person.id === holder.id && person.incarnation === holder.incarnation)
  )
    return;
  const version = appointmentTerms(world, view.id);
  const terms = version?.agenda,
    termsId = version?.id;
  if (terms?.kind !== "offer" || (holder.id !== "player" && holder.id !== terms.actorId)) return;
  const booking = world.residentPlans.appointments?.find((row) => row.id === view.id);
  const repaired = world.residentPlans.appointmentRepairs?.[view.id];
  if (!booking) {
    if (calendarAt(now, terms.time.date, terms.time.startMinute) <= now) return { status: "expired" };
    return repaired ? { status: "removed" } : undefined;
  }
  if (
    booking.termsVersionId !== termsId ||
    booking.resident.id !== terms.actorId ||
    !view.offer.participants.some(
      (person) => person.id === "player" && person.incarnation === booking.playerIncarnation,
    ) ||
    !view.offer.participants.some(
      (person) => person.id === booking.resident.id && person.incarnation === booking.resident.incarnation,
    ) ||
    continuityActor(world, "player")?.incarnation !== booking.playerIncarnation ||
    continuityActor(world, booking.resident.id)?.incarnation !== booking.resident.incarnation ||
    (!repaired && (terms.activity !== booking.activity || memoryHash(terms.time) !== memoryHash(booking.time)))
  )
    return;
  if (booking.cancelled) return { status: "cancelled" };
  const past = calendarAt(now, booking.time.date, booking.time.endMinute) <= now;
  return { status: past ? "past" : "confirmed", activity: booking.activity, time: booking.time };
}

/** Project only terms that survive each participant's current view. A past slot does not prove attendance. */
export function sceneAppointmentFacts(
  world: VillageState,
  writerIds: readonly string[],
  views: readonly ContinuityView[],
  now: ZonedDate,
  audience?: readonly string[],
) {
  const today = Date.parse(agendaDateKey(now));
  const confirmedAppointments = [],
    recentAppointments = [];
  for (const booking of world.residentPlans.appointments ?? []) {
    if (!writerIds.includes(booking.resident.id)) continue;
    const time = booking.time;
    const days = (Date.parse(time.date) - today) / 86_400_000;
    if (days < -1) continue;
    const knownBy = views.flatMap((view) =>
      view.id === booking.id && view.holder.kind === "actor" && recalledAppointment(world, view, now)
        ? [view.holder.id]
        : [],
    );
    if (!knownBy.length || audience?.some((id) => !knownBy.includes(id))) continue;
    const venue = findLocation(world, time.venueId);
    const zone = venue && resolveVenueZone(venue, time.zoneId ?? "exterior");
    if (!venue || !zone) continue;
    const place = zone.kind === "exterior" ? venue.name : venue.name + ", " + zone.name;
    const when =
      (days === 0 ? "today" : days === 1 ? "tomorrow" : days === -1 ? "yesterday" : time.date) +
      " " +
      workTime(time.startMinute) +
      "–" +
      workTime(time.endMinute);
    const past = calendarAt(now, time.date, time.endMinute) <= now;
    const status = booking.cancelled
      ? "cancelled"
      : past
        ? "slot ended"
        : calendarAt(now, time.date, time.startMinute) <= now
          ? "underway"
          : "upcoming";
    const fact = { resident: booking.resident.id, with: "player", activity: booking.activity, status, when, place };
    if (booking.cancelled || past) recentAppointments.push(fact);
    else confirmedAppointments.push({ ...fact, time, knownBy });
  }
  return {
    ...(confirmedAppointments.length && { confirmedAppointments }),
    ...(recentAppointments.length && { recentAppointments: recentAppointments.slice(-3) }),
  };
}

/** Only player-visible facts, authorized work terms and the player's own agreements belong here. */
export function playerAgenda(world: VillageState, now: Date): PlayerWeek {
  const at = dateAt(world, now);
  const days: PlayerWeek["days"] = Array.from({ length: 7 }, (_, index) => {
    const date = dayOffset(at, index);
    return { date: agendaDateKey(date), weekday: VILLAGE_WEEKDAYS[(date.getDay() + 6) % 7]!, entries: [] };
  });
  const residents = world.villagers.map((row) => ({ id: row.characterId, name: row.cardSnapshot.name }));
  const week = {
    worldScope: villageWorldScope(world),
    minuteOfDay: at.getHours() * 60 + at.getMinutes(),
    days,
    residents,
  };
  // The planner allows an appointment beyond this week. Keep only dates with a known meeting.
  const later = new Map<string, PlayerWeek["days"][number]>();
  function datePage(key: string, meeting: boolean) {
    const existing = days.find((d) => d.date === key);
    if (existing || !meeting || key <= days[6]!.date) return existing;
    if (!later.has(key))
      later.set(key, {
        date: key,
        weekday: VILLAGE_WEEKDAYS[(calendarAt(at, key, 720).getDay() + 6) % 7]!,
        entries: [],
      });
    return later.get(key);
  }
  const player = continuityActor(world, "player");
  if (!player) return week;
  const visible = agendaViews(world, player, now);
  const bookings = currentAppointments(world, at);
  // Only an existing map destination can open About. A remembered name is
  // still useful after access changes, but does not grant a route or a Zone.
  const destination = ({ venueId, zoneId }: Pick<AgendaTime, "venueId" | "zoneId">) => {
    const venue = world.venues.find((v) => v.id === venueId);
    const zone = venue && resolveVenueZone(venue, zoneId ?? "exterior");
    const known = world.worldPlaces.places[venueId]?.knownBy;
    if (
      !venue ||
      (known && !known.includes("player")) ||
      !zone ||
      zoneClosed(zone) ||
      zone.ownerId ||
      (zone.kind !== "exterior" && (zone.kind !== "public" || !zone.seen)) ||
      (zone.access && (zone.access.mode !== "public" || zone.access.accompanied))
    )
      return;
    const access = evaluateZoneAccess(venue, zone, "player", { at, environment: world.narrative });
    if (access.allowed || access.reason === "outside-hours") return { venueId };
  };
  // Restore bookings the player still believes are in force before subtracting busy hours.
  // An unread withdrawal must not open a gap in the player's Agenda.
  for (const row of visible) {
    if (!row.offer || recalledAppointment(world, row, at)?.status !== "cancelled") continue;
    const booking = bookings.find((b) => b.id === row.id && b.cancelled);
    const person = residents.find((r) => r.id === booking?.resident.id);
    if (!booking || !person) continue;
    const day = datePage(booking.time.date, true);
    const venue = findLocation(world, booking.time.venueId);
    const zone = venue && resolveVenueZone(venue, booking.time.zoneId ?? "exterior");
    const closed = world.continuity.records
      .find((r) => r.id === row.id)
      ?.offer?.events.find((e) => e.act === "refuse" || e.act === "withdraw");
    const unseen = !booking.cancelledByPlayer && closed && !row.version.offerEvents?.includes(closed.id);
    const prior = { ...booking };
    delete prior.cancelled;
    day?.entries.push({
      actorId: person.id,
      name: person.name,
      activity: booking.activity,
      ...(unseen
        ? { source: "agreed" as const, action: { id: row.id, token: appointmentCancellationToken(world, prior) } }
        : { source: "cancelled" as const }),
      startMinute: booking.time.startMinute,
      endMinute: booking.time.endMinute,
      ...(venue && zone
        ? { ...destination(booking.time), place: zone.kind === "exterior" ? venue.name : venue.name + ", " + zone.name }
        : {}),
    });
  }
  const shifts = world.venues.flatMap((venue) =>
    (projectVenueAccess(venue, "player")?.work ?? []).map((work) => ({ venue, work })),
  );
  for (const { id: actorId, name } of residents) {
    const { known, pending, disclosures } = knownAgenda(world, actorId, now, true, visible);
    const add = (
      time: Omit<AgendaTime, "venueId"> & { venueId?: string },
      activity: string,
      source: PlayerPlan["source"],
      place?: string,
      action?: PlayerPlan["action"],
    ) => {
      const day = datePage(time.date, source === "agreed" || source === "invitation");
      if (!day) return;
      day.entries.push({
        actorId,
        name,
        startMinute: time.startMinute,
        endMinute: time.endMinute,
        activity,
        source,
        ...(place ? { place, ...(time.venueId && destination({ venueId: time.venueId, zoneId: time.zoneId })) } : {}),
        ...(action ? { action } : {}),
      });
    };
    for (const { venue, work } of shifts) {
      if (work.characterId !== actorId) continue;
      const zone = resolveVenueZone(venue, work.zoneId);
      for (const day of days) {
        if (!work.days.some((weekday) => weekday === day.weekday)) continue;
        add(
          { ...work, venueId: venue.id, date: day.date },
          work.activity,
          "work",
          zone?.seen ? venue.name + ", " + zone.name : venue.name,
        );
      }
    }
    for (const { id, time, activity, source, work } of known) {
      const venue = findLocation(world, time.venueId);
      const zone = venue && resolveVenueZone(venue, time.zoneId ?? "exterior");
      if (source === "agreed" && (!venue || !zone)) continue;
      const place =
        zone && zone.kind !== "exterior" && (source === "agreed" || zone.seen)
          ? venue!.name + ", " + zone.name
          : venue?.name;
      const booking = source === "agreed" && bookings.find((row) => row.id === id && !row.cancelled);
      add(
        time,
        activity,
        work ? "work" : source,
        place,
        booking ? { id, token: appointmentCancellationToken(world, booking) } : undefined,
      );
    }
    // Reconcile only with commitments the player knows. A hidden edit must not redraw the book.
    for (const free of disclosures) {
      const day = days.find((d) => d.date === free.date);
      if (!day) continue;
      const commitments = day.entries
        .filter((e) => e.actorId === actorId && (e.source === "agreed" || e.source === "work"))
        .sort((a, b) => a.startMinute - b.startMinute);
      let startMinute = free.startMinute;
      for (const busy of commitments) {
        if (busy.startMinute >= free.endMinute) break;
        if (busy.startMinute > startMinute) add({ ...free, startMinute, endMinute: busy.startMinute }, "Free", "free");
        startMinute = Math.max(startMinute, busy.endMinute);
      }
      if (startMinute < free.endMinute) add({ ...free, startMinute }, "Free", "free");
    }
    for (const { id, token, activity, time, place, booked } of pending) {
      if (!booked) add(time, activity, "invitation", place, { id, token });
    }
  }
  days.push(...[...later.values()].sort((a, b) => a.date.localeCompare(b.date)));
  for (const day of days) {
    const unique = new Map<string, PlayerPlan>();
    for (const row of day.entries) {
      const key = JSON.stringify([
        row.actorId,
        row.startMinute,
        row.endMinute,
        row.activity,
        row.place,
        row.venueId,
        row.action?.id,
        row.source === "work" ? "told" : row.source,
      ]);
      if (!unique.has(key) || row.source === "work") unique.set(key, row);
    }
    day.entries = [...unique.values()].sort(
      (a, b) =>
        a.startMinute - b.startMinute ||
        Number(b.source === "agreed") - Number(a.source === "agreed") ||
        a.endMinute - b.endMinute ||
        a.name.localeCompare(b.name),
    );
  }
  return week;
}

export function agendaWeek(world: VillageState, actorId: string, now: Date, inspect: boolean): AgendaWeek {
  const { resident, actor, player, known, pending, disclosures } = knownAgenda(world, actorId, now, true);
  const at = dateAt(world, now);
  const confirmed = currentAppointments(world, at)
    .filter(
      (entry) =>
        !entry.cancelled &&
        entry.resident.id === actor.id &&
        entry.resident.incarnation === actor.incarnation &&
        entry.playerIncarnation === player.incarnation,
    )
    .map((entry) => {
      const control = { id: entry.id, token: appointmentCancellationToken(world, entry) };
      if (!known.some(({ id, source }) => id === entry.id && source === "agreed"))
        return { ...control, activity: "Booked appointment" };
      const venue = findLocation(world, entry.time.venueId);
      const zone = venue && resolveVenueZone(venue, entry.time.zoneId ?? "exterior");
      return venue && zone
        ? {
            ...control,
            time: entry.time,
            activity: entry.activity,
            place: zone.kind === "exterior" ? venue.name : `${venue.name}, ${zone.name}`,
          }
        : { ...control, activity: "Booked appointment" };
    });
  const privateAppointments = new Set(confirmed.filter((entry) => !("time" in entry)).map((entry) => entry.id));
  const profile = resident.agenda?.routineProfile;
  const generatedActivities = new Set(profile?.baseWeek ? [] : profile?.activities.map(({ activity }) => activity));
  return {
    ...(confirmed.length ? { confirmed } : {}),
    ...(disclosures.length ? { disclosures: disclosures.slice(-12) } : {}),
    visibility: inspect ? "inspect" : "known",
    ...(pending.some((offer) => !offer.booked)
      ? {
          pending: pending
            .filter((offer) => !offer.booked)
            .slice(-12)
            .map(({ booked: _booked, termsVersionId: _terms, assentLines: _sources, ...offer }) => offer),
        }
      : {}),
    days: Array.from({ length: 7 }, (_, offset) => {
      const day = dayOffset(at, offset),
        date = agendaDateKey(day);
      const visible = known.filter((row) => row.time.date === date);
      const effective = resident.agenda ? agendaBlocksFor(resident.agenda, day).filter(scheduledAgendaActivity) : [];
      const authoredShifts = new Set(
        resident.agenda?.reservations
          ?.filter((row) => row.dateKey === date && row.source === "work")
          .map(({ activity }) => activity),
      );
      const times: (Omit<AgendaTime, "date"> & {
        activity: string;
        label?: string;
        purpose?: VillageAgendaBlock["purpose"];
        restKind?: VillageAgendaBlock["restKind"];
        source?: "told" | "agreed";
      })[] = inspect
        ? effective.map((block) => {
            const activity =
              !block.commitmentId &&
              !resident.agenda?.repairedDays?.includes(date) &&
              !authoredShifts.has(block.activity) &&
              generatedActivities.has(block.activity)
                ? generatedAgendaActivityLabel(block.activity)
                : block.activity;
            return {
              ...block,
              activity,
              ...(activity !== block.activity ? { label: activity.split(",", 1)[0] } : {}),
              ...(!inspect && block.commitmentId && privateAppointments.has(block.commitmentId)
                ? { activity: "Booked appointment", venueId: "", zoneId: undefined }
                : {}),
              source: visible.find(
                (row) =>
                  row.source === "agreed" &&
                  row.id === block.commitmentId &&
                  row.time.startMinute <= block.startMinute &&
                  row.time.endMinute >= block.endMinute &&
                  row.time.venueId === block.venueId,
              )?.source,
            };
          })
        : visible.map(({ time, activity, source }) => ({ ...time, activity, source }));
      const blocks = times.map(
        ({ startMinute, endMinute, activity, label, purpose, restKind, venueId, zoneId, source }) => {
          const venue = findLocation(world, venueId);
          const zone = venue && zoneId && resolveVenueZone(venue, zoneId);
          return {
            startMinute,
            endMinute,
            activity,
            ...(label ? { label } : {}),
            ...(restingAgendaBlock({ purpose, restKind }) ? { resting: true as const } : {}),
            ...(venue ? { place: zone && (inspect || zone.seen || source === "agreed") ? zone.name : venue.name } : {}),
            ...(source ? { source } : {}),
          };
        },
      );
      return {
        date,
        weekday: VILLAGE_WEEKDAYS[(day.getDay() + 6) % 7]!,
        ...(inspect && resident.agenda && agendaPersonalPlansPending(resident.agenda, date)
          ? { personalPlansPending: true as const }
          : {}),
        blocks: [...new Map(blocks.map((block) => [memoryHash(block), block])).values()].sort(
          (a, b) => a.startMinute - b.startMinute,
        ),
      };
    }),
  };
}

function visitFits(world: VillageState, actor: string, time: AgendaTime, at: Date) {
  const venue = findLocation(world, time.venueId);
  const zone = venue && resolveVenueZone(venue, time.zoneId ?? "exterior");
  if (!venue || !zone || zoneClosed(zone)) return false;
  return Array.from({ length: time.endMinute - time.startMinute }, (_, offset) => {
    const when = calendarAt(at, time.date, time.startMinute + offset);
    return appointmentEntry(venue, zone, actor, when);
  }).every(Boolean);
}

/** Administrative correction changes the current booking, retaining its original witnessed terms. */
export function repairSceneAppointment(
  world: VillageState,
  id: string,
  next: { time: AgendaTime; activity: string } | null,
  instant: string,
  operationId: string,
) {
  const rows = world.residentPlans.appointments ?? [],
    row = rows.find((entry) => entry.id === id);
  memoryRequire(row && !row.cancelled, "This agreed plan changed. Reopen the Agenda.");
  (world.residentPlans.appointmentRepairs ??= {})[id] = { operationId, at: instant };
  world.residentPlans.appointments = rows.filter((entry) => entry.id !== id);
  refreshAgendaReservations(world);
  if (!next) return;
  const now = dateAt(world, new Date(instant)),
    { time, activity } = next;
  const resident = world.villagers.find(
    (entry) => entry.characterId === row.resident.id && entry.incarnation === row.resident.incarnation,
  );
  const start = calendarAt(now, time.date, time.startMinute),
    end = calendarAt(now, time.date, time.endMinute);
  memoryRequire(
    resident?.agenda &&
      row.playerIncarnation === continuityActor(world, "player")?.incarnation &&
      activity.trim() &&
      activity.length <= 240 &&
      Number.isInteger(time.startMinute) &&
      Number.isInteger(time.endMinute) &&
      time.startMinute >= 0 &&
      time.endMinute <= 1440 &&
      time.endMinute > time.startMinute &&
      start.getTime() > now.getTime() &&
      end.getTime() - start.getTime() === (time.endMinute - time.startMinute) * 60000 &&
      start.getHours() * 60 + start.getMinutes() === time.startMinute &&
      visitFits(world, resident.characterId, time, now) &&
      visitFits(world, "player", time, now) &&
      zoneActivityFits(
        world,
        [resident.characterId],
        time.venueId,
        time.zoneId ?? "exterior",
        time.startMinute,
        time.endMinute,
        start,
      ) &&
      !world.residentPlans.appointments.some(
        (other) =>
          !other.cancelled &&
          other.time.date === time.date &&
          (other.playerIncarnation === row.playerIncarnation || other.resident.id === resident.characterId) &&
          other.time.startMinute < time.endMinute &&
          other.time.endMinute > time.startMinute,
      ),
    "The agreed plan is past, inaccessible, or overlaps another commitment.",
  );
  let covered = time.startMinute;
  for (const block of agendaBlocksFor(resident.agenda, start)) {
    if (block.endMinute <= covered || block.startMinute >= time.endMinute) continue;
    if (block.startMinute > covered || !flexibleAgendaBlock(block) || restingAgendaBlock(block)) break;
    covered = block.endMinute;
  }
  memoryRequire(covered >= time.endMinute, "That person already has a commitment during this time.");
  world.residentPlans.appointments.push({ ...row, time, activity });
  refreshAgendaReservations(world);
}

export function sceneAgendaEvidence(
  world: VillageState,
  write: ContinuityWrite,
  readset: NarrationReadset,
  sources: ContinuityEvidence[],
  acceptedAt: string,
) {
  const evidence = write.agenda;
  if (!evidence) return;
  const { actorId, time, kind } = evidence;
  const actor = continuityActor(world, actorId);
  const resident = world.villagers.find((row) => row.characterId === actorId);
  memoryRequire(resident?.agenda && !readset.visitorIds?.includes(actorId), NO_RESIDENT_AGENDA);
  memoryRequire(
    actor &&
      write.holders.some((row) => row.kind === "actor" && row.id === "player") &&
      write.about?.some((row) => row.id === actorId && row.incarnation === actor.incarnation) &&
      !write.target &&
      !write.retire &&
      !write.parentId &&
      !write.relationship,
    "Agenda evidence requires this resident and the player's exact knowledge",
  );
  const current = sources.filter((source) => source.episodeId === readset.source.episodeId);
  const heardResident = current.some(
    (source) =>
      source.kind === "speech" &&
      source.actorId === actorId &&
      source.perceptions.some((row) => row.actorId === "player" && row.channel === "words"),
  );
  if (evidence.available) {
    const contains = ([start, end]: [number, number]) => start <= time.startMinute && end >= time.endMinute;
    const at = dateAt(world, new Date(acceptedAt));
    memoryRequire(
      kind === "told" &&
        !time.venueId &&
        !time.zoneId &&
        heardResident &&
        !write.offer &&
        write.class === "information" &&
        readset.agendaAvailability?.[actorId]?.[time.date]?.some(contains) &&
        !agendaPersonalPlansPending(resident.agenda, time.date) &&
        flexibleAgendaRanges(agendaBlocksFor(resident.agenda, calendarAt(at, time.date, time.startMinute)), 0).some(
          contains,
        ),
      "The resident did not share an available window from this Agenda",
    );
    evidence.activity = "Free time";
    return;
  }
  if (kind === "offer") {
    if (readset.explicitPlanning) {
      const plan = readset.proposedTime;
      memoryRequire(
        plan &&
          plan.actorId === actorId &&
          plan.activity === evidence.activity &&
          time.date === plan.time.date &&
          time.startMinute === plan.time.startMinute &&
          time.endMinute === plan.time.endMinute &&
          time.venueId === plan.time.venueId &&
          (time.zoneId ?? "exterior") === (plan.time.zoneId ?? "exterior"),
        "The appointment must match the player's proposed terms.",
      );
    }
    time.zoneId ??= "exterior";
    const venue = findLocation(world, time.venueId);
    const zone = venue && resolveVenueZone(venue, time.zoneId);
    memoryRequire(
      readset.agendaVenues &&
        write.offer &&
        write.offer.participants.length === 2 &&
        write.holders.some((row) => row.kind === "actor" && row.id === actorId) &&
        write.offer.participants.includes(actorId) &&
        write.offer.participants.includes("player") &&
        current.some(
          (source) =>
            (sceneAppointmentOffer(source) &&
              readset.explicitPlanning &&
              readset.focusedDecision?.offered &&
              actorId === source.actorId &&
              write.offer!.proposer === actorId &&
              write.offer!.participants.every((id) =>
                source.perceptions.some((p) => p.actorId === id && p.channel === "private"),
              )) ||
            (source.kind === "speech" &&
              source.actorId === write.offer!.proposer &&
              source.act === "offer" &&
              write.offer!.participants.every(
                (id) =>
                  source.actorId === id ||
                  source.perceptions.some((row) => row.actorId === id && row.channel === "words"),
              )),
        ),
      "An Agenda offer needs spoken terms heard by both parties",
    );
    memoryRequire(
      venue &&
        zone &&
        time.endMinute > time.startMinute &&
        readset.agendaVenues.some((venue) => {
          const index = venue.zones.indexOf(time.zoneId ?? "exterior");
          return (
            venue.id === time.venueId && index >= 0 && (!venue.speakers || venue.speakers[index]?.includes(actorId))
          );
        }) &&
        calendarAt(
          new ZonedDate(readset.calendar.instant, readset.calendar.timeZone),
          time.date,
          time.startMinute,
        ).getTime() > Date.parse(readset.calendar.instant),
      "The appointment needs a future slot and a supplied location",
    );
    if (readset.validateAppointmentAvailability && evidence.confirmable) {
      const player = continuityActor(world, "player");
      memoryRequire(
        player && !appointmentConflict(world, resident, player, time, dateAt(world, new Date(acceptedAt))),
        "The offered appointment is unavailable",
      );
    }
    return;
  }
  memoryRequire(!write.offer && write.class === "information", "Agenda discoveries describe existing routines");
  const offered = readset.agendaOptions?.find(
    (row) =>
      row.actorId === actorId &&
      row.time.date === time.date &&
      row.time.venueId === time.venueId &&
      row.time.zoneId === time.zoneId &&
      row.time.startMinute <= time.startMinute &&
      row.time.endMinute >= time.endMinute,
  );
  const at = new ZonedDate(readset.calendar.instant, readset.calendar.timeZone);
  const date = calendarAt(at, time.date, time.startMinute);
  const block = agendaBlocksFor(resident.agenda, date).find(
    (row) =>
      row.venueId === time.venueId &&
      row.zoneId === time.zoneId &&
      row.startMinute <= time.startMinute &&
      row.endMinute >= time.endMinute &&
      row.activity === offered?.activity,
  );
  memoryRequire(offered && block, "The discovered Agenda entry changed or was not supplied");
  if (kind === "told") {
    memoryRequire(
      offered.time.startMinute === time.startMinute && offered.time.endMinute === time.endMinute && heardResident,
      "The player did not hear the resident share this Agenda entry",
    );
  } else {
    // Older saved Scene replies can still contain sightings.
    const minute = at.getHours() * 60 + at.getMinutes();
    memoryRequire(
      time.date === agendaDateKey(at) &&
        time.startMinute === minute &&
        time.endMinute === minute + 1 &&
        readset.source.scene.placeId === time.venueId &&
        current.some(
          (source) =>
            source.kind === "observation" &&
            source.positions?.player === time.zoneId &&
            source.positions?.[actorId] === time.zoneId &&
            source.perceptions.some((row) => row.actorId === "player" && row.channel === "sight"),
        ),
      "An observed Agenda entry needs actual sight at that time and place",
    );
  }
  // Remember the type of the exact disclosed block, never infer it from later private plans.
  if (kind === "told" && offered.work) evidence.work = true;
  evidence.activity = kind === "seen" ? "Seen here" : offered.activity;
}

export function cloneAppointmentState(state: VillageState): VillageState {
  return {
    ...state,
    residentPlans: { ...state.residentPlans },
    villagers: state.villagers.map((resident) => ({
      ...resident,
      agenda: resident.agenda && { ...resident.agenda },
    })),
  };
}

export function availableProposalAppointment(world: VillageState, actor: string, time: AgendaTime, instant: string) {
  const resident = world.villagers.find((r) => r.characterId === actor),
    player = continuityActor(world, "player");
  return (
    !!resident && !!player && !appointmentConflict(world, resident, player, time, dateAt(world, new Date(instant)))
  );
}

export function assertCurrentOfferDecision(
  world: VillageState,
  write: ContinuityWrite,
  capturedAt: string,
  acceptedAt = capturedAt,
) {
  if (write.accept && write.target) {
    const offer = world.continuity.records.find((row) => row.id === write.target!.id)?.offer;
    const fact =
      offer?.proposer.id === "player" && world.continuity.versions.find((v) => v.id === offer.termsVersionId)?.agenda;
    if (fact && fact.kind === "offer" && fact.actorId === write.accept)
      memoryRequire(
        availableProposalAppointment(world, write.accept, fact.time, acceptedAt),
        "The proposed appointment is no longer available.",
      );
  }
  const parties =
    write.offer?.participants ??
    (write.accept && write.target
      ? world.continuity.records.find((row) => row.id === write.target!.id)?.offer?.participants.map(({ id }) => id)
      : undefined);
  if (parties) memoryRequire(supportsMutualOffer(world, parties), INFORMAL_NPC_OFFER);
  const repair = write.closeOffer && write.target && world.residentPlans.appointmentRepairs?.[write.target.id];
  memoryRequire(
    !repair || Date.parse(capturedAt) > Date.parse(repair.at),
    "The appointment changed after this decision was captured.",
  );
}

export function applySceneAppointment(
  world: VillageState,
  continuity: VillageState["continuity"],
  write: ContinuityWrite,
  operationId: string,
  instant: string,
) {
  const root = write.target?.id ?? continuity.receipts[operationId]?.roots[0];
  const offer = continuity.records.find((row) => row.id === root)?.offer;
  const fact = offer && continuity.versions.find((row) => row.id === offer.termsVersionId)?.agenda;
  if (!root || !offer || fact?.kind !== "offer") return false;
  if (!write.closeOffer) return false;
  const now = dateAt(world, new Date(instant));
  const rows = currentAppointments(world, now);
  if (!rows.some((row) => row.id === root && !row.cancelled)) return false;
  saveAppointmentCancellation(world, rows, root);
  return true;
}

function saveAppointmentCancellation(
  world: VillageState,
  rows: ReturnType<typeof currentAppointments>,
  id: string,
  byPlayer = false,
) {
  const version = world.continuity.records.find((row) => row.id === id)?.offer?.termsVersionId;
  const terms = version && world.continuity.versions.find((row) => row.id === version)?.agenda;
  world.residentPlans.appointments = rows.map((row) => {
    if (row.id !== id) return row;
    // Older bookings may lack a terms reference. Only pin an unchanged, exact match.
    const pin =
      !row.termsVersionId &&
      !world.residentPlans.appointmentRepairs?.[id] &&
      terms &&
      terms.kind === "offer" &&
      terms.actorId === row.resident.id &&
      terms.activity === row.activity &&
      memoryHash(terms.time) === memoryHash(row.time);
    return {
      ...row,
      ...(pin ? { termsVersionId: version } : {}),
      ...(byPlayer ? { cancelledByPlayer: true as const } : {}),
      cancelled: true,
    };
  });
  refreshAgendaReservations(world);
}

function currentAppointments(world: VillageState, now: ZonedDate) {
  return (world.residentPlans.appointments ?? []).filter((row) => {
    const venue = findLocation(world, row.time.venueId);
    return (
      (row.cancelled || (!!venue && !!resolveVenueZone(venue, row.time.zoneId ?? "exterior"))) &&
      calendarAt(now, row.time.date, row.time.endMinute).getTime() > now.getTime() &&
      world.villagers.some(
        (resident) => resident.characterId === row.resident.id && resident.incarnation === row.resident.incarnation,
      )
    );
  });
}

function appointmentConflict(
  world: VillageState,
  resident: VillageState["villagers"][number],
  player: { incarnation: string },
  time: AgendaTime,
  now: ZonedDate,
  replacingId?: string,
) {
  const rows = currentAppointments(world, now);
  const residentId = resident.characterId;
  const start = calendarAt(now, time.date, time.startMinute);
  const end = calendarAt(now, time.date, time.endMinute);
  if (!(
    (rows.length < 64 || rows.some((row) => row.id === replacingId)) &&
    resident.agenda &&
    start.getTime() > now.getTime() &&
    end.getTime() - start.getTime() === (time.endMinute - time.startMinute) * 60_000 &&
    start.getHours() * 60 + start.getMinutes() === time.startMinute &&
    visitFits(world, residentId, time, now) &&
    visitFits(world, "player", time, now) &&
    zoneActivityFits(
      world,
      [residentId],
      time.venueId,
      time.zoneId ?? "exterior",
      time.startMinute,
      time.endMinute,
      start,
    ) &&
    !rows.some(
      (row) =>
        !row.cancelled &&
        (row.playerIncarnation === player.incarnation || row.resident.id === residentId) &&
        row.time.date === time.date &&
        row.time.startMinute < time.endMinute &&
        row.time.endMinute > time.startMinute,
    )
  ))
    return "The appointment is past, inaccessible, or overlaps another commitment";
  if (
    !flexibleAgendaRanges(agendaBlocksFor(resident.agenda, start), time.startMinute).some(
      ([from, to]) => from === time.startMinute && to >= time.endMinute,
    )
  )
    return "That resident is already committed during this appointment";
}

function appointmentCancellationToken(
  world: VillageState,
  entry: NonNullable<VillageState["residentPlans"]["appointments"]>[number],
) {
  return memoryHash(["cancel-appointment", villageWorldScope(world), entry]);
}

export function cancelAgendaAppointment(world: VillageState, actorId: string, token: string, instant: Date) {
  const resident = world.villagers.find((row) => row.characterId === actorId);
  const player = continuityActor(world, "player");
  const rows = currentAppointments(world, dateAt(world, instant));
  const selected = rows.find(
    (row) =>
      !row.cancelled &&
      row.resident.id === actorId &&
      row.resident.incarnation === resident?.incarnation &&
      row.playerIncarnation === player?.incarnation &&
      appointmentCancellationToken(world, row) === token,
  );
  if (!selected) throw conflict("That appointment changed. Refresh the Agenda.", "APPOINTMENT_CHANGED");
  saveAppointmentCancellation(world, rows, selected.id, true);
}

export function confirmAgendaAppointment(world: VillageState, actorId: string, token: string, instant: Date) {
  const { pending, resident: live, actor: resident, player } = knownAgenda(world, actorId, instant);
  const selected = pending.find((offer) => offer.token === token);
  const current = world.continuity.records.find((row) => row.id === selected?.id)?.offer;
  if (
    !selected ||
    !current ||
    current.termsVersionId !== selected.termsVersionId ||
    current.events.some((event) => event.act === "refuse" || event.act === "withdraw")
  )
    throw conflict("That appointment changed. Refresh the Agenda.", "APPOINTMENT_CHANGED");
  const now = dateAt(world, instant);
  const rows = currentAppointments(world, now);
  const { time, activity, id, termsVersionId } = selected;
  const previous = rows.find((row) => row.id === id);
  if (previous && !previous.cancelled) {
    if (previous.activity !== activity || memoryHash(previous.time) !== memoryHash(time))
      throw conflict("That appointment was already booked with a different slot.", "APPOINTMENT_CHANGED");
    return false;
  }
  const unavailable = appointmentConflict(world, live, player, time, now, previous?.id);
  if (unavailable) throw conflict(unavailable, "APPOINTMENT_UNAVAILABLE");
  world.residentPlans.appointments = [
    ...rows.filter((row) => row.id !== id),
    {
      id,
      resident,
      playerIncarnation: player.incarnation,
      termsVersionId,
      time: structuredClone(time),
      activity,
    },
  ];
  refreshAgendaReservations(world);
  return true;
}
