import { readSavedBackgroundStep } from "../../adapters/operations/background-context.js";
import { completionFailure, WorkFailureError } from "../../domain/rules/work-failure.js";
import { relationshipPlayView, PLAY_RELATIONSHIP_RULE } from "../../domain/rules/authored-relationships.js";
import { z } from "zod";
import { scenePlan } from "../../domain/decoding/agenda-codec.js";
import { mailPlanningOptions, scenePlanDestination } from "../../domain/rules/agenda-overview.js";
import type { CapabilityLanguageModelMessage } from "@marinara-engine/shared";
import type { MailboxView, PersonalLetter } from "../../../shared/contracts/mailbox.js";
import type { Handler } from "../../domain/models/background-model.js";
import type { PersonalMailInput, PersonalMailResult } from "../../domain/models/social-mail.js";
import { readPersonalMailInput } from "../../domain/decoding/mailbox-codec.js";
import { readEffectiveVillagerCard } from "../../adapters/engine/catalog.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import { continuityActor } from "../../domain/rules/continuity-actors.js";
import { continuityProtectionFingerprint } from "../../domain/rules/continuity.js";
import { captureContinuityContext, continuityContextScopeKey } from "../../domain/rules/continuity-context.js";
import { episodeContextRooms } from "../../domain/rules/episode-sources.js";
import { acceptMailExchange, readDeliveredLetter } from "../../domain/rules/mail-delivery.js";
import { mailSourceHash } from "../../domain/rules/mail-evidence.js";
import { queueMailboxLetter } from "../../domain/rules/social-mail.js";
import {
  createMailboxPresentation,
  readMailboxQuery,
  mailboxLetterIdentity,
  mailboxThreadId,
} from "../../domain/rules/mailbox-view.js";
import { villageWorldScope } from "../../domain/rules/village-identity.js";
import { startingHistoryReady } from "../../domain/rules/starting-history.js";
import { venueCardProfile } from "../../domain/rules/venue-writing.js";
import { villageCurrentSetting } from "../../domain/rules/prompt-preset.js";
import { readPlayerIdentity } from "../../domain/rules/village-projections.js";
import { PERSONAL_LETTER_INSTRUCTION } from "../../domain/rules/personal-letter.js";
import { readModelJsonObject } from "../../domain/rules/json-reply.js";
import { badRequest, conflict } from "../../domain/rules/errors.js";
import {
  OBSERVED_MEMORY_DIRECTION,
  RELATIONSHIP_DIRECTION,
  RELATIONSHIP_KEEP,
} from "../../domain/rules/narration-contract.js";
import { memoryHash, memoryRequire } from "../../domain/rules/memory-integrity.js";
import { applyVisitPreference, findCardCharacter, knownCardCharacters } from "../../domain/rules/visitors.js";

export interface SocialMailPorts {
  rankRecall?: ReturnType<typeof import("../../adapters/models/local-recall.js").createLocalRecall>;
  withWork: typeof import("../../adapters/storage/repair-gate.js").withRepairWork;
  readVillageSnapshot: typeof import("../world/village-store.js").readVillageSnapshot;
  withVillageSceneAcceptance: typeof import("../world/village-store.js").withVillageSceneAcceptance;
  mutateVillageState: typeof import("../world/village-store.js").mutateVillageState;
  queueBackgroundJob: typeof import("../../jobs/background-work.js").queueBackgroundJob;
  retryBackgroundJob: typeof import("../../jobs/background-work.js").retryBackgroundJob;
  backgroundWorkSummaries: typeof import("../../jobs/background-work.js").backgroundWorkSummaries;
  villagesLanguageModels: typeof import("../../adapters/models/language-models.js").villagesLanguageModels;
  villagesConnectionIdFor: typeof import("../settings/connections.js").villagesConnectionIdFor;
  completeWithRoom: typeof import("../generation/model-requests.js").completeWithRoom;
}
const scopeId = z.string().regex(/^[a-f0-9]{64}$/),
  meaning = z
    .object({
      keep: z.array(z.unknown()).max(32).optional(),
      requires: z.array(z.string().min(1).max(48)).max(48).optional(),
    })
    .strict(),
  replySchema = z
    .object({
      incoming: meaning.optional(),
      reply: meaning
        .extend({ meet: z.boolean().optional(), text: z.string().max(2000), visitPreference: z.unknown().optional() })
        .strict(),
      replyVisitPreference: z.unknown().optional(),
    })
    .strict(),
  resultSchema = z
    .object({
      replyText: z.string().max(2000),
      meet: z.literal(true).optional(),
      incomingMeaning: meaning.required(),
      replyMeaning: meaning.required(),
      responseDigest: scopeId,
      visitPreference: z.unknown().optional(), // A saved GM response cannot set the player preference.
    })
    .strict();
