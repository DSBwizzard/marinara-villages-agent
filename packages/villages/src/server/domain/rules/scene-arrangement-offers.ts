import type { VillageState, VillageVenue } from "../models/world.js";
import type { VenueScene } from "../models/scene-model.js";
import { continuityActor } from "./continuity-actors.js";
import { actorEpisodeViews } from "./episodes.js";
import { assertResidenceAgreement } from "./residence-agreement.js";
import { decideResidenceMove } from "./residence-move.js";
import { currentWorkOffer, applyAccessCommand } from "./venue-access.js";
import { contactPosition } from "./venue-contact.js";
import { sceneActorIds } from "./places.js";
import { memoryHash } from "./memory-integrity.js";
import { villageWorldScope } from "./village-identity.js";
import { retainNativeFact } from "./native-continuity.js";
import { arrangementPerson, arrangementHomeTerms, arrangementWorkTerms, workTermsKey } from "./arrangement-terms.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";

type Arrangement = {
  kind: "housing" | "work";
  venue: VillageVenue;
  id: string;
  person: string;
  scope: string;
  termsKey: string;
  terms: string;
  canDecide: boolean;
};
function pendingArrangements(world: VillageState, at: string) {
  const result: Arrangement[] = [];
  for (const venue of world.venues) {
    for (const offer of venue.access?.workOffers ?? []) {
      if (!offer.requiredIds.includes("player") || offer.requiredIds.every((id) => offer.approvedIds.includes(id)))
        continue;
      if (!currentWorkOffer(world, venue, offer)) continue;
      result.push({
        kind: "work",
        canDecide: !offer.approvedIds.includes("player"),
        venue,
        id: offer.id,
        person: offer.characterId,
        scope: memoryHash(offer),
        termsKey: workTermsKey(venue.id, offer),
        terms: arrangementWorkTerms(venue, arrangementPerson(world, offer.characterId), offer.terms),
      });
    }
  }
  for (const move of world.residences) {
    const agreement = move.agreement;
    if (
      move.status !== "pending" ||
      move.holdReason ||
      !agreement?.requiredIds.includes("player") ||
      agreement.requiredIds.every((id) => agreement.approvals[id])
    )
      continue;
    const venue = world.venues.find((v) => v.id === move.proposedVenueId);
    if (!venue) continue;
    try {
      assertResidenceAgreement(world, move, false, at);
    } catch {
      continue;
    }
    result.push({
      kind: "housing",
      canDecide: !agreement.approvals.player,
      venue,
      id: agreement.requestId,
      person: move.characterId,
      scope: agreement.scope,
      termsKey: agreement.scope,
      terms: arrangementHomeTerms(venue, arrangementPerson(world, move.characterId), agreement.sleepZoneId),
    });
  }
  return result;
}

/** A pending administrative record by itself cannot introduce an offer to a player. */
export function sceneArrangementChoices(world: VillageState, scene: VenueScene, at: string) {
  if (
    scene.status !== "active" ||
    (scene.operation && scene.operation.status !== "complete") ||
    (scene.villageSeed && scene.villageSeed !== world.seed)
  )
    return [];
  const pending = pendingArrangements(world, at);
  if (!pending.length) return [];
  const player = continuityActor(world, "player")!;
  const heard = actorEpisodeViews(world.episodes, world.continuity, player);
  return pending.flatMap((offer) => {
    for (const { episode, view } of heard.toReversed()) {
      if (!view) continue;
      const speechIds = new Set(
        (episode.arrangementDiscussions ?? [])
          .filter((row) => row.requestId === offer.id && row.termsKey === offer.termsKey)
          .map((row) => row.lineId),
      );
      const participants = view.segments.filter(
        (s) =>
          speechIds.has(s.id) &&
          s.channel === "words" &&
          episode.segments.some((line) => line.id === s.id && line.content === s.text) &&
          s.speakerId !== "player" &&
          scene.activeIds.includes(s.speakerId) &&
          scene.zoneId === contactPosition(scene, s.speakerId) &&
          episode.actors.some(
            (a) => a.id === s.speakerId && a.incarnation === continuityActor(world, a.id)?.incarnation,
          ),
      );
      if (!participants.length) continue;
      const token = memoryHash([
        villageWorldScope(world),
        scene.id,
        scene.sceneRevision,
        scene.zoneId,
        offer.kind,
        offer.id,
        offer.scope,
        offer.terms,
        episode.id,
        participants.map((s) => s.id),
      ]);
      return [
        {
          offer,
          witnesses: ["player", ...new Set(participants.map((s) => s.speakerId))],
          choice: { token, terms: offer.terms, canWithdraw: false, canDecide: offer.canDecide },
        },
      ];
    }
    return [];
  });
}

export function decideSceneArrangement(
  world: VillageState,
  scene: VenueScene,
  token: string,
  act: "accept" | "refuse" | "withdraw",
  at: string,
) {
  if (act === "withdraw") return false;
  const id = "player-arrangement-" + act + "-" + token;
  if (world.episodes.records.some((ep) => ep.commandReceipts.some((r) => r.id === id))) return true;
  const selected = sceneArrangementChoices(world, scene, at).find((row) => row.choice.token === token);
  if (!selected?.offer.canDecide) return false;
  const { offer, witnesses } = selected,
    yes = act === "accept";
  if (offer.kind === "housing")
    decideResidenceMove(
      world,
      offer.person,
      yes,
      "player",
      undefined,
      offer.scope,
      new ZonedDate(at, world.timeZone || "UTC"),
    );
  else
    applyAccessCommand(
      offer.venue,
      {
        action: "work-decide",
        offerId: offer.id,
        accept: yes,
        operationId: id,
        expectedRevision: offer.venue.access!.revision,
        zoneId: null,
      },
      "player",
      at,
      ["player", ...sceneActorIds(world)],
      [],
      world.villagers.map((r) => r.characterId),
    );
  retainNativeFact(
    world,
    {
      id,
      kind: offer.kind === "work" ? "access" : "residence",
      targetId: offer.kind === "work" ? offer.venue.id : offer.person,
      text: "Player " + (yes ? "agreed to " : "declined ") + offer.terms + ".",
      revision: offer.venue.access?.revision ?? 0,
      witnesses,
    },
    at,
  );
  return true;
}
