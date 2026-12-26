import type {
  ContinuityAdmission,
  ContinuityCollection,
  ContinuityClass,
  ContinuityEvidence,
  ContinuityHolder,
  ContinuityRecord,
  ContinuityTarget,
  ContinuityVersion,
  ContinuityView,
  ContinuityWrite,
} from "../models/continuity-model.js";
import { memoryHash, memoryKnowerId, memoryRequire, memoryString, memoryTimestamp } from "./memory-integrity.js";

export const CONTINUITY_TEXT_BYTES = 2400;
export const ROOM_CONTINUITY_TEXT_BYTES = 16000;
// A factual account can cite up to eight whole evidence units.
export const OBSERVED_MEMORY_BYTES = 8 * ROOM_CONTINUITY_TEXT_BYTES + 7;

export function observedMemorySources(sources: readonly ContinuityEvidence[]) {
  return sources.filter((source) => ["speech", "written", "observation", "native"].includes(source.kind));
}

export function completeObservedMeaning(
  kind: ContinuityVersion["class"],
  text: string | undefined,
  sources: readonly ContinuityEvidence[],
) {
  if (!text || (kind !== "information" && kind !== "experience")) return false;
  const observed = observedMemorySources(sources);
  return observed.length > 0 && text === observed.map((source) => source.excerpt).join("\n");
}
export const PERSPECTIVE_BYTES = 640;
export function isPerspective(text: unknown): text is string {
  return typeof text === "string" && !!text.trim() && Buffer.byteLength(text) <= PERSPECTIVE_BYTES;
}

type ActorIdentity = { id: string; incarnation: string };
export const relationshipKey = (owner: ActorIdentity, subject: ActorIdentity) =>
  JSON.stringify([owner.id, owner.incarnation, subject.id, subject.incarnation]);

export function isDirectionalPerspective(version: ContinuityVersion) {
  return (
    version.relationship ||
    (version.class === "perspective" &&
      version.about.length === 1 &&
      version.sources.some(
        // A cited view about oneself belongs in personal recall, never in the relationship graph.
        (source) =>
          source.kind === "native" &&
          source.committedReceiptId?.startsWith("starting-history:") &&
          source.perceptions.length === 1 &&
          source.perceptions[0]!.actorId !== version.about[0]!.id,
      ))
  );
}
/** Use the original event order. Editing an old entry must not supersede a newer view. */
export function latestPerspectives(collection: ContinuityCollection) {
  const records = new Map(collection.records.map((record) => [record.id, record]));
  const versions = new Map(collection.versions.map((v) => [v.id, v]));
  const order = new Map<string, number>();
  const latest = new Map<string, { createdRevision: number; text: string; at: string; id?: string }>(
    Object.entries(collection.relationshipBaselines ?? {}),
  );
  for (const version of collection.versions) {
    if (!isDirectionalPerspective(version)) continue;
    const record = records.get(version.rootId),
      owner = record?.owner,
      subject = version.about[0];
    if (!record || !owner || !subject) continue;
    const key = relationshipKey(owner, subject);
    if ((order.get(key) ?? latest.get(key)?.createdRevision ?? 0) >= version.createdRevision) continue;
    order.set(key, version.createdRevision);
    const holder = continuityHolderKey(owner),
      head = record.heads[holder];
    const current = head && versions.get(head.versionId);
    const visible =
      head?.current &&
      current &&
      !record.protection[holder]?.forgotten &&
      (current === version ||
        (current.administrative &&
          current.class === "perspective" &&
          current.about.length === 1 &&
          same(current.about[0], subject)));
    latest.set(key, {
      id: current?.id ?? version.id,
      createdRevision: current?.createdRevision ?? version.createdRevision,
      at: current?.at ?? version.at,
      text: visible ? current.text : "",
    });
  }
  return latest;
}

export const ownedContinuityClass = (value: string) =>
  ["perspective", "desire", "motivation", "commitment"].includes(value);
export function continuitySelfSource(
  context: { seed: string; episodeId: string; operationId: string },
  owner: { holder: ContinuityHolder; writeId: string; text: string; class: ContinuityVersion["class"] },
): ContinuityEvidence {
  memoryRequire(
    owner.holder.kind === "actor" && owner.holder.id !== "player" && ownedContinuityClass(owner.class),
    "self belongs only to a non-player's private perspective",
  );
  const versionId = continuityVersionId(context.seed, context.operationId + ":" + owner.writeId, owner.holder);
  return {
    id: "source-" + memoryHash([context.episodeId, versionId]).slice(0, 32),
    seed: context.seed,
    episodeId: context.episodeId,
    unitId: versionId,
    fingerprint: memoryHash([versionId, owner.class, owner.text, continuityHolderKey(owner.holder)]),
    excerpt: owner.text,
    kind: "self",
    actorId: owner.holder.id,
    perceptions: [],
  };
}
export const continuityHolderKey = (holder: ContinuityHolder) =>
  holder.kind === "actor"
    ? JSON.stringify(["actor", holder.id, holder.incarnation])
    : JSON.stringify(["room", holder.placeId, holder.zoneId]);
export const emptyContinuity = (): ContinuityCollection => ({
  format: 1,
  revision: 0,
  records: [],
  versions: [],
  receipts: {},
});
export const continuityVersionUnit = (id: string) => JSON.stringify(["version", id]);
export function continuityProtectionFingerprint(
  collection: ContinuityCollection,
  holders: ContinuityHolder[],
  rootId?: string,
) {
  const corrections = rootId
    ? []
    : Object.entries(collection.relationshipBaselines ?? {}).flatMap(([key, entry]) =>
        holders.some((h) => h.kind === "actor" && h.id === entry.owner.id && h.incarnation === entry.owner.incarnation)
          ? [[key, entry.operationId, entry.createdRevision]]
          : [],
      );
  return memoryHash([
    ...corrections,
    ...collection.records.flatMap((record) =>
      rootId && rootId !== record.id
        ? []
        : holders.flatMap((holder) => {
            const key = continuityHolderKey(holder),
              protection = record.protection[key];
            return protection ? [[record.id, key, protection]] : [];
          }),
    ),
  ]);
}
export function continuityConstraints(collection: ContinuityCollection, holders: ContinuityHolder[], scene = false) {
  return collection.records.flatMap((record) =>
    holders.flatMap((holder) => {
      const protection = record.protection[continuityHolderKey(holder)];
      if (!protection) return [];
      // Reply substitutions have exact blocked source units. They stay in the protection
      // fingerprint and provenance checks, but require no GM screening of unrelated Scene writes.
      if (
        scene &&
        holder.kind === "actor" &&
        protection.repair &&
        protection.sourceUnits[0]?.startsWith('["episode-') &&
        /^scene-reply-correction-[0-9a-f]{32}$/u.test(protection.operationId)
      ) {
        const [episode] = JSON.parse(protection.sourceUnits[0]);
        const original =
          "scene-reply-correction-" + memoryHash([episode, "reply", holder.id, holder.incarnation]).slice(0, 32);
        if (collection.receipts[original]?.roots[0] === record.id) return [];
      }
      return [
        {
          id: record.id,
          for: holder.kind === "actor" ? holder.id : "room",
          forgotten: protection.forgotten === true,
        },
      ];
    }),
  );
}
/** Pending anchors may not exist in history yet; their canonical version is already protected. */
export function assertContinuityProvenance(dependencies: readonly string[], blocked: ReadonlySet<string>) {
  const units = dependencies.flatMap((dependency) => {
    const unit: unknown = JSON.parse(dependency);
    memoryRequire(Array.isArray(unit), "invalid fitted provenance unit");
    return unit[0] === "knowledge" && unit.length === 4 && unit[3] === 1 && typeof unit[1] === "string"
      ? [dependency, continuityVersionUnit(unit[1])]
      : [dependency];
  });
  memoryRequire(!units.some((unit) => blocked.has(unit)), "protected continuity source descendant");
  return units;
}
export const continuitySourceUnit = (source: ContinuityEvidence) =>
  source.kind === "knowledge"
    ? JSON.stringify(["knowledge", source.unitId, source.fingerprint, 1])
    : JSON.stringify([
        source.episodeId,
        source.unitId,
        source.fingerprint,
        ...(source.range ? [source.range.start, source.range.end] : []),
      ]);
