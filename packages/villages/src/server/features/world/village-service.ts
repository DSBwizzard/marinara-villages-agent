import { releaseFinishedSimulation, advanceSimulation } from "../../domain/rules/event-attempts.js";
import { rememberDisplacements } from "../../domain/rules/agenda-week.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { settleElapsedMeetups } from "../../domain/rules/social-rules.js";
import { foundingActivityReady, foundingReadyForPlay } from "../../domain/rules/founding-tasks.js";
import type { VillageClockRevision, VillageTimeAdvance } from "../../../shared/contracts/clock.js";
import type {
  MemoryCorrectRequest,
  MemoryForgetRequest,
  MemoryInspection,
  MemoryLibrary,
} from "../../../shared/contracts/village.js";
import type { villagesLogger } from "../../adapters/engine/runtime-host.js";
import type { outsideVenueOperation } from "../../adapters/operations/operation-context.js";
import {
  advanceVillageClock,
  returnVillageClockToRealTime,
  villageNow,
  villageTimeAdvanceSettled,
} from "../../adapters/time/clock-gate.js";
import { defaultVillageState } from "../../domain/decoding/village-codec.js";
import type { VillageSnapshot, VillageState } from "../../domain/models/world.js";
import { allResidentHistoriesPending } from "../../domain/rules/starting-history.js";
import { calendarReplay, repeatingWeek } from "../../domain/rules/clock-state.js";
import { conflict } from "../../domain/rules/errors.js";
import { settleMissedInvitedVisit } from "../../domain/rules/visitors.js";
import { captureReturnContext } from "../../domain/rules/return-catchup-capture.js";
import { returnCaptureRevision } from "../../domain/rules/return-capture-revision.js";
import {
  discoverReturnBatch,
  recordReturnVisibility,
  settleLocalReturn,
} from "../../domain/rules/return-catchup-state.js";
import { deriveVillageMoment } from "../../domain/rules/village-clock.js";
import {
  continuityMemoryLibrary,
  inspectContinuityMemory,
  changeContinuityMemory,
  type MemoryQuery,
} from "../../domain/rules/continuity-library.js";
import { isVillageFounded } from "../../domain/rules/world-snapshot.js";
import type { preparePrivateSpaces } from "../../jobs/private-space-preparation.js";
import type { queuePendingAgendas, rollActiveAgendas } from "../residents/resident-agendas.js";
import type { completeVillageResidence } from "../venues/residences.js";
import type { buildVillageSnapshot } from "./snapshot.js";
import type { mutateVillageState, readVillageState } from "./village-store.js";

export interface WorldCoordinationPorts {
  readVillageAuthority: typeof import("./village-store.js").readVillageAuthority;
  mutateMemoryAuthority: (update: (state: VillageState) => void) => Promise<void>;
  reconcileResidentPlanning?: (now: Date) => Promise<void>;
  reconcileWeeklyAgenda?: (state: VillageState, now: Date, localOnly?: boolean) => Promise<void>;
  simulationPending?: () => Promise<boolean>;
  reconcileNarrative?: (now: Date, simulationStep?: string) => Promise<void>;
  settleResidentAttendance?: (now: Date, simulationStep?: string) => Promise<void>;
  readVillageState: typeof readVillageState;
  mutateVillageState: typeof mutateVillageState;
  buildVillageSnapshot: typeof buildVillageSnapshot;
  villagesLogger: typeof villagesLogger;
  outsideVenueOperation: typeof outsideVenueOperation;
  completeVillageResidence: typeof completeVillageResidence;
  queuePendingAgendas: typeof queuePendingAgendas;
  preparePrivateSpaces: typeof preparePrivateSpaces;
  rollActiveAgendas: typeof rollActiveAgendas;
  withClockReturn?: (
    work: (scene: import("../../domain/models/scene-model.js").VenueScene | null) => Promise<unknown>,
    options?: { settleScene?: boolean },
  ) => Promise<unknown>;
  existingReturnActivities?: (state: VillageState, at: Date) => Promise<ReadonlySet<string>>;
}

