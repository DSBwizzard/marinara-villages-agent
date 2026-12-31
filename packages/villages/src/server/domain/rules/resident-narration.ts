import { z } from "zod";
import { sceneMeeting, soloWishAt } from "./social-rules.js";
import type {
  ContinuityAdmission,
  ContinuityEvidence,
  ContinuityHolder,
  ContinuityTarget,
  ContinuityVersion,
} from "../models/continuity-model.js";
import type { AcceptedEpisode } from "../models/episode-model.js";
import type { ResidentNarration, ResidentNarrationCapture } from "../models/resident-narration.js";
import type { ResidentPlanningOpportunity, VillageState } from "../models/world.js";
import { episodeSourceGraph } from "../decoding/episode-codec.js";
import { continuityActor, relationshipActors } from "./continuity-actors.js";
import { RecallCapacityError, fitOptionalRecall } from "./recall-capacity.js";
import type { InvitationRecall } from "./episodes.js";
import { captureContinuityContext } from "./continuity-context.js";
import { episodeContextRooms, retainGeneratedVersionContext } from "./episode-sources.js";
import {
  checkReadingOrder,
  roomReadingReceipt,
  selectRoomContinuity,
  unreadRoomWriting,
} from "./continuity-retrieval.js";
import {
  applyContinuityWrite,
  RepeatedWish,
  actorContinuityEvidence,
  assertContinuityKnowledge,
  assertContinuityProvenance,
  continuityConstraints,
  continuityHolderKey,
  continuityProtectionFingerprint,
  continuityProtectionUnits,
  continuitySelfSource,
  acceptedVersionSources,
  continuitySourceUnit,
  continuityVersionUnit,
} from "./continuity.js";
import { assertContinuityRetention } from "./continuity-retention.js";
import { appendEpisode, protectedGenerationSources, recallEpisodeSpeech } from "./episodes.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import {
  readContinuityProposal,
  readNarrationEffectHeader,
  readNarrationReply,
  narrationSourceSchema,
  residentReflectionSchema,
} from "./narration-contract.js";
import { prepareContinuityKeep } from "./narration-keep.js";
import { bindNarrationSegment, bindNarrationReceipt, type NarrationCommunication } from "./narration-sources.js";
import { findLocation } from "./places.js";
import { structuralShape } from "./venue-structure.js";
import { selectSceneEffects, resolveNarrationEffects, type SceneEffectResult } from "./scene-acceptance.js";
import { findCardCharacter, planningPeople, tripParticipant, tripRevision, withVisitorPresence } from "./visitors.js";
import { villagePresence } from "./village-projections.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { VenueLine } from "../models/scene-model.js";
import { agendaBlocksFor, agendaTerms } from "./agenda-week.js";
import { assertCurrentOfferDecision } from "./agenda-overview.js";
import type { CapturedAgendaShape } from "./agenda-composition.js";
import { readResidentNarrationCapture } from "../decoding/resident-narration-codec.js";
import { residentTrip } from "./resident-trip.js";
import { narrationAccessScopes, applyNarrationAccess, assertNarrationDecision } from "./narration-access.js";
import { narrationResidenceContext, applyNarrationResidence } from "./narration-residence.js";
import { narrationAppointment } from "./narration-appointment.js";
import { capturedSceneCalendar } from "./scene-calendar.js";
import { readNarrationNativeCommand } from "./narration-command-contract.js";
import { ObsoleteBackgroundWork, RESIDENT_SOURCE_REQUIRED } from "./work-failure.js";

export class UnsubstantiatedEncounter extends Error {}

const id = z.string().min(1).max(160),
  label = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/);
// A private view can cite seven contributions plus the listener's own reaction.
export const maxPeerLines = 7;
const encounter = z
  .object({
    opportunityId: id,
    // Old envelopes sometimes repeat empty lists. Never discard a real
    // effect or run a command nested inside a transcript.
    commands: z.tuple([]).optional(),
    keep: z.tuple([]).optional(),
    requires: z.tuple([]).optional(),
    lines: z
      .array(
        z
          .object({
            id: label.optional(),
            kind: z.enum(["dialogue", "narration"]).optional(),
            speakerId: id.optional(),
            answerTo: label.optional().catch(undefined),
            actors: z
              .array(id)
              .min(1)
              .max(2)
              .refine((actors) => new Set(actors).size === actors.length)
              .optional(),
            read: id.optional(),
            text: z.string().min(1).max(600),
          })
          .strict()
          .transform((line) => {
            // Some replies repeat the sole performer's ID in both fields.
            // Preserve every conflicting attribution for strict rejection.
            if (line.kind === "narration" && line.actors?.length === 1 && line.speakerId === line.actors[0])
              delete line.speakerId;
            return line;
          }),
      )
      .min(1)
      .max(2 * maxPeerLines)
      // A short exchange can split into more than eight turns. Preserve every
      // line only within the original text budget and both listeners' evidence limits.
      .refine((lines) => {
        if (lines.length <= 8) return true;
        const speakers = new Map<string, number>();
        for (const l of lines) {
          // A witnessed action counts against the same evidence and text
          // limits as speech. Never promote a private update to playback.
          const performers = l.kind === "narration" ? l.actors : l.speakerId && [l.speakerId];
          if (!performers?.length || (l.kind === "narration" ? l.speakerId : l.actors)) return false;
          for (const performer of performers) speakers.set(performer, (speakers.get(performer) ?? 0) + 1);
        }
        return (
          speakers.size === 2 &&
          [...speakers.values()].every((n) => n <= maxPeerLines) &&
          lines.reduce((n, l) => n + l.text.length, 0) <= 8 * 600
        );
      }),
  })
  .strict()
  .transform(({ opportunityId, lines }) => ({ opportunityId, lines }));

const privatePerspective = z.object({
  id: label.optional(),
  class: z.literal("perspective"),
  current: z.boolean().optional(),
  about: z.array(id).max(8).optional(),
  relationship: z.literal(true).optional(),
  protection: z
    .object({ roots: z.array(id), disposition: z.enum(["clear", "conflict", "uncertain"]) })
    .strict()
    .optional(),
  text: z.string(),
});
const singleResident = z.union([z.tuple([id]), id.transform((value) => [value] as [string])]);
const witnessedReaction = privatePerspective
  .extend({
    class: z.literal("perspective").optional(),
    for: singleResident,
    owner: id.optional(),
    about: singleResident,
    source: z.union([z.array(label).min(1).max(maxPeerLines), label.transform((value) => [value])]),
    current: z.literal(true).optional(),
    independent: z.literal(true).optional(),
  })
  .strict()
  .refine((r) => (!r.owner || r.owner === r.for[0]) && r.for[0] !== r.about[0]);

// A model-supplied evidence label proves nothing. Reconstruct a shared
// observation solely from cited dialogue that every named participant heard.
const sharedObservation = z
  .object({
    id: label.optional(),
    for: z.array(id).min(2).max(4),
    about: z.array(id).max(4).optional(),
    class: z.literal("experience"),
    source: z.array(label).min(1).max(8),
    evidence: z.tuple([z.object({ kind: z.literal("native") }).strict()]),
    text: z.string(),
  })
  .strict();
const personalWish = {
  class: z.literal("desire"),
  for: singleResident,
  owner: id,
  protection: z.unknown().optional(),
  independent: z.literal(true).optional(),
};
const meetingWish = z
  .union([
    z
      .object({
        ...personalWish,
        needs: z.enum(["peer", "answer", "any", "personal"]).optional(),
        wishDeed: z.literal(true).optional(),
        requireHere: z.boolean().optional(),
        text: z.string().trim().min(1),
        replace: id.optional(),
        retire: z.literal("withdrawn").optional(),
        // Classify an incomplete private update as independent. The normal
        // continuity validator still requires evidence before any write.
        source: z.tuple([z.literal("self")]).optional(),
      })
      .strict()
      .refine((goal) => !goal.retire || !!goal.replace),
    z
      // Recognize a private update before validating the amount of evidence.
      // An unusable citation list leaves the Wish open without losing the meeting.
      .object({ ...personalWish, replace: id, retire: z.literal("fulfilled"), source: z.array(label).optional() })
      .strict(),
  ])
  .refine((w) => w.owner === w.for[0]);