export function acceptedVersionSources(versions: readonly ContinuityVersion[]) {
  return Object.fromEntries(
    versions.map((version) => [
      "version:" + version.id,
      [...new Set(version.sources.filter((source) => source.kind !== "self").map(continuitySourceUnit))],
    ]),
  );
}
const unit = continuitySourceUnit;
const same = (a: unknown, b: unknown) => memoryHash(a) === memoryHash(b);
export const continuityRootId = (seed: string, operationId: string) =>
  "continuity-" + memoryHash([seed, operationId]).slice(0, 32);
export const continuityVersionId = (seed: string, operationId: string, holder: ContinuityHolder) =>
  "continuity-version-" + memoryHash([seed, operationId, continuityHolderKey(holder)]).slice(0, 32);

export function continuityProtectionUnits(
  collection: ContinuityCollection,
  holder: ContinuityHolder,
  graph: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const key = continuityHolderKey(holder);
  const blocked = new Set(collection.records.flatMap((row) => row.protection[key]?.sourceUnits ?? []));
  const ranges = new Map<string, [number, number][]>();
  for (const value of blocked) {
    const unit = JSON.parse(value) as [string, string, string, number?, number?];
    if (unit.length !== 5) continue;
    const identity = JSON.stringify(unit.slice(0, 3));
    const intervals = ranges.get(identity) ?? [];
    intervals.push([unit[3]!, unit[4]!]);
    ranges.set(identity, intervals);
  }
  // Expand the original protected interval only. The enclosing input is a descendant,
  // so it must not turn a correction of one quote into a correction of unrelated quotes.
  if (ranges.size)
    for (const value of graph.keys()) {
      const unit = JSON.parse(value) as [string, string, string, number?, number?];
      if (unit.length !== 5) continue;
      if (ranges.get(JSON.stringify(unit.slice(0, 3)))?.some(([start, end]) => start < unit[4]! && end > unit[3]!))
        blocked.add(value);
    }
  const queue = [...blocked];
  for (let index = 0; index < queue.length; index++)
    for (const child of graph.get(queue[index]) ?? [])
      if (!blocked.has(child)) {
        blocked.add(child);
        queue.push(child);
      }
  return blocked;
}

function holderAllowed(holder: ContinuityHolder, context: ContinuityAdmission) {
  if (holder.kind === "room") return context.room && same(holder, context.room);
  memoryKnowerId(holder.id);
  return context.actors.some((actor) => actor.id === holder.id && actor.incarnation === holder.incarnation);
}
export function perceivedContinuitySource(source: ContinuityEvidence, actorId: string) {
  if (source.kind === "context") return false;
  if (source.kind === "self" || source.kind === "private" || source.kind === "knowledge")
    return source.actorId === actorId;
  if (source.kind === "native" || (source.kind === "observation" && source.unitId !== "input"))
    return source.perceptions.some((row) => row.actorId === actorId);
  return source.actorId === actorId || source.perceptions.some((row) => row.actorId === actorId);
}
export const UNWITNESSED_CONTINUITY_SUPPORT = "unwitnessed continuity support";
export const ROOM_OUTCOME_UNVERIFIED = "room condition needs an actual outcome";
export const MISSING_PRIVATE_STATE_EVIDENCE = "private state needs its owner's evidence";
export const MISSING_RELATIONSHIP_EVENT = "relationship change needs a current experienced event";
export const INELIGIBLE_RELATIONSHIP_ACTOR = "a perspective requires eligible actors";
export const INVALID_RELATIONSHIP_RECORD =
  "relationship change needs a current villager-owned perspective about one person";
