import { MAX_PASSAGE_SEGMENTS } from "../rules/narration-contract.js";
import { personalChoices } from "../../../shared/contracts/relationships.js";
import { z } from "zod";
import {
  MAX_SCENE_PARTS,
  sameSceneComposition,
  sceneInputComposition,
  validSceneComposition,
  validSceneSayLength,
} from "../../../shared/helpers/scene-composer.js";
import { agendaAvailability, agendaOptions, agendaVenues, scenePlan } from "./agenda-codec.js";
import type { VenueSubmission } from "../models/scene-model.js";
import { memoryRequire } from "../rules/memory-integrity.js";
import { sceneEpisodeId } from "../rules/episode-sources.js";
import { readSceneCalendar } from "../rules/scene-calendar.js";
import { MAX_SCENE_EFFECTS, MAX_SCENE_REJECTIONS } from "../rules/scene-acceptance.js";

const id = z.string().min(1).max(200),
  at = z.string().refine((value) => Number.isFinite(Date.parse(value)));
export const sceneNoticeSchema = z
  .object({
    id,
    kind: z.enum(["memory", "wish", "venue", "request", "relationship-up", "relationship-down"]),
    text: z.string().min(1).max(4000),
    detail: z.string().max(4000).optional(),
    travel: z
      .object({ venueId: id, zoneId: id, grantId: id, label: z.string().min(1).max(400) })
      .strict()
      .optional(),
    wishUpdate: z
      .object({ actorId: id, wishId: id, state: z.enum(["revealed", "progress", "fulfilled"]) })
      .strict()
      .optional(),
  })
  .strict()
  .refine((row) => (row.kind === "wish") === (row.wishUpdate !== undefined));
