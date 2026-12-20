import type { CapabilityLanguageModelMessage, CapabilityResolvedLanguageModel } from "@marinara-engine/shared";
import type { LoreUse } from "../../../shared/contracts/lore.js";
import { mergeLoreUse } from "../../../shared/helpers/lore.js";
import type { VillagerCard } from "../models/catalog-model.js";
import { badRequest } from "./errors.js";
import { historyPressureBoundary } from "./episodes.js";
import { LORE_REFERENCE_RULE } from "./lore-context.js";
import { renderResidentAdmission } from "./resident-admission.js";

/** The authored person is complete; circumstances are supplied separately. */
export function venueCardProfile(
  card: Partial<Omit<VillagerCard, "tags">> & Pick<VillagerCard, "id" | "name">,
  playerName = "the player",
  includePostHistory = true,
  includeAdmissionPolicy = true,
): string {
  const fields = [
    ["System prompt", card.systemPrompt],
    ["Description", card.description],
    ["Personality", card.personality],
    ["Backstory", card.backstory],
    ["Appearance", card.appearance],
    ["Card scenario", card.scenario],
    ["Example dialogue", card.exampleDialogue],
    ["Post-history instructions", includePostHistory ? card.postHistoryInstructions : ""],
  ];
  const expand = (text: string) => text.replace(/\{\{char\}\}/gi, card.name).replace(/\{\{user\}\}/gi, playerName);
  return (
    `## Character: ${card.name} (${card.id})\n` +
    fields
      .filter(([, value]) => value?.trim())
      .map(([label, value]) => `${label}:\n${expand(value!)}`)
      .join("\n\n") +
    (card.admission ? "\n\n" + renderResidentAdmission(card.name, card.admission, includeAdmissionPolicy) : "")
  );
}

export type VenueWritingBlock = {
  text: string;
  role?: "user";
  cacheBreakpoint?: true;
  transcript?: true;
  transcriptHeading?: true;
  transcriptAt?: string;
  beforeBreak?: true;
  /** Internal grouping only. Never include the session ID in a message. */
  previousVisit?: string;
  sinceBreak?: string;
  sharedElapsed?: string;
  transcriptOrdinal?: number;
  transcriptAudience?: string[] | "everyone here unless marked";
  sharedExchange?: { player: string; speech?: string; witnessedActions?: string; reply: string };
  evidenceId?: string;
  /** Each group needs at least one retained source. */
  requiresEvidence?: string[][];
  pruningPriority?: number;
  optional?: "history" | "memory" | "lore";
  lore?: LoreUse;
};

export const hasWritingEvidence = (block: VenueWritingBlock, retained: ReadonlySet<string | undefined>) =>
  block.requiresEvidence?.every((group) => group.some((id) => retained.has(id))) ?? true;

export type VenueWritingSections = {
  direction: VenueWritingBlock[];
  identity: VenueWritingBlock[];
  format: VenueWritingBlock[];
  privateChanges?: VenueWritingBlock[];
  transcript?: VenueWritingBlock[];
  frame?: VenueWritingBlock[];
  circumstances: VenueWritingBlock[];
  conversation: VenueWritingBlock[];
  authoredInstructions: VenueWritingBlock[];
  metadata: VenueWritingBlock[];
  frameAfterRecall?: boolean;
};

/** Stable rules and complete identities precede all changing Scene facts. */
export function buildVenueSceneBlocks(sections: VenueWritingSections): VenueWritingBlock[] {
  const headings: Record<Exclude<keyof VenueWritingSections, "frameAfterRecall">, string> = {
    direction: "Writing direction",
    identity: "Complete authored character identity",
    authoredInstructions: "Authored post-history direction",
    format: "Response format",
    transcript: "Witnessed Scene transcript",
    privateChanges: "Optional private changes",
    metadata: "Response format and evidence metadata",
    frame: "Current Scene reference",
    conversation: "Witnessed conversation and recalled memories",
    circumstances: "Current Scene circumstances",
  };
  const order = Object.keys(headings) as (keyof typeof headings)[];
  if (sections.frameAfterRecall) order.splice(order.indexOf("frame"), 2, "conversation", "frame");
  return order.flatMap((section) => {
    const blocks = (sections[section] ?? []).filter((block) => block.text.trim());
    const breakpoint = section === "format";
    if (breakpoint && blocks.length) blocks[blocks.length - 1] = { ...blocks.at(-1)!, cacheBreakpoint: true };
    if (!blocks.length) return [];
    const titled = [
      { text: `## ${headings[section]}`, ...(section === "transcript" && { transcriptHeading: true as const }) },
      ...blocks,
    ];
    return ["format", "privateChanges", "transcript", "metadata", "frame", "conversation", "circumstances"].includes(
      section,
    )
      ? titled.map((block) => ({ ...block, role: "user" as const }))
      : titled;
  });
}