const savedPrivatePerspective = z.union([
  privatePerspective
    .extend({
      for: id,
      self: z.literal(true),
      source: z
        .array(z.object({ segment: label }).strict())
        .min(1)
        .max(maxPeerLines),
    })
    .strict()
    .transform(({ for: owner, self: _self, ...row }) => ({ ...row, owner })),
  privatePerspective
    .extend({ for: z.tuple([id]), source: z.array(label).min(1).max(maxPeerLines) })
    .strict()
    .transform(({ for: [owner], ...row }) => ({ ...row, owner })),
]);
const output = z
  .object({
    encounter: encounter.optional(),
    reflection: residentReflectionSchema.optional(),
    keep: z.array(z.unknown()).max(32),
    requires: z.array(label).max(48),
    commands: z.array(z.unknown()).max(16).default([]),
  })
  .strict();
const localDate = (state: VillageState, at: string) =>
  new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);

function nativeFingerprint(
  state: VillageState,
  opportunity: ResidentPlanningOpportunity,
  capturedShape?: CapturedAgendaShape,
) {
  if (
    opportunity.kind === "activity" ||
    (opportunity.kind === "routine" &&
      !opportunity.id.startsWith("solo-wish-") &&
      !!opportunity.venueId &&
      opportunity.actorIds.length === 1)
  )
    return memoryHash([
      state.seed,
      state.setupAt,
      opportunity.actorIds.map((id) => {
        const resident = state.villagers.find((row) => row.characterId === id);
        return resident && [resident.incarnation, resident.cardSnapshot, resident.identityDescription];
      }),
    ]);
  const venue = findLocation(state, opportunity.venueId);
  return memoryHash({
    seed: state.seed,
    setupAt: state.setupAt,
    actors: opportunity.actorIds.map((id) => {
      const actor = findCardCharacter(state, id);
      return (
        actor && {
          id,
          incarnation: actor.incarnation,
          card: actor.cardSnapshot,
          identity: actor.identityDescription,
          ...("visitsEnabled" in actor ? { trip: tripRevision(actor) } : {}),
          routine: "agenda" in actor &&
            actor.agenda && {
              week: actor.agenda.week,
              profile: actor.agenda.routineProfile,
              influence: actor.agenda.scheduleInfluenceSnapshot,
              sourceDay: agendaTerms(
                agendaBlocksFor(actor.agenda, localDate(state, opportunity.endsAt), capturedShape),
              ),
            },
        }
      );
    }),
    venue: venue && {
      id: venue.id,
      form: venue.form,
      zones: venue.zones?.map(structuralShape),
      access: venue.access,
    },
    plans: state.residentPlans.plans.filter((plan) =>
      plan.actors.some((actor) => opportunity.actorIds.includes(actor.id)),
    ),
    narrative: state.narrative,
  });
}
const contextHolders = (capture: ResidentNarrationCapture): ContinuityHolder[] => [
  ...[...capture.context.actors, ...capture.context.references].map((actor) => ({ kind: "actor" as const, ...actor })),
  ...episodeContextRooms(
    { actors: capture.context.actors, room: capture.room?.holder },
    Object.keys(capture.context.provenance),
  ),
  ...(capture.room ? [capture.room.holder] : []),
];

/** A booking points to the owner's version even if others also know about it. */
export function meetingAimVersion(
  state: VillageState,
  plan: VillageState["residentPlans"]["plans"][number],
  id?: string,
) {
  if (!id || (plan.kind !== "meeting" && !plan.personal)) return;
  const record = state.continuity.records.find((r) => r.id === id);
  const owner = record?.owner;
  if (
    !owner ||
    !plan.actors.some((a) => a.id === owner.id && a.incarnation === owner.incarnation) ||
    !plan.actors.every((a) => continuityActor(state, a.id)?.incarnation === a.incarnation)
  )
    return;
  const head = record.heads[continuityHolderKey(owner)];
  const v = head?.current && state.continuity.versions.find((v) => v.id === head.versionId);
  if (!v || v.class !== "desire" || v.closed || v.parentId) return;
  return { v, owner };
}

function needsAnswer(v: ContinuityVersion) {
  return v.wishPartner === "personal" || (typeof v.wishPartner === "object" && v.wishPartner.answer);
}

// A private review cannot bypass a stale booking or settle another person's part.
export function personalMeetingAim(
  v: ContinuityVersion | undefined,
  bookedWish: string | undefined,
  peer: { id: string; incarnation: string },
  // Revalidating a saved menu can preserve its independent choice.
  // Settlement always requires the explicit answer condition.
  previouslyOffered = false,
) {
  const partner = v?.wishPartner;
  const isPeer = (a: { id: string; incarnation: string }) => a.id === peer.id && a.incarnation === peer.incarnation;
  return (
    !!v &&
    (partner === "personal"
      ? !v.about.length
      : typeof partner === "object" &&
        (partner.answer === true || previouslyOffered) &&
        isPeer(partner) &&
        v.about.every(isPeer)) &&
    !v.wishDeed &&
    v.rootId !== bookedWish &&
    !v.administrative
  );
}

export function bookedMeetingAim(state: VillageState, plan?: VillageState["residentPlans"]["plans"][number]) {
  if (!plan?.wishVersion) return;
  const aim = meetingAimVersion(state, plan, plan.wishId);
  if (!aim || aim.v.administrative || plan.wishVersion !== aim.v.id) return;
  const { v, owner } = aim;
  const peer = plan.actors.find((a) => a.id !== owner.id);
  if (v.about.some((person) => continuityActor(state, person.id)?.incarnation !== person.incarnation)) return;
  if (
    peer &&
    (!v.wishPartner ||
      v.wishPartner === "any" ||
      v.wishPartner === "personal" ||
      (peer.id === v.wishPartner.id && peer.incarnation === v.wishPartner.incarnation))
  )
    return plan.wishId;
}

// Use the same test when offering a choice and when settling it. The transcript
// establishes the roles. Only the owner judges whether it met this particular aim.
export function meetingProof(
  v: ContinuityVersion,
  booked: string | undefined,
  linked: string | undefined,
  owner: string,
  peer: { id: string; incarnation: string },
  event: AcceptedEpisode,
  basis: ContinuityEvidence,
  request?: ContinuityEvidence,
  admittedLink = false,
) {
  if (
    v.administrative ||
    (v.wishPlace &&
      (v.wishPlace.placeId !== event.opportunity?.venueId || v.wishPlace.zoneId !== event.opportunity?.zoneId)) ||
    v.at >= event.capturedAt ||
    (booked === v.rootId && linked !== booked)
  )
    return false;
  const index = event.segments.findIndex((l) => l.id === basis.unitId);
  const line = event.segments[index];
  if (!line || basis.episodeId !== event.id || line.content !== basis.excerpt || !line.heardBy.includes(owner))
    return false;
  if (needsAnswer(v)) {
    if (
      !request ||
      request.episodeId !== event.id ||
      request.kind !== "speech" ||
      request.actorId !== owner ||
      basis.kind !== "speech" ||
      basis.actorId !== peer.id ||
      line.speakerId !== peer.id ||
      line.kind !== "dialogue" ||
      (linked !== v.rootId && !personalMeetingAim(v, booked, peer))
    )
      return false;
    const i = event.segments.findIndex((l) => l.id === request.unitId);
    const question = event.segments[i];
    return (
      i >= 0 &&
      i < index &&
      question.kind === "dialogue" &&
      question.speakerId === owner &&
      question.content === request.excerpt &&
      question.heardBy.includes(peer.id) &&
      (admittedLink || !copiedReply(question.content, line.content))
    );
  }
  if (request) return false;
  if (
    basis.actorId === owner &&
    !v.wishPartner &&
    v.about.every((a) => a.id === peer.id && a.incarnation === peer.incarnation)
  ) {
    if (basis.kind === "observation") return line.kind === "narration" && line.performedBy === owner;
    return (
      !v.wishDeed &&
      basis.kind === "speech" &&
      line.kind === "dialogue" &&
      line.speakerId === owner &&
      line.heardBy.includes(peer.id)
    );
  }
  return (
    linked === v.rootId &&
    !v.wishDeed &&
    basis.actorId === peer.id &&
    basis.kind === "speech" &&
    line.kind === "dialogue" &&
    line.speakerId === peer.id
  );
}

// An exact replay of the asker's words supplies no independent contribution.
// Whether new words actually answer the request remains a private judgment.
function copiedReply(question: string, text: string) {
  const words = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const reply = words(text);
  return !reply || words(question) === reply;
}

