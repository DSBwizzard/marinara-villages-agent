import { personalDecisions } from "./personal-decisions.js";
import { authoredClaims } from "./authored-relationships.js";
import { readPlayerIdentity } from "./player-identity.js";
import type {
  MemoryLibrary,
  MemoryListEntry,
  MemoryInspection,
  MemoryForgetRequest,
  MemoryCorrectRequest,
} from "../../../shared/contracts/village.js";
import type { VillageCardCharacter, VillageState } from "../models/world.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { ContinuityHolder, ContinuityEvidence, ContinuityVersion } from "../models/continuity-model.js";
import { episodeSourceGraph } from "../decoding/episode-codec.js";
import { continuityActor, relationshipActors } from "./continuity-actors.js";
import { cardCharacters, findCardCharacter, knownCardCharacters } from "./visitors.js";
import {
  actorContinuityEvidence,
  isNpcMotiveFacet,
  npcMemoryClass,
  witnessedMemoryText,
  continuityHolderKey,
  latestRelationshipScores,
  latestRomanticInterests,
  relationshipKey,
  continuityProtectionUnits,
  continuityViews,
  continuityVersionId,
  continuityRootId,
  continuityVersionUnit,
  continuityProtectionFingerprint,
  continuityConstraints,
  continuitySourceUnit,
  protectContinuity,
  CONTINUITY_TEXT_BYTES,
} from "./continuity.js";
import { memoryHash, memoryObject, memoryRequire } from "./memory-integrity.js";
import { badRequest, conflict, notFound } from "./errors.js";
import { findNpc } from "./places.js";
import { recallTerms } from "./text-recall.js";
import type { KnownWish } from "../../../shared/contracts/wishes.js";
import { nativeCircumstanceRoots } from "./native-continuity.js";
import type {
  RelationshipEntry,
  RelationshipProfile,
  RelationshipInspectView,
} from "../../../shared/contracts/relationships.js";
import { evaluateZoneAccess, mayInvite } from "./venue-access.js";
import { zoneClosed } from "./venue-zones.js";
import { capturedSceneCalendar } from "./scene-calendar.js";
import { protectedGenerationSources } from "./episodes.js";
import { generationActorViews } from "./continuity-retrieval.js";

export function continuityContextRevision(state: VillageState, actorId: string) {
  const holder = continuityActor(state, actorId),
    key = holder && continuityHolderKey(holder),
    protectedSources = protectedGenerationSources(state.continuity, state.episodes);
  return memoryHash([
    state.seed,
    holder,
    Object.values(state.continuity.relationshipBaselines ?? {}).filter((row) => row.owner.id === actorId),
    state.continuity.records.flatMap((record) =>
      key && record.heads[key]
        ? [
            [
              record.id,
              record.heads[key],
              record.protection[key] ?? null,
              ...(protectedSources.has(continuityVersionUnit(record.heads[key].versionId)) ? [true] : []),
            ],
          ]
        : [],
    ),
  ]);
}

export function continuityPreparationContext(state: VillageState, actorId: string, at: string) {
  const holder = continuityActor(state, actorId);
  const rows = holder
    ? generationActorViews(state.continuity, state.episodes, [holder], at, state.worldPlaces.npcs)
    : [];
  const wishes = rows.filter(
    (row) => row.owner?.id === actorId && row.version.class === "desire" && !row.version.parentId,
  );
  const circumstanceRoots = nativeCircumstanceRoots(state, at, rows);
  const circumstances = rows.filter((row) => circumstanceRoots.has(row.id));
  const authored = authoredClaims(state.continuity, state.episodes).claims;
  let remainingBytes = 1600;
  const relationships = rows
    .toSorted((a, b) => b.version.createdRevision - a.version.createdRevision)
    .filter((row) => {
      if (
        authored.get(row.id)?.class !== "information" ||
        row.version.about.some((a) => continuityActor(state, a.id)?.incarnation !== a.incarnation)
      )
        return false;
      const bytes = Buffer.byteLength(row.version.text) + 16;
      if (bytes > remainingBytes) return false;
      remainingBytes -= bytes;
      return true;
    });
  return {
    fingerprint: continuityContextRevision(state, actorId),
    protectionFingerprint: continuityProtectionFingerprint(state.continuity, holder ? [holder] : []),
    protections: continuityConstraints(state.continuity, holder ? [holder] : []),
    sources: [...new Set([...wishes, ...circumstances, ...relationships].map((row) => row.version.id))],
    wishes: wishes.map((row) => row.version.text),
    relationships: relationships.map((row) => (row.version.closed ? `Ended: ${row.version.text}` : row.version.text)),
    circumstances: circumstances.map((row) => row.version.text),
  };
}