const scenePassage = z
  .object({
    kind: z.enum(["room", "doorway", "voice"]),
    actors: z.array(id).max(32),
    privateGuidance: z.literal(true).optional(),
    publicLines: z.literal(true).optional(),
    planners: z.array(id).max(32).optional(),
    wishSpeakers: z.array(id).max(32).optional(),
    inlineWishes: z.union([z.literal(true), z.literal(2), z.literal(3), z.literal(4)]).optional(),
    boundedNotes: z.literal(true).optional(),
    meetLocal: z.literal(true).optional(),
    room: z
      .record(
        z.string().regex(/^[1-9]\d*$/u),
        z
          .object({ entries: z.array(id).min(1), repair: id.optional(), prior: z.array(id).min(1) })
          .strict()
          .refine(
            (target) =>
              target.entries.length === target.prior.length && (!!target.repair || target.entries.length === 1),
          ),
      )
      .optional(),
    contributions: z
      .object({
        words: z.number().int().nonnegative(),
        attempt: z.boolean(),
        linked: z.literal(true).optional(),
        exchange: z.union([z.literal(true), z.literal("named")]).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (p) =>
      new Set(p.actors).size === p.actors.length &&
      (p.kind !== "voice" || p.actors.length === 1) &&
      (p.kind !== "doorway" || p.actors.length > 0) &&
      (!p.publicLines || (p.kind !== "voice" && !p.privateGuidance && p.actors.length > 0)) &&
      (!p.room || (p.kind === "room" && p.meetLocal && !p.privateGuidance)) &&
      (!p.inlineWishes || !!p.wishSpeakers?.length) &&
      (!p.wishSpeakers ||
        (p.kind === "room" && p.publicLines && p.wishSpeakers.every((id) => p.actors.includes(id)))) &&
      (!p.privateGuidance || p.kind === "room"),
  );
const subjects = z
  .array(z.object({ id: z.string().min(1).max(160), incarnation: z.string().min(1).max(160) }).strict())
  .max(256)
  .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length);
const presentation = z
  .object({
    variants: z.boolean(),
    state: z.record(
      id,
      z
        .object({
          position: z.enum(["left", "center", "right"]),
          expression: z.string().max(40),
          sideExpression: z.string().max(40).optional(),
          look: z.discriminatedUnion("target", [
            z.object({ target: z.literal("player") }).strict(),
            z.object({ target: z.literal("villager"), characterId: id }).strict(),
            z.object({ target: z.literal("direction"), direction: z.enum(["left", "right"]) }).strict(),
          ]),
        })
        .strict(),
    ),
    sprites: z.record(
      id,
      z
        .object({
          defaultExpressionId: id.optional(),
          named: z.literal(true).optional(),
          expressions: z.array(
            z
              .object({
                expressionId: id,
                name: z.string(),
                spriteName: z.string().optional(),
                view: z.enum(["front", "side"]),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
  })
  .strict()
  .refine(
    (row) =>
      Object.keys(row.state).length <= 32 && Object.keys(row.sprites).every((id) => Object.hasOwn(row.state, id)),
  );
const repairs = z
  .array(
    z
      .object({
        id,
        revision: z.number().int().positive().safe(),
        entries: z
          .array(z.string().regex(/^continuity-[a-f0-9]{32}$/u))
          .min(1)
          .max(4)
          .refine((entries) => new Set(entries).size === entries.length),
      })
      .strict(),
  )
  .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length);
export const sceneAccessRequest = z
  .object({
    actorId: id,
    venueId: id,
    zoneId: id,
    duration: z.enum(["visit", "standing"]),
  })
  .strict();
export const sceneActionInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("availability"), actorId: id, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u) }).strict(),
  z
    .object({
      kind: z.literal("offer"),
      actorId: id,
      token: z.string().regex(/^[a-f0-9]{64}$/u),
    })
    .strict(),
  z.object({ kind: z.literal("room"), operation: z.enum(["change", "repair"]), target: id.optional() }).strict(),
  z.object({ kind: z.literal("approach") }).strict(),
  z.object({ kind: z.literal("whisper"), actorId: id, proposal: z.enum(personalChoices).optional() }).strict(),
  z.object({ kind: z.literal("call"), zoneId: id }).strict(),
  z.object({ kind: z.literal("address"), actorId: id }).strict(),
]);

const saved = z
  .object({
    id,
    message: z.string().max(4000),
    mode: z.enum(["chat", "contact", "leave"]),
    targetId: z.string().max(200),
    rememberFor: id.optional(),
    plan: scenePlan.optional(),
    moveWithZoneId: id.optional(),
    invitation: z
      .object({
        revision: z.number().int().nonnegative(),
        incarnation: id,
        accessRevision: z.number().int().nonnegative().optional(),
      })
      .strict()
      .optional(),
    accessRequest: sceneAccessRequest.optional(),
    sceneAction: sceneActionInput.optional(),
    sayLength: z.number().int().nonnegative().optional(),
    composition: z
      .array(z.object({ kind: z.enum(["say", "do"]), end: z.number().int().positive() }).strict())
      .max(MAX_SCENE_PARTS)
      .optional(),
    requestFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    at,
    acceptance: z
      .object({
        status: z.enum(["pending", "held", "applied", "abandoned"]),
        rejected: z.array(z.object({ id, reason: z.string().max(2000) }).strict()).max(MAX_SCENE_REJECTIONS),
      })
      .strict(),
    narration: z
      .object({
        raw: z.record(z.string(), z.unknown()),
        responseDigest: z.string().regex(/^[a-f0-9]{64}$/),
        readset: z.custom<NonNullable<VenueSubmission["narration"]>["readset"]>((value) => {
          if (!value || typeof value !== "object") return false;
          const row = value as NonNullable<VenueSubmission["narration"]>["readset"];
          try {
            if (readSceneCalendar(row.calendar).instant !== row.capturedAt) return false;
          } catch {
            return false;
          }
          return (
            row.format === 1 &&
            (row.visitorIntroductionFarewell === undefined ||
              row.visitorIntroductionFarewell === true ||
              row.visitorIntroductionFarewell === 2) &&
            (row.terminalSceneRepair === undefined ||
              (row.terminalSceneRepair === true && row.taggedSceneReply === true)) &&
            typeof row.setupAt === "string" &&
            Number.isFinite(Date.parse(row.capturedAt)) &&
            Number.isSafeInteger(row.sceneRevision) &&
            Number.isSafeInteger(row.continuityRevision) &&
            (row.retryEpisodeRevision === undefined ||
              (Number.isSafeInteger(row.retryEpisodeRevision) && row.retryEpisodeRevision >= 0)) &&
            presentation.safeParse(row.presentation).success &&
            Array.isArray(row.access) &&
            Array.isArray(row.places) &&
            Array.isArray(row.residence?.homes) &&
            Array.isArray(row.residence?.requests) &&
            Array.isArray(row.offered) &&
            Array.isArray(row.npcCandidates) &&
            row.npcCandidates.length <= 4 &&
            row.npcCandidates.every(
              (candidate) =>
                candidate &&
                typeof candidate === "object" &&
                (candidate.met === undefined || typeof candidate.met === "boolean"),
            ) &&
            z.array(z.string().min(1).max(160)).max(32).optional().safeParse(row.visitorIds).success &&
            agendaAvailability.optional().safeParse(row.agendaAvailability).success &&
            agendaOptions.optional().safeParse(row.agendaOptions).success &&
            agendaVenues.optional().safeParse(row.agendaVenues).success &&
            scenePlan.optional().safeParse(row.proposedTime).success &&
            repairs.safeParse(row.repairs).success &&
            (row.circumstance === null || row.circumstance?.source === "scene") &&
            row.source?.scene?.version === 5 &&
            typeof row.source.seed === "string" &&
            typeof row.source.input === "string" &&
            typeof row.source.operationId === "string" &&
            typeof row.source.scene.id === "string" &&
            row.source.episodeId === sceneEpisodeId(row.source.seed, row.source.scene.id, row.source.operationId) &&
            Array.isArray(row.source.actors) &&
            row.source.actors.length <= 32 &&
            z
              .record(z.string().regex(/^h:\d+$/), z.string().min(1))
              .optional()
              .safeParse(row.wishOutcomes).success &&
            (row.scenePassage === undefined ||
              (scenePassage.safeParse(row.scenePassage).success &&
                row.scenePassage.actors.every(
                  (id) => id !== "player" && row.source.actors.some((actor) => actor.id === id),
                ))) &&
            z
              .array(z.object({ characterId: id, arrivedAt: at, leavesAt: at }).strict())
              .max(32)
              .optional()
              .safeParse(row.source.visitorTrips).success &&
            subjects.safeParse(row.source.subjects).success &&
            JSON.stringify(row.source.subjects) === JSON.stringify(row.admission.subjects) &&
            row.source.historical &&
            row.admission?.seed === row.source.seed &&
            row.admission.episodeId === row.source.episodeId &&
            row.admission.operationId === row.source.episodeId &&
            Array.isArray(row.admission.supplied)
          );
        }),
      })
      .strict()
      .optional(),
    episodeId: id.optional(),
    replyCommit: z
      .object({ episodeId: id, digest: z.string().regex(/^[a-f0-9]{64}$/), setupAt: at })
      .strict()
      .optional(),
    lore: z.array(z.unknown()).optional(),
    replyLineIds: z.array(id).max(MAX_PASSAGE_SEGMENTS).optional(),
    zoneIdAtTurn: id.optional(),
    activeIdsAtTurn: z.array(id).max(32).optional(),
    activeIdsAfterTurn: z.array(id).max(32).optional(),
    progressProcessedAt: at.optional(),
    progressError: z.string().max(300).optional(),
    requestMetrics: z.array(z.unknown()).nullable().optional(),
    timing: z.unknown().optional(),
    responseDiagnostics: z.unknown().optional(),
    changeSequence: z.number().int().nonnegative().optional(),
    recordEvents: z.array(sceneNoticeSchema).max(MAX_SCENE_EFFECTS).optional(),
  })
  .strict();

/** One fresh saved contract; retired fictional-domain submissions are rejected. */
export function readNarrationSubmission(value: unknown): VenueSubmission {
  const row = saved.parse(value);
  memoryRequire(
    row.acceptance.status === "applied"
      ? row.episodeId && row.progressProcessedAt
      : row.narration ||
          (row.replyCommit &&
            row.mode !== "leave" &&
            (row.acceptance.status === "pending" || row.acceptance.status === "abandoned")),
    "saved narration has no pending purchase or accepted episode",
  );
  memoryRequire(!row.replyCommit || !row.narration, "Scene reply commit cannot retain a narration purchase");
  memoryRequire(
    (row.sayLength === undefined ||
      (row.mode === "chat" && !row.rememberFor && validSceneSayLength(row.message, row.sayLength))) &&
      (row.composition === undefined ||
        (row.mode === "chat" &&
          !row.rememberFor &&
          row.sayLength === undefined &&
          validSceneComposition(row.message, row.composition))) &&
      (!row.narration ||
        (row.narration.readset.source.input === row.message &&
          sameSceneComposition(sceneInputComposition(row.narration.readset.source), sceneInputComposition(row)))),
    "saved private submission changed",
  );
  return structuredClone(row) as VenueSubmission;
}
