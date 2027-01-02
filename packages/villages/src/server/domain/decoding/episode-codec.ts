import { MAX_PASSAGE_SEGMENTS, MAX_NARRATION_COMMANDS } from "../rules/narration-contract.js";
import { personalChoices } from "../../../shared/contracts/relationships.js";
import { trespassReactionIdPattern } from "../models/scene-model.js";
import { z } from "zod";
import {
  MAX_SCENE_PARTS,
  validSceneComposition,
  sceneDraftSpeech,
  speechAfterApproach,
} from "../../../shared/helpers/scene-composer.js";
import type { AcceptedEpisode, EpisodeCollection } from "../models/episode-model.js";
import { continuityEvidenceSchema, continuityHolderSchema } from "./continuity-codec.js";
import { readSceneLines } from "../rules/scene-transcript.js";
import {
  continuityHolderKey,
  continuitySourceUnit,
  continuityVersionUnit,
  sceneAppointmentOffer,
} from "../rules/continuity.js";
import type { ContinuityHolder } from "../models/continuity-model.js";
import {
  sceneEpisodeId,
  nativeReceiptSupportsRoom,
  episodeContextActors,
  episodeContextRooms,
  removedEpisodeRoom,
} from "../rules/episode-sources.js";
import { immutableMemoryValue, isImmutableMemoryValue, memoryHash, memoryRequire } from "../rules/memory-integrity.js";
import { readNpc } from "../rules/places.js";
import { firstSpeechArrivalWitnesses, witnessedNpcName } from "../rules/npc-participation.js";
import type { NpcIdentity } from "../models/places.js";
import { assertMailReceipt, assertMailHistory, mailEvidence, episodeMailEvidence } from "../rules/mail-evidence.js";
import { MAX_SCENE_REJECTIONS } from "../rules/scene-acceptance.js";

const id = z.string().min(1).max(160),
  ids = z.array(id).refine((rows) => new Set(rows).size === rows.length);
const repairRoots = ids
  .min(1)
  .max(4)
  .refine((entries) => entries.every((entry) => /^continuity-[a-f0-9]{32}$/u.test(entry)));
// A Room receipt can encode two maximum-size IDs containing escaped ASCII.
const receiptTarget = z
  .string()
  .min(1)
  .max(2 * 160 * 6 + 7);
const at = z.string().refine((value) => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
const episode = z
  .object({
    format: z.literal(1),
    id,
    seed: id,
    sceneId: id.optional(),
    placeName: z.string().max(200).optional(),
    explicitNpcIntroduction: z.literal(true).optional(),
    opportunity: z
      .object({ id, kind: z.enum(["encounter", "routine"]), venueId: z.string().max(160), zoneId: id })
      .strict()
      .optional(),
    submissionId: id,
    operationId: id,
    capturedAt: at,
    acceptedAt: at,
    responseDigest: z.string().regex(/^[a-f0-9]{64}$/),
    admittedContinuityRevision: z.number().int().nonnegative().safe(),
    privateInput: z.string().max(4000),
    inputForReplyOnly: z.literal(true).optional(),
    actors: z.array(z.object({ id, incarnation: id, zoneId: id }).strict()).max(32),
    segments: z.array(z.unknown()).max(MAX_PASSAGE_SEGMENTS + 1),
    answers: z
      .array(z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]))
      .min(1)
      .max(MAX_PASSAGE_SEGMENTS)
      .optional(),
    attended: z.object({ actorId: id, booking: id }).strict().optional(),
    personalDecision: z
      .object({ actorId: id, choice: z.enum(personalChoices), lineId: id })
      .strict()
      .optional(),
    bedroomDisclosures: z
      .array(z.object({ lineId: id, venueId: id, zoneId: id, homeRevision: id.optional() }).strict())
      .min(1)
      .max(24)
      .optional(),
    arrangementDiscussions: z
      .array(z.object({ requestId: id, termsKey: z.string().regex(/^[a-f0-9]{64}$/), lineId: id }).strict())
      .min(1)
      .max(24)
      .optional(),
    grounding: z.array(continuityEvidenceSchema).max(1024),
    continuityVersionIds: ids,
    rejectedEffects: z
      .array(z.object({ id, reason: z.string().max(2000) }).strict())
      .min(1)
      .max(MAX_SCENE_REJECTIONS)
      .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length)
      .optional(),
    offered: z.array(z.object({ holder: continuityHolderSchema, ids }).strict()).max(32),
    commandReceipts: z
      .array(
        z
          .object({
            id,
            kind: z.enum([
              "access",
              "residence",
              "standing",
              "movement",
              "movement-request",
              "movement-agreement",
              "departure",
              "structure",
              "room",
              "room-reading",
              "discovery",
              "npc",
              "npc-introduction",
              "circumstance",
              "condition-repair",
              "initialization",
              "contact",
              "scene",
              "appointment",
              "meeting",
              "mail",
            ]),
            targetId: receiptTarget,
            revision: z.number().int().nonnegative().safe(),
            text: z.string().min(1).max(16000),
            witnesses: ids.max(32),
            reading: z.object({ versionId: id, lineId: id }).strict().optional(),
            observedBy: ids.max(32).optional(),
            endedContacts: ids.min(1).max(32).optional(),
            outing: z
              .object({ actors: ids.min(2).max(4), from: id, fromZone: id, venueId: id })
              .strict()
              .optional(),
            movementAgreement: z
              .object({
                actorId: id,
                incarnation: id,
                from: id,
                zoneId: id,
                agrees: z.boolean(),
                refusedAtAccessRevision: z.number().int().nonnegative().safe().optional(),
                segment: z
                  .number()
                  .int()
                  .min(0)
                  .max(MAX_PASSAGE_SEGMENTS - 1),
                trespass: z.literal(true).optional(),
                following: z.literal(true).optional(),
                outingVenue: id.optional(),
              })
              .strict()
              .optional(),
            movement: z
              .object({
                actorId: id,
                from: id,
                zoneId: id,
                segment: z.number().int().min(0).max(MAX_PASSAGE_SEGMENTS),
                path: ids.min(2).max(64),
                area: z.enum(["outside", "public", "shared", "private"]),
                privateOwnerId: z.string().max(160),
                trespass: z.enum(["permission-required", "outside-hours", "accompaniment-required"]).optional(),
              })
              .strict()
              .optional(),
            departure: z
              .object({
                actorId: id,
                from: id,
                segment: z
                  .number()
                  .int()
                  .min(0)
                  .max(MAX_PASSAGE_SEGMENTS - 1),
                path: ids.min(1).max(64),
              })
              .strict()
              .optional(),
            admission: z
              .object({
                npc: z.custom<NpcIdentity>((value) => {
                  try {
                    return memoryHash(readNpc(value)) === memoryHash(value);
                  } catch {
                    return false;
                  }
                }),
                zoneId: id,
                segment: z
                  .number()
                  .int()
                  .min(0)
                  .max(MAX_PASSAGE_SEGMENTS - 1),
                firstContact: z
                  .object({
                    operationId: id,
                    composition: z
                      .array(z.object({ kind: z.enum(["say", "do"]), end: z.number().int().positive() }).strict())
                      .min(1)
                      .max(MAX_SCENE_PARTS),
                    spoken: z.array(z.number().int().positive()).min(1).max(1024),
                    approach: z
                      .object({ start: z.number().int().nonnegative(), end: z.number().int().positive() })
                      .strict()
                      .optional(),
                  })
                  .strict()
                  .optional(),
              })
              .strict()
              .optional(),
            circumstance: z
              .object({ summary: z.string().min(1).max(1200), status: z.enum(["active", "resolved"]) })
              .strict()
              .optional(),
            conditionDamage: z
              .array(z.object({ conditionId: z.string().min(1).max(600), entries: repairRoots }).strict())
              .min(1)
              .max(4)
              .refine((links) => {
                const entries = links.flatMap((link) => link.entries);
                return (
                  new Set(links.map((link) => link.conditionId)).size === links.length &&
                  entries.length <= 4 &&
                  new Set(entries).size === entries.length
                );
              })
              .optional(),
            repairEntries: repairRoots.optional(),
            partialRepair: z.literal(true).optional(),
            mail: z
              .object({
                id: z.string().min(1).max(512),
                at,
                from: z.object({ id, incarnation: id }).strict(),
                to: z.object({ id, incarnation: id }).strict(),
                phase: z.enum(["written", "read"]),
                sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
                readingHash: z
                  .string()
                  .regex(/^[a-f0-9]{64}$/)
                  .optional(),
              })
              .strict()
              .optional(),
          })
          .strict(),
      )
      .max(MAX_NARRATION_COMMANDS),
    dependencies: z.record(z.string(), z.array(z.string().min(1).max(700))),
    room: continuityHolderSchema.optional(),
    holderDependencies: z.record(z.string(), z.record(z.string(), z.array(z.string().min(1).max(700)))).optional(),
    sceneDelta: z
      .object({
        expectedRevision: z.number().int().nonnegative().safe(),
        contactEndedIds: ids.max(32),
        closed: z.literal(true).optional(),
        trespassReactionId: z.string().regex(trespassReactionIdPattern).optional(),
        receiptIds: ids.max(MAX_NARRATION_COMMANDS),
      })
      .strict()
      .optional(),
  })
  .strict();
