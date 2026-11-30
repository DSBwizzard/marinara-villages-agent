import { asRecord } from "./coerce.js";

export const REST_TIMING_STEP = 15;
export const restFlexibilityLimits = { timingMinutes: 180, shorterMinutes: 240, longerMinutes: 240 };
export const defaultRestFlexibility = { timingMinutes: 30, shorterMinutes: 60, longerMinutes: 60 };
export type RestFlexibility = typeof defaultRestFlexibility;

export function readRestFlexibility(value: unknown): RestFlexibility | undefined {
  const { timingMinutes, shorterMinutes, longerMinutes } = asRecord(value);
  const valid = (minutes: unknown, limit: number): minutes is number =>
    typeof minutes === "number" && minutes >= 0 && minutes <= limit && minutes % REST_TIMING_STEP === 0;
  if (
    valid(timingMinutes, restFlexibilityLimits.timingMinutes) &&
    valid(shorterMinutes, restFlexibilityLimits.shorterMinutes) &&
    valid(longerMinutes, restFlexibilityLimits.longerMinutes)
  )
    return { timingMinutes, shorterMinutes, longerMinutes };
}