export function continuityCircumstances(state: VillageState, actorId: string, at: string): string[] {
  const holder = continuityActor(state, actorId);
  if (!holder) return [];
  const rows = projections(state, holder, false, at),
    roots = nativeCircumstanceRoots(
      state,
      at,
      rows.map((row) => ({ id: row.record.id, holder, version: row.version })),
    );
  return rows.filter((row) => roots.has(row.record.id)).map((row) => row.version.text);
}

/** A notebook reads only its holder's learned versions, never the owner's later private state. */
export function continuityWishes(state: VillageState, actorId: string, inspection: boolean, at: string): KnownWish[] {
  if (Object.hasOwn(state.worldPlaces.npcs, actorId)) return [];
  const owner = continuityActor(state, actorId),
    holder = continuityActor(state, inspection ? actorId : "player");
  if (!owner || !holder) return [];
  const key = continuityHolderKey(holder),
    rows = projections(state, holder, false, at);
  const blocked = continuityProtectionUnits(
    state.continuity,
    holder,
    episodeSourceGraph(state.episodes.records, holder),
  );
  return rows
    .filter(
      ({ record, version }) =>
        record.owner &&
        continuityHolderKey(record.owner) === continuityHolderKey(owner) &&
        version.class === "desire" &&
        !version.parentId,
    )
    .map(({ record, version }) => {
      const facts = record.protection[key]
        ? [version]
        : state.continuity.versions.filter(
            (prior) =>
              prior.rootId === record.id &&
              (prior.administrative
                ? continuityHolderKey(prior.administrative.holder) === key
                : prior.id === continuityVersionId(state.seed, prior.operationId, holder)) &&
              !blocked.has(JSON.stringify(["version", prior.id])) &&
              prior.sources.every((source) => !blocked.has(continuitySourceUnit(source))),
          );
      return {
        wishId: record.id,
        text: version.text,
        at: version.at,
        status: version.closed?.reason ?? "open",
        followed: state.wishFollowing?.[actorId + ":" + record.id] !== false,
        details: rows
          .filter((row) => row.version.parentId === record.id && row.head.current)
          .map((row) => ({ id: row.record.id, kind: row.version.facet ?? row.version.class, text: row.version.text })),
        facts: facts
          .toSorted((a, b) => a.createdRevision - b.createdRevision)
          .map((row) => ({ id: row.id, text: row.text, at: row.at })),
      };
    });
}

