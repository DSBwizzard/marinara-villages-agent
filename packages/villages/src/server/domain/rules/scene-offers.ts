import type { VenueScene } from "../models/scene-model.js";
import type { VillageState } from "../models/world.js";
import { sceneAppointmentChoices, sceneBookedDiscussions } from "./agenda-overview.js";
import { episodeSourceGraph } from "../decoding/episode-codec.js";
import { continuityActor, supportsMutualOffer } from "./continuity-actors.js";
import { continuityHolderKey, continuityProtectionUnits, continuityViews } from "./continuity.js";
import { conflict } from "./errors.js";
import { findLocation } from "./places.js";
import { sceneMoveWithPlan } from "./resident-movement.js";
import { accessOfferToken, sceneAccessDestinations } from "./scene-visit-speech.js";
import { applyAccessCommand, readAccessCommand } from "./venue-access.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { memoryHash } from "./memory-integrity.js";
import { retainNativeFact } from "./native-continuity.js";
import { contactPosition } from "./venue-contact.js";
import { villageWorldScope } from "./village-identity.js";
import { sceneArrangementChoices, decideSceneArrangement } from "./scene-arrangement-offers.js";
import { meetingStillPending } from "./scene-pending-proposals.js";

function availableOffers(world: VillageState, scene: VenueScene, at: string) {
  if (
    scene.status !== "active" ||
    (scene.operation && scene.operation.status !== "complete") ||
    (scene.villageSeed && scene.villageSeed !== world.seed) ||
    !world.continuity.records.some((row) => row.offer)
  )
    return [];
  const player = continuityActor(world, "player")!;
  const views = (holder: typeof player) =>
    continuityViews(
      world.continuity,
      holder,
      at,
      continuityProtectionUnits(world.continuity, holder, episodeSourceGraph(world.episodes.records, holder)),
    );
  return views(player).flatMap((view) => {
    if (
      view.offer?.state !== "offered" ||
      view.repaired ||
      view.version.closed ||
      !view.offer.participants.some((party) => party.id === "player")
    )
      return [];
    const record = world.continuity.records.find((row) => row.id === view.id)!;
    const terms = world.continuity.versions.find((version) => version.id === record.offer!.termsVersionId);
    const agenda = terms?.agenda;
    const parties = view.offer.participants;
    if (
      !terms ||
      (agenda &&
        (agenda.kind !== "offer" ||
          view.offer.proposer.id !== "player" ||
          record.offer!.events.some((event) => event.act === "accept") ||
          !parties.some((party) => party.id === agenda.actorId && party.id !== "player") ||
          !world.villagers.some((resident) => resident.characterId === agenda.actorId && resident.agenda) ||
          !meetingStillPending(world, view.id, agenda.time, at))) ||
      terms.text !== view.version.text ||
      record.offer!.events.some((event) => event.act !== "offer" && (event.by === "player" || event.act !== "accept"))
    )
      return [];
    if (
      !supportsMutualOffer(
        world,
        parties.map(({ id }) => id),
      )
    )
      return [];
    if (
      !parties.every((party) => {
        const holder = continuityActor(world, party.id);
        if (!holder || holder.incarnation !== party.incarnation) return false;
        if (party.id === "player") return true;
        return (
          scene.activeIds.includes(party.id) &&
          scene.zoneId === contactPosition(scene, party.id) &&
          views(holder).some(
            (row) =>
              row.id === view.id &&
              !row.repaired &&
              !row.version.closed &&
              row.offer?.state === "offered" &&
              row.version.text === terms.text,
          )
        );
      })
    )
      return [];
    const target = {
      id: view.id,
      recordRevision: record.revision,
      heads: Object.fromEntries(
        parties.map((party) => {
          const key = continuityHolderKey({ kind: "actor", ...party });
          return [key, record.heads[key].revision];
        }),
      ),
    };
    const token = memoryHash([
      villageWorldScope(world),
      scene.id,
      scene.sceneRevision,
      scene.zoneId,
      target,
      terms.id,
      parties,
    ]);
    return [
      {
        target,
        actorId: agenda?.actorId,
        witnesses: parties.map((party) => party.id),
        choice: {
          token,
          terms: terms.text,
          canWithdraw: !agenda && view.offer.proposer.id === "player",
          ...(agenda && { canDecide: false }),
        },
      },
    ];
  });
}

