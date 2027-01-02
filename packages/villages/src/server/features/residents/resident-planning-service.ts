import { readSavedBackgroundStep } from "../../adapters/operations/background-context.js";
import type { ResidentDecision } from "../../domain/rules/resident-decisions.js";
import { planningClock as clock, focusOverlap, proposalParties } from "../../domain/rules/resident-preferences.js";
import { foundingHistoryReady, historyReviewed } from "../../domain/rules/starting-history.js";
import { foundingActivityReady } from "../../domain/rules/founding-tasks.js";
import { cardCharacters, findCardCharacter, tripParticipants } from "../../domain/rules/visitors.js";
import { measureAutomaticInput, AUTOMATIC_INPUT_TARGET } from "../../domain/rules/automatic-input.js";
import { fitOptionalRecall, RecallCapacityError } from "../../domain/rules/recall-capacity.js";
import { relationshipPlayView } from "../../domain/rules/authored-relationships.js";
import { plannerSource } from "../../domain/rules/weekly-planner.js";
import { personalFocus, roomBrief, roomRole } from "../../domain/rules/life-opportunities.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import { calendarReplay, repeatingWeek } from "../../domain/rules/clock-state.js";
import type { GenerationRetry, Handler } from "../../domain/models/background-model.js";
import type { ResidentPlanningOpportunity, ReturnCatchupCapture, VillageState } from "../../domain/models/world.js";
import { continuityActor } from "../../domain/rules/continuity-actors.js";
import {
  assertContinuityProvenance,
  continuityHolderKey,
  continuityProtectionFingerprint,
  continuityVersionUnit,
} from "../../domain/rules/continuity.js";
import { continuityContextScopeKey } from "../../domain/rules/continuity-context.js";
import { protectedGenerationSources } from "../../domain/rules/episodes.js";
import { episodeContextRooms, witnessedMeetingRoom } from "../../domain/rules/episode-sources.js";
import { sceneAppointmentFacts } from "../../domain/rules/agenda-overview.js";
import {
  activityMoments,
  followupMoments,
  followupInWindow,
  keepsakeAvailable,
} from "../../domain/rules/activity-followup.js";
import {
  activityDate,
  emptyEventAttempts,
  eventAttemptAvailable,
  planningView,
  stepPace,
} from "../../domain/rules/event-attempts.js";
import { completeModelObject, extractModelJsonObject } from "../../domain/rules/json-reply.js";
import { asRecord } from "../../domain/rules/coerce.js";
import { acceptResidentLetter } from "../../domain/rules/mail-delivery.js";
import { memoryHash, memoryRequire } from "../../domain/rules/memory-integrity.js";
import { villageCurrentSetting } from "../../domain/rules/prompt-preset.js";
import { residenceProposal } from "../../domain/rules/residence-agreement.js";
import { planRoutineDays, restoreCapturedAgendaDay } from "../../domain/rules/resident-agenda.js";
import {
  captureResidentNarration,
  bookedMeetingAim,
  meetingAimVersion,
  personalMeetingAim,
  meetingProof,
  assertResidentNarrationCurrent,
  acceptResidentNarration,
  validateEncounterTranscript,
} from "../../domain/rules/resident-narration.js";
import {
  answerIdentity,
  personalPlans,
  initiativeContacts,
  planningTurn,
  spokenMeeting,
  buildResidentPlanningMessages,
  localDateKey,
  activityUsed,
  planningAllowance,
  readResidentPlanningInput,
  readResidentPlanningProposal,
  residentPlanningOpportunity,
  type ResidentPlanningContext,
  type ResidentPlanningInput,
} from "../../domain/rules/resident-planning.js";
import { responseDiagnostics } from "../../domain/rules/response-diagnostics.js";
import {
  ReturnOpportunityUnavailable,
  returnCatchupSubject,
  sameReturnResident,
  sameReturnVenue,
} from "../../domain/rules/return-catchup-authority.js";
import {
  advanceReturnEvidence,
  departureContinuityAvailable,
  matchingReturnEvidence,
} from "../../domain/rules/return-catchup-capture.js";
import { returnCaptureRevision } from "../../domain/rules/return-capture-revision.js";
import { retainNativeFact } from "../../domain/rules/native-continuity.js";
import {
  relationshipAttitudes,
  generationActorViews,
  elapsedIntention,
  unavailableEvidenceVersions,
} from "../../domain/rules/continuity-retrieval.js";
import { settleElapsedMeetups } from "../../domain/rules/social-rules.js";
import { liveSceneEncounterConflicts, sameSceneRoutine } from "../../domain/rules/scene-attendance.js";
import { sceneAccessContext } from "../../domain/rules/venue-contact.js";
import {
  acceptSocialPlan,
  completeSocialPlan,
  sceneMeeting,
  recordSocialAttendance,
  socialContinuationValid,
  socialPlanCandidates,
  socialPlanValid,
  privateAgendaTime,
} from "../../domain/rules/social-rules.js";
import { venueZones } from "../../domain/rules/venue-zones.js";
import { venueResidentIds } from "../../domain/rules/venue-model.js";
import { fitVenueWritingMessages, venueCardProfile } from "../../domain/rules/venue-writing.js";
import { deriveVillageMoment } from "../../domain/rules/village-clock.js";
import { readPlayerIdentity } from "../../domain/rules/village-projections.js";
import {
  completionFailure,
  isResidentSourceFailure,
  ObsoleteBackgroundWork,
  WorkFailureError,
} from "../../domain/rules/work-failure.js";

export type ResidentPlanningPorts = {
  activeVenueSession: () => Promise<import("../../domain/models/scene-model.js").VenueScene | null>;
  afterCatchup?: (input: unknown) => Promise<void>;
  afterCatchupFailure?: (input: unknown) => Promise<void>;
  readVillageState: typeof import("../world/village-store.js").readVillageState;
  mutateVillageState?: typeof import("../world/village-store.js").mutateVillageState;
  withSceneNavigation?<T>(work: () => Promise<T>): Promise<T>;
  attendanceScene?: ResidentPlanningPorts["activeVenueSession"];
  hasActiveScene?: () => Promise<boolean>;
  readEffectiveVillagerCard: typeof import("../../adapters/engine/catalog.js").readEffectiveVillagerCard;
  queueBackgroundJob: typeof import("../../jobs/background-work.js").queueBackgroundJob;
  backgroundJobSnapshot: typeof import("../../jobs/background-work.js").backgroundJobSnapshot;
  prepareResidentPlanningSlot: typeof import("../../jobs/background-work.js").prepareResidentPlanningSlot;
  villagesLanguageModels: typeof import("../../adapters/models/language-models.js").villagesLanguageModels;
  villagesConnectionIdFor: typeof import("../settings/connections.js").villagesConnectionIdFor;
  completeWithRoom: typeof import("../generation/model-requests.js").completeWithRoom;
};

function planLocation(state: VillageState, p: VillageState["residentPlans"]["plans"][number]) {
  const venue = state.venues.find((v) => v.id === p.venueId);
  return [venue?.name, venue?.zones?.find((z) => z.id === p.zoneId)?.name].filter(Boolean).join(" / ");
}