export type MemoryQuery = {
  inspection?: boolean;
  characterId?: string;
  query?: string;
  limit?: number;
  cursor?: MemoryLibrary["next"];
};
const person = (state: VillageState, id: string) => ({
  id,
  name:
    id === "player"
      ? readPlayerIdentity(state).name || "You"
      : (findCardCharacter(state, id)?.cardSnapshot.name ?? findNpc(state, id)?.label ?? "Former resident"),
});
function projections(
  state: VillageState,
  holder: Extract<ContinuityHolder, { kind: "actor" }>,
  inspection: boolean,
  at: string,
) {
  const key = continuityHolderKey(holder),
    graph = episodeSourceGraph(state.episodes.records, holder),
    visible = new Map(
      continuityViews(state.continuity, holder, at, continuityProtectionUnits(state.continuity, holder, graph)).map(
        (view) => [view.id, view],
      ),
    ),
    versions = new Map(state.continuity.versions.map((version) => [version.id, version]));
  const protectedUnits =
    !inspection && state.episodes.records.some((ep) => ep.commandReceipts.some((receipt) => receipt.reading))
      ? protectedGenerationSources(state.continuity, state.episodes)
      : undefined;
  return state.continuity.records.flatMap((record) => {
    const head = record.heads[key],
      protection = record.protection[key];
    if (!head || (!inspection && !visible.has(record.id))) return [];
    const view = visible.get(record.id),
      original = versions.get(head.versionId)!;
    const version = view?.version ?? {
      ...original,
      text: original.text,
      sources: protection?.repair ? [] : original.sources.map((source) => actorContinuityEvidence(source, holder.id)),
    };
    if (
      version.sources.some((source) => source.committedReceiptId && protectedUnits?.has(continuitySourceUnit(source)))
    )
      return [];
    const npcOwner = !!record.owner && Object.hasOwn(state.worldPlaces.npcs, record.owner.id);
    if (
      !inspection &&
      npcOwner &&
      record.owner?.id !== holder.id &&
      !protection?.repair &&
      !version.administrative &&
      isNpcMotiveFacet(state.continuity, version.parentId)
    )
      return [];
    const kind = npcMemoryClass(version.class, npcOwner, record.owner?.id === holder.id);
    const witnessed =
      npcOwner && kind === "experience" && kind !== version.class && !protection?.repair && !version.administrative;
    const text = witnessed ? witnessedMemoryText(version.sources) || (inspection ? version.text : "") : version.text;
    if (witnessed && !text && !inspection) return [];
    const entry: MemoryListEntry = {
      id: record.id,
      revision: head.revision,
      kind,
      text,
      occurredAt: version.at,
      recordedAt: version.at,
      subjects: (witnessed ? [] : version.about)
        .filter((subject) => inspection || continuityActor(state, subject.id)?.incarnation === subject.incarnation)
        .map((subject) =>
          continuityActor(state, subject.id)?.incarnation === subject.incarnation
            ? person(state, subject.id)
            : { id: subject.id, name: "Former resident" },
        ),
      knownBy: [person(state, holder.id)],
      forgotten: !!protection?.forgotten,
      playerCorrection: !!protection?.repair,
    };
    return [{ entry, record, head, version, view }];
  });
}

/** Administrative books share the same per-holder projections as ordinary recall and Inspect. */
export function continuityRepairEntries(state: VillageState, at: string) {
  const ids = [
    "player",
    ...cardCharacters(state).map((row) => row.characterId),
    ...Object.keys(state.worldPlaces.npcs),
  ];
  return ids.flatMap((id) => {
    const holder = continuityActor(state, id);
    return holder
      ? projections(state, holder, true, at).map((row) => ({
          ...row,
          holder,
          person: person(state, id),
        }))
      : [];
  });
}

function sourceSpeaker(state: VillageState, source: ContinuityEvidence) {
  const actor = state.episodes.records
    .find((episode) => episode.id === source.episodeId)
    ?.actors.find((actor) => actor.id === source.actorId);
  return actor && continuityActor(state, actor.id)?.incarnation === actor.incarnation
    ? person(state, actor.id)
    : { id: source.actorId!, name: "Former resident" };
}

function relationshipAnswers(
  state: VillageState,
  residentIds?: readonly string[],
  includePending = false,
  generation?: Set<string>,
) {
  const answers = new Map<
    string,
    Pick<ContinuityVersion, "createdRevision" | "relationshipAnswer" | "relationshipAnswerScore" | "at"> & {
      id?: string;
    }
  >();
  const roots = new Map(state.continuity.records.map((record) => [record.id, record]));
  const player = continuityActor(state, "player")!;
  const blockedByHolder = new Map<string, ReadonlySet<string>>();
  for (const version of state.continuity.versions) {
    if (!version.relationshipAnswer) continue;
    const record = roots.get(version.rootId);
    if (!record?.owner || (residentIds && !residentIds.includes(record.owner.id))) continue;
    const owner = record.owner;
    const holder = version.id === continuityVersionId(state.seed, version.operationId, owner) ? owner : player;
    const holderKey = continuityHolderKey(holder);
    if (!record.heads[holderKey]?.current || record.protection[holderKey]) continue;
    const concluded = cardCharacters(state).find(
      ({ characterId, incarnation }) => characterId === owner.id && incarnation === owner.incarnation,
    )?.relationshipScene;
    if (
      !(includePending && version.relationshipAnswerScene) &&
      version.relationshipAnswerScene &&
      concluded?.answerSceneId !== version.relationshipAnswerScene
    )
      continue;
    let blocked = blockedByHolder.get(holderKey);
    if (!blocked) {
      blocked = continuityProtectionUnits(state.continuity, holder, episodeSourceGraph(state.episodes.records, holder));
      blockedByHolder.set(holderKey, blocked);
    }
    if (
      blocked.has(continuityVersionUnit(version.id)) ||
      generation?.has(continuityVersionUnit(version.id)) ||
      version.sources.some((source) => blocked.has(continuitySourceUnit(source)))
    )
      continue;
    const key = relationshipKey(owner, version.about[0]);
    if ((answers.get(key)?.createdRevision ?? 0) < version.createdRevision) answers.set(key, version);
  }
  for (const [key, baseline] of Object.entries(state.continuity.relationshipBaselines ?? {})) {
    if (!baseline.answer || (residentIds && !residentIds.includes(baseline.owner.id))) continue;
    if ((answers.get(key)?.createdRevision ?? 0) < baseline.answer.createdRevision)
      answers.set(key, {
        ...baseline.answer,
        relationshipAnswer: baseline.answer.text,
        relationshipAnswerScore: baseline.answer.score,
      });
  }
  return answers;
}

