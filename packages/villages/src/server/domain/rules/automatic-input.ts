import type { CapabilityLanguageModelMessage, CapabilityResolvedLanguageModel } from "@marinara-engine/shared";
import {
  AUTOMATIC_INPUT_BYTES,
  AUTOMATIC_INPUT_LIMIT,
  type AutomaticActivity,
  type TokenTotals,
  type TokenBreakdown,
  type AutomaticReport,
} from "../../../shared/contracts/automatic-usage.js";
import { backgroundRevision } from "./background-revision.js";
import type { VillageState } from "../models/world.js";

export type AutomaticInput = {
  world: string;
  run?: string;
  activity: AutomaticActivity;
  estimate: number;
  reduced: boolean;
  blocked: boolean;
};
export type AutomaticSample = AutomaticInput & { id: string; at: number; input?: number; output?: number };
export const automaticWorld = (state: Pick<VillageState, "seed" | "setupAt">) =>
  backgroundRevision([state.seed, state.setupAt]);
// Leave room for a provider tokenizer to count more tokens than the local estimate.
export const AUTOMATIC_INPUT_TARGET = 11_000;
export const INPUT_TOO_LARGE =
  "Automatic update skipped. Required input exceeds 16,000 estimated tokens or 64,000 bytes. No request sent.";

/** Count both messages and the JSON response contract. Do not trust a fitter's post-trim count. */
function automaticSize(messages: CapabilityLanguageModelMessage[], responseFormat?: unknown) {
  return Buffer.byteLength(JSON.stringify({ messages, responseFormat }));
}
export function measureAutomaticInput(
  model: Pick<CapabilityResolvedLanguageModel, "fitContext"> | undefined,
  messages: CapabilityLanguageModelMessage[],
  maxTokens: number,
  responseFormat: unknown,
  state: Pick<VillageState, "seed" | "setupAt">,
  activity: AutomaticActivity,
  reduced: boolean,
  run?: string,
): AutomaticInput {
  const bytes = automaticSize(messages, responseFormat);
  const before =
    bytes <= AUTOMATIC_INPUT_BYTES ? model?.fitContext(messages, { maxTokens }).estimatedTokensBefore : undefined;
  const format = responseFormat ? Buffer.byteLength(JSON.stringify(responseFormat)) : 0;
  const estimate =
    before == null ? Math.ceil(bytes / 4) + 6 * messages.length : Math.ceil(before) + Math.ceil(format / 4);
  const invalid = !Number.isSafeInteger(estimate) || estimate <= 0;
  return {
    world: automaticWorld(state),
    activity,
    run,
    estimate: invalid ? 0 : estimate,
    reduced,
    blocked: invalid || bytes > AUTOMATIC_INPUT_BYTES || estimate > AUTOMATIC_INPUT_LIMIT,
  };
}
function totals(): TokenTotals {
  return { requests: 0, input: 0, estimated: 0, output: 0, missingOutput: 0, largest: 0, reduced: 0, blocked: 0 };
}
function summarize(rows: AutomaticSample[]): TokenBreakdown {
  const activities = new Map<AutomaticActivity, TokenTotals>(),
    total = totals();
  for (const row of rows) {
    const group = activities.get(row.activity) ?? totals();
    activities.set(row.activity, group);
    for (const target of [total, group]) {
      if (row.blocked) {
        target.blocked++;
        continue;
      }
      const input = row.input ?? row.estimate;
      target.requests++;
      target.input += input;
      target.largest = Math.max(target.largest, input);
      target.output += row.output ?? 0;
      if (row.input === undefined) target.estimated++;
      if (row.output === undefined) target.missingOutput++;
      if (row.reduced) target.reduced++;
    }
  }
  return { totals: total, activities: Array.from(activities, ([activity, values]) => ({ activity, ...values })) };
}
export function automaticReport(
  rows: AutomaticSample[],
  state: Pick<VillageState, "seed" | "setupAt" | "eventAttempts">,
  since: number,
  incomplete: boolean,
): AutomaticReport {
  const world = automaticWorld(state);
  const run = state.eventAttempts?.simulation;
  const current = rows.filter((row) => row.world === world);
  const daily = current.filter((row) => !row.run && row.at > since);
  const preparation = (row: AutomaticSample) => row.activity === "agenda" || row.activity === "room";
  const simulation = summarize(current.filter((row) => row.run && row.run === run?.id));
  return {
    simulation,
    ordinary: summarize(daily.filter((row) => !preparation(row))),
    preparation: summarize(daily.filter(preparation)),
    incomplete: incomplete || simulation.totals.requests !== (run?.used ?? 0),
  };
}
