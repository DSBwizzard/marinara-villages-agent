// Test cases: resident-planning/initiative/menus/small
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { planningMenuFixture, verifyPlanningMenus } from "./helpers/resident-planning-menus.fixture.js";
import { venueFixture } from "./helpers/venues.fixture.js";

await runCase("resident-planning/initiative/menus/small", () => {
  const { state, menu } = planningMenuFixture();
  // A public job can add an informal destination, never displace an
  // existing evening outing or tomorrow's invitation from a bounded menu.
  const town = structuredClone(state);
  for (let i = 0; i < 7; i++)
    town.venues.push(venueFixture({ id: "shop-" + i, name: "Shop " + i, category: "public" }));
  for (const day of [0, 1]) {
    const ordinary = menu(town, day);
    const staffed = structuredClone(town);
    for (const venue of staffed.venues) if (venue.id.startsWith("shop-")) venue.workerIds = ["leo"];
    const expanded = menu(staffed, day);
    assert(expanded.length <= 60);
    assert(
      ordinary.every((p) => expanded.some((q) => q.id === p.id)),
      "Staffing a venue must preserve earlier choices",
    );
    assert(expanded.length > ordinary.length, "A spare opening can suggest a visit to a public workplace");
  }

  verifyPlanningMenus(3);
  verifyPlanningMenus(6);
});
