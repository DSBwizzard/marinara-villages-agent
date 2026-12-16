import type { VenueScene } from "../models/scene-model.js";
import type { AcceptedEpisode } from "../models/episode-model.js";
import type { VillageState } from "../models/world.js";
import { memoryHash } from "./memory-integrity.js";
import { isDoorwayAnswer } from "./scene-delta.js";

export function sceneRetryAuthority(state: VillageState) {
  const { continuity: _continuity, episodes: _episodes, ...authority } = state;
  return memoryHash(authority);
}

export function retryableEpisode(
  state: VillageState,
  episode: AcceptedEpisode,
  authority: string,
  before: Pick<VenueScene, "doorwayContacts" | "zoneId">,
) {
  if (
    episode.personalDecision ||
    episode.commandReceipts.length ||
    episode.sceneDelta ||
    // Only an established voice can answer again without creating a new contact.
    episode.segments.some(
      (line) =>
        isDoorwayAnswer(line) &&
        !before.doorwayContacts?.some(
          (c) =>
            c.characterId === line.speakerId && c.playerZoneId === before.zoneId && c.characterZoneId === line.zoneId,
        ),
    ) ||
    sceneRetryAuthority(state) !== authority
  )
    return false;
  const versions = new Set(episode.continuityVersionIds);
  return !state.continuity.versions.some((row) => versions.has(row.id) && (row.agenda || row.offerEvents?.length));
}
