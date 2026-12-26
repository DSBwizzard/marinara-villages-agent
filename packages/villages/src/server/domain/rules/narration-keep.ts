import type {
  ContinuityAdmission,
  ContinuityCollection,
  ContinuityEvidence,
  ContinuityHolder,
  ContinuityWrite,
} from "../models/continuity-model.js";
import type { NarrationReadset } from "../models/narration-model.js";
import {
  actorContinuityEvidence,
  observedMemorySources,
  continuityHolderKey,
  hasMotiveHead,
  npcMemoryClass,
  ownedContinuityClass,
  witnessedSubject,
  MISSING_RELATIONSHIP_EVENT,
} from "./continuity.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { asRecord } from "./coerce.js";
import { narrationSourceSchema, readContinuityProposal, readNarrationEffectHeader } from "./narration-contract.js";
import { sceneDraftParts, sceneInputComposition } from "../../../shared/helpers/scene-composer.js";
import { exactInputSpan } from "./source-span.js";
import {
  assertNarrationSourceOrder,
  bindNarrationSource,
  narrationWitnesses,
  type NarrationSourceContext,
  type NarrationSourceOwner,
} from "./narration-sources.js";

/** Combine only explicitly cited projections of the same canonical source, never an unprovided audience. */
function citedSources(values: ContinuityEvidence[]) {
  const result = new Map<string, ContinuityEvidence>();
  for (const source of values) {
    const prior = result.get(source.id);
    if (!prior) {
      result.set(source.id, source);
      continue;
    }
    memoryRequire(
      ["seed", "episodeId", "unitId", "fingerprint", "kind"].every((key) => source[key] === prior[key]),
      "conflicting source projection identity",
    );
    memoryRequire(!source.actorId || !prior.actorId || source.actorId === prior.actorId, "conflicting source authors");
    memoryRequire(!source.act || !prior.act || source.act === prior.act, "conflicting source decisions");
    const perceptions = new Map(prior.perceptions.map((row) => [row.actorId, row]));
    for (const row of source.perceptions) {
      const before = perceptions.get(row.actorId);
      memoryRequire(!before || memoryHash(before) === memoryHash(row), "conflicting source perception");
      perceptions.set(row.actorId, row);
    }
    const full = source.perceptions.some((row) => row.channel !== "sound-only") ? source : prior;
    result.set(source.id, {
      ...full,
      actorId: source.actorId ?? prior.actorId,
      act: source.act ?? prior.act,
      perceptions: [...perceptions.values()],
    });
  }
  return [...result.values()];
}

