import { personalOutcomes } from "../../../shared/contracts/relationships.js";
import { episodeSourceGraph } from "../decoding/episode-codec.js";
import type { AcceptedEpisode } from "../models/episode-model.js";
import type { VenueRecordEvent, VenueSubmission } from "../models/scene-model.js";
import { MAX_SCENE_EFFECTS } from "./scene-acceptance.js";
import type { VillageState } from "../models/world.js";
import { continuityActor } from "./continuity-actors.js";
import { continuityProtectionUnits, continuitySourceUnit, continuityVersionId, continuityViews } from "./continuity.js";
import { memoryHash } from "./memory-integrity.js";
import { ordinaryUseRestricted } from "./narrative-environment.js";
import { findLocation } from "./places.js";

const nativeNotices: Partial<
  Record<AcceptedEpisode["commandReceipts"][number]["kind"], Pick<VenueRecordEvent, "kind" | "text">>
> = {
  residence: { kind: "request", text: "Residence updated" },
  appointment: { kind: "memory", text: "Appointment recorded" },
  access: { kind: "venue", text: "Access updated" },
  discovery: { kind: "venue", text: "Place discovered" },
};

const wishNoticeId = (versionId: string) => "notice:" + memoryHash(["wish", versionId]);

function eligibleWish(
  state: VillageState,
  { id, owner, repaired, version }: ReturnType<typeof continuityViews>[number],
) {
  return (
    !repaired &&
    !version.parentId &&
    version.class === "desire" &&
    owner &&
    owner.id !== "player" &&
    !Object.hasOwn(state.worldPlaces.npcs, owner.id) &&
    continuityActor(state, owner.id)?.incarnation === owner.incarnation &&
    state.wishFollowing?.[owner.id + ":" + id] !== false
  );
}

export function visibleSceneNotices(state: VillageState, events: VenueRecordEvent[]): VenueRecordEvent[] {
  const dismissed = new Set(state.dismissedNoticeIds);
  if (!events.some((event) => event.kind === "wish")) return events.filter((event) => !dismissed.has(event.id));
  const player = continuityActor(state, "player")!;
  const blocked = continuityProtectionUnits(
    state.continuity,
    player,
    episodeSourceGraph(state.episodes.records, player),
  );
  const eligible = new Map(
    continuityViews(state.continuity, player, state.setupAt, blocked)
      .filter((view) => eligibleWish(state, view))
      .map((view) => [wishNoticeId(view.version.id), view]),
  );
  return events.filter((event) => {
    if (dismissed.has(event.id)) return false;
    if (event.kind !== "wish") return true;
    const wish = eligible.get(event.id);
    return wish && wish.id === event.wishUpdate?.wishId && wish.owner?.id === event.wishUpdate?.actorId;
  });
}

