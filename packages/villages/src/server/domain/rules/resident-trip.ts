import type { VillageState } from "../models/world.js";
import type { VenueScene } from "../models/scene-model.js";
import type { AcceptedEpisode } from "../models/episode-model.js";
import type { ContinuityEvidence } from "../models/continuity-model.js";
import type { NarrationCommunication } from "./narration-sources.js";
import { assertNarrationDecision } from "./narration-access.js";
import { memoryRequire } from "./memory-integrity.js";
import { outingPositionAt } from "./outing-presence.js";
import { outingAvailable, outingCapacity, outingRoute } from "./venue-outing.js";
import { villagePresence } from "./village-projections.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { sameSceneRoutine } from "./scene-attendance.js";

export function residentTrip(
  state: VillageState,
  command: { venue: string; actors: string[] },
  origin: string,
  originZone: string,
  destinations: string[] | undefined,
  communication: NarrationCommunication,
  sources: ContinuityEvidence[],
  id: string,
  revision: number,
  instant: string,
  scene?: VenueScene,
): AcceptedEpisode["commandReceipts"][number] {
  const { actors, venue } = command;
  const at = new ZonedDate(instant, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const places = villagePresence(state, at.getHours() * 60 + at.getMinutes(), at);
  const target = state.venues.find((place) => place.id === venue);
  memoryRequire(
    target &&
      destinations?.includes(venue) &&
      outingCapacity(places, venue, actors) >= actors.length &&
      sources.length === actors.length,
    "the admitted group and destination must be available",
  );
  const residents = actors.map((actor) => {
    const resident = state.villagers.find((person) => person.characterId === actor);
    const decision = sources.filter((row) => row.actorId === actor);
    assertNarrationDecision(state, actor, communication, decision);
    const words = decision[0];
    memoryRequire(
      resident &&
        decision.length === 1 &&
        words.positions?.[actor] === originZone &&
        actors.every(
          (other) => other === actor || words.perceptions.some((p) => p.actorId === other && p.channel === "words"),
        ) &&
        (scene
          ? sameSceneRoutine(state, scene, actor, at)
          : places.get(actor)?.id === origin && places.get(actor)?.zoneId === originZone) &&
        outingAvailable(state, actor, at) &&
        outingRoute(state, origin, originZone, venue, actor, at, scene),
      "each traveler must still be present, have agreed to the same trip where their companions could hear, and be able to enter",
    );
    return resident;
  });
  for (const resident of residents)
    (state.residentPlans.outings ??= {})[resident.characterId] = outingPositionAt(
      state,
      resident,
      venue,
      "exterior",
      at,
      false,
    );
  return {
    id,
    revision,
    kind: "meeting",
    targetId: venue,
    witnesses: actors,
    observedBy: actors,
    text:
      residents.map((person) => person.cardSnapshot.name).join(" and ") + " traveled together to " + target.name + ".",
    outing: { actors, from: origin, fromZone: originZone, venueId: venue },
  };
}