export function currentRelationshipAnswerState(
  state: VillageState,
  owner: { id: string; incarnation: string },
  subject: { id: string; incarnation: string },
) {
  return relationshipAnswers(state).get(relationshipKey(owner, subject));
}

function relationshipSceneParticipants(state: VillageState, sceneId: string) {
  return new Set(
    state.episodes.records
      .filter((episode) => episode.sceneId === sceneId && episode.privateInput.trim())
      .flatMap((episode) =>
        episode.actors
          .filter((actor) =>
            episode.segments.some((line) => line.speakerId === actor.id && line.heardBy?.includes("player")),
          )
          .map((actor) => continuityHolderKey({ kind: "actor", ...actor })),
      ),
  );
}

function queuePerception(resident: VillageCardCharacter, id: string, at: string) {
  if (resident.perceptionDue?.id !== id && (!resident.perceptionDue || resident.perceptionDue.at <= at))
    resident.perceptionDue = { id, at };
}

function changedPerceptionOwners(state: VillageState, versions: readonly ContinuityVersion[]) {
  const changedRoots = new Set(
    versions.filter((version) => version.perceptionChanged).map((version) => version.rootId),
  );
  return new Set(
    state.continuity.records.flatMap(({ id, owner }) =>
      owner && changedRoots.has(id) ? [relationshipKey(owner, continuityActor(state, "player")!)] : [],
    ),
  );
}

export function recordLetterPerception(
  state: VillageState,
  residentId: string,
  mailId: string,
  at: string,
  hasReply: boolean,
  priorRevision: number,
) {
  const resident = state.villagers.find(({ characterId }) => characterId === residentId);
  if (!resident) return;
  const actor = continuityActor(state, residentId)!;
  const key = relationshipKey(actor, continuityActor(state, "player")!);
  const changed = changedPerceptionOwners(
    state,
    state.continuity.versions.filter(({ createdRevision }) => createdRevision > priorRevision),
  );
  const first = hasReply && !resident.relationshipScene && !resident.perceptionDue && !resident.perceptionAssessed;
  if (first || changed.has(key)) queuePerception(resident, memoryHash(["letter", mailId, actor.incarnation]), at);
}

export function perceptionBasis(resident: VillageCardCharacter, hasAnswer: boolean): string | undefined {
  const due =
    resident.perceptionDue?.id ??
    (!hasAnswer && resident.relationshipScene
      ? memoryHash(["scene", resident.relationshipScene.id, resident.incarnation])
      : undefined);
  return due !== resident.perceptionAssessed ? due : undefined;
}

export function perceptionPrompt(state: VillageState, residentIds: readonly string[]) {
  const answers = relationshipAnswers(
    state,
    residentIds,
    false,
    protectedGenerationSources(state.continuity, state.episodes),
  );
  const scores = latestRelationshipScores(state.continuity);
  const romance = latestRomanticInterests(state.continuity);
  const player = continuityActor(state, "player")!;
  return state.villagers.flatMap((resident) => {
    if (!residentIds.includes(resident.characterId)) return [];
    const actor = { id: resident.characterId, incarnation: resident.incarnation };
    const key = relationshipKey(actor, player);
    const answer = answers.get(key);
    const basis = perceptionBasis(resident, !!answer?.relationshipAnswer);
    return basis
      ? [
          {
            ...actor,
            basis,
            fingerprint: continuityContextRevision(state, actor.id),
            warmth: scores.get(key)?.relationshipScore ?? 0,
            romance: romance.get(key)?.romanticInterest ?? 0,
            ...(answer?.relationshipAnswer
              ? { previous: answer.relationshipAnswer, ...(answer.id ? { previousVersionId: answer.id } : {}) }
              : {}),
          },
        ]
      : [];
  });
}

