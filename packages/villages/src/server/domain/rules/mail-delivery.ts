import type { VillageState } from "../models/world.js";
import { workTime } from "../../../shared/helpers/venue-work.js";
import type { MailContinuityPlan, MailRoomContext } from "../models/social-mail.js";
import type { ContinuityCapture } from "../models/continuity-model.js";
import { continuityActor } from "./continuity-actors.js";
import { acceptMailContinuity, MailProtectionChanged, type MailPublication } from "./mail-continuity.js";
import { readMailboxState } from "../decoding/mailbox-codec.js";
import { mailStagePublication } from "./mail-context.js";
import { continuityContextScopeKey } from "./continuity-context.js";
import { episodeContextRooms } from "./episode-sources.js";
import { continuityHolderKey, continuityProtectionFingerprint, continuitySourceUnit } from "./continuity.js";
import { readNarrationEffectHeader } from "./narration-contract.js";
import { mailEvidence, mailReceipt, mailSourceHash, type MailIdentity } from "./mail-evidence.js";
import { scenePlanDestination } from "./agenda-overview.js";
import { asRecord } from "./coerce.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";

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
// A reply is evidence of the writer's words, not a new action by the recipient.
// A private first impression cannot change what the letter promises or teaches.
function privateReaction(row: Record<string, unknown>, mail: MailIdentity) {
  return (
    mail.from.id !== "player" &&
    mail.to.id === "player" &&
    row.class === "perspective" &&
    row.relationship === true &&
    row.owner === mail.from.id &&
    Array.isArray(row.for) &&
    row.for.length === 1 &&
    row.for[0] === mail.from.id &&
    Array.isArray(row.about) &&
    row.about.length === 1 &&
    row.about[0] === mail.to.id &&
    Array.isArray(row.source) &&
    row.source.includes("letter") &&
    (row.source.length === 1 || (row.source.length === 2 && row.source.includes("self"))) &&
    (row.requires === undefined || (Array.isArray(row.requires) && !row.requires.length)) &&
    Object.keys(row).every((key) =>
      ["id", "class", "relationship", "current", "owner", "for", "about", "source", "text", "requires"].includes(key),
    )
  );
}

function mailRows(meaning: MailMeaning, mail: MailIdentity, reply = false) {
  const rows: (Record<string, unknown> & { id: string })[] = meaning.keep.map((raw, index) => ({
      ...asRecord(raw),
      id: readNarrationEffectHeader(raw, "keep-" + index).id,
    })),
    valid = (row: Record<string, unknown>) =>
      Array.isArray(row.for) &&
      row.for.length > 0 &&
      new Set(row.for).size === row.for.length &&
      row.for.every((id) => id === mail.from.id || id === mail.to.id),
    writer = rows.filter((row) => !valid(row) || (row.for as string[]).includes(mail.from.id)),
    reader = rows.filter((row) => valid(row) && (row.for as string[]).includes(mail.to.id));
  const labels = new Set(rows.map((row) => row.id));
  memoryRequire(
    labels.size === rows.length && meaning.requires.every((id) => labels.has(id)),
    "mail effect identity or required meaning is missing",
  );
  // Decide before splitting writer and reader. A shared claim must never look private.
  return {
    writer: writer.map((row) => {
      if (
        reply &&
        privateReaction(row, mail) &&
        !meaning.requires.includes(row.id) &&
        !rows.some((other) => Array.isArray(other.requires) && other.requires.includes(row.id))
      )
        return { ...row, independent: true };
      return valid(row) ? { ...row, for: [mail.from.id] } : row;
    }),
    reader,
  };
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
    meetingId?: string;
  },
) {
  const { readNow, replyTo, roomContext } = options,
    baseline = options.baseline ?? { ...state };
  const before = { ...state },
    { writer, reader } = mailRows(meaning, mail, !!replyTo);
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
    ),
    candidate = { ...state };
  if (options.meetingId) writing.meetingId = options.meetingId;
  const written = requireAccepted(acceptMailContinuity(candidate, writing, at)),
    roots = written.repeatedWishes;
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
      // The reader inherits the exact terms accepted at writing.
      if (row.offer || row.accept || row.closeOffer) delete row.text;
      delete row.offer;
      delete row.accept;
      delete row.closeOffer;
      delete row.relationship;
      delete row.wishDeed;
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
  return { roots, rejected: readNow ? [...written.rejected, ...read.rejected] : written.rejected, reading };
}

