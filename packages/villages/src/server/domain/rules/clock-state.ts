import type { VillageState } from "../models/world.js";
import type { VillageClockRecord } from "../../../shared/contracts/clock.js";
export function decodeVillageClock(raw: unknown, atRepeatStart = false): VillageClockRecord | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object") throw new Error("The saved village clock could not be read. Restore it from a backup.");
  if (Array.isArray(raw)) throw new Error("The saved village clock could not be read. Restore it from a backup.");
  const value = raw as Record<string, unknown>;
  if (
    value.advanceMs !== undefined &&
    (!Number.isSafeInteger(value.advanceMs) || Number(value.advanceMs) < 0 || Number(value.advanceMs) > 253402300799999)
  )
    throw new Error("The saved Village time advance could not be read. Restore it from a backup.");
  const lastAdvance = value.lastAdvance as VillageClockRecord["lastAdvance"];
  if (
    lastAdvance !== undefined &&
    (!lastAdvance ||
      typeof lastAdvance.actionId !== "string" ||
      !/^[a-zA-Z0-9-]{1,100}$/.test(lastAdvance.actionId) ||
      !Number.isSafeInteger(lastAdvance.milliseconds) ||
      lastAdvance.milliseconds <= 0)
  )
    throw new Error("The saved Village time request could not be read. Restore it from a backup.");
  const advanceReceipts = value.advanceReceipts;
  if (
    advanceReceipts !== undefined &&
    (!Array.isArray(advanceReceipts) ||
      advanceReceipts.some(
        (receipt) =>
          !receipt ||
          typeof receipt !== "object" ||
          typeof receipt.actionId !== "string" ||
          !/^[a-zA-Z0-9-]{1,100}$/.test(receipt.actionId) ||
          !Number.isSafeInteger(receipt.milliseconds) ||
          receipt.milliseconds <= 0,
      ) ||
      new Set(advanceReceipts.map((receipt) => receipt.actionId)).size !== advanceReceipts.length)
  )
    throw new Error("The saved Village time requests could not be read. Restore them from a backup.");
  if (
    value.replayUntilDate !== undefined &&
    value.replayUntilDate !== "" &&
    (typeof value.replayUntilDate !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value.replayUntilDate) ||
      !Number.isFinite(Date.parse(value.replayUntilDate + "T00:00:00Z")) ||
      new Date(value.replayUntilDate + "T00:00:00Z").toISOString().slice(0, 10) !== value.replayUntilDate)
  )
    throw new Error("The saved village clock could not be read. Restore it from a backup.");
  if (
    (value.simulationAt !== undefined &&
      (!Number.isSafeInteger(value.simulationAt) ||
        !lastAdvance ||
        (!value.advanceMs && !(atRepeatStart && value.advanceMs === 0)) ||
        Number(value.simulationAt) < 0 ||
        Number(value.simulationAt) > Date.parse(String(value.trustedAt)))) ||
    !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 1 ||
    typeof value.trustedAt !== "string" ||
    !Number.isFinite(Date.parse(value.trustedAt))
  )
    throw new Error("The saved village clock could not be read. Restore it from a backup.");
  return {
    revision: Number(value.revision),
    trustedAt: value.trustedAt,
    ...(typeof value.simulationAt === "number" ? { simulationAt: value.simulationAt } : {}),
    replayUntilDate: typeof value.replayUntilDate === "string" ? value.replayUntilDate : "",
    ...(value.advanceMs !== undefined ? { advanceMs: Number(value.advanceMs) } : {}),
    ...(lastAdvance ? { lastAdvance: { actionId: lastAdvance.actionId, milliseconds: lastAdvance.milliseconds } } : {}),
    ...(Array.isArray(advanceReceipts)
      ? { advanceReceipts: advanceReceipts.map(({ actionId, milliseconds }) => ({ actionId, milliseconds })) }
      : {}),
  };
}
export function calendarReplay(state: VillageState, now: Date): boolean {
  const key =
    String(now.getFullYear()).padStart(4, "0") +
    "-" +
    String(now.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(now.getDate()).padStart(2, "0");
  return !!state.clock?.replayUntilDate && key <= state.clock.replayUntilDate;
}

/** The exception ends with the hold. A wall-clock wake cannot borrow it. */
export function repeatingWeek(state: VillageState, actionId?: string) {
  const run = state.eventAttempts?.simulation;
  return actionId &&
    run?.repeatOf &&
    !run.restored &&
    run.step > 0 &&
    state.clock?.simulationAt !== undefined &&
    state.clock.lastAdvance?.actionId === actionId &&
    run.actionId === actionId
    ? run.id
    : undefined;
}