/** One existing GM opportunity captures real attendance, complete local truth and bounded common recall. */
export function captureResidentNarration(
  state: VillageState,
  opportunity: ResidentPlanningOpportunity,
  historical = false,
  share?: number,
  participantsOnly = false,
  invitation?: InvitationRecall,
): ResidentNarrationCapture {
  if (share === undefined)
    return fitOptionalRecall((share) =>
      captureResidentNarration(state, opportunity, historical, share, participantsOnly, invitation),
    );
  memoryRequire(opportunity.kind !== "world", "resident narration cannot admit a world development opportunity");
  memoryRequire(
    opportunity.actorIds.length > 0 &&
      opportunity.actorIds.length <= 4 &&
      new Set(opportunity.actorIds).size === opportunity.actorIds.length &&
      !opportunity.actorIds.includes("player"),
    "invalid resident opportunity cast",
  );
  const at = opportunity.endsAt,
    date = localDate(state, at),
    actors = opportunity.actorIds.map((id) => {
      const actor = continuityActor(state, id);
      memoryRequire(
        actor &&
          (state.villagers.some((row) => row.characterId === id) || tripParticipant(state, date)?.characterId === id),
        "resident opportunity actor is unavailable",
      );
      return { id: actor.id, incarnation: actor.incarnation, zoneId: opportunity.zoneId || "native" };
    });
  if (opportunity.venueId) {
    const presence = withVisitorPresence(
      state,
      date,
      villagePresence(state, date.getHours() * 60 + date.getMinutes(), date),
    );
    memoryRequire(
      actors.every(
        (actor) =>
          presence.get(actor.id)?.id === opportunity.venueId && presence.get(actor.id)?.zoneId === opportunity.zoneId,
      ),
      "resident opportunity changed its native attendance",
    );
  }
  memoryRequire(
    opportunity.kind !== "encounter" || (actors.length >= 2 && !!opportunity.venueId && !!opportunity.zoneId),
    "encounter needs its actual shared Zone",
  );
  const soloVisit =
    !historical && opportunity.kind === "routine" && !!opportunity.venueId && opportunity.id.startsWith("solo-wish-");
  const soloWish = soloVisit
    ? state.residentPlans.plans.flatMap((p) => {
        const aim = soloWishAt(state, p, date);
        return aim?.id === opportunity.id &&
          p.venueId === opportunity.venueId &&
          p.zoneId === opportunity.zoneId &&
          p.actors[0].id === actors[0].id
          ? [aim.wishId]
          : [];
      })[0]
    : undefined;
  memoryRequire(!soloVisit || (soloWish && actors.length === 1), "solo outing no longer available");
  const soloDiscovery = !historical && opportunity.kind === "routine" && !!opportunity.venueId && !soloVisit;
  const identities = actors.map(({ id, incarnation }) => ({ id, incarnation }));
  const context: ResidentNarrationCapture["context"] = soloDiscovery
    ? {
        seed: state.seed,
        setupAt: state.setupAt,
        at,
        actors: identities,
        subjects: identities,
        references: [],
        continuityRevision: state.continuity.revision,
        supplied: [],
        protection: {},
        protectedRoots: [],
        historical: {},
        provenance: {},
        sourceActors: {},
        offered: [],
        prompt: { entries: [], history: { episodes: [] }, protections: [] },
      }
    : captureContinuityContext(
        state,
        historical || soloVisit || participantsOnly || opportunity.id.startsWith("initiative-")
          ? opportunity.actorIds
          : ["player", ...opportunity.actorIds],
        opportunity.facts.join(" "),
        at,
        opportunity.venueId ? { placeId: opportunity.venueId, zoneId: opportunity.zoneId! } : undefined,
        undefined,
        share,
        {
          requiredWishId: soloWish,
          wishId:
            soloWish ??
            bookedMeetingAim(
              state,
              state.residentPlans.plans.find((p) => p.id + "-encounter" === opportunity.id),
            ),
          sharedDialogue: participantsOnly,
          invitation:
            invitation ??
            (opportunity.id.startsWith("initiative-") && !historical
              ? { at, contacts: new Map(planningPeople(state, date).map((v) => [v.characterId, v.incarnation])) }
              : undefined),
        },
      );
  // Booking an activity does not disclose why the owner wants it. Each
  // holder has their own version. Require the complete same fitted text.
  if (opportunity.kind === "encounter") {
    for (const entry of context.prompt.entries) {
      if (entry.class === "motivation" || entry.parent) entry.privateOnly = true;
      if (entry.class !== "desire" || entry.privateOnly) continue;
      const record = state.continuity.records.find((r) => r.id === entry.id);
      const owner = record?.owner;
      const head = owner && record?.heads[continuityHolderKey(owner)];
      const version = head?.current && state.continuity.versions.find((v) => v.id === head.versionId);
      if (
        !participantsOnly ||
        !version ||
        needsAnswer(version) ||
        version.text !== entry.text ||
        !identities.every((a) =>
          context.prompt.entries.some(
            (e) => e.for === a.id && e.id === entry.id && e.current && !e.closed && e.text === version.text,
          ),
        )
      )
        entry.privateOnly = true;
    }
  }
  let room: ResidentNarrationCapture["room"];
  if (opportunity.venueId) {
    const venue = findLocation(state, opportunity.venueId),
      zone = venue?.zones?.find((row) => row.id === opportunity.zoneId);
    memoryRequire(zone, "resident opportunity Zone is unavailable");
    const holder = { kind: "room" as const, placeId: opportunity.venueId, zoneId: zone.id },
      writing = soloDiscovery && actors.length === 1 ? unreadRoomWriting(state, holder, actors[0], at) : undefined,
      soloEntry = writing?.id,
      selection =
        writing ??
        selectRoomContinuity(state, holder, at, {
          query: opportunity.facts.join(" "),
          bytes: 16000,
          requiredIds: [],
          wholeRoom: false,
        });
    memoryRequire(
      !soloDiscovery || (writing?.opportunityId === opportunity.id && soloEntry),
      "solo discovery lost its eligible writing",
    );
    room = {
      holder,
      ...(soloEntry ? { soloEntry } : {}),
      ...(soloWish ? { soloWish } : {}),
      supplied: selection.supplied,
      packet: selection.packet,
      protections: continuityConstraints(state.continuity, [holder]).filter(
        (root) => !soloEntry || root.id === soloEntry,
      ),
      fingerprint: continuityProtectionFingerprint(state.continuity, [holder], soloEntry),
      provenance: selection.supplied.map((target) =>
        continuityVersionUnit(
          state.continuity.records.find((row) => row.id === target.id)!.heads[continuityHolderKey(holder)].versionId,
        ),
      ),
    };
  }
  const capture: ResidentNarrationCapture = {
    format: 1,
    context,
    opportunity: { ...structuredClone(opportunity), kind: opportunity.kind },
    actors,
    nativeFingerprint: nativeFingerprint(state, opportunity),
    ...(!historical &&
      opportunity.kind === "encounter" && {
        outingVenues: state.venues
          .filter((place) => place.id !== opportunity.venueId && place.zones?.some((zone) => zone.kind === "exterior"))
          .map(({ id, name }) => ({ id, name })),
      }),
    protectionFingerprint: "",
    ...(historical ? { historical: true as const } : {}),
    calendar: capturedSceneCalendar({ startedAt: at }, state.timeZone),
    access: narrationAccessScopes(state, opportunity.actorIds),
    residence: narrationResidenceContext(state, opportunity.actorIds, at),
    ...(room ? { room } : {}),
  };
  capture.protectionFingerprint = continuityProtectionFingerprint(
    state.continuity,
    contextHolders(capture),
    capture.room?.soloEntry,
  );
  if (Buffer.byteLength(JSON.stringify(capture)) > 192000)
    throw new RecallCapacityError("Memory: required resident narration context does not fit before generation");
  return readResidentNarrationCapture(capture);
}

export function residentAuthorityMatches(state: VillageState, capture: ResidentNarrationCapture) {
  return (
    capture.nativeFingerprint === nativeFingerprint(state, capture.opportunity) ||
    capture.nativeFingerprint === nativeFingerprint(state, capture.opportunity, "original-starter") ||
    capture.nativeFingerprint === nativeFingerprint(state, capture.opportunity, "typed-fragments") ||
    capture.nativeFingerprint === nativeFingerprint(state, capture.opportunity, "untyped-joined")
  );
}

