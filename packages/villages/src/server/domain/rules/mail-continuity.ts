import { episodeProtectionUnits } from "../decoding/episode-codec.js";
import type { ContinuityEvidence, ContinuityHolder } from "../models/continuity-model.js";
import type { AcceptedEpisode } from "../models/episode-model.js";
import type { VillageState } from "../models/world.js";
import type { MailContinuityPlan } from "../models/social-mail.js";
import { readMailboxState, assertMailboxRetention } from "../decoding/mailbox-codec.js";
import { continuityActor, relationshipActors, relationshipCalendar } from "./continuity-actors.js";
import { capturedSceneCalendar } from "./scene-calendar.js";
import {
  applyContinuityWrite,
  continuityHolderKey,
  continuityUnitBlocked,
  continuitySelfSource,
  continuitySourceUnit,
  continuityVersionId,
} from "./continuity.js";
import { assertContinuityRetention } from "./continuity-retention.js";
import { appendEpisode, episodeLinkedEvidenceBlocked } from "./episodes.js";
import { mailReceipt, mailEvidence, type MailIdentity } from "./mail-evidence.js";
import { citedContinuityProvenance, prepareContinuityKeep } from "./narration-keep.js";
import { applySceneAppointment, assertFreshAppointmentDecision, cloneAppointmentState } from "./agenda-overview.js";
import { readContinuityProposal, readNarrationEffectHeader } from "./narration-contract.js";
import { selectSceneEffects, type SceneEffectResult } from "./scene-acceptance.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { episodeContextActors, episodeContextRooms } from "./episode-sources.js";

export type MailPublication = MailContinuityPlan & {
  mail: MailIdentity;
  text: string;
  requestId: string;
  replyTo?: string;
  phase: "written" | "read";
  reading?: MailContinuityPlan;
  activityLinks?: readonly string[];
};