export function witnessedSubject(
  sources: ContinuityEvidence[],
  owner: string,
  subject: string,
  episodeId: string,
  reconsideredSpeechId?: string,
) {
  return sources.some(
    (source) =>
      (source.episodeId === episodeId || (source.kind === "speech" && source.id === reconsideredSpeechId)) &&
      source.actorId === subject &&
      isRelationshipEvent(source) &&
      source.perceptions.some((row) => row.actorId === owner && (row.channel === "words" || row.channel === "sight")),
  );
}
export function isRelationshipEvent(source: ContinuityEvidence) {
  return ["speech", "written", "observation", "native"].includes(source.kind);
}
export function sceneAppointmentOffer(source: ContinuityEvidence) {
  return (
    source.kind === "native" &&
    !!source.actorId &&
    source.actorId !== "player" &&
    source.act === "offer" &&
    !!source.committedReceiptId?.startsWith("scene-appointment-offer-") &&
    source.unitId === "native:" + source.committedReceiptId
  );
}
function heardWords(source: ContinuityEvidence, actorId: string) {
  if (sceneAppointmentOffer(source))
    return source.perceptions.some((row) => row.actorId === actorId && row.channel === "private");
  return (
    (source.kind === "speech" || source.kind === "written" || playerOfferDecision(source)) &&
    (source.actorId === actorId || source.perceptions.some((row) => row.actorId === actorId && row.channel === "words"))
  );
}
function playerOfferDecision(source: ContinuityEvidence) {
  return (
    source.kind === "native" &&
    source.actorId === "player" &&
    source.act &&
    source.act !== "offer" &&
    source.committedReceiptId?.startsWith("player-offer-" + source.act + "-")
  );
}
/** A later reader may learn the same signed letter, never a previously unheard spoken contribution. */
export function continuityOfferSource(
  source: ContinuityEvidence,
  holder: Extract<ContinuityHolder, { kind: "actor" }>,
  version: ContinuityVersion,
  collection: ContinuityCollection,
  eventId: string,
) {
  const known = [version, ...collection.versions]
    .filter(
      (row) =>
        row.rootId === version.rootId &&
        row.createdRevision <= version.createdRevision &&
        (row === version || row.offerEvents?.includes(eventId)) &&
        row.id === continuityVersionId(source.seed, row.operationId, holder),
    )
    .flatMap((row) => row.sources);
  if (heardWords(source, holder.id) && known.some((row) => memoryHash(row) === memoryHash(source))) return source;
  if (
    (playerOfferDecision(source) || sceneAppointmentOffer(source)) &&
    heardWords(source, holder.id) &&
    known.some((row) => row.id === source.id && row.fingerprint === source.fingerprint && heardWords(row, holder.id))
  )
    return source;
  const read =
    source.kind === "written" &&
    known.find(
      (row) =>
        row.kind === "written" &&
        row.unitId === source.unitId &&
        row.fingerprint === source.fingerprint &&
        row.actorId === source.actorId &&
        row.excerpt === source.excerpt &&
        heardWords(row, holder.id),
    );
  return read || undefined;
}
export function actorContinuityEvidence(source: ContinuityEvidence, actorId: string): ContinuityEvidence {
  memoryRequire(perceivedContinuitySource(source, actorId), UNWITNESSED_CONTINUITY_SUPPORT);
  const perception = source.perceptions.find((row) => row.actorId === actorId),
    acoustic = perception?.channel === "sound-only" && source.actorId !== actorId;
  const excerpt = perception?.text ?? source.excerpt;
  return {
    id: source.id,
    seed: source.seed,
    episodeId: source.episodeId,
    unitId: source.unitId,
    fingerprint: source.fingerprint,
    kind: source.kind,
    excerpt,
    perceptions: perception ? [structuredClone(perception)] : [],
    ...(!acoustic && source.actorId ? { actorId: source.actorId } : {}),
    ...(!acoustic && source.act ? { act: source.act } : {}),
    ...(source.range && excerpt === source.excerpt ? { range: { ...source.range } } : {}),
    ...(source.committedReceiptId ? { committedReceiptId: source.committedReceiptId } : {}),
  };
}
export function assertContinuitySoundIdentity(
  version: ContinuityVersion,
  holder: Extract<ContinuityHolder, { kind: "actor" }>,
  owner?: ContinuityRecord["owner"],
  prior?: ContinuityVersion,
) {
  if (
    version.sources.every(
      (source) => source.perceptions.find((row) => row.actorId === holder.id)?.channel === "sound-only",
    )
  )
    memoryRequire(
      version.about.every((subject) => prior?.about.some((known) => same(known, subject))) &&
        (!owner || same(owner, holder) || prior),
      "anonymous sound cannot establish subject identities",
    );
}
function resolveSources(write: ContinuityWrite, context: ContinuityAdmission) {
  memoryRequire(write.sourceIds.length > 0 && write.sourceIds.length <= 8, "missing continuity support");
  return write.sourceIds.map((id) => {
    const source = context.sources.find((row) => row.id === id);
    memoryRequire(source && source.seed === context.seed, "continuity source was not supplied");
    memoryRequire(source.kind !== "native" || source.committedReceiptId, "uncommitted native source");
    return structuredClone(source);
  });
}
function targetRecord(collection: ContinuityCollection, target: ContinuityTarget, context: ContinuityAdmission) {
  const supplied = context.supplied.find((row) => row.id === target.id);
  memoryRequire(supplied && same(supplied, target), "continuity target was not supplied");
  const record = collection.records.find((row) => row.id === target.id);
  memoryRequire(record && record.revision === target.recordRevision, "continuity target changed");
  for (const [key, revision] of Object.entries(target.heads))
    memoryRequire((record.heads[key]?.revision ?? 0) === revision, "continuity holder changed");
  return record;
}
function checkProtection(
  collection: ContinuityCollection,
  write: ContinuityWrite,
  sources: ContinuityEvidence[],
  context: ContinuityAdmission,
) {
  if (context.protectedRoots.length)
    memoryRequire(
      write.screening?.disposition === "clear" &&
        context.protectionFingerprint &&
        write.screening.fingerprint === context.protectionFingerprint &&
        write.screening.roots.every((id) => context.protectedRoots.includes(id)),
      "continuity protection needs clear screening",
    );
  for (const holder of write.holders) {
    const key = continuityHolderKey(holder);
    const provenance = assertContinuityProvenance(
      context.provenance?.[key] ?? [],
      new Set(context.blockedSources?.[key] ?? []),
    );
    memoryRequire(
      !sources.some(
        (source) =>
          context.blockedSources?.[key]?.includes(unit(source)) ||
          (source.kind === "knowledge" &&
            context.blockedSources?.[key]?.includes(continuityVersionUnit(source.unitId))),
      ),
      "protected continuity source descendant",
    );
    for (const record of collection.records) {
      const protection = record.protection[key];
      if (!protection) continue;
      memoryRequire(
        !sources.some(
          (source) =>
            protection.sourceUnits.includes(unit(source)) ||
            (source.kind === "knowledge" && protection.sourceUnits.includes(continuityVersionUnit(source.unitId))),
        ) && !provenance.some((unit) => protection.sourceUnits.includes(unit)),
        "protected continuity source replay",
      );
      const corrected = collection.versions.find((version) => version.id === protection.repair?.versionId)?.text;
      if (holder.kind === "room" && write.text !== undefined && write.text !== corrected)
        memoryRequire(
          !collection.versions.some(
            (version) =>
              protection.sourceUnits.includes(continuityVersionUnit(version.id)) &&
              version.text.trim() === write.text!.trim(),
          ),
          "protected Room text cannot be restored",
        );
      if (record.id === write.target?.id) {
        memoryRequire(!protection.forgotten, "forgotten continuity target");
        const freshRoom =
          holder.kind === "room" &&
          write.screening?.roots.includes(record.id) &&
          sources.every(
            (source) =>
              source.episodeId === context.episodeId && (source.kind === "observation" || source.kind === "native"),
          );
        memoryRequire(
          write.text === undefined || write.text === corrected || freshRoom,
          "corrected continuity target conflict",
        );
      }
    }
  }
}
function contribution(
  sources: ContinuityEvidence[],
  actorId: string,
  act: ContinuityEvidence["act"],
  episodeId: string,
) {
  const result = sources.filter(
    (source) =>
      (source.kind === "speech" ||
        playerOfferDecision(source) ||
        sceneAppointmentOffer(source) ||
        (source.kind === "written" && source.committedReceiptId?.startsWith("mail-written-"))) &&
      source.actorId === actorId &&
      source.act === act &&
      source.episodeId === episodeId,
  );
  memoryRequire(result.length > 0, "offer decision needs actual deciding speech");
  return result;
}

export function npcMemoryClass(
  kind: ContinuityClass,
  supportingNpcOwner: boolean,
  ownAccount: boolean,
): ContinuityClass {
  return supportingNpcOwner && (kind === "desire" || kind === "motivation")
    ? ownAccount
      ? "motivation"
      : "experience"
    : kind;
}

export function hasMotiveHead(collection: ContinuityCollection, record?: ContinuityRecord) {
  if (!record?.owner) return false;
  const head = record.heads[continuityHolderKey(record.owner)];
  const kind = head && collection.versions.find((v) => v.id === head.versionId)?.class;
  return kind === "motivation" || kind === "desire";
}

export function isNpcMotiveFacet(collection: ContinuityCollection, parentId?: string) {
  return (
    !!parentId &&
    hasMotiveHead(
      collection,
      collection.records.find((r) => r.id === parentId),
    )
  );
}

export function witnessedMemoryText(sources: ContinuityEvidence[]) {
  return observedMemorySources(sources)
    .map((source) => source.excerpt)
    .join("\n");
}

// A new reaction can restate an active aim. Compare the owner's current
// terms, never a bystander's account or another incarnation's history.
export class RepeatedWish extends Error {
  constructor(readonly existingId?: string) {
    super("Memory: The owner already has this Wish");
  }
}

