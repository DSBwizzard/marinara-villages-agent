import { episodeProtectionUnits, episodeUnit } from "../decoding/episode-codec.js";
import { readMailboxState } from "../decoding/mailbox-codec.js";
import type { VillageState } from "../models/world.js";
import type { MailContinuityPlan, MailRoomContext } from "../models/social-mail.js";
import type { ContinuityCapture } from "../models/continuity-model.js";
import { continuityActor } from "./continuity-actors.js";
import { acceptMailContinuity, optionalPersonalMailKeep, type MailPublication } from "./mail-continuity.js";
import { mailStagePublication } from "./mail-context.js";
import { continuityContextScopeKey } from "./continuity-context.js";
import { episodeContextRooms } from "./episode-sources.js";
import { continuityHolderKey, continuityProtectionFingerprint } from "./continuity.js";
import { readNarrationEffectHeader } from "./narration-contract.js";
import { mailReceipt, mailSourceHash, type MailIdentity } from "./mail-evidence.js";
import { asRecord } from "./coerce.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { activityMomentId, activityMoments, type ActivityMoment } from "./activity-followup.js";
import { applyVisitPreference } from "./visitors.js";
import { recordLetterPerception } from "./continuity-library.js";

export type MailMeaning = { keep: unknown[]; requires: string[] };
export class HeldMail extends Error {
  constructor(readonly rejected: { id: string; reason: string }[]) {
    super(rejected.map((row) => row.id + ": " + row.reason).join("; ") || "The saved mail cannot be accepted.");
  }
}
const requireAccepted = (result: ReturnType<typeof acceptMailContinuity>) => {
  if (result.held) throw new HeldMail(result.rejected);
  return result;
};
const plan = ({
  mail: _mail,
  text: _text,
  phase: _phase,
  requestId: _request,
  replyTo: _reply,
  reading: _reading,
  ...value
}: MailPublication): MailContinuityPlan => value;
function mailRows(state: VillageState, meaning: MailMeaning, mail: MailIdentity) {
  const rows: (Record<string, unknown> & { id: string })[] = meaning.keep.map((raw, index) => ({
      ...asRecord(raw),
      id: readNarrationEffectHeader(raw, "keep-" + index).id,
    })),
    valid = (row: Record<string, unknown>) =>
      Array.isArray(row.for) &&
      row.for.length > 0 &&
      new Set(row.for).size === row.for.length &&
      row.for.every((id) => id === mail.from.id || id === mail.to.id),
    writer = rows.filter(
      (row) =>
        !valid(row) ||
        ((row.for as string[]).includes(mail.from.id) &&
          (mail.from.id !== "player" || !optionalPersonalMailKeep(state, row))),
    ),
    reader = rows.filter(
      (row) =>
        valid(row) &&
        (row.for as string[]).includes(mail.to.id) &&
        (mail.to.id !== "player" || !optionalPersonalMailKeep(state, row)),
    );
  const labels = new Set(rows.map((row) => row.id));
  memoryRequire(
    labels.size === rows.length && meaning.requires.every((id) => labels.has(id)),
    "mail effect identity or required meaning is missing",
  );
  return { writer: writer.map((row) => (valid(row) ? { ...row, for: [mail.from.id] } : row)), reader };
}

