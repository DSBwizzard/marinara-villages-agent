import { repeatingWeek } from "./clock-state.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { SimulationStep, VillageTimeAdvance } from "../../../shared/contracts/clock.js";
import { badRequest, conflict } from "./errors.js";
import {
  DEFAULT_VILLAGE_LIFE,
  isVillageBackgroundPace,
  simulationAllowance,
  VILLAGE_ACTIVITY_POLICY,
} from "../../../shared/helpers/activity-policy.js";
import type { VillageState } from "../models/world.js";
import { activityUsed, localDateKey, planningAllowance, updateUnits } from "./resident-planning.js";

type AttemptOrigin = "resident" | "world" | "scene" | "room-arrangement";
export type EventAttemptLedger = {
  highWaterDate: string;
  // Older previews stored a request allowance without a separate Pace.
  simulation?: Omit<SimulationStep, "pace"> & {
    pace?: SimulationStep["pace"];
    actionId: string;
    /** Absent on runs admitted under the former per-call cap. */
    retryIncluded?: true;
    used: number;
    limit: number;
    startedAt?: string;
    restored?: true;
    /** Only an approved checkpoint restore can mint a new run for these same dates. */
    repeatOf?: string;
    meetings?: number;
    advancedAt: number;
    finishedAt?: string;
  };
  decisions?: {
    simulationId?: string;
    invitationOffered?: boolean;
    reducedRecall?: true;
    companions?: number;
    sameOuting?: number;
    source?: {
      opportunityId: string;
      newWishes?: number;
      incarnations: Record<string, string>;
      versions: string[];
      changes: { from: string; to: string; before?: string; after: string }[];
      housing?: string[];
      planId?: string;
    };
    at: string;
    kind: string;
    people: string[];
    result: string;
    updates: number;
    historical: boolean;
  }[];
  requests?: { wallTime: number; id: string; batchId?: string }[];
  lastAttemptAt: string;
  attempts: {
    id: string;
    date: string;
    at: string;
    meeting?: string;
    repeatId?: string;
    retryIncluded?: true;
    simulationStep?: string;
    retries?: number;
    batchId?: string;
    origin?: AttemptOrigin;
  }[];
};
export const emptyEventAttempts = (): EventAttemptLedger => ({ highWaterDate: "", lastAttemptAt: "", attempts: [] });
function validStep(step: Omit<SimulationStep, "pace"> & { pace?: SimulationStep["pace"] }) {
  return (
    !!step &&
    typeof step.id === "string" &&
    /^[a-zA-Z0-9-]{1,100}$/.test(step.id) &&
    [1, 2, 48, 336].includes(step.steps) &&
    Number.isSafeInteger(step.step) &&
    step.step >= 1 &&
    step.step <= step.steps &&
    (step.startingPoint === undefined ||
      (typeof step.startingPoint === "string" && step.startingPoint.length <= 256)) &&
    (step.pace === undefined || isVillageBackgroundPace(step.pace))
  );
}
export function validSavedSimulation(raw: unknown) {
  const run = raw as NonNullable<EventAttemptLedger["simulation"]>;
  return (
    !!run &&
    (run.retryIncluded === undefined || run.retryIncluded === true) &&
    (run.step === 0 ? !!run.repeatOf && validStep({ ...run, step: 1 }) && run.used === 0 : validStep(run)) &&
    (run.repeatOf === undefined ||
      (typeof run.repeatOf === "string" &&
        /^[a-zA-Z0-9-]{1,100}$/.test(run.repeatOf) &&
        run.repeatOf !== run.id &&
        run.steps === 336 &&
        !!run.startingPoint &&
        !!run.startedAt &&
        !!run.pace)) &&
    typeof run.actionId === "string" &&
    /^[a-zA-Z0-9-]{1,100}$/.test(run.actionId) &&
    (run.step === 1) === (run.id === run.actionId) &&
    Number.isSafeInteger(run.used) &&
    run.used >= 0 &&
    // Earlier previews allowed up to 320 requests in a saved run.
    Number.isSafeInteger(run.limit) &&
    run.limit <= 320 &&
    (run.pace !== "off" || run.limit === 0) &&
    (run.startedAt === undefined ||
      (typeof run.startedAt === "string" && Number.isFinite(Date.parse(run.startedAt)))) &&
    run.used <= run.limit &&
    Number.isSafeInteger(run.advancedAt) &&
    run.advancedAt >= 0
  );
}
/** Called only in the clock transaction for a fresh action. The first action owns the run. */
export function advanceSimulation(state: VillageState, request: VillageTimeAdvance, advancedAt: number, until?: Date) {
  const step = request.simulation;
  if (
    !step ||
    !validStep(step) ||
    "limit" in step ||
    !isVillageBackgroundPace(step.pace) ||
    request.milliseconds !== (step.steps === 1 ? 604_800_000 : 1_800_000)
  )
    throw badRequest("Choose a simulation length and Activity.");
  const ledger = (state.eventAttempts ??= emptyEventAttempts());
  const prior = ledger.simulation;
  const prepared = prior?.repeatOf && prior.step === 0 && !prior.restored;
  if (step.step === 1 && !prepared) {
    if (request.actionId !== step.id) throw conflict("Start a new simulation.");
  } else if (
    !prior ||
    prior.restored ||
    step.id !== prior.id ||
    step.startingPoint !== prior.startingPoint ||
    step.pace !== prior.pace ||
    step.steps !== prior.steps ||
    step.step !== prior.step + 1 ||
    (step.step === 1 ? prior.id !== request.actionId : prior.id === request.actionId)
  ) {
    throw conflict("This simulation changed. Refresh Debug.");
  }
  ledger.simulation = {
    id: step.id,
    pace: step.pace,
    steps: step.steps,
    step: step.step,
    ...((step.step === 1 && !prepared) || prior?.retryIncluded ? { retryIncluded: true as const } : {}),
    ...(prior?.repeatOf && (prepared || step.step > 1) ? { repeatOf: prior.repeatOf } : {}),
    limit:
      step.step === 1 && !prepared ? simulationAllowance(step.pace, state.villagers.length, step.steps) : prior!.limit,
    startingPoint: step.startingPoint,
    startedAt:
      step.step === 1 && until ? new Date(until.getTime() - request.milliseconds).toISOString() : prior?.startedAt,
    actionId: request.actionId,
    used: step.step === 1 ? 0 : prior!.used,
    meetings: step.step === 1 ? 0 : (prior!.meetings ?? 0),
    advancedAt,
    ...(until && step.step === step.steps ? { finishedAt: until.toISOString() } : {}),
  };
}
/** Release a completed step run without adding the time spent waiting for replies. */
export function releaseFinishedSimulation(state: VillageState, actionId?: string, wall = Date.now()) {
  const run = state.eventAttempts?.simulation,
    clock = state.clock;
  if (
    !actionId ||
    run?.actionId !== actionId ||
    clock?.simulationAt === undefined ||
    clock.lastAdvance?.actionId !== actionId ||
    run.step < run.steps
  )
    return;
  clock.advanceMs = Math.max(0, clock.simulationAt - wall);
  delete clock.simulationAt;
}
export function simulationAbsence(state: VillageState, batchId?: string) {
  const run = state.eventAttempts?.simulation;
  return run?.steps === 1 && run.id === batchId ? run : undefined;
}
/** Only the job created by this exact clock action can use its Pace. */
export function stepPace(state: VillageState, actionId?: string) {
  const run = state.eventAttempts?.simulation;
  return run && run.steps !== 1 && run.actionId === actionId ? run.pace : undefined;
}
/** A user-started DEBUG run keeps permission for its own step or absence when the view is hidden. */
export function simulationRunsHidden(state: VillageState, batchId?: string, actionId?: string): boolean {
  const run = state.eventAttempts?.simulation;
  if (!run?.pace || run.pace === "off" || run.restored || !run.step) return false;
  return batchId
    ? !actionId && state.returnCatchup?.batch?.id === batchId && !!simulationAbsence(state, batchId)
    : !!actionId && stepPace(state, actionId) !== undefined;
}
export function reviewPace(state: VillageState, actionId?: string) {
  return stepPace(state, actionId) ?? state.backgroundPace;
}
/** Read-only input for planning. Never publish this projection as Village settings. */
export function planningView(state: VillageState, pace?: SimulationStep["pace"]): VillageState {
  if (pace === undefined) return state;
  const repeat = repeatingWeek(state, state.eventAttempts?.simulation?.actionId);
  const ledger = state.eventAttempts;
  return {
    ...state,
    ...(repeat && ledger
      ? { eventAttempts: { ...ledger, attempts: ledger.attempts.filter((a) => a.repeatId === repeat) } }
      : {}),
    backgroundPace: pace,
    villageLife: state.villageLife ?? { ...DEFAULT_VILLAGE_LIFE, mode: "visible" },
  };
}
/** Only the same saved update can use its retry after the allowance is full. */
export function lifeRequestAvailable(
  state: VillageState,
  batchId?: string,
  simulationStep?: string,
  date?: string,
  jobId?: string,
): boolean {
  const ledger = state.eventAttempts;
  const batch = batchId && state.returnCatchup?.batch?.id === batchId ? state.returnCatchup.batch : undefined;
  const absence = simulationAbsence(state, batchId);
  if (batch?.simulationPace !== undefined && absence?.pace !== batch.simulationPace) return false;
  const prior = jobId ? ledger?.attempts.find((a) => a.id === jobId) : undefined;
  if (
    prior &&
    (prior.batchId !== batchId ||
      (date !== undefined && prior.date !== date) ||
      prior.retries ||
      prior.origin === "scene")
  )
    return false;
  const included = prior?.retryIncluded === true;
  if (included && prior.simulationStep !== simulationStep) return false;
  if (simulationStep !== undefined || absence) {
    const run = ledger?.simulation;
    if (
      !run ||
      run.restored ||
      run.step === 0 ||
      run.pace === "off" ||
      (!included && run.used >= run.limit) ||
      (batchId ? !absence : run.steps === 1 || simulationStep !== run.actionId)
    )
      return false;
  }
  if (batch) {
    if (included) return prior.date === batch.budgetDate && (batch.status === "running" || batch.status === "failed");
    const used = ledger?.attempts.reduce((n, a) => n + (a.batchId === batch.id ? updateUnits(a) : 0), 0) ?? 0;
    if (!(used < batch.opportunityLimit)) return false;
    if (date && date !== batch.budgetDate) return false;
    return (
      activityUsed(state, batch.budgetDate) <
      (batch.dailyReviewLimit ??
        (state.backgroundPace === "off" ? VILLAGE_ACTIVITY_POLICY.lively.reviews : planningAllowance(state)))
    );
  }
  if (batchId && !absence) return false;
  if (included)
    return (
      reviewPace(state, simulationStep) !== "off" &&
      prior.repeatId === repeatingWeek(state, simulationStep) &&
      (!!prior.repeatId || prior.date >= (ledger?.highWaterDate ?? ""))
    );
  if (!date) return true;
  const view = planningView(state, stepPace(state, simulationStep));
  return (
    (!!repeatingWeek(state, simulationStep) || date >= (ledger?.highWaterDate ?? "")) &&
    activityUsed(view, date) < planningAllowance(view)
  );
}

