import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import AdmZip from "adm-zip";
import { imagePromptId } from "../packages/villages/src/server/domain/rules/image-generation-rules.ts";
import { verifyPackage } from "../scripts/verify-package.mjs";

const engine = resolve(process.env.MARINARA_ENGINE_ROOT);
const { chromium, webkit, expect } = createRequire(join(engine, "package.json"))("@playwright/test");
const { startBed } = await import(pathToFileURL(join(engine, "e2e/web-core-bed/bed.ts")).href);
const { version } = await verifyPackage(process.cwd(), undefined, true);
const files = new AdmZip("artifacts/villages-" + version + "-phone.zip");
const manifest = JSON.parse(files.readAsText("manifest.json"));

for (const platform of [chromium, webkit]) {
  const browser = await platform.launch({ headless: true });
  const bed = await startBed().catch(async (error) => {
    await browser.close();
    throw error;
  });
  const write = (path, bytes) => {
    const folders = path.split("/").slice(0, -1);
    folders.forEach((_, i) => bed.files.folders.add(folders.slice(0, i + 1).join("/")));
    bed.files.files.set(path, new Uint8Array(bytes));
  };
  for (const entry of files.getEntries())
    write("capability-packages/versions/villages/" + version + "/" + entry.entryName, entry.getData());
  write(
    "capability-packages/installed.json",
    Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        packages: [
          {
            id: "villages",
            version,
            manifest,
            installedAt: new Date().toISOString(),
            status: "active",
            readiness: "pending",
            error: null,
            legacy: false,
          },
        ],
      }),
    ),
  );
  const ask = async (path, method = "GET", data, status = 200) => {
    const r = await fetch(new URL("/api/" + path, bed.interfaceUrl), {
      method,
      headers: { "x-marinara-csrf": "1", ...(data ? { "content-type": "application/json" } : {}) },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(30000),
    });
    const t = await r.text();
    assert.equal(r.status, status, path + " " + t.slice(0, 360));
    return JSON.parse(t);
  };
  try {
    const start = async () => {
      const core = await browser.newPage();
      core.on("pageerror", (err) => console.error(err.message.slice(0, 300)));
      core.on("console", (msg) => {
        if (msg.type() === "error") console.error(msg.text().slice(0, 250));
      });
      await core.goto(bed.coreUrl);
      await expect(core.locator("#state")).toHaveText(/^The Engine's core is ready /u, { timeout: 60000 });
      const installed = await ask("capability-packages/installed");
      const village = installed.find((entry) => entry.id === "villages");
      assert.equal(village?.readiness, "ready", village?.error || "Missing Villages");
      return core;
    };
    const core = await start();
    const initial = await ask("villages");
    assert.ok(initial.settings);
    const { profiles, defaultProfileId } = await ask("villages/image-style-profiles");
    assert.ok(profiles.some((p) => p.id === defaultProfileId));
    await ask("villages/debug/lore?activity=invalid", "GET", undefined, 400);
    const { showUsageMeter } = await ask("villages/debug/runtime");
    await ask("villages/debug/runtime", "PATCH", { showUsageMeter: !showUsageMeter });
    assert.equal((await ask("villages/debug/runtime")).showUsageMeter, !showUsageMeter);
    await bed.relay.flush();
    await core.close();
    await start();
    assert.equal((await ask("villages/debug/runtime")).showUsageMeter, !showUsageMeter);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    for (const name of ["Skip Tutorial", "Got it"]) {
      const notice = page.getByRole("button", { name, exact: true }).first();
      await page.addLocatorHandler(notice, () => notice.click());
    }
    await page.goto(bed.interfaceUrl);
    const open = page.getByRole("tab", { name: "Open Villages", exact: true });
    await expect(open).toBeVisible({ timeout: 20000 });
    await page.keyboard.press("Escape");
    const close = page.getByRole("button", { name: "Close chats", exact: true });
    if (await close.isVisible()) await close.click();
    await open.tap({ timeout: 8000 });
    const home = page.getByRole("tabpanel", { name: "Open Villages" });
    const startButton = home.getByRole("button", { name: "START", exact: true });
    await expect(startButton).toBeVisible({ timeout: 15000 });
    const before = performance.now();
    await startButton.tap();
    await expect(home.getByText("Choose your models", { exact: true })).toBeVisible({ timeout: 10000 });
    console.log(platform.name(), "Start tap to transition (ms)", Math.round(performance.now() - before));
    const connection = await ask("connections", "POST", {
      name: "Fixture",
      provider: "image_generation",
      imageGenerationSource: "openai",
      baseUrl: bed.provider.origin + "/v1",
      apiKey: "bed-key",
      model: "bed-painter",
    });
    const name = "  Green Roof / Village ! ";
    const prompt = "Village override. A red door in the west wall.";
    const request = {
      name,
      purpose: "avatar",
      connectionId: connection.id,
      appearance: "Green roof",
      width: 512,
      height: 512,
    };
    const preview = await ask("characters/avatar-generation/preview", "POST", request);
    const id = imagePromptId(name);
    assert.equal(preview.items[0].id, id);
    const result = await ask("characters/avatar-generation", "POST", { ...request, promptOverrides: [{ id, prompt }] });
    assert.ok(result.prompt.includes(prompt), result.prompt);
    assert.deepEqual(errors, []);
    console.log(
      platform.name(),
      "Engine on-device package activation, fresh world, styles, route rejection and persisted setting passed.",
    );
  } finally {
    await browser.close();
    await bed.close();
  }
}
