import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import AdmZip from "adm-zip";
import { build } from "../scripts/esbuild.mjs";
import { abort, chromium, expect, fulfill, mockEngineLookups, withBrowser } from "./fixtures/browser-diagnostics.mjs";

const mainText = '"Hello there."';
const asideText = '"A word off to the side."';

const receipt = JSON.parse(await readFile(".build-tmp/package-build.json", "utf8"));
const archive = new AdmZip(receipt.retainedArchivePath);
for (const file of ["server.mjs", "client.js"]) {
  assert.deepEqual(
    archive
      .getEntries()
      .find((entry) => entry.entryName === file)
      .getData(),
    await readFile("packages/villages/" + file),
  );
}
await mkdir(".build-tmp", { recursive: true });
const entry = resolve(".build-tmp/packaged-scene-server.mjs");
const bundle = await build({
  entryPoints: ["tests/fixtures/packaged-scene-server.fixture.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  packages: "external",
});
await writeFile(entry, bundle.outputFiles[0].contents);
const { packagedSceneServer } = await import(pathToFileURL(entry).href);
const server = await packagedSceneServer();
await withBrowser({ close: server.stop }, async () => {
  const browser = await chromium.launch({ headless: true });
  await withBrowser(browser, async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await mockEngineLookups(context);
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text) => {
            window.sceneReport = text;
          },
        },
      });
    });
    await context.route("http://villages.test/", (route) =>
      fulfill(route, {
        contentType: "text/html",
        body: "<style>:root{--background:#171b25;--foreground:#f4f0e8;--popover:#252b38;--border:#78859a;--primary:#a7c7ff;--muted-foreground:#c4cbd7;--secondary:#384253}html,body{margin:0;height:100%;font:16px Arial}marinara-capability-villages{display:block;height:100%}</style><marinara-capability-villages></marinara-capability-villages>",
      }),
    );
    const turns = [];
    let rejectFirstReply;
    let dropFailedResponse = false;
    let inlineAside = false;
    let completionRequests = 0;
    const complete = server.model.chatComplete;
    server.model.chatComplete = async (...args) => {
      completionRequests++;
      if (inlineAside) {
        inlineAside = false;
        return {
          ...(await complete(...args)),
          content: JSON.stringify({
            beats: [
              { who: "mara", parts: [{ words: mainText }] },
              { who: "mara", parts: [{ words: asideText, aside: true }] },
            ],
          }),
        };
      }
      if (!rejectFirstReply) {
        const reply = await complete(...args);
        return completionRequests === 1 ? { ...reply, content: "[room new] A cushion lies on the couch." } : reply;
      }
      const rejected = rejectFirstReply;
      rejectFirstReply = undefined;
      if (rejected === "json")
        return {
          finishReason: "stop",
          content:
            '{"beats":[{"who":"mara","parts":[{"words":"Private parser text.","keep":{"text":"Private replacement"',
        };
      if (rejected === "format")
        return {
          finishReason: "stop",
          content: JSON.stringify({
            beats: [
              {
                who: "mara",
                parts: [
                  {
                    words: "Private model narration.",
                    choice: "appointment",
                    terms: { activity: "Private appointment terms.", time: "invalid" },
                  },
                ],
              },
            ],
          }),
        };
      if (rejected === "expression")
        return {
          finishReason: "stop",
          content: JSON.stringify({
            beats: [
              { who: "mara", parts: [{ words: "I see.", cue: { expression: "unavailable-fixture-expression" } }] },
            ],
          }),
        };
      if (rejected === "optional-continuity")
        return {
          finishReason: "stop",
          content: JSON.stringify({
            beats: [
              {
                who: "mara",
                parts: [
                  {
                    visible: "Mara puts down her cup and listens.",
                    keep: {
                      id: "private-optional-effect",
                      text: "Private continuity fixture.",
                    },
                  },
                ],
              },
              { who: "mara", parts: [{ words: "The bell is ringing." }] },
            ],
          }),
        };
      if (rejected === "continuity")
        return {
          finishReason: "stop",
          content: JSON.stringify({
            beats: [
              {
                who: "mara",
                parts: [
                  {
                    words: "Private fixture dialogue.",
                    choice: "access.decide",
                    terms: {
                      venue: "mill",
                      zone: "unavailable-fixture-zone",
                      decision: { outcome: "standing", visitor: "player" },
                    },
                  },
                ],
              },
            ],
          }),
        };
      return {
        finishReason: "stop",
        content: JSON.stringify({
          segments: [
            {
              kind: "dialogue",
              speakerId: "mara",
              text: "Private model narration.",
            },
          ],
          input: [{ kind: "speech", text: "Unsupported inventory" }],
        }),
      };
    };
    await context.route("**/api/villages**", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      const payload = request.postDataBuffer();
      const response = await server.app.inject({
        method: request.method(),
        url: url.pathname + url.search,
        headers: request.headers(),
        ...(payload ? { payload } : {}),
      });
      if (url.pathname.endsWith("/rooms/turn")) {
        turns.push({ input: request.postDataJSON(), response });
        if (dropFailedResponse) {
          dropFailedResponse = false;
          assert.equal(response.statusCode, 502, response.body);
          const submissionId = request.postDataJSON().submissionId;
          assert(
            !server
              .scene()
              .submissions.some((turn) => turn.id === submissionId && turn.acceptance.status === "applied"),
          );
          assert.equal(response.json().sceneFailure.diagnostic.replyIssue, "structured_reply");
          return abort(route);
        }
      }
      if (response.statusCode !== 200)
        assert(
          (url.pathname.endsWith("/rooms/turn") &&
            (response.statusCode === 502 || response.json().code === "SCENE_MESSAGE_TOO_LONG")) ||
            (url.pathname.endsWith("/rooms/browser/recovery") && response.json().error === "That Scene is not closed."),
          `${request.method()} ${url.pathname}: ${response.body}`,
        );
      await fulfill(route, { status: response.statusCode, headers: response.headers, body: response.rawPayload });
    });
    const page = await context.newPage();
    await page.goto("http://villages.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    const composer = page.getByRole("textbox", { name: "Message at The Mill" });

    const mainDialogue = page.locator("p.marinara-capability-villages-chat-vn-text").filter({ hasText: mainText });
    const floatingAside = page.getByLabel("Asides", { exact: true }).getByText(asideText, { exact: true });
    async function expectFloatingAside() {
      await expect(mainDialogue).toHaveText(mainText);
      await expect(floatingAside).toBeVisible();
      const mainBox = await mainDialogue.boundingBox();
      const asideBox = await floatingAside.boundingBox();
      assert(asideBox && mainBox && asideBox.y + asideBox.height <= mainBox.y);
    }
    await expect(composer).toBeVisible();
    const sayMode = page.getByRole("button", { name: "Say", exact: true });
    const doMode = page.getByRole("button", { name: "Do", exact: true });
    const modeLabels = composer.locator("[data-scene-mode]");
    for (const toggle of [doMode, sayMode, doMode]) {
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(composer).toBeFocused();
      await expect(modeLabels).toHaveCount(0);
      assert.equal(
        await composer.evaluate((el) => getComputedStyle(el, "::before").content),
        `"${await toggle.textContent()}"`,
      );
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    }
    await page.keyboard.insertText("I put my bag down.");
    await expect(modeLabels).toHaveCount(1);
    await expect(modeLabels).toHaveAttribute("data-scene-mode", "do");
    await composer.press("ControlOrMeta+A");
    await composer.press("Backspace");
    await sayMode.click();
    await expect(modeLabels).toHaveCount(0);
    await expect(composer).toBeFocused();
    assert.equal(turns.length, 0);
    const say = '"Hello from browser!" I hope she did not see the key.';
    const attempt = 'I look at the "side door".';
    const question = '"How are you doing?"';
    const last = "I leave my cushion on the couch.";
    await composer.fill(say);
    await expect(page.getByText("Spoken “Hello from browser!”", { exact: true })).toBeVisible();
    await doMode.click();
    await expect(composer).toBeFocused();
    await page.keyboard.insertText(attempt);
    await sayMode.click();
    await page.keyboard.insertText(question);
    await doMode.click();
    await page.keyboard.insertText(last);
    await expect(page.getByText("Spoken “Hello from browser!” “How are you doing?”", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => turns.length).toBe(1);
    assert.equal(turns[0].input.message, [say, attempt, question, last].join("\n\n"));
    assert.deepEqual(turns[0].input.composition, [
      { kind: "say", end: say.length },
      { kind: "do", end: say.length + attempt.length + 2 },
      { kind: "say", end: say.length + attempt.length + question.length + 4 },
      { kind: "do", end: turns[0].input.message.length },
    ]);
    assert.equal(server.calls(), 1, "one combined GM response");
    const ordinary = "A cushion lies on the couch.";
    assert.equal(turns[0].response.statusCode, 200, turns[0].response.body);
    assert(server.scene().lines.some((line) => line.content === ordinary));
    await expect(page.getByText(ordinary, { exact: true })).toBeVisible();
    const saved = structuredClone(server.records.get("villages-venue-visit-browser"));
    const replay = await server.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: turns[0].input,
    });
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(server.calls(), 1, "replaying the actual browser submission buys no new model request");
    for (const field of ["transcript", "submissionHistory", "sceneRevision"]) {
      assert.deepEqual(
        server.records.get(saved.id).data[field],
        saved.data[field],
        "replay preserves saved content and its revision",
      );
    }
    // Existing structured turns can still carry asides, expression issues and optional effects.
    // Restore one through the old wire contract without offering the retired dialog to new players.
    async function restoreStructuredTurn(message) {
      const input = {
        mode: "chat",
        targetId: "",
        sessionId: "browser",
        submissionId: crypto.randomUUID(),
        expectedSceneRevision: server.scene().sceneRevision,
        message,
        sceneAction: { kind: "room", operation: "change" },
      };
      const response = await server.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload: input });
      assert.equal(response.statusCode, 200, response.body);
      turns.push({ input, response });
      await page.reload();
      await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    }
    inlineAside = true;
    await restoreStructuredTurn("I try to shift the bench out of the way.");
    const main = server.scene().lines.find((line) => line.speakerId === "mara" && line.content === mainText);
    const aside = server.scene().lines.find((line) => line.speakerId === "mara" && line.content === asideText);
    assert(main && aside);
    assert.equal(aside.asideFor, main.id);
    assert.equal(aside.presentation, "aside");
    await expectFloatingAside();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await expect
      .poll(async () => {
        if (await mainDialogue.isVisible()) return true;
        const next = page.getByRole("button", { name: "Next paragraph", exact: true });
        if ((await next.isVisible()) && (await next.isEnabled())) await next.click();
        return mainDialogue.isVisible();
      })
      .toBe(true);
    await expectFloatingAside();
    assert.equal(server.calls(), 2, "reload restores saved output without dispatch");
    await page.getByRole("button", { name: "Transcript", exact: true }).click();
    const history = page.getByRole("log", { name: "Scene history" });
    await expect(history.getByText(mainText, { exact: true })).toBeVisible();
    await expect(history.getByText(asideText, { exact: true })).toBeVisible();
    await history.press("Escape");
    await expect(history).toBeHidden();
    await page.setViewportSize({ width: 1440, height: 900 });
    const send = page.getByRole("button", { name: "Send", exact: true });
    for (const edit of [false, true]) {
      rejectFirstReply = edit ? "format" : "legacy";
      const original = "An ordinary line " + edit;
      const beforeFailure = turns.length;
      await composer.fill(original);
      await send.click();
      await expect.poll(() => turns.length).toBe(beforeFailure + 1);
      const failed = turns.at(-1).input.submissionId;
      const failedTurn = () => server.scene().submissions.find((row) => row.id === failed);
      assert.equal(turns.at(-1).response.statusCode, 502);
      assert.notEqual(failedTurn()?.acceptance.status, "applied");
      if (failedTurn()) {
        assert(["held", "abandoned"].includes(failedTurn().acceptance.status));
        assert.ok(
          failedTurn().narration?.responseDigest,
          "a held reply retains the exact response in private recovery",
        );
      }
      await expect(composer).toHaveText(original);
      const chip = page.getByRole("button", { name: /^\d+ Scene errors?$/ });
      await expect(chip).toHaveCount(1);
      await expect(chip).toHaveAccessibleName("1 Scene error");
      if (edit) {
        await chip.click();
        await expect(page.getByRole("button", { name: "Replay", exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
        await page.getByRole("button", { name: "Copy error report", exact: true }).click();
        await expect(page.getByText("Error report copied.")).toBeVisible();
        const report = await page.evaluate(() => window.sceneReport);
        assert.match(report, /Server build: [a-f0-9]{16}/);
        assert.match(report, /Result: HTTP 502/);
        assert.match(report, /Phase: scene response/);
        assert.match(report, /Reply parser: .*\(structured_reply\)/);
        assert.match(report, /parse invalid.*finish stop.*token output limit/);
        assert.match(report, /Saved request:/);
        assert(!report.includes(failed));
        assert.doesNotMatch(
          report,
          /Private model narration|Private appointment terms|An ordinary line|Mara|The Mill/iu,
        );
        await page.getByRole("button", { name: "Close Scene errors", exact: true }).click();
        await composer.fill(original + " with edits");
      }
      await send.click();
      await expect.poll(() => turns.length).toBe(beforeFailure + 2);
      await expect.poll(() => server.scene().submissions.at(-1)?.id).toBe(turns.at(-1).input.submissionId);
      assert.equal(server.scene().submissions.at(-1)?.acceptance.status, "applied");
      assert.equal(turns.at(-1).input.replaceOfOperationId, undefined);
      assert.notEqual(turns.at(-1).input.submissionId, failed);
      assert.equal(turns.at(-1).input.message, edit ? original + " with edits" : original);
      assert.notEqual(failedTurn()?.acceptance.status, "applied");
      await expect
        .poll(async () => {
          const next = page.getByRole("button", { name: "Next paragraph", exact: true });
          if ((await next.isVisible()) && (await next.count()) > 0 && (await next.isEnabled())) await next.click();
          return composer.isVisible();
        })
        .toBe(true);
      await expect(composer).toHaveText("");
    }
    assert.equal(server.calls(), 4, "each deliberate replacement makes one request");
    const receipt = await server.app.inject({
      method: "GET",
      url: "/api/villages/rooms/browser/operations/" + turns[0].input.submissionId,
    });
    assert.equal(receipt.statusCode, 200, receipt.body);
    assert.equal(receipt.json().operation.submittedMessage, turns[0].input.message);
    assert.equal(receipt.json().operation.committed, true);
    const oversized = "Private story text. ".repeat(220);
    await composer.fill(oversized);
    await send.click();
    await expect(page.getByRole("button", { name: "1 Scene error", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "1 Scene error", exact: true }).click();
    await page.getByRole("button", { name: "Copy error report", exact: true }).click();
    await expect(page.getByText("Error report copied.")).toBeVisible();
    const report = await page.evaluate(() => window.sceneReport);
    assert.match(report, /Villages Scene error report \| \d+\.\d+\.\d+/);
    assert.match(
      report,
      /Send message\nRequest: POST \/api\/villages\/rooms\/turn\nResult: HTTP 400, SCENE_MESSAGE_TOO_LONG/,
    );
    assert.match(report, /Cause: A line can be at most 4000 characters\./);
    assert.match(report, /Stage: input validation, before model dispatch/);
    assert.doesNotMatch(report, /Private story text|The Mill|Mara|Original error|Scene ID/);
    await expect(composer).toHaveText(oversized);
    assert.equal(server.calls(), 4, "the repeatable error occurs before buying another reply");
    await page.getByRole("button", { name: "Close Scene errors", exact: true }).click();
    await composer.fill("I knock the cup to the floor.");
    rejectFirstReply = "continuity";
    dropFailedResponse = true;
    await send.click();
    await expect(composer).toHaveText("I knock the cup to the floor.");
    await expect(send).toBeEnabled();
    const chip = page.getByRole("button", { name: /^\d+ Scene errors?$/ });
    await expect(chip).toHaveAccessibleName("1 Scene error");
    await chip.click();
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Copy error report", exact: true }).click();
    await expect(page.getByText("Error report copied.")).toBeVisible();
    const droppedReport = await page.evaluate(() => window.sceneReport);
    assert.match(droppedReport, /Result: No HTTP response, NETWORK_ERROR/);
    assert.match(droppedReport, /Reply parser: .*\(structured_reply\)/);
    assert.match(droppedReport, /Saved request:/);
    assert(!droppedReport.includes(turns.at(-1).input.submissionId));
    assert.doesNotMatch(droppedReport, /Private |private-attitude-id|knock the cup|Mara|The Mill/i);
    await page.getByRole("button", { name: "Close Scene errors", exact: true }).click();
    const draft = "Private draft for JSON failure.";
    await composer.fill(draft);
    rejectFirstReply = "json";
    const nextTurn = turns.length + 1;
    await send.click();
    await expect.poll(() => turns.length).toBe(nextTurn);
    const malformed = turns.at(-1);
    assert.equal(malformed.response.statusCode, 502);
    assert.equal(malformed.response.json().sceneFailure.failureCause, "invalid_reply");
    assert.equal(server.scene().operation.failure.responseDiagnostics.parseStatus, "invalid");
    assert.doesNotMatch(malformed.response.body, /Private parser text|Private replacement/);
    await expect(composer).toHaveText(draft);
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await expect(composer).toHaveText(draft);
    await expect(chip).toHaveAccessibleName("1 Scene error");
    await chip.click();
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Copy error report", exact: true }).click();
    await expect(page.getByText("Error report copied.")).toBeVisible();
    const parserReport = await page.evaluate(() => window.sceneReport);
    assert.match(parserReport, /Cause: invalid_reply/);
    assert.match(
      parserReport,
      /Reply parser: the reply contains unrecognized markup or structured data \(structured_reply\)/,
    );
    assert.match(parserReport, /parse invalid/);
    assert.doesNotMatch(parserReport, /Private parser text|Private replacement|Private draft|Mara|The Mill/i);
    assert.equal(turns.length, nextTurn, "reload never submits the failed reply");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Close Scene errors", exact: true }).click();
    rejectFirstReply = "expression";
    await restoreStructuredTurn("I try to straighten the bench.");
    await expect.poll(() => server.scene().submissions.at(-1)?.acceptance.status).toBe("applied");
    await expect(page.getByText("I see.", { exact: true })).toBeVisible();
    await expect(chip).toHaveAccessibleName("1 Scene error");
    await expect(chip).toHaveAttribute("aria-expanded", "false");
    await chip.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Couldn’t show the expression.", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(chip).toBeFocused();
    await expect(composer).toBeEditable();
    assert.doesNotMatch(turns.at(-1).response.body, /unavailable-fixture-expression|captured sprite catalog/);
    const beforeReload = turns.length;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await expect(chip).toBeInViewport();
    await chip.click();
    await expect(page.getByText("Couldn’t show the expression.", { exact: true })).toBeInViewport();
    assert.equal(turns.length, beforeReload, "Reload never purchases an optional effect again");
    await page.getByRole("button", { name: "Close Scene errors", exact: true }).click();
    await expect(page.getByLabel("Whisper a reminder", { exact: true })).toHaveCount(0);
    await composer.fill('"The bay opens at sunrise."');
    rejectFirstReply = "json";
    await send.click();
    await expect(composer).toHaveText('"The bay opens at sunrise."');
    await composer.fill("Good morning again.");
    await send.click();
    await expect.poll(() => turns.at(-1).input.message).toBe("Good morning again.");
    await expect(composer).toHaveText("");

    const beforeWarning = completionRequests;
    rejectFirstReply = "optional-continuity";
    await restoreStructuredTurn("I try to set out a cup.");
    const paragraph = page.getByRole("region", { name: "Current paragraph" });
    await expect(paragraph.getByText("Mara puts down her cup and listens.", { exact: true })).toBeVisible();
    const dialogue = paragraph.locator("p.marinara-capability-villages-chat-vn-text");
    await expect(dialogue).toHaveCount(0);
    await page.getByRole("button", { name: "Next paragraph", exact: true }).click();
    await expect(dialogue).toHaveText("The bell is ringing.");
    assert.equal(server.scene().submissions.at(-1)?.acceptance.status, "applied");
    assert.equal(server.scene().submissions.at(-1)?.acceptance.rejected.length, 1);
    await page.reload();
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    await chip.click();
    await expect(page.getByText("Skipped a continuity update because it lacked required fields.")).toBeVisible();
    await page.getByRole("button", { name: "Copy error report", exact: true }).click();
    await expect(page.getByText("Error report copied.")).toBeVisible();
    const optionalReport = await page.evaluate(() => window.sceneReport);
    assert.match(optionalReport, /Outcome: Published the reply.*optional updates/);
    assert.match(optionalReport, /required_field_missing at for/);
    assert.doesNotMatch(optionalReport, /required_field_missing at source/);
    assert.doesNotMatch(optionalReport, /private|The bell is ringing|revision|Draft:|View:/iu);
    assert.equal(completionRequests, beforeWarning + 1, "copy and reload never request another completion");
  });
});
console.log("Packaged browser send, native persistence, replay and reload passed.");