export function sceneOfferReference(
  world: VillageState,
  scene: VenueScene,
  at: string,
  token: string,
  actorId: string,
) {
  const idleScene = { ...scene, operation: undefined };
  const common = availableOffers(world, idleScene, at).find(
    (row) => row.choice.token === token && (row.actorId ? row.actorId === actorId : row.witnesses.includes(actorId)),
  );
  if (common) return { kind: common.actorId ? ("appointment" as const) : ("offer" as const), id: common.target.id };
  const booked = sceneBookedDiscussions(world, idleScene, new Date(at)).find(
    (row) => row.token === token && row.actorId === actorId,
  );
  if (booked) return { kind: "booking" as const, id: booked.id };
  const pending = sceneAppointmentChoices(world, idleScene, new Date(at)).find(
    (row) => row.token === token && row.actorId === actorId,
  );
  if (pending) return { kind: "appointment" as const, id: pending.id };
  const arrangement = sceneArrangementChoices(world, idleScene, at).find(
    (row) => row.choice.token === token && row.witnesses.includes(actorId),
  );
  if (!arrangement) return undefined;
  const { kind, id, person, venue } = arrangement.offer;
  return { kind, id, person, venue: venue.id };
}

// A later conversation does not cancel an invitation. Movement or other
// changes to the captured Scene invalidate it even if the party returns.
function lastInvitation(world: VillageState, scene: VenueScene, kind: "move" | "access") {
  const i = scene.submissions.findLastIndex((row) => (kind === "move" ? !!row.moveWithZoneId : !!row.accessRequest));
  const turn = scene.submissions[i];
  if (
    !turn?.invitation ||
    turn.acceptance.status !== "applied" ||
    !turn.episodeId ||
    scene.status !== "active" ||
    scene.villageSeed !== world.seed ||
    scene.continuity?.setupAt !== world.setupAt ||
    turn.invitation.revision + scene.submissions.length - i - 1 !== scene.sceneRevision ||
    scene.submissions
      .slice(i + 1)
      .some((row) => row.acceptance.status !== "applied" || row.zoneIdAtTurn !== scene.zoneId) ||
    !scene.activeIds.includes(turn.targetId) ||
    turn.zoneIdAtTurn !== scene.zoneId ||
    contactPosition(scene, turn.targetId) !== scene.zoneId ||
    continuityActor(world, turn.targetId)?.incarnation !== turn.invitation.incarnation
  )
    return;
  return turn;
}

export function offeredSceneMove(world: VillageState, scene: VenueScene, at: string) {
  const turn = lastInvitation(world, scene, "move");
  const venue = turn?.moveWithZoneId && findLocation(world, scene.placeId);
  if (!venue || !turn?.moveWithZoneId) return;
  const move = { actorId: turn.targetId, zoneId: turn.moveWithZoneId };
  const plan = sceneMoveWithPlan(world, venue, scene, move, new ZonedDate(at, world.timeZone));
  const person = scene.participants.find((p) => p.characterId === move.actorId);
  if (plan && person)
    return {
      move,
      token: memoryHash([world.seed, scene.id, turn.episodeId, move]),
      terms: "Go to " + (plan.zone.kind === "exterior" ? venue.name : plan.zone.name) + " with " + person.name,
      canWithdraw: false,
    };
}