/** Bind model meaning to the actual fitted read set; revisions, incarnations and fingerprints are code-owned. */
export function prepareContinuityKeep(
  raw: unknown,
  ordinal: number,
  collection: ContinuityCollection,
  admission: ContinuityAdmission,
  sourceContext: Pick<NarrationSourceContext, "seed" | "episodeId" | "actors" | "subjects"> & {
    operationId: string;
    bindSource(ref: unknown, owner: NarrationSourceOwner): ContinuityEvidence;
    resolveTarget?(id: string): string;
    ordinaryDialogue?: true;
    ordinaryReplyRecovery?: true;
    explicitSceneEvidence?: true;
    exactObservedMemory?: boolean;
    privateReaction?: boolean;
    reviewedWish?: boolean;
  },
) {
  const proposal = readContinuityProposal(
      raw,
      sourceContext.ordinaryReplyRecovery || sourceContext.ordinaryDialogue,
      sourceContext.exactObservedMemory,
    ),
    header = readNarrationEffectHeader(raw, "keep-" + ordinal);
  for (const field of ["replace", "parent"] as const)
    if (proposal[field] && sourceContext.resolveTarget) proposal[field] = sourceContext.resolveTarget(proposal[field]);
  memoryRequire(
    admission.seed === sourceContext.seed &&
      admission.operationId === sourceContext.operationId &&
      admission.episodeId === sourceContext.episodeId,
    "continuity admission identity changed",
  );
  const holders: ContinuityHolder[] =
    proposal.for === "room"
      ? [admission.room].filter(Boolean)
      : proposal.for.map((id) => {
          const actor = sourceContext.actors.find((actor) => actor.id === id);
          memoryRequire(
            actor && admission.actors.some((row) => row.id === actor.id && row.incarnation === actor.incarnation),
            "continuity actor was not admitted",
          );
          return actor;
        });
  memoryRequire(holders.length > 0, "room continuity was not admitted");
  const fittedTarget = proposal.replace
    ? admission.supplied.find((target) => target.id === proposal.replace)
    : undefined;
  const target = fittedTarget && structuredClone(fittedTarget);
  memoryRequire(!proposal.replace || target, "continuity target was not fitted");
  const record = target && collection.records.find((row) => row.id === target.id);
  memoryRequire(!target || record, "fitted continuity root is missing");
  for (const holder of holders)
    if (target && !Object.hasOwn(target.heads, continuityHolderKey(holder))) {
      memoryRequire(
        holder.kind === "actor" && !record!.heads[continuityHolderKey(holder)],
        "existing continuity head was not fitted",
      );
      target.heads[continuityHolderKey(holder)] = 0;
    }
  const prior =
    record &&
    collection.versions.find((version) => version.id === record.heads[continuityHolderKey(holders[0])]?.versionId);
  const learning = record && holders.some((holder) => !record.heads[continuityHolderKey(holder)]);
  const fittedVersions =
    record && fittedTarget
      ? Object.keys(fittedTarget.heads).flatMap((key) => {
          const version = collection.versions.find((version) => version.id === record.heads[key]?.versionId);
          return version ? [version] : [];
        })
      : [];
  const description = fittedVersions[0];
  const about = proposal.about?.map((id) => {
    const prior = [
      ...new Map(
        fittedVersions
          .flatMap((version) => version.about.filter((row) => row.id === id))
          .map((row) => [row.incarnation, row]),
      ).values(),
    ];
    memoryRequire(
      prior.length <= 1,
      "a subject identity is ambiguous across fitted meanings; retain a distinct meaning",
    );
    const subject =
      prior[0] ??
      sourceContext.subjects?.find((row) => row.id === id) ??
      sourceContext.actors.find((row) => row.id === id);
    memoryRequire(subject, "continuity subject identity was not supplied");
    return { id: subject.id, incarnation: subject.incarnation };
  });
  memoryRequire(
    proposal.retire !== null || (record && holders.every((holder) => !record.heads[continuityHolderKey(holder)])),
    "open disclosure cannot reopen an existing holder",
  );
  if (learning) {
    memoryRequire(description, "new knower needs a fitted source head");
    memoryRequire(
      typeof proposal.text === "string" || fittedVersions.every((version) => version.text === description.text),
      "new knower needs explicit meaning for differing fitted heads",
    );
    for (const [field, supplied] of [
      ["class", proposal.class],
      ["about", proposal.about],
      ["parentId", proposal.parent],
      ["facet", proposal.facet],
    ] as const)
      memoryRequire(
        supplied !== undefined ||
          fittedVersions.every(
            (version) => memoryHash(version[field] ?? null) === memoryHash(description[field] ?? null),
          ),
        "new knower needs explicit descriptive metadata for differing fitted heads",
      );
    memoryRequire(
      proposal.retire !== undefined ||
        fittedVersions.every(
          (version) => memoryHash(version.closed ?? null) === memoryHash(description.closed ?? null),
        ),
      "new knower needs explicit closure for differing fitted heads",
    );
  }
  const fittedHeads =
    record && fittedTarget
      ? Object.keys(fittedTarget.heads).flatMap((key) => (record.heads[key] ? [record.heads[key]] : []))
      : [];
  if (learning && proposal.current === undefined)
    memoryRequire(
      fittedHeads.every((head) => head.current === fittedHeads[0].current),
      "new knower needs explicit standing for differing fitted heads",
    );
  const text =
    typeof proposal.text === "string"
      ? proposal.text
      : (prior?.text ?? (learning ? description?.text : undefined) ?? "");
  const previous =
    record ?? (proposal.parent ? collection.records.find((row) => row.id === proposal.parent) : undefined);
  const inheritedOwner = previous?.owner;
  memoryRequire(
    !proposal.owner || !inheritedOwner || proposal.owner === inheritedOwner.id,
    "continuity ownership cannot change",
  );
  const owner =
    inheritedOwner ?? (proposal.owner ? sourceContext.actors.find((actor) => actor.id === proposal.owner) : undefined);
  memoryRequire(!proposal.owner || owner, "continuity owner was not admitted");
  const sourceOwner = {
    holder: owner ?? holders[0],
    writeId: header.id,
    text,
    class: proposal.class ?? prior?.class ?? (learning ? description?.class : undefined) ?? ("experience" as const),
  };
  if (owner && admission.supportingNpcs && Object.hasOwn(admission.supportingNpcs, owner.id))
    sourceOwner.class = hasMotiveHead(collection, previous)
      ? "motivation"
      : npcMemoryClass(sourceOwner.class, true, true);
  let sources = citedSources(proposal.source.map((ref) => sourceContext.bindSource(ref, sourceOwner)));
  assertNarrationSourceOrder(sources);
  // Judge the contribution after binding the source and resolving inherited
  // classes. A private thought alone cannot stand in for an external event.
  const ownerHead = owner && record?.heads[continuityHolderKey(owner)];
  const ownerVersion = ownerHead && collection.versions.find((v) => v.id === ownerHead.versionId);
  const updatingOwner = owner && holders.some((h) => h.kind === "actor" && h.id === owner.id);
  if (updatingOwner && record && (sourceOwner.class === "desire" || ownerVersion?.class === "desire")) {
    memoryRequire(
      ownerVersion?.class === "desire" && sourceOwner.class === "desire",
      "A Wish cannot change its record class",
    );
  }
  const fulfillment = updatingOwner && sourceOwner.class === "desire" && proposal.retire === "fulfilled";
  if (fulfillment && owner) {
    const aim = ownerVersion;
    memoryRequire(
      !record ||
        (ownerHead?.current && aim && !aim.closed && !aim.parentId && !admission.protectedRoots.includes(record.id)),
      "A completed Wish must still be active",
    );
    const partner = aim?.wishPartner;
    const participants = sourceContext.reviewedWish ? (admission.subjects ?? []) : sourceContext.actors;
    const matches = (actor: { id: string; incarnation: string }, id?: string) =>
      actor.id === id && participants.some((p) => p.id === actor.id && p.incarnation === actor.incarnation);
    const proof = sources.filter((s) => s.kind !== "self");
    if (aim?.wishDeed || proposal.wishDeed)
      memoryRequire(
        proof.some((s) => s.kind === "observation" && s.actorId === owner.id && s.unitId !== "input"),
        "A stated intention or a report cannot stand in for the owner's deed",
      );
    memoryRequire(
      proof.some((s) => s.kind !== "native") &&
        proof.every((s) => {
          if (
            s.episodeId !== sourceContext.episodeId &&
            !(sourceContext.reviewedWish && (s.kind === "speech" || s.kind === "observation"))
          )
            return false;
          const seen = s.perceptions.find((p) => p.actorId === owner.id);
          if (s.kind === "native") return !!s.committedReceiptId && !!seen;
          if (!s.actorId || (typeof partner === "object" && s.actorId !== owner.id && !matches(partner, s.actorId)))
            return false;
          if (aim?.about.some((subject) => subject.id === s.actorId && !matches(subject, s.actorId))) return false;
          if (s.kind === "observation")
            return (
              s.unitId !== "input" &&
              seen?.channel === "sight" &&
              (s.actorId === owner.id || !!partner || aim?.about.some((a) => matches(a, s.actorId)))
            );
          return (s.kind === "speech" || s.kind === "written") && seen?.channel === "words";
        }) &&
        (!partner ||
          proof.some(
            (s) =>
              s.actorId &&
              s.actorId !== owner.id &&
              ((partner !== "personal" && !(typeof partner === "object" && partner.answer)) ||
                s.kind === "speech" ||
                s.kind === "written") &&
              (typeof partner !== "object" || matches(partner, s.actorId)),
          )),
      "A Wish needs an actual contribution from the required person",
    );
  }
  const otherSubject = (about ?? prior?.about ?? []).some((subject) => subject.id !== owner?.id);
  const shared =
    holders.length > 1 || (owner && !holders.every((holder) => holder.kind === "actor" && holder.id === owner.id));
  const observed = observedMemorySources(sources);
  const roomOutcome = proposal.for === "room" ? observed[0] : undefined;
  memoryRequire(
    proposal.accept !== "player" &&
      proposal.closeOffer?.by !== "player" &&
      !sources.some((source) => source.actorId === "player" && source.act && source.act !== "offer"),
    "a player offer decision requires player confirmation",
  );
  if (sourceContext.exactObservedMemory) {
    if (proposal.relationship) memoryRequire(observed.length, MISSING_RELATIONSHIP_EVENT);
    if (
      otherSubject &&
      owner &&
      sourceOwner.class === "perspective" &&
      (!proposal.replace || proposal.text || proposal.relationship)
    )
      memoryRequire(
        (about ?? prior?.about ?? []).some((subject) =>
          witnessedSubject(observed, owner.id, subject.id, sourceContext.episodeId, admission.reconsideredSpeechId),
        ) ||
          (!proposal.relationship &&
            observed.some(
              (source) => source.actorId === owner.id && (source.kind === "speech" || source.kind === "written"),
            )),
        "a perspective about another person needs their witnessed contribution",
      );
  }
  // A witnessed resident reaction has two distinct sources. Keep the owner's
  // interpretation private and the cited evidence verbatim. Never promote
  // that interpretation to a fact or use it for a shared or inherited head.
  const privateReaction =
    (sourceContext.privateReaction || proposal.relationship) &&
    owner &&
    !shared &&
    !record &&
    !proposal.parent &&
    proposal.class === "perspective" &&
    proposal.text &&
    about?.length === 1 &&
    observed.length &&
    witnessedSubject(observed, owner.id, about[0].id, sourceContext.episodeId, admission.reconsideredSpeechId) &&
    (proposal.relationship || sources.some((s) => s.kind === "self" && s.actorId === owner.id));
  if (proposal.relationship) memoryRequire(privateReaction, MISSING_RELATIONSHIP_EVENT);
  const exactObservedMemory =
    sourceContext.exactObservedMemory &&
    !privateReaction &&
    !proposal.agenda &&
    !record?.offer &&
    !proposal.accept &&
    !proposal.closeOffer &&
    (learning ||
      (proposal.for === "room" &&
        proposal.text === undefined &&
        proposal.retire === undefined &&
        (!proposal.visibility || proposal.roomResult === true) &&
        !proposal.knownBy &&
        (proposal.expiresInMinutes === undefined || proposal.roomResult === true)) ||
      ((!owner || shared || (otherSubject && observed.length > 0)) &&
        (typeof proposal.text === "string" || !proposal.replace)) ||
      (["information", "experience"].includes(sourceOwner.class) &&
        (!proposal.replace ||
          typeof proposal.text === "string" ||
          (proposal.retire === undefined && proposal.text !== null && proposal.current === undefined))));
  // Within each witnessed exchange, preserve the order of the actual speech and actions.
  if (exactObservedMemory && sources.every((source) => source.episodeId === sources[0].episodeId && source.moment)) {
    const position = (source: ContinuityEvidence) => source.moment!.index * 2 + Number(source.moment!.side === "after");
    sources.sort((a, b) => position(a) - position(b) || (a.range?.start ?? 0) - (b.range?.start ?? 0));
  }
  const observedText = exactObservedMemory
    ? (roomOutcome ? [roomOutcome] : observedMemorySources(sources))
        .map((source) => {
          if (proposal.offer && (source.act !== "offer" || source.actorId !== proposal.offer.proposer)) return "";
          const views = holders.map((holder) =>
            holder.kind === "actor" ? actorContinuityEvidence(source, holder.id).excerpt : source.excerpt,
          );
          memoryRequire(
            views[0]?.trim() && views.every((entry) => entry === views[0]),
            "a Memory needs shared observed evidence",
          );
          return views[0];
        })
        .filter(Boolean)
        .join("\n")
    : undefined;
  if (exactObservedMemory) memoryRequire(observedText, "a Memory needs exact observed evidence");
  if (exactObservedMemory && sources.some((source) => source.kind === "self")) {
    sources = sources.filter((source) => source.kind !== "self");
  }
  const speaker = holders[0];
  const dialogueOwner =
    sourceContext.ordinaryDialogue &&
    !sourceContext.explicitSceneEvidence &&
    !owner &&
    !proposal.replace &&
    !proposal.parent &&
    !proposal.offer &&
    !proposal.retire &&
    ownedContinuityClass(sourceOwner.class) &&
    holders.length === 1 &&
    speaker.kind === "actor" &&
    speaker.id !== "player" &&
    sources.length > 0 &&
    sources.every(
      (source) =>
        source.episodeId === sourceContext.episodeId &&
        source.kind === "speech" &&
        source.unitId !== "input" &&
        source.actorId === speaker.id &&
        !/["“”«»‘]|(?:^|[\s,:;])'/u.test(source.excerpt) &&
        /(?:^|[.!?]\s+|\band )I(?:['’]ll| (?:keep|will|won['’]t|intend|want|wish|hope|prefer|plan|promise|refuse|agree))\b/u.test(
          source.excerpt,
        ) &&
        source.perceptions.some((row) => row.actorId === speaker.id && row.channel === "words"),
    )
      ? speaker
      : undefined;
  if (proposal.parent)
    memoryRequire(
      admission.supplied.some((target) => target.id === proposal.parent),
      "continuity parent was not fitted",
    );
  if (proposal.protection)
    memoryRequire(
      proposal.protection.roots.every((id) => admission.protectedRoots.includes(id)),
      "protection root was not fitted",
    );
  const write: ContinuityWrite = {
    id: header.id,
    holders,
    ...(owner || dialogueOwner ? { owner: owner ?? dialogueOwner } : {}),
    sourceIds: sources.map((source) => source.id),
    ...(proposal.wishDeed && { wishDeed: true as const }),
    ...(proposal.relationship ? { relationship: true } : {}),
    ...(target ? { target } : {}),
    ...(observedText !== undefined
      ? { text: observedText }
      : typeof proposal.text === "string"
        ? { text: proposal.text }
        : learning
          ? { text }
          : {}),
    ...(proposal.class ? { class: proposal.class } : learning ? { class: description!.class } : {}),
    ...(proposal.current !== undefined
      ? { current: proposal.current }
      : learning
        ? { current: fittedHeads[0].current }
        : {}),
    ...(about ? { about } : learning ? { about: [...description!.about] } : {}),
    ...(proposal.parent
      ? { parentId: proposal.parent }
      : learning && description!.parentId
        ? { parentId: description!.parentId }
        : {}),
    ...(proposal.facet
      ? { facet: proposal.facet }
      : learning && description!.facet
        ? { facet: description!.facet }
        : {}),
    ...(proposal.retire || proposal.text === null
      ? { retire: proposal.retire ?? "ended" }
      : learning && proposal.retire !== null && description!.closed
        ? { retire: description!.closed.reason }
        : {}),
    ...(proposal.offer ? { offer: proposal.offer } : {}),
    ...(proposal.accept ? { accept: proposal.accept } : {}),
    ...(proposal.closeOffer ? { closeOffer: proposal.closeOffer } : {}),
    ...(proposal.visibility !== undefined || proposal.knownBy !== undefined || proposal.expiresInMinutes !== undefined
      ? {
          room: {
            ...(proposal.visibility ? { visibility: proposal.visibility } : {}),
            ...(proposal.knownBy ? { knownBy: proposal.knownBy } : {}),
            ...(proposal.expiresInMinutes !== undefined ? { expiresInMinutes: proposal.expiresInMinutes } : {}),
          },
        }
      : {}),
    ...(proposal.protection
      ? { screening: { ...proposal.protection, fingerprint: admission.protectionFingerprint ?? memoryHash([]) } }
      : {}),
  };
  // Preserve all of the original conditions. The closing evidence is
  // recorded separately and cannot rewrite the owner's goal.
  if (fulfillment && ownerVersion && holders.length === 1) write.text = ownerVersion.text;
  return {
    header,
    write,
    effectiveClass: sourceOwner.class,
    admission: {
      ...admission,
      sources,
      supplied: target ? admission.supplied.map((row) => (row.id === target.id ? target : row)) : admission.supplied,
    },
    sources,
    roomOutcome,
    agenda: proposal.agenda,
  };
}

