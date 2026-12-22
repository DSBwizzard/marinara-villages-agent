import type { VillageState } from "../models/world.js";
import type { EpisodeCollection } from "../models/episode-model.js";
import type { ContinuityCollection, ContinuityView } from "../models/continuity-model.js";
import { memoryHash } from "./memory-integrity.js";
import { descriptionSummary } from "./coerce.js";

export const authoredCardFields = [
  "summary",
  "description",
  "personality",
  "backstory",
  "scenario",
  "systemPrompt",
  "postHistoryInstructions",
  "appearance",
  "exampleDialogue",
] as const;
export const authoredLoreId = (book: string, entry: string) => "lore:" + memoryHash([book, entry]).slice(0, 24);
export type AuthoredSpan = { start: number; end: number; text?: string };
export type PlaySource = { fingerprint: string; spans: AuthoredSpan[] };

// Initialization already saves the exact source spans and the versions created from them.
// Deriving the index also covers worlds made before relationship passages were withheld from play.
export function authoredClaims(continuity: ContinuityCollection, episodes: EpisodeCollection) {
  const claims = new Map<string, { class: string }>();
  const sources = new Map<string, PlaySource>();
  const versions = new Map(continuity.versions.map((v) => [v.id, v]));
  for (const event of episodes.records) {
    if (!event.commandReceipts.some((r) => r.kind === "initialization" && r.id.startsWith("starting-history:")))
      continue;
    const version = versions.get(event.continuityVersionIds[0]);
    if (!version) continue;
    claims.set(version.rootId, { class: version.class });
    for (const source of event.grounding) {
      if (source.kind !== "context" || !source.range || !source.unitId.startsWith("authored:")) continue;
      const id = source.unitId.slice(9, source.unitId.lastIndexOf(":"));
      const entry = sources.get(id);
      if (entry?.fingerprint === source.fingerprint) entry.spans.push({ ...source.range, text: source.excerpt });
      else sources.set(id, { fingerprint: source.fingerprint, spans: [{ ...source.range, text: source.excerpt }] });
    }
  }
  return { claims, sources };
}

export function indexedAuthoredSources(state: VillageState) {
  const { sources } = authoredClaims(state.continuity, state.episodes);
  for (const [id, entry] of Object.entries(state.startingHistory.playSources ?? {}))
    sources.set(id, { ...entry, spans: [...entry.spans] });
  return sources;
}

export function hasDescriptionPreview(card: { summary: string; description: string }) {
  return !!card.summary && card.summary !== card.description && card.summary === descriptionSummary(card.description);
}

export function playSources(state: VillageState) {
  const sources = indexedAuthoredSources(state);
  for (const entry of [...sources.values()]) {
    const key = "copy:" + entry.fingerprint;
    const prior = sources.get(key);
    sources.set(key, prior ? { ...entry, spans: [...prior.spans, ...entry.spans] } : entry);
  }
  if (!sources.size) return sources;
  // Older replies could cite just a condensed preview. Its offsets cannot edit
  // the original or vice versa. Protect copies in both directions, in one pass
  // before adding any derived masks so the roster order cannot affect them.
  const copies = new Set<string>();
  for (const { cardSnapshot: card, characterId } of [...state.villagers, ...(state.visitors ?? [])]) {
    if (!hasDescriptionPreview(card)) continue;
    const prefix = "card:" + characterId + ":";
    if (playSourceText(sources, prefix + "summary", card.summary) !== card.summary) copies.add(card.description);
    if (playSourceText(sources, prefix + "description", card.description) !== card.description)
      copies.add(card.summary);
  }
  for (const content of copies) {
    const fingerprint = memoryHash(content);
    sources.set("copy:" + fingerprint, { fingerprint, spans: [{ start: 0, end: content.length }] });
  }
  return sources;
}

