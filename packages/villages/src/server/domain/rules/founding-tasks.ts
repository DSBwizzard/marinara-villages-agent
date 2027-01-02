import { AGENDA_WEEK_DAYS } from "../../../shared/contracts/agenda.js";
import type {
  FoundingResidentTasks,
  FoundingTask,
  FoundingTaskKind,
} from "../../../shared/contracts/founding-tasks.js";
import type { VillageState } from "../models/world.js";
import { agendaRevision } from "./agenda-revision.js";
import { backgroundRevision } from "./background-revision.js";
import { asRecord } from "./coerce.js";
import { venueZones } from "./venue-zones.js";
import { foundingIdentity } from "./founding-requests.js";
import { influenceSettings } from "./owned-routine.js";
import { readLoreUse } from "../../../shared/helpers/lore.js";
import { continuityContextRevision } from "./continuity-library.js";
import { foundingHistoryReady, founderCanWait } from "./starting-history.js";

export function foundingReadyForPlay(state: Pick<VillageState, "foundingPreparation">): boolean {
  return !state.foundingPreparation || state.foundingPreparation.status === "ready";
}
function routinesOnly(state: VillageState): boolean {
  const marker = state.foundingPreparation;
  if (!marker || marker.status !== "failed" || marker.tasksVersion !== 1) return false;
  const founders = state.villagers.filter((person) =>
    state.founderIncarnations
      ? state.founderIncarnations.includes(person.incarnation)
      : state.opening?.stage === "complete" &&
        state.opening.id &&
        state.opening.gatheringSceneId &&
        state.opening.residentIds.includes(person.characterId),
  );
  return (
    founders.some((p) => marker.tasks?.[p.characterId]?.routine?.status === "failed") &&
    founders.every((person) => {
      const task = marker.tasks?.[person.characterId];
      return (
        !!person.agenda &&
        founderCanWait(state, person) &&
        (task?.routine?.status === "completed" || task?.routine?.status === "failed") &&
        task.wish?.status === "completed"
      );
    }) &&
    state.venues.every((venue) =>
      venueZones(venue).every(({ preparation }) => !preparation || preparation.status === "ready"),
    )
  );
}

/** A failed initial task is a manual retry. Keep the task and its receipts intact.
 * Work, visits and bookings are composed on top of the existing open intervals. */
export function retainWorkingAgendas(state: VillageState) {
  const marker = state.foundingPreparation;
  if (marker?.status !== "failed" || marker.tasksVersion !== 1) return;
  if (!routinesOnly(state)) return;
  const founders = (state.founderIncarnations ??= state.villagers
    .filter((p) => state.opening?.residentIds.includes(p.characterId))
    .map((p) => p.incarnation));
  // Complete required preparation once. Later roster or room changes cannot reopen it.
  marker.status = "ready";
  marker.error = "";
  for (const person of state.villagers) {
    if (!founders.includes(person.incarnation)) continue;
    const agenda = person.agenda;
    if (
      !agenda?.personalizationPending ||
      person.agendaGeneration ||
      agenda.generatedAt ||
      marker.tasks?.[person.characterId]?.routine?.status !== "failed"
    )
      continue;
    useBasicAgenda(agenda);
  }
}

export function useBasicAgenda(
  agenda: NonNullable<VillageState["villagers"][number]["agenda"]>,
  start = agenda.activeDay?.dateKey,
) {
  // A failed initial purchase covers only its own interval. Keep the original
  // receipt and retry separate from the next ordinary weekly purchase.
  if (start && !agenda.generatedAt && !agenda.weeklyThrough && !agenda.starterWeekThrough && !agenda.manualWeek) {
    const end = new Date(start);
    if (Number.isFinite(end.getTime())) {
      end.setUTCDate(end.getUTCDate() + AGENDA_WEEK_DAYS - 1);
      agenda.starterWeekFrom = start;
      agenda.starterWeekThrough = end.toISOString().slice(0, 10);
    }
  }
  agenda.personalizationPending = false;
  agenda.personalizationFailure = "The initial routine failed. Retry personalization in Repair.";
}
export function optionalRoutines(state: VillageState) {
  return state.villagers
    .filter(
      (person) =>
        state.founderIncarnations?.includes(person.incarnation) &&
        state.foundingPreparation?.tasks?.[person.characterId]?.routine?.status === "failed" &&
        !!person.agenda &&
        !person.agenda.generatedAt &&
        !person.agendaGeneration,
    )
    .map((person) => "routine:" + person.characterId);
}