/** One captured GM choice and its native/continuity consequences share the job's Village CAS. */
export function createResidentPlanning(ports: ResidentPlanningPorts) {
  function pendingResidents(state: VillageState) {
    return new Set(
      foundingHistoryReady(state)
        ? cardCharacters(state)
            .filter((person) => !historyReviewed(state.startingHistory, person))
            .map((person) => person.characterId)
        : [],
    );
  }
  function assertHistory(state: VillageState, context: ResidentPlanningContext) {
    const pending = pendingResidents(state);
    memoryRequire(!context.narration.opportunity.actorIds.some((id) => pending.has(id)), "Resident history is pending");
  }
  function absentPlayerConflicts(
    state: VillageState,
    scene: Awaited<ReturnType<ResidentPlanningPorts["activeVenueSession"]>>,
    at: Date,
  ) {
    if (!scene || Date.parse(scene.startedAt) > at.getTime()) return new Set<string>();
    const conflicts = liveSceneEncounterConflicts(state, scene, at);
    if (scene.status === "closed" || scene.villageSeed !== state.seed) return conflicts;
    const positions = sceneAccessContext(scene).positions ?? {},
      zone = positions.player;
    for (const resident of cardCharacters(state))
      if (zone && positions[resident.characterId] === zone && sameSceneRoutine(state, scene, resident.characterId, at))
        conflicts.add(resident.characterId);
    return conflicts;
  }
  // Recall a plan only through a still-visible native record. A correction,
  // forgotten account or replacement participant cannot recover the old terms.
  type PlanView = ReturnType<typeof generationActorViews>[number];
  function rememberPlan(capture: ResidentPlanningContext["narration"]["context"], view: PlanView) {
    const units = (capture.provenance[continuityHolderKey(view.holder)] ??= []);
    const unit = continuityVersionUnit(view.version.id);
    if (!units.includes(unit)) units.push(unit);
  }
  function planEvidence(
    state: VillageState,
    plan: VillageState["residentPlans"]["plans"][number],
    views: ReturnType<typeof generationActorViews>,
    actor: string,
    attendance: boolean,
  ) {
    // A declined slot can be offered again with a different purpose. Resolve
    // the booking's last answer before checking this witness's own recall.
    const isOffer = (c: VillageState["episodes"]["records"][number]["commandReceipts"][number]) =>
      c.kind === "meeting" && c.targetId === plan.id && c.id.endsWith(":invitation");
    const episode = attendance ? undefined : state.episodes.records.findLast((e) => e.commandReceipts.some(isOffer));
    const answer = episode?.commandReceipts.findLast(isOffer);
    if (!attendance && (!answer?.id.startsWith("initiative-answer-") || !answer.witnesses.includes(actor))) return;
    return views.find(
      (v) =>
        v.holder.kind === "actor" &&
        v.holder.id === actor &&
        !v.repaired &&
        !v.version.administrative &&
        v.version.sources.some(
          (s) =>
            s.kind === "native" &&
            s.excerpt === v.version.text &&
            (attendance
              ? s.committedReceiptId === plan.id + ":attendance"
              : episode?.id === s.episodeId && answer?.id === s.committedReceiptId && answer?.text === s.excerpt),
        ),
    );
  }
  function sharedPurpose(state: VillageState, plan: VillageState["residentPlans"]["plans"][number], now: Date) {
    if (!plan.purpose) return [];
    const actors = plan.actors.map((a) => continuityActor(state, a.id)!);
    const views = generationActorViews(
      state.continuity,
      state.episodes,
      actors,
      now.toISOString(),
      state.worldPlaces.npcs,
      unavailableEvidenceVersions(state.continuity, state.episodes, actors),
    );
    const sources = actors.map((a) => planEvidence(state, plan, views, a.id, false));
    return sources.every((s): s is PlanView => !!s) ? sources : [];
  }
  // Only describe the terms after both participants' invitation evidence survives recall.
  function meetingFacts(state: VillageState, plan: VillageState["residentPlans"]["plans"][number]) {
    const facts = ["Shared purpose only. Use presentPlace for location. " + plan.purpose];
    const agreement = plan.agreement;
    if (agreement) {
      const original = agreement.invitedBy;
      const inviter = findCardCharacter(state, original)!.cardSnapshot.name;
      const guest = findCardCharacter(state, plan.actors.find((a) => a.id !== original)!.id)!.cardSnapshot.name;
      const terms = agreement.addressed
        ? "Agreed slot " +
          plan.dateKey +
          " from " +
          clock(plan.startMinute) +
          " to " +
          clock(plan.endMinute) +
          ". Use presentPlace for location. "
        : "";
      if (agreement.addressed)
        facts[0] = "Original proposal from " + inviter + " to " + guest + ": " + JSON.stringify(plan.purpose);
      facts.push(
        terms +
          inviter +
          " invited " +
          guest +
          ". " +
          (agreement.countered ? guest + " suggested the final slot. " + inviter + " agreed." : guest + " accepted."),
      );
    }
    return facts;
  }
  // A resident can try a public room without knowing anyone else's
  // timetable. Neither a prospective visitor nor a worker is booked here.
  function possibleVisits(
    state: VillageState,
    actor: string,
    now: Date,
    capture: ResidentPlanningContext["narration"]["context"],
    plans: ResidentPlanningContext["plans"],
  ) {
    const local = new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
    const owner = findCardCharacter(state, actor)!;
    const available = initiativeContacts(state, actor, local, pendingResidents(state));
    const evidence = Object.values(capture.historical);
    const visits: NonNullable<NonNullable<ResidentPlanningContext["personal"]>["initiative"]>["visits"] = [];
    for (const who of available) {
      if (who === actor || who === "player" || visits.length >= 6) continue;
      const person = findCardCharacter(state, who)!;
      const met = evidence.flatMap((e) => {
        if (
          e.kind !== "speech" ||
          e.actorId !== who ||
          !e.perceptions.some((p) => p.actorId === actor && p.channel === "words")
        )
          return [];
        const ep = state.episodes.records.find((ep) => ep.id === e.episodeId);
        if (
          !ep ||
          ![owner, person].every((v) =>
            ep.actors.some((a) => a.id === v.characterId && a.incarnation === v.incarnation),
          )
        )
          return [];
        return [
          { venue: ep.opportunity?.venueId ?? ep.room?.placeId, zone: witnessedMeetingRoom(ep, e.unitId, actor, who) },
        ];
      });
      for (const plan of plans) {
        if (!plan.personal) continue;
        const venue = state.venues.find((v) => v.id === plan.venueId);
        const zone = venue?.zones?.find((z) => z.id === plan.zoneId);
        if (!venue || !zone || roomRole(venue, zone, actor) !== "public") continue;
        const work = state.villagers.some((v) => v.characterId === who) && venue.workerIds?.includes(who);
        if (!work && !met.some((m) => m.venue === venue.id && m.zone === zone.id)) continue;
        visits.push({
          who,
          name: person.cardSnapshot.name,
          incarnation: person.incarnation,
          plan: plan.id,
          basis: work ? "workplace" : "met here",
        });
        break;
      }
    }
    return visits;
  }
  // A completed booking identifies the exchange. Only the owner's fitted,
  // heard words can support a later private decision about a pre-existing Wish.
  function meetingReview(
    state: VillageState,
    capture: ResidentPlanningContext["narration"]["context"],
    actor: string,
    includePersonal = true,
    offered?: NonNullable<ResidentPlanningContext["personal"]>["meetingReview"],
  ) {
    if (capture.protectedRoots.length) return;
    const owner = continuityActor(state, actor);
    if (!owner) return;
    const key = continuityHolderKey(owner);
    const goals = capture.prompt.entries.flatMap((e) => {
      if (
        e.class !== "desire" ||
        e.owner !== actor ||
        e.for !== actor ||
        !e.current ||
        e.closed ||
        e.parent ||
        e.pastOwner ||
        e.pastSubjects ||
        typeof e.id !== "string"
      )
        return [];
      const record = state.continuity.records.find((r) => r.id === e.id);
      const head = record?.heads[key];
      const v = head?.current && state.continuity.versions.find((x) => x.id === head.versionId);
      return v && (!v.wishPlace || !offered || offered.proofs) && !v.closed && v.at === e.wishUpdatedAt ? [v] : [];
    });
    if (!goals.length) return;
    const candidates = state.residentPlans.plans
      .filter(
        (p) =>
          p.kind === "meeting" &&
          p.status === "completed" &&
          p.actors.some((a) => a.id === actor) &&
          p.actors.every((a) => continuityActor(state, a.id)?.incarnation === a.incarnation),
      )
      .sort((a, b) => b.dateKey.localeCompare(a.dateKey) || b.startMinute - a.startMinute);
    const history = asRecord(capture.prompt.history).episodes;
    if (!Array.isArray(history)) return;
    // A more recent booking with no matching goal, or a Scene outside the
    // fitted history, must not hide an answer the owner can still consider.
    const paired = !offered || !!offered.proofs;
    const scoped = !offered || !!offered.meetings;
    const fitted = new Set(
      (scoped ? Object.keys(capture.historical) : offered!.lines).flatMap((key) => {
        const s = capture.historical[key];
        return s &&
          ((s.kind === "speech" && (paired || s.actorId !== actor)) ||
            (paired && s.kind === "observation" && s.actorId === actor)) &&
          s.perceptions.some((p) => p.actorId === actor && p.channel === (s.kind === "speech" ? "words" : "sight"))
          ? [s.episodeId]
          : [];
      }),
    );
    if (!fitted.size) return;
    const matches = [];
    const encounters = new Map(
      state.episodes.records.filter((e) => e.opportunity && fitted.has(e.id)).map((e) => [e.opportunity!.id, e]),
    );
    for (const plan of candidates) {
      const event = encounters.get(plan.id + "-encounter") ?? sceneMeeting(state, plan, fitted);
      if (
        !event ||
        event.capturedAt >= capture.at ||
        (!event.sceneId && event.opportunity?.kind !== "encounter") ||
        !plan.actors.every((a) => event.actors.some((p) => p.id === a.id && p.incarnation === a.incarnation))
      )
        continue;
      const peer = plan.actors.find((a) => a.id !== actor)!;
      const segments = asRecord(history.find((e) => asRecord(e).id === event.id)).segments;
      if (!Array.isArray(segments)) continue;
      const witnessed = new Map(
        Object.entries(capture.historical).flatMap(([code, s]) =>
          s.episodeId === event.id &&
          ((s.kind === "speech" && (s.actorId === peer.id || (paired && s.actorId === actor))) ||
            (paired && s.kind === "observation" && s.actorId === actor)) &&
          s.perceptions.some((p) => p.actorId === actor && p.channel === (s.kind === "speech" ? "words" : "sight"))
            ? [[s.unitId, code] as const]
            : [],
        ),
      );
      const contributions = segments.flatMap((s) => {
        const row = asRecord(s);
        const code = typeof row.id === "string" && witnessed.get(row.id);
        const source = code && capture.historical[code];
        return code &&
          source &&
          row.text === source.excerpt &&
          (source.kind === "speech"
            ? row.kind === "dialogue" && row.speakerId === source.actorId
            : row.kind === "narration")
          ? [code]
          : [];
      });
      const eligible = goals.filter(
        (v) =>
          v.at < event.capturedAt &&
          (!scoped ||
            typeof v.wishPartner !== "object" ||
            (v.wishPartner.id === peer.id && v.wishPartner.incarnation === peer.incarnation)) &&
          (!v.wishPlace ||
            (v.wishPlace.placeId === event.opportunity?.venueId && v.wishPlace.zoneId === event.opportunity.zoneId)) &&
          !state.continuity.versions.some(
            (change) =>
              change.parentId === v.rootId &&
              change.sources.some((s) => (s.kind === "speech" || s.kind === "observation") && s.episodeId === event.id),
          ),
      );
      if (!eligible.length || !contributions.length) continue;
      const booked = bookedMeetingAim(state, plan);
      const proofs = paired
        ? eligible.flatMap((v) =>
            contributions.flatMap<{ wish: string; basis: string; request?: string }>((basis) => {
              const valid = (request?: string) =>
                meetingProof(
                  v,
                  plan.wishId,
                  booked,
                  actor,
                  peer,
                  event,
                  capture.historical[basis]!,
                  request ? capture.historical[request] : undefined,
                  !scoped,
                );
              if (valid()) return [{ wish: v.rootId, basis }];
              if (scoped) {
                if (capture.historical[basis]!.actorId !== peer.id) return [];
                return contributions
                  .filter((request) => capture.historical[request]!.actorId === actor && valid(request))
                  .map((request) => ({ wish: v.rootId, basis, request }));
              }
              // Admitted jobs can only use the pairs originally marked for them.
              const pair = event.answers?.find(([, j]) => event.segments[j].id === capture.historical[basis]!.unitId);
              const request = pair && witnessed.get(event.segments[pair[0]].id);
              return request && contributions.includes(request) && valid(request)
                ? [{ wish: v.rootId, basis, request }]
                : [];
            }),
          )
        : undefined;
      const lines = contributions.filter(
        (basis) => capture.historical[basis]?.actorId === peer.id || proofs?.some((p) => p.basis === basis),
      );
      if (!lines.length || (offered?.meetings && !lines.some((line) => offered.lines.includes(line)))) continue;
      const meetings = eligible.flatMap(({ rootId: wish }) => {
        const allowed = lines.filter(
          (basis) =>
            capture.historical[basis]!.actorId === peer.id || proofs?.some((p) => p.wish === wish && p.basis === basis),
        );
        return allowed.length ? [{ wish, with: peer.id, date: plan.dateKey, lines: allowed }] : [];
      });
      const wishes = scoped ? meetings.map((m) => m.wish) : eligible.map((v) => v.rootId);
      const evidence = memoryHash([
        eligible
          .filter((v) => wishes.includes(v.rootId))
          .map((v) => v.id)
          .sort(),
        lines.map((code) => capture.historical[code]!.fingerprint).sort(),
        ...(proofs?.length
          ? [
              proofs.map((p) => [
                p.wish,
                capture.historical[p.basis]!.fingerprint,
                p.request ? capture.historical[p.request]!.fingerprint : null,
              ]),
            ]
          : []),
      ]);
      if (plan.meetingReviews?.some((r) => r.by === actor && r.evidence === evidence)) continue;
      const attempt = "reflection-" + memoryHash([plan.id, owner, evidence]);
      if (!offered && state.processedActionIds.includes(attempt)) continue;
      const linked = eligible.some(
        (v) => v.rootId === booked && (!v.wishDeed || proofs?.some((p) => p.wish === booked)),
      )
        ? booked
        : undefined;
      const personal = includePersonal
        ? eligible
            .filter((v) => personalMeetingAim(v, plan.wishId, peer, offered?.personal?.includes(v.rootId)))
            .filter((v) => !proofs || proofs.some((p) => p.wish === v.rootId) || offered?.personal?.includes(v.rootId))
            .map((v) => v.rootId)
        : [];
      matches.push({
        attempt,
        planId: plan.id,
        evidence,
        meetings,
        menu: {
          lines,
          wishes,
          ...(proofs ? { proofs } : {}),
          ...(linked && wishes.includes(linked) ? { linked } : {}),
          ...(personal.length ? { personal } : {}),
        },
      });
    }
    const first =
      matches.find((r) => r.menu.linked && r.menu.proofs?.length) ??
      matches.find((r) => r.menu.proofs?.length) ??
      matches.find((r) => r.menu.linked) ??
      matches.find((r) => r.menu.personal) ??
      matches[0];
    if (!first) return;
    // Focus a new decision on one meeting. Revalidate exactly the meetings in a
    // captured request, even if it offered more than one before dispatch.
    const covered = offered?.meetings ? matches : [first];
    const personal = [...new Set(covered.flatMap((m) => m.menu.personal ?? []))];
    return {
      ...first,
      covered,
      menu: scoped
        ? {
            lines: covered.flatMap((m) => m.menu.lines),
            wishes: [...new Set(covered.flatMap((m) => m.menu.wishes))],
            proofs: covered.flatMap((m) => m.menu.proofs ?? []),
            meetings: covered.flatMap((m) => m.meetings),
            ...(first.menu.linked && { linked: first.menu.linked }),
            ...(personal.length && { personal }),
          }
        : first.menu,
    };
  }
  function personalOptions(
    state: VillageState,
    opportunity: ResidentPlanningOpportunity,
    now: Date,
    capture: ResidentPlanningContext["narration"]["context"],
    reply: NonNullable<ResidentPlanningContext["personal"]>["reply"],
    offers: ResidentPlanningContext["plans"],
    conflicts?: ReadonlySet<string>,
  ): Pick<ResidentPlanningContext, "plans" | "personal"> {
    const actor = opportunity.actorIds[0]!;
    // Reuse the private continuity heads. Neither DEBUG nor an old version
    // can resurrect forgotten, superseded, shared or closed intentions.
    const motives = capture.prompt.entries
      .flatMap((e) => {
        if (
          e.for !== actor ||
          e.owner !== actor ||
          !e.current ||
          e.class !== "motivation" ||
          e.parent ||
          e.closed ||
          e.pastSubjects ||
          e.pastOwner ||
          typeof e.text !== "string" ||
          typeof e.id !== "string" ||
          capture.protectedRoots.includes(e.id)
        )
          return [];
        const record = state.continuity.records.find((r) => r.id === e.id);
        const holder = continuityActor(state, actor);
        if (!holder || !record || Object.keys(record.heads).length !== 1 || !record.heads[continuityHolderKey(holder)])
          return [];
        const peer = Array.isArray(e.about) && typeof e.about[0] === "string" ? e.about[0] : undefined;
        const evidence = typeof e.source === "string" ? capture.historical[e.source] : undefined;
        const index = state.continuity.versions.findIndex((v) => v.id === evidence?.unitId);
        if (index < 0 || state.continuity.versions[index]!.id !== record.heads[continuityHolderKey(holder)]!.versionId)
          return [];
        return [{ id: e.id, index, peer, at: state.continuity.versions[index]!.at }];
      })
      .sort((a, b) => b.index - a.index)
      .slice(0, 3);
    const plans = reply
      ? offers
      : personalPlans(
          state,
          actor,
          new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
          pendingResidents(state),
          undefined,
          conflicts,
          true,
          motives.find((m) => m.peer && m.peer !== "player")?.peer,
        );
    // Releasing the original offer for this calculation allows its reserved
    // share to fund the reply. A new offer still needs an answer and attendance.
    const counters =
      reply && !reply.counter && plans.length
        ? personalPlans(
            {
              ...state,
              residentPlans: {
                ...state.residentPlans,
                invitations: state.residentPlans.invitations?.filter((n) => n.id !== reply.id),
              },
            },
            actor,
            new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
            pendingResidents(state),
            undefined,
            conflicts,
            true,
            reply.by,
          )
            .filter(
              (p) =>
                p.kind === "meeting" &&
                p.actors.some((a) => a.id === reply.by) &&
                (!plans[0]!.agreement?.requireHere ||
                  (p.venueId === plans[0]!.venueId && p.zoneId === plans[0]!.zoneId)) &&
                !reply.offers.some((o) => o.id === p.id),
            )
            .sort((a, b) => {
              const distance = (p: typeof a) =>
                p.venueId !== plans[0]!.venueId ? 2 : p.zoneId !== plans[0]!.zoneId ? 1 : 0;
              return distance(a) - distance(b);
            })
            .slice(0, 3)
            .map((plan) => {
              const venue = state.venues.find((v) => v.id === plan.venueId)!;
              return {
                plan,
                place: [venue.name, venue.zones?.find((z) => z.id === plan.zoneId)?.name].filter(Boolean).join(" / "),
              };
            })
        : [];
    const choices = plans.map((plan, i) => {
      const venue = state.venues.find((r) => r.id === plan.venueId)!;
      const zone = venue.zones?.find((z) => z.id === plan.zoneId);
      const contact = plan.actors.find((a) => a.id !== actor);
      return {
        option: (reply ? "P" : contact ? "C" : "S") + (i + 1),
        id: plan.id,
        place: [venue.name, zone?.name].filter(Boolean).join(" / "),
        ...(contact
          ? {
              person: contact.id,
              contact: findCardCharacter(state, contact.id)!.cardSnapshot.name,
            }
          : {}),
      };
    });
    const owner = continuityActor(state, actor)!;
    const contacts = [...new Set(choices.flatMap((c) => (c.person ? [c.person] : [])))].map((id) =>
      continuityActor(state, id)!,
    );
    const eligible = generationActorViews(
      state.continuity,
      state.episodes,
      [owner],
      now.toISOString(),
      state.worldPlaces.npcs,
      unavailableEvidenceVersions(state.continuity, state.episodes, [owner]),
    );
    const { provenance } = capture;
    const player = continuityActor(state, "player")!;
    const current = relationshipAttitudes(
      state.continuity,
      [...contacts, player],
      eligible,
      provenance,
      state.episodes,
      capture.historical,
      [owner],
    );
    const people = contacts.flatMap(({ id }) => {
      const feelings = current.find((x) => x.about === id);
      return [
        {
          id,
          name: choices.find((c) => c.person === id)!.contact!,
          perspective: feelings?.perspective,
        },
      ];
    });
    const ownPlans = state.residentPlans.plans.filter((p) =>
      p.actors.some((a) => a.id === actor && a.incarnation === owner.incarnation),
    );
    const details = (plan: (typeof ownPlans)[number]) => {
      const peer = plan.actors.find((a) => a.id !== actor);
      const other =
        peer && cardCharacters(state).find((v) => v.characterId === peer.id && v.incarnation === peer.incarnation);
      const wish =
        plan.wishId &&
        ((plan.personal && !plan.wishVersion) ||
          (plan.wishVersion && meetingAimVersion(state, plan, plan.wishId)?.v.id === plan.wishVersion)) &&
        capture.prompt.entries.find(
          (e) =>
            e.id === plan.wishId &&
            e.owner === actor &&
            e.for === actor &&
            e.current &&
            !e.closed &&
            !capture.protectedRoots.includes(plan.wishId!),
        );
      return {
        date: plan.dateKey,
        from: clock(plan.startMinute),
        until: clock(plan.endMinute),
        ...(other ? { with: other.cardSnapshot.name } : {}),
        ...(wish ? { wish: plan.wishId } : {}),
      };
    };
    const perspective = current.find((c) => c.about === "player")?.perspective;
    const appointments =
      sceneAppointmentFacts(
        state,
        [actor],
        eligible,
        new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
        [actor],
      ).confirmedAppointments ?? [];
    const knowsPlayer =
      perspective ||
      appointments.length > 0 ||
      Object.values(capture.historical).some(
        (e) =>
          (e.kind === "speech" || e.kind === "written") &&
          e.actorId === "player" &&
          e.perceptions.some((view) => view.actorId === actor && view.channel === "words") &&
          capture.sourceActors[e.episodeId]?.some((a) => a.id === "player" && a.incarnation === player.incarnation),
      );
    if (!reply && knowsPlayer && !capture.protectedRoots.length) {
      const scope = [
        owner,
        player,
        ...capture.references
          .filter((a) => a.id !== "player")
          .map((a) => ({ kind: "actor" as const, ...a }))
          .filter((a) => provenance[continuityHolderKey(a)]?.length),
        ...episodeContextRooms({ actors: capture.actors }, Object.keys(provenance)),
      ];
      // Reading the sealed letter needs just the pair. Writing also
      // binds any witnessed Room and historical dependencies.
      for (const holders of [[owner, player], scope])
        capture.protection[continuityContextScopeKey(holders)] = continuityProtectionFingerprint(
          state.continuity,
          holders,
        );
    }
    const booked = [
      ...ownPlans
        .filter((p) => {
          if (p.status !== "planned") return false;
          if (p.personal) return true;
          const invitation = planEvidence(state, p, eligible, actor, false);
          if (invitation) rememberPlan(capture, invitation);
          return !!invitation;
        })
        .map((p) => ({
          ...details(p),
          place: planLocation(state, p),
          purpose: p.purpose,
          ...(p.agreement?.addressed ? { proposal: proposalParties(p) } : {}),
        })),
      ...appointments.map((a) => ({
        date: a.time.date,
        from: clock(a.time.startMinute),
        until: clock(a.time.endMinute),
        place: a.place,
        with: readPlayerIdentity(state).name,
        purpose: a.activity,
      })),
    ]
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(0, 12);
    // A solo review must cite the owner's unchanged attendance Memory in this request.
    // A prior assessment consumes it even if that assessment was subsequently forgotten.
    const reviewed = new Set(
      state.continuity.versions.flatMap((v) => v.sources.flatMap((s) => (s.kind === "knowledge" ? [s.unitId] : []))),
    );
    // Resolve purpose and observations from the owner's fitted evidence only.
    // A reservation must never restore a forgotten thought or expose another actor's activity.
    const evidence = Object.entries(capture.historical);
    const visitEvidence = (plan: (typeof ownPlans)[number]) => {
      const source = state.eventAttempts?.decisions?.findLast(
        (row) => row.source?.planId === plan.id && row.source.incarnations[actor] === owner.incarnation,
      )?.source;
      const episode = source && state.episodes.records.find((e) => e.opportunity?.id === source.opportunityId);
      const purpose =
        episode &&
        evidence.find(([, s]) => s.kind === "private" && s.actorId === actor && s.episodeId === episode.id)?.[1]
          .excerpt;
      let otherConversation = false;
      const witnessed = evidence
        .flatMap(([code, s]) => {
          if (s.kind !== "speech" || !s.perceptions.some((p) => p.actorId === actor && p.channel === "words"))
            return [];
          const event = state.episodes.records.find((e) => e.id === s.episodeId);
          if (
            !event ||
            !event.actors.some(
              (a) => a.id === actor && a.incarnation === owner.incarnation && a.zoneId === plan.zoneId,
            ) ||
            (event.opportunity?.venueId ?? event.room?.placeId) !== plan.venueId
          )
            return [];
          const at = new ZonedDate(
            event.capturedAt,
            state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
          );
          const minute = at.getHours() * 60 + at.getMinutes();
          if (localDateKey(at) !== plan.dateKey) return [];
          if (minute < plan.startMinute || minute >= plan.endMinute) otherConversation = true;
          return minute >= plan.startMinute && minute < plan.endMinute ? [code] : [];
        })
        .slice(-3);
      return {
        ...(purpose ? { purpose } : {}),
        witnessed,
        ...(otherConversation ? { separateConversation: true as const } : {}),
      };
    };
    const meeting = !reply ? meetingReview(state, capture, actor) : undefined;
    const completed = ownPlans
      .filter((p) => !p.continuation?.hold && p.status === "completed" && planEvidence(state, p, eligible, actor, true))
      .sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.startMinute - b.startMinute)
      .flatMap((p) => {
        const venue = state.venues.find((v) => v.id === p.venueId);
        if (!venue) return [];
        const attendance =
          !meeting &&
          !reply &&
          p.personal &&
          !p.reviewed &&
          eligible.find(
            (v) =>
              !v.repaired &&
              !v.version.administrative &&
              !reviewed.has(v.version.id) &&
              v.version.sources.some(
                (s) =>
                  s.kind === "native" && s.committedReceiptId === p.id + ":attendance" && s.excerpt === v.version.text,
              ),
          );
        const visit = details(p);
        const observations = attendance && visitEvidence(p);
        const aim =
          visit.wish && capture.prompt.entries.find((e) => e.id === visit.wish && e.for === actor)?.wishUpdatedAt;
        const attempt =
          attendance &&
          observations &&
          "reflection-" +
            memoryHash([
              p.id,
              p.actors,
              attendance.version.id,
              aim ?? null,
              observations.witnessed.map((code) => capture.historical[code]!.fingerprint).sort(),
              !!observations.separateConversation,
            ]);
        const review =
          attendance &&
          attempt &&
          !state.processedActionIds.includes(attempt) &&
          evidence.find(
            ([, s]) => s.kind === "knowledge" && s.unitId === attendance.version.id && s.actorId === actor,
          )?.[0];
        return [
          {
            plan: p,
            attempt: (review && attempt) || undefined,
            row: {
              ...visit,
              ...(review ? { review, ...observations } : {}),
              place: [venue.name, venue.zones?.find((z) => z.id === p.zoneId)?.name].filter(Boolean).join(" / "),
            },
          },
        ];
      });
    const pending =
      completed.findLast(({ row }) => row.review && row.wish) ?? completed.findLast(({ row }) => row.review);
    const recent = completed
      .filter((v) => v !== pending)
      .slice(pending ? -3 : -4)
      .map(({ plan, row: { date, from, until, place, with: peer, wish } }) => {
        const inviter = plan.agreement?.invitedBy;
        const to = plan.actors.find((a) => a.id !== inviter)?.id;
        const parties = inviter && to && { from: inviter, to };
        const invitation = peer && parties && plan.purpose && planEvidence(state, plan, eligible, actor, false);
        if (invitation) rememberPlan(capture, invitation);
        return {
          date,
          from,
          until,
          place,
          ...(peer ? { with: peer } : {}),
          ...(wish ? { wish } : {}),
          ...(invitation && parties && plan.purpose
            ? {
                agreement: {
                  invitedBy: parties.from,
                  acceptedBy: plan.agreement?.countered ? parties.from : parties.to,
                  ...(plan.agreement?.countered ? { revisedBy: parties.to } : {}),
                  ...(plan.agreement?.addressed ? { proposal: plan.purpose } : {}),
                },
              }
            : {}),
        };
      });
    return {
      plans,
      personal: {
        choices,
        exact: true,
        intentions: motives.map((m) => m.id),
        ...(!reply ? { meetingReview: meeting?.menu, reviewAttempt: meeting?.attempt ?? pending?.attempt } : {}),
        ...(!reply
          ? {
              initiative: {
                soloCodes: true,
                linkedContacts: 2,
                since: motives.map((m) => m.at),
                visits: possibleVisits(state, actor, now, capture, plans),
              },
            }
          : {}),
        ...(counters.length ? { counters } : {}),
        contacts: people,
        life: {
          focus: capture.protectedRoots.length
            ? []
            : personalFocus(
                state,
                actor,
                new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
                reply ? [...plans, ...counters.map((c) => c.plan)] : [],
              ).map((f) => {
                const alone = privateAgendaTime(
                  state,
                  actor,
                  new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
                  f,
                  reply ? plans : [],
                );
                return alone ? { ...f, alone } : f;
              }),
          rooms: [
            ...new Map(
              plans.flatMap((plan, i) => {
                const zone = state.venues.find((v) => v.id === plan.venueId)?.zones?.find((z) => z.id === plan.zoneId);
                const brief = zone && roomBrief(zone);
                const place = choices[i]!.place;
                return brief && (brief.use || brief.setting) ? [[place, { place, ...brief }] as const] : [];
              }),
            ).values(),
          ].slice(0, 5),
        },
        windows: true,
        purposeful: true,
        directInvitations: true,
        samePlaceTimes: true,
        booked,
        recent: pending ? [...recent, pending.row] : recent,
        ...(!reply && knowsPlayer ? { player: { name: readPlayerIdentity(state).name, perspective } } : {}),
        ...(reply ? { reply } : {}),
      },
    };
  }
  function contextFor(
    state: VillageState,
    opportunity: ResidentPlanningOpportunity,
    catchup: boolean,
    share: number,
    conflicts?: ReadonlySet<string>,
    booked = false,
  ): ResidentPlanningContext {
    const now = new ZonedDate(opportunity.endsAt, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
      moment = deriveVillageMoment({
        foundedAt: state.foundedAt,
        environment: state.narrative,
        seed: state.seed,
        timeZone: state.timeZone || undefined,
        now,
      }),
      play = relationshipPlayView(state),
      inPassing =
        opportunity.kind === "encounter" &&
        !opportunity.id.startsWith("social-plan-") &&
        (opportunity.actorIds.some((id) => state.visitors?.some((v) => v.characterId === id)) ||
          (!!state.villageLife &&
            !state.residences.some(
              (row) => row.status !== "current" && opportunity.actorIds.includes(row.characterId),
            ))),
      dialogueOnly = inPassing || booked,
      limited = catchup || opportunity.kind === "activity" || dialogueOnly || opportunity.id.startsWith("solo-wish-"),
      reply =
        !limited && opportunity.actorIds.length === 1
          ? state.residentPlans.invitations?.find(
              (note) => note.to === opportunity.actorIds[0] && answerIdentity(note.id) === opportunity.id,
            )
          : undefined,
      offers = reply?.offers.filter((p) => socialPlanValid(state, p, now)) ?? [],
      sender = offers[0]?.actors.find((a) => a.id === reply?.by),
      narration = captureResidentNarration(
        state,
        opportunity,
        catchup,
        share,
        dialogueOnly,
        reply && sender
          ? { id: sender.id, incarnation: sender.incarnation, activity: reply.activity, at: opportunity.endsAt }
          : undefined,
      );
    // In a chance conversation both people can decide now. Offer one real
    // opening here tomorrow, without either person's private planning context.
    const again =
      inPassing &&
      !catchup &&
      state.villageLife &&
      opportunity.kind === "encounter" &&
      spokenMeeting(state, now, opportunity.actorIds, { venueId: opportunity.venueId, zoneId: opportunity.zoneId });
    const venue =
      (opportunity.kind === "encounter" || narration.room?.soloWish) &&
      play.venues.find((v) => v.id === opportunity.venueId);
    const zone = venue && venue.zones?.find((z) => z.id === opportunity.zoneId);
    return {
      format: 1,
      ...(catchup ? { catchup: true as const } : {}),
      conciseWishes: true as const,
      ...(dialogueOnly || opportunity.id.startsWith("initiative-") ? { groundedChoices: 5 as const } : {}),
      ...(dialogueOnly
        ? {
            personalWishes: 4 as const,
            awayWishes: narration.context.prompt.entries.flatMap((e) => {
              if (
                e.class !== "desire" ||
                !e.current ||
                e.pastOwner ||
                typeof e.id !== "string" ||
                typeof e.owner !== "string"
              )
                return [];
              const owner = narration.context.actors.find((a) => a.id === e.owner);
              if (!owner) return [];
              const head = state.continuity.records.find((r) => r.id === e.id)?.heads[
                continuityHolderKey({ kind: "actor", id: owner.id, incarnation: owner.incarnation })
              ];
              const required = head && state.continuity.versions.find((v) => v.id === head.versionId)?.wishPlace;
              return required && (required.placeId !== opportunity.venueId || required.zoneId !== opportunity.zoneId)
                ? [e.id]
                : [];
            }),
          }
        : {}),
      ...(inPassing ? { inPassing: true as const } : {}),
      ...(booked ? { bookedMeeting: true as const } : {}),
      ...(venue && zone ? { presentPlace: { venue: venue.name, zone: zone.name, ...roomBrief(zone) } } : {}),
      village: state.name,
      setting: villageCurrentSetting(play),
      playerBackground: play.playerBackground,
      playerPersonaName: readPlayerIdentity(state).name,
      moment,
      environment: { weather: moment.weather },
      residents: opportunity.actorIds.map((id) => {
        const resident = findCardCharacter(play, id)!,
          card = ports.readEffectiveVillagerCard(resident);
        return {
          characterId: id,
          name: card.name,
          profile:
            ("visitsEnabled" in resident ? "Visiting temporarily. " : "") +
            venueCardProfile(card, readPlayerIdentity(state).name),
        };
      }),
      housing:
        limited || opportunity.id.startsWith("initiative-")
          ? []
          : opportunity.actorIds
              .filter(
                (id) =>
                  state.villagers.some((r) => r.characterId === id) &&
                  !state.residences.some((row) => row.characterId === id && row.status !== "current"),
              )
              .map((characterId) => ({
                characterId,
                destinations: state.venues
                  .filter(
                    (venue) =>
                      !venue.occupancy.playerHome &&
                      !venueResidentIds(venue).length &&
                      venueZones(venue).some((zone) => zone.kind !== "exterior") &&
                      !state.residences.some(
                        (row) => row.proposedVenueId === venue.id && ["pending", "moving"].includes(row.status),
                      ),
                  )
                  .map(({ id, name }) => ({ id, name })),
              })),
      ...(limited
        ? { plans: again ? [again] : [] }
        : opportunity.id.startsWith("initiative-")
          ? personalOptions(state, opportunity, now, narration.context, reply, offers, conflicts)
          : { plans: state.villageLife ? [] : socialPlanCandidates(state, now, opportunity.actorIds) }),
      narration,
    };
  }
  function assertCurrent(state: VillageState, input: ResidentPlanningInput) {
    assertHistory(state, input.context);
    const { context, catchup } = input,
      opportunity = context.narration.opportunity;
    memoryRequire(
      context.narration.room?.soloEntry ||
        context.setting === villageCurrentSetting(state) ||
        context.setting === villageCurrentSetting(relationshipPlayView(state)),
      "resident planning setting changed",
    );
    if (context.activity) {
      const activity = state.residentPlans.activities?.[opportunity.id];
      const current =
        activity?.outcome === "pending" &&
        (activity.purpose ?? "") === (context.activity.purpose ?? "") &&
        memoryHash(activityMoments(state, activity).map(({ id, text }) => ({ id, text }))) ===
          memoryHash(context.activity.moments.map(({ id, text }) => ({ id, text })));
      if (catchup && !current) throw new ReturnOpportunityUnavailable("The Activity’s witnessed moments changed.");
      memoryRequire(current, "The Activity's witnessed moments changed.");
    }
    if (catchup) {
      const tracking = state.returnCatchup,
        batch = tracking?.batch,
        capture = tracking?.capture;
      memoryRequire(
        batch?.id === catchup.batchId &&
          batch.status === "running" &&
          batch.until === catchup.until &&
          capture &&
          returnCaptureRevision(capture) === catchup.captureRevision &&
          memoryHash(capture.world) === memoryHash(catchup.world) &&
          batch.opportunities?.some((row) => memoryHash(row) === memoryHash(opportunity)),
        "historical resident opportunity changed",
      );
      if (!context.activity && !departureContinuityAvailable(capture, state, opportunity))
        throw new ReturnOpportunityUnavailable("The saved departure no longer matches Village continuity.");
      if (context.activity) {
        assertResidentNarrationCurrent(state, context.narration);
        return;
      }
      const historical = planningView(
          {
            ...state,
            ...structuredClone(catchup.world),
            visitors: catchup.world.visitors ?? [],
            clock: null,
          },
          batch.simulationPace,
        ),
        at = new ZonedDate(opportunity.endsAt, historical.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
      if (
        !opportunity.actorIds.every((id) => {
          const guest = historical.visitors.find((g) => g.characterId === id);
          if (guest) {
            const current = state.visitors?.find((g) => g.characterId === id);
            return (
              current &&
              guest.incarnation === current.incarnation &&
              guest.visitsRevision === current.visitsRevision &&
              memoryHash(guest.cardSnapshot) === memoryHash(current.cardSnapshot) &&
              current.visitsEnabled &&
              tripParticipants(historical, at).some((person) => person.characterId === id)
            );
          }
          const old = historical.villagers.find((row) => row.characterId === id),
            live = state.villagers.find((row) => row.characterId === id);
          return old && live && sameReturnResident(old, live, at, historical, state);
        })
      )
        throw new ReturnOpportunityUnavailable("The historical resident changed.");
      if (!sameReturnVenue(historical, state, opportunity, at))
        throw new ReturnOpportunityUnavailable("The historical Venue changed.");
      if (memoryHash(state.opening) !== memoryHash(historical.opening))
        throw new ReturnOpportunityUnavailable("The historical opening changed.");
      projectAdmittedHistory(state, catchup.world, context.narration, at);
    } else {
      if (
        context.personal &&
        context.plans.some((p) => p.actors.some((a) => findCardCharacter(state, a.id)?.incarnation !== a.incarnation))
      )
        throw new ObsoleteBackgroundWork("A potential participant changed.");
      if (context.personal?.initiative?.linkedContacts === 2 && context.personal.intentions?.length) {
        const captured = context.narration.context;
        const actor = opportunity.actorIds[0]!;
        const key = continuityHolderKey({ kind: "actor", ...captured.actors[0]! });
        const now = villageNow().toISOString();
        for (const id of context.personal.intentions) {
          const target = captured.supplied.find((t) => t.id === id);
          const record = state.continuity.records.find((r) => r.id === id);
          const head = record?.heads[key];
          const version = state.continuity.versions.find((v) => v.id === head?.versionId);
          if (
            !target ||
            !head?.current ||
            record?.revision !== target.recordRevision ||
            head.revision !== target.heads[key] ||
            !version ||
            elapsedIntention(version, actor, state.episodes, now)
          )
            throw new ObsoleteBackgroundWork("A private intention changed.");
        }
      }
      if (context.personal?.meetingReview) {
        const offered = context.personal.meetingReview;
        // A saved choice keeps the permissions it received, including older linked-only menus.
        const current = meetingReview(
          state,
          context.narration.context,
          opportunity.actorIds[0]!,
          !!offered.personal,
          offered,
        );
        const plan = state.residentPlans.plans.find((p) => p.id === current?.planId);
        // Older pending menus used a root alone. Preserve the independent
        // action, while settlement still requires an authorized version.
        const legacy = offered.linked && plan?.wishId === offered.linked && !plan.wishVersion;
        if (
          !current ||
          (offered.meetings && memoryHash(current.menu) !== memoryHash(offered)) ||
          memoryHash(current.menu.lines) !== memoryHash(offered.lines) ||
          (offered.proofs && memoryHash(offered.proofs) !== memoryHash(current.menu.proofs)) ||
          offered.wishes.some((id) => !current.menu.wishes.includes(id)) ||
          (offered.linked && !legacy && offered.linked !== current.menu.linked) ||
          offered.personal?.some((id) => !current.menu.personal?.includes(id))
        )
          throw new ObsoleteBackgroundWork("A meeting or a private Wish changed.");
      }
      if (context.personal?.initiative?.visits.length) {
        const possible = possibleVisits(
          state,
          context.narration.opportunity.actorIds[0]!,
          new Date(context.moment.instant),
          context.narration.context,
          context.plans,
        );
        if (memoryHash(possible) !== memoryHash(context.personal.initiative.visits))
          throw new ObsoleteBackgroundWork("A public visit changed.");
      }
      if (context.personal) {
        // The speaker's own sources can be protected after capture without
        // changing the listener's protection fingerprint.
        const inherited = protectedGenerationSources(state.continuity, state.episodes);
        const { actors, provenance } = context.narration.context;
        for (const actor of actors)
          assertContinuityProvenance(provenance[continuityHolderKey({ kind: "actor", ...actor })] ?? [], inherited);
      }
      for (const item of context.personal?.life?.focus ?? []) {
        if (!item.alone) continue;
        const actual = privateAgendaTime(
          state,
          opportunity.actorIds[0]!,
          new ZonedDate(context.moment.instant, context.moment.timeZone),
          item,
          context.personal?.reply ? context.plans : [],
        );
        if (!actual || memoryHash(actual) !== memoryHash(item.alone))
          throw new ObsoleteBackgroundWork("Private time changed.");
      }
      const reply = context.personal?.reply;
      if (reply)
        memoryRequire(
          state.residentPlans.invitations?.some((n) => memoryHash(n) === memoryHash(reply)),
          "Invitation changed before the answer",
        );
      assertResidentNarrationCurrent(state, context.narration, villageNow().toISOString());
      memoryRequire(
        !input.socialPlan ||
          socialContinuationValid(state, input.socialPlan.id, input.socialPlan, new Date(context.narration.context.at)),
        "due resident plan changed",
      );
    }
  }
  function projectAdmittedHistory(
    state: VillageState,
    world: NonNullable<ResidentPlanningInput["catchup"]>["world"],
    narration: ResidentPlanningInput["context"]["narration"],
    at: Date,
  ) {
    const historical = planningView(
      { ...state, ...structuredClone(world), visitors: world.visitors ?? [], clock: null },
      state.returnCatchup?.batch?.simulationPace,
    );
    planRoutineDays(historical, at);
    try {
      assertResidentNarrationCurrent(historical, narration);
      return historical;
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("resident narration native authority changed"))
        throw error;
      const captured = planningView(
        { ...state, ...structuredClone(world), visitors: world.visitors ?? [], clock: null },
        state.returnCatchup?.batch?.simulationPace,
      );
      restoreCapturedAgendaDay(captured, at);
      planRoutineDays(captured, at);
      assertResidentNarrationCurrent(captured, narration);
      return captured;
    }
  }
  async function planningModel() {
    return ports.villagesLanguageModels().resolveForRequest({
      connectionId: await ports.villagesConnectionIdFor("system"),
    });
  }
  // Plan with less optional history, without silently cutting character cards, facts or protections.
  // Connection availability belongs to job execution. Recheck the exact messages there on every attempt.
  async function recallCheck(state: VillageState) {
    const model = await planningModel().catch(() => undefined);
    return (context: ResidentPlanningContext, share: number) => {
      if (!share) return;
      const messages = buildResidentPlanningMessages(context);
      const sample = measureAutomaticInput(model, messages, 4096, { type: "json_object" }, state, "routine", false);
      if (sample.blocked || sample.estimate > AUTOMATIC_INPUT_TARGET)
        throw new RecallCapacityError("Trim optional recall before reserving an automatic review.");
    };
  }
  async function reconcile(now: Date, dueOnly = false, simulationStep?: string): Promise<boolean | void> {
    const live = await ports.readVillageState({ memories: true }),
      state = planningView(live, stepPace(live, simulationStep)),
      dateKey = activityDate(state, now),
      allowance = planningAllowance(state);
    if (!foundingActivityReady(state) || !allowance) return;
    const moment = deriveVillageMoment({
        foundedAt: state.foundedAt,
        environment: state.narrative,
        seed: state.seed,
        timeZone: state.timeZone || undefined,
        now,
      }),
      pending = pendingResidents(state),
      conflicts = new Set([...pending, ...absentPlayerConflicts(state, await ports.activeVenueSession(), now)]),
      bookings = state.residentPlans.plans.filter(
        (plan) =>
          (plan.followThrough
            ? !!state.villageLife &&
              plan.status === "completed" &&
              !sceneMeeting(state, plan) &&
              !state.processedActionIds.includes(plan.id + "-encounter")
            : plan.status === "planned" && !state.processedActionIds.includes(plan.id + ":encounter")) &&
          plan.kind === "meeting" &&
          !plan.actors.some((actor) => conflicts.has(actor.id)) &&
          (plan.followThrough || socialContinuationValid(state, plan.id, plan, now)) &&
          plan.dateKey === dateKey &&
          plan.startMinute <= moment.minuteOfDay &&
          plan.endMinute > moment.minuteOfDay,
      );
    const used = activityUsed(state, dateKey);
    const run = state.eventAttempts?.simulation;
    const remainingRequests = simulationStep ? (run ? run.limit - run.used : 0) : allowance;
    let queued = 0;
    const planningSlot = (subjectId: string) =>
      simulationStep
        ? ports.backgroundJobSnapshot("resident-planning", subjectId)
        : ports.prepareResidentPlanningSlot(subjectId, dateKey);
    for (const due of bookings.length ? bookings : [undefined]) {
      if (used + queued >= allowance || queued >= remainingRequests) break;
      if (
        !eventAttemptAvailable(
          state,
          dateKey,
          now.getTime(),
          undefined,
          simulationStep,
          due?.followThrough ? due.id + "-encounter" : undefined,
        )
      )
        continue;
      const turn = state.villageLife && !due && !dueOnly ? planningTurn(state, now, pending, conflicts) : undefined;
      const protectedTurn = turn && turn.optional() <= 0;
      const independent =
        state.villageLife &&
        !due &&
        !dueOnly &&
        (protectedTurn ||
          used % 2 === 0 ||
          state.residentPlans.invitations?.some((note) => note.offers.some((p) => socialPlanValid(state, p, now))))
          ? residentPlanningOpportunity(state, moment, state.simulatedThrough, conflicts, pending, turn)
          : null;
      if (protectedTurn && !independent) return;
      let followup;
      if (!due && !dueOnly) {
        if (!independent)
          for (const row of Object.values(state.residentPlans.activities ?? {}).toReversed()) {
            if (
              row.outcome !== "pending" ||
              !followupInWindow(row, now) ||
              conflicts.has(row.resident.id) ||
              !followupMoments(state, row, now.toISOString()).length
            )
              continue;
            const work = await planningSlot("activity:" + row.id);
            if (
              work?.seed === state.seed &&
              ["queued", "running", "failed", "interrupted", "paused"].includes(work.status)
            )
              continue;
            followup = row;
            break;
          }
      }
      if (dueOnly && !due) return false;
      const subjectId = due ? "social:" + due.id : followup ? "activity:" + followup.id : "village",
        prior = await planningSlot(subjectId);
      if (prior?.seed === state.seed && ["queued", "running", "failed", "interrupted", "paused"].includes(prior.status))
        continue;
      const sources = due ? sharedPurpose(state, due, now) : [];
      const opportunity = due
        ? {
            id: due.id + (due.followThrough ? "-encounter" : ":encounter"),
            kind: "encounter" as const,
            startsAt: now.toISOString(),
            endsAt: now.toISOString(),
            actorIds: due.actors.map((actor) => actor.id),
            venueId: due.venueId,
            zoneId: due.zoneId,
            facts: [
              "An accepted free-time plan is happening now.",
              ...(sources.length ? meetingFacts(state, due) : []),
            ],
          }
        : followup
          ? {
              id: followup.id,
              kind: "activity" as const,
              actorIds: [followup.resident.id],
              startsAt: now.toISOString(),
              endsAt: now.toISOString(),
              venueId: "",
              facts: [],
            }
          : (independent ??
            residentPlanningOpportunity(state, moment, state.simulatedThrough, conflicts, pending, turn));
      if (!opportunity || state.processedActionIds.includes(opportunity.id)) continue;
      // The slot can close after this tick read its Village snapshot.
      if (
        prior?.seed === state.seed &&
        prior.closedReview &&
        readResidentPlanningInput(prior.input).context.narration.opportunity.id === opportunity.id
      )
        continue;
      // A shared Zone can become visible just before attendance settles.
      // Only the booking path may admit a conversation for a reserved meeting.
      if (!due && opportunity.id.startsWith("social-plan-")) continue;
      const checkRecall = await recallCheck(state);
      const input = fitOptionalRecall((share) => {
        const context = contextFor(state, opportunity, false, share, conflicts, !!due?.followThrough);
        for (const source of sources) rememberPlan(context.narration.context, source);
        if (followup)
          context.activity = {
            ...(followup.purpose ? { purpose: followup.purpose } : {}),
            ...(keepsakeAvailable(state, followup, now.toISOString()) ? {} : { recentKeepsake: true as const }),
            moments: activityMoments(state, followup),
          };
        if (due) context.plans = [];
        checkRecall(context, share);
        return readResidentPlanningInput({
          ...(share < 1 ? { reducedRecall: true as const } : {}),
          format: 1,
          context,
          dateKey,
          reviewBasis: state.eventAttempts?.lastAttemptAt || "",
          ...(due && !due.followThrough ? { socialPlan: due } : {}),
        });
      });
      await ports.queueBackgroundJob({
        kind: "resident-planning",
        subjectId,
        seed: state.seed,
        revision: [dateKey, used, repeatingWeek(state, simulationStep)].filter((part) => part !== undefined).join(":"),
        finite: false,
        label: followup ? "Activity follow-up" : "Resident activity",
        automaticDate: dateKey,
        ...(simulationStep ? { simulationStep } : {}),
        input,
      });
      queued++;
    }
    return queued > 0;
  }
  async function queueReturnOpportunity(
    batchId: string,
    opportunity: ResidentPlanningOpportunity,
    capture: ReturnCatchupCapture,
  ) {
    const state = await ports.readVillageState({ memories: true }),
      batch = state.returnCatchup?.batch,
      eventAt = Date.parse(opportunity.startsAt),
      returnAt = Date.parse(batch?.until || ""),
      followup = opportunity.kind === "activity";
    if (
      batch?.id !== batchId ||
      batch.status !== "running" ||
      batch.from !== capture.at ||
      returnCaptureRevision(state.returnCatchup?.capture) !== returnCaptureRevision(capture) ||
      !batch.opportunities?.some((row) => memoryHash(row) === memoryHash(opportunity)) ||
      !Number.isFinite(eventAt) ||
      !Number.isFinite(returnAt) ||
      eventAt < Date.parse(capture.at) ||
      eventAt > returnAt ||
      returnAt > villageNow().getTime() ||
      opportunity.startsAt !== opportunity.endsAt ||
      (followup
        ? eventAt !== returnAt
        : !["encounter", "routine"].includes(opportunity.kind) ||
          !departureContinuityAvailable(capture, state, opportunity))
    )
      throw new ReturnOpportunityUnavailable(
        "The historical opportunity is no longer supported by its departure capture.",
      );
    const source = followup
      ? state
      : planningView(
          { ...state, ...structuredClone(capture.world), visitors: capture.world.visitors ?? [], clock: null },
          batch.simulationPace,
        );
    if (!followup)
      planRoutineDays(
        source,
        new ZonedDate(opportunity.startsAt, source.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
      );
    let followupContext: ResidentPlanningContext["activity"];
    if (followup) {
      const activity = state.residentPlans.activities?.[opportunity.id];
      const prior = await ports.backgroundJobSnapshot("resident-planning", "activity:" + opportunity.id);
      const moments = activity && followupMoments(state, activity, opportunity.endsAt);
      if (prior?.seed === state.seed)
        throw new ReturnOpportunityUnavailable("This follow-up already has its own saved request.");
      if (!activity || activity.outcome !== "pending" || !moments?.length)
        throw new ReturnOpportunityUnavailable("The Activity’s witnessed moments are unavailable.");
      followupContext = {
        ...(activity.purpose ? { purpose: activity.purpose } : {}),
        ...(keepsakeAvailable(state, activity, opportunity.endsAt) ? {} : { recentKeepsake: true as const }),
        moments,
      };
    }
    const checkRecall = await recallCheck(state);
    const input = fitOptionalRecall((share) => {
      // Preserve the frozen opportunity for revision checks. Recall the accepted terms
      // separately, using only evidence available at the time of the encounter.
      const booking =
        opportunity.kind === "encounter" &&
        source.residentPlans.plans.find(
          (p) =>
            p.followThrough &&
            p.kind === "meeting" &&
            (p.status === "planned" || p.status === "completed") &&
            opportunity.actorIds.length === p.actors.length &&
            p.id + "-encounter" === opportunity.id &&
            p.venueId === opportunity.venueId &&
            p.zoneId === opportunity.zoneId &&
            p.actors.every(
              (a) =>
                opportunity.actorIds.includes(a.id) && findCardCharacter(source, a.id)?.incarnation === a.incarnation,
            ),
        );
      const context = contextFor(source, opportunity, !followup, share, undefined, !!booking);
      if (booking) {
        const evidence = sharedPurpose(source, booking, new Date(opportunity.endsAt));
        if (evidence.length) context.recalledTerms = meetingFacts(source, booking);
        for (const view of evidence) rememberPlan(context.narration.context, view);
      }
      if (followupContext) context.activity = followupContext;
      checkRecall(context, share);
      return readResidentPlanningInput({
        ...(share < 1 ? { reducedRecall: true as const } : {}),
        format: 1,
        context,
        dateKey: batch.budgetDate,
        catchup: {
          batchId,
          captureRevision: returnCaptureRevision(capture),
          until: batch.until!,
          world: capture.world,
        },
      });
    });
    assertCurrent(state, input);
    await ports.queueBackgroundJob({
      kind: "resident-planning",
      subjectId: returnCatchupSubject(batchId, opportunity.id),
      seed: state.seed,
      revision: batchId + ":" + opportunity.id,
      finite: false,
      label: "Return catch-up",
      automaticDate: batch.budgetDate,
      input,
    });
  }
  async function fitPlanningRequest(input: ResidentPlanningInput, retry?: GenerationRetry) {
    const model = await planningModel(),
      messages = buildResidentPlanningMessages(input.context),
      limitedReply =
        input.catchup && retry?.previousFailure?.cause === "output_limit" ? retry.previousFailure : undefined,
      sourceRetry = input.catchup && isResidentSourceFailure(retry?.previousFailure),
      reasoningEffort = "none" as const,
      previousLimit =
        limitedReply?.requestedOutputTokens ?? limitedReply?.responseDiagnostics?.requestedOutputTokens ?? 4096,
      output = limitedReply || sourceRetry ? 8192 : 4096,
      requested = Math.min(model.maxOutputTokens ?? output, output),
      fitted = fitVenueWritingMessages(
        model,
        [{ text: String(messages[0].content) }],
        String(messages[1].content),
        requested,
        "System",
      ),
      maxTokens = Math.min(requested, fitted.maxTokens ?? requested);
    if (
      limitedReply &&
      (maxTokens < previousLimit ||
        (maxTokens === previousLimit &&
          (limitedReply.responseDiagnostics?.responseLength !== 0 || retry?.previousReasoning === reasoningEffort)))
    )
      throw new WorkFailureError({
        cause: "insufficient_budget",
        stage: "resident-planning",
        message: "The configured connection needs a higher output limit to retry catch-up.",
        requestedOutputTokens: maxTokens,
      });
    return { model, messages: fitted.messages, maxTokens, reasoningEffort };
  }
  function readReply(payload: unknown, context: ResidentPlanningContext) {
    const proposal = readResidentPlanningProposal(payload, context);
    if (
      proposal.reflection &&
      (!proposal.reflection.text.trim() ||
        !context.narration.actors.some((actor) => actor.id === proposal.reflection?.actorId))
    ) {
      throw new WorkFailureError({
        cause: "invalid_reply",
        stage: "resident-planning",
        message: "The reflection needs a captured resident and a private thought.",
      });
    }
    if (proposal.encounter !== undefined) {
      try {
        validateEncounterTranscript(proposal.encounter, context.narration, proposal.commands.length);
      } catch {
        throw new WorkFailureError({
          cause: "invalid_reply",
          stage: "resident-planning",
          message: "Villages couldn't verify the lines in this encounter.",
        });
      }
    }
    return proposal;
  }
  function readPurchased(
    completion: Awaited<ReturnType<typeof ports.completeWithRoom>>,
    context: ResidentPlanningContext,
    maxTokens?: number,
    model?: Parameters<typeof responseDiagnostics>[0],
  ) {
    const failure = completionFailure(completion, "resident-planning", maxTokens);
    const payload = failure
      ? failure.cause === "output_limit" && context.personal?.intentions && !context.personal.reply && !context.catchup
        ? completeModelObject(completion.content)
        : null
      : extractModelJsonObject(completion);
    if (!payload)
      throw new WorkFailureError({
        ...failure,
        cause: failure?.cause ?? "invalid_json",
        stage: "resident-planning",
        message: failure?.message ?? "Resident activity returned no usable result. Retry unfinished work explicitly.",
        ...(model &&
          maxTokens !== undefined && {
            responseDiagnostics: responseDiagnostics(model, completion, maxTokens, payload),
          }),
      });
    try {
      return {
        proposal: readReply(payload, context),
        responseDigest: memoryHash(completion.content),
      };
    } catch (error) {
      throw new WorkFailureError({
        ...(failure ??
          (error instanceof WorkFailureError
            ? error.failure
            : { cause: "missing_result", stage: "resident-planning", message: String(error).slice(0, 2000) })),
        ...(model &&
          maxTokens !== undefined && {
            responseDiagnostics: responseDiagnostics(model, completion, maxTokens, payload),
          }),
      });
    }
  }
  const handler: Handler = {
    authority: "raw",
    reserve(state, raw) {
      const input = readResidentPlanningInput(raw);
      memoryRequire(
        input.context.bookedMeeting ||
          input.reviewBasis === undefined ||
          input.reviewBasis === (state.eventAttempts?.lastAttemptAt || ""),
        "automatic activity opportunity was already used",
      );
    },
    async beforeRetry(raw, retry) {
      if (retry.previousFailure?.cause !== "output_limit" && !isResidentSourceFailure(retry.previousFailure)) return;
      const input = readResidentPlanningInput(raw);
      if (input.catchup) await fitPlanningRequest(input, retry);
    },
    async generate(raw, retry) {
      const input = readResidentPlanningInput(raw);
      // Historical formats can replay a purchased result, never issue a mismatched request.
      const { personal, bookedMeeting, inPassing, groundedChoices } = input.context;
      if (
        (personal || bookedMeeting || inPassing) &&
        (groundedChoices !== 5 ||
          (personal && (!personal.intentions || (!personal.reply && !personal.initiative?.soloCodes))))
      ) {
        throw new ObsoleteBackgroundWork("This planning request belongs to an earlier preview.");
      }
      const state = await ports.readVillageState({ memories: true });
      assertCurrent(state, input);
      const active = await ports.activeVenueSession(),
        conflicts = absentPlayerConflicts(state, active, new Date(input.context.narration.context.at));
      const overlapsScene =
        !input.context.personal && input.context.narration.actors.some((actor) => conflicts.has(actor.id));
      if (overlapsScene && (input.context.narration.room?.soloEntry || input.context.narration.room?.soloWish))
        throw new ObsoleteBackgroundWork("The resident entered a live Scene.");
      if (input.catchup && overlapsScene) throw new ReturnOpportunityUnavailable("The resident entered a live Scene.");
      memoryRequire(!overlapsScene, "resident entered a live Scene");
      // A pre-freeze save may already have passed the appointment before the player retried.
      // Keep the immutable capture for recovery, but never offer an expired slot to a new generation.
      const checkOffers = (current: VillageState) => {
        if (
          !input.catchup &&
          input.context.narration.actors.some(
            (a) =>
              current.visitors?.some((v) => v.characterId === a.id) &&
              !tripParticipants(current, villageNow()).some((person) => person.characterId === a.id),
          )
        )
          throw new ObsoleteBackgroundWork("The Visitor left.");
        if (
          input.context.personal &&
          (input.context.plans.some((p) => !socialPlanValid(current, p, villageNow())) ||
            input.context.personal.life?.focus.some(
              (f) => f.alone && !socialPlanValid(current, f.alone, villageNow()),
            ) ||
            input.context.personal.counters?.some(({ plan }) => !socialPlanValid(current, plan, villageNow())))
        )
          throw new ObsoleteBackgroundWork("The offered times changed.");
      };
      checkOffers(state);
      const checkpointId = "resident-planning:gm:" + input.context.narration.opportunity.id;
      const stored = readSavedBackgroundStep(checkpointId);
      if (stored) return readPurchased(stored.response, input.context, stored.requestedOutputTokens);
      const { model, messages, maxTokens, reasoningEffort } = await fitPlanningRequest(input, retry),
        completion = await ports.completeWithRoom(model, messages, maxTokens, {
          responseFormat: { type: "json_object" },
          reasoningEffort,
          checkpointId,
          beforeBackgroundDispatch: async () => {
            const latest = await ports.readVillageState({ memories: true });
            if (input.context.activity) {
              const activity = latest.residentPlans.activities?.[input.context.narration.opportunity.id];
              const at = villageNow();
              if (
                !activity ||
                !followupInWindow(activity, at) ||
                !followupMoments(latest, activity, at.toISOString()).length
              ) {
                if (input.catchup) throw new ReturnOpportunityUnavailable("The reason for following up changed.");
                throw new ObsoleteBackgroundWork("The reason for following up changed.");
              }
            }
            checkOffers(latest);
            assertCurrent(latest, input);
            const conflicts = absentPlayerConflicts(
              latest,
              await ports.activeVenueSession(),
              new Date(input.context.narration.context.at),
            );
            const overlapsScene =
              !input.context.personal && input.context.narration.actors.some((actor) => conflicts.has(actor.id));
            if (overlapsScene && (input.context.narration.room?.soloEntry || input.context.narration.room?.soloWish))
              throw new ObsoleteBackgroundWork("The resident entered a live Scene.");
            if (input.catchup && overlapsScene)
              throw new ReturnOpportunityUnavailable("The resident entered a live Scene.");
            memoryRequire(!overlapsScene, "resident entered a live Scene");
          },
          usagePurpose: "background",
          temperature: input.context.personal?.intentions && !input.context.personal.reply ? 0.2 : 0.85,
        });
      return readPurchased(completion, input.context, maxTokens, model);
    },
    recoverSavedResult(raw, steps) {
      const input = readResidentPlanningInput(raw),
        saved = steps.filter(
          (step) =>
            step.status === "completed" &&
            step.key === "resident-planning:gm:" + input.context.narration.opportunity.id,
        );
      memoryRequire(saved.length === 1 && saved[0].response, "resident activity needs its exact saved GM response");
      return readPurchased(
        saved[0].response,
        input.context,
        saved[0].timing?.requestedOutputTokens ?? saved[0].responseDiagnostics?.requestedOutputTokens,
      );
    },
    valid(state, raw, admission) {
      const input = readResidentPlanningInput(raw),
        id = input.context.narration.opportunity.id;
      if (state.seed !== input.context.narration.context.seed) return false;
      if (input.context.activity && state.residentPlans.activities?.[id]?.outcome !== "pending")
        return !!state.residentPlans.activities?.[id];
      if (state.processedActionIds.includes(id)) return true;
      assertCurrent(state, input);
      return (
        !!input.catchup ||
        admission?.activityDate === input.dateKey ||
        !!state.eventAttempts?.attempts.some(
          (row) => row.id === admission?.activityAttemptId && row.date === input.dateKey && !row.batchId,
        ) ||
        localDateKey(
          new ZonedDate(state.simulatedThrough, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
        ) <= input.dateKey
      );
    },
    apply(state, raw, saved, job) {
      let reusedWish: string | undefined;
      const input = readResidentPlanningInput(raw),
        choice = saved.proposal as { intent?: object; reconsider?: unknown },
        proposal = readResidentPlanningProposal(
          input.context.personal
            ? choice.reconsider !== undefined
              ? { ...choice.intent, reconsider: choice.reconsider }
              : choice.intent
            : saved.proposal,
          input.context,
          "saved-intent",
        ),
        capture = input.context.narration,
        opportunity = capture.opportunity,
        replayed = state.processedActionIds.includes(opportunity.id);
      if (input.context.activity && state.residentPlans.activities?.[opportunity.id]?.outcome !== "pending") return;
      memoryRequire(
        typeof saved.responseDigest === "string" && /^[a-f0-9]{64}$/.test(saved.responseDigest),
        "resident response lost its source digest",
      );
      if (!replayed) assertCurrent(state, input);
      const next = {
          ...state,
          villagers: structuredClone(state.villagers),
          residences: structuredClone(state.residences),
          residentPlans: structuredClone(state.residentPlans),
          returnCatchup: structuredClone(state.returnCatchup),
        },
        at = villageNow().toISOString();
      let encounterOutcome:
        | {
            encounter: typeof proposal.encounter;
            episodeId: string;
            memoryVersionIds: string[];
            skippedUpdates: number;
          }
        | undefined;
      if (proposal.mail) {
        const from = continuityActor(next, proposal.mail.senderId)!,
          to = continuityActor(next, "player")!;
        const letterId = "resident-mail-" + memoryHash([state.seed, opportunity.id]).slice(0, 32);
        const writer = continuityHolderKey(from);
        const activity = input.context.activity && next.residentPlans.activities?.[opportunity.id];
        const momentUnits = activity ? activityMoments(next, activity).map(({ unit }) => unit) : [];
        if (input.context.personal) {
          memoryRequire(
            capture.context.subjects.some((a) => a.id === to.id && a.incarnation === to.incarnation),
            "Letter recipient changed",
          );
        }
        const mailContext = input.context.personal
          ? {
              ...capture.context,
              actors: [...capture.context.actors, { id: to.id, incarnation: to.incarnation }],
              references: capture.context.references.filter(
                (a) =>
                  a.id !== to.id && capture.context.provenance[continuityHolderKey({ kind: "actor", ...a })]?.length,
              ),
            }
          : momentUnits.length
            ? {
                ...capture.context,
                provenance: {
                  ...capture.context.provenance,
                  [writer]: [...new Set([...(capture.context.provenance[writer] ?? []), ...momentUnits])],
                },
              }
            : capture.context;
        acceptResidentLetter(
          next,
          mailContext,
          {
            id: letterId,
            at: capture.context.at,
            from,
            to,
          },
          proposal.mail.text,
          opportunity.id,
          { keep: proposal.keep, requires: proposal.requires },
          saved.responseDigest,
          at,
          capture.room
            ? {
                holder: capture.room.holder,
                provenance: capture.room.provenance,
                fingerprint: capture.room.fingerprint,
                protectedRoots: capture.room.protections.map((row) => row.id),
              }
            : undefined,
        );
        if (input.context.activity) {
          const activity = next.residentPlans.activities![opportunity.id];
          activity.outcome = "letter";
          if (proposal.mail.keepsake && keepsakeAvailable(next, activity, at))
            activity.keepsake = { letterId, ...proposal.mail.keepsake };
        }
      } else if (input.context.activity) {
        next.residentPlans.activities![opportunity.id].outcome = "quiet";
      } else {
        const target =
          input.catchup && capture.historical
            ? projectAdmittedHistory(
                next,
                input.catchup.world,
                capture,
                new ZonedDate(
                  capture.context.at,
                  input.catchup.world.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
                ),
              )
            : next;
        const fiction = {
          ...(proposal.discovery ? { discovery: proposal.discovery } : {}),
          ...(proposal.encounter ? { encounter: proposal.encounter } : {}),
          ...(proposal.reflection ? { reflection: proposal.reflection } : {}),
          keep: proposal.keep,
          requires: proposal.requires,
          commands: proposal.commands,
        };
        const accepted = acceptResidentNarration(target, capture, fiction, saved.responseDigest, at);
        if (accepted.held)
          throw new WorkFailureError({
            cause: "unsupported_outcome",
            stage: "resident-effects",
            message: "Resident activity held: a required effect has no valid evidence.",
            detail: accepted.rejected
              .map((row) => row.id + ": " + row.reason)
              .join("; ")
              .slice(0, 2000),
          });
        if (input.catchup && proposal.encounter && accepted.episode) {
          encounterOutcome = {
            encounter: structuredClone(proposal.encounter),
            episodeId: accepted.episode.id,
            memoryVersionIds: [...accepted.episode.continuityVersionIds],
            skippedUpdates: accepted.rejected.length,
          };
        }
        reusedWish = accepted.reusedWish;
        next.continuity = target.continuity;
        next.episodes = target.episodes;
      }
      if (replayed) return;
      const now = new ZonedDate(villageNow(), state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
      if (proposal.planWishId) {
        const wish = next.continuity.records.find((row) => row.id === proposal.planWishId);
        memoryRequire(
          wish?.owner &&
            capture.context.supplied.some((target) => target.id === wish.id && target.recordRevision === wish.revision),
          "meetup Wish changed",
        );
      }
      const intent = proposal.intent;
      const sent = intent && "invite" in intent ? intent : undefined;
      const by = opportunity.actorIds[0]!;
      // A resident can move on without writing an interpretation. Retire the
      // prompt once, without inventing a thought or modifying a Wish.
      const meeting = input.context.personal?.meetingReview;
      if (proposal.reconsider === null && meeting) {
        const review = meetingReview(state, capture.context, by, !!meeting.personal, meeting);
        for (const { planId, evidence } of review?.covered ?? []) {
          const attended = next.residentPlans.plans.find((p) => p.id === planId);
          if (attended)
            attended.meetingReviews = [...(attended.meetingReviews ?? []).filter((r) => r.by !== by), { by, evidence }];
        }
      }
      const considered = intent && "outcome" in intent ? intent.outcome : undefined;
      const finished =
        considered?.kind === "unchanged"
          ? considered.visit
          : !meeting &&
              !considered &&
              !proposal.reconsider &&
              input.context.personal?.life &&
              intent &&
              !("letter" in intent)
            ? input.context.personal.recent?.find((v) => v.review)?.review
            : undefined;
      if (finished) {
        const evidence = capture.context.historical[finished];
        const version = next.continuity.versions.find((v) => v.id === evidence?.unitId);
        const reviewed = next.residentPlans.plans.find(
          (plan) =>
            plan.personal &&
            !plan.continuation?.hold &&
            plan.status === "completed" &&
            plan.actors[0]?.id === by &&
            plan.actors[0].incarnation === findCardCharacter(next, by)?.incarnation &&
            version?.sources.some((s) => s.kind === "native" && s.committedReceiptId === plan.id + ":attendance"),
        );
        if (reviewed) reviewed.reviewed = true;
      }
      const personal = input.context.personal;
      const focus =
        personal?.exact && intent && "continue" in intent && intent.continue
          ? personal.life?.focus.find((_, i) => intent.continue === "A" + (i + 1))
          : undefined;
      const overlaps = (p: (typeof input.context.plans)[number]) => focus && focusOverlap(p, focus) > 0;
      const carries = input.context.plans.some(
        (p) => p.id === (proposal.resolvedOffer?.id ?? sent?.invite ?? proposal.planId) && overlaps(p),
      );
      const mark = (p: (typeof input.context.plans)[number]) =>
        carries && focus?.key && overlaps(p) ? { ...p, continuation: { owner: by, key: focus.key } } : p;
      const first = input.context.plans.find((p) => p.id === (proposal.resolvedOffer?.id ?? sent?.invite));
      const to = first?.actors.find((a) => a.id !== by)?.id;
      const residentName = (id: string) => findCardCharacter(next, id)!.cardSnapshot.name;
      const newAim =
        intent && ("visit" in intent || "invite" in intent) && intent.wish && !proposal.planWishId
          ? next.continuity.versions
              .slice(state.continuity.versions.length)
              .find(
                (v) =>
                  v.class === "desire" &&
                  !v.closed &&
                  !v.parentId &&
                  next.continuity.records.some(
                    (record) =>
                      record.id === v.rootId &&
                      record.owner?.id === by &&
                      record.owner.incarnation === capture.actors[0]?.incarnation,
                  ),
              )
          : undefined;
      const linkedWish = proposal.planWishId ?? newAim?.rootId ?? reusedWish;
      if (sent && to && first) {
        const message = sent.message ?? sent.activity!;
        const offers = input.context.plans
          .filter((p) => p.id === first.id || p.id === (proposal.resolvedOffer?.alternative ?? sent.alternative))
          .sort((a, b) => Number(b.id === first.id) - Number(a.id === first.id));
        const live = offers.filter((p) => socialPlanValid(next, p, now));
        if (personal?.initiative?.linkedContacts === 2 && sent.intention && "take" in sent.intention) {
          if (!live.length) throw new ObsoleteBackgroundWork("The invitation time passed.");
          const code = sent.intention.take;
          const original = personal.intentions?.find((_, i) => code === "I" + (i + 1));
          memoryRequire(
            original &&
              next.continuity.versions
                .slice(state.continuity.versions.length)
                .some((v) => v.rootId === original && v.closed?.reason === "ended"),
            "The invitation did not close its selected intention",
          );
        }
        const note = {
          id: opportunity.id,
          by,
          to,
          offers: live.map((p) => ({
            ...mark(p),
            purpose: message,
            ...(input.context.groundedChoices === 5
              ? {
                  agreement: {
                    invitedBy: by,
                    ...(personal?.initiative?.linkedContacts === 2 ? { addressed: true as const } : {}),
                    ...(sent.requireHere ? { requireHere: true as const } : {}),
                  },
                }
              : {}),
            ...(linkedWish ? { wishId: linkedWish, wishVersion: meetingAimVersion(next, p, linkedWish)?.v.id } : {}),
          })),
          activity: message,
        };
        const pending = (next.residentPlans.invitations ?? []).filter((n) =>
          n.offers.some((p) => socialPlanValid(next, p, now)),
        );
        // Sending does not grant consent or reserve either calendar.
        if (live.length) next.residentPlans.invitations = [...pending, note];
        const slot = live[0] ?? first;
        const place = planLocation(next, slot);
        retainNativeFact(
          next,
          {
            id: opportunity.id + ":invitation",
            kind: "meeting",
            targetId: slot.id,
            revision: 1,
            text:
              residentName(by) +
              " privately invited " +
              residentName(to) +
              " to meet at " +
              place +
              " on " +
              slot.dateKey +
              " from " +
              clock(slot.startMinute) +
              " to " +
              clock(slot.endMinute) +
              ". " +
              (personal?.initiative?.linkedContacts === 2
                ? residentName(by) + " originally proposed: " + JSON.stringify(message)
                : message) +
              (live.length ? "" : " The time passed before an answer."),
            witnesses: [by, to],
            observedBy: [by, to],
          },
          at,
          { about: [by, to], current: false },
        );
      }
      if (input.context.personal?.reply) {
        next.residentPlans.invitations = next.residentPlans.invitations?.filter(
          (n) => n.id !== input.context.personal!.reply!.id,
        );
      }
      const counter =
        intent && "counter" in intent && intent.counter && intent.instead && personal?.reply && !personal.reply.counter
          ? personal.counters?.find((_, i) => intent.counter === "T" + (i + 1))
          : undefined;
      const counterOpen = !!counter && socialPlanValid(next, counter.plan, now);
      if (counter && counterOpen && personal?.reply && intent && "instead" in intent && intent.instead) {
        const original = input.context.plans[0]!;
        const sameRoom = original.venueId === counter.plan.venueId && original.zoneId === counter.plan.zoneId;
        next.residentPlans.invitations = [
          ...(next.residentPlans.invitations ?? []),
          {
            id: opportunity.id,
            by,
            to: personal.reply.by,
            activity: intent.instead,
            counter: true,
            offers: [
              {
                ...counter.plan,
                purpose: intent.instead,
                ...(input.context.groundedChoices === 5
                  ? {
                      ...(sameRoom && original.wishId
                        ? { wishId: original.wishId, wishVersion: original.wishVersion }
                        : {}),
                      agreement: {
                        invitedBy: personal.reply.by,
                        countered: true as const,
                        ...(sameRoom && original.agreement?.addressed ? { addressed: true as const } : {}),
                        ...(original.agreement?.requireHere ? { requireHere: true as const } : {}),
                      },
                    }
                  : {}),
              },
            ],
          },
        ];
      }
      const invite = proposal.invitation;
      const alone =
        intent && "timeAlone" in intent && intent.timeAlone
          ? personal?.life?.focus.find((_, i) => intent.timeAlone === "A" + (i + 1))?.alone
          : undefined;
      // The declined offer is the only public decision. The reservation belongs to its recipient.
      if (alone) acceptSocialPlan(next, [alone], alone.id, now, undefined, job?.simulation);
      const selectedId =
        input.context.inPassing && proposal.planId && !socialPlanValid(next, input.context.plans[0]!, now)
          ? undefined
          : invite
            ? invite.answer === "counter"
              ? invite.alternative
              : invite.answer === "accept"
                ? invite.offer
                : undefined
            : proposal.planId;
      acceptSocialPlan(
        next,
        intent && "visit" in intent
          ? input.context.plans.map((p) =>
              p.id === selectedId && p.personal
                ? {
                    ...mark(p),
                    ...(linkedWish ? { wishVersion: meetingAimVersion(next, p, linkedWish)?.v.id } : {}),
                    ...(intent.company === "private" ? { privateTime: true as const } : {}),
                  }
                : p,
            )
          : input.context.plans,
        selectedId,
        now,
        linkedWish,
        job?.simulation,
      );
      if (invite) {
        const ids = [invite.by, invite.to],
          plan = input.context.plans.find((p) => p.id === (selectedId ?? invite.offer))!;
        const names = ids.map(residentName);
        const place = planLocation(next, plan);
        retainNativeFact(
          next,
          {
            id: opportunity.id + ":invitation",
            kind: "meeting",
            targetId: plan.id,
            revision: 1,
            text:
              (plan.agreement?.countered
                ? names[1] + " privately invited " + names[0] + " to meet. " + names[0] + " proposed revised terms. "
                : names[0] + " privately invited " + names[1] + " to meet. ") +
              (invite.answer === "decline"
                ? names[1] + " declined."
                : invite.answer === "counter"
                  ? "They agreed on a different slot."
                  : "They agreed.") +
              " " +
              place +
              ", " +
              plan.dateKey +
              " " +
              clock(plan.startMinute) +
              " to " +
              clock(plan.endMinute) +
              "." +
              (personal?.reply
                ? " " +
                  (plan.agreement?.addressed
                    ? residentName(plan.agreement.invitedBy) +
                      " originally proposed: " +
                      JSON.stringify(personal.reply.activity)
                    : personal.reply.activity)
                : "") +
              (intent && "instead" in intent && intent.instead && (!counter || counterOpen)
                ? " " +
                  names[1] +
                  (plan.agreement?.addressed &&
                  counter &&
                  plan.venueId === counter.plan.venueId &&
                  plan.zoneId === counter.plan.zoneId
                    ? " suggested another time for the same proposal."
                    : " suggested instead: " + intent.instead) +
                  (counter
                    ? " " +
                      counter.place +
                      " on " +
                      counter.plan.dateKey +
                      " from " +
                      clock(counter.plan.startMinute) +
                      " to " +
                      clock(counter.plan.endMinute) +
                      ". Awaiting an answer."
                    : "")
                : ""),
            witnesses: ids,
            observedBy: ids,
          },
          at,
          { about: ids, current: false },
        );
      }
      if (input.socialPlan) {
        memoryRequire(!!proposal.encounter, "due encounter must preserve its accepted plan");
        completeSocialPlan(
          next,
          input.socialPlan,
          opportunity.actorIds,
          opportunity.venueId,
          opportunity.zoneId!,
          new ZonedDate(capture.context.at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
        );
      }
      for (const request of proposal.housingRequests) {
        const venue = next.venues.find((row) => row.id === request.venueId);
        memoryRequire(
          venue &&
            !venue.occupancy.playerHome &&
            !venueResidentIds(venue).length &&
            venueZones(venue).some((zone) => zone.kind !== "exterior") &&
            !next.residences.some(
              (row) =>
                row.status !== "current" &&
                (row.characterId === request.characterId || row.proposedVenueId === venue.id),
            ),
          "housing destination changed",
        );
        const residence = residenceProposal(
            next,
            request.characterId,
            venue,
            "villager",
            capture.context.at,
            "",
            opportunity.id + ":" + request.characterId,
          ),
          index = next.residences.findIndex((row) => row.characterId === request.characterId);
        if (index < 0) next.residences.push(residence);
        else next.residences[index] = residence;
      }
      next.lastPlanningDate = next.lastPlanningDate < input.dateKey ? input.dateKey : next.lastPlanningDate;
      next.planningUsage = {
        dateKey: input.dateKey,
        count: (next.planningUsage.dateKey === input.dateKey ? next.planningUsage.count : 0) + 1,
      };
      next.processedActionIds = [...next.processedActionIds, opportunity.id].slice(-256);
      if (input.catchup) {
        const tracking = next.returnCatchup,
          record = tracking?.batch?.records?.find((row) => row.opportunityId === opportunity.id);
        memoryRequire(
          tracking?.capture && tracking.batch?.id === input.catchup.batchId && record,
          "historical resident record changed",
        );
        record.outcome = encounterOutcome ?? structuredClone(proposal);
        record.status = "settled";
        advanceReturnEvidence(tracking.capture, next, matchingReturnEvidence(tracking.capture, state));
      }
      if (next.villageLife || job?.simulation) {
        next.eventAttempts ??= emptyEventAttempts();
        const history = next.eventAttempts.decisions ?? [];
        const decision: ResidentDecision = counterOpen
          ? "counter"
          : sent
            ? "invite"
            : alone && !invite
              ? "protectedTime"
              : intent && "visit" in intent
                ? intent.stopBy
                  ? "stopBy"
                  : "outing"
                : intent && "thought" in intent && intent.wish
                  ? "wish"
                  : invite
                    ? invite.answer === "decline"
                      ? "decline"
                      : invite.answer === "counter" || (input.context.groundedChoices === 5 && personal?.reply?.counter)
                        ? "agreeCounter"
                        : "accept"
                    : proposal.reflection
                      ? "intention"
                      : proposal.encounter
                        ? "conversation"
                        : proposal.mail
                          ? "letter"
                          : proposal.discovery
                            ? "discovery"
                            : "quiet";
        const people =
          sent && to
            ? [by, to]
            : proposal.reflection && !invite
              ? [proposal.reflection.actorId]
              : proposal.mail
                ? [proposal.mail.senderId]
                : invite
                  ? [invite.by, invite.to]
                  : opportunity.actorIds;
        next.eventAttempts.decisions = [
          ...history,
          {
            ...(job?.simulationId ? { simulationId: job.simulationId } : {}),
            ...(input.reducedRecall ? { reducedRecall: true as const } : {}),
            ...(input.context.personal && !input.context.personal.reply
              ? {
                  invitationOffered: input.context.plans.some((p) => p.kind === "meeting"),
                  ...(personal?.exact && intent && "visit" in intent
                    ? {
                        sameOuting: input.context.plans.filter(
                          (p) =>
                            p.kind === "meeting" &&
                            input.context.plans.some(
                              (s) =>
                                s.id === selectedId &&
                                s.dateKey === p.dateKey &&
                                s.startMinute === p.startMinute &&
                                s.endMinute === p.endMinute &&
                                s.venueId === p.venueId &&
                                s.zoneId === p.zoneId,
                            ),
                        ).length,
                      }
                    : {}),
                  companions: new Set(input.context.personal.choices.flatMap((o) => (o.person ? [o.person] : []))).size,
                }
              : {}),
            at: opportunity.endsAt,
            kind: input.context.personal?.reply
              ? "reply"
              : opportunity.id.startsWith("initiative-")
                ? "freeTime"
                : opportunity.id.endsWith("encounter")
                  ? "meeting"
                  : opportunity.kind,
            people,
            source: plannerSource(
              state,
              next,
              opportunity.id,
              people,
              proposal.housingRequests.map((row) => row.venueId),
              !invite && alone ? alone.id : selectedId,
            ),
            result: decision,
            updates: Math.max(0, next.continuity.revision - state.continuity.revision),
            historical: !!input.catchup,
          },
        ].slice(-256);
      }
      Object.assign(state, next);
    },
    afterApply: async (raw) => {
      const input = readResidentPlanningInput(raw);
      if (input.catchup) await ports.afterCatchup?.(input);
    },
    afterFailure: async (raw) => {
      const input = readResidentPlanningInput(raw);
      if (input.catchup) await ports.afterCatchupFailure?.(input);
    },
  };
  async function settleAttendance(now: Date, simulationStep?: string): Promise<void> {
    if (!ports.mutateVillageState) return;
    const state = await ports.readVillageState();
    if (
      !state.residentPlans.plans.some(
        (plan) =>
          plan.followThrough &&
          plan.status === "planned" &&
          (state.villageLife || socialContinuationValid(state, plan.id, plan, now)),
      )
    )
      return;
    const mutate = ports.mutateVillageState;
    const settle = async () => {
      // A live Scene may own positions that the Agenda cannot establish.
      if (!ports.attendanceScene && (await ports.hasActiveScene?.())) return;
      const scene = (await ports.attendanceScene?.()) ?? null;
      await mutate(
        (current) => {
          const at = villageNow();
          if (
            current.seed !== state.seed ||
            current.setupAt !== state.setupAt ||
            (calendarReplay(current, at) && !repeatingWeek(current, simulationStep))
          )
            return;
          recordSocialAttendance(current, at, absentPlayerConflicts(current, scene, at));
          if (
            current.villageLife &&
            (!current.returnCatchup?.batch || ["completed", "cancelled"].includes(current.returnCatchup.batch.status))
          )
            settleElapsedMeetups(current, current.returnCatchup?.capture, at, scene);
        },
        { memories: true },
      );
    };
    await (ports.withSceneNavigation ? ports.withSceneNavigation(settle) : settle());
  }
  return { reconcile, settleAttendance, queueReturnOpportunity, handler };
}