/** Only matching, checked source coordinates can edit a derived prompt. Never apply old offsets to a refresh. */
export function playSourceText(sources: ReadonlyMap<string, PlaySource>, id: string, content: string): string {
  if (!content || !sources.size) return content;
  const hash = memoryHash(content);
  const entry = sources.get("copy:" + hash) ?? sources.get(id);
  if (!entry?.spans.length) return content;
  let spans = entry.spans;
  if (entry.fingerprint !== hash) {
    spans = [];
    for (const { text } of entry.spans) {
      if (!text) return "";
      const start = content.indexOf(text);
      if (start < 0 || content.indexOf(text, start + 1) >= 0) return "";
      spans.push({ start, end: start + text.length });
    }
  }
  let result = "",
    cursor = 0;
  for (const span of spans.toSorted((a, b) => a.start - b.start)) {
    if (span.start < 0 || span.end > content.length || span.end <= span.start) return "";
    if (span.start > cursor) result += content.slice(cursor, span.start);
    cursor = Math.max(cursor, span.end);
  }
  return (result + content.slice(cursor)).trim();
}

export function relationshipPlayView(state: VillageState, sources = playSources(state)): VillageState {
  if (!sources.size) return state;
  const text = (id: string, value: string) => playSourceText(sources, id, value);
  function person<T extends VillageState["villagers"][number] | NonNullable<VillageState["visitors"]>[number]>(
    row: T,
  ): T {
    function fields<T extends object>(obj: T, prefix: string): T {
      return Object.fromEntries(
        Object.entries(obj).map(([k, v]) => [
          k,
          typeof v === "string" && (prefix.startsWith("admission:") || authoredCardFields.some((field) => field === k))
            ? text(prefix + k, v)
            : v,
        ]),
      ) as T;
    }
    const original = row.cardSnapshot;
    const cardSnapshot = fields(original, `card:${row.characterId}:`);
    // Generate the card's preview only from the text that survived both checks.
    if (cardSnapshot.description !== original.description && hasDescriptionPreview(original))
      cardSnapshot.summary = descriptionSummary(cardSnapshot.description);
    return {
      ...row,
      cardSnapshot,
      ...("admission" in row && row.admission
        ? { admission: fields(row.admission, `admission:${row.characterId}:`) }
        : {}),
    };
  }
  return {
    ...state,
    villagers: state.villagers.map(person),
    visitors: state.visitors?.map(person),
    setting: text("world:setting", state.setting),
    worldRules: text("world:rules", state.worldRules),
    playerBackground: text("persona:background", state.playerBackground),
    playerPersonaIdentity: text("persona:identity", state.playerPersonaIdentity),
    ...(state.playerIdentityRepair
      ? {
          playerIdentityRepair: {
            ...state.playerIdentityRepair,
            identity: text("persona:identity", state.playerIdentityRepair.identity),
          },
        }
      : {}),
  };
}

export function relevantAuthoredHead(
  roots: ReturnType<typeof authoredClaims>["claims"],
  row: ContinuityView,
  participants: ReadonlySet<string>,
) {
  const claim = roots.get(row.id);
  return (
    !!claim &&
    (claim.class !== "experience" || row.current) &&
    !row.version.parentId &&
    (participants.size === 1 ||
      row.version.about.some(
        (a) => participants.has(a.id) && (row.holder.kind !== "actor" || a.id !== row.holder.id),
      ) ||
      (row.holder.kind === "actor" && row.holder.id !== "player" && row.version.about.length === 0))
  );
}

export const PLAY_RELATIONSHIP_RULE =
  "Authored relationship entries are independent, versioned claims. Each entry belongs to the listed knower. Entries marked asOf arrival reflect what that person knew then. The owner’s latest private Perspective guides how they feel now. Agreements require their own evidence. Other people may be mistaken. When play changes a supplied claim, replace its ID with the complete new fact and only its actual knowers, citing the witnessed event. Distinguish wishes and rumors from an actual change. Preserve unrelated claims, the player's agency and private knowledge.";
