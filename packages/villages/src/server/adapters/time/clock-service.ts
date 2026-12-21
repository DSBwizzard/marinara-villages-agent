import type { VillageRepository } from "../../domain/models/world-repository.js";
import type { VillageClockRecord, VillageClockView } from "../../../shared/contracts/clock.js";
import { ZonedDate, validTimeZone } from "../../../shared/helpers/zoned-date.js";
import type { VillageClockAuthority } from "./clock-gate.js";
import { badRequest, conflict } from "../../domain/rules/errors.js";

// Keep a month inside the four-digit calendar for agenda planning and ordinary ticks.
const MAX_VILLAGE_INSTANT = Date.UTC(9999, 10, 30);
const villageDateKey = (date: Date) =>
  String(date.getFullYear()).padStart(4, "0") +
  "-" +
  String(date.getMonth() + 1).padStart(2, "0") +
  "-" +
  String(date.getDate()).padStart(2, "0");

/** Wall time plus a durable development advance. Operational clocks remain on the host. */
export function createVillageClock(
  repository: VillageRepository,
  sources = {
    wall: () => Date.now(),
    zone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  },
): VillageClockAuthority {
  let zone = sources.zone();
  let cached: VillageClockRecord | null = null;
  let cachedWorld = "";
  let tail: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = tail.then(fn, fn);
    tail = next.catch(() => {});
    return next;
  }
  function view(): VillageClockView {
    return {
      revision: cached?.revision ?? 1,
      timeZone: zone,
      instant: new Date(cached?.simulationAt ?? sources.wall() + (cached?.advanceMs ?? 0)).toISOString(),
      ...(cached?.simulationAt !== undefined ? { simulationHeld: true } : {}),
      advanceMs: cached?.advanceMs ?? 0,
      worldId: cachedWorld,
      lastAdvanceActionId: cached?.lastAdvance?.actionId,
    };
  }
  async function observeUnlocked(): Promise<VillageClockView> {
    const state = await repository.readAuthority();
    const stored = state.clock;
    const wall = stored?.simulationAt ?? sources.wall() + (stored?.advanceMs ?? 0);
    const world = JSON.stringify([state.seed, state.setupAt]);
    if (cachedWorld !== world) cached = stored;
    cachedWorld = world;
    zone = validTimeZone(state.timeZone) ? state.timeZone : sources.zone();
    if (!validTimeZone(zone)) throw new Error("The Engine host did not provide a valid timezone.");
    const previous = Math.max(
      stored ? Date.parse(stored.trustedAt) : wall,
      stored && cached?.revision === stored.revision ? Date.parse(cached.trustedAt) : wall,
    );
    const key = villageDateKey(new ZonedDate(previous, zone));
    const currentKey = villageDateKey(new ZonedDate(wall, zone));
    const replayUntilDate =
      currentKey < key
        ? [stored?.replayUntilDate ?? "", cached?.replayUntilDate ?? "", key].sort().at(-1)!
        : (stored?.replayUntilDate ?? "");
    const desired: VillageClockRecord = {
      revision: stored?.revision ?? 1,
      trustedAt: new Date(Math.max(wall, previous)).toISOString(),
      replayUntilDate,
      ...(stored?.simulationAt !== undefined ? { simulationAt: stored.simulationAt } : {}),
      ...(stored?.advanceMs !== undefined ? { advanceMs: stored.advanceMs } : {}),
      ...(stored?.lastAdvance ? { lastAdvance: stored.lastAdvance } : {}),
      ...(stored?.advanceReceipts ? { advanceReceipts: stored.advanceReceipts } : {}),
    };
    if (
      !stored ||
      !state.timeZone ||
      stored.replayUntilDate !== desired.replayUntilDate ||
      Date.parse(desired.trustedAt) - Date.parse(stored.trustedAt) >= 10_000
    ) {
      let changed = false;
      await repository.mutateAuthority((current) => {
        if (
          current.seed !== state.seed ||
          current.setupAt !== state.setupAt ||
          current.timeZone !== state.timeZone ||
          JSON.stringify(current.clock) !== JSON.stringify(stored)
        ) {
          changed = true;
          return;
        }
        current.timeZone ||= zone;
        current.clock = desired;
      });
      if (changed) {
        return observeUnlocked();
      }
      const fresh = await repository.readAuthority();
      if (JSON.stringify(fresh.clock) !== JSON.stringify(desired)) {
        return observeUnlocked();
      }
    }
    cached = desired;
    return view();
  }
  return {
    observe: () => serial(observeUnlocked),
    now: (advanceMs = cached?.advanceMs ?? 0) =>
      new ZonedDate(
        cached?.simulationAt !== undefined && cached.advanceMs === advanceMs
          ? cached.simulationAt
          : sources.wall() + advanceMs,
        zone,
      ),
    onAdvance(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    advanceSettled() {
      for (const listener of listeners) listener();
    },
    returnToRealTime: (request) =>
      serial(async () => {
        if (!request || typeof request.worldId !== "string" || !Number.isSafeInteger(request.revision))
          throw badRequest("Refresh the Village clock before returning to real time.");
        await observeUnlocked();
        let committed: VillageClockRecord | null = null;
        await repository.mutateAuthority((state) => {
          committed = null;
          const clock = state.clock;
          if (!clock || JSON.stringify([state.seed, state.setupAt]) !== request.worldId)
            throw conflict("The Village changed. Refresh its clock first.", "CLOCK_CHANGED");
          if (!clock.advanceMs && clock.simulationAt === undefined) return false;
          if (clock.revision !== request.revision || !Number.isSafeInteger(clock.revision + 1))
            throw conflict("Time already changed. Refresh the clock before trying again.", "CLOCK_CHANGED");
          const status = state.returnCatchup?.batch?.status;
          if (status && status !== "completed" && status !== "cancelled")
            throw conflict("Finish Village catch-up before returning to real time.");
          const wall = sources.wall();
          const pending = state.eventAttempts?.simulation;
          if (pending?.repeatOf && pending.step === 0) pending.restored = true;
          if (request.finishSimulation !== undefined) {
            const run = state.eventAttempts?.simulation;
            if (
              !run ||
              run.actionId !== request.finishSimulation ||
              clock.lastAdvance?.actionId !== run.actionId ||
              clock.simulationAt === undefined ||
              run.step >= run.steps
            )
              throw conflict("The simulation changed. Refresh Debug.", "CLOCK_CHANGED");
            // Keep the simulated date. Only release the hold between steps.
            state.clock = { ...clock, revision: clock.revision + 1, advanceMs: Math.max(0, clock.simulationAt - wall) };
            delete state.clock.simulationAt;
            committed = state.clock;
            return;
          }
          const trusted = Math.max(clock.simulationAt ?? wall + clock.advanceMs, Date.parse(clock.trustedAt));
          const lastDay = villageDateKey(new ZonedDate(trusted, zone));
          const replayUntilDate =
            villageDateKey(new ZonedDate(wall, zone)) < lastDay && clock.replayUntilDate < lastDay
              ? lastDay
              : clock.replayUntilDate;
          state.clock = {
            ...clock,
            advanceMs: 0,
            revision: clock.revision + 1,
            trustedAt: new Date(trusted).toISOString(),
            replayUntilDate,
          };
          delete state.clock.simulationAt;
          committed = state.clock;
        });
        if (committed) cached = committed;
        const result = await observeUnlocked();
        if (committed) for (const listener of listeners) listener();
        return result;
      }),
    advance: (request, effect) =>
      serial(async () => {
        if (
          !request ||
          !Number.isSafeInteger(request.milliseconds) ||
          request.milliseconds <= 0 ||
          !Number.isSafeInteger(request.revision) ||
          typeof request.worldId !== "string" ||
          typeof request.actionId !== "string" ||
          !/^[a-zA-Z0-9-]{1,100}$/.test(request.actionId)
        )
          throw badRequest("Choose a positive duration and refresh the Village clock.");
        await observeUnlocked();
        let advanced = false;
        let committed: VillageClockRecord | null = null;
        await repository.mutateAuthority(
          (state) => {
            advanced = false;
            const clock = state.clock;
            if (JSON.stringify([state.seed, state.setupAt]) !== request.worldId || !clock)
              throw conflict("The Village changed. Refresh its clock before advancing time.", "CLOCK_CHANGED");
            if (!state.foundedAt) throw badRequest("Found a Village before advancing time.");
            committed = clock;
            const receipt =
              clock.advanceReceipts?.find((entry) => entry.actionId === request.actionId) ??
              (clock.lastAdvance?.actionId === request.actionId ? clock.lastAdvance : undefined);
            if (receipt) {
              if (receipt.milliseconds !== request.milliseconds)
                throw conflict("This time request already used another duration.");
              return false;
            }
            if (clock.revision !== request.revision)
              throw conflict("Time already changed. Refresh the clock before advancing again.", "CLOCK_CHANGED");
            if (
              request.simulation &&
              request.simulation.step > 1 &&
              (clock.simulationAt === undefined ||
                !clock.advanceMs ||
                !clock.lastAdvance ||
                clock.lastAdvance.actionId !== state.eventAttempts?.simulation?.actionId)
            )
              throw conflict("Time changed after this simulation. Start a new run.", "CLOCK_CHANGED");
            const run = state.eventAttempts?.simulation;
            if (
              clock.simulationAt !== undefined &&
              run?.repeatOf &&
              !run.restored &&
              (!request.simulation ||
                request.simulation.id !== run.id ||
                request.simulation.step !== run.step + 1 ||
                (run.step === 0 &&
                  (clock.simulationAt !== Date.parse(run.startedAt!) || clock.lastAdvance?.actionId !== run.actionId)))
            )
              throw conflict("Finish the repeated week before changing time.");
            const wall = sources.wall();
            const from = clock.simulationAt ?? wall + (clock.advanceMs ?? 0);
            const stepped = !!request.simulation && request.simulation.steps !== 1;
            const target = from + request.milliseconds;
            const offset = stepped ? (clock.advanceMs ?? 0) + request.milliseconds : Math.max(0, target - wall);
            if (
              !Number.isSafeInteger(offset) ||
              target > MAX_VILLAGE_INSTANT ||
              !Number.isFinite(target) ||
              !Number.isSafeInteger(clock.revision + 1)
            )
              throw badRequest("That duration exceeds the Village calendar.");
            state.clock = {
              ...clock,
              revision: clock.revision + 1,
              advanceMs: offset,
              trustedAt: new Date(Math.max(target, Date.parse(clock.trustedAt))).toISOString(),
              lastAdvance: { actionId: request.actionId, milliseconds: request.milliseconds },
              advanceReceipts: [
                ...(clock.advanceReceipts ?? []),
                ...(!clock.advanceReceipts?.some((entry) => entry.actionId === clock.lastAdvance?.actionId) &&
                clock.lastAdvance
                  ? [clock.lastAdvance]
                  : []),
                { actionId: request.actionId, milliseconds: request.milliseconds },
              ],
            };
            if (stepped) state.clock.simulationAt = target;
            else delete state.clock.simulationAt;
            effect?.(state, new Date(from), new Date(target));
            committed = state.clock;
            advanced = true;
          },
          effect ? { memories: true } : undefined,
        );
        if (committed) cached = committed;
        const result = await observeUnlocked();
        if (advanced) for (const listener of listeners) listener();
        return result;
      }),
  };
}
