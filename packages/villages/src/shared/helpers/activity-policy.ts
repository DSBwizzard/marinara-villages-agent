import type { VillageBackgroundPace, VillageLife } from "../contracts/village.js";

/** One policy for automatic activity. */
export const VILLAGE_ACTIVITY_POLICY = {
  off: { label: "Agendas only", reviews: 0, intervalMs: 0 },
  quiet: { label: "Quiet", reviews: 2, intervalMs: 60 * 60_000 },
  balanced: { label: "Average", reviews: 6, intervalMs: 30 * 60_000 },
  lively: { label: "Busy", reviews: 12, intervalMs: 15 * 60_000 },
} as const satisfies Record<VillageBackgroundPace, { label: string; reviews: number; intervalMs: number }>;

export const DEFAULT_VILLAGE_BACKGROUND_PACE: VillageBackgroundPace = "balanced";
export const VILLAGE_BACKGROUND_PACES = Object.keys(VILLAGE_ACTIVITY_POLICY) as VillageBackgroundPace[];

export function isVillageBackgroundPace(value: unknown): value is VillageBackgroundPace {
  return typeof value === "string" && Object.hasOwn(VILLAGE_ACTIVITY_POLICY, value);
}

export const DEFAULT_VILLAGE_LIFE: VillageLife = { mode: "continuous", returnLimit: 8 };
export function simulationAllowance(pace: VillageBackgroundPace, residents: number, steps: number) {
  // Absence reviews one return. A week of steps spends at most seven days, even across eight dates.
  return villageLifeReviews(pace, residents) * (steps === 336 ? 7 : 1);
}
export function isVillageLife(value: unknown): value is VillageLife {
  if (!value || typeof value !== "object") return false;
  const settings = value as VillageLife & { requestLimit?: number };
  return (
    ["visible", "return", "continuous"].includes(settings.mode) &&
    // Old saves can carry the retired real-time limit. Do not accept a malformed save.
    (settings.requestLimit === undefined ||
      (Number.isSafeInteger(settings.requestLimit) && settings.requestLimit >= 1 && settings.requestLimit <= 100)) &&
    Number.isSafeInteger(settings.returnLimit) &&
    settings.returnLimit >= 0 &&
    settings.returnLimit <= 20
  );
}
export function villageLifeReviews(pace: VillageBackgroundPace, residents: number): number {
  if (pace === "off" || residents <= 0) return 0;
  const units = Math.min(5, 1 + Math.floor(residents / 3));
  return units * (pace === "quiet" ? 1 : pace === "balanced" ? 2 : 4);
}
export function continuousLife(state: { backgroundPace: VillageBackgroundPace; villageLife?: VillageLife }): boolean {
  return state.backgroundPace !== "off" && state.villageLife?.mode === "continuous";
}