/** Owns world advancement and history connections. Construction never reads, writes or dispatches work. */
export function createWorldCoordination({
  readVillageAuthority,
  mutateMemoryAuthority,
  reconcileResidentPlanning,
  reconcileWeeklyAgenda,
  reconcileNarrative,
  simulationPending,
  settleResidentAttendance,
  readVillageState,
  mutateVillageState,
  buildVillageSnapshot,
  villagesLogger,
  outsideVenueOperation,
  completeVillageResidence,
  queuePendingAgendas,
  preparePrivateSpaces,
  rollActiveAgendas,
  withClockReturn,
  existingReturnActivities,
}: WorldCoordinationPorts) {
  /**
   * Put the village back to how it was before it was founded.
   *
   * This is the destructive half of the pair the General settings panel offers,
   * and it is deliberately total: homes, villagers, their conversations, the
   * places, the notices, the narration style, the player's own details and the
   * uploaded map all go, and the clock starts over from the founding day. A
   * "start over" that quietly kept some of it would be worse than not offering it.
   */
  async function resetVillage(): Promise<VillageSnapshot> {
    await mutateVillageState(
      (state) => {
        for (const key of Object.keys(state)) Reflect.deleteProperty(state, key);
        Object.assign(state, defaultVillageState());
      },
      { memories: true },
    );
    return buildVillageSnapshot();
  }

  /**
   * Advance the village from its durable high-water mark to one exact instant.
   * Required local state is committed before optional narration is requested, so
   * an unavailable model can never stop time, schedules or wishes.
   */
  let reconciliation: Promise<unknown> = Promise.resolve();
  type ReconcileOptions = {
    now?: Date;
    advanceTime?: VillageTimeAdvance;
    realTime?: VillageClockRevision;
  };
  function reconcileVillage(options: ReconcileOptions = {}): Promise<VillageSnapshot> {
    const result = reconciliation.then(async () => {
      try {
        return await reconcileAt(options);
      } finally {
        if (options.advanceTime) villageTimeAdvanceSettled();
      }
    });
    reconciliation = result.catch(() => {});
    return result;
  }
  async function reconcileAt(options: ReconcileOptions): Promise<VillageSnapshot> {
    if (options.realTime) {
      if (await simulationPending?.()) throw conflict("Finish or skip the simulation decision before changing time.");
      const change = options.realTime;
      const reset = () => returnVillageClockToRealTime(change);
      await (withClockReturn ? withClockReturn(reset, { settleScene: false }) : reset());
      return buildVillageSnapshot();
    }
    let simulationStep: string | undefined;
    if (options.advanceTime) {
      const request = options.advanceTime;
      const initial = await readVillageAuthority({ memories: true });
      const advance = async (scene: import("../../domain/models/scene-model.js").VenueScene | null) => {
        // Settling the active Scene may record newly observed rooms. Capture departure after those writes.
        const departure = scene ? await readVillageAuthority({ memories: true }) : initial;
        const queued = await existingReturnActivities?.(
          departure,
          new Date(villageNow().getTime() + request.milliseconds),
        );
        return advanceVillageClock(request, (state, from, until) => {
          if (!foundingActivityReady(state)) throw conflict("Finish Founding preparation before advancing time.");
          const captured = captureReturnContext(state, from);
          if (returnCaptureRevision(captured) !== returnCaptureRevision(captureReturnContext(departure, from)))
            throw conflict("The Village changed. Refresh before advancing time.");
          const batch = state.returnCatchup?.batch;
          if (batch && !["completed", "cancelled"].includes(batch.status))
            throw conflict("Finish Village catch-up before advancing time.");
          if (request.simulation !== undefined) {
            if (request.simulation?.pace !== "off" && allResidentHistoriesPending(state))
              throw conflict("Review starting histories before simulating Activity, or choose Off.");
            advanceSimulation(state, request, Date.now(), until);
            if (request.simulation.steps !== 1) simulationStep = request.actionId;
          }
          state.returnCatchup ??= {};
          state.returnCatchup.capture = captured;
          discoverReturnBatch(state, until, request.actionId, queued);
          if (state.returnCatchup.batch?.id === request.actionId) {
            if (state.returnCatchup.batch.status === "completed") settleLocalReturn(state, captured, until, scene);
            else settleMissedInvitedVisit(state, captured.at, until);
          }
          if (until.getTime() - from.getTime() < 60 * 60_000) {
            if (state.villageLife || request.simulation) settleElapsedMeetups(state, captured, until, scene);
            recordReturnVisibility(state, until);
          }
        });
      };
      const receipt =
        initial.clock?.advanceReceipts?.find((entry) => entry.actionId === request.actionId) ??
        (initial.clock?.lastAdvance?.actionId === request.actionId ? initial.clock.lastAdvance : undefined);
      if (!receipt && (await simulationPending?.()))
        throw conflict("Finish or skip the simulation decision before changing time.");
      await (withClockReturn && !receipt ? withClockReturn(advance) : advance(null));
    }
    let recorded = await readVillageState();
    const now = options.now ?? villageNow();
    if (!isVillageFounded(recorded)) return buildVillageSnapshot(now);
    if (!foundingReadyForPlay(recorded)) return buildVillageSnapshot(now);
    let completedMove = false;
    for (const residence of recorded.residences) {
      if (residence.status !== "moving" || Date.parse(residence.completesAt ?? "") > now.getTime()) continue;
      try {
        await completeVillageResidence(residence.characterId, false, now);
        completedMove = true;
      } catch (error) {
        villagesLogger().warn("[villages] pending move could not complete: %s", String(error));
      }
    }
    if (completedMove) recorded = await readVillageState();
    recorded = await readVillageState();
    const moment = deriveVillageMoment({
      foundedAt: recorded.foundedAt,
      environment: recorded.narrative,
      seed: recorded.seed,
      timeZone: recorded.timeZone || undefined,
      now,
    });
    const currentMs = Date.parse(moment.instant);
    // These are deterministic reconciliation rules. They run for both the live
    // timer and restart catch-up, irrespective of background pace.
    await rollActiveAgendas(now);
    await mutateVillageState((state) => {
      const storedMs = Date.parse(state.simulatedThrough);
      if (!Number.isFinite(storedMs) || currentMs > storedMs) {
        const local = new ZonedDate(currentMs, moment.timeZone);
        for (const resident of state.villagers) if (resident.agenda) rememberDisplacements(resident.agenda, local);
        state.simulatedThrough = moment.instant;
      }
      state.lastKnownTimeZone = moment.timeZone;
    });

    const current = await readVillageState();
    async function snapshotAfterStep() {
      const snapshot = await buildVillageSnapshot(now);
      const run = current.eventAttempts?.simulation;
      if (
        current.clock?.simulationAt !== undefined &&
        run &&
        run.step === run.steps &&
        !snapshot.backgroundWork.some((row) => row.simulation && !["completed", "obsolete"].includes(row.status))
      ) {
        await mutateVillageState((state) => releaseFinishedSimulation(state, run.actionId));
        return buildVillageSnapshot(now);
      }
      return snapshot;
    }

    if (calendarReplay(current, now) && !repeatingWeek(current, simulationStep)) {
      await reconcileWeeklyAgenda?.(current, now, true);
      return snapshotAfterStep();
    }
    await settleResidentAttendance?.(now, simulationStep);
    // Founding owns its optional requests; ordinary pulses must not retry them.
    if (!foundingReadyForPlay(current)) return snapshotAfterStep();
    // Discover optional paid work only after deterministic advancement has committed.
    // Initial space preparation retains the founding generation path; begin it only after local advancement.
    outsideVenueOperation(() => {
      void preparePrivateSpaces().catch(() => {});
    });
    const ready = await queuePendingAgendas(await readVillageState(), now);
    await reconcileWeeklyAgenda?.(ready, now).catch((error) => {
      villagesLogger().warn("[villages] could not queue weekly Agendas: %s", String(error));
    });
    // Clock notifications and presence polling can also wake the scheduler between steps.
    // Only a fresh step starts a review while the DEBUG clock is held.
    const lastStep = current.eventAttempts?.simulation?.advancedAt;
    if (
      simulationStep ||
      (!current.clock?.simulationAt && !options.advanceTime && (!lastStep || Date.now() - lastStep >= 180_000))
    )
      await reconcileNarrative?.(now, simulationStep);
    await reconcileResidentPlanning?.(now);
    return snapshotAfterStep();
  }
  async function buildVillageMemories(input: MemoryQuery = {}): Promise<MemoryLibrary> {
    const state = await readVillageAuthority({ memories: true });
    return continuityMemoryLibrary(state, input, villageNow(state.clock?.advanceMs ?? 0).toISOString());
  }
  async function readVillageMemoryEvidence(
    id: string,
    inspection = false,
    characterId = "player",
  ): Promise<MemoryInspection> {
    const state = await readVillageAuthority({ memories: true });
    return inspectContinuityMemory(
      state,
      id,
      characterId,
      inspection,
      villageNow(state.clock?.advanceMs ?? 0).toISOString(),
    );
  }
  async function forgetMemory(id: string, input: MemoryForgetRequest) {
    return mutateMemory(id, input, "forget");
  }
  async function correctMemory(id: string, input: MemoryCorrectRequest) {
    return mutateMemory(id, input, "repair");
  }
  async function mutateMemory(
    id: string,
    input: MemoryForgetRequest | MemoryCorrectRequest,
    action: "forget" | "repair",
  ) {
    await mutateMemoryAuthority((state) => {
      try {
        state.continuity = changeContinuityMemory(
          state,
          id,
          input,
          action,
          villageNow(state.clock?.advanceMs ?? 0).toISOString(),
        );
      } catch (error) {
        throw conflict(error instanceof Error ? error.message : "The continuity changed.");
      }
    });
  }

  return {
    resetVillage,
    reconcileVillage,
    buildVillageMemories,
    readVillageMemoryEvidence,
    forgetMemory,
    correctMemory,
  };
}
export type WorldCoordination = ReturnType<typeof createWorldCoordination>;
