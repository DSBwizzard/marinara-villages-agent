import { venueFixture } from "./helpers/venues.fixture.js";
import assert from "node:assert/strict";
import { continuityPreparationContext } from "../packages/villages/src/server/domain/rules/continuity-library.js";
import {
  coerceVillageState,
  defaultVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import {
  parseCompactFounding,
  parseCompactFoundingCompletion,
} from "../packages/villages/src/server/domain/rules/compact-founding-rules.js";
import {
  foundingIdentity,
  foundingRequestMessages,
  WISH_INSTRUCTIONS,
} from "../packages/villages/src/server/domain/rules/founding-requests.js";
import {
  coerceFoundingTasks,
  foundingTaskRevision,
} from "../packages/villages/src/server/domain/rules/founding-tasks.js";
const card = {
  id: "feddy-fixture",
  name: "Synthetic resident",
  summary: "A nonhuman resident",
  description: "IDENTITY-" + "d".repeat(750),
  personality: "Reserved",
  systemPrompt: "AUTHOR-SYSTEM",
  backstory: "AUTHOR-BACKSTORY",
  appearance: "AUTHOR-APPEARANCE",
  scenario: "AUTHOR-SCENARIO",
  exampleDialogue: "AUTHOR-DIALOGUE",
  postHistoryInstructions: "AUTHOR-POST",
  admission: {
    homeworld: "Othiras",
    startingSituation: "AUTHOR-CIRCUMSTANCES",
  },
} as const;
const context = {
  continuity: continuityPreparationContext(defaultVillageState(), card.id, "2026-11-10T12:00:00.000Z"),
  village: "The place",
  setting: "A converted complex shared by residents.",
  home: "A small assigned room",
  card,
  venues: [],
  lore: [],
  activeWishes: [],
  wishes: [],
  schedule: null,
};
assert(WISH_INSTRUCTIONS.length <= 1800);
for (const task of ["routine", "wish"] as const) {
  const messages = foundingRequestMessages(context, task),
    data = JSON.parse(messages[1].content as string);
  assert.deepEqual(data.identity, foundingIdentity(card), "authored identity is preserved in full");
  assert((messages[0].content as string).toLowerCase().includes("json"));
  assert(messages.reduce((n, row) => n + (row.content as string).length, 0) <= (task === "routine" ? 6000 : 6500));
  assert.equal((JSON.stringify(messages).match(/AUTHOR-BACKSTORY/g) ?? []).length, 1, "identity is supplied once");
}
const scoped = {
  ...context,
  circumstances: {
    worldFacts: ["The river is rising."],
    worldRules: "No overnight ferries.",
    details: "retired prose",
  },
  venues: [
    venueFixture({ id: "station", name: "Station", form: "Station building", description: "retired Room prose" }),
  ],
};
const starter = foundingRequestMessages({ ...scoped, starterWeekStart: "2026-11-11" }, "routine");
const privateBackground = "A private memory of the crossing.";
const compactWish = foundingRequestMessages(
  { ...scoped, playerBackground: privateBackground, compactWishContext: true },
  "wish",
);
const wishPacket = JSON.parse(String(compactWish[1].content));
const concise = foundingRequestMessages(
  { ...scoped, playerBackground: privateBackground, compactWishContext: 2 },
  "wish",
);
assert.equal(compactWish[1].content, concise[1].content);
assert.match(String(compactWish[0].content), /grounded significance/);
assert.match(String(concise[0].content), /one specific outcome.*6–18 words.*essential conditions/);
assert.doesNotMatch(String(concise[0].content), /grounded significance/);
assert.equal(wishPacket.player.startingBackground, privateBackground);
assert(!String(compactWish[0].content).includes(privateBackground));
assert.equal(wishPacket.places[0].name, "Station");
assert(!Object.hasOwn(wishPacket.places[0], "id"));
assert.match(String(starter[0].content), /starterDays/);
const starterData = JSON.parse(String(starter[1].content));
assert.equal(starterData.starterWeekStart, "2026-11-11");
assert.deepEqual(starterData.places, [{ number: 1, name: "Station" }]);
assert(starter.reduce((n, row) => n + String(row.content).length, 0) <= 6000);
const restIntent = foundingRequestMessages(
  { ...scoped, starterWeekStart: "2026-11-11", starterRestFormat: 1 },
  "routine",
);
assert.match(String(restIntent[0].content), /kind:"sleep"\|"nap"\|"other"/);
assert.doesNotMatch(String(restIntent[0].content), /Sketching the mill gate|Resting at home|Sleeping|Napping/);
assert.deepEqual(restIntent[1], starter[1]);
for (const task of ["routine", "wish"] as const) {
  const content = String(foundingRequestMessages(scoped, task)[1].content),
    data = JSON.parse(content);
  assert.deepEqual(data.circumstances, {
    worldFacts: task === "wish" ? ["The river is rising."] : [],
    worldRules: "No overnight ferries.",
  });
  assert.equal(data.places[0].form, "Station building");
  assert.doesNotMatch(content, /retired.*prose/);
}
const long = foundingRequestMessages({ ...context, card: { ...card, description: "d".repeat(40000) } }, "routine");
assert.equal(
  JSON.parse(long[1].content as string).identity.description.length,
  40000,
  "prompt size targets never truncate authored identity",
);
const palette = Array.from({ length: 6 }, (_, i) => ({
  activity: "Activity " + i,
  venue: 0,
  flexible: true,
  essential: false,
  duration: 60,
  parts: [0, 1, 2, 3],
}));
const payload = {
  routine: "A varied daily rhythm",
  palette,
  days: Array.from({ length: 7 }, () => [0, 1, 2, 3, 4, 5, 0, 1]),
  rhythm: [],
};
assert.equal(Object.hasOwn(parseCompactFounding(payload, context), "wishes"), false);
assert.equal(
  parseCompactFounding({ ...payload, days: Array.from({ length: 7 }, () => [0, 1, 2, 3]) }, context).agenda
    .routineProfile!.days[0].length,
  8,
);
const task = {
  contract: 1,
  revision: "source",
  jobId: "private-slot",
  status: "completed",
  attempt: 1,
  error: "",
  receipt: "source",
  prompt: "SECRET",
  reply: "SECRET",
};
assert(!JSON.stringify(coerceFoundingTasks({ resident: { routine: task } })).includes("SECRET"));
console.log("Founding request budgets, full identity, explicit Routine contract and safe receipts passed.");

const state = coerceVillageState({
  ...defaultVillageState(),

  seed: "revision-fixture",
  setting: "Shared place",
  villagers: [
    {
      letterFontId: "caveat",
      characterId: "a",
      incarnation: "a:original",
      cardSnapshot: {
        id: "a",
        name: "A",
        description: "D",
        revision: 1,
        sourceStatus: "available",
        capturedAt: "2026-10-18T12:00:00.000Z",
      },
    },
  ],
  venues: [
    venueFixture({
      id: "hall",
      name: "Hall",
      presentation: { mapId: "", image: null, x: null, y: null },
      occupancy: { playerHome: false, residentCharacterId: null, homeKind: null },
    }),
  ],
});
const before = foundingTaskRevision(state, "a", "routine");
state.venues[0].zones![0].description = "Changed exterior.";
assert.notEqual(
  foundingTaskRevision(state, "a", "routine"),
  before,
  "the current physical description fences stale responses",
);
const facts = foundingTaskRevision(state, "a", "routine");
state.venues[0].zones![0].description += " A new established detail.";
assert.notEqual(foundingTaskRevision(state, "a", "routine"), facts);
const identity = foundingTaskRevision(state, "a", "routine");
state.villagers[0].cardSnapshot.backstory = "Changed authored history";
assert.notEqual(
  foundingTaskRevision(state, "a", "routine"),
  identity,
  "full authored source participates in ownership",
);

const presentation = foundingTaskRevision(state, "a", "routine");
state.villagers[0].cardSnapshot.nameColor = "#abcdef";
assert.equal(
  foundingTaskRevision(state, "a", "routine"),
  presentation,
  "presentation normalization is not an authored identity edit",
);

const ingredients = {
  ...payload,
  days: undefined,
  palette: palette.map((row) => ({ ...row, parts: [0, 1, 2, 3] })),
  rhythm: [{ startMinute: 1320, endMinute: 360, activity: 0 }],
};
const compiled = parseCompactFounding(ingredients, { ...context });
assert.deepEqual(
  compiled.agenda.routineProfile!.days,
  parseCompactFounding(ingredients, { ...context }).agenda.routineProfile!.days,
);
assert.equal(compiled.agenda.routineProfile!.days.length, 7);
for (const blocks of Object.values(compiled.agenda.week!)) {
  assert.equal(blocks[0].startMinute, 0);
  assert.equal(blocks.at(-1)!.endMinute, 1440);
  for (let i = 1; i < blocks.length; i++) assert.equal(blocks[i].startMinute, blocks[i - 1].endMinute);
}
assert.throws(
  () =>
    parseCompactFounding(
      { ...ingredients, palette: ingredients.palette.map((row) => ({ ...row, parts: [0] })) },
      { ...context },
    ),
  /every daypart/,
);

const weekdayIngredients = {
  ...ingredients,
  palette: ingredients.palette.map((row, index) => ({ ...row, weekdays: index < 3 ? [0] : [1, 2, 3, 4, 5, 6] })),
};
const weekdays = parseCompactFounding(weekdayIngredients, { ...context }).agenda.routineProfile!.days;
assert(
  weekdays[0].every((index) => index < 3),
  "Monday choices preserve resident weekday preferences",
);
assert(
  weekdays.slice(1).every((day) => day.every((index) => index >= 3)),
  "Other weekdays use their own allowed activities",
);
assert.throws(
  () =>
    parseCompactFounding(
      { ...ingredients, palette: ingredients.palette.map((row) => ({ ...row, weekdays: [7] })) },
      { ...context },
    ),
  /weekday/,
);

assert.throws(
  () =>
    parseCompactFounding(
      {
        ...ingredients,
        palette: ingredients.palette.map((row, index) => (index === 0 ? { ...row, duration: 360 } : row)),
      },
      { ...context },
    ),
  /Agenda activity 1 duration 360; expected 30–240 minutes/,
);

const withDescription = { ...context, identityDescriptionRevision: "first-adoption" };
for (const invalid of [
  undefined,
  null,
  "",
  "x".repeat(241),
  "Two sentences. Another sentence.",
  "- A bullet.",
  "A line.\nAnother line.",
]) {
  const parsed = parseCompactFounding({ ...payload, identityDescription: invalid }, withDescription);
  assert.equal(parsed.identityDescription, "");
  assert(parsed.agenda.routineProfile);
}
const sentence = "An adventurous bird anthro who favors a low-tech way of life.";
assert.equal(
  parseCompactFounding({ ...payload, identityDescription: sentence }, withDescription).identityDescription,
  sentence,
);
const savedReply = { content: JSON.stringify({ ...payload, identityDescription: sentence }), finishReason: "stop" };
assert.equal(parseCompactFoundingCompletion(savedReply as any, withDescription).identityDescription, sentence);
assert.equal(
  parseCompactFounding({ ...payload, identityDescription: sentence }, context).identityDescription,
  undefined,
);

const freshOpening = foundingRequestMessages({ ...context }, "routine");
assert.doesNotMatch(freshOpening[0].content as string, /oversees major changes/);
assert.match(freshOpening[0].content as string, /never invent player words, decisions/i);
