import assert from "node:assert/strict";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
const host = await packagedSceneServer({ rawCompletion: true });
try {
  const read = async () => (await host.app.inject({ method: "GET", url: "/api/villages/" })).json();
  const snapshot = await read();
  assert.equal(snapshot.placeProjects, undefined);
  const scope = snapshot.worldScope;
  const note = {
    goal: "Build a bench",
    together: "Mara",
    progress: "We cut the boards.",
    next: "Bring screws",
    finished: false,
  };
  const save = (payload: object, id = "mill") =>
    host.app.inject({ method: "PUT", url: "/api/villages/venues/" + id + "/project", payload });
  const draft = { scope, epoch: 0, expectedRevision: 0, note };
  assert.equal((await save({ ...draft, epoch: 1 })).statusCode, 409);
  assert.equal((await save({ ...draft, scope: "f".repeat(64) })).statusCode, 409);
  assert.equal((await save(draft, "missing")).statusCode, 409);
  assert.equal((await save({ ...draft, note: { ...note, goal: " " } })).statusCode, 400);
  const before = await read();
  const result = await save(draft);
  assert.equal(result.statusCode, 200, result.body);
  const project = result.json();
  assert.deepEqual(project, { ...note, venueId: "mill", revision: 1, at: project.at });
  assert.equal((await save(draft)).statusCode, 409);
  assert.deepEqual((await read()).placeProjects, [project]);
  const complete = await save({
    ...draft,
    expectedRevision: 1,
    note: { ...note, next: "", progress: "Mara and I fitted the seat.", finished: true },
  });
  assert.equal(complete.statusCode, 200, complete.body);
  assert.deepEqual((await read()).placeProjects, [complete.json()]);
  const persisted = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
  assert.equal(persisted.placeProjects?.[0]?.revision, 2);
  assert(!JSON.stringify(persisted.continuity).includes("fitted the seat"));
  assert.deepEqual((await read()).settings.venues, before.settings.venues);
} finally {
  await host.stop();
}