export function prepareNarrationKeep(
  raw: unknown,
  ordinal: number,
  collection: ContinuityCollection,
  admission: ContinuityAdmission,
  sourceContext: NarrationSourceContext,
  ordinaryDialogue?: true,
  ordinaryReplyRecovery?: true,
  recognizeDirectOfferSpeech?: NarrationReadset["recognizeDirectOfferSpeech"],
  explicitSceneEvidence?: true,
  decisionBeats?: true,
  writerBeats?: NarrationReadset["writerBeats"],
) {
  if (writerBeats) {
    const note = asRecord(raw);
    if (
      note.class === "information" &&
      note.for === undefined &&
      Array.isArray(note.source) &&
      note.source.length === 1
    ) {
      const proof = narrationSourceSchema.parse(note.source[0]);
      if (typeof proof === "object" && "segment" in proof)
        raw = { ...note, for: narrationWitnesses([bindNarrationSource(proof, sourceContext)]) };
    }
  }
  const exactObservedMemory = decisionBeats || sceneInputComposition(sourceContext) !== undefined;
  if (ordinaryReplyRecovery || decisionBeats) {
    const row = asRecord(raw);
    const { proposer, participants, ...fields } = row;
    if (
      row.class === "offer" &&
      !Object.hasOwn(row, "offer") &&
      typeof proposer === "string" &&
      Array.isArray(participants)
    )
      raw = { ...fields, class: "commitment", offer: { proposer, participants } };
  }
  if (ordinaryReplyRecovery) {
    const canonical = asRecord(raw);
    const keep =
      typeof canonical.for === "string" &&
      canonical.for !== "room" &&
      sourceContext.actors.some((actor) => actor.id === canonical.for)
        ? { ...canonical, for: [canonical.for] }
        : canonical;
    raw = keep;
    const proposal = readContinuityProposal(keep, true, exactObservedMemory);
    const ref = proposal.source[0];
    const segment =
      typeof ref === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/u.test(ref) && ref !== "self"
        ? { segment: ref }
        : typeof ref === "object" && "segment" in ref && (!ref.act || ref.act === "offer")
          ? ref
          : undefined;
    if (
      proposal.offer &&
      !proposal.replace &&
      proposal.retire === undefined &&
      proposal.source.length === 1 &&
      segment
    ) {
      const id = Object.hasOwn(sourceContext.labels, segment.segment) && sourceContext.labels[segment.segment];
      const line = sourceContext.lines.find((line) => line.id === id);
      const { proposer, participants } = proposal.offer;
      if (
        (recognizeDirectOfferSpeech === 3 || recognizeDirectOfferSpeech === 4 || recognizeDirectOfferSpeech === 5) &&
        proposal.owner === proposer &&
        Array.isArray(proposal.for) &&
        proposal.for.length === 1 &&
        proposal.for[0] === proposer &&
        "act" in segment &&
        segment.act === "offer"
      )
        memoryRequire(
          line?.role === "assistant" &&
            line.kind !== "narration" &&
            line.speakerId === proposer &&
            participants.every((party) => party === proposer || line.heardBy.includes(party)),
          "every offer participant must hear the proposer’s words",
        );
      if (
        line?.role === "assistant" &&
        line.kind !== "narration" &&
        line.speakerId === proposer &&
        participants.every((party) => party === proposer || line.heardBy.includes(party)) &&
        !("perceive" in segment && segment.perceive)
      ) {
        if (
          ("act" in segment && segment.act === "offer") ||
          (!explicitSceneEvidence &&
            (/(?:^|[.!?]\s+)(?:come\b[^.!?]{0,120}\band I['’]ll\b|if you want\b[^.!?]{0,130},\s*say yes and I['’]ll\b)/iu.test(
              line.content,
            ) ||
              (recognizeDirectOfferSpeech === true &&
                /^(?:then )?say the word and I['’]ll walk you through\b/iu.test(line.content))) &&
            !/["“”«»‘]|(?:^|[\s,:;])'/u.test(line.content))
        ) {
          const { owner, ...withoutOwner } = keep;
          raw = { ...(owner === proposer ? withoutOwner : keep), source: [{ ...segment, act: "offer" }] };
        }
      }
    }
  }
  const result = prepareContinuityKeep(raw, ordinal, collection, admission, {
    ...sourceContext,
    operationId: sourceContext.episodeId,
    ordinaryDialogue,
    ordinaryReplyRecovery,
    explicitSceneEvidence,
    exactObservedMemory,
    bindSource: (ref, owner) => bindNarrationSource(ref, sourceContext, owner),
    resolveTarget: (id) => {
      if (!id.startsWith("h:")) return id;
      const evidence = Object.hasOwn(sourceContext.historical, id) && sourceContext.historical[id];
      const version =
        evidence &&
        evidence.kind === "knowledge" &&
        evidence.seed === sourceContext.seed &&
        evidence.episodeId === sourceContext.episodeId &&
        collection.versions.find((row) => row.id === evidence.unitId);
      const target = version && admission.supplied.find((row) => row.id === version.rootId);
      const record = target && collection.records.find((row) => row.id === target.id);
      memoryRequire(
        version &&
          target &&
          record &&
          evidence &&
          Object.entries(record.heads).some(
            ([key, head]) =>
              head.holder.kind === "actor" &&
              head.holder.id === evidence.actorId &&
              head.versionId === version.id &&
              target.heads[key] === head.revision,
          ),
        "continuity target was not fitted or its holder changed",
      );
      return version.rootId;
    },
  });
  const note = asRecord(raw);
  if (note.roomResult || note.inscription !== undefined) {
    const outcome = result.roomOutcome;
    memoryRequire(
      writerBeats &&
        note.roomResult === true &&
        note.for === "room" &&
        outcome?.kind === "observation" &&
        outcome.unitId !== "input" &&
        outcome.episodeId === sourceContext.episodeId &&
        outcome.positions?.player === admission.room?.zoneId &&
        outcome.perceptions.some((p) => p.actorId === "player" && p.channel === "sight"),
      "a lasting change needs its local, observed result",
    );
    if (!result.write.retire) result.write.text = outcome.excerpt;
    if (note.inscription === null) {
      const record = collection.records.find((row) => row.id === result.write.target?.id);
      const head = admission.room && record?.heads[continuityHolderKey(admission.room)];
      memoryRequire(
        head?.current && collection.versions.some((row) => row.id === head.versionId && row.room?.inscription),
        "erasing needs the actual writing",
      );
      result.write.room = { ...result.write.room, inscription: null };
    } else if (note.inscription !== undefined) {
      const words = note.inscription;
      memoryRequire(
        typeof words === "string" && words.trim() && !result.write.retire,
        "invalid writing on Room result",
      );
      const matches = sceneDraftParts(sourceContext.input, sceneInputComposition(sourceContext)).filter(
        (part) => part.kind === "do" && part.text.includes(words),
      );
      memoryRequire(matches.length === 1, "written words need their exact submitted action");
      const part = matches[0];
      const span = exactInputSpan({ text: words }, part.text);
      result.write.room = {
        ...result.write.room,
        inscription: {
          episodeId: sourceContext.episodeId,
          start: part.start + span.start,
          end: part.start + span.end,
          digest: memoryHash(words),
        },
      };
    }
  }
  return result;
}
