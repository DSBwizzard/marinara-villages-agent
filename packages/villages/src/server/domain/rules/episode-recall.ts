import type { ContinuityEvidence, ContinuityHolder } from "../models/continuity-model.js";
import type { AcceptedEpisode } from "../models/episode-model.js";
import type { VillageState } from "../models/world.js";
import { actorContinuityEvidence, continuityHolderKey, continuitySourceUnit } from "./continuity.js";
import { continuityActor } from "./continuity-actors.js";
import { episodeUnit } from "../decoding/episode-codec.js";
import { episodeContextActors, episodeContextRooms } from "./episode-sources.js";
import {
  actorEpisodeView,
  privateListener,
  recallEpisodeSpeech,
  recallEpisodeMail,
  type selectEpisodeHistory,
} from "./episodes.js";
import { memoryHash } from "./memory-integrity.js";
import { rankRecallText } from "./continuity-retrieval.js";
import type { RecallPriority } from "./recall-priority.js";
import { recallTerms } from "./text-recall.js";
import { inlineSceneCaption, sceneQuotedPassage, sceneReadingId, splitParagraphBeat } from "./scene-quoted-passage.js";
type Actor = Extract<ContinuityHolder, { kind: "actor" }>;

/** Scene and correspondence prompts share exact perception and inherited private-context provenance. */
export function projectEpisodeRecall(
  state: VillageState,
  episode: AcceptedEpisode,
  view: ReturnType<typeof selectEpisodeHistory>["episodes"][number],
  holders: Actor[],
  actors: Actor[],
  contextScopes: Map<string, string>,
  sourceAlias: () => string,
) {
  const part = {
    sources: {} as Record<string, ContinuityEvidence>,
    provenance: {} as Record<string, string[]>,
    episodeIds: [episode.id],
  };
  const aliases: { ref: string; holder: string; evidence: ContinuityEvidence }[] = [];
  // Keep old playback and Repair units intact. The original mixed span cannot certify the clipped words.
  const clippedSpeech = new Map<string, string>();
  for (const line of episode.segments) {
    if (line.role !== "assistant" || line.kind !== "dialogue" || (line.delivery && line.delivery !== "ordinary"))
      continue;
    const passage = sceneQuotedPassage(line.content);
    if (passage)
      clippedSpeech.set(
        line.id,
        passage.parts
          .filter((part) => part.kind === "speech")
          .map((part) => part.text)
          .join(" "),
      );
  }
  for (const holder of holders) {
    const own = actorEpisodeView(episode, state.continuity, holder, state.episodes);
    if (!own) continue;
    const inputs = view.groundedInput.filter((input) => input.for === holder.id);
    const letters = own.letters.filter((letter) =>
      view.letters?.some((row) => row.id === letter.id && row.text === letter.text && row.knownBy.includes(holder.id)),
    );
    const witnessedLines = own.segments.filter((line) =>
      view.segments.some(
        (row) =>
          row.id === line.id &&
          (("text" in row && row.text === line.text && row.perceivedBy[holder.id] === line.channel) ||
            row.projections.some(
              (projection) =>
                projection.for === holder.id && projection.text === line.text && projection.channel === line.channel,
            )),
      ),
    );
    const eligible = episode.grounding.flatMap((source) => {
      if (clippedSpeech.has(source.unitId)) return [];
      try {
        const projected = actorContinuityEvidence(source, holder.id);
        return inputs.some((row) => row.id === source.id && row.text === projected.excerpt) ||
          (source.kind === "written" &&
            letters.some((row) => row.id === source.unitId && row.text === projected.excerpt)) ||
          witnessedLines.some(
            (row) =>
              row.id === source.unitId &&
              row.text === projected.excerpt &&
              row.channel === projected.perceptions[0]?.channel,
          )
          ? [projected]
          : [];
      } catch {
        return [];
      }
    });
    for (const segment of witnessedLines)
      if (!clippedSpeech.has(segment.id) && !eligible.some((source) => source.unitId === segment.id)) {
        const source = recallEpisodeSpeech(episode, segment.id, state.continuity, holder, state.episodes);
        if (source) eligible.push(source);
      }
    for (const letter of letters)
      if (!eligible.some((source) => source.unitId === letter.id)) {
        const source = recallEpisodeMail(episode, letter.id, state.continuity, holder, state.episodes);
        if (source) eligible.push(source);
      }
    const key = continuityHolderKey(holder);
    part.provenance[key] = [
      ...new Set([
        ...eligible.map(continuitySourceUnit),
        ...witnessedLines
          .filter(
            (row) =>
              row.channel !== "sound-only" &&
              episode.segments.some((line) => line.id === row.id && line.content === row.text),
          )
          .map((row) => episodeUnit(episode, row.id)),
      ]),
    ];
    for (const source of eligible) {
      const ref = sourceAlias();
      part.sources[ref] = source;
      aliases.push({ ref, holder: holder.id, evidence: source });
    }
  }
  const segments = view.segments.flatMap((line) => {
    if (!("gmOnlyText" in line)) return [line];
    const scopes = [...episode.actors, ...episodeContextActors(episode)].filter(
      (holder) => episode.holderDependencies?.[continuityHolderKey({ kind: "actor", ...holder })]?.[line.id]?.length,
    );
    if (
      scopes.some((holder) => {
        const incarnation = contextScopes.get(holder.id) ?? continuityActor(state, holder.id)?.incarnation;
        return incarnation && incarnation !== holder.incarnation;
      })
    ) {
      const perceived = { ...line };
      delete perceived.gmOnlyText;
      return line.projections.length ? [perceived] : [];
    }
    for (const holder of scopes) {
      contextScopes.set(holder.id, holder.incarnation);
      const key = continuityHolderKey({ kind: "actor", ...holder });
      (part.provenance[key] ??= []).push(episodeUnit(episode, line.id));
    }
    return [line];
  });
  const gmUnits = segments.filter((row) => "gmOnlyText" in row).map((row) => episodeUnit(episode, row.id));
  for (const holder of [...(episode.room ? [episode.room] : []), ...episodeContextRooms(episode)]) {
    const key = continuityHolderKey(holder),
      units = [...segments.map((line) => line.id), ...(view.letters ?? []).map((letter) => letter.id)].filter(
        (unit) => episode.holderDependencies?.[key]?.[unit]?.length,
      );
    if (units.length)
      part.provenance[key] = [
        ...new Set([...(part.provenance[key] ?? []), ...units.map((unit) => episodeUnit(episode, unit))]),
      ];
  }
  for (const holder of holders.filter((holder) =>
    actors.some((actor) => continuityHolderKey(actor) === continuityHolderKey(holder)),
  )) {
    const key = continuityHolderKey(holder);
    part.provenance[key] = [...new Set([...(part.provenance[key] ?? []), ...gmUnits])];
  }
  const sourceRefs = (holder: string, unit: string, text: string) =>
    aliases
      .filter((row) => row.holder === holder && row.evidence.unitId === unit && row.evidence.excerpt === text)
      .map(({ ref, evidence }) => ({ ref, ...(evidence.act ? { act: evidence.act } : {}) }));
  const named = new Set([
    ...segments.map((line) => line.speakerId),
    ...(view.letters ?? []).flatMap((letter) => [letter.fromId, letter.toId]),
    ...aliases.flatMap((alias) => (alias.evidence.actorId ? [alias.evidence.actorId] : [])),
  ]);
  const formerActors = episode.actors
    .filter((actor) => named.has(actor.id) && continuityActor(state, actor.id)?.incarnation !== actor.incarnation)
    .map((actor) => actor.id);
  const interaction = {
    ...view,
    gmPrivateInput: { withheld: true as const },
    ...(formerActors.length ? { formerActors } : {}),
    ...(view.letters
      ? {
          letters: view.letters.map((letter) => ({
            ...letter,
            knownBy: Object.fromEntries(
              letter.knownBy.map((id) => [id, { source: sourceRefs(id, letter.id, letter.text) }]),
            ),
          })),
        }
      : {}),
    groundedInput: view.groundedInput.map((row) => ({
      ...row,
      source: aliases
        .filter((alias) => alias.holder === row.for && alias.evidence.id === row.id)
        .map((alias) => alias.ref),
    })),
    segments: segments.map((row) => ({
      ...row,
      ...("text" in row && clippedSpeech.has(row.id) ? { text: clippedSpeech.get(row.id)! } : {}),
      perceivedBy: Object.fromEntries(
        Object.entries(row.perceivedBy).map(([id, channel]) => [
          id,
          { channel, source: sourceRefs(id, row.id, "text" in row ? row.text : "") },
        ]),
      ),
      projections: row.projections
        .filter((projection) => projection.channel !== "words" || !clippedSpeech.has(row.id))
        .map((projection) => ({ ...projection, source: sourceRefs(projection.for, row.id, projection.text) })),
    })),
  };
  return { ...part, interaction };
}

