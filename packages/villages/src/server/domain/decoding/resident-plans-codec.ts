import { z } from "zod";
import type { ResidentPlans } from "../models/resident-plans.js";
import { playerAppointment, playerAppointments } from "./agenda-codec.js";

const id = z.string().min(1).max(160),
  date = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(
      (value) =>
        Number.isFinite(Date.parse(value + "T12:00:00.000Z")) &&
        new Date(value + "T12:00:00.000Z").toISOString().slice(0, 10) === value,
    ),
  minute = z.number().int().min(0).max(1440);
// Keep the actual words through reply, booking, reload and later recall.
export const invitationMessage = z.string().trim().min(1).max(480);
export const agendaActivityKey = z.string().regex(/^[a-f0-9]{32}$/);
export const socialPlanSchema = z
  .object({
    id,
    dateKey: date,
    actors: z
      .array(z.object({ id, incarnation: id }).strict())
      .min(1)
      .max(2),
    venueId: id,
    zoneId: id,
    startMinute: minute,
    endMinute: minute,
    revisions: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
    kind: z.enum(["meeting", "avoidance"]),
    status: z.enum(["planned", "completed", "cancelled", "missed"]),
    followThrough: z.literal(true).optional(),
    continuation: z
      .object({ owner: id, key: agendaActivityKey, hold: z.literal(true).optional() })
      .strict()
      .optional(),
    personal: z.literal(true).optional(),
    privateTime: z.literal(true).optional(),
    reviewed: z.literal(true).optional(),
    meetingReviews: z
      .array(z.object({ by: id, evidence: z.string().regex(/^[a-f0-9]{64}$/) }).strict())
      .min(1)
      .max(2)
      .optional(),
    wishId: id.optional(),
    wishVersion: id.optional(),
    purpose: invitationMessage.optional(),
    agreement: z
      .object({
        invitedBy: id,
        addressed: z.literal(true).optional(),
        countered: z.literal(true).optional(),
        requireHere: z.literal(true).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (plan) =>
      plan.endMinute - plan.startMinute >= 30 &&
      plan.endMinute - plan.startMinute <= 60 &&
      plan.actors.length === (plan.kind === "meeting" ? 2 : 1) &&
      (!plan.continuation || (plan.followThrough && plan.actors.some((a) => a.id === plan.continuation?.owner))) &&
      (!plan.followThrough || plan.kind === "meeting" || plan.personal === true) &&
      (!plan.personal || (plan.followThrough === true && plan.kind === "avoidance")) &&
      (!plan.privateTime || plan.personal === true) &&
      (!plan.meetingReviews ||
        (plan.kind === "meeting" &&
          plan.status === "completed" &&
          plan.meetingReviews.every((r) => plan.actors.some((a) => a.id === r.by)) &&
          new Set(plan.meetingReviews.map((r) => r.by)).size === plan.meetingReviews.length)) &&
      (!plan.continuation?.hold || plan.privateTime === true) &&
      (!plan.reviewed || (plan.personal === true && plan.status === "completed")) &&
      (!plan.wishVersion || ((plan.kind === "meeting" || plan.personal) && !!plan.wishId)) &&
      (!plan.wishId || plan.followThrough === true) &&
      (!plan.agreement || (!!plan.purpose && plan.actors.some((a) => a.id === plan.agreement?.invitedBy))) &&
      (!plan.purpose || (plan.kind === "meeting" && plan.followThrough === true)) &&
      new Set(plan.actors.map((actor) => actor.id)).size === plan.actors.length &&
      plan.actors.every((actor) => actor.id !== "player" && Object.hasOwn(plan.revisions, actor.id)) &&
      Object.keys(plan.revisions).length === plan.actors.length,
  );
export const pendingInvitation = z
  .object({
    id,
    by: id,
    to: id,
    activity: invitationMessage,
    counter: z.literal(true).optional(),
    offers: z.array(socialPlanSchema).min(1).max(2),
  })
  .strict()
  .refine(
    (x) =>
      x.by !== x.to &&
      (!x.counter || x.offers.length === 1) &&
      x.offers.every(
        (p) =>
          p.followThrough &&
          (!p.agreement?.addressed ||
            (p.purpose === x.activity &&
              p.agreement.invitedBy === (x.counter ? x.to : x.by) &&
              !!p.agreement.countered === !!x.counter)) &&
          p.kind === "meeting" &&
          p.status === "planned" &&
          p.dateKey === x.offers[0]!.dateKey &&
          p.actors.every((a) => a.id === x.by || a.id === x.to),
      ) &&
      new Set(x.offers.map((p) => p.id)).size === x.offers.length,
  );
export type PendingInvitation = z.infer<typeof pendingInvitation>;
const activityResult = {
  basisVersion: id.optional(),
  sceneId: id,
  endedAt: z.iso.datetime(),
  outcome: z.enum(["pending", "quiet", "letter"]),
  keepsake: z
    .object({
      letterId: z.string().min(1).max(512),
      caption: z.string().trim().min(1).max(400),
      moment: id,
    })
    .strict()
    .optional(),
};
const sceneFollowup = z
  .object({
    id,
    resident: z.object({ id, incarnation: id }).strict(),
    playerIncarnation: id,
    purpose: z.string().min(1).max(240).optional(),
    ...activityResult,
  })
  .strict();
const completedActivity = z.union([
  sceneFollowup,
  z
    .object({ appointment: playerAppointment, ...activityResult })
    .strict()
    .transform(({ appointment, ...result }) => ({
      id: appointment.id,
      resident: appointment.resident,
      playerIncarnation: appointment.playerIncarnation,
      purpose: appointment.activity,
      ...result,
    })),
]);
export type SceneFollowup = z.infer<typeof sceneFollowup>;
export const outingPosition = z
  .object({
    incarnation: id,
    venueId: id,
    zoneId: id,
    from: z.iso.datetime(),
    until: z.iso.datetime(),
    routine: z.string().regex(/^[a-f0-9]{64}$/),
    withPlayer: z.boolean(),
  })
  .strict()
  .refine((row) => row.from < row.until);
const residentPlans = z
  .object({
    selectedDate: z.string().refine((value) => value === "" || date.safeParse(value).success),
    plans: z.array(socialPlanSchema).max(64),
    invitations: z.array(pendingInvitation).max(32).optional(),
    outings: z.record(id, outingPosition).optional(),
    appointments: playerAppointments.optional(),
    appointmentRepairs: z.record(id, z.object({ operationId: id, at: z.iso.datetime() }).strict()).optional(),
    activities: z.record(id, completedActivity).optional(),
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.plans.map((plan) => plan.id)).size === value.plans.length &&
      new Set(value.invitations?.map((x) => x.id)).size === (value.invitations?.length ?? 0) &&
      Object.entries(value.activities ?? {}).every(([key, activity]) => key === activity.id) &&
      value.plans.every((plan) => plan.dateKey <= value.selectedDate),
  );
export const emptyResidentPlans = (): ResidentPlans => ({ selectedDate: "", plans: [] });
export function readResidentPlans(raw: unknown): ResidentPlans {
  return residentPlans.parse(raw);
}
