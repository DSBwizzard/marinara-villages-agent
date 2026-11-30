import { useEffect, useRef, useState } from "react";
import type {
  RepairBrowseItem,
  RepairField,
  RepairIndex,
  RepairPerson,
  RepairPersonSection,
  RepairRecord,
  RepairRecordPage,
  RepairRequest,
  RepairReview,
  RepairTopic,
  RepairValue,
  RepairWorldSection,
} from "../../../shared/contracts/repair.js";
import { REPAIR_NO_CHANGES, REPAIR_PLAN_STALE, REPAIR_SAVE_UNCERTAIN } from "../../../shared/contracts/repair.js";
import { repairClockMinutes } from "../../../shared/helpers/repair-clock.js";
import { request, messageFrom, VillageApiError } from "../../shared/api.js";
import { requestNotice, type SupportNotice } from "../../shared/support-report.js";
import { createVillagesClientId } from "../../shared/request-id.js";

type Draft = {
  values: Record<string, RepairValue>;
  knowers: string[];
  action: string;
  agendaToken?: string;
  linkedChoices?: Map<string, RepairValue>;
};
type Section = RepairPersonSection | RepairWorldSection;
type RecordTopic = RepairTopic | "all";
type AgendaPick = { index: number | "new"; token?: string };
type View = "hub" | "loading" | "list" | "edit" | "review" | "restored" | "history" | "checkpoints";

class RepairRefreshError extends Error {
  constructor(cause: unknown) {
    super("Couldn’t refresh this page. Try again.", { cause });
  }
}

function sameFieldValue({ key, type, value, multiline }: RepairField, next: RepairValue) {
  if (next === value) return true;
  if (key === "timeZone" && value === "") return next === Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (type === "number") return next !== "" && value !== "" && Number(next) === Number(value);
  if (type === "days") return String(next).split(",").sort().join(",") === String(value).split(",").sort().join(",");
  if (type === "clock") {
    const saved = repairClockMinutes(String(value));
    return saved !== undefined && repairClockMinutes(String(next)) === saved;
  }
  if (key.startsWith("activity:")) return String(next).trim() === String(value).trim();
  return (
    type === "text" &&
    multiline !== false &&
    String(next).replace(/\r\n?/gu, "\n") === String(value).replace(/\r\n?/gu, "\n")
  );
}