function checkDistinctWish(
  collection: ContinuityCollection,
  holder: ContinuityHolder,
  proposal: ContinuityVersion,
  context: ContinuityAdmission,
) {
  if (
    !collection.versions.some(
      (v) => v.class === "desire" && v.rootId !== proposal.rootId && v.text.trim() === proposal.text.trim(),
    )
  )
    return;
  const key = continuityHolderKey(holder);
  const blocked = continuityProtectionUnits(collection, holder, new Map());
  for (const unit of context.blockedSources?.[key] ?? []) blocked.add(unit);
  const matches = continuityViews(collection, holder, context.at, blocked).filter(
    ({ current, owner, version: v }) =>
      current &&
      owner &&
      continuityHolderKey(owner) === key &&
      v.rootId !== proposal.rootId &&
      v.class === "desire" &&
      !v.closed &&
      !v.parentId &&
      v.text.trim() === proposal.text.trim() &&
      v.wishDeed === proposal.wishDeed &&
      same(v.wishPlace, proposal.wishPlace) &&
      same(v.wishPartner, proposal.wishPartner) &&
      v.about.length === proposal.about.length &&
      v.about.every((a) => proposal.about.some((b) => a.id === b.id && a.incarnation === b.incarnation)),
  );
  if (matches.length) {
    const [only] = matches;
    const fitted =
      only &&
      !only.repaired &&
      context.supplied.some(
        (t) => t.id === only.id && t.recordRevision === only.recordRevision && t.heads[key] === only.headRevision,
      );
    throw new RepeatedWish(matches.length === 1 && fitted ? only.id : undefined);
  }
}

// A new aim can still require the same person without being a question.
function revisedPartner(previous: ContinuityVersion, text: string) {
  const p = previous.wishPartner;
  return typeof p === "object" && p.answer && text.trim() !== previous.text.trim()
    ? { id: p.id, incarnation: p.incarnation }
    : p;
}