export type MailExchange = {
  capture: ContinuityCapture;
  incoming: MailIdentity & { text: string; requestId: string };
  incomingMeaning: MailMeaning;
  meet?: true;
  replyText: string;
  replyMeaning: MailMeaning;
  responseDigest: string;
};
/** Incoming writing/reading and the reply's writing share one Village CAS; Player reading stays separate. */
export function acceptMailExchange(state: VillageState, exchange: MailExchange, at: string) {
  const { incoming, capture } = exchange,
    before = { ...state },
    candidate = { ...state },
    digest = memoryHash(exchange),
    writer = mailRows(exchange.incomingMeaning, incoming).writer,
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
    const reply = state.mailbox.messages[incoming.id + ":reply"];
    const stageIds = [prior.id, mailReceipt(state.seed, incoming, incoming.text, "read").id];
    if (reply) stageIds.push(mailReceipt(state.seed, reply, reply.text, "written").id);
    return stageIds.flatMap((id) => state.episodes.records.find((row) => row.id === id)?.rejectedEffects ?? []);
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
      writerKey = continuityHolderKey({ kind: "actor", ...incoming.to }),
      receipt = mailReceipt(capture.seed, incoming, incoming.text, "read"),
      ancestry = continuitySourceUnit(mailEvidence(delivered.reading.admission.episodeId, capture.seed, receipt)),
      keep = exchange.replyMeaning.keep.map((raw) => {
        const value = asRecord(raw);
        if (typeof value.replace !== "string" || !value.replace.startsWith("incoming:")) return raw;
        const root = delivered.roots.get(value.replace.slice("incoming:".length));
        memoryRequire(root, "reply cites an unaccepted incoming meaning");
        supplyRoot(replyCapture, candidate, root, before);
        return { ...value, replace: root };
      });
    replyCapture.provenance = {
      ...replyCapture.provenance,
      [writerKey]: [...new Set([...(replyCapture.provenance[writerKey] ?? []), ancestry])],
    };
    // Only the server can attach an Agenda offer. A letter becomes known
    // to the player at reading and still needs their separate confirmation.
    const proposal = state.mailbox.messages[incoming.id]?.proposal;
    let meetingId: string | undefined;
    if (
      exchange.meet &&
      proposal &&
      exchange.replyText.trim() &&
      scenePlanDestination(state, undefined, proposal.plan, new Date(at))
    ) {
      const {
        plan: { actorId, activity, time },
        place,
      } = proposal;
      memoryRequire(actorId === reply.from.id && reply.to.id === "player", "Wrong meeting correspondent");
      meetingId = "mail-meeting-" + memoryHash(incoming.id).slice(0, 16);
      keep.push({
        id: meetingId,
        // Exact player-supplied terms only. No generated text or recalled facts.
        protection: { roots: [], disposition: "clear" },
        class: "commitment",
        for: [actorId, "player"],
        source: ["letter"],
        text: [activity, place, time.date, workTime(time.startMinute) + "–" + workTime(time.endMinute)].join(" — "),
        offer: { proposer: actorId, participants: [actorId, "player"] },
      });
    }
    const replyDelivery = deliverLetter(
      candidate,
      replyCapture,
      reply,
      exchange.replyText,
      "reply-" + mailSourceHash(capture.seed, incoming, incoming.text).slice(0, 32),
      {
        ...exchange.replyMeaning,
        keep,
        ...(meetingId && { requires: [...new Set([...exchange.replyMeaning.requires, meetingId])] }),
      },
      digest,
      at,
      { readNow: false, replyTo: incoming.id, baseline: before, meetingId },
    );
    delivered.rejected = [...delivered.rejected, ...replyDelivery.rejected];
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
  try {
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
    return;
  } catch (error) {
    if (!(error instanceof MailProtectionChanged)) throw error;
  }
  state.mailbox = readMailboxState(
    {
      ...state.mailbox,
      revision: state.mailbox.revision + 1,
      messages: {
        ...state.mailbox.messages,
        [id]: { ...letter, withheld: "protection-changed" },
      },
    },
    state.seed,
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
  const digest = memoryHash([
      capture,
      mailSourceHash(capture.seed, mail, text),
      requestId,
      meaning,
      responseDigest,
      ...(roomContext ? [roomContext] : []),
    ]),
    writer = mailRows(meaning, mail).writer,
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
    ),
    prior = state.episodes.records.find((episode) => episode.id === writing.admission.episodeId);
  if (prior) {
    const reading = state.mailbox.messages[mail.id]?.reading;
    memoryRequire(
      reading && prior.responseDigest === memoryHash({ ...writing, reading }),
      "accepted autonomous letter identity reused",
    );
    return prior.rejectedEffects ?? [];
  }
  memoryRequire(
    capture.actors.every((actor) => continuityActor(state, actor.id)?.incarnation === actor.incarnation),
    "autonomous mail context actor incarnation changed",
  );
  const scope = [
    ...[...capture.actors, ...capture.references].map((actor) => ({ kind: "actor" as const, ...actor })),
    ...episodeContextRooms({ actors: capture.actors }, Object.keys(capture.provenance)),
  ];
  memoryRequire(
    capture.protection[continuityContextScopeKey(scope)] === continuityProtectionFingerprint(state.continuity, scope),
    "autonomous mail context protection changed",
  );
  const candidate = { ...state },
    result = deliverLetter(candidate, capture, mail, text, requestId, meaning, digest, at, {
      readNow: false,
      roomContext,
    });
  state.continuity = candidate.continuity;
  state.episodes = candidate.episodes;
  state.mailbox = candidate.mailbox;
  state.residentPlans = candidate.residentPlans;
  state.villagers = candidate.villagers;
  return result.rejected;
}
