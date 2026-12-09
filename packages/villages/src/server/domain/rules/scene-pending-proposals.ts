import { currentWorkOffer } from "./venue-access.js";
import { calendarAt, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { availableProposalAppointment, recalledAppointment } from "./agenda-overview.js";
import type { ContinuityView } from "../models/continuity-model.js";
import type { NarrationReadset } from "../models/narration-model.js";
import type { VillageState } from "../models/world.js";
import { asRecord } from "./coerce.js";
import { continuityActor, supportsMutualOffer } from "./continuity-actors.js";
import { memoryHash } from "./memory-integrity.js";
import { assertResidenceAgreement, matchesResidenceCapture } from "./residence-agreement.js";

type Offer = {
  kind: "offer" | "appointment" | "booking";
  bookingRevision?: string;
  canAgree: boolean;
  signed?: true;
  subject?: string;
  meeting?: {
    termsVersionId: string;
    activity: string;
    time: import("../../../shared/contracts/agenda.js").AgendaTime;
  };
  actor: string;
  id: string;
  holders: string[];
  refs: string[];
  revision: number;
};
type Signer = { signed?: true; presentationOnly?: true };
export type SceneProposal =
  | Offer
  | ({ kind: "work"; actor: string; venue: string; id: string } & Signer)
  | ({ kind: "housing"; actor: string; venue: string; person: string } & Signer);
export type ProposalAnswer = "agree" | "decline" | "question" | "defer" | "present" | "counter" | "withdraw";

export function availableProposalAnswers(p: SceneProposal): readonly ProposalAnswer[] {
  if ((p.kind === "work" || p.kind === "housing") && p.presentationOnly) return ["present"];
  if (p.kind === "booking") return ["withdraw", "question", "defer"];
  if (p.kind === "appointment" && p.meeting)
    return p.signed
      ? [...(p.canAgree ? ["present" as const] : []), "counter", "withdraw", "question", "defer"]
      : [...(p.canAgree ? ["agree" as const] : []), "decline", "counter", "question", "defer"];
  if (p.kind === "offer" && p.signed) return ["withdraw", "question", "defer"];
  if (p.signed)
    return p.kind === "appointment" && !p.canAgree ? ["question", "defer"] : ["present", "question", "defer"];
  if (p.kind === "appointment" && !p.canAgree) return ["decline", "question", "defer"];
  return ["agree", "decline", "question", "defer"];
}

export function allowsProposalAnswer(p: SceneProposal, answer: string) {
  return availableProposalAnswers(p).some((allowed) => allowed === answer);
}

export function pendingMutualOffers(
  state: VillageState,
  views: ContinuityView[],
  writers: string[],
  at: string,
): Offer[] {
  const now = new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const bookings = state.residentPlans.appointments ?? [];
  return views.flatMap<Offer>((view) => {
    if (view.holder.kind !== "actor") return [];
    const actor = view.holder.id;
    const offer = view.offer;
    const booked = bookings.find((b) => b.id === view.id && b.resident.id === actor && !b.cancelled);
    if (booked && writers.includes(actor)) {
      const known = views.filter((v) => v.id === view.id && recalledAppointment(state, v, now)?.status === "confirmed");
      const holders = known.flatMap((v) => (v.holder.kind === "actor" ? [v.holder.id] : []));
      if (!holders.includes(actor) || !holders.includes("player") || !booked.termsVersionId) return [];
      return [
        {
          kind: "booking",
          actor,
          id: view.id,
          holders,
          refs: [],
          revision: view.recordRevision,
          canAgree: false,
          meeting: { termsVersionId: booked.termsVersionId, activity: booked.activity, time: booked.time },
          bookingRevision: memoryHash([booked, state.residentPlans.appointmentRepairs?.[booked.id] ?? null]),
        },
      ];
    }
    if (
      !writers.includes(actor) ||
      !view.current ||
      view.repaired ||
      view.version.closed ||
      offer?.state !== "offered" ||
      !offer.participants.some((party) => party.id === actor)
    )
      return [];
    const record = state.continuity.records.find((record) => record.id === view.id);
    const parties = offer.participants.map(({ id }) => id);
    if (
      !record?.offer ||
      !supportsMutualOffer(state, parties) ||
      record.offer.events.some(
        (event) => event.act === "refuse" || event.act === "withdraw" || (event.act === "accept" && event.by === actor),
      ) ||
      !offer.participants.every((party) => continuityActor(state, party.id)?.incarnation === party.incarnation)
    )
      return [];
    const fact = state.continuity.versions.find((v) => v.id === record.offer!.termsVersionId)?.agenda;
    if (fact && (fact.kind !== "offer" || fact.actorId !== actor)) return [];
    if (fact?.kind === "offer" && !meetingStillPending(state, view.id, fact.time, at)) return [];
    const signed = offer.proposer.id === actor;
    if (
      signed &&
      parties.includes("player") &&
      !views.some(
        (row) =>
          row.id === view.id &&
          row.holder.kind === "actor" &&
          row.holder.id === "player" &&
          row.current &&
          !row.repaired &&
          !row.version.closed &&
          row.offer?.state === "offered",
      )
    )
      return [];
    return [
      {
        kind: fact ? ("appointment" as const) : ("offer" as const),
        actor,
        id: view.id,
        holders: views.flatMap((row) =>
          row.id === view.id &&
          row.holder.kind === "actor" &&
          parties.includes(row.holder.id) &&
          (row.holder.id === "player" || writers.includes(row.holder.id)) &&
          row.current &&
          !row.repaired &&
          !row.version.closed &&
          row.offer?.state === "offered"
            ? [row.holder.id]
            : [],
        ),
        refs: [],
        ...(!fact && { subject: view.version.text }),
        revision: record.revision,
        ...(signed && { signed: true as const }),
        ...(fact?.kind === "offer" && {
          meeting: { termsVersionId: record.offer.termsVersionId, activity: fact.activity, time: fact.time },
        }),
        canAgree: !fact || availableProposalAppointment(state, actor, fact.time, at),
      },
    ];
  });
}

export function pendingNativeProposals(
  access: NarrationReadset["access"],
  residence: NarrationReadset["residence"],
  actors: string[],
): SceneProposal[] {
  const work = access.flatMap(({ venueId, authorities }) =>
    authorities.flatMap(({ actorId, workOffers }) =>
      actors.includes(actorId)
        ? workOffers
            .filter(
              (offer) =>
                !offer.approvedIds.includes(actorId) ||
                (offer.requiredIds.includes("player") && !offer.approvedIds.includes("player")),
            )
            .map((offer) => ({
              kind: "work" as const,
              actor: actorId,
              venue: venueId,
              id: offer.id,
              ...(offer.approvedIds.includes(actorId) && { signed: true as const }),
            }))
        : [],
    ),
  );
  const housing = residence.requests
    .filter((request) => request.status === "pending" && request.sleepZone)
    .flatMap((request) =>
      request.requiredIds
        .filter(
          (actor) =>
            actors.includes(actor) &&
            (!request.approvals[actor] || (request.requiredIds.includes("player") && !request.approvals.player)),
        )
        .map((actor) => ({
          kind: "housing" as const,
          actor,
          venue: request.venue,
          person: request.person,
          ...(request.approvals[actor] && { signed: true as const }),
        })),
    );
  return [...work, ...housing];
}

export function proposalEffect(proposal: SceneProposal, answer: "agree" | "decline" | "withdraw", beat: string) {
  const yes = answer === "agree";
  const common = { id: "decision-" + beat, source: [{ segment: beat }] };
  if (proposal.kind === "work")
    return {
      command: {
        ...common,
        at: beat,
        type: "access.decide",
        by: proposal.actor,
        venue: proposal.venue,
        zone: null,
        decision: {
          outcome: "access-management",
          management: { action: "work-decide", offerId: proposal.id, accept: yes },
        },
      },
    };
  if (proposal.kind === "housing")
    return {
      command: {
        ...common,
        at: beat,
        type: "residence.decide",
        by: proposal.actor,
        venue: proposal.venue,
        person: proposal.person,
        approved: yes,
      },
    };
  return {
    keep: {
      id: common.id,
      for: proposal.holders,
      replace: proposal.id,
      source: [{ segment: beat, act: yes ? "accept" : answer === "withdraw" ? "withdraw" : "refuse" }],
      ...(yes
        ? { accept: proposal.actor }
        : { closeOffer: { by: proposal.actor, reason: answer === "withdraw" ? "withdrawn" : "refused" } }),
    },
  };
}

export function matchesProposalEffect(proposal: SceneProposal, effect: Record<string, unknown>) {
  if (proposal.kind === "housing")
    return (
      effect.type === "residence.decide" &&
      effect.by === proposal.actor &&
      effect.person === proposal.person &&
      effect.venue === proposal.venue
    );
  if (proposal.kind === "work") {
    const management = asRecord(asRecord(effect.decision).management);
    return (
      effect.type === "access.decide" &&
      effect.by === proposal.actor &&
      effect.venue === proposal.venue &&
      management.action === "work-decide" &&
      management.offerId === proposal.id
    );
  }
  return (
    (effect.accept === proposal.actor || asRecord(effect.closeOffer).by === proposal.actor) &&
    typeof effect.replace === "string" &&
    (effect.replace === proposal.id || proposal.refs.includes(effect.replace))
  );
}

export function meetingStillPending(
  state: VillageState,
  id: string,
  time: import("../../../shared/contracts/agenda.js").AgendaTime,
  at: string,
) {
  const local = new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  return (
    !state.residentPlans.appointmentRepairs?.[id] &&
    !state.residentPlans.appointments?.some((row) => row.id === id) &&
    calendarAt(local, time.date, time.startMinute) > local
  );
}

export function currentSceneProposal(
  state: VillageState,
  readset: NarrationReadset,
  proposal: SceneProposal,
  at = readset.capturedAt,
  answer?: string,
) {
  if (proposal.kind === "booking") {
    const row = state.residentPlans.appointments?.find((b) => b.id === proposal.id);
    const now = new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (
      !row ||
      row.cancelled ||
      calendarAt(now, row.time.date, row.time.endMinute) <= now ||
      memoryHash([row, state.residentPlans.appointmentRepairs?.[row.id] ?? null]) !== proposal.bookingRevision
    )
      return false;
  }
  if (
    proposal.kind === "appointment" &&
    proposal.meeting &&
    (!meetingStillPending(state, proposal.id, proposal.meeting.time, at) ||
      ((answer === "present" || answer === "agree") &&
        !availableProposalAppointment(state, proposal.actor, proposal.meeting.time, at)))
  )
    return false;
  if (proposal.kind !== "housing" && proposal.kind !== "work")
    return state.continuity.records.some(
      (record) => record.id === proposal.id && record.revision === proposal.revision,
    );
  if (proposal.kind === "housing") {
    const move = state.residences.find(
      (row) => row.characterId === proposal.person && row.proposedVenueId === proposal.venue,
    );
    const admitted = readset.residence.requests.find(
      (row) => row.person === proposal.person && row.venue === proposal.venue,
    );
    if (!move || !admitted || !matchesResidenceCapture(state, move, admitted)) return false;
    try {
      assertResidenceAgreement(state, move, false, readset.capturedAt);
      return true;
    } catch {
      return false;
    }
  }
  const venue = state.venues.find((row) => row.id === proposal.venue);
  const offer = venue?.access?.workOffers?.find((row) => row.id === proposal.id);
  const admitted = readset.access
    .find((scope) => scope.venueId === proposal.venue)
    ?.authorities.find((row) => row.actorId === proposal.actor)
    ?.workOffers.find((row) => row.id === proposal.id);
  if (!venue || !offer || !admitted || !currentWorkOffer(state, venue, offer)) return false;
  const { previous: _previous, ...live } = offer;
  return memoryHash(live) === memoryHash(admitted);
}
