import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, expect, fulfill, mockEngineLookups, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot as fixture, mapImage } from "./fixtures/villages-scene-browser.fixture.mjs";

const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await mockEngineLookups(page);
    await page.clock.setFixedTime(new Date("2026-12-17T12:00:00Z"));
    const initial = Date.parse("2026-10-24T12:00:00Z");
    const clock = {
      revision: 1,
      worldId: "browser-world",
      timeZone: "UTC",
      instant: new Date(initial).toISOString(),
      advanceMs: 0,
    };
    const actions = [];
    let simulation;
    let opened;
    let held = false;
    const receipts = new Map();
    let failure = "stale";
    await page.route("http://villages.test/", (route) =>
      fulfill(route, {
        status: 200,
        contentType: "text/html",
        body: "<style>html,body{margin:0;background:#171b25;color:white;font-family:Arial}marinara-capability-villages{display:block;height:100vh}</style><marinara-capability-villages></marinara-capability-villages>",
      }),
    );
    await page.route("**/api/villages**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      const snapshot = structuredClone(fixture);
      snapshot.settings.backgroundPace = "off";
      delete snapshot.settings.villageLife;
      snapshot.clock = structuredClone(clock);
      snapshot.village.instant = clock.instant;
      let value = snapshot;
      if (path.endsWith("/repair"))
        value = {
          seed: "world",
          identity: "world",
          people: [
            { id: "nell", name: "Nell" },
            { id: "rowan", name: "Rowan" },
          ],
          records: [],
          history: [],
          historyTotal: 0,
          historyOffset: 0,
          checkpoints: [],
          checkpointTotal: 0,
          checkpointOffset: 0,
          sceneOpen: false,
        };
      else if (path.endsWith("/repair/records")) {
        opened = new URL(route.request().url()).searchParams;
        value = { records: [], total: 0 };
      } else if (path.endsWith("/debug/weekly-planner")) {
        const selected = new URL(route.request().url()).searchParams.get("date") ?? "2026-12-17";
        const common = {
          date: "2026-12-17",
          people: ["nell", "rowan"],
          lines: [],
          changes: [],
          facts: [],
          memories: [],
        };
        value = {
          selected,
          complete: simulation?.step === 336 && !held,
          activity: {
            rowan: { decisions: 3, opportunities: 0, sent: 0, received: 1, outings: 3, encounters: 1, developments: 1 },
          },
          residents: [
            { id: "nell", name: "Nell" },
            { id: "rowan", name: "Rowan" },
          ],
          events: [
            {
              ...common,
              id: "invite",
              title: "Invitation accepted",
              kind: "invitation",
              people: ["rowan", "nell"],
              minute: 940,
              facts: ["Rowan invited Nell to the mill."],
            },
            {
              ...common,
              id: "talk",
              title: "Willow Mill",
              kind: "meeting",
              minute: 1215,
              lines: [
                { author: "nell", text: "You kept the light on." },
                { author: "rowan", text: "You said you’d find your way back by it." },
                { author: "nell", text: "I did." },
              ],
              changes: [
                {
                  from: "nell",
                  to: "rowan",
                  before: "I wonder if he remembers.",
                  after: "I trust him to leave the light on.",
                },
                { from: "rowan", to: "nell", after: "I hope she visits again." },
              ],
              memories: [
                {
                  owner: "nell",
                  kind: "perspective",
                  text: "He remembered the lamp.",
                  rootId: "private-reaction",
                  evidence: "You kept the light on.",
                },
                { owner: "rowan", kind: "Wish", text: "I want to repair the old lamp." },
              ],
            },
            {
              ...common,
              id: "think",
              title: "Private thought",
              kind: "thought",
              people: ["nell"],
              minute: 1270,
              lines: [{ author: "nell", text: "I wonder if he’ll be there tomorrow." }],
            },
            {
              ...common,
              date: "2026-12-19",
              minute: 440,
              people: ["nell"],
              id: "basic-agenda",
              title: "Basic Agenda",
              kind: "plan",
              facts: [
                "Weekly personalization was unavailable. Villages kept the usual routine and existing commitments.",
              ],
            },
            ...Array.from({ length: 24 }, (_, i) => ({
              ...common,
              date: "2026-12-18",
              id: "event-" + i,
              title: "Visit " + (i + 1),
              minute: 500 + i * 30,
              kind: "meeting",
              facts: ["Arrived at the mill."],
            })),
          ],
        };
      } else if (path.endsWith("/debug/return-catchup")) {
        const empty = {
          requests: 0,
          input: 0,
          output: 0,
          estimated: 0,
          missingOutput: 0,
          largest: 0,
          reduced: 0,
          blocked: 0,
        };
        const row = {
          ...empty,
          requests: 2,
          input: 7400,
          output: 320,
          estimated: 1,
          missingOutput: 1,
          largest: 5100,
          reduced: 1,
          blocked: 1,
        };
        const daily = { totals: empty, activities: [] };
        value = {
          busy: false,
          blocked: held && simulation?.steps === 336,
          problem: held
            ? { kind: "resident-planning", saved: true, attempts: 1, diagnostic: { code: "WORK_APPLICATION_FAILED" } }
            : undefined,
          requests: 12,
          simulation,
          events:
            simulation?.steps === 336 && !held
              ? [
                  {
                    at: clock.instant,
                    lastRun: true,
                    people: "Mara",
                    kind: "Free time",
                    result: "Considered a private intention",
                    updates: 1,
                  },
                ]
              : [],
          meetings: [],
          tokens: {
            simulation: { totals: row, activities: [{ activity: "initiative", ...row }] },
            ordinary: daily,
            preparation: daily,
            incomplete: false,
          },
        };
      } else if (path.endsWith("/background/catchup")) value = { batch: null };
      else if (path.endsWith("/rooms/active")) value = { session: null, debugDiscardEnabled: false };
      else if (path.endsWith("/town-map")) value = { image: mapImage };
      else if (path.endsWith("/rooms/archive")) value = { visits: [], total: 0 };
      else if (path.endsWith("/debug/runtime")) value = { verbose: false, effective: false, engineEnabled: false };
      else if (path.endsWith("/clock")) {
        const actionId = new URL(route.request().url()).searchParams.get("actionId");
        value = { ...clock, ...(receipts.has(actionId) ? { advanceReceipt: receipts.get(actionId) } : {}) };
      } else if (path.endsWith("/clock/advance")) {
        const action = route.request().postDataJSON();
        if (action.simulation) {
          assert.equal(new URL(route.request().url()).searchParams.get("simulate"), "1");
          if (action.simulation.step === 1) {
            assert.equal(action.actionId, action.simulation.id);
            simulation = { ...action.simulation, used: 0 };
          } else assert.equal(action.simulation.id, simulation.id);
          simulation.step = action.simulation.step;
          simulation.actionId = action.actionId;
          simulation.used++;
        }
        actions.push(action);
        if (failure === "stale") {
          clock.revision++;
          clock.advanceMs += 86_400_000;
          clock.lastAdvanceActionId = "other-tab";
          clock.instant = new Date(initial + clock.advanceMs).toISOString();
          failure = "";
          await fulfill(route, { status: 409, json: { error: "Time already changed. Refresh the clock." } });
          return;
        }
        if (!receipts.has(action.actionId)) {
          assert.equal(action.revision, clock.revision);
          clock.revision++;
          clock.advanceMs += action.milliseconds;
          clock.lastAdvanceActionId = action.actionId;
          receipts.set(action.actionId, { actionId: action.actionId, milliseconds: action.milliseconds });
          clock.instant = new Date(initial + clock.advanceMs).toISOString();
        }
        if (failure === "after-save" || failure === "after-save-and-other") {
          if (failure === "after-save-and-other") {
            clock.revision++;
            clock.advanceMs += 60_000;
            clock.lastAdvanceActionId = "other-tab-later";
            clock.instant = new Date(initial + clock.advanceMs).toISOString();
          }
          failure = "";
          await fulfill(route, { status: 500, json: { error: "Time saved; catch-up interrupted." } });
          return;
        }
        snapshot.clock = structuredClone(clock);
        snapshot.village.instant = clock.instant;
      } else if (path.endsWith("/clock/realtime")) {
        assert.deepEqual(route.request().postDataJSON(), { worldId: clock.worldId, revision: clock.revision });
        clock.revision++;
        clock.advanceMs = 0;
        clock.instant = new Date(initial).toISOString();
        snapshot.clock = structuredClone(clock);
        snapshot.village.instant = clock.instant;
      }
      await fulfill(route, { status: 200, json: value });
    });
    await page.goto("http://villages.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await page.getByRole("button", { name: /^(Open settings menu|More)$/, exact: true }).click();
    if (width <= 700) await page.getByRole("combobox", { name: "Section" }).selectOption("progress");
    else await page.getByRole("button", { name: "Debug", exact: true }).click();
    const panel = page.getByRole("region", { name: "Development time", exact: true });
    const tab = (name) =>
      page.getByRole("navigation", { name: "Debug" }).getByRole("button", { name, exact: true }).click();
    await tab("Tools");
    const advance = panel.getByRole("button", { name: "Advance time", exact: true });
    await expect(advance).toBeEnabled();
    await panel.getByRole("spinbutton", { name: "Time amount", exact: true }).fill("2.5");
    await advance.click();
    await expect(panel.getByRole("alert")).toContainText("Time already changed");
    await panel.getByRole("button", { name: "New advance", exact: true }).click();
    await advance.click();
    await expect(panel.getByRole("status").first()).toContainText("Time advanced");
    assert.equal(actions[1].milliseconds, 2.5 * 86_400_000);
    assert.notEqual(actions[0].actionId, actions[1].actionId, "A stale conflict has an explicit new-action escape.");
    await panel.getByRole("spinbutton", { name: "Time amount", exact: true }).fill("1.25");
    await panel.getByRole("combobox", { name: "Time unit", exact: true }).selectOption("hours");
    failure = "after-save";
    await advance.click();
    await expect(panel.getByRole("alert")).toContainText("Time saved");
    await advance.click();
    await expect(panel.getByRole("status").first()).toContainText("Time advanced");
    assert.deepEqual(
      actions[3],
      actions[2],
      "A post-save failure retries the original duration, revision and action identity.",
    );
    assert.equal(clock.advanceMs, 3.5 * 86_400_000 + 1.25 * 3_600_000);
    failure = "after-save-and-other";
    await advance.click();
    await expect(panel.getByRole("alert")).toContainText("Time saved");
    await advance.click();
    await expect(panel.getByRole("status").first()).toContainText("Time advanced");
    assert.deepEqual(actions.at(-1), actions.at(-2), "A later tab cannot prevent replaying the saved action.");
    await panel.getByRole("spinbutton", { name: "Time amount", exact: true }).fill("1.1");
    await advance.click();
    await expect(panel.getByRole("status").first()).toContainText("Time advanced");
    assert.equal(
      actions.at(-1).milliseconds,
      3_960_000,
      "Decimal hours round to milliseconds instead of failing on binary floating-point residue.",
    );
    const pace = panel.getByRole("combobox", { name: "Simulation Pace" });

    for (const control of [
      advance,
      panel.getByRole("spinbutton"),
      panel.getByRole("combobox", { name: "Time unit" }),
    ]) {
      const box = await control.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width, "Time controls fit the viewport.");
    }
    await page.screenshot({ path: `.build-tmp/time-control-${width}.png` });
    const realtime = panel.getByRole("button", { name: "Return to real time", exact: true });
    await realtime.click();
    await expect(panel.getByRole("status").first()).toHaveText("Village time is back to real time.");
    await expect(panel).toContainText("UTC (real time)");
    await expect(realtime).toHaveCount(0);
    assert.equal(clock.advanceMs, 0);
    await tab("Simulation");
    await expect(pace).toHaveValue("balanced");
    await expect(panel).toContainText("Normal activity stays on Agendas only.");
    await panel.getByRole("button", { name: "Simulate 1 hour", exact: true }).click();
    await panel.getByRole("button", { name: "Start with up to 4 requests" }).click();
    await expect(panel.getByRole("status").first()).toContainText("Simulated 1 of 1");
    assert.deepEqual(
      actions.slice(-2).map((row) => row.milliseconds),
      [1800000, 1800000],
    );
    assert.notEqual(actions.at(-1).actionId, actions.at(-2).actionId);
    await expect(panel).toContainText("2 of 4 simulation requests");
    await tab(width > 700 ? "Token usage" : "Usage");
    await expect(panel).toContainText("12 requests in 24 real hours");
    await panel.getByText("Last simulation by activity", { exact: true }).click();
    await expect(panel.getByText("Personal plans and invitations", { exact: true })).toBeVisible();
    const stats = panel.locator("dl").filter({ hasText: "Largest input" }).first();
    await expect(stats.locator("dd")).toHaveText(["2", "7,400", "320", "3,700", "5,100", "1", "1", "1", "1"]);
    await expect(stats).toContainText("Estimated inputs");
    await expect(stats).toContainText("Missing outputs");
    assert.ok(
      await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      "The breakdown fits the panel.",
    );
    await page.screenshot({ path: ".build-tmp/token-usage-" + width + ".png" });
    await tab("Simulation");
    const history = panel.getByRole("button", { name: "Activity history" });
    await expect(panel).toContainText("Simulation complete");
    held = true;
    await panel.getByRole("button", { name: "Simulate 7 days", exact: true }).click();
    await panel.getByRole("button", { name: "Start with up to 64 requests" }).click();
    await expect(panel).toContainText("Simulation blocked");
    await expect(panel).toContainText("1 of 336 steps");
    await expect(panel.getByRole("alert")).toContainText("Recover work");
    const resume = panel.getByRole("button", { name: "Continue simulation" });
    await expect(resume).toHaveCount(0);
    await expect(panel).not.toContainText("Week complete");
    const prior = actions.at(-1);
    const paid = actions.length;
    held = false;
    await history.click();
    await resume.click();
    await expect(pace).toBeDisabled();
    await expect(panel).toContainText("Continue at step 2");
    assert.equal(actions.length, paid);
    await panel.getByRole("button", { name: "Continue with up to 63 more requests" }).click();
    await expect(panel.getByRole("status").first()).toContainText("Request limit reached", { timeout: 30000 });
    assert.equal(actions[paid].simulation.id, prior.simulation.id);
    assert.equal(actions[paid].simulation.step, 2);
    assert.equal(actions[paid].simulation.limit, 64);
    assert.equal(actions.length, paid + 63);
    await expect(resume).toHaveCount(0);
    await expect(panel).not.toContainText("Week complete");
    simulation.step = 336;
    held = true;
    await history.click();
    await expect(panel).toContainText("Simulation blocked");
    await expect(panel).not.toContainText("Week complete");
    held = false;
    await history.click();
    await expect(panel).toContainText("Week complete");
    await expect(panel).toContainText("336 of 336 steps (168 of 168 hours)");
    await expect(panel).toContainText("1 recent resident decision in this run.");

    await panel.getByText("Week complete", { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: ".build-tmp/week-complete-" + width + ".png" });
    const mark = actions.length;
    await tab("History");
    const days = panel.getByRole("group", { name: "Choose a day" }).getByRole("button");
    await expect(days).toHaveCount(7);
    assert.deepEqual(await days.allTextContents(), ["Mon14", "Tue15", "Wed16", "Thu17", "Fri18", "Sat19", "Sun20"]);
    const list = panel.getByRole("region", { name: "Day events" });
    await expect(list).toContainText("3 events");
    const rows = list.getByRole("button");
    const detail = panel.getByRole("article", { name: "Event details" });
    if (width > 700) await rows.nth(1).click();
    else await expect(detail).toHaveCount(0);
    await page.screenshot({ path: ".build-tmp/planner-" + width + ".png" });
    if (width <= 700) await rows.nth(1).click();
    await expect(detail).toContainText("You kept the light on.");
    await expect(detail).toContainText("I wonder if he remembers.");
    await expect(detail).toContainText("I trust him to leave the light on.");
    await expect(detail).toContainText("I hope she visits again.");
    await page.screenshot({ path: ".build-tmp/planner-detail-" + width + ".png" });
    await detail.getByRole("button", { name: "Read full conversation" }).click();
    await expect(detail).toContainText("I did.");
    await detail.getByRole("button", { name: "See memories" }).click();
    await expect(detail).toContainText("He remembered the lamp.");
    await expect(detail).toContainText("I want to repair the old lamp.");
    await expect(detail).toContainText("Private reaction");
    await detail.getByText("Witnessed words").click();
    await expect(detail.getByText("You kept the light on.")).toBeVisible();
    await expect(detail.getByRole("button", { name: "Review this memory in REPAIR" })).toBeVisible();
    await page.screenshot({ path: ".build-tmp/weekly-private-" + width + ".png" });
    await expect(detail.getByRole("button", { name: "Open in REPAIR" })).toBeVisible();
    if (width <= 700) await detail.getByRole("button", { name: "Thursday 17" }).click();
    {
      const filter = panel.getByRole("combobox", { name: "Filter by villager" });
      await filter.selectOption("rowan");
      await expect(list.locator(".wp-summary")).toContainText("Chances to invite0");
      await expect(list.locator(".wp-summary")).toContainText("Personal changes1");
      await page.screenshot({ path: ".build-tmp/weekly-stats-" + width + ".png" });
      if (width > 700) await expect(list).toContainText("2 events");
      await filter.selectOption("");
    }
    await rows.nth(2).click();
    await expect(detail).toContainText("I wonder if");
    if (width <= 700) await detail.getByRole("button", { name: "Thursday 17" }).click();
    await days.nth(5).click();
    await list.getByRole("button", { name: /Basic Agenda/ }).click();
    await expect(detail).toContainText("Villages kept the usual routine and existing commitments.");
    if (width <= 700) await detail.getByRole("button", { name: "Saturday 19" }).click();
    await days.nth(4).click();
    await expect(list).toContainText("24 events");
    const scroll = panel.locator(".wp-list");
    assert.ok(await scroll.evaluate((e) => e.scrollHeight > e.clientHeight && e.scrollWidth <= e.clientWidth + 1));
    await list.getByRole("button", { name: /Visit 24/ }).click();
    await expect(detail).toContainText("Visit 24");
    if (width <= 700) await detail.getByRole("button", { name: "Friday 18" }).click();
    await panel.getByRole("button", { name: "Next week" }).click();
    await expect(list).toContainText("No events recorded");
    await panel.getByRole("button", { name: "Previous week" }).click();
    await expect(list).toContainText("24 events");
    await panel.getByRole("button", { name: "New simulation" }).click();
    assert.equal(actions.length, mark);
    await panel.getByRole("button", { name: "Simulate 7 days", exact: true }).click();
    const allowance = panel.getByRole("spinbutton", { name: "Requests for this run" });
    await expect(allowance).toHaveValue("64");
    await pace.selectOption("lively");
    await expect(allowance).toHaveValue("128");
    await pace.selectOption("off");
    await expect(allowance).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Start routine only" })).toBeEnabled();
    await pace.selectOption("quiet");
    await expect(allowance).toHaveValue("32");
    await pace.selectOption("balanced");
    await expect(allowance).toHaveValue("64");
    await allowance.fill("321");
    await expect(panel.getByRole("button", { name: /^Start / })).toBeDisabled();
    await panel.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(actions.length, mark);
    await panel.getByRole("button", { name: "Simulate 7 days", exact: true }).click();
    await allowance.fill("1");
    await panel.getByRole("button", { name: "Start with up to 1 request" }).click();
    await expect(panel.getByRole("status").first()).toContainText("Request limit reached");
    assert.equal(actions.length, mark + 1);
    assert.equal(actions.at(-1).simulation.steps, 336);
    assert.equal(actions.at(-1).simulation.pace, "balanced");
    await pace.selectOption("quiet");
    await panel.getByRole("button", { name: "Simulate absence (7 days)", exact: true }).click();
    await panel.getByRole("button", { name: "Start with up to 4 requests" }).click();
    await expect(panel.getByRole("status").first()).toContainText("Simulated 7 days away");
    assert.equal(actions.at(-1).simulation.steps, 1);
    assert.equal(actions.at(-1).simulation.pace, "quiet");
    assert.equal(actions.at(-1).milliseconds, 604800000);
    failure = "after-save";
    await panel.getByRole("button", { name: "Simulate 1 hour", exact: true }).click();
    await panel.getByRole("button", { name: /Start with up to/ }).click();
    await expect(panel).toContainText("Refresh Activity history to check");
    const afterLost = actions.length;
    await history.click();
    await expect(resume).toBeEnabled();
    assert.equal(actions.length, afterLost);
    await tab("History");
    await rows.nth(2).click();
    await detail.getByRole("button", { name: "Open in REPAIR" }).click();
    await expect.poll(() => opened?.get("section")).toBe("memories");
    assert.equal(opened.get("personId"), "nell");
    assert.equal(actions.length, afterLost);
    await page.close();
  }
  console.log("Custom time advances, stale conflicts, saved-request retry and desktop/phone layouts passed.");
});
