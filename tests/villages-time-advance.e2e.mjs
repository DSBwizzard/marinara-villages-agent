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
    let visible;
    let saves = 0;
    let opened;
    let held = false,
      missing = false,
      replayThrough,
      missingAgendas,
      basic = false,
      repeatPlan;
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
      if (path.endsWith("/background/presence")) visible = route.request().postDataJSON().visible;
      const snapshot = structuredClone(fixture);
      snapshot.settings.backgroundPace = "off";
      delete snapshot.settings.villageLife;
      if (missing) snapshot.arrivalHistory = { people: snapshot.villagers.map((p) => p.characterId) };
      snapshot.clock = structuredClone(clock);
      snapshot.village.instant = clock.instant;
      let value = snapshot;
      if (path.endsWith("/repair/checkpoints")) value = { id: "starting-" + ++saves };
      else if (path.endsWith("/repair/restore")) {
        repeatPlan = route.request().postDataJSON();
        assert.equal(repeatPlan.id, simulation.startingPoint);
        assert.equal(repeatPlan.repeat.revision, clock.revision);
        assert.equal(repeatPlan.repeat.runId, simulation.id);
        assert.equal(repeatPlan.repeat.pace, "balanced");
        value = { id: repeatPlan.operationId, token: "verified", repeatId: "repeated-run" };
      } else if (path.endsWith("/repair/apply")) {
        assert.deepEqual(route.request().postDataJSON(), { id: repeatPlan.operationId, token: "verified" });
        simulation = { ...simulation, repeatOf: simulation.id, id: "repeated-run", step: 0, used: 0 };
        clock.revision++;
        clock.simulationHeld = true;
        clock.instant = simulation.startedAt;
        clock.advanceMs = Date.parse(clock.instant) - initial;
        value = {};
      } else if (path.endsWith("/repair"))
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
          replayThrough,
          missingAgendas,
          canRepeat: !!simulation?.startingPoint,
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
                    outcome: basic ? "basicAgenda" : "conversation",
                    newWishes: 2,
                    people: "Mara",
                    kind: basic ? "Agenda" : "Planned meeting",
                    result: basic ? "Used basic Agenda" : "Shared an encounter",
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
          if (action.simulation.id === "repeated-run") held = true;
          if (action.simulation.step === 1) {
            assert.equal(action.actionId, action.simulation.id);
            assert.equal("limit" in action.simulation, false);
            assert.equal(action.simulation.startingPoint, "starting-" + saves);
            simulation = {
              ...action.simulation,
              startedAt: clock.instant,
              limit: action.simulation.steps === 336 ? 28 : 4,
              used: 0,
              meetings: 3,
            };
          } else assert.equal(action.simulation.id, simulation.id);
          simulation.step = action.simulation.step;
          simulation.actionId = action.actionId;
          simulation.used = Math.min(simulation.limit, simulation.used + 1);
          clock.simulationHeld = simulation.step < simulation.steps;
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
    await panel.getByRole("combobox", { name: "Time unit" }).selectOption("days");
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
    const button = (name) => panel.getByRole("button", { name, exact: typeof name === "string" });
    const start = button(/^Start simulation/);
    const history = button("Refresh progress");
    const resume = button("Resume simulation");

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
    await expect(realtime).toBeDisabled();
    assert.equal(clock.advanceMs, 0);
    await tab("Simulate");
    await expect(button(/^Average/)).toHaveAttribute("aria-pressed", "true");
    await expect(panel.getByRole("spinbutton")).toHaveCount(0);
    await expect(start).toBeEnabled();
    await expect(button(/^Off/)).toContainText("Agendas Only");
    await expect(button(/^Average/)).toContainText("4 updates per day");
    await page.screenshot({ path: ".build-tmp/debug-setup-" + width + ".png" });
    await button("1 hour").click();
    await start.click();
    await expect(panel).toContainText("Simulation complete");
    assert.equal(saves, 1);
    assert.deepEqual(
      actions.slice(-2).map((row) => row.milliseconds),
      [1800000, 1800000],
    );
    assert.notEqual(actions.at(-1).actionId, actions.at(-2).actionId);
    await expect(panel).toContainText("2 of 4 updates used");
    await tab(width > 700 ? "Token usage" : "Usage");
    await panel.getByText("Last simulation by activity", { exact: true }).click();
    await expect(panel.getByText("Personal plans and invitations", { exact: true })).toBeVisible();
    const stats = panel.locator("dl").filter({ hasText: "Largest input" }).first();
    await expect(stats.locator("dd")).toHaveText(["2", "7,400", "320", "3,700", "5,100", "1", "1", "1", "1"]);
    await expect(stats).toContainText("AI calls");
    await expect(stats).toContainText("Estimated inputs");
    await expect(stats).toContainText("Missing outputs");
    assert.ok(
      await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      "The breakdown fits the panel.",
    );
    await page.screenshot({ path: ".build-tmp/token-usage-" + width + ".png" });
    await tab("Simulate");
    await expect(panel).toContainText("Simulation complete");
    await button("New simulation").click();
    held = true;
    await button("7 days").click();
    await start.click();
    await expect(panel).toContainText("Simulation blocked");
    await expect(panel.getByRole("alert")).toContainText("Recover work");
    await expect(resume).toHaveCount(0);
    const prior = actions.at(-1);
    const paid = actions.length;
    held = false;
    await history.click();
    await expect(resume).toBeEnabled();
    await page.screenshot({ path: ".build-tmp/debug-paused-" + width + ".png" });
    assert.equal(actions.length, paid);
    await resume.click();
    await expect(button("Pause simulation")).toBeVisible();
    await page.screenshot({ path: ".build-tmp/debug-running-" + width + ".png" });
    await expect.poll(() => actions.length).toBeGreaterThan(paid);
    // Engine can hide Villages without closing Debug. Wait for the actual presence change.
    const capability = page.locator("marinara-capability-villages");
    await capability.evaluate((element) => (element.style.display = "none"));
    await expect.poll(() => visible).toBe(false);
    const hiddenAt = actions.length;
    await expect.poll(() => actions.length).toBeGreaterThan(hiddenAt + 1);
    assert.equal(actions[hiddenAt].simulation.id, prior.simulation.id);
    await capability.evaluate((element) => (element.style.display = ""));
    await expect.poll(() => visible).toBe(true);
    await button("Pause simulation").click();
    await expect(resume).toBeEnabled();
    assert.equal(actions[paid].simulation.id, prior.simulation.id);
    assert.equal(actions[paid].simulation.step, 2);
    assert.equal(saves, 2, "Resume preserves the original starting point");
    // Reload the last completed step. The server tests exercise all 336 individual steps.
    replayThrough = "2026-11-01";
    simulation.step = 336;
    simulation.used = 28;
    clock.simulationHeld = false;
    await tab("Tools");
    await tab("Simulate");
    await expect(panel).toContainText("Simulation complete");
    await expect(panel).toContainText("28 of 28 updates used");
    await expect(panel.locator(".summary strong")).toHaveText(["1", "3", "2"]);
    await page.screenshot({ path: ".build-tmp/week-complete-" + width + ".png" });
    missingAgendas = 3;
    await tab("Tools");
    await tab("Simulate");
    await expect(panel).toContainText("Missing today’s Agendas for 3 villagers");
    await expect(panel).not.toContainText("Simulation complete");
    missingAgendas = undefined;
    basic = true;
    await tab("Tools");
    await tab("Simulate");
    await expect(panel).toContainText("Some villagers used basic routines");
    basic = false;
    let mark = actions.length;
    await button("Repeat week").click();
    await expect(panel).toContainText("Repeat this week?");
    await expect(panel).toContainText("28 new updates");
    await button(/^Quiet/).click();
    await expect(panel).toContainText("14 new updates");
    await page.screenshot({ path: ".build-tmp/debug-repeat-" + width + ".png" });
    await button("Cancel").click();
    await expect(panel).toContainText("Simulation complete");
    assert.equal(actions.length, mark);
    assert.equal(saves, 2);
    await button("Repeat week").click();
    await expect(panel).toContainText("Repeat this week?");
    await button("Repeat week").click();
    await expect(panel).toContainText("Simulation blocked");
    assert.equal(actions.at(-1).simulation.id, "repeated-run");
    assert.equal(actions.at(-1).simulation.step, 1);
    assert.equal(saves, 2);
    mark = actions.length;
    held = false;
    simulation.step = 336;
    clock.simulationHeld = false;
    await tab("Tools");
    await tab("Simulate");
    await expect(panel).toContainText("Simulation complete");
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
    await expect(panel).toContainText("Activity resumes on November 2");
    await page.screenshot({ path: ".build-tmp/debug-calendar-" + width + ".png" });
    replayThrough = undefined;
    await button(/^Continue from/).click();
    await expect(panel).toContainText("Duration");
    await button("7 days").click();
    await button(/^Busy/).click();
    await expect(panel.getByRole("spinbutton")).toHaveCount(0);
    await button(/^Off/).click();
    await expect(start).toHaveText("Start simulation");
    await button(/^Quiet/).click();
    await button("Simulate a week away").click();
    await page.screenshot({ path: ".build-tmp/debug-away-" + width + ".png" });
    assert.equal(actions.length, mark);
    await button(/^Simulate absence/).click();
    await expect(panel).toContainText("Simulation complete");
    assert.equal(actions.at(-1).simulation.steps, 1);
    assert.equal(actions.at(-1).simulation.pace, "quiet");
    assert.equal(actions.at(-1).milliseconds, 604800000);
    failure = "after-save";
    await button("New simulation").click();
    await button("1 hour").click();
    await start.click();
    await expect(history).toBeVisible();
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
    missing = true;
    simulation = undefined;
    clock.simulationHeld = false;
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await page.getByRole("button", { name: /^(Open settings menu|More)$/, exact: true }).click();
    if (width <= 700) await page.getByRole("combobox", { name: "Section" }).selectOption("progress");
    else await page.getByRole("button", { name: "Debug", exact: true }).click();
    await tab("Simulate");
    await expect(button("Review starting histories")).toBeVisible();
    await expect(start).toHaveCount(0);
    await page.screenshot({ path: ".build-tmp/debug-missing-" + width + ".png" });
    await button("Review starting histories").click();
    await button("Back to simulation").click();
    await button("Use Agendas Only").click();
    await expect(start).toBeEnabled();
    assert.equal(actions.length, afterLost);
    await page.close();
  }
  console.log("Custom time advances, stale conflicts, saved-request retry and desktop/phone layouts passed.");
});
