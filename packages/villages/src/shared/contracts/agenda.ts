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
  suggestions?: AgendaTime[];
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
  disclosures?: { id: string; date: string; startMinute: number; endMinute: number }[];
  pending?: AgendaAppointmentOffer[];
  confirmed?: (Omit<AgendaAppointmentOffer, "time" | "place"> &
    Partial<Pick<AgendaAppointmentOffer, "time" | "place">>)[];
  visibility: "known" | "inspect";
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

/** A player's visible account. Times are in Village civil time. */
export type PlayerPlan = {
  actorId: string;
  name: string;
  startMinute: number;
  endMinute: number;
  activity: string;
  place?: string;
  venueId?: string;
  source: "agreed" | "told" | "work" | "free" | "invitation" | "cancelled";
  action?: { id: string; token: string };
};
export type PlayerWeek = {
  worldScope: string;
  residents: { id: string; name: string }[];
  days: { date: string; weekday: string; entries: PlayerPlan[] }[];
};
