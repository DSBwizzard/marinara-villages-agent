export const AUTOMATIC_INPUT_LIMIT = 16_000;
export const AUTOMATIC_INPUT_BYTES = 64_000;

export type AutomaticActivity =
  "initiative" | "encounter" | "relationship" | "followup" | "routine" | "world" | "agenda" | "room";
export type TokenTotals = {
  requests: number;
  input: number;
  estimated: number;
  output: number;
  missingOutput: number;
  largest: number;
  reduced: number;
  blocked: number;
};
export type TokenBreakdown = {
  totals: TokenTotals;
  activities: (TokenTotals & { activity: AutomaticActivity })[];
};
export type AutomaticReport = {
  simulation: TokenBreakdown;
  ordinary: TokenBreakdown;
  preparation: TokenBreakdown;
  incomplete: boolean;
};
