import {
  allowsProposalAnswer,
  matchesProposalEffect,
  proposalEffect,
  type ProposalAnswer,
} from "./scene-pending-proposals.js";
import { readScenePassage } from "./scene-passage.js";
import { encounterBeats } from "../models/scene-model.js";
import { asRecord } from "./coerce.js";
import {
  sceneInputComposition,
  sceneDraftSpeech,
  sceneDraftParts,
  sceneApproachRanges,
} from "../../../shared/helpers/scene-composer.js";
import { agendaEvidence, agendaWindow } from "../decoding/agenda-codec.js";
import { venueWorkSchema, workTime } from "../../../shared/helpers/venue-work.js";
import { mapNpcReferences } from "./npc-participation.js";
import { npcNameKey } from "./npc-index.js";
import {
  MAX_NARRATION_SEGMENTS,
  NARRATION_SEGMENT_CHARACTERS,
  readNarrationReply,
  isSceneDecisionKeep,
  knownSceneKeepClass,
} from "./narration-contract.js";
import { nativeCommand } from "./narration-command-contract.js";
import { INVITATION_OUTCOMES, sceneWriterParts, singleSpeakerWords, writerObjectText } from "./scene-writer-beats.js";
import { parseSceneObject } from "./scene-json-syntax.js";
import { nestedSceneEnvelope, isSceneQualifier, sceneQualifier, sceneReplyLines } from "./scene-reply-lines.js";
import { MODEL_JSON_MAX_CHARACTERS, modelJsonWithinBounds } from "./json-reply.js";
import { bindSceneSourcePositions } from "./narration-sources.js";
import { isPlayerVisitInvitation, numberedVisitCommand } from "./scene-visit-speech.js";
import type { NarrationReadset } from "../models/narration-model.js";
import type { SceneReplyIssue } from "../../../shared/contracts/scene-failure-diagnostic.js";
import { contactNeighbors, contactPosition } from "./venue-contact.js";
import { MARI_FAREWELL_BEAT, PROFESSOR_MARI_ID } from "./visitor-introduction.js";

const effectLabel = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/u;
const isEffectLabel = (value: unknown): value is string =>
  typeof value === "string" && value !== "self" && effectLabel.test(value);
const controlPrefix = /^\s*!?\s*(keep|command|visit|cue)(?:[\s:\]]|$)/iu;
const actionPrefix = /^\s*!?\s*action(?=[ \t]+[+-]?\d)/iu;
const namedActionPrefix = /^\s*!?\s*(?:grant-entry|follow|action)(?=[\s:\]]|$)/iu;
const numberedDecision =
  /^(action|grant-entry|follow)[ \t]+([1-9]\d*)(?:[ \t]+(escort|gesture|escort gesture|trespass))?$/iu;
