import { authoredLoreId } from "../../domain/rules/authored-relationships.js";
import { rememberLoreInspection } from "../../adapters/observability/runtime-debug.js";
import type { LoreInspection, LoreUse } from "../../../shared/contracts/lore.js";
import type { StartingCardPassages } from "../../domain/models/starting-history-model.js";
import { estimatedTextTokens } from "../../domain/rules/text-recall.js";
import { PREPARATION_LORE_TOKEN_BUDGET } from "../../domain/rules/lore-policy.js";
import { memoryHash, memoryRequire } from "../../domain/rules/memory-integrity.js";
import { checkedCitation, savedPassages, type AuthoredSource } from "./starting-card-passages.js";

type Entry = {
  id: string;
  bookId: string;
  bookName?: string;
  name: string;
  content: string;
  trace?: LoreInspection["entries"][number];
  scope?: string;
};
export type RetainedLore = null | true | { quote: string; occurrence?: number }[];

function loreCost(row: AuthoredSource) {
  return (
    estimatedTextTokens(
      JSON.stringify({
        id: row.id,
        content: row.content,
        loreTitle: row.loreTitle,
        ...(row.readLore ? { readLore: true } : {}),
      }),
    ) + 1
  );
}

// Keep even a single long entry available for an explicitly requested smaller read.
function loreFields(id: string, content: string, loreTitle: string): AuthoredSource[] {
  const hash = memoryHash(content);
  const whole = { id, content, hash, loreTitle, readLore: true as const };
  if (loreCost(whole) <= PREPARATION_LORE_TOKEN_BUDGET) return [whole];
  const fields: AuthoredSource[] = [];
  const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(content);
  for (let start = 0; start < content.length;) {
    const partId = id + "@" + start;
    let end = Math.min(content.length, start + PREPARATION_LORE_TOKEN_BUDGET * 4);
    while (
      loreCost({ id: partId, content: content.slice(start, end), hash, loreTitle, readLore: true }) >
      PREPARATION_LORE_TOKEN_BUDGET
    )
      end = start + Math.floor((end - start) / 2);
    let overlap = 0;
    if (end < content.length) {
      const boundary = sentences.containing(end - 1)?.index ?? 0;
      const newline = content.lastIndexOf("\n", end - 1);
      const cut = Math.max(newline + 1, boundary);
      if (cut > start + (end - start) / 2) end = cut;
      else overlap = 160;
      if (/[\uD800-\uDBFF]/u.test(content[end - 1]!)) end--;
    }
    const part = content.slice(start, end);
    fields.push({
      id: partId,
      content: part,
      loreTitle,
      hash: memoryHash(part),
      original: { id, hash, start },
      readLore: true,
    });
    start = end - overlap;
    if (overlap && /[\uDC00-\uDFFF]/u.test(content[start]!)) start++;
  }
  return fields;
}

export function startingLorePlan(entries: Entry[], saved: Record<string, StartingCardPassages> = {}) {
  let total = 0,
    fitTokens = 0;
  const batch: AuthoredSource[] = [];
  let batchTokens = 0;
  const all = [],
    limited = [];
  for (const entry of entries) {
    const id = authoredLoreId(entry.bookId, entry.id);
    const content = entry.name + ": " + entry.content;
    const loreTitle = [entry.bookName, entry.name]
      .filter(Boolean)
      .map((name) => name!.slice(0, 160))
      .join(" / ");
    const sources = loreFields(id, content, loreTitle).flatMap((field) => {
      const prior = saved[field.id];
      return prior?.fingerprint === memoryHash([field.hash, loreTitle])
        ? savedPassages([field], prior).map((row) => ({
            ...row,
            loreTitle,
            ...(field.original ? { cacheChunk: { id: field.id, hash: field.hash, start: field.original.start } } : {}),
          }))
        : [field];
    });
    if (!sources.length) continue;
    const cost = sources.reduce((n, row) => n + loreCost(row), 0);
    for (const row of sources) {
      if (row.readLore && batchTokens + loreCost(row) <= PREPARATION_LORE_TOKEN_BUDGET) {
        batch.push(row);
        batchTokens += loreCost(row);
      }
    }
    const item = {
      sources,
      trace: entry.trace,
      scope: entry.scope,
      use: {
        id: entry.id,
        bookId: entry.bookId,
        bookName: entry.bookName,
        name: entry.name,
        targets: ["Starting history"],
      },
    };
    all.push(item);
    total += cost;
    if (fitTokens + cost <= PREPARATION_LORE_TOKEN_BUDGET) {
      limited.push(item);
      fitTokens += cost;
    }
  }
  return { all, limited, total, fitTokens, batch, batchTokens };
}

export function selectLorePassages(sources: AuthoredSource[], retained?: RetainedLore[]) {
  const fields = sources.filter((row) => row.readLore);
  memoryRequire(
    (retained?.length ?? 0) === fields.length,
    "starting history must account for every newly read lore entry",
  );
  const selections: Record<string, StartingCardPassages> = {};
  for (const [index, field] of fields.entries()) {
    const item = retained![index];
    const passages =
      item === true
        ? [{ sourceId: field.id, start: 0, end: field.content.length }]
        : (item ?? []).map((citation) => {
            const { start, end } = checkedCitation(
              [{ ...field, original: undefined }],
              { sourceId: field.id, ...citation },
              true,
            ).span;
            memoryRequire(end - start <= 600, "retain a brief authored excerpt");
            return { sourceId: field.id, start, end };
          });
    selections[field.id] = { fingerprint: memoryHash([field.hash, field.loreTitle]), passages };
  }
  return selections;
}

export async function captureStartingLore(
  entries: ReturnType<typeof startingLorePlan>["all"],
  budget: number,
  context: string,
) {
  const uses: LoreUse[] = [];
  // One saved inspection has room for 24 triggers. Preparation can span several inspections.
  for (let offset = 0; offset < entries.length; offset += 24) {
    const group = entries.slice(offset, offset + 24);
    const inspection = await rememberLoreInspection(
      {
        scope: group[0]?.scope,
        purpose: "Starting history",
        stage: "selection",
        budget,
        requestContext: context.slice(0, 1200),
        entries: group.flatMap(({ trace }) => (trace ? [{ ...trace, status: "included" as const }] : [])),
        omittedDiagnostics: 0,
      },
      new Map(
        group.map(({ use, sources }) => [
          JSON.stringify([use.bookId, use.id]),
          sources.map((row) => row.content).join("\n"),
        ]),
      ),
    );
    for (const { use } of group)
      uses.push({ ...use, ...(inspection ? { inspections: [{ target: "Starting history", id: inspection }] } : {}) });
  }
  return uses;
}
