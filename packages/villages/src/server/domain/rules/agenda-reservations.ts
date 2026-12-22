import { agendaBlocksFor } from "./agenda-week.js";
import { refreshWorkReservations, workClock } from "./venue-work.js";
import { findLocation } from "./places.js";
import type { VillageState } from "../models/world.js";
import { resolveVenueZone } from "./venue-zones.js";
import { routineRevisionMatches } from "./wish-policy.js";
import { tripRevision } from "./visitors.js";
import { continuityActor } from "./continuity-actors.js";

type Agenda = NonNullable<VillageState["villagers"][number]["agenda"]>;
type Interval = { dateKey: string; startMinute: number; endMinute: number };

export function coincides(a: Interval, b: Interval) {
  return a.dateKey === b.dateKey && a.startMinute < b.endMinute && b.startMinute < a.endMinute;
}

/** Only an explicit invitation can compete with a promise. Work, rest and solo plans still apply. */
export function invitationAgenda(state: VillageState, agenda: Agenda) {
  return {
    ...agenda,
    reservations: agenda.reservations?.filter(
      (r) =>
        r.source !== "appointment" &&
        !(
          r.source === "social" &&
          state.residentPlans.plans.some(
            (p) => p.id === r.id && p.kind === "meeting" && p.followThrough && p.status === "planned",
          )
        ),
    ),
  };
}

export function competingPromises(state: VillageState, actor: string, time: Interval) {
  const agenda = state.villagers.find((v) => v.characterId === actor)?.agenda;
  if (!agenda?.reservations) return [];
  const retained = invitationAgenda(state, agenda).reservations;
  return agenda.reservations.filter((r) => coincides(r, time) && !retained?.includes(r));
}

/** Scene presence alone cannot credit two competing promises in the same room. */
export function chosenMeeting(state: VillageState, actor: string, id: string, at: Date) {
  const agenda = state.villagers.find((v) => v.characterId === actor)?.agenda;
  return (
    !agenda ||
    !agenda.reservations?.some((r) => r.id === id) ||
    agendaBlocksFor(agenda, at).some((b) => b.commitmentId === id)
  );
}

/** Accepting an overlapping invitation chooses it over the promises considered then.
 * Store the choice once. A cancellation exposes the next viable promise again. */
export function attendanceChoice(state: VillageState, actors: string[], time: Interval) {
  if (!actors.some((id) => competingPromises(state, id, time).length)) return {};
  return {
    attendanceOrder:
      1 +
      Math.max(
        0,
        ...[...state.residentPlans.plans, ...(state.residentPlans.appointments ?? [])].map(
          (row) => row.attendanceOrder ?? 0,
        ),
      ),
  };
}

/** All Agenda consumers receive the same claims from resident plans and agreements. */
export function refreshAgendaReservations(state: VillageState): void {
  for (const resident of state.villagers) if (resident.agenda) resident.agenda.reservations = [];
  for (const plan of state.residentPlans.plans) {
    if (
      !["planned", "completed"].includes(plan.status) ||
      !plan.actors.every((actor) => {
        const resident = state.villagers.find(
          (row) => row.characterId === actor.id && row.incarnation === actor.incarnation,
        );
        if (!resident)
          return state.visitors?.some(
            (p) =>
              p.characterId === actor.id &&
              p.incarnation === actor.incarnation &&
              p.visitsEnabled &&
              !!p.trip &&
              tripRevision(p) === plan.revisions[actor.id],
          );
        return (
          resident?.agenda &&
          (plan.status === "completed" || routineRevisionMatches(resident.agenda, plan.revisions[actor.id]!))
        );
      })
    )
      continue;
    for (const actor of plan.actors)
      state.villagers
        .find((resident) => resident.characterId === actor.id)
        ?.agenda!.reservations!.push({
          id: plan.id,
          source: "social",
          ...(plan.continuation?.owner === actor.id ? { continues: plan.continuation.key } : {}),
          dateKey: plan.dateKey,
          startMinute: plan.startMinute,
          endMinute: plan.endMinute,
          venueId: plan.venueId,
          zoneId: plan.zoneId,
          activity: plan.kind === "meeting" ? "Shared time" : plan.personal ? "Personal outing" : "Quiet time",
          replaces: "flexible",
        });
  }
  const player = continuityActor(state, "player");
  for (const { id, resident, playerIncarnation, time, activity, cancelled } of state.residentPlans.appointments ?? []) {
    if (cancelled || player?.incarnation !== playerIncarnation) continue;
    const agenda = state.villagers.find(
      (row) => row.characterId === resident.id && row.incarnation === resident.incarnation,
    )?.agenda;
    const destination = findLocation(state, time.venueId);
    if (!agenda || !destination || !resolveVenueZone(destination, time.zoneId ?? "exterior")) continue;
    agenda.reservations!.push({
      id,
      source: "appointment",
      dateKey: time.date,
      startMinute: time.startMinute,
      endMinute: time.endMinute,
      venueId: time.venueId,
      zoneId: time.zoneId,
      activity,
      replaces: "flexible",
    });
  }
  // Composition claims each interval as a whole. Keep displaced promises for recall,
  // cancellation and routine protection, without placing anyone in two rooms.
  const order = new Map(
    [...state.residentPlans.plans, ...(state.residentPlans.appointments ?? [])].map((p) => [
      p.id,
      p.attendanceOrder ?? 0,
    ]),
  );
  for (const v of state.villagers)
    v.agenda?.reservations?.sort((a, b) => (order.get(b.id) ?? 0) - (order.get(a.id) ?? 0));
  refreshWorkReservations(state, workClock(state));
}
