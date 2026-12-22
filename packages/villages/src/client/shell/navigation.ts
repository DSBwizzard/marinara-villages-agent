import type { MenuPage } from "../shared/types.js";

export function menuCategory(page: MenuPage): "index" | "general" | "village" | "debug" {
  if (page === "index" || page === "general" || page === "simulation" || page === "advanced")
    return page === "index" ? "index" : "general";
  if (page === "progress") return "debug";
  return "village";
}

export const MENU_PAGE_TITLES: Record<MenuPage, string> = {
  index: "General Preferences",
  repair: "REPAIR",
  villagers: "Villagers",
  village: "World Configuration",
  visual: "Visual Settings",
  general: "General Preferences",
  simulation: "Simulation",
  advanced: "Advanced",
  progress: "Debug",
};

/** An unfinished Scene owns navigation, including opening/closing and failed entry. */
export function sceneNavigationScreen<T extends string>(requested: T, locked: boolean): T | "room" {
  if (!locked || ["room", "menu", "venue", "person", "home"].includes(requested)) return requested;
  return "room";
}