/** Rebase only writes already validated inside this same, still unpublished correspondence candidate. */
function afterMailWrites(capture: ContinuityCapture, before: VillageState, after: VillageState): ContinuityCapture {
  return {
    ...capture,
    supplied: capture.supplied.map((target) => {
      const original = before.continuity.records.find((row) => row.id === target.id),
        current = after.continuity.records.find((row) => row.id === target.id);
      if (!original || !current || original.revision === current.revision) return target;
      memoryRequire(
        original.revision === target.recordRevision &&
          Object.entries(target.heads).every(([key, revision]) => original.heads[key]?.revision === revision),
        "mail target changed before its captured response",
      );
      return {
        ...target,
        recordRevision: current.revision,
        heads: Object.fromEntries(Object.keys(target.heads).map((key) => [key, current.heads[key]?.revision ?? 0])),
      };
    }),
  };
}
function supplyRoot(capture: ContinuityCapture, state: VillageState, id: string, baseline: VillageState) {
  const record = state.continuity.records.find((row) => row.id === id);
  memoryRequire(record, "current letter meaning lost its canonical root");
  const fitted = capture.supplied.find((row) => row.id === id),
    original = baseline.continuity.records.find((row) => row.id === id);
  const target = {
    id,
    recordRevision: record.revision,
    heads: Object.fromEntries(
      capture.actors.flatMap((actor) => {
        const key = continuityHolderKey({ kind: "actor", ...actor });
        return record.heads[key] && (Object.hasOwn(fitted?.heads ?? {}, key) || !original?.heads[key])
          ? [[key, record.heads[key].revision]]
          : [];
      }),
    ),
  };
  capture.supplied = [...capture.supplied.filter((row) => row.id !== id), target];
}

/** One model meaning can teach writer and reader at their actual communication stages. */
function deliverLetter(
  state: VillageState,
  capture: ContinuityCapture,
  mail: MailIdentity,
  text: string,
  requestId: string,
  meaning: MailMeaning,
  digest: string,
  at: string,
  options: {
    readNow: boolean;
    replyTo?: string;
    baseline?: VillageState;
    roomContext?: MailRoomContext;
    activityLinks?: readonly string[];
  },
) {
  const { readNow, replyTo, roomContext } = options,
    baseline = options.baseline ?? { ...state };
  const before = { ...state },
    { writer, reader } = mailRows(state, meaning, mail);
  const writing = mailStagePublication(
      capture,
      mail,
      text,
      "written",
      writer,
      meaning.requires.filter((id) => writer.some((row) => row.id === id)),
      digest,
      requestId,
      replyTo,
      roomContext,
      options.activityLinks,
    ),
    candidate = { ...state },
    written = requireAccepted(acceptMailContinuity(candidate, writing, at)),
    roots = new Map<string, string>();
  for (const id of written.acceptedIds) {
    const receipt = candidate.continuity.receipts[writing.admission.operationId + ":" + id];
    if (receipt?.roots[0]) roots.set(id, receipt.roots[0]);
  }
  const readingCapture = afterMailWrites(capture, before, candidate),
    readerIds = new Set(reader.map((row) => row.id));
  const learning = reader.flatMap((raw) => {
    const row: Record<string, unknown> & { id: string; for: string[] } = { ...raw, for: [mail.to.id] };
    if (writer.some((writer) => writer.id === row.id)) {
      const root = roots.get(row.id);
      if (!root) return [];
      supplyRoot(readingCapture, candidate, root, baseline);
      row.replace = root;
      // A shared keep reaches its reader through the letter. The writer's private self evidence stays with the writer.
      if (Array.isArray(row.source) && row.source.includes("letter"))
        row.source = row.source.filter((source) => source !== "self");
      delete row.offer;
      delete row.accept;
      delete row.closeOffer;
      delete row.relationship;
    }
    if (Array.isArray(row.requires))
      row.requires = row.requires.filter(
        (id) => readerIds.has(String(id)) || !written.acceptedIds.includes(String(id)),
      );
    return [row];
  });
  const reading = mailStagePublication(
      readingCapture,
      mail,
      text,
      "read",
      learning,
      meaning.requires.filter((id) => readerIds.has(id)),
      digest,
      requestId,
      replyTo,
      roomContext,
    ),
    checkedRead = { ...candidate },
    read = requireAccepted(acceptMailContinuity(checkedRead, reading, at));
  for (const id of read.acceptedIds) {
    const receipt = checkedRead.continuity.receipts[reading.admission.operationId + ":" + id];
    if (receipt?.roots[0]) roots.set(id, receipt.roots[0]);
  }
  if (readNow) {
    state.continuity = checkedRead.continuity;
    state.episodes = checkedRead.episodes;
    state.mailbox = checkedRead.mailbox;
    state.residentPlans = checkedRead.residentPlans;
    state.villagers = checkedRead.villagers;
  } else {
    const final = requireAccepted(acceptMailContinuity(state, { ...writing, reading: plan(reading) }, at));
    memoryRequire(
      memoryHash(final.acceptedIds) === memoryHash(written.acceptedIds),
      "prepared mail changed its accepted writer meanings",
    );
  }
  return { roots, rejected: [...written.rejected, ...read.rejected] };
}

