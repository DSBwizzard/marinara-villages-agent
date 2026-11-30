import type { NarrativeCondition, NarrativeState } from "../models/narrative-model.js";
import type { ZoneStatusObservation } from "../models/world.js";

export function activeNarrativeConditions(narrative: NarrativeState | undefined, at: string): NarrativeCondition[] {
  return (narrative?.conditions ?? []).filter(
    (row) => row.startsAt <= at && (!row.endsAt || row.endsAt > at) && (!row.clearedAt || row.clearedAt > at),
  );
}

/** Record only local evidence the player can see, with each observation's own lifetime. */
export function observedNarrativeStatuses(
  narrative: NarrativeState | undefined,
  venueId: string,
  zoneId: string,
  at: string,
  previous: ZoneStatusObservation[] = [],
): ZoneStatusObservation[] {
  if (!narrative) return [];
  const statuses: ZoneStatusObservation[] = [];
  for (const situation of narrative.situations) {
    if (
      situation.status !== "active" ||
      situation.updatedAt > at ||
      situation.scope !== "zone" ||
      !situation.targets.some((target) => target.venueId === venueId && target.zoneId === zoneId)
    )
      continue;
    const source = narrative.receipts.findLast((receipt) =>
      receipt.after.situations.some((row) => row.id === situation.id && row.revision === situation.revision),
    );
    if (source?.source === "scene" && !source.rejected) {
      if (
        !source.after.conditions.some(
          (condition) => condition.venueId === venueId && condition.zoneId === zoneId && !condition.clearedAt,
        )
      )
        statuses.push({ id: situation.id, text: situation.summary, revision: situation.revision });
    } else {
      const known = previous.find((row) => row.id === situation.id && !row.conditionId);
      if (known) statuses.push({ ...known, ...(known.revision !== situation.revision ? { lastObserved: true } : {}) });
    }
  }
  for (const condition of activeNarrativeConditions(narrative, at)) {
    if (condition.venueId !== venueId || condition.zoneId !== zoneId) continue;
    statuses.push(observeNarrativeCondition(condition));
  }
  return statuses;
}

export function observeNarrativeCondition(condition: NarrativeCondition): ZoneStatusObservation {
  return {
    id: condition.situationId,
    conditionId: condition.id,
    revision: condition.revision,
    text: condition.observation,
    ...(condition.restriction === "ordinary-use" ? { restricted: true } : {}),
    ...(condition.endsAt ? { endsAt: condition.endsAt } : {}),
  };
}
/** Expiry reveals the baseline for the requested instant, without repairing physical prose. */
export function effectiveWeather(narrative: NarrativeState | undefined, at: string, baseline: string): string {
  const weather = narrative?.weather;
  return weather && weather.startsAt <= at && weather.endsAt > at ? weather.description : baseline;
}
export function environmentObservations(
  narrative: NarrativeState | undefined,
  at: string,
  venueId: string,
  zoneId: string,
) {
  return activeNarrativeConditions(narrative, at)
    .filter((row) => row.venueId === venueId && row.zoneId === zoneId)
    .map(({ id, revision, observation, restriction, remedy }) => ({ id, revision, observation, restriction, remedy }));
}

export function ordinaryUseRestricted(
  narrative: NarrativeState | undefined,
  at: string,
  venueId: string,
  zoneId: string,
) {
  return environmentObservations(narrative, at, venueId, zoneId).some((row) => row.restriction === "ordinary-use");
}
export function nextEnvironmentDeadline(narrative: NarrativeState | undefined, now: number): number | null {
  const times = [
    narrative?.weather?.endsAt,
    ...(narrative?.conditions ?? []).filter((row) => !row.clearedAt).map((row) => row.endsAt),
  ].flatMap((at) => (at && Date.parse(at) > now ? [Date.parse(at)] : []));
  return times.length ? Math.min(...times) : null;
}
