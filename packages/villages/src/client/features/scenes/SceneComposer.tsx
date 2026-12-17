import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import {
  MAX_SCENE_PARTS,
  sameSceneComposition,
  sceneDraftMessage,
  sceneDraftParts,
  sceneSayPieces,
  type SceneComposition,
  type SceneMode,
  type ScenePart,
} from "../../../shared/helpers/scene-composer.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { shouldSubmitVenueKey } from "./villages-venue-send.js";

const empty = "\uFEFF";

function run(kind: SceneMode, text = "") {
  const span = document.createElement("span");
  span.dataset.sceneMode = kind;
  if (!text) span.dataset.empty = "";
  span.textContent = text || empty;
  return span;
}

function readRuns(editor: HTMLElement, mode: SceneMode): ScenePart[] {
  let current: SceneMode =
    editor.dataset.initialMode === "do" ? "do" : editor.dataset.initialMode === "say" ? "say" : mode;
  const parts: ScenePart[] = [];
  const push = (text: string) => {
    if (!text) return;
    const previous = parts.at(-1);
    if (previous?.kind === current) previous.text += text;
    else parts.push({ kind: current, text });
  };
  const walk = (node: Node, placeholder = false) => {
    if (node instanceof Text) {
      push(placeholder ? node.data.replace(empty, "") : node.data);
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.tagName === "BR") {
      push("\n");
      return;
    }
    if (node.tagName === "DIV" && parts.length && !parts.at(-1)?.text.endsWith("\n")) push("\n");
    if (node.dataset.sceneMode === "say" || node.dataset.sceneMode === "do") current = node.dataset.sceneMode;
    for (const child of node.childNodes) walk(child, placeholder || node.hasAttribute("data-empty"));
  };
  for (const child of editor.childNodes) walk(child);
  return parts;
}

export type SceneComposerHandle = { blur: () => void; switchTo: (mode: SceneMode) => void };

/** The browser owns the caret and the text. Mode spans carry metadata without becoming part of that text. */
export const SceneComposer = forwardRef<
  SceneComposerHandle,
  {
    label: string;
    value: string;
    composition?: SceneComposition;
    enabled: boolean;
    sendOnEnter: boolean;
    onDraft: (value: string, composition: SceneComposition) => void;
    onMode: (mode: SceneMode) => void;
    onSend: () => void;
  }