/** Shared by live generation and isolated evaluations. Never silently shrink a character. */
export function assembleVenueWritingMessages(
  blocks: readonly VenueWritingBlock[],
  input: string,
  replyReminder?: string,
) {
  const lore = blocks.filter((block) => block.optional === "lore").map((block) => block.text);
  const transcriptEnd = blocks.findLast((block) => block.transcript);
  const breakAfter = blocks.findLast((block) => block.beforeBreak);
  let previousVisit: string | undefined;
  const messages: CapabilityLanguageModelMessage[] = [];
  let text: string[] = [];
  let role: "system" | "user" = "system";
  let transcriptAt: string | undefined;
  let transcriptAudience: string | undefined;
  const recap = (b?: VenueWritingBlock) =>
    b?.optional === "history" && !b.transcript && b.evidenceId?.startsWith("episode-context:");
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.optional === "lore" || (block.transcriptHeading && !transcriptEnd)) continue;
    const blockRole = block.role ?? "system";
    if (blockRole !== role && text.length) {
      messages.push({ role, content: text.join("\n\n") });
      text = [];
    }
    role = blockRole;
    if (block.transcript) {
      // Visit boundaries survive later breaks. Keep shifting elapsed times
      // and the latest within-visit pause outside the cached conversation.
      if (previousVisit && previousVisit !== block.previousVisit) {
        text.push("New visit. Intervening events unknown.");
        transcriptAt = undefined;
      }
      previousVisit = block.previousVisit;
      const at = block.transcriptAt === transcriptAt ? undefined : block.transcriptAt;
      const audience = block.transcriptAudience && JSON.stringify(block.transcriptAudience);
      const audienceChanged = audience !== undefined && audience !== transcriptAudience;
      if (at || audienceChanged)
        text.push(JSON.stringify({ at, audience: audienceChanged ? block.transcriptAudience : undefined }));
      transcriptAt = block.transcriptAt;
      if (audience !== undefined) transcriptAudience = audience;
    }
    if (block.sharedExchange) {
      const { player, speech, witnessedActions, reply } = block.sharedExchange;
      // An empty input may be a concealed attempt. Keep the witnessed result
      // without describing a hidden action or attributing words to the player.
      if (speech || player) text.push(speech || "Player said\n" + player);
      else if (!witnessedActions) text.push("No shared player words. Witnessed events follow.");
      if (witnessedActions) text.push(witnessedActions);
      messages.push({ role: "user", content: text.join("\n\n") });
      messages.push({
        role: "assistant",
        content: reply,
        ...(block === transcriptEnd ? { cacheBreakpoint: true } : {}),
      });
      text = [];
    } else {
      // Count adjacent matching projections at render time. Keep every
      // evidence ID for fitting, without claiming the hidden events matched.
      const start = i;
      if (recap(block))
        while (recap(blocks[i + 1]) && blocks[i + 1].role === block.role && blocks[i + 1].text === block.text) i++;
      if (block.text)
        text.push(i === start ? block.text : block.text + "\n(" + (i - start + 1) + " matching excerpts.)");
      if ((block.cacheBreakpoint || block.transcript) && text.length) {
        messages.push({
          role,
          content: text.join("\n\n"),
          ...(block.cacheBreakpoint || block === transcriptEnd ? { cacheBreakpoint: true } : {}),
        });
        text = [];
      }
    }
    // Only timestamp an exchange that survived audience filtering and fitting.
    if (block === transcriptEnd && block.sharedElapsed && !block.beforeBreak)
      messages.push({ role: "user", content: "Last shared exchange: " + block.sharedElapsed + "." });
    if (block === transcriptEnd && breakAfter?.transcriptAt && (breakAfter === block || !breakAfter.previousVisit))
      messages.push({
        role: "user",
        content:
          (breakAfter === transcriptEnd ? "Resuming after a break. " : "") +
          (breakAfter.previousVisit ? "Previous visit" : "Last break") +
          " after " +
          breakAfter.transcriptAt +
          (breakAfter.sinceBreak ? " (" + breakAfter.sinceBreak + ")" : "") +
          ". Intervening events unknown.",
      });
  }
  if (lore.length) text.push(LORE_REFERENCE_RULE);
  if (text.length) messages.push({ role, content: text.join("\n\n") });
  return [
    ...messages,
    ...(lore.length
      ? [
          {
            role: "user" as const,
            content: JSON.stringify({
              lorebookReferences: lore,
            }),
          },
        ]
      : []),
    ...(role === "user" ? [{ role: "user" as const, content: "## Current player submission" }] : []),
    { role: "user", content: input },
    ...(replyReminder ? [{ role: "user" as const, content: replyReminder }] : []),
  ] satisfies CapabilityLanguageModelMessage[];
}

