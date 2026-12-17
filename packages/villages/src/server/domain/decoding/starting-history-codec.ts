import { z } from "zod";
import type { StartingHistoryState } from "../models/starting-history-model.js";
import { memoryRequire } from "../rules/memory-integrity.js";
import { readLoreUse } from "../../../shared/helpers/lore.js";
const id = z.string().min(1).max(200),
  ids = z
    .array(id)
    .max(32)
    .refine((rows) => new Set(rows).size === rows.length);
const passages = z.record(
  z.string(),
  z
    .object({
      fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      passages: z.array(
        z
          .object({
            sourceId: id,
            start: z.number().int().nonnegative(),
            end: z.number().int().positive(),
          })
          .strict()
          .refine((span) => span.end > span.start),
      ),
    })
    .strict(),
);
const current = z
  .object({
    deferredFounders: z.array(id).max(12).optional(),
    reviewed: z.record(z.string(), id.nullable()),
    playSources: z
      .record(
        id,
        z
          .object({
            fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
            spans: z.array(
              z
                .object({
                  start: z.number().int().nonnegative(),
                  end: z.number().int().positive(),
                  text: z.string().min(1).max(2000).optional(),
                })
                .strict()
                .refine((s) => s.end > s.start),
            ),
          })
          .strict(),
      )
      .optional(),
    cardPassages: passages.optional(),
    lorePassages: passages.optional(),
    loreReview: z
      .object({
        hash: z.string().regex(/^[a-f0-9]{64}$/),
        total: z.number().int().nonnegative(),
        count: z.number().int().nonnegative(),
        fits: z.number().int().nonnegative(),
        batchTokens: z.number().int().nonnegative().optional(),
        fitTokens: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    sourceHash: z.union([z.literal(""), z.string().regex(/^[a-f0-9]{64}$/)]),
    lore: z.array(z.unknown()).optional(),
    clarifications: z.array(
      z
        .object({
          id,
          actorIds: ids.min(1),
          question: z.string().min(1).max(600).optional(),
          retired: z.literal(true).optional(),
          text: z.string().min(1).max(4000),
          at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
        })
        .strict(),
    ),
    conflicts: z
      .array(
        z
          .object({
            actorIds: ids.min(1),
            question: z.string().min(1).max(600),
            citations: z
              .array(z.object({ sourceId: id, quote: z.string().min(1).max(2000) }).strict())
              .min(2)
              .max(8),
          })
          .strict(),
      )
      .max(16),
  })
  .strict();
export function readStartingHistory(raw: unknown): StartingHistoryState {
  const value = current.parse(raw);
  memoryRequire(typeof value.sourceHash === "string", "starting history source identity is missing");
  const { lore, ...state } = value;
  return { ...state, sourceHash: value.sourceHash, ...(lore ? { lore: readLoreUse(lore) } : {}) };
}