export function recordClosedRelationshipScene(state: VillageState, scene: { id: string; endedAt: string }) {
  const participants = relationshipSceneParticipants(state, scene.id);
  const episodeVersions = new Set(
    state.episodes.records
      .filter(({ sceneId }) => sceneId === scene.id)
      .flatMap(({ continuityVersionIds }) => continuityVersionIds),
  );
  const changed = changedPerceptionOwners(
    state,
    state.continuity.versions.filter(({ id }) => episodeVersions.has(id)),
  );
  if (!participants.size && !changed.size) return;
  const roots = new Map(state.continuity.records.map(({ id, owner }) => [id, owner]));
  const answerOwners = new Set(
    state.continuity.versions.flatMap((version) => {
      const owner = roots.get(version.rootId);
      return version.relationshipAnswerScene === scene.id && owner ? [continuityHolderKey(owner)] : [];
    }),
  );
  for (const resident of knownCardCharacters(state)) {
    const key = continuityHolderKey({ kind: "actor", id: resident.characterId, incarnation: resident.incarnation });
    const direction = relationshipKey(
      { id: resident.characterId, incarnation: resident.incarnation },
      continuityActor(state, "player")!,
    );
    const first =
      participants.has(key) && !resident.relationshipScene && !resident.perceptionDue && !resident.perceptionAssessed;
    if (state.villagers.some((row) => row === resident) && (first || changed.has(direction)))
      queuePerception(resident, memoryHash(["scene", scene.id, resident.incarnation]), scene.endedAt);
    if (!participants.has(key) || (resident.relationshipScene && resident.relationshipScene.endedAt >= scene.endedAt))
      continue;
    const answerSceneId = answerOwners.has(key) ? scene.id : resident.relationshipScene?.answerSceneId;
    resident.relationshipScene = { id: scene.id, endedAt: scene.endedAt, ...(answerSceneId ? { answerSceneId } : {}) };
  }
}

export function dueRelationshipAnswers(
  state: VillageState,
  calendar: { date: string; timeZone: string; instant: string },
  residentIds: readonly string[],
  sceneId?: string,
  admittedRevision = state.continuity.revision,
  currentParticipants: readonly { id: string; incarnation: string }[] = [],
) {
  const participants = sceneId ? relationshipSceneParticipants(state, sceneId) : undefined;
  for (const actor of currentParticipants) participants?.add(continuityHolderKey({ kind: "actor", ...actor }));
  const answers = relationshipAnswers(state, residentIds, true);
  if (!sceneId)
    return { owners: perceptionPrompt(state, residentIds).map(({ id, incarnation }) => ({ id, incarnation })) };
  const scores = latestRelationshipScores(state.continuity);
  const player = continuityActor(state, "player")!;
  const owners = cardCharacters(state).flatMap((resident) => {
    const actor = { id: resident.characterId, incarnation: resident.incarnation };
    if (
      !residentIds.includes(actor.id) ||
      (participants ? !participants.has(continuityHolderKey({ kind: "actor", ...actor })) : !resident.relationshipScene)
    )
      return [];
    const key = relationshipKey(actor, player);
    const answer = answers.get(key);
    const score = scores.get(key);
    if ((answer?.createdRevision ?? 0) > admittedRevision || (score?.createdRevision ?? 0) > admittedRevision)
      return [];
    if (!answer?.relationshipAnswer) return [actor];
    const roots = new Set(
      state.continuity.records
        .filter((record) => record.owner?.id === actor.id && record.owner.incarnation === actor.incarnation)
        .map((record) => record.id),
    );
    const milestone = state.continuity.versions.some(
      (version) =>
        version.relationshipMilestone &&
        version.createdRevision > answer.createdRevision &&
        roots.has(version.rootId) &&
        version.about[0]?.id === player.id &&
        version.about[0].incarnation === player.incarnation,
    );
    const priorDay = capturedSceneCalendar({ startedAt: answer.at }, calendar.timeZone).date;
    const days = (Date.parse(calendar.date) - Date.parse(priorDay)) / 86_400_000;
    const change = Math.abs((score?.relationshipScore ?? 0) - (answer.relationshipAnswerScore ?? 0));
    return milestone || (days >= 2 && change >= 12) ? [actor] : [];
  });
  return { owners, ...(sceneId ? { sceneId } : {}) };
}

