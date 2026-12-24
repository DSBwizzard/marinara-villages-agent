import assert from "node:assert/strict";
import { readNarrationReply } from "../packages/villages/src/server/domain/rules/narration-contract.js";
import { completeSceneObject } from "../packages/villages/src/server/domain/rules/scene-writing-contract.js";
import {
  assembleVenueWritingMessages,
  fitSceneWritingMessages,
  fitVenueWritingMessages,
  type VenueWritingBlock,
} from "../packages/villages/src/server/domain/rules/venue-writing.js";

const words = "If Mara approves tomorrow, I might help. I am not committing today.";
const raw = { segments: [{ kind: "dialogue", speakerId: "rosa", text: words }] };
const complete = JSON.stringify(raw);
for (const text of [complete, "```json\n" + complete + "\n```"]) {
  const parsed = readNarrationReply(completeSceneObject(text, "stop"), ["rosa"]);
  assert.equal(parsed.segments[0].text, words);
  assert.deepEqual(parsed.keep, []);
  assert.deepEqual(parsed.commands, []);
}
for (const [text, finish] of [
  [complete, "length"],
  [complete, "unknown"],
  [complete.slice(0, -2), "stop"],
  [complete + complete, "stop"],
  ["Prefix " + complete, "stop"],
  ['{"segments":[],"segments":[]}', "stop"],
])
  assert.equal(completeSceneObject(text, finish), null);

const input = "  I wonder about the tea. “Why?”\n";
const required: VenueWritingBlock = { text: "Complete character identity.", evidenceId: "required" };
const shared: VenueWritingBlock = {
  text: "I dislike cinnamon in tea. Mint is my favourite, unless it is cold.",
  evidenceId: "shared",
  optional: "history",
  pruningPriority: 1,
};
const history: VenueWritingBlock[] = Array.from({ length: 72 }, (_, index) => ({
  text: "An unrelated exchange about a wooden bench. " + "timber ".repeat(32),
  evidenceId: "episode-" + index,
  optional: "history",
}));
const memory: VenueWritingBlock = {
  text: "Rosa is considering a new recipe.",
  evidenceId: "memory",
  optional: "memory",
};
const blocks = [required, shared, ...history, memory];
const frozen = structuredClone(blocks);
let fitCalls = 0;
const fitted = fitVenueWritingMessages(
  {
    fitContext(messages, options) {
      fitCalls++;
      const size = messages.reduce((sum, row) => sum + row.content.length, 0);
      return {
        ...options,
        messages: size <= 3400 ? messages : [],
        trimmed: size > 3400,
        estimatedTokensBefore: Math.ceil(size / 4),
        estimatedTokensAfter: Math.min(850, Math.ceil(size / 4)),
      };
    },
  },
  blocks,
  input,
  4096,
);
assert(fitted.trimmed);
assert(fitCalls < 20, "Long histories fit in batches");
assert(fitted.evidenceIds.length < blocks.length);
assert(fitted.evidenceIds.includes("required"));
assert(fitted.evidenceIds.includes("shared"));
assert(fitted.evidenceIds.includes("memory"));
assert(
  fitted.messages.some((message) => message.content.includes(shared.text)),
  "Conditional meaning survives intact",
);
assert.equal(fitted.messages.at(-1)?.content, input);
assert.deepEqual(blocks, frozen, "Fitting leaves saved source blocks intact");

const transcript = { ...shared, evidenceId: "transcript", transcript: true as const };
const transcriptLimit = [required.text, transcript.text].join("\n\n").length + input.length;
const constrainedFit = (limit: number) =>
  fitVenueWritingMessages(
    {
      fitContext(messages, options) {
        const size = messages.reduce((sum, row) => sum + row.content.length, 0);
        return {
          ...options,
          messages: size <= limit ? messages : [],
          trimmed: size > limit,
          estimatedTokensBefore: Math.ceil(size / 4),
          estimatedTokensAfter: Math.ceil(Math.min(size, limit) / 4),
        };
      },
    },
    [required, transcript, ...history.slice(0, 2), memory],
    input,
    4096,
  );
