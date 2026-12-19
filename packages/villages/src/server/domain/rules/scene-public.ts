import { readPlayerIdentity } from "./village-projections.js";
import { accessOfferToken } from "./scene-visit-speech.js";
import { playerOuting, outingPresence } from "./venue-outing.js";
import type { VillageState } from "../models/world.js";
import { contactPosition } from "./venue-contact.js";
import { sceneMoveWithPlan } from "./resident-movement.js";
import { sceneAccessDestinations } from "./scene-visit-speech.js";
import type { VenueRecordEvent, VenueScene, VenueSubmission } from "../models/scene-model.js";
import { asRecord, asTrimmedString } from "./coerce.js";
import { deriveVillageMoment } from "./village-clock.js";
import { villageLighting } from "../../../shared/helpers/village-lighting.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { readLoreUse } from "../../../shared/helpers/lore.js";
import { conflict } from "./errors.js";
import {
  sceneFailureDiagnostic,
  type SceneFailureDiagnostic,
} from "../../../shared/contracts/scene-failure-diagnostic.js";
import { findLocation } from "./places.js";
import { SCENE_EXPRESSION_REJECTION } from "./sprite-expressions.js";
import { inlineSceneCaption } from "./scene-quoted-passage.js";
import { sceneParagraphStarts } from "./scene-transcript.js";
/** The ordinary change feed carries visible notices and recovery controls, never owner diagnostics. */
export function publicSceneChanges(value: unknown) {
  const row = asRecord(value);
  const notices = (value: unknown) =>
    (Array.isArray(value) ? value : []).map((value) => {
      const notice = asRecord(value),
        wish = asRecord(notice.wishUpdate);
      return {
        id: notice.id,
        kind: notice.kind,
        text: notice.text,
        detail: notice.detail,
        ...(notice.wishUpdate ? { wishUpdate: { actorId: wish.actorId, wishId: wish.wishId, state: wish.state } } : {}),
      };
    });
  const summary = asRecord(row.processingSummary);
  return {
    sceneId: row.sceneId,
    changes: (Array.isArray(row.changes) ? row.changes : []).map((value) => {
      const change = asRecord(value);
      return { submissionId: change.submissionId, at: change.at, notices: notices(change.notices) };
    }),
    notices: notices(row.notices),
    dismissedNoticeIds: row.dismissedNoticeIds,
    hiddenWishNoticeIds: row.hiddenWishNoticeIds,
    unresolved: (Array.isArray(row.unresolved) ? row.unresolved : []).map((value) => {
      const issue = asRecord(value);
      return {
        submissionId: issue.submissionId,
        status: issue.status,
        at: issue.at,
        diagnosticId: issue.diagnosticId,
        reason: issue.reason,
        diagnostic: sceneFailureDiagnostic(issue.diagnostic),
      };
    }),
    processingSummary: { pending: summary.pending, failed: summary.failed, rejected: summary.rejected },
    backgroundChecks: (Array.isArray(row.backgroundChecks) ? row.backgroundChecks : []).map((value) => ({
      status: asRecord(value).status,
    })),
    activeRequest: { status: asRecord(row.activeRequest).status },
    nextCursor: row.nextCursor,
    hasMore: row.hasMore,
  };
}

