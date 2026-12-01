export type StartingHistoryState = {
  reviewed: Record<string, string | null>;
  sourceHash: string;
  lore?: import("../../../shared/contracts/lore.js").LoreUse[];
  clarifications: { id: string; actorIds: string[]; text: string; question?: string; retired?: true; at: string }[];
  conflicts: { actorIds: string[]; question: string; citations: { sourceId: string; quote: string }[] }[];
};
