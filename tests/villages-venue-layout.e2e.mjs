// Test cases: venues/screen-lifetimes, venues/layout-draft
import { runCase } from "../scripts/test-cases.mjs";
import { chromium, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { verifyVenueScreenLifetimes } from "./fixtures/villages-venue-screen-lifetime.fixture.mjs";
import { verifyVenueLayoutDraft } from "./fixtures/villages-venue-layout-draft.fixture.mjs";

const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  await runCase("venues/screen-lifetimes", () => verifyVenueScreenLifetimes(browser));
  await runCase("venues/layout-draft", () => verifyVenueLayoutDraft(browser));
});