const MAIL_DIRECTION =
  'You are the GM of Villages correspondence. Portray the complete authored resident faithfully. Return one JSON object. Start with {"reply":{"text":"the letter"}}. Optional keep and requires arrays belong inside reply or its sibling incoming. Only if an available proposal is accepted, put meet inside reply alongside text. A natural decision not to reply uses empty text. Letters establish what their authors wrote, never verified meetings, physical work, access grants or native operations. Preserve refusal and resident initiative. Private GM chronology and entries marked for Player or other people never become this resident\'s knowledge. Only explicit sources/individual perceptions establish knowledge; formerActors are earlier identities, never replacements. Omitted history never proves absence. ' +
  PERSONAL_LETTER_INSTRUCTION +
  ' Keep reply.text under 2,000 characters. A few lines usually suffice. For an ordinary reply use {"reply":{"text":"…"}}. Omit notes unless something lasting changed. Keep informal invitations tentative. Only an attached proposal can open appointment confirmation. Never accept an offer without a supplied replace ID. ' +
  RELATIONSHIP_DIRECTION +
  " " +
  RELATIONSHIP_KEEP +
  ' For a lasting change in how the reader sees the player, use incoming.keep with only that reader in for and source:["letter"]. Omit reactions that merely restate the letter. For an optional private impression independent of the reply, use independent:true. ' +
  " A Wish may be fulfilled only when this act of writing or reading itself meets the whole aim. Cite the current letter. A claim about a deed never completes the deed. Leave shared work, attendance and unconfirmed agreements open. " +
  ' Meaningful lasting developments use the common keep schema: {id?,for:[actor IDs],text?,source:["letter"|"self"|supplied h:N],replace?,class?:"experience|information|perspective|desire|motivation|commitment|open-matter",owner?,about?:[actor IDs],parent?,facet?:"reason|attention|approach|connection|stance|expectation|concern|boundary",current?,retire?:"fulfilled|withdrawn|ended"|null,offer?:{proposer,participants:[actor IDs]},accept?:actor ID,closeOffer?:{by,reason:"refused|withdrawn"},protection?:{roots:[supplied IDs],disposition:"clear|conflict|uncertain"},requires?:[effect IDs],independent?:true}. Labels are unique ASCII identifiers up to48 characters. When needed, text holds complete meaning and terms, max2400 UTF-8 bytes. Desires, motives, perspectives and unilateral commitments belong to owner, initially among for. for lists actual knowers; learning another person\'s wish never makes it yours. Meaningful shared writing uses one keep for writer and reader. Reader learning happens only at reading. letter means the current corresponding incoming/reply text. self can establish only that portrayed non-player writer/reader\'s own private state, never Player decisions or another person\'s knowledge. Residents may offer, accept, refuse or withdraw through their actual written words. Letters cannot commit the player. Include the deciding resident among for; silence/politeness is not consent. An unchanged valid offer can be accepted later; qualifications require a new offer. Reply replace:"incoming:<keep label>" refers only to an accepted meaning from this same incoming letter. Otherwise replace only a supplied entry. Keep complete terms once; omit keep text when inheriting unchanged terms. Screen all consequential keeps against supplied protections; only clear may proceed. Never restore forgotten meaning or bypass corrections through paraphrase, self or an old letter. List every keep required by asserted successful fiction in the corresponding requires; only genuinely independent optional effects may use independent:true. Never promise lasting retention without its keep. Ordinary correspondence needs no keep. ' +
  OBSERVED_MEMORY_DIRECTION;

