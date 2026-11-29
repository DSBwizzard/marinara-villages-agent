// Test cases: place-repair/desktop, place-repair/phone, place-repair/chooser
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { chromium, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { repairBrowserFixture, expect, noRepairScroll } from "./fixtures/repair-browser.fixture.mjs";

const fire = "The north stall is burning, and neighbours are carrying buckets across the cobbles.";
const aftermath = "A scorched stall frame stands at the north edge of the square.";
const benches = "An open cobbled expanse of stalls, crates, and benches.";
const zoneDetails = [
  ['["room","benches"]', benches],
  ['["room","fire"]', fire],
  ['["new-room","hall","dining"]', ""],
].map(([id, value]) => ({
  id,
  topic: "places",
  title: "Hearth Alms Rooms, Dining room",
  fields: [{ key: "text", label: "Text", type: "text", value }],
  source: [],
  related: [],
  actions: [{ id: "correct", label: "Modify" }],
  token: id,
}));
const zoneArtwork = {
  ...zoneDetails[0],
  id: '["zone-artwork","hall","dining"]',
  title: "Dining room image",
  fields: [{ key: "image", label: "Image", type: "text", value: "" }],
  artwork: { locationId: "hall", zoneId: "dining", imageUrl: "/dining-image.png", canGenerate: false },
};
const statusText = "A loose awning hangs over the entrance.";
const statusFields = [
  {
    key: "venueId",
    label: "Location",
    type: "choice",
    value: "hall",
    options: [{ value: "hall", label: "Hearth Alms Rooms" }],
  },
  {
    key: "zoneId",
    label: "Zone",
    type: "choice",
    value: "dining",
    options: [{ value: "dining", label: "Dining room", parent: "hall" }],
    dependsOn: "venueId",
  },
  { key: "observation", label: "Status description", type: "text", value: "" },
  {
    key: "restriction",
    label: "Ordinary activities",
    type: "choice",
    value: "none",
    options: [
      { value: "none", label: "Continue normally" },
      { value: "ordinary-use", label: "Require corrective work first" },
    ],
  },
  { key: "remedy", label: "Corrective work", type: "text", value: "" },
  { key: "endsAt", label: "Ends, Village time", type: "datetime", value: "" },
];
const addStatus = {
  id: '["new-condition","hall","dining"]',
  topic: "world",
  title: "Add Status",
  creating: true,
  fields: [
    {
      key: "situationId",
      label: "Circumstance",
      type: "choice",
      value: "",
      options: [{ value: "", label: "New Circumstance" }],
    },
    ...statusFields,
  ],
  source: [],
  related: [],
  actions: [{ id: "add", label: "Add Status" }],
  token: "add-status",
};
const savedStatus = {
  ...addStatus,
  id: '["narrative-condition","awning"]',
  title: statusText,
  creating: false,
  fields: [
    ...statusFields.map((field) => (field.key === "observation" ? { ...field, value: statusText } : field)),
    {
      key: "cleared",
      label: "Availability",
      type: "choice",
      value: "no",
      options: [
        { value: "no", label: "Active" },
        { value: "yes", label: "Cleared" },
      ],
    },
  ],
  actions: [{ id: "correct", label: "Modify" }],
  token: "saved-status",
};

const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  for (const [name, width, height] of [
    ["desktop", 1440, 900],
    ["phone", 390, 844],
  ])
    await runCase("place-repair/" + name, async () => {
      const f = await repairBrowserFixture(browser, width, height, {
          zoneDetails: [...zoneDetails, zoneArtwork],
          zoneStatuses: width < 700 ? [addStatus, savedStatus] : [addStatus],
        }),
        { page } = f;
      await f.area("places");
      await expect(page.getByRole("searchbox", { name: "Find a location", exact: true })).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Filter by map", exact: true })).toHaveCount(0);
      await expect(page.getByRole("combobox", { name: "Filter by location type", exact: true })).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "Pages", exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: "Hearth Alms Rooms, Venue", exact: true }).click();
      const venueName = page.getByRole("textbox", { name: "Name", exact: true });
      const review = page.locator("[data-save-repair]");
      await expect(venueName).toHaveValue("Hearth Alms Rooms");
      await venueName.fill("Temporary name");
      await expect(review).toBeEnabled();
      await venueName.fill("Hearth Alms Rooms");
      await expect(review).toBeDisabled();
      if (width < 700) {
        const sections = page.getByRole("combobox", { name: "Location repairs", exact: true });
        await expect(sections.locator('option[value="conditions"]')).toHaveCount(0);
        await sections.selectOption("people");
      } else {
        const nav = page.getByRole("navigation", { name: "Location repairs", exact: true });
        await expect(nav.getByRole("button", { name: "Status", exact: true })).toHaveCount(0);
        const bounds = await nav
          .getByRole("button")
          .evaluateAll((nodes) =>
            nodes.map((el) => ({ x: el.getBoundingClientRect().x, y: el.getBoundingClientRect().y })),
          );
        assert(
          bounds.every((box, index) => box.x === bounds[0].x && (!index || box.y > bounds[index - 1].y)),
          "Venue repairs form a vertical notebook",
        );
        await nav.getByRole("button", { name: "People & roles", exact: true }).click();
      }
      await page.getByRole("button", { name: "Runs this Venue", exact: true }).click();
      const manager = page.getByRole("checkbox", { name: "Nora", exact: true });
      await expect(manager).toBeChecked();
      await manager.uncheck();
      await expect(review).toBeEnabled();
      await manager.check();
      await expect(review).toBeDisabled();
      await noRepairScroll(page);
      if (width < 700)
        await page.getByRole("combobox", { name: "Location repairs", exact: true }).selectOption("zones");
      else
        await page
          .getByRole("navigation", { name: "Location repairs", exact: true })
          .getByRole("button", { name: "Zones", exact: true })
          .click();
      assert.equal(
        await page.locator('[class$="-venue-zones"]').evaluate((el) => getComputedStyle(el).backgroundImage),
        "none",
      );
      await page.getByRole("button", { name: "Dining room", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Dining room");
      await expect(page.getByRole("heading", { name: "Dining room", exact: true })).toBeVisible();
      await page.getByRole("textbox", { name: "Name", exact: true }).fill("Dining room and library");
      await page.locator("[data-save-repair]").click();
      await expect(page.getByRole("heading", { name: "Confirm repair", exact: true })).toBeVisible();
      assert.equal(
        f.calls.findLast((call) => call.path.endsWith("/review")).body.values.name,
        "Dining room and library",
      );
      await noRepairScroll(page);
      await page.getByRole("button", { name: "Back to editing", exact: true }).click();
      const list = page.getByRole("region", { name: "Zone details" });
      const fireRow = list.getByRole("button", { name: fire, exact: true });
      const benchRow = list.getByRole("button", { name: benches, exact: true });
      await expect(page.getByRole("combobox", { name: "Details item", exact: true })).toHaveCount(0);
      await expect(list.getByRole("button", { name: "Zone settings", exact: true })).toBeVisible();
      await list.getByRole("button", { name: "Add detail", exact: true }).click();
      const text = page.getByRole("textbox", { name: "Text", exact: true });
      await expect(text).toHaveValue("");
      await fireRow.click();
      await expect(text).toHaveValue(fire);
      await expect(fireRow).toHaveAttribute("aria-pressed", "true");
      const rowBox = await fireRow.boundingBox();
      const editorBox = await text.boundingBox();
      assert(width > 700 ? editorBox.x > rowBox.x + rowBox.width : editorBox.y > rowBox.y);
      await text.fill(aftermath);
      await benchRow.click();
      await expect(text).toHaveValue(benches);
      await fireRow.click();
      await expect(text).toHaveValue(aftermath);
      await review.click();
      const repair = f.calls.findLast((call) => call.path.endsWith("/review")).body;
      assert.equal(repair.recordId, '["room","fire"]');
      assert.deepEqual(repair.values, { text: aftermath });
      await page.getByRole("button", { name: "Back to editing", exact: true }).click();
      if (width < 700)
        await page.getByRole("combobox", { name: "Location repairs", exact: true }).selectOption("conditions");
      else
        await page
          .getByRole("navigation", { name: "Location repairs", exact: true })
          .getByRole("button", { name: "Status", exact: true })
          .click();
      const statuses = page.getByRole("region", { name: "Status", exact: true });
      if (width > 700) await expect(statuses.getByText("No saved Status entries.")).toBeVisible();
      await statuses.getByRole("button", { name: "Add Status", exact: true }).click();
      const description = page.getByRole("textbox", { name: "Status description", exact: true });
      await expect(description).toHaveValue("");
      await expect(page.getByRole("heading", { name: "Dining room", exact: true })).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Ordinary activities", exact: true })).toBeVisible();
      await expect(page.getByLabel("Ends, Village time", { exact: true })).toBeVisible();
      await expect(page.getByRole("combobox", { name: /^(Circumstance|Location|Zone)$/ })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Next", exact: true })).toHaveCount(0);
      await expect(review).toBeDisabled();
      await description.fill(statusText);
      await review.click();
      let statusRequest = f.calls.findLast((call) => call.path.endsWith("/review")).body;
      assert.equal(statusRequest.recordId, '["new-condition","hall","dining"]');
      assert.deepEqual(statusRequest.values, {
        situationId: "",
        venueId: "hall",
        zoneId: "dining",
        observation: statusText,
        restriction: "none",
        remedy: "",
        endsAt: "",
      });
      const confirmation = page.getByRole("main").locator(".repair-confirmation");
      await expect(confirmation.getByRole("heading", { name: "Add Status", exact: true })).toBeVisible();
      await expect(confirmation.getByText(statusText, { exact: true })).toHaveCount(1);
      await expect(confirmation.getByText("Dining room", { exact: true })).toBeVisible();
      await expect(confirmation.getByText("Before", { exact: true })).toHaveCount(0);
      await expect(confirmation.getByRole("navigation", { name: "Pages", exact: true })).toHaveCount(0);
      await (width < 700 ? page.locator(".repair-footer") : confirmation)
        .getByRole("button", { name: "Add Status", exact: true })
        .click();
      await expect(statuses.getByRole("button", { name: "Add Status", exact: true })).toBeVisible();
      await expect(description).toHaveCount(0);
      assert.deepEqual(
        f.calls.filter((call) => call.path.endsWith("/apply")).map((call) => call.body.id),
        [statusRequest.operationId],
      );
      if (width < 700) {
        await statuses.getByRole("button", { name: statusText, exact: true }).click();
        await expect(description).toHaveValue(statusText);
        await page.getByRole("combobox", { name: "Availability", exact: true }).selectOption("yes");
        await review.click();
        statusRequest = f.calls.findLast((call) => call.path.endsWith("/review")).body;
        assert.equal(statusRequest.recordId, '["narrative-condition","awning"]');
        assert.deepEqual(statusRequest.values, {
          venueId: "hall",
          zoneId: "dining",
          observation: statusText,
          restriction: "none",
          remedy: "",
          endsAt: "",
          cleared: "yes",
        });
      }
      if (width < 700)
        await page.getByRole("combobox", { name: "Location repairs", exact: true }).selectOption("artwork");
      else
        await page
          .getByRole("navigation", { name: "Location repairs", exact: true })
          .getByRole("button", { name: "Artwork", exact: true })
          .click();
      await page.getByRole("button", { name: "Dining room image", exact: true }).click();
      const imageActions = page.getByRole("region", { name: "Zone image" });
      const removeImage = imageActions.getByRole("button", { name: "Remove image", exact: true });
      await removeImage.click();
      const removal = imageActions.getByRole("group", { name: "Remove this image?" });
      await expect(removal).toBeVisible();
      assert.deepEqual(await page.evaluate(() => window.removedImages), []);
      await removal.getByRole("button", { name: "Keep image", exact: true }).click();
      await expect(removal).toHaveCount(0);
      await removeImage.click();
      await removal.getByRole("button", { name: "Remove image", exact: true }).click();
      assert.deepEqual(await page.evaluate(() => window.removedImages), [["hall", "dining"]]);
      await f.area("world");
      if (width < 700) {
        const sections = page.getByRole("combobox", { name: "World repairs", exact: true });
        await expect(sections).toBeVisible();
        await expect(sections.locator('option[value="conditions"]')).toHaveCount(0);
      } else {
        const sections = page.getByRole("navigation", { name: "World repairs", exact: true });
        await expect(sections).toBeVisible();
        await expect(sections.getByRole("button", { name: "Zone Status", exact: true })).toHaveCount(0);
      }
      assert(!f.calls.some((call) => /explore|\/visit|\/generate/.test(call.path)));
      await page.close();
    });
  await runCase("place-repair/chooser", async () => {
    const places = [
      ...Array.from({ length: 19 }, (_, i) => ({
        name: `Workshop ${String(i + 1).padStart(2, "0")}`,
        map: "village",
        venue: true,
      })),
      { name: "Workshop across the river", map: "riverside", venue: true },
      { name: "Workshop ruins", map: "village", venue: false },
    ].map(({ name, map, venue }, i) => {
      const record = {
        id: JSON.stringify([venue ? "venue" : "place", String(i)]),
        topic: "places",
        title: name,
        fields: [{ key: "name", label: "Name", type: "text", multiline: false, value: name }],
        source: [],
        related: [],
        actions: [{ id: "correct", label: "Modify" }],
        token: String(i),
      };
      const node = {
        id: JSON.stringify(["location", venue ? "venue" : "place", String(i)]),
        title: name,
        mapId: map,
        mapName: map === "village" ? "Village" : "Riverside",
        icon: venue ? "venue" : "places",
        children: [{ id: record.id, title: "Details", icon: "details" }],
      };
      return { record, node };
    });
    for (const [width, height] of [
      [1440, 900],
      [320, 568],
    ]) {
      const f = await repairBrowserFixture(browser, width, height, {
        records: places.map(({ record }) => record),
        directory: [
          { id: "venues", children: places.filter(({ node }) => node.icon === "venue").map(({ node }) => node) },
          { id: "places", children: places.filter(({ node }) => node.icon !== "venue").map(({ node }) => node) },
        ],
      });
      const { page } = f;
      await f.area("places");
      const chooser = page.getByRole("region", { name: "Known locations" });
      const search = chooser.getByRole("searchbox", { name: "Find a location" });
      const map = chooser.getByRole("combobox", { name: "Filter by map" });
      const type = chooser.getByRole("combobox", { name: "Filter by location type" });
      await search.fill("workshop");
      await map.selectOption({ label: "Village" });
      await type.selectOption("venues");
      await expect(chooser.getByRole("heading", { name: "Village", exact: true })).toHaveCount(1);
      await expect(chooser.getByRole("button", { name: /Workshop ruins|across the river/ })).toHaveCount(0);
      const entries = chooser.getByRole("button", { name: /Workshop \d+, Venue/ });
      const first = await entries.first().boundingBox();
      const second = await entries.nth(1).boundingBox();
      if (width > 700) {
        assert.equal(first.y, second.y);
        assert(second.x > first.x);
      } else {
        assert.equal(first.x, second.x);
        assert(second.y > first.y);
      }
      const pages = chooser.getByRole("navigation", { name: "Pages" });
      await pages.getByRole("button", { name: "Next →", exact: true }).click();
      const count = await pages.getByRole("status").textContent();
      const before = await entries.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")));
      await noRepairScroll(page);
      await entries.first().click();
      await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
        before[0].replace(", Venue", ""),
      );
      await page.getByRole("button", { name: "← Locations", exact: true }).click();
      await expect(search).toHaveValue("workshop");
      await expect(map).toHaveValue("map:village");
      await expect(type).toHaveValue("venues");
      await expect(pages.getByRole("status")).toHaveText(count);
      await expect
        .poll(() => entries.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label"))))
        .toEqual(before);
      await noRepairScroll(page);
      await page.close();
    }
  });
});
