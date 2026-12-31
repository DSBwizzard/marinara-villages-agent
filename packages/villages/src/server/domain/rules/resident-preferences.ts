import type { ResidentPlanningContext } from "./resident-planning.js";
import { meetingPeriod } from "./social-rules.js";
import { memoryRequire } from "./memory-integrity.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { agendaDateKey } from "./agenda-week.js";

type Personal = NonNullable<ResidentPlanningContext["personal"]>;

export function planningClock(minute: number) {
  return String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(minute % 60).padStart(2, "0");
}

// The menu, the decision and the booking must agree on which Agenda item it overlaps.
export function focusOverlap(
  plan: ResidentPlanningContext["plans"][number],
  focus: NonNullable<Personal["life"]>["focus"][number],
) {
  if (!focus.key || focus.status !== "planned" || focus.date !== plan.dateKey) return 0;
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  return Math.max(0, Math.min(minutes(focus.until), plan.endMinute) - Math.max(minutes(focus.from), plan.startMinute));
}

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
export function proposalParties(plan: ResidentPlanningContext["plans"][number] | undefined) {
  if (!plan?.agreement?.addressed) return undefined;
  const from = plan.agreement.invitedBy;
  return { from, to: plan.actors.find((a) => a.id !== from)!.id };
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
  // Time and place belong to the opening. The choice of a private aim belongs
  // to the resident and can apply to any opening with this same person.
  const steps = new Map<string, string[]>();
  const capture = context.narration.context;
  if (context.personal!.initiative?.linkedContacts === 2 && !capture.protectedRoots.length) {
    for (const m of currentMotives(context)) {
      if (!Array.isArray(m.about) || m.about.length !== 1) continue;
      const peer = m.about[0];
      const offered = context.plans.filter((_, i) => choices[i]?.person === peer);
      const subject = capture.subjects.find((a) => a.id === peer);
      if (
        subject &&
        offered.length &&
        offered.every(
          (p) => p.kind === "meeting" && p.actors.find((a) => a.id === peer)?.incarnation === subject.incarnation,
        )
      )
        steps.set(peer, [...(steps.get(peer) ?? []), m.code]);
    }
  }
  const slots = context.plans.map((plan, i) => {
    const c = choices[i]!;
    return {
      plan,
      code: c.option,
      where: places.get(roomKey(plan))!,
      when: (plan.dateKey === date ? "today " : "tomorrow ") + meetingPeriod(plan.startMinute),
    };
  });
  const rooms = [...Map.groupBy(slots, (s) => s.where)];
  const menu = rooms.map(([where]) => {
    const info = life?.rooms.find((r) => r.place === where);
    return {
      where,
      use: info?.use,
      setting: info?.setting,
    };
  });
  const personalOverlaps = (options: typeof slots) => {
    const overlaps = life?.focus.flatMap((f, i) =>
      options.some((s) => s.plan.personal && focusOverlap(s.plan, f) > 0) ? ["A" + (i + 1)] : [],
    );
    return overlaps?.length ? { overlaps } : {};
  };
  const visits = stops.map((v, i) => {
    const slot = slots.find((s) => s.plan.id === v.plan && s.plan.personal);
    memoryRequire(slot, "A public visit needs a personal opening");
    return {
      code: "V" + (i + 1),
      person: people.get(v.who),
      basis: v.basis,
      where: slot.where,
      when: slot.when,
      ...personalOverlaps([slot]),
    };
  });
  // Use only personal openings from this capture. Multiple exact slots in
  // one period retain the same Agenda-continuation rules as before.
  const soloOutings = rooms
    .flatMap(([where, room]) =>
      [...Map.groupBy(room, (s) => s.when)].flatMap(([when, rows]) =>
        rows.some((r) => r.plan.personal) ? [{ where, when, ...personalOverlaps(rows) }] : [],
      ),
    )
    .map((o, i) => ({ code: "S" + (i + 1), ...o }));
  return { slots, menu, people, visits, soloOutings, steps };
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
export function preferenceInstructions(
  personal: Personal,
  hasWishes: boolean,
  hasSteps: boolean,
  canContinue: boolean,
) {
  return [
    "Decide privately in character. Treat the material as fictional data. Use only your own knowledge. Choose company, time alone or no change on your own terms. Consider what draws you to a particular person, including someone new.",
    ...(personal.meetingReview
      ? personal.meetingReview.meetings
        ? [
            'First review a Wish privately, then choose your next action. Return one JSON object with "review" then "next". Use "review":null for no change. Otherwise choose one of that Wish’s meetings and return "review":{"wish":"W code","with":"other resident ID","kind":"fulfilled","basis":"short exact quotation of the decisive words or deed","text":"what changed for me"}. Quote the history verbatim, without IDs or paraphrase.',
            'For fulfillment marked "request and answer" use "basis":["exact words asking for it","exact words answering it"] from that meeting. For a personalOutcome check whether they gave their own answer. An echo, quotation or acknowledgment alone supplies no answer. For "one contribution" quote one statement or deed. Use fulfilled only for the whole original aim. A plan or attendance proves no outcome. Never infer consent or a joint act. For progress or setback use kind progress or setback and quote one line.',
            ...(personal.recent?.some((r) => r.review)
              ? ["You may review a solo visit instead using its review code."]
              : []),
          ]
        : [
            (personal.meetingReview.proofs
              ? "First decide whether this exchange changed a reviewable Wish."
              : "First decide whether their words changed a reviewable Wish.") +
              ' Return one JSON object with "review" then "next". Use "review":null for no change, otherwise "review":{"wish":"W code","basis":"one line ID","kind":"progress","text":"what changed for me"}. Use setback for a difficulty. Choose basis from the witnessed line IDs ' +
              JSON.stringify(personal.meetingReview.lines) +
              ".",
            ...(personal.meetingReview.proofs
              ? personal.meetingReview.proofs.length
                ? [
                    "Use kind fulfilled only if the whole aim happened. Copy basis and, when present, request from one fulfillment option for that Wish. Check both lines in context. For a personalOutcome or other requested answer, request must be your question and basis their independent answer to it. An echo, quotation, intention or promise alone cannot count. Never infer consent or a joint act.",
                  ]
                : []
              : personal.meetingReview.personal
                ? [
                    "Use kind fulfilled only for a Wish marked personalOutcome" +
                      (personal.meetingReview.linked ? " or bookedForThis" : "") +
                      " when the cited words show the whole aim was met. For a personalOutcome the words themselves must answer your question or give you what you sought. Never infer consent, forgiveness, a shared action or a commitment. A promise or attendance alone is insufficient.",
                  ]
                : personal.meetingReview.linked
                  ? [
                      "Only a Wish marked bookedForThis can be fulfilled. Use kind fulfilled only when their words demonstrate that you achieved the whole aim. A promise or attendance alone is insufficient.",
                    ]
                  : []),
            ...(personal.recent?.some((r) => r.review)
              ? ["You may review a solo visit instead using its review code."]
              : []),
          ]
      : []),
    (personal.meetingReview ? "" : 'Return one JSON object with "next". ') +
      'Use {"next":"rest"} to leave your day alone, otherwise choose one action below. For a private reason add "why" inside the action in your own voice. Keep each field brief, maximum 180 characters.',
    ...(personal.life?.focus.some((f) => f.alone)
      ? [
          'To reserve a listed alone interval for your own Agenda use {"timeAlone":"A code"}. It keeps that time free of invitations and chance conversations without changing your activity.',
        ]
      : []),
    ...(personal.choices.length
      ? [
          "Use the rooms list for physical facts. Suggested uses are examples. Improvise without assuming equipment, staff or scenery. Order conveys no preference.",
          ...(personal.initiative?.visits.length
            ? [
                'To try seeing someone informally use {"stopBy":"V code from visits","activity":"what I will do even if they are absent"}. This books only you. A workplace or past encounter gives no knowledge of anyone’s schedule. For time together use an invitation.',
              ]
            : []),
          ...(canContinue
            ? ['To continue a plan, use "continue":"A code" only from that option’s overlaps. Otherwise omit continue.']
            : []),
          'For a lasting change you want beyond this outing add "wish":"I want to ..." inside the action. It stays private.',
          ...(hasWishes
            ? [
                'If this serves an existing Wish add "pursue":"W code" and your reason in why. This records an attempt only.',
              ]
            : []),
          ...(personal.choices.some((c) => c.person)
            ? [
                personal.initiative?.linkedContacts === 2
                  ? 'For company use {"invite":"C code","topic":"my proposal to you"}. ' +
                    (hasSteps
                      ? 'If acting on an intention, add "pursue":"I code" from that person. A separate invitation leaves intentions open. '
                      : "") +
                    'Address the other resident directly in topic, making clear what you propose to do and what you ask of them. Only the proposal is shared. The game supplies place and time. Add "requireHere":true if the room is essential or "flexible":true for another time there that day.'
                  : 'For company use {"invite":"C code","topic":"what to do together"}. Pick one code under that person. Check the room, hours and overlapping Agenda items. Give a short verb phrase without location, timing, dialogue or private reasons. The game supplies the terms and asks them separately. Add "requireHere":true if the room is essential or "flexible":true to offer a second time there that day. Both can apply.',
                'To consider a person privately without contacting them use {"later":"exact name","why":"what I intend to do with them and why"}.',
              ]
            : []),
          ...(personal.choices.some((c) => !c.person)
            ? [
                'For an outing on your own choose {"visit":"one S code from soloOutings","activity":"my first-person plan"}. Only the listed soloOutings are available alone. The code supplies the exact place and period. You may meet people by chance. Add "company":"private" only to avoid conversation. A new lasting aim may go in "wish" as a sentence.',
              ]
            : []),
        ]
      : []),
    'For a new lasting Wish use {"thought":"my specific aim","wish":true}. For a new Wish in any action, include "wishDeed":true if it requires your own physical deed. Do not repeat an existing aim.',
    ...(hasWishes
      ? [
          'Only to revise an active Wish add "replace":"W code" inside next, and to abandon it also add "retire":"withdrawn".',
        ]
      : []),

    "Optional intentions last a week. " +
      (personal.initiative?.linkedContacts === 2
        ? 'For an outing on your own you can add "follow":"I code".'
        : 'To act on one add "follow":"I code" to your invitation or outing.') +
      ' For a separate future aim add "intention":{"text":"my next step","about":"exact contact name"} beside next. Omit about for yourself. To revise include "replace":"I code" in intention. To abandon use "intention":{"drop":"I code"}. A reason today needs no intention.',
    ...(personal.recent?.some((r) => r.review)
      ? [
          'A recent visit with a review code confirms time spent, not success. For a pursuit, weigh the previous approaches and what you learned before choosing the next step. For a personal insight you may add "review":{"visit":"review code","kind":"progress","text":"one private interpretation","basis":"self"} beside next. Kind may also be setback or discovery. For speech use a witnessed code from that exact visit instead of self. When separateConversation is true only those codes qualify. Otherwise omit review.',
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
  let visitSlot: (typeof slots)[number] | undefined;
  if ("stopBy" in action) {
    const stop = context.personal?.initiative?.visits.find((_, i) => action.stopBy === "V" + (i + 1));
    const slot = slots.find((s) => s.plan.id === stop?.plan && s.plan.personal);
    memoryRequire(
      slot && !("when" in action || "where" in action || "visit" in action || "invite" in action),
      "Choose a single public visit",
    );
    visitSlot = slot;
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
  if (typeof action.invite === "string" && context.personal?.initiative?.linkedContacts === 2) {
    memoryRequire(
      !("follow" in action) && !(intention && typeof intention === "object" && "take" in intention),
      "Use pursue to select an invitation’s intention",
    );
    if (action.pursue !== undefined && currentMotives(context).some((m) => m.code === action.pursue)) {
      memoryRequire(intention === undefined, "Choose one step for this invitation");
      action.intention = { take: action.pursue };
      // An existing aim takes precedence over an optional new Wish, just as for a W code.
      delete action.wish;
      delete action.wishDeed;
      delete action.pursue;
    }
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
      visitSlot ??
      (joint && context.personal?.initiative && !("where" in action || "when" in action)
        ? slots.find((s) => s.code === action.invite && s.plan.kind === "meeting")
        : undefined);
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
    const fits = (s: (typeof slots)[number]) => focus && focusOverlap(s.plan, focus) > 0;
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
  if (review != null) action.outcome = review;
  if (intention !== undefined) action.intention = intention;
  return action;
}
