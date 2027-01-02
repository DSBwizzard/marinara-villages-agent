import type { ContinuityEvidence, ContinuityHolder } from "../models/continuity-model.js";
import type { AcceptedEpisode } from "../models/episode-model.js";
import type { VillageState } from "../models/world.js";
import type { MailContinuityPlan } from "../models/social-mail.js";
import { episodeSourceGraph } from "../decoding/episode-codec.js";
import { readMailboxState, assertMailboxRetention } from "../decoding/mailbox-codec.js";
import { continuityActor, relationshipActors } from "./continuity-actors.js";
import {
  applyContinuityWrite,
  RepeatedWish,
  assertContinuityProvenance,
  assertContinuityKnowledge,
  continuityHolderKey,
  continuityProtectionFingerprint,
  continuityProtectionUnits,
  continuitySelfSource,
  acceptedVersionSources,
  continuitySourceUnit,
  continuityVersionId,
} from "./continuity.js";
import { assertContinuityRetention } from "./continuity-retention.js";
import { appendEpisode, gmEpisodeView, protectedGenerationSources } from "./episodes.js";
import { mailReceipt, mailEvidence, type MailIdentity } from "./mail-evidence.js";
import { prepareContinuityKeep } from "./narration-keep.js";
import { applySceneAppointment, assertCurrentOfferDecision, cloneAppointmentState } from "./agenda-overview.js";
import { readContinuityProposal, readNarrationEffectHeader } from "./narration-contract.js";
import { selectSceneEffects, type SceneEffectResult } from "./scene-acceptance.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { episodeContextActors, episodeContextRooms, retainGeneratedVersionContext } from "./episode-sources.js";

export type MailPublication = MailContinuityPlan & {
  meetingId?: string;
  mail: MailIdentity;
  text: string;
  requestId: string;
  replyTo?: string;
  phase: "written" | "read";
  reading?: MailContinuityPlan;
};

export class MailProtectionChanged extends Error {}

