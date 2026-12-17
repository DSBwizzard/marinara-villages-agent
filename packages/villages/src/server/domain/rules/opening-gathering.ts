import type { OpeningView } from "../../../shared/contracts/opening.js";
import { asRecord, asStringArray, asTrimmedString } from "./coerce.js";
import { conflict } from "./errors.js";
export type OpeningRecord = OpeningView;
// Retain legacy roster and identity for admitted preparation, historical captures and Repair.
export function readOpening(value: unknown): OpeningRecord | undefined {
  if (value == null) return undefined;
  const row = asRecord(value);
  if (row.version !== 3 || !["gathering", "complete", "ended"].includes(String(row.stage)))
    throw conflict("Unsupported opening record. Restore a fresh-format Village.");
  return {
    id: asTrimmedString(row.id),
    version: 3,
    stage: row.stage as OpeningRecord["stage"],
    openingVenueId: asTrimmedString(row.openingVenueId),
    gatheringSceneId: asTrimmedString(row.gatheringSceneId),
    residentIds: asStringArray(row.residentIds),
  };
}
