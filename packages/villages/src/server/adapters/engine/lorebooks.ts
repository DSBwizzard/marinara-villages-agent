import { playSourceText, authoredLoreId, type PlaySource } from "../../domain/rules/authored-relationships.js";
import { coerceLoreTokenBudget, DEFAULT_LORE_TOKEN_BUDGET } from "../../domain/rules/lore-policy.js";
import { villageEngineJson } from "./engine-transport.js";
import { runtimeDebug, rememberLoreInspection, readLoreScope } from "../observability/runtime-debug.js";
import { badGateway } from "../../domain/rules/errors.js";
import {
  rankVillageLore,
  selectVillageLore,
  type LoreEntry,
  type LoreQuery,
} from "../../domain/rules/lore-selection.js";
import type { LoreInspection } from "../../../shared/contracts/lore.js";
import { readLoreEntryImages } from "./lore-image-references.js";

export { MIN_LORE_TOKEN_BUDGET, MAX_LORE_TOKEN_BUDGET } from "../../domain/rules/lore-policy.js";

export {
  readLoreTokenBudget,
  coerceLoreTokenBudget,
  readSelectedLorebookIds,
  coerceSelectedLorebookIds,
  DEFAULT_LORE_TOKEN_BUDGET,
} from "../../domain/rules/lore-policy.js";

// Read live Engine lore for each generation; private request evidence retains the selected text.

type EngineBook = { id: string; name: string; enabled: boolean; hiddenFromLibrary?: boolean };
type EngineFolder = { id: string; parentFolderId: string | null; enabled: boolean };
type EngineEntry = {
  id: string;
  name: string;
  content: string;
  enabled: boolean;
  folderId: string | null;
  constant: boolean;
  keys: string[];
  secondaryKeys: string[];
  selective: boolean;
  selectiveLogic: string;
  matchWholeWords: boolean;
  caseSensitive: boolean;
  useRegex: boolean;
  order: number;
  images?: unknown;
};

export async function listVillageLorebooks(signal?: AbortSignal): Promise<EngineBook[]> {
  const books = await villageEngineJson<unknown>("/api/lorebooks", { signal });
  if (!Array.isArray(books)) throw badGateway("Lorebooks are unavailable. Check Engine and retry.");
  return books.flatMap((value): EngineBook[] => {
    if (!value || typeof value !== "object") throw badGateway("Lorebooks are unavailable. Check Engine and retry.");
    const book = value as Record<string, unknown>;
    if (typeof book.id !== "string" || typeof book.name !== "string" || typeof book.enabled !== "boolean")
      throw badGateway("Lorebooks are unavailable. Check Engine and retry.");
    return [
      {
        id: book.id,
        name: book.name,
        enabled: book.enabled === true,
        hiddenFromLibrary: book.hiddenFromLibrary === true,
      },
    ];
  });
}

function folderEnabled(folderId: string | null, folders: Map<string, EngineFolder>): boolean {
  const seen = new Set<string>();
  let id = folderId;
  while (id) {
    if (seen.has(id)) return false;
    seen.add(id);
    const folder = folders.get(id);
    if (!folder || !folder.enabled) return false;
    id = folder.parentFolderId;
  }
  return true;
}

async function loadEntries(ids: readonly string[], signal?: AbortSignal, withImages = false) {
  try {
    const books = await listVillageLorebooks(signal);
    const byId = new Map(books.map((book) => [book.id, book]));
    const candidates: LoreEntry[] = [];
    const imagesByEntry = new Map<string, { path: string; caption: string }[]>();
    for (const id of ids) {
      if (!byId.has(id)) throw new Error("Missing selected book.");
      if (!byId.get(id)?.enabled) continue;
      const [entries, folders] = await Promise.all([
        villageEngineJson<EngineEntry[]>(`/api/lorebooks/${encodeURIComponent(id)}/entries`, { signal }),
        villageEngineJson<EngineFolder[]>(`/api/lorebooks/${encodeURIComponent(id)}/folders`, { signal }),
      ]);
      if (!Array.isArray(entries) || !Array.isArray(folders))
        throw new Error("The entries or folders response was unreadable.");
      if (folders.some((folder) => !folder || typeof folder.id !== "string" || typeof folder.enabled !== "boolean"))
        throw new Error("Invalid folder.");
      const folderMap = new Map(folders.map((folder) => [folder.id, folder]));
      candidates.push(
        ...entries.map((entry) => {
          if (
            !entry ||
            typeof entry.id !== "string" ||
            typeof entry.name !== "string" ||
            typeof entry.content !== "string" ||
            typeof entry.enabled !== "boolean" ||
            [entry.keys, entry.secondaryKeys].some(
              (keys) => keys !== undefined && (!Array.isArray(keys) || keys.some((key) => typeof key !== "string")),
            )
          )
            throw new Error("Invalid entry.");
          const images =
            withImages && entry.enabled && folderEnabled(entry.folderId, folderMap)
              ? readLoreEntryImages(entry.images)
              : [];
          if (images.length) imagesByEntry.set(JSON.stringify([id, entry.id]), images);
          const visual = images
            .map(({ caption }) =>
              caption ? `Attached image: ${JSON.stringify(caption)}` : "Attached visual reference.",
            )
            .join("\n");
          return {
            ...entry,
            content: visual ? [entry.content.trim(), visual].filter(Boolean).join("\n") : entry.content,
            bookId: id,
            bookName: byId.get(id)!.name,
            folderEnabled: folderEnabled(entry.folderId, folderMap),
          };
        }),
      );
    }
    return { candidates, imagesByEntry };
  } catch {
    signal?.throwIfAborted();
    throw badGateway(
      "Selected lorebooks are unavailable. Restore them in Engine or change Village Lorebooks, then retry.",
    );
  }
}

