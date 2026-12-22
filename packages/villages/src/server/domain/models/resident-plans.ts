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
  attendanceOrder?: number;
  followThrough?: true;
  continuation?: { owner: string; key: string };
  personal?: true;
  /** Opt out of incidental conversation, never presence or witnessing. */
  privateTime?: true;
  /** An explicit uneventful review needs no permanent personal Memory. */
  reviewed?: true;
  wishId?: string;
  /** Shared invitation terms. The sender's reason stays in their own Memory. */
  purpose?: string;
  agreement?: { invitedBy: string; countered?: true; requireHere?: true };
};
export type SceneFollowup = import("../decoding/resident-plans-codec.js").SceneFollowup;
export type ResidentPlans = {
  selectedDate: string;
  outings?: Record<string, import("zod").infer<typeof import("../decoding/resident-plans-codec.js").outingPosition>>;
  plans: SocialPlan[];
  invitations?: import("../decoding/resident-plans-codec.js").PendingInvitation[];
  appointments?: import("zod").infer<typeof import("../decoding/agenda-codec.js").playerAppointments>;
  declinedTerms?: string[];
  appointmentRepairs?: Record<string, { operationId: string; at: string }>;
  activities?: Record<string, SceneFollowup>;
};