// Only the passage reader splits a single paragraph under this exact beat ID.
// Keep the evidence separate. Change spacing only in the complete, unchanged view.
function sharedParagraphs(episode: AcceptedEpisode, reply: string[], audience: readonly string[]) {
  const paragraphs: string[] = [];
  for (const [i, text] of reply.entries()) {
    const opening = episode.segments[i - 1],
      rest = episode.segments[i];
    const previous = paragraphs.length - 1;
    if (
      rest.readingBeat &&
      rest.readingBeat === opening?.readingBeat &&
      opening.kind === "dialogue" &&
      rest.kind === "narration" &&
      !rest.contributorId &&
      !rest.performedBy &&
      !rest.respondentId &&
      [opening, rest].every(
        (line) =>
          !line.viaDoorway &&
          !line.contactReport &&
          !line.targetId &&
          !line.soundOnly &&
          !line.suggestsPlan &&
          line.zoneId === episode.room?.zoneId &&
          line.heardBy.length === audience.length &&
          audience.every((id) => line.heardBy.includes(id)),
      ) &&
      rest.readingBeat === sceneReadingId(episode.id, splitParagraphBeat(previous))
    )
      paragraphs[previous] += " " + text;
    else paragraphs.push(text);
  }
  return paragraphs;
}

type SceneView = ReturnType<typeof selectEpisodeHistory>["episodes"][number];
export type WitnessedContribution = {
  view: SceneView;
  input: boolean;
  id?: string;
  text: string;
  formerSpeaker?: string;
  intactNarration?: true;
  suggestsPlan?: true;
};