/** An unprepared new world must not buy optional activity. Legacy saves
 * without a Founding record keep their existing play eligibility. */
export function foundingActivityReady(state: VillageState) {
  return (
    foundingReadyForPlay(state) &&
    (!(state.foundingPreparation || state.opening || state.founderIncarnations) || foundingHistoryReady(state))
  );
}

export const canEnterFoundedVillage = foundingReadyForPlay;

export function foundingTaskRevision(state: VillageState, id: string, kind: FoundingTaskKind): string {
  const resident = state.villagers.find((row) => row.characterId === id);
  return backgroundRevision([
    1,
    state.seed,
    resident?.incarnation,
    kind,
    kind === "routine" ? state.opening?.id : null,
    agendaRevision(state, id),
    state.worldRules,
    state.narrative?.situations,
    state.playerBackground,
    state.playerPersonaName,
    foundingIdentity({ ...resident?.cardSnapshot, admission: resident?.admission }),
    resident && influenceSettings(resident.scheduleInfluence),
    state.venues.map((venue) => [venue.id, venueZones(venue).map((zone) => [zone.id, zone.description])]),
    resident ? continuityContextRevision(state, id) : null,
  ]);
}
export const foundingSlot = (kind: FoundingTaskKind, id: string) =>
  "villages-background-" + backgroundRevision([kind === "routine" ? "agenda" : "wish", id]);
export const FOUNDING_AGENDA_SUBJECT = "founding";
export const FOUNDING_AGENDA_SLOT =
  "villages-background-" + backgroundRevision(["weekly-agenda", FOUNDING_AGENDA_SUBJECT]);
export function ownsFoundingTask(state: VillageState, id: string, kind: FoundingTaskKind, revision: string): boolean {
  const marker = state.foundingPreparation,
    task = marker?.tasks?.[id]?.[kind];
  return (
    !!task &&
    (!state.founderIncarnations ||
      state.villagers.some((p) => p.characterId === id && state.founderIncarnations!.includes(p.incarnation))) &&
    marker?.tasksVersion === 1 &&
    marker.status !== "ready" &&
    task.status !== "completed" &&
    task.revision === revision &&
    foundingTaskRevision(state, id, kind) === revision
  );
}
export function completeFoundingTask(state: VillageState, id: string, kind: FoundingTaskKind, revision: string): void {
  const task = state.foundingPreparation?.tasks?.[id]?.[kind];
  if (task?.revision === revision) {
    task.status = "completed";
    task.receipt = revision;
    task.error = "";
  }
}
export function coerceFoundingTasks(value: unknown): FoundingResidentTasks {
  return Object.fromEntries(
    Object.entries(asRecord(value))
      .slice(0, 12)
      .map(([id, row]) => [
        id,
        Object.fromEntries(
          (["routine", "wish"] as const).flatMap((kind) => {
            const raw = asRecord(asRecord(row)[kind]);
            if (
              raw.contract !== 1 ||
              typeof raw.revision !== "string" ||
              typeof raw.jobId !== "string" ||
              !["pending", "running", "failed", "completed"].includes(String(raw.status))
            )
              return [];
            const task: FoundingTask = {
              contract: 1,
              revision: raw.revision,
              jobId: raw.jobId,
              status: raw.status as FoundingTask["status"],
              attempt: Number.isInteger(raw.attempt) ? Math.max(0, Number(raw.attempt)) : 0,
              error: typeof raw.error === "string" ? raw.error.slice(0, 300) : "",
              ...(raw.lore !== undefined ? { lore: readLoreUse(raw.lore) } : {}),
              ...(typeof raw.receipt === "string" ? { receipt: raw.receipt } : {}),
              ...(typeof raw.allowanceId === "string" ? { allowanceId: raw.allowanceId } : {}),
            };
            return [[kind, task]];
          }),
        ),
      ]),
  );
}

/** Derive the visible counter from the same receipts as the resident rows. */
export function foundingCompletedIds(state: Pick<VillageState, "villagers" | "foundingPreparation">): string[] {
  const marker = state.foundingPreparation;
  return state.villagers
    .filter((row) =>
      marker?.tasksVersion === 1
        ? ["routine", "wish"].every(
            (kind) => marker.tasks?.[row.characterId]?.[kind as FoundingTaskKind]?.status === "completed",
          )
        : marker?.completedIds.includes(row.characterId),
    )
    .map((row) => row.characterId);
}
