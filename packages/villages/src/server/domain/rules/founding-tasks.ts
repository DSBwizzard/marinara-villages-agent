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
import { foundingHistoryReady, historyReviewed } from "./starting-history.js";

export function foundingReadyForPlay(state: Pick<VillageState, "foundingPreparation">): boolean {
  return !state.foundingPreparation || state.foundingPreparation.status === "ready";
}

/** An unprepared new world must not buy optional activity. Legacy saves
 * without a Founding record keep their existing play eligibility. */
export function foundingActivityReady(state: VillageState) {
  return (
    foundingReadyForPlay(state) &&
    (!(state.foundingPreparation || state.opening || state.founderIncarnations) || foundingHistoryReady(state))
  );
}

export function canEnterFoundedVillage(
  state: Pick<VillageState, "foundingPreparation" | "opening" | "venues" | "villagers" | "startingHistory">,
): boolean {
  const marker = state.foundingPreparation;
  if (foundingReadyForPlay(state)) return true;
  const opening = state.opening;
  if (
    marker?.status !== "failed" ||
    marker.tasksVersion !== 1 ||
    opening?.stage !== "complete" ||
    !opening.id ||
    !opening.gatheringSceneId
  )
    return false;
  const founders = state.villagers.filter(({ characterId }) => opening.residentIds.includes(characterId));
  if (founders.some((founder) => !historyReviewed(state.startingHistory, founder))) return false;
  // Entry can resume while failed routines wait for explicit retry. Automatic work still uses full readiness.
  const tasks = founders.map(({ characterId }) => marker.tasks?.[characterId]);
  return (
    tasks.some((task) => task?.routine?.status === "failed") &&
    tasks.every(
      (task) =>
        (task?.routine?.status === "completed" || task?.routine?.status === "failed") &&
        task.wish?.status === "completed",
    ) &&
    state.venues.every((venue) =>
      venueZones(venue).every(({ preparation }) => !preparation || preparation.status === "ready"),
    )
  );
}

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