/** Read-only history. Every retained line keeps its own witnesses and Repair ancestry. */
export function sharedSceneExchange(
  state: VillageState,
  episode: AcceptedEpisode,
  view: SceneView,
  audience: readonly string[],
  scopes: Map<string, string>,
  playerLabel: string,
  performerLabel: (id: string) => string | undefined,
  currentRoomNames?: ReadonlyMap<string, string>,
  contributions?: WitnessedContribution[],
) {
  // A later arrival cannot erase public words. A missing projection alone is never proof of arrival:
  // someone already present may have missed a line or had it corrected in Repair.
  function publicWords(heard: (id: string) => boolean, index: number) {
    const present = audience.filter(heard);
    if (present.length === audience.length) return { present, prefix: "" };
    if (!currentRoomNames || present.length < 2 || !present.includes("player")) return;
    const later = audience.filter((id) => !present.includes(id));
    if (audience.some((id) => id !== "player" && !currentRoomNames.has(id))) return;
    if (
      later.some(
        (id) =>
          episode.actors.some((a) => a.id === id) &&
          !episode.commandReceipts.some((r) => r.targetId === id && r.admission && r.admission.segment > index),
      )
    )
      return;
    const names = (ids: string[]) =>
      ids
        .filter((id) => id !== "player")
        .map((id) => currentRoomNames.get(id))
        .join(", ");
    return {
      present,
      prefix: "[Heard by player and " + names(present) + " before " + names(later) + " joined] ",
    };
  }
  let splitAudience = false;
  // Provenance also covers sound and indirect dependencies. Only visible,
  // attributed contributions can support a private reaction in this exchange.
  const witnessed = new Set<string>();
  const inputs = new Map<string, { words: string; speech: string }>();
  const provenance: Record<string, string[]> = {};
  const add = (key: string, unit: string) => {
    (provenance[key] ??= []).push(unit);
  };
  const original = [
    ...episode.actors.map((actor) => ({ kind: "actor" as const, ...actor })),
    ...episodeContextActors(episode),
  ];
  const dependencies = [...original, ...(episode.room ? [episode.room] : []), ...episodeContextRooms(episode)];
  for (const row of view.groundedInput) {
    if (inputs.has(row.id) || row.channel !== "words") continue;
    const proof = episode.grounding.find(
      (source) => source.id === row.id && source.kind === "speech" && source.actorId === "player",
    );
    if (!proof) continue;
    const words = publicWords(
      (id) =>
        view.groundedInput.some(
          (r) => r.id === row.id && r.for === id && r.channel === "words" && r.text === row.text,
        ) && proof.perceptions.some((r) => r.actorId === id && r.channel === "words" && r.text === row.text),
      -1,
    );
    if (!words) continue;
    if (
      words.prefix &&
      (privateListener(episode, proof) ||
        proof.moment?.index !== 0 ||
        proof.moment.side !== "before" ||
        !words.present.every((id) => proof.positions?.[id] === episode.room?.zoneId) ||
        proof.perceptions.some((p) => audience.includes(p.actorId) && !words.present.includes(p.actorId)))
    )
      continue;
    if (words.prefix) splitAudience = true;
    // Keep the search cue independent of the captions and the witness list.
    witnessed.add(continuitySourceUnit(proof));
    contributions?.push({ view, input: true, id: row.id, text: row.text });
    const quoted = JSON.stringify(row.text);
    inputs.set(row.id, { words: quoted, speech: words.prefix + playerLabel + ": " + quoted });
    for (const holder of original.filter((holder) => words.present.includes(holder.id)))
      add(continuityHolderKey(holder), continuitySourceUnit(proof));
  }
  const beforeReply = contributions?.length;
  let reply: string[] = [];
  const heardSpeech = new Set<number>();
  let heardSound = false;
  for (const row of view.segments) {
    const line = episode.segments.find((part) => part.id === row.id);
    if (
      !line ||
      line.narratorOnly ||
      line.contactHidden ||
      line.kind === "whisper" ||
      line.presentation === "aside" ||
      (line.delivery && line.delivery !== "ordinary") ||
      (line.targetId &&
        !(line.viaDoorway && line.targetId === "player" && line.kind === "dialogue") &&
        !(
          line.kind === "dialogue" &&
          audience.every((id) => id === line.speakerId || id === line.targetId) &&
          episode.commandReceipts.some(
            (receipt) =>
              audience.every((id) => receipt.witnesses.includes(id)) &&
              episode.dependencies["native:" + receipt.id]?.includes(episodeUnit(episode, line.id)),
          )
        ))
    )
      continue;
    const channel = line.kind === "dialogue" ? "words" : line.kind === "narration" ? "sight" : undefined;
    const words =
      channel === "words" && "text" in row
        ? publicWords((id) => row.perceivedBy[id] === "words", episode.segments.indexOf(line))
        : undefined;
    if (
      words?.prefix &&
      (line.targetId ||
        line.viaDoorway ||
        line.contactReport ||
        line.soundOnly ||
        line.zoneId !== episode.room?.zoneId ||
        !words.present.includes(line.speakerId) ||
        line.heardBy.some((id) => audience.includes(id) && !words.present.includes(id)))
    )
      continue;
    const visible =
      !!words || (channel === "sight" && "text" in row && audience.every((id) => row.perceivedBy[id] === channel));
    const sound = line.soundOnly?.text;
    const heard =
      !!sound &&
      audience.every((id) =>
        row.projections.some((r) => r.for === id && r.channel === "sound-only" && r.text === sound),
      );
    if (!visible && !heard) continue;
    if (visible && "text" in row && channel === "words" && sceneQuotedPassage(row.text)) continue;
    const relevant = dependencies.filter(
      (holder) =>
        (holder.kind === "actor" && (words?.present ?? audience).includes(holder.id)) ||
        !!episode.holderDependencies?.[continuityHolderKey(holder)]?.[line.id]?.length,
    );
    if (
      relevant.some(
        (holder) =>
          holder.kind === "actor" &&
          (scopes.get(holder.id) ?? continuityActor(state, holder.id)?.incarnation ?? holder.incarnation) !==
            holder.incarnation,
      )
    )
      continue;
    for (const holder of relevant) {
      if (holder.kind === "actor") scopes.set(holder.id, holder.incarnation);
      add(continuityHolderKey(holder), episodeUnit(episode, line.id));
    }
    if (visible && "text" in row) {
      // Only a jointly witnessed action can identify a performer. A portrait,
      // a paragraph heading and the original Do attempt cannot supply one.
      const actor = line.performedBy;
      const performer =
        channel === "sight" &&
        actor &&
        audience.includes(actor) &&
        row.text === line.content &&
        episode.actors.some((a) => a.id === actor && a.incarnation === continuityActor(state, actor)?.incarnation) &&
        audience.every((id) =>
          episode.grounding.some(
            (source) =>
              source.unitId === line.id &&
              source.kind === "observation" &&
              source.actorId === actor &&
              source.perceptions.some((p) => p.actorId === id && p.channel === "sight" && p.text === line.content),
          ),
        )
          ? performerLabel(actor)
          : undefined;
      if (row.text === line.content && ((channel === "words" && line.speakerId && line.name) || performer)) {
        witnessed.add(episodeUnit(episode, line.id));
        contributions?.push({
          view,
          input: false,
          id: line.id,
          text: row.text,
          ...(channel === "words" && line.suggestsPlan && { suggestsPlan: true as const }),
          ...(channel === "words" && !audience.includes(line.speakerId) && { formerSpeaker: line.name }),
        });
      }
      const contribution =
        line.contributorId &&
        row.text === line.content &&
        episode.actors.some(
          (actor) =>
            actor.id === line.contributorId && actor.incarnation === continuityActor(state, actor.id)?.incarnation,
        );
      // Preserve witnessed wording as speech. A caption on a mixed
      // contribution is not testimony that every sentence is a fact.
      const caption =
        line.respondentId && line.name && row.text === line.content
          ? inlineSceneCaption(row.text, line.name, "history")
          : channel === "sight" &&
              !line.contributorId &&
              !line.performedBy &&
              !line.respondentId &&
              /^Name: ["“]/u.test(row.text)
            ? // Older replies copied the example caption. Preserve the whole
              // passage as text without modeling an unidentified speaker.
              "Unattributed text: " + JSON.stringify(row.text)
            : undefined;
      const content = channel === "words" && !/^["“]/u.test(row.text) ? "“" + row.text + "”" : (caption ?? row.text);
      if (words?.prefix) splitAudience = true;
      if (channel === "words") heardSpeech.add(reply.length);
      reply.push(
        performer
          ? performer + " (witnessed action): " + content
          : (words?.prefix ?? "") +
              ((channel === "words" || contribution) && line.name ? line.name + ": " + content : content),
      );
    } else if (heard) {
      heardSound = true;
      reply.push("Sound only: " + sound);
    }
  }
  // Distinguish a spoken cue from a sound actually heard, using only the shared projection.
  if (heardSound) for (const index of heardSpeech) reply[index] = "Speech: " + reply[index];
  const intact =
    !heardSound &&
    !splitAudience &&
    reply.length === episode.segments.length &&
    view.segments.length === reply.length &&
    view.segments.every(
      (row, i) => row.id === episode.segments[i].id && "text" in row && row.text === episode.segments[i].content,
    );
  if (intact) reply = sharedParagraphs(episode, reply, audience);
  // Older and single-voice replies may contain only narration. Keep an
  // intact shared account together, without certifying a speaker or deed.
  if (
    contributions &&
    contributions.length === beforeReply &&
    inputs.size &&
    intact &&
    reply.length &&
    episode.segments.every((line) => line.kind === "narration" && !line.contactReport && !line.soundOnly)
  ) {
    contributions.push({ view, input: false, text: reply.join("\n\n"), intactNarration: true });
  }
  return {
    splitAudience,
    witnessed,
    exchange: {
      player: [...inputs.values()].map((input) => input.words).join("\n"),
      speech: [...inputs.values()].map((input) => input.speech).join("\n"),
      reply: reply.join("\n\n"),
    },
    provenance,
  };
}

/** Search only complete contributions that passed the historical audience projection.
 * Return narrower views so fitting and the readset see exactly the same units. */
export function recalledContributions(
  rows: WitnessedContribution[],
  query: string,
  context: string,
  episodeOrder: ReadonlyMap<string, number>,
  recall?: RecallPriority,
): { primary: SceneView; compact?: SceneView; companions?: SceneView[] } | undefined {
  if (!rows.length || !query.trim()) return;
  const terms = new Set(recallTerms(query));
  const prior = recallTerms(context).filter((term) => !terms.has(term));
  const documents = rankRecallText(rows, query, (row) =>
    row.formerSpeaker ? row.formerSpeaker + " " + row.text : row.text,
  );
  // A question and its answer can each carry a different part of the clue.
  // Rank complete exchanges, then retain the specific matching contributions.
  const byView = Map.groupBy(rows, (row) => row.view);
  const exchanges = Array.from(
    Map.groupBy(documents, (d) => d.row.view),
    ([view, parts]) => {
      const shared = new Set<string>();
      let playerMatch = false;
      const hits = parts.map(({ row, score, counts, specificity, uniqueMatch }) => {
        let matches = 0;
        for (const term of terms)
          if (counts.has(term) && (terms.size === 1 || term.length > 1)) {
            shared.add(term);
            if (row.input) playerMatch = true;
            matches++;
          }
        if (matches && prior.some((t) => t.length > 1 && counts.has(t))) matches++;
        const lexical = matches ? (score * (matches + Number(uniqueMatch))) / Math.log1p(rows.length) : 0;
        const similarity = recall?.(row.text, score + specificity) ?? 0;
        return { row, matches, lexical, similarity };
      });
      const seen = new Set<string>();
      let words = 0,
        meaning = 0;
      const ranked = hits.map(({ row, matches, lexical, similarity }) => {
        // Scattered words in unrelated replies do not corroborate each other.
        if (terms.size > 2 && matches < 2 && !(playerMatch && shared.size > 1)) lexical = 0;
        // Give supporting lines diminishing weight. Several echoes should
        // not easily overwhelm a single distinctive contribution.
        if (!seen.has(row.text)) words += lexical * lexical;
        seen.add(row.text);
        meaning = Math.max(meaning, similarity);
        return { row, score: lexical + similarity };
      });
      // A weak semantic match can win by default in a sparse history.
      return { view, ranked, score: Math.sqrt(words) + meaning, confident: words > 0 || meaning >= 0.5 };
    },
  ).sort((a, b) => b.score - a.score);
  const [winner, other, third] = exchanges;
  if (!winner.confident) return;
  const strongest = (candidate: typeof winner) =>
    candidate.ranked.reduce((best, hit) => (hit.score > best.score ? hit : best)).row;
  const close = winner.score <= 1.1 * (other?.score ?? 0);
  const anchor = strongest(winner);
  const echo = anchor.input && anchor.text.trim() === query.trim();
  const words = new Map(documents.map(({ row, counts }) => [row, counts]));
  const clues = (a: WitnessedContribution, b: WitnessedContribution) =>
    [...words.get(a)!.keys()].filter((t) => t.length > 1 && terms.has(t) && words.get(b)!.has(t));
  const speech = (row: WitnessedContribution) =>
    row.input ? "player" : row.view.segments.find((s) => s.id === row.id && s.kind === "dialogue")?.speakerId;
  function byTime(a: typeof winner, b: typeof winner) {
    return episodeOrder.get(a.view.id)! - episodeOrder.get(b.view.id)!;
  }
  // A repeated question can rank alongside an old retelling. Check for
  // later accounts before settling on those two speakers.
  const second = other && strongest(other);
  if (
    !echo &&
    other?.confident &&
    other.score > 1.1 * (third?.score ?? 0) &&
    speech(anchor) &&
    speech(second) &&
    speech(anchor) !== speech(second) &&
    clues(anchor, second).length >= 2
  ) {
    const [primary, ...companions] = [winner, other].sort(byTime).map((candidate) => excerptFor(candidate).primary);
    return { primary, companions };
  }
  const uniqueAnswer = !anchor.id && documents.some((d) => d.row === anchor && d.uniqueMatch);
  if (anchor.input || (!anchor.id && !uniqueAnswer)) {
    const byPosition = new Map(exchanges.map((e) => [episodeOrder.get(e.view.id)!, e]));
    const inputs = (entry: typeof winner) => entry.ranked.filter((hit) => hit.row.input).map((hit) => hit.row);
    const addsDetail = (row: WitnessedContribution) =>
      [...words.get(row)!.keys()].some((t) => t.length > 1 && !terms.has(t));
    const overlap = (subject: string[], row: WitnessedContribution) =>
      subject.filter((t) => words.get(row)!.has(t)).length >= 2;
    const entries = new Set<typeof winner>();
    let subject: string[] = [];
    // Repeated questions can occupy every leading position. Look for the
    // subject independently in two neighboring accounts with new detail.
    // Never bridge a missing or repaired turn to infer an amendment.
    // Hearing the same two inputs again can put unrelated questions
    // side by side. Repetition alone must not establish a new subject.
    const earliest = new Map<string, number>();
    for (const [index, entry] of byPosition)
      for (const row of inputs(entry)) earliest.set(row.text, Math.min(index, earliest.get(row.text) ?? index));
    for (const [index, first] of byPosition) {
      const next = byPosition.get(index + 1);
      if (!next || first.view.sceneId !== next.view.sceneId) continue;
      for (const a of inputs(first).filter(addsDetail))
        for (const b of inputs(next).filter(addsDetail)) {
          if (a.text === b.text || (earliest.get(a.text)! < index && earliest.get(b.text)! < index + 1)) continue;
          const shared = clues(a, b);
          if (shared.length < 2) continue;
          if (anchor.input && !overlap(shared, anchor)) continue;
          if (subject.length && shared.filter((t) => subject.includes(t)).length < 2) return;
          if (!subject.length) subject = shared;
          entries.add(first).add(next);
        }
    }
    if (!entries.size && anchor.input) {
      // Matching accounts can be separated by intervening turns or visits.
      const shared = second && (second.input || (echo && speech(second))) ? clues(anchor, second) : [];
      if (shared.length >= 2) {
        subject = shared;
        entries.add(winner).add(other);
      }
      // Either hit may have a brief amendment that repeats a name but
      // omits the subject. A later question must not detach that amendment.
      const independent = entries.size > 0;
      const candidates = independent
        ? [winner, other]
        : !close || (second.input && other.score > 1.1 * (third?.score ?? 0))
          ? [winner]
          : [];
      for (const hit of candidates) {
        const lead = strongest(hit);
        if (!lead.input || lead.text.trim() === query.trim()) continue;
        const index = episodeOrder.get(hit.view.id)!;
        for (const neighbor of [byPosition.get(index + 1), byPosition.get(index - 1)]) {
          if (!neighbor || neighbor.view.sceneId !== hit.view.sceneId) continue;
          if (!independent && close && neighbor !== other) continue;
          if (
            !inputs(neighbor).some(
              (row) =>
                clues(row, lead).length >= 2 ||
                [...words.get(row)!.keys()].some((t) => t.length > 1 && !terms.has(t) && words.get(lead)!.has(t)),
            )
          )
            continue;
          entries.add(hit).add(neighbor);
          if (!independent) subject = clues(lead, lead);
          break;
        }
      }
    }
    if (entries.size) {
      // An unrelated intervening turn breaks adjacency, but cannot erase
      // an independently matching revision. Keep the latest identical
      // additional input, always preserving named replies and witnessed deeds.
      const seen = new Set([query.trim()]);
      if (subject.length >= 2)
        for (const entry of exchanges.slice().sort(byTime).reverse()) {
          if (entries.has(entry)) continue;
          const player = inputs(entry);
          if (!player.some((row) => overlap(subject, row))) continue;
          if (player.length === 1 && !entry.ranked.some(({ row }) => !row.input && row.id)) {
            const text = player[0].text.trim();
            if (seen.has(text)) continue;
            seen.add(text);
          }
          entries.add(entry);
        }
      const [primary, ...companions] = [...entries].sort(byTime).map((item) => excerptFor(item, true).primary);
      return { primary, companions };
    }
  }
  // A named reply or deed breaks a tie only after checking for a competing account.
  if (!close || (echo && winner.ranked.some(({ row }) => !row.input && row.id))) return excerptFor(winner);

  function excerptFor(candidate: typeof winner, pairedInputs = false) {
    const { view, ranked } = candidate;
    const best = strongest(candidate);
    const same = byView.get(view)!;
    const inputs = same.filter((row) => row.input);
    const replies = same.filter((row) => !row.input);
    const excerpt = (selected: WitnessedContribution[]): SceneView => ({
      ...view,
      groundedInput: view.groundedInput.filter((r) => selected.some((row) => row.input && row.id === r.id)),
      segments: view.segments.filter((r) =>
        selected.some((row) => !row.input && (row.id === undefined || row.id === r.id)),
      ),
      letters: [],
    });
    const matching = new Set(ranked.filter((hit) => hit.score > 0).map((hit) => hit.row));
    // A reply can immediately correct a claim without repeating its words.
    // Keep that response and the sole lead-in, without guessing between spoken spans.
    const selected = [
      ...inputs.filter((row) => pairedInputs || inputs.length === 1 || matching.has(row)),
      ...replies.filter(
        (row, i) =>
          (!pairedInputs || row.id) &&
          (matching.has(row) ||
            (i === 0 ? (pairedInputs || best.input) && inputs.length === 1 : matching.has(replies[i - 1]))),
      ),
    ];
    // A named reply or witnessed deed can correct the player's claim too.
    // Keep it with the claim even when a shorter projection would fit.
    if (best.input && selected.some((row) => !row.input && row.id)) return { primary: excerpt(selected) };
    const compact = best.input ? [best] : selected.filter((row) => !row.input);
    return { primary: excerpt(selected), ...(selected.length !== compact.length && { compact: excerpt(compact) }) };
  }
}

/** Optional background for an ordinary reunion. A name or scattered words
 * across replies do not connect an activity to a witnessed exchange. */
export function activityRecall(
  rows: WitnessedContribution[],
  activity: string,
  names: string[],
  episodeOrder: ReadonlyMap<string, number>,
) {
  const excluded = new Set(names.flatMap(recallTerms));
  const terms = new Set(recallTerms(activity).filter((t) => t.length > 1 && !excluded.has(t)));
  if (terms.size < 2) return;
  const matches = new Set<SceneView>();
  for (const row of rows) {
    if (!row.id || row.formerSpeaker) continue;
    const shared = new Set(recallTerms(row.text).filter((t) => terms.has(t)));
    if (shared.size >= 2) matches.add(row.view);
  }
  if (!matches.size || new Set([...matches].map((v) => v.sceneId)).size > 1) return;
  // Use the same attribution and amendment rules as a direct question.
  // Skip competing topics and never shorten a claim away from its reply.
  const query = [...terms].join(" ");
  const found = recalledContributions(rows, query, query, episodeOrder);
  if (!found) return;
  const { primary, companions } = found;
  const selected = new Set([primary, ...(companions ?? [])].map((v) => v.id));
  if (selected.size === matches.size && [...matches].every((v) => selected.has(v.id))) return { primary, companions };
}

/** A witnessed invitation and its immediate answer belong together.
 * Keep the ordinary short reunion window when there is no specific match. */
export function lastConversation(
  rows: WitnessedContribution[],
  resident: string,
  order: ReadonlyMap<string, number>,
  query: string,
  greeting: boolean,
  match?: SceneView,
) {
  const answered = new Map<SceneView, Set<string>>();
  for (const row of rows) {
    if (
      row.input ||
      !row.id ||
      !row.view.segments.some((s) => s.id === row.id && s.speakerId === resident && s.perceivedBy.player === "words")
    )
      continue;
    if (!answered.has(row.view)) answered.set(row.view, new Set());
    answered.get(row.view)!.add(row.id);
  }
  const heard = new Map<SceneView, Set<string>>();
  for (const row of rows) {
    if (!row.input || !row.id) continue;
    if (!heard.has(row.view)) heard.set(row.view, new Set());
    heard.get(row.view)!.add(row.id);
  }
  const turns = [...heard.keys()].sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const excerpt = (view: SceneView) => ({
    ...view,
    groundedInput: view.groundedInput.filter((r) => heard.get(view)!.has(r.id)),
    segments: view.segments.filter((s) => answered.get(view)?.has(s.id)),
  });
  const offers = new Set(
    rows.filter((row) => row.suggestsPlan && row.id && answered.get(row.view)?.has(row.id)).map((row) => row.view),
  );
  // Players can also invite a resident in ordinary speech. Within the
  // reunion window, keep the next shared turn when both heard answers.
  const pairs = turns.flatMap((offer, i) => {
    const reply = turns[i + 1];
    if (!reply || reply.sceneId !== offer.sceneId || order.get(reply.id) !== order.get(offer.id)! + 1) return [];
    const recent = i >= turns.length - 4 && answered.has(offer) && answered.has(reply);
    return offers.has(offer) || recent ? [{ offer, reply }] : [];
  });
  if (pairs.length) {
    let pair =
      pairs.find(({ offer }) => offers.has(offer) && offer.id === match?.id) ??
      pairs.find(({ offer, reply }) => offers.has(offer) && reply.id === match?.id);
    if (!pair) {
      // An exact phrase in the player's answer ("wait for me") can be
      // more specific than scattered words in an unrelated reply.
      const phrases = (text: string) => {
        const tokens = text.toLocaleLowerCase("en-US").match(/[\p{L}\p{N}]+/gu) ?? [];
        return tokens.slice(2).map((_, i) => tokens.slice(i, i + 3).join(" "));
      };
      const matched = new Set(rows.filter((r) => r.view.id === match?.id).flatMap((r) => recallTerms(r.text)));
      const clues = new Set(phrases(query).filter((p) => recallTerms(p).some((term) => !match || matched.has(term))));
      const quoted = rows.filter((r) => r.input && clues.size && phrases(r.text).some((p) => clues.has(p)));
      if (quoted.length === 1) pair = pairs.find(({ reply }) => reply === quoted[0].view);
    }
    pair ??= pairs.find(({ offer, reply }) => offer.id === match?.id && !offers.has(reply));
    if (pair) {
      const select = (v: SceneView) => (v.id === match?.id ? match : excerpt(v));
      return { primary: select(pair.offer), companions: [select(pair.reply)] };
    }
  }
  if (match || !greeting) return;
  const last = turns.at(-1);
  if (!last) return;
  const recent = turns.filter((v) => v.sceneId === last.sceneId).slice(-3);
  // A lone unrelated remark is still available through topical recall.
  if (recent.length < 2 || !recent.some((v) => answered.has(v))) return;
  const [primary, ...companions] = recent.map(excerpt);
  return { primary, companions };
}

/** A mailbox link identifies the thread. Only the separately protected
 * writing and reading Episodes can supply the words or establish a reader. */
export function directCorrespondence(
  state: VillageState,
  actors: Actor[],
  rows: NonNullable<ReturnType<typeof selectEpisodeHistory>["correspondence"]>,
  query: string,
  recent: boolean,
  firstExchangeAt?: Date,
) {
  const writing = new Map<string, (typeof rows)[number]>(),
    reading = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const mail = row.episode.commandReceipts[0]?.mail;
    if (
      !mail ||
      ![mail.from, mail.to].every((p) => actors.some((a) => a.id === p.id && a.incarnation === p.incarnation))
    )
      continue;
    const entry = state.mailbox.messages[mail.id];
    const letter = row.view.letters?.[0];
    if (
      !entry ||
      entry.status !== "delivered" ||
      entry.withheld ||
      letter?.id !== "mail:" + mail.sourceHash ||
      !letter.knownBy.includes(mail.phase === "written" ? mail.from.id : mail.to.id)
    )
      continue;
    (mail.phase === "written" ? writing : reading).set(mail.id, row);
  }
  const pairs = [...writing].flatMap(([id, reply]) => {
    const message = state.mailbox.messages[id],
      original = message.replyTo;
    if (!original || message.to.id !== "player" || message.from.id === "player") return [];
    const sent = writing.get(original),
      read = reading.get(original),
      opened = reading.get(id);
    if (
      !sent ||
      !read ||
      sent.view.letters![0].fromId !== "player" ||
      sent.view.letters![0].toId !== message.from.id ||
      read.view.letters![0].id !== sent.view.letters![0].id ||
      (message.readAt && !opened) ||
      (opened && opened.view.letters![0].id !== reply.view.letters![0].id)
    )
      return [];
    return [
      {
        parts: [sent, read, reply, ...(opened ? [opened] : [])],
        openedAt: opened?.view.at,
        exchange: {
          at: sent.view.at,
          playerWrote: read.view.letters![0].text,
          residentReplied: reply.view.letters![0].text,
          playerReadReply: !!opened,
        },
      },
    ];
  });
  const match = rankRecallText(pairs, query, ({ exchange }) =>
    [exchange.playerWrote, exchange.residentReplied].join("\n"),
  )[0];
  if (!match) return;
  // An unread reply must not hide the last exchange both people know.
  // Limit an unprompted reminder on a resumed visit to the last 24 hours.
  let pair = match.row;
  if (!match.score && !recent) {
    if (!firstExchangeAt) return;
    const now = firstExchangeAt.getTime();
    const opened = pairs
      .filter(({ openedAt }) => {
        const elapsed = now - Date.parse(openedAt ?? "");
        return elapsed >= 0 && elapsed <= 86_400_000;
      })
      .sort((a, b) => b.openedAt!.localeCompare(a.openedAt!))[0];
    if (!opened) return;
    pair = opened;
  }
  const provenance: Record<string, string[]> = {};
  for (const { episode, view } of pair.parts) {
    const projection = projectEpisodeRecall(state, episode, view, actors, actors, new Map(), () => "");
    for (const [key, units] of Object.entries(projection.provenance)) (provenance[key] ??= []).push(...units);
  }
  return { provenance, episodeIds: pair.parts.map((r) => r.episode.id), exchange: pair.exchange };
}

/** Shorten the on-wire projection while leaving immutable line IDs in the readset. */
export function compactSceneExchange(
  { formerActors, groundedInput, letters, segments }: ReturnType<typeof projectEpisodeRecall>["interaction"],
  sources: Record<string, ContinuityEvidence>,
  exchangeNumber: number,
  transcript: boolean,
  episode: AcceptedEpisode,
  currentIncarnation: (id: string) => string | undefined,
  roomResults: ReadonlySet<string>,
  compactAudience?: readonly string[],
  dialogueOnly = false,
  currentSpeaker?: (caption: string) => string | undefined,
) {
  const visible: Record<string, ContinuityEvidence> = {};
  const citation = (ref: string) => {
    const source = sources[ref];
    visible[ref] = source;
    return source.act ? [ref, source.act] : ref;
  };
  const captured = new Map(episode.segments.map((line) => [line.id, line]));
  const moves = episode.commandReceipts.flatMap((receipt) => {
    const move = receipt.movement ?? receipt.departure;
    return move
      ? [{ ...move, to: receipt.movement?.zoneId, dependencies: episode.dependencies["native:" + receipt.id] ?? [] }]
      : [];
  });
  const byLine = Map.groupBy(moves, (move) => episode.segments[move.segment].id);
  const former = new Set(formerActors);
  const speakerLabels = new Map<string, string>();
  const segmentsWithAudience = segments.map(({ id, perceivedBy, projections, ...segment }) => {
    // Use only the historical caption the player saw for these words. A private identity or an offstage sound has no caption here.
    const line = captured.get(id);
    // Only the surviving player-visible evidence can bring its committed crossing into recall.
    // The relative positions reveal no private destination, route, or other occupants.
    const crossing = byLine.get(id);
    const playerMove = crossing?.find((move) => move.actorId === "player");
    const crossed = crossing?.flatMap<{ actor: string; couldSeePlayerBefore?: boolean; couldSeePlayerAfter?: boolean }>(
      (move) => {
        if (
          !line?.zoneId ||
          line.contactHidden ||
          line.narratorOnly ||
          perceivedBy.player?.channel !== "sight" ||
          !perceivedBy.player.source.some(
            ({ ref }) =>
              sources[ref].kind === "observation" && move.dependencies.includes(continuitySourceUnit(sources[ref])),
          )
        )
          return [];
        if (move.actorId === "player") return [{ actor: "player" }];
        if (currentIncarnation(move.actorId) !== episode.actors.find((actor) => actor.id === move.actorId)?.incarnation)
          former.add(move.actorId);
        return [
          {
            actor: move.actorId,
            couldSeePlayerBefore: move.from === (playerMove?.from ?? line.zoneId),
            couldSeePlayerAfter: move.to === (playerMove?.to ?? line.zoneId),
          },
        ];
      },
    );
    const caption =
      (perceivedBy.player?.channel === "words" ||
        (segment.speakerId !== "player" && perceivedBy[segment.speakerId]?.channel === "words")) &&
      line?.role === "assistant" &&
      line.kind !== "narration" &&
      !line.contactHidden &&
      line.heardBy.includes("player") &&
      line.speakerId === segment.speakerId
        ? line.name
        : undefined;
    const playerTranscriptLabel = caption && speakerLabels.get(segment.speakerId) !== caption ? caption : undefined;
    if (playerTranscriptLabel) speakerLabels.set(segment.speakerId, playerTranscriptLabel);
    const audiences = Object.entries(perceivedBy);
    const words = audiences.map(([actor, { channel, source }]) => {
      const ref = source.length === 1 && channel === "words" ? source[0].ref : undefined;
      if (!ref) return;
      const evidence = sources[ref];
      const { perceptions, ...identity } = evidence;
      if (
        perceptions.length !== 1 ||
        perceptions[0].actorId !== actor ||
        perceptions[0].channel !== "words" ||
        perceptions[0].text !== evidence.excerpt
      )
        return;
      return { actor, ref, identity: memoryHash(identity), evidence, perceptions };
    });
    const first = words[0];
    const shared = first && words.every((row) => row?.identity === first.identity);
    const sight =
      perceivedBy.player?.channel === "sight"
        ? perceivedBy.player.source.map(({ ref }) => sources[ref]).filter((source) => source.kind === "observation")
        : [];
    const performer =
      line?.performedBy && !line.contactHidden && sight.some((source) => source.actorId === line.performedBy)
        ? line.performedBy
        : undefined;
    if (
      performer &&
      currentIncarnation(performer) !== episode.actors.find((actor) => actor.id === performer)?.incarnation
    )
      former.add(performer);
    const contributor =
      line?.contributorId &&
      !line.contactHidden &&
      "text" in segment &&
      segment.text === line.content &&
      Object.values(perceivedBy).every((p) => p.channel === "sight") &&
      Object.keys(perceivedBy).length &&
      currentIncarnation(line.contributorId) === episode.actors.find((a) => a.id === line.contributorId)?.incarnation
        ? { id: line.contributorId, name: line.name, ...(line.delivery === "whisper" && { delivery: "whisper" }) }
        : undefined;
    if (shared) visible[first.ref] = { ...first.evidence, perceptions: words.flatMap((row) => row!.perceptions) };
    return {
      segment: {
        ...segment,
        ...(playerTranscriptLabel ? { playerTranscriptLabel } : {}),
        ...(performer ? { performedBy: performer } : {}),
        ...(contributor && { contributor }),
        ...(sight.some((source) => roomResults.has(continuitySourceUnit(source))) && {
          witnessedRoomResult: true,
        }),
        ...(crossed?.length ? { zoneCrossing: crossed } : {}),
      },
      caption,
      shared: shared ? { actors: words.map((row) => row!.actor), ref: first.ref, act: first.evidence.act } : undefined,
      audiences,
      projections,
      ordinaryDelivery:
        !!line &&
        !line.narratorOnly &&
        !line.contactHidden &&
        !line.soundOnly &&
        (!line.delivery || line.delivery === "ordinary") &&
        line.presentation !== "aside" &&
        !line.targetId,
    };
  });
  const sharedLines = segmentsWithAudience.flatMap((row) => (row.shared ? [row.shared] : []));
  const common = sharedLines[0]?.actors;
  const audience =
    transcript && common && sharedLines.every((row) => JSON.stringify(row.actors) === JSON.stringify(common))
      ? common
      : undefined;
  // The same submitted span can have several witnesses. Each keeps their own citation and channel.
  const inputs = Map.groupBy(groundedInput, ({ id, channel, text }) => JSON.stringify([id, channel, text]));
  const sharedByAll = (ids: readonly string[]) =>
    compactAudience && ids.length === compactAudience.length && ids.every((id) => compactAudience.includes(id));
  const publicCaptions =
    dialogueOnly &&
    transcript &&
    segmentsWithAudience.length > 0 &&
    segmentsWithAudience.every(
      ({ segment, caption }) =>
        segment.kind === "narration" || (!!caption && currentSpeaker?.(caption) === segment.speakerId),
    );
  if (
    (transcript || dialogueOnly) &&
    compactAudience?.length &&
    !former.size &&
    !letters?.length &&
    [...inputs.values()].every((rows) => rows[0].channel === "words" && sharedByAll(rows.map(({ for: who }) => who))) &&
    segmentsWithAudience.every(
      ({ segment, audiences, projections, ordinaryDelivery, shared }) =>
        ordinaryDelivery &&
        !shared?.act &&
        (publicCaptions || !segment.speakerId.startsWith("npc:")) &&
        Object.hasOwn(segment, "text") &&
        !Object.hasOwn(segment, "gmOnlyText") &&
        !Object.hasOwn(segment, "witnessedRoomResult") &&
        !Object.hasOwn(segment, "zoneCrossing") &&
        !projections.length &&
        sharedByAll(audiences.map(([id]) => id)) &&
        audiences.every(
          ([, perception]) => perception.channel === (segment.kind === "narration" ? "sight" : "words"),
        ) &&
        (segment.kind === "narration" || segment.kind === "dialogue"),
    )
  ) {
    if (dialogueOnly) {
      const player = [...inputs.values()].map(([row]) => ["words", "player", row.text]);
      const reply = segmentsWithAudience.map(({ segment }) =>
        segment.contributor
          ? ["contribution", segment.contributor.id, "text" in segment ? segment.text : ""]
          : segment.kind === "narration"
            ? ["action", segment.performedBy ?? null, "text" in segment ? segment.text : ""]
            : ["words", segment.speakerId, "text" in segment ? segment.text : ""],
      );
      return {
        sharedExchange: publicCaptions
          ? {
              player: player.map(([, , words]) => "“" + words + "”").join("\n"),
              reply: segmentsWithAudience
                .map(({ segment, caption }) => {
                  const text = "text" in segment ? segment.text : "";
                  if (segment.contributor) return segment.contributor.name + ": " + text;
                  if (segment.kind === "narration")
                    return (segment.performedBy ? "[action " + segment.performedBy + "]: " : "[action]: ") + text;
                  return caption + ": " + (/^["“]/u.test(text) ? text : "“" + text + "”");
                })
                .join("\n\n"),
            }
          : undefined,
        exchange: { pastDialogue: [...player, ...reply] },
        sources: visible,
        audience: [...compactAudience],
      };
    }
    return {
      exchange: {
        pastExchange: "e" + exchangeNumber,
        inputWithheld: true,
        groundedInput: [...inputs.values()].map(([row]) => ({ kind: "speech", who: "player", text: row.text })),
        historyLines: segmentsWithAudience.map(({ segment, shared, caption }) => ({
          ...(caption && { speakerName: caption }),
          kind: segment.contributor ? "contribution" : segment.kind === "narration" ? "visible" : "speech",
          ...(segment.contributor && { contributor: segment.contributor }),
          who: segment.kind === "narration" ? segment.performedBy : segment.speakerId,
          text: "text" in segment ? segment.text : "",
          ...(shared && { witnessedWords: { ref: shared.ref } }),
        })),
      },
      sources: visible,
      audience: [...compactAudience],
    };
  }
  const exchange = {
    pastExchange: "e" + exchangeNumber,
    ...(!dialogueOnly && { inputWithheld: true }),
    ...(former.size ? { formerActors: [...former] } : {}),
    ...(groundedInput.length
      ? {
          groundedInput: [...inputs.values()].map((rows) => ({
            ...(transcript ? {} : { who: "player" }),
            text: rows[0].text,
            channel: rows[0].channel,
            ...(episode.grounding.some((g) => g.id === rows[0].id && privateListener(episode, g)) && {
              delivery: "whisper",
            }),
            perceivedBy: rows.map((row) => [row.for, row.source.map(citation)]),
          })),
        }
      : {}),
    ...(letters?.length
      ? {
          letters: letters.map(({ id: _id, knownBy, ...row }) => ({
            ...row,
            readBy: Object.entries<{ source: { ref: string }[] }>(knownBy).map(([actor, { source }]) => [
              actor,
              ...(source.length ? [source.map(({ ref }) => citation(ref))] : []),
            ]),
          })),
        }
      : {}),
    historyLines: segmentsWithAudience.map(
      ({ segment: { speakerId, kind, performedBy, ...text }, shared, audiences, projections, caption }) => {
        const name = caption && kind !== "narration" ? { speakerName: caption } : {};
        return {
          ...(!text.contributor && (!dialogueOnly || kind !== "narration") && { pastSpeaker: speakerId }),
          ...name,
          kind: text.contributor
            ? "contribution"
            : kind === "dialogue"
              ? "speech"
              : kind === "narration"
                ? "visible"
                : kind,
          ...text,
          ...(performedBy ? { who: performedBy } : {}),
          ...(shared
            ? {
                witnessedWords: {
                  ...(audience ? {} : { by: shared.actors }),
                  ref: shared.ref,
                  ...(shared.act ? { act: shared.act } : {}),
                },
              }
            : audiences.length
              ? {
                  perceivedBy: audiences.map(([actor, { channel, source }]) => [
                    actor,
                    channel,
                    ...(source.length ? [source.map(({ ref }) => citation(ref))] : []),
                  ]),
                }
              : {}),
          ...(projections.length
            ? {
                projections: projections.map(({ source, ...row }) => ({
                  ...row,
                  source: source.map(({ ref }) => citation(ref)),
                })),
              }
            : {}),
        };
      },
    ),
  };
  return { exchange, sources: visible, audience };
}
