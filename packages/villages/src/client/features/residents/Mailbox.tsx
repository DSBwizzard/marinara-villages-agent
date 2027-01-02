import { ScenePlanning } from "./ScenePlanning.js";
import { MeetingCard, clockText } from "./AgendaPaper.js";
import { ModalDialog } from "../../shared/ModalDialog.js";
import type { ScenePlan } from "../../../shared/contracts/agenda.js";
import { PlayerAgenda } from "./PlayerAgenda.js";
import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { useVillageActivity } from "../../shared/activity.js";
import { useAgendaWaiting } from "../../shared/agenda-access.js";
import { requestNotice, type SupportNotice } from "../../shared/support-report.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MailboxMutation, MailboxView, PersonalLetter } from "../../../shared/contracts/mailbox.js";
import type { VillageSnapshot } from "../../../shared/contracts/village.js";
import { invalidatesRead, request, VillageApiError, VILLAGE_ACCESS_DENIED } from "../../shared/api.js";
import type { Keepsake } from "../../../shared/contracts/mailbox.js";
import { KeepsakeCard } from "./KeepsakeCard.js";
import { createVillagesClientId } from "../../shared/request-id.js";
import { useLetterFont, letterFontFamily } from "../../shared/letter-font-css.js";
import { PagingArrow } from "../../shared/PagingArrow.js";
import { StorybookHeading } from "../../shared/StorybookHeading.js";
import type { PortraitMap } from "../../shared/types.js";
import { AvatarFace } from "./ResidentPanels.js";
import { SignatureArt } from "./villages-signature.js";

