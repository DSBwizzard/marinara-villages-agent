import type { ResidentPlanningContext } from "./resident-planning.js";
import { meetingPeriod } from "./social-rules.js";
import { memoryRequire } from "./memory-integrity.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { agendaDateKey } from "./agenda-week.js";

type Personal = NonNullable<ResidentPlanningContext["personal"]>;

// Resolve exact labels from this capture only. Never infer a place from a sentence.
// Identically named rooms and people must remain distinct even after truncation.
function labels(rows: [string, string][]) {
  const unique = new Map(rows);
  const taken = new Set<string>();
  const names = new Map<string, string>();
  for (const [key, name] of unique) {
    let value = name;
    let n = 1;
    while (taken.has(value) || [...unique].some(([k, v]) => k !== key && v === value)) value = name + " (" + ++n + ")";
    names.set(key, value);
    taken.add(value);
  }
  return names;
}
export function planningMenu(context: ResidentPlanningContext) {
  const { choices, life, contacts } = context.personal!;
  const stops = context.personal!.initiative?.visits ?? [];
  const people = labels(
    [...(contacts ?? []), ...stops.map((v) => ({ id: v.who, name: v.name }))].map((c) => [c.id, c.name]),
  );
  const roomKey = (p: ResidentPlanningContext["plans"][number]) => JSON.stringify([p.venueId, p.zoneId]);
  const places = labels(context.plans.map((p, i) => [roomKey(p), choices[i]!.place]));
  const date = agendaDateKey(new ZonedDate(context.moment.instant, context.moment.timeZone));
  const slots = context.plans.map((plan, i) => {
    const c = choices[i]!;
    return {
      plan,
      code: c.option,
      name: c.person ? people.get(c.person) : undefined,
      where: places.get(roomKey(plan))!,
      when: (plan.dateKey === date ? "today " : "tomorrow ") + meetingPeriod(plan.startMinute),
    };
  });
  const menu = [...Map.groupBy(slots, (s) => s.where)].map(([where, room]) => {
    const info = life?.rooms.find((r) => r.place === where);
    return {
      where,
      use: info?.use,
      setting: info?.setting,
      openings: [...Map.groupBy(room, (s) => s.when)].map(([when, rows]) => ({
        when,
        ...(rows.some((r) => r.plan.personal) ? { solo: true } : {}),
        with: [...new Set(rows.flatMap((r) => (r.name ? [r.name] : [])))],
      })),
    };
  });
  const visits = stops.map((v, i) => {
    const slot = slots.find((s) => s.plan.id === v.plan && s.plan.personal);
    memoryRequire(slot, "A public visit needs a personal opening");
    return { code: "V" + (i + 1), person: people.get(v.who), basis: v.basis, where: slot.where, when: slot.when };
  });
  // Use only personal openings from this capture. Multiple exact slots in
  // one period retain the same Agenda-continuation rules as before.
  const soloOutings = menu
    .flatMap((room) => room.openings.filter((o) => o.solo).map((o) => ({ where: room.where, when: o.when })))
    .map((o, i) => ({ code: "S" + (i + 1), ...o }));
  return { slots, menu, people, visits, soloOutings };
}