const validated = new WeakMap<object, string>();
const boundary = (text: string, offset: number) =>
  offset >= 0 &&
  offset <= text.length &&
  !(
    offset > 0 &&
    offset < text.length &&
    /[\uD800-\uDBFF]/u.test(text[offset - 1]) &&
    /[\uDC00-\uDFFF]/u.test(text[offset])
  );

export function readAcceptedEpisode(raw: unknown, seed: string): AcceptedEpisode {
  memoryRequire(typeof seed === "string" && seed.length > 0, "accepted episode needs its world identity");
  if (raw && typeof raw === "object" && validated.has(raw) && validated.get(raw) === seed)
    return raw as AcceptedEpisode;
  const value = episode.parse(raw) as AcceptedEpisode;
  memoryRequire(
    !value.rejectedEffects ||
      value.sceneId ||
      value.opportunity ||
      value.commandReceipts.some((receipt) => receipt.kind === "mail"),
    "rejected updates need their originating exchange",
  );
  memoryRequire(value.seed === seed && value.acceptedAt >= value.capturedAt, "invalid accepted episode world or time");
  const cast = new Map(value.actors.map((actor) => [actor.id, actor]));
  if (value.opportunity) {
    const source = value.opportunity;
    memoryRequire(
      !value.sceneId &&
        !value.privateInput &&
        (source.kind === "encounter" ||
          !value.commandReceipts.length ||
          (source.kind === "routine" &&
            source.venueId &&
            value.actors.length === 1 &&
            value.commandReceipts.every((r) => r.kind === "room-reading"))) &&
        value.commandReceipts.every(
          (receipt) =>
            ["access", "residence", "appointment", "room-reading"].includes(receipt.kind) ||
            (receipt.outing?.from === source.venueId && receipt.outing.fromZone === source.zoneId),
        ) &&
        value.actors.length > 0 &&
        value.actors.length <= 4 &&
        !cast.has("player") &&
        value.submissionId === source.id &&
        value.id === "resident-" + memoryHash([seed, source.id]).slice(0, 32) &&
        value.operationId === value.id &&
        value.actors.every((actor) => actor.zoneId === source.zoneId) &&
        value.segments.every((line) => line.zoneId === source.zoneId) &&
        (source.kind !== "encounter" || (value.actors.length >= 2 && !!source.venueId)) &&
        !!value.room === !!source.venueId &&
        (!value.room || (value.room.placeId === source.venueId && value.room.zoneId === source.zoneId)),
      "invalid native resident opportunity",
    );
  }
  const contextActors = episodeContextActors(value),
    referenceIds = new Set([...cast.keys(), ...contextActors.map((actor) => actor.id)]);
  memoryRequire(
    value.actors.length > 0 ||
      (!value.sceneId &&
        !value.privateInput &&
        !value.segments.length &&
        !value.offered.length &&
        value.commandReceipts.length > 0),
    "an unobserved native episode cannot invent Scene participation",
  );
  for (const receipt of value.commandReceipts) {
    memoryRequire((receipt.kind === "room-reading") === !!receipt.reading, "reading needs its physical source");
    if (receipt.reading) {
      const line = value.segments.find((row) => row.id === receipt.reading!.lineId);
      memoryRequire(
        value.room &&
          line?.kind === "narration" &&
          line.performedBy === receipt.targetId &&
          line.zoneId === value.room.zoneId &&
          receipt.witnesses.length === 1 &&
          receipt.witnesses[0] === receipt.targetId &&
          !receipt.observedBy?.length &&
          value.dependencies["native:" + receipt.id]?.includes(continuityVersionUnit(receipt.reading.versionId)),
        "written contents belong to their actual local reader",
      );
    }
    memoryRequire(
      receipt.targetId.length <= 160 ||
        (value.room && nativeReceiptSupportsRoom(receipt, value.room)) ||
        (receipt.id.startsWith("room-removed:") && removedEpisodeRoom(value)),
      "native receipt target exceeds its scope",
    );
    memoryRequire(
      receipt.witnesses.every((id) => cast.has(id)) &&
        (receipt.observedBy ?? []).every((id) => receipt.witnesses.includes(id)),
      "native observer was not an admitted witness",
    );
  }
  if (value.attended) {
    const { actorId } = value.attended;
    memoryRequire(
      value.sceneId &&
        actorId !== "player" &&
        cast.has(actorId) &&
        value.grounding.some(
          (proof) =>
            proof.kind === "speech" &&
            proof.actorId === "player" &&
            proof.perceptions.some((p) => p.actorId === actorId && p.channel === "words"),
        ),
      "A meeting needs the participant to hear the player",
    );
  }
  if (value.personalDecision) {
    const { actorId, lineId } = value.personalDecision;
    const line = value.segments.find((row) => row.id === lineId);
    memoryRequire(
      value.sceneId &&
        line &&
        line.delivery === "whisper" &&
        (line.targetId === actorId ||
          (line.kind === "whisper" && line.speakerId === actorId && line.targetId === "player")) &&
        actorId !== "player" &&
        cast.has(actorId) &&
        line.heardBy.length === 2 &&
        line.heardBy.includes(actorId) &&
        line.heardBy.includes("player"),
      "A private agreement needs both participants",
    );
  }
  for (const fact of value.bedroomDisclosures ?? []) {
    const line = value.segments.find((row) => row.id === fact.lineId);
    memoryRequire(
      value.sceneId &&
        line &&
        line.kind !== "narration" &&
        line.kind !== "side" &&
        line.speakerId !== "player" &&
        cast.has(line.speakerId) &&
        !line.contactHidden &&
        line.heardBy.includes("player") &&
        !line.soundOnly?.player &&
        value.bedroomDisclosures!.filter((row) => row.lineId === fact.lineId).length === 1,
      "bedroom disclosure needs the speaker's witnessed words",
    );
  }
  for (const mention of value.arrangementDiscussions ?? []) {
    const line = value.segments.find((row) => row.id === mention.lineId);
    memoryRequire(
      value.sceneId &&
        line &&
        (line.kind === "dialogue" || line.kind === "whisper") &&
        cast.has(line.speakerId) &&
        line.speakerId !== "player" &&
        line.heardBy.includes("player") &&
        !line.contactHidden &&
        !line.soundOnly?.player,
      "arrangement discussion needs the player's witnessed speech",
    );
  }
  memoryRequire(cast.size === value.actors.length, "duplicate episode actor");
  const sceneControl = (receipt: AcceptedEpisode["commandReceipts"][number]) =>
    (Boolean(value.sceneId) && !!receipt.outing) ||
    ["contact", "scene", "movement", "movement-agreement", "departure", "npc", "npc-introduction"].includes(
      receipt.kind,
    );
  for (const receipt of value.commandReceipts.filter((row) => row.outing)) {
    const outing = receipt.outing!;
    memoryRequire(
      receipt.kind === "meeting" &&
        receipt.targetId === outing.venueId &&
        outing.from !== outing.venueId &&
        new Set(outing.actors).size === outing.actors.length &&
        outing.actors.every((id) => id !== "player" && cast.has(id)) &&
        memoryHash(outing.actors.toSorted()) === memoryHash(receipt.witnesses.toSorted()),
      "group travel lost its participating residents or destination",
    );
  }
  if (value.sceneDelta) {
    const delta = value.sceneDelta;
    memoryRequire(
      value.sceneId &&
        (delta.trespassReactionId !== undefined
          ? delta.trespassReactionId === value.submissionId
          : delta.receiptIds.length > 0) &&
        delta.contactEndedIds.every((id) => cast.has(id)) &&
        delta.receiptIds.every((id) =>
          value.commandReceipts.some((receipt) => receipt.id === id && sceneControl(receipt)),
        ),
      "Scene transition lost its native receipt or actor",
    );
    memoryRequire(
      !delta.closed ||
        delta.receiptIds.some((id) =>
          value.commandReceipts.some(
            (receipt) =>
              receipt.id === id &&
              receipt.kind === "scene" &&
              receipt.targetId === value.sceneId &&
              receipt.witnesses.includes("player"),
          ),
        ),
      "Scene closure lost Player authority",
    );
    const controls = value.commandReceipts.filter(sceneControl);
    memoryRequire(
      memoryHash(delta.receiptIds.toSorted()) === memoryHash(controls.map((receipt) => receipt.id).toSorted()) &&
        controls.every((receipt) => receipt.revision === delta.expectedRevision),
      "Scene transition changed its native revision or receipt set",
    );
    const ended = [...new Set(controls.flatMap((receipt) => receipt.endedContacts ?? []))];
    memoryRequire(
      memoryHash(delta.contactEndedIds.toSorted()) === memoryHash(ended.toSorted()) &&
        Boolean(delta.closed) === controls.some((receipt) => receipt.kind === "scene"),
      "Scene transition changed its native result",
    );
  }
  memoryRequire(
    !value.commandReceipts.some(sceneControl) || value.sceneDelta,
    "Scene control receipt lost its retained transition",
  );
  for (const receipt of value.commandReceipts)
    memoryRequire(
      receipt.kind === "contact"
        ? receipt.endedContacts?.length &&
            receipt.endedContacts.every((id) => id !== "player" && cast.has(id)) &&
            (receipt.targetId === "player" ||
              (receipt.endedContacts.length === 1 && receipt.endedContacts[0] === receipt.targetId))
        : !receipt.endedContacts,
      "contact result changed its owning native command",
    );
  for (const receipt of value.commandReceipts) {
    const agreement = receipt.movementAgreement;
    memoryRequire(
      receipt.kind === "movement-agreement"
        ? agreement &&
            value.sceneDelta?.receiptIds.includes(receipt.id) &&
            agreement.actorId !== "player" &&
            receipt.targetId === agreement.zoneId &&
            receipt.witnesses.includes("player") &&
            receipt.witnesses.includes(agreement.actorId) &&
            value.actors.some((actor) => actor.id === agreement.actorId && actor.incarnation === agreement.incarnation)
        : !agreement,
      "movement agreement lost its deciding actor, witnesses or Scene transition",
    );
    memoryRequire(
      receipt.kind === "mail" ? receipt.mail : !receipt.mail,
      "mail proof changed its owning native outcome",
    );
    if (receipt.mail) assertMailReceipt(value, receipt);
    if (receipt.circumstance) {
      const meaning = JSON.parse(receipt.text);
      memoryRequire(
        receipt.kind === "circumstance" &&
          meaning?.situation?.summary === receipt.circumstance.summary &&
          meaning?.situation?.status === receipt.circumstance.status,
        "circumstance result changed its native meaning",
      );
    } else
      memoryRequire(!(value.sceneId && receipt.kind === "circumstance"), "Scene circumstance lost its native meaning");
    if (receipt.conditionDamage) {
      const proof = value.dependencies["native:" + receipt.id];
      const observed = value.grounding.find(
        (source) =>
          source.kind === "observation" &&
          continuitySourceUnit(source) === proof?.[0] &&
          source.perceptions.some((row) => row.actorId === "player" && row.channel === "sight"),
      );
      const conditions = receipt.circumstance && JSON.parse(receipt.text)?.conditions;
      memoryRequire(
        value.sceneId &&
          value.room &&
          receipt.kind === "circumstance" &&
          receipt.observedBy?.includes("player") &&
          receipt.witnesses.includes("player") &&
          proof?.length === 1 &&
          observed &&
          value.segments.some(
            (line) => line.id === observed.unitId && line.kind === "narration" && line.zoneId === value.room!.zoneId,
          ) &&
          Array.isArray(conditions) &&
          receipt.conditionDamage.every(({ conditionId }) => {
            const condition = conditions.find((row) => row?.id === conditionId);
            return (
              condition?.revision === 1 &&
              condition.restriction === "ordinary-use" &&
              condition.endsAt === null &&
              condition.clear === false
            );
          }),
        "Scene damage lost its local Player-seen condition proof",
      );
    }
    if (receipt.partialRepair)
      memoryRequire(
        receipt.kind === "condition-repair" && receipt.repairEntries?.length === 1,
        "incomplete repair must identify one changed part",
      );
    if (receipt.kind === "condition-repair") {
      const proof = value.dependencies["native:" + receipt.id];
      const observed = value.grounding.find(
        (source) =>
          source.kind === "observation" &&
          continuitySourceUnit(source) === proof?.[0] &&
          source.excerpt === receipt.text &&
          source.perceptions.some((row) => row.actorId === "player" && row.channel === "sight"),
      );
      memoryRequire(
        value.sceneId &&
          value.room &&
          receipt.repairEntries?.length &&
          receipt.revision > 1 &&
          receipt.observedBy?.includes("player") &&
          receipt.witnesses.includes("player") &&
          proof?.length === 1 &&
          observed &&
          value.segments.some(
            (line) => line.id === observed.unitId && line.kind === "narration" && line.zoneId === value.room!.zoneId,
          ),
        "condition repair lost its local Player-seen evidence",
      );
    } else memoryRequire(!receipt.repairEntries, "Room repair targets belong only to the native repair receipt");
    if (receipt.kind === "npc-introduction") {
      const units = value.dependencies["native:" + receipt.id] ?? [];
      memoryRequire(
        receipt.targetId.startsWith("npc:") &&
          cast.has(receipt.targetId) &&
          receipt.witnesses.includes("player") &&
          units.length === 1 &&
          value.grounding.some(
            (source) =>
              units.includes(continuitySourceUnit(source)) &&
              source.episodeId === value.id &&
              value.segments.some(
                (line) =>
                  line.id === source.unitId &&
                  line.heardBy.includes("player") &&
                  (witnessedNpcName(source, receipt.targetId, receipt.text) ||
                    (line.speakerId === receipt.targetId &&
                      line.name === receipt.text &&
                      !line.contactHidden &&
                      source.kind === "speech" &&
                      source.actorId === receipt.targetId &&
                      source.perceptions.some(({ actorId, channel }) => actorId === "player" && channel === "words"))),
              ),
          ),
        "NPC introduction lost its Player-heard name",
      );
    }
    const arrival = receipt.admission;
    const entryLine = arrival && value.segments[arrival.segment];
    memoryRequire(
      receipt.kind === "npc"
        ? arrival &&
            arrival.npc.id === receipt.targetId &&
            cast.has(arrival.npc.id) &&
            !arrival.npc.disabled &&
            cast.get(arrival.npc.id)?.zoneId === arrival.zoneId &&
            receipt.witnesses.includes("player") &&
            entryLine?.zoneId === arrival.zoneId &&
            entryLine.content === receipt.text &&
            (entryLine.kind === "narration"
              ? receipt.observedBy?.includes("player")
              : entryLine.speakerId === arrival.npc.id &&
                !entryLine.contactHidden &&
                !entryLine.viaDoorway &&
                entryLine.heardBy.includes("player") &&
                !receipt.observedBy?.length &&
                value.grounding.some(
                  (s) =>
                    s.kind === "speech" &&
                    s.actorId === arrival.npc.id &&
                    s.episodeId === value.id &&
                    s.unitId === entryLine.id &&
                    s.excerpt === entryLine.content &&
                    value.dependencies["native:" + receipt.id]?.length === 1 &&
                    value.dependencies["native:" + receipt.id][0] === continuitySourceUnit(s) &&
                    memoryHash(
                      firstSpeechArrivalWitnesses(s, arrival.npc.id, arrival.zoneId, arrival.segment).toSorted(),
                    ) === memoryHash(receipt.witnesses.toSorted()),
                ))
        : !arrival,
      "NPC admission changed its owning native command",
    );
    const move = receipt.movement;
    memoryRequire(
      receipt.kind === "movement"
        ? move &&
            cast.has(move.actorId) &&
            receipt.witnesses.includes(move.actorId) &&
            receipt.targetId === move.zoneId &&
            move.from !== move.zoneId &&
            move.path[0] === move.from &&
            move.path.at(-1) === move.zoneId &&
            value.segments[move.segment]?.kind === "narration"
        : !move,
      "movement result changed its owning native command",
    );
    const departure = receipt.departure;
    memoryRequire(
      receipt.kind === "departure"
        ? departure &&
            departure.actorId !== "player" &&
            cast.has(departure.actorId) &&
            receipt.targetId === departure.actorId &&
            receipt.witnesses.includes(departure.actorId) &&
            departure.path[0] === departure.from &&
            departure.path.at(-1) === "exterior" &&
            value.segments[departure.segment]?.kind === "narration"
        : !departure,
      "departure result changed its owning native command",
    );
  }
  const moves = value.commandReceipts
    .flatMap((receipt) =>
      receipt.movement
        ? [
            {
              actorId: receipt.movement.actorId,
              from: receipt.movement.from,
              zoneId: receipt.movement.zoneId,
              segment: receipt.movement.segment,
            },
          ]
        : receipt.departure
          ? [
              {
                actorId: receipt.departure.actorId,
                from: receipt.departure.from,
                zoneId: "",
                segment: receipt.departure.segment,
              },
            ]
          : [],
    )
    .toSorted((a, b) => a.segment - b.segment);
  const positions = new Map(value.actors.map((actor) => [actor.id, actor.zoneId]));
  for (const segment of [...new Set(moves.map((move) => move.segment))]) {
    const crossing = moves.filter((move) => move.segment === segment);
    memoryRequire(
      new Set(crossing.map((move) => move.actorId)).size === crossing.length &&
        crossing.every((move) => positions.get(move.actorId) === move.from),
      "movement changed its admitted prior position",
    );
    for (const move of crossing) positions.set(move.actorId, move.zoneId);
  }
  memoryRequire(
    new Set(value.offered.map((row) => row.holder.id)).size === value.offered.length &&
      value.offered.every(
        (row) => row.holder.kind === "actor" && cast.get(row.holder.id)?.incarnation === row.holder.incarnation,
      ),
    "initiative offer lacks its admitted actor",
  );
  const lines = readSceneLines(value.segments, new Set(value.actors.map((actor) => actor.id)));
  memoryRequire(memoryHash(lines) === memoryHash(value.segments), "invalid canonical episode segments");
  if (value.answers)
    memoryRequire(
      value.opportunity?.kind === "encounter" &&
        value.actors.length === 2 &&
        new Set(value.answers.map(([, reply]) => reply)).size === value.answers.length &&
        value.answers.every(([i, j]) => {
          const ask = lines[i],
            reply = lines[j];
          return (
            i < j &&
            ask?.kind === "dialogue" &&
            reply?.kind === "dialogue" &&
            ask.speakerId !== reply.speakerId &&
            ask.heardBy.includes(reply.speakerId) &&
            reply.heardBy.includes(ask.speakerId)
          );
        }),
      "Invalid meeting answer roles",
    );
  const units = new Map(value.segments.map((line) => [line.id, line]));
  memoryRequire(units.size === value.segments.length && !units.has("input"), "duplicate episode segment identity");
  for (const line of value.segments) {
    memoryRequire(
      ["narration", "dialogue", "side", "whisper"].includes(line.kind ?? "") &&
        line.content.length <= 2000 &&
        Number.isFinite(Date.parse(line.at)) &&
        new Set(line.heardBy).size === line.heardBy.length,
      "invalid accepted episode segment",
    );
    memoryRequire(
      line.role === "assistant" &&
        !Object.hasOwn(line, "speechSource") &&
        line.speakerId !== "player" &&
        (!line.speakerId || line.speakerId === "__venue_scene__" || cast.has(line.speakerId)),
      "episode cannot invent player speech or an actor",
    );
    memoryRequire(
      line.heardBy.every((id) => cast.has(id)) && (line.soundOnly?.characterIds ?? []).every((id) => cast.has(id)),
      "unknown episode witness",
    );
  }
  for (const source of value.grounding) {
    memoryRequire(source.seed === seed && source.episodeId === value.id, "episode source identity changed");
    memoryRequire(
      !source.actorId || (source.kind === "knowledge" ? referenceIds.has(source.actorId) : cast.has(source.actorId)),
      "unknown episode source actor",
    );
    memoryRequire(
      !source.positions || Object.keys(source.positions).every((id) => cast.has(id)),
      "unknown source position actor",
    );
    memoryRequire(
      source.perceptions.every((row) =>
        source.kind === "knowledge" ? referenceIds.has(row.actorId) : cast.has(row.actorId),
      ),
      "unknown episode source witness",
    );
    memoryRequire(source.kind !== "context" || !source.perceptions.length, "context cannot grant character perception");
    if (source.kind === "knowledge") {
      memoryRequire(
        source.actorId &&
          !source.range &&
          !source.act &&
          !source.committedReceiptId &&
          !source.positions &&
          !source.moment &&
          source.perceptions.every(
            (row) => row.actorId === source.actorId && row.channel === "private" && row.text === source.excerpt,
          ),
        "knowledge anchor cannot grant speech or another holder's knowledge",
      );
      continue;
    }
    if (source.kind === "private" || source.kind === "self")
      memoryRequire(
        source.actorId &&
          source.perceptions.every((row) => row.actorId === source.actorId && row.channel === "private"),
        "private episode source has a foreign audience",
      );
    if (source.kind === "self") {
      memoryRequire(
        source.actorId !== "player" && value.continuityVersionIds.includes(source.unitId),
        "self source lacks its retained version",
      );
      continue;
    }
    if (source.kind === "native") {
      const receipt = value.commandReceipts.find((row) => row.id === source.committedReceiptId);
      memoryRequire(
        receipt &&
          receipt.kind !== "mail" &&
          source.unitId === "native:" + receipt.id &&
          source.fingerprint === memoryHash(receipt) &&
          source.excerpt === receipt.text,
        "native source lacks its committed receipt",
      );
      memoryRequire(
        source.perceptions.every(
          (row) =>
            receipt.witnesses.includes(row.actorId) &&
            row.text === receipt.text &&
            row.channel !== "sound-only" &&
            (row.channel !== "sight" || receipt.observedBy?.includes(row.actorId)),
        ),
        "native source widened its committed witnesses",
      );
      memoryRequire(
        !source.actorId || receipt.witnesses.includes(source.actorId),
        "native source has a non-witness author",
      );
      memoryRequire(
        !source.act ||
          (sceneAppointmentOffer(source) &&
            receipt.kind === "appointment" &&
            receipt.targetId === source.actorId &&
            receipt.witnesses.length === 2 &&
            receipt.witnesses.includes("player")),
        "native records cannot answer offers",
      );
      continue;
    }
    if (source.kind === "written") {
      const receipt = value.commandReceipts.find((receipt) => receipt.id === source.committedReceiptId);
      memoryRequire(receipt?.mail, "written source lost its native letter");
      const canonical = mailEvidence(value.id, value.seed, receipt, source.act);
      memoryRequire(
        source.id === canonical.id &&
          source.unitId === canonical.unitId &&
          source.fingerprint === canonical.fingerprint &&
          source.actorId === canonical.actorId &&
          source.excerpt === canonical.excerpt &&
          !source.range &&
          !source.moment &&
          !source.positions &&
          source.perceptions.every((row) =>
            canonical.perceptions.some((prior) => memoryHash(prior) === memoryHash(row)),
          ),
        "written source changed its exact letter or readers",
      );
      continue;
    }
    if (!value.sceneId && source.kind === "context" && source.unitId.startsWith("authored:")) {
      memoryRequire(
        value.commandReceipts.length === 1 &&
          value.commandReceipts[0].kind === "initialization" &&
          source.unitId.endsWith(":" + source.fingerprint.slice(0, 16)) &&
          !source.actorId &&
          !source.perceptions.length &&
          !source.act &&
          !source.committedReceiptId &&
          source.range &&
          source.range.end - source.range.start === source.excerpt.length,
        "invalid authored preparation source",
      );
      continue;
    }
    const line = units.get(source.unitId),
      original = source.unitId === "input" ? value.privateInput : line;
    memoryRequire(
      source.seed === seed &&
        source.episodeId === value.id &&
        original !== undefined &&
        source.fingerprint === memoryHash(original),
      "episode source identity changed",
    );
    const prose = typeof original === "string" ? original : original.content;
    memoryRequire(
      source.range
        ? boundary(prose, source.range.start) &&
            boundary(prose, source.range.end) &&
            prose.slice(source.range.start, source.range.end) === source.excerpt
        : prose === source.excerpt,
      "episode source excerpt changed",
    );
    if (source.unitId === "input") {
      memoryRequire(
        source.actorId === "player" && source.range,
        "input source lacks its exact original range or author",
      );
      const channel = source.kind === "speech" ? "words" : source.kind === "observation" ? "sight" : "private";
      memoryRequire(
        source.perceptions.every((row) => row.text === source.excerpt && row.channel === channel),
        "input source projection changed its exact content or channel",
      );
    }
    if (line) {
      memoryRequire(!line.narratorOnly, "narrator impression cannot have witnessed evidence");
      if (source.kind === "observation" && source.actorId)
        memoryRequire(
          line.performedBy === source.actorId &&
            line.heardBy.includes(source.actorId) &&
            source.perceptions.some((p) => p.channel === "sight"),
          "observed action performer changed",
        );
      memoryRequire(
        source.kind !== "speech" || (line.kind !== "narration" && source.actorId === line.speakerId),
        "segment source speaker changed",
      );
      for (const perception of source.perceptions) {
        const sound = line.soundOnly;
        const full = line.heardBy.includes(perception.actorId) || line.speakerId === perception.actorId;
        memoryRequire(
          perception.channel === "sound-only"
            ? Boolean(
                sound &&
                (full ||
                  sound.characterIds.includes(perception.actorId) ||
                  (perception.actorId === "player" && sound.player)) &&
                perception.text === sound.text,
              )
            : full &&
                (perception.channel !== "words" || line.kind !== "narration") &&
                line.content.includes(perception.text),
          "episode grounding widened the routed perception",
        );
      }
    }
  }
  for (const admission of value.commandReceipts.flatMap((receipt) => (receipt.admission ? [receipt.admission] : []))) {
    const id = admission.npc.id,
      after = (moment: import("../models/continuity-model.js").ContinuityEvidence["moment"]) =>
        moment && (moment.index > admission.segment || (moment.index === admission.segment && moment.side === "after"));
    memoryRequire(
      value.segments
        .slice(0, admission.segment)
        .every(
          (line) =>
            line.speakerId !== id &&
            !line.heardBy.includes(id) &&
            !line.soundOnly?.characterIds.includes(id) &&
            !line.physicalIdsAfter?.includes(id) &&
            !line.staging?.some(
              (cue) => cue.characterId === id || (cue.look?.target === "villager" && cue.look.characterId === id),
            ),
        ),
      "NPC appeared before its admitted introduction",
    );
    const contact = admission.firstContact;
    const addressed = new Set<string>();
    if (contact) {
      memoryRequire(
        value.inputForReplyOnly &&
          admission.zoneId === cast.get("player")?.zoneId &&
          value.sceneId &&
          sceneEpisodeId(seed, value.sceneId, contact.operationId) === value.id &&
          admission.npc.source?.startsWith("scene:" + value.sceneId + ":" + contact.operationId + ":new:") &&
          validSceneComposition(value.privateInput, contact.composition),
        "invalid first-contact submission",
      );
      const spoken = sceneDraftSpeech(value.privateInput, contact.composition);
      if (contact.approach) {
        const heard = speechAfterApproach(value.privateInput, contact.composition, contact.approach);
        memoryRequire(
          heard.length === contact.spoken.length && heard.every((n, i) => contact.spoken[i] === n),
          "first contact lost its player-authored approach",
        );
      }
      for (const n of contact.spoken) {
        const span = spoken[n - 1];
        memoryRequire(span && !addressed.has(span.start + ":" + span.end), "invalid first-contact speech reference");
        addressed.add(span.start + ":" + span.end);
      }
    }
    const heardAtContact = new Set<string>();
    for (const source of value.grounding) {
      if (source.kind === "knowledge" || source.kind === "self" || source.kind === "native") continue;
      const range = source.range && source.range.start + ":" + source.range.end;
      const direct =
        range &&
        addressed.has(range) &&
        source.unitId === "input" &&
        source.kind === "speech" &&
        source.actorId === "player" &&
        source.moment?.index === 0 &&
        source.moment.side === "before" &&
        source.perceptions.some((p) => p.actorId === id && p.channel === "words");
      if (direct) heardAtContact.add(range);
      memoryRequire(
        (!source.positions?.[id] || after(source.moment)) &&
          ((source.actorId !== id && !source.perceptions.some((row) => row.actorId === id)) ||
            after(source.moment) ||
            direct),
        "NPC source precedes its admitted introduction",
      );
    }
    memoryRequire(heardAtContact.size === addressed.size, "first contact lost its addressed speech");
    for (const receipt of value.commandReceipts) {
      if (receipt.admission === admission || !receipt.witnesses.includes(id)) continue;
      const dependencies = value.dependencies["native:" + receipt.id] ?? [],
        proofs = value.grounding.filter((source) => dependencies.includes(continuitySourceUnit(source)));
      memoryRequire(
        proofs.length > 0 && proofs.every((source) => after(source.moment)),
        "NPC witnessed a native outcome before its introduction",
      );
    }
  }
  memoryRequire(
    new Set(value.commandReceipts.map((row) => row.id)).size === value.commandReceipts.length,
    "duplicate native receipt",
  );
  if (value.opportunity)
    for (const receipt of value.commandReceipts) {
      const units = new Set(value.dependencies["native:" + receipt.id] ?? []),
        proofs = value.grounding.filter((source) => units.has(continuitySourceUnit(source)));
      if (receipt.reading) {
        const [seen] = proofs;
        memoryRequire(
          units.size === 2 &&
            proofs.length === 1 &&
            seen?.kind === "observation" &&
            seen.unitId === receipt.reading.lineId &&
            seen.actorId === receipt.targetId &&
            seen.perceptions.some((person) => person.actorId === receipt.targetId && person.channel === "sight") &&
            value.grounding.some((source) => source.kind === "native" && source.committedReceiptId === receipt.id),
          "resident reading lost its own observed action",
        );
        continue;
      }
      memoryRequire(
        value.grounding.some((source) => source.kind === "native" && source.committedReceiptId === receipt.id) &&
          proofs.length > 0 &&
          units.size === proofs.length &&
          (receipt.outing
            ? proofs.length === receipt.outing.actors.length &&
              receipt.outing.actors.every((id) => proofs.some((source) => source.actorId === id))
            : new Set(proofs.map((source) => source.actorId)).size === 1) &&
          receipt.witnesses.includes(proofs[0].actorId ?? "") &&
          proofs.every(
            (source) =>
              source.episodeId === value.id &&
              source.kind === "speech" &&
              source.actorId &&
              cast.has(source.actorId) &&
              source.moment &&
              !source.range &&
              source.excerpt === value.segments.find((line) => line.id === source.unitId)?.content,
          ) &&
          receipt.witnesses.every((id) =>
            proofs.every(
              (source) =>
                source.actorId === id ||
                source.perceptions.some((row) => row.actorId === id && row.channel === "words"),
            ),
          ),
        "resident native outcome lost its complete current communication proof",
      );
    }
  const directWorld = value.commandReceipts.some(
    (receipt) => receipt.kind === "room" || (!value.sceneId && value.room && receipt.kind === "circumstance"),
  );
  if (directWorld) {
    const receipt = value.commandReceipts[0]!,
      source = value.grounding[0];
    memoryRequire(
      value.room &&
        !value.sceneId &&
        !value.opportunity &&
        !value.privateInput &&
        !value.actors.length &&
        !value.segments.length &&
        !value.offered.length &&
        !value.holderDependencies &&
        value.commandReceipts.length === 1 &&
        !receipt.witnesses.length &&
        (receipt.kind === "room"
          ? nativeReceiptSupportsRoom(receipt, value.room)
          : receipt.kind === "circumstance" && receipt.circumstance && !value.continuityVersionIds.length) &&
        value.grounding.length === 1 &&
        source?.kind === "native" &&
        source.committedReceiptId === receipt.id,
      "invalid standalone World Room receipt",
    );
  }
  const nativeRoomContext =
    !value.sceneId &&
    !value.privateInput &&
    !value.segments.length &&
    (directWorld ||
      (value.room && value.commandReceipts.some((receipt) => nativeReceiptSupportsRoom(receipt, value.room!))) ||
      (value.commandReceipts.length > 0 && value.commandReceipts.every((receipt) => receipt.kind === "mail")));
  memoryRequire(
    !value.room ||
      (value.room.kind === "room" &&
        (cast.get("player")?.zoneId === value.room.zoneId ||
          (!!value.opportunity &&
            value.opportunity.venueId === value.room.placeId &&
            value.opportunity.zoneId === value.room.zoneId) ||
          nativeRoomContext)),
    "invalid episode room scope",
  );
  const contextRooms = episodeContextRooms(value);
  const holderKeys = new Set([
    ...value.actors.map((actor) =>
      continuityHolderKey({ kind: "actor", id: actor.id, incarnation: actor.incarnation }),
    ),
    ...(value.room ? [continuityHolderKey(value.room)] : []),
    ...contextActors.map(continuityHolderKey),
    ...contextRooms.map(continuityHolderKey),
  ]);
  for (const [key, dependencies] of Object.entries(value.holderDependencies ?? {})) {
    memoryRequire(holderKeys.has(key), "unknown episode provenance holder");
    memoryRequire(!Object.hasOwn(dependencies, "input"), "authored input cannot depend on generated context");
    if (contextActors.some((actor) => continuityHolderKey(actor) === key)) {
      const generatedUnits = [
        ...value.segments.map((line) => line.id),
        ...value.commandReceipts
          .filter((receipt) => receipt.mail?.phase === "written" && receipt.mail.from.id !== "player")
          .map((receipt) => "mail:" + receipt.mail!.sourceHash),
      ];
      const contextualUnits = [...generatedUnits, ...value.continuityVersionIds.map((id) => "version:" + id)];
      memoryRequire(
        Object.keys(dependencies).length > 0 &&
          Object.entries(dependencies).every(
            ([unit, sources]) => contextualUnits.includes(unit) && sources.length > 0,
          ) &&
          generatedUnits.every((unit) => dependencies[unit]?.length),
        "private reference provenance must cover generated outputs only",
      );
    }
    if (contextRooms.some((room) => continuityHolderKey(room) === key)) {
      const generatedUnits = [
          ...value.segments.map((line) => line.id),
          ...value.commandReceipts
            .filter((receipt) => receipt.mail && receipt.mail.from.id !== "player")
            .map((receipt) => "mail:" + receipt.mail!.sourceHash),
        ],
        contextualUnits = [...generatedUnits, ...value.continuityVersionIds.map((id) => "version:" + id)];
      memoryRequire(
        Object.keys(dependencies).length > 0 &&
          Object.entries(dependencies).every(
            ([unit, sources]) => contextualUnits.includes(unit) && sources.length > 0,
          ) &&
          generatedUnits.every((unit) => dependencies[unit]?.length),
        "private room provenance must cover contextual generated units only",
      );
    }
  }
  for (const key of [
    Object.keys(value.dependencies),
    ...Object.values(value.holderDependencies ?? {}).map(Object.keys),
  ].flat())
    memoryRequire(
      key === "input" ||
        units.has(key) ||
        value.commandReceipts.some((receipt) => receipt.mail && key === "mail:" + receipt.mail.sourceHash) ||
        (key.startsWith("version:") && value.continuityVersionIds.includes(key.slice(8))) ||
        value.grounding.some((source) => source.kind !== "knowledge" && source.unitId === key),
      "unknown episode dependency unit",
    );
  const result = isImmutableMemoryValue(raw) ? (raw as AcceptedEpisode) : immutableMemoryValue(value);
  validated.set(result, seed);
  return result;
}

