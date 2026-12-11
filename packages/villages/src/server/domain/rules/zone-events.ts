import type { VenueReplyLine, VenueScene } from "../models/scene-model.js";
import type { VillageVenue } from "../models/world.js";
import { asRecord, asTrimmedString } from "./coerce.js";
import { badGateway, VillagesRequestError } from "./errors.js";
import { contactNeighbors, contactPosition, type ContactIntent, type ContactMove } from "./venue-contact.js";
import { isSceneAside, MAX_SCENE_ASIDES, speechDelivery } from "../../../shared/helpers/scene-speech.js";
import { MAX_ZONE_VILLAGERS } from "./venue-model.js";
import { readStagingCues } from "../../../shared/helpers/scene-staging.js";
import { sceneLayoutVenue } from "./scene-layout.js";
import { venueZones } from "./venue-zones.js";

/** Loud sound reaches at most two captured Zone connections. */
export function zoneSoundRange(scene: VenueScene, venue: VillageVenue, origin: string): string[] {
  const adjacent = contactNeighbors(venue, origin, scene);
  return [...new Set([origin, ...adjacent, ...adjacent.flatMap((id) => contactNeighbors(venue, id, scene))])];
}

/** Invalid writer metadata, independent of System's movement interpretation. */
export class InvalidNarratedSound extends VillagesRequestError {
  constructor() {
    super(502, "The reply used an invalid narrated sound. Your draft is preserved.");
  }
}

