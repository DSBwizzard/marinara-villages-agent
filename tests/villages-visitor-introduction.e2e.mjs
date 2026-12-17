import assert from "node:assert/strict";
import { resolve } from "node:path";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium, expect, fulfill, mockEngineLookups, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";
import { snapshot, now } from "./fixtures/villages-scene-browser.fixture.mjs";
const { authorSceneResponse } = await scenePlaybackFixtures();
const tag = "marinara-capability-villages";
const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await mockEngineLookups(page);
    const fixture = structuredClone(snapshot);
    const mari = { ...fixture.villagers[0], characterId: "__professor_mari__", name: "Professor Mari", met: true };
    const spriteUrl = "/api/capability-packages/villages/assets/mari-visitor-sprites/Neutral.png";
    mari.sprite = {
      assetId: mari.characterId,
      expressions: [],
      images: ["Neutral", "Thinking", "Surprised"].map((label) => ({
        view: "front",
        label,
        url: `/api/capability-packages/villages/assets/mari-visitor-sprites/${label}.png`,
      })),
      framing: { mode: "full", cropPercent: 0 },
    };
    fixture.visitors = [mari];
    await page.route("**/api/characters/summaries", (route) =>
      route.fulfill({ json: [{ id: mari.characterId, avatarUrl: spriteUrl.replace("Neutral.png", "Happy.png") }] }),
    );
    let ended = false;
    let forbidden = 0;
    let closes = 0;
    let greetings = 0;
    const session = {
      version: 1,
      visitorIntroduction: true,
      id: "mari-first-visit",
      placeId: "mill",
      placeName: "The Mill",
      zoneId: "exterior",
      area: "outside",
      startedAt: now,
      lastActivityAt: now,
      endedAt: "",
      status: "opening",
      activeIds: [mari.characterId],
      participants: [{ characterId: mari.characterId, name: mari.name, doing: "visiting" }],
      lines: [],
      submissions: [],
    };
    const savedLines = [
      "A story can bump into you here.\n\nYou look unconvinced.",
      "Anyway, wondering why I'm here?",
      "Me too!",
      "I'm off to see the stalls.",
      "Do keep in touch.",
    ].map((content, i) => ({
      id: "mari-" + i,
      readingBeat: i === 0 ? "welcome" : "farewell",
      role: "assistant",
      speakerId: mari.characterId,
      name: mari.name,
      kind: "dialogue",
      content,
      at: now,
      staging: [
        { characterId: mari.characterId, expression: ["Neutral", "Thinking", "Surprised", "Neutral", "Neutral"][i] },
      ],
    }));
    savedLines.splice(1, 0, {
      ...savedLines[0],
      id: "aside",
      kind: "side",
      asideFor: "mari-0",
      presentation: "aside",
      content: "Give it a minute.",
      staging: [{ characterId: mari.characterId, expression: "Surprised" }],
    });
    // Simulate an older saved welcome that already ends with the scripted question.
    savedLines[2].id = session.id + "-visitors-0";
    savedLines.splice(2, 0, { ...savedLines[2], id: "welcome-end" });
    await page.route("**/api/capability-packages/villages/assets/mari-visitor-sprites/*.png", (route) =>
      fulfill(route, {
        contentType: "image/png",
        body: readFileSync(
          `packages/villages/mari-visitor-sprites/${new URL(route.request().url()).pathname.split("/").at(-1)}`,
        ),
      }),
    );
    await page.route("http://visitors.test/", (route) =>
      fulfill(route, {
        contentType: "text/html",
        body: `<style>html,body{margin:0;background:#171b25;color:white} ${tag}{display:block;height:100vh}</style><${tag}></${tag}>`,
      }),
    );
    await page.route("**/api/villages**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      let value = fixture;
      if (path.endsWith("/rooms/end")) {
        ended = true;
        closes++;
        value = { session: { ...session, status: "closed", endedAt: now }, recordEvents: [] };
      } else if (path.endsWith("/history")) {
        value = {
          scope: new URL(route.request().url()).searchParams.get("scope"),
          sceneId: session.id,
          lines: savedLines,
          participants: session.participants,
        };
      } else if (path.endsWith("/rooms/greet")) {
        greetings++;
        session.status = "active";
        session.lines = savedLines;
        value = { session };
      } else if (path.endsWith("/rooms/active")) value = { session: ended ? null : session };
      else if (path.endsWith("/rooms/activity")) value = { session };
      else if (/\/rooms\/(turn|zone)$/.test(path)) {
        forbidden++;
        throw Error("Scripted introduction must not generate or move");
      } else if (path.endsWith("/changes"))
        value = {
          changes: [],
          notices: [],
          dismissedNoticeIds: [],
          nextCursor: "",
          processingSummary: { pending: 0, failed: 0, rejected: 0 },
        };
      await fulfill(route, {
        contentType: "application/json",
        body: JSON.stringify(authorSceneResponse(value, route.request())),
      });
    });
    await page.goto("http://visitors.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    const paragraph = page.getByRole("region", { name: "Current paragraph" });
    await expect(paragraph).toContainText("A story can bump into you here.");
    const transcript = page.getByLabel("Transcript messages");
    await page.getByRole("button", { name: "Transcript", exact: true }).click();
    await expect(transcript).toContainText("A story can bump into you here.");
    await expect(transcript).not.toContainText(
      /unconvinced|Give it a minute|wondering why|Me too|stalls|keep in touch/,
    );
    const face = transcript
      .locator("article")
      .first()
      .locator("." + tag + "-chat-vn-portrait");
    const name = transcript
      .locator("article")
      .first()
      .locator("." + tag + "-scene-message-name");
    const portrait = face.locator("img");
    await expect(portrait).toBeVisible();
    // A lazy portrait can have a layout box before Chromium has started loading it.
    await expect.poll(() => portrait.evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
    await portrait.evaluate((image) => image.decode());
    const box = await face.boundingBox();
    const title = await name.boundingBox();
    const photo = await portrait.boundingBox();
    assert.ok(
      photo.x + photo.width <= title.x && photo.height <= box.height + 1,
      "Loaded portrait stays inside its column",
    );
    assert.ok(box.x + box.width <= title.x, "The portrait must stay clear of the speaker and text");
    await page.getByRole("button", { name: "Close Transcript" }).click();
    const sprite = page.locator(`img[src="${spriteUrl}"]`).first();
    await expect(sprite).toBeVisible();
    await sprite.evaluate(async (image) => {
      await image.decode();
      if (image.naturalWidth !== 1024 || image.naturalHeight !== 1536) throw Error("Wrong Mari sprite");
    });
    await expect(page.getByRole("textbox", { name: /Message at/ })).toHaveCount(0);
    await expect(page.getByText("Give it a minute.", { exact: true })).toBeHidden();
    await page.getByRole("button", { name: "Next paragraph", exact: true }).click();
    await expect(paragraph).toContainText("You look unconvinced.");
    await expect(page.getByText("Give it a minute.", { exact: true })).toBeVisible();
    await expect(page.locator('img[src$="/Surprised.png"]').first()).toBeVisible();
    await page.getByRole("button", { name: "Next paragraph", exact: true }).click();
    await expect(paragraph).toContainText("Anyway, wondering why I'm here?");
    await expect(page.locator('img[src$="/Thinking.png"]').first()).toBeVisible();
    await page.getByRole("button", { name: "Next paragraph", exact: true }).click();
    await expect(paragraph).toContainText("Me too!");
    await page.getByRole("button", { name: "Transcript", exact: true }).click();
    const history = page.getByLabel("Transcript messages");
    await expect(history.getByText("Anyway, wondering why I'm here?", { exact: true })).toHaveCount(1);
    await expect(history).toContainText("Me too!");
    await expect(history).toContainText("Give it a minute.");
    await expect(history).not.toContainText(/stalls|keep in touch/);
    mkdirSync(".build-tmp/visitor-introduction", { recursive: true });
    await page.screenshot({ path: ".build-tmp/visitor-introduction/history-" + width + ".png" });
    await page.getByRole("button", { name: "Close Transcript" }).click();
    await expect(page.locator('img[src$="/Surprised.png"]').first()).toBeVisible();
    await page.getByRole("button", { name: "Next paragraph", exact: true }).click();
    await expect(paragraph).toContainText("I'm off to see the stalls.");
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await expect(paragraph).toContainText("A story can bump into you here.");
    for (let i = 0; i < 20 && !(await page.getByRole("button", { name: "Continue", exact: true }).isVisible()); i++) {
      await page.getByRole("button", { name: "Next paragraph", exact: true }).click();
    }
    await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeVisible();
    await expect(paragraph).toContainText("Do keep in touch.");
    await page.getByRole("button", { name: "Transcript", exact: true }).click();
    await expect(transcript).toContainText("Do keep in touch.");
    await page.getByRole("button", { name: "Close Transcript" }).click();
    await expect(page.getByRole("textbox", { name: /Message at/ })).toHaveCount(0);
    mkdirSync(".build-tmp/visitor-introduction", { recursive: true });
    await page.screenshot({ path: `.build-tmp/visitor-introduction/${width}.png` });
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(paragraph).toHaveCount(0);
    assert.equal(closes, 1);
    assert.equal(forbidden, 0);
    assert.equal(greetings, 1, "Reload keeps the saved greeting instead of requesting a second opening");
    await page.close();
  }
});