const validatedCollections = new WeakMap<object, string>();
export function readEpisodes(raw: unknown, seed: string): EpisodeCollection {
  if (raw && typeof raw === "object" && validatedCollections.get(raw) === seed) return raw as EpisodeCollection;
  const value = z
    .object({ format: z.literal(1), revision: z.number().int().nonnegative().safe(), records: z.array(z.unknown()) })
    .strict()
    .parse(raw);
  const records = value.records.map((row) => readAcceptedEpisode(row, seed));
  memoryRequire(
    new Set(records.map((row) => row.id)).size === records.length &&
      new Set(records.map((row) => row.operationId)).size === records.length,
    "duplicate accepted episode identity",
  );
  memoryRequire(value.revision === records.length, "episode append revision changed");
  episodeSourceGraph(records);
  assertMailHistory(records);
  const result = immutableMemoryValue({ format: 1 as const, revision: value.revision, records });
  validatedCollections.set(result, seed);
  return result;
}

export function episodeUnit(episode: AcceptedEpisode, unitId: string) {
  if (unitId.startsWith("version:") && episode.continuityVersionIds.includes(unitId.slice(8)))
    return continuityVersionUnit(unitId.slice(8));
  const original = unitId === "input" ? episode.privateInput : episode.segments.find((line) => line.id === unitId);
  const source = episode.grounding.find((source) => source.unitId === unitId) ?? episodeMailEvidence(episode, unitId);
  if (original === undefined && source) return continuitySourceUnit(source);
  memoryRequire(original !== undefined, "missing episode evidence unit");
  return JSON.stringify([episode.id, unitId, memoryHash(original)]);
}