export function sceneTurnPublished(value: unknown) {
  return asRecord(asRecord(value).acceptance).status === "applied";
}
export function sceneTurnNotices(turn?: VenueSubmission): VenueRecordEvent[] {
  return turn?.acceptance.status === "applied" ? (turn.recordEvents ?? []) : [];
}
export function sceneTravelOffers(scene: VenueScene) {
  if (scene.status !== "active") return [];
  // A confirmed remote grant lives in the native permission ledger. Derive
  // Visit on reload too, without a second write to the original dialogue.
  for (let i = scene.submissions.length - 1; i >= 0; i--) {
    const turn = scene.submissions[i];
    const events = sceneTurnNotices(turn).filter((event) => event.travel);
    if (events.length) return events.reverse();
    const request = turn.accessRequest;
    if (!turn.invitation || !request || request.venueId === scene.placeId || !sceneTurnPublished(turn)) continue;
    const grantId = "player-offer-accept-" + accessOfferToken(scene, turn);
    const venue = findLocation(scene.continuity?.facts, request.venueId);
    if (
      venue?.access?.permissions.some(
        (row) =>
          row.id === grantId &&
          row.issuerId === turn.targetId &&
          row.visitorId === "player" &&
          row.zoneId === request.zoneId &&
          !row.revoked &&
          row.sceneId === null,
      )
    )
      return [
        {
          id: "notice:" + grantId,
          kind: "venue" as const,
          text: "Permission saved",
          travel: { venueId: venue.id, zoneId: request.zoneId, grantId, label: venue.name },
        },
      ];
  }
  return [];
}
function unpublishedLines(submissions: unknown[]) {
  return new Set(
    submissions.flatMap((value) => {
      const turn = asRecord(value);
      return !sceneTurnPublished(turn) && Array.isArray(turn.replyLineIds) ? (turn.replyLineIds as string[]) : [];
    }),
  );
}
export function sceneLineVisibility(submissions: VenueSubmission[]) {
  const unpublished = unpublishedLines(submissions),
    published = new Set(submissions.filter(sceneTurnPublished).map((turn) => turn.id));
  return (line: VenueScene["lines"][number]) =>
    !unpublished.has(line.id) && (line.kind !== "input" || published.has(line.inputOf ?? ""));
}
function publicLine(value: unknown, visible?: Set<string>) {
  const line = asRecord(value),
    sound = asRecord(line.soundOnly);
  if (
    line.role === "user" &&
    line.kind === "input" &&
    typeof line.inputOf === "string" &&
    line.speakerId === "player" &&
    Array.isArray(line.heardBy) &&
    line.heardBy.length === 0
  )
    return {
      id: line.id,
      inputOf: line.inputOf,
      at: line.at,
      kind: "input",
      role: "user",
      speakerId: "player",
      name: line.name,
      content: line.content,
    };
  if (line.role !== "assistant") return undefined;
  if (line.contactHidden === true || !Array.isArray(line.heardBy) || !line.heardBy.includes("player")) {
    return sound.player === true && typeof sound.text === "string"
      ? {
          id: line.id,
          at: line.at,
          kind: "narration",
          role: "assistant",
          speakerId: "__venue_scene__",
          name: "Narration",
          content: sound.text,
        }
      : undefined;
  }
  // A mixed contribution gets a portrait for playback. Its Episode retains the complete passage.
  const portrait = line.contributorId ?? line.respondentId;
  const owner =
    line.kind === "narration" && typeof portrait === "string" && (!visible || visible.has(portrait))
      ? portrait
      : undefined;
  const fields = [
    "id",
    "at",
    "kind",
    "role",
    "speakerId",
    "name",
    "content",
    "delivery",
    "presentation",
    "targetId",
    "asideFor",
    "viaDoorway",
    "agendaDetail",
    "presenceChange",
  ];
  const starts = sceneParagraphStarts(line.paragraphStarts, line.content);
  return {
    ...(line.readingBeat && typeof line.id === "string" ? { readingBeat: line.id } : {}),
    ...Object.fromEntries(fields.filter((key) => line[key] !== undefined).map((key) => [key, line[key]])),
    ...(portrait && !owner ? { name: "Narration" } : {}),
    ...(starts && typeof line.content === "string" ? { content: displayParagraphs(line.content, starts) } : {}),
    ...(owner && typeof line.content === "string"
      ? {
          speakerId: owner,
          ...(line.respondentId && typeof line.name === "string" && !starts
            ? {
                content: line.content.startsWith(line.name + ": ")
                  ? line.content.slice(line.name.length + 2)
                  : ((line.delivery ? undefined : inlineSceneCaption(line.content, line.name, "display")) ??
                    line.content),
              }
            : {}),
          kind: line.delivery === "whisper" ? "whisper" : "dialogue",
          ...(line.delivery === "whisper" && { presentation: "main", targetId: "player" }),
        }
      : {}),
    ...(Array.isArray(line.staging)
      ? { staging: line.staging.filter((cue) => !visible || visible.has(asTrimmedString(asRecord(cue).characterId))) }
      : {}),
  };
}
function displayParagraphs(content: string, starts: number[]): string {
  const paragraphs: string[] = [];
  let from = 0;
  for (const start of starts) {
    paragraphs.push(content.slice(from, start - 1));
    from = start;
  }
  return [...paragraphs, content.slice(from)].join("\n\n");
}
export function publicSceneHistoryPositions(scene: VenueScene) {
  const visible = sceneLineVisibility(scene.submissions);
  return scene.lines.flatMap((line, position) => (visible(line) && publicLine(line) ? [position] : []));
}
export function scenePresenceNotices(scene: VenueScene): VenueRecordEvent[] {
  const unpublished = unpublishedLines(scene.submissions);
  return scene.lines.flatMap((line) => {
    if (!line.presenceChange || unpublished.has(line.id)) return [];
    const projected = publicLine(line);
    return projected && "presenceChange" in projected && projected.presenceChange === true
      ? [{ id: "presence:" + scene.id + ":" + line.id, kind: "venue" as const, text: line.content }]
      : [];
  });
}
export function sameSceneHistoryTurnPolicy(before: unknown, after: unknown) {
  const policy = (value: unknown) => {
    const turn = asRecord(value);
    return [turn.id, sceneTurnPublished(turn), turn.replyLineIds];
  };
  return JSON.stringify(policy(before)) === JSON.stringify(policy(after));
}
export function sceneProcessingSummary(scene: VenueScene) {
  return {
    pending: scene.submissions.filter((turn) => turn.acceptance.status === "pending").length,
    failed: scene.submissions.filter((turn) => turn.acceptance.status === "held").length,
    rejected: scene.submissions.reduce((count, turn) => count + turn.acceptance.rejected.length, 0),
  };
}
const sceneFields = [
  "id",
  "placeId",
  "placeName",
  "zoneId",
  "area",
  "privateOwnerId",
  "privateAccessOwnerId",
  "startedAt",
  "endedAt",
  "lastActivityAt",
  "endReason",
  "status",
  "sceneRevision",
] as const;
function authority(
  scene: VenueScene,
  describeReply?: (turn: VenueSubmission) => SceneFailureDiagnostic | undefined,
  offers: VenueRecordEvent[] = [],
) {
  if (scene.pendingAccessClaim) throw conflict("That Scene is still settling its entry invitation.");
  const arrival =
    scene.status !== "closed" &&
    scene.lines.findLast((line) => line.id.startsWith("arrival-") && line.heardBy.includes("player"));
  const facts = scene.continuity?.facts;
  const visible = new Set(scene.activeIds);
  const choices = offers.map((event) => {
    const destination = event.travel!;
    const venue = findLocation(facts, destination.venueId);
    const room = offers.some((other) => other !== event && other.travel?.venueId === destination.venueId)
      ? venue?.zones?.find((zone) => zone.id === destination.zoneId)
      : undefined;
    return { id: event.id, label: room ? venue!.name + " / " + room.name : (venue?.name ?? destination.label) };
  });
  const [travel, ...alternatives] = choices;
  const replyIds = new Set(publicSceneLiveReply(scene).lines.map((line) => line.id));
  const replyTurn = scene.submissions.findLast(
    (turn) => sceneTurnPublished(turn) && turn.replyLineIds?.some((id) => replyIds.has(id)),
  );
  const presentationAt =
    replyTurn && replyTurn.at > (scene.continuity?.capturedAt ?? "") ? replyTurn.at : scene.continuity?.capturedAt;
  const travelAt = new Date(presentationAt ?? scene.startedAt);
  const presence =
    facts && scene.status === "active" && scene.zoneId ? outingPresence(facts as VillageState, travelAt) : undefined;
  const rejected = replyTurn?.acceptance.rejected ?? [];
  const presentVenue = facts && findLocation(facts, scene.placeId);
  const localTravelAt = new ZonedDate(travelAt, facts?.timeZone || "UTC");
  const accessDestinations =
    facts && Number.isFinite(travelAt.getTime())
      ? scene.activeIds.flatMap((actorId) => {
          const destinations = sceneAccessDestinations(facts, scene, actorId, travelAt);
          return destinations.length ? [{ actorId, destinations }] : [];
        })
      : [];
  const moveWithDestinations =
    scene.status === "active" && facts && presentVenue && Number.isFinite(localTravelAt.getTime())
      ? scene.activeIds.flatMap((actorId) => {
          const zoneIds = (presentVenue.zones ?? []).flatMap((zone) =>
            zone.seen &&
            sceneMoveWithPlan(facts as VillageState, presentVenue, scene, { actorId, zoneId: zone.id }, localTravelAt)
              ? [zone.id]
              : [],
          );
          return zoneIds.length ? [{ actorId, zoneIds }] : [];
        })
      : [];
  return {
    ...(rejected.length
      ? {
          replyWarning: rejected.every((row) => row.reason === SCENE_EXPRESSION_REJECTION) ? "expression" : "detail",
          replyWarningDiagnostic:
            replyTurn && describeReply?.({ ...replyTurn, acceptance: { ...replyTurn.acceptance, rejected } }),
        }
      : {}),
    ...Object.fromEntries(sceneFields.filter((key) => scene[key] !== undefined).map((key) => [key, scene[key]])),
    ...(arrival && arrival.zoneId === scene.zoneId ? { zoneArrivalId: arrival.id } : {}),
    version: 1 as const,
    ...(scene.visitorIntroduction ? { visitorIntroduction: true as const } : {}),
    ...(scene.trespass?.zoneId === scene.zoneId && scene.trespass ? { trespassing: true as const } : {}),
    ...(scene.trespassReaction &&
    scene.status === "active" &&
    (!scene.operation ||
      (scene.operation.status === "complete" &&
        !scene.operation.error &&
        scene.operation.id !== scene.trespassReaction.id)) &&
    !scene.submissions.some((row) => row.acceptance.status === "pending" || row.acceptance.status === "held")
      ? { trespassReactionId: scene.trespassReaction.id }
      : {}),
    ...(scene.status === "active" && scene.zoneId
      ? { whisperRecipientIds: scene.activeIds.filter((id) => contactPosition(scene, id) === scene.zoneId) }
      : {}),
    ...(moveWithDestinations.length ? { moveWithDestinations } : {}),
    ...(accessDestinations.length ? { accessDestinations } : {}),
    ...(scene.status === "active" && facts
      ? {
          relationshipResidentIds: facts.villagers
            .filter(
              ({ characterId }) => visible.has(characterId) && contactPosition(scene, characterId) === scene.zoneId,
            )
            .map(({ characterId }) => characterId),
          planningResidentIds: facts.villagers
            .filter(
              ({ characterId, agenda }) =>
                agenda && visible.has(characterId) && contactPosition(scene, characterId) === scene.zoneId,
            )
            .map(({ characterId }) => characterId),
        }
      : {}),
    movementCompanions: (scene.movementAgreements ?? []).flatMap((row) => {
      const person = scene.sceneAttendance?.occupants.find((actor) => actor.characterId === row.actorId);
      return person && row.from === scene.zoneId && contactPosition(scene, row.actorId) === row.from
        ? [
            {
              id: row.actorId,
              name: person.name,
              zoneId: row.zoneId,
              ...(row.trespass ? { trespass: true as const } : {}),
            },
          ]
        : [];
    }),
    ...(scene.status === "opening" && scene.visitEvent ? { visitEventOpening: true as const } : {}),
    ...(travel && { travel: { ...travel, ...(alternatives.length && { alternatives }) } }),
    activeIds: [...scene.activeIds],
    participants: scene.participants
      .filter((person) => visible.has(person.characterId))
      .map(({ characterId, name, doing }) => ({ characterId, name, doing })),
    doorwayContacts: (scene.doorwayContacts ?? []).map(({ characterId, playerZoneId, delivery }) => ({
      characterId,
      playerZoneId,
      delivery,
    })),
    ...(facts
      ? {
          capturedContext: true,
          ...(scene.status === "active" &&
            scene.zoneId &&
            facts.venues.some((place) => place.id === scene.placeId) && {
              outingVenues: facts.venues
                .filter((place) => place.id !== scene.placeId && place.zones?.some((zone) => zone.kind === "exterior"))
                .map((place) => ({
                  id: place.id,
                  name: place.name,
                  ...playerOuting(facts as VillageState, scene, place.id, travelAt, presence),
                })),
            }),
          playerName: readPlayerIdentity(facts).name || facts.playerName || "You",
          currentTime: (() => {
            const moment = deriveVillageMoment({
              foundedAt: facts.foundedAt,
              seed: facts.seed,
              timeZone: facts.timeZone || undefined,
              now: new Date(presentationAt!),
            });
            return moment.weekday + ", " + moment.dateLabel + " · " + moment.localTime;
          })(),
          lighting: villageLighting(presentationAt!, facts.timeZone || undefined) === "night" ? "night" : "day",
        }
      : {}),
    connectionMap: (scene.sceneAttendance?.layout ?? []).map(({ id, connectedTo }) => ({ id, connectedTo })),
    processingSummary: sceneProcessingSummary(scene),
    lore: readLoreUse(replyTurn?.lore),
    ...(scene.submissions.length
      ? {
          latestTurn: {
            id: scene.submissions.at(-1)!.id,
            at: scene.submissions.at(-1)!.at,
            published: sceneTurnPublished(scene.submissions.at(-1)),
          },
        }
      : {}),
  };
}
export function publicSceneAuthority(
  scene: VenueScene,
  describeReply?: (turn: VenueSubmission) => SceneFailureDiagnostic | undefined,
  offers?: VenueRecordEvent[],
) {
  return authority(scene, describeReply, offers);
}

