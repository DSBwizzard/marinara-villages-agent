import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import { scenePlaybackFixtures } from "./fixtures/scene-browser.fixture.mjs";
const { authorSceneResponse } = await scenePlaybackFixtures();
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot, residents, now } from "./fixtures/villages-scene-browser.fixture.mjs";

const tag = "marinara-capability-villages";
const browser = await chromium.launch({
  headless: true,
});
const synthetic = (color) =>
  `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"><circle cx="512" cy="180" r="130" fill="${color}"/><path d="M340 320h344l90 620H250zM350 900h130v620H330zM544 900h130l30 620H544z" fill="${color}"/></svg>`).toString("base64")}`;
// Optional local artwork is read directly and never copied into source or committed.
const originals = process.env.VILLAGES_SPRITE_FILES
  ? JSON.parse(process.env.VILLAGES_SPRITE_FILES).map(
      (path) => `data:image/png;base64,${readFileSync(path).toString("base64")}`,
    )
  : null;
const art = originals ?? ["#5eb8ee", "#b99c71", "#426fe4", "#d4b38c"].map(synthetic);
const sizes = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 360, height: 640 },
  { width: 1440, height: 900 },
];
const cases = sizes.flatMap((size) => [1, 2, 3, 4].map((count) => ({ ...size, count, mode: "sprites" })));
cases.push(
  ...["mixed", "portraits", "initials", "broken-sprite", "broken-portrait"].map((mode) => ({
    width: 390,
    height: 844,
    count: 4,
    mode,
  })),
);
await withBrowser(browser, async () => {
  for (const { width, height, count, mode } of cases) {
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
    const fixture = structuredClone(snapshot);
    fixture.villagers = fixture.villagers.map((person, index) => ({
      ...person,
      sprite:
        ["portraits", "initials", "broken-portrait"].includes(mode) || (mode === "mixed" && index % 2 === 1)
          ? null
          : {
              ...person.sprite,
              images: [
                {
                  view: "front",
                  label: "neutral",
                  isDefault: true,
                  url: mode === "broken-sprite" ? "http://scene-groups.test/missing.png" : art[index],
                },
              ],
            },
    }));
    const castIds = residents.slice(0, count).map((person) => person.characterId);
    let activityWrites = 0;
    const session = {
      version: 2,
      id: "grouped-scene",
      placeId: "mill",
      placeName: "The Mill",
      zoneId: "exterior",
      area: "public",
      startedAt: now,
      lastActivityAt: new Date(Date.now() - 3 * 86400000).toISOString(),
      endedAt: "",
      status: "active",
      activeIds: castIds,
      participants: residents
        .slice(0, count)
        .map(({ characterId, name }) => ({ characterId, name, doing: "listening" })),
      lines: [
        {
          id: "intro",
          role: "assistant",
          speakerId: "__venue_scene__",
          kind: "narration",
          content: "The group gathers by the window.",
          at: now,
        },
        {
          id: "speech",
          role: "assistant",
          speakerId: castIds[Math.min(2, count - 1)],
          name: residents[Math.min(2, count - 1)].name,
          kind: "dialogue",
          content:
            "**The doorway could go here. We have plenty of space to talk. Everyone can see the rough sketch.** ".repeat(
              5,
            ),
          at: now,
        },
      ],
      submissions: [],
    };
    await page.route("http://scene-groups.test/missing.png", (route) =>
      fulfill(route, { status: 404, body: "missing" }),
    );
    await page.route("**/api/characters/summaries", (route) =>
      fulfill(route, {
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          residents.map((person, index) => ({
            id: person.characterId,
            avatarUrl:
              mode === "initials"
                ? ""
                : mode === "broken-portrait"
                  ? "http://scene-groups.test/missing.png"
                  : art[index],
            avatarCrop: null,
          })),
        ),
      }),
    );
    await page.route("**/api/villages**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      let value = fixture;
      if (path.endsWith("/rooms/activity")) {
        activityWrites++;
        value = { session };
      } else if (path.endsWith("/rooms/active")) value = { session };
      else if (path.endsWith("/changes"))
        value = {
          changes: [],
          notices: [],
          dismissedNoticeIds: [],
          nextCursor: "",
          processingSummary: { pending: 0, failed: 0, rejected: 0 },
        };
      else if (path.endsWith("/rooms/turn")) {
        const { message, submissionId } = route.request().postDataJSON();
        const id = `reply-${session.lines.length}`;
        session.lines.push(
          { id: `player-${id}`, role: "user", speakerId: "", name: "", content: message, at: now },
          {
            id,
            role: "assistant",
            speakerId: castIds[0],
            name: residents[0].name,
            kind: "dialogue",
            content: "We can see one another clearly.",
            at: now,
            ...(message === "Move to center" ? { staging: [{ characterId: castIds[0], position: "center" }] } : {}),
          },
        );
        session.submissions.push({
          mode: "chat",
          id: submissionId,
          replyLineIds: [id],
          activeIdsAtTurn: session.activeIds,
          activeIdsAfterTurn: session.activeIds,
        });
        value = { session, recordEvents: [] };
      } else if (path.endsWith("/rooms/end") || path.endsWith("/rooms/close")) {
        session.status = "closed";
        session.endedAt = now;
        value = { session, recordEvents: [] };
      }
      await fulfill(route, {
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(authorSceneResponse(value, fixture.worldScope)),
      });
    });
    await page.route("http://scene-groups.test/", (route) =>
      fulfill(route, {
        status: 200,
        contentType: "text/html",
        body: `<style>:root{--background:#171b25;--foreground:#f4f0e8;--popover:#252b38;--border:#78859a;--primary:#d94491;--muted-foreground:#c4cbd7;--secondary:#384253}html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:Arial}[data-component=HomeBrowserHub]{height:100%;display:flex;flex-direction:column}.mari-home-browser-chrome{height:48px;flex-shrink:0;display:flex;align-items:center;justify-content:space-around;background:#201c25;color:#eee}main{flex:1;min-height:0;overflow:auto}${tag}{display:block;width:100%;height:100%}</style><div data-component="HomeBrowserHub"><header class="mari-home-browser-chrome"><span>Marinara</span><span>⌂ Home</span><span>Professor Mari</span><strong>Villages</strong></header><main data-component="HomeBrowserHub.Content"><${tag}></${tag}></main></div>`,
      }),
    );
    await page.goto("http://scene-groups.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    const host = page.locator(tag);
    const people = page.locator(`.${tag}-chat-cast-person`);
    const person = (id) => page.locator(`.${tag}-chat-cast-person[data-character-id="${id}"]`);
    const input = page.locator(`.${tag}-composer`);
    const composer = page.getByRole("textbox", { name: "Message at The Mill" });
    const reading = page.getByRole("region", { name: "Current paragraph" });
    const next = page.getByRole("button", { name: "Next paragraph" });
    const counter = page.locator(`.${tag}-chat-vn-counter`);
    const screenshot = async (state = "active") => {
      if (!process.env.VILLAGES_VISUAL_OUTPUT) return;
      mkdirSync(process.env.VILLAGES_VISUAL_OUTPUT, { recursive: true });
      await page.screenshot({
        path: resolve(
          process.env.VILLAGES_VISUAL_OUTPUT,
          `scene-groups-${count}-${mode}-${width}x${height}-${state}.png`,
        ),
      });
    };
    await expect(reading).toBeVisible();
    await expect(page.locator(".mari-home-browser-chrome")).toBeHidden();
    await expect(people).toHaveCount(count);
    for (const castMember of await people.all()) {
      await expect(castMember).toHaveCSS("opacity", "1");
    }
    await expect.poll(() => host.evaluate((el) => el.clientHeight)).toBe(height);
    if (mobile) {
      await expect(reading).toContainText("The group gathers by the window.");
      await next.click();
      const positions =
        count === 1 ? [0.5] : count === 2 ? [0.26, 0.74] : count === 3 ? [0.11, 0.26, 0.74] : [0.11, 0.26, 0.74, 0.89];
      for (let i = 0; i < count; i++) {
        await expect
          .poll(() => person(castIds[i]).evaluate((el) => parseFloat(el.style.getPropertyValue("--cast-center")) / 100))
          .toBe(positions[i]);
        await expect(person(castIds[i])).toHaveCSS("opacity", "1");
      }
      const scene = await page.locator(`.${tag}-room-screen`).boundingBox();
      await expect(composer).toBeDisabled();
      const frame = await page.locator(`.${tag}-chat-vn`).boundingBox();
      assert.ok(
        Math.abs(scene.y + scene.height - frame.y - frame.height) < 1,
        "dialogue touches Scene bottom while reading",
      );
      if (mode === "sprites") {
        await expect(people.locator(":scope > img")).toHaveCount(count);
        const canvas = await page.locator(`.${tag}-chat-cast`).boundingBox();
        for (const image of await people.locator(":scope > img").all()) {
          const box = await image.boundingBox();
          assert.ok(Math.abs(box.width - canvas.width * 0.8) < 1, "sprite scale is independent of cast count");
          assert.ok(box.y >= canvas.y - 1, "sprite heads stay clear of top controls");
          if (width === 390) {
            const dock = await page.locator(`.${tag}-chat-vn`).boundingBox();
            assert.ok(
              dock.y - box.y >= box.height * 0.7,
              "majority of each character stays above dock: " + JSON.stringify({ dock, box }),
            );
          }
        }
      } else {
        const expectedFallbacks = mode === "mixed" ? 2 : 4;
        await expect(page.locator(`.${tag}-chat-cast-person[data-sprite="false"]`)).toHaveCount(expectedFallbacks);
        for (const fallback of await page.locator(`.${tag}-chat-cast-person[data-sprite="false"]`).all()) {
          const avatar = fallback.locator(`.${tag}-avatar`);
          assert.equal((await avatar.boundingBox()).width, 80);
          assert.equal((await avatar.boundingBox()).height, 80);
          if (["initials", "broken-portrait"].includes(mode)) {
            await expect(avatar.locator("img")).toHaveCount(0);
            await expect(avatar).not.toHaveText("");
          }
        }
      }
      const boxes = () =>
        people.evaluateAll((nodes) =>
          nodes.map((node) => {
            const { x, y, width, height } = node.getBoundingClientRect();
            return { x, y, width, height };
          }),
        );
      // Reading pagination and the Scene canvas each schedule layout work through
      // ResizeObserver/requestAnimationFrame. Capture after font readiness and
      // their chained render callbacks, rather than racing first pointerdown.
      await page.evaluate(async () => {
        await document.fonts.ready;
        for (let frame = 0; frame < 3; frame++) await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      const baseline = await boxes();
      if (mode === "sprites") {
        await next.click();
        await expect(counter).toHaveCount(0);
        assert.deepEqual(await boxes(), baseline, "speaker changes do not rearrange the cast");
      }
      while (await next.isEnabled()) await next.click();
      await expect(composer).toBeVisible();
      const inputAtBottom = await input.boundingBox();
      assert.ok(
        Math.abs(scene.y + scene.height - inputAtBottom.y - inputAtBottom.height) <= 10,
        "input touches Scene bottom when actionable",
      );
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const composingCast = await boxes();
      await composer.fill("A very long draft that wraps. ".repeat(35));
      assert.deepEqual(await boxes(), composingCast, "draft height does not move the cast");
      assert.ok(await composer.evaluate((el) => el.scrollHeight > el.clientHeight));
      if (mobile && count === 1 && mode === "sprites") {
        const reminder = page.getByLabel("Whisper a reminder", { exact: true });
        await composer.fill('"Hello!" I hope nobody saw the key.');
        await expect(reminder).toHaveAttribute("aria-disabled", "true");
        await composer.fill('"Hello!"');
        await expect(page.getByText("Spoken “Hello!”", { exact: true })).toBeVisible();
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        const beforeReminder = await boxes();
        await reminder.click();
        await expect(page.getByRole("button", { name: "Remind " + residents[0].name, exact: true })).toBeVisible();
        assert.deepEqual(await boxes(), beforeReminder, "opening the reminder chooser does not move the cast");
        await reminder.click();
      }
      await composer.fill("Preserve this draft.");
      const text = await reading.innerText();
      await page.getByRole("button", { name: "Venue actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Hide dialogue", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Settings", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Venue actions" }).click();
      // Restore deliberately focuses the reading region on the next frame.
      // Finish that transition before simulating a tap into the composer.
      await expect(page.getByRole("button", { name: "Venue actions" })).toBeFocused();
      await expect(composer).toHaveText("Preserve this draft.");
      assert.equal(await reading.innerText(), text);
      if (width === 390) {
        await composer.focus();
        await expect(composer).toBeFocused();
        await page.evaluate(() => {
          window.sceneViewport.height -= 280;
          window.sceneViewport.dispatchEvent(new Event("resize"));
        });
        await expect(host).toHaveAttribute("data-scene-keyboard", "");
        const withKeyboard = await boxes();
        for (const [index, { x, y, width, height }] of withKeyboard.entries()) {
          assert.deepEqual(
            { x, width, height },
            {
              x: baseline[index].x,
              width: baseline[index].width,
              height: baseline[index].height,
            },
            "the keyboard preserves sprite scale and horizontal positions",
          );
          assert.ok(y <= composingCast[index].y, "the keyboard may lift the cast into view");
        }
        const keyboardInput = await input.boundingBox();
        assert.ok(Math.abs(keyboardInput.y + keyboardInput.height - (height - 280)) <= 10);
        await expect(reading).toBeHidden();
        await composer.press("End");
        await page.getByRole("button", { name: "Do", exact: true }).click();
        await expect(composer).toBeFocused();
        await expect(host).toHaveAttribute("data-scene-keyboard", "");
        await page.keyboard.insertText("I sit down.");
        await expect(composer.locator('[data-scene-mode="do"]')).toHaveText("I sit down.");
        await page.getByRole("button", { name: "Say", exact: true }).click();
        await composer.fill("Preserve this draft.");
        await screenshot("keyboard");
        await page.getByRole("button", { name: "Done", exact: true }).click();
        assert.equal(
          await page.locator("[data-villages-scene-composer]").evaluate((el) => el === document.activeElement),
          false,
          "Done dismisses keyboard focus",
        );
        await page.evaluate(() => {
          window.sceneViewport.height += 280;
          window.sceneViewport.dispatchEvent(new Event("resize"));
        });
        await expect(host).not.toHaveAttribute("data-scene-keyboard", "");
        await expect.poll(boxes).toEqual(composingCast);
        await expect(reading).toBeVisible();
        assert.equal(await reading.innerText(), text);
        await expect(composer).toHaveText("Preserve this draft.");
      }
      await screenshot();
      if (count === 4 && mode === "sprites") {
        while (await next.isEnabled()) await next.click();
        await composer.fill("Move to center");
        await page.getByRole("button", { name: "Send", exact: true }).click();
        await expect(counter).toHaveCount(0);
        await expect
          .poll(() => person(castIds[0]).evaluate((el) => el.style.getPropertyValue("--cast-center")))
          .toBe("50%");
      }
    } else {
      await expect(counter).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Hide dialogue", exact: true })).toBeHidden();
    }
    await page.getByRole("button", { name: "Venue actions" }).click();
    await page.getByRole("menuitem", { name: "Conclude" }).click();
    await expect(composer).toHaveCount(0);
    await expect
      .poll(
        async () => {
          const ended = await page.locator(`.${tag}-chat-vn`).boundingBox();
          return Math.abs(ended.y + ended.height - height);
        },
        { message: `ended dialogue reaches its normal bottom position (${count}, ${mode}, ${width}x${height})` },
      )
      .toBeLessThanOrEqual(mobile ? 1 : 13);
    await screenshot("ended");
    assert.equal(
      activityWrites,
      0,
      "three-day-old Scenes accept reading, typing and first clicks without activity heartbeats",
    );
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log(
    "Mobile Scenes: visible toolbar, grouped scale, full cast opacity, portrait/initial/error fallbacks, dock edges, keyboard, drafts and staging passed",
  );
});