/** One Scene writer resolves events. Code owns their sources and audiences. */
export function zoneEventScene(
  scene: VenueScene,
  venue: VillageVenue,
  intent: {
    targetId?: string;
    zoneId?: string;
    contactKind?: ContactIntent["kind"];
    priorityIds?: string[];
  } = {},
): VenueScene {
  const occupants = (scene.sceneAttendance?.occupants ?? []).filter(
    (person) => !scene.departedIds?.includes(person.characterId),
  );
  // Delivery is never capped. Only the cast offered a reaction/initiative beat is bounded.
  const neighbors = contactNeighbors(venue, scene.zoneId ?? "exterior", scene);
  const near = occupants.filter((person) => neighbors.includes(contactPosition(scene, person.characterId)));
  const move = scene.navigationReceipts?.at(-1);
  const cutoff =
    scene.conversationThrough &&
    scene.submissions.findLastIndex((turn) => turn.episodeId === scene.conversationThrough);
  const currentTurns =
    typeof cutoff === "number" ? (cutoff < 0 ? [] : scene.submissions.slice(cutoff + 1)) : scene.submissions;
  const currentLines = scene.conversationThrough && new Set(currentTurns.flatMap((turn) => turn.replyLineIds ?? []));
  const previous = move && currentTurns.findLast((turn) => turn.acceptance.status === "applied");
  const previousSpeakers = new Set<string>();
  if (
    move &&
    move.originZoneId !== move.destinationZoneId &&
    move.destinationZoneId === scene.zoneId &&
    previous?.zoneIdAtTurn === move.originZoneId &&
    Date.parse(previous.at) <= Date.parse(move.at)
  ) {
    const replyIds = new Set(previous.replyLineIds);
    for (const line of scene.lines) {
      if (
        replyIds.has(line.id) &&
        line.kind === "dialogue" &&
        line.zoneId === move.originZoneId &&
        !line.contactHidden &&
        !line.viaDoorway &&
        line.heardBy?.includes("player")
      )
        previousSpeakers.add(line.speakerId);
    }
  }
  const continuing = new Set(
    scene.lines
      .filter(
        (line) =>
          (!currentLines || currentLines.has(line.id)) &&
          !line.contactHidden &&
          line.kind !== "narration" &&
          line.role !== "user",
      )
      .slice(-2)
      .map((line) => line.speakerId),
  );
  const layout = venueZones(sceneLayoutVenue(venue, scene));
  const seenZones = new Set(layout.filter((zone) => zone.seen && !zone.closed).map((zone) => zone.id));
  const established = near.filter((person) =>
    scene.doorwayContacts?.some(
      (contact) =>
        contact.characterId === person.characterId &&
        contact.playerZoneId === scene.zoneId &&
        contact.characterZoneId === contactPosition(scene, person.characterId),
    ),
  );
  // Contact targets influence casting and invitations. The audience comes from positions.
  const publicDoorway = new Set(
    scene.zoneId === "exterior" || scene.area === "outside" || intent.zoneId
      ? layout
          .filter((zone) => zone.kind === "public" && !zone.closed && (!intent.zoneId || zone.id === intent.zoneId))
          .map((zone) => zone.id)
      : [],
  );
  const atPublicDoorway = ({ characterId }: { characterId: string }) =>
    publicDoorway.has(contactPosition(scene, characterId));
  const doorway = near.filter(atPublicDoorway);
  const contactTargets = intent.contactKind
    ? doorway.filter(({ characterId }) => !intent.targetId || intent.targetId === characterId)
    : [];
  const hosts = contactTargets.filter(({ characterId }) => venue.access?.managerIds.includes(characterId));
  const opening = hosts.length === 1 ? hosts : contactTargets.length === 1 ? contactTargets : [];
  const eligible = near.filter(
    (person) =>
      (seenZones.has(contactPosition(scene, person.characterId)) &&
        (!scene.activeIds.length || intent.targetId === person.characterId)) ||
      established.includes(person) ||
      opening.includes(person) ||
      (previousSpeakers.has(person.characterId) && contactPosition(scene, person.characterId) === move?.originZoneId),
  );
  const selectedRemote = eligible.filter((person) => person.characterId === intent.targetId);
  const doorwayVoice = [...new Set([...established, ...opening].map(({ characterId }) => characterId))];
  const publicNeighbors = near.filter((person) =>
    layout.some(
      (zone) => zone.id === contactPosition(scene, person.characterId) && zone.kind === "public" && !zone.closed,
    ),
  );
  const candidates = [...selectedRemote, ...opening, ...established, ...eligible, ...publicNeighbors];
  const offered = [...new Map(candidates.map((person) => [person.characterId, person])).values()].slice(0, 4);
  const priority = [
    ...[...(intent.priorityIds ?? []), ...(intent.targetId ? [intent.targetId] : [])].filter(
      (id) => scene.activeIds.includes(id) && contactPosition(scene, id) === scene.zoneId,
    ),
    ...selectedRemote.map((person) => person.characterId),
    ...scene.activeIds.filter((id) => continuing.has(id)),
    ...opening.map((person) => person.characterId),
    ...scene.activeIds,
    ...offered.map((person) => person.characterId),
  ];
  const actorIds = [...new Set(priority)].slice(0, MAX_ZONE_VILLAGERS);
  const selected = actorIds;
  const leadSpeakerId =
    intent.targetId &&
    selected.includes(intent.targetId) &&
    ((scene.activeIds.includes(intent.targetId) && contactPosition(scene, intent.targetId) === scene.zoneId) ||
      doorwayVoice.includes(intent.targetId))
      ? intent.targetId
      : undefined;
  const cast = selected.flatMap((id) => {
    const person =
      scene.participants.find((entry) => entry.characterId === id) ??
      occupants.find((entry) => entry.characterId === id);
    return person ? [person] : [];
  });
  return {
    ...scene,
    participants: cast,
    contactGeneration: {
      zoneEvents: true,
      hearing: "connected",
      venue,
      instruction: "",
      ...(intent.contactKind ? { contactKind: intent.contactKind } : {}),
      localIds: scene.activeIds,
      ...(leadSpeakerId ? { leadSpeakerId } : {}),
      remoteIds: offered.map((person) => person.characterId).filter((id) => selected.includes(id)),
      ...(doorwayVoice.length ? { doorwayVoiceIds: doorwayVoice.filter((id) => selected.includes(id)) } : {}),
      ...(actorIds ? { actorIds } : {}),
    },
  };
}

/** The writer needs reach relationships, not the names of hidden occupied rooms. */
export function zoneEventHearingContext(scene: VenueScene, venue: VillageVenue): string {
  const actors = ["player", ...scene.participants.map((person) => person.characterId)];
  const position = (id: string) => (id === "player" ? (scene.zoneId ?? "exterior") : contactPosition(scene, id));
  const groups = Map.groupBy(actors, position);
  return (
    "Hearing groups (GM only): " +
    JSON.stringify(
      [...groups].flatMap(([zone, local]) => {
        if (!zone) return [];
        const adjacent = contactNeighbors(venue, zone, scene);
        const across = actors.filter((actor) => adjacent.includes(position(actor)));
        return [{ local, ...(across.length ? { across } : {}) }];
      }),
    )
  );
}