function offeredAccess(world: VillageState, scene: VenueScene, at: string) {
  const turn = lastInvitation(world, scene, "access");
  const request = turn?.accessRequest;
  if (!turn || !request || request.actorId !== turn.targetId) return;
  const venue = findLocation(world, request.venueId);
  if (!venue?.access || turn.invitation?.accessRevision !== venue.access.revision) return;
  const destination = sceneAccessDestinations(world, scene, request.actorId, new Date(at)).find(
    (d) => d.venueId === request.venueId && d.zoneId === request.zoneId && d.durations.includes(request.duration),
  );
  if (!destination) return;
  const token = accessOfferToken(scene, turn);
  const terms =
    destination.label +
    (request.duration === "standing"
      ? " — standing permission during visitor hours"
      : request.venueId === scene.placeId
        ? " — this visit during visitor hours"
        : " — one visit during visitor hours");
  return {
    request,
    venue,
    lines: turn.replyLineIds,
    choice: { token, terms, permission: true as const, canWithdraw: false },
  };
}

export function sceneOfferChoices(world: VillageState, scene: VenueScene, at: string) {
  const idle = !scene.operation || scene.operation.status === "complete";
  const access = idle && offeredAccess(world, scene, at);
  const move = idle && offeredSceneMove(world, scene, at);
  return [
    ...(access ? [access.choice] : []),
    ...(move ? [move] : []),
    ...availableOffers(world, scene, at).map(({ actorId, choice, witnesses }) => ({
      ...choice,
      actorIds: actorId ? [actorId] : witnesses.filter((id) => id !== "player"),
    })),
    ...sceneArrangementChoices(world, scene, at).map(({ choice, witnesses }) => ({
      ...choice,
      actorIds: witnesses.filter((id) => id !== "player"),
    })),
    ...sceneBookedDiscussions(world, scene, new Date(at)).map(({ token, terms, actorId }) => ({
      token,
      terms,
      actorIds: [actorId],
      canWithdraw: false,
      canDecide: false,
    })),
  ];
}

export function decideSceneOffer(
  world: VillageState,
  scene: VenueScene,
  token: string,
  act: "accept" | "refuse" | "withdraw",
  at: string,
) {
  const id = "player-offer-" + act + "-" + token;
  if (
    world.episodes.records.some(
      (episode) =>
        episode.submissionId === id &&
        episode.commandReceipts.some(
          (receipt) => (receipt.kind === "offer-decision" || receipt.kind === "access") && receipt.id === id,
        ),
    )
  )
    return;
  if (act === "accept" && (!scene.operation || scene.operation.status === "complete")) {
    const offer = offeredAccess(world, scene, at);
    if (offer?.choice.token === token) {
      const { request, venue, lines } = offer;
      const command = readAccessCommand({
        action: "invite",
        operationId: id,
        expectedRevision: venue.access!.revision,
        visitorId: "player",
        zoneId: request.zoneId,
        duration: request.duration,
        accompanied: false,
        outsideHours: false,
        ...(venue.id === scene.placeId && { sceneId: scene.id }),
      });
      applyAccessCommand(venue, command, request.actorId, at, ["player", request.actorId], lines);
      retainNativeFact(
        world,
        {
          id,
          kind: "access",
          targetId: venue.id,
          revision: venue.access!.revision,
          text: "Player accepted access to " + offer.choice.terms + ".",
          witnesses: ["player", request.actorId],
        },
        at,
      );
      return;
    }
  }
  if (decideSceneArrangement(world, scene, token, act, at)) return;
  const selected = availableOffers(world, scene, at).find((offer) => !offer.actorId && offer.choice.token === token);
  if (!selected || (act !== "accept" && selected.choice.canWithdraw !== (act === "withdraw")))
    throw conflict("That offer changed. Refresh the Scene.", "OFFER_CHANGED");
  retainNativeFact(
    world,
    {
      id,
      kind: "offer-decision",
      targetId: selected.target.id,
      revision: selected.target.recordRevision,
      text: selected.choice.terms,
      witnesses: selected.witnesses,
    },
    at,
    { offerDecision: { target: selected.target, act } },
  );
}