/** Validate direct edges; reverse traversal avoids quadratic stored ancestry for long histories. */
const graphCache = new WeakMap<AcceptedEpisode[], Map<string, Map<string, Set<string>>>>();
export function episodeSourceGraph(records: AcceptedEpisode[], holder?: ContinuityHolder) {
  const scope = holder ? continuityHolderKey(holder) : "";
  const graphs = episodeSourceGraphs(records);
  return graphs.get(scope) ?? graphs.get("")!;
}

export function episodeSourceGraphs(records: AcceptedEpisode[]) {
  let graphs = graphCache.get(records);
  if (graphs) return graphs;
  const scopes = [...new Set(["", ...records.flatMap((row) => Object.keys(row.holderDependencies ?? {}))])];
  graphs = new Map();
  for (const scoped of scopes) graphs.set(scoped, buildEpisodeGraph(records, scoped));
  if (Object.isFrozen(records) && records.every(Object.isFrozen)) graphCache.set(records, graphs);
  return graphs;
}
function buildEpisodeGraph(records: AcceptedEpisode[], scope: string) {
  const nodes = new Map<string, { index: number; dependencies: string[] }>();
  const writtenLetters = new Map<string, string>();
  records.forEach((episode, index) => {
    const unitIds = new Set([
      "input",
      ...episode.segments.map((line) => line.id),
      ...episode.continuityVersionIds.map((id) => "version:" + id),
      ...episode.commandReceipts.flatMap((receipt) => (receipt.mail ? ["mail:" + receipt.mail.sourceHash] : [])),
      ...episode.grounding.filter((source) => source.kind !== "knowledge").map((source) => source.unitId),
    ]);
    for (const unitId of unitIds) {
      const key = episodeUnit(episode, unitId);
      memoryRequire(!nodes.has(key), "duplicate episode evidence unit");
      nodes.set(key, {
        index,
        dependencies: [
          ...(episode.dependencies[unitId] ?? []),
          ...(episode.holderDependencies?.[scope]?.[unitId] ?? []),
        ],
      });
    }
    for (const receipt of episode.commandReceipts) {
      if (!receipt.mail) continue;
      const { sourceHash, phase, from } = receipt.mail;
      const key = episodeUnit(episode, "mail:" + sourceHash);
      if (phase === "written") writtenLetters.set(sourceHash, key);
      else if (scope === continuityHolderKey({ kind: "actor", ...from }) && from.id !== "player") {
        // A reader's original playback stays intact. The writer's future recall
        // carries the ancestry of the same generated letter in both stages.
        const written = writtenLetters.get(sourceHash);
        if (written) nodes.get(key)!.dependencies.push(written);
      }
    }
    for (const source of episode.grounding)
      if (source.kind === "knowledge") {
        const version = continuityVersionUnit(source.unitId),
          key = continuitySourceUnit(source);
        if (!nodes.has(version)) nodes.set(version, { index: -1, dependencies: [] });
        if (!nodes.has(key)) nodes.set(key, { index, dependencies: [version] });
      } else if (source.kind === "self") {
        const node = nodes.get(continuitySourceUnit(source))!;
        node.dependencies = [...node.dependencies, continuityVersionUnit(source.unitId)];
      } else if (source.range) {
        const key = continuitySourceUnit(source),
          container = nodes.get(episodeUnit(episode, source.unitId))!;
        if (!nodes.has(key))
          nodes.set(key, {
            index,
            dependencies: [
              ...(episode.dependencies[source.unitId] ?? []),
              ...(episode.holderDependencies?.[scope]?.[source.unitId] ?? []),
            ],
          });
        if (container !== nodes.get(key) && !container.dependencies.includes(key))
          container.dependencies = [...container.dependencies, key];
      }
  });
  const resolved = new Set<string>(),
    visiting = new Set<string>(),
    reverse = new Map<string, Set<string>>();
  // Administrative versions belong to the common collection and have no producing Episode.
  for (const node of [...nodes.values()])
    for (const dependency of node.dependencies)
      if (!nodes.has(dependency) && /^\["version","continuity-version-[a-f0-9]{32}"\]$/u.test(dependency))
        nodes.set(dependency, { index: -1, dependencies: [] });
  function visit(key: string) {
    if (resolved.has(key)) return;
    const node = nodes.get(key);
    memoryRequire(node, "missing episode ancestry source");
    memoryRequire(!visiting.has(key), "cyclic episode source ancestry");
    visiting.add(key);
    for (const dependency of node.dependencies) {
      memoryRequire(
        nodes.has(dependency) && nodes.get(dependency)!.index <= node.index,
        "missing or future episode ancestry source",
      );
      const children = reverse.get(dependency) ?? new Set<string>();
      children.add(key);
      reverse.set(dependency, children);
      visit(dependency);
    }
    visiting.delete(key);
    resolved.add(key);
  }
  for (const key of nodes.keys()) visit(key);
  return reverse;
}
