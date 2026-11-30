import { snapshot as base, venueSnapshotFixture } from "./villages-scene-browser.fixture.mjs";

export function venueBrowserSnapshot() {
  const snapshot = structuredClone(base);
  delete snapshot.opening;
  const venue = snapshot.settings.venues[0];

  venue.layoutVersion = 1;
  venue.zones = [
    {
      id: "exterior",
      name: "Entrance",
      kind: "exterior",
      description: "An approach.",
      seen: true,
      connectedTo: ["work"],
    },
    {
      id: "work",
      name: "Work room",
      kind: "public",
      description: "A workbench room.",
      seen: true,
      connectedTo: ["exterior"],
    },
  ];
  venue.spaces = [venue.zones[1]];
  venue.privateSpaces = [];
  Object.assign(venue, venueSnapshotFixture(venue));
  return snapshot;
}
