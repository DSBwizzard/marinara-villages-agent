import { useRef, useState, type ComponentPropsWithoutRef } from "react";
import { ELEMENT_TAG } from "./constants.js";
import { formatSupportReport, type SupportAction, type SupportNotice, type SupportOutcome } from "./support-report.js";

export function CopyErrorReport({ report }: { report: string }) {
  // Remount the clipboard feedback when the underlying error changes.
  return <CopyControl key={report} report={report} />;
}

function CopyControl({ report }: { report: string }) {
  const [state, setState] = useState<"copied" | "manual">();
  const owner = useRef(0);
  return (
    <>
      <button
        className={`${ELEMENT_TAG}-button`}
        type="button"
        onClick={async () => {
          const click = ++owner.current;
          try {
            await navigator.clipboard.writeText(report);
            if (owner.current === click) setState("copied");
          } catch {
            if (owner.current === click) setState("manual");
          }
        }}
      >
        Copy error report
      </button>
      {state === "copied" ? <span role="status">Error report copied.</span> : null}
      {state === "manual" ? (
        <textarea
          aria-label="Error report"
          autoComplete="off"
          readOnly
          rows={5}
          style={{ width: "100%", boxSizing: "border-box" }}
          value={report}
          onFocus={(event) => event.currentTarget.select()}
        />
      ) : null}
    </>
  );
}

type ErrorNoticeProps = Omit<ComponentPropsWithoutRef<"div">, "children"> & {
  action: SupportAction;
  message: string | SupportNotice | undefined;
  outcome?: SupportOutcome;
  diagnostic?: unknown;
};

export function ErrorNotice({ message, action, outcome, diagnostic, id, ...props }: ErrorNoticeProps) {
  if (!message) return null;
  const notice = typeof message === "string" ? { action, message, outcome, diagnostic } : message;
  if (!notice.message) return null;
  return (
    <div {...props}>
      <p id={id} role="alert" style={{ margin: 0 }}>
        {notice.message}
      </p>
      <CopyErrorReport report={formatSupportReport(notice)} />
    </div>
  );
}