export type MailExchange = {
  capture: ContinuityCapture;
  incoming: MailIdentity & { text: string; requestId: string };
  incomingMeaning: MailMeaning;
  replyText: string;
  replyMeaning: MailMeaning;
  responseDigest: string;
  visitPreference?: NonNullable<import("../models/social-mail.js").PersonalMailResult["visitPreference"]> & {
    visitsRevision: string;
  };
};
/** Incoming writing/reading and the reply's writing share one Village CAS; Player reading stays separate. */
export function acceptMailExchange(state: VillageState, exchange: MailExchange, at: string) {
  const { incoming, capture } = exchange,
    before = { ...state },
    candidate = { ...state },
    digest = memoryHash(exchange),
    writer = mailRows(state, exchange.incomingMeaning, incoming).writer,
    writing = mailStagePublication(
      capture,
      incoming,
      incoming.text,
      "written",
      writer,
      exchange.incomingMeaning.requires.filter((id) => writer.some((row) => row.id === id)),
      digest,
      incoming.requestId,
    ),
    prior = state.episodes.records.find((episode) => episode.id === writing.admission.episodeId);
  if (prior) {
    memoryRequire(
      prior.responseDigest === memoryHash(writing) &&
        state.mailbox.messages[incoming.id]?.readAt &&
        (!exchange.replyText || state.mailbox.messages[incoming.id + ":reply"]?.text === exchange.replyText),
      "accepted mail exchange identity reused or incomplete",
    );
    return [];
  }
  const delivered = deliverLetter(
    candidate,
    capture,
    incoming,
    incoming.text,
    incoming.requestId,
    exchange.incomingMeaning,
    digest,
    at,
    { readNow: true },
  );
  if (exchange.replyText) {
    const reply: MailIdentity = { id: incoming.id + ":reply", at: capture.at, from: incoming.to, to: incoming.from },
      replyCapture = afterMailWrites(capture, before, candidate),
      droppedNotes = new Set<string>(),
      keep = exchange.replyMeaning.keep.flatMap((raw, index) => {
        const id = readNarrationEffectHeader(raw, "keep-" + index).id;
        const value = { ...asRecord(raw), id } as Record<string, unknown>;
        if (typeof value.replace !== "string" || !value.replace.startsWith("incoming:")) return [value];
        const root = delivered.roots.get(value.replace.slice("incoming:".length));
        if (!root && optionalPersonalMailKeep(candidate, value)) {
          droppedNotes.add(id);
          return [];
        }
        memoryRequire(root, "reply cites an unaccepted incoming meaning");
        supplyRoot(replyCapture, candidate, root, before);
        return [{ ...value, replace: root }];
      });
    deliverLetter(
      candidate,
      replyCapture,
      reply,
      exchange.replyText,
      "reply-" + mailSourceHash(capture.seed, incoming, incoming.text).slice(0, 32),
      { keep, requires: exchange.replyMeaning.requires.filter((id) => !droppedNotes.has(id)) },
      digest,
      at,
      { readNow: false, replyTo: incoming.id, baseline: before },
    );
  } else
    memoryRequire(
      !exchange.replyMeaning.keep.length && !exchange.replyMeaning.requires.length,
      "absent reply cannot support meaning",
    );
  state.continuity = candidate.continuity;
  state.episodes = candidate.episodes;
  state.mailbox = candidate.mailbox;
  state.residentPlans = candidate.residentPlans;
  state.villagers = candidate.villagers;
  recordLetterPerception(state, incoming.to.id, incoming.id, at, !!exchange.replyText, before.continuity.revision);
  const preference = exchange.visitPreference;
  const visitor = state.visitors?.find(
    (person) => person.characterId === incoming.to.id && person.incarnation === incoming.to.incarnation,
  );
  if (
    preference &&
    visitor?.firstMetAt &&
    visitor.visitsEnabled &&
    visitor.visitsRevision === preference.visitsRevision &&
    incoming.text.includes(preference.requestQuote) &&
    exchange.replyText.includes(preference.replyQuote)
  )
    applyVisitPreference(visitor, preference.kind, incoming, at);
  return delivered.rejected;
}

