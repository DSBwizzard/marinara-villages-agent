import type { SpeechDelivery, SpeechPresentation } from "../../../shared/helpers/scene-speech.js";
import type { StagingCue } from "../../../shared/helpers/scene-staging.js";
import type { ResponseDiagnostics } from "../rules/response-diagnostics.js";
import type { DoorwayContact } from "../rules/venue-contact.js";
import type { VenueOperation, VenueRequestMetrics } from "./operation-model.js";

export const trespassReactionIdPattern = /^trespass-[a-f0-9]{64}$/u;
export const encounterBeats = { quiet: "encounter-quiet", response: "encounter-response" } as const;

export type VenueLine = {
  agendaDetail?: string;
  suggestsPlan?: true;
  readingBeat?: string;
  paragraphStarts?: number[];
  id: string;
  inputOf?: string;
  speakerId: string;
  name: string;
  role: "user" | "assistant";
  content: string;
  at: string;
  heardBy: string[];
  /** Sole identified performer of a witnessed narration beat. */
  performedBy?: string;
  /** Owner of a mixed passage. Never evidence for specific words or deeds. */
  contributorId?: string;
  /** Playback portrait only. Never grants speech, action, first contact or knowledge. */
  respondentId?: string;
  narratorOnly?: true;
  /** Server-routed acoustic view without the accompanying visuals or private speech. */
  soundOnly?: { characterIds: string[]; player: boolean; text: string };
  zoneId?: string;
  viaDoorway?: boolean;
  /** Server-projected local cast after a validated movement in this line. */
  physicalIdsAfter?: string[];
  /** Server-authored attendance notice, retained for staging but outside the dialogue walk. */
  presenceChange?: true;
  contactHidden?: boolean;
  attentionEvidence?: boolean;
  contactReport?: boolean;
  kind?: "narration" | "dialogue" | "side" | "whisper" | "input";
  delivery?: SpeechDelivery;
  presentation?: SpeechPresentation;
  staging?: StagingCue[];
  targetId?: string;
  asideFor?: string;
};
export type VenueParticipant = { characterId: string; name: string; doing: string };
export type SceneAttendance = {
  layout?: Pick<import("./world.js").VillageVenueZone, "id" | "kind" | "name" | "connectedTo">[];
  capturedAt: string;
  occupants: (VenueParticipant & { zoneId: string })[];
};
export type VenueSubmission = {
  id: string;
  message: string;
  mode: "chat" | "contact" | "leave";
  targetId: string;
  rememberFor?: string;
  plan?: import("../../../shared/contracts/agenda.js").ScenePlan;
  moveWithZoneId?: string;
  /** Only the last published invitation can be taken up, in the same Scene revision. */
  invitation?: { revision: number; incarnation: string; accessRevision?: number };
  accessRequest?: import("../../../shared/contracts/village.js").SceneAccessRequest;
  sceneAction?: import("../../../shared/contracts/village.js").SceneAction;
  sayLength?: number;
  composition?: import("../../../shared/helpers/scene-composer.js").ScenePartEnd[];
  at: string;
  requestFingerprint: string;
  /** The existing Scene outbox owns the purchased fit until its episode is published. */
  narration?: Omit<import("../rules/narration-acceptance.js").NarrationPublication, "native">;
  /** Identifies a canonical Episode awaiting publication without storing the model reply. */
  replyCommit?: { episodeId: string; digest: string; setupAt: string };
  acceptance: { status: "pending" | "held" | "applied" | "abandoned"; rejected: { id: string; reason: string }[] };
  episodeId?: string;
  lore?: import("../../../shared/contracts/lore.js").LoreUse[];
  replyLineIds?: string[];
  zoneIdAtTurn?: string;
  activeIdsAtTurn?: string[];
  activeIdsAfterTurn?: string[];
  progressProcessedAt?: string;
  progressError?: string;
  requestMetrics?: VenueRequestMetrics;
  timing?: import("./operation-model.js").VenueTiming;
  responseDiagnostics?: ResponseDiagnostics;
  changeSequence?: number;
  recordEvents?: VenueRecordEvent[];
};
export type VenueRecordEvent = {
  id: string;
  kind: "memory" | "wish" | "venue" | "request" | "relationship-up" | "relationship-down";
  text: string;
  wishUpdate?: { actorId?: string; wishId: string; state: "revealed" | "progress" | "fulfilled" };
  /** Player-visible saved details; formatting never makes a model request. */
  detail?: string;
  travel?: { venueId: string; zoneId: string; grantId: string; label: string };
};
export type VenueScene = {
  visitorIntroduction?: true;
  /** Provisional writer cast, validated before publication; never persisted as Scene authority. */
  pendingNpcAdmissions?: import("../rules/npc-participation.js").NpcAdmission[];
  /** Private captured writing context; never part of a client projection. */
  continuity?: import("../rules/scene-continuity.js").SceneContinuity;
  openingGatheringId?: string;
  visitEvent?: "waiting" | "opening" | "place";
  /** The active pointer commits arrival. Keep the source reference until its closure is saved. */
  arrival?: {
    sourceId: string;
    offerId: string;
    settled?: true;
    outing?: {
      from: string;
      playerName: string;
      identities: Record<string, string>;
      departureWitnesses: string[];
      party: NonNullable<import("./resident-plans.js").ResidentPlans["outings"]>;
    };
  };
  version: 5;
  /** The last Episode of a conversation whose participants left earshot. */
  conversationThrough?: string;
  changeSequence?: number;
  villageSeed?: string;
  sceneRevision: number;
  operation?: VenueOperation;
  /** Opaque stored operation heads retain purchases from explicitly abandoned requests. */
  abandonedOperations?: VenueOperation[];
  /** Idempotent free navigation, separate from conversational turns. */
  navigationReceipts?: {
    id: string;
    originZoneId: string;
    destinationZoneId: string;
    departureWitnesses?: { id: string; incarnation: string }[];
    at: string;
    trespass?: true;
    companions?: string[];
    follow?: true;
    path?: string[];
  }[];
  generationReceipts?: {
    operationId: string;
    attemptId: string;
    stages: string[];
    outcome: "unknown";
    acknowledgedAt: string;
  }[];
  id: string;
  placeId: string;
  placeName: string;
  zoneId?: string;
  enteredFromZoneId?: string;
  trespass?: { zoneId: string; reason: import("../../../shared/helpers/venue-access.js").TrespassReason };
  actorTrespasses?: import("../rules/scene-trespass.js").ActorTrespass[];
  companyRefusals?: { actorId: string; incarnation: string; refusedAt: Record<string, number> }[];
  movementAgreements?: import("../rules/scene-trespass.js").MovementAgreement[];
  trespassEncounterKeys?: string[];
  unawareOccupants?: string[];
  trespassReaction?: import("../rules/scene-trespass.js").TrespassReaction;
  accessPreviousZones?: Record<string, string>;
  pendingAccessClaim?: string;
  pendingRoomQuestions?: string[];
  accompanying?: { characterId: string; zoneId: string }[];
  doorwayContacts?: DoorwayContact[];
  /** Ephemeral prompt context; never stored or disclosed. */
  contactGeneration?: {
    zoneEvents?: boolean;
    /** Captured on new requests so retained older replies keep their original routing. */
    hearing?: "local" | "direct" | "connected";
    venue?: import("./world.js").VillageVenue;
    instruction: string;
    trespassReactionId?: string;
    plan?: import("../../../shared/contracts/agenda.js").ScenePlan;
    moveWith?: { actorId: string; zoneId: string };
    accessRequest?: import("../../../shared/contracts/village.js").SceneAccessRequest;
    sceneAction?: import("../../../shared/contracts/village.js").SceneAction;
    contactKind?: "call" | "knock";
    localIds: string[];
    remoteIds: string[];
    doorwayVoiceIds?: string[];
    /** Selected writers only; physical attendance and witnesses remain independent. */
    actorIds?: string[];
    leadSpeakerId?: string;
  };
  departedIds?: string[];
  /** Server-only destinations for validated forced departures, never another Scene's cast. */
  departureDestinations?: Record<string, { venueId: string; zoneId: string }>;
  area: "outside" | "shared" | "private" | "public";
  privateOwnerId: string;
  privateAccessOwnerId: string;
  startedAt: string;
  endedAt: string;
  lastActivityAt: string;
  endReason: "player" | "scene" | "inactivity" | "debug" | "";
  status: "opening" | "active" | "closing" | "closed";
  participants: VenueParticipant[];
  sceneAttendance?: SceneAttendance;
  activeIds: string[];
  lines: VenueLine[];
  submissions: VenueSubmission[];
  recap: string;
};
export type VenueSession = VenueScene;
export type ActiveVenue = { sessionId: string; placeId: string; playbackSceneId?: string; settlingSourceId?: string };
export type GreetingTrace = (stage: string, elapsedMs: number, detail?: string) => void;
export type VenueReplyLine = {
  readingBeat?: string;
  performedBy?: string;
  /** Owner of a mixed passage. Never evidence for specific words or deeds. */
  contributorId?: string;
  narratorOnly?: true;
  zoneId?: string;
  soundOnly?: VenueLine["soundOnly"];
  attentionEvidence?: boolean;
  role?: "user" | "assistant";
  kind: NonNullable<VenueLine["kind"]>;
  delivery?: SpeechDelivery;
  presentation?: SpeechPresentation;
  speakerId: string;
  content: string;
  heardBy: string[];
  viaDoorway?: boolean;
  physicalIdsAfter?: string[];
  contactHidden?: boolean;
  contactReport?: boolean;
  staging?: StagingCue[];
  targetId?: string;
  anchorIndex?: number;
};
