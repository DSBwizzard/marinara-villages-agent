/** Private, read-only DEBUG projection. Never included in player or model snapshots. */
export type PlannerChange = {
  from: string;
  to: string;
  kind: "Warmth" | "Romantic interest";
  before: number;
  after: number;
};
export type PlannerEvent = {
  id: string;
  date: string;
  minute: number;
  title: string;
  kind: "meeting" | "thought" | "letter" | "invitation" | "world" | "quiet" | "relationship" | "plan";
  people: string[];
  lines: { author?: string; text: string }[];
  facts: string[];
  memories: { owner?: string; text: string; kind: string; evidence?: string; rootId?: string; status?: string }[];
  changes: PlannerChange[];
};
export type PlannerWeek = {
  selected: string;
  events: PlannerEvent[];
  residents: { id: string; name: string }[];
  activity?: Record<
    string,
    {
      decisions: number;
      opportunities: number | null;
      sent: number;
      received: number;
      outings: number;
      encounters: number;
      developments: number;
    }
  >;
  complete: boolean;
};

export function plannerDate(date: string, offset: number) {
  const at = new Date(date + "T00:00:00Z");
  at.setUTCDate(at.getUTCDate() + offset);
  return at.toISOString().slice(0, 10);
}
export function plannerMonday(date: string) {
  return plannerDate(date, -((new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7));
}
