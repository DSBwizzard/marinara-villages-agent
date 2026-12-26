import type { ContinuityCapture, ContinuityHolder, ContinuityTarget } from "./continuity-model.js";
import type { ResidentPlanningOpportunity } from "./world.js";

export type ResidentNarrationCapture = {
  format: 1;
  context: ContinuityCapture;
  opportunity: Omit<ResidentPlanningOpportunity, "kind"> & {
    kind: "encounter" | "routine" | "activity";
  };
  actors: { id: string; incarnation: string; zoneId: string }[];
  nativeFingerprint: string;
  outingVenues?: { id: string; name: string }[];
  protectionFingerprint: string;
  historical?: true;
  calendar: ReturnType<typeof import("../rules/scene-calendar.js").capturedSceneCalendar>;
  access: ReturnType<typeof import("../rules/narration-access.js").narrationAccessScopes>;
  residence: ReturnType<typeof import("../rules/narration-residence.js").narrationResidenceContext>;
  room?: {
    holder: Extract<ContinuityHolder, { kind: "room" }>;
    soloEntry?: string;
    soloWish?: string;
    supplied: ContinuityTarget[];
    provenance: string[];
    packet: ReturnType<typeof import("../rules/continuity-retrieval.js").selectRoomContinuity>["packet"];
    protections: ReturnType<typeof import("../rules/continuity.js").continuityConstraints>;
    fingerprint: string;
  };
};
export type ResidentNarration = {
  discovery?: { visible: string; read?: true; fulfilled?: true };
  encounter?: unknown;
  reflection?: unknown;
  keep: unknown[];
  requires: string[];
  commands?: unknown[];
};