const constrained = constrainedFit(transcriptLimit + 1);
assert.deepEqual(constrained.evidenceIds, ["required", "transcript"]);
assert.equal(constrained.messages.findLast((row) => row.cacheBreakpoint)?.content.endsWith(transcript.text), true);
assert.equal(constrained.messages.length, 2, "the fit probe never enters the admitted request");
assert.equal(constrained.messages.at(-1)?.content, input);
assert.deepEqual(
  constrainedFit(transcriptLimit).evidenceIds,
  ["required"],
  "JSON format headroom is reserved before admission",
);
const sharedAudience = {
  transcript: true as const,
  transcriptAt: "2026-11-11T18:00:00.000Z",
  transcriptAudience: ["player", "rosa"],
};
const first = { ...sharedAudience, text: "Rosa: first line" };
const second = { ...sharedAudience, text: "Rosa: next line" };
const audienceHeader = '{"at":"2026-11-11T18:00:00.000Z","audience":["player","rosa"]}';
assert.deepEqual(
  assembleVenueWritingMessages([first, second], input).map((row) => row.content),
  [audienceHeader + "\n\n" + first.text, second.text, input],
);
assert.equal(
  assembleVenueWritingMessages([second], input)[0].content,
  audienceHeader + "\n\n" + second.text,
  "a retained exchange redeclares its audience after the preceding exchange drops out",
);
const old = { ...first, beforeBreak: true as const };
// The same player turn comes last with or without a retained exchange.
const group: VenueWritingBlock[] = [
  { text: "Format", role: "user", cacheBreakpoint: true },
  { ...old, role: "user", optional: "history", sharedExchange: { player: "Tea?", reply: "Rosa: “Mint.”" } },
  { text: "Room and private views", role: "user" },
];
for (const keep of [true, false]) {
  const { messages, trimmed } = fitSceneWritingMessages(
    {
      fitContext(rows, options) {
        const fits = keep || !rows.some((m) => m.role === "assistant");
        return {
          ...options,
          messages: fits ? rows : [],
          trimmed: !fits,
          estimatedTokensBefore: 100,
          estimatedTokensAfter: 100,
        };
      },
    },
    group,
    input,
    4096,
  );
  assert.equal(trimmed, !keep);
  assert.equal(messages.filter((m) => m.cacheBreakpoint).length, keep ? 2 : 1);
  const tail = messages.slice(messages.findLastIndex((m) => m.cacheBreakpoint) + 1).map((m) => m.content);
  const turn = ["## Current player submission", input];
  if (keep) assert.match(tail.shift()!, /^Resuming after a break/);
  assert.deepEqual(tail, ["Room and private views", ...turn]);
  assert.equal(messages.filter((m) => m.content === input).length, 1);
}
const yesterday = { ...second, transcriptAt: "2026-11-12 09:00" };
const once = assembleVenueWritingMessages([old, yesterday], input);
const twice = assembleVenueWritingMessages([old, { ...yesterday, beforeBreak: true }], input);
assert.deepEqual(once.slice(0, 2), twice.slice(0, 2), "A new gap leaves the prior transcript and marker intact.");
assert(once[2].content.includes(first.transcriptAt) && twice[2].content.includes(yesterday.transcriptAt));
assert(!assembleVenueWritingMessages([yesterday], input).some((m) => m.content.includes("last break")));
// Same-minute visits still have distinct boundaries. Only retained visits count.
const visits = [
  { ...old, previousVisit: "private-first" },
  { ...old, previousVisit: "private-second", text: "Rosa: second visit" },
  { ...second, text: "Rosa: third visit" },
];
const visitMessages = assembleVenueWritingMessages(visits, input);
const boundary = "New visit. Intervening events unknown.";
assert(!JSON.stringify(visitMessages).includes("private-"));
assert(!visitMessages[0].content.includes(boundary));
for (const i of [1, 2]) {
  assert(visitMessages[i].content.startsWith(boundary));
  assert(visitMessages[i].content.includes(first.transcriptAt));
  assert(visitMessages[i].content.endsWith(visits[i].text));
}
assert.equal(visitMessages.length, 4);
assert(visitMessages[2].cacheBreakpoint);
const trimmed = assembleVenueWritingMessages(visits.slice(1), input);
assert.equal(trimmed[0].content, audienceHeader + "\n\n" + visits[1].text);
assert.deepEqual(trimmed.slice(1), visitMessages.slice(2));
const nextVisit = assembleVenueWritingMessages(
  [...visits.slice(0, 2), { ...old, previousVisit: "private-third", text: visits[2].text }],
  input,
);
assert.deepEqual(nextVisit.slice(0, 3), visitMessages.slice(0, 3));
console.log("Sparse narration parsing and bounded exact prompt fitting passed.");