/** Called in the same transaction as reserveEventAttempt. First sends already own their slot. */
export function reserveLifeRequest(
  state: VillageState,
  id: string,
  batchId?: string,
  simulationStep?: string,
  retry = false,
  wallTime = Date.now(),
) {
  const ledger = state.eventAttempts!;
  const attempt = ledger.attempts.find((a) => a.id === id);
  if (!attempt || attempt.batchId !== batchId) throw new Error("The Activity reservation changed.");
  if (retry && !lifeRequestAvailable(state, batchId, simulationStep, attempt.date, id))
    throw new Error("Activity allowance reached.");
  if (!retry && (attempt.retryIncluded || attempt.retries)) throw new Error("This update already started.");
  const included = retry && attempt.retryIncluded;
  const run = simulationStep !== undefined || simulationAbsence(state, batchId) ? ledger.simulation : undefined;
  if (simulationStep !== undefined || run) {
    if (
      !run ||
      (!included && run.used >= run.limit) ||
      (batchId ? run.id !== batchId : run.actionId !== simulationStep)
    )
      throw new Error("The simulation changed.");
  }
  if (retry) attempt.retries = 1;
  else if (run ? run.retryIncluded : batchId ? state.returnCatchup?.batch?.retryIncluded : true) {
    attempt.retryIncluded = true;
    if (simulationStep) attempt.simulationStep = simulationStep;
  }
  if (run) {
    if (!included) run.used++;
    return;
  }
  if (!state.villageLife) return;
  // Short diagnostic history only. Spending is governed by Village dates, never wall time.
  ledger.requests = (ledger.requests ?? []).filter((row) => row.wallTime > wallTime - 86_400_000).slice(-119);
  ledger.requests.push({ id, wallTime, ...(batchId ? { batchId } : {}) });
}
export function activityDate(state: Pick<VillageState, "timeZone">, now: Date): string {
  return localDateKey(new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone));
}

