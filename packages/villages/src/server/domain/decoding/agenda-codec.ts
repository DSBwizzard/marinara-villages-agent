import { z } from "zod";

const id = z.string().min(1).max(160);
const agendaTimeFields = z
  .object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((date) => {
        const value = new Date(date + "T12:00:00Z");
        return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === date;
      }),
    startMinute: z.number().int().min(0).max(1439),
    endMinute: z.number().int().min(1).max(1440),
    venueId: id,
    zoneId: id.optional(),
  })
  .strict();

const increasingTime = (time: { startMinute: number; endMinute: number }) => time.endMinute > time.startMinute;
export const agendaTime = agendaTimeFields.refine(increasingTime);
export const scenePlan = z
  .object({
    actorId: id,
    activity: z.string().trim().min(1).max(240),
    time: agendaTime,
    replyTo: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    replaces: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
export const agendaWindow = agendaTimeFields.omit({ venueId: true, zoneId: true }).refine(increasingTime);
export const agendaAvailability = z
  .record(
    id,
    z.record(
      z.iso.date(),
      z
        .array(z.tuple([z.number().int().min(0).max(1439), z.number().int().min(1).max(1440)]))
        .max(48)
        .refine((ranges) =>
          ranges.every(([start, end], index) => start < end && (index === 0 || ranges[index - 1][1] < start)),
        ),
    ),
  )
  .refine(
    (actors) =>
      Object.keys(actors).length <= 32 && Object.values(actors).every((days) => Object.keys(days).length <= 7),
  );

export const agendaChange = z
  .object({
    changedAt: z.iso.datetime(),
    date: z.iso.date(),
    startMinute: z.number().int().min(0).max(1439),
    endMinute: z.number().int().min(1).max(1440),
    previous: z.string().min(1).max(240),
    replacement: z.string().min(1).max(240).optional(),
  })
  .strict()
  .refine((change) => change.endMinute > change.startMinute);
export type AgendaChange = z.infer<typeof agendaChange>;

export const agendaEvidence = z
  .object({
    actorId: id,
    time: agendaTimeFields.extend({ venueId: z.string().max(160) }).refine(increasingTime),
    kind: z.enum(["told", "seen", "offer"]),
    available: z.literal(true).optional(),
    activity: z.string().trim().min(1).max(240),
  })
  .strict();

export const savedAgendaEvidence = agendaEvidence
  .extend({
    confirmable: z.literal(true).optional(),
    commitments: z.string().length(64).optional(),
    replaces: z.string().length(64).optional(),
  })
  .strict()
  .refine(({ kind, time, available }) => (time.venueId ? !available : kind === "told" && !time.zoneId));

export const agendaOptions = z.array(agendaEvidence.omit({ kind: true })).max(23);
export const agendaVenues = z
  .array(
    z
      .object({
        id,
        zones: z.array(id).max(256),
        name: id.optional(),
        zoneNames: z.array(id).max(256).optional(),
        speakers: z.array(z.array(id).max(32)).max(256).optional(),
      })
      .strict(),
  )
  .max(64);

export const playerAppointment = z
  .object({
    id,
    resident: z.object({ id, incarnation: id }).strict(),
    playerIncarnation: id,
    attendanceOrder: z.number().int().positive().optional(),
    termsVersionId: id.optional(),
    cancelled: z.literal(true).optional(),
    time: agendaTime,
    activity: z.string().trim().min(1).max(240),
  })
  .strict();
export const playerAppointments = z
  .array(playerAppointment)
  .max(64)
  .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length);
