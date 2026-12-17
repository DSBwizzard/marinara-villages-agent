export type StartingCardPassages = {
  fingerprint: string;
  passages: { sourceId: string; start: number; end: number }[];
};
export type StartingHistoryState = {
  playSources?: Record<string, { fingerprint: string; spans: { start: number; end: number; text?: string }[] }>;
  deferredFounders?: string[];
  reviewed: Record<string, string | null>;
  cardPassages?: Record<string, StartingCardPassages>;
  lorePassages?: Record<string, StartingCardPassages>;
  loreReview?: import("../../../shared/contracts/relationships.js").StartingLoreReview;
  sourceHash: string;
  lore?: import("../../../shared/contracts/lore.js").LoreUse[];
  clarifications: { id: string; actorIds: string[]; text: string; question?: string; retired?: true; at: string }[];
  conflicts: { actorIds: string[]; question: string; citations: { sourceId: string; quote: string }[] }[];
};
