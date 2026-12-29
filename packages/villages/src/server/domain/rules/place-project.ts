import { z } from "zod";
import type { VillageState } from "../models/world.js";
import { badRequest, conflict } from "./errors.js";
import { isVillageFounded } from "./world-snapshot.js";
import { villageWorldScope } from "./village-identity.js";

const note = z
  .object({
    goal: z
      .string()
      .max(160)
      .refine((text) => !!text.trim()),
    together: z.string().max(160),
    progress: z.string().max(2000),
    next: z.string().max(320),
    finished: z.boolean(),
  })
  .strict();
const stored = note.extend({
  venueId: z.string().min(1),
  revision: z.number().int().positive(),
  at: z.string().datetime(),
});
export const savedPlaceProjects = z
  .array(stored)
  .refine((rows) => new Set(rows.map((row) => row.venueId)).size === rows.length);
export const projectEpoch = z.number().int().nonnegative();
const edit = z
  .object({
    scope: z.string().regex(/^[0-9a-f]{64}$/),
    epoch: projectEpoch,
    expectedRevision: z.number().int().nonnegative(),
    note,
  })
  .strict();

export function savePlaceProject(state: VillageState, venueId: string, value: unknown, at: string) {
  const parsed = edit.safeParse(value);
  if (!parsed.success) throw badRequest("Check the project title and note lengths.");
  const { scope, expectedRevision, note } = parsed.data;
  if (
    !isVillageFounded(state) ||
    villageWorldScope(state) !== scope ||
    (state.placeProjectEpoch ?? 0) !== parsed.data.epoch ||
    !state.venues.some((v) => v.id === venueId)
  )
    throw conflict("Reopen this Venue in the current Village.");
  const prior = state.placeProjects?.find((row) => row.venueId === venueId);
  if ((prior?.revision ?? 0) !== expectedRevision)
    throw conflict("This project changed. Copy your edits and reopen the Venue to read the saved version.");
  const row = { venueId, revision: expectedRevision + 1, at, ...note };
  state.placeProjects = [...(state.placeProjects ?? []).filter((entry) => entry.venueId !== venueId), row];
  return row;
}
