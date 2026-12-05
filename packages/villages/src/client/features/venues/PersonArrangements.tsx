import type { VillageSnapshot } from "../../../shared/contracts/village.js";
import { ArrangementDetails } from "./ArrangementDetails.js";
export function PersonArrangements({
  person,
  controller,
}: {
  person: string;
  controller: { snapshot: VillageSnapshot };
}) {
  const places = controller.snapshot.settings.venues;
  return (
    <section className="villages-person-arrangements">
      <ArrangementDetails places={places} person={person} kind="home" />
      {person !== "player" && <ArrangementDetails places={places} person={person} kind="work" />}
    </section>
  );
}