// A quoted phrase inside a letter can arrive without its two escapes. Only touch
// prose in the leading reply.text string. Never cross a JSON member boundary,
// change another field, or combine this repair with any other syntax repair.
function letterObject(answer: Awaited<ReturnType<SocialMailPorts["completeWithRoom"]>>) {
  const parsed = readModelJsonObject(answer);
  if (parsed.jsonIssue !== "invalid_syntax" || !["stop", "end_turn"].includes(answer.finishReason ?? ""))
    return parsed.value;
  const content = answer.content ?? "";
  const quoted =
    /^(\s*\{\s*"reply"\s*:\s*\{\s*"text"\s*:\s*"(?:[^"\\]|\\.)*\s)"([^"\\{}\[\]:,]+)"(?=\s[^\s,}\]:](?:[^"\\]|\\.)*"\s*[,}])/u;
  const repaired = content.replace(quoted, '$1\\"$2\\"');
  return repaired === content ? null : readModelJsonObject({ content: repaired }).value;
}

function parseReply(
  answer: Awaited<ReturnType<SocialMailPorts["completeWithRoom"]>>,
  limit?: number,
): PersonalMailResult {
  const failure = completionFailure(answer, "personal-mail", limit);
  if (failure) throw new WorkFailureError(failure);
  const decoded = letterObject(answer);
  const parsed = replySchema.safeParse(decoded);
  if (!parsed.success)
    throw new WorkFailureError({
      cause: decoded ? "invalid_reply" : "invalid_json",
      stage: "personal-mail",
      message: "The saved letter reply has an invalid format.",
    });
  const raw = parsed.data;
  return {
    replyText: raw.reply.text,
    ...(raw.reply.meet && raw.reply.text.trim() && { meet: true as const }),
    incomingMeaning: { keep: raw.incoming?.keep ?? [], requires: raw.incoming?.requires ?? [] },
    replyMeaning: { keep: raw.reply.keep ?? [], requires: raw.reply.requires ?? [] },
    responseDigest: memoryHash(raw),
  };
}

