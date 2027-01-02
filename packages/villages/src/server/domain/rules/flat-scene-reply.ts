import type { NarrationReadset } from "../models/narration-model.js";

// A number only has meaning in the named speaker's own complete line.
export function expandSharedHours(
  words: string,
  actorId: string | undefined,
  options: NarrationReadset["agendaOptions"],
) {
  const markers = [...words.matchAll(/\[share (\d+)\]/gu)];
  const marker = markers.length === 1 ? markers[0] : undefined;
  if (marker && !marker[1].startsWith("0")) {
    const slot = Number(marker[1]);
    const option = options?.[slot - 1];
    const spoken = option?.spoken;
    if (spoken && option.actorId === actorId) return { text: words.replace(marker[0], () => spoken), option, slot };
  }
  return { text: markers.length ? words.replace(/\[share \d+\]/gu, "").trim() : words };
}

type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);
const channels = { speech: "words", visible: "visible", impression: "private", room: "room", writing: "room" } as const;
const entryFields = new Set([
  "kind",
  "text",
  "who",
  "performedBy",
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

function inertWitnessEcho(value: unknown): boolean {
  return (
    object(value) &&
    Object.keys(value).length === 1 &&
    typeof value.ref === "string" &&
    /^(?:h:|e)\d{1,12}\.\d{1,12}$/u.test(value.ref)
  );
}

/** Adapt the flat wire to the ordered validator. A row supplies exactly one text channel and one choice. */
export function flatSceneBeats(value: Fields, readset: NarrationReadset): Fields[] | null {
  if (Object.keys(value).some((key) => key !== "scene" && key !== "memories") || !Array.isArray(value.scene))
    return null;
  if (readset.villagerOpening && Object.hasOwn(value, "memories")) return null;
  const result: { who?: unknown; parts: Fields[]; cross?: number; inferSpeaker?: true; ignoredWitnessEcho?: true }[] =
    [];
  const offset = readset.sceneSpeechActions?.length ?? 0;
  const selectedCrossings = new Set<number>();
  const action = readset.source.scene.contactGeneration?.sceneAction;
  if (
    (readset.focusedDecision ||
      action?.kind === "availability" ||
      action?.kind === "offer" ||
      action?.kind === "whisper") &&
    Object.hasOwn(value, "memories")
  )
    return null;
  let planningDecisions = 0;
  const focused = readset.focusedDecision;
  // Each invitation captures one resident and one set of terms. Repeated identical
  // choices express the same answer. Anchor it once on the last deciding line.
  const decisionLine = focused ? value.scene.findLastIndex((row) => object(row) && row.choice != null) : -1;
  let answer: "agree" | "no agreement" | undefined;
  let scopedSelections = 0;
  let roomResults = 0;
  let repairClearances = 0;
  let introducedCharacter: string | undefined;
  for (const [index, supplied] of value.scene.entries()) {
    let row = supplied;
    // A separately authored, undecided gesture cannot affect a focused invitation.
    if (
      readset.focusedDecision?.kind === "move" &&
      object(row) &&
      row.kind === "gesture" &&
      row.who === readset.focusedDecision.actorId &&
      typeof row.text === "string" &&
      Object.keys(row).every((key) => key === "kind" || key === "who" || key === "text")
    )
      continue;
    if (readset.ordinaryWitnessEchoRecovery && object(row) && inertWitnessEcho(row.witnessedWords)) {
      if (
        row.kind === "speech" &&
        Object.keys(row).every((key) => ["kind", "who", "text", "witnessedWords"].includes(key))
      ) {
        const { witnessedWords: _echo, ...speech } = row;
        row = speech;
      } else if (
        Object.keys(row).every((key) => key === "witnessedWords" || key === "source") &&
        (row.source === undefined ||
          (object(row.source) &&
            Object.keys(row.source).length === 1 &&
            typeof row.source.spoken === "number" &&
            Number.isSafeInteger(row.source.spoken) &&
            row.source.spoken > 0))
      ) {
        result.push({ ignoredWitnessEcho: true, parts: [] });
        continue;
      }
    }
    if (readset.readableOrdinaryReply && object(row)) {
      if (
        (row.kind === "spoken" || row.kind === "dialogue") &&
        Object.keys(row).every((key) => ["kind", "text", "who"].includes(key))
      )
        row = { ...row, kind: "speech" };
      if (row.kind === "narration" && Object.keys(row).every((key) => ["kind", "text"].includes(key)))
        row = { ...row, kind: "impression" };
    }
    if (!object(row) || Object.keys(row).some((key) => !entryFields.has(key))) return null;
    const { kind, text: rawText, who: named, performedBy, evidence, choice, terms: rawTerms, ...details } = row;
    let text = rawText,
      terms = rawTerms;
    if (
      Object.hasOwn(row, "performedBy") &&
      (!readset.sceneReplyContract ||
        readset.focusedDecision ||
        readset.villagerOpening ||
        kind !== "visible" ||
        typeof performedBy !== "string" ||
        !readset.source.actors.some(({ id }) => id === performedBy) ||
        (named !== undefined && named !== performedBy) ||
        (choice !== undefined && choice !== null) ||
        evidence !== undefined ||
        terms !== undefined ||
        Object.keys(details).some((key) => !["cue", "expression", "look", "staging"].includes(key)))
    )
      return null;
    if (
      action?.kind === "whisper" &&
      ((kind !== "speech" && kind !== "visible") ||
        (named !== undefined && named !== action.actorId) ||
        Object.keys(row).some((key) => !["kind", "text", "who"].includes(key)))
    )
      return null;
    const who = action?.kind === "whisper" ? action.actorId : named === undefined ? performedBy : named;
    if (action?.kind === "whisper" && kind === "speech") details.whisper = "player";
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
    let selection = typeof choice === "string" && /^[1-9]\d*$/u.test(choice) ? Number(choice) : choice;
    if (readset.sceneReplyContract && choice === null && terms === undefined && evidence === undefined)
      selection = undefined;
    if (readset.scopedSceneActions) {
      if (
        action?.kind === "availability" &&
        // A saved reply to a prompt without spoken options already carries its choice for validation below.
        (!readset.agendaOptions || readset.agendaOptions.some((option) => option.spoken)) &&
        kind === "speech" &&
        who === action.actorId &&
        (selection === undefined || selection === "agenda")
      ) {
        const shared = expandSharedHours(text, action.actorId, readset.agendaOptions);
        text = shared.text;
        selection = shared.option ? "agenda" : undefined;
        terms = shared.option?.available ? { free: true } : shared.option ? { slot: shared.slot } : undefined;
      }
      if (kind === "room") {
        if (action?.kind !== "room" || details.hidden !== undefined) return null;
        roomResults++;
        if (action.operation === "repair") {
          if (!readset.repairs.some((repair) => repair.entries.some((id) => id === details.replace))) return null;
        } else if (readset.scopedRoomTarget !== details.replace) return null;
      }
      if (selection === "agenda") {
        if (action?.kind !== "availability" || who !== action.actorId || ++scopedSelections !== 1) return null;
      }
      if (typeof selection === "string" && selection.startsWith("proposal ")) {
        if (action?.kind !== "offer" || who !== action.actorId || ++scopedSelections !== 1) return null;
      }
      if (selection === "circumstance") {
        if (action?.kind !== "room") return null;
        if (action.operation === "repair") {
          if (++repairClearances !== 1) return null;
        } else if (!readset.circumstance) return null;
      }
      if (action?.kind === "availability" || action?.kind === "offer") {
        if (
          kind !== "speech" ||
          who !== action.actorId ||
          details.keep !== undefined ||
          (selection !== undefined &&
            selection !== "agenda" &&
            (typeof selection !== "string" || !selection.startsWith("proposal ")))
        )
          return null;
      }
      if (who && typeof who === "object") {
        if (action?.kind !== "approach" || !object(who)) return null;
        const identity = typeof who.existingId === "string" ? who.existingId : who.name;
        if (typeof identity !== "string" || (introducedCharacter !== undefined && introducedCharacter !== identity))
          return null;
        introducedCharacter = identity;
      }
    }
    if (focused) {
      const narration =
        kind === "visible" && selection === undefined && who === undefined && !Object.keys(details).length;
      if (
        (!narration &&
          ((kind !== "speech" && (focused.kind !== "move" || kind !== "visible")) || who !== focused.actorId)) ||
        terms !== undefined ||
        evidence !== undefined ||
        Object.keys(details).some((key) => !["to", "whisper"].includes(key)) ||
        [row.to, row.whisper].some((target) => target !== undefined && target !== "player")
      )
        return null;
      if (selection !== undefined) {
        if ((selection !== "agree" && selection !== "no agreement") || (answer && answer !== selection)) return null;
        answer = selection;
        selection =
          index !== decisionLine
            ? undefined
            : focused.kind === "plan"
              ? selection === "agree"
                ? "appointment"
                : "decline plan"
              : selection === "agree"
                ? readset.source.scene.contactGeneration?.accessRequest?.duration === "standing"
                  ? "access.decide"
                  : 1
                : undefined;
      }
    }
    const part = {
      [channel]: text,
      ...details,
      ...(terms !== undefined && { terms }),
      ...(selection !== undefined && { choice: selection }),
    };
    if (readset.sceneReplyContract && selection === "agenda" && object(terms) && !Object.hasOwn(terms, "slot")) {
      const available = typeof who === "string" && readset.agendaAvailability?.[who];
      const window = available && Object.entries(available)[0];
      if (!window || terms.free !== true || Object.keys(terms).some((key) => !["free", "protection"].includes(key)))
        return null;
      const [date, [[startMinute, endMinute]]] = window;
      part.terms = {
        available: { date, startMinute, endMinute },
        ...(terms.protection !== undefined && { protection: terms.protection }),
      };
    }
    const accessRequest = readset.source.scene.contactGeneration?.accessRequest;
    if (focused?.kind === "access" && selection === "access.decide" && accessRequest) {
      part.terms = {
        venue: accessRequest.venueId,
        zone: accessRequest.zoneId,
        decision: { outcome: "standing", visitor: "player" },
      };
    }
    if (
      readset.sceneReplyContract &&
      !focused &&
      ["handover", "zone-policy", "end-work", "bedroom", "place.discover", "permission.revoke"].includes(
        String(selection),
      )
    )
      return null;
    if (readset.sceneReplyContract && !focused && selection === "access.decide") {
      const scene = readset.source.scene;
      const encounter = scene.trespassReaction;
      const outcome = object(terms) && object(terms.decision) && terms.decision.outcome;
      if (
        !readset.automaticTrespass ||
        !encounter ||
        typeof who !== "string" ||
        !encounter.witnesses.includes(who) ||
        !object(terms) ||
        !object(terms.decision) ||
        terms.venue !== scene.placeId ||
        terms.decision.visitor !== "player" ||
        !(
          (outcome === "ban-venue" && terms.zone === null) ||
          ((outcome === "dismiss" || outcome === "ban-zone") && terms.zone === encounter.zoneId)
        )
      )
        return null;
    }
    if (selection === "withdraw access") {
      const scene = readset.source.scene;
      if (
        kind !== "speech" ||
        typeof who !== "string" ||
        !readset.standingWithdrawal?.includes(who) ||
        terms !== undefined ||
        evidence !== undefined ||
        [row.to, row.whisper].some((target) => target !== undefined && target !== "player")
      )
        return null;
      part.choice = "permission.revoke";
      part.terms = { venue: scene.placeId, zone: scene.zoneId, visitor: "player" };
    }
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
    const inferSpeaker =
      readset.readableOrdinaryReply &&
      kind === "speech" &&
      Object.keys(row).every((key) => key === "kind" || key === "text");
    const entry = {
      ...(who !== undefined && { who }),
      parts: [part],
      ...(inferSpeaker && { inferSpeaker: true as const }),
    };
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
  if (
    readset.scopedSceneActions &&
    action?.kind === "room" &&
    action.operation === "repair" &&
    roomResults &&
    !repairClearances
  )
    return null;
  if (readset.scopedSceneActions && action?.kind === "offer" && scopedSelections !== 1) return null;
  if (focused ? !answer : readset.proposedTime && !planningDecisions) return null;
  return result;
}
