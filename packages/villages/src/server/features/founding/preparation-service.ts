import { optionalRoutines, retainWorkingAgendas } from "../../domain/rules/founding-tasks.js";
import type { FoundingRetry, FoundingTaskKind } from "../../../shared/contracts/founding-tasks.js";
import type { villagesLogger } from "../../adapters/engine/runtime-host.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import type { VillageSnapshot, VillageState } from "../../domain/models/world.js";
import { backgroundRevision } from "../../domain/rules/background-revision.js";
import { connectionFailureKind } from "../../domain/rules/connection-failure.js";
import { badRequest, conflict, safeFailureMessage } from "../../domain/rules/errors.js";
import {
  completeFoundingTask,
  FOUNDING_AGENDA_SLOT,
  FOUNDING_AGENDA_SUBJECT,
  canEnterFoundedVillage,
  foundingSlot,
  foundingTaskRevision,
  ownsFoundingTask,
} from "../../domain/rules/founding-tasks.js";
import { continuityWishes } from "../../domain/rules/continuity-library.js";
import { startingHistoryReady } from "../../domain/rules/starting-history.js";

import { randomVillageSeed } from "../../domain/rules/village-clock.js";
import type {
  backgroundJobSnapshot,
  backgroundWorkSummaries,
  retryBackgroundJob,
  settleBackgroundWork,
} from "../../jobs/background-work.js";
import type { preparePrivateSpaces } from "../../jobs/private-space-preparation.js";
import { privatePreparationRooms } from "../../jobs/private-space-preparation.js";
import { retryPrivateInterior } from "../../domain/rules/private-interior.js";
import type { readFoundingResidentContext } from "../residents/resident-agendas.js";
import type { queueFoundingWish } from "../residents/wishes/service.js";
import type { buildVillageSnapshot } from "../world/snapshot.js";
import type { mutateVillageState, readVillageState } from "../world/village-store.js";