/** The existing background job saves the one GM response before this service applies its native candidate. */
export function createSocialMail(ports: SocialMailPorts) {
  const assertScope = (state: Parameters<typeof villageWorldScope>[0], scope: string) => {
    if (villageWorldScope(state) !== scopeId.parse(scope))
      throw conflict("The Village changed. Open its Mailbox again.");
  };
  const now = (state: Pick<Awaited<ReturnType<SocialMailPorts["readVillageSnapshot"]>>, "clock">) =>
    villageNow(state.clock?.advanceMs ?? 0).toISOString();
  async function presentation(scope?: string) {
    const state = await ports.readVillageSnapshot({ memories: true });
    if (scope) assertScope(state, scope);
    return createMailboxPresentation(state, state.mailbox, await ports.backgroundWorkSummaries());
  }
  async function readMailbox(value: unknown = {}): Promise<MailboxView> {
    const query = readMailboxQuery(value);
    return (await presentation(query.scope)).mailbox(query);
  }
  async function getLetter(threadId: string, messageId: string, scope: string, token: string): Promise<PersonalLetter> {
    const state = await ports.readVillageSnapshot({ memories: true });
    assertScope(state, scope);
    const letter = createMailboxPresentation(state, state.mailbox, await ports.backgroundWorkSummaries()).letter(
      threadId,
      messageId,
      new Date(now(state)),
    );
    if (letter.message.token !== scopeId.parse(token)) throw conflict("The letter changed. Choose it again.");
    return letter;
  }
  function mutation(state: Awaited<ReturnType<SocialMailPorts["readVillageSnapshot"]>>, messageId: string) {
    const message = state.mailbox.messages[messageId];
    if (!message) throw conflict("The saved letter is no longer in this Village.");
    const threadId = mailboxThreadId(message.from.id === "player" ? message.to.id : message.from.id);
    return {
      scope: villageWorldScope(state),
      threadId,
      messageId,
      token: mailboxLetterIdentity(state, state.mailbox, threadId, message),
    };
  }
  async function makeInput(
    state: Awaited<ReturnType<SocialMailPorts["readVillageSnapshot"]>>,
    messageId: string,
  ): Promise<PersonalMailInput> {
    const message = state.mailbox.messages[messageId],
      resident = findCardCharacter(state, message.to.id);
    if (
      !resident ||
      resident.incarnation !== message.to.incarnation ||
      ("visitsEnabled" in resident && !resident.firstMetAt)
    )
      throw conflict("The original correspondent changed. The saved letter is retained.");
    const play = relationshipPlayView(state);
    const player = readPlayerIdentity(play);
    const at = now(state);
    const buildCapture = (recall?: import("../../domain/rules/recall-priority.js").RecallPriority) =>
      captureContinuityContext(state, ["player", resident.characterId], message.text, at, "correspondence", recall);
    const capture = ports.rankRecall ? await ports.rankRecall(message.text, buildCapture) : buildCapture();
    const canMeet = message.proposal && scenePlanDestination(state, undefined, message.proposal.plan, new Date(at));
    return readPersonalMailInput({
      ...(canMeet && { canMeet: true }),
      seed: state.seed,
      setupAt: state.setupAt,
      residentId: resident.characterId,
      incarnation: resident.incarnation,
      residentName: resident.cardSnapshot.name,
      ...("visitsEnabled" in resident ? { visitor: resident.visitsRevision } : {}),
      incoming: {
        id: message.id,
        at: message.at,
        from: message.from,
        to: message.to,
        text: message.text,
        requestId: message.requestId,
        ...(message.visitRequest ? { visitRequest: message.visitRequest } : {}),
        ...(message.proposal && { proposal: message.proposal }),
      },
      capture,
      identity:
        venueCardProfile(readEffectiveVillagerCard(findCardCharacter(play, resident.characterId)!), player.name) +
        (message.proposal
          ? canMeet
            ? '\nThe attached time and place are available. Only if your reply agrees to those exact terms, set reply.meet inside the reply, as in {"reply":{"text":"your answer","meet":true}}. Leave booking to the player. No meeting note needed.'
            : "\nYou cannot meet as proposed. Decline in your own voice. Do not invent a conflict or promise another slot."
          : "") +
        "\n\n" +
        JSON.stringify({ setting: villageCurrentSetting(play), player }) +
        (play !== state ? "\n" + PLAY_RELATIONSHIP_RULE : ""),
    });
  }
  async function admit(state: Awaited<ReturnType<SocialMailPorts["readVillageSnapshot"]>>, messageId: string) {
    try {
      const input = await makeInput(state, messageId);
      await ports.queueBackgroundJob({
        kind: "personal-mail",
        seed: input.seed,
        subjectId: messageId,
        finite: true,
        label: "Personal reply",
        revision: mailSourceHash(input.seed, input.incoming, input.incoming.text),
        input,
      });
    } catch (error) {
      await ports.mutateVillageState(
        (current) => {
          if (current.seed !== state.seed || current.setupAt !== state.setupAt) return;
          const message = current.mailbox.messages[messageId];
          if (message?.status !== "pending") return;
          current.mailbox = {
            ...current.mailbox,
            revision: current.mailbox.revision + 1,
            messages: {
              ...current.mailbox.messages,
              [messageId]: { ...message, admissionFailed: true, error: "Letter processing could not start." },
            },
          };
        },
        { memories: true },
      );
      throw error;
    }
  }
  async function send(value: unknown, threadId?: string) {
    const parsed = z
      .object({
        scope: scopeId,
        residentId: z.string().min(1).max(160),
        requestId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
        text: z.string().min(1).max(4000),
        visitRequest: z.enum(["invite", "space"]).optional(),
        plan: scenePlan.optional(),
      })
      .strict()
      .safeParse(value);
    if (!parsed.success) throw badRequest("Villages couldn't read this letter.");
    const input = parsed.data;
    const messageId = mailboxThreadId(input.residentId) + ":" + input.requestId;
    if (threadId && threadId !== mailboxThreadId(input.residentId))
      throw badRequest("The recipient does not match this thread.");
    const state = await ports.mutateVillageState(
      (state) => {
        assertScope(state, input.scope);
        const prior = state.mailbox.messages[messageId];
        if (prior) {
          if (
            prior.from.id !== "player" ||
            prior.to.id !== input.residentId ||
            prior.requestId !== input.requestId ||
            prior.text !== input.text ||
            prior.visitRequest !== input.visitRequest ||
            memoryHash(prior.proposal?.plan ?? null) !== memoryHash(input.plan ?? null)
          )
            throw conflict("This request ID already belongs to a different letter.");
          if (prior.status === "cancelled")
            throw conflict("You stopped this delivery. Send again to post a new letter.", "MAIL_STOPPED");
          return;
        }
        if (!startingHistoryReady(state, new Set([input.residentId])))
          throw conflict("Starting history needs preparation before correspondence.");
        const from = continuityActor(state, "player"),
          to = continuityActor(state, input.residentId);
        if (!from || !to || !knownCardCharacters(state).some((person) => person.characterId === input.residentId))
          throw badRequest("Choose someone you've met.");
        if (threadId && threadId !== mailboxThreadId(to.id))
          throw badRequest("The recipient does not match this thread.");
        const visitor = state.visitors?.find(
          (person) => person.characterId === to.id && person.incarnation === to.incarnation,
        );
        if (input.visitRequest && !(visitor?.firstMetAt && visitor.visitsEnabled))
          throw conflict("Visit preferences are unavailable for this correspondent.");
        const at = now(state);
        let proposal;
        if (input.plan) {
          if (visitor || input.plan.actorId !== to.id) throw badRequest("Choose the letter’s resident.");
          const options = mailPlanningOptions(state, to.id, new Date(at));
          const venue = options.places.find((v) => v.id === input.plan!.time.venueId);
          const zone = venue?.zones.find((z) => z.id === input.plan!.time.zoneId);
          if (!venue || !zone || input.plan.time.date < options.today)
            throw conflict("Choose a current meeting place and time.", "MAIL_PLAN_CHANGED");
          proposal = { plan: input.plan, place: venue.name + ", " + zone.name };
        }
        state.mailbox = queueMailboxLetter(
          state.mailbox,
          state.seed,
          { id: messageId, at, from, to },
          input.requestId,
          input.text,
          input.visitRequest,
          proposal,
        );
        if (input.visitRequest && visitor) applyVisitPreference(visitor, input.visitRequest, { id: messageId, at }, at);
      },
      { memories: true },
    );
    if (state.mailbox.messages[messageId].status === "pending") await admit(state, messageId);
    const latest = await ports.readVillageSnapshot({ memories: true });
    assertScope(latest, input.scope);
    return mutation(latest, messageId);
  }
  async function readLetter(threadId: string, messageId: string, scope: string, token: string) {
    const state = await ports.mutateVillageState(
      (state) => {
        assertScope(state, scope);
        const message = state.mailbox.messages[messageId];
        if (!message || message.to.id !== "player" || mailboxThreadId(message.from.id) !== threadId)
          throw badRequest("That letter is unavailable.");
        if (mailboxLetterIdentity(state, state.mailbox, threadId, message) !== scopeId.parse(token))
          throw conflict("The letter changed. Choose it again.");
        readDeliveredLetter(state, messageId, now(state));
      },
      { memories: true },
    );
    return mutation(state, messageId);
  }
  async function retry(
    threadId: string,
    messageId: string,
    requestId: string,
    scope: string,
    token: string,
    cancel?: string,
  ) {
    z.string()
      .regex(/^[a-zA-Z0-9_-]{1,200}$/)
      .parse(requestId);
    const state = await ports.readVillageSnapshot({ memories: true });
    assertScope(state, scope);
    const message = state.mailbox.messages[messageId];
    if (!message || message.status !== "pending" || mailboxThreadId(message.to.id) !== threadId)
      throw conflict("This letter has no pending processing to retry.");
    if (mailboxLetterIdentity(state, state.mailbox, threadId, message) !== scopeId.parse(token))
      throw conflict("The saved letter changed. Refresh its status.");
    const jobs = (await ports.backgroundWorkSummaries())
        .filter((job) => job.kind === "personal-mail" && job.subjectId === messageId)
        .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")),
      job = jobs.find((job) => ["queued", "running", "paused"].includes(job.status)) ?? jobs[0];
    if (job && ["queued", "running", "paused"].includes(job.status))
      throw conflict("This letter is already being processed.");
    if (cancel) {
      const current = createMailboxPresentation(state, state.mailbox, jobs).letter(threadId, messageId);
      if (!current.stopToken || current.stopToken !== cancel)
        throw conflict("Letter processing changed. Check Sent again.");
      const saved = await ports.mutateVillageState(
        (world) => {
          assertScope(world, scope);
          const row = world.mailbox.messages[messageId];
          if (!row || row.status !== "pending" || mailboxLetterIdentity(world, world.mailbox, threadId, row) !== token)
            throw conflict("The letter changed. Check Sent again.");
          const { admissionFailed: _failed, ...prior } = row;
          world.mailbox = {
            ...world.mailbox,
            revision: world.mailbox.revision + 1,
            messages: { ...world.mailbox.messages, [messageId]: { ...prior, status: "cancelled" } },
          };
        },
        { memories: true },
      );
      return mutation(saved, messageId);
    }
    if (job && ["failed", "interrupted"].includes(job.status))
      await ports.retryBackgroundJob(job.id, job.attempt, requestId, job.instanceId);
    else if (!job && message.admissionFailed) await admit(state, messageId);
    else throw conflict("This letter has no failed processing to retry.");
    return mutation(state, messageId);
  }
  const handler: Handler = {
    authority: "raw",
    generate: async (raw) => {
      const input = readPersonalMailInput(raw);
      const checkpointId = "personal-mail:gm:" + mailSourceHash(input.seed, input.incoming, input.incoming.text);
      const stored = readSavedBackgroundStep(checkpointId);
      if (stored) return parseReply(stored.response, stored.requestedOutputTokens);
      const model = await ports
          .villagesLanguageModels()
          .resolveForRequest({ connectionId: await ports.villagesConnectionIdFor("narration") }),
        messages: CapabilityLanguageModelMessage[] = [
          {
            role: "system",
            content:
              MAIL_DIRECTION +
              "\n\n" +
              input.identity +
              (input.incoming.visitRequest
                ? "\nThe player selected a visit preference when sending this letter. Respond in the visitor’s own voice to their message and selection. An invitation increases the chance of a visit within three days. A request for space pauses arrivals for seven days. No fixed arrival is promised."
                : ""),
          },
          {
            role: "user",
            content: JSON.stringify({
              incoming: input.incoming,
              at: input.capture.at,
              context: {
                ...input.capture.prompt,
                protections: input.capture.prompt.protections.map(({ id, for: holder, forgotten }) => ({
                  id,
                  for: holder,
                  forgotten,
                })),
              },
            }),
          },
        ],
        output = Math.min(4096, model.maxOutputTokens ?? 4096);
      const fit = () => {
        const fitted = model.fitContext(messages, { maxTokens: output });
        if (
          fitted.trimmed ||
          JSON.stringify(fitted.messages) !== JSON.stringify(messages) ||
          (fitted.maxTokens ?? output) < 1024
        )
          throw new Error("Required personal mail context does not fit. No request was made.");
        return Math.min(output, fitted.maxTokens ?? output);
      };
      const limit = fit();
      const answer = await ports.completeWithRoom(model, messages, limit, {
        responseFormat: { type: "json_object" },
        checkpointId,
        beforeBackgroundDispatch: async () => fit(),
        debugMode: false,
        temperature: 0.7,
        usagePurpose: "background",
      });
      return parseReply(answer, limit);
    },
    valid: (state, raw) => {
      const input = readPersonalMailInput(raw);
      if (state.seed !== input.seed || state.setupAt !== input.setupAt) return false;
      const source = state.mailbox.messages[input.incoming.id];
      memoryRequire(
        source &&
          memoryHash(source.proposal ?? null) === memoryHash(input.incoming.proposal ?? null) &&
          source.text === input.incoming.text &&
          source.visitRequest === input.incoming.visitRequest &&
          memoryHash([source.id, source.at, source.from, source.to, source.requestId]) ===
            memoryHash([
              input.incoming.id,
              input.incoming.at,
              input.incoming.from,
              input.incoming.to,
              input.incoming.requestId,
            ]),
        "saved mail source changed",
      );
      if (source.status === "delivered") return true;
      if (source.status !== "pending" || continuityActor(state, input.residentId)?.incarnation !== input.incarnation)
        throw conflict("The original correspondent changed. The saved source and response are retained.");
      const scope = [
          ...[input.incoming.from, input.incoming.to, ...input.capture.references].map((party) => ({
            kind: "actor" as const,
            ...party,
          })),
          ...episodeContextRooms({ actors: input.capture.actors }, Object.keys(input.capture.provenance)),
        ],
        expected = input.capture.protection[continuityContextScopeKey(scope)];
      if (expected !== continuityProtectionFingerprint(state.continuity, scope))
        throw conflict("Mail continuity protection changed. The saved work is retained.");
      return true;
    },
    apply: (state, raw, savedResult: unknown) => {
      const input = readPersonalMailInput(raw),
        result = resultSchema.parse(savedResult) as PersonalMailResult;
      acceptMailExchange(
        state,
        {
          capture: input.capture,
          incoming: input.incoming,
          incomingMeaning: result.incomingMeaning,
          replyMeaning: result.replyMeaning,
          replyText: result.replyText,
          ...(result.meet &&
            input.canMeet &&
            input.incoming.proposal && {
              meet: true as const,
            }),
          responseDigest: result.responseDigest,
        },
        now(state),
      );
    },
    recoverSavedResult: (raw, steps) => {
      const input = readPersonalMailInput(raw),
        key = "personal-mail:gm:" + mailSourceHash(input.seed, input.incoming, input.incoming.text),
        step = steps.find((step) => step.key === key && step.status === "completed" && step.response);
      return step?.response
        ? parseReply(
            step.response,
            step.timing?.requestedOutputTokens ?? step.responseDiagnostics?.requestedOutputTokens,
          )
        : undefined;
    },
  };
  const owned =
    <A extends unknown[], R>(work: (...args: A) => Promise<R>) =>
    (...args: A) =>
      ports.withWork(() => work(...args));
  const command = <A extends unknown[], R>(work: (...args: A) => Promise<R>) =>
    owned((...args: A) => ports.withVillageSceneAcceptance(() => work(...args), { memories: true }));
  return {
    handler,
    readMailbox: owned(readMailbox),
    getLetter: owned(getLetter),
    send: command(send),
    readLetter: command(readLetter),
    retry: command(retry),
  };
}
export type SocialMailService = ReturnType<typeof createSocialMail>;
