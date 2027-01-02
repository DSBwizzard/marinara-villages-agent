// Test cases: mailbox/desktop, mailbox/phone
import { playerWeek } from "./fixtures/villages-scene-browser.fixture.mjs";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "../scripts/esbuild.mjs";
import { runCase } from "../scripts/test-cases.mjs";
import { chromium, expect, fulfill, withBrowser, mockEngineLookups } from "./fixtures/browser-diagnostics.mjs";
import { defaultVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { captureContinuityContext } from "../packages/villages/src/server/domain/rules/continuity-context.js";
import {
  acceptResidentLetter,
  readDeliveredLetter,
} from "../packages/villages/src/server/domain/rules/mail-delivery.js";
import { createMailboxPresentation, readKeepsakes } from "../packages/villages/src/server/domain/rules/mailbox-view.js";
import { villageWorldScope } from "../packages/villages/src/server/domain/rules/village-identity.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { snapshot as base, image } from "./fixtures/villages-scene-browser.fixture.mjs";

const bundle = await build({
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  minify: true,
  entryPoints: ["tests/fixtures/mailbox-entry.tsx"],
});
const output = resolve(".build-tmp/mailbox");
mkdirSync(output, { recursive: true });
const at = "2026-11-09T12:00:00.000Z",
  later = "2026-11-09T13:00:00.000Z";
const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  for (const [name, width, height] of [
    ["desktop", 1440, 900],
    ["phone", 390, 844],
  ])
    await runCase("mailbox/" + name, async () => {
      const state = { ...defaultVillageState(), seed: "mailbox-browser", setupAt: at };
      state.villagers = [
        { characterId: "mara", incarnation: "one", letterFontId: "caveat", cardSnapshot: { name: "Mara" } },
      ];
      const mara = continuityActor(state, "mara"),
        player = continuityActor(state, "player");
      acceptResidentLetter(
        state,
        captureContinuityContext(state, ["mara", "player"], "garden", at),
        { id: "letter", at, from: mara, to: player },
        "I planted the café garden. 🌼",
        "request",
        {
          keep: [
            {
              id: "garden",
              for: ["mara", "player"],
              class: "information",
              text: "Mara reports planting the café garden.",
              source: ["letter"],
            },
          ],
          requires: ["garden"],
        },
        memoryHash("one already generated response"),
        at,
      );
      state.residentPlans.activities = {
        garden: {
          id: "garden",
          resident: { id: mara.id, incarnation: mara.incarnation },
          playerIncarnation: player.incarnation,
          sceneId: "cafe-garden",
          endedAt: at,
          outcome: "letter",
          keepsake: { letterId: "letter", caption: "The café garden", moment: "flowers" },
        },
      };
      const snapshot = structuredClone(base);
      snapshot.worldScope = villageWorldScope(state);
      const signatureImage = { id: "signature", ref: "signature", url: "http://mailbox.test/signature.svg" };
      snapshot.villagers = [
        {
          ...snapshot.villagers[0],
          name: "Mara",
          letterFontId: "caveat",
          signature: { image: signatureImage, original: signatureImage, name: "Mara", generatedAt: at },
        },
      ];
      const portraits = { mara: { url: image("#996655"), crop: null } };
      const missedHold = name === "desktop";
      const time = { venueId: "garden", zoneId: "gate", date: "2027-05-06", startMinute: 720, endMinute: 750 };
      const plan = { actorId: "mara", activity: "Share lunch", time };
      const sending = Promise.withResolvers(),
        ack = Promise.withResolvers();
      let blocked = false,
        invitation = false,
        booked = false;
      let readCommands = 0;
      const page = await browser.newPage({ viewport: { width, height } });
      await mockEngineLookups(page);
      await page.route("http://mailbox.test/", (route) =>
        fulfill(route, {
          contentType: "text/html",
          body: "<style>html,body{margin:0;height:100%;font:16px Arial}marinara-capability-villages{display:block;height:100vh}</style><marinara-capability-villages></marinara-capability-villages>",
        }),
      );
      await page.route("**/signature.svg", (route) =>
        fulfill(route, {
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="40"><text x="0" y="30">Mara signature</text></svg>',
        }),
      );
      for (const font of ["caveat", "lora"])
        await page.route(`**/assets/letter-fonts/${font}.json`, (route) =>
          fulfill(route, {
            contentType: "application/json",
            body: readFileSync(`packages/villages/letter-fonts/${font}.json`, "utf8"),
          }),
        );
      await page.route("**/api/villages/**", async (route) => {
        const request = route.request(),
          url = new URL(request.url()),
          body = request.method() === "POST" ? request.postDataJSON() : null;
        if (url.pathname.endsWith("/agendas/mara/appointments")) {
          assert.deepEqual(body, { token: "e".repeat(64) });
          booked = true;
          return fulfill(route, { json: { days: [], confirmed: [{ id: "meeting" }] } });
        }
        if (url.pathname.endsWith("/agendas")) {
          assert.equal(url.searchParams.get("player"), "true");
          return fulfill(route, { json: playerWeek(snapshot.worldScope, time.date) });
        }
        const presentation = createMailboxPresentation(state, state.mailbox, []);
        assert.equal(body?.scope ?? url.searchParams.get("scope"), snapshot.worldScope);
        if (url.pathname.endsWith("/read")) {
          readCommands++;
          if (readCommands === 1) {
            if (missedHold)
              return fulfill(route, {
                status: 409,
                json: {
                  error: "The Village is still checking your return.",
                  supportDiagnostic: { code: "WORLD_ACTION_BLOCKED" },
                },
              });
            return fulfill(route, { status: 503, json: { error: "Read publication failed" } });
          }
          readDeliveredLetter(state, "letter", later);
          return fulfill(route, {
            json: {
              scope: snapshot.worldScope,
              threadId: "personal:mara",
              messageId: "letter",
              token: presentation.letter("personal:mara", "letter").message.token,
            },
          });
        }
        if (url.pathname.endsWith("/mailbox/planning"))
          return fulfill(route, {
            json: {
              today: time.date,
              residents: [{ id: "mara", name: "Mara" }],
              places: [{ id: "garden", name: "Garden", zones: [{ id: "gate", name: "Gate" }] }],
            },
          });
        if (url.pathname.endsWith("/mailbox/threads")) {
          if (name === "desktop") {
            sending.resolve();
            await ack.promise;
            blocked = true;
            return fulfill(route, {
              json: { scope: snapshot.worldScope, threadId: "personal:mara", messageId: "outgoing", token: "stored" },
            });
          }
          blocked = true;
          assert.deepEqual(body.plan, plan);
          assert.equal(body.text, "Lunch tomorrow?");
          return fulfill(route, { status: 409, json: { error: "Finish the pending letter.", code: "MAIL_PENDING" } });
        }
        if (url.pathname.endsWith("/messages/letter")) {
          const detail = presentation.letter("personal:mara", "letter");
          if (invitation)
            Object.assign(detail, {
              proposal: { plan, place: "Garden, Gate" },
              ...(!booked && {
                meeting: { id: "meeting", token: "e".repeat(64), activity: plan.activity, time, place: "Garden, Gate" },
              }),
            });
          return fulfill(route, { json: detail });
        }
        if (url.pathname.endsWith("/keepsakes")) return fulfill(route, { json: { keepsakes: readKeepsakes(state) } });
        if (url.pathname.endsWith("/illustration")) return fulfill(route, { json: { image: "" } });
        assert(url.pathname.endsWith("/mailbox"));
        return fulfill(route, {
          json: {
            ...presentation.mailbox(Object.fromEntries(url.searchParams)),
            pendingCorrespondents: blocked ? ["mara"] : [],
          },
        });
      });
      await page.goto("http://mailbox.test/");
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const show = () =>
        page.evaluate(({ snapshot, portraits }) => window.showMailbox(snapshot, portraits), { snapshot, portraits });
      await show();
      const mail = page.getByRole("dialog", { name: "Mailbox", exact: true });
      await mail.locator(".villages-letter-row").first().click();
      const retry = mail.getByRole("button", { name: "Retry reading" });
      if (missedHold) await expect(mail.getByRole("status")).toHaveText("Opening letter…");
      else await expect(retry).toBeVisible();
      await expect(
        mail.getByLabel("Personal mail").getByText("I planted the café garden. 🌼", { exact: true }),
      ).toHaveCount(0);
      assert.equal(state.mailbox.messages.letter.readAt, undefined);
      if (missedHold) await expect(retry).toHaveCount(0);
      else await retry.click();
      await expect(
        mail.getByLabel("Personal mail").getByText("I planted the café garden. 🌼", { exact: true }),
      ).toBeVisible();
      assert.equal(state.mailbox.messages.letter.readAt, later);
      assert.equal(readCommands, 2);
      const ink = mail.locator('.villages-letter-pages img[src="http://mailbox.test/signature.svg"]');
      await expect(ink).toBeVisible();
      await expect(ink).toHaveCSS("filter", /url\(/);
      await expect(mail.getByRole("img", { name: "Mara's signature" })).toHaveCSS(
        "background-color",
        "rgba(0, 0, 0, 0)",
      );
      const bounds = await mail.boundingBox();
      assert(
        bounds.x >= 0 &&
          bounds.y >= 0 &&
          bounds.x + bounds.width <= width + 1 &&
          bounds.y + bounds.height <= height + 1,
        "Mailbox fits its viewport",
      );
      await page.screenshot({ path: resolve(output, name + ".png") });
      await mail.getByRole("button", { name: "Plan a time" }).click();
      const book = page.getByRole("dialog", { name: "Agenda", exact: true });
      const propose = book.getByRole("button", { name: "Propose a time" });
      await expect(propose).toBeEnabled();
      await expect(book.getByRole("button", { name: "Ask when free" })).toHaveCount(0);
      await propose.click();
      const picker = page.getByRole("dialog", { name: "Propose a time with Mara" });
      await picker.getByLabel("Village date").fill("2027-05-19");
      await picker.getByLabel("Activity").fill(plan.activity);
      await picker.getByLabel("Place").selectOption("0");
      await picker.getByLabel("From").fill("12:00");
      await picker.getByLabel("Until").fill("12:30");
      await picker.getByRole("button", { name: "Attach to letter" }).click();
      await mail.getByLabel("Personal message").fill("Lunch tomorrow?");
      await mail.getByRole("button", { name: "Edit time" }).click();
      await expect(picker.getByLabel("Activity")).toHaveValue(plan.activity);
      await expect(picker.getByLabel("Place")).toHaveValue("0");
      await expect(picker.getByLabel("From")).toHaveValue("12:00");
      await expect(picker.getByLabel("Village date")).toHaveValue("2027-05-19");
      await picker.getByLabel("Village date").fill(time.date);
      await picker.getByRole("button", { name: "Attach to letter" }).click();
      await mail.getByRole("button", { name: "Edit time" }).click();
      await expect(picker.getByLabel("Village date")).toHaveValue(time.date);
      await picker.getByRole("button", { name: "Back" }).click();
      await book.getByRole("button", { name: "Close Agenda" }).click();
      await expect(mail.getByLabel("Personal message")).toHaveValue("Lunch tomorrow?");
      await mail.getByRole("button", { name: "Send letter" }).click();
      if (name === "desktop") {
        await sending.promise;
        await mail.getByLabel("Personal message").fill("Another thought.");
        ack.resolve();
      }
      await expect(mail.getByRole("button", { name: "Open Sent" })).toBeVisible();
      await expect(mail.getByLabel("Personal message")).toHaveValue(
        name === "desktop" ? "Another thought." : "Lunch tomorrow?",
      );
      await expect(mail.getByRole("button", { name: "Send letter" })).toBeDisabled();
      await show();
      await mail.locator(".villages-letter-row").first().click();
      await expect(mail.getByRole("button", { name: "Plan a time" })).toBeDisabled();
      await mail.getByRole("button", { name: "Write back" }).click();
      await expect(mail.getByText("Your last letter is still pending.")).toBeVisible();
      await mail.getByLabel("Personal message").fill("Keep this draft.");
      await expect(mail.getByRole("button", { name: "Send letter" })).toBeDisabled();
      blocked = false;
      invitation = true;
      await show();
      await mail.locator(".villages-letter-row").first().click();
      await mail.getByRole("button", { name: "Review invitation" }).click();
      const card = page.getByRole("dialog", { name: "Meet Mara?" });
      await expect(card).toContainText("Share lunch");
      await card.getByRole("button", { name: "Not now" }).click();
      assert(!booked);
      await mail.getByRole("button", { name: "Review invitation" }).click();
      await card.getByRole("button", { name: "Confirm", exact: true }).click();
      await expect(mail.getByText(/Share lunch.*You confirmed/)).toBeVisible();
      assert(booked);
      invitation = false;
      state.villagers[0].incarnation = "replacement";
      state.formerLetterFonts = { mara: "great-vibes" };
      snapshot.villagers[0].name = "Replacement Mara";
      await show();
      const row = mail.locator(".villages-letter-row").first();
      await expect(row).toContainText("Former resident");
      await expect(row.locator("img")).toHaveCount(0);
      await row.click();
      await expect(
        mail.getByLabel("Personal mail").getByText("I planted the café garden. 🌼", { exact: true }),
      ).toBeVisible();
      await expect(mail.locator(".villages-letter-pages img")).toHaveCount(0);
      await expect(mail.getByRole("button", { name: "Write back" })).toHaveCount(0);
      assert.equal(readCommands, 2, "an already read former author's letter needs no further publication");
      await page.screenshot({ path: resolve(output, name + "-former.png") });
      const caption = mail.locator("figcaption").filter({ hasText: "The café garden" });
      await expect(caption).toContainText("Former resident");
      if (name === "phone") await mail.getByRole("button", { name: /Back to letters|← Inbox|← Sent/ }).click();
      await mail.getByRole("button", { name: "Keepsakes", exact: true }).click();
      await expect(mail.getByRole("heading", { name: "Keepsakes Journal" })).toBeVisible();
      await mail.getByRole("button", { name: "The café garden", exact: true }).click();
      await expect(mail.getByRole("button", { name: "Generate illustration" })).toBeVisible();
      if (name === "phone") {
        await mail.getByRole("button", { name: /Back to letters|← Inbox|← Sent/ }).click();
        await expect(mail.getByRole("button", { name: "Inbox", exact: true })).toBeVisible();
        // The index can contain many letters even when the reader only has room for a few rows.
        const index = createMailboxPresentation(state, state.mailbox, []).mailbox({});
        const letters = Array.from({ length: 13 }, (_, i) => ({
          ...index.letters[0],
          message: { ...index.letters[0].message, id: i ? "note-" + i : "letter", preview: "Letter " + (i + 1) },
        }));
        await page.route("**/api/villages/mailbox?*", (route) =>
          fulfill(route, { json: { ...index, letters, total: letters.length } }),
        );
        await page.setViewportSize({ width: 375, height: 620 });
        await show();
        const nav = mail.getByRole("navigation", { name: "Letter list pages" });
        const next = nav.getByRole("button", { name: "Next page" });
        await expect(next).toBeVisible();
        const position = await next.boundingBox();
        const list = mail.locator(".villages-letter-rows");
        const rows = await list.locator(".villages-letter-row").count();
        assert(rows >= 2 && rows < letters.length);
        await list.locator(".villages-letter-row").first().click();
        await mail.getByRole("button", { name: "← Inbox" }).click();
        await expect(nav).toContainText("1 /");
        for (let i = 1; i < Math.ceil(letters.length / rows); i++) {
          await next.click();
          await expect(nav).toContainText(i + 1 + " /");
          assert.deepEqual(await next.boundingBox(), position);
          assert.equal(await list.evaluate((n) => n.scrollHeight - n.clientHeight), 0);
        }
        await expect(next).toBeDisabled();
        await expect(list).toContainText("Letter 13");
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(list).toContainText("Letter 13");
      }
      await page.close();
    });
});