// A server cursor can contain fifty letters. Page that batch locally on narrow screens.
// Keep recovery actions in their own scrollable list and leave server cursors untouched.
function useLetterList(query: string, letters: MailboxView["letters"], recovery: boolean) {
  const rows = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(0);
  const [anchor, setAnchor] = useState({ query, index: 0 });
  useLayoutEffect(() => {
    const list = rows.current;
    const desk =
      list?.closest(".marinara-capability-villages-desk-container") ?? list?.closest(".villages-mailbox-dialog");
    if (!desk || !list || recovery) return;
    const measure = () => {
      if (!list.clientHeight) return;
      const row = list.querySelector(".villages-letter-row");
      const height = row?.getBoundingClientRect().height ?? 0;
      if (height) setSize(desk.clientWidth <= 704 ? Math.max(1, Math.floor((list.clientHeight - 56) / height)) : 0);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    observer.observe(desk);
    measure();
    return () => observer.disconnect();
  }, [recovery, letters.length]);

  const perPage = (!recovery && size) || Math.max(1, letters.length);
  const pages = Math.ceil(letters.length / perPage);
  const index = anchor.query === query ? Math.min(anchor.index, Math.max(0, letters.length - 1)) : 0;
  const current = Math.floor(index / perPage);
  const jump = (delta: number) => setAnchor({ query, index: (current + delta) * perPage });
  return {
    rows,
    shown: letters.slice(current * perPage, (current + 1) * perPage),
    pager: pages > 1 && (
      <nav className="villages-mail-pages" aria-label="Letter list pages">
        <button type="button" aria-label="Previous page" disabled={!current} onClick={() => jump(-1)}>
          <PagingArrow previous />
        </button>
        <span aria-live="polite">
          {current + 1} / {pages}
        </span>
        <button type="button" aria-label="Next page" disabled={current + 1 === pages} onClick={() => jump(1)}>
          <PagingArrow />
        </button>
      </nav>
    ),
  };
}

type Selection = { threadId: string; messageId: string; token: string } | null;

function LetterPages({
  text,
  fontId,
  simpleText,
  fontRevision,
  sender,
  portrait,
  portraitName,
  page,
  setPage,
}: {
  text: string;
  fontId?: string;
  simpleText: boolean;
  fontRevision: number;
  sender?: VillageSnapshot["villagers"][number];
  portrait?: PortraitMap[string];
  portraitName?: string;
  page: number;
  setPage: React.Dispatch<React.SetStateAction<number>>;
}) {
  const paper = useRef<HTMLDivElement>(null);
  const navigation = useRef<HTMLDivElement>(null);
  const dimensions = useRef<{ width: number; height: number } | null>(null);
  const [pages, setPages] = useState(1);
  const [keepEnding, setKeepEnding] = useState(false);
  const [imageRevision, setImageRevision] = useState(0);
  const lastWords = /(?:\S+\s+){0,2}\S+\s*$/u.exec(text)?.[0].trimEnd() ?? "";
  const endingCharacters = Array.from(lastWords);
  const ending = endingCharacters.length > 64 ? endingCharacters.slice(-32).join("") : lastWords;
  const splitAt = text.trimEnd().length - ending.length;
  useLayoutEffect(() => {
    const node = paper.current;
    if (!node) return;
    const measure = () => {
      const width = node.getBoundingClientRect().width;
      if (!width || !node.clientHeight) return;
      // Pagination changes the paper height without resizing its container.
      const height = node.parentElement?.clientHeight ?? node.clientHeight;
      const previousSize = dimensions.current;
      dimensions.current = { width, height };
      if (keepEnding && previousSize && (previousSize.width !== width || previousSize.height !== height)) {
        setKeepEnding(false);
        return;
      }
      const controls = navigation.current;
      if (controls && controls.style.display !== "none") {
        const previousDisplay = controls.style.display;
        controls.style.display = "none";
        const fitsWithoutControls = node.scrollWidth - 3 <= width;
        controls.style.display = previousDisplay;
        if (fitsWithoutControls) {
          setPages(1);
          setPage(0);
          node.scrollLeft = 0;
          return;
        }
      }
      if (!keepEnding && sender && ending) {
        const body = node.querySelector(".villages-letter-text")?.firstChild;
        const signature = node.querySelector(".villages-letter-signature");
        if (body && signature) {
          const range = document.createRange();
          const end = text.trimEnd().length;
          range.setStart(body, end - 1);
          range.setEnd(body, end);
          const origin = node.getBoundingClientRect().left;
          const textPage = Math.floor((range.getBoundingClientRect().left - origin + node.scrollLeft + 1) / width);
          const signaturePage = Math.floor(
            (signature.getBoundingClientRect().left - origin + node.scrollLeft + 1) / width,
          );
          if (signaturePage > textPage) {
            setKeepEnding(true);
            return;
          }
        }
      }
      // Rounding and the signature flourish can extend a pixel beyond the last column.
      const count = Math.max(1, Math.ceil((node.scrollWidth - 3) / width));
      setPages(count);
      const current = Math.min(page, count - 1);
      if (current !== page) setPage(current);
      node.scrollLeft = current * width;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, simpleText, fontId, fontRevision, imageRevision, page, keepEnding, sender, ending, setPage]);
  const hand = !simpleText ? sender?.signatureFallback : undefined;
  const style = {
    fontFamily: fontId ? letterFontFamily(fontId) : simpleText ? "system-ui, sans-serif" : undefined,
    fontStyle: hand ? `oblique ${Math.max(-3, Math.min(3, -hand.slant))}deg` : undefined,
    letterSpacing: hand ? `${Math.max(-0.2, Math.min(0.3, hand.spacing))}px` : undefined,
  };
  const signature = sender ? (
    <div className="villages-letter-signature">
      <SignatureArt name={sender.name} signature={sender.signatureFallback} saved={sender.signature} ink />
    </div>
  ) : null;
  return (
    <>
      <div className="villages-letter-pages" ref={paper} onLoad={() => setImageRevision((value) => value + 1)}>
        {portraitName ? (
          <AvatarFace
            portrait={portrait}
            name={portraitName}
            className="villages-letter-face villages-letter-portrait"
          />
        ) : null}
        <p className="villages-letter-text" style={style}>
          {keepEnding ? text.slice(0, splitAt) : text}
        </p>
        {keepEnding ? (
          <div className="villages-letter-ending">
            <p className="villages-letter-text" style={style}>
              {text.slice(splitAt)}
            </p>
            {signature}
          </div>
        ) : (
          signature
        )}
      </div>
      <div
        ref={navigation}
        className="villages-letter-pagination"
        aria-label="Letter pages"
        style={{ display: pages > 1 ? "flex" : "none" }}
      >
        <button
          type="button"
          disabled={page === 0}
          onClick={() => setPage((current) => current - 1)}
          aria-label="Previous page"
        >
          ‹
        </button>
        <span aria-live="polite">
          {page + 1} / {pages}
        </span>
        <button
          type="button"
          disabled={page >= pages - 1}
          onClick={() => setPage((current) => current + 1)}
          aria-label="Next page"
        >
          ›
        </button>
      </div>
    </>
  );
}

function deliveryLabel(message: PersonalLetter["message"] | MailboxView["letters"][number]["message"]) {
  if (message.withheld) return "Unavailable";
  if (message.retryAvailable) return "Saved, needs attention";
  if (message.status === "delivered") {
    if (message.replyStatus === "unavailable") return "Delivered, reply unavailable";
    if (message.replyStatus === "received") return "Delivered, reply received";
    return message.replyStatus === "none" ? "Delivered, no reply" : "Delivered";
  }
  if (message.status === "undeliverable") return "Undeliverable";
  if (message.status === "cancelled") return "Cancelled";
  return "Saved, sending";
}

export function Mailbox({
  open,
  snapshot,
  onClose,
  initialResidentId = "",
  portraits,
}: {
  open: boolean;
  snapshot: VillageSnapshot;
  onClose(): void;
  initialResidentId?: string;
  portraits: PortraitMap;
}) {
  const [simpleText, setSimpleText] = useState(() => {
    try {
      return localStorage.getItem("villages-letter-simple") === "true";
    } catch {
      return false;
    }
  });
  const [loadedView, setView] = useState<(MailboxView & { queryKey: string }) | null>(null);
  const [folder, setFolder] = useState<"inbox" | "sent">("inbox");
  const [agenda, setAgenda] = useState(false);
  const [planner, setPlanner] = useState("");
  const [confirmedLetter, setConfirmedLetter] = useState("");
  const [meetingToken, showMeeting] = useState("");
  const [stopToken, askStop] = useState("");
  const [proposals, setProposals] = useState<Record<string, { plan: ScenePlan; label: string } | undefined>>({});
  const [pending, setPending] = useState("");
  const [journal, setJournal] = useState(false);
  const [gifts, setGifts] = useState<Keepsake[]>([]);
  const [giftId, setGiftId] = useState("");
  const [selection, setSelection] = useState<Selection>(null);
  const currentSelection = useRef(selection);
  currentSelection.current = selection;
  const [loadedLetter, setLoadedLetter] = useState<PersonalLetter | null>(null);
  const [letterPage, setLetterPage] = useState(0);
  const [cursors, setCursors] = useState<string[]>([]);
  const [recoveryCursors, setRecoveryCursors] = useState<string[]>([]);
  const [composing, setComposing] = useState(false);
  const [recipient, setRecipient] = useState("");
  const [visitRequests, setVisitRequests] = useState<Record<string, "invite" | "space" | "">>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | SupportNotice>("");
  const [loadError, setLoadError] = useState("");
  const [readError, setReadError] = useState("");
  const [readAttempt, setReadAttempt] = useState(0);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const closeButton = useRef<HTMLButtonElement>(null);
  const uiEpoch = useRef(0);
  const navigationEpoch = useRef(0);
  const indexLane = useRef(0);
  const detailLane = useRef(0);
  const retryIdentity = useRef<Record<string, string>>({});
  const sendIdentities = useRef(new Map<string, string>());
  const scope = snapshot?.worldScope ?? "";
  useEffect(() => {
    if (!open || !journal || !scope) return;
    const abort = new AbortController();
    setGifts([]);
    void request<{ keepsakes: Keepsake[] }>(`/keepsakes?scope=${scope}`, { signal: abort.signal }).then(
      (result) => {
        if (!abort.signal.aborted) setGifts(result.keepsakes);
      },
      (cause) => {
        if (!abort.signal.aborted) setError(String(cause.message ?? cause));
      },
    );
    return () => abort.abort();
  }, [open, journal, scope]);
  const cursor = cursors.at(-1) ?? "";
  const recoveryCursor = recoveryCursors.at(-1) ?? "";
  const queryKey = JSON.stringify([scope, folder, cursor, recoveryCursor]);
  useLayoutEffect(() => {
    const denied = (event: Event) => {
      uiEpoch.current++;
      navigationEpoch.current++;
      indexLane.current++;
      detailLane.current++;
      setView(null);
      setLoadedLetter(null);
      setLetterPage(0);
      setSelection(null);
      setBusy(false);
      setLoadError(event instanceof CustomEvent && typeof event.detail === "string" ? event.detail : "Access denied.");
    };
    window.addEventListener(VILLAGE_ACCESS_DENIED, denied);
    return () => window.removeEventListener(VILLAGE_ACCESS_DENIED, denied);
  }, []);
  const currentQuery = useRef(queryKey);
  currentQuery.current = queryKey;
  useEffect(() => {
    if (!open) return;
    const root = closeButton.current?.getRootNode();
    const opener = root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    closeButton.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);
  useLayoutEffect(() => {
    uiEpoch.current++;
    navigationEpoch.current++;
    setBusy(false);
    setPlanner("");
    showMeeting("");
    askStop("");
    setPending("");
  }, [open, scope]);
  useLayoutEffect(() => {
    uiEpoch.current++;
    navigationEpoch.current++;
    setView(null);
    setLoadedLetter(null);
    setLetterPage(0);
    setSelection(null);
    setCursors([]);
    setRecoveryCursors([]);
    setBusy(false);
    setError("");
    setReadError("");
    setFolder("inbox");
    setRecipient("");
    setComposing(false);
  }, [scope]);
  useLayoutEffect(() => {
    if (!open || !initialResidentId) return;
    navigationEpoch.current++;
    setRecipient(initialResidentId);
    setComposing(true);
  }, [open, initialResidentId]);
  const choose = useCallback((next: Selection) => {
    const selection = currentSelection.current;
    if (
      next?.threadId !== selection?.threadId ||
      next?.messageId !== selection?.messageId ||
      next?.token !== selection?.token
    )
      setLetterPage(0);
    navigationEpoch.current++;
    setError("");
    setReadError("");
    showMeeting("");
    askStop("");
    setPending("");
    setSelection(next);
    setLoadedLetter(null);
  }, []);
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      if (currentQuery.current !== queryKey) return;
      const epoch = uiEpoch.current,
        lane = ++indexLane.current;
      const query = new URLSearchParams({ scope, folder });
      if (cursor) query.set("cursor", cursor);
      if (recoveryCursor) query.set("recoveryCursor", recoveryCursor);
      const next = await request<MailboxView>("/mailbox?" + query, { signal });
      if (
        !signal?.aborted &&
        epoch === uiEpoch.current &&
        lane === indexLane.current &&
        currentQuery.current === queryKey &&
        next.scope === scope
      ) {
        setView({ ...next, queryKey });
        setPending("");
        setLoadError("");
      }
    },
    [queryKey, scope, folder, cursor, recoveryCursor],
  );
  const refreshLatest = useRef(refresh);
  refreshLatest.current = refresh;
  useEffect(() => {
    if (!open || !scope) return;
    const controller = new AbortController();
    void refresh(controller.signal).catch((cause) => {
      if (!controller.signal.aborted) {
        setLoadError(cause instanceof Error ? cause.message : "Mailbox unavailable.");
        if (invalidatesRead(cause)) {
          setView(null);
          setLoadedLetter(null);
          setSelection(null);
        }
        if (cause instanceof VillageApiError && cause.status === 409) {
          navigationEpoch.current++;
          setCursors([]);
          setRecoveryCursors([]);
        }
      }
    });
    return () => controller.abort();
  }, [open, scope, refresh, snapshot]);
  useEffect(() => {
    if (!open || !selection || !scope) return;
    const controller = new AbortController(),
      epoch = uiEpoch.current,
      lane = ++detailLane.current;
    const query = new URLSearchParams({ scope, token: selection.token });
    void request<PersonalLetter>(
      "/mailbox/threads/" +
        encodeURIComponent(selection.threadId) +
        "/messages/" +
        encodeURIComponent(selection.messageId) +
        "?" +
        query,
      { signal: controller.signal },
    )
      .then((next) => {
        if (
          !controller.signal.aborted &&
          epoch === uiEpoch.current &&
          lane === detailLane.current &&
          next.scope === scope &&
          next.message.token === selection.token
        )
          setLoadedLetter(next);
      })
      .catch((cause) => {
        if (!controller.signal.aborted && epoch === uiEpoch.current && lane === detailLane.current) {
          if (invalidatesRead(cause) || (cause instanceof VillageApiError && cause.status === 409)) {
            setLoadedLetter(null);
            setSelection(null);
          }
          setError(cause instanceof Error ? cause.message : "Letter unavailable.");
        }
      });
    return () => controller.abort();
  }, [open, selection, scope, snapshot, detailAttempt]);
  const view = loadedView?.scope === scope && loadedView.queryKey === queryKey ? loadedView : null;
  const letters = view?.letters ?? [];
  const { rows, shown, pager } = useLetterList(queryKey, letters, !!view?.recoveryTotal);
  const selected =
    loadedLetter?.scope === scope &&
    loadedLetter.message.id === selection?.messageId &&
    loadedLetter.thread.id === selection.threadId &&
    loadedLetter.message.token === selection.token
      ? loadedLetter
      : null;
  const unreadId =
    !composing &&
    selected &&
    selected.message.fromId !== "player" &&
    selected.message.status === "delivered" &&
    !selected.message.withheld &&
    !selected.message.read
      ? selected.message.id
      : "";
  const catchupHoldingPlay = useAgendaWaiting();
  const { visible } = useVillageActivity();
  const selectedThreadId = selected?.thread.id ?? "";
  const selectedToken = selected?.message.token ?? "";
  useEffect(() => {
    setReadError("");
    if (!open || !visible || catchupHoldingPlay || !selectedThreadId || !unreadId || !selectedToken) return;
    const controller = new AbortController(),
      epoch = uiEpoch.current;
    let resume: ReturnType<typeof setTimeout> | undefined;
    void request<MailboxMutation>("/mailbox/threads/" + encodeURIComponent(selectedThreadId) + "/read", {
      method: "POST",
      body: JSON.stringify({ scope, token: selectedToken, messageId: unreadId }),
      signal: controller.signal,
    })
      .then((next) => {
        if (
          !controller.signal.aborted &&
          epoch === uiEpoch.current &&
          next.scope === scope &&
          next.token === selectedToken
        ) {
          setDetailAttempt((attempt) => attempt + 1);
          void refreshLatest.current().catch(() => {});
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted && epoch === uiEpoch.current) {
          if (
            cause instanceof VillageApiError &&
            cause.status === 409 &&
            cause.supportDiagnostic?.code === "WORLD_ACTION_BLOCKED"
          ) {
            // The server can hold a read between two catch-up status polls.
            resume = setTimeout(() => setReadAttempt((attempt) => attempt + 1), 3000);
            return;
          }
          if (cause instanceof VillageApiError && [404, 409].includes(cause.status)) {
            setLoadedLetter(null);
            choose(null);
            setError(cause.message);
          } else setReadError(cause instanceof Error ? cause.message : "Could not read letter.");
        }
      });
    return () => {
      clearTimeout(resume);
      controller.abort();
    };
  }, [open, visible, catchupHoldingPlay, selectedThreadId, unreadId, selectedToken, readAttempt, scope, choose]);
  const action = async (path: string, token: string, cancel?: string) => {
    const epoch = uiEpoch.current,
      key = scope + ":" + path + ":" + token + ":" + (cancel ?? "");
    retryIdentity.current[key] ??= createVillagesClientId();
    setBusy(true);
    setError("");
    try {
      const next = await request<MailboxMutation>(path, {
        method: "POST",
        body: JSON.stringify(
          cancel ? { scope, token, cancel } : { scope, token, requestId: retryIdentity.current[key] },
        ),
      });
      if (epoch !== uiEpoch.current || next.scope !== scope) return;
      delete retryIdentity.current[key];
      await refreshLatest.current();
      setDetailAttempt((attempt) => attempt + 1);
    } catch (cause) {
      if (epoch === uiEpoch.current) setError(cause instanceof Error ? cause.message : "Mailbox action failed.");
    } finally {
      if (epoch === uiEpoch.current) setBusy(false);
    }
  };
  const correspondents = [
    ...(snapshot?.villagers ?? []),
    ...(snapshot?.visitors ?? []).filter((visitor) => visitor.met),
  ];
  const sender =
    selected && !selected.thread.former
      ? correspondents.find((person) => person.characterId === selected.message.fromId)
      : undefined;
  const fontId =
    open && !simpleText && selected?.message.fromId !== "player"
      ? (selected?.thread.letterFontId ?? sender?.letterFontId)
      : undefined;
  const fontRevision = useLetterFont(fontId);
  if (!open || !snapshot) return null;
  const people = correspondents.map((person) => ({ id: person.characterId, name: person.name }));
  const draftKey = scope + ":" + recipient;
  const visitor = snapshot.visitors?.find(
    (person) => person.characterId === recipient && person.met && person.visitsEnabled,
  );
  const visitRequest = visitor ? visitRequests[draftKey] : undefined;
  const draft = drafts[draftKey] ?? "";
  const proposer = people.find((p) => p.id === planner);
  const mayPlan = (id: string) => snapshot.villagers.some((v) => v.characterId === id);
  const attachment = mayPlan(recipient) ? proposals[draftKey] : undefined;
  const meeting = selected?.meeting;
  const proposal = selected?.proposal;
  const pendingLetter = view?.recovery.find((r) => r.threadId === "personal:" + recipient);
  const waiting = pending === draftKey || view?.pendingCorrespondents.includes(recipient);
  const write = (id = "") => {
    setJournal(false);
    choose(null);
    setRecipient(id);
    setComposing(true);
  };
  const send = async () => {
    const epoch = uiEpoch.current,
      navigation = navigationEpoch.current;
    if (waiting || !view) return;
    const key = JSON.stringify([scope, recipient, draft, visitRequest || null, attachment?.plan]);
    setPending("");
    const requestId = sendIdentities.current.get(key) ?? createVillagesClientId();
    sendIdentities.current.set(key, requestId);
    const identity = {
        scope,
        residentId: recipient,
        text: draft,
        requestId,
        ...(visitRequest ? { visitRequest } : {}),
        ...(attachment && { plan: attachment.plan }),
      },
      savedDraftKey = draftKey;
    setBusy(true);
    setError("");
    let stored = false;
    try {
      const next = await request<MailboxMutation>("/mailbox/threads", {
        method: "POST",
        body: JSON.stringify(identity),
      });
      if (epoch !== uiEpoch.current || next.scope !== scope) return;
      stored = true;
      if (sendIdentities.current.get(key) === requestId) sendIdentities.current.delete(key);
      setProposals((current) =>
        current[savedDraftKey] === attachment ? { ...current, [savedDraftKey]: undefined } : current,
      );
      setVisitRequests((current) =>
        current[savedDraftKey] === visitRequest ? { ...current, [savedDraftKey]: "" } : current,
      );
      setDrafts((current) =>
        current[savedDraftKey] === identity.text ? { ...current, [savedDraftKey]: "" } : current,
      );
      if (navigation === navigationEpoch.current) {
        setFolder("sent");
        setCursors([]);
        setComposing(false);
        choose({ threadId: next.threadId, messageId: next.messageId, token: next.token });
        if (folder === "sent" && !cursor) await refreshLatest.current();
      } else await refreshLatest.current();
    } catch (cause) {
      if (epoch === uiEpoch.current) {
        if (
          !stored &&
          cause instanceof VillageApiError &&
          cause.status === 409 &&
          (navigation === navigationEpoch.current || cause.code === "MAIL_PENDING")
        ) {
          if (cause.code === "MAIL_STOPPED" && sendIdentities.current.get(key) === requestId)
            sendIdentities.current.delete(key);
          if (cause.code === "MAIL_PENDING") {
            setPending(draftKey);
            void refreshLatest.current();
          } else setError(cause.message);
          return;
        }
        const notice = requestNotice(
          cause,
          "sendLetter",
          stored ? "Couldn’t refresh Sent." : "Couldn’t confirm the letter save. Check Sent before trying again.",
        );
        setError(stored ? { ...notice, outcome: "saved" } : notice);
      }
    } finally {
      if (epoch === uiEpoch.current) setBusy(false);
    }
  };
  const detail = !!selection || composing || journal;
  const retryPath = (threadId: string, messageId: string) =>
    `/mailbox/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/retry`;

  return (
    <div
      className="villages-mailbox-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (!agenda && event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div
        className="villages-founding-dialog villages-mailbox-dialog"
        role="dialog"
        aria-label="Mailbox"
        data-reading={!!selected && !composing}
      >
        <header>
          <div className="villages-mailbox-title">
            {selected && !composing && (
              <button type="button" className="villages-letter-folder-back" onClick={() => choose(null)}>
                ← {folder === "inbox" ? "Inbox" : "Sent"}
              </button>
            )}
            <StorybookHeading>Mailbox</StorybookHeading>
            {selected && !composing ? (
              <button
                type="button"
                className="villages-letter-reading"
                aria-pressed={simpleText}
                onClick={() => {
                  const next = !simpleText;
                  setSimpleText(next);
                  try {
                    localStorage.setItem("villages-letter-simple", String(next));
                  } catch {
                    /* Keep session preference. */
                  }
                }}
              >
                Simple text {simpleText ? <span aria-hidden="true">✓</span> : null}
              </button>
            ) : null}
          </div>
          {!composing && (
            <button className="villages-letter-compose" type="button" onClick={() => write()}>
              Write a letter
            </button>
          )}
          <button ref={closeButton} type="button" aria-label="Close Mailbox" onClick={onClose}>
            ×
          </button>
        </header>
        <style>{`
        .villages-mailbox-overlay{position:absolute;inset:0;z-index:1000;display:grid;grid-template: minmax(0,1fr) / minmax(0,1fr);place-items:center;overflow:hidden;background:#0009;padding:1rem;box-sizing:border-box}
        .villages-founding-dialog:has(.villages-letter-layout){position:relative;width:min(76rem,100%);max-width:100%;height:min(46rem,100%);max-height:100%;margin:0;padding:0;background:transparent;color:var(--menu-dossier-ink,#f0dfbc);border:1px solid #a39b84;box-shadow:0 14px 50px #0009;font-family:var(--menu-font,Georgia,serif)}
        .villages-founding-dialog:has(.villages-letter-layout)>header{display:flex;align-items:center;justify-content:space-between;background:transparent;color:var(--menu-dossier-ink,#f0dfbc);border:0;padding:1.25rem 1.8rem .7rem}
        .villages-letter-folder-back{display:none}
        @container village-desk (max-width:700px){
          .villages-mailbox-dialog:has(.villages-letter-layout[data-detail=true])>header>.villages-letter-compose,.villages-mailbox-dialog[data-reading=true]>header>button,.villages-mailbox-dialog[data-reading=true] .villages-mailbox-title>.marinara-capability-villages-storybook-heading{display:none}
          .villages-mailbox-dialog[data-reading=true] .villages-mailbox-title{width:100%;justify-content:space-between}
          .villages-mailbox-dialog .villages-mailbox-title .villages-letter-folder-back{display:block;border:0;background:transparent;color:inherit;padding-inline:0}
          .villages-mailbox-dialog[data-reading=true] .villages-letter-paper button.villages-letter-back{display:none}
        }
        .villages-mailbox-title{display:flex;align-items:center;gap:.8rem;min-width:0}
        .villages-founding-dialog .villages-mailbox-title .villages-letter-reading{min-height:44px;border:1px solid #a39b84;background:var(--menu-panel-primary,#969b7e);color:var(--menu-selected-ink,#292938);border-radius:.35rem;padding:.45rem .7rem;font:1rem var(--menu-font,Georgia,serif);white-space:nowrap}
        .villages-founding-dialog .villages-mailbox-title .villages-letter-reading[aria-pressed=true]{background:var(--menu-selection-fill,#b97980);color:var(--menu-selected-ink,#fff);border-color:var(--menu-selected-border,#d39a9f);box-shadow:inset 0 0 0 1px #fff8}
        .villages-founding-dialog .villages-mailbox-title .villages-letter-reading:focus-visible{outline:3px solid #dca5ab;outline-offset:2px}
        .villages-founding-dialog:has(.villages-letter-layout)>header>button{background:transparent;border:0;color:var(--menu-dossier-ink,#f0dfbc);font:1.4rem var(--menu-font,Georgia,serif);min-width:44px;min-height:44px}
        .villages-letter-layout{display:grid;grid-template-columns:minmax(15rem,36%) minmax(0,1fr);gap:1rem;padding:.5rem 1.8rem 1.6rem;min-height:0;flex:1;overflow:hidden;box-sizing:border-box}
        .villages-letter-list,.villages-letter-paper{min-width:0;min-height:0;color:var(--menu-dossier-ink,#f0dfbc);background:radial-gradient(ellipse at 20% 10%,#fff7e6aa,transparent 60%),linear-gradient(120deg,#514157,#514157);border:1px solid #a39b84;border-radius:.3rem;box-shadow:0 3px 9px #261407a0,inset 0 0 28px #a4763a22}
        .villages-letter-list{display:flex;flex-direction:column;overflow:hidden;padding:.75rem}
        .villages-letter-list-head{display:flex;align-items:center;justify-content:space-between;gap:.5rem;margin-bottom:.5rem}
        .villages-letter-folders{display:flex;gap:.35rem;border-bottom:1px solid var(--border,#a39b8460)}
        .villages-founding-dialog .villages-letter-layout button{font-family:var(--menu-font,Georgia,serif);cursor:pointer}
        .villages-founding-dialog .villages-letter-folders button{border:0;border-bottom:3px solid transparent;border-radius:0;background:transparent;color:var(--menu-dossier-ink,#f0dfbc);padding:.45rem .55rem;font-size:1rem}
        .villages-founding-dialog .villages-letter-folders button[aria-pressed=true]{color:var(--menu-selected-ink,#fff0d5);border-bottom-color:var(--menu-tab-line,#d29399)}
        .villages-letter-rows{min-height:0;flex:1;overflow:auto;overscroll-behavior:contain}
        .villages-mail-pages{display:flex;align-items:center;justify-content:center;gap:12px;flex:none;min-height:52px;font-variant-numeric:tabular-nums}
        .villages-mailbox-dialog .villages-mail-pages button{display:grid;place-items:center;width:44px;height:44px;padding:0;background:none;border:0;color:inherit}
        .villages-mail-pages button span{display:grid;place-items:center;width:36px;height:36px;background:var(--background);border:1px solid var(--border);border-radius:50%}
        .villages-letter-list>.villages-letter-actions{flex:none;justify-content:space-between;align-items:center;gap:4px}
        .villages-mailbox-dialog .villages-letter-list>.villages-letter-actions button{background:transparent;color:inherit;border:0;padding:4px;box-shadow:none;text-decoration:underline;font-size:1rem}
        .villages-mailbox-dialog .villages-letter-row::after{content:"";width:8px;height:8px;flex:none;transform:rotate(45deg);border-top:2px solid;border-right:2px solid;margin:0 6px 0 auto}
        .villages-mailbox-dialog .villages-letter-row>span:last-child{overflow:hidden}
        .villages-mailbox-dialog>header>.villages-letter-compose{margin-left:auto;margin-right:8px;border:0;background:transparent;color:inherit;text-decoration:underline;text-underline-offset:4px;padding:4px;font-size:1rem;white-space:nowrap;box-shadow:none}
        .villages-mailbox-dialog .villages-letter-folders{width:100%;gap:0;justify-content:stretch}
        .villages-mailbox-dialog .villages-letter-folders button{flex:1;min-width:0;padding:6px 2px;min-height:46px}
        .villages-mailbox-dialog .villages-letter-folders button[aria-pressed=true]{font-weight:700}
        .villages-mailbox-dialog .villages-letter-row .villages-letter-face{width:52px;height:52px}
        .villages-mailbox-dialog .villages-letter-actions button,.villages-mailbox-dialog .villages-mailbox-title .villages-letter-reading{background:var(--primary);color:var(--primary-foreground);border-color:var(--primary);box-shadow:none}
        .villages-mailbox-dialog .villages-letter-paper [aria-label="Keepsakes Journal"]>div>button{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:10px 4px;border:0;border-bottom:1px solid var(--border);border-radius:0;background:transparent;color:inherit;font:inherit;text-align:left}
        .villages-mailbox-dialog .villages-letter-paper [aria-label="Keepsakes Journal"]>div>button::after{content:"";width:8px;height:8px;flex:none;transform:rotate(45deg);border-top:2px solid;border-right:2px solid;margin-right:6px}
        .villages-mailbox-dialog .villages-letter-paper [aria-label="Keepsakes Journal"]>div>button[aria-expanded=true]::after{transform:rotate(135deg)}
        @container village-desk (max-width:370px){.villages-mailbox-dialog .villages-mailbox-title .marinara-capability-villages-storybook-heading{font-size:27px}.villages-mailbox-dialog>header>.villages-letter-compose{font-size:15px;margin-right:2px}}
        .villages-founding-dialog .villages-letter-row{display:flex;align-items:center;gap:.75rem;width:100%;min-height:80px;padding:.55rem 4px;text-align:left;background:transparent;color:var(--menu-dossier-ink,#f0dfbc);border:1px solid transparent;border-bottom-color:var(--menu-dossier-line,#a39b8460);border-radius:.25rem}
        .villages-founding-dialog .villages-letter-row[aria-pressed=true]{background:#b979809e;border-color:#c78d93;box-shadow:inset 0 0 10px #a2b9bd55}
        .villages-letter-face{position:relative;display:grid;place-items:center;flex:none;width:3.7rem;height:3.7rem;overflow:hidden;background:#969b7e;border-radius:7px;font-size:1.6rem}
        .villages-letter-face img{position:absolute;width:100%;height:100%;object-fit:cover}
        .villages-letter-row>span:last-child{min-width:0;flex:1}.villages-letter-row strong,.villages-letter-row small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.villages-letter-row strong{font-size:1.12rem}.villages-letter-row small{font-size:.9rem;margin-top:.2rem}
        .villages-letter-paper{position:relative;display:flex;flex-direction:column;overflow:auto;padding:clamp(1.2rem,3cqw,2.5rem);box-shadow:4px 5px 0 #d1bb98,0 4px 12px #26140799,inset 0 0 35px #a4763a20}
        .villages-letter-paper[data-reading=true]{overflow:hidden}
        .villages-letter-heading{display:flex;align-items:flex-start;gap:1rem;border-bottom:1px solid var(--menu-dossier-line,#a39b8460);padding-bottom:1rem}.villages-letter-heading h2{margin:0;font-size:clamp(1.8rem,3cqw,2.7rem);color:var(--menu-dossier-ink,#f0dfbc)}.villages-letter-heading small{display:block;margin-top:.25rem;font-size:1rem;color:var(--menu-dossier-muted,#d0c1b3)}
        .villages-letter-pages{flex:1;min-height:0;overflow:hidden;column-count:1;column-gap:0;column-fill:auto}
        .villages-letter-pages .villages-letter-portrait{float:right;width:5rem;height:5rem;margin:0 0 .65rem 1rem;border-radius:.2rem;background:transparent;font-size:2.5rem}
        .villages-letter-text{white-space:pre-wrap;overflow-wrap:anywhere;font-size:clamp(1.05rem,1.6cqw,1.4rem);line-height:1.55;margin:.5rem 0;orphans:1;widows:1}
        .villages-letter-ending{break-inside:avoid}.villages-letter-ending .villages-letter-text{margin:0}
        .villages-letter-signature{clear:both;break-inside:avoid;width:min(14rem,60%);margin:.5rem 0 .5rem auto;color:var(--menu-dossier-muted,#d8b7c4);text-align:right}
        .villages-letter-pagination{display:flex;align-items:center;justify-content:center;gap:1rem;min-height:44px}
        .villages-founding-dialog .villages-letter-pagination button{min-width:44px;min-height:44px;border:0;background:transparent;color:var(--menu-dossier-ink,#f0dfbc);font-size:1.6rem}
        .villages-letter-signature .marinara-capability-villages-signature-art{width:100%;max-width:100%;background:transparent;padding:0}
        .villages-letter-signature .marinara-capability-villages-signature-image{display:block;margin-left:auto;max-width:100%;max-height:7rem;object-fit:contain}
        .villages-letter-signature .marinara-capability-villages-signature-name{display:block;font:italic 2rem/1.4 var(--notebook-hand, cursive);overflow-wrap:anywhere}
        .villages-letter-signature .marinara-capability-villages-signature-name[data-hand="bold"]{font-weight:700}
        .villages-letter-signature .marinara-capability-villages-signature-flourish{display:block;width:100%;height:1rem;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round}
        .villages-letter-actions{display:flex;gap:.65rem;flex-wrap:wrap;margin-top:auto}.villages-founding-dialog .villages-letter-actions button{min-height:44px;padding:.65rem 1.25rem;border:1px solid #a39b84;border-radius:.35rem;background:var(--primary,#969b7e);color:var(--primary-foreground,#292938);box-shadow:none;font-size:1.05rem}
        .villages-letter-compose-fields{display:grid;gap:1rem;flex:1;margin-top:1.2rem}.villages-letter-compose-fields label{display:grid;gap:.4rem;font-size:1.1rem}.villages-founding-dialog .villages-letter-compose-fields :is(select,textarea){width:100%;box-sizing:border-box;background:var(--menu-field-day,#514157);color:var(--menu-dossier-ink,#f0dfbc);border:1px solid #a39b84;border-radius:.25rem;padding:.65rem;font:1.05rem var(--menu-font,Georgia,serif)}.villages-letter-compose-fields textarea{min-height:10rem;resize:vertical}
        .villages-letter-empty{font-size:1.1rem;line-height:1.5}.villages-letter-back{display:none}.villages-letter-error{color:var(--menu-warning-ink,#f3c2b8);background:var(--menu-warning-surface,#593947);padding:.6rem 1rem;margin:0 1.8rem}
        .villages-letter-layout :is(button,select,textarea):focus-visible{outline:3px solid #dca5ab;outline-offset:2px}.villages-letter-layout button:disabled{opacity:.55;cursor:default}
        @media(max-height:700px){.villages-founding-dialog:has(.villages-letter-layout)>header{padding:.5rem 1.2rem .25rem}.villages-letter-layout{padding:.25rem 1rem .75rem}.villages-letter-paper{padding:1rem}.villages-letter-heading{padding-bottom:.4rem}}
        @container village-desk (max-width:700px){.villages-mailbox-overlay{padding:0}.villages-founding-dialog:has(.villages-letter-layout){width:100%;max-width:100%;height:100%;max-height:100%;border:0;border-radius:0}.villages-founding-dialog:has(.villages-letter-layout)>header{padding:.7rem 1rem .35rem}.villages-letter-layout{display:flex;padding:.4rem .8rem .8rem;gap:0}.villages-letter-list,.villages-letter-paper{flex:1}.villages-letter-layout[data-detail=true] .villages-letter-list{display:none}.villages-letter-layout[data-detail=false] .villages-letter-paper{display:none}.villages-letter-paper{padding:1.2rem}.villages-letter-pages .villages-letter-portrait{width:4rem;height:4rem;font-size:2rem}.villages-founding-dialog .villages-letter-paper .villages-letter-back{display:block;align-self:flex-start;margin:0 0 .7rem;border:0;background:transparent;color:var(--menu-dossier-muted,#d0c1b3);padding:.4rem 0;font:1rem var(--menu-font,Georgia,serif);box-shadow:none}.villages-letter-error{margin:0 .8rem}}
        @media(max-height:700px){
@container village-desk (max-width:700px){.villages-letter-paper{padding:.75rem}.villages-founding-dialog .villages-letter-paper .villages-letter-back{margin-bottom:.25rem}}}

      `}</style>
        {error || loadError ? (
          <ErrorNotice action="mailbox" message={error || loadError} className="villages-letter-error" />
        ) : null}
        <div className="villages-letter-layout" data-detail={detail}>
          <nav className="villages-letter-list" aria-label="Letters">
            <div className="villages-letter-list-head">
              <div className="villages-letter-folders" aria-label="Mailbox folders">
                <button
                  type="button"
                  aria-pressed={!journal && folder === "inbox"}
                  onClick={() => {
                    setJournal(false);
                    setFolder("inbox");
                    setCursors([]);
                    choose(null);
                    setComposing(false);
                  }}
                >
                  Inbox
                </button>
                <button
                  type="button"
                  aria-pressed={!journal && folder === "sent"}
                  onClick={() => {
                    setJournal(false);
                    setFolder("sent");
                    setCursors([]);
                    choose(null);
                    setComposing(false);
                  }}
                >
                  Sent
                </button>
                <button
                  type="button"
                  aria-pressed={journal}
                  onClick={() => {
                    setJournal(true);
                    choose(null);
                    setComposing(false);
                  }}
                >
                  Keepsakes
                </button>
              </div>
            </div>
            <div ref={rows} className="villages-letter-rows" style={journal ? { display: "none" } : undefined}>
              {view?.recoveryTotal ? <h4>Recovery</h4> : null}
              {(view?.recovery ?? []).map((row) => (
                <article key={row.messageId}>
                  <strong>To {row.recipient}</strong>{" "}
                  <time dateTime={row.at}>
                    {new Date(row.at).toLocaleString(undefined, { timeZone: snapshot.village.timeZone })}
                  </time>
                  <ErrorNotice
                    action="processLetter"
                    message={row.label}
                    diagnostic={row.processingDiagnostic}
                    outcome="letterKept"
                  />
                  <div className="villages-letter-actions">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void action(retryPath(row.threadId, row.messageId), row.token)}
                    >
                      Retry
                    </button>
                  </div>
                </article>
              ))}
              {recoveryCursors.length || view?.recoveryNextCursor ? (
                <div className="villages-letter-actions" aria-label="Recovery pages">
                  <button
                    type="button"
                    disabled={!recoveryCursors.length}
                    onClick={() => {
                      navigationEpoch.current++;
                      setRecoveryCursors((current) => current.slice(0, -1));
                    }}
                  >
                    Newer recovery
                  </button>
                  <button
                    type="button"
                    disabled={!view?.recoveryNextCursor}
                    onClick={() => {
                      if (view?.recoveryNextCursor) {
                        navigationEpoch.current++;
                        setRecoveryCursors((current) =>
                          current.at(-1) === view.recoveryNextCursor ? current : [...current, view.recoveryNextCursor!],
                        );
                      }
                    }}
                  >
                    Older recovery
                  </button>
                </div>
              ) : null}
              {!view && !loadError ? <p role="status">Loading…</p> : null}
              {view && shown.length === 0 ? (
                <p className="villages-letter-empty">{folder === "inbox" ? "No letters yet." : "No sent letters."}</p>
              ) : null}
              {shown.map(({ thread, message }) => (
                <button
                  className="villages-letter-row"
                  type="button"
                  key={thread.id + message.id}
                  aria-pressed={selection?.threadId === thread.id && selection.messageId === message.id && !composing}
                  onClick={() => {
                    choose({ threadId: thread.id, messageId: message.id, token: message.token });
                    setComposing(false);
                  }}
                >
                  <AvatarFace
                    portrait={thread.former ? undefined : portraits[thread.residentId]}
                    name={thread.residentName}
                    className="villages-letter-face"
                  />
                  <span>
                    <strong>{thread.residentName}</strong>
                    {message.fromId === "player" && !message.withheld && <small>{deliveryLabel(message)}</small>}
                    <small>
                      {message.withheld
                        ? "Unavailable"
                        : message.fromId !== "player" && !message.read
                          ? `New, ${new Date(message.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
                          : message.preview}
                    </small>
                  </span>
                </button>
              ))}
            </div>
            {!journal && pager}
            {!journal && (cursors.length || view?.nextCursor) ? (
              <div className="villages-letter-actions" aria-label="Mail pages">
                <button
                  type="button"
                  disabled={!cursors.length}
                  onClick={() => {
                    navigationEpoch.current++;
                    setCursors((current) => current.slice(0, -1));
                  }}
                >
                  Newer letters
                </button>
                <button
                  type="button"
                  disabled={!view?.nextCursor}
                  onClick={() => {
                    if (view?.nextCursor) {
                      navigationEpoch.current++;
                      setCursors((current) =>
                        current.at(-1) === view.nextCursor ? current : [...current, view.nextCursor!],
                      );
                    }
                  }}
                >
                  Older letters
                </button>
              </div>
            ) : null}
          </nav>
          <section className="villages-letter-paper" aria-label="Personal mail" data-reading={!!selected && !composing}>
            <button
              type="button"
              className="villages-letter-back"
              onClick={() => {
                setJournal(false);
                choose(null);
                setComposing(false);
              }}
            >
              ‹ Back to letters
            </button>
            {readError ? (
              <div role="alert">
                <p>{readError}</p>
                <div className="villages-letter-actions">
                  <button type="button" onClick={() => setReadAttempt((attempt) => attempt + 1)}>
                    Retry reading
                  </button>
                </div>
              </div>
            ) : null}
            {composing ? (
              <>
                <div className="villages-letter-heading">
                  <h2>Write a letter</h2>
                </div>
                <div className="villages-letter-compose-fields">
                  <label>
                    To
                    <select
                      aria-label="Recipient"
                      value={recipient}
                      onChange={(event) => {
                        navigationEpoch.current++;
                        setRecipient(event.target.value);
                      }}
                    >
                      <option value="">Choose a correspondent</option>
                      {people.map((person) => (
                        <option key={person.id} value={person.id}>
                          {person.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {visitor && (
                    <label>
                      Visit preference
                      <select
                        value={visitRequest || ""}
                        disabled={busy}
                        onChange={(event) => {
                          const choice = event.currentTarget.value;
                          setVisitRequests((current) => ({
                            ...current,
                            [draftKey]: choice === "invite" || choice === "space" ? choice : "",
                          }));
                        }}
                      >
                        <option value="">Letter only</option>
                        <option value="invite">Invite for the next 3 days (visit optional)</option>
                        <option value="space">Ask for 7 days without visits</option>
                      </select>
                    </label>
                  )}
                  <label>
                    Message
                    <textarea
                      autoComplete="off"
                      aria-label="Personal message"
                      maxLength={4000}
                      value={draft}
                      onChange={(event) => {
                        navigationEpoch.current++;
                        setDrafts((current) => ({ ...current, [draftKey]: event.target.value }));
                      }}
                    />
                  </label>
                </div>
                {attachment && <p>{attachment.label} (proposed)</p>}
                {waiting && (
                  <div role="alert">
                    Your last letter is still pending.
                    <button
                      type="button"
                      onClick={() => {
                        setFolder("sent");
                        setCursors([]);
                        setComposing(false);
                        choose(
                          pendingLetter
                            ? {
                                threadId: pendingLetter.threadId,
                                messageId: pendingLetter.messageId,
                                token: pendingLetter.token,
                              }
                            : null,
                        );
                      }}
                    >
                      {pendingLetter ? "Review letter" : "Open Sent"}
                    </button>
                  </div>
                )}
                <div className="villages-letter-actions">
                  {mayPlan(recipient) && (
                    <button type="button" disabled={busy || waiting || !view} onClick={() => setPlanner(recipient)}>
                      {attachment ? "Edit time" : "Plan a time"}
                    </button>
                  )}
                  {attachment && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setProposals((current) => ({ ...current, [draftKey]: undefined }))}
                    >
                      Remove plan
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy || waiting || !view || !recipient || !draft.trim()}
                    onClick={() => void send()}
                  >
                    Send letter
                  </button>
                </div>
              </>
            ) : journal ? (
              <section aria-label="Keepsakes Journal">
                <h4>Keepsakes Journal</h4>
                {gifts.length ? (
                  gifts.map((gift) => (
                    <div key={gift.id}>
                      <button
                        type="button"
                        aria-expanded={gift.id === giftId}
                        onClick={() => setGiftId(gift.id === giftId ? "" : gift.id)}
                      >
                        {gift.caption}
                      </button>
                      {gift.id === giftId ? <KeepsakeCard key={scope + gift.id} gift={gift} scope={scope} /> : null}
                    </div>
                  ))
                ) : (
                  <p>No Keepsakes yet.</p>
                )}
              </section>
            ) : selected ? (
              <>
                {selected.message.withheld ? null : selected.message.fromId !== "player" && !selected.message.read ? (
                  <p role="status">
                    {catchupHoldingPlay ? "Catch-up must finish before you can open this letter." : "Opening letter…"}
                  </p>
                ) : (
                  <LetterPages
                    key={selected.thread.id + ":" + selected.message.id}
                    page={letterPage}
                    setPage={setLetterPage}
                    text={selected.message.text}
                    fontId={fontId}
                    simpleText={simpleText}
                    fontRevision={fontRevision}
                    sender={selected.message.fromId !== "player" ? sender : undefined}
                    portrait={
                      selected.message.fromId !== "player" && !selected.thread.former
                        ? portraits[selected.thread.residentId]
                        : undefined
                    }
                    portraitName={selected.message.fromId !== "player" ? selected.thread.residentName : undefined}
                  />
                )}
                {selected.message.fromId === "player" && <p role="status">{deliveryLabel(selected.message)}</p>}
                {selected.message.visitRequest && (
                  <p>{selected.message.visitRequest === "invite" ? "Invited to visit" : "Asked for space"}</p>
                )}
                {proposal && (
                  <p>
                    {proposal.plan.activity} — {proposal.place}, {proposal.plan.time.date},{" "}
                    {clockText(proposal.plan.time.startMinute)}–{clockText(proposal.plan.time.endMinute)}.{" "}
                    {confirmedLetter === selected.message.token
                      ? "You confirmed this invitation."
                      : meeting
                        ? "Awaiting your confirmation"
                        : selected.message.fromId === "player"
                          ? "Proposed"
                          : "Proposed time"}
                  </p>
                )}
                {selected.keepsake ? (
                  <KeepsakeCard key={scope + selected.keepsake.id} gift={selected.keepsake} scope={scope} />
                ) : null}
                <ErrorNotice
                  action={selected.message.processingDiagnostic ? "processLetter" : "mailbox"}
                  message={selected.message.error ?? ""}
                  outcome={selected.message.processingDiagnostic ? "letterKept" : undefined}
                  diagnostic={selected.message.processingDiagnostic}
                />
                <div className="villages-letter-actions">
                  {selected.message.fromId !== "player" &&
                  selected.message.read &&
                  !selected.thread.former &&
                  people.some((person) => person.id === selected.thread.residentId) ? (
                    <>
                      <button type="button" onClick={() => write(selected.thread.residentId)}>
                        Write back
                      </button>
                      {snapshot.villagers.some((person) => person.characterId === selected.thread.residentId) && (
                        <>
                          {meeting ? (
                            <button type="button" aria-haspopup="dialog" onClick={() => showMeeting(meeting.token)}>
                              Review invitation
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-haspopup="dialog"
                              disabled={!view || view.pendingCorrespondents.includes(selected.thread.residentId)}
                              onClick={() => setPlanner(selected.thread.residentId)}
                            >
                              Plan a time
                            </button>
                          )}
                          <button type="button" aria-haspopup="dialog" onClick={() => setAgenda(true)}>
                            View in Agenda
                          </button>
                          {agenda && (
                            <PlayerAgenda actorId={selected.thread.residentId} onClose={() => setAgenda(false)} />
                          )}
                        </>
                      )}
                    </>
                  ) : null}
                  {selected.stopToken && (
                    <button type="button" disabled={busy} onClick={() => askStop(selected.stopToken!)}>
                      Stop delivery
                    </button>
                  )}
                  {selected.message.retryAvailable ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void action(retryPath(selected.thread.id, selected.message.id), selected.message.token)
                      }
                    >
                      Retry
                    </button>
                  ) : null}
                </div>
              </>
            ) : letters.length ? (
              <p className="villages-letter-empty">Choose a letter to read.</p>
            ) : null}
          </section>
        </div>
      </div>
      {proposer && mayPlan(proposer.id) && (
        <ScenePlanning
          key={planner}
          mailScope={scope}
          actor={proposer}
          prior={proposals[scope + ":" + proposer.id]?.plan}
          disabled={busy}
          onClose={() => setPlanner("")}
          onPlan={(plan, label) => {
            setProposals((current) => ({ ...current, [scope + ":" + plan.actorId]: { plan, label } }));
            setPlanner("");
            write(plan.actorId);
          }}
        />
      )}
      {meeting && selected && meetingToken === meeting.token && (
        <MeetingCard
          meeting={{ ...meeting, actorId: selected.thread.residentId, name: selected.thread.residentName }}
          portrait={portraits[selected.thread.residentId]}
          action={meeting}
          onClose={() => showMeeting("")}
          onChange={() => {
            setConfirmedLetter(selected.message.token);
            showMeeting("");
            setDetailAttempt((n) => n + 1);
          }}
        />
      )}
      {stopToken && selected?.stopToken === stopToken && (
        <ModalDialog title="Stop this delivery?" onClose={() => askStop("")} compact>
          <p>Your letter stays in Sent. You can write again, but you cannot retry this delivery.</p>
          <button type="button" onClick={() => askStop("")}>
            Keep letter pending
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              askStop("");
              void action(retryPath(selected.thread.id, selected.message.id), selected.message.token, stopToken);
            }}
          >
            Stop delivery
          </button>
        </ModalDialog>
      )}
    </div>
  );
}