export function readDeliveredLetter(state: VillageState, id: string, at: string) {
  const letter = state.mailbox.messages[id];
  memoryRequire(letter?.status === "delivered" && letter.to.id === "player", "that delivered letter is unavailable");
  memoryRequire(
    continuityActor(state, "player")?.incarnation === letter.to.incarnation,
    "mail correspondent incarnation changed",
  );
  if (letter.readAt || letter.withheld) return;
  memoryRequire(letter.reading, "delivered letter lost its saved reading work");
  const receipt = mailReceipt(state.seed, letter, letter.text, "written", memoryHash(letter.reading));
  const written = state.episodes.records.find((row) => row.id === receipt.id);
  memoryRequire(
    written?.commandReceipts.some((row) => memoryHash(row) === memoryHash(receipt)),
    "delivered letter lost its writing receipt",
  );
  const letterUnit = episodeUnit(written, "mail:" + receipt.mail!.sourceHash);
  const writer = { kind: "actor" as const, ...letter.from };
  const reader = { kind: "actor" as const, ...letter.to };
  const readerKey = continuityHolderKey(reader);
  const protectedAgreement = letter.reading.keep.some((row) => {
    const proposal = asRecord(row);
    return state.continuity.records.some(
      (record) => record.id === proposal.replace && record.offer && record.protection[readerKey]?.forgotten,
    );
  });
  if (
    protectedAgreement ||
    [writer, reader].some((holder) =>
      episodeProtectionUnits(state.continuity, holder, state.episodes.records).has(letterUnit),
    )
  ) {
    state.mailbox = readMailboxState(
      {
        ...state.mailbox,
        revision: state.mailbox.revision + 1,
        messages: { ...state.mailbox.messages, [id]: { ...letter, withheld: "protection-changed" } },
      },
      state.seed,
    );
    return;
  }
  requireAccepted(
    acceptMailContinuity(
      state,
      {
        ...letter.reading,
        mail: { id: letter.id, at: letter.at, from: letter.from, to: letter.to },
        text: letter.text,
        requestId: letter.requestId,
        ...(letter.replyTo ? { replyTo: letter.replyTo } : {}),
        phase: "read",
      },
      at,
    ),
  );
}

/** Autonomous mail uses meaning already authored by its existing GM opportunity, with no interpretation purchase. */
export function acceptResidentLetter(
  state: VillageState,
  capture: ContinuityCapture,
  mail: MailIdentity,
  text: string,
  requestId: string,
  meaning: MailMeaning,
  responseDigest: string,
  at: string,
  roomContext?: MailRoomContext,
) {
  return publishResidentLetter(
    state,
    capture,
    mail,
    text,
    requestId,
    meaning,
    responseDigest,
    at,
    () => {
      memoryRequire(
        capture.actors.every((actor) => continuityActor(state, actor.id)?.incarnation === actor.incarnation),
        "autonomous mail context actor incarnation changed",
      );
      const scope = [
        ...[...capture.actors, ...capture.references].map((actor) => ({ kind: "actor" as const, ...actor })),
        ...episodeContextRooms({ actors: capture.actors }, Object.keys(capture.provenance)),
      ];
      memoryRequire(
        capture.protection[continuityContextScopeKey(scope)] ===
          continuityProtectionFingerprint(state.continuity, scope),
        "autonomous mail context protection changed",
      );
    },
    roomContext,
  );
}

