// Test cases: resident-planning/initiative/menus/twelve
import { runCase } from "../scripts/test-cases.mjs";
import { verifyPlanningMenus } from "./helpers/resident-planning-menus.fixture.js";

await runCase("resident-planning/initiative/menus/twelve", () => verifyPlanningMenus(12));