>(function SceneComposer({ label, value, composition, enabled, sendOnEnter, onDraft, onMode, onSend }, ref) {
  const editor = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<SceneMode>("say");
  const lastEdit = useRef<{ message: string; composition?: SceneComposition }>(undefined);
  const privateRanges = useRef<Range[]>([]);

  const markPrivate = useCallback(
    (inline: boolean) => {
      const root = editor.current;
      if (!root || !globalThis.CSS?.highlights || typeof Highlight === "undefined") return;
      const highlight = CSS.highlights.get("villages-private-draft") ?? new Highlight();
      for (const range of privateRanges.current) highlight.delete(range);
      privateRanges.current = [];
      for (const child of root.childNodes) {
        const active = child instanceof HTMLElement ? child : undefined;
        if ((active?.dataset.sceneMode ?? mode) !== "say") continue;
        const walker = document.createTreeWalker(child, NodeFilter.SHOW_TEXT);
        const nodes: { node: Node; start: number; end: number }[] = [];
        let pos = 0;
        if (child.nodeType === Node.TEXT_NODE)
          nodes.push({ node: child, start: 0, end: child.textContent?.length ?? 0 });
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const end = pos + (node.textContent?.length ?? 0);
          nodes.push({ node, start: pos, end });
          pos = end;
        }
        let offset = 0;
        for (const piece of sceneSayPieces(child.textContent ?? "", inline)) {
          const end = offset + piece.text.length;
          const first = nodes.find((item) => item.end > offset);
          const last = nodes.find((item) => item.end >= end);
          if (piece.kind === "private" && first && last && piece.text.trim()) {
            const range = new Range();
            range.setStart(first.node, offset - first.start);
            range.setEnd(last.node, end - last.start);
            highlight.add(range);
            privateRanges.current.push(range);
          }
          offset = end;
        }
      }
      CSS.highlights.set("villages-private-draft", highlight);
    },
    [mode],
  );

  function activeRun(selection = getSelection()) {
    const node = selection?.focusNode;
    const span = (node instanceof HTMLElement ? node : node?.parentElement)?.closest<HTMLElement>("[data-scene-mode]");
    return span && editor.current?.contains(span) ? span : undefined;
  }

  function focusRun(span: HTMLElement) {
    editor.current?.focus();
    const selection = getSelection();
    if (!selection) return;
    const range = new Range();
    const end = span.lastChild;
    if (end?.nodeType === Node.TEXT_NODE) range.setStart(end, end.textContent?.length ?? 0);
    else range.selectNodeContents(span);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function reportDraft() {
    const root = editor.current;
    if (!root) return;
    if (!root.querySelector("[data-scene-mode]") && root.innerText.trim()) {
      const span = run(mode, root.innerText);
      root.dataset.initialMode = mode;
      root.replaceChildren(span);
      focusRun(span);
    }
    for (const span of root.querySelectorAll<HTMLElement>("[data-empty]")) {
      const first = span.firstChild;
      if (first instanceof Text && first.data.startsWith(empty) && (first.length > 1 || span.childNodes.length > 1)) {
        first.deleteData(0, 1);
        delete span.dataset.empty;
      }
    }
    const next = sceneDraftMessage(readRuns(root, mode));
    lastEdit.current = next;
    root.toggleAttribute("data-has-draft", !!next.message);
    markPrivate(true);
    onDraft(next.message, next.composition);
  }

  useLayoutEffect(() => {
    const root = editor.current;
    const prior = lastEdit.current;
    if (!root || (prior?.message === value && sameSceneComposition(prior.composition, composition))) return;
    const parts = sceneDraftParts(value, composition);
    root.replaceChildren(...parts.map(({ kind, text }) => run(kind, text)));
    root.dataset.initialMode = parts[0]?.kind ?? "say";
    root.toggleAttribute("data-has-draft", !!value);
    const nextMode = parts.at(-1)?.kind ?? "say";
    setMode(nextMode);
    onMode(nextMode);
    markPrivate(Array.isArray(composition));
    lastEdit.current = { message: value, composition };
  }, [value, composition, onMode, markPrivate]); // React does not reconcile the editor's browser-managed children.

  useLayoutEffect(
    () => () => {
      const active = globalThis.CSS?.highlights?.get("villages-private-draft");
      for (const range of privateRanges.current) active?.delete(range);
    },
    [],
  );

  useImperativeHandle(ref, () => ({
    blur: () => editor.current?.blur(),
    switchTo(kind) {
      const root = editor.current;
      if (!root || !enabled) return;
      const filledParts = readRuns(root, mode).filter((part) => part.text.trim()).length;
      if (!filledParts) {
        root.replaceChildren();
        root.dataset.initialMode = kind;
        focusRun(root);
        setMode(kind);
        onMode(kind);
        return;
      }
      const selection = getSelection();
      const span =
        activeRun(selection) ?? (root.children.length === 1 ? (root.firstElementChild as HTMLElement) : undefined);
      const currentKind = span?.dataset.sceneMode ?? mode;
      if (kind === currentKind && span) {
        root.focus();
        return;
      }
      if (filledParts >= MAX_SCENE_PARTS) return;
      if (span?.hasAttribute("data-empty") && span.textContent === empty) {
        span.dataset.sceneMode = kind;
        focusRun(span);
      } else {
        const next = run(kind);
        if (span && selection?.focusNode && span.contains(selection.focusNode)) {
          const remainder = new Range();
          remainder.setStart(selection.focusNode, selection.focusOffset);
          remainder.setEnd(span, span.childNodes.length);
          const rest = remainder.extractContents().textContent;
          span.after(next);
          if (rest) next.after(run(currentKind === "do" ? "do" : "say", rest));
        } else {
          root.append(next);
        }
        focusRun(next);
      }
      setMode(kind);
      onMode(kind);
    },
  }));

  function followCaret() {
    const kind = activeRun()?.dataset.sceneMode;
    if (kind === "say" || kind === "do") {
      setMode(kind);
      onMode(kind);
    }
  }

  return (
    <div
      ref={editor}
      role="textbox"
      aria-label={label}
      aria-disabled={!enabled}
      aria-multiline="true"
      contentEditable={enabled}
      data-villages-scene-composer
      data-typing-mode={mode === "say" ? "Say" : "Do"}
      data-placeholder={
        mode === "say" ? "Double quotes for audible speech, single quotes within thoughts" : "Describe what you try"
      }
      className={`${ELEMENT_TAG}-scene-editor`}
      onClick={followCaret}
      onKeyUp={followCaret}
      onInput={reportDraft}
      onPaste={(event) => {
        event.preventDefault();
        document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
      }}
      onDrop={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (shouldSubmitVenueKey(event.key, event.shiftKey, event.nativeEvent.isComposing, sendOnEnter)) {
          event.preventDefault();
          onSend();
        }
      }}
    />
  );
});
