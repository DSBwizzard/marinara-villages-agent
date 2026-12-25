/** Feature records own agreements; these are their derived claims on an Agenda. */
export type AgendaReservation = {
  id: string;
  source: "social" | "appointment" | "work";
  dateKey: string;
  startMinute: number;
  endMinute: number;
  venueId: string;
  zoneId?: string;
  activity: string;
  continues?: string;
  replaces: "routine" | "flexible" | "hold";
};

/** Absolute instants preserve work across midnight, clock changes and lead changes. */