export function continuityRelationships(state: VillageState, at: string): RelationshipProfile[] {
  const holder = continuityActor(state, "player"),
    rows = holder ? projections(state, holder, false, at) : [];
  const scores = latestRelationshipScores(state.continuity);
  const interests = latestRomanticInterests(state.continuity);
  const knownIds = new Set(["player", ...knownCardCharacters(state).map((person) => person.characterId)]);
  const actors = relationshipActors(state).filter((actor) => knownIds.has(actor.id));
  const answers = relationshipAnswers(state);
  const visibleRoots = new Set(rows.map((row) => row.record.id));
  const learnedReceipts = new Set(
    state.continuity.versions
      .filter(
        (version) =>
          visibleRoots.has(version.rootId) &&
          holder &&
          version.id === continuityVersionId(state.seed, version.operationId, holder),
      )
      .flatMap((version) =>
        version.sources.flatMap((source) =>
          source.kind === "native" && source.committedReceiptId ? [source.committedReceiptId] : [],
        ),
      ),
  );
  const receiptActors = new Map(
    state.episodes.records.flatMap((episode) =>
      episode.commandReceipts.map((receipt) => [receipt.id, episode.actors] as const),
    ),
  );
  const places = [
    ...state.venues,
    ...Object.values(state.worldPlaces.places)
      .filter((place) => !place.disabled)
      .map((place) => place.location),
  ].filter((place, index, all) => all.findIndex((other) => other.id === place.id) === index);
  return knownCardCharacters(state).map((resident) => {
    const actor = continuityActor(state, resident.characterId)!;
    const { choices, history, dating } = personalDecisions(state, actor.id);
    return {
      characterId: actor.id,
      name: resident.cardSnapshot.name,
      choices,
      ...((dating === "date" || dating === "exclusive") && { dating }),
      milestones: history.slice(-5),
      scores: actors
        .filter((other) => other.id !== actor.id)
        .map((other) => {
          const key = relationshipKey(actor, other);
          const answer = answers.get(key)?.relationshipAnswer;
          return {
            person:
              other.id === "player" && readPlayerIdentity(state).name
                ? { id: other.id, name: readPlayerIdentity(state).name }
                : person(state, other.id),
            score: scores.get(key)?.relationshipScore ?? 0,
            romanticInterest: interests.get(key)?.romanticInterest ?? 0,
            ...(answer ? { answer } : {}),
          };
        }),
      entries: rows
        .filter(
          ({ record, version }) =>
            version.class !== "desire" &&
            ((record.owner && continuityHolderKey(record.owner) === continuityHolderKey(actor)) ||
              version.about.some((subject) => subject.id === actor.id && subject.incarnation === actor.incarnation) ||
              record.offer?.participants.some(
                (party) => party.id === actor.id && party.incarnation === actor.incarnation,
              )),
        )
        .map((row) => relationshipEntry(state, row)),
      knownWishes: "visitsEnabled" in resident ? [] : continuityWishes(state, actor.id, false, at),
      access: places.flatMap((venue) =>
        (venue.access?.permissions ?? []).flatMap((grant) => {
          const zone = venue.zones?.find((zone) => zone.id === grant.zoneId);
          const issuer = receiptActors.get(grant.id)?.find((party) => party.id === grant.issuerId);
          if (
            !zone?.seen ||
            grant.revoked ||
            grant.duration !== "standing" ||
            grant.visitorId !== "player" ||
            grant.issuerId !== actor.id ||
            issuer?.incarnation !== actor.incarnation ||
            !learnedReceipts.has(grant.id) ||
            !mayInvite(venue, zone, grant.issuerId)
          )
            return [];
          return [
            {
              venueId: venue.id,
              zoneId: zone.id,
              name: zone.name,
              active: evaluateZoneAccess(venue, zone, "player", {
                at: new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
                environment: state.narrative,
                unavailable: zoneClosed(zone),
              }).allowed,
            },
          ];
        }),
      ),
    };
  });
}

