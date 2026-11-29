import { type ReactNode, useEffect, useId, useRef } from "react";
import { heldSceneErrorMessage, sceneErrorMessage } from "./scene-error-message.js";
import { anonymousSceneErrorReport, type SceneErrorReportItem } from "./scene-error-report.js";
import { ELEMENT_TAG as tag } from "../../shared/constants.js";
import { CopyErrorReport } from "../../shared/ErrorNotice.js";

export type SceneErrorItem = SceneErrorReportItem & {
  actions?: ReactNode;
  onClick?: () => void;
};

/** Presentation only. Opening details never starts recovery, replay or generation. */
export function SceneErrorChip({ items, open, onOpen }: SceneChipProps) {
  const kind = items.every((item) => item.publishedWarning) ? "notice" : "error";
  const label = "Scene " + kind + "s";
  const countLabel = items.length + " Scene " + kind + (items.length === 1 ? "" : "s");
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!items.length) {
      if (open) onOpen(false);
      return;
    }
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!anchor.current?.contains(event.target as Node)) onOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, onOpen, items.length]);
  if (!items.length) return null;
  return (
    <div
      ref={anchor}
      className={`${tag}-scene-errors`}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={`${tag}-scene-error-trigger`}
        aria-label={countLabel}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpen(!open)}
      >
        <span className={`${tag}-scene-error-icon`} aria-hidden="true">
          {kind === "notice" ? "i" : "!"}
        </span>
        <span aria-hidden="true">{items.length}</span>
      </button>
      <span className={`${tag}-visually-hidden`} role="status">
        {countLabel}. Open for details.
      </span>
      {open ? (
        <section id={id} className={`${tag}-scene-error-panel`} aria-label={label}>
          <div className={`${tag}-scene-error-head`}>
            <h2>
              {label} ({items.length})
            </h2>
            <button
              type="button"
              aria-label={`Close ${label}`}
              onClick={() => {
                onOpen(false);
                trigger.current?.focus();
              }}
            >
              ×
            </button>
          </div>
          {items.map((item) => (
            <div key={item.id} className={`${tag}-scene-error-item`} role="group" aria-label={item.title}>
              {item.onClick ? (
                <button type="button" className={`${tag}-scene-error-message`} onClick={item.onClick}>
                  <span>{sceneErrorMessage(item.message)}</span>
                  <span>Manage AI connections</span>
                </button>
              ) : (
                <div className={`${tag}-scene-error-message`}>
                  <span>
                    {item.publishedWarning
                      ? item.message
                      : item.held && item.diagnostic
                        ? heldSceneErrorMessage(item.diagnostic)
                        : sceneErrorMessage(item.message)}
                  </span>
                </div>
              )}
              {item.actions ? (
                <div className={`${tag}-scene-error-detail ${tag}-scene-error-actions`}>{item.actions}</div>
              ) : null}
            </div>
          ))}
          <div className={`${tag}-scene-error-detail`}>
            <CopyErrorReport report={anonymousSceneErrorReport(items)} kind={kind} />
          </div>
        </section>
      ) : null}
    </div>
  );
}

type SceneChipProps = {
  items: SceneErrorItem[];
  open: boolean;
  onOpen: (open: boolean) => void;
};
