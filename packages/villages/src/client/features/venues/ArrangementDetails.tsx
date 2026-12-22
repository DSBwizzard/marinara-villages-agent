import type { VillageVenue } from "../../../shared/contracts/village.js";
import { workTime } from "../../../shared/helpers/venue-work.js";

export function ArrangementDetails({
  places,
  person,
  kind,
}: {
  places: VillageVenue[];
  person: string;
  kind: "home" | "work";
}) {
  if (kind === "home") {
    const home = places.find((place) =>
      person === "player" ? place.occupancy.playerHome : place.residentIds?.includes(person),
    );
    const sleep = home?.destinations?.[person]?.sleep;
    const room = sleep && home?.zones?.find((zone) => zone.id === sleep);
    return (
      <section aria-label="Home">
        <h3>Home</h3>
        <p>{home?.name ?? "No home recorded."}</p>
        {room && <p>Sleeping room: {room.name}</p>}
      </section>
    );
  }
  const employers = places.filter((place) => place.workerIds?.includes(person));
  return (
    <section aria-label="Work">
      <h3>Work</h3>
      {!employers.length && <p>No work recorded.</p>}
      {employers.map((place) => {
        const terms = place.accessView?.work?.find((row) => row.characterId === person);
        const location = place.zones?.find((zone) => zone.id === terms?.zoneId);
        return (
          <div key={place.id}>
            <strong>{place.name}</strong>
            {terms && (
              <>
                <p>
                  {terms.activity}
                  {location ? " in " + location.name : ""}
                </p>
                <p>
                  {terms.days.join(", ")} {workTime(terms.startMinute)}–{workTime(terms.endMinute)}
                </p>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
