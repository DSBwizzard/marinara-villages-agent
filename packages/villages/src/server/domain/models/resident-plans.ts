export type SocialPlan = {
  id: string;
  dateKey: string;
  actors: { id: string; incarnation: string }[];
  venueId: string;
  zoneId: string;
  startMinute: number;
  endMinute: number;
  revisions: Record<string, string>;
  kind: "meeting" | "avoidance";
  status: "planned" | "completed" | "cancelled" | "missed";
  followThrough?: true;
  continuation?: { owner: string; key: string; hold?: true };
  personal?: true;
  /** Opt out of incidental conversation, never presence or witnessing. */
  privateTime?: true;
  /** An explicit uneventful review needs no permanent personal Memory. */
  reviewed?: true;
  /** An unchanged assessment belongs to one listener and the evidence they considered. */
  meetingReviews?: { by: string; evidence: string }[];
  wishId?: string;
  /** A booking keeps its original aim even after a later revision. */
  wishVersion?: string;
  /** Shared invitation terms. The sender's reason stays in their own Memory. */
  purpose?: string;
  agreement?: { invitedBy: string; addressed?: true; countered?: true; requireHere?: true };
};
export type SceneFollowup = import("../decoding/resident-plans-codec.js").SceneFollowup;
export type ResidentPlans = {
  selectedDate: string;
  outings?: Record<string, import("zod").infer<typeof import("../decoding/resident-plans-codec.js").outingPosition>>;
  plans: SocialPlan[];
  invitations?: import("../decoding/resident-plans-codec.js").PendingInvitation[];
  appointments?: import("zod").infer<typeof import("../decoding/agenda-codec.js").playerAppointments>;
  appointmentRepairs?: Record<string, { operationId: string; at: string }>;
  activities?: Record<string, SceneFollowup>;
};
