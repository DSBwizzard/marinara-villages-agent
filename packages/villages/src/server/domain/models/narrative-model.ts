import type { VillageNarrativeConsequence } from "../../../shared/contracts/village.js";

export type NarrativeTarget = {
  venueId: string;
  zoneId: string;
  name: string;
  exterior: boolean;
  ordinaryUseRestrictionAllowed: boolean;
  room: { id: string; text: string; expiresAt?: string }[];
  roomBasis: string;
  structure: string;
  roomWritable: boolean;
  protections: ReturnType<typeof import("../rules/continuity.js").continuityConstraints>;
  controllers: string[];
  correctiveActorIds: string[];
};
export type NarrativeSituation = import("../../../shared/contracts/village.js").VillageCircumstance;
export type NarrativeCondition = {
  id: string;
  revision: number;
  situationId: string;
  venueId: string;
  zoneId: string;
  observation: string;
  /** Legacy damage marker for linked repairs. It never controls entry or activity. */
  restriction: "none" | "ordinary-use";
  remedy: string;
  startsAt: string;
  endsAt: string | null;
  clearedAt: string | null;
  /** A repair-linked restriction cannot clear without matching physical work. */
  repairEntries?: string[];
};
export type NarrativeWeather = {
  id: string;
  revision: number;
  sourceId: string;
  description: string;
  startsAt: string;
  endsAt: string;
};
/** A code-authored finite source, saved in the existing job/Scene before dispatch. */
export type NarrativeAdmission = {
  version: 2;
  id: string;
  source: "world" | "scene";
  sourceId: string;
  seed: string;
  setupAt: string;
  at: string;
  adoptedAt: string;
  setting: string;
  facts: string[];
  consequence: VillageNarrativeConsequence;
  reviewBasis: string;
  targets: NarrativeTarget[];
  situations: NarrativeSituation[];
  conditions: NarrativeCondition[];
  weather: NarrativeWeather | null;
  weatherRevision: number;
  moment: import("../rules/village-clock.js").VillageMoment;
  baselineWeather: string;
};
export type NarrativeDevelopment = {
  severity: VillageNarrativeConsequence;
  occurrence: string;
  situation: {
    scope: "village" | "zone";
    id: string | null;
    expectedRevision: number;
    title: string;
    summary: string;
    status: "active" | "resolved";
  };
  room: {
    replace?: string;
    text: string | null;
    expiresInMinutes?: number;
  }[];
  protection?: { roots: string[]; disposition: "clear" };
  conditions: {
    id: string | null;
    expectedRevision: number;
    venueId: string;
    zoneId: string;
    observation?: string;
    restriction: "none" | "ordinary-use";
    remedy?: string;
    endsAt: string | null;
    clear: boolean;
  }[];
  weather: { description: string; endsAt: string; supersedes: string | null } | null;
};
export type NarrativeAfter = {
  situations: NarrativeSituation[];
  conditions: NarrativeCondition[];
  weather?: NarrativeWeather | null;
  weatherRevision?: number;
};
export type NarrativeReceipt = {
  rejected?: boolean;
  id: string;
  at: string;
  sourceId: string;
  source: "world" | "scene";
  occurrence: string;
  after: NarrativeAfter;
  resultFingerprint?: string;
};
export type NarrativeState = {
  claims?: {
    id: string;
    attemptId: string;
    venueId: string;
    zoneId: string;
    fingerprint: string;
    roomArrangement?: string;
    roomReviewAt?: string;
    batchId?: string;
    sceneId?: string;
    submissionId?: string;
  }[];
  version: 1;
  adoptedAt: string;
  revision: number;
  weatherRevision: number;
  weather: NarrativeWeather | null;
  situations: NarrativeSituation[];
  conditions: NarrativeCondition[];
  receipts: NarrativeReceipt[];
};
