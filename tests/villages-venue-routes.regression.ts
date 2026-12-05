import { clientImplementation } from "./client-source.js";
import { villageRouteSource } from "./route-source.js";
// Wiring proof for the active Scene, Venue editor, and Mailbox. Behavior is
// exercised by the Venue session, model, and location image suites.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const routes = villageRouteSource();
const ui = clientImplementation();
const sceneStore = readFileSync(resolve(root, "packages/villages/src/server/adapters/storage/scene-slots.ts"), "utf8");

for (const path of [
  "/rooms/active",
  "/rooms",
  "/rooms/greet",
  "/rooms/continue",
  "/rooms/turn",
  "/rooms/end",
  "/rooms/leave",
  "/rooms/:id/recovery",
  "/locations/venue/:venueId",
  "/locations/venue/image",
  "/locations/venue/:venueId/dependencies",
])
  assert.ok(routes.includes(`"${path}"`), `${path} is exposed`);

for (const retired of [
  "/locations/venue/:venueId/player-move",
  "/residences/proposals",
  "/residences/approvals",
  "/residences/denials",
  "/residences/debug/complete-now",
  "/projects",
  "/locations/venue/:venueId/proposals",
  "/venue-requests/:requestId/approve",
  "/locations/venue",
  "/villagers/:characterId/conversation",
  "/villagers/:characterId/greet",
  "/villagers/:characterId/end",
  "/villagers/:characterId/wish",
  "/venue-mail/:mailId/decision",
  "/rooms/debug-presence",
  "/rooms/leave-pending",
  "/rooms/archive",
  "/rooms/archive/:id",
  "/rooms/archive/:id/retry-memory",
  "/venues/act",
  "/rooms/say",
  "/rooms/fulfill",
  "/chatlogs",
])
  assert.ok(!routes.includes(`"${retired}"`), `${retired} is retired`);

assert.ok(!ui.includes("/retry-memory"), "Scene recovery does not target the retired memory endpoint");

assert.match(routes, /await resetVenueSessions\(\);\s*return await resetVillage\(\)/u);
assert.match(
  routes,
  /"\/rooms\/end"[\s\S]*return await closeVenueSessionWithReceipts/u,
  "direct visit endings return durable-memory receipts",
);
assert.ok(ui.includes('"/rooms/turn"'), "the freeform composer submits a Scene turn");
assert.ok(ui.includes("function useReceiveRoomRecordEvents("), "all visit endings share receipt ingestion");
assert.doesNotMatch(
  ui,
  /answer\.session\.status === "closed"\) \{\s*setRoomNotices\(\[\]\)/u,
  "natural endings do not erase their durable-memory receipts",
);
assert.match(ui, /aria-label="Venue actions"/u, "native Scene actions have a visible menu");
assert.doesNotMatch(ui, /room-mode-menu/u);
assert.match(ui, /View Mailbox/u, "the player can open Mailbox while visiting home");
assert.doesNotMatch(ui, /Search Venues/u, "Settings does not duplicate the Places directory");
assert.match(ui, /Retry opening/u);
assert.match(ui, /Continue without opening/u);
assert.match(ui, /That line could not be sent/u, "failed turns keep a visible error");
assert.ok(
  routes.includes("await leaveVenueSession("),
  "leaving delegates receipt and recovery handling to the session service",
);
const leaveRoute = routes.slice(routes.indexOf('>("/rooms/leave"'), routes.indexOf('>("/rooms/end"'));
assert.match(
  leaveRoute,
  /readSubmissionId\(request.body.replaceOfOperationId\)/u,
  "Conclude forwards validated edited-send authorization",
);
assert.doesNotMatch(ui, /Open transcript/u);
assert.match(sceneStore, /const ACTIVE_ID = "villages-active-venue"/u);

console.log("villages-venue-routes: ok");