/** One common write; the feature commits its result with the episode/native receipts in the Village CAS. */
export function applyContinuityWrite(
  collection: ContinuityCollection,
  write: ContinuityWrite,
  context: ContinuityAdmission,
  authoredRoomParagraph = false,
): ContinuityCollection {
  memoryString(context.seed, 160);
  memoryString(context.operationId, 160);
  memoryRequire(!context.operationId.startsWith("narration-abandoned:"), "reserved narration receipt namespace");
  memoryString(context.episodeId, 160);
  memoryTimestamp(context.at);
  memoryString(write.id, 48);
  memoryRequire(
    write.holders.length > 0 &&
      write.holders.length <= 32 &&
      new Set(write.holders.map(continuityHolderKey)).size === write.holders.length &&
      write.holders.every((holder) => holderAllowed(holder, context)),
    "invalid continuity holders",
  );
  const room = write.holders.find((holder) => holder.kind === "room");
  memoryRequire(
    !authoredRoomParagraph ||
      (room && !write.target && !write.retire && !write.room?.expiresInMinutes && !write.room?.knownBy?.length),
    "authored Room paragraphs require a fresh Room entry",
  );
  memoryRequire(
    !room ||
      (write.class === undefined &&
        write.current === undefined &&
        write.about === undefined &&
        !write.parentId &&
        !write.facet &&
        !write.owner),
    "room continuity has no actor classification",
  );
  memoryRequire(!room || write.holders.length === 1, "room and actor continuity cannot mix");
  memoryRequire(!write.room || room, "actor continuity cannot change room condition");
  memoryRequire(!room || (!write.offer && !write.accept && !write.closeOffer), "room cannot make an agreement");
  memoryRequire(
    [write.accept, write.closeOffer, write.retire].filter(Boolean).length <= 1,
    "conflicting continuity operations",
  );
  const operationId = context.operationId + ":" + write.id;
  memoryRequire(!operationId.startsWith("narration-abandoned:"), "reserved narration receipt namespace");
  const fingerprint = memoryHash([write, context.seed, context.sources]);
  const receipt = collection.receipts[operationId];
  if (receipt) {
    memoryRequire(receipt.fingerprint === fingerprint, "continuity operation identity reused");
    return collection;
  }
  const sources = resolveSources(write, context);
  if (authoredRoomParagraph)
    memoryRequire(
      sources.length === 1 &&
        sources[0].kind === "native" &&
        sources[0].episodeId === context.episodeId &&
        sources[0].excerpt === write.text &&
        !sources[0].perceptions.length &&
        write.room?.visibility !== "concealed",
      "authored Room paragraph lost its native source",
    );
  for (const source of sources)
    if (source.kind === "knowledge") {
      memoryRequire(context.continuityRevision !== undefined, "knowledge anchor needs its admitted revision");
      assertContinuityKnowledge(collection, source, context.actors, context.continuityRevision, context.sourceActors);
    }
  const roomKnowers = (write.room?.knownBy ?? []).map((id): ContinuityHolder => {
    const actor = context.actors.find((actor) => actor.id === id);
    memoryRequire(actor, "unknown concealed knower");
    memoryRequire(
      sources.every(
        (source) =>
          ((source.actorId === id && (source.kind !== "observation" || source.unitId === "input")) ||
            source.perceptions.some((row) => row.actorId === id && row.channel === "sight")) &&
          (source.episodeId === context.episodeId ? context.actors : context.sourceActors?.[source.episodeId])?.some(
            (original) => original.id === id && original.incarnation === actor.incarnation,
          ),
      ),
      "unwitnessed concealed knowledge",
    );
    return { kind: "actor", id: actor.id, incarnation: actor.incarnation };
  });
  checkProtection(collection, { ...write, holders: [...write.holders, ...roomKnowers] }, sources, context);
  for (const holder of write.holders)
    if (holder.kind === "actor") {
      memoryRequire(
        sources.every(
          (source) =>
            perceivedContinuitySource(source, holder.id) &&
            (source.episodeId === context.episodeId ? context.actors : context.sourceActors?.[source.episodeId])?.some(
              (actor) => actor.id === holder.id && actor.incarnation === holder.incarnation,
            ),
        ),
        UNWITNESSED_CONTINUITY_SUPPORT,
      );
    } else
      memoryRequire(
        sources.every(
          (source) => source.kind === "native" || (source.kind === "observation" && source.unitId !== "input"),
        ) && sources.some((source) => source.episodeId === context.episodeId),
        ROOM_OUTCOME_UNVERIFIED,
      );
  const original = write.target ? targetRecord(collection, write.target, context) : undefined;
  memoryRequire(
    !write.retire ||
      (write.current !== true &&
        (original || (!room && typeof write.text === "string" && !write.offer && !write.accept && !write.closeOffer))),
    "initial closure needs complete actor meaning and cannot remain current",
  );
  memoryRequire(!(write.accept || write.closeOffer) || original?.offer, "decision needs a supplied offer");
  const rootId = original?.id ?? continuityRootId(context.seed, operationId);
  const record: ContinuityRecord = original
    ? structuredClone(original)
    : { id: rootId, revision: 0, heads: {}, protection: {} };
  const parentRecord = write.parentId ? collection.records.find((row) => row.id === write.parentId) : undefined;
  const inheritedOwner = original ? original.owner : parentRecord?.owner;
  memoryRequire(
    !write.owner || !(original || write.parentId) || (inheritedOwner && same(write.owner, inheritedOwner)),
    "continuity ownership cannot change",
  );
  const owner = inheritedOwner ?? write.owner;
  const npcOwner = !!(owner && context.supportingNpcs && Object.hasOwn(context.supportingNpcs, owner.id));
  memoryRequire(!owner || (!room && !write.offer && !record.offer), "room and mutual offers have no individual owner");
  if (owner && !original) {
    memoryRequire(
      write.holders.some((holder) => same(holder, owner)),
      "new private state needs its owning holder",
    );
    record.owner = structuredClone(owner);
  }
  const before = write.holders.map((holder) => {
    const key = continuityHolderKey(holder);
    const head = record.heads[key];
    memoryRequire(
      !original || (Object.hasOwn(write.target!.heads, key) && (holder.kind === "actor" || head)),
      "target holder was not supplied",
    );
    const version = head && collection.versions.find((row) => row.id === head.versionId);
    memoryRequire(!head || version, "current continuity version is missing");
    return { key, holder, head, version };
  });
  for (const { holder, version } of before)
    if (sources.some((source) => source.kind === "self" || (source.kind === "private" && source.actorId !== "player")))
      memoryRequire(
        holder.kind === "actor" &&
          holder.id !== "player" &&
          sources
            .filter((source) => source.kind === "self" || (source.kind === "private" && source.actorId !== "player"))
            .every((source) => source.actorId === holder.id) &&
          ownedContinuityClass(write.class ?? version?.class ?? "") &&
          record.owner &&
          same(record.owner, holder),
        "self establishes only the non-player owner's perspective",
      );
  if (write.offer) {
    memoryRequire(!original && !write.accept && !write.closeOffer, "changed terms require a new offer");
    memoryRequire(
      write.offer.participants.length >= 2 &&
        new Set(write.offer.participants).size === write.offer.participants.length &&
        write.offer.participants.includes(write.offer.proposer) &&
        write.holders.some((holder) => holder.kind === "actor" && holder.id === write.offer!.proposer),
      "invalid offer parties",
    );
    write.offer.participants.forEach(memoryKnowerId);
  }
  if (record.offer) {
    const terms = collection.versions.find((row) => row.id === record.offer!.termsVersionId);
    memoryRequire(terms && (!write.text || write.text === terms.text), "offer terms cannot change in place");
    if (write.accept) {
      memoryRequire(
        !record.offer.events.some((event) => event.act === "withdraw" || event.act === "refuse"),
        "offer was withdrawn or refused",
      );
      memoryRequire(
        record.offer.participants.some(
          (party) =>
            party.id === write.accept &&
            context.actors.some((actor) => actor.id === party.id && actor.incarnation === party.incarnation),
        ),
        "accepting actor is not a party incarnation",
      );
      memoryRequire(
        before.some(
          ({ key, holder, version }) =>
            holder.kind === "actor" &&
            holder.id === write.accept &&
            version?.text === terms.text &&
            (!record.protection[key] ||
              (record.protection[key].repair?.versionId === version.id &&
                version.offerEvents?.some((id) =>
                  record.offer!.events.some(
                    (event) =>
                      event.id === id &&
                      event.act === "offer" &&
                      event.sources.every((source) =>
                        continuityOfferSource(source, holder, version, collection, event.id),
                      ),
                  ),
                ))),
        ),
        "accepting actor does not hold the unchanged offer",
      );
      record.offer.events.push({
        id: operationId,
        by: write.accept,
        act: "accept",
        sources: contribution(sources, write.accept, "accept", context.episodeId),
      });
    }
    if (write.closeOffer) {
      memoryRequire(
        record.offer.participants.some(
          (party) =>
            party.id === write.closeOffer!.by &&
            context.actors.some((actor) => actor.id === party.id && actor.incarnation === party.incarnation),
        ),
        "withdrawing actor is not a party incarnation",
      );
      memoryRequire(
        before.some(({ holder }) => holder.kind === "actor" && holder.id === write.closeOffer!.by),
        "decision must retain the deciding actor",
      );
      const act = write.closeOffer.reason === "refused" ? "refuse" : "withdraw";
      record.offer.events.push({
        id: operationId,
        by: write.closeOffer.by,
        act,
        sources: contribution(sources, write.closeOffer.by, act, context.episodeId),
      });
    }
  }
  if (record.offer && (write.accept || write.closeOffer)) {
    const event = record.offer.events.at(-1)!;
    memoryRequire(
      write.holders.every(
        (holder) => holder.kind === "actor" && event.sources.every((source) => heardWords(source, holder.id)),
      ),
      "offer decision was not heard as words",
    );
  }
  const subjectBindings = new Map(
    collection.versions
      .filter((version) => version.rootId === rootId)
      .flatMap((version) => version.about.map((subject) => [subject.id, subject.incarnation] as const)),
  );
  const created: ContinuityVersion[] = [];
  if (write.relationship) {
    const ownerBefore = before.find(({ holder }) => owner && same(holder, owner));
    const about = write.about ?? [];
    const subject = about[0];
    const active = (actor: ActorIdentity) =>
      context.relationshipActors?.some((row) => row.id === actor.id && row.incarnation === actor.incarnation);
    memoryRequire((!owner || active(owner)) && (!subject || active(subject)), INELIGIBLE_RELATIONSHIP_ACTOR);
    memoryRequire(
      owner &&
        owner.id !== "player" &&
        ownerBefore &&
        about.length === 1 &&
        subject.id !== owner.id &&
        write.class === "perspective" &&
        !write.parentId &&
        !ownerBefore.version?.parentId &&
        !write.retire &&
        !ownerBefore.version?.closed &&
        !write.offer &&
        !record.offer &&
        write.current === true,
      INVALID_RELATIONSHIP_RECORD,
    );
    const previous = latestPerspectives(collection).get(relationshipKey(owner, subject));
    memoryRequire(
      context.continuityRevision !== undefined && (!previous || previous.createdRevision <= context.continuityRevision),
      "perspective changed since admission or already changed in this exchange",
    );
    memoryRequire(write.holders.length === 1 && !original && isPerspective(write.text), INVALID_RELATIONSHIP_RECORD);
    if (context.reconsideredSpeechId) {
      const priorLine = sources.find((s) => s.id === context.reconsideredSpeechId && s.kind === "speech");
      memoryRequire(
        priorLine &&
          subject.id !== "player" &&
          context.actors.length === 1 &&
          context.sourceActors?.[priorLine.episodeId]?.some(
            (a) => a.id === subject.id && a.incarnation === subject.incarnation,
          ) &&
          sources.some((s) => s.kind === "self" && s.actorId === owner.id && s.episodeId === context.episodeId) &&
          priorLine.perceptions.some((p) => p.actorId === owner.id && p.channel === "words"),
        MISSING_RELATIONSHIP_EVENT,
      );
    }
    memoryRequire(
      witnessedSubject(sources, owner.id, subject.id, context.episodeId, context.reconsideredSpeechId),
      MISSING_RELATIONSHIP_EVENT,
    );
  }
  if (owner && !original)
    memoryRequire(
      sources.some((source) => source.actorId === owner.id || source.kind === "native") ||
        (write.holders.length === 1 &&
          write.class === "perspective" &&
          write.about?.length === 1 &&
          witnessedSubject(sources, owner.id, write.about[0].id, context.episodeId)),
      MISSING_PRIVATE_STATE_EVIDENCE,
    );
  const inheritedMotive = npcOwner && hasMotiveHead(collection, original ?? parentRecord);
  for (const { key, holder, head, version: prior } of before) {
    const requestedClass = inheritedMotive ? "motivation" : (write.class ?? prior?.class ?? "experience");
    const ownAccount = !!owner && same(holder, owner);
    const observedNpcDesire =
      npcOwner &&
      !ownAccount &&
      holder.kind === "actor" &&
      (requestedClass === "desire" || requestedClass === "motivation");
    const kind = observedNpcDesire ? "experience" : npcMemoryClass(requestedClass, npcOwner, ownAccount);
    const text = observedNpcDesire
      ? witnessedMemoryText(sources.map((source) => actorContinuityEvidence(source, holder.id)))
      : (write.text ?? prior?.text);
    // The Episode owns the full audience. Store each factual account with the evidence this holder perceived.
    const factual =
      holder.kind === "actor" &&
      !room &&
      !owner &&
      !record.offer &&
      !write.offer &&
      (kind === "information" || kind === "experience");
    const projected =
      factual || observedNpcDesire
        ? sources.map((source) =>
            ["speech", "written", "observation", "native"].includes(source.kind)
              ? actorContinuityEvidence(source, holder.id)
              : source,
          )
        : sources;
    const observed = (factual || observedNpcDesire) && completeObservedMeaning(kind, text, projected);
    const completeNativeMeaning = sources.length === 1 && sources[0].kind === "native" && sources[0].excerpt === text;
    memoryString(
      text,
      holder.kind === "room" || completeNativeMeaning
        ? ROOM_CONTINUITY_TEXT_BYTES
        : observed
          ? OBSERVED_MEMORY_BYTES
          : CONTINUITY_TEXT_BYTES,
    );
    memoryRequire(!prior?.closed || write.current !== true, "closed continuity cannot be reopened");
    const parentId = observedNpcDesire ? undefined : (write.parentId ?? prior?.parentId);
    const facet = parentId ? (write.facet ?? prior?.facet) : undefined;
    const wishPlace = write.wishPlace ?? prior?.wishPlace;
    if (wishPlace) {
      memoryRequire(kind === "desire" && !parentId && !room, "Only a Wish can require a place");
      if (write.wishPlace || write.retire === "fulfilled")
        memoryRequire(
          (context.room?.placeId === wishPlace.placeId && context.room.zoneId === wishPlace.zoneId) ||
            (!write.wishPlace &&
              write.retire === "fulfilled" &&
              context.reviewedWishPlace?.placeId === wishPlace.placeId &&
              context.reviewedWishPlace.zoneId === wishPlace.zoneId &&
              sources.some((s) => s.kind !== "self" && s.episodeId === context.reviewedWishPlace!.episodeId)),
          "This Wish requires its chosen Zone",
        );
    }
    const wishPartner = prior ? revisedPartner(prior, text) : !observedNpcDesire ? write.wishPartner : undefined;
    const wishDeed = prior?.wishDeed ?? (!prior && !observedNpcDesire ? write.wishDeed : undefined);
    if (wishPartner || wishDeed)
      memoryRequire(kind === "desire" && !parentId && !room, "Only a root Wish can require a participant or deed");
    const version: ContinuityVersion = {
      ...(wishPartner && { wishPartner }),
      ...(wishDeed && { wishDeed }),
      ...(wishPlace ? { wishPlace: { ...wishPlace } } : {}),
      id: continuityVersionId(context.seed, operationId, holder),
      rootId,
      createdRevision: collection.revision + 1,
      text,
      class: room ? "information" : kind,
      ...(write.agenda ? { agenda: structuredClone(write.agenda) } : {}),
      ...(write.relationship ? { relationship: true as const } : {}),
      about: (observedNpcDesire ? [] : (write.about ?? prior?.about ?? [])).map(({ id, incarnation }) => ({
        id,
        incarnation,
      })),
      ...(parentId ? { parentId } : {}),
      ...(facet ? { facet } : {}),
      sources: (observed ? projected : sources).map((source) =>
        structuredClone(
          holder.kind === "actor" && source.kind === "native"
            ? { ...source, perceptions: source.perceptions.filter((row) => row.actorId === holder.id) }
            : source,
        ),
      ),
      at: context.at,
      operationId,
      ...(!observedNpcDesire &&
        (write.retire
          ? { closed: { reason: npcOwner && kind === "motivation" ? ("ended" as const) : write.retire } }
          : prior?.closed
            ? { closed: { ...prior.closed } }
            : {})),
    };
    if (record.offer)
      version.offerEvents = [
        ...new Set([
          ...(prior?.offerEvents ?? []),
          ...record.offer.events
            .filter(
              (event) =>
                holder.kind === "actor" &&
                event.sources.every((source) => continuityOfferSource(source, holder, version, collection, event.id)),
            )
            .map((event) => event.id),
        ]),
      ];
    memoryRequire(
      version.about.length <= 32 && new Set(version.about.map((subject) => subject.id)).size === version.about.length,
      "invalid continuity subject bindings",
    );
    for (const subject of version.about) {
      memoryKnowerId(subject.id);
      memoryString(subject.incarnation, 160);
      memoryRequire(
        !subjectBindings.has(subject.id) || subjectBindings.get(subject.id) === subject.incarnation,
        "subject identity cannot change within an existing meaning",
      );
      subjectBindings.set(subject.id, subject.incarnation);
      const supplied = [...(context.subjects ?? []), ...context.actors].some(
        (actor) => actor.id === subject.id && actor.incarnation === subject.incarnation,
      );
      const inherited =
        original &&
        Object.keys(write.target!.heads).some((key) =>
          collection.versions
            .find((row) => row.id === original.heads[key]?.versionId)
            ?.about.some((actor) => actor.id === subject.id && actor.incarnation === subject.incarnation),
        );
      memoryRequire(supplied || inherited, "continuity subject identity was not supplied");
    }
    if (holder.kind === "actor") assertContinuitySoundIdentity(version, holder, record.owner, prior);
    memoryRequire(
      !ownedContinuityClass(version.class) || record.owner || record.offer || write.offer,
      "private state has no owner",
    );
    if (version.parentId) {
      const parent = collection.records.find((row) => row.id === version.parentId);
      memoryRequire(
        !room && parent && context.supplied.some((row) => row.id === parent.id),
        "continuity parent was not supplied",
      );
      const parentHead = parent.heads[key];
      const parentVersion = parentHead && collection.versions.find((row) => row.id === parentHead.versionId);
      memoryRequire(
        parent.id !== rootId && parentVersion && !parentVersion.parentId && !parent.protection[key],
        "invalid or protected continuity parent",
      );
      memoryRequire(same(record.owner ?? null, parent.owner ?? null), "continuity facet changed ownership");
    }
    if (holder.kind === "room") {
      const duration = write.room?.expiresInMinutes;
      memoryRequire(
        duration === undefined || (Number.isSafeInteger(duration) && duration > 0 && duration <= 10080),
        "invalid room expiry",
      );
      memoryRequire(duration === undefined || !original, "temporary expiry cannot restore a replaced description");
      const inscription = write.room?.inscription === undefined ? prior?.room?.inscription : write.room.inscription;
      version.room = {
        order:
          prior?.room?.order ?? collection.versions.reduce((max, row) => Math.max(max, row.room?.order ?? 0), 0) + 1,
        visibility: write.room?.visibility ?? prior?.room?.visibility ?? "observable",
        ...(!write.retire && inscription ? { inscription } : {}),
        ...(duration !== undefined
          ? { expiresAt: new Date(Date.parse(context.at) + duration * 60000).toISOString() }
          : prior?.room?.expiresAt
            ? { expiresAt: prior.room.expiresAt }
            : {}),
      };
      if (!write.retire && !authoredRoomParagraph && text !== prior?.text)
        memoryRequire(
          !continuityViews(
            collection,
            holder,
            context.at,
            continuityProtectionUnits(collection, holder, new Map()),
          ).some((row) => row.id !== rootId && row.version.text === text),
          "duplicate current room description",
        );
    }
    if (ownAccount && kind === "desire" && !parentId && !write.retire && (write.current ?? head?.current ?? true))
      checkDistinctWish(collection, holder, version, context);
    created.push(version);
    record.heads[key] = {
      holder: structuredClone(holder),
      versionId: version.id,
      revision: (head?.revision ?? 0) + 1,
      current:
        write.retire || observedNpcDesire
          ? false
          : (write.current ??
            head?.current ??
            Boolean(room || write.offer || write.class === "desire" || write.class === "motivation")),
    };
    for (const knower of roomKnowers) {
      const knowerKey = continuityHolderKey(knower);
      record.heads[knowerKey] = {
        holder: knower,
        versionId: version.id,
        revision: (record.heads[knowerKey]?.revision ?? 0) + 1,
        current: false,
      };
    }
  }
  if (write.offer) {
    const participants = write.offer.participants.map((id) => {
      const actor =
        context.actors.find((actor) => actor.id === id) ?? context.subjects?.find((actor) => actor.id === id);
      memoryRequire(actor, "offer party identity was not supplied");
      return { id: actor.id, incarnation: actor.incarnation };
    });
    record.offer = {
      termsVersionId: created[0].id,
      proposer: participants.find((actor) => actor.id === write.offer!.proposer)!,
      participants,
      events: [
        {
          id: operationId,
          by: write.offer.proposer,
          act: "offer",
          sources: contribution(sources, write.offer.proposer, "offer", context.episodeId),
        },
      ],
    };
  }
  if (write.offer) {
    const offer = record.offer!;
    for (const party of offer.participants)
      for (const act of ["accept", "refuse", "withdraw"] as const) {
        const deciding = sources.filter(
          (source) =>
            (source.kind === "speech" ||
              (source.kind === "written" && source.committedReceiptId?.startsWith("mail-written-"))) &&
            source.actorId === party.id &&
            source.act === act &&
            source.episodeId === context.episodeId,
        );
        if (deciding.length)
          offer.events.push({ id: operationId + ":" + party.id + ":" + act, by: party.id, act, sources: deciding });
      }
    memoryRequire(
      write.holders.every(
        (holder) =>
          holder.kind === "actor" &&
          offer.events.every((event) => event.sources.every((source) => heardWords(source, holder.id))),
      ),
      "offer terms were not heard as words",
    );
    for (const version of created) version.offerEvents = offer.events.map((event) => event.id);
  }
  record.revision++;
  return {
    ...collection,
    revision: collection.revision + 1,
    records: original
      ? collection.records.map((row) => (row.id === record.id ? record : row))
      : [...collection.records, record],
    versions: [...collection.versions, ...created],
    receipts: {
      ...collection.receipts,
      [operationId]: { fingerprint, roots: [rootId], versions: created.map((row) => row.id) },
    },
  };
}