/** One letter stage, shared meanings and its native envelope publish in the existing Village CAS. */
export function acceptMailContinuity(state: VillageState, publication: MailPublication, acceptedAt: string) {
  const { text, phase } = publication,
    original = state.mailbox.messages[publication.mail.id],
    reading = phase === "written" ? publication.reading : original?.reading,
    receipt = mailReceipt(
      publication.admission.seed,
      publication.mail,
      text,
      phase,
      reading ? memoryHash(reading) : undefined,
    ),
    mail: MailIdentity = { id: receipt.mail!.id, at: receipt.mail!.at, from: receipt.mail!.from, to: receipt.mail!.to },
    digest = memoryHash({ ...publication, mail }),
    prior = state.episodes.records.find((row) => row.id === receipt.id);
  if (prior) {
    memoryRequire(prior.responseDigest === digest, "accepted letter stage identity reused");
    return {
      held: false as const,
      episode: prior,
      repeatedWishes: new Map<string, string>(),
      acceptedIds: [] as string[],
      rejected: prior.rejectedEffects ?? [],
      replayed: true,
    };
  }
  memoryRequire(
    state.seed === publication.admission.seed && state.setupAt === publication.setupAt,
    "mail world changed",
  );
  // The server may add one shared offer beyond the model’s 32 notes.
  const hasPlan =
    publication.meetingId ||
    (phase === "read" && original?.replyTo && state.mailbox.messages[original.replyTo]?.proposal);
  memoryRequire(
    publication.keep.length <= (hasPlan ? 33 : 32) && publication.requires.length <= 48,
    "too many mail effects",
  );
  memoryRequire(
    publication.admission.episodeId === receipt.id &&
      publication.admission.operationId === receipt.id &&
      !Object.hasOwn(publication.admission, "room"),
    "mail admission changed its native stage identity",
  );
  const parties = phase === "written" ? [mail.from] : [mail.from, mail.to],
    actors = parties.map((party) => ({ kind: "actor" as const, id: party.id, incarnation: party.incarnation })),
    present = phase === "written" ? [mail.from, mail.to] : [mail.to];
  memoryRequire(
    memoryHash(publication.admission.actors) ===
      memoryHash(parties.map(({ id, incarnation }) => ({ id, incarnation }))) &&
      present.every((party) => continuityActor(state, party.id)?.incarnation === party.incarnation),
    "mail correspondent incarnation changed",
  );
  if (phase === "read" && reading) {
    const {
      mail: _mail,
      text: _text,
      requestId: _request,
      replyTo: _reply,
      phase: _phase,
      reading: _reading,
      ...plan
    } = publication;
    memoryRequire(memoryHash(plan) === memoryHash(reading), "letter reading changed its saved meaning or capture");
  }
  memoryRequire(
    !original ||
      (original.text === text &&
        original.requestId === publication.requestId &&
        memoryHash([original.id, original.at, original.from, original.to, original.replyTo]) ===
          memoryHash([mail.id, mail.at, mail.from, mail.to, publication.replyTo])),
    "mail envelope changed its admitted source",
  );
  memoryRequire(
    phase === "written"
      ? !original || original.status === "pending"
      : original?.status === "delivered" && !original.readAt,
    "mail stage is no longer eligible",
  );
  if (phase === "read" && reading && original) {
    const proof = mailReceipt(state.seed, original, text, "written", memoryHash(reading));
    const written = state.episodes.records.find((row) => row.id === proof.id);
    memoryRequire(
      written?.commandReceipts.some((row) => memoryHash(row) === memoryHash(proof)),
      "delivered letter lost its writing receipt",
    );
    const body = gmEpisodeView(written, state.continuity, [{ kind: "actor", ...original.from }], state.episodes);
    if (original.withheld || !body?.letters?.some((row) => row.id === "mail:" + proof.mail!.sourceHash))
      throw new MailProtectionChanged("mail source protection changed");
  }
  const generated = phase === "written" && mail.from.id !== "player",
    roomContext = publication.roomContext,
    references = episodeContextActors(
      { actors: parties, room: roomContext?.holder },
      Object.keys(publication.admission.provenance ?? {}),
    ),
    rooms = episodeContextRooms({ actors: parties }, Object.keys(publication.admission.provenance ?? {})).filter(
      (room) =>
        !roomContext ||
        continuityHolderKey(room) !== continuityHolderKey(roomContext.holder) ||
        publication.admission.provenance?.[continuityHolderKey(room)]?.some(
          (unit) => !roomContext.provenance.includes(unit),
        ),
    );
  // A frozen read receipt learns only the checked letter body. Stages writing
  // new memories still require the entire captured screening context.
  const receiptOnly =
    phase === "read" &&
    !!reading &&
    mail.to.id === "player" &&
    !publication.keep.length &&
    !publication.requires.length;
  const protectionCurrent =
    receiptOnly ||
    publication.admission.protectionFingerprint ===
      continuityProtectionFingerprint(state.continuity, [
        ...[mail.from, mail.to].map((party) => ({ kind: "actor" as const, ...party })),
        ...references.filter((holder) => holder.id !== mail.from.id && holder.id !== mail.to.id),
        ...(phase === "read" && !publication.keep.length ? [] : rooms),
      ]);
  if (!protectionCurrent && phase === "read") throw new MailProtectionChanged("mail continuity protection changed");
  memoryRequire(protectionCurrent, "mail continuity protection changed");
  memoryRequire(
    references.every(
      (holder) =>
        generated &&
        publication.admission.subjects?.some(
          (subject) => subject.id === holder.id && subject.incarnation === holder.incarnation,
        ),
    ),
    "mail private context changed its captured reference holder",
  );
  if (roomContext) {
    const key = continuityHolderKey(roomContext.holder);
    memoryRequire(
      roomContext.holder.kind === "room" &&
        roomContext.provenance.every((unit) => publication.admission.provenance?.[key]?.includes(unit)),
      "mail room context protection changed",
    );
    const roomProtectionCurrent =
      roomContext.fingerprint === continuityProtectionFingerprint(state.continuity, [roomContext.holder]);
    if (!roomProtectionCurrent && phase === "read" && publication.keep.length)
      throw new MailProtectionChanged("mail room context protection changed");
    memoryRequire(
      roomProtectionCurrent || (phase === "read" && !publication.keep.length),
      "mail room context protection changed",
    );
    for (const unit of roomContext.provenance) {
      const parsed: unknown = JSON.parse(unit);
      memoryRequire(
        Array.isArray(parsed) && parsed.length === 2 && parsed[0] === "version" && typeof parsed[1] === "string",
        "invalid mail room context source",
      );
      const version = state.continuity.versions.find((version) => version.id === parsed[1]),
        root = version && state.continuity.records.find((record) => record.id === version.rootId);
      memoryRequire(
        version?.room &&
          root?.heads[key] &&
          version.createdRevision <= publication.admission.continuityRevision &&
          (version.administrative
            ? continuityHolderKey(version.administrative.holder) === key
            : version.id === continuityVersionId(state.seed, version.operationId, roomContext.holder)),
        "mail room context lost its admitted canonical source",
      );
    }
  }
  const contexts: ContinuityHolder[] = [
    ...new Map(
      [...actors, ...references, ...rooms, ...(roomContext ? [roomContext.holder] : [])].map((holder) => [
        continuityHolderKey(holder),
        holder,
      ]),
    ).values(),
  ];
  const inherited = protectedGenerationSources(state.continuity, state.episodes);
  const inheritedRoom = protectedGenerationSources(state.continuity, state.episodes, "room");
  const blocked = Object.fromEntries(
    contexts.map((actor) => [
      continuityHolderKey(actor),
      [
        ...(actor.kind === "actor" ? inherited : inheritedRoom),
        ...continuityProtectionUnits(state.continuity, actor, episodeSourceGraph(state.episodes.records, actor)),
      ],
    ]),
  );
  for (const actor of contexts.filter(
    (holder) => !(holder.kind === "room" && phase === "read" && !publication.keep.length),
  ))
    assertContinuityProvenance(
      publication.admission.provenance?.[continuityHolderKey(actor)] ?? [],
      new Set(blocked[continuityHolderKey(actor)]),
    );
  const relationshipAt = phase === "read" && reading ? acceptedAt : publication.admission.at;
  const admission = {
      ...publication.admission,
      supportingNpcs: state.worldPlaces.npcs,
      at: relationshipAt,
      actors: parties.map(({ id, incarnation }) => ({ id, incarnation })),
      relationshipActors: relationshipActors(state),
      blockedSources: blocked,
    },
    effects: SceneEffectResult[] = [],
    prepared = new Map<string, ReturnType<typeof prepareContinuityKeep>>();
  const portrayedId = phase === "written" ? mail.from.id : mail.to.id,
    fittedKnowledge = Object.values(publication.historical).filter((source) => source.kind === "knowledge");
  for (const source of fittedKnowledge) {
    memoryRequire(
      source.seed === state.seed &&
        source.episodeId === receipt.id &&
        (source.actorId === portrayedId || references.some((holder) => holder.id === source.actorId)),
      "mail fitted knowledge changed its holder or stage",
    );
    assertContinuityKnowledge(
      state.continuity,
      source,
      [...actors, ...references],
      admission.continuityRevision!,
      admission.sourceActors,
    );
  }
  const knownDisclosures = new Set<string>();
  for (const [ordinal, raw] of publication.keep.entries()) {
    let header: ReturnType<typeof readNarrationEffectHeader>;
    try {
      header = readNarrationEffectHeader(raw, "keep-" + ordinal);
    } catch (error) {
      effects.push({ id: "keep-" + ordinal, requires: [], failure: String(error).slice(0, 2000) });
      continue;
    }
    const effect: SceneEffectResult = { ...header };
    try {
      const proposal = readContinuityProposal(raw, false, true);
      memoryRequire(!proposal.agenda, "A new Agenda item needs a Scene with its admitted schedule");
      memoryRequire(
        Array.isArray(proposal.for) &&
          proposal.for.every((id) => id === (phase === "written" ? mail.from.id : mail.to.id)),
        "mail stage may retain only its actual writer or reader",
      );
      // Two unread letters can carry the same disclosure. The earlier read
      // already taught it, so retain this letter without a second head write.
      if (
        phase === "read" &&
        reading &&
        proposal.class === "desire" &&
        proposal.owner === mail.from.id &&
        proposal.replace &&
        !proposal.retire &&
        proposal.current !== false &&
        proposal.source.length === 1 &&
        proposal.source[0] === "letter"
      ) {
        const fitted = admission.supplied.find((t) => t.id === proposal.replace);
        const record = state.continuity.records.find((r) => r.id === proposal.replace);
        const author = continuityHolderKey(actors[0]!);
        const reader = continuityHolderKey(actors[1]!);
        const head = record?.heads[reader];
        const known = head?.current && state.continuity.versions.find((v) => v.id === head.versionId);
        if (
          fitted &&
          record?.owner &&
          continuityHolderKey(record.owner) === author &&
          fitted.heads[author] === record.heads[author]?.revision &&
          head &&
          record.revision - fitted.recordRevision === head.revision - (fitted.heads[reader] ?? 0) &&
          known &&
          known.createdRevision > admission.continuityRevision! &&
          known.class === "desire" &&
          !known.closed &&
          !known.administrative &&
          !known.parentId &&
          known.text === text &&
          known.sources.length === 1 &&
          known.sources[0]!.kind === "written" &&
          known.sources[0]!.actorId === mail.from.id &&
          memoryHash(known.about.map((a) => a.id)) === memoryHash(proposal.about ?? [])
        ) {
          knownDisclosures.add(header.id);
          effects.push(effect);
          continue;
        }
      }
      const act =
        proposal.offer?.proposer === mail.from.id
          ? "offer"
          : proposal.accept === mail.from.id
            ? "accept"
            : proposal.closeOffer?.by === mail.from.id
              ? proposal.closeOffer.reason === "refused"
                ? "refuse"
                : "withdraw"
              : undefined;
      prepared.set(
        header.id,
        prepareContinuityKeep(raw, ordinal, state.continuity, admission, {
          seed: state.seed,
          episodeId: receipt.id,
          operationId: receipt.id,
          actors,
          subjects: admission.subjects,
          // The server-authored offer preserves the exact plan, independent of the prose reply.
          exactObservedMemory: header.id !== publication.meetingId,
          bindSource(ref, owner) {
            if (ref === "letter") return mailEvidence(receipt.id, state.seed, receipt, act);
            if (ref === "self") {
              memoryRequire(
                owner.holder.kind === "actor" && owner.holder.id === (phase === "written" ? mail.from.id : mail.to.id),
                "mail self belongs only to its portrayed writer or reader",
              );
              return continuitySelfSource({ seed: state.seed, episodeId: receipt.id, operationId: receipt.id }, owner);
            }
            memoryRequire(
              typeof ref === "string" && ref.startsWith("h:") && Object.hasOwn(publication.historical, ref),
              "mail source was not fitted",
            );
            const source = publication.historical[ref];
            memoryRequire(source.seed === state.seed, "mail historical source belongs to another world");
            return structuredClone(source);
          },
        }),
      );
    } catch (error) {
      effect.failure = error instanceof Error ? error.message.slice(0, 2000) : String(error).slice(0, 2000);
    }
    effects.push(effect);
  }
  let continuity = state.continuity;
  let scheduledWorld = state;
  const repeatedWishes = new Map<string, string>();
  let selection: ReturnType<typeof selectSceneEffects>;
  for (;;) {
    selection = selectSceneEffects(effects, publication.requires);
    if (selection.held) return { ...selection, episode: undefined, replayed: false };
    continuity = state.continuity;
    scheduledWorld = state;
    repeatedWishes.clear();
    let failed = false;
    for (const id of selection.acceptedIds) {
      if (knownDisclosures.has(id)) continue;
      const keep = prepared.get(id)!;
      try {
        if (publication.meetingId === id) {
          const sent = publication.replyTo && state.mailbox.messages[publication.replyTo];
          memoryRequire(
            phase === "written" &&
              sent &&
              sent.proposal &&
              sent.to.id === mail.from.id &&
              sent.to.incarnation === mail.from.incarnation &&
              sent.from.incarnation === mail.to.incarnation &&
              keep.write.offer?.proposer === mail.from.id,
            "A meeting needs the original proposed terms",
          );
          keep.write.agenda = { ...sent.proposal.plan, kind: "offer", confirmable: true };
        }
        assertCurrentOfferDecision(scheduledWorld, keep.write, publication.admission.at);
        const next = applyContinuityWrite(continuity, keep.write, keep.admission);
        if (keep.write.accept || keep.write.closeOffer) {
          const candidate = cloneAppointmentState(scheduledWorld);
          if (applySceneAppointment(candidate, next, keep.write, keep.admission.operationId + ":" + id, acceptedAt))
            scheduledWorld = candidate;
        }
        continuity = next;
      } catch (error) {
        // A writer can restate a fitted Wish in a new letter. Attach the
        // reader's deferred learning to that root without revising the writer.
        if (
          phase === "written" &&
          error instanceof RepeatedWish &&
          error.existingId &&
          !keep.write.target &&
          keep.write.owner?.id === mail.from.id &&
          keep.write.holders.length === 1 &&
          keep.sources.some((s) => s.kind === "written" && s.episodeId === receipt.id && s.actorId === mail.from.id)
        ) {
          repeatedWishes.set(id, error.existingId);
          continue;
        }
        effects.find((effect) => effect.id === id)!.failure = String(error).slice(0, 2000);
        failed = true;
      }
    }
    if (!failed) break;
  }
  const versions = continuity.versions.slice(state.continuity.versions.length),
    sources = [
      ...fittedKnowledge,
      ...selection.acceptedIds.flatMap((id) =>
        knownDisclosures.has(id)
          ? [mailEvidence(receipt.id, state.seed, receipt, undefined)]
          : prepared.get(id)!.sources,
      ),
    ],
    grounding = new Map<string, ContinuityEvidence>(),
    holderDependencies: NonNullable<AcceptedEpisode["holderDependencies"]> = {};
  for (const source of sources.filter((source) => source.episodeId === receipt.id)) {
    const prior = grounding.get(source.id);
    memoryRequire(!prior || memoryHash(prior) === memoryHash(source), "conflicting accepted mail source identity");
    grounding.set(source.id, source);
  }
  const witness = actors.find((actor) => actor.id === (phase === "written" ? mail.from.id : mail.to.id))!;
  holderDependencies[continuityHolderKey(witness)] = {
    ["mail:" + receipt.mail!.sourceHash]:
      phase === "written" && mail.from.id !== "player"
        ? (admission.provenance?.[continuityHolderKey(witness)] ?? [])
        : [],
  };
  for (const holder of references)
    holderDependencies[continuityHolderKey(holder)] = {
      ["mail:" + receipt.mail!.sourceHash]: admission.provenance?.[continuityHolderKey(holder)] ?? [],
    };
  for (const room of contexts.filter((holder) => holder.kind === "room"))
    holderDependencies[continuityHolderKey(room)] = {
      ...(mail.from.id !== "player"
        ? { ["mail:" + receipt.mail!.sourceHash]: admission.provenance?.[continuityHolderKey(room)] ?? [] }
        : {}),
    };
  retainGeneratedVersionContext(holderDependencies, versions, admission.provenance ?? {});
  for (const version of versions) {
    const record = continuity.records.find((row) => row.id === version.rootId)!;
    for (const head of Object.values(record.heads).filter((head) => head.versionId === version.id)) {
      const key = continuityHolderKey(head.holder);
      (holderDependencies[key] ??= {})["version:" + version.id] = [
        ...new Set([
          ...(admission.provenance?.[key] ?? []),
          ...version.sources.filter((source) => source.kind !== "self").map(continuitySourceUnit),
        ]),
      ];
    }
  }
  for (const [key, units] of Object.entries(holderDependencies))
    if (!Object.keys(units).length) delete holderDependencies[key];
  const episode: AcceptedEpisode = {
    ...(selection.rejected.length ? { rejectedEffects: selection.rejected } : {}),
    format: 1,
    id: receipt.id,
    seed: state.seed,
    submissionId: receipt.id,
    operationId: receipt.id,
    capturedAt: admission.at,
    acceptedAt,
    responseDigest: digest,
    admittedContinuityRevision: admission.continuityRevision ?? state.continuity.revision,
    privateInput: "",
    actors: actors.map(({ id, incarnation }) => ({ id, incarnation, zoneId: "native" })),
    segments: [],
    grounding: [...grounding.values()],
    continuityVersionIds: versions.map((version) => version.id),
    offered: publication.offered,
    commandReceipts: [receipt],
    dependencies: acceptedVersionSources(versions),
    holderDependencies,
    ...(roomContext ? { room: roomContext.holder } : {}),
  };
  const episodes = appendEpisode(state.episodes, episode, state.seed),
    mailbox = readMailboxState(
      {
        ...state.mailbox,
        revision: state.mailbox.revision + 1,
        messages: {
          ...state.mailbox.messages,
          [mail.id]:
            phase === "written"
              ? {
                  ...mail,
                  ...(original?.visitRequest ? { visitRequest: original.visitRequest } : {}),
                  ...(original?.proposal && { proposal: original.proposal }),
                  requestId: publication.requestId,
                  text,
                  status: "delivered",
                  deliveredAt: admission.at,
                  ...(publication.replyTo ? { replyTo: publication.replyTo } : {}),
                  ...(reading ? { reading } : {}),
                }
              : { ...original, readAt: admission.at },
        },
      },
      state.seed,
    );
  assertContinuityRetention(continuity, episodes);
  assertMailboxRetention(mailbox, episodes, state.seed);
  state.continuity = continuity;
  state.residentPlans = scheduledWorld.residentPlans;
  state.villagers = scheduledWorld.villagers;
  state.episodes = episodes;
  state.mailbox = mailbox;
  return { ...selection, episode: episodes.records.at(-1)!, replayed: false, repeatedWishes };
}
