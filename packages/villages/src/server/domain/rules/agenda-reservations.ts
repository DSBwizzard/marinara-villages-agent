import { refreshWorkReservations, workClock } from "./venue-work.js";
import { findLocation } from "./places.js";
import type { VillageState } from "../models/world.js";
import { resolveVenueZone } from "./venue-zones.js";
import { routineRevisionMatches } from "./wish-policy.js";
import { tripRevision } from "./visitors.js";
import { continuityActor } from "./continuity-actors.js";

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
          activity:
            plan.kind === "meeting"
              ? "Shared time"
              : plan.continuation?.hold
                ? "Protected time"
                : plan.personal
                  ? "Personal outing"
                  : "Quiet time",
          replaces: plan.continuation?.hold ? "hold" : "flexible",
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
  refreshWorkReservations(state, workClock(state));
}