/** Arrival supersedes earlier replies; held and private lines never enter the live card. */
export function publicSceneLiveReply(scene: VenueScene) {
  const visible = sceneLineVisibility(scene.submissions);
  const lines = scene.lines.filter(visible);
  if (scene.visitorIntroduction) {
    const projected = publicSceneResponse(lines, new Set(scene.participants.map((person) => person.characterId)));
    return { id: projected.length ? scene.id + ":visitor-introduction" : "", lines: projected };
  }
  const arrival = lines.findLastIndex((line) => line.id.startsWith("arrival-") && !!publicLine(line));
  const tail = lines.findLast(
    (line, index) => index >= arrival && line.role === "assistant" && !line.presenceChange && !!publicLine(line),
  );
  if (!tail) return { id: "", lines: [] };
  const publicIds = new Set(
    lines
      .slice(Math.max(0, arrival))
      .filter((line) => !!publicLine(line))
      .map((line) => line.id),
  );
  const turn = scene.submissions.findLast(
    (turn) => sceneTurnPublished(turn) && turn.replyLineIds?.some((id) => publicIds.has(id)),
  );
  if (
    arrival < 0 &&
    turn &&
    ((turn.zoneIdAtTurn && scene.zoneId && turn.zoneIdAtTurn !== scene.zoneId) ||
      scene.navigationReceipts?.some(
        (receipt) =>
          receipt.originZoneId !== receipt.destinationZoneId && Date.parse(receipt.at) >= Date.parse(turn.at),
      ))
  )
    return { id: "", lines: [] };
  const ids = new Set(turn?.replyLineIds ?? [arrival >= 0 ? lines[arrival].id : tail.id]);
  const companionArrival = turn?.moveWithZoneId === scene.zoneId && turn?.replyLineIds?.includes(lines[arrival]?.id);
  const turnLines = lines.filter((line, index) => (companionArrival || index >= arrival) && ids.has(line.id));
  const projected = publicSceneResponse(turnLines, new Set(scene.participants.map((person) => person.characterId)));
  const continues = new Map<string, string>();
  for (const [index, action] of turnLines.entries()) {
    const speech = turnLines[index - 1];
    if (
      speech?.kind === "dialogue" &&
      !speech.readingBeat &&
      !action.readingBeat &&
      (!speech.delivery || speech.delivery === "ordinary") &&
      speech.presentation !== "aside" &&
      !speech.viaDoorway &&
      !speech.agendaDetail &&
      action.kind === "narration" &&
      action.performedBy === speech.speakerId &&
      !action.presenceChange &&
      !speech.physicalIdsAfter &&
      !action.physicalIdsAfter &&
      !speech.contactHidden &&
      !action.contactHidden &&
      speech.heardBy.includes("player") &&
      action.heardBy.includes("player")
    ) {
      continues.set(action.id, speech.id);
    }
  }
  return {
    id: turn?.episodeId ?? projected[0]?.id ?? "",
    lines: projected.map((line) =>
      continues.has(line.id) ? { ...line, continuesSpeechId: continues.get(line.id) } : line,
    ),
  };
}