/** Only this holder's current head and eligible source projection are returned. */
export function continuityViews(
  collection: ContinuityCollection,
  holder: ContinuityHolder,
  at: string,
  blocked: ReadonlySet<string>,
): ContinuityView[] {
  const key = continuityHolderKey(holder);
  const versions = new Map(collection.versions.map((row) => [row.id, row]));
  return collection.records.flatMap((record) => {
    const head = record.heads[key],
      protection = record.protection[key];
    if (!head || protection?.forgotten) return [];
    const original = versions.get(head.versionId);
    memoryRequire(original, "current continuity version is missing");
    const repaired = Boolean(
      protection?.repair && (holder.kind !== "room" || protection.repair.versionId === original.id),
    );
    if (
      blocked.has(continuityVersionUnit(original.id)) ||
      (!repaired &&
        (original.sources.some((source) => blocked.has(unit(source))) ||
          record.offer?.events.some(
            (event) =>
              original.offerEvents?.includes(event.id) && event.sources.some((source) => blocked.has(unit(source))),
          )))
    )
      return [];
    if (original.parentId) {
      const parent = collection.records.find((row) => row.id === original.parentId),
        protection = parent?.protection[key],
        parentVersion = versions.get(parent?.heads[key]?.versionId ?? "");
      if (
        protection &&
        !(
          original.administrative &&
          continuityHolderKey(original.administrative.holder) === key &&
          !protection.forgotten &&
          protection.repair?.versionId === parentVersion?.id &&
          parentVersion &&
          original.createdRevision > parentVersion.createdRevision
        )
      )
        return [];
    }
    if (holder.kind === "room" && (!head.current || (original.room?.expiresAt && original.room.expiresAt <= at)))
      return [];
    const version = structuredClone(original);
    if (repaired) {
      version.sources = [];
    } else if (holder.kind === "actor")
      version.sources = version.sources.map((source) => actorContinuityEvidence(source, holder.id));
    if (holder.kind === "actor") delete version.room;
    const events = record.offer?.events.filter((event) => version.offerEvents?.includes(event.id)) ?? [];
    const closing = events.findLast((event) => event.act === "withdraw" || event.act === "refuse");
    const offer = record.offer &&
      (!protection?.repair || Boolean(version.offerEvents?.length)) && {
        proposer: { ...record.offer.proposer },
        participants: record.offer.participants.map((party) => ({ ...party })),
        contributions: events.map((event) => ({
          by: event.by,
          act: event.act,
          sources: event.sources.map((source) => {
            memoryRequire(holder.kind === "actor", "room cannot hold an offer");
            const known = continuityOfferSource(source, holder, version, collection, event.id);
            memoryRequire(known, "offer contribution was not communicated to this holder");
            return actorContinuityEvidence(known, holder.id);
          }),
        })),
        state: closing
          ? closing.act === "refuse"
            ? ("refused" as const)
            : ("withdrawn" as const)
          : record.offer.participants.every((party) =>
                events.some(
                  (event) =>
                    event.by === party.id &&
                    ((event.act === "offer" && party.id !== "player") || event.act === "accept"),
                ),
              )
            ? ("accepted" as const)
            : ("offered" as const),
      };
    return [
      {
        id: record.id,
        ...(record.owner ? { owner: structuredClone(record.owner) } : {}),
        recordRevision: record.revision,
        headRevision: head.revision,
        holder: structuredClone(holder),
        current: head.current,
        version,
        repaired,
        ...(record.offer ? { parties: record.offer.participants.map((party) => ({ ...party })) } : {}),
        ...(holder.kind === "room"
          ? {
              roomKnownBy: Object.entries(record.heads).flatMap(([key, value]) =>
                value.holder.kind === "actor" && value.versionId === head.versionId && !record.protection[key]
                  ? [value.holder.id]
                  : [],
              ),
            }
          : {}),
        ...(offer ? { offer } : {}),
      },
    ];
  });
}