/** Next live admission, not an accrued credit. Catch-up has its own bounded admission window. */
export function nextEventAttemptAt(state: VillageState, now: Date): number | null {
  const policy = VILLAGE_ACTIVITY_POLICY[state.backgroundPace];
  const batch = state.returnCatchup?.batch;
  const date = activityDate(state, now);
  const ledger = state.eventAttempts ?? emptyEventAttempts();
  if (!policy.reviews || !state.setupAt || (batch && !["completed", "cancelled"].includes(batch.status))) return null;
  if (date < ledger.highWaterDate) return null;
  const last = Date.parse(ledger.lastAttemptAt);
  let next = Number.isFinite(last) ? last + policy.intervalMs : now.getTime();
  if (activityUsed(state, date) >= planningAllowance(state)) {
    const midnight = new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
    midnight.setDate(midnight.getDate() + 1);
    midnight.setHours(0, 0, 0, 0);
    next = Math.max(next, midnight.getTime());
  }
  return next;
}
export function eventAttemptAvailable(
  state: VillageState,
  date: string,
  now: number,
  batchId?: string,
  simulationStep?: string,
  meeting?: string,
): boolean {
  const ledger = state.eventAttempts ?? emptyEventAttempts();
  const batch = state.returnCatchup?.batch;
  const active = batch && !["completed", "cancelled"].includes(batch.status);
  if (batchId)
    return (
      active === true &&
      batch.id === batchId &&
      batch.status === "running" &&
      batch.budgetDate === date &&
      lifeRequestAvailable(state, batchId, simulationStep, date)
    );
  if (active || !lifeRequestAvailable(state, undefined, simulationStep, date)) return false;
  const planning = planningView(state, stepPace(state, simulationStep));
  const attempts = planning.eventAttempts?.attempts ?? [];
  const repeat = repeatingWeek(state, simulationStep);
  const lastAt = repeat ? attempts.at(-1)?.at : ledger.lastAttemptAt;
  // A second attended booking in the same interval owns its own review. Only
  // timing changes. Each meeting still needs an Activity slot.
  let overlapping = false;
  if (meeting) {
    const at = new ZonedDate(new Date(now), state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
    const m = at.getHours() * 60 + at.getMinutes();
    if (
      !planning.villageLife ||
      state.processedActionIds.includes(meeting) ||
      attempts.some((a) => a.meeting === meeting)
    )
      return false;
    const attended = (id: string) =>
      state.residentPlans.plans.some(
        (p) =>
          p.id + "-encounter" === id &&
          p.followThrough &&
          p.kind === "meeting" &&
          p.status === "completed" &&
          p.dateKey === date &&
          p.startMinute <= m &&
          m < p.endMinute,
      );
    if (!attended(meeting)) return false;
    const last = attempts.at(-1);
    overlapping = !!last?.meeting && last.at === lastAt && last.date === date && attended(last.meeting);
  }
  return (
    date ===
      localDateKey(
        new ZonedDate(new Date(now).toISOString(), state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
      ) &&
    (!!repeat || date >= ledger.highWaterDate) &&
    (overlapping || !lastAt || now - Date.parse(lastAt) >= VILLAGE_ACTIVITY_POLICY[planning.backgroundPace].intervalMs)
  );
}
/** Durable pre-dispatch reservation; failure, no action and unknown outcomes never refund it. */
export function reserveEventAttempt(
  state: VillageState,
  id: string,
  date: string,
  now: number,
  batchId?: string,
  origin: AttemptOrigin = "resident",
  simulationStep?: string,
  meeting?: string,
): void {
  const ledger = (state.eventAttempts ??= emptyEventAttempts());
  if (batchId && (state.returnCatchup?.batch?.id !== batchId || state.returnCatchup.batch.status !== "running"))
    throw new Error("The catch-up batch is no longer active.");
  const existing = ledger.attempts.find((row) => row.id === id);
  if (existing) {
    if (existing.batchId !== batchId) throw new Error("Resident activity reservation belongs to another batch.");
    if (existing.date !== date) throw new Error("Resident activity reservation belongs to another date.");
    return;
  }
  if (!eventAttemptAvailable(state, date, now, batchId, simulationStep, meeting))
    throw new Error("Automatic resident activity budget is unavailable.");
  if (date > ledger.highWaterDate) ledger.highWaterDate = date;
  const at = new Date(now).toISOString();
  const repeatId = repeatingWeek(state, simulationStep);
  if (at > ledger.lastAttemptAt) ledger.lastAttemptAt = at;
  ledger.attempts.push({
    id,
    date,
    at,
    ...(repeatId ? { repeatId } : {}),
    origin,
    ...(meeting ? { meeting } : {}),
    ...(batchId ? { batchId } : {}),
  });
  // The latest world reservation also gates unresolved circumstances across
  // month boundaries, even when its answer was quiet or failed.
  const ordinaryWorld = ledger.attempts.findLast((row) => row.origin === "world" && !row.repeatId);
  const lastWorld = ledger.attempts.findLast((row) => row.origin === "world");
  ledger.attempts = ledger.attempts.filter(
    (row) => row === lastWorld || row === ordinaryWorld || row.date >= date.slice(0, 7) + "-01",
  );
}
