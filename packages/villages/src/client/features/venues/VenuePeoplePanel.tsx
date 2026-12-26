import type { VillageVenue } from "../../../shared/contracts/village.js";
import { playerDisplayName } from "../../shared/presentation.js";
import { createVillagesClientId } from "../../shared/request-id.js";
import { ArrangementRoster, type ArrangementPage } from "./ArrangementNavigation.js";
import { ArrangementDetails } from "./ArrangementDetails.js";
import { VillageIcon } from "../../shared/VillageIcon.js";
import { VenueRunners, VenueRunnersRow } from "./VenueRunners.js";
import type { VenueScreenController } from "./screen-contracts.js";
export function VenuePeoplePanel({
  place,
  controller,
  page,
  onPage,
  onBusyChange,
}: {
  place: VillageVenue;
  controller: VenueScreenController;
  page: ArrangementPage;
  onPage(page: ArrangementPage | null): void;
  onBusyChange(busy: boolean): void;
}) {
  const people = [
    { id: "player", name: playerDisplayName(controller.snapshot) },
    ...controller.snapshot.villagers.map((row) => ({
      id: row.characterId,
      name: row.name,
      portrait: controller.portraits?.[row.characterId],
    })),
  ];
  const person = people.find((row) => row.id === page.personId);
  const managers = place.accessView?.runnerIds ?? place.accessView?.managerIds ?? [];
  if (page.kind === "runners")
    return (
      <VenueRunners
        key={place.id + controller.snapshot.worldScope + place.accessView?.revision}
        label="Venue managers"
        ids={managers}
        people={people}
        disabled={!place.accessView?.canManage}
        onBusyChange={onBusyChange}
        onBack={() => onPage({ kind: "work" })}
        onSave={(ids) =>
          controller.changeVenueAccess(place.id, {
            action: "venue-policy",
            managerIds: ids,
            operationId: createVillagesClientId(),
            expectedRevision: place.accessView!.revision,
            zoneId: null,
          })
        }
      />
    );
  if (!person)
    return (
      <div className="villages-venue-roster">
        <div className="villages-roster-place">
          <VillageIcon name="pin" /> {place.name}
        </div>
        {page.kind === "work" && (
          <VenueRunnersRow
            label="Venue managers"
            empty="Unassigned"
            ids={managers}
            nameOf={controller.nameOfCharacter}
            disabled={!place.accessView?.canManage}
            onOpen={() => onPage({ kind: "runners" })}
          />
        )}
        <ArrangementRoster place={place} people={people} page={page} onPage={onPage} />
      </div>
    );
  return <ArrangementDetails person={person.id} places={[place]} kind={page.kind} />;
}
