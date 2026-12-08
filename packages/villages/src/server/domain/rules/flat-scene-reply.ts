import type { NarrationReadset } from "../models/narration-model.js";

type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);
const channels = { speech: "words", visible: "visible", impression: "private", room: "room", writing: "room" } as const;
const entryFields = new Set([
  "kind",
  "text",
  "who",
  "actors",
  "choice",
  "terms",
  "to",
  "whisper",
  "shout",
  "aside",
  "view",
  "cue",
  "expression",
  "look",
  "staging",
  "keep",
  "read",
  "inscription",
  "replace",
  "remove",
  "hidden",
  "expiresInMinutes",
  "evidence",
]);

/** Adapt the flat wire to the ordered validator. A row supplies exactly one text channel and one choice. */
export function flatSceneBeats(value: Fields, readset: NarrationReadset): Fields[] | null {
  if (Object.keys(value).some((key) => key !== "scene" && key !== "memories") || !Array.isArray(value.scene))
    return null;
  if (readset.villagerOpening && Object.hasOwn(value, "memories")) return null;
  const result: { who?: unknown; parts: Fields[]; cross?: number }[] = [];
  const offset = readset.sceneSpeechActions?.length ?? 0;
  const selectedCrossings = new Set<number>();
  let planningDecisions = 0;
  for (const [index, row] of value.scene.entries()) {
    if (!object(row) || Object.keys(row).some((key) => !entryFields.has(key))) return null;
    const { kind, text, who, evidence, choice, terms, ...details } = row;
    // Only a bound cue can change sprites. Stray display hints carry no Scene authority.
    delete details.expression;
    delete details.look;
    delete details.staging;
    if (
      readset.villagerOpening &&
      ((kind !== "visible" && kind !== "speech") ||
        (who !== undefined && typeof who !== "string") ||
        Object.keys(row).some((key) => !["kind", "text", "who", "actors"].includes(key)))
    )
      return null;
    if (
      readset.plainRoomResults &&
      (kind === "writing" || Object.hasOwn(details, "inscription") || Object.hasOwn(details, "read"))
    )
      return null;
    if (typeof kind !== "string" || !Object.hasOwn(channels, kind) || typeof text !== "string") return null;
    if (kind === "writing" && (typeof details.inscription !== "string" || !details.inscription.trim())) return null;
    const channel = channels[kind as keyof typeof channels];
    const selection = typeof choice === "string" && /^[1-9]\d*$/u.test(choice) ? Number(choice) : choice;
    const part = {
      [channel]: text,
      ...details,
      ...(terms !== undefined && { terms }),
      ...(selection !== undefined && { choice: selection }),
    };
    if (readset.explicitPlanning && typeof selection === "string") {
      if (selection === "work" || selection === "residence.request" || /^proposal [1-9]\d* counter$/u.test(selection))
        return null;
      if (selection === "appointment" || selection === "decline plan") {
        const plan = readset.proposedTime;
        if (
          !plan ||
          ++planningDecisions !== 1 ||
          kind !== "speech" ||
          who !== plan.actorId ||
          terms !== undefined ||
          (row.to !== undefined && row.to !== "player") ||
          (row.whisper !== undefined && row.whisper !== "player")
        )
          return null;
        if (selection === "appointment") part.terms = { activity: plan.activity, time: plan.time };
      }
    }
    const entry = { ...(who !== undefined && { who }), parts: [part] };
    if (typeof selection === "number" && selection > offset) {
      const crossing = Number.isSafeInteger(selection) && readset.sceneCrossings?.[selection - offset - 1];
      if (!crossing || kind !== "visible" || terms !== undefined || evidence !== undefined) return null;
      if (who !== undefined && who !== crossing.actorId) return null;
      if (crossing.after && !selectedCrossings.has(crossing.after + offset)) return null;
      selectedCrossings.add(selection);
      delete part.choice;
      result.push({ cross: selection, parts: [part] });
      continue;
    }
    if (typeof selection === "number" && kind === "visible" && (typeof who !== "string" || !who.trim())) return null;
    const lastingRestriction =
      selection === "circumstance" &&
      object(terms) &&
      object(terms.situation) &&
      Array.isArray(terms.conditions) &&
      terms.conditions.some(
        (item) => object(item) && !item.id && item.restriction === "ordinary-use" && item.durationMinutes === undefined,
      );
    if (
      lastingRestriction &&
      channel !== "room" &&
      evidence === undefined &&
      result.some((beat) => beat.parts.some((previous) => Object.hasOwn(previous, "room")))
    )
      return null;
    if (evidence !== undefined) {
      if (
        selection !== "circumstance" ||
        !object(terms) ||
        !object(terms.situation) ||
        !Array.isArray(terms.conditions) ||
        !terms.conditions.some((item) => object(item) && !item.id && item.restriction === "ordinary-use") ||
        !Array.isArray(evidence) ||
        (channel === "room" && !evidence.length) ||
        !evidence.every(Number.isSafeInteger)
      )
        return null;
      const includesCurrent = channel === "room";
      if (includesCurrent && evidence.at(-1) !== index + 1) return null;
      const earlier = includesCurrent ? evidence.slice(0, -1) : evidence;
      if (!earlier.every((number, i) => number === index - earlier.length + i + 1)) return null;
      const from = result.length - earlier.length;
      if (from < 0) return null;
      const related = result.slice(from);
      if (
        related.some(
          (candidate) =>
            candidate.who !== who ||
            candidate.parts.length !== 1 ||
            !Object.hasOwn(candidate.parts[0], "room") ||
            Object.hasOwn(candidate.parts[0], "choice"),
        )
      )
        return null;
      result.splice(from, related.length, { ...entry, parts: [...related.map(({ parts }) => parts[0]), part] });
    } else {
      result.push(entry);
    }
  }
  return readset.proposedTime && !planningDecisions ? null : result;
}