export async function readStartingLore(ids: readonly string[], query: LoreQuery) {
  if (!ids.length) return [];
  const scope = await readLoreScope();
  const { candidates } = await loadEntries(ids);
  return rankVillageLore(candidates, query).candidates.map(({ entry, trace }) => ({
    scope,
    trace,
    id: entry.id,
    bookId: entry.bookId,
    bookName: entry.bookName,
    name: entry.name,
    content: entry.content.trim(),
  }));
}

export async function readVillageLore(
  ids: readonly string[],
  context: string,
  signal?: AbortSignal,
  tokenBudget = DEFAULT_LORE_TOKEN_BUDGET,
  options?: {
    current?: string;
    recent?: readonly string[];
    purpose?: string;
    inspect?: (report: LoreInspection, recentRequirements: number[][][]) => void;
    images?: boolean;
    playSources?: ReadonlyMap<string, PlaySource>;
  },
): Promise<string[]> {
  if (!ids.length || coerceLoreTokenBudget(tokenBudget) === 0) {
    const inspection: LoreInspection = {
      purpose: options?.purpose ?? "Lore lookup",
      stage: "selection",
      budget: coerceLoreTokenBudget(tokenBudget),
      entries: [],
      omittedDiagnostics: 0,
    };
    options?.inspect?.(inspection, []);
    runtimeDebug("lore inspection", inspection);
    return [];
  }
  try {
    const scope = await readLoreScope();
    const { candidates, imagesByEntry } = await loadEntries(ids, signal, options?.images);
    const result = selectVillageLore(
      candidates,
      { setting: context, current: options?.current, recent: options?.recent },
      tokenBudget,
      options?.playSources &&
        ((entry, text) => playSourceText(options.playSources!, authoredLoreId(entry.bookId, entry.id), text)),
    );
    for (const entry of result.inspection.entries) {
      const images = imagesByEntry.get(JSON.stringify([entry.bookId, entry.id]));
      if (images?.length && entry.status === "included") entry.images = images;
    }
    const requestContext = [options?.current, ...(options?.recent ?? []), context].filter(Boolean).join("\n");
    const inspection: LoreInspection = {
      ...result.inspection,
      scope,
      purpose: options?.purpose ?? "Lore lookup",
      at: new Date().toISOString(),
      requestContext: requestContext.length > 1200 ? requestContext.slice(0, 1199) + "…" : requestContext,
    };
    const included = new Set(
      inspection.entries
        .filter((entry) => entry.status === "included")
        .map((entry) => JSON.stringify([entry.bookId, entry.id])),
    );
    const contents = new Map(
      candidates
        .filter((entry) => included.has(JSON.stringify([entry.bookId, entry.id])))
        .map((entry) => [JSON.stringify([entry.bookId, entry.id]), entry.content.trim()]),
    );
    inspection.inspectionId = await rememberLoreInspection(inspection, contents);
    options?.inspect?.(inspection, result.recentRequirements);
    runtimeDebug("lore inspection", inspection);
    return result.selected;
  } catch (_error) {
    signal?.throwIfAborted();
    runtimeDebug("lore unavailable", { reason: "Selected books could not be read." });
    throw badGateway(
      "Selected lorebooks are unavailable. Restore them in Engine or change Village Lorebooks, then retry.",
    );
  }
}

/** The same selector, packed as whole entries for an image prompt. */
export async function readVillageImageLore(
  ids: readonly string[],
  context: string,
  maxLength = 360,
  tokenBudget = DEFAULT_LORE_TOKEN_BUDGET,
  inspect?: (report: LoreInspection) => void,
  sources?: ReadonlyMap<string, PlaySource>,
): Promise<string> {
  return (await readVillageImageLoreEntries(ids, context, maxLength, tokenBudget, inspect, sources)).join("; ");
}

/** Complete entries, allowing each image caller to fit them independently. */
export async function readVillageImageLoreEntries(
  ids: readonly string[],
  context: string,
  maxLength = 360,
  tokenBudget = DEFAULT_LORE_TOKEN_BUDGET,
  inspect?: (report: LoreInspection) => void,
  sources?: ReadonlyMap<string, PlaySource>,
): Promise<string[]> {
  let report: LoreInspection | undefined;
  const entries = await readVillageLore(ids, context, undefined, tokenBudget, {
    images: true,
    playSources: sources,
    inspect: (value) => {
      report = value;
    },
  });
  const selected: string[] = [];
  const retained: boolean[] = [];
  let length = 0;
  for (const entry of entries) {
    const fits = length + entry.length + (selected.length ? 2 : 0) <= maxLength;
    retained.push(fits);
    if (!fits) continue;
    selected.push(entry);
    length += entry.length + (selected.length > 1 ? 2 : 0);
  }
  if (report) {
    let index = 0;
    inspect?.({
      ...report,
      entries: report.entries.map((entry) =>
        entry.status === "included" && !retained[index++] ? { ...entry, status: "context-limit" } : entry,
      ),
    });
  }
  return selected;
}
