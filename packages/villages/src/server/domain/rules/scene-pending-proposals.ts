import { calendarAt, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { availableProposalAppointment, recalledAppointment } from "./agenda-overview.js";
import type { ContinuityView } from "../models/continuity-model.js";
import type { NarrationReadset } from "../models/narration-model.js";
import type { VillageState } from "../models/world.js";
import { asRecord } from "./coerce.js";
import { continuityActor, supportsMutualOffer } from "./continuity-actors.js";
import { memoryHash } from "./memory-integrity.js";

export type SceneProposal = {
  kind: "appointment" | "booking";
  bookingRevision?: string;
  canAgree: boolean;
  signed?: true;
  meeting: {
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
export type ProposalAnswer = "agree" | "decline" | "question" | "defer" | "present" | "counter" | "withdraw";

export function availableProposalAnswers(p: SceneProposal): readonly ProposalAnswer[] {
  if (p.kind === "booking") return ["withdraw", "question", "defer"];
  return p.signed
    ? [...(p.canAgree ? ["present" as const] : []), "counter", "withdraw", "question", "defer"]
    : [...(p.canAgree ? ["agree" as const] : []), "decline", "counter", "question", "defer"];
}

export function allowsProposalAnswer(p: SceneProposal, answer: string) {
  return availableProposalAnswers(p).some((allowed) => allowed === answer);
}

export function pendingMutualOffers(
  state: VillageState,
  views: ContinuityView[],
  writers: string[],
  at: string,
): SceneProposal[] {
  const now = new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const bookings = state.residentPlans.appointments ?? [];
  return views.flatMap<SceneProposal>((view) => {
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
    if (fact?.kind !== "offer" || fact.actorId !== actor || !meetingStillPending(state, view.id, fact.time, at))
      return [];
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
        kind: "appointment",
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
        ...(signed && { signed: true as const }),
        meeting: { termsVersionId: record.offer.termsVersionId, activity: fact.activity, time: fact.time },
        canAgree: availableProposalAppointment(state, actor, fact.time, at),
      },
    ];
  });
}

export function proposalEffect(proposal: SceneProposal, answer: "agree" | "decline" | "withdraw", beat: string) {
  const yes = answer === "agree";
  return {
    id: "decision-" + beat,
    for: proposal.holders,
    replace: proposal.id,
    source: [{ segment: beat, act: yes ? "accept" : answer === "withdraw" ? "withdraw" : "refuse" }],
    ...(yes
      ? { accept: proposal.actor }
      : { closeOffer: { by: proposal.actor, reason: answer === "withdraw" ? "withdrawn" : "refused" } }),
  };
}

export function matchesProposalEffect(proposal: SceneProposal, effect: Record<string, unknown>) {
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
    !state.residentPlans.declinedTerms?.includes(
      state.continuity.records.find((r) => r.id === id)?.offer?.termsVersionId ?? "",
    ) &&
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
    (!meetingStillPending(state, proposal.id, proposal.meeting.time, at) ||
      ((answer === "present" || answer === "agree") &&
        !availableProposalAppointment(state, proposal.actor, proposal.meeting.time, at)))
  )
    return false;
  return state.continuity.records.some((record) => record.id === proposal.id && record.revision === proposal.revision);
}