/** Project from the current Player view. Fixed labels keep notice history free of saved source text. */
export function narrationSceneNotices(
  state: VillageState,
  episode: AcceptedEpisode,
  sourcePlaceId?: string,
  turn?: VenueSubmission,
): VenueRecordEvent[] {
  const player = continuityActor(state, "player")!;
  if (
    state.seed !== episode.seed ||
    !episode.actors.some((actor) => actor.id === player.id && actor.incarnation === player.incarnation)
  )
    return [];

  const blocked = continuityProtectionUnits(
    state.continuity,
    player,
    episodeSourceGraph(state.episodes.records, player),
  );
  const notices = new Map<string, VenueRecordEvent>();
  const notifiedReceipts = new Set<string>();
  for (const receipt of episode.commandReceipts) {
    const repairRoom = receipt.kind === "condition-repair" ? episode.room : undefined;
    const label = repairRoom
      ? {
          kind: "venue" as const,
          text: ordinaryUseRestricted(state.narrative, episode.acceptedAt, repairRoom.placeId, repairRoom.zoneId)
            ? "Ordinary use still restricted"
            : "Repair restriction lifted",
        }
      : receipt.admission?.firstContact?.approach && receipt.admission.firstContact.spoken.length
        ? { kind: "venue" as const, text: "Contact established. They heard your words after you approached." }
        : nativeNotices[receipt.kind];
    if (!label || !receipt.witnesses.includes(player.id)) continue;
    const proof = episode.grounding.find(
      (source) => source.kind === "native" && source.committedReceiptId === receipt.id,
    );
    if (!proof || blocked.has(continuitySourceUnit(proof))) continue;
    const id = "notice:" + memoryHash([episode.id, "receipt", receipt.id]);
    const destination =
      sourcePlaceId && receipt.kind === "access" && receipt.targetId !== sourcePlaceId
        ? findLocation(state, receipt.targetId)
        : undefined;
    const invite = destination?.access?.permissions.find(
      (grant) =>
        grant.id === receipt.id &&
        grant.visitorId === "player" &&
        (grant.duration === "visit" || grant.duration === "standing") &&
        grant.sceneId === null &&
        !grant.revoked,
    );
    const zone = destination?.zones?.find((room) => room.id === invite?.zoneId);
    notices.set(id, {
      id,
      ...label,
      ...(destination && zone && invite
        ? {
            travel: {
              venueId: destination.id,
              zoneId: zone.id,
              grantId: invite.id,
              label: destination.name,
            },
          }
        : {}),
    });
    notifiedReceipts.add(receipt.id);
  }
  const accepted = new Set(episode.continuityVersionIds);
  const views = accepted.size ? continuityViews(state.continuity, player, episode.acceptedAt, blocked) : [];
  const action = turn?.sceneAction;
  const schedule = views.find(
    ({ version, repaired }) =>
      !repaired &&
      accepted.has(version.id) &&
      version.agenda?.actorId === turn?.targetId &&
      version.agenda?.kind === (turn?.plan ? "offer" : "told"),
  );
  const result = (kind: VenueRecordEvent["kind"], text: string) => {
    const id = "notice:" + memoryHash([episode.id, "action"]);
    notices.set(id, { id, kind, text });
  };
  if (action?.kind === "whisper" && action.proposal) {
    result("memory", episode.personalDecision ? personalOutcomes[episode.personalDecision.choice] : "No new agreement");
  } else if (action?.kind === "availability") {
    result("memory", schedule ? "Schedule saved in People" : "No new schedule details saved");
  } else if (turn?.plan) {
    result("request", schedule ? "Confirm the appointment to book it" : "No appointment offered");
  } else if (action?.kind === "room") {
    const updated = state.continuity.versions.some(
      (version) => accepted.has(version.id) && version.room?.visibility === "observable",
    );
    result("venue", updated ? (action.target ? "Room entry updated" : "Room entry added") : "No Room change saved");
  } else if (turn?.narration?.readset.focusedDecision?.offered) {
    result(
      "venue",
      turn.accessRequest
        ? "Permission awaits confirmation if still available."
        : "Trip offered. Confirm to go together.",
    );
  } else if (turn?.accessRequest && !episode.commandReceipts.some((r) => r.kind === "access")) {
    result("venue", "No new permission saved");
  } else if (turn?.moveWithZoneId) {
    const moved = episode.commandReceipts.some((r) => r.movement?.actorId === "player");
    result("venue", moved ? "Moved together" : "No offer to go together right now.");
  }
  for (const view of views) {
    const { version } = view;
    if (
      view.repaired ||
      !accepted.has(version.id) ||
      version.id !== continuityVersionId(state.seed, version.operationId, player)
    )
      continue;
    if (
      version.class === "desire" &&
      !version.parentId &&
      view.owner &&
      !Object.hasOwn(state.worldPlaces.npcs, view.owner.id)
    ) {
      if (!eligibleWish(state, view)) continue;
      const id = wishNoticeId(version.id);
      const status =
        version.closed?.reason === "fulfilled" ? "fulfilled" : view.headRevision === 1 ? "revealed" : "progress";
      notices.set(id, {
        id,
        kind: "wish",
        text: status === "fulfilled" ? "Wish fulfilled" : status === "revealed" ? "Wish shared" : "Wish updated",
        wishUpdate: { actorId: view.owner.id, wishId: view.id, state: status },
      });
    } else if (
      version.agenda?.kind !== "told" &&
      version.id !== schedule?.version.id &&
      !version.parentId &&
      !version.sources.some((source) => source.committedReceiptId && notifiedReceipts.has(source.committedReceiptId))
    ) {
      const id = "notice:" + memoryHash([episode.id, "memory", version.id]);
      notices.set(id, { id, kind: "memory", text: "Memory saved" });
    }
  }
  return [...notices.values()].slice(0, MAX_SCENE_EFFECTS);
}
