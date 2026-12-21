import { createHash } from "node:crypto";
import type { VillageState } from "../../domain/models/world.js";
import { conflict } from "../../domain/rules/errors.js";
import type { CapabilityDocumentStore } from "@marinara-engine/shared";
type DocumentRecord = NonNullable<Awaited<ReturnType<CapabilityDocumentStore["getById"]>>>;
export type RepairDocument = Pick<DocumentRecord, "id" | "kind" | "name" | "description" | "data">;
export type RepairWrite = { before: RepairDocument | null; after: RepairDocument | null };
export type RepairRead = { id: string; digest: string };
export type RepairTransaction = {
  reads: RepairRead[];
  lists: { kind: string; digest: string }[];
  writes: RepairWrite[];
};
export const repairDigest = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(value) ?? "undefined")
    .digest("hex");
/** Both the reviewed write and journal recovery use the live clock. Only an explicitly
 * prepared repeat can replace its held instant. All prior receipts stay authoritative. */
export function repairClock(current: unknown, after: unknown) {
  const before = current as VillageState,
    next = after as VillageState;
  const live = before.clock,
    proposal = next.clock;
  const prior = before.eventAttempts?.simulation,
    run = next.eventAttempts?.simulation;
  if (!run || !prior || !live || !proposal) return live;
  const preparing = run.repeatOf && run.id !== prior.id && run.step === 0 && !run.restored;
  const releasing = run.id === prior.id && run.restored && !prior.restored && live.simulationAt !== undefined;
  if (!preparing && !releasing) return live;
  if (
    proposal.revision !== live.revision + 1 ||
    live.lastAdvance?.actionId !== prior.actionId ||
    (preparing &&
      (run.repeatOf !== (prior.repeatOf ?? prior.id) ||
        run.startingPoint !== prior.startingPoint ||
        !prior.startedAt ||
        run.startedAt !== prior.startedAt ||
        proposal.simulationAt !== Date.parse(prior.startedAt))) ||
    (releasing && proposal.simulationAt !== undefined)
  )
    throw conflict("Village time changed. Refresh Debug before restoring.");
  const result = {
    ...live,
    revision: proposal.revision,
    advanceMs: proposal.advanceMs,
    replayUntilDate: live.replayUntilDate > proposal.replayUntilDate ? live.replayUntilDate : proposal.replayUntilDate,
  };
  if (preparing) result.simulationAt = proposal.simulationAt;
  else delete result.simulationAt;
  return result;
}

/** Clock observation can advance during review; administrative edits cannot rewind it. */
export function repairDocumentDigest(row: RepairDocument | null) {
  if (row?.id !== "villages-village") return repairDigest(row);
  const data = { ...(row.data as Record<string, unknown>) };
  delete data.clock;
  return repairDigest({ ...row, data });
}
