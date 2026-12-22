import type { StartingCardPassages } from "../../domain/models/starting-history-model.js";
import { memoryHash, memoryRequire } from "../../domain/rules/memory-integrity.js";
import { exactInputSpan } from "../../domain/rules/source-span.js";
import { hasDescriptionPreview } from "../../domain/rules/authored-relationships.js";

export type AuthoredSource = {
  id: string;
  content: string;
  hash: string;
  // Part of the admitted request hash. Never re-segment a saved reply on a newer runtime.
  sentenceStarts?: number[];
  cardId?: string;
  readLore?: true;
  loreTitle?: string;
  original?: { id: string; hash: string; start: number };
  cacheChunk?: { id: string; hash: string; start: number };
};
type Citation = { sourceId: string; quote?: string; occurrence?: number };

export function captureCardSentences(sources: AuthoredSource[]) {
  const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });
  for (const row of sources) {
    if (!row.id.startsWith("card:")) continue;
    const starts: number[] = [];
    for (const { segment, index } of sentences.segment(row.content)) if (segment.trim()) starts.push(index);
    if (starts.length > 1) row.sentenceStarts = starts;
  }
}

// Convert a number or a passage-local quote to the existing exact field citation.
// Preserve repeated occurrences even when this field is itself a cached excerpt.
export function passageCitation(content: string, start: number, end: number, cite: Citation) {
  const passage = content.slice(start, end);
  const span = authoredSpan(passage, cite.quote ?? passage.trim(), cite.occurrence);
  const offset = start + span.start;
  let occurrence = 1;
  for (let at = content.indexOf(span.text); at >= 0 && at < offset; at = content.indexOf(span.text, at + 1))
    occurrence++;
  return { ...cite, quote: span.text, occurrence };
}

// A JSON response may flatten paragraph breaks. Bind only equivalent whitespace and
// keep the exact original range, including its line endings, for durable provenance.
function authoredSpan(content: string, text: string, occurrence?: number, listLayout = false) {
  if (content.includes(text)) {
    try {
      return exactInputSpan({ text, occurrence }, content);
    } catch (error) {
      if (occurrence === undefined) throw error;
    }
  }
  const offsets: number[] = [];
  // An indexed lore excerpt may flatten Markdown list items onto one line.
  // The marker is presentation only for this index. Claim citations keep their stricter matcher.
  const quote = text.replace(/\s+/gu, " ");
  const flattenBullets = listLayout && !content.replace(/\s+/gu, " ").includes(quote);
  const runs = flattenBullets ? /\s*\n[ \t]*-[ \t]+|\s+|\S+/gu : /\s+|\S+/gu;
  const folded = content.replace(runs, (run: string, offset: number) => {
    if (/^\s/u.test(run)) {
      offsets.push(offset);
      return " ";
    }
    for (let index = 0; index < run.length; index++) offsets.push(offset + index);
    return run;
  });
  offsets.push(content.length);
  const found = exactInputSpan({ text: quote, occurrence }, folded);
  const start = offsets[found.start]!,
    end = offsets[found.end]!;
  return { start, end, text: content.slice(start, end) };
}
export function checkedCitation(sources: AuthoredSource[], value: Citation, listLayout = false) {
  const row = sources.find((source) => source.id === value.sourceId);
  memoryRequire(row && row.hash === memoryHash(row.content), "starting history source is unavailable");
  const text = value.quote ?? row.content;
  memoryRequire(text.length <= 2000, "choose an excerpt from a long starting history source");
  try {
    const span = authoredSpan(row.content, text, value.occurrence, listLayout);
    memoryRequire(span.text.length <= 2000, "choose a shorter authored excerpt");
    const offset = row.original?.start ?? 0;
    return {
      original: row.original ?? row,
      span: { text: span.text, start: offset + span.start, end: offset + span.end },
    };
  } catch {
    throw new Error("Starting history must cite an exact, unambiguous authored excerpt.");
  }
}

export function cardSourcesForArrival(
  actors: { id: string; incarnation: string; card: { name: string; description: string; summary: string } }[],
  pending: string[],
  authored: AuthoredSource[],
  saved: Record<string, StartingCardPassages> = {},
) {
  const sources: AuthoredSource[] = [];
  const indexCards: Record<string, string> = Object.create(null);
  for (const actor of actors) {
    const fields = authored.filter((row) => row.cardId === actor.id);
    const fingerprint = memoryHash([actor.incarnation, actor.card.name, fields.map(({ id, hash }) => [id, hash])]);
    const prior = Object.hasOwn(saved, actor.id) ? saved[actor.id] : undefined;
    // Preserve existing fingerprints. Only a cached selection that used a lossy
    // preview needs a new reading of the original prose.
    const preview = hasDescriptionPreview(actor.card) ? "card:" + actor.id + ":summary" : undefined;
    if (
      !prior ||
      prior.fingerprint !== fingerprint ||
      pending.includes(actor.id) ||
      prior.passages.some((p) => p.sourceId === preview)
    ) {
      indexCards[actor.id] = fingerprint;
      sources.push(...fields.filter((field) => field.id !== preview));
      continue;
    }
    sources.push(...savedPassages(fields, prior));
  }
  sources.push(...authored.filter((row) => !row.cardId));
  return { sources, indexCards };
}