export function useRepairController(
  active: boolean,
  onApplied: (kind: RepairReview["kind"]) => Promise<{ title: string; text: string } | null>,
) {
  const [index, setIndex] = useState<RepairIndex | null>(null),
    [topic, setTopic] = useState<RecordTopic>("people"),
    [view, setView] = useState<View>("list");
  const [person, setPerson] = useState<RepairPerson | null>(null),
    [section, setSection] = useState<Section>("memories");
  const [agendaPick, setAgendaPick] = useState<AgendaPick>();
  const [records, setRecords] = useState<RepairRecord[]>([]),
    [creation, setCreation] = useState<RepairRecord | null>(null),
    [selected, setSelected] = useState<RepairRecord | null>(null);
  const [placeDirectory, setPlaceDirectory] = useState<RepairBrowseItem[]>([]),
    [placePath, setPlacePath] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({}),
    [review, setReview] = useState<RepairReview | null>(null);
  const [draftActions, setDraftActions] = useState<Record<string, string>>({});
  const [memoryState, setMemoryState] = useState("remembered");
  const [failure, setFailure] = useState<{
      message: string;
      field?: string;
      noChanges?: boolean;
      report?: SupportNotice;
    }>(),
    [busy, setBusy] = useState(false),
    [saving, setSaving] = useState(false),
    [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0),
    [total, setTotal] = useState(0),
    [checkpointTitle, setCheckpointTitle] = useState("");
  const [restoreAcknowledged, setRestoreAcknowledged] = useState(false),
    [preservedDraft, setPreservedDraft] = useState<{ title: string; text: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [collectionQuery, setCollectionQuery] = useState("");
  const epoch = useRef(0),
    operation = useRef(0),
    world = useRef(""),
    collection = useRef<"list" | "history" | "checkpoints">("list");
  const pending = useRef<RepairRequest | null>(null),
    checkpointRequest = useRef<{ title: string; operationId: string } | null>(null);
  const reviewRef = useRef<Pick<RepairReview, "id" | "token"> | null>(null);
  const applyAttempt = useRef<RepairReview | null>(null);
  const savedRefresh = useRef<((ticket: number) => Promise<void>) | null>(null);
  const abandonReview = () => {
    const retained = reviewRef.current;
    reviewRef.current = null;
    if (retained && applyAttempt.current?.id !== retained.id)
      void request("/repair/cancel", { method: "POST", body: JSON.stringify(retained) }).catch(() => {});
    applyAttempt.current = null;
    pending.current = null;
    setReview(null);
  };
  const recordKey = (id: string, pick: AgendaPick | undefined, who = person) =>
    JSON.stringify([world.current, who?.id ?? "", id, pick?.index]);
  const draftKey = (
    id: string,
    pick: AgendaPick | undefined,
    action = draftActions[recordKey(id, pick)] ?? (pick?.index === "new" ? "add-activity" : "correct"),
    who = person,
  ) => JSON.stringify([recordKey(id, pick, who), action]);
  const editorFields = (record: RepairRecord, pick: AgendaPick | undefined) =>
    record.agendaDay ? record.fields.filter((field) => field.key.endsWith(`:${pick?.index}`)) : record.fields;
  const current = (ticket: number) => epoch.current === ticket;
  const invalidate = () => {
    savedRefresh.current = null;
    abandonReview();
    setAgendaPick(undefined);
    epoch.current++;
    setSelected(null);
    setRecords([]);
    setCreation(null);
    setOffset(0);
    setTotal(0);
    setFailure(undefined);
    setRestoreAcknowledged(false);
    setNotice("");
  };
  const acceptIndex = (result: RepairIndex, ticket: number) => {
    if (!current(ticket)) return;
    const identity = result.identity ?? result.seed;
    if (world.current && world.current !== identity) {
      reviewRef.current = null;
      invalidate();
      setDrafts({});
      setPerson(null);
      setPlaceDirectory([]);
      setPlacePath([]);
      setView("hub");
      setIndex(result);
      checkpointRequest.current = null;
      world.current = identity;
      return;
    }
    world.current = identity;
    setIndex(result);
    setPerson((prior) => (prior ? (result.people.find((entry) => entry.id === prior.id) ?? prior) : null));
  };
  const readIndex = async (historyOffset = 0, checkpointOffset = 0) => {
    const ticket = epoch.current;
    const result = await request<RepairIndex>(
      `/repair?historyOffset=${historyOffset}&checkpointOffset=${checkpointOffset}`,
    );
    acceptIndex(result, ticket);
  };
  useEffect(() => {
    if (!active) return;
    const abort = new AbortController(),
      ticket = epoch.current;
    void request<RepairIndex>("/repair", { signal: abort.signal })
      .then((result) => {
        if (abort.signal.aborted || epoch.current !== ticket) return;
        const identity = result.identity ?? result.seed;
        if (world.current && world.current !== identity) {
          reviewRef.current = null;
          epoch.current++;
          world.current = identity;
          pending.current = null;
          applyAttempt.current = null;
          setDrafts({});
          setSelected(null);
          setReview(null);
          setPerson(null);
          setRecords([]);
          setPlaceDirectory([]);
          setPlacePath([]);
          setCreation(null);
          setView("hub");
          setIndex(result);
          checkpointRequest.current = null;
          savedRefresh.current = null;
          return;
        }
        world.current = identity;
        setIndex(result);
      })
      .catch((cause) => {
        if (!abort.signal.aborted && epoch.current === ticket)
          setFailure({ message: messageFrom(cause, "Could not open REPAIR.") });
      });
    return () => abort.abort();
  }, [active]);
  const act = async (fn: (ticket: number) => Promise<unknown>) => {
    const ticket = epoch.current,
      id = ++operation.current;
    setFailure(undefined);
    setNotice("");
    setBusy(true);
    try {
      await fn(ticket);
    } catch (cause) {
      if (current(ticket)) {
        const message = messageFrom(cause, "Couldn’t complete the repair.");
        const report = requestNotice(cause instanceof RepairRefreshError ? cause.cause : cause, "repair", message);
        if (cause instanceof RepairRefreshError) report.outcome = "saved";
        setFailure({
          message,
          report,
          field: cause instanceof VillageApiError ? /^repair-field:(.+)$/u.exec(cause.code ?? "")?.[1] : undefined,
          noChanges: cause instanceof VillageApiError && cause.code === REPAIR_NO_CHANGES,
        });
      }
    } finally {
      if (operation.current === id) setBusy(false);
    }
  };
  const fetchRecords = async (
    nextTopic: RecordTopic,
    start: number,
    search: string,
    who: RepairPerson | null,
    part: Section,
    ticket: number,
    status = memoryState,
  ) => {
    if (!current(ticket)) return;
    if (nextTopic === "restore" || (nextTopic === "people" && !who)) return;
    const result = await request<RepairRecordPage>(
      `/repair/records?topic=${nextTopic}&offset=${start}&query=${encodeURIComponent(search)}${who ? `&personId=${encodeURIComponent(who.id)}&section=${part}${part === "memories" ? `&memoryState=${status}` : ""}` : nextTopic === "world" ? `&section=${part}` : ""}${nextTopic === "places" ? "&browse=places" : ""}`,
    );
    if (!current(ticket)) return;
    if (nextTopic === "places") setPlaceDirectory(result.directory ?? []);
    setRecords(result.records.filter((row) => !row.creating));
    setCreation(result.creation ?? result.records.find((row) => row.creating) ?? null);
    setOffset(start);
    setTotal(result.total);
    return result;
  };
  const showRecords = async (
    nextTopic: RecordTopic,
    start: number,
    search: string,
    who: RepairPerson | null,
    part: Section,
    ticket: number,
    openId?: string,
  ) => {
    const page = await fetchRecords(nextTopic, start, search, who, part, ticket);
    if (!current(ticket)) return;
    const id =
      openId ??
      (who && part === "home"
        ? (page?.records.find((row) => row.id.startsWith('["home",')) ?? page?.records[0])?.id
        : who && part === "relationships"
          ? (page?.records.find((row) => row.id.startsWith('["relationship",')) ?? page?.records[0])?.id
          : nextTopic === "world" && (part === "setting" || part === "weather")
            ? page?.records[0]?.id
            : undefined);
    if (id) await fetchRecord(id, ticket, undefined, false, who);
    else {
      setSelected(null);
      setAgendaPick(undefined);
      setView(nextTopic === "restore" ? "checkpoints" : "list");
    }
  };
  const load = (nextTopic: RecordTopic = topic, start = 0, search = collectionQuery, openId?: string) => {
    if (applyAttempt.current) return;
    savedRefresh.current = null;
    abandonReview();
    epoch.current++;
    setView("loading");
    return act(async (ticket) => {
      await showRecords(nextTopic, start, search, person, section, ticket, openId);
    });
  };
  const searchRecords = (search: string, start = 0, status = memoryState) => {
    if (applyAttempt.current) return;
    savedRefresh.current = null;
    setCollectionQuery(search);
    setMemoryState(status);
    abandonReview();
    epoch.current++;
    return act((ticket) => fetchRecords(topic, start, search, person, section, ticket, status));
  };
  const chooseTopic = (nextTopic: RecordTopic, search = "", worldPart: RepairWorldSection = "setting") => {
    if (applyAttempt.current) return;
    invalidate();
    setPerson(null);
    setPlaceDirectory([]);
    setPlacePath([]);
    const part = nextTopic === "world" ? worldPart : nextTopic === "restore" ? "snapshots" : "memories";
    setSection(part);
    setQuery(search);
    setCollectionQuery(search);
    setTopic(nextTopic);
    collection.current = nextTopic === "restore" ? "checkpoints" : "list";
    setView("loading");
    return act(async (ticket) => {
      await readIndex();
      await showRecords(nextTopic, 0, search, null, part, ticket);
    });
  };
  const choosePerson = (who: RepairPerson, part: RepairPersonSection = "relationships", openId?: string) => {
    if (applyAttempt.current) return;
    invalidate();
    setPerson(who);
    setTopic("people");
    setSection(part);
    setQuery("");
    setCollectionQuery("");
    collection.current = "list";
    setView("loading");
    return act(async (ticket) => {
      await readIndex();
      await showRecords("people", 0, "", who, part, ticket, openId);
    });
  };
  const chooseSection = (part: Section) => {
    if (applyAttempt.current) return;
    invalidate();
    setSection(part);
    setQuery("");
    setCollectionQuery("");
    setView("loading");
    return act(async (ticket) => {
      await readIndex();
      await showRecords(topic, 0, "", person, part, ticket);
    });
  };
  const showHub = () => {
    if (applyAttempt.current) return;
    invalidate();
    setPerson(null);
    setQuery("");
    collection.current = "list";
    setView("hub");
    void act(() => readIndex());
  };
  const showHistory = () => {
    if (applyAttempt.current) return;
    invalidate();
    setPerson(null);
    collection.current = "history";
    setView("history");
    return act(() => readIndex());
  };
  const fetchRecord = async (
    id: string,
    ticket: number,
    pick: AgendaPick | undefined,
    resetDraft = false,
    who = person,
  ) => {
    if (!current(ticket)) return;
    const record = await request<RepairRecord>(
      `/repair/record?id=${encodeURIComponent(id)}${who ? `&personId=${encodeURIComponent(who.id)}` : ""}`,
    );
    if (pick)
      record.actions = record.actions.filter((action) =>
        pick.index === "new" ? action.id === "add-activity" : action.id !== "add-activity",
      );
    if (!current(ticket)) return;
    if (pick && record.token !== pick.token) {
      await fetchRecords(topic, 0, "", person, section, ticket);
      if (current(ticket)) {
        setSelected(null);
        setAgendaPick(undefined);
        setView("list");
      }
      throw new Error("This date changed. Select the activity again.");
    }
    setSelected(record);
    setAgendaPick(pick);
    setView(pick ? "list" : "edit");
    const rememberedAction = draftActions[recordKey(id, pick, who)];
    const action =
        pick?.index === "new"
          ? "add-activity"
          : record.actions.some((option) => option.id === rememberedAction && option.id !== "add-activity")
            ? rememberedAction!
            : (record.actions[0]?.id ?? ""),
      key = draftKey(id, pick, action, who),
      focus = record.people?.find((p) => p.id === who?.id),
      values = Object.fromEntries(editorFields(record, pick).map((f) => [f.key, f.value]));
    if (record.id === '["snapshot-schedule"]' && !values.timeZone)
      values.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    setDraftActions((prior) => ({ ...prior, [recordKey(id, pick, who)]: action }));
    setDrafts((prior) =>
      prior[key] && !resetDraft
        ? prior
        : {
            ...prior,
            [key]: {
              values,
              knowers: focus ? [focus.id] : (record.people?.slice(0, 1).map((p) => p.id) ?? []),
              action,
              ...(record.agendaDay ? { agendaToken: record.token } : {}),
            },
          },
    );
  };
  const closeAgendaEditor = () => {
    if (applyAttempt.current) return;
    abandonReview();
    epoch.current++;
    setSelected(null);
    setAgendaPick(undefined);
    setFailure(undefined);
  };
  const open = (id: string, pick?: AgendaPick) => {
    if (applyAttempt.current) return;
    savedRefresh.current = null;
    abandonReview();
    epoch.current++;
    return act((ticket) => fetchRecord(id, ticket, pick));
  };
  const draft = selected ? drafts[draftKey(selected.id, agendaPick)] : undefined;
  const fields = selected ? editorFields(selected, agendaPick) : [];
  const relationship = selected?.id.startsWith('["relationship",');
  const invalidScore =
    relationship &&
    fields.some(({ key, value, type, min, max }) => {
      if (type !== "number") return false;
      const next = draft?.values[key] ?? value;
      const score = Number(next);
      return next === "" || !Number.isInteger(score) || score < (min ?? -Infinity) || score > (max ?? Infinity);
    });
  const isSchedule = selected?.id === '["snapshot-schedule"]';
  const activeFields = fields.filter(({ key }) => {
    if (isSchedule && key !== "frequency") {
      if (draft?.values.frequency === "off") return false;
      if (key === "weekday" && draft?.values.frequency !== "weekly") return false;
    }
    const target = /^target:\d+:/u.exec(key)?.[0];
    if (draft?.values.scope === "village" && (key === "venueId" || key === "zoneId" || target)) return false;
    if (target && key !== target + "keep" && draft?.values[target + "keep"] === false) return false;
    return true;
  });
  const changedValues = Object.fromEntries(
    activeFields.flatMap((field) => {
      const next = draft?.values[field.key] ?? field.value;
      return sameFieldValue(field, next) ? [] : [[field.key, next] as const];
    }),
  );
  const hasFieldChanges = Object.keys(changedValues).length > 0;
  const savedText = fields.find((field) => field.key === "text")?.value;
  const canReview = Boolean(
    selected &&
    draft?.action &&
    !invalidScore &&
    (draft.action !== "teach" ||
      (draft.knowers.length === 1 && selected.recipients?.some((person) => person.id === draft.knowers[0]))) &&
    !failure?.noChanges &&
    (selected.topic === "memories" &&
    draft.action === "correct" &&
    !selected.creating &&
    selected.people?.some((p) => p.text !== undefined)
      ? hasFieldChanges ||
        selected.people.some(
          (person) =>
            draft.knowers.includes(person.id) &&
            (person.forgotten || (person.text ?? savedText) !== (changedValues.text ?? savedText)),
        )
      : draft.action === "correct" || draft.action === "add-activity" || selected.creating
        ? hasFieldChanges
        : true),
  );
  const update = (change: Partial<Draft>) => {
    if (!selected) return;
    const action = change.action ?? draft?.action ?? selected.actions[0]?.id ?? "";
    const key = draftKey(selected.id, agendaPick, action);
    if (change.action) setDraftActions((prior) => ({ ...prior, [recordKey(selected.id, agendaPick)]: action }));
    setDrafts((prior) => ({
      ...prior,
      [key]: {
        ...(prior[key] ?? {
          values: Object.fromEntries(fields.map((field) => [field.key, field.value])),
          knowers: selected.people?.some((member) => member.id === person?.id)
            ? [person!.id]
            : (selected.people?.slice(0, 1).map((member) => member.id) ?? []),
          action,
        }),
        ...change,
      },
    }));
    abandonReview();
    epoch.current++;
    setFailure(undefined);
    setNotice("");
  };
  const setField = (field: RepairField, value: RepairValue) => {
    if (!selected || !draft) return;
    if (field.key === "timeZone" && value === "") value = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const prior = draft.values[field.key] ?? field.value;
    if (prior === value) return;
    const values = { ...draft.values, [field.key]: value };
    const agendaZone = selected.agendaDay && field.key.startsWith("venue:") ? "zone:" + field.key.slice(6) : undefined;
    const linked = fields.filter((child) => child.dependsOn === field.key || child.key === agendaZone);
    if (!linked.length) {
      update({ values });
      return;
    }
    const linkedChoices = new Map(draft.linkedChoices);
    for (const child of linked) {
      linkedChoices.set(JSON.stringify([child.key, prior]), draft.values[child.key] ?? child.value);
      values[child.key] =
        linkedChoices.get(JSON.stringify([child.key, value])) ?? (value === field.value ? child.value : "");
    }
    update({ values, linkedChoices });
  };
  const save = () => {
    if (!selected || !draft || !canReview || busy || applyAttempt.current) return;
    return act(async (ticket) => {
      const memoryStatusOnly = selected.topic === "memories" && ["forget", "remember"].includes(draft.action);
      const values = Object.fromEntries(
        (memoryStatusOnly ? selected.fields : fields).map((field) => [field.key, field.value]),
      );
      if (!memoryStatusOnly) Object.assign(values, changedValues);
      if (isSchedule && !values.timeZone) values.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      pending.current ??= {
        operationId: createVillagesClientId(),
        recordId: selected.id,
        action: draft.action,
        knowers: draft.knowers,
        values,
        expectedRecord: draft.agendaToken ?? selected.token ?? "",
        ...(person ? { personId: person.id } : {}),
      };
      const result = await request<RepairReview>("/repair/review", {
        method: "POST",
        body: JSON.stringify(pending.current),
      });
      if (!current(ticket)) {
        void request("/repair/cancel", {
          method: "POST",
          body: JSON.stringify({ id: result.id, token: result.token }),
        }).catch(() => {});
        return;
      }
      reviewRef.current = { id: result.id, token: result.token };
      if (result.confirmation === null) {
        await applyReview(result, ticket);
        return;
      }
      setReview(result);
      setRestoreAcknowledged(false);
      setView("review");
    });
  };
  const applyReview = async (review: RepairReview, ticket: number) => {
    if (!current(ticket)) return;
    setSaving(true);
    const retry = applyAttempt.current?.id === review.id;
    applyAttempt.current = review;
    try {
      try {
        await request("/repair/apply", {
          method: "POST",
          body: JSON.stringify({ id: review.id, token: review.token }),
        });
      } catch (cause) {
        if (
          cause instanceof VillageApiError &&
          cause.status >= 400 &&
          cause.status < 500 &&
          cause.code !== REPAIR_SAVE_UNCERTAIN &&
          (!retry || cause.status === 404 || cause.code === REPAIR_PLAN_STALE)
        ) {
          applyAttempt.current = null;
          if (
            current(ticket) &&
            review.kind === "repair" &&
            (cause.status === 404 || cause.code === REPAIR_PLAN_STALE)
          ) {
            abandonReview();
            setView(selected && !agendaPick ? "edit" : collection.current);
          }
        } else if (current(ticket)) {
          setReview(review);
          setView("review");
        }
        throw cause;
      }
      applyAttempt.current = null;
      if (!current(ticket)) return;
      reviewRef.current = null;
      if (selected && review.kind === "repair") {
        const key = draftKey(selected.id, agendaPick);
        setDrafts((prior) => {
          const next = { ...prior };
          delete next[key];
          return next;
        });
      }
      pending.current = null;
      if (review.kind !== "restore") {
        setReview(null);
        setSelected(null);
        setAgendaPick(undefined);
        setView("loading");
      }
      const refresh = async (refreshTicket: number) => {
        try {
          await readIndex();
          if (!current(refreshTicket)) return;
          const kept = await onApplied(review.kind);
          if (!current(refreshTicket)) return;
          if (kept) setPreservedDraft(kept);
          if (review.kind === "restore") setView("restored");
          else {
            const page = await fetchRecords(topic, offset, collectionQuery, person, section, refreshTicket);
            if (!current(refreshTicket)) return;
            const contains = (rows: RepairBrowseItem[]): boolean =>
              rows.some((row) => row.id === selected?.id || contains(row.children ?? []));
            if (
              selected &&
              !selected.creating &&
              !selected.agendaDay &&
              (page?.records.some((row) => row.id === selected.id) || contains(page?.directory ?? []))
            )
              await fetchRecord(selected.id, refreshTicket, undefined, true);
            else if (person && section === "home")
              await showRecords(topic, offset, collectionQuery, person, section, refreshTicket);
            else setView(collection.current);
            if (current(refreshTicket)) {
              savedRefresh.current = null;
              setNotice("Saved");
            }
          }
        } catch (cause) {
          if (review.kind !== "restore") throw new RepairRefreshError(cause);
          throw cause;
        }
      };
      if (review.kind !== "restore") savedRefresh.current = refresh;
      await refresh(ticket);
    } finally {
      setSaving(false);
    }
  };
  const apply = () => {
    const plan = applyAttempt.current ?? review;
    if (plan && !saving && !busy) return act((ticket) => applyReview(plan, ticket));
  };
  const undo = (id: string) => {
    invalidate();
    setView("history");
    return act(async (ticket) => {
      const result = await request<RepairReview>("/repair/undo", {
        method: "POST",
        body: JSON.stringify({ id, operationId: createVillagesClientId() }),
      });
      if (!current(ticket)) return;
      reviewRef.current = { id: result.id, token: result.token };
      setReview(result);
      setView("review");
    });
  };
  const restore = (id: string) => {
    invalidate();
    setView("checkpoints");
    return act(async (ticket) => {
      const result = await request<RepairReview>("/repair/restore", {
        method: "POST",
        body: JSON.stringify({ id, operationId: createVillagesClientId() }),
      });
      if (!current(ticket)) return;
      reviewRef.current = { id: result.id, token: result.token };
      setReview(result);
      setView("review");
    });
  };
  const saveCheckpoint = () =>
    act(async (ticket) => {
      setSaving(true);
      try {
        if (checkpointRequest.current?.title !== checkpointTitle)
          checkpointRequest.current = { title: checkpointTitle, operationId: createVillagesClientId() };
        await request("/repair/checkpoints", { method: "POST", body: JSON.stringify(checkpointRequest.current) });
        if (!current(ticket)) return;
        checkpointRequest.current = null;
        setCheckpointTitle("");
        await readIndex();
      } finally {
        setSaving(false);
      }
    });
  const deleteCheckpoint = (id: string, token: string) =>
    act(async (ticket) => {
      await request("/repair/checkpoints", { method: "DELETE", body: JSON.stringify({ id, token }) });
      if (current(ticket)) await readIndex(index?.historyOffset ?? 0);
    });
  const discard = () => {
    if (!selected) return;
    const key = draftKey(selected.id, agendaPick);
    abandonReview();
    epoch.current++;
    setDrafts((prior) => ({
      ...prior,
      [key]: {
        values: Object.fromEntries(editorFields(selected, agendaPick).map((field) => [field.key, field.value])),
        knowers: selected.people?.some((entry) => entry.id === person?.id)
          ? [person!.id]
          : (selected.people?.slice(0, 1).map((entry) => entry.id) ?? []),
        action: draft?.action ?? (agendaPick?.index === "new" ? "add-activity" : (selected.actions[0]?.id ?? "")),
        ...(selected.agendaDay ? { agendaToken: selected.token } : {}),
      },
    }));
    setFailure(undefined);
    setNotice("");
  };
  const selectionEpoch = epoch.current;
  return {
    index,
    topic,
    view,
    person,
    section,
    collection: collection.current,
    records,
    placeDirectory,
    placePath,
    setPlacePath,
    creation,
    selected,
    editorFields: activeFields,
    draft,
    review,
    canReview,
    error: failure?.noChanges ? "" : (failure?.message ?? ""),
    errorReport: failure?.noChanges ? undefined : failure?.report,
    errorField: failure?.field,
    busy,
    saving,
    retryingSave: !!applyAttempt.current && !saving,
    query,
    setQuery,
    offset,
    total,
    checkpointTitle,
    setCheckpointTitle,
    restoreAcknowledged,
    preservedDraft,
    notice,
    retrySavedRefresh: savedRefresh.current
      ? () => {
          const retry = savedRefresh.current;
          return retry ? act(retry) : Promise.resolve();
        }
      : undefined,
    setRestoreAcknowledged,
    load,
    searchRecords,
    chooseTopic,
    choosePerson,
    chooseSection,
    showHub,
    showHistory,
    open,
    refreshSelected: () =>
      selected && current(selectionEpoch)
        ? act((ticket) => fetchRecord(selected.id, ticket, agendaPick, true))
        : Promise.resolve(),
    closeAgendaEditor,
    setField,
    update,
    discard,
    save,
    apply,
    undo,
    restore,
    saveCheckpoint,
    deleteCheckpoint,
    readIndex,
    backFromReview: () => {
      if (applyAttempt.current) return;
      abandonReview();
      epoch.current++;
      setView(selected && !agendaPick ? "edit" : collection.current);
    },
    leave: () => {
      if (applyAttempt.current) return;
      epoch.current++;
      if (reviewRef.current) {
        abandonReview();
        setView(selected && !agendaPick ? "edit" : collection.current);
      }
    },
    historyPage: (start: number) => {
      epoch.current++;
      return act(() => readIndex(start, index?.checkpointOffset ?? 0));
    },
    checkpointPage: (start: number) => {
      epoch.current++;
      return act(() => readIndex(index?.historyOffset ?? 0, start));
    },
  };
}
export type RepairController = ReturnType<typeof useRepairController>;