/** Keep optional Scene material within both the Engine's input fit and its reply space. */
export function fitSceneWritingMessages(
  model: Pick<CapabilityResolvedLanguageModel, "fitContext">,
  blocks: readonly VenueWritingBlock[],
  input: string,
  maxTokens: number,
  replyReminder?: string,
  acceptEvidence?: (blocks: readonly VenueWritingBlock[]) => boolean,
) {
  const same = (left: CapabilityLanguageModelMessage[], right: CapabilityLanguageModelMessage[]) =>
    JSON.stringify(left) === JSON.stringify(right);
  const completeEvidence = (available: readonly VenueWritingBlock[]) => {
    let kept = available;
    for (;;) {
      const evidence = new Set(kept.map((block) => block.evidenceId));
      const next = kept.filter((block) => hasWritingEvidence(block, evidence));
      if (next.length === kept.length) return next;
      kept = next;
    }
  };
  const probe = (kept: readonly VenueWritingBlock[], tokens: number) => {
    const messages = assembleVenueWritingMessages(kept, input, replyReminder);
    const test = messages.slice();
    test.splice(-1, 0, { role: "user", content: "." });
    const fit = model.fitContext(test, { maxTokens: tokens });
    return { messages, fit, intact: same(test, fit.messages) };
  };
  const mandatory = new Set(blocks.filter((block) => !block.optional && !block.transcript && !block.transcriptHeading));
  const byId = new Map(blocks.flatMap((block) => (block.evidenceId ? [[block.evidenceId, block] as const] : [])));
  for (const block of mandatory) {
    for (const group of block.requiresEvidence ?? []) {
      const support =
        group.map((id) => byId.get(id)).find((source) => source && mandatory.has(source)) ??
        group.map((id) => byId.get(id)).find((source) => source !== undefined);
      if (!support) throw badRequest("Required Scene evidence is unavailable. No reply was requested.");
      mandatory.add(support);
    }
  }
  const required = completeEvidence(blocks.filter((block) => mandatory.has(block)));
  const baseline = probe(required, maxTokens);
  if (required.length !== mandatory.size || !baseline.intact)
    throw badRequest(
      "The complete character cards and required context do not fit the Narration connection. Increase its context limit or choose a connection with a larger context window. No reply was requested.",
      "scene-context-capacity",
    );
  if (acceptEvidence && !acceptEvidence(required))
    throw badRequest(
      "Required Scene evidence exceeds the retained request bound. No reply was requested.",
      "scene-context-capacity",
    );
  const allowance = baseline.fit.maxTokens ?? maxTokens;
  let optional = completeEvidence(blocks);
  const tryFit = (kept: readonly VenueWritingBlock[]) => {
    if ([...mandatory].some((block) => !kept.includes(block)) || (acceptEvidence && !acceptEvidence(kept))) return;
    const result = probe(kept, allowance);
    if (!result.intact || (result.fit.maxTokens ?? allowance) !== allowance) return;
    const measured = model.fitContext(result.messages, { maxTokens: allowance });
    if (!same(result.messages, measured.messages) || (measured.maxTokens ?? allowance) !== allowance) return;
    return {
      ...measured,
      requestedMaxTokens: maxTokens,
      maxTokens: allowance,
      messages: result.messages,
      trimmed: kept.length < blocks.length,
      evidenceIds: kept.flatMap((block) => (block.evidenceId ? [block.evidenceId] : [])),
      loreEntries: kept.filter((block) => block.optional === "lore").map((block) => block.text),
      lore: mergeLoreUse(kept.flatMap((block) => (block.lore ? [block.lore] : []))),
    };
  };
  let fitted = tryFit(optional);
  if (fitted) return fitted;

  for (const kind of ["history", "memory", "lore"] as const) {
    const rows = optional
      .filter((block) => !block.transcript && block.optional === kind && !mandatory.has(block))
      .sort((a, b) =>
        kind === "lore"
          ? optional.indexOf(b) - optional.indexOf(a)
          : (a.pruningPriority ?? 0) - (b.pruningPriority ?? 0),
      );
    for (let i = 0; i < rows.length;) {
      const count = kind === "history" ? Math.ceil((rows.length - i) / 4) : 1;
      const drop = new Set(rows.slice(i, i + count));
      i += count;
      optional = completeEvidence(optional.filter((block) => !drop.has(block)));
      fitted = tryFit(optional);
      if (fitted) return fitted;
    }
  }

  const transcript = optional.filter((block) => block.transcript);
  const suffix = (start: number) => {
    const drop = new Set(transcript.slice(0, start));
    return completeEvidence(optional.filter((block) => !drop.has(block)));
  };
  // With optional data gone, only whole chronological rows and the first-row headers can change.
  let low = 1;
  let high = transcript.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (tryFit(suffix(middle))) high = middle;
    else low = middle + 1;
  }
  if (low > 1 && tryFit(suffix(low - 1))) low--;
  const start = historyPressureBoundary(transcript, low, (row) => row.transcriptOrdinal);
  fitted = tryFit(suffix(start)) ?? (start !== low ? tryFit(suffix(low)) : undefined) ?? tryFit(required);
  if (!fitted)
    throw badRequest("Required Scene context could not be fitted. No reply was requested.", "scene-context-capacity");
  return fitted;
}