/** Only the witnessed excerpts actually sent in the one-author follow-up can authorize delivery. */
export function acceptActivityLetter(
  state: VillageState,
  capture: ContinuityCapture,
  mail: MailIdentity,
  text: string,
  activityId: string,
  admitted: readonly ActivityMoment[],
  keepsakeMoment: string | undefined,
  responseDigest: string,
  at: string,
) {
  const writer = { kind: "actor" as const, ...mail.from };
  const activityLinks = admitted
    .filter(
      (moment) =>
        activityMomentId(moment) === keepsakeMoment ||
        text.trim() === moment.text.trim() ||
        (moment.text.length >= 16 && text.includes(moment.text)) ||
        text.includes('"' + moment.text + '"') ||
        text.includes("“" + moment.text + "”"),
    )
    .map(({ unit }) => unit);
  const scoped = {
    ...capture,
    references: [],
    supplied: [],
    protectedRoots: [],
    offered: [],
    historical: {},
    sourceActors: {},
    protection: { [continuityContextScopeKey([mail.from, mail.to])]: memoryHash(admitted) },
    provenance: { [continuityHolderKey(writer)]: admitted.map(({ unit }) => unit) },
    prompt: { entries: [], history: {}, protections: [] },
  };
  return publishResidentLetter(
    state,
    scoped,
    mail,
    text,
    activityId,
    { keep: [], requires: [] },
    responseDigest,
    at,
    () => {
      const activity = state.residentPlans.activities?.[activityId];
      memoryRequire(
        activity?.outcome === "pending" &&
          activity.resident.id === mail.from.id &&
          activity.resident.incarnation === mail.from.incarnation &&
          mail.to.id === "player" &&
          activity.playerIncarnation === mail.to.incarnation &&
          admitted.length > 0 &&
          memoryHash(activityMoments(state, activity, admitted)) === memoryHash(admitted),
        "The Activity's witnessed moments changed.",
      );
    },
    undefined,
    activityLinks,
  );
}

function publishResidentLetter(
  state: VillageState,
  capture: ContinuityCapture,
  mail: MailIdentity,
  text: string,
  requestId: string,
  meaning: MailMeaning,
  responseDigest: string,
  at: string,
  assertCurrent: () => void,
  roomContext?: MailRoomContext,
  activityLinks?: readonly string[],
) {
  const digest = memoryHash([
      capture,
      mailSourceHash(capture.seed, mail, text),
      requestId,
      meaning,
      responseDigest,
      ...(roomContext ? [roomContext] : []),
      ...(activityLinks?.length ? [activityLinks] : []),
    ]),
    writer = mailRows(state, meaning, mail).writer,
    writing = mailStagePublication(
      capture,
      mail,
      text,
      "written",
      writer,
      meaning.requires.filter((id) => writer.some((row) => row.id === id)),
      digest,
      requestId,
      undefined,
      roomContext,
      activityLinks,
    ),
    prior = state.episodes.records.find((episode) => episode.id === writing.admission.episodeId);
  if (prior) {
    const reading = state.mailbox.messages[mail.id]?.reading;
    memoryRequire(
      reading && prior.responseDigest === memoryHash({ ...writing, reading }),
      "accepted autonomous letter identity reused",
    );
    return [];
  }
  assertCurrent();
  const candidate = { ...state },
    result = deliverLetter(candidate, capture, mail, text, requestId, meaning, digest, at, {
      readNow: false,
      roomContext,
      activityLinks,
    });
  state.continuity = candidate.continuity;
  state.episodes = candidate.episodes;
  state.mailbox = candidate.mailbox;
  state.residentPlans = candidate.residentPlans;
  state.villagers = candidate.villagers;
  return result.rejected;
}
