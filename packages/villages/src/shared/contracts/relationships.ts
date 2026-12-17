import type { MemoryListEntry, MemoryPerson } from "./village.js";

export const WARMTH_THRESHOLDS = [25, 60, 85] as const;
export const ROMANCE_THRESHOLDS = [4, 10, 16] as const;
export const personalChoices = ["date", "exclusive", "endExclusive", "separate", "share", "stopSharing"] as const;
export type PersonalChoice = (typeof personalChoices)[number];
export const personalTerms: Record<PersonalChoice, string> = {
  date: "Ask to start dating",
  exclusive: "Ask to date exclusively",
  endExclusive: "Ask to end exclusivity",
  separate: "End our dating relationship",
  share: "Ask to see their full Agenda",
  stopSharing: "Stop receiving their full Agenda",
};
export const personalOutcomes: Record<PersonalChoice, string> = {
  date: "Dating",
  exclusive: "Dating exclusively",
  endExclusive: "Dating without exclusivity",
  separate: "Stopped dating",
  share: "Agenda shared",
  stopSharing: "Agenda sharing ended",
};

export const ROMANCE_LIMIT = 20;

export function relationshipBehaviorBand(score: number, thresholds: readonly number[]): number {
  return Math.sign(score) * thresholds.filter((threshold) => Math.abs(score) >= threshold).length;
}

export type RelationshipEntry = MemoryListEntry & {
  current: boolean;
  owner?: MemoryPerson;
  parentId?: string;
  facet?: "reason" | "attention" | "approach" | "connection" | "stance" | "expectation" | "concern" | "boundary";
  closed?: "fulfilled" | "withdrawn" | "ended";
  offer?: { state: "offered" | "accepted" | "refused" | "withdrawn"; participants: MemoryPerson[] };
};
export type RelationshipScore = { person: MemoryPerson; score: number; romanticInterest: number; answer?: string };

/** Scores show the actual attitude. Notes and answers follow the player's knowledge. */
export type RelationshipProfile = {
  characterId: string;
  name: string;
  entries: RelationshipEntry[];
  dating?: "date" | "exclusive";
  choices?: PersonalChoice[];
  milestones?: { at: string; choice: PersonalChoice }[];
  scores: RelationshipScore[];
  knownWishes: import("./wishes.js").KnownWish[];
  access: { venueId: string; zoneId: string; active: boolean; name: string }[];
};
export type StartingLoreReview = {
  hash: string;
  total: number;
  count: number;
  fits: number;
  fitTokens: number;
  batchTokens?: number;
};
export type RelationshipView = {
  profiles: RelationshipProfile[];
  starting: { pending: boolean; loreReview?: StartingLoreReview };
};
/** Explicit Inspect response. Never combine this with the ordinary notebook endpoint. */
export type RelationshipInspectView = {
  processing: {
    id: string;
    kind: string;
    instanceId: string;
    attempt: number;
    label: string;
    status: string;
    message: string;
    requests: number;
    tokens: number | null;
  }[];
  residents: {
    characterId: string;
    name: string;
    initialized: boolean;
    entries: (RelationshipEntry & { support: { id: string; text: string; speaker?: MemoryPerson }[] })[];
  }[];
  conflicts: { question: string; residents: string[]; sourceIds: string[]; actorIds: string[]; sourceHash: string }[];
};