function relationshipEntry(state: VillageState, row: ReturnType<typeof projections>[number]): RelationshipEntry {
  const { entry, record, head, version, view } = row;
  const named = (actor: { id: string; incarnation: string }) =>
    continuityActor(state, actor.id)?.incarnation === actor.incarnation
      ? person(state, actor.id)
      : { id: actor.id, name: "Former resident" };
  return {
    ...entry,
    current: head.current,
    ...(record.owner ? { owner: named(record.owner) } : {}),
    ...(version.parentId ? { parentId: version.parentId, facet: version.facet } : {}),
    ...(version.closed ? { closed: version.closed.reason } : {}),
    ...(view?.offer ? { offer: { state: view.offer.state, participants: view.offer.participants.map(named) } } : {}),
  };
}

export function inspectContinuityRelationships(
  state: VillageState,
  actorId: string,
  at: string,
): RelationshipInspectView["residents"][number]["entries"] {
  const holder = continuityActor(state, actorId);
  if (!holder) return [];
  return projections(state, holder, true, at)
    .filter(({ version }) => ["perspective", "motivation", "commitment"].includes(version.class) || version.facet)
    .map((row) => ({
      ...relationshipEntry(state, row),
      support: row.version.sources.map((source) => ({
        id: source.id,
        text: source.excerpt,
        ...((source.kind === "speech" || source.kind === "written") && source.actorId
          ? { speaker: sourceSpeaker(state, source) }
          : {}),
      })),
    }));
}

function notebookRows(
  state: VillageState,
  holder: Extract<ContinuityHolder, { kind: "actor" }>,
  inspection: boolean,
  at: string,
) {
  const rows = projections(state, holder, inspection, at);
  if (inspection) return rows;
  // A text correction clears the slot's authority. Its original holder and record still identify the Agenda entry.
  const disclosures = new Set(
    state.continuity.versions
      .filter(
        (version) =>
          version.agenda?.kind === "told" &&
          version.rootId === continuityRootId(state.seed, version.operationId) &&
          version.id === continuityVersionId(state.seed, version.operationId, holder),
      )
      .map((version) => version.rootId),
  );
  return rows.filter(({ record, version }) => version.agenda?.kind !== "told" && !disclosures.has(record.id));
}

/** Every public count, cursor and revision depends only on this holder's visible projection. */
export function continuityMemoryLibrary(state: VillageState, input: MemoryQuery, at: string): MemoryLibrary {
  const characterId = input.inspection ? input.characterId || "player" : "player",
    holder = continuityActor(state, characterId),
    query = (input.query ?? "").trim(),
    limit = input.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || query.length > 400)
    throw badRequest("Invalid memory page.");
  if (!holder) throw notFound("That person's continuity is unavailable.");
  const terms = recallTerms(query);
  const rows = notebookRows(state, holder, input.inspection === true, at)
    .map((row) => row.entry)
    .filter((row) => input.inspection || ["experience", "information", "open-matter"].includes(row.kind))
    .filter((row) =>
      terms.every((term) =>
        (row.text + " " + row.subjects.map((subject) => subject.name).join(" "))
          .normalize("NFKC")
          .toLocaleLowerCase("en-US")
          .includes(term),
      ),
    )
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
  const revision = Number.parseInt(memoryHash([state.seed, continuityHolderKey(holder), rows]).slice(0, 13), 16);
  if (input.cursor && input.cursor.revision !== revision) throw conflict("Memories changed. Refresh the list.");
  const after = input.cursor ? rows.findIndex((row) => row.id === input.cursor!.afterId) : -1;
  if (input.cursor && after < 0) throw conflict("The memory page changed. Refresh the list.");
  const entries = rows.slice(after + 1, after + 1 + limit);
  return {
    inspection: input.inspection === true,
    seed: state.seed,
    characterId,
    revision,
    query,
    residents: [
      person(state, "player"),
      ...knownCardCharacters(state).map((row) => person(state, row.characterId)),
      ...(input.inspection
        ? Object.values(state.worldPlaces.npcs)
            .filter((row) => !row.disabled)
            .map((row) => person(state, row.id))
        : []),
    ],
    entries,
    total: rows.length,
    next: after + 1 + limit < rows.length ? { revision, afterId: entries.at(-1)!.id } : null,
  };
}

