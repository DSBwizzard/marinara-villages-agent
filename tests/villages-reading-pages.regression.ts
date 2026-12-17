import assert from "node:assert/strict";
import {
  isAttributedSceneDialogue,
  sceneDialogueNodes,
  sceneLineParser,
  sceneNarrationNodes,
  sceneReadingSteps,
  transcriptLimit,
} from "../packages/villages/src/client/features/scenes/scene-dialogue.js";
import { parseVillagesInlineMarkdown } from "../packages/villages/src/client/shared/villages-inline-markdown.js";
import {
  paginateReading,
  readingText,
  sliceReadingNodes,
} from "../packages/villages/src/client/shared/villages-reading-pages.js";

for (const source of [
  '"Come in." *She opens the door.* "Watch the step."',
  "“It’s open.” She checks the latch. “I said ‘come in’.”",
  "「どうぞ」彼女は扉を開けた。「足元にご注意を」",
]) {
  const nodes = sceneDialogueNodes(source);
  const original = readingText(parseVillagesInlineMarkdown(source));
  assert.deepEqual(
    nodes.map((node) => (node.kind === "styled" ? node.style : node.kind)),
    ["text", "scene-direction", "text"],
  );
  assert.equal(readingText(nodes), original);
  const pages = paginateReading(nodes, (start, end) => end - start <= 15);
  assert.equal(pages.map(({ start, end }) => readingText(sliceReadingNodes(nodes, start, end))).join(""), original);
  assert(
    pages.some(({ start, end }) =>
      sliceReadingNodes(nodes, start, end).some((node) => node.kind === "styled" && node.style === "scene-direction"),
    ),
  );
}

for (const source of [
  'We call it "the board." I brought it.',
  "“Tea” or “coffee”?",
  "“Tea” or “coffee”",
  "“Red”, “blue”, “green”",
  "“First.”\n\nShe puts down the note.\n\n“Second.”",
  '"Come in." She opens the door.',
  '"Come in." She opens the door. "Watch the step.',
  '"He said "really" out loud." She opens the door. "Watch the step."',
  '"Read `\"sample\"`." She nods. "Keep going."',
  '"Read [\"sample\"](https://example.com)." She nods. "Keep going."',
  "“He said “right here” already.” She nods. “Keep going.”",
])
  assert.deepEqual(sceneDialogueNodes(source), parseVillagesInlineMarkdown(source));
const paragraphs = "“Wait.” She puts down the note. “Now.”\n\nThe ink is dry.";
const formatted = sceneDialogueNodes(paragraphs);
const markedAction = "*She waits.*\n\nShe lifts the *heavy* lid.";
assert.deepEqual(
  sceneNarrationNodes(markedAction).filter((node) => node.kind === "styled"),
  [{ kind: "styled", style: "italic", children: [{ kind: "text", text: "heavy" }] }],
);
assert.deepEqual(sceneNarrationNodes("***Silence.***"), [
  { kind: "styled", style: "bold", children: [{ kind: "text", text: "Silence." }] },
]);
assert.deepEqual(
  sceneLineParser({ role: "user", kind: "input", speakerId: "player" })("*My turn.*"),
  parseVillagesInlineMarkdown("*My turn.*"),
);
const steps = sceneReadingSteps(
  [
    {
      id: "mixed",
      content: paragraphs,
      role: "assistant",
      kind: "dialogue",
      speakerId: "resident",
      name: "Mara",
      at: "",
    },
  ],
  "reply",
);
assert.deepEqual(
  steps.map(({ text, paragraph, run }) => [text.trim(), paragraph, run]),
  [
    ["“Wait.” She puts down the note.", 0, 0],
    ["“Now.”", 0, 1],
    ["The ink is dry.", 1, 0],
  ],
);
assert.equal(readingText(formatted), paragraphs);
const mari = {
  role: "assistant" as const,
  kind: "dialogue" as const,
  speakerId: "mari",
  name: "Mari",
  at: "",
  readingBeat: "tea",
};
const staged = sceneReadingSteps(
  [
    { ...mari, id: "smile", content: "Tea?\n\nHere.", staging: [{ characterId: "mari", expression: "smile" }] },
    { ...mari, id: "frown", content: "Cold.", staging: [{ characterId: "mari", expression: "frown" }] },
  ],
  "intro",
  true,
);
assert.deepEqual(
  staged.map(({ id, text }) => [id, text]),
  [
    ["smile", "Tea?"],
    ["smile", "Here."],
    ["frown", "Cold."],
  ],
);
assert.equal(new Set(staged.map((step) => step.key)).size, 3);
const groupLines = [
  { ...mari, id: "tea", content: "**Tea?**" },
  { ...mari, id: "friend", speakerId: "friend", name: "Eli", content: "Just a little.\n\nNo milk." },
  { ...mari, id: "secret", content: "One more thing.", readingBeat: "later" },
];
const groupSteps = sceneReadingSteps(groupLines, "group");
const prefix = groupSteps[0].text.indexOf("little");
assert.ok(prefix > 0);
const limits = transcriptLimit(groupLines, groupSteps, 0, prefix, []);
assert.match(readingText(limits.get("tea")!), /Tea\?/);
assert.equal(readingText(limits.get("friend")!).trim(), "“Just a");
assert.deepEqual(limits.get("secret"), []);
const beforeOther = transcriptLimit(groupLines, groupSteps, 0, 2, []);
assert.deepEqual(beforeOther.get("friend"), []);
const next = transcriptLimit(groupLines, groupSteps, 1, groupSteps[1].text.length, []);
assert.match(readingText(next.get("friend")!), /No milk/);
assert.deepEqual(next.get("secret"), []);
const quoted = sceneReadingSteps(
  [
    { ...mari, id: "hello", content: "“Welcome.\n\nCome this way.”" },
    { ...mari, kind: "narration", speakerId: "__venue_scene__", id: "point", content: "She points." },
  ],
  "intro",
);
assert.deepEqual(
  quoted.map((step) => step.text),
  ["“Welcome.", "Come this way.” She points."],
);
assert.equal(formatted.filter((node) => node.kind === "styled" && node.style === "scene-direction").length, 1);
assert(isAttributedSceneDialogue({ role: "assistant", kind: "whisper", speakerId: "resident" }));
assert(!isAttributedSceneDialogue({ role: "user", kind: "dialogue", speakerId: "player" }));
assert(!isAttributedSceneDialogue({ role: "assistant", kind: "narration", speakerId: "__venue_scene__" }));
assert(!isAttributedSceneDialogue({ role: "assistant", kind: "dialogue", speakerId: "__venue_scene__" }));