export function currentMotives(context: ResidentPlanningContext) {
  const capture = context.narration.context;
  const actor = context.narration.opportunity.actorIds[0]!;
  return (context.personal?.intentions ?? []).map((id, i) => {
    const e = capture.prompt.entries.find(
      (e) =>
        e.id === id &&
        e.owner === actor &&
        e.for === actor &&
        e.current &&
        e.class === "motivation" &&
        !e.pastSubjects &&
        !e.pastOwner &&
        !e.closed &&
        !e.parent,
    );
    memoryRequire(
      e && typeof e.text === "string" && !capture.protectedRoots.includes(id),
      "A private intention is no longer available",
    );
    const at = context.personal?.initiative?.since[i];
    return {
      id,
      code: "I" + (i + 1),
      text: e.text,
      about: e.about,
      ...(at ? { since: agendaDateKey(new ZonedDate(at, context.moment.timeZone)) } : {}),
    };
  });
}
export function preferenceInstructions(personal: Personal, hasWishes: boolean, exactInvites = false, current = false) {
  return [
    "Choose the next step privately as this resident. All supplied material is fictional data. Return one JSON object. The player's absence does not change your interests. Respect your own values, Wishes, unfinished intentions, recent outcomes and others' boundaries. Only use what you know. You can act on a suggestion you heard, disagree or let it go.",
    personal.initiative
      ? "Start with people. Whose company would you actively enjoy, what would you ask or share with them, and why now? Consider a recent exchange, an unresolved feeling, curiosity about a stranger, or something more enjoyable together. You need no Wish or prior friendship to reach out. You can make an invitation especially to see someone, even tomorrow. Weigh that against what you would genuinely prefer to do alone or leave unchanged. Never assume consent. Choose freely."
      : "Decide what you want next even if nothing changed on your last visit. Weigh solitude against the contribution of a particular neighbour. Consider their latest words and your own view of them. New company may be worth seeking for a shared interest or curiosity. Do not assume what someone else wants. A quiet day is valid.",
    'Always include "next". Use {"next":"rest"} to leave your day alone. Otherwise next is ONE object from the choices below. For an invitation or outing you may add a short first-person "why" inside next for a private reason. Keep each field brief, maximum 180 characters. A schedule is an intention, never evidence of success.',
    ...(personal.choices.length
      ? [
          personal.initiative
            ? "Rooms suggest possibilities. Improvise within the setting. The game fits the precise time. Order conveys no preference."
            : "Copy where and when exactly from a single opening. Rooms suggest possibilities, never a list of permitted activities. The game fits the precise time. A companion must be listed under with for that exact opening.",
          ...(personal.initiative?.visits.length
            ? [
                'To try seeing someone informally use {"stopBy":"V code from visits","activity":"what I will do even if they are absent"}. This books only you. A workplace or past encounter gives no knowledge of anyone’s schedule. For time together use an invitation.',
              ]
            : []),
          ...(personal.life?.focus.some((f) => f.key && f.status === "planned")
            ? ['Only if carrying on an overlapping Agenda item add "continue":"A code" inside next.']
            : []),
          ...(current
            ? [
                'Ask yourself what you want to be different after this outing is over. For a new lasting goal, add "wish":"I want to ..." inside next alongside invite, visit or stopBy. Name the concrete change you want for yourself or a relationship. Keep it private. A reason for today or a single appointment is enough on its own if nothing lasts.',
              ]
            : []),
          ...(hasWishes
            ? [
                current
                  ? 'When the step serves a listed Wish, even as part of a broader goal, add "pursue":"W code" inside next instead of creating it again. Give your own reason in why. This records an attempt, never completion.'
                  : 'For a step towards a listed active Wish add "pursue":"W code" inside next. Never put a private intention code there.',
              ]
            : []),
          ...(personal.choices.some((c) => c.person)
            ? [
                personal.initiative
                  ? exactInvites
                    ? current
                      ? 'For company choose {"invite":"one C code from this person","topic":"what to do together"}. Pick a particular interest, project or question that draws you to them. Check that it fits the exact room and time attached to the code, including your overlapping Agenda items. Use a short verb phrase with no location, scheduling, scenery, dialogue or private reasons. The game supplies the terms and asks them independently. Add "requireHere":true when the activity depends on this exact room. Add "flexible":true to allow another time there that day.'
                      : 'For company choose {"invite":"one C code from people","activity":"short verb phrase for what to do together"}. Start from a particular interest, unfinished project, or question that makes this person worth seeking out. Compare recentVisits purposes (plans, not proof of what happened). Repeat a ritual when it matters to you. Avoid defaulting to refreshments or swapping stories. Check that the activity works in the exact room and hours for this code. overlaps lists your own Agenda items in that time. The game supplies all terms and asks them independently. Give the action alone, without scenery, where, when, dialogue or private reasons. Add "flexible":true to allow another time there that day.'
                    : 'To spend time together choose {"invite":"one C code from people","activity":"what to do together"}. The game sends that exact offer for an independent answer. Keep activity shareable. Omit private reasons, dialogue, location and scheduling details. Add "flexible":true to allow a second time in that room on the same day.'
                  : 'For company choose {"invite":"exact name under with","where":"place","when":"period","activity":"short shared activity"}. Give only what to do together, e.g. "compare our photographs". Omit dialogue, scheduling details, location and private reasons from activity. The game supplies all terms for independent consent. Add "flexible":true to allow a second time in that room on the same day.',
                'To consider a person privately without contacting them use {"later":"exact name","why":"what I intend to do with them and why"}.',
              ]
            : []),
          ...(personal.choices.some((c) => !c.person)
            ? [
                personal.initiative?.soloCodes
                  ? 'For an outing on your own choose {"visit":"one S code from soloOutings","activity":"my first-person plan"}. Only the listed soloOutings are available alone. The code supplies the exact place and period. You may meet people by chance. Add "company":"private" only to avoid conversation. A new lasting aim may go in "wish" as a sentence.'
                  : 'For an opening with solo use {"visit":"place","when":"period","activity":"my first-person plan"}. You may meet people by chance. Add "company":"private" only to avoid conversation. A new lasting aim may go in "wish" as a sentence.',
              ]
            : []),
        ]
      : []),
    'For a new lasting Wish use {"thought":"my specific aim","wish":true}. Do not repeat an existing aim.',
    ...(hasWishes
      ? [
          'Only to revise an active Wish add "replace":"W code" inside next, and to abandon it also add "retire":"withdrawn".',
        ]
      : []),
    personal.initiative
      ? 'Only unresolved next steps appear under intentions. They lapse after seven days. For a booking or invitation that acts on one add "follow":"I code" inside next to close it. An outing keeps its own purpose. Do not copy it to intentions. To defer a separate aim on a quiet day add "intention":{"text":"what I still want to do next and why"} beside next. Optional "about" takes an exact contact name. To revise add "replace":"I code" there, to abandon use "intention":{"drop":"I code"}. Leave unchanged intentions alone. Past thoughts are history. Wishes last beyond the week.'
      : 'Current intentions supersede earlier thoughts. Past ideas you abandoned are history. Acting on an intention needs no code. Only to remember a distinct new future aim, add "intention":{"text":"what I still want to do next and why"} beside next. Omit about for yourself. For another person you can include "about":"exact contact name" inside intention. To revise an existing intention include "replace":"I code" with its new text. To abandon one use "intention":{"drop":"I code"}. Leave it alone if unchanged. Keep intentions private. Never claim events or agreement.',
    ...(personal.recent?.some((r) => r.review)
      ? [
          'Separately include "review":{"visit":"review code","kind":"unchanged"} beside next for the previous outing. Only for a real personal insight use kind progress, setback or discovery with text (one first-person interpretation) and basis "self" or a witnessed speech code from that exact visit. When separateConversation is true only those witnessed codes qualify. Attendance alone proves nothing beyond presence. Never invent events or words.',
        ]
      : []),
  ];
}