export function optionalPersonalMailKeep(state: VillageState, proposal: Record<string, unknown>) {
  return (
    !proposal.offer &&
    !proposal.accept &&
    !proposal.closeOffer &&
    !proposal.relationship &&
    (proposal.class === undefined ||
      proposal.class === "experience" ||
      proposal.class === "information" ||
      proposal.class === "open-matter") &&
    !state.continuity.records.some((record) => record.id === proposal.replace && record.offer)
  );
}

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
      acceptedIds: [] as string[],
      rejected: [] as { id: string; reason: string }[],
      replayed: true,
    };
  }
  memoryRequire(
    state.seed === publication.admission.seed && state.setupAt === publication.setupAt,
    "mail world changed",
  );
  memoryRequire(publication.keep.length <= 32 && publication.requires.length <= 48, "too many mail effects");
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
  const blocked = Object.fromEntries(
    contexts.map((actor) => [
      continuityHolderKey(actor),
      [...episodeProtectionUnits(state.continuity, actor, state.episodes.records)],
    ]),
  );
  const relationshipAt = phase === "read" && reading ? acceptedAt : publication.admission.at;
  const admission = {
      ...publication.admission,
      at: relationshipAt,
      actors: parties.map(({ id, incarnation }) => ({ id, incarnation })),
      relationshipActors: relationshipActors(state),
      relationshipCalendar: relationshipCalendar(
        state,
        capturedSceneCalendar({ startedAt: relationshipAt }, state.timeZone),
        publication.historical,
      ),
      blockedSources: blocked,
    },
    effects: SceneEffectResult[] = [],
    prepared = new Map<string, ReturnType<typeof prepareContinuityKeep>>();
  const captured = publication.admission.provenance ?? {};
  const writerKey = continuityHolderKey({ kind: "actor", ...mail.from });
  const exactOrigins = generated
    ? Object.values(publication.historical).filter(
        (source) =>
          source.excerpt.length >= 16 &&
          text.includes(source.excerpt) &&
          captured[writerKey]?.includes(continuitySourceUnit(source)) &&
          source.perceptions.some(
            ({ actorId, channel }) =>
              actorId === mail.from.id && (channel === "words" || channel === "sight" || channel === "private"),
          ),
      )
    : [];
  const letterLinks = citedContinuityProvenance(captured, exactOrigins);
  if (publication.activityLinks) {
    memoryRequire(
      generated && publication.activityLinks.every((unit) => captured[writerKey]?.includes(unit)),
      "Activity letter linked evidence outside the admitted excerpts",
    );
    const recipientKey = continuityHolderKey({ kind: "actor", ...mail.to });
    letterLinks[writerKey] = [...new Set([...(letterLinks[writerKey] ?? []), ...publication.activityLinks])];
    letterLinks[recipientKey] = [...new Set(publication.activityLinks)];
  }
  if (generated && roomContext) {
    const links = roomContext.provenance.filter((unit) => {
      const [, id] = JSON.parse(unit);
      return state.continuity.versions.some((version) => version.id === id && version.text.trim() === text.trim());
    });
    if (links.length) letterLinks[continuityHolderKey(roomContext.holder)] = links;
  }
  const completeOrigins = exactOrigins.filter((source) => source.excerpt.trim() === text.trim());
  const exactLetterLinks = citedContinuityProvenance(captured, completeOrigins);
  if (roomContext) {
    const key = continuityHolderKey(roomContext.holder);
    if (letterLinks[key]) exactLetterLinks[key] = letterLinks[key];
  }
  const includesPrivateHistory = Object.values(publication.historical).some(
    (source) => source.kind === "private" || source.kind === "knowledge",
  );
  const letterUnit = "mail:" + receipt.mail!.sourceHash;
  const written =
    phase === "read" &&
    state.episodes.records.find((episode) =>
      episode.commandReceipts.some((row) => row.mail?.phase === "written" && row.mail.id === mail.id),
    );
  const withheld = generated
    ? (includesPrivateHistory && !completeOrigins.length && !Object.keys(exactLetterLinks).length) ||
      Object.entries(captured).some(
        ([key, units]) =>
          (key !== writerKey && !exactLetterLinks[key]?.length) ||
          units.some((unit) => continuityUnitBlocked(unit, new Set(blocked[key] ?? []))),
      ) ||
      Object.entries(letterLinks).some(([key, units]) =>
        units.some((unit) => continuityUnitBlocked(unit, new Set(blocked[key] ?? []))),
      )
    : Boolean(
        written &&
        (written.withheldRecall?.length ||
          written.commandReceipts.some(
            (row) =>
              row.mail &&
              episodeLinkedEvidenceBlocked(written, "mail:" + row.mail.sourceHash, state.continuity, state.episodes),
          )),
      );
  const optionalMemories = new Set<string>();
  for (const [ordinal, raw] of publication.keep.entries()) {
    let header: ReturnType<typeof readNarrationEffectHeader>;
    try {
      header = readNarrationEffectHeader(raw, "keep-" + ordinal);
    } catch (error) {
      effects.push({ id: "keep-" + ordinal, requires: [], failure: String(error).slice(0, 2000) });
      continue;
    }
    const effect: SceneEffectResult = { ...header, independent: true };
    try {
      const proposal = readContinuityProposal(raw);
      if (optionalPersonalMailKeep(state, proposal)) optionalMemories.add(header.id);
      memoryRequire(!proposal.agenda, "A new Agenda item needs a Scene with its admitted schedule");
      memoryRequire(
        Array.isArray(proposal.for) &&
          proposal.for.every((id) => id === (phase === "written" ? mail.from.id : mail.to.id)),
        "mail stage may retain only its actual writer or reader",
      );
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
          bindSource(ref, owner) {
            if (ref === "letter") {
              memoryRequire(
                !withheld ||
                  act ||
                  proposal.offer ||
                  proposal.accept ||
                  proposal.closeOffer ||
                  (proposal.class && !["experience", "information", "open-matter"].includes(proposal.class)) ||
                  (proposal.replace &&
                    state.continuity.records.some((row) => row.id === proposal.replace && row.offer)),
                "letter ancestry is uncertain",
              );
              return mailEvidence(receipt.id, state.seed, receipt, act);
            }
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
  let selection: ReturnType<typeof selectSceneEffects>;
  for (;;) {
    selection = selectSceneEffects(
      effects,
      publication.requires.filter((id) => !optionalMemories.has(id)),
    );
    if (selection.held) return { ...selection, episode: undefined, replayed: false };
    continuity = state.continuity;
    scheduledWorld = state;
    let failed = false;
    for (const id of selection.acceptedIds) {
      const keep = prepared.get(id)!;
      try {
        assertFreshAppointmentDecision(scheduledWorld, keep.write, publication.admission.at);
        const next = applyContinuityWrite(continuity, keep.write, keep.admission);
        if (keep.write.accept || keep.write.closeOffer) {
          const candidate = cloneAppointmentState(scheduledWorld);
          if (applySceneAppointment(candidate, next, keep.write, keep.admission.operationId + ":" + id, acceptedAt))
            scheduledWorld = candidate;
        }
        continuity = next;
      } catch (error) {
        effects.find((effect) => effect.id === id)!.failure = String(error).slice(0, 2000);
        failed = true;
      }
    }
    if (!failed) break;
  }
  const versions = continuity.versions.slice(state.continuity.versions.length),
    sources = [
      ...exactOrigins.filter((source) => source.kind === "knowledge"),
      ...selection.acceptedIds.flatMap((id) => prepared.get(id)!.sources),
    ],
    grounding = new Map<string, ContinuityEvidence>(),
    holderDependencies: NonNullable<AcceptedEpisode["holderDependencies"]> = {};
  for (const source of sources.filter((source) => source.episodeId === receipt.id)) {
    const prior = grounding.get(source.id);
    memoryRequire(!prior || memoryHash(prior) === memoryHash(source), "conflicting accepted mail source identity");
    grounding.set(source.id, source);
  }
  for (const [key, links] of Object.entries(letterLinks)) holderDependencies[key] = { [letterUnit]: links };
  for (const version of versions) {
    const unit = "version:" + version.id;
    const record = continuity.records.find((row) => row.id === version.rootId)!;
    for (const head of Object.values(record.heads).filter((head) => head.versionId === version.id)) {
      const key = continuityHolderKey(head.holder);
      (holderDependencies[key] ??= {})[unit] = version.sources
        .filter((source) => source.kind !== "self")
        .map(continuitySourceUnit);
    }
  }
  for (const [key, units] of Object.entries(holderDependencies))
    if (!Object.keys(units).length) delete holderDependencies[key];
  const episode: AcceptedEpisode = {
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
    ...(withheld ? { withheldRecall: [letterUnit] } : {}),
    grounding: [...grounding.values()],
    continuityVersionIds: versions.map((version) => version.id),
    offered: publication.offered,
    commandReceipts: [receipt],
    dependencies:
      written && !withheld
        ? { [letterUnit]: [continuitySourceUnit(mailEvidence(written.id, state.seed, written.commandReceipts[0]))] }
        : {},
    holderDependencies,
    ...(roomContext && holderDependencies[continuityHolderKey(roomContext.holder)] ? { room: roomContext.holder } : {}),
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
  return { ...selection, episode: episodes.records.at(-1)!, replayed: false };
}
