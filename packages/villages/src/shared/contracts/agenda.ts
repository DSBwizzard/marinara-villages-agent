export const AGENDA_WEEK_DAYS = 7;

export type AgendaTime = {
  date: string;
  startMinute: number;
  endMinute: number;
  venueId: string;
  zoneId?: string;
};

export type ScenePlan = { actorId: string; activity: string; time: AgendaTime };
export type ScenePlanningOptions = {
  residents: { id: string; name: string }[];
  places: { id: string; name: string; zones: { id: string; name: string }[] }[];
  today: string;
};

export type AgendaAppointmentOffer = {
  id: string;
  token: string;
  time: AgendaTime;
  activity: string;
  place: string;
};

export type AgendaWeek = {
  disclosures?: { id: string; date: string; startMinute: number; endMinute: number; current?: [number, number][] }[];
  pending?: AgendaAppointmentOffer[];
  confirmed?: (Omit<AgendaAppointmentOffer, "time" | "place"> &
    Partial<Pick<AgendaAppointmentOffer, "time" | "place">>)[];
  visibility: "known" | "shared" | "inspect";
  days: {
    date: string;
    weekday: string;
    personalPlansPending?: true;
    blocks: {
      startMinute: number;
      endMinute: number;
      activity: string;
      label?: string;
      resting?: true;
      place?: string;
      source?: "told" | "agreed";
    }[];
  }[];
};
