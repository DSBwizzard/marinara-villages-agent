import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";
const { authorSceneResponse } = await scenePlaybackFixtures();
import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { playerWeek, snapshot, residents, now } from "./fixtures/villages-scene-browser.fixture.mjs";

const tag = "marinara-capability-villages";
const browser = await chromium.launch({
  headless: true,
});
await withBrowser(browser, async () => {
  for (const { width, height } of [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 360, height: 640 },
    { width: 1440, height: 900 },
  ]) {
    for (const count of [1, 2, 3, 4]) {
      const mobile = width !== 1440;
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: mobile });
      await mockEngineLookups(page);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(() => {
        const viewport = new EventTarget();
        Object.assign(viewport, { height: innerHeight, width: innerWidth, offsetTop: 0, scale: 1 });
        Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
        window.sceneViewport = viewport;
      });
      const home = count % 2 === 1;
      const fixture = structuredClone(snapshot);
      fixture.settings.venues[0].occupancy.playerHome = home;
      const inviteZone = count === 4 && fixture.settings.venues[0].zones.find(({ kind }) => kind === "public");
      const session = {
        ...(inviteZone
          ? {
              whisperRecipientIds: ["mara"],
              moveWithDestinations: [{ actorId: "mara", zoneIds: [inviteZone.id] }],
              planningResidentIds: [residents[1].characterId],
              accessDestinations: [
                {
                  actorId: "mara",
                  destinations: [
                    {
                      venueId: "mill",
                      zoneId: inviteZone.id,
                      label: "The Mill / Workshop",
                      durations: ["visit"],
                    },
                  ],
                },
              ],
            }
          : {}),
        version: 2,
        id: "scene-controls",
        placeId: "mill",
        placeName: "The Mill",
        area: "public",
        zoneId: "exterior",
        startedAt: now,
        lastActivityAt: now,
        endedAt: "",
        status: "active",
        sceneRevision: 0,
        activeIds: residents.slice(0, count).map((person) => person.characterId),
        participants: residents
          .slice(0, count)
          .map(({ characterId, name }) => ({ characterId, name, doing: "listening" })),
        lines: [
          {
            id: "narration",
            role: "assistant",
            speakerId: "__venue_scene__",
            kind: "narration",
            name: "",
            content: "Rain taps against the window.",
            at: now,
          },
          {
            id: "dialogue",
            role: "assistant",
            speakerId: "mara",
            kind: "dialogue",
            name: "Mara",
            content: "Come in. I just put the kettle on.",
            at: now,
          },
        ],
        submissions: [],
      };
      fixture.venueRequests = [
        {
          id: "request",
          requesterName: "Mara",
          venueDraft: { name: "Workshop", category: "destination" },
        },
      ];
      let turns = 0;
      let offerPending = count === 1;
      let appointmentPending = count === 2;
      await page.route("**/api/villages**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        let value = fixture;
        if (path.endsWith("/connections"))
          value = { systemConnectionId: "", narrationConnectionId: "", imageConnectionId: "" };
        else if (path.endsWith("/relationships"))
          value = {
            profiles: [
              { characterId: residents[0].characterId, choices: ["date", "share"] },
              { characterId: residents[1].characterId, name: "Kit", dating: "exclusive" },
            ],
          };
        else if (path.endsWith("/mailbox"))
          value = {
            scope: snapshot.worldScope,
            folder: "inbox",
            pendingCorrespondents: [],
            letters: [],
            total: 0,
            recovery: [],
            recoveryTotal: 0,
          };
        else if (path.endsWith("/agendas")) {
          value = playerWeek(
            snapshot.worldScope,
            "2027-04-02",
            residents.map((r) => ({ id: r.characterId, name: r.name })),
          );
          const who = { actorId: residents[1].characterId, name: residents[1].name };
          value.days[0].entries.push({ ...who, source: "free", activity: "Free", startMinute: 360, endMinute: 390 });
          value.days[1].entries.push({ ...who, source: "free", activity: "Free", startMinute: 360, endMinute: 390 });
          value.days[2].entries.push({ ...who, source: "free", activity: "Free", startMinute: 1200, endMinute: 1440 });
          value.days[3].entries = Array.from({ length: 12 }, (_, i) => ({
            ...who,
            source: "told",
            activity: "Errand " + i,
            startMinute: 360 + i * 60,
            endMinute: 390 + i * 60,
          }));
        } else if (path.endsWith("/rooms/" + session.id + "/planning")) {
          const actorId = new URL(route.request().url()).searchParams.get("actorId");
          assert.equal(actorId, residents[1].characterId);
          value = {
            today: "2027-04-02",
            residents: [{ id: actorId, name: residents[1].name }],
            places: [
              {
                id: "mill",
                name: "The Mill",
                zones: [
                  { id: "exterior", name: "Entrance" },
                  { id: "workshop", name: "Workshop" },
                ],
              },
            ],
          };
        } else if (path.endsWith("/rooms/" + session.id + "/offers")) {
          if (route.request().method() === "POST") {
            assert.deepEqual(route.request().postDataJSON(), { token: "offer-token", act: "accept" });
            offerPending = false;
          }
          value = {
            residents:
              count === 2 ? [{ id: residents[1].characterId, name: residents[1].name, suggestsPlan: true }] : [],
            appointments: appointmentPending
              ? [
                  {
                    id: "tea",
                    actorId: "mara",
                    name: "Mara",
                    token: "tea-token",
                    terms: "Tea, tomorrow at 13:00, The Mill",
                    activity: "Tea",
                    time: { date: "2027-04-03", startMinute: 780, endMinute: 825 },
                    place: "The Mill",
                  },
                ]
              : [],
            offers: offerPending
              ? [{ token: "offer-token", terms: "Borrow the brass key until morning.", canWithdraw: false }]
              : [],
          };
        } else if (path.endsWith("/agendas/mara/appointments")) {
          assert.equal(route.request().method(), "POST");
          assert.deepEqual(route.request().postDataJSON(), { token: "tea-token" });
          appointmentPending = false;
          value = { days: [], confirmed: [{ id: "tea" }] };
        } else if (path.endsWith("/rooms/archive")) value = { visits: [], total: 0 };
        else if (path.endsWith("/rooms/" + session.id + "/history")) {
          assert.equal(new URL(route.request().url()).searchParams.get("scope"), fixture.worldScope);
          value = {
            scope: fixture.worldScope,
            sceneId: session.id,
            version: "a".repeat(64),
            lines: [
              ...session.lines,
              ...Array.from({ length: 30 }, (_, index) => ({
                id: "history-" + index,
                role: "assistant",
                speakerId: "__venue_scene__",
                kind: "narration",
                content: `Transcript paragraph ${index + 1}. The room is quiet and the afternoon light fills the window.`,
                at: now,
              })),
            ],
          };
        } else if (path.endsWith("/rooms/active") || path.endsWith("/rooms/activity")) value = { session };
        else if (path.endsWith("/rooms/end")) {
          const endBody = route.request().postDataJSON();
          if (count === 1) {
            assert.equal(endBody.abandonOperationId, "failed-turn");
            assert.equal(endBody.retryOfAttemptId, "failed-attempt");
            assert.equal(endBody.expectedSceneRevision, session.sceneRevision);
          }
          session.status = "closed";
          value = { session, recordEvents: [] };
        } else if (path.endsWith("/rooms/turn")) {
          turns++;
          const { message } = route.request().postDataJSON();
          session.lines.push({ id: "player", role: "user", speakerId: "", name: "", content: message, at: now });
          if (count === 1)
            session.operation = {
              id: "failed-turn",
              attemptId: "failed-attempt",
              kind: "turn",
              status: "interrupted",
              input: {},
              error: "Request interrupted",
            };
          value = { session, recordEvents: [] };
        }
        await fulfill(route, {
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(authorSceneResponse(value, fixture.worldScope)),
        });
      });
      await page.route("http://scene-controls.test/", (route) =>
        fulfill(route, {
          status: 200,
          contentType: "text/html",
          body: `<style>:root{--background:#101726;--foreground:#f2f2f5;--popover:#202938;--border:#4d5870;--primary:#af91eb;--secondary:#303b50;--muted-foreground:#bac4d7}html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:Arial} [data-component=HomeBrowserHub],.shell{height:100%;display:flex;flex-direction:column}.mari-home-browser-chrome{height:80px;flex-shrink:0}main{flex:1;min-height:0;overflow:auto}${tag}{display:block;width:100%;height:100%}</style><div data-component="HomeBrowserHub"><div class="shell"><header class="mari-home-browser-chrome">Marinara · Professor Mari · Villages</header><main data-component="HomeBrowserHub.Content"><${tag}></${tag}></main></div></div>`,
        }),
      );
      await page.goto("http://scene-controls.test/");
      await page.addScriptTag({ path: resolve("packages/villages/client.js") });
      const host = page.locator(tag);
      const composer = page.getByRole("textbox", { name: "Message at The Mill" });
      const send = page.getByRole("button", { name: "Send", exact: true });
      const dock = page.locator(`.${tag}-chat-vn`);
      const compactDock = await dock.boundingBox();
      const images = page.locator(`.${tag}-chat-cast-person > img`);
      const appointmentChip = page.getByRole("button", { name: "Mara’s invitation", exact: true });
      const appointment = page.getByRole("dialog", { name: "Meet Mara?", exact: true });
      if (count === 2) await expect(appointmentChip).toHaveCount(0);
      while (
        (await page.getByRole("button", { name: "Next paragraph", exact: true }).isVisible()) &&
        (await page.getByRole("button", { name: "Next paragraph", exact: true }).isEnabled())
      )
        await page.getByRole("button", { name: "Next paragraph", exact: true }).click();
      await expect(composer).toBeVisible();
      if (inviteZone) {
        const portrait = page.getByRole("button", { name: "Mara actions" });
        if (mobile) await portrait.tap();
        else await portrait.press("Enter");
        const move = page.getByRole("button", { name: "Move with Mara", exact: true });
        await expect(move).toBeVisible();
        const shoeprints = page.getByRole("button", { name: "Move", exact: true }).locator("svg");
        assert.deepEqual(await move.locator("svg").innerHTML(), await shoeprints.innerHTML());
        await move.click();
        const form = page.getByRole("dialog", { name: "Move with Mara" });
        await expect(form).toBeInViewport();
        for (const theme of ["day", "night"]) {
          await form.evaluate(
            (element, value) => element.closest("[data-reader-theme]").setAttribute("data-reader-theme", value),
            theme,
          );
          const ratio = await form.evaluate((element) => {
            const luminance = (color) =>
              color
                .match(/[.\d]+/g)
                .slice(0, 3)
                .map(Number)
                .map((channel) => channel / 255)
                .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
                .reduce((value, channel, index) => value + channel * [0.2126, 0.7152, 0.0722][index], 0);
            const palette = getComputedStyle(element);
            const [low, high] = [luminance(palette.color), luminance(palette.backgroundColor)].sort((a, b) => a - b);
            return (high + 0.05) / (low + 0.05);
          });
          assert(ratio >= 4.5, theme + " portrait form contrast " + ratio);
        }
        await form.getByRole("combobox", { name: "Destination" }).selectOption(inviteZone.id);
        await form.getByRole("button", { name: "Continue in Say" }).click();
        await expect(form).toHaveCount(0);
        await expect(page.getByText(/Move together now/)).toBeVisible();
        await composer.fill('"Care to walk with me?"');
        await expect(send).toBeEnabled();
        await page.getByRole("button", { name: "Remove request" }).click();
        await portrait.click();
        await page.getByRole("button", { name: "Ask Mara for access" }).click();
        const access = page.getByRole("dialog", { name: "Ask Mara for access" });
        await expect(access.getByRole("option", { name: "The Mill / Workshop" })).toBeAttached();
        await access.getByRole("button", { name: "Cancel" }).click();
        await composer.fill("An unsent ordinary draft");
        await portrait.click();
        const whisper = page.getByRole("button", { name: "Whisper to Mara" });
        await whisper.click();
        await expect(page.getByRole("dialog", { name: "Whisper to Mara" })).toHaveCount(0);
        await expect(page.getByText("Whispering to Mara")).toBeVisible();
        await page.getByRole("button", { name: "Stop whispering" }).click();
        await expect(composer).toHaveText("An unsent ordinary draft");
        await composer.fill("");
        const second = residents[1].name;
        await page.getByRole("button", { name: second + " actions" }).click();
        await expect(page.getByRole("button", { name: "Move with " + second })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Whisper to " + second })).toHaveCount(0);
        await page.getByRole("button", { name: "Plan a time with " + second }).click();
        const plan = page.getByRole("dialog", { name: "Agenda", exact: true });
        await expect(plan.locator(".filter-trigger")).toContainText(second);
        await expect(plan.locator(".pick-hours")).toHaveCount(0);
        await plan.getByRole("button", { name: "Ask when free" }).click();
        await expect(plan).toHaveCount(0);
        await expect(page.getByText(/Availability on 2027-04-02/)).toBeVisible();
        await page.getByRole("button", { name: "Remove request" }).click();
        assert.equal(turns, 0);
      }
      if (count === 2) {
        await composer.fill("A draft I want to keep.");
        const invitation = page.getByRole("button", { name: "Plan with " + residents[1].name });
        await expect(invitation).toBeInViewport();
        await invitation.click();
        const agenda = page.getByRole("dialog", { name: "Agenda", exact: true });
        await agenda.getByRole("button", { name: /Monday/ }).click();
        const later = agenda.getByRole("button", { name: "Later", exact: true });
        await expect(later).toBeEnabled();
        await later.click();
        await expect(agenda.locator(".proposal-footer")).toBeInViewport({ ratio: 1 });
        await expect(agenda.getByRole("heading", { name: "Agenda" })).toBeInViewport({ ratio: 1 });
        await agenda.getByRole("button", { name: /Sunday/ }).click();
        await agenda.locator("[data-kind=free]").click();
        const late = page.getByRole("dialog", { name: "Propose a time with " + residents[1].name });
        await expect(late.getByLabel("Until")).toHaveValue("00:00");
        await late.getByRole("button", { name: "Back" }).click();
        await expect(agenda.getByRole("button", { name: /Sunday/ })).toHaveAttribute("aria-pressed", "true");
        await agenda.getByRole("button", { name: /Saturday/ }).click();
        await expect(agenda.getByRole("button", { name: "Propose another time" })).toBeEnabled();
        await expect(agenda.getByRole("button", { name: "Ask when free" })).toHaveCount(0);
        await agenda.locator(".filter-trigger").click();
        await agenda.getByRole("button", { name: "Everyone" }).click();
        await expect(agenda.locator(".proposal-footer")).toHaveCount(0);
        await expect(agenda.locator(".pick-hours")).toHaveCount(0);
        await agenda.locator(".filter-trigger").click();
        await agenda
          .getByRole("group", { name: "Filter Agenda" })
          .getByRole("button", { name: residents[1].name })
          .click();
        await agenda.locator("[data-kind=free]").click();
        const planner = page.getByRole("dialog", { name: "Propose a time with " + residents[1].name });
        await expect(planner.getByLabel("From", { exact: true })).toHaveValue("06:00");
        await expect(planner.getByLabel("Until")).toHaveValue("06:30");
        await expect(planner.getByLabel("Village date")).toHaveValue("2027-04-03");
        await expect(planner.getByRole("combobox", { name: "Place" })).toHaveValue("");
        await planner.getByLabel("Place").selectOption("1");
        await planner.getByRole("textbox", { name: "Activity" }).fill("Compare maps");
        await planner.getByRole("button", { name: "Continue in Say" }).click();
        await expect(page.getByText(/Compare maps.*Workshop.*06:00/)).toBeVisible();
        await page.getByRole("button", { name: "Remove request" }).click();
        await expect(composer).toContainText("A draft I want to keep.");
        const dockWithDraft = await dock.boundingBox();
        await appointmentChip.click();
        await expect(appointment).toContainText("Tea");
        await expect(appointment).toContainText("1:00–1:45 PM");
        await expect(appointment).toContainText("The Mill");
        await appointment.getByRole("button", { name: "Not now" }).click();
        await expect(appointment).toHaveCount(0);
        await expect(composer).toContainText("A draft I want to keep.");
        assert.deepEqual(await dock.boundingBox(), dockWithDraft);
        await appointmentChip.click();
        await appointment.getByRole("button", { name: "Confirm" }).click();
        await expect(page.getByRole("status").filter({ hasText: "1:00 PM with Mara" })).toBeVisible();
        await expect(appointment).toHaveCount(0);
        await expect(appointmentChip).toHaveCount(0);
        assert.equal(turns, 0);
      }
      if (count === 1) {
        const offer = page.getByRole("region", { name: "Offer", exact: true });
        await expect(page.getByRole("button", { name: "Ask about an offer" })).toHaveCount(0);
        await expect(page.getByText("Borrow the brass key until morning.")).toHaveCount(0);
        assert(offerPending, "hidden legacy terms cannot be accepted by accident");
        await expect(offer).toHaveCount(0);
        assert.equal(turns, 0);
      }
      await expect(page.locator(".mari-home-browser-chrome")).toBeHidden();
      await expect(page.locator(`.${tag}-chat-vn-portrait`)).toBeVisible();
      await expect.poll(() => host.evaluate((el) => el.clientHeight)).toBe(height);
      const buttonBox = await send.boundingBox();
      assert.equal(buttonBox.width, mobile ? 44 : 32);
      assert.equal((await send.locator("svg").boundingBox()).width, 15);
      assert.equal(await send.innerText(), "", "send control has no large text label");
      // Cover browsers whose textarea scrollbars consume horizontal space.
      await page.addStyleTag({ content: `.${tag}-textarea::-webkit-scrollbar { width: 17px; }` });
      const inputBefore = await composer.locator("..").boundingBox();
      await composer.fill("A long draft to force a scrollbar. ".repeat(35));
      const inputAfter = await composer.locator("..").boundingBox();
      assert.equal(inputAfter.width, inputBefore.width, "scrollbars cannot resize the composer");
      await composer.fill("Tea sounds perfect.");
      await expect(page.getByRole("button", { name: "Previous paragraph" })).toHaveCount(0);
      await page.getByRole("button", { name: "Transcript", exact: true }).click();
      await expect(page.getByRole("log", { name: "Scene history" })).toBeVisible();
      await expect(page.getByRole("log", { name: "Scene history" })).toContainText("Rain taps against the window.");
      const historyPages = page.getByRole("navigation", { name: "Scene history pages" });
      assert.equal(
        (await historyPages.getByRole("button", { name: "Close Transcript", exact: true }).boundingBox()).height,
        mobile ? 44 : 32,
      );
      await expect(historyPages.getByRole("button", { name: "Refresh", exact: true })).toHaveCount(0);
      const expandedDock = await dock.boundingBox();
      assert(expandedDock.height > compactDock.height, "Transcript extends the existing dock upwards");
      await expect(dock).toHaveCSS("box-shadow", "none");
      const history = page.getByRole("log", { name: "Scene history" });
      await expect(history).toHaveCSS("position", "static");
      await expect(history).toHaveCSS("box-shadow", "none");
      await expect(history.locator(`.${tag}-scene-message .${tag}-chat-vn-portrait`)).toHaveCount(1);
      await expect(page.getByRole("region", { name: "Current paragraph" })).toBeHidden();
      await expect(composer).toBeDisabled();
      await expect(send).toBeDisabled();
      const messages = page.getByRole("region", { name: "Transcript messages" });
      const closeHistory = page.getByRole("button", { name: "Close Transcript", exact: true });
      const toolbarBefore = await historyPages.boundingBox();
      assert.equal(await historyPages.innerText(), "", "transcript controls use icons instead of a large text header");
      const messagesBox = await messages.boundingBox();
      assert(toolbarBefore.y + toolbarBefore.height <= messagesBox.y + 1, "toolbar stays above the text");
      for (const fraction of [0, 0.5, 1]) {
        await messages.evaluate((node, value) => {
          node.scrollTop = (node.scrollHeight - node.clientHeight) * value;
        }, fraction);
        assert.deepEqual(await historyPages.boundingBox(), toolbarBefore, "scrolling cannot move the toolbar");
        assert(
          await closeHistory.evaluate((button) => {
            const box = button.getBoundingClientRect();
            return (
              document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest("button") === button
            );
          }),
          "close control remains reachable at every scroll position",
        );
      }
      assert(
        await messages.evaluate((node) => node.scrollTop > 0),
        "long transcripts scroll inside their own text area",
      );
      if (count === 1) await page.screenshot({ path: `artifacts/transcript-controls-${width}x${height}.png` });
      await page.getByRole("button", { name: "Close Transcript", exact: true }).click();
      await expect(send).toBeEnabled();
      await expect(composer).toHaveText("Tea sounds perfect.");
      await page.getByRole("button", { name: "Venue actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Hide dialogue", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Settings", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Venue actions" }).click();
      await expect(composer).toHaveText("Tea sounds perfect.");
      await page.getByRole("button", { name: "Venue actions" }).click();
      for (const action of ["Conclude"])
        await expect(page.getByRole("menuitem", { name: action, exact: true })).toBeVisible();
      await expect(page.getByRole("menuitemradio")).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: /^(Contact|Fulfill|Knock \/ Call)$/u })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Projects", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Housing Requests", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "View Mailbox" })).toHaveCount(1);
      assert.equal(await dock.getByRole("button", { name: /Mailbox|Projects|Proposals/ }).count(), 0);
      await expect(page.getByRole("menuitem").first()).toHaveAttribute("aria-label", "Settings");
      await expect(page.getByRole("menuitem")).toHaveCount(5);
      await expect(page.getByRole("menuitem", { name: "Change this place" })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Plan a time" })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Scene settings" })).toHaveCount(0);
      await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
      await expect(page.locator("." + tag + "-room-screen")).toBeHidden();
      await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
      await expect(page.getByRole("checkbox", { name: "Send on Enter", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Return to Scene", exact: true }).click();
      await expect(composer).toHaveText("Tea sounds perfect.");

      await page.getByRole("button", { name: "Venue actions" }).click();
      const draftBeforeVenue = await composer.textContent();
      await page.getByRole("menuitem", { name: "View Venue", exact: true }).click();
      const venueProfile = page.locator("." + tag + "-venue-profile");
      await expect(venueProfile).toBeVisible();
      for (const section of ["About", "Zones", "Assignments"]) {
        await page
          .getByRole("navigation", { name: "Venue sections" })
          .getByRole("button", { name: section, exact: true })
          .click();
        await expect(venueProfile).toBeVisible();
      }
      await page.getByRole("button", { name: "Return to Scene", exact: true }).click();
      await expect(composer).toHaveText(draftBeforeVenue);
      {
        await page.getByRole("button", { name: "Venue actions" }).click();
        await page.getByRole("menuitem", { name: "View Mailbox" }).click();
        const mailbox = page.getByRole("dialog", { name: "Mailbox", exact: true });
        await expect(mailbox.getByText("Venue decisions", { exact: true })).toHaveCount(0);
        await mailbox.getByRole("button", { name: "Close Mailbox", exact: true }).click();
      }

      for (const [key, label] of [
        ["general", "General Preferences"],
        ["village", "World Configuration"],
        ["visual", "Visual Settings"],
        ["advanced", "Advanced"],
      ]) {
        await page.getByRole("button", { name: "Venue actions" }).click();
        await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
        if (mobile) await page.getByRole("combobox", { name: "Section" }).selectOption(key);
        else await page.getByRole("button", { name: label, exact: true }).click();
        if (mobile && key === "general") await expect(page.getByRole("combobox", { name: "Section" })).toHaveValue(key);
        else await expect(page.getByRole("heading", { name: label, level: 1 })).toBeVisible();
        await page.getByRole("button", { name: "Return to Scene", exact: true }).click();
        await expect(composer).toHaveText(draftBeforeVenue);
      }

      if (mobile) {
        // Fonts, reading pagination and the retained canvas settle through chained frame callbacks.
        await page.evaluate(async () => {
          await document.fonts.ready;
          for (let frame = 0; frame < 3; frame++) await new Promise((resolve) => requestAnimationFrame(resolve));
        });
        const baseline = await images.evaluateAll((nodes) =>
          nodes.map((node) => {
            const { x, y, width, height } = node.getBoundingClientRect();
            return { x, y, width, height };
          }),
        );
        const keyboardHeight = Math.min(300, Math.round(height * 0.45));
        const visible = height - keyboardHeight;
        let keyboardFirstY = 0;
        for (const resizesLayout of [false, true]) {
          await composer.focus();
          await page.evaluate((height) => {
            window.sceneViewport.height = height;
            window.sceneViewport.dispatchEvent(new Event("resize"));
          }, visible);
          if (resizesLayout) await page.setViewportSize({ width, height: visible });
          await expect(host).toHaveAttribute("data-scene-keyboard", "");
          await expect
            .poll(async () => Math.round((await dock.boundingBox()).y + (await dock.boundingBox()).height))
            .toBeLessThanOrEqual(visible);
          const after = await images.evaluateAll((nodes) =>
            nodes.map((node) => {
              const { x, y, width, height } = node.getBoundingClientRect();
              return { x, y, width, height };
            }),
          );
          for (let i = 0; i < baseline.length; i++)
            for (const key of ["x", "width", "height"])
              assert.ok(
                Math.abs(baseline[i][key] - after[i][key]) < 1,
                `keyboard preserves sprite ${i} ${key} (${resizesLayout ? "layout" : "visual"} viewport)`,
              );
          assert.ok(
            after.every((box, index) => box.y <= baseline[index].y + 1),
            "the keyboard may lift the art: " +
              JSON.stringify({ width, height, count, resizesLayout, baseline, after }),
          );
          keyboardFirstY = Math.round(after[0].y);
          assert.ok((await dock.boundingBox()).y >= 0, "dock stays inside the visible screen");
          assert.ok(
            after.some((box) => box.y + box.height > visible),
            "keyboard covers sprites without shrinking them",
          );
          await composer.fill("Keyboard draft\n" + "A longer line to wrap. ".repeat(20));
          const input = await composer.evaluate((el) => ({ client: el.clientHeight, scroll: el.scrollHeight }));
          assert.ok(input.scroll > input.client, "long drafts scroll inside the composer");
          await composer.fill("Keyboard draft");
          await page.evaluate((height) => {
            window.sceneViewport.height = height;
            window.sceneViewport.dispatchEvent(new Event("resize"));
          }, height);
          if (resizesLayout) await page.setViewportSize({ width, height });
          await expect(host).not.toHaveAttribute("data-scene-keyboard", "");
          await expect.poll(() => host.evaluate((el) => el.clientHeight)).toBe(height);
          await expect(composer).toHaveText("Keyboard draft");
        }
        // Panning that preserves the visible bottom also preserves the keyboard layout.
        await page.evaluate(
          ({ visible }) => {
            window.sceneViewport.height = visible - 30;
            window.sceneViewport.offsetTop = 30;
            document.querySelector(".shell").style.transform = "translateY(30px)";
            window.sceneViewport.dispatchEvent(new Event("scroll"));
          },
          { visible },
        );
        await expect(host).toHaveAttribute("data-scene-keyboard", "");
        await expect.poll(async () => Math.round((await images.first().boundingBox()).y)).toBe(keyboardFirstY);
        await page.evaluate((height) => {
          window.sceneViewport.height = height;
          window.sceneViewport.offsetTop = 0;
          document.querySelector(".shell").style.transform = "";
          window.sceneViewport.dispatchEvent(new Event("resize"));
        }, height);
        await expect(host).not.toHaveAttribute("data-scene-keyboard", "");
        await expect.poll(() => host.evaluate((el) => el.clientHeight)).toBe(height);
        // iOS-style panning may offset the entire lost height, keeping the bottom unchanged.
        await page.evaluate(
          ({ visible, keyboardHeight }) => {
            window.sceneViewport.height = visible;
            window.sceneViewport.offsetTop = keyboardHeight;
            const shell = document.querySelector(".shell");
            shell.style.height = `${visible}px`;
            shell.style.transform = `translateY(${keyboardHeight}px)`;
            window.sceneViewport.dispatchEvent(new Event("scroll"));
          },
          { visible, keyboardHeight },
        );
        await expect(host).toHaveAttribute("data-scene-keyboard", "");
        await expect.poll(() => host.evaluate((el) => el.clientHeight)).toBe(height);
        await expect
          .poll(async () => Math.round((await images.first().boundingBox()).y))
          .toBe(Math.round(baseline[0].y));
        await page.evaluate((height) => {
          window.sceneViewport.height = height;
          window.sceneViewport.offsetTop = 0;
          const shell = document.querySelector(".shell");
          shell.style.height = "";
          shell.style.transform = "";
          window.sceneViewport.dispatchEvent(new Event("resize"));
        }, height);
        await expect(host).not.toHaveAttribute("data-scene-keyboard", "");
        await expect.poll(() => host.evaluate((el) => el.clientHeight)).toBe(height);
      }
      if (process.env.VILLAGES_VISUAL_OUTPUT && count === 1)
        await page.screenshot({
          path: resolve(process.env.VILLAGES_VISUAL_OUTPUT, `scene-controls-${width}x${height}.png`),
        });
      await composer.fill("Ready to send.");
      await send.click();
      await expect.poll(() => turns).toBe(1);
      await expect(page.getByRole("region", { name: "Current paragraph" })).toBeVisible();

      while (
        (await page.getByRole("button", { name: "Next paragraph", exact: true }).isVisible()) &&
        (await page.getByRole("button", { name: "Next paragraph", exact: true }).isEnabled())
      )
        await page.getByRole("button", { name: "Next paragraph", exact: true }).click();
      await expect(composer).toHaveText("");
      assert.equal(turns, 1);
      if (count === 4) {
        await host.evaluate((el) => {
          window.removedSceneHost = el;
          el.remove();
        });
        await expect
          .poll(() => page.evaluate(() => window.removedSceneHost.hasAttribute("data-scene-play")))
          .toBe(false);
        assert.equal(
          await page.evaluate(() => window.removedSceneHost.style.getPropertyValue("--villages-scene-canvas-height")),
          "",
        );
      } else {
        await page.getByRole("button", { name: "Venue actions" }).click();
        await page.getByRole("menuitem", { name: "Conclude", exact: true }).click();
        await page.getByRole("button", { name: "Venue actions" }).click();
        await page.getByRole("menuitem", { name: "Return to map", exact: true }).click();
        await expect(host).not.toHaveAttribute("data-scene-play", "");
        assert.equal(await host.evaluate((el) => el.style.getPropertyValue("--villages-scene-canvas-height")), "");
      }
      if (count === 4) await expect(page.locator(".mari-home-browser-chrome")).toBeVisible();
      else await expect(page.locator(".mari-home-browser-chrome")).toBeHidden();
      assert.deepEqual(errors, []);
      await page.close();
    }
  }
  console.log(
    "Scene controls passed: icons, narration, history drafts, modes, utilities, shell restoration, and stable sprites across keyboard viewport changes.",
  );
});
