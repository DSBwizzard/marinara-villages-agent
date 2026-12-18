import assert from "node:assert/strict";
import { starterAgendaReply } from "./helpers/agenda.fixture.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import {
  parseCompactFounding,
  parseCompactFoundingCompletion,
} from "../packages/villages/src/server/domain/rules/compact-founding-rules.js";
import { routineDay } from "../packages/villages/src/server/domain/rules/owned-routine.js";
import { proposeCompactFounding } from "../packages/villages/src/server/features/founding/founding-compact.js";
import { villageFixtureDocuments } from "./helpers/village-storage.fixture.js";

import { VILLAGE_WEEKDAYS } from "../packages/villages/src/server/domain/rules/village-clock.js";
import { configureVillagesRuntime } from "../packages/villages/src/server/entry/runtime.js";
import { defaultVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { continuityPreparationContext } from "../packages/villages/src/server/domain/rules/continuity-library.js";

const card = {
  id: "a",
  name: "Ada",
  summary: "A patient gardener",
  personality: "Kind",
  tags: [],
  description: "Grows herbs",
};
const palette = [
  "Tending the herb beds",
  "Reading at home",
  "Walking in the village",
  "Preparing lunch",
  "Sharing garden advice",
  "Resting at home",
].map((activity) => ({ activity, venue: 0, duration: 90, flexible: true, essential: false, parts: [0, 1, 2, 3] }));
const payload = () => ({
  routine: "Ada tends herbs and spends quiet time at home.",
  wishes: [{ wish: "A new watering can", intensity: 1, tell: "She checks the old one for leaks" }],
  palette,
  rhythm: [],
});
const schedule = (count: number, unique: boolean) => ({
  characterId: "a",
  weekStart: "2026-09-28",
  routineSummary: "",
  talkativeness: null,
  days: Object.fromEntries(
    VILLAGE_WEEKDAYS.map((day, index) => [
      day,
      Array.from({ length: Math.min(16, Math.max(0, count - index * 16)) }, (_, slot) => ({
        time: `${String(slot).padStart(2, "0")}:00-${String(slot + 1).padStart(2, "0")}:00`,
        activity: unique ? `Native activity ${index * 16 + slot}` : "Tending the remote starship",
        status: slot % 2 ? "dnd" : "online",
      })),
    ]),
  ),
});
const context = (native: ReturnType<typeof schedule> | null) => ({
  continuity: continuityPreparationContext(defaultVillageState(), card.id, "2026-11-10T12:00:00.000Z"),
  village: "Willow",
  setting: "A quiet valley",
  home: "Cottage",
  card,
  venues: [],
  lore: ["Bridge: The bridge is old."],
  wishes: [],
  activeWishes: [],
  schedule: native,
});

// Code builds complete days from allowed dayparts; missing coverage is rejected.
{
  const answer = payload();
  assert.equal(parseCompactFounding(answer, context(null)).agenda.routineProfile!.days[0].length, 8);
  assert.throws(
    () => parseCompactFounding({ ...answer, palette: palette.map((row) => ({ ...row, parts: [0] })) }, context(null)),
    /cover every daypart/,
  );
}
// A saved routine can name the resident's assigned room, including daytime activities there.
{
  const home = venueFixture({
    id: "shop",
    name: "Shop",
    residentIds: [card.id, "other"],
    zones: [
      { id: "bed", name: "Loft", kind: "restricted", description: "", purpose: "Rest", image: null, seen: true },
      { id: "hall", name: "Hall", kind: "public", description: "", image: null, seen: true },
    ],
    destinations: { [card.id]: { sleep: "bed" }, other: { sleep: "hall" } },
  });
  const room = home.zones!.find((zone) => zone.id === "bed")!;
  const input = { ...context(null), characterId: card.id, venues: [home] };
  const answer = {
    ...payload(),
    palette: palette.map((row, i) => (i === 1 || i === 5 ? { ...row, venue: 1, zoneId: room.id } : row)),
    rhythm: [{ startMinute: 0, endMinute: 360, activity: 5 }],
  };
  const agenda = parseCompactFounding(answer, input).agenda;
  assert.equal(agenda.routineProfile!.activities[1]!.zoneId, "bed");
  assert.equal(agenda.week!.Monday![0]!.zoneId, "bed");
  assert.throws(() => parseCompactFounding(answer, { ...input, characterId: "other" }), /unavailable Zone/);
  room.ownerId = "other";
  assert.throws(() => parseCompactFounding(answer, input), /unavailable Zone/);
  delete room.ownerId;
  home.access!.bans.push({
    id: "ban",
    active: true,
    visitorId: card.id,
    zoneId: room.id,
    issuerId: "other",
    issuedAt: "2026-01-01T00:00:00Z",
    sourceLineIds: [],
  });
  assert.throws(() => parseCompactFounding(answer, input), /unavailable Zone/);
  home.access!.bans.length = 0;
  room.closed = true;
  assert.throws(() => parseCompactFounding(answer, input), /unavailable Zone/);
  room.closed = false;
  home.residentIds = [];
  assert.throws(() => parseCompactFounding(answer, input), /unavailable Zone/);
}
// Ordinary activity bounds do not limit fixed overnight rest windows.
for (const endMinute of [360, 480]) {
  const answer = {
    ...payload(),
    wishes: [],
    palette: palette.map((row) => ({ ...row, duration: 90, flexible: false, essential: true, parts: [0, 1, 2, 3] })),
    rhythm: [{ startMinute: 0, endMinute, activity: 0 }],
  };
  const strictContext = context(null);
  const profile = parseCompactFounding(answer, strictContext).agenda.routineProfile!;
  const day = routineDay(profile, "a", new Date(2026, 0, 5, 12));
  assert.equal(day[0].startMinute, 0);
  assert.equal(day[0].endMinute, endMinute);
  assert.equal(day[0].purpose, "rest", "a fixed rest window stays typed regardless of palette duration");
  answer.palette[0].duration = 360;
  assert.throws(
    () => parseCompactFounding(answer, strictContext),
    /Agenda activity 1 .*duration 360; expected 30–240 minutes/,
  );
}

async function main() {
  const unscheduled = parseCompactFounding(payload(), context(null) as any);
  assert.equal(Object.hasOwn(unscheduled, "wishes"), false, "Routine output cannot establish a desire");
  assert.equal(Object.keys(unscheduled.agenda.week ?? {}).length, 7);
  for (const weekday of VILLAGE_WEEKDAYS) {
    const blocks = unscheduled.agenda.week![weekday]!;
    assert.equal(blocks[0]!.startMinute, 0);
    assert.equal(blocks.at(-1)!.endMinute, 1440);
    assert.ok(blocks.some((block) => block.activity === "Tending the herb beds"));
  }
  const currentPayload = payload();
  const savedResponse = { content: JSON.stringify(currentPayload), finishReason: "stop" };
  const recovered = parseCompactFoundingCompletion(savedResponse, context(null)).agenda;
  assert.equal(recovered.routineProfile!.days.length, 7);
  assert.ok(recovered.routineProfile!.days.every((day) => day.length === 8));
  assert.deepEqual(
    JSON.parse(savedResponse.content),
    currentPayload,
    "Recovery leaves the purchased response unchanged",
  );
  const narrated = {
    ...currentPayload,
    palette: [{ ...palette[0], activity: "Right now, you’re patrolling the Hiking Trail" }, ...palette.slice(1)],
  };
  const narratedReply = { content: JSON.stringify(narrated) };
  assert.equal(
    parseCompactFoundingCompletion(narratedReply, context(null)).agenda.routineProfile!.activities[0]!.activity,
    narrated.palette[0]!.activity,
    "An older saved reply retains its original schedule text.",
  );
  assert.equal(
    parseCompactFoundingCompletion(narratedReply, { ...context(null), activityLabelFormat: 1 }).agenda.routineProfile!
      .activities[0]!.activity,
    "Patrolling the Hiking Trail",
  );
  assert.throws(
    () => parseCompactFoundingCompletion({ ...savedResponse, finishReason: "length" }, context(null)),
    /truncated/,
  );

  assert.throws(() => parseCompactFounding({ ...payload(), rhythm: undefined }, context(null) as any), /rest windows/);

  const legacyStarterContext = { ...context(null), starterWeekStart: "2026-11-11" };
  const starterContext = { ...legacyStarterContext, starterRestFormat: 1 as const };
  const starterReply = { ...payload(), ...starterAgendaReply() };
  const starter = parseCompactFounding(starterReply, starterContext).starterWeek!;
  const dates = new Set(starter.slots.map(({ date }) => date));
  assert.equal(dates.size, 7);
  const timeLayouts = Array.from(dates, (date) =>
    starter.slots.filter((slot) => slot.date === date).map(({ startMinute, endMinute }) => [startMinute, endMinute]),
  );
  assert.equal(new Set(timeLayouts.map((layout) => JSON.stringify(layout))).size, 7);
  assert.equal(starter.through, "2026-11-17");
  const unlabeled = parseCompactFounding(
    {
      ...starterReply,
      rest: [
        [0, 360],
        [1290, 1440],
      ],
      starterDays: starterReply.starterDays.map((day, index) =>
        index === 6 ? [["Sleeping at home", 0], ...day.slice(1)] : day,
      ),
    },
    legacyStarterContext,
  );
  assert.deepEqual(
    unlabeled.agenda
      .week!.Wednesday!.filter(({ essential }) => essential)
      .map(({ activity, startMinute, endMinute }) => [activity, startMinute, endMinute]),
    [
      ["Resting at home", 0, 360],
      ["Resting at home", 1290, 1440],
    ],
  );
  assert.equal(new Set(unlabeled.starterWeek!.slots.map(({ date }) => date)).size, 7);
  const seventhDay = unlabeled.starterWeek!.slots.findIndex(({ date }) => date === "2026-11-17");
  assert.equal(unlabeled.starterWeek!.choices[seventhDay]?.activity, "Sleeping at home");
  assert.throws(
    () =>
      parseCompactFounding(
        { ...starterReply, rest: [], starterDays: Array(7).fill(Array(8).fill(["Sleeping", 0])) },
        starterContext,
      ),
    /repeat|variety/i,
  );
  assert.throws(
    () => parseCompactFounding({ ...starterReply, rest: [[0, -1]] }, legacyStarterContext),
    /rest window is invalid/,
  );
  const fixedActivities = (rest: unknown[]) =>
    parseCompactFounding({ ...starterReply, rest }, starterContext)
      .agenda.week!.Wednesday!.filter(({ essential }) => essential)
      .map(({ activity }) => activity);
  const earlySleep = { kind: "sleep", startMinute: 120, endMinute: 480 };
  assert.deepEqual(
    fixedActivities([
      { ...earlySleep, label: "At home" },
      { kind: "nap", startMinute: 800, endMinute: 830 },
    ]),
    ["Sleeping", "Napping"],
  );
  assert.deepEqual(
    fixedActivities([earlySleep, { kind: "other", startMinute: 800, endMinute: 830, label: "Recharging in sunlight" }]),
    ["Sleeping", "Recharging in sunlight"],
  );
  assert.deepEqual(fixedActivities([{ kind: "other", startMinute: 800, endMinute: 830 }]), ["Resting"]);
  assert.throws(
    () => fixedActivities([{ kind: "other", startMinute: 800, endMinute: 830, label: 22 }]),
    /short standalone label/,
  );
  assert.throws(() => fixedActivities([{ kind: "other", startMinute: -1, endMinute: 830 }]), /invalid/);
  assert.throws(() => fixedActivities([[120, 480]]), /valid kind/);
  assert.throws(
    () =>
      parseCompactFounding(
        { ...starterReply, starterDays: Array(7).fill(starterReply.starterDays[0]) },
        starterContext,
      ),
    /repeats too many/,
  );

  let calls = 0;
  let capturedPrompt = "";
  let options: Record<string, unknown> = {};
  let answer = payload();
  let usageDocument: any = null;
  const release = configureVillagesRuntime({
    isDebugAgentsEnabled: () => false,
    getAgentConfig: async () => ({ connectionId: "flash-class" }),
    persistence: {
      documents: villageFixtureDocuments({
        getById: async () => structuredClone(usageDocument),
        create: async (input: any) => {
          assert.equal(usageDocument, null);
          usageDocument = { ...structuredClone(input), revision: 1 };
          return structuredClone(usageDocument);
        },
        update: async (input: any) => {
          assert.equal(input.expectedRevision, usageDocument.revision);
          usageDocument = { ...structuredClone(input), revision: usageDocument.revision + 1 };
          return structuredClone(usageDocument);
        },
      }),
    },
    languageModels: {
      resolveForRequest: async () => ({
        name: "Flash-class test model",
        maxOutputTokens: 4_000,
        fitContext: (messages: unknown[], options: any) => ({
          messages,
          maxTokens: options.maxTokens,
          estimatedTokensAfter: 900,
        }),
        chatComplete: async (_messages: unknown[], next: Record<string, unknown>) => {
          calls += 1;
          capturedPrompt = _messages.map((message: any) => message.content).join("\n");
          options = next;
          return {
            content: JSON.stringify(answer),
            finishReason: "stop",
            usage: { promptTokens: 900, completionTokens: 500 },
          };
        },
      }),
    },
  } as any);
  try {
    for (const [native, _count] of [
      [null, 0],
      [schedule(50, false), 50],
      [schedule(111, true), 111],
    ] as const) {
      answer = payload();
      const before = calls;
      await proposeCompactFounding(context(native) as any, async () => {});
      assert.equal(calls, before + 1, "one package-level request handles this villager's full founding plan");
    }
    for (const playerBackground of ["", "I arrived to help the harbor."]) {
      const roleContext = {
        ...context(null),
        setting: "S".repeat(4000),
        playerBackground,
        playerPersonaName: "Robin",
        activityLabelFormat: 2 as const,
      };
      const before = calls;
      answer = payload();
      await proposeCompactFounding(roleContext as any, async () => {});
      assert.ok(
        capturedPrompt.includes(JSON.stringify({ name: "Robin", startingBackground: playerBackground })),
        "the role is separate from truncated scenery",
      );
      assert.equal(calls, before + 1, "role context adds no generation call");
    }
    assert.match(capturedPrompt, /Omit Wishes/);
    assert.match(capturedPrompt, /short standalone activity labels/);
    assert.match(capturedPrompt, /purpose:"ordinary"\|"rest"\|"work"/);
    assert.doesNotMatch(capturedPrompt, /Right now you are/);
    assert.match(capturedPrompt, /30 to 240 inclusive/);
    assert.match(capturedPrompt, /independently of palette duration/);
    assert.doesNotMatch(
      capturedPrompt,
      /chocolate|identifying a tune|stuck in their head|borrowing a pencil|repair a favorite chair|arrange a picnic|perform a song|"activity":"reading"/,
    );
    const beforeStarter = calls;
    answer = starterReply;
    const prepared = await proposeCompactFounding(starterContext, async () => {});
    assert.equal(calls, beforeStarter + 1, "The existing Founding request captures the entire starter week.");
    assert.ok(prepared.starterWeek?.choices.every(Boolean));
    assert.equal(prepared.agenda.week!.Wednesday!.find(({ startMinute }) => startMinute === 1320)?.essential, true);
    assert.equal(usageDocument.data.requests.length, calls, "every founding request is accounted for");
    assert.ok(usageDocument.data.requests.every((request: any) => request.status === "complete"));
    assert.equal(options.maxTokens, 2048);
    assert(!Object.hasOwn(options, "reasoningEffort"));
  } finally {
    release();
  }
  console.log("Villages compact founding regressions passed.");
}

await main();
