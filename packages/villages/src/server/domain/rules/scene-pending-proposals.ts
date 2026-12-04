import { availableProposalAppointment } from "./agenda-overview.js";
import type { ContinuityView } from "../models/continuity-model.js";
import type { NarrationReadset } from "../models/narration-model.js";
import type { VillageState } from "../models/world.js";
import { asRecord } from "./coerce.js";
import { continuityActor, supportsMutualOffer } from "./continuity-actors.js";
import { memoryHash } from "./memory-integrity.js";
import { assertResidenceAgreement, matchesResidenceCapture } from "./residence-agreement.js";

type Offer = {
  kind: "offer" | "appointment";
  canAgree: boolean;
  actor: string;
  id: string;
  holders: string[];
  refs: string[];
  revision: number;
};
export type SceneProposal =
  | Offer
  | { kind: "work"; actor: string; venue: string; id: string }
  | { kind: "housing"; actor: string; venue: string; person: string };
export type ProposalAnswer = "agree" | "decline" | "question" | "defer";

export function pendingMutualOffers(
  state: VillageState,
  views: ContinuityView[],
  writers: string[],
  at: string,
): Offer[] {
  return views.flatMap((view) => {
    if (view.holder.kind !== "actor") return [];
    const actor = view.holder.id;
    const offer = view.offer;
    if (
      !writers.includes(actor) ||
      !view.current ||
      view.repaired ||
      view.version.closed ||
      offer?.state !== "offered" ||
      offer.proposer.id === actor ||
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
    if (fact && (fact.kind !== "offer" || offer.proposer.id !== "player" || fact.actorId !== actor)) return [];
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
        revision: record.revision,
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
            .filter((offer) => !offer.approvedIds.includes(actorId))
            .map((offer) => ({ kind: "work" as const, actor: actorId, venue: venueId, id: offer.id }))
        : [],
    ),
  );
  const housing = residence.requests
    .filter((request) => request.status === "pending" && request.sleepZone)
    .flatMap((request) =>
      request.requiredIds
        .filter((actor) => actors.includes(actor) && !request.approvals[actor])
        .map((actor) => ({ kind: "housing" as const, actor, venue: request.venue, person: request.person })),
    );
  return [...work, ...housing];
}

export function proposalEffect(proposal: SceneProposal, answer: "agree" | "decline", beat: string) {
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
      source: [{ segment: beat, act: yes ? "accept" : "refuse" }],
      ...(yes ? { accept: proposal.actor } : { closeOffer: { by: proposal.actor, reason: "refused" } }),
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

export function currentSceneProposal(state: VillageState, readset: NarrationReadset, proposal: SceneProposal) {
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
  const offer = state.venues
    .find((venue) => venue.id === proposal.venue)
    ?.access?.workOffers?.find((offer) => offer.id === proposal.id);
  const admitted = readset.access
    .find((scope) => scope.venueId === proposal.venue)
    ?.authorities.find((row) => row.actorId === proposal.actor)
    ?.workOffers.find((row) => row.id === proposal.id);
  if (!offer || !admitted) return false;
  const { previous: _previous, ...live } = offer;
  return memoryHash(live) === memoryHash(admitted);
}