export function continuityGuidesHolder(view: ContinuityView) {
  if (view.holder.kind !== "actor") return false;
  const holder = view.holder;
  if (view.owner) return continuityHolderKey(view.owner) === continuityHolderKey(holder);
  return (
    !view.parties || view.parties.some((party) => party.id === holder.id && party.incarnation === holder.incarnation)
  );
}

/** Administrative protection changes no fictional event or native state and teaches nobody. */
export function protectContinuity(
  collection: ContinuityCollection,
  target: ContinuityTarget,
  holders: ContinuityHolder[],
  operationId: string,
  at: string,
  action:
    | { forget: true }
    | {
        text: string;
        restore?: string;
        closed?: "fulfilled" | "withdrawn" | "ended" | null;
        current?: boolean;
        room?: ContinuityVersion["room"];
        preserveSubjects?: boolean;
      },
): ContinuityCollection {
  memoryString(operationId, 160);
  memoryRequire(!operationId.startsWith("narration-abandoned:"), "reserved narration receipt namespace");
  memoryTimestamp(at);
  if ("text" in action)
    memoryString(
      action.text,
      holders.every((holder) => holder.kind === "room") ? ROOM_CONTINUITY_TEXT_BYTES : CONTINUITY_TEXT_BYTES,
    );
  const fingerprint = memoryHash([target, holders, action]);
  const receipt = collection.receipts[operationId];
  if (receipt) {
    memoryRequire(receipt.fingerprint === fingerprint, "administrative operation identity reused");
    return collection;
  }
  const original = collection.records.find((row) => row.id === target.id);
  memoryRequire(original && original.revision === target.recordRevision, "administrative target changed");
  memoryRequire(holders.length > 0, "missing administrative holders");
  const record = structuredClone(original);
  const created: ContinuityVersion[] = [];
  for (const holder of holders) {
    const key = continuityHolderKey(holder),
      head = record.heads[key];
    memoryRequire(head && head.revision === target.heads[key], "administrative correction cannot teach");
    const prior = record.protection[key];
    memoryRequire(
      !prior?.forgotten || "forget" in action || Boolean(action.restore),
      "forgotten holder cannot be corrected",
    );
    const restored =
      "text" in action && action.restore
        ? collection.versions.find((version) => version.id === action.restore)
        : undefined;
    if ("text" in action && action.restore)
      memoryRequire(
        restored &&
          restored.rootId === record.id &&
          restored.text === action.text &&
          (restored.administrative
            ? continuityHolderKey(restored.administrative.holder) === key
            : restored.id === continuityVersionId(restored.sources[0].seed, restored.operationId, holder)),
        "administrative undo changed its prior holder or meaning",
      );
    const previous = restored ?? collection.versions.find((version) => version.id === head.versionId)!;
    if ("text" in action) {
      const directional =
        record.owner &&
        same(record.owner, holder) &&
        collection.versions.some((v) => v.rootId === record.id && isDirectionalPerspective(v));
      if (directional) memoryRequire(isPerspective(action.text), "A Perspective must be a short private account.");
      const preserveSubjects = action.preserveSubjects || directional;
      const version: ContinuityVersion = {
        ...previous,
        id: "continuity-version-" + memoryHash([record.id, operationId, key]).slice(0, 32),
        createdRevision: collection.revision + 1,
        text: action.text,
        sources: [],
        about: restored || preserveSubjects ? structuredClone(previous.about) : [],
        operationId,
        administrative: {
          holder: structuredClone(holder),
          at,
          ...(preserveSubjects && previous.about.length ? { subjectsFrom: previous.id } : {}),
        },
      };
      if (!restored) {
        if (previous.wishPartner) version.wishPartner = revisedPartner(previous, action.text);
        delete version.offerEvents;
        delete version.agenda;
      }
      if (action.closed === null) delete version.closed;
      else if (action.closed) version.closed = { reason: action.closed };
      if (action.current !== undefined) head.current = action.current;
      if (action.room) version.room = structuredClone(action.room);
      delete version.relationship;
      created.push(version);
      head.versionId = version.id;
      head.revision++;
    }
    record.protection[key] = {
      operationId,
      at,
      ...("forget" in action ? { forgotten: true as const } : { repair: { versionId: head.versionId } }),
      sourceUnits: [
        ...new Set([
          ...(prior?.sourceUnits ?? []),
          ...collection.versions
            .filter((row) => row.rootId === record.id || row.parentId === record.id)
            .flatMap((row) => [
              continuityVersionUnit(row.id),
              // Correcting the recorded disclosure invalidates that version. Its witnessed words remain evidence.
              ...("text" in action && row.rootId === record.id && row.agenda?.kind === "told"
                ? []
                : row.sources
                    .filter((source) => holder.kind === "room" || perceivedContinuitySource(source, holder.id))
                    .map(unit)),
            ]),
        ]),
      ],
    };
  }
  record.revision++;
  return {
    ...collection,
    revision: collection.revision + 1,
    records: collection.records.map((row) => (row.id === record.id ? record : row)),
    versions: [...collection.versions, ...created],
    receipts: {
      ...collection.receipts,
      [operationId]: { fingerprint, roots: [record.id], versions: created.map((version) => version.id) },
    },
  };
}