export function assertResidentNarrationCurrent(
  state: VillageState,
  capture: ResidentNarrationCapture,
  currentAt = capture.context.at,
) {
  memoryRequire(
    capture.format === 1 &&
      capture.context.seed === state.seed &&
      capture.context.setupAt === state.setupAt &&
      capture.opportunity.endsAt === capture.context.at,
    "resident narration world or source changed",
  );
  const requireCurrent = (valid: unknown, reason: string) => {
    if (
      !valid &&
      (capture.room?.soloEntry ||
        capture.room?.soloWish ||
        capture.actors.some((a) => state.visitors?.some((v) => v.characterId === a.id)))
    )
      throw new ObsoleteBackgroundWork(reason);
    memoryRequire(valid, reason);
  };
  requireCurrent(
    capture.context.actors.every((actor) => continuityActor(state, actor.id)?.incarnation === actor.incarnation),
    "resident narration context actor incarnation changed",
  );
  requireCurrent(residentAuthorityMatches(state, capture), "resident narration native authority changed");
  for (const actor of capture.actors) {
    if (state.visitors?.some((v) => v.characterId === actor.id))
      requireCurrent(
        tripParticipant(state, new Date(capture.context.at))?.characterId === actor.id,
        "Visitor trip changed",
      );
  }
  if (capture.opportunity.venueId) {
    const checkAt = capture.room?.soloEntry || capture.room?.soloWish ? currentAt : capture.context.at;
    const at = localDate(state, checkAt),
      presence = withVisitorPresence(state, at, villagePresence(state, at.getHours() * 60 + at.getMinutes(), at));
    if (capture.room?.soloWish)
      requireCurrent(
        state.residentPlans.plans.some(
          (p) =>
            soloWishAt(state, p, at)?.id === capture.opportunity.id &&
            p.wishId === capture.room?.soloWish &&
            p.venueId === capture.opportunity.venueId &&
            p.zoneId === capture.opportunity.zoneId &&
            p.actors[0].id === capture.actors[0].id,
        ) &&
          [...presence.values()].filter(
            (p) => p.id === capture.opportunity.venueId && (p.zoneId ?? "exterior") === capture.opportunity.zoneId,
          ).length === 1,
        "The private outing ended or changed.",
      );
    if (capture.room?.soloEntry)
      requireCurrent(
        [...presence.values()].filter(
          (place) =>
            place.id === capture.room!.holder.placeId && (place.zoneId ?? "exterior") === capture.room!.holder.zoneId,
        ).length === 1 &&
          unreadRoomWriting(state, capture.room.holder, capture.actors[0], checkAt)?.opportunityId ===
            capture.opportunity.id,
        "the solo discovery changed since admission",
      );
    requireCurrent(
      capture.actors.every(
        (actor) =>
          presence.get(actor.id)?.id === capture.opportunity.venueId && presence.get(actor.id)?.zoneId === actor.zoneId,
      ),
      "resident narration native attendance changed",
    );
  }
  requireCurrent(
    capture.protectionFingerprint ===
      continuityProtectionFingerprint(state.continuity, contextHolders(capture), capture.room?.soloEntry),
    "resident narration protection changed",
  );
  for (const target of capture.room?.supplied ?? []) {
    const current = state.continuity.records.find((row) => row.id === target.id);
    requireCurrent(
      current?.revision === target.recordRevision &&
        Object.entries(target.heads).every(([key, revision]) => current.heads[key]?.revision === revision),
      "resident narration room context changed",
    );
  }
}

/** Actual NPC fiction and its keeps publish once, without a fabricated Scene or another interpretation. */
export function acceptResidentNarration(
  state: VillageState,
  capture: ResidentNarrationCapture,
  raw: ResidentNarration,
  responseDigest: string,
  acceptedAt: string,
) {
  capture = readResidentNarrationCapture(capture);
  memoryRequire(capture.opportunity.kind !== "activity", "Activity follow-up only publishes personal mail");
  const episodeId = "resident-" + memoryHash([capture.context.seed, capture.opportunity.id]).slice(0, 32),
    digest = memoryHash([capture, raw, responseDigest]),
    prior = state.episodes.records.find((row) => row.id === episodeId);
  if (prior) {
    memoryRequire(prior.responseDigest === digest, "accepted resident narration identity reused");
    return {
      held: false as const,
      episode: prior,
      acceptedIds: [] as string[],
      rejected: prior.rejectedEffects ?? [],
      reusedWish: undefined,
      replayed: true,
    };
  }
  assertResidentNarrationCurrent(state, capture, acceptedAt);
  const selected = resolveNarrationEffects((excluded) => {
    const candidate = raw.commands?.length ? structuredClone(state) : { ...state };
    return {
      ...prepareResidentNarration(candidate, state, capture, raw, episodeId, digest, acceptedAt, excluded),
      candidate,
    };
  });
  if (!selected.result.held) Object.assign(state, selected.candidate);
  return selected.result;
}

function recoverPrivatePerspective(
  raw: unknown,
  capture: ResidentNarrationCapture,
  lines: VenueLine[],
  labels: Record<string, string>,
): unknown {
  const parsed = savedPrivatePerspective.safeParse(raw);
  if (!parsed.success) return raw;
  const { owner, source, ...perspective } = parsed.data;
  const zoneId = capture.opportunity.zoneId;
  const localActors = capture.actors.filter((actor) => actor.zoneId === zoneId).map((actor) => actor.id);
  if (!localActors.includes(owner)) return raw;
  const sources: z.infer<typeof narrationSourceSchema>[] = [];
  for (const citation of source) {
    const ref = typeof citation === "string" ? { segment: citation } : citation;
    const line = lines.find((line) => line.id === labels[ref.segment]);
    if (!line || line.zoneId !== zoneId || !line.heardBy.includes(owner)) return raw;
    if (line.kind === "narration") {
      // Performer metadata and captured positions ground sight without treating private prose as observable.
      if (!line.performedBy || !localActors.includes(line.performedBy) || line.narratorOnly) return raw;
      sources.push({ ...ref, perceive: { kind: "seen", by: [owner] } });
    } else sources.push({ ...ref, perceive: { kind: "words", by: [owner] } });
  }
  return { ...perspective, for: [owner], owner, source: [...sources, "self"] };
}

// Check the same transcript before a live reply becomes reusable and again when applying it.
// A shared moment is visible, but cannot stand in for either resident's individual deed.
export function validateEncounterTranscript(raw: unknown, capture: ResidentNarrationCapture) {
  readEncounterTranscript(encounter.parse(raw), capture);
}

function readEncounterTranscript(value: z.infer<typeof encounter>, capture: ResidentNarrationCapture) {
  const actorIds = capture.actors.map((actor) => actor.id);
  const { soloEntry, soloWish } = capture.room ?? {};
  memoryRequire(
    (capture.opportunity.kind === "encounter" || !!soloEntry || !!soloWish) &&
      value.opportunityId === capture.opportunity.id,
    "encounter changed its captured opportunity",
  );
  const segments = value.lines.map(({ read: _read, answerTo: _request, ...line }) => {
    return { ...line, kind: line.kind ?? "dialogue" };
  });
  const parsed = readNarrationReply({ segments }, actorIds);
  if (
    !soloEntry &&
    !soloWish &&
    !parsed.segments.some((line) => line.kind === "narration" && line.actors?.length === 1) &&
    new Set(parsed.segments.filter((line) => line.kind === "dialogue").map((line) => line.speakerId)).size < 2
  ) {
    throw new UnsubstantiatedEncounter("Memory: encounter needs a visible deed or two actual speakers");
  }
  for (const line of value.lines)
    if (line.read)
      memoryRequire(
        line.kind === "narration" && line.actors?.length === 1 && !capture.historical,
        "reading needs its local performer",
      );
  for (const line of parsed.segments)
    if (line.kind === "narration" && line.actors)
      memoryRequire(
        line.actors.every((id) => actorIds.includes(id)),
        "encounter performer was absent",
      );
  return parsed;
}