const unmarkedQuotation = /["“”«»「」『』‘]|(?:^|[^\p{L}\p{N}])'\S/u;
const quotedSpeakerHeader = /^([^:\r\n]{1,100}):\s*(["“].*["”])$/u;
const namedSpeakerHeader = /^([^:\r\n]{1,100}):[ \t]+(\S.*)$/u;
const quotedInlineAside = /^("[^"]+"|“[^“”]+”)[ \t]+\[aside\](?:[ \t]*[:：])?[ \t]+("[^"]+"|“[^“”]+”)$/u;
const trailingAside = /^(.*["”])[ \t]+\[aside\][ \t]*(?:[:：][ \t]*)?("[^"“”]+"|“[^"“”]+”)$/u;
type Passage = { speech: boolean; text: string; aside?: true };
function quotedPassages(text: string) {
  if (quotedInlineAside.test(text)) return;
  // A complete quoted utterance next to a complete trailing or leading sentence
  // can also be testimony. The GM must disambiguate before it becomes evidence.
  if (
    /^(?:"[^"“”]+[.!?…]"|“[^"“”]+[.!?…]”)\s+[^"“”]+[.!?…]$/u.test(text) ||
    /^[^"“”]+[.!?…]\s+(?:"[^"“”]+[.!?…]"|“[^"“”]+[.!?…]”)$/u.test(text)
  )
    return null;
  if (!/^["“]/u.test(text) || !/["”]$/u.test(text)) return;
  const parts: Passage[] = [];
  let end = 0;
  for (const match of text.matchAll(/"[^"“”\n]+"|“[^"“”\n]+”/gu)) {
    // Only recover complete, separately punctuated passages. A quoted name or a
    // reported fragment inside the resident's own sentence remains their words.
    if (!/[.!?…]["”]$/u.test(match[0]) || /\s/u.test(match[0][1])) return;
    const gap = text.slice(end, match.index);
    if (end) {
      if (!/^\s+[^"“”\[\]]+[.!?…]\s+$/u.test(gap)) return;
      parts.push({ speech: false, text: gap.trim() });
    } else if (gap) return;
    parts.push({ speech: true, text: match[0] });
    end = match.index + match[0].length;
  }
  if (end === text.length && parts.length >= 3) return parts;
}
const privateNpcHandle = /\[((?:npc|new):[A-Za-z0-9_.:-]+)\]/gu;

// A decoded spoken part is public prose. Protocol handles and new record boundaries are never dialogue.
function publicSpokenPart(text: string) {
  return (
    !!text.trim() && !/[\r\n\u2028\u2029]/u.test(text) && !text.match(privateNpcHandle) && !nestedSceneEnvelope(text)
  );
}

type ActorPart = { kind: "words" | "visible" | "private"; text: string };

function actorParts(record: Record<string, unknown>): ActorPart[] | undefined {
  if (!Array.isArray(record.parts) || !record.parts.length) return;
  const parts: ActorPart[] = [];
  for (const part of record.parts) {
    const entries = Object.entries(asRecord(part));
    if (entries.length !== 1) return;
    const [[kind, text]] = entries;
    if (
      (kind !== "words" && kind !== "visible" && kind !== "private") ||
      typeof text !== "string" ||
      text.length > NARRATION_SEGMENT_CHARACTERS ||
      !publicSpokenPart(text)
    )
      return;
    parts.push({ kind, text });
  }
  return parts;
}

const npcHandle = /^(?:npc|new):[A-Za-z0-9_.:-]+$/u;
const agendaTerms = agendaEvidence.omit({ actorId: true, kind: true, available: true });
type Beat = { id: string; kind: "narration" | "dialogue"; text: string; requires: string[] } & Record<string, unknown>;

function plainNarration(
  content: string,
  mode: "strict" | "relaxed" | "marked" = "strict",
  speakerOrControl: (label: string) => boolean = () => false,
): { narration?: Beat[]; issue?: SceneReplyIssue } {
  // A damaged control or JSON reply cannot fall back to prose.
  const normalized = content.normalize("NFKC").replace(/\p{Cf}/gu, "");
  const relaxed = mode === "relaxed";
  const structured = relaxed ? /^\s*[\[<]|[{}]|\[\s*["'\[“‘]|\x60\x60\x60/mu : /[\[\]{}<>\x60]/u;
  if (structured.test(normalized)) return { issue: "structured_reply" };
  const paragraphs: string[] = [];
  for (const paragraph of content.trim().split(/\r?\n(?:[^\S\r\n]*\r?\n)+/u)) {
    const text = paragraph.trim();
    // Keep clear narration before an unverified speech paragraph. Its entire tail stays hidden.
    const visibleText = text
      .normalize("NFKC")
      .replace(/\p{Cf}/gu, "")
      .trimStart();
    if ((mode !== "marked" && quotedSpeakerHeader.test(visibleText)) || /^["“'‘]/u.test(visibleText)) {
      if (!paragraphs.length) return { issue: "structured_reply" };
      break;
    }
    if (
      visibleText.split(/\r?\n/u).some((line) => {
        const syntax = line
          .replace(/^(?:[-+*]|\d+[.)])\s+/u, "")
          .replace(/[*_~]/gu, "")
          .trim();
        return (
          /^[#"“'‘]/u.test(syntax) ||
          (relaxed &&
            (/^[\[<{]|^\x60\x60\x60/u.test(syntax) ||
              /\[[^\]\r\n]+\][ \t]*[:：]/u.test(syntax) ||
              [...syntax.matchAll(/\[([^\]\r\n]+)\]/gu)].some(
                (match) => speakerOrControl(match[1]) || isSceneQualifier(match[1].trim()),
              ))) ||
          (mode === "strict"
            ? /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'’()-]{0,55}:/u.test(syntax.replace(/(?<=\d):(?=\d)/gu, " "))
            : syntax.includes(":") && speakerOrControl(syntax.slice(0, syntax.indexOf(":")).trim()))
        );
      })
    )
      return { issue: "structured_reply" };
    if (/\p{L}/u.test(text)) paragraphs.push(text);
  }
  if (
    paragraphs.length > MAX_NARRATION_SEGMENTS ||
    paragraphs.some((text) => text.length > NARRATION_SEGMENT_CHARACTERS)
  )
    return { issue: "reply_limits" };
  if (!paragraphs.length) return {};
  return {
    narration: paragraphs.map((text, index) => ({ id: "beat-" + (index + 1), kind: "narration", text, requires: [] })),
  };
}

export function sceneSpeakerDirectory(
  scene: NarrationReadset["source"]["scene"],
  names: NarrationReadset["npcSpeakerNames"],
  candidates: readonly Pick<NarrationReadset["npcCandidates"][number], "npc">[],
  labels: NarrationReadset["npcSpeakerLabels"] = {},
  aliasKey: (s: string) => string = npcNameKey,
  requireUniqueIdentity = true,
) {
  const speakers = new Set(scene.contactGeneration?.actorIds ?? scene.activeIds);
  const aliases = new Map<string, { id: string; name?: string; identity: string }>();
  const ambiguous = new Set<string>();
  // An unavailable person's full name can shadow a shorthand without authorizing them to speak.
  const identities = [
    ...scene.participants.map((p) => [p.characterId, p.name]),
    ...(scene.sceneAttendance?.occupants ?? []).map((p) => [p.characterId, p.name]),
    ...Object.entries(names ?? {}),
    ...Object.entries(labels),
    ...candidates.flatMap(({ npc }) => [
      [npc.id, npc.name],
      [npc.id, npc.label],
    ]),
  ];
  const capturedIdentities = new Map<string, Set<string>>();
  for (const [id, label] of identities) {
    for (const value of [id, label]) {
      const key = aliasKey(value);
      const owners = capturedIdentities.get(key) ?? new Set<string>();
      owners.add(id);
      capturedIdentities.set(key, owners);
    }
  }
  const belongsOnlyTo = (value: string, id: string) => {
    const owners = capturedIdentities.get(aliasKey(value));
    return !owners || (owners.size === 1 && owners.has(id));
  };
  const addAlias = (label: string, id: string, name?: string, identity = id) => {
    const key = aliasKey(label);
    const previous = aliases.get(key);
    if (!key || (previous && previous.id !== id)) ambiguous.add(key);
    else if (!previous || name) aliases.set(key, { id, name, identity });
  };
  for (const { characterId, name } of scene.participants) {
    if (!speakers.has(characterId)) continue;
    addAlias(name, characterId);
    const publicLabel = labels[characterId];
    if (publicLabel) addAlias(publicLabel, characterId);
    const npcName = names?.[characterId];
    if (npcName) addAlias(npcName, characterId, npcName);
  }
  const resolveAlias = (alias: string) => {
    const key = aliasKey(alias);
    const match = aliases.get(key);
    return match && !ambiguous.has(key) && (!requireUniqueIdentity || belongsOnlyTo(alias, match.identity))
      ? match
      : undefined;
  };
  function shortCaption(label: string) {
    if (!/^[\p{L}][\p{L}\p{M}'’-]*$/u.test(label)) return undefined;
    const owners = new Set(
      identities.filter(([, name]) => aliasKey(name.trim().split(/\s+/u)[0]) === aliasKey(label)).map(([id]) => id),
    );
    const [id] = owners;
    return owners.size === 1 &&
      speakers.has(id) &&
      belongsOnlyTo(label, id) &&
      !labels[id] &&
      scene.participants.some(
        (person) => person.characterId === id && aliasKey(person.name.trim().split(/\s+/u)[0]) === aliasKey(label),
      )
      ? id
      : undefined;
  }
  const preferred = (id: string, display: string | undefined) => {
    if (
      !display ||
      display.length >= id.length ||
      !/^[\p{L}][\p{L}\p{M}'’ -]*$/u.test(display) ||
      controlPrefix.test(display) ||
      namedActionPrefix.test(display) ||
      (labels[id] === display && /^(?:move|memories|impression|speaker)(?: |$)/iu.test(display)) ||
      /^(?:beat|proposals?|return|enter|remember|narration|player)(?: |$)/iu.test(display)
    )
      return id;
    return resolveAlias(display)?.id === id ? display : id;
  };
  // Attribute syntax is confined to a bracketed speaker header. A full opaque payload
  // can identify its captured NPC only if no other captured identity claims that value.
  const attributed = (token: string) => {
    if (speakers.has(token) || capturedIdentities.has(aliasKey(token)) || aliases.has(aliasKey(token))) return token;
    const match = /^(?:name|id)\s*=\s*(.+)$/iu.exec(token);
    if (!match) return token;
    const value = match[1].trim();
    const identity = (ref: string) => (speakers.has(ref) ? { id: ref, identity: ref } : resolveAlias(ref));
    const exact = identity(value);
    const opaque = /^[0-9a-f]{64}$/u.test(value) ? identity("npc:" + value) : undefined;
    if (exact && opaque && exact.identity !== opaque.identity) return token;
    const resolved = exact ?? opaque;
    return resolved && belongsOnlyTo(value, resolved.identity) ? resolved.id : token;
  };
  return {
    speakers,
    aliases,
    ambiguous,
    capturedIdentities,
    addAlias,
    resolveAlias,
    shortCaption,
    preferred,
    attributed,
    belongsOnlyTo,
  };
}

/** Explicit controls and speaker labels never become untagged narration. */
export function decodeTaggedSceneReply(
  content: string,
  readset: NarrationReadset,
): {
  value: Record<string, unknown> | null;
  repaired?: true;
  offered?: true;
  acceptedProposal?: true;
  issue?: SceneReplyIssue;
} {
  if (readset.plainWhisper) {
    const action = readset.source.scene.contactGeneration?.sceneAction;
    const composition = sceneInputComposition(readset.source);
    if (action?.kind === "whisper" && composition !== undefined) {
      const directory = sceneSpeakerDirectory(
        readset.source.scene,
        readset.npcSpeakerNames,
        readset.npcCandidates,
        readset.npcSpeakerLabels,
      );
      const accepted = !!action.proposal && /^\[agree\]\s+/u.test(content.trim());
      const result = readScenePassage(
        (accepted ? content.trim().replace(/^\[agree\]\s+/u, "") : content).replace(
          /^(\[action[ \t]+player\][^\r\n]*)\r?\n(?!\s*\n)/gmu,
          "$1\n\n",
        ),
        {
          kind: "room",
          actors: [action.actorId],
          publicLines: true,
          contributions: {
            words: sceneDraftSpeech(readset.source.input, composition).length,
            attempt:
              !action.proposal && sceneDraftParts(readset.source.input, composition).some((p) => p.kind === "do"),
          },
        },
        (name) => directory.resolveAlias(name)?.id ?? directory.shortCaption(name),
        !action.proposal && readset.privateRelationshipAudience && readset.personalSceneNotes === "optional",
      );
      return {
        ...result,
        ...(result.value && (accepted || action.proposal === "separate") && { acceptedProposal: true as const }),
      };
    }
    if (action?.kind === "whisper" && action.proposal) {
      const accepted = /^\[agree\]\s+/u.test(content.trim());
      const prose = content.trim().replace(/^\[agree\]\s+/u, "");
      if (/[\[\]{}<>`]/u.test(prose.normalize("NFKC"))) return { value: null, issue: "structured_reply" };
      const answer = readScenePassage(prose, { kind: "room", actors: [] });
      return {
        ...answer,
        ...(answer.value &&
          (accepted || action.proposal === "separate" || action.proposal === "stopSharing") && {
            acceptedProposal: true as const,
          }),
      };
    }
    const publicPart = content.split(/\n[^\S\r\n]*\[[^\S\r\n]*memories\b/iu, 1)[0];
    if (action?.kind !== "whisper" || /[\[\]{}<>`]/u.test(publicPart.normalize("NFKC")))
      return { value: null, issue: "structured_reply" };
    return readScenePassage(
      content,
      { kind: "room", actors: [action.actorId], contributions: { words: 1, attempt: false } },
      undefined,
      readset.privateRelationshipAudience && readset.personalSceneNotes === "optional",
    );
  }
  const focus = readset.focusedDecision;
  const room = readset.source.scene.contactGeneration?.sceneAction;
  if (
    room?.kind === "room" &&
    room.operation === "change" &&
    readset.scopedSceneActions &&
    !content.trimStart().startsWith("{")
  ) {
    const result = /^\[(room|remove)\][ \t]+([^\r\n]+)(?:\r?\n([\s\S]*))?$/u.exec(content.trim());
    if (!result) return readScenePassage(content, { kind: "room", actors: [] });
    if (
      (result[1] === "remove" && !readset.scopedRoomTarget) ||
      /[\[\]{}<>`]/u.test(
        content
          .normalize("NFKC")
          .trim()
          .slice(result[1].length + 2),
      )
    )
      return { value: null, issue: "structured_reply" };
    content = JSON.stringify({
      scene: [
        {
          kind: "room",
          text: result[2].trim(),
          replace: readset.scopedRoomTarget,
          ...(result[1] === "remove" && { remove: true }),
        },
        ...(result[3]?.trim() ? [{ kind: "visible", text: result[3].trim() }] : []),
      ],
    });
  }
  if (focus?.reply === "offer") {
    // A single misplaced public invitation marker has no authority. Preserve its surrounding dialogue.
    const marker = "[" + INVITATION_OUTCOMES[focus.kind][0] + "]";
    if (!content.trimStart().startsWith(marker) && content.includes(marker)) {
      const prose = content.replace(" " + marker + " ", " ").replace(marker, "");
      if (!/[\[\]{}<>`]/u.test(prose.normalize("NFKC"))) return readScenePassage(prose, { kind: "room", actors: [] });
    }
  }
  if (focus?.reply === "offer" && !/[\[\]{}<>`]/u.test(content.normalize("NFKC")))
    return readScenePassage(content, { kind: "room", actors: [] });
  if (focus?.reply === "offer" && focus.kind !== "plan") {
    const [yes, no] = INVITATION_OUTCOMES[focus.kind];
    const match = /^\[([^\[\]\r\n]+)\]\s+([\s\S]+)$/u.exec(content.trim());
    // The tag can offer one captured action. The rest is public prose, never a
    // verbatim utterance, an instruction, or evidence for authority.
    if (!match || (match[1] !== yes && match[1] !== no) || /[\[\]{}<>`]/u.test(match[2].normalize("NFKC")))
      return { value: null, issue: "structured_reply" };
    const answer = readScenePassage(match[2], { kind: "room", actors: [focus.actorId] });
    return { ...answer, ...(answer.value && match[1] === yes && { offered: true as const }) };
  }
  if (focus?.kind === "plan" && focus.reply === "offer") {
    const match = /^\[([^\[\]\r\n]+)\]\s+([\s\S]+)$/u.exec(content.trim());
    if (
      !match ||
      !INVITATION_OUTCOMES.plan.some((tag) => tag === match[1]) ||
      /[\[\]{}<>`]/u.test(match[2].normalize("NFKC"))
    )
      return { value: null, issue: "structured_reply" };
    const first = match[2].split(/\r?\n/u, 1)[0].trim();
    // Accept one clearly bounded utterance followed by a gesture just as if
    // they were on separate lines. Only the utterance can anchor the offer.
    const pair = /^("[^"\n]+[.!?…]"|“[^“”\n]+[.!?…]”)[ \t]+(\p{Lu}[^\n]*[.!?…])$/u.exec(first);
    if (
      pair &&
      singleSpeakerWords(pair[1]) &&
      !unmarkedQuotation.test(pair[2].normalize("NFKC")) &&
      !pair[2].normalize("NFKC").includes(":")
    ) {
      content = content.replace(first, () => pair[1] + "\n" + pair[2]);
    } else if (!singleSpeakerWords(first)) {
      // Usable public prose, without a safe spoken appointment anchor.
      return readScenePassage(match[2], { kind: "room", actors: [] });
    }
  }
  if (readset.scenePassage) {
    const directory = sceneSpeakerDirectory(
      readset.source.scene,
      readset.npcSpeakerNames,
      readset.npcCandidates,
      readset.npcSpeakerLabels,
    );
    const meet =
      readset.scenePassage.meetLocal &&
      /(?:^|\n\s*\n)\[meet ([^\[\]|\r\n]{1,100})\s*\|\s*([^\[\]|\r\n]{1,100})\][ \t]+([^\r\n]+)/u.exec(content);
    const text = meet
      ? content.slice(0, meet.index) + "\n\n" + meet[3] + content.slice(meet.index + meet[0].length)
      : content;
    const answer = readScenePassage(
      text,
      readset.scenePassage,
      (name) => directory.resolveAlias(name)?.id ?? directory.shortCaption(name),
      readset.privateRelationshipAudience && readset.personalSceneNotes === "optional",
    );
    if (!meet || !answer.value || !readset.localNpcBeats) return answer;
    const name = meet[1].trim(),
      label = meet[2].trim();
    const matches = readset.npcCandidates.filter(({ npc }) => npcNameKey(npc.name) === npcNameKey(name));
    const visible = answer.value.segments.filter(
      (line) => line.kind === "narration" && !line.narratorOnly && line.text === meet[3].trim(),
    );
    if (
      !name ||
      !label ||
      visible.length !== 1 ||
      matches.length > 1 ||
      readset.source.scene.participants.some((person) => npcNameKey(person.name) === npcNameKey(name))
    )
      return answer;
    const existing = matches[0];
    const at = "segment-" + answer.value.segments.indexOf(visible[0]);
    const draft = sceneInputComposition(readset.source);
    const approach =
      readset.npcFirstContact === "approach" && !existing && Array.isArray(draft)
        ? sceneApproachRanges(readset.source.input, draft).at(-1)
        : undefined;
    const input = approach && readset.source.input.slice(approach.start, approach.end);
    const arrival = {
      id: "arrival-" + at,
      type: "npc.admit",
      at,
      localKey: "new:local",
      ...(input &&
        input.length <= 4000 &&
        readset.source.input.indexOf(input) === readset.source.input.lastIndexOf(input) && { firstContact: { input } }),
      ...(existing ? { existingId: existing.npc.id, ...(existing.met && { returning: true }) } : { name, label }),
      source: [{ segment: at, perceive: { kind: "seen", by: ["player"] } }],
    };
    return { ...answer, value: { ...answer.value, commands: [arrival] } };
  }
  if (content.length > MODEL_JSON_MAX_CHARACTERS) return { value: null, issue: "reply_limits" };
  const scene = readset.source.scene;
  const flatWriter = readset.writerBeats === 5;
  const orderedWriter = flatWriter || readset.writerBeats === 4;
  const authoritative = readset.authoritativeSceneBeats === true;
  const authoredDecisions =
    readset.decisionBeats || !!readset.focusedDecision || sceneInputComposition(readset.source) !== undefined;
  const followSpeech = (agrees: boolean, to: unknown, trespass: boolean) => {
    const room = scene.sceneAttendance?.layout?.find(({ id }) => id === to)?.name;
    if (!agrees) return to ? "I won't cross with you." : "I'll stop following here.";
    if (trespass)
      return room ? `I'll cross into ${room} with you, even without permission.` : "I'll sneak in with you.";
    return room ? `I'll go with you to ${room}.` : "I'll follow you.";
  };
  const invitationSpeech = (actor: unknown, location: unknown, zone: unknown, afterHours: boolean, escort: boolean) => {
    const venue = readset.access.find(({ venueId }) => venueId === location);
    const room =
      venue?.authorities.find(({ actorId }) => actorId === actor)?.zones.find(({ id }) => id === zone)?.name ??
      (location === scene.placeId ? scene.sceneAttendance?.layout?.find(({ id }) => id === zone)?.name : undefined);
    const destination =
      location !== scene.placeId && room && venue?.name ? `${room} at ${venue.name}` : (room ?? venue?.name);
    const time = afterHours ? " after hours" : "";
    if (escort) return destination ? `I can take you to ${destination}${time}.` : `I can show you the way${time}.`;
    return `You can visit${destination ? " " + destination : ""}${time}.`;
  };
  const aliasKey = readset.explicitNpcIntroduction
    ? npcNameKey
    : (label: string) => label.normalize("NFKC").trim().toLowerCase();
  const {
    speakers,
    aliases,
    ambiguous,
    capturedIdentities,
    addAlias,
    resolveAlias,
    shortCaption,
    attributed,
    belongsOnlyTo,
  } = sceneSpeakerDirectory(
    scene,
    readset.npcSpeakerNames,
    readset.npcCandidates,
    readset.npcSpeakerLabels,
    aliasKey,
    readset.normalizedSceneHeaders === 2,
  );
  const isActorLabel = (label: string) => {
    const key = aliasKey(label);
    return speakers.has(label) || capturedIdentities.has(key) || aliases.has(key) || ambiguous.has(key);
  };
  const isArrivalHeader = (label: string) =>
    !!readset.sceneArrivals &&
    /^enter(?:\s|:|\]|$)/iu.test(label) &&
    (/^enter\s+[+-]?\d/iu.test(label) || (!speakers.has(label) && !resolveAlias(label)));
  const reservedControl = (text: string) => {
    if (isArrivalHeader(text)) return "action";
    const control = controlPrefix.exec(text);
    if (control) return control[1].toLowerCase();
    if (!readset.namedSpeechActions)
      return readset.sceneSpeechActions?.length && actionPrefix.test(text) ? "action" : undefined;
    const prefix = namedActionPrefix.exec(text);
    if (!prefix) return undefined;
    const suffix = text.slice(prefix[0].length).trimStart();
    if (suffix && !/^[+-]?\d/u.test(suffix) && (speakers.has(text) || resolveAlias(text))) return undefined;
    return "action";
  };
  const knownNames = new Map(Object.entries(readset.npcSpeakerNames ?? {}));
  const speakerLabel = (label: string) =>
    speakers.has(label) || aliases.has(aliasKey(label)) || ambiguous.has(aliasKey(label)) || npcHandle.test(label);
  const markedNarrationHeader = (label: string) =>
    speakerLabel(label) ||
    capturedIdentities.has(aliasKey(label)) ||
    /^return\s+(?:npc|new)$/iu.test(label) ||
    /^(?:keep|cue|command|visit|beat|proposals?|narration!?|player|npc|new)$/iu.test(label) ||
    /^(?:proposal|enter|return|action|follow|grant-entry)\s+[+-]?\d/iu.test(label);
  const newcomers = new Map<string, string>();
  // A response-local key can also be written with the NPC namespace after its declaration.
  const actorReference = (id: string) => {
    if (orderedWriter) {
      const actor = resolveAlias(id)?.id;
      if (actor && newcomers.has(actor)) return actor;
    }
    if (readset.normalizedSceneHeaders !== 2 || !id.startsWith("npc:new:") || !newcomers.has(id.slice(4))) return id;
    const key = aliasKey(id);
    return capturedIdentities.has(key) || aliases.has(key) || ambiguous.has(key) || speakers.has(id) ? id : id.slice(4);
  };
  const arrivalZones = new Map<string, string>();
  const ids = new Set(["scene-visit"]);
  const granted = new Set<number>();
  const positions: string[] = [];
  const proposals = readset.pendingProposals ?? [];
  const answers = new Map<number, { beat: string; answer: ProposalAnswer }>();
  let otherTopic = false;
  const declaredProposals = new Set<number>();
  const segments: Beat[] = [],
    keep: Record<string, unknown>[] = [],
    commands: Record<string, unknown>[] = [];
  const nativeAnchors = new Set<Beat>();
  const residentTripBeats: { venue: string; speaker: string; beat: Beat }[] = [];
  const positionAtBeat = (actor: string): string => {
    const arrival = newcomers.get(actor);
    const crossing = commands.findLast(
      ({ who, type }) =>
        (type === "move" || type === "depart") &&
        (who === actor || (arrival !== undefined && typeof who === "string" && newcomers.get(who) === arrival)),
    );
    if (crossing) return crossing.type === "depart" || typeof crossing.to !== "string" ? "" : crossing.to;
    if (arrival !== undefined) return arrivalZones.get(arrival) ?? "";
    return actor === "player" ? (scene.zoneId ?? "") : contactPosition(scene, actor);
  };
  const unwitnessedScenery = new Set<string>();
  const separatedView = () => {
    const playerZone = positionAtBeat("player");
    const venue = scene.contactGeneration?.venue;
    const neighbors = readset.sceneReplyContract && venue ? contactNeighbors(venue, playerZone, scene) : [];
    const audibleBodies = readset.source.actors.flatMap(({ id }) =>
      neighbors.includes(positionAtBeat(id)) ? [id] : [],
    );
    return [...speakers.keys(), ...newcomers.keys(), ...audibleBodies].some((actor) => {
      const zone = positionAtBeat(actor);
      return actor !== "player" && !!zone && zone !== playerZone;
    });
  };
  let visit: { segment: string; option: number; escort: boolean } | undefined;
  let anchor: Beat | undefined;
  let ongoingNarration: Beat | undefined;
  let localPublicSpeech: Beat | undefined;
  const requireEntranceViewpoint = readset.groundedEntrance === 2;
  let plainVisible = readset.witnessedSceneNarration === true;
  let entranceViewpoint = false;
  const unnumberedNarration = new Set<string>();
  let leadingLines = 0;
  let readingGroup: string | undefined;
  let nextSpeech: { index: number; actor: string; group: string } | undefined;
  const readingGroups = new Map<string, string>();
  let actionAnchor: Beat | undefined;
  let crossingAnchor: Beat | undefined;
  let marked = false;
  let effectIndex = 0;
  let issue: SceneReplyIssue | undefined;
  let cueRejected = false;
  let omittedProsePart: SceneReplyIssue | undefined;
  let omittedUnseenAction = false;
  let playerPerceivedLocalActor = false;
  const localContribution = (beat: Beat) => {
    if (!beat.text || beat.narratorOnly || beat.requires.length) return false;
    const zone = positionAtBeat("player");
    const local = (actor: unknown) => !!zone && typeof actor === "string" && positionAtBeat(actor) === zone;
    if (beat.kind === "dialogue")
      return local(beat.speakerId) && (beat.delivery !== "whisper" || beat.targetId === "player");
    return beat.kind === "narration" && Array.isArray(beat.actors) && beat.actors.some(local);
  };
  const parsePrivateRecord = (text: string) => {
    const record = modelJsonWithinBounds(text) ? parseSceneObject(text) : null;
    if (!record) issue = "invalid_private_record";
    return record && newcomers.size && readset.normalizedSceneHeaders === 2
      ? mapNpcReferences(record, actorReference)
      : record;
  };
  const bind = (beat: Beat, id: string) => {
    beat.requires = [...beat.requires.filter((value) => value !== "missing-" + beat.id && value !== id), id];
  };
  const registerArrival = (effect: Record<string, unknown>, id: string, defaultLocalKey: string) => {
    const candidate = readset.npcCandidates.find(({ npc }) => npc.id === effect.existingId)?.npc;
    if (candidate && effect.localKey === undefined) effect.localKey = defaultLocalKey;
    if (typeof effect.localKey !== "string" || newcomers.has(effect.localKey)) return;
    newcomers.set(effect.localKey, id);
    if (candidate && !newcomers.has(candidate.id)) newcomers.set(candidate.id, id);
    if (readset.groundedEntrance || readset.actorBeatParts) arrivalZones.set(id, positionAtBeat("player"));
    if (!readset.npcSpeakerNames) return;
    addAlias(effect.localKey, effect.localKey, undefined, candidate?.id);
    if (candidate) addAlias(candidate.id, effect.localKey, undefined, candidate.id);
    const label = candidate?.label ?? effect.label;
    const name = candidate?.name ?? effect.name;
    if (typeof label === "string") addAlias(label, effect.localKey, undefined, candidate?.id);
    if (typeof name === "string") {
      addAlias(name, effect.localKey, name, candidate?.id);
      knownNames.set(effect.localKey, name);
      if (candidate) knownNames.set(candidate.id, name);
    }
  };
  const requiredDecisionBeats: string[] = [];
  // Some providers prefix a tagged line with zero-width space. Preserve it inside prose.
  const structuredBeats = !!readset.writerBeats;
  // A paragraph break belongs to the display of one source. It never creates a citation position.
  const paragraphs = new Map<number, { text: string; starts: number[] }>();
  if (structuredBeats) content = writerObjectText(content);
  const writer = structuredBeats
    ? sceneWriterParts(
        content,
        readset,
        (name) => (name === "player" || speakers.has(name) || newcomers.has(name) ? name : resolveAlias(name)?.id),
        shortCaption,
        (text, starts) => paragraphs.set(positions.length, { text, starts }),
        positionAtBeat,
        (explicitView) => {
          // Preserve witnessed local scenery on older captures, and let a previously missing viewpoint play safely.
          if (
            readset.unattributedPlayback ||
            (requireEntranceViewpoint && (readset.sceneReplyContract || !explicitView)) ||
            (readset.sceneReplyContract && commands.some(({ type }) => type === "move" || type === "depart")) ||
            separatedView()
          )
            unwitnessedScenery.add("beat-" + (positions.length + 1));
        },
        (who, profile, channel) => {
          if (who === "player" || speakers.has(who) || newcomers.has(who)) return !profile;
          const candidate = readset.npcCandidates.find((row) => row.npc.id === who);
          if (
            (!candidate && !profile) ||
            (candidate && profile) ||
            !["visible", "words"].includes(channel) ||
            readset.spontaneousOpening ||
            commands.length + Number(!!visit) >= 16
          )
            return false;
          const at = "beat-" + (positions.length + 1);
          const id = "arrival-" + at;
          if (ids.has(id)) return false;
          const effect = {
            id,
            at,
            type: "npc.admit",
            ...(candidate
              ? { existingId: who, ...(candidate.met && { returning: true }) }
              : { ...profile, localKey: who }),
            source: [{ segment: at, ...(channel === "visible" && { perceive: { kind: "seen" } }) }],
          };
          registerArrival(effect, id, "new:" + id);
          ids.add(id);
          commands.push(effect);
          return true;
        },
        () => {
          const zone = positionAtBeat("player");
          const venue = scene.contactGeneration?.venue;
          const neighbors = venue ? contactNeighbors(venue, zone, scene) : [];
          const eligible = [...speakers.keys(), ...newcomers.keys()].filter((id) => {
            const position = positionAtBeat(id);
            return id !== "player" && !!position && (position === zone || neighbors.includes(position));
          });
          return eligible.length === 1 ? eligible[0] : undefined;
        },
        // Keep the original citation position without creating a line or a witness.
        () => positions.push("ignored-witness-" + (positions.length + 1)),
        (omission) => {
          if (omission === "invalid_action_option" || !omittedProsePart) omittedProsePart = omission;
        },
      )
    : undefined;
  const lines = writer
    ? []
    : readset.normalizedSceneHeaders
      ? sceneReplyLines(content, speakers, readset.orderedSceneBeats)
      : content
          .split(/\r?\n/u)
          .map((value) => value.trim().replace(/^[\u200b\s]+(?=\[|Narration[!\s:])/iu, ""))
          .filter(Boolean);
  if (!lines) return { value: null, issue: "structured_reply" };
  for (let index = 0; index < lines.length || writer; index++) {
    if (writer && index === lines.length) {
      // Finish each part, including admitting new identities, before resolving who owns the next one.
      const next = writer.next();
      if (next.done === true) {
        if (typeof next.value === "string") return { value: null, issue: next.value };
        if (!next.value) return { value: null, issue: omittedProsePart ?? "structured_reply" };
        break;
      }
      lines.push(...next.value);
    }
    // Only an immediately adjacent typed speech part can inherit a public beat's actor.
    const record =
      nextSpeech?.index === index && lines[index].startsWith("{") && modelJsonWithinBounds(lines[index])
        ? parseSceneObject(lines[index])
        : undefined;
    const continued = record && Object.hasOwn(record, "words") ? nextSpeech : undefined;
    const line = continued ? "[" + continued.actor + "]: " + lines[index] : lines[index];
    const previousNarration = ongoingNarration;
    ongoingNarration = undefined;
    if (line.startsWith("```")) break;
    if (readset.orderedSceneBeats && /^\[beat\]:?\s*$/iu.test(line)) {
      readingGroup = "reading-" + (index + 1);
      continue;
    }
    // Reading-step markers change playback grouping only. Any other record must establish its own scope.
    const continuingEntrance: boolean = entranceViewpoint;
    entranceViewpoint = false;
    const previousSpeech = localPublicSpeech;
    localPublicSpeech = undefined;
    const mayStartVisible = plainVisible;
    plainVisible = false;
    const pendingCrossing =
      readset.groundedEntrance && anchor && anchor === crossingAnchor && !anchor.text ? anchor : undefined;
    const headerLine =
      !readset.normalizedSceneHeaders && readset.sceneArrivals
        ? line.replace(/^(\[enter [1-9]\d?\])[ \t]+(?=[^\s\[:])/iu, "$1: ")
        : line;
    const taggedHeader = /^(?:Narration(!?)|\[([^\]\r\n]+)\])((?:\s*\[[^\]\r\n]+\])*)\s*:\s*(.*)$/iu.exec(headerLine);
    if (taggedHeader?.[1] === "" && !taggedHeader[3] && !taggedHeader[4] && readset.relaxedNarrationProse) {
      const next = lines[index + 1];
      if (next && plainNarration(next, "marked", markedNarrationHeader).narration?.length) {
        taggedHeader[4] = next;
        index++;
      }
    }
    if (readset.normalizedSceneHeaders === 2 && taggedHeader?.[2]) {
      const marked = taggedHeader[2].startsWith("!");
      const token = marked ? taggedHeader[2].slice(1) : taggedHeader[2];
      taggedHeader[2] = (marked ? "!" : "") + attributed(token);
    }
    // A known actor and a qualifier may share brackets. The usual qualifier and authority checks still run.
    if (readset.normalizedSceneHeaders === 2 && taggedHeader?.[2]) {
      const label = taggedHeader[2];
      const fullActor = label.startsWith("!") ? label.slice(1) : label;
      if (!isActorLabel(fullActor) && !reservedControl(label)) {
        // Prefer a complete captured name, including spaces, before a real qualifier.
        for (const boundary of [...fullActor.slice(0, 161).matchAll(/[ \t]+/gu)].reverse()) {
          const actor = fullActor.slice(0, boundary.index);
          const qualifier = fullActor.slice(boundary.index).trimStart();
          if (!isSceneQualifier(qualifier) || /^(?:return|proposal|proposals|scene|actors|enter)$/iu.test(actor))
            continue;
          const who = speakers.has(actor) ? actor : resolveAlias(actor)?.id;
          if (!who || !speakers.has(who) || !belongsOnlyTo(actor, who)) continue;
          taggedHeader[2] = (label.startsWith("!") ? "!" : "") + who;
          taggedHeader[3] = sceneQualifier(qualifier) + taggedHeader[3];
          break;
        }
      }
    }
    let proposalAnswer: { number: number; answer: ProposalAnswer } | undefined;
    if (taggedHeader && proposals.length) {
      const label = taggedHeader[2]?.trim() ?? "";
      if (label.toLowerCase() === "proposals") {
        if (otherTopic || taggedHeader[3] || taggedHeader[4].trim().toLowerCase() !== "other")
          return { value: null, issue: "missing_proposal_answer" };
        otherTopic = true;
        continue;
      }
      const withActor = /^\s*\[proposal\s+([^\]]+)\]\s*$/iu.exec(taggedHeader[3]);
      const mark = /^proposal\s+(.+)$/iu.exec(label);
      if (mark || withActor) {
        const parts = /^([1-9]\d*)\s+(agree|decline|question|defer|present|withdraw)$/iu.exec(
          (mark ?? withActor)![1].trim(),
        );
        const n = Number(parts?.[1]),
          option = proposals[n - 1];
        if (
          !parts ||
          !option ||
          !allowsProposalAnswer(option, parts[2].toLowerCase()) ||
          declaredProposals.has(n) ||
          (mark && taggedHeader[3]) ||
          (withActor && label !== option.actor && resolveAlias(label)?.id !== option.actor)
        )
          return { value: null, issue: "missing_proposal_answer" };
        declaredProposals.add(n);
        proposalAnswer = { number: n, answer: parts[2].toLowerCase() as ProposalAnswer };
        taggedHeader[2] = option.actor;
        taggedHeader[3] = "";
      }
    }
    let encounterBeat: string | undefined;
    if (taggedHeader && readset.automaticTrespass === 2) {
      taggedHeader[3] = taggedHeader[3].replace(/\s*\[encounter\s+(quiet|response)\]/giu, (_, outcome: string) => {
        if (encounterBeat || positions.some((id) => id === encounterBeats.quiet || id === encounterBeats.response))
          encounterBeat = "duplicate";
        else encounterBeat = outcome.toLowerCase() === "quiet" ? encounterBeats.quiet : encounterBeats.response;
        return "";
      });
      if (
        encounterBeat &&
        (encounterBeat === "duplicate" || (encounterBeat === encounterBeats.quiet && taggedHeader[1] === undefined))
      )
        return { value: null, issue: "missing_encounter_response" };
    }
    // Scope-only narration uses the same actor and witness checks as its full header.
    if (readset.normalizedSceneHeaders && taggedHeader?.[2] && !taggedHeader[3]) {
      const label = taggedHeader[2];
      const scope = /^(scene|actors\s+(.+))$/iu.exec(label);
      if (scope && !isActorLabel(label)) {
        taggedHeader[1] = "";
        taggedHeader[2] = "";
        taggedHeader[3] = scope[2] ? "[actors " + scope[2].trim() + "]" : "[scene]";
      }
    }
    if (readset.normalizedSceneHeaders && readset.namedSpeechActions && taggedHeader?.[2] && taggedHeader[3]) {
      const tags = [...taggedHeader[3].matchAll(/\[([^\]]+)\]/gu)].map((match) => match[1]);
      const decision = tags.find((tag) => namedActionPrefix.test(tag));
      if (decision) {
        const numbered = numberedDecision.exec(decision);
        const choice = numbered && readset.sceneSpeechActions?.[Number(numbered[2]) - 1];
        const markedAuthor = taggedHeader[2].startsWith("!");
        const author = markedAuthor ? taggedHeader[2].slice(1) : taggedHeader[2];
        const authorId = speakers.has(author) ? author : resolveAlias(author)?.id;
        if (
          !choice ||
          author === "player" ||
          reservedControl(author) ||
          !authorId ||
          !speakers.has(authorId) ||
          choice.actorId !== authorId ||
          (markedAuthor && numbered[3]?.toLowerCase() === "gesture")
        )
          return { value: null, issue: "invalid_action_option" };
        // The actor and the numbered choice identify the same speaker. Preserve their delivery and its audience.
        taggedHeader[2] = decision;
        tags.splice(tags.indexOf(decision), 1);
        taggedHeader[3] = tags.map((tag) => "[" + tag + "]").join(" ");
      }
    }
    if (authoredDecisions && taggedHeader?.[2]?.toLowerCase() === "command" && !taggedHeader[3]) {
      const data = taggedHeader[4];
      const record = modelJsonWithinBounds(data) ? parseSceneObject(data) : null;
      if (record && Object.hasOwn(record, "line")) {
        const { line: prose, ...command } = record;
        if (
          !["npc.admit", "move", "depart"].includes(String(command.type)) ||
          typeof prose !== "string" ||
          !prose.trim() ||
          prose.length > NARRATION_SEGMENT_CHARACTERS ||
          /[\r\n\u2028\u2029]/u.test(prose) ||
          /^(?:[{`]|\[[^\]]+\]\s*:)/u.test(prose.trimStart()) ||
          prose.match(privateNpcHandle) ||
          command.source !== undefined ||
          command.at !== undefined
        )
          return { value: null, issue: "invalid_action_option" };
        taggedHeader[1] = "!";
        delete taggedHeader[2];
        taggedHeader[4] = prose.trim();
        lines.splice(index + 1, 0, "[command]: " + JSON.stringify(command));
      }
    }
    let arrivingActor: string | undefined;
    if (readset.orderedSceneBeats === 2 && taggedHeader?.[2] && taggedHeader[3]) {
      const qualified = /^\s*\[(enter\s+[1-9]\d?)\]\s*$/iu.exec(taggedHeader[3]);
      if (qualified) {
        const author = taggedHeader[2];
        const who = readset.sceneArrivals?.[Number(qualified[1].slice(5)) - 1];
        if (
          !who ||
          author === "player" ||
          reservedControl(author) ||
          (author !== who && resolveAlias(author)?.id !== who) ||
          !belongsOnlyTo(author, who)
        )
          return { value: null, issue: "invalid_action_option" };
        taggedHeader[2] = "enter " + Number(qualified[1].slice(5));
        taggedHeader[3] = "";
      }
    }
    if (taggedHeader?.[2] && isArrivalHeader(taggedHeader[2])) {
      const choice = /^enter ([1-9]\d?)$/iu.exec(taggedHeader[2]);
      const who = choice && readset.sceneArrivals?.[Number(choice[1]) - 1];
      if (!who || !scene.zoneId || positionAtBeat(who) === scene.zoneId || taggedHeader[3] || !taggedHeader[4].trim())
        return { value: null, issue: "invalid_action_option" };
      // Treat the chosen arrival as one marked narration beat with the ordinary validated move attached.
      arrivingActor = who;
      taggedHeader[1] = "!";
      delete taggedHeader[2];
      lines.splice(index + 1, 0, "[command]: " + JSON.stringify({ type: "move", who, to: scene.zoneId }));
    }
    // A marked speaker and immediately following decision form the same beat and citation position.
    if (readset.namedSpeechActions && taggedHeader?.[2]?.startsWith("!") && !taggedHeader[3]) {
      const nextHeader = (readset.normalizedSceneHeaders ? /^\[([^\]\r\n]+)\]:\s*$/u : /^\[([^\]\r\n]+)\]$/u).exec(
        lines[index + 1] ?? "",
      );
      const decision = nextHeader && numberedDecision.exec(nextHeader[1]);
      if (decision) {
        const choice = readset.sceneSpeechActions?.[Number(decision[2]) - 1];
        if (!choice || choice.actorId !== taggedHeader[2].slice(1) || decision[3]?.toLowerCase() === "gesture")
          return { value: null, issue: "invalid_action_option" };
        taggedHeader[2] = decision[0];
        index++;
      }
    }
    const speakerLine = line.replace(/^(\*\*|__)([^:\r\n]{1,100})[:：]\1(?=\s*\{)/u, "$2:");
    const namedSpeaker =
      !taggedHeader &&
      (quotedSpeakerHeader.exec(line) ??
        (readset.namedSpeechActions || readset.groundedEntrance ? namedSpeakerHeader.exec(speakerLine) : null));
    const namedAlias = namedSpeaker && !reservedControl(namedSpeaker[1]) && resolveAlias(namedSpeaker[1]);
    const header =
      taggedHeader ?? (namedAlias && namedSpeaker ? [line, undefined, namedAlias.id, "", namedSpeaker[2]] : null);
    if (!header) {
      if (readset.actorBeatParts && /^\{\s*"(?:parts|words)"\s*:/u.test(line))
        return { value: null, issue: "missing_spoken_part" };
      if (readset.sceneArrivals && /^enter[ \t]+[+-]?\d+\s*:/iu.test(line))
        return { value: null, issue: "invalid_action_option" };
      if (authoredDecisions && /^\s*\{?\s*"(?:staging|expression|look)"\s*:/u.test(line)) {
        const record = line.startsWith("{") ? line : "{" + line + "}";
        const cue = modelJsonWithinBounds(record) && parseSceneObject(record);
        if (!cue || !Object.keys(cue).every((key) => ["staging", "expression", "look"].includes(key)))
          return { value: null, issue: "invalid_private_record" };
        cueRejected = true;
        continue;
      }
      if (authoredDecisions && (line.startsWith("{") || /^[\p{L}_][\p{L}\p{N}._ -]{0,99}[:：]\s*\{/u.test(line)))
        return { value: null, issue: "invalid_private_record" };
      if (
        readset.namedSpeechActions &&
        /^(?:grant-entry|follow|action)[ \t]+[+-]?\d+(?:[ \t]+(?:escort|gesture))?\s*:/iu.test(line)
      )
        return { value: null, issue: "invalid_action_option" };
      const malformed = line.startsWith("[") && reservedControl(line.slice(1));
      if (
        authoredDecisions &&
        (malformed === "action" ||
          malformed === "visit" ||
          malformed === "command" ||
          /^\[[^\]]+\]\s*\[(?:agenda|appointment|work)\]/u.test(line))
      )
        return { value: null, issue: "invalid_action_option" };
      if (malformed && malformed !== "action") {
        if (authoredDecisions) return { value: null, issue: "invalid_private_record" };
        issue = "invalid_private_record";
        break;
      }
      if (malformed === "action") issue = "invalid_action_option";
      if (authoredDecisions && readset.normalizedSceneHeaders && line.startsWith("["))
        return { value: null, issue: "invalid_dialogue_tag" };
      if (requireEntranceViewpoint && !continuingEntrance) return { value: null, issue: "missing_entrance_viewpoint" };
      if (
        continuingEntrance ||
        previousSpeech ||
        (mayStartVisible && !previousNarration && (readingGroup || positions.length || segments.length))
      ) {
        // A closed public words record ends speech. Plain prose has no performer or decision anchor.
        const plain = plainNarration(
          line,
          continuingEntrance && readset.relaxedNarrationProse ? "marked" : "strict",
          markedNarrationHeader,
        );
        if (!plain.narration?.length || unmarkedQuotation.test(line))
          return { value: null, issue: plain.issue ?? "structured_reply" };
        if (segments.length >= MAX_NARRATION_SEGMENTS) return { value: null, issue: "reply_limits" };
        const id = "ambient-" + (index + 1);
        unnumberedNarration.add(id);
        if (readingGroup) readingGroups.set(id, readingGroup);
        ongoingNarration = {
          id,
          kind: "narration",
          text: line,
          ...(previousSpeech ? { afterSpeech: previousSpeech.id } : {}),
          requires: [],
        };
        segments.push(ongoingNarration);
        entranceViewpoint = continuingEntrance;
        anchor = undefined;
        continue;
      }
      if (previousNarration) {
        const markedPassage = readset.relaxedNarrationProse && !unnumberedNarration.has(previousNarration.id);
        const plain = plainNarration(line, markedPassage ? "marked" : "strict", markedNarrationHeader);
        if (!plain.narration?.length || (unnumberedNarration.has(previousNarration.id) && unmarkedQuotation.test(line)))
          return { value: null, issue: plain.issue ?? "structured_reply" };
        const continued = previousNarration.text + "\n\n" + line;
        if (continued.length > NARRATION_SEGMENT_CHARACTERS) return { value: null, issue: "reply_limits" };
        previousNarration.text = continued;
        ongoingNarration = previousNarration;
        continue;
      }
      if (
        (readset.witnessedSceneNarration && index !== leadingLines) ||
        readingGroup ||
        (readset.orderedSceneBeats && positions.length)
      )
        return { value: null, issue: "invalid_dialogue_tag" };
      if (pendingCrossing) break;
      if (index === leadingLines) leadingLines++;
      anchor = undefined;
      continue;
    }
    const [, narration, speaker, tags, body] = header;
    const meta = [...(tags ?? "").matchAll(/\[([^\]]+)\]/gu)].map((part) => part[1]);
    const misplacedScope =
      (readset.groundedEntrance || readset.spontaneousOpening) && narration !== undefined && !meta.length
        ? /^\[(scene|actors [^\]\r\n]+)\]\s*:\s*(.*)$/u.exec(body)
        : null;
    if (misplacedScope) meta.push(misplacedScope[1]);
    const introductionTag = "[introduce]:";
    const nestedIntroduction =
      readset.explicitNpcIntroduction && speaker && !meta.length && body.startsWith(introductionTag);
    if (nestedIntroduction) meta.push("introduce");
    let text = nestedIntroduction ? body.slice(introductionTag.length).trimStart() : (misplacedScope?.[2] ?? body);
    const control = speaker?.trim().toLowerCase();
    const reserved = taggedHeader ? reservedControl(speaker ?? "") : undefined;
    const declaresDecision =
      authoredDecisions &&
      (reserved === "action" ||
        narration === "!" ||
        speaker?.startsWith("!") ||
        meta.some((tag) =>
          ["agenda", "appointment", "work", "introduce", "trip", "bedroom"].includes(tag.split(" ", 1)[0]),
        ));
    if (
      authoredDecisions &&
      (reserved === "visit" || (reserved === "command" && (control !== reserved || meta.length)))
    )
      return { value: null, issue: "invalid_action_option" };
    if (reserved && reserved !== "action") {
      if (pendingCrossing && reserved !== "command") {
        if (authoredDecisions) return { value: null, issue: "invalid_action_option" };
        break;
      }
      if (control !== reserved || meta.length) {
        if (authoredDecisions && reserved === "cue") {
          cueRejected = true;
          continue;
        }
        if (authoredDecisions) return { value: null, issue: "invalid_private_record" };
        issue = "invalid_private_record";
        break;
      }
      if (control === "cue") {
        let cue = parsePrivateRecord(text);
        if (!cue && authoredDecisions) {
          cueRejected = true;
          continue;
        }
        if (!cue) break;
        if (
          readset.narrationSpriteTarget &&
          anchor?.kind === "narration" &&
          ("expression" in cue || "look" in cue) &&
          Object.keys(cue).every((key) => key === "expression" || key === "look")
        ) {
          const candidates = Array.isArray(anchor.actors)
            ? anchor.actors
            : [...new Set([...scene.activeIds, ...speakers, ...newcomers.keys()])].filter(
                (actor) => positionAtBeat(actor) === positionAtBeat("player"),
              );
          const actor = candidates.length === 1 ? candidates[0] : undefined;
          if (typeof actor === "string" && speakers.has(actor) && positionAtBeat(actor) === positionAtBeat("player"))
            cue = { staging: [{ characterId: actor, ...cue }] };
        }
        if (
          anchor &&
          cue &&
          Object.keys(cue).every((key) =>
            (anchor!.kind === "narration" ? ["sound", "staging"] : ["staging", "expression", "look"]).includes(key),
          )
        ) {
          try {
            readNarrationReply({ segments: [{ ...anchor, ...cue }] }, [...speakers, ...newcomers.keys()]);
            Object.assign(anchor, cue);
          } catch {
            cueRejected = true;
          }
        } else if (authoredDecisions) cueRejected = true;
        continue;
      }
      if (control === "visit") {
        if (
          !anchor ||
          anchor === actionAnchor ||
          anchor.kind !== "dialogue" ||
          (authoritative && commands.some(({ at }) => at === anchor?.id))
        )
          continue;
        const choice = /^([1-9]\d?)( escort)?$/u.exec(text);
        if (
          !visit &&
          commands.length < 16 &&
          choice &&
          readset.sceneVisitOptions?.[Number(choice[1]) - 1]?.actorId === anchor.speakerId &&
          anchor.presentation !== "aside" &&
          (anchor.targetId === undefined || anchor.targetId === "player") &&
          (anchor.delivery !== "whisper" || anchor.targetId === "player")
        ) {
          visit = { segment: anchor.id, option: Number(choice[1]), escort: !!choice[2] };
          bind(anchor, "scene-visit");
          if (authoritative) {
            const option = readset.sceneVisitOptions![visit.option - 1];
            anchor.text = invitationSpeech(
              option.actorId,
              option.venueId,
              option.zoneId,
              !!option.afterHours,
              visit.escort,
            );
          }
        } else bind(anchor, "bad-visit-" + anchor.id);
        anchor = undefined;
        continue;
      }
      const list = control === "keep" ? keep : commands;
      const proposal = parsePrivateRecord(text);
      if (authoredDecisions && !proposal) return { value: null, issue: "invalid_private_record" };
      if (
        authoredDecisions &&
        proposal &&
        (control === "keep"
          ? !knownSceneKeepClass(proposal.class) || Object.hasOwn(proposal, "type") || Object.hasOwn(proposal, "kind")
          : !nativeCommand.options.some((option) => option.shape.type.value === proposal.type))
      )
        return { value: null, issue: "unknown_update_kind" };
      if (
        control === "keep"
          ? list.length >= 32
          : !anchor || anchor === actionAnchor || list.length + Number(!!visit) >= 16
      ) {
        if (authoredDecisions && control === "command") return { value: null, issue: "invalid_action_option" };
        if (authoredDecisions) return { value: null, issue: "invalid_private_record" };
        if (!proposal) break;
        continue;
      }
      const suppliedId = proposal?.id;
      let id: string;
      do {
        id = "effect-" + ++effectIndex;
      } while (ids.has(id));
      const mayUseId =
        suppliedId !== "remember-fact" ||
        (control === "keep" && readset.requestedMemory && !readset.codeRequestedMemory);
      if (
        mayUseId &&
        isEffectLabel(suppliedId) &&
        !ids.has(suppliedId) &&
        !/^(missing|bad-visit|decision|arrival)-/u.test(suppliedId)
      )
        id = suppliedId;
      ids.add(id);
      const requires = proposal?.requires;
      const invalid =
        (suppliedId !== undefined && id !== suppliedId) ||
        (requires !== undefined &&
          (!Array.isArray(requires) || requires.length > 8 || !requires.every(isEffectLabel))) ||
        (proposal?.independent !== undefined && proposal.independent !== true);
      if (authoredDecisions && control === "command" && (!proposal || invalid))
        return { value: null, issue: "invalid_action_option" };
      if (authoredDecisions && control === "keep" && invalid && proposal && isSceneDecisionKeep(proposal))
        return { value: null, issue: "invalid_private_record" };
      const effect: Record<string, unknown> = proposal && !invalid ? { ...proposal, id } : { id };
      if (readset.spontaneousOpening && control === "command" && effect.type === "npc.admit")
        return { value: null, issue: "unknown_speaker" };
      const crossing = control === "command" && (effect.type === "move" || effect.type === "depart");
      if (pendingCrossing && !crossing) {
        if (authoredDecisions) return { value: null, issue: "invalid_action_option" };
        break;
      }
      if (
        anchor &&
        nativeAnchors.has(anchor) &&
        !crossing &&
        !(authoredDecisions && control === "keep") &&
        !(control === "command" && effect.type === "npc.admit")
      ) {
        if (authoredDecisions && control === "command") return { value: null, issue: "invalid_action_option" };
        continue;
      }
      if (authoritative && anchor?.text === "" && !crossing && !(authoredDecisions && control === "keep")) {
        if (authoredDecisions && control === "command") return { value: null, issue: "invalid_action_option" };
        continue;
      }
      const hasCommand = anchor && commands.some(({ at }) => at === anchor?.id);
      if (authoritative && control === "command" && anchor && hasCommand && crossing !== (anchor === crossingAnchor)) {
        if (authoredDecisions) return { value: null, issue: "invalid_action_option" };
        continue;
      }
      const decision = asRecord(effect.decision);
      const playerDecision =
        authoritative &&
        control === "command" &&
        (readset.namedSpeechActions || anchor?.kind === "dialogue") &&
        (effect.type === "move.decide" || (effect.type === "access.decide" && isPlayerVisitInvitation(decision)));
      if (
        authoredDecisions &&
        control === "command" &&
        ((playerDecision &&
          !(
            effect.type === "move.decide" &&
            effect.trespass === true &&
            effect.to === undefined &&
            anchor?.kind === "dialogue" &&
            marked
          )) ||
          effect.type === "permission.grant" ||
          (["access.decide", "permission.revoke", "residence.request", "residence.decide"].includes(
            String(effect.type),
          ) &&
            !marked))
      )
        return { value: null, issue: "invalid_action_option" };
      if (playerDecision && anchor && ((anchor.targetId !== undefined && anchor.targetId !== "player") || hasCommand)) {
        if (authoredDecisions) return { value: null, issue: "invalid_action_option" };
        continue;
      }
      const slot = asRecord(effect.agenda);
      if (
        !authoredDecisions &&
        anchor?.offerAppointment &&
        (control !== "keep" || slot.kind !== "offer" || slot.actorId !== anchor.speakerId)
      )
        continue;
      if (
        anchor &&
        anchor !== actionAnchor &&
        (control === "command" ||
          (structuredBeats
            ? isSceneDecisionKeep(effect)
            : marked && !(authoredDecisions && anchor.requires.some((key) => key.startsWith("decision-")))))
      )
        bind(anchor, id);
      if (authoritative && crossing && anchor?.kind === "narration") {
        if (!readset.groundedEntrance && !authoredDecisions) {
          const name = scene.participants.find(({ characterId }) => characterId === effect.who)?.name ?? "Someone";
          const outcome =
            effect.type === "depart"
              ? `${name} leaves.`
              : effect.to === scene.zoneId
                ? `${name} steps into the room.`
                : `${name} steps away.`;
          anchor.text = anchor === crossingAnchor ? `${anchor.text} ${outcome}` : outcome;
        }
        crossingAnchor = anchor;
      }
      if (playerDecision && anchor && !authoredDecisions) {
        if (effect.type === "move.decide" && anchor.speakerId === effect.who && typeof effect.agrees === "boolean") {
          if (!effect.outingVenue) anchor.text = followSpeech(effect.agrees, effect.to, effect.trespass === true);
          actionAnchor = anchor;
        } else if (effect.type === "access.decide" && anchor.speakerId === effect.by) {
          if (isPlayerVisitInvitation(decision)) {
            anchor.text = invitationSpeech(
              effect.by,
              effect.venue,
              effect.zone,
              decision.outcome === "invite-outside-hours",
              decision.accompanies === true,
            );
            actionAnchor = anchor;
          }
        }
      }
      if (control === "keep") effect.independent = true;
      if (anchor && control === "command") effect.at = anchor.id;
      if (anchor && proposal && !invalid) {
        if (
          control === "keep" &&
          effect.class === "desire" &&
          effect.for === undefined &&
          effect.replace === undefined &&
          anchor.kind === "dialogue" &&
          effect.owner === anchor.speakerId
        )
          effect.for = [effect.owner];
        if (
          effect.type === "residence.request" &&
          anchor.kind === "dialogue" &&
          Array.isArray(effect.source) &&
          effect.source.length === 1 &&
          typeof asRecord(effect.source[0]).spoken === "number"
        )
          effect.source.push({ segment: anchor.id });
        effect.source ??= [
          {
            segment: anchor.id,
            ...(anchor.kind === "narration"
              ? { perceive: authoredDecisions ? { kind: "seen" } : { kind: "seen", by: ["player"] } }
              : {}),
          },
        ];
      }
      if (control === "command" && effect.type === "npc.admit")
        registerArrival(effect, id, "new:returning-" + effectIndex);
      // The writer binds Room results within this incident. Retain both the local result
      // and the witnessed completion so reload and Repair verify the same causal record.
      if (
        orderedWriter &&
        control === "command" &&
        effect.type === "circumstance" &&
        anchor &&
        Array.isArray(effect.requires)
      ) {
        for (const room of keep.filter(
          (row) => row.roomResult === true && (effect.requires as unknown[]).includes(row.id),
        )) {
          if (Array.isArray(room.source) && !room.source.some((proof) => asRecord(proof).segment === anchor!.id))
            room.source.push({ segment: anchor.id, perceive: { kind: "seen" } });
        }
      }
      list.push(effect);
      if (authoredDecisions && control === "keep" && !proposal) continue;
      if (
        readset.terminalSceneRepair &&
        control === "command" &&
        anchor?.kind === "narration" &&
        effect.type === "circumstance" &&
        effect.situation === undefined &&
        Array.isArray(effect.conditions) &&
        effect.conditions.length === 1
      ) {
        const condition = asRecord(effect.conditions[0]);
        // The typed repair closes the reply. Access status comes from the committed room.
        if (condition.clear === true && readset.repairs.some(({ id }) => id === condition.id)) {
          if (writer && !orderedWriter) {
            const end = writer.next();
            if (!end.done || end.value !== true || index + 1 !== lines.length)
              return { value: null, issue: "invalid_action_option" };
          }
          if (orderedWriter) continue;
          if (authoredDecisions && lines.slice(index + 1).some((rest) => /^(?:\[|Narration!)/u.test(rest)))
            return { value: null, issue: "invalid_action_option" };
          break;
        }
      }
      // A malformed control may spill private text onto later lines.
      if (!proposal) break;
      continue;
    }
    if (pendingCrossing) {
      const actors =
        meta.length === 1 && meta[0].startsWith("actors ")
          ? meta[0].slice(7).trim().split(/\s+/u).map(actorReference)
          : [];
      const movers = new Set(commands.filter(({ at }) => at === pendingCrossing.id).map(({ who }) => who));
      if (
        narration !== "" ||
        !text ||
        text.length > NARRATION_SEGMENT_CHARACTERS ||
        /^[{\x60]|^\[[^\]\r\n]+\]\s*:/u.test(text) ||
        text.match(privateNpcHandle) ||
        actors.length !== movers.size ||
        new Set(actors).size !== actors.length ||
        actors.some((id) => !movers.has(id))
      )
        break;
      // The following prose describes the crossing itself and inherits its command dependencies.
      pendingCrossing.text = text;
      anchor = undefined;
      continue;
    }
    anchor = undefined;
    if (positions.length >= MAX_NARRATION_SEGMENTS) {
      if (declaresDecision) return { value: null, issue: "invalid_action_option" };
      if (readset.actorBeatParts) return { value: null, issue: "reply_limits" };
      continue;
    }
    const startsFarewell =
      readset.visitorIntroductionFarewell === 2 &&
      speaker === PROFESSOR_MARI_ID &&
      meta.length === 1 &&
      meta[0] === "farewell";
    if (startsFarewell) {
      if (positions.includes(MARI_FAREWELL_BEAT)) return { value: null, issue: "invalid_dialogue_tag" };
      meta.pop();
    }
    const id = encounterBeat ?? (startsFarewell ? MARI_FAREWELL_BEAT : "beat-" + (positions.length + 1));
    positions.push(id);
    if (continued || readingGroup) readingGroups.set(id, continued?.group ?? readingGroup!);
    if (declaresDecision || encounterBeat || proposalAnswer) requiredDecisionBeats.push(id);
    const introduction = !!readset.explicitNpcIntroduction && meta.includes("introduce");
    const appointment = !!readset.explicitSceneEvidence && meta.includes("appointment");
    const work = !!readset.explicitSceneEvidence && meta.includes("work");
    const agenda = authoredDecisions && meta.includes("agenda");
    const decisionTag = appointment || work || agenda;
    const returnId = readset.explicitNpcIntroduction && speaker?.startsWith("return ") && speaker.slice(7);
    const gameSpeech = authoritative && !authoredDecisions && (introduction || reserved === "action");
    const emptyAnchor = authoritative && narration === "!" && !text;
    const spokenRecord =
      readset.orderedSceneBeats === 2 &&
      narration === undefined &&
      !decisionTag &&
      !returnId &&
      !(reserved === "action" && numberedDecision.exec(speaker.trim())?.[3]?.toLowerCase().endsWith("gesture"));
    let hasWords = false;
    let parts: ActorPart[] | undefined;
    if (spokenRecord && text.startsWith("{")) {
      const record = modelJsonWithinBounds(text) ? parseSceneObject(text) : null;
      if (!record && (speakers.has(speaker) || resolveAlias(speaker)))
        return { value: null, issue: "missing_spoken_part" };
      if (record && Object.hasOwn(record, "parts") && readset.actorBeatParts) {
        if (meta.length || reserved || speaker.startsWith("!") || encounterBeat || proposalAnswer || startsFarewell)
          return { value: null, issue: "invalid_dialogue_tag" };
        parts = actorParts(record);
        // An obsolete display line can repeat the authored text or be an empty template.
        // Different prose and all unknown effect fields still require a new reply.
        if (
          Object.keys(record).some((key) => key !== "parts" && key !== "line") ||
          (Object.hasOwn(record, "line") &&
            (typeof record.line !== "string" ||
              (!/^[\s.…]*$/u.test(record.line) && !parts?.some((p) => p.text === record.line))))
        )
          return { value: null, issue: "extra_beat_field" };
        if (!parts) return { value: null, issue: "missing_spoken_part" };
        if (positions.length + parts.length - 1 > MAX_NARRATION_SEGMENTS) return { value: null, issue: "reply_limits" };
      } else if (record && Object.keys(record).length === 1 && typeof record.words === "string") {
        if (!publicSpokenPart(record.words)) return { value: null, issue: "missing_spoken_part" };
        text = record.words;
        hasWords = true;
      }
    }
    if (authoredDecisions && !decisionTag && !hasWords && !parts && text.startsWith("{"))
      return { value: null, issue: "unknown_update_kind" };
    if (
      (!text && !(introduction && !authoredDecisions) && !decisionTag && !returnId && !gameSpeech && !emptyAnchor) ||
      (!gameSpeech &&
        !parts &&
        (text.length > NARRATION_SEGMENT_CHARACTERS || (!hasWords && !decisionTag && /^[{`]/u.test(text))))
    ) {
      if (authoredDecisions)
        return {
          value: null,
          issue: text.length > NARRATION_SEGMENT_CHARACTERS ? "reply_limits" : "invalid_dialogue_tag",
        };
      continue;
    }
    const markedSpeaker = !!speaker?.startsWith("!");
    marked = narration === "!" || markedSpeaker || decisionTag;
    const requirements = marked ? ["missing-" + id] : [];
    if (returnId) {
      if (readset.spontaneousOpening) return { value: null, issue: "unknown_speaker" };
      const candidate = readset.npcCandidates.find((entry) => entry.npc.id === returnId && entry.met);
      const effectId = "arrival-" + id;
      if (
        !candidate ||
        meta.length ||
        ((readset.groundedEntrance || authoredDecisions) && (!text || text.match(privateNpcHandle))) ||
        newcomers.has(returnId) ||
        ids.has(effectId) ||
        commands.length + Number(!!visit) >= 16
      ) {
        if (authoredDecisions) return { value: null, issue: "invalid_action_option" };
        issue = "unknown_speaker";
        continue;
      }
      const effect = {
        id: effectId,
        at: id,
        type: "npc.admit",
        existingId: returnId,
        returning: true,
        source: [{ segment: id, perceive: { kind: "seen", by: ["player"] } }],
      };
      ids.add(effectId);
      commands.push(effect);
      registerArrival(effect, effectId, "new:" + effectId);
      anchor = {
        id,
        kind: "narration",
        text: readset.groundedEntrance || authoredDecisions ? text : `${candidate.npc.label} comes into view.`,
        requires: [effectId],
      };
      actionAnchor = anchor;
      segments.push(anchor);
      continue;
    }
    if (readset.witnessedSceneNarration && meta.includes("impression")) {
      if (
        narration !== "" ||
        meta.length !== 1 ||
        !text.trim() ||
        text.match(privateNpcHandle) ||
        nestedSceneEnvelope(text)
      )
        return { value: null, issue: "invalid_dialogue_tag" };
      segments.push({ id, kind: "narration", narratorOnly: true, text, requires: [] });
      continue;
    }
    if (narration !== undefined) {
      if (introduction || decisionTag) continue;
      if (readset.explicitNpcIntroduction && /^\[[^\]\r\n]+\]\s*:/u.test(text)) {
        if (readset.spontaneousOpening) return { value: null, issue: "unknown_speaker" };
        issue = "invalid_dialogue_tag";
        continue;
      }
      const handles = readset.explicitNpcIntroduction
        ? [...text.matchAll(privateNpcHandle)].map((part) => actorReference(part[1]))
        : [];
      if (handles.some((actor) => !speakers.has(actor) && !newcomers.has(actor))) {
        if (readset.spontaneousOpening) return { value: null, issue: "unknown_speaker" };
        issue = "unknown_speaker";
        continue;
      }
      const inheritsSetting = !structuredBeats && continuingEntrance && narration === "" && !meta.length;
      if (inheritsSetting && unmarkedQuotation.test(text)) return { value: null, issue: "structured_reply" };
      const setting =
        ((readset.groundedEntrance || readset.normalizedSceneHeaders) && meta.length === 1 && meta[0] === "scene") ||
        inheritsSetting;
      const actors = meta[0]?.startsWith("actors ")
        ? meta[0]
            .slice(7)
            .trim()
            .split(/[\s,]+/u)
            .map(actorReference)
        : !setting && readset.namedSpeechActions && meta.length === 1 && speakers.has(meta[0])
          ? [meta[0]]
          : [];
      if (readset.spontaneousOpening && actors.some((actor) => !speakers.has(actor)))
        return { value: null, issue: "unknown_speaker" };
      if (structuredBeats && actors.some((actor) => positionAtBeat(actor) !== positionAtBeat("player")))
        return { value: null, issue: "invalid_dialogue_tag" };
      const nativeAnchor = readset.groundedEntrance && narration === "!" && !meta.length;
      if (requireEntranceViewpoint && !setting && !meta.length && !nativeAnchor)
        return { value: null, issue: "missing_entrance_viewpoint" };
      if (
        readset.groundedEntrance &&
        !setting &&
        !nativeAnchor &&
        !actors.length &&
        !((previousSpeech || readset.witnessedSceneNarration) && !meta.length)
      ) {
        if (authoredDecisions && meta.length) return { value: null, issue: "invalid_dialogue_tag" };
        continue;
      }
      if (
        meta.length &&
        !setting &&
        (meta.length !== 1 ||
          !actors.length ||
          actors.length > 32 ||
          new Set(actors).size !== actors.length ||
          !actors.every((actor) => actor === "player" || speakers.has(actor) || newcomers.has(actor)))
      ) {
        if (readset.spontaneousOpening || (authoredDecisions && readset.normalizedSceneHeaders))
          return { value: null, issue: "invalid_dialogue_tag" };
        continue;
      }
      // A rejected crossing also drops later beats that assumed its tentative position.
      if (
        readset.groundedEntrance &&
        ((setting && handles.length) ||
          [...actors, ...handles].some((actor) => positionAtBeat(actor) !== positionAtBeat("player")))
      )
        continue;
      for (const actor of [...actors, ...handles]) {
        const admission = newcomers.get(actor);
        if (admission && !requirements.includes(admission)) requirements.push(admission);
      }
      const prose = handles.length ? text.replace(privateNpcHandle, "").trim() : text;
      if (!prose && !emptyAnchor) continue;
      anchor = {
        id,
        kind: "narration",
        text: prose,
        requires: requirements,
        ...(actors.length ? { actors } : {}),
        ...(unwitnessedScenery.has(id) ? { narratorOnly: true } : {}),
      };
      if (
        readset.normalizedSceneHeaders &&
        narration === "" &&
        !actors.length &&
        !handles.length &&
        !requirements.length
      ) {
        if (previousSpeech && !anchor.narratorOnly) anchor.afterSpeech = previousSpeech.id;
        ongoingNarration = anchor;
      }
      entranceViewpoint = requireEntranceViewpoint && setting && !marked && !requirements.length;
      if (nativeAnchor) nativeAnchors.add(anchor);
    } else {
      const token = actorReference(markedSpeaker ? speaker.slice(1) : speaker);
      const action = reserved === "action" ? numberedDecision.exec(speaker.trim()) : null;
      const choice = action ? readset.sceneSpeechActions?.[Number(action[2]) - 1] : undefined;
      const modifier = action?.[3]?.toLowerCase();
      const escort = modifier === "escort" || (structuredBeats && modifier === "escort gesture");
      const gesture = modifier === "gesture" || (structuredBeats && modifier === "escort gesture");
      const agreedTrespass = modifier === "trespass";
      if (
        agreedTrespass &&
        (!structuredBeats ||
          choice?.kind !== "follow" ||
          (orderedWriter && !choice.agrees) ||
          !(choice.outingVenue || choice.helpTrespass || choice.trespass) ||
          choice.residentsOnly)
      )
        return { value: null, issue: "invalid_action_option" };
      if (modifier === "escort gesture" && !structuredBeats) return { value: null, issue: "invalid_action_option" };
      if (
        reserved === "action" &&
        (!choice ||
          action?.[1].toLowerCase() !==
            (readset.namedSpeechActions ? (choice.kind === "visit" ? "grant-entry" : "follow") : "action") ||
          !speakers.has(choice.actorId) ||
          (choice.kind === "follow" && choice.residentsOnly) ||
          (readset.namedSpeechActions && (text.match(privateNpcHandle) || /^\[[^\]\r\n]+\]\s*:/u.test(text))) ||
          (gesture &&
            (!readset.namedSpeechActions ||
              (choice.kind === "visit" ? !structuredBeats : choice.trespass) ||
              meta.length > 0)) ||
          commands.length + Number(!!visit) >= 16 ||
          (choice.kind === "visit"
            ? granted.has(choice.option) ||
              (!authoredDecisions && !!visit) ||
              readset.sceneVisitOptions?.[choice.option - 1]?.actorId !== choice.actorId
            : escort))
      ) {
        if ((choice?.kind === "follow" && choice.outingVenue) || (!choice && readset.outingVenues?.length))
          return { value: null, issue: "invalid_action_option" };
        issue = "invalid_action_option";
        continue;
      }
      const alias = !choice && !speakers.has(token) && !newcomers.has(token) ? resolveAlias(token) : undefined;
      const speakerId = choice?.actorId ?? alias?.id ?? token;
      const admission = choice ? undefined : newcomers.get(speakerId);
      if (token === "player" || speakerId === "player" || (!speakers.has(speakerId) && !admission)) {
        if (authoredDecisions) return { value: null, issue: "unknown_speaker" };
        issue = "unknown_speaker";
        continue;
      }
      if (admission) requirements.push(admission);
      if (parts) {
        const playerZone = positionAtBeat("player");
        const local = !!playerZone && positionAtBeat(speakerId) === playerZone;
        const group = readingGroup ?? id;
        for (const [i, part] of parts.entries()) {
          const partId = i === 0 ? id : "beat-" + (positions.length + 1);
          if (i > 0) positions.push(partId);
          if (!local && part.kind !== "words") {
            if (structuredBeats && part.kind === "visible" && !requirements.length) {
              const establishedVoice = scene.contactGeneration?.doorwayVoiceIds?.includes(speakerId);
              if (establishedVoice) continue;
              if (!requireEntranceViewpoint) {
                omittedUnseenAction = true;
                continue;
              }
            }
            return { value: null, issue: "invalid_dialogue_tag" };
          }
          readingGroups.set(partId, group);
          const base = { id: partId, text: part.text, requires: [...requirements] };
          const beat: Beat =
            part.kind === "words"
              ? { ...base, kind: "dialogue", speakerId }
              : part.kind === "visible"
                ? { ...base, kind: "narration", actors: [speakerId] }
                : { id: partId, text: part.text, kind: "narration", narratorOnly: true, requires: [] };
          segments.push(beat);
          playerPerceivedLocalActor ||= localContribution(beat);
          anchor = part.kind === "private" ? undefined : beat;
        }
        if (anchor?.kind === "dialogue" && local && !requirements.length) localPublicSpeech = anchor;
        plainVisible = anchor?.kind === "narration" && !requirements.length;
        continue;
      }
      const introducedName = introduction ? knownNames.get(speakerId) : undefined;
      const introductionSpeech = introducedName
        ? authoredDecisions
          ? text
          : `My name is ${introducedName}.${!authoritative && text ? " " + text : ""}`
        : "";
      if (
        (introduction &&
          (!introducedName || introductionSpeech.length > NARRATION_SEGMENT_CHARACTERS || choice || decisionTag)) ||
        (decisionTag && (choice || admission || Number(appointment) + Number(work) + Number(agenda) !== 1))
      ) {
        issue = "invalid_dialogue_tag";
        continue;
      }
      const beat: Beat = gesture
        ? { id, kind: "narration", actors: [speakerId], text, requires: requirements }
        : {
            id,
            kind: "dialogue",
            speakerId,
            text: introducedName
              ? introductionSpeech
              : appointment
                ? "Appointment offered."
                : work
                  ? "Work proposed."
                  : text,
            requires: requirements,
            ...(choice || work || agenda ? { targetId: "player" } : {}),
          };
      let valid = true;
      for (const tag of meta) {
        const index = tag.indexOf(" ");
        const kind = index < 0 ? tag : tag.slice(0, index);
        const value = tag.slice(index + 1).trim();
        const target = kind === "whisper" || kind === "to" ? actorReference(value) : value;
        if (kind === "trip") {
          const option = /^[1-9]\d*$/u.test(target) ? readset.sceneSpeechActions?.[Number(target) - 1] : undefined;
          if (
            option?.kind !== "follow" ||
            option.actorId !== speakerId ||
            !option.outingVenue ||
            option.outingVenue === "*" ||
            option.companyOnly ||
            meta.length !== 1 ||
            choice ||
            !text
          )
            return { value: null, issue: "invalid_action_option" };
          residentTripBeats.push({ venue: option.outingVenue, speaker: speakerId, beat });
        } else if (
          tag === "bedroom" &&
          meta.length === 1 &&
          !markedSpeaker &&
          !choice &&
          !proposalAnswer &&
          readset.bedroomChoices?.some((room) => room.actor === speakerId)
        )
          beat.shareBedroom = true;
        else if (tag === "decline plan" && readset.proposedTime?.actorId === speakerId) beat.declinePlan = true;
        else if (tag === "shout" && !beat.delivery) beat.delivery = "shout";
        else if (tag === "aside" && !beat.presentation) beat.presentation = "aside";
        else if (tag === "introduce" && introduction && !beat.introduceName) beat.introduceName = true;
        else if (tag === "appointment" && appointment && !beat.offerAppointment) beat.offerAppointment = true;
        else if (tag === "work" && work && !beat.offerWork) beat.offerWork = true;
        else if (tag === "agenda" && agenda && !beat.shareAgenda) beat.shareAgenda = true;
        else if (kind === "name" && !readset.explicitNpcIntroduction && index >= 0 && target && !beat.speakerLabel)
          beat.speakerLabel = target;
        else if (
          (kind === "whisper" || kind === "to") &&
          index >= 0 &&
          (target === "player" || speakers.has(target) || newcomers.has(target)) &&
          target !== speakerId &&
          !beat.delivery &&
          (beat.targetId === undefined || beat.targetId === target)
        ) {
          beat.targetId = target;
          if (kind === "whisper") beat.delivery = "whisper";
          const addressee = newcomers.get(target);
          if (addressee) requirements.push(addressee);
        } else if (tag === "remember" && readset.requestedMemory) requirements.push("remember-fact");
        else valid = false;
      }
      if (
        !valid ||
        ((choice?.kind === "visit" || introduction) && beat.presentation === "aside") ||
        (decisionTag && (beat.presentation === "aside" || (beat.targetId && beat.targetId !== "player")))
      ) {
        if (authoredDecisions) return { value: null, issue: "invalid_dialogue_tag" };
        issue = "invalid_dialogue_tag";
        continue;
      }
      if (spokenRecord && !hasWords) return { value: null, issue: "missing_spoken_part" };
      if (!readset.explicitNpcIntroduction && alias?.name && !beat.speakerLabel) beat.speakerLabel = alias.name;
      if ((appointment && (text || readset.compactSceneDecisions)) || work || agenda) {
        if (appointment) beat.compactAppointment = true;
        // These beats own their effect and exact spoken evidence.
        const record = text ? parsePrivateRecord(text) : null;
        const { line: authoredLine, ...termsRecord } = record ?? {};
        if (readset.orderedSceneBeats === 2 && typeof authoredLine === "string" && !publicSpokenPart(authoredLine))
          return { value: null, issue: "missing_spoken_part" };
        const line =
          typeof authoredLine === "string" &&
          authoredLine.trim().length > 0 &&
          authoredLine.length <= NARRATION_SEGMENT_CHARACTERS
            ? authoredLine.trim()
            : "";
        const effectId = "decision-" + beat.id;
        if (
          record &&
          (!authoredDecisions || line) &&
          !ids.has(effectId) &&
          (appointment || agenda ? keep.length < 32 : commands.length + Number(!!visit) < 16)
        ) {
          const source = [{ segment: id, act: "offer" }];
          if (agenda) {
            const { slot, available, protection } = termsRecord;
            const window = agendaWindow.safeParse(available);
            const offered =
              typeof slot === "number" && Number.isSafeInteger(slot) && slot > 0
                ? readset.agendaOptions?.[slot - 1]
                : undefined;
            const time =
              available === undefined && offered?.actorId === speakerId
                ? offered.time
                : slot === undefined && window.success
                  ? { ...window.data, venueId: "" }
                  : null;
            if (time && Object.keys(termsRecord).every((key) => ["slot", "available", "protection"].includes(key))) {
              keep.push({
                id: effectId,
                for: ["player"],
                about: [speakerId],
                class: "information",
                agenda: { actorId: speakerId, kind: "told", time, ...(window.success ? { available: true } : {}) },
                source: [{ segment: id }],
                ...(protection === undefined ? {} : { protection }),
              });
              beat.text = line;
              ids.add(effectId);
              bind(beat, effectId);
            }
          } else if (appointment && readset.agendaVenues?.length) {
            const { protection, counter, ...fields } = termsRecord;
            const prior = typeof counter === "number" ? proposals[counter - 1] : undefined;
            if (
              counter !== undefined &&
              ((readset.writerBeats !== 3 && !orderedWriter) ||
                !prior ||
                prior.kind !== "appointment" ||
                !prior.meeting ||
                prior.actor !== speakerId ||
                declaredProposals.has(Number(counter)) ||
                keep.length >= 31)
            )
              return { value: null, issue: "invalid_action_option" };
            const { destination, ...timeFields } = asRecord(fields.time);
            const location =
              readset.indexedAppointmentDestinations &&
              typeof destination === "number" &&
              Number.isSafeInteger(destination) &&
              destination > 0
                ? readset.agendaVenues.flatMap(({ id: venueId, zones }) =>
                    zones.map((zoneId) => ({ venueId, zoneId })),
                  )[destination - 1]
                : undefined;
            const indexed =
              location && !("venueId" in timeFields) && !("zoneId" in timeFields)
                ? { ...fields, time: { ...timeFields, ...location } }
                : null;
            const terms = agendaTerms.safeParse(readset.indexedAppointmentDestinations ? indexed : fields);
            if (terms.success && terms.data.time.venueId) {
              const { activity, time } = terms.data;
              const people = [speakerId, "player"];
              if (prior?.kind === "appointment") {
                const previous = prior.meeting!;
                if (
                  activity === previous.activity &&
                  time.date === previous.time.date &&
                  time.startMinute === previous.time.startMinute &&
                  time.endMinute === previous.time.endMinute &&
                  time.venueId === previous.time.venueId &&
                  (time.zoneId ?? "exterior") === (previous.time.zoneId ?? "exterior")
                )
                  return { value: null, issue: "invalid_action_option" };
                const closeId = "counter-" + id;
                if (ids.has(closeId)) return { value: null, issue: "invalid_action_option" };
                keep.push({
                  id: closeId,
                  for: prior.holders,
                  replace: prior.id,
                  closeOffer: { by: speakerId, reason: prior.signed ? "withdrawn" : "refused" },
                  source: [{ segment: id, act: prior.signed ? "withdraw" : "refuse" }],
                });
                ids.add(closeId);
                bind(beat, closeId);
                declaredProposals.add(Number(counter));
                answers.set(Number(counter), { beat: id, answer: "counter" });
              }
              const when = `${time.date} from ${workTime(time.startMinute)} to ${workTime(time.endMinute)}`;
              keep.push({
                id: effectId,
                for: people,
                about: [speakerId],
                class: "commitment",
                text: `${activity} on ${when}.`,
                offer: { proposer: speakerId, participants: people },
                agenda: { actorId: speakerId, kind: "offer", ...terms.data },
                source,
                ...(protection === undefined ? {} : { protection }),
              });
              beat.text = authoredDecisions
                ? line
                : `I can meet on ${when}. Confirm the appointment in my Agenda if it works for you.`;
              beat.targetId = "player";
              ids.add(effectId);
              bind(beat, effectId);
            }
          } else if (work && readset.access.some((row) => row.venueId === scene.placeId)) {
            const terms = venueWorkSchema.safeParse(termsRecord);
            if (terms.success && terms.data.characterId !== "player") {
              const { activity, days, startMinute, endMinute } = terms.data;
              beat.text = authoredDecisions
                ? line
                : `The proposed shift is ${activity}, ${days.join(", ")}, ${workTime(startMinute)} to ${workTime(endMinute)}.`;
              commands.push({
                id: effectId,
                type: "access.decide",
                by: speakerId,
                venue: scene.placeId,
                zone: null,
                at: id,
                source,
                decision: {
                  outcome: "access-management",
                  management: { action: "work-propose", characterId: terms.data.characterId, terms: terms.data },
                },
              });
              ids.add(effectId);
              bind(beat, effectId);
            }
          }
        }
        if (authoredDecisions && !ids.has(effectId)) return { value: null, issue: "invalid_action_option" };
        actionAnchor = beat;
      }
      if (choice) {
        if (choice.kind === "visit") {
          if (authoredDecisions) {
            granted.add(choice.option);
            const option = readset.sceneVisitOptions![choice.option - 1];
            let effectId = "grant-" + id;
            while (ids.has(effectId)) effectId += "-";
            ids.add(effectId);
            commands.push(numberedVisitCommand(option, readset.source.scene.placeId, effectId, id, escort, gesture));
            bind(beat, effectId);
          } else {
            visit = { segment: id, option: choice.option, escort };
            bind(beat, "scene-visit");
          }
          if (authoritative && !authoredDecisions) {
            const option = readset.sceneVisitOptions![choice.option - 1];
            beat.text = invitationSpeech(choice.actorId, option.venueId, option.zoneId, !!option.afterHours, escort);
          }
        } else {
          let effectId = "action-" + id;
          while (ids.has(effectId)) effectId += "-";
          ids.add(effectId);
          commands.push({
            id: effectId,
            type: "move.decide",
            who: choice.actorId,
            at: id,
            agrees: choice.agrees,
            ...(choice.to ? { to: choice.to } : {}),
            ...(choice.outingVenue ? { outingVenue: choice.outingVenue } : {}),
            ...(choice.trespass || agreedTrespass ? { trespass: true } : {}),
            source: [{ segment: id, ...(gesture ? { perceive: { kind: "seen", by: ["player"] } } : {}) }],
          });
          bind(beat, effectId);
          if (authoritative && !authoredDecisions && !choice.outingVenue)
            beat.text = followSpeech(choice.agrees, choice.to, !!choice.trespass);
        }
        actionAnchor = beat;
      }
      if (authoritative && introduction) actionAnchor = beat;
      anchor = beat;
    }
    if (proposalAnswer) {
      if (!anchor || anchor.kind !== "dialogue" || !anchor.text.trim())
        return { value: null, issue: "missing_proposal_answer" };
      const { number, answer } = proposalAnswer;
      answers.set(number, { beat: id, answer });
      if (answer === "agree" || answer === "decline" || answer === "withdraw") {
        const effect = proposalEffect(proposals[number - 1], answer, id);
        const list = effect.command ? commands : keep;
        const record = effect.command ?? effect.keep!;
        if (list.length >= (effect.command ? 16 : 32) || ids.has(record.id))
          return { value: null, issue: "reply_limits" };
        list.push(record);
        ids.add(record.id);
        bind(anchor, record.id);
      }
    }
    if (anchor) {
      segments.push(anchor);
      playerPerceivedLocalActor ||= localContribution(anchor);
    }
    if (readset.orderedSceneBeats === 2 && anchor) {
      const actor =
        arrivingActor ??
        (anchor.kind === "dialogue" &&
        !meta.length &&
        !marked &&
        !anchor.requires.length &&
        !proposalAnswer &&
        !encounterBeat &&
        !startsFarewell
          ? anchor.speakerId
          : undefined);
      if (typeof actor === "string")
        nextSpeech = { index: index + (arrivingActor ? 2 : 1), actor, group: readingGroups.get(id) ?? id };
    }
    plainVisible =
      !!readset.witnessedSceneNarration && anchor?.kind === "narration" && !marked && !anchor.requires.length;
    if (
      hasWords &&
      anchor?.kind === "dialogue" &&
      !anchor.presentation &&
      anchor.delivery !== "whisper" &&
      !anchor.requires.length &&
      !marked &&
      typeof anchor.speakerId === "string" &&
      scene.zoneId &&
      positionAtBeat(anchor.speakerId) === scene.zoneId
    )
      localPublicSpeech = anchor;
  }
  const all = positions.map((id) => segments.find((beat) => beat.id === id) ?? { id });
  for (const [position, layout] of paragraphs) {
    const part = all[position];
    if (part && "text" in part && part.text === layout.text) part.paragraphStarts = layout.starts;
  }
  if (proposals.length) {
    // A fully specified native decision already identifies its topic. Give it the same evidence and publication checks.
    const bound = bindSceneSourcePositions({ segments: all, commands, keep }, true, readset.recognizeDirectOfferSpeech);
    for (const effect of [
      ...(bound.commands as Record<string, unknown>[]),
      ...(bound.keep as Record<string, unknown>[]),
    ]) {
      if (
        (effect.retire || effect.current === false || effect.text === null) &&
        proposals.some(
          (p) =>
            (p.kind === "offer" || p.kind === "appointment" || p.kind === "booking") &&
            typeof effect.replace === "string" &&
            (p.id === effect.replace || p.refs.includes(effect.replace)),
        )
      )
        return { value: null, issue: "missing_proposal_answer" };
      const index = proposals.findIndex((p) => matchesProposalEffect(p, effect));
      if (index < 0) continue;
      const previous = answers.get(index + 1);
      if (
        previous &&
        effect.id === "decision-" + previous.beat &&
        (previous.answer === "agree" || previous.answer === "decline" || previous.answer === "withdraw")
      )
        continue;
      if (previous?.answer === "counter" && effect.id === "counter-" + previous.beat) continue;
      if (structuredBeats) return { value: null, issue: "missing_proposal_answer" };
      const decidingSources = Array.isArray(effect.source)
        ? effect.source
            .map(asRecord)
            .filter((source) => effect.type || source.act === (effect.accept ? "accept" : "refuse"))
            .map((source) => source.segment)
        : [];
      const beat = segments.findLast(
        (row) =>
          row.kind === "dialogue" &&
          row.speakerId === proposals[index].actor &&
          (effect.at !== undefined ? row.id === effect.at : decidingSources.includes(row.id)),
      );
      const answer =
        effect.type === "access.decide"
          ? asRecord(asRecord(effect.decision).management).accept
          : effect.type === "residence.decide"
            ? effect.approved
            : effect.accept === proposals[index].actor
              ? true
              : asRecord(effect.closeOffer).reason === "refused"
                ? false
                : undefined;
      if (
        previous ||
        typeof answer !== "boolean" ||
        !beat ||
        beat.kind !== "dialogue" ||
        beat.speakerId !== proposals[index].actor ||
        typeof effect.id !== "string"
      )
        return { value: null, issue: "missing_proposal_answer" };
      bind(beat, effect.id);
      requiredDecisionBeats.push(beat.id);
      answers.set(index + 1, { beat: beat.id, answer: answer ? "agree" : "decline" });
    }
    if ([...declaredProposals].some((n) => !answers.has(n)) || (otherTopic && answers.size > 0))
      return { value: null, issue: "missing_proposal_answer" };
  }
  if (residentTripBeats.length) {
    const last = residentTripBeats.at(-1)!;
    const actors = residentTripBeats.map((row) => row.speaker);
    if (
      actors.length < 2 ||
      actors.length > 4 ||
      new Set(actors).size !== actors.length ||
      residentTripBeats.some((row) => row.venue !== last.venue) ||
      segments.slice(segments.indexOf(last.beat) + 1).some((row) => row.kind !== "narration")
    )
      return { value: null, issue: "invalid_action_option" };
    const effectId = "trip-" + last.beat.id;
    commands.push({
      id: effectId,
      type: "venue.trip",
      actors,
      venue: last.venue,
      at: last.beat.id,
      source: residentTripBeats.map(({ beat }) => ({ segment: beat.id })),
    });
    for (const { beat } of residentTripBeats) bind(beat, effectId);
  }
  if (
    requireEntranceViewpoint &&
    [...nativeAnchors].some(
      (beat) =>
        !commands.some(
          (cmd) =>
            cmd.at === beat.id &&
            typeof cmd.id === "string" &&
            beat.requires.includes(cmd.id) &&
            (cmd.type === "move" || cmd.type === "depart" || cmd.type === "npc.admit"),
        ),
    )
  )
    return { value: null, issue: "missing_entrance_viewpoint" };
  const playable = authoritative ? segments.filter(({ text }) => text.length > 0) : segments;
  // A remote voice and an unseen action alone cannot establish a local encounter.
  if (omittedUnseenAction && !playerPerceivedLocalActor) return { value: null, issue: "invalid_dialogue_tag" };
  if (
    readset.automaticTrespass === 2 &&
    !playable.some(({ id }) => id === encounterBeats.quiet || id === encounterBeats.response)
  )
    return { value: null, issue: "missing_encounter_response" };
  if (structuredBeats && issue) return { value: null, issue };
  if (requiredDecisionBeats.some((id) => !playable.some((beat) => beat.id === id)))
    return { value: null, issue: "invalid_action_option" };
  const readSurroundings = (prose: string) =>
    plainNarration(prose, readset.relaxedNarrationProse ? "relaxed" : "strict", markedNarrationHeader);
  if (!playable.length) {
    if (readset.finalResidentCrossings && omittedProsePart) return { value: null, issue: omittedProsePart };
    if (requireEntranceViewpoint || (readset.groundedEntrance && !readset.witnessedSceneNarration))
      return { value: null, issue: issue ?? "no_playable_lines" };
    const plain = readSurroundings(
      otherTopic ? lines.filter((line) => !/^\[proposals\]\s*:/iu.test(line)).join("\n") : content,
    );
    const narration = readset.orderedSceneBeats
      ? plain.narration?.map((part) => ({ ...part, readingBeat: "surroundings" }))
      : plain.narration;
    if (narration)
      return { value: { segments: narration, ...(proposals.length ? { proposalAnswers: [] } : {}) }, repaired: true };
    if (content.trimStart().startsWith("\x60\x60\x60")) issue = "fenced_reply";
    return { value: null, issue: issue ?? plain.issue ?? "no_playable_lines" };
  }
  // The writer numbers tagged beats. Keep prefatory surroundings out of that index and away from action anchors.
  let preface: Beat[] = [];
  if (readset.orderedSceneBeats && leadingLines) {
    if ((readset.groundedEntrance && !readset.witnessedSceneNarration) || readset.visitorIntroductionFarewell)
      return { value: null, issue: "invalid_dialogue_tag" };
    // Direct quotation in an unmarked preface has no established speaker.
    if (lines.slice(0, leadingLines).some((line) => unmarkedQuotation.test(line)))
      return { value: null, issue: "structured_reply" };
    // Leading unmarked lines map directly to physical lines. Preserve the writer's paragraph breaks.
    const opening: string[] = [];
    let remaining = leadingLines;
    for (const line of content.trimStart().split(/\r\n|[\r\n\u2028\u2029]/u)) {
      opening.push(line);
      if (line.trim() && --remaining === 0) break;
    }
    const prefix = readSurroundings(opening.join("\n"));
    if (!prefix.narration) return { value: null, issue: prefix.issue ?? "structured_reply" };
    preface = prefix.narration.map((beat, i) => ({ ...beat, id: "preface-" + (i + 1) }));
  }
  // Bind positional citations before any invalid beat can be removed or change a later line's number.
  if (readset.orderedSceneBeats) {
    for (const part of playable) {
      // A labeled part can acquire an explicit cue or native effect with its own routing.
      if (
        part.afterSpeech &&
        (part.sound ||
          (part.staging !== undefined && !(Array.isArray(part.staging) && part.staging.length === 0)) ||
          part.requires.length)
      )
        delete part.afterSpeech;
      part.readingBeat = readingGroups.get(part.id) ?? part.id;
    }
    for (const part of preface) part.readingBeat = "surroundings";
  }
  const raw = bindSceneSourcePositions(
    {
      segments: all,
      ...(proposals.length ? { proposalAnswers: [...answers].map(([number, val]) => ({ number, ...val })) } : {}),
      ...(cueRejected ? { cueRejected: true } : {}),
      keep,
      commands,
      ...(visit ? { visit } : {}),
    },
    true,
    readset.recognizeDirectOfferSpeech,
  );
  // Keep command and citation anchors tied to their exact original words and positions.
  let available = MAX_NARRATION_SEGMENTS - playable.length - preface.length;
  const mixed = new Map<Beat, Exclude<ReturnType<typeof quotedPassages>, undefined>>();
  const spokenReports = new Set<Beat>();
  const simpleAsides = new Map<Beat, RegExpExecArray>();
  if (readset.normalizedSceneHeaders && !readset.orderedSceneBeats) {
    for (const beat of playable) {
      if (beat.kind !== "dialogue") continue;
      const simple = quotedInlineAside.exec(beat.text);
      if (simple) {
        simpleAsides.set(beat, simple);
        // Both passages have this speaker and delivery. A citation keeps the complete utterance together.
        beat.text = simple[1] + " " + simple[2];
        continue;
      }
      const aside = trailingAside.exec(beat.text);
      if (aside) {
        const main = /^"[^"“”]+"$|^“[^"“”]+”$/u.test(aside[1])
          ? [{ speech: true, text: aside[1] }]
          : quotedPassages(aside[1]);
        if (!main || beat.presentation) return { value: null, issue: "invalid_dialogue_tag" };
        mixed.set(beat, [...main, { speech: true, text: aside[2], aside: true }]);
        continue;
      }
      const parts = quotedPassages(beat.text);
      if (parts !== undefined) mixed.set(beat, parts);
      else if (/['‘]/u.test(beat.text)) {
        // Single-quoted passages may report someone else's words. Inspect the
        // boundaries without changing the fiction or treating contractions as quotes.
        const outer = /^(?:"([^"“”]+)"|“([^"“”]+)”)$/u.exec(beat.text);
        const inner = outer?.[1] ?? outer?.[2] ?? beat.text;
        if (/["“”]/u.test(inner)) continue;
        const boundaries = inner.replace(/(?<![\p{L}\p{N}])['‘]|['’](?![\p{L}\p{N}])/gu, '"');
        if (quotedPassages(boundaries) !== undefined) {
          if (outer) spokenReports.add(beat);
          mixed.set(beat, null);
        }
      }
    }
  }
  for (const parts of mixed.values()) if (parts) available -= parts.length - 1;
  if (available < 0) return { value: null, issue: "reply_limits" };
  const recoverAsides = !readset.orderedSceneBeats && available > 0 && !commands.length && !visit;
  const hasUnnumbered = Boolean(preface.length || unnumberedNarration.size);
  if (!hasUnnumbered && !recoverAsides && !mixed.size && !simpleAsides.size)
    return {
      value: { ...raw, segments: playable },
      ...(omittedProsePart ? { repaired: true as const, issue: omittedProsePart } : {}),
    };
  const cited = new Set<unknown>();
  const required = new Set<unknown>(requiredDecisionBeats);
  const nativeCommands = raw.commands as Record<string, unknown>[];
  const privateEffects = [...(raw.keep as Record<string, unknown>[]), ...nativeCommands];
  const splitIds = new Set(
    [...mixed].flatMap(([beat, parts]) => (parts ?? [null]).map((_, index) => beat.id + "-part-" + index)),
  );
  for (const id of unnumberedNarration) splitIds.add(id);
  for (const beat of preface) splitIds.add(beat.id);
  const dependencies = new Set(playable.flatMap((beat) => beat.requires));
  if (visit) required.add(visit.segment);
  for (const proposal of privateEffects) {
    const decision =
      nativeCommands.includes(proposal) ||
      dependencies.has(String(proposal.id)) ||
      proposal.class === "commitment" ||
      isSceneDecisionKeep(proposal);
    const anchors = decision ? required : cited;
    if (hasUnnumbered && (typeof proposal.at === "number" || splitIds.has(String(proposal.at))))
      return { value: null, issue: "invalid_action_option" };
    anchors.add(proposal.at);
    if (!Array.isArray(proposal.source)) continue;
    for (const [index, reference] of proposal.source.entries()) {
      const { segment, ground, quote } = asRecord(reference);
      const { before, after } = asRecord(asRecord(ground).at);
      // Later validation can resolve these again. A split must not make an unresolved source valid.
      const unresolved = [typeof reference === "string" ? reference : segment, before, after].some(
        (position) => typeof position === "number" || (typeof position === "string" && splitIds.has(position)),
      );
      if (quote !== undefined || unresolved) {
        if (!hasUnnumbered && !mixed.size && !simpleAsides.size) return { value: { ...raw, segments: playable } };
        if (anchors === required) return { value: null, issue: "invalid_dialogue_tag" };
        // Preserve the failed citation through the second binding pass. The
        // decoder never assigns this label to a playable beat.
        proposal.source[index] = { segment: "unresolved-source" };
        continue;
      }
      anchors.add(typeof reference === "string" ? reference : segment);
      anchors.add(before);
      anchors.add(after);
    }
  }
  const recovered: Beat[] = [...preface];
  for (const beat of playable) {
    const parts = mixed.get(beat);
    if (
      (parts !== undefined || simpleAsides.has(beat)) &&
      (required.has(beat.id) ||
        beat.introduceName ||
        beat.offerWork ||
        beat.offerAppointment ||
        beat.compactAppointment ||
        beat.shareAgenda ||
        beat.shareBedroom ||
        beat.declinePlan ||
        beat.id === MARI_FAREWELL_BEAT ||
        beat.requires.some((id) => !commands.some((command) => command.id === id && command.type === "npc.admit")))
    )
      return { value: null, issue: "invalid_dialogue_tag" };
    if (parts !== undefined) {
      if (parts === null) {
        // An outer pair identifies the whole report as audible speech. The
        // decision check above still protects the people quoted inside it.
        if (spokenReports.has(beat)) {
          recovered.push(beat);
          continue;
        }
        // Keep indeterminate chatter together for people at its source. A
        // citation of the whole passage cannot establish exact words or action.
        recovered.push({ ...beat, id: cited.has(beat.id) ? beat.id + "-part-0" : beat.id, localPassage: true });
        continue;
      }
      let lastSpeech = beat.id;
      for (const [index, part] of parts.entries()) {
        // A reference to the whole mixed line cannot become proof from its first
        // words. The normal optional-evidence check records the unresolved source.
        const id = index === 0 && !cited.has(beat.id) ? beat.id : beat.id + "-part-" + index;
        if (id !== beat.id && (cited.has(id) || required.has(id)))
          return { value: null, issue: "invalid_dialogue_tag" };
        if (part.speech) {
          const speech: Beat = { ...beat, id, text: part.text, ...(part.aside && { presentation: "aside" }) };
          if (index > 0) delete speech.staging;
          recovered.push(speech);
          lastSpeech = id;
        } else {
          recovered.push({ kind: "narration", id, text: part.text, afterSpeech: lastSpeech, requires: beat.requires });
        }
      }
      continue;
    }
    const asideId = beat.id + "-aside";
    if (
      !recoverAsides ||
      !available ||
      beat.kind !== "dialogue" ||
      beat.presentation ||
      beat.requires.length ||
      cited.has(beat.id) ||
      cited.has(asideId)
    ) {
      recovered.push(beat);
      continue;
    }
    const match = simpleAsides.get(beat) ?? quotedInlineAside.exec(beat.text);
    if (!match) {
      recovered.push(beat);
      continue;
    }
    const [, main, aside] = match;
    available--;
    recovered.push(
      { ...beat, text: main },
      {
        id: asideId,
        kind: "dialogue",
        speakerId: beat.speakerId,
        text: aside,
        presentation: "aside",
        ...(beat.delivery ? { delivery: beat.delivery } : {}),
        ...(beat.targetId ? { targetId: beat.targetId } : {}),
        requires: [],
      },
    );
  }
  return {
    value: { ...raw, segments: recovered },
    ...(omittedProsePart || recovered.length > playable.length ? { repaired: true } : {}),
    ...(omittedProsePart ? { issue: omittedProsePart } : {}),
  };
}