/** A fitted canonical meaning is private context for its existing holder, never fresh speech or authority. */
export function continuityKnowledge(view: ContinuityView, seed: string, episodeId: string): ContinuityEvidence {
  memoryRequire(view.holder.kind === "actor", "room truth is not an actor knowledge anchor");
  const fingerprint = memoryHash([
    view.version.id,
    view.version.class,
    view.version.text,
    continuityHolderKey(view.holder),
  ]);
  return {
    id: "source-" + memoryHash([episodeId, fingerprint]).slice(0, 32),
    seed,
    episodeId,
    unitId: view.version.id,
    fingerprint,
    kind: "knowledge",
    excerpt: view.version.text,
    actorId: view.holder.id,
    perceptions: [{ actorId: view.holder.id, channel: "private", text: view.version.text }],
  };
}

export function assertContinuityKnowledge(
  collection: ContinuityCollection,
  source: ContinuityEvidence,
  actors: { id: string; incarnation: string }[],
  revision: number,
  sourceActors?: Record<string, { id: string; incarnation: string }[]>,
) {
  const version = collection.versions.find((version) => version.id === source.unitId),
    actor = actors.find((actor) => actor.id === source.actorId),
    holder = actor && { kind: "actor" as const, ...actor },
    head =
      version &&
      holder &&
      collection.records.find((record) => record.id === version.rootId)?.heads[continuityHolderKey(holder)];
  memoryRequire(
    source.kind === "knowledge" &&
      !source.range &&
      !source.act &&
      !source.committedReceiptId &&
      version &&
      holder &&
      head &&
      Number.isSafeInteger(revision) &&
      version.createdRevision <= revision &&
      (version.administrative
        ? continuityHolderKey(version.administrative.holder) === continuityHolderKey(holder)
        : version.id === continuityVersionId(source.seed, version.operationId, holder) ||
          (version.room &&
            version.sources.every(
              (source) =>
                source.perceptions.some((row) => row.actorId === holder.id && row.channel === "sight") &&
                sourceActors?.[source.episodeId]?.some(
                  (actor) => actor.id === holder.id && actor.incarnation === holder.incarnation,
                ),
            ))) &&
      source.excerpt === version.text &&
      source.fingerprint === memoryHash([version.id, version.class, version.text, continuityHolderKey(holder)]) &&
      source.perceptions.every(
        (row) => row.actorId === holder.id && row.channel === "private" && row.text === source.excerpt,
      ),
    "knowledge anchor lost its admitted canonical meaning or holder",
  );
}