function prepareResidentNarration(
  state: VillageState,
  before: VillageState,
  capture: ResidentNarrationCapture,
  raw: ResidentNarration,
  episodeId: string,
  digest: string,
  acceptedAt: string,
  excluded: Map<string, string>,
) {
  const kind = capture.opportunity.kind;
  memoryRequire(kind !== "activity", "Activity follow-up only publishes personal mail");
  const soloEntry = capture.room?.soloEntry;
  const soloWish = capture.room?.soloWish;
  const { discovery, ...existing } = raw;
  memoryRequire(
    !discovery ||
      ((soloEntry || soloWish) &&
        (!discovery.read || soloEntry) &&
        (!discovery.fulfilled || soloWish) &&
        capture.actors.length === 1 &&
        !capture.historical),
    "solo discovery is unavailable",
  );
  if (soloEntry || soloWish)
    memoryRequire(
      !raw.encounter && !raw.reflection && !raw.keep.length && !raw.requires.length && !raw.commands?.length,
      "solo discovery requires its own action",
    );
  const value = output.parse(
    discovery
      ? {
          encounter: {
            opportunityId: capture.opportunity.id,
            lines: [
              {
                kind: "narration",
                id: "notice",
                actors: [capture.actors[0].id],
                text: discovery.visible,
                ...(discovery.read ? { read: soloEntry } : {}),
              },
            ],
          },
          keep: [
            {
              id: "observation",
              for: [capture.actors[0].id],
              class: "experience",
              source: [{ segment: "notice", perceive: { kind: "seen" } }],
            },
            ...(discovery.fulfilled && soloWish
              ? [
                  {
                    class: "desire",
                    owner: capture.actors[0].id,
                    for: [capture.actors[0].id],
                    replace: soloWish,
                    retire: "fulfilled",
                    source: ["notice"],
                  },
                ]
              : []),
          ],
          requires: ["observation"],
        }
      : existing,
  );
  memoryRequire(!(value.encounter && value.reflection), "choose an encounter or private reflection");
  const actorIds = capture.actors.map((actor) => actor.id),
    reflector = value.reflection?.actorId;
  if (reflector) memoryRequire(actorIds.includes(reflector), "private reflection actor was not offered");
  memoryRequire(
    value.encounter || value.reflection || (!value.keep.length && !value.requires.length && !value.commands.length),
    RESIDENT_SOURCE_REQUIRED,
  );
  const parsed = value.encounter
    ? readEncounterTranscript(value.encounter, capture)
    : value.reflection
      ? readNarrationReply(
          { segments: [{ id: "reflection", kind: "narration", text: value.reflection.text }] },
          actorIds,
        )
      : undefined;
  const lines: VenueLine[] = (parsed?.segments ?? []).map((line, index) => ({
      id: episodeId + ":line:" + index,
      role: "assistant",
      speakerId: line.kind === "dialogue" ? line.speakerId : "__venue_scene__",
      name: line.kind === "dialogue" ? line.speakerId : "Narration",
      content: line.text,
      ...(line.kind === "narration" && line.actors?.length === 1 ? { performedBy: line.actors[0] } : {}),
      kind: line.kind,
      at: capture.context.at,
      heardBy: reflector ? [reflector] : [...actorIds],
      zoneId: capture.opportunity.zoneId || "native",
      contactHidden: true,
    })),
    labels = Object.fromEntries((parsed?.segments ?? []).map((line, index) => [line.id, lines[index].id])),
    actors = capture.actors.map((actor) => ({ kind: "actor" as const, id: actor.id, incarnation: actor.incarnation })),
    holders = contextHolders(capture),
    provenance = {
      ...capture.context.provenance,
      ...(capture.room
        ? {
            [continuityHolderKey(capture.room.holder)]: [
              ...new Set([
                ...(capture.context.provenance[continuityHolderKey(capture.room.holder)] ?? []),
                ...capture.room.provenance,
              ]),
            ],
          }
        : {}),
    },
    inherited = protectedGenerationSources(state.continuity, state.episodes),
    inheritedRoom = protectedGenerationSources(state.continuity, state.episodes, "room"),
    blocked = Object.fromEntries(
      holders.map((holder) => [
        continuityHolderKey(holder),
        [
          ...(holder.kind === "actor" ? inherited : inheritedRoom),
          ...continuityProtectionUnits(state.continuity, holder, episodeSourceGraph(state.episodes.records, holder)),
        ],
      ]),
    );
  for (const holder of holders)
    assertContinuityProvenance(
      provenance[continuityHolderKey(holder)] ?? [],
      new Set(blocked[continuityHolderKey(holder)]),
    );
  const historical = Object.fromEntries(
      Object.entries(capture.context.historical).map(([ref, source]) => [
        ref,
        source.kind === "knowledge"
          ? { ...source, episodeId, id: "source-" + memoryHash([episodeId, source.fingerprint]).slice(0, 32) }
          : source,
      ]),
    ),
    targets = new Map<string, ContinuityTarget>();
  for (const target of [...capture.context.supplied, ...(capture.room?.supplied ?? [])]) {
    const before = targets.get(target.id);
    memoryRequire(!before || before.recordRevision === target.recordRevision, "conflicting resident fitted target");
    targets.set(target.id, { ...target, heads: { ...before?.heads, ...target.heads } });
  }
  const admission: ContinuityAdmission = {
    supportingNpcs: state.worldPlaces.npcs,
    seed: state.seed,
    episodeId,
    operationId: episodeId,
    at: capture.context.at,
    actors,
    relationshipActors: relationshipActors(state),
    subjects: capture.context.subjects,
    continuityRevision: capture.context.continuityRevision,
    sources: [],
    sourceActors: capture.context.sourceActors,
    supplied: [...targets.values()],
    protectedRoots: [
      ...new Set([...capture.context.protectedRoots, ...(capture.room?.protections.map((row) => row.id) ?? [])]),
    ],
    protectionFingerprint: capture.protectionFingerprint,
    blockedSources: blocked,
    provenance,
    ...(capture.room ? { room: capture.room.holder } : {}),
  };
  const fitted = Object.values(historical).filter((source) => source.kind === "knowledge");
  for (const source of fitted)
    assertContinuityKnowledge(
      state.continuity,
      source,
      holders.filter((holder) => holder.kind === "actor"),
      admission.continuityRevision!,
      admission.sourceActors,
    );
  const effects: SceneEffectResult[] = [],
    prepared = new Map<string, ReturnType<typeof prepareContinuityKeep>>(),
    receipts: Record<string, AcceptedEpisode["commandReceipts"][number]> = {},
    proofs: Record<string, ContinuityEvidence[]> = {},
    positions = () => Object.fromEntries(capture.actors.map((actor) => [actor.id, actor.zoneId])),
    communication: NarrationCommunication = { seed: state.seed, episodeId, input: "", actors, lines, positions },
    commandRows: {
      ordinal: number;
      segment: number;
      effect: SceneEffectResult;
      command: ReturnType<typeof readNarrationNativeCommand>;
    }[] = [];
  memoryRequire(
    !value.commands.some((row) => row && typeof row === "object" && "type" in row && row.type === "room.read"),
    "identify the reader on the local encounter action",
  );
  const readings =
    value.encounter?.lines.flatMap((line, index) => {
      if (!line.read) return [];
      const at = parsed!.segments[index].id;
      return [
        {
          id: "reading-" + index,
          type: "room.read",
          who: line.actors![0],
          entry: line.read,
          at,
          source: [{ segment: at, perceive: { kind: "seen" } }],
        },
      ];
    }) ?? [];
  for (const [ordinal, raw] of [...value.commands, ...readings].entries()) {
    let effect: SceneEffectResult;
    try {
      effect = readNarrationEffectHeader(raw, "command-" + ordinal);
      if (raw && typeof raw === "object" && "type" in raw && raw.type === "venue.trip") delete effect.independent;
    } catch (error) {
      effects.push({ id: "command-" + ordinal, requires: [], failure: String(error).slice(0, 2000) });
      continue;
    }
    effects.push(effect);
    try {
      memoryRequire(value.encounter, "native commands require an actual resident encounter");
      const command = readNarrationNativeCommand(raw),
        segment = lines.findIndex((line) => line.id === labels[command.at]);
      memoryRequire(segment >= 0, "resident native command needs its actual utterance label");
      memoryRequire(
        !capture.historical || command.type === "appointment",
        "past resident encounters cannot change current native mechanics",
      );
      if (excluded.has(effect.id)) {
        effect.failure = excluded.get(effect.id);
        continue;
      }
      commandRows.push({ ordinal, segment, effect, command });
    } catch (error) {
      effect.failure = String(error).slice(0, 2000);
    }
  }
  const accessBefore = narrationAccessScopes(before, actorIds);
  for (const { command, segment, effect } of commandRows.toSorted(
    (a, b) => a.segment - b.segment || a.ordinal - b.ordinal,
  )) {
    try {
      if (
        command.type !== "permission.grant" &&
        command.type !== "permission.revoke" &&
        command.type !== "access.decide" &&
        command.type !== "appointment" &&
        command.type !== "venue.trip" &&
        command.type !== "room.read" &&
        command.type !== "residence.request" &&
        command.type !== "residence.decide"
      )
        throw Error("That native operation requires a real Player Scene or its admitted authority.");
      const sources = command.source.map((raw) => {
        let ref = narrationSourceSchema.parse(raw);
        if (typeof ref === "string") {
          memoryRequire(
            ref !== "self" && !ref.startsWith("h:") && !ref.startsWith("native:"),
            "native resident decisions need complete current spoken segments",
          );
          ref = { segment: ref };
        }
        memoryRequire("segment" in ref, "native resident decisions need complete current spoken segments");
        return bindNarrationSegment(ref, {
          seed: state.seed,
          episodeId,
          actors,
          lines,
          labels,
          privateActorIds: actorIds,
          positions,
        });
      });
      memoryRequire(
        sources.every((source) => source.moment && source.moment.index <= segment) &&
          Math.max(...sources.map((source) => source.moment!.index)) === segment,
        "native decision must match its actual current utterance",
      );
      if (command.type !== "venue.trip" && command.type !== "room.read")
        assertNarrationDecision(state, command.by, communication, sources);
      const receiptId = "native-" + memoryHash([episodeId, effect.id]).slice(0, 40),
        readset = {
          source: { seed: state.seed, episodeId, actors },
          setupAt: capture.context.setupAt,
          capturedAt: capture.context.at,
          calendar: capture.calendar,
          access: capture.access,
          residence: capture.residence,
        },
        candidate = structuredClone(state);
      let receipt: AcceptedEpisode["commandReceipts"][number];
      if (command.type === "room.read") {
        const room = capture.room;
        memoryRequire(room && !capture.historical, "reading needs a current local opportunity");
        receipt = roomReadingReceipt(candidate, room.holder, room.supplied, {
          id: receiptId,
          reader: command.who,
          entry: command.entry,
          line: lines[segment],
          sources,
          at: acceptedAt,
        });
      } else if (command.type === "venue.trip") {
        memoryRequire(
          !capture.historical && segment === lines.length - 1 && !Object.values(receipts).some((row) => row.outing),
          "resident travel requires the end of the current encounter",
        );
        receipt = residentTrip(
          candidate,
          command,
          capture.opportunity.venueId,
          capture.opportunity.zoneId,
          capture.outingVenues?.map(({ id }) => id),
          communication,
          sources,
          receiptId,
          0,
          acceptedAt,
        );
      } else if (command.type === "appointment") {
        memoryRequire(command.when, "appointment needs its stated day");
        receipt = narrationAppointment(candidate, { ...command, when: command.when }, readset, sources, receiptId);
      } else if (command.type === "residence.request" || command.type === "residence.decide")
        receipt = applyNarrationResidence(
          candidate,
          before,
          command,
          readset,
          sources,
          receiptId,
          acceptedAt,
          effect.requires.flatMap((id) => (receipts[id] ? [receipts[id]] : [])),
        );
      else {
        const baseline = accessBefore.find((scope) => scope.venueId === command.venue);
        memoryRequire(baseline, "native access scope is missing");
        const decision =
          command.type === "access.decide"
            ? { type: command.type, by: command.by, venue: command.venue, zone: command.zone, ...command.decision }
            : command;
        receipt = applyNarrationAccess(
          candidate,
          decision,
          readset,
          communication,
          sources,
          baseline,
          receiptId,
          acceptedAt,
        );
      }
      Object.assign(state, candidate);
      receipts[effect.id] = receipt;
      proofs[effect.id] = sources;
    } catch (error) {
      effect.failure = String(error).slice(0, 2000);
    }
  }
  const provisional = effects
    .filter((effect) => receipts[effect.id])
    .map((effect) => ({ effect, sources: proofs[effect.id] }));
  for (const [ordinal, raw] of value.keep.entries()) {
    let row = raw;
    let needs: "peer" | "answer" | "any" | "personal" | undefined;
    let personal = false,
      privateReaction = false,
      requireHere = false;
    if (value.encounter) {
      const parsed = witnessedReaction.safeParse(raw);
      if (parsed.success) {
        const { owner: _owner, independent: _optional, ...note } = parsed.data;
        const reaction = {
          ...note,
          current: true,
          class: "perspective",
          relationship: true,
        };
        row = recoverPrivatePerspective(reaction, capture, lines, labels);
        personal = row !== reaction;
        privateReaction = personal;
        if (!personal) row = raw;
      } else {
        const shared = sharedObservation.safeParse(raw);
        const wish = meetingWish.safeParse(raw);
        if (wish.success && actorIds.includes(wish.data.owner)) {
          const goal = wish.data;
          if ("needs" in goal) {
            if (!goal.replace) needs = goal.needs;
            delete goal.needs;
          }
          if ("requireHere" in goal) {
            requireHere = goal.requireHere === true;
            delete goal.requireHere;
          }
          row =
            goal.retire === "fulfilled" && goal.source
              ? {
                  ...goal,
                  source: [
                    ...goal.source.map((segment) => ({
                      segment,
                      perceive: {
                        kind: lines.some((l) => l.id === labels[segment] && l.kind === "narration") ? "seen" : "words",
                        by: [goal.owner],
                      },
                    })),
                    "self",
                  ],
                }
              : goal;
          personal = true;
        } else if (shared.success) {
          const { evidence: _evidence, text: _summary, ...observed } = shared.data;
          memoryRequire(
            observed.for.every((who) => actorIds.includes(who)) &&
              observed.source.every((ref) =>
                lines.some(
                  (l) =>
                    l.id === labels[ref] &&
                    l.kind === "dialogue" &&
                    observed.for.every((who) => l.heardBy.includes(who)),
                ),
              ),
            "Shared observation requires witnessed speech",
          );
          row = observed;
        } else if (capture.historical) {
          row = recoverPrivatePerspective(raw, capture, lines, labels);
          personal = savedPrivatePerspective.safeParse(raw).success;
        }
      }
    }
    let header: ReturnType<typeof readNarrationEffectHeader>;
    try {
      header = readNarrationEffectHeader(row, "keep-" + ordinal);
    } catch (error) {
      effects.push({ id: "keep-" + ordinal, requires: [], failure: String(error).slice(0, 2000) });
      continue;
    }
    const effect: SceneEffectResult = { ...header, independent: personal ? true : header.independent };
    const prepare = (candidate: unknown) => {
      const proposal = readContinuityProposal(candidate, false, true);
      if (value.encounter)
        memoryRequire(
          !capture.context.prompt.entries.some(
            (entry) =>
              entry.privateOnly &&
              ((entry.id === proposal.replace &&
                entry.for === proposal.owner &&
                !(entry.outcomeOnly && proposal.retire === "fulfilled")) ||
                entry.id === proposal.parent ||
                proposal.source.some((ref) => ref === entry.source)),
          ),
          "A private Wish is unavailable in this encounter",
        );
      // A replacement can inherit its class and owner even when both are
      // omitted. Classify the fitted root before checking the proposed holder.
      const wishes = proposal.replace
        ? capture.context.prompt.entries.filter((entry) => entry.id === proposal.replace && entry.class === "desire")
        : [];
      if (value.encounter && proposal.replace && (proposal.class === "desire" || wishes.length)) {
        memoryRequire(
          ((soloWish === proposal.replace && proposal.retire === "fulfilled") ||
            bookedMeetingAim(
              state,
              state.residentPlans.plans.find((p) => p.id + "-encounter" === capture.opportunity.id),
            ) === proposal.replace ||
            (proposal.retire === "fulfilled" && wishes.some((w) => w.outcomeOnly && w.for === proposal.owner))) &&
            wishes.some(
              (target) =>
                target.for === proposal.owner &&
                target.owner === proposal.owner &&
                target.current === true &&
                !target.closed &&
                !target.parent &&
                !target.pastOwner,
            ) &&
            Array.isArray(proposal.for) &&
            proposal.for.length === 1 &&
            proposal.for[0] === proposal.owner &&
            actorIds.includes(proposal.owner!) &&
            !capture.context.protectedRoots.includes(proposal.replace),
          "Only the owner can change their fitted active Wish",
        );
      }
      if (proposal.retire === "fulfilled" && (proposal.class === "desire" || wishes.length)) {
        const target = wishes.find((entry) => entry.for === proposal.owner);
        const contributions = proposal.source.filter((ref) => typeof ref === "object" && "segment" in ref);
        memoryRequire(
          (value.encounter || reflector) &&
            target &&
            target.class === "desire" &&
            target.current === true &&
            !target.parent &&
            !target.closed &&
            !target.pastOwner &&
            !target.pastSubjects &&
            target.owner === proposal.owner &&
            Array.isArray(proposal.for) &&
            proposal.for.length === 1 &&
            proposal.for[0] === proposal.owner &&
            (reflector
              ? reflector === proposal.owner && !target.privateOnly
              : contributions.length >= 1 &&
                contributions.length <= 2 &&
                contributions.length + (personal ? 1 : 0) === proposal.source.length),
          "A Wish needs its owner's current aim and a witnessed contribution",
        );
      }
      memoryRequire(
        !reflector || (Array.isArray(proposal.for) && proposal.for.every((id) => id === reflector)),
        "private reflection may retain only its actual owner",
      );
      // A later judgment must still bind the complete contribution to the
      // original meeting. A private interpretation is never itself proof.
      let reconsideredSpeechId: string | undefined;
      let reviewedWishPlace: ContinuityAdmission["reviewedWishPlace"];
      if (reflector && (proposal.relationship || proposal.retire === "fulfilled")) {
        const refs = proposal.source.slice(0, -1);
        const proof = refs.map((ref) => (typeof ref === "string" ? historical[ref] : undefined));
        const line = proof.at(-1);
        const past = line && state.episodes.records.find((e) => e.id === line.episodeId);
        memoryRequire(
          capture.opportunity.id.startsWith("initiative-") &&
            !capture.historical &&
            capture.actors.length === 1 &&
            proposal.owner === reflector &&
            !admission.protectedRoots.length &&
            proposal.source.at(-1) === "self" &&
            refs.length >= 1 &&
            refs.length <= 2 &&
            line &&
            past &&
            (past.opportunity?.kind === "encounter" || (!!past.sceneId && !proposal.relationship)) &&
            past.capturedAt < capture.context.at &&
            proof.every((source) => {
              if (
                !source ||
                source.episodeId !== past.id ||
                (source.kind !== "speech" && source.kind !== "observation")
              )
                return false;
              const original = past.grounding.find((s) => s.id === source.id);
              const recalled = original
                ? actorContinuityEvidence(original, reflector)
                : recallEpisodeSpeech(
                    past,
                    source.unitId,
                    state.continuity,
                    continuityActor(state, reflector)!,
                    state.episodes,
                  );
              return (
                recalled?.id === source.id &&
                recalled.kind === source.kind &&
                recalled.fingerprint === source.fingerprint &&
                recalled.actorId === source.actorId &&
                recalled.excerpt === source.excerpt &&
                recalled.perceptions.some(
                  (p) => p.actorId === reflector && p.channel === (source.kind === "speech" ? "words" : "sight"),
                )
              );
            }),
          "A second look requires the listener's own witnessed conversation",
        );
        if (proposal.relationship) {
          memoryRequire(refs.length === 1 && line.kind === "speech", "A relationship requires a heard statement");
          reconsideredSpeechId = line.id;
        } else {
          const plan = state.residentPlans.plans.find(
            (p) =>
              p.status === "completed" &&
              p.kind === "meeting" &&
              (p.id + "-encounter" === past.opportunity?.id ||
                (!!past.sceneId && sceneMeeting(state, p, new Set([past.id]))?.id === past.id)) &&
              p.actors.some((a) => a.id === reflector) &&
              p.actors.every((a) => past.actors.some((b) => a.id === b.id && a.incarnation === b.incarnation)),
          );
          const aim = plan && meetingAimVersion(state, plan, proposal.replace);
          const peer = plan?.actors.find((a) => a.id !== reflector);
          memoryRequire(
            plan &&
              peer &&
              aim?.owner.id === reflector &&
              wishes.some((w) => w.wishUpdatedAt === aim.v.at) &&
              meetingProof(
                aim.v,
                plan.wishId,
                bookedMeetingAim(state, plan),
                reflector,
                peer,
                past,
                line,
                proof.at(-2),
              ),
            "This meeting did not establish the required contribution",
          );
          if (aim.v.wishPlace && past.opportunity)
            reviewedWishPlace = {
              episodeId: past.id,
              placeId: past.opportunity.venueId,
              zoneId: past.opportunity.zoneId,
            };
        }
      }
      const preparedKeep = prepareContinuityKeep(
        candidate,
        ordinal,
        state.continuity,
        reconsideredSpeechId
          ? { ...admission, reconsideredSpeechId }
          : reviewedWishPlace
            ? { ...admission, reviewedWishPlace }
            : admission,
        {
          seed: state.seed,
          episodeId,
          operationId: episodeId,
          actors,
          subjects: admission.subjects,
          exactObservedMemory: true,
          reviewedWish: !!reflector && proposal.retire === "fulfilled",
          privateReaction,
          bindSource(raw, owner) {
            const ref = narrationSourceSchema.parse(raw);
            if (typeof ref === "string" && ref.startsWith("native:")) {
              const receipt = receipts[ref.slice(7)];
              memoryRequire(receipt, "native resident source was not validated");
              return bindNarrationReceipt(receipt, communication, owner);
            }
            if (ref === "self") {
              memoryRequire(
                owner.holder.kind === "actor" &&
                  actorIds.includes(owner.holder.id) &&
                  (!reflector || owner.holder.id === reflector),
                "resident self belongs only to its portrayed actor",
              );
              return continuitySelfSource({ seed: state.seed, episodeId, operationId: episodeId }, owner);
            }
            if (typeof ref === "string" && ref.startsWith("h:")) {
              memoryRequire(Object.hasOwn(historical, ref), "resident historical source was not fitted");
              return structuredClone(historical[ref]);
            }
            memoryRequire(
              typeof ref === "string" || "segment" in ref,
              "resident narration cannot invent player input evidence",
            );
            // Older resident prompts gave this literal source for the one private reflection.
            const label = reflector && ref === "segment:reflection" ? "reflection" : ref;
            let segmentRef = typeof label === "string" ? { segment: label } : label;
            if (reflector) {
              memoryRequire(
                !segmentRef.act &&
                  (!segmentRef.perceive ||
                    (segmentRef.perceive.kind === "private" &&
                      segmentRef.perceive.by.length === 1 &&
                      segmentRef.perceive.by[0] === reflector)),
                "reflection cannot establish an external observation or decision",
              );
              segmentRef = { ...segmentRef, perceive: { kind: "private", by: [reflector] } };
            }
            return bindNarrationSegment(
              segmentRef,
              {
                seed: state.seed,
                episodeId,
                actors,
                room: capture.room?.holder,
                privateActorIds: reflector ? [reflector] : actorIds,
                lines,
                labels,
                positions: () => Object.fromEntries(capture.actors.map((actor) => [actor.id, actor.zoneId])),
              },
              owner,
            );
          },
        },
      );
      if (needs) {
        const peer = capture.actors.find((a) => a.id !== proposal.owner);
        if (peer && capture.actors.length === 2)
          preparedKeep.write.wishPartner =
            needs === "peer" || needs === "answer"
              ? { id: peer.id, incarnation: peer.incarnation, ...(needs === "answer" && { answer: true }) }
              : needs;
      }
      if (requireHere) {
        memoryRequire(
          !proposal.replace && capture.room && proposal.class === "desire",
          "Only a new Wish can name this Zone",
        );
        preparedKeep.write.wishPlace = { placeId: capture.room.holder.placeId, zoneId: capture.room.holder.zoneId };
      }
      return preparedKeep;
    };
    try {
      const keep = prepare(row);
      effect.requires = [
        ...new Set([
          ...effect.requires,
          ...keep.sources
            .filter((source) => source.kind === "native" && source.episodeId === episodeId)
            .map((source) => {
              const id = Object.keys(receipts).find((id) => receipts[id].id === source.committedReceiptId);
              memoryRequire(id, "continuity cited an unvalidated resident native effect");
              return id;
            }),
        ]),
      ];
      prepared.set(header.id, keep);
    } catch (error) {
      effect.failure = error instanceof Error ? error.message.slice(0, 2000) : String(error).slice(0, 2000);
    }
    effects.push(effect);
  }
  let reusedWish: string | undefined;
  let continuity = state.continuity,
    selection: ReturnType<typeof selectSceneEffects>;
  for (;;) {
    selection = selectSceneEffects(effects, value.requires);
    if (selection.held)
      return { result: { ...selection, episode: undefined, replayed: false, reusedWish: undefined }, provisional };
    continuity = state.continuity;
    reusedWish = undefined;
    let failed = false;
    for (const id of selection.acceptedIds) {
      const keep = prepared.get(id);
      try {
        if (keep) {
          // As with an explicit pursuit, the current choice takes priority
          // over an optional review that would close its own aim.
          memoryRequire(
            !reusedWish || keep.write.target?.id !== reusedWish || !keep.write.retire,
            "A continuing Wish cannot close in the same review",
          );
          assertCurrentOfferDecision(state, keep.write, capture.context.at);
          continuity = applyContinuityWrite(continuity, keep.write, keep.admission);
        }
        const receipt = receipts[id];
        if (receipt?.reading)
          checkReadingOrder(
            state.continuity,
            receipt.reading,
            lines,
            selection.acceptedIds.flatMap((key) => {
              const update = prepared.get(key);
              return update?.roomOutcome ? [{ target: update.write.target, moment: update.roomOutcome.moment }] : [];
            }),
          );
        if (receipt && (receipt.outing || receipt.reading || receipt.kind === "access") && receipt.witnesses.length) {
          const evidence = bindNarrationReceipt(receipt, communication);
          continuity = applyContinuityWrite(
            continuity,
            {
              id: "native-" + memoryHash(id).slice(0, 32),
              holders: actors.filter((actor) => receipt.witnesses.includes(actor.id)),
              class: receipt.reading ? "information" : "experience",
              current: false,
              text: receipt.text,
              sourceIds: [evidence.id],
            },
            { ...admission, protectedRoots: [], sources: [evidence], supplied: [] },
          );
        }
      } catch (error) {
        // A personal decision may propose the same Wish again. Preserve
        // the decision without rewriting the original or guessing a link.
        if (
          error instanceof RepeatedWish &&
          reflector &&
          !value.encounter &&
          !keep?.write.target &&
          keep?.write.owner?.id === reflector &&
          keep.write.holders.length === 1
        ) {
          reusedWish = error.existingId;
          continue;
        }
        effects.find((row) => row.id === id)!.failure = String(error).slice(0, 2000);
        failed = true;
      }
    }
    if (!failed) break;
  }
  const versions = continuity.versions.slice(state.continuity.versions.length),
    grounding = new Map<string, ContinuityEvidence>(),
    holderDependencies: NonNullable<AcceptedEpisode["holderDependencies"]> = {};
  // Preserve a visible performance even when nobody keeps a Perspective.
  if (
    capture.opportunity.kind === "encounter" &&
    actorIds.length === 2 &&
    state.residentPlans.plans.some((p) => p.kind === "meeting" && p.id + "-encounter" === capture.opportunity.id)
  )
    for (const [i, line] of lines.entries())
      if (line.performedBy) {
        const deed = bindNarrationSegment(
          { segment: parsed!.segments[i].id, perceive: { kind: "seen", by: [line.performedBy] } },
          {
            seed: state.seed,
            episodeId,
            actors,
            privateActorIds: actorIds,
            lines,
            labels,
            positions,
            room: capture.room?.holder,
          },
        );
        grounding.set(deed.id, deed);
      }
  if (reflector) {
    const source = bindNarrationSegment(
      { segment: "reflection", perceive: { kind: "private", by: [reflector] } },
      {
        seed: state.seed,
        episodeId,
        actors,
        privateActorIds: [reflector],
        lines,
        labels,
        room: capture.room?.holder,
        positions: () => Object.fromEntries(capture.actors.map((actor) => [actor.id, actor.zoneId])),
      },
    );
    grounding.set(source.id, source);
  }
  for (const source of [
    ...fitted,
    ...selection.acceptedIds.flatMap((id) => [
      ...(prepared.get(id)?.sources ?? []),
      ...(proofs[id] ?? []),
      ...(receipts[id] ? [bindNarrationReceipt(receipts[id], communication)] : []),
    ]),
  ].filter((source) => source.episodeId === episodeId)) {
    const before = grounding.get(source.id);
    memoryRequire(!before || memoryHash(before) === memoryHash(source), "conflicting resident source identity");
    grounding.set(source.id, source);
  }
  for (const holder of holders) {
    const key = continuityHolderKey(holder),
      units = provenance[key] ?? [];
    if (
      lines.length &&
      (units.length || actors.some((actor) => continuityHolderKey(actor) === key) || holder.kind === "room")
    )
      holderDependencies[key] = Object.fromEntries(lines.map((line) => [line.id, [...units]]));
  }
  retainGeneratedVersionContext(holderDependencies, versions, provenance);
  for (const version of versions) {
    const record = continuity.records.find((record) => record.id === version.rootId)!;
    for (const head of Object.values(record.heads).filter((head) => head.versionId === version.id)) {
      const key = continuityHolderKey(head.holder);
      (holderDependencies[key] ??= {})["version:" + version.id] = [
        ...new Set([
          ...(provenance[key] ?? []),
          ...version.sources.filter((source) => source.kind !== "self").map(continuitySourceUnit),
        ]),
      ];
    }
  }
  // Capture roles without showing the storyteller a private outcome to pursue.
  // Resolve local labels once. Invalid optional links never discard dialogue.
  const answers =
    actorIds.length === 2 && capture.opportunity.kind === "encounter"
      ? value.encounter?.lines.flatMap(({ answerTo }, j) => {
          if (!answerTo || lines[j].kind !== "dialogue") return [];
          const i = parsed!.segments.findIndex((l) => l.id === answerTo);
          return i >= 0 && i < j && lines[i].kind === "dialogue" && lines[i].speakerId !== lines[j].speakerId
            ? [[i, j] as [number, number]]
            : [];
        })
      : undefined;
  const episode: AcceptedEpisode = {
    ...(selection.rejected.length ? { rejectedEffects: selection.rejected } : {}),
    format: 1,
    id: episodeId,
    seed: state.seed,
    submissionId: capture.opportunity.id,
    operationId: episodeId,
    capturedAt: capture.context.at,
    acceptedAt,
    responseDigest: digest,
    admittedContinuityRevision: capture.context.continuityRevision,
    privateInput: "",
    actors: capture.actors,
    segments: lines,
    ...(answers?.length ? { answers } : {}),
    grounding: [...grounding.values()],
    continuityVersionIds: versions.map((version) => version.id),
    offered: capture.context.offered.filter((row) => actorIds.includes(row.holder.id)),
    commandReceipts: selection.acceptedIds.flatMap((id) => (receipts[id] ? [receipts[id]] : [])),
    dependencies: {
      ...acceptedVersionSources(versions),
      ...Object.fromEntries(
        selection.acceptedIds
          .filter((id) => receipts[id])
          .map((id) => {
            const receipt = receipts[id];
            const units = proofs[id].map(continuitySourceUnit);
            if (receipt.reading) units.push(continuityVersionUnit(receipt.reading.versionId));
            return ["native:" + receipt.id, [...new Set(units)]];
          }),
      ),
    },
    holderDependencies,
    ...(capture.room ? { room: capture.room.holder } : {}),
    opportunity: {
      id: capture.opportunity.id,
      kind,
      venueId: capture.opportunity.venueId,
      zoneId: capture.opportunity.zoneId || "native",
    },
  };
  const episodes = appendEpisode(state.episodes, episode, state.seed);
  assertContinuityRetention(continuity, episodes);
  state.continuity = continuity;
  state.episodes = episodes;
  return { result: { ...selection, episode: episodes.records.at(-1)!, replayed: false, reusedWish }, provisional };
}
