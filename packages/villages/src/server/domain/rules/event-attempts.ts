import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { SimulationStep, VillageTimeAdvance } from "../../../shared/contracts/clock.js";
import { badRequest, conflict } from "./errors.js";
import {
  DEFAULT_VILLAGE_LIFE,
  isVillageBackgroundPace,
  MAX_SIMULATION_REQUESTS,
  VILLAGE_ACTIVITY_POLICY,
} from "../../../shared/helpers/activity-policy.js";
import type { VillageState } from "../models/world.js";
import { localDateKey, planningAllowance } from "./resident-planning.js";

export type EventAttemptLedger = {
  highWaterDate: string;
  // Older previews stored a request allowance without a separate Pace.
  simulation?: Omit<SimulationStep, "pace"> & {
    pace?: SimulationStep["pace"];
    actionId: string;
    used: number;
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
    batchId?: string;
    origin?: "resident" | "world" | "scene";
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
    Number.isSafeInteger(step.limit) &&
    step.limit >= 0 &&
    step.limit <= MAX_SIMULATION_REQUESTS &&
    (step.pace === undefined || (isVillageBackgroundPace(step.pace) && (step.pace !== "off" || step.limit === 0)))
  );
}
export function validSavedSimulation(raw: unknown) {
  const run = raw as NonNullable<EventAttemptLedger["simulation"]>;
  return (
    validStep(run) &&
    typeof run.actionId === "string" &&
    /^[a-zA-Z0-9-]{1,100}$/.test(run.actionId) &&
    (run.step === 1) === (run.id === run.actionId) &&
    Number.isSafeInteger(run.used) &&
    run.used >= 0 &&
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
    !isVillageBackgroundPace(step.pace) ||
    request.milliseconds !== (step.steps === 1 ? 604_800_000 : 1_800_000)
  )
    throw badRequest("Choose a simulation length, Pace and request allowance.");
  const ledger = (state.eventAttempts ??= emptyEventAttempts());
  const prior = ledger.simulation;
  if (step.step === 1) {
    if (request.actionId !== step.id) throw conflict("Start a new simulation.");
  } else if (
    !prior ||
    step.id !== prior.id ||
    step.limit !== prior.limit ||
    step.pace !== prior.pace ||
    step.steps !== prior.steps ||
    step.step !== prior.step + 1 ||
    prior.id === request.actionId ||
    (prior.limit && prior.used >= prior.limit)
  ) {
    throw conflict("This simulation changed or reached its request limit. Start a new run.");
  }
  ledger.simulation = {
    id: step.id,
    pace: step.pace,
    steps: step.steps,
    step: step.step,
    limit: step.limit,
    actionId: request.actionId,
    used: step.step === 1 ? 0 : prior!.used,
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
    (run.step < run.steps && (!run.limit || run.used < run.limit))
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
export function reviewPace(state: VillageState, actionId?: string) {
  return stepPace(state, actionId) ?? state.backgroundPace;
}
/** Read-only input for planning. Never publish this projection as Village settings. */
export function planningView(state: VillageState, pace?: SimulationStep["pace"]): VillageState {
  return pace === undefined
    ? state
    : {
        ...state,
        backgroundPace: pace,
        villageLife: state.villageLife ?? { ...DEFAULT_VILLAGE_LIFE, mode: "visible" },
      };
}
export function recentLifeRequests(state: VillageState, wallTime = Date.now()) {
  return (state.eventAttempts?.requests ?? []).filter((row) => row.wallTime > wallTime - 86_400_000);
}
export function lifeRequestAvailable(
  state: VillageState,
  batchId?: string,
  wallTime = Date.now(),
  simulationStep?: string,
): boolean {
  const run = state.eventAttempts?.simulation;
  if (
    batchId &&
    state.returnCatchup?.batch?.id === batchId &&
    state.returnCatchup.batch.simulationPace !== undefined &&
    simulationAbsence(state, batchId)?.pace !== state.returnCatchup.batch.simulationPace
  )
    return false;
  if (simulationStep !== undefined || simulationAbsence(state, batchId))
    return (
      !!run &&
      run.pace !== "off" &&
      (batchId ? run.steps === 1 && run.id === batchId : run.steps !== 1) &&
      (simulationStep === undefined || simulationStep === run.actionId) &&
      run.used < run.limit
    );
  const life = state.villageLife;
  if (!life) return true;
  return (
    recentLifeRequests(state, wallTime).length < life.requestLimit &&
    (!batchId ||
      (state.eventAttempts?.requests ?? []).filter((row) => row.batchId === batchId).length < life.returnLimit)
  );
}
export function reserveLifeRequest(
  state: VillageState,
  id: string,
  batchId?: string,
  wallTime = Date.now(),
  simulationStep?: string,
) {
  if (!lifeRequestAvailable(state, batchId, wallTime, simulationStep))
    throw new Error("Village Life has reached its request limit.");
  if (simulationStep !== undefined || simulationAbsence(state, batchId)) {
    state.eventAttempts!.simulation!.used++;
    return;
  }
  if (!state.villageLife) return;
  const ledger = (state.eventAttempts ??= emptyEventAttempts());
  ledger.requests = (ledger.requests ?? []).filter(
    (row) => row.wallTime > wallTime - 86_400_000 || (batchId && row.batchId === batchId),
  );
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
  if (
    ledger.attempts.filter((row) => row.date === date).length >=
    planningAllowance(state.backgroundPace, state.seed, date, state)
  ) {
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
      (batch.dailyReviewLimit ??
        (state.backgroundPace === "off"
          ? VILLAGE_ACTIVITY_POLICY.lively.reviews
          : planningAllowance(state.backgroundPace, state.seed, date, state))) >
        ledger.attempts.filter((row) => row.date === date).length &&
      batch.opportunityLimit > ledger.attempts.filter((row) => row.batchId === batchId).length
    );
  if (active || !lifeRequestAvailable(state, undefined, Date.now(), simulationStep)) return false;
  const planning = planningView(state, stepPace(state, simulationStep));
  // A second attended booking in the same interval owns its own review. Only
  // timing changes. Per-day, real-time and simulation limits all remain binding.
  let overlapping = false;
  if (meeting) {
    const at = new ZonedDate(new Date(now), state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
    const m = at.getHours() * 60 + at.getMinutes();
    if (
      !planning.villageLife ||
      state.processedActionIds.includes(meeting) ||
      ledger.attempts.some((a) => a.meeting === meeting)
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
    const last = ledger.attempts.at(-1);
    overlapping = !!last?.meeting && last.at === ledger.lastAttemptAt && last.date === date && attended(last.meeting);
  }
  return (
    date ===
      localDateKey(
        new ZonedDate(new Date(now).toISOString(), state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
      ) &&
    date >= ledger.highWaterDate &&
    planningAllowance(planning.backgroundPace, state.seed, date, planning) >
      ledger.attempts.filter((row) => row.date === date).length &&
    (overlapping ||
      !ledger.lastAttemptAt ||
      now - Date.parse(ledger.lastAttemptAt) >= VILLAGE_ACTIVITY_POLICY[planning.backgroundPace].intervalMs)
  );
}
/** Durable pre-dispatch reservation; failure, no action and unknown outcomes never refund it. */
export function reserveEventAttempt(
  state: VillageState,
  id: string,
  date: string,
  now: number,
  batchId?: string,
  origin: "resident" | "world" | "scene" = "resident",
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
  ledger.lastAttemptAt = new Date(now).toISOString();
  ledger.attempts.push({
    id,
    date,
    at: ledger.lastAttemptAt,
    origin,
    ...(meeting ? { meeting } : {}),
    ...(batchId ? { batchId } : {}),
  });
  // Retain the current day and a small audit window; highWaterDate prevents replay of retired days.
  ledger.attempts = ledger.attempts.filter((row) => row.date >= date.slice(0, 7) + "-01");
}