export function inspectContinuityMemory(
  state: VillageState,
  id: string,
  characterId: string,
  inspection: boolean,
  at: string,
): MemoryInspection {
  const holder = continuityActor(state, inspection ? characterId : "player");
  if (!holder) throw notFound("That person's continuity is unavailable.");
  const selected = notebookRows(state, holder, inspection, at).find((row) => row.entry.id === id);
  if (!selected) throw notFound("That memory is unavailable.");
  const { record, entry } = selected;
  const holders = inspection
    ? Object.values(record.heads).flatMap((head) => {
        const actor = head.holder.kind === "actor" && continuityActor(state, head.holder.id);
        return actor && continuityHolderKey(actor) === continuityHolderKey(head.holder) ? [actor] : [];
      })
    : [holder];
  const episodes = new Map(state.episodes.records.map((episode) => [episode.id, episode]));
  return {
    seed: state.seed,
    revision: entry.revision,
    entry,
    ...(inspection
      ? {
          target: {
            id,
            recordRevision: record.revision,
            heads: Object.fromEntries(
              holders.map((actor) => {
                const key = continuityHolderKey(actor);
                return [key, record.heads[key].revision];
              }),
            ),
          },
        }
      : {}),
    knowers: holders.map((actor) => {
      const row = projections(state, actor, inspection, at).find((row) => row.entry.id === id)!;
      return {
        person: person(state, actor.id),
        forgotten: row.entry.forgotten,
        playerCorrection: row.entry.playerCorrection,
        text: row.entry.text,
        support: row.version.sources.map((source) => ({
          sourceId: source.id,
          lineId: source.unitId,
          excerpt: source.excerpt,
          kind: source.kind,
          ...(source.actorId && (source.kind === "speech" || source.kind === "written")
            ? { speaker: sourceSpeaker(state, source) }
            : {}),
          ...(episodes.get(source.episodeId)?.sceneId ? { sceneId: episodes.get(source.episodeId)!.sceneId } : {}),
        })),
      };
    }),
  };
}

export function changeContinuityMemory(
  state: VillageState,
  id: string,
  input: MemoryForgetRequest | MemoryCorrectRequest,
  action: "forget" | "repair",
  at: string,
) {
  memoryObject(input, ["operationId", "seed", "target", "knowers", ...(action === "repair" ? ["text"] : [])]);
  memoryObject(input.target, ["id", "recordRevision", "heads"]);
  memoryRequire(input.seed === state.seed && input.target.id === id, "continuity identity changed");
  memoryRequire(
    Array.isArray(input.knowers) && input.knowers.length > 0 && new Set(input.knowers).size === input.knowers.length,
    "choose existing continuity holders",
  );
  const record = state.continuity.records.find((row) => row.id === id);
  memoryRequire(record, "continuity target is missing");
  const replay = Object.hasOwn(state.continuity.receipts, input.operationId);
  const holders = input.knowers.map((id) => {
    const captured = Object.values(record.heads).filter(
      (head) =>
        head.holder.kind === "actor" &&
        head.holder.id === id &&
        Object.hasOwn(input.target.heads, continuityHolderKey(head.holder)),
    );
    memoryRequire(captured.length === 1 && captured[0].holder.kind === "actor", "continuity holder changed");
    const holder = captured[0].holder;
    const current = continuityActor(state, id);
    memoryRequire(
      replay || (current && continuityHolderKey(current) === continuityHolderKey(holder)),
      "continuity holder changed",
    );
    return holder;
  });
  if (action === "repair")
    memoryRequire(
      typeof (input as MemoryCorrectRequest).text === "string" &&
        Buffer.byteLength((input as MemoryCorrectRequest).text) <= CONTINUITY_TEXT_BYTES,
      "correction is too long",
    );
  return protectContinuity(
    state.continuity,
    input.target,
    holders,
    input.operationId,
    at,
    action === "forget" ? { forget: true } : { text: (input as MemoryCorrectRequest).text },
  );
}