export function fitVenueWritingMessages(
  model: Pick<CapabilityResolvedLanguageModel, "fitContext">,
  blocks: readonly VenueWritingBlock[],
  input: string,
  maxTokens: number,
  connectionName = "Narration",
  replyReminder?: string,
) {
  let kept = [...blocks];
  // Prune optional recall, memories and lore before rebuilding the Scene transcript.
  // Essential blocks and the latest player input must survive fitting byte-for-byte.
  for (;;) {
    const evidence = new Set(kept.map((block) => block.evidenceId));
    kept = kept.filter((block) => hasWritingEvidence(block, evidence));
    const messages = assembleVenueWritingMessages(kept, input, replyReminder);
    // shortcut: reserve JSON object headroom with a fit-only message until the public fitter accepts responseFormat.
    const probe = messages.slice();
    probe.splice(-1, 0, { role: "user", content: "." });
    const fitted = model.fitContext(probe, { maxTokens });
    if (JSON.stringify(fitted.messages) === JSON.stringify(probe)) {
      const measured = model.fitContext(messages, { maxTokens: fitted.maxTokens ?? maxTokens });
      return {
        ...fitted,
        messages,
        estimatedTokensBefore: measured.estimatedTokensBefore,
        estimatedTokensAfter: measured.estimatedTokensAfter,
        trimmed: fitted.trimmed || kept.length < blocks.length,
        evidenceIds: kept.flatMap((block) => (block.evidenceId ? [block.evidenceId] : [])),
        loreEntries: kept.filter((block) => block.optional === "lore").map((block) => block.text),
        lore: mergeLoreUse(kept.flatMap((block) => (block.lore ? [block.lore] : []))),
      };
    }
    const optional =
      ["history", "memory", "lore", "transcript"]
        .map((kind) =>
          kept
            .map((block, index) => ({ block, index }))
            .filter(({ block }) => (block.transcript ? "transcript" : block.optional) === kind)
            .sort((a, b) =>
              kind === "lore"
                ? b.index - a.index
                : (a.block.pruningPriority ?? 0) - (b.block.pruningPriority ?? 0) || a.index - b.index,
            ),
        )
        .find((rows) => rows.length) ?? [];
    if (!optional.length)
      throw badRequest(
        `The complete character cards and required context do not fit the ${connectionName} connection. Increase its context limit or choose a connection with a larger context window. No reply was requested.`,
      );
    // Drop whole low-priority rows in batches: fitting a long Scene must not scan it once per line.
    const count = optional[0].block.optional === "history" ? Math.ceil(optional.length / 4) : 1;
    const remove = new Set(optional.slice(0, count).map(({ block }) => block));
    kept = kept.filter((block) => !remove.has(block));
  }
}
