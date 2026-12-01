import type { NarrationSourceContext } from "../rules/narration-sources.js";
import type { ContinuityAdmission, ContinuityEvidence } from "./continuity-model.js";
import type { AcceptedEpisode } from "./episode-model.js";

export type SceneSpeechAction =
  | { kind: "visit"; actorId: string; option: number }
  | { kind: "follow"; actorId: string; agrees: boolean; to?: string; trespass?: true };

/** Exact final fitted evidence and native circumstances, retained by the existing operation checkpoint. */
export type NarrationReadset = {
  visitorIntroductionFarewell?: true | 2;
  visitorIds?: string[];
  agendaAvailability?: import("zod").infer<typeof import("../decoding/agenda-codec.js").agendaAvailability>;
  agendaOptions?: {
    actorId: string;
    activity: string;
    time: import("../../../shared/contracts/agenda.js").AgendaTime;
  }[];
  agendaVenues?: { id: string; zones: string[]; name?: string; zoneNames?: string[] }[];
  format: 1;
  setupAt: string;
  capturedAt: string;
  calendar: ReturnType<typeof import("../rules/scene-calendar.js").capturedSceneCalendar>;
  sceneRevision: number;
  continuityRevision: number;
  retryEpisodeRevision?: number;
  decisionBeats?: true;
  presentation: import("../rules/sprite-expressions.js").SpriteSelectionContext;
  source: Omit<NarrationSourceContext, "lines" | "labels" | "native" | "moves"> & { operationId: string };
  admission: Omit<ContinuityAdmission, "sources" | "blockedSources">;
  readOnlyKnowledge?: ContinuityEvidence[];
  ordinaryDialogue?: true;
  playerNavigation?: "explicit" | "conclude";
  sceneResidentMovement?: true;
  sceneArrivals?: string[];
  sceneFollowing?: true | 2;
  automaticTrespass?: true;
  sceneVisitOptions?: { actorId: string; venueId: string; zoneId: string; afterHours?: true }[];
  sceneSpeechActions?: SceneSpeechAction[];
  namedSpeechActions?: true;
  strictSceneReply?: true;
  taggedSceneReply?: true;
  normalizedSceneHeaders?: true;
  retainVisibleActions?: true;
  authoritativeSceneBeats?: true;
  groundedEntrance?: true;
  terminalSceneRepair?: true;
  npcSpeakerNames?: Record<string, string>;
  explicitNpcIntroduction?: true;
  relaxedNarrationProse?: true;
  explicitSceneEvidence?: true;
  compactSceneDecisions?: true;
  indexedAppointmentDestinations?: true;
  validateAppointmentAvailability?: true;
  ordinaryReplyRecovery?: true;
  positionedSceneSources?: true;
  stripSceneHistoryDecoration?: true;
  ordinaryFormatRecovery?: true | 2 | 3 | 4 | 5 | 6;
  quotedSceneSources?: true;
  splitKeepRecovery?: true | 2;
  explicitSceneReplacement?: true;
  coalesceOfferDecisions?: true;
  stripOfferContributionEcho?: true;
  recognizeDirectOfferSpeech?: true | 2 | 3 | 4 | 5;
  optionalActorMemories?: true | 2 | 3 | 4 | 5;
  continuityEffectRecovery?: true;
  stripSceneReplyDecorations?: true | 2 | 3 | 4 | 5;
  recoverCodeMemoryEcho?: true;
  requestedMemory?: { start: number; end: number; recipientId?: string };
  codeRequestedMemory?: true;
  offered: AcceptedEpisode["offered"];
  npcCandidates: { npc: import("./places.js").NpcIdentity; incarnation: string; offered: string[]; met?: boolean }[];
  circumstance: import("./narrative-model.js").NarrativeAdmission | null;
  repairs: { id: string; revision: number; entries: string[] }[];
  visibleAccessZones?: string[];
  access: import("../rules/narration-access.js").NarrationAccessScope[];
  residence: ReturnType<typeof import("../rules/narration-residence.js").narrationResidenceContext>;
  places: ReturnType<typeof import("../rules/narration-place.js").narrationPlaceContext>;
};
