import { episodeUnit } from "../decoding/episode-codec.js";
import type { VillageState } from "../models/world.js";
import { continuityActor } from "./continuity-actors.js";
import { gmEpisodeView } from "./episodes.js";
import type { PersonalChoice } from "../../../shared/contracts/relationships.js";

/** Last decision in each category wins. Withholding it cannot restore an earlier grant. */
export function personalDecisions(world: VillageState, id: string) {
  const player = continuityActor(world, "player"),
    resident = continuityActor(world, id);
  const history: { choice: PersonalChoice; at: string }[] = [];
  const units = new Map<string, string>();
  let dating: PersonalChoice | undefined,
    sharing = false;
  if (player && resident)
    for (const episode of world.episodes.records) {
      const decision = episode.personalDecision;
      if (
        decision?.actorId !== id ||
        ![player, resident].every((p) => episode.actors.some((a) => a.id === p.id && a.incarnation === p.incarnation))
      )
        continue;
      const visible = gmEpisodeView(episode, world.continuity, [player, resident], world.episodes)?.segments.some(
        (line) =>
          line.id === decision.lineId && "text" in line && line.text && line.perceivedBy.player && line.perceivedBy[id],
      );
      const choice = decision.choice;
      if (choice === "share" || choice === "stopSharing") sharing = !!visible && choice === "share";
      else dating = visible && choice !== "separate" ? (choice === "endExclusive" ? "date" : choice) : undefined;
      const category = choice === "share" || choice === "stopSharing" ? "agenda" : "relationship";
      if (visible) units.set(category, episodeUnit(episode, decision.lineId));
      else units.delete(category);
      if (visible) history.push({ choice, at: episode.capturedAt });
    }
  const choices: PersonalChoice[] = [];
  const residentRecord = world.villagers.find((v) => v.characterId === id);
  if (residentRecord) {
    if (!dating) choices.push("date");
    if (dating === "date") choices.push("exclusive");
    if (dating === "exclusive") choices.push("endExclusive");
    if (dating) choices.push("separate");
    if (sharing) choices.push("stopSharing");
    else if (residentRecord.agenda) choices.push("share");
  }
  return { dating, sharing, history, choices, units };
}