import type { reportFoundingProgress } from "./founding-progress.js";
export interface FoundingPreparationPorts {
  backgroundJobSnapshot: typeof backgroundJobSnapshot;
  readFoundingResidentContext: typeof readFoundingResidentContext;
  queueFoundingWish: typeof queueFoundingWish;
  readVillageState: typeof readVillageState;
  mutateVillageState: typeof mutateVillageState;
  buildVillageSnapshot: typeof buildVillageSnapshot;
  villagesLogger: typeof villagesLogger;
  reportFoundingProgress: typeof reportFoundingProgress;
  preparePrivateSpaces: typeof preparePrivateSpaces;
  backgroundWorkSummaries: typeof backgroundWorkSummaries;
  retryBackgroundJob: typeof retryBackgroundJob;
  settleBackgroundWork: typeof settleBackgroundWork;
  queueStartingTies?(): Promise<void>;
  queueVillagerAgenda(characterId: string, finite?: boolean, origin?: "founding"): Promise<void>;
  queueFoundingAgendas(ids: readonly string[], seed: string): Promise<void>;
}
/** One application owns the first-founding sequence and its deliberate retries. */
export function createFoundingPreparation(ports: FoundingPreparationPorts) {
  const {
    backgroundJobSnapshot,
    readFoundingResidentContext,
    queueFoundingWish,
    readVillageState,
    mutateVillageState,
    buildVillageSnapshot,
    villagesLogger,
    reportFoundingProgress,
    preparePrivateSpaces,
    backgroundWorkSummaries,
    retryBackgroundJob,
    settleBackgroundWork,
    queueVillagerAgenda,
  } = ports;
  let foundingWork: Promise<void> | null = null;
  let retryAdmissions = 0;
  // Only the explicit retry of a previously playable world can carry this flag.
  // A later arrival or an unrelated room cannot reopen its original Founding.
  function finishOptionalRetry(state: VillageState) {
    const marker = state.foundingPreparation;
    if (!marker?.retryingOptionalRoutines) return;
    for (const [id, tasks] of Object.entries(marker.tasks ?? {})) {
      const task = tasks.routine;
      if (marker.selectedTasks?.includes("routine:" + id) && task && task.status !== "completed")
        task.status = "failed";
    }
    marker.status = "ready";
    marker.error = "";
    delete marker.retryingOptionalRoutines;
    delete marker.selectedTasks;
    marker.currentId = "";
    marker.currentTask = undefined;
    marker.stage = undefined;
  }
  function prepareFoundedVillage(): Promise<void> {
    if (foundingWork) return foundingWork;
    let seed: string | undefined;
    foundingWork = (async () => {
      const initial = await readVillageState();
      seed = initial.seed;
      if (initial.foundingPreparation?.status !== "pending") return;
      await initializeTasks(initial.seed);
      const targeted = !!initial.foundingPreparation.selectedTasks?.length;
      const prepareHistory = !targeted && !startingHistoryReady(initial) && ports.queueStartingTies;
      if (prepareHistory) await prepareHistory();
      try {
        if ((await readVillageState()).seed !== initial.seed) return;
        await reportFoundingProgress(initial.seed, {
          phase: "private-spaces",
          stage: "queued",
          currentId: "",
          attempt: undefined,
        });
        if (!targeted) await preparePrivateSpaces();
        const prepared = await readVillageState();
        if (prepared.seed !== initial.seed) return;
        const blocked = privatePreparationRooms(prepared).find(({ zone }) => zone.preparation?.status !== "ready");
        if (blocked)
          throw new Error(
            blocked.zone.preparation?.error || `${blocked.zone.name} needs preparation. Retry to continue.`,
          );
      } catch (error) {
        await mutateVillageState((state) => {
          if (state.seed === initial.seed && state.foundingPreparation?.status === "pending") {
            state.foundingPreparation.error = safeFailureMessage(error).slice(0, 300);
          }
        });
      }
      // Publishing starting relationships changes the continuity revision used by resident jobs.
      if (prepareHistory) await settleBackgroundWork();
      await initializeTasks(initial.seed);
      const batch = await prepareAgendaBatch(initial.seed);
      let connectionBlocked = batch.connectionBlocked;
      for (const kind of ["routine", "wish"] as const) {
        for (const villager of initial.villagers) {
          const latest = await readVillageState({ memories: true }),
            marker = latest.foundingPreparation,
            id = villager.characterId;
          if (latest.seed !== initial.seed || marker?.status !== "pending") return;
          const task = marker.tasks?.[id]?.[kind];
          if (
            !task ||
            (latest.founderIncarnations && !latest.founderIncarnations.includes(villager.incarnation)) ||
            task.status === "completed" ||
            (kind === "routine" && batch.ids.includes(id)) ||
            (marker.selectedTasks?.length && !marker.selectedTasks.includes(kind + ":" + id))
          )
            continue;
          if (connectionBlocked) continue;
          await reportFoundingProgress(initial.seed, {
            phase: "residents",
            currentId: id,
            currentTask: kind,
            currentVenueId: "",
            currentZoneId: "",
            stage: "reading",
            attempt: undefined,
            modelName: undefined,
            loreEntryCount: undefined,
          });
          try {
            const prior = await backgroundJobSnapshot(kind === "routine" ? "agenda" : "wish", id);
            if (
              kind === "wish" &&
              !prior &&
              continuityWishes(latest, id, true, villageNow().toISOString()).some((wish) => wish.status === "open")
            ) {
              let reused = false;
              await mutateVillageState(
                (state) => {
                  const current = state.foundingPreparation?.tasks?.[id]?.wish;
                  reused =
                    state.seed === initial.seed &&
                    current?.status === "pending" &&
                    current.attempt === 0 &&
                    ownsFoundingTask(state, id, "wish", task.revision) &&
                    continuityWishes(state, id, true, villageNow().toISOString()).some(
                      (wish) => wish.status === "open",
                    );
                  if (!reused) return false;
                  completeFoundingTask(state, id, "wish", task.revision);
                },
                { memories: true },
              );
              if (reused) continue;
            }
            await mutateVillageState((state) => {
              const current = state.foundingPreparation?.tasks?.[id]?.[kind];
              if (state.seed === initial.seed && current && current.status !== "completed") {
                current.status = "running";
                current.attempt =
                  prior && prior.revision === current.revision
                    ? prior.attempt + (["failed", "interrupted", "paused"].includes(prior.status) ? 1 : 0)
                    : (prior?.attempt ?? 0) + 1;
                state.foundingPreparation!.attempt = current.attempt;
              }
            });
            const retryable =
              prior && prior.revision === task?.revision && ["failed", "interrupted", "paused"].includes(prior.status);
            if (retryable && marker.retryActions?.length)
              await retryBackgroundJob(task!.jobId, prior.attempt, marker.retryActions.at(-1)!, prior.instanceId);
            else if (kind === "routine") await queueVillagerAgenda(id, true, "founding");
            else {
              const context = await readFoundingResidentContext(id);
              if (!context) throw new Error("Character identity is unavailable.");
              await queueFoundingWish(id, context);
            }
            await settleBackgroundWork();
            const jobs = await backgroundWorkSummaries(),
              summary = jobs.find((job) => job.id === foundingSlot(kind, id));
            await mutateVillageState((state) => {
              if (state.seed !== initial.seed || state.foundingPreparation?.status !== "pending") return;
              const saved = state.foundingPreparation.tasks?.[id]?.[kind];
              if (!saved) return;
              saved.attempt = summary?.attempt ?? saved.attempt;
              if (saved.status !== "completed") {
                saved.status = "failed";
                saved.error = summary?.error
                  ? safeFailureMessage(new Error(summary.error)).slice(0, 300)
                  : "Preparation interrupted. Retry deliberately.";
              }
            });
            // Only definitive connection configuration/auth failures stop the pass.
            connectionBlocked =
              summary?.failure?.connectionIssue === "configuration" ||
              connectionFailureKind(summary?.error ?? "", true) === "configuration" ||
              (summary?.status === "paused" && summary.connectionPaused);
          } catch (error) {
            await mutateVillageState((state) => {
              const task = state.foundingPreparation?.tasks?.[id]?.[kind];
              if (state.seed === initial.seed && task && task.status !== "completed") {
                task.status = "failed";
                task.error = safeFailureMessage(error).slice(0, 300);
              }
            });
            connectionBlocked = connectionFailureKind(error, true) === "configuration";
          }
        }
      }
      await mutateVillageState((state) => {
        const marker = state.foundingPreparation;
        if (state.seed !== initial.seed || marker?.status !== "pending") return;
        marker.completedIds = state.villagers
          .filter((row) =>
            ["routine", "wish"].every(
              (kind) => marker.tasks?.[row.characterId]?.[kind as FoundingTaskKind]?.status === "completed",
            ),
          )
          .map((row) => row.characterId);
        const residentIds = Object.keys(marker.tasks ?? {}).filter((id) =>
          state.villagers.some((resident) => resident.characterId === id),
        );
        const spacesReady = privatePreparationRooms(state).every(({ zone }) => zone.preparation?.status === "ready");
        marker.status = spacesReady && marker.completedIds.length === residentIds.length ? "ready" : "failed";
        marker.error =
          marker.status === "ready"
            ? ""
            : !spacesReady
              ? privatePreparationRooms(state).find(({ zone }) => zone.preparation?.status !== "ready")?.zone
                  .preparation?.error || "Interior preparation incomplete."
              : "Resident preparation incomplete.";
        finishOptionalRetry(state);
        retainWorkingAgendas(state);
        marker.currentId = "";
        marker.currentTask = undefined;
        marker.stage = undefined;
        marker.selectedTasks = undefined;
      });
    })()
      .catch(async (error) => {
        villagesLogger().warn("[villages] founding preparation stopped: %s", String(error));
        try {
          await mutateVillageState((state) => {
            if (state.seed !== seed || state.foundingPreparation?.status !== "pending") return;
            state.foundingPreparation.status = "failed";
            state.foundingPreparation.error = safeFailureMessage(error).slice(0, 300);
            finishOptionalRetry(state);
          });
        } catch (writeError) {
          villagesLogger().warn(
            "[villages] founding preparation failure could not be recorded: %s",
            String(writeError),
          );
        }
      })
      .finally(() => {
        foundingWork = null;
      });
    return foundingWork;
  }
  async function prepareAgendaBatch(seed: string) {
    const state = await readVillageState({ memories: true });
    const marker = state.foundingPreparation;
    if (state.seed !== seed || marker?.status !== "pending") return { ids: [], connectionBlocked: false };
    const open = state.villagers.flatMap(({ characterId: id }) => {
      const task = marker.tasks?.[id]?.routine;
      return task && task.status !== "completed" ? [{ id, task }] : [];
    });
    const selected = (id: string) => !marker.selectedTasks?.length || marker.selectedTasks.includes("routine:" + id);
    const prior = await backgroundJobSnapshot("weekly-agenda", FOUNDING_AGENDA_SUBJECT);
    const resumeBatch =
      prior?.seed === seed && open.some(({ id, task }) => selected(id) && task.jobId === FOUNDING_AGENDA_SLOT);
    if (!resumeBatch) return { ids: [], connectionBlocked: false };
    const candidates = await Promise.all(
      open.map(async ({ id, task }) => {
        if (!selected(id) && (marker.retryingOptionalRoutines || !(resumeBatch && task.jobId === FOUNDING_AGENDA_SLOT)))
          return [];
        if (task.jobId !== FOUNDING_AGENDA_SLOT) {
          // A saved individual Founding job keeps its own recovery path.
          const individual = await backgroundJobSnapshot("agenda", id);
          if (individual?.seed === seed && individual.revision === task.revision && individual.status !== "obsolete")
            return [];
        }
        return [{ id, revision: task.revision, linked: task.jobId === FOUNDING_AGENDA_SLOT }];
      }),
    );
    const eligible = candidates.flat();
    const ids = eligible.map(({ id }) => id);
    if (!ids.length) return { ids, connectionBlocked: false };
    const revisionOf = (rows: typeof eligible) => backgroundRevision(rows.map(({ id, revision }) => [id, revision]));
    const linked = eligible.filter(({ linked }) => linked);
    const savedRevision = prior?.replacement?.revision ?? prior?.revision;
    const members = resumeBatch && linked.length && revisionOf(linked) === savedRevision ? linked : eligible;
    const revision = revisionOf(members);
    const report = (attempt?: number, error?: string) => (live: VillageState) => {
      const current = live.foundingPreparation;
      if (live.seed !== seed || current?.status !== "pending") return;
      for (const member of members) {
        const task = current.tasks?.[member.id]?.routine;
        if (task?.revision !== member.revision) continue;
        if (attempt !== undefined) task.attempt = attempt;
        if (task.status !== "completed") {
          task.status = error ? "failed" : "running";
          task.error = error ?? "";
        }
      }
    };
    await reportFoundingProgress(seed, {
      phase: "residents",
      currentId: "",
      currentTask: "routine",
      currentVenueId: "",
      currentZoneId: "",
      stage: "reading",
      attempt: undefined,
      modelName: undefined,
      loreEntryCount: undefined,
    });
    try {
      const actionId = marker.retryActions?.at(-1);
      if (
        actionId &&
        prior?.seed === seed &&
        (prior.replacement?.revision ?? prior.revision) === revision &&
        ["failed", "interrupted", "paused"].includes(prior.status)
      ) {
        await mutateVillageState(report(prior.attempt + 1));
        await retryBackgroundJob(FOUNDING_AGENDA_SLOT, prior.attempt, actionId, prior.instanceId);
      } else {
        if (
          marker.retryingOptionalRoutines &&
          (prior?.hasResult || prior?.steps?.some((step) => step.status === "completed"))
        )
          throw conflict("Keep the saved group Agenda for review.");
        await ports.queueFoundingAgendas(
          members.map(({ id }) => id),
          seed,
        );
        await settleBackgroundWork();
        const held = await backgroundJobSnapshot("weekly-agenda", FOUNDING_AGENDA_SUBJECT);
        if (
          actionId &&
          held?.seed === seed &&
          held.instanceId === prior?.instanceId &&
          held.replacement?.revision === revision &&
          ["failed", "interrupted", "paused"].includes(held.status)
        )
          await retryBackgroundJob(FOUNDING_AGENDA_SLOT, held.attempt, actionId, held.instanceId);
      }
      await settleBackgroundWork();
      const summary = (await backgroundWorkSummaries()).find(({ id }) => id === FOUNDING_AGENDA_SLOT);
      await mutateVillageState(
        report(
          summary?.attempt,
          summary?.error
            ? safeFailureMessage(new Error(summary.error)).slice(0, 300)
            : "Preparation interrupted. Retry deliberately.",
        ),
      );
      return {
        ids,
        connectionBlocked:
          summary?.failure?.connectionIssue === "configuration" ||
          connectionFailureKind(summary?.error ?? "", true) === "configuration" ||
          (summary?.status === "paused" && !!summary.connectionPaused),
      };
    } catch (error) {
      await mutateVillageState(report(undefined, safeFailureMessage(error).slice(0, 300)));
      return { ids, connectionBlocked: connectionFailureKind(error, true) === "configuration" };
    }
  }
  async function retryFoundedVillagePreparation(input: FoundingRetry = {}): Promise<VillageSnapshot> {
    await recoverFoundingPreparation();
    const requested = await readVillageState(),
      marker = requested.foundingPreparation;
    if (input.actionId && marker?.retryActions?.includes(input.actionId)) return buildVillageSnapshot();
    if (
      (!marker || marker.status === "ready") &&
      !input.characterId &&
      !input.task &&
      !startingHistoryReady(requested)
    ) {
      await ports.queueStartingTies?.();
      return buildVillageSnapshot();
    }
    const optional = marker?.status === "ready" ? optionalRoutines(requested) : [];
    if (!marker || (marker.status !== "failed" && !optional.length)) return buildVillageSnapshot();
    const targeted = input.characterId !== undefined || input.task !== undefined;
    if (
      targeted &&
      (!input.characterId ||
        !["routine", "wish"].includes(input.task ?? "") ||
        !Number.isInteger(input.expectedAttempt))
    )
      throw badRequest("Invalid preparation retry.");
    const actionId = input.actionId ?? randomVillageSeed();
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(actionId)) throw badRequest("Invalid preparation retry.");
    if (optional.length && !targeted) throw badRequest("Choose a resident to retry personalization.");
    const selected = input.characterId && input.task ? marker.tasks?.[input.characterId]?.[input.task] : undefined;
    if (
      targeted &&
      (!selected ||
        selected.status === "completed" ||
        selected.attempt !== input.expectedAttempt ||
        (optional.length && !optional.includes(input.task + ":" + input.characterId)))
    )
      throw conflict("Preparation changed. Refresh before retrying.");
    if (optional.length && selected?.jobId === FOUNDING_AGENDA_SLOT) {
      // Older versions bought a group as one unit. A single-resident button
      // must never replace a retained group response or expand its scope.
      const group = await backgroundJobSnapshot("weekly-agenda", FOUNDING_AGENDA_SUBJECT);
      if (
        group?.seed === requested.seed &&
        (group.hasResult || group.steps?.some((step) => step.status === "completed")) &&
        (group.replacement || group.revision !== backgroundRevision([[input.characterId, selected.revision]]))
      )
        throw conflict(
          "A saved group Agenda covers these residents. Kept the group reply and basic schedules. No new request was sent.",
        );
    }
    let admitted = false;
    retryAdmissions++;
    try {
      await mutateVillageState((state) => {
        const live = state.foundingPreparation;
        admitted = false;
        if (
          state.seed !== requested.seed ||
          !live ||
          live.status !== marker.status ||
          live.retryActions?.includes(actionId)
        )
          return;
        if (targeted && live.tasks?.[input.characterId!]?.[input.task!]?.attempt !== input.expectedAttempt)
          throw conflict("Preparation changed. Refresh before retrying.");
        admitted = true;
        if (optional.length && JSON.stringify(optional) !== JSON.stringify(optionalRoutines(state)))
          throw conflict("Agendas changed. Refresh before retrying.");
        live.retryActions = [...(live.retryActions ?? []), actionId].slice(-32);
        if (!targeted && !optional.length)
          for (const { zone } of privatePreparationRooms(state)) retryPrivateInterior(zone);
        live.selectedTasks = targeted ? [input.task + ":" + input.characterId] : undefined;
        if (optional.length) live.retryingOptionalRoutines = true;
        live.status = "pending";
        live.error = "";
        live.attempt = undefined;
        live.stage = "queued";
        live.stageStartedAt = villageNow().toISOString();
      });
      if (!admitted) return buildVillageSnapshot();
      await initializeTasks(requested.seed);
      void prepareFoundedVillage();
      return buildVillageSnapshot();
    } finally {
      retryAdmissions--;
    }
  }
  async function recoverFoundingPreparation(): Promise<void> {
    // A read after restart may report interruption, but never authorizes a new request.
    const current = await readVillageState();
    if (!foundingWork && !retryAdmissions && current.foundingPreparation?.status === "pending")
      await mutateVillageState((state) => {
        const marker = state.foundingPreparation;
        if (foundingWork || retryAdmissions || marker?.status !== "pending") return;
        marker.status = "failed";
        marker.error = "Preparation interrupted. Retry deliberately.";
        for (const tasks of Object.values(marker.tasks ?? {}))
          for (const task of Object.values(tasks)) if (task.status === "running") task.status = "failed";
        finishOptionalRetry(state);
      });
  }
  async function foundingPreparationSnapshot(): Promise<VillageSnapshot> {
    return buildVillageSnapshot();
  }
  async function assertFoundedVillageReady(): Promise<void> {
    if (!canEnterFoundedVillage(await readVillageState()))
      throw conflict("Finish Founding preparation before entering the Village.");
  }

  async function initializeTasks(seed: string) {
    await mutateVillageState(
      (live) => {
        const marker = live.foundingPreparation;
        if (live.seed !== seed || marker?.status !== "pending") return;
        const residentIds =
          live.opening?.residentIds ??
          (marker.tasksVersion === 1
            ? Object.keys(marker.tasks ?? {})
            : live.villagers.map((resident) => resident.characterId));
        marker.tasksVersion = 1;
        marker.tasks ??= {};
        for (const resident of live.villagers.filter(
          (resident) =>
            residentIds.includes(resident.characterId) &&
            (!live.founderIncarnations || live.founderIncarnations.includes(resident.incarnation)),
        ))
          for (const kind of ["routine", "wish"] as const) {
            marker.tasks[resident.characterId] ??= {};
            const revision = foundingTaskRevision(live, resident.characterId, kind),
              prior = marker.tasks[resident.characterId][kind];
            if (marker.selectedTasks?.length && !marker.selectedTasks.includes(kind + ":" + resident.characterId))
              continue;
            if (prior?.status === "completed" || prior?.revision === revision) continue;
            marker.tasks[resident.characterId][kind] = {
              contract: 1,
              revision,
              jobId: prior?.jobId ?? foundingSlot(kind, resident.characterId),
              status: "pending",
              attempt: 0,
              error: "",
            };
          }
      },
      { memories: true },
    );
  }
  return {
    prepareFoundedVillage,
    retryFoundedVillagePreparation,
    foundingPreparationSnapshot,
    recoverFoundingPreparation,
    assertFoundedVillageReady,
  };
}
export type FoundingPreparationService = ReturnType<typeof createFoundingPreparation>;
