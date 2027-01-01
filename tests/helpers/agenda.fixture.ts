import type { VillageAgenda } from "../../packages/villages/src/server/domain/models/world.js";
import { completeAgendaWeek, workingAgendaWeek } from "../../packages/villages/src/server/domain/rules/agenda-week.js";
import { routineProfileFromWeek } from "../../packages/villages/src/server/domain/rules/owned-routine.js";
import { VILLAGE_WEEKDAYS } from "../../packages/villages/src/server/domain/rules/village-clock.js";

export function starterAgendaReply(label = "Starter activity", place: number | string = 0) {
  return {
    rest: [{ kind: "sleep", startMinute: 1320, endMinute: 480 }],
    starterDays: Array.from({ length: 7 }, (_, day) =>
      Array.from({ length: 8 }, (_, slot) => [`${label} ${day + 1}/${slot + 1}`, place]),
    ),
  };
}

export function personalStarterReply(label = "Starter activity", place: number | string = 0) {
  return {
    setup: { routine: "Ordinary varied days", rest: starterAgendaReply().rest },
    activities: Array.from({ length: 18 }, (_, i) => ({
      label: label + " " + (i + 1),
      place,
      rhythm: i < 3 ? "habit" : "sometimes",
    })),
  };
}

export function keyedStarterReply(
  request: { residents: { days: ([string, string, number] | [string, number])[] }[] },
  label = "Starter activity",
  place: number | string = 0,
) {
  return {
    setup: { routine: "Ordinary varied days", rest: starterAgendaReply().rest },
    plans: Object.fromEntries(
      request.residents.flatMap(({ days }) =>
        days.map((entry, day) => [
          entry[0],
          Array.from({ length: entry.length === 2 ? entry[1] : entry[2] }, (_, slot) => [
            `${label} ${day + 1}/${slot + 1}`,
            place,
          ]),
        ]),
      ),
    ),
  };
}

export function keyedFoundingSetup<T>(request: { residents: { setup?: { id: string } }[] }, setup: T) {
  return Object.fromEntries(
    request.residents.flatMap((resident) => (resident.setup ? [[resident.setup.id, setup]] : [])),
  );
}

export function agendaFixture(value: Partial<VillageAgenda> = {}): VillageAgenda {
  const week = completeAgendaWeek(
    value.week ?? Object.fromEntries(VILLAGE_WEEKDAYS.map((day) => [day, value.day ?? []])),
    workingAgendaWeek(),
  );
  return {
    routineSummary: "",
    day: week.Monday!,
    generatedAt: "",
    ...value,
    week,
    routineProfile: value.routineProfile ?? routineProfileFromWeek(week),
  };
}