/** No model-authored audiences and no extra evidence lines or index remapping. */
export function routeZoneEvents(
  segments: readonly unknown[],
  scene: VenueScene,
  lines: VenueReplyLine[],
  moves: Pick<ContactMove, "characterId" | "zoneId" | "segment">[],
  playerMoves: readonly { zoneId: string; segment: number }[] = [],
  explicitSceneEvidence = false,
  orderedSceneBeats: boolean | 2 = false,
  automaticReading = false,
  remoteDeparturePlayback = false,
  publicSound = false,
) {
  const venue = scene.contactGeneration?.venue;
  if (!venue) return false;
  let withheldAdjacentPassage = false;
  const legacySound = !scene.contactGeneration?.hearing;
  const connectedSpeech = scene.contactGeneration?.hearing === "connected";
  const ids = [
    ...new Set([...(scene.sceneAttendance?.occupants ?? []).map((person) => person.characterId), ...scene.activeIds]),
  ].filter((id) => !scene.departedIds?.includes(id));
  const playerZoneAt = (index: number) =>
    playerMoves.findLast((move) => move.segment <= index)?.zoneId ?? scene.zoneId ?? "exterior";
  const orderedMoves = moves.toSorted((a, b) => a.segment - b.segment);
  const position = (id: string, index: number) =>
    id === "player"
      ? playerZoneAt(index)
      : scene.pendingNpcAdmissions?.some((arrival) => arrival.npc.id === id && arrival.segment > index)
        ? ""
        : (orderedMoves.findLast((move) => move.characterId === id && move.segment <= index)?.zoneId ??
          contactPosition(scene, id));
  const inZones = (zones: string[], index: number) => ids.filter((id) => zones.includes(position(id, index)));
  lines.forEach((line, index) => {
    const playerZone = playerZoneAt(index);
    if (
      moves.some((move) => move.segment === index) ||
      playerMoves.some((move) => move.segment === index) ||
      scene.pendingNpcAdmissions?.some((arrival) => arrival.segment === index)
    )
      line.physicalIdsAfter = inZones([playerZone], index);
    const row = asRecord(segments[index]);
    if (
      remoteDeparturePlayback &&
      line.kind === "narration" &&
      orderedMoves.some(
        (move) => move.segment === index && move.zoneId === "" && position(move.characterId, index - 1) !== playerZone,
      )
    ) {
      line.narratorOnly = true;
      delete line.physicalIdsAfter;
    }
    if (line.narratorOnly) {
      line.zoneId = playerZone;
      line.heardBy = ["player"];
      return;
    }
    const actor = line.speakerId;
    const priorSpeech = row.afterSpeech === undefined ? undefined : lines[index - 1];
    if (
      row.afterSpeech !== undefined &&
      (line.kind !== "narration" ||
        !priorSpeech?.zoneId ||
        priorSpeech.kind === "narration" ||
        asRecord(segments[index - 1]).id !== row.afterSpeech ||
        row.actors !== undefined ||
        row.sound !== undefined ||
        (row.staging !== undefined && !(Array.isArray(row.staging) && row.staging.length === 0)))
    )
      throw badGateway("A visual Scene beat needs its preceding speech location. Your draft is preserved.");
    const origin = line.kind === "narration" ? (priorSpeech?.zoneId ?? playerZone) : position(actor, index);
    const sources = scene.contactGeneration?.actorIds ?? [
      ...(scene.contactGeneration?.localIds ?? scene.activeIds),
      ...(scene.contactGeneration?.remoteIds ?? []),
    ];
    if (!origin || (line.kind !== "narration" && (!ids.includes(actor) || !sources.includes(actor))))
      throw badGateway("The reply used an unknown sound source. Your draft is preserved.");
    line.zoneId = origin;
    const local = inZones([origin], index);
    if (explicitSceneEvidence && line.kind === "narration" && Array.isArray(row.actors)) {
      // Either end of an actual crossing can be visible on its own beat.
      const visible = (id: string) =>
        id === "player" ||
        local.includes(id) ||
        (orderedMoves.some((move) => move.characterId === id && move.segment === index) &&
          position(id, index - 1) === playerZoneAt(index - 1));
      if (!row.actors.every(visible))
        throw badGateway("The Scene describes an action outside the player's view. Your draft is preserved.");
    }
    if (line.kind === "narration" && Array.isArray(row.actors) && row.actors.length === 1) {
      const performer = row.actors[0];
      if (performer === "player" || local.includes(performer)) line.performedBy = performer;
    }
    const near = [origin, ...contactNeighbors(venue, origin, scene)];
    const spoken = line.kind === "dialogue" || line.kind === "side";
    const loud = speechDelivery(line) === "shout" && spoken;
    const playerNear = near.includes(playerZone);
    const localPassage = row.localPassage === true;
    const carriesAcross = spoken && (loud || connectedSpeech);
    line.heardBy = carriesAcross ? inZones(near, index) : local;
    if (speechDelivery(line) === "whisper") {
      if (
        !line.targetId ||
        (line.targetId !== "player" && !local.includes(line.targetId)) ||
        (line.targetId === "player" && origin !== playerZone)
      )
        throw badGateway("A whisper needs a recipient in the same Zone. Your draft is preserved.");
      line.heardBy = local.filter((id) => id === actor || id === line.targetId);
    }
    const doorwayVoice =
      spoken &&
      playerNear &&
      origin !== playerZone &&
      line.targetId === "player" &&
      !!scene.contactGeneration?.doorwayVoiceIds?.includes(actor) &&
      (!explicitSceneEvidence || (playerZone === scene.zoneId && origin === contactPosition(scene, actor)));
    const playerWords =
      speechDelivery(line) === "whisper"
        ? line.targetId === "player"
        : doorwayVoice || (carriesAcross ? near : [origin]).includes(playerZone);
    if (line.kind === "narration" ? origin === playerZone : playerWords) line.heardBy.push("player");
    if (priorSpeech && origin !== playerZone) line.contactHidden = true;
    if (line.kind !== "narration") {
      line.viaDoorway = origin !== playerZone;
      line.contactHidden = !playerWords;
    }
    if (row.sound !== undefined) {
      if (!legacySound && !publicSound) throw new InvalidNarratedSound();
      const cue = asRecord(row.sound);
      const sourceId = asTrimmedString(cue.sourceId);
      const text = asTrimmedString(cue.text);
      if (
        line.kind !== "narration" ||
        !text ||
        text.length > 300 ||
        (cue.loud !== undefined && typeof cue.loud !== "boolean") ||
        (sourceId !== "__venue_scene__" &&
          sourceId !== "player" &&
          (!ids.includes(sourceId) || !sources.includes(sourceId)))
      )
        throw new InvalidNarratedSound();
      // Narrator-tagged ambience stays ordinary local prose, even with loud:true.
      // It has no actor position and cannot grant remote hearing or evidence.
      if (sourceId !== "__venue_scene__") {
        const sourceZone = position(sourceId, index);
        if (!sourceZone) throw badGateway("The reply used an unknown sound source. Your draft is preserved.");
        const soundZones = [sourceZone, ...contactNeighbors(venue, sourceZone, scene)];
        const loudRange = zoneSoundRange(scene, venue, sourceZone);
        if (cue.loud === true ? !loudRange.includes(playerZone) : !soundZones.includes(playerZone))
          throw badGateway("The reply narrated a sound outside hearing range. Your draft is preserved.");
        // Full prose remains local. Other listeners receive only the acoustic cue,
        // under this same line ID; neither visuals nor evidence audiences expand.
        line.soundOnly = {
          characterIds: (cue.loud === true ? inZones(loudRange, index) : inZones(soundZones, index)).filter(
            (id) => publicSound || !local.includes(id),
          ),
          player: publicSound && soundZones.includes(playerZone),
          text,
        };
      }
    }
    if (legacySound && spoken && !localPassage) {
      const wordZones = loud ? near : [origin];
      const loudZones = loud ? zoneSoundRange(scene, venue, origin) : near;
      const audibleIds = inZones(loudZones, index);
      const distant = audibleIds.filter((id) => !wordZones.includes(position(id, index)));
      const playerNoise = !wordZones.includes(playerZone) && loudZones.includes(playerZone);
      if (distant.length || playerNoise)
        line.soundOnly = {
          characterIds: distant,
          player: playerNoise,
          text: loud
            ? "A loud voice calls out elsewhere in the Venue; the words are indistinct."
            : "Indistinct voices carry from a connected Zone; the words are unclear.",
        };
    }
    if (localPassage) {
      // The captured speaker location and whisper audience govern delivery.
      // Store the intact passage as local narration, without a verbatim speaker
      // or an attributed performer that a later decision could cite.
      if (playerWords && origin !== playerZone) withheldAdjacentPassage = true;
      line.heardBy = line.heardBy.filter((id) => position(id, index) === origin);
      line.contactHidden = !line.heardBy.includes("player");
      line.kind = "narration";
      line.speakerId = "__venue_scene__";
      delete line.delivery;
      delete line.targetId;
      delete line.presentation;
      delete line.viaDoorway;
    }
    // Visual staging cannot disclose offstage residents, even on an audible line.
    line.staging = readStagingCues(
      line.staging,
      ids.filter((id) => position(id, index) === playerZone),
    );
  });
  // Inaudible events cannot anchor visible asides.
  const visible = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => !line.contactHidden || line.soundOnly?.player);
  if (orderedSceneBeats === true) return withheldAdjacentPassage;
  if (orderedSceneBeats === 2) {
    if (automaticReading) {
      let previous: { actor?: string; channel: string; pause: boolean; group: string } | undefined;
      for (const { line, index } of visible) {
        const row = asRecord(segments[index]);
        const audibleOnly = line.contactHidden === true;
        const channel = audibleOnly
          ? "sound"
          : line.narratorOnly
            ? "private"
            : line.kind === "narration"
              ? "visible"
              : "words";
        const actor = audibleOnly ? undefined : channel === "words" ? line.speakerId : line.performedBy;
        const starts = !audibleOnly && Array.isArray(row.paragraphStarts) ? row.paragraphStarts : [];
        const samePassage =
          previous &&
          previous.actor === actor &&
          (channel === previous.channel || (previous.channel === "words" && channel === "visible"));
        const aside = isSceneAside(line);
        const continues = previous && (aside || (!previous.pause && starts[0] !== 0 && samePassage));
        const group: string = (continues && previous.group) || "passage-" + index;
        line.readingBeat = group;
        if (!aside || !previous) previous = { actor, channel, group, pause: starts.at(-1) === line.content.length };
        else previous.pause = true;
      }
    }
    // Only trailing visible asides can float without changing the authored order.
    let start = 0;
    const groupOf = (i: number) => visible[i].line.readingBeat ?? asRecord(segments[visible[i].index]).readingBeat;
    while (start < visible.length) {
      const key = groupOf(start);
      let end = start + 1;
      while (end < visible.length && key && groupOf(end) === key) end++;
      const group = visible.slice(start, end);
      const lastMain = group.findLastIndex(({ line }) => line.presentation !== "aside" && line.kind !== "side");
      if (lastMain >= 0 && group.length - lastMain - 1 <= MAX_SCENE_ASIDES)
        for (const { line } of group.slice(lastMain + 1)) line.anchorIndex = group[lastMain].index;
      start = end;
    }
    return withheldAdjacentPassage;
  }
  const first = visible.find(({ line }) => !isSceneAside(line)) ?? visible[0];
  if (!first) return withheldAdjacentPassage;
  if (isSceneAside(first.line)) first.line.presentation = "main";
  let anchor = first.index;
  const asideCounts = new Map<number, number>();
  for (const { line, index } of visible) {
    delete line.anchorIndex;
    const asideCount = asideCounts.get(anchor) ?? 0;
    if (isSceneAside(line) && asideCount < MAX_SCENE_ASIDES) {
      line.anchorIndex = anchor;
      asideCounts.set(anchor, asideCount + 1);
    } else {
      if (isSceneAside(line)) line.presentation = "main";
      anchor = index;
    }
  }
  return withheldAdjacentPassage;
}