/** Explicit public fields: the private fit, sources, native authority and purchased proposals never cross this boundary. */
export function publicSceneResponse<T>(value: T, visibleIds?: Set<string>): T {
  if (Array.isArray(value)) {
    const firstVisible = new Map<string, string>();
    return value.flatMap((line) => {
      const view = publicLine(line, visibleIds);
      if (!view) return [];
      if ("readingBeat" in view && view.readingBeat && typeof line.readingBeat === "string") {
        const first = firstVisible.get(line.readingBeat) ?? view.readingBeat;
        firstVisible.set(line.readingBeat, first);
        return [{ ...view, readingBeat: first }];
      }
      return [view];
    }) as T;
  }
  const row = asRecord(value);
  if (Array.isArray(row.lines) && Array.isArray(row.submissions)) {
    const scene = row as VenueScene,
      visibleLine = sceneLineVisibility(scene.submissions),
      visible = new Set(scene.activeIds ?? []);
    return {
      ...authority(scene),
      lines: publicSceneResponse(scene.lines.filter(visibleLine), visible),
      submissions: scene.submissions.map((turn) => ({
        id: turn.id,
        ...(sceneTurnPublished(turn) ? { message: turn.message } : {}),
        mode: turn.mode,
        targetId: turn.targetId,
        at: turn.at,
        status: turn.acceptance.status,
        ...(sceneTurnPublished(turn) ? { replyLineIds: turn.replyLineIds } : {}),
      })),
    } as T;
  }
  return { ...(Object.hasOwn(row, "lore") ? { lore: readLoreUse(row.lore) } : {}) } as T;
}