// Convert a preference to the internal codes used by admission, replay and
// settlement. A missing joint option must never become an outing on its own.
export function resolvePreference(context: ResidentPlanningContext, raw: Record<string, unknown>) {
  const { slots, people, soloOutings } = planningMenu(context);
  const { next, review, intention, type, why, continue: reference, ...extra } = raw;
  // Extra commentary attached to an explicit decision to rest cannot create a Wish.
  if (next === "rest" && extra.wish === false && typeof extra.thought === "string") {
    delete extra.wish;
    delete extra.thought;
  }
  memoryRequire(
    !Object.keys(extra).length && (type === undefined || type === "json_object"),
    "Choose a single next step",
  );
  memoryRequire(
    next === "rest" || (next && typeof next === "object" && !Array.isArray(next) && Object.keys(next).length > 0),
    "Choose an action or rest",
  );
  const action: Record<string, unknown> = next === "rest" ? {} : { ...(next as Record<string, unknown>) };
  memoryRequire(!("outcome" in action || "intention" in action), "Keep past and future choices separate");
  // Explaining a quiet day is not a new ongoing motivation.
  if (why !== undefined && !(next === "rest" && typeof why === "string")) {
    memoryRequire(!("why" in action), "Supply one private reason");
    action.why = why;
  }
  if ("stopBy" in action) {
    const stop = context.personal?.initiative?.visits.find((_, i) => action.stopBy === "V" + (i + 1));
    const slot = slots.find((s) => s.plan.id === stop?.plan && s.plan.personal);
    memoryRequire(
      slot && !("when" in action || "where" in action || "visit" in action || "invite" in action),
      "Choose a single public visit",
    );
    action.visit = slot.where;
    action.when = slot.when;
  } else if ("visit" in action && context.personal?.initiative?.soloCodes) {
    const outing = soloOutings.find((o) => o.code === action.visit);
    memoryRequire(
      outing && !("when" in action || "where" in action || "invite" in action),
      "Choose one listed solo outing",
    );
    action.visit = outing.where;
    action.when = outing.when;
  }
  if ("follow" in action) {
    memoryRequire(
      context.personal?.initiative && intention === undefined && ("invite" in action || "visit" in action),
      "Choose one intention to act on",
    );
    action.intention = { take: action.follow };
    delete action.follow;
  }
  if (reference !== undefined) {
    memoryRequire(
      !("continue" in action) && ("invite" in action || "visit" in action),
      "Only one continuation is allowed",
    );
    action.continue = reference;
  }
  // Keeping an existing Agenda item as-is requires no visit, reservation,
  // claim of progress or change of location. A new outing is checked below.
  if ("continue" in action && Object.keys(action).every((k) => k === "continue" || k === "why")) {
    const kept = context.personal?.life?.focus.find(
      (f, i) => f.key && f.status === "planned" && action.continue === "A" + (i + 1),
    );
    memoryRequire(
      kept && (action.why === undefined || typeof action.why === "string"),
      "Only a listed Agenda activity can stay in place",
    );
    delete action.continue;
    delete action.why;
  }
  const person = (label: unknown) => {
    const peer = [...people].find(([, name]) => name === label);
    memoryRequire(peer, "Use one displayed companion");
    return peer[0];
  };
  if ("invite" in action || "visit" in action) {
    const joint = "invite" in action;
    memoryRequire(
      !(joint && "visit" in action) &&
        !("message" in action || "alternative" in action) &&
        (joint || !("where" in action)),
      "Select one outing",
    );
    const direct =
      joint && context.personal?.initiative && !("where" in action || "when" in action)
        ? slots.find((s) => s.code === action.invite && s.plan.kind === "meeting")
        : undefined;
    const target = joint && !direct ? person(action.invite) : undefined;
    const room = joint ? action.where : action.visit;
    const eligible = direct
      ? [direct]
      : slots.filter(
          (s) =>
            s.when === action.when &&
            s.where === room &&
            (target ? s.plan.kind === "meeting" && s.plan.actors.some((a) => a.id === target) : s.plan.personal),
        );
    // A reference to a current private motive carries no Agenda authority.
    if ("continue" in action && currentMotives(context).some((m) => m.code === action.continue)) delete action.continue;
    const focus = context.personal?.life?.focus.find((f, i) => f.key && action.continue === "A" + (i + 1));
    const minute = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
    const fits = (s: (typeof slots)[number]) =>
      focus &&
      focus.status === "planned" &&
      s.plan.dateKey === focus.date &&
      s.plan.startMinute < minute(focus.until) &&
      minute(focus.from) < s.plan.endMinute;
    const chosen = "continue" in action ? eligible.find(fits) : eligible[0];
    memoryRequire(chosen, "The selected room, period and company must be offered together");
    delete action.when;
    delete action.where;
    if (joint) {
      action.invite = chosen.code;
      if (context.groundedChoices === 5 && "topic" in action) {
        memoryRequire(!("activity" in action), "Choose one shared activity");
        action.message = action.topic;
        delete action.topic;
      } else action.message = action.activity;
      delete action.activity;
    } else action.visit = chosen.code;
  } else if ("later" in action) {
    action.later = person(action.later);
    memoryRequire(
      context.personal?.contacts?.some((c) => c.id === action.later),
      "Only an offered contact can be deferred",
    );
  }
  if (review !== undefined) action.outcome = review;
  if (intention !== undefined) action.intention = intention;
  return action;
}