export function savedPassages(fields: AuthoredSource[], prior: StartingCardPassages) {
  const sources: AuthoredSource[] = [];
  const byField = new Map<AuthoredSource, AuthoredSource[]>();
  for (const { sourceId, start, end } of mergedPassages(prior.passages)) {
    const field = fields.find((row) => row.id === sourceId);
    memoryRequire(field && end <= field.content.length, "saved starting history excerpt does not match its source");
    const content = field.content.slice(start, end);
    const passages = byField.get(field) ?? [];
    passages.push({
      id: start === 0 && end === field.content.length ? field.id : field.id + "@" + start,
      content,
      hash: memoryHash(content),
      original: {
        id: field.original?.id ?? field.id,
        hash: field.original?.hash ?? field.hash,
        start: (field.original?.start ?? 0) + start,
      },
    });
    byField.set(field, passages);
  }
  for (const [field, passages] of byField) {
    // Many tiny citations can cost more input bytes than the relationship-rich field itself.
    if (passages.reduce((size, row) => size + promptBytes(row), 0) > promptBytes(field))
      sources.push({
        id: field.id,
        content: field.content,
        hash: field.hash,
        ...(field.original ? { original: field.original } : {}),
      });
    else sources.push(...passages);
  }
  return sources;
}

function promptBytes({ id, content }: AuthoredSource) {
  return Buffer.byteLength(JSON.stringify({ id, content })) + 1;
}

function mergedPassages(rows: StartingCardPassages["passages"]) {
  const merged: StartingCardPassages["passages"] = [];
  for (const row of [...rows].sort((a, b) => a.sourceId.localeCompare(b.sourceId) || a.start - b.start)) {
    const previous = merged.at(-1);
    if (previous?.sourceId === row.sourceId && row.start <= previous.end)
      previous.end = Math.max(previous.end, row.end);
    else merged.push({ ...row });
  }
  return merged;
}

export function selectedCardPassages(
  indexCards: Record<string, string>,
  sources: AuthoredSource[],
  retained: Record<string, (Citation & { whole?: true })[]>,
  cachedLore?: Record<string, StartingCardPassages>,
): Record<string, StartingCardPassages> {
  const selections: Record<string, StartingCardPassages> = Object.fromEntries(
    Object.entries(indexCards).map(([id, fingerprint]) => [id, { fingerprint, passages: [] }]),
  );
  const expected = cardsToRead(sources);
  memoryRequire(
    Object.keys(retained).length === expected.length && expected.every((id) => Object.hasOwn(retained, id)),
    "starting history must account for each newly read card",
  );
  for (const [id, citations] of Object.entries(retained)) {
    for (const citation of citations) {
      const source = sources.find((row) => row.id === citation.sourceId);
      memoryRequire(source, "retain a known source");
      memoryRequire(
        citation.whole
          ? citation.quote === undefined && citation.occurrence === undefined
          : (citation.quote ?? source.content).length <= 600,
        "retain either a whole card field or a brief exact excerpt",
      );
      // An already-indexed lore excerpt can be listed again by the model. It belongs
      // to its lorebook. Verify its saved range before applying, without copying it into a card.
      if (source.loreTitle !== undefined && !source.readLore) {
        memoryRequire(source.hash === memoryHash(source.content), "saved lore excerpt has changed");
        const offset = source.original?.start ?? 0;
        const span = citation.whole
          ? { start: offset, end: offset + source.content.length }
          : checkedCitation(sources, citation).span;
        memoryRequire(citation.whole || span.end - span.start <= 600, "retain a brief authored excerpt");
        if (cachedLore) {
          const field = source.cacheChunk ?? source.original ?? source;
          const start = span.start - (source.cacheChunk?.start ?? 0);
          const end = span.end - (source.cacheChunk?.start ?? 0);
          const saved = cachedLore[field.id];
          memoryRequire(
            saved?.fingerprint === memoryHash([field.hash, source.loreTitle]) &&
              mergedPassages(saved.passages).some((p) => p.sourceId === field.id && p.start <= start && p.end >= end),
            "retained lore excerpt no longer matches its saved range",
          );
        }
        continue;
      }
      memoryRequire(source.cardId, "retain an excerpt from a newly read card");
      // A duplicate field may have been displayed under its other source ID.
      const fields = sources.filter((row) => row.cardId === id && row.content === source.content);
      memoryRequire(fields.length, "retained excerpt belongs to a different card");
      const span = citation.whole ? { start: 0, end: source.content.length } : checkedCitation(sources, citation).span;
      memoryRequire(citation.whole || span.end - span.start <= 600, "retain a brief authored excerpt");
      for (const field of fields)
        selections[id].passages.push({ sourceId: field.id, start: span.start, end: span.end });
    }
  }
  return selections;
}

export function cardsToRead(sources: AuthoredSource[]) {
  return [...new Set(sources.flatMap((row) => (row.cardId ? [row.cardId] : [])))];
}
