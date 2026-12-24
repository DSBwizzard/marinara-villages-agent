// Test cases: scene-cost/ordinary, scene-cost/greeting, scene-cost/multi-resident, scene-cost/mixed-input, scene-cost/disclosure, scene-cost/relationship, scene-cost/wish-progress, scene-cost/wish-fulfilled, scene-cost/invitation, scene-cost/refusal, scene-cost/physical, scene-cost/movement-privacy, scene-cost/combined, scene-cost/long-history, scene-cost/rich-resident
import assert from "node:assert/strict";
import { wantsCase } from "../scripts/test-cases.mjs";
import { runSceneCostFixtures, sceneCachePrefixes, sceneCostCases } from "./fixtures/scene-cost.fixture.js";
const prefix = [
  { role: "system", content: "Profile" },
  { role: "user", content: "Format", cacheBreakpoint: true },
  { role: "user", content: "Question" },
  { role: "assistant", content: "Answer", cacheBreakpoint: true },
];
const marks = sceneCachePrefixes(prefix);
assert.deepEqual(
  marks.map((mark) => mark.messages),
  [2, 4],
);
assert.deepEqual(sceneCachePrefixes([...prefix, { role: "user", content: "Next" }]), marks);
prefix[2].content = "Another question";
assert.deepEqual(sceneCachePrefixes(prefix)[0], marks[0]);
assert.notDeepEqual(sceneCachePrefixes(prefix)[1], marks[1]);
prefix[0].role = "user";
assert.notDeepEqual(sceneCachePrefixes(prefix)[0], marks[0]);
assert.deepEqual(sceneCachePrefixes(prefix.slice(0, 1)), []);
const report = await runSceneCostFixtures();
assert.deepEqual(
  report.results.map((row) => row.id),
  sceneCostCases.filter((id) => wantsCase("scene-cost/" + id)),
);
assert(
  report.results.every((row) => row.providerRequests === 0 && row.mockedCompletions === 1 && row.replayRequests === 0),
);