const source =
  "First sentence. **A longer bold sentence with *nested emphasis* inside it continues for several words.** Last sentence.";
const nodes = parseVillagesInlineMarkdown(source);
const text = readingText(nodes);
const pages = paginateReading(nodes, (start, end) => end - start <= 45);
const fullThought =
  "She leans against the wall by the fountain, a book tucked under her arm, and raises a finger just as he opens his mouth to ask what time it is. He waits.";
assert.equal(
  paginateReading(parseVillagesInlineMarkdown(fullThought), () => true, false, true).length,
  1,
  "A Scene that fits stays together regardless of word count",
);
const longSentence = "She folds the letter, sets it beside the cup, and looks out across the empty garden.";
const clauses = paginateReading(parseVillagesInlineMarkdown(longSentence), (a, b) => b - a <= 54, false, true);
assert.equal(longSentence.slice(0, clauses[0].end), "She folds the letter, sets it beside the cup, ");
assert.equal(clauses.map(({ start, end }) => longSentence.slice(start, end)).join(""), longSentence);
assert.ok(pages.length > 2);
assert.equal(readingText(sliceReadingNodes(nodes, pages[0].start, pages[0].end)), "First sentence. ");
assert.equal(pages.map((page) => readingText(sliceReadingNodes(nodes, page.start, page.end))).join(""), text);
assert.ok(
  pages
    .slice(1, -1)
    .every((page) => sliceReadingNodes(nodes, page.start, page.end).some((node) => node.kind === "styled")),
);
assert.ok(pages.every((page) => page.end > page.start));
assert.equal(pages[0].start, 0);
assert.equal(pages.at(-1)!.end, text.length);
for (let index = 1; index < pages.length; index++) assert.equal(pages[index].start, pages[index - 1].end);

for (const source of [
  "",
  "OneWordWithoutBreaks".repeat(20),
  "你好世界。مرحبا بالعالم 👨‍👩‍👧‍👦 café! ".repeat(5),
  "Line one\nLine two\nLine three",
]) {
  const nodes = parseVillagesInlineMarkdown(source);
  const pages = paginateReading(nodes, (start, end) => end - start <= 20);
  assert.equal(
    pages.map((page) => readingText(sliceReadingNodes(nodes, page.start, page.end))).join(""),
    readingText(nodes),
  );
}
const code = parseVillagesInlineMarkdown("Before `a very long indivisible code expression` after.");
const codePages = paginateReading(code, (start, end) => end - start <= 12);
assert.equal(
  codePages.flatMap((page) => sliceReadingNodes(code, page.start, page.end)).filter((node) => node.kind === "code")
    .length,
  1,
);
const link = parseVillagesInlineMarkdown("Read [a long descriptive label](https://example.com) now.");
const linkPages = paginateReading(link, (start, end) => end - start <= 12);
assert.equal(
  linkPages.flatMap((page) => sliceReadingNodes(link, page.start, page.end)).filter((node) => node.kind === "link")
    .length,
  1,
);
assert.deepEqual(
  paginateReading(nodes, () => false, true),
  [{ start: 0, end: text.length }],
);
for (const source of [
  "`" + "👨‍👩‍👧‍👦".repeat(12) + "`",
  "[" + "LongLabel".repeat(20) + "](https://example.com)",
  "```\none\ntwo\nthree\nfour\nfive\nsix\n```",
  "Unbroken".repeat(30),
]) {
  const nodes = parseVillagesInlineMarkdown(source);
  const pages = paginateReading(
    nodes,
    (start, end) => [...new Intl.Segmenter().segment(readingText(nodes).slice(start, end))].length <= 10,
    false,
    true,
  );
  assert(pages.length > 1);
  assert(
    pages.every(
      ({ start, end }) => [...new Intl.Segmenter().segment(readingText(nodes).slice(start, end))].length <= 10,
    ),
  );
  assert.equal(
    pages.map(({ start, end }) => readingText(sliceReadingNodes(nodes, start, end))).join(""),
    readingText(nodes),
  );
  for (const node of pages.flatMap(({ start, end }) => sliceReadingNodes(nodes, start, end)))
    if (node.kind === "link") assert.equal(node.href, "https://example.com");
}
console.log("villages-reading-pages: exact text, formatting, sentence/word boundaries and atomic content passed");

const nestedQuote = '"\\"Good morning,\\" he says." She puts her cup down. "Come in."';
assert.equal(
  readingText(sceneDialogueNodes(nestedQuote)),
  '""Good morning," he says." She puts her cup down. "Come in."',
);
assert.equal(readingText(parseVillagesInlineMarkdown(nestedQuote)), nestedQuote);
assert.equal(readingText(sceneDialogueNodes('`\\"`')), '\\"');
