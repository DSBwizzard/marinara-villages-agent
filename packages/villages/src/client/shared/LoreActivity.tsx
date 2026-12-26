import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { LoreUse } from "../../shared/contracts/lore.js";
import { useVillageActivity } from "./activity.js";

const LoreActivityContext = createContext(false);

export function LoreActivitySlot({ entries }: { entries?: readonly LoreUse[] }) {
  const enabled = useContext(LoreActivityContext);
  const { visible } = useVillageActivity();
  return enabled && visible && entries?.length ? <LoreChip key={JSON.stringify(entries)} entries={entries} /> : null;
}

export function LoreActivity({
  children,
  enabled = true,
  daylight = false,
}: {
  children: ReactNode;
  enabled?: boolean;
  daylight?: boolean;
}) {
  return (
    <LoreActivityContext value={enabled}>
      <div className="villages-lore-host" data-daylight={daylight || undefined}>
        <div className="villages-lore-workarea">{children}</div>
      </div>
    </LoreActivityContext>
  );
}

function LoreChip({ entries }: { entries: readonly LoreUse[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <div className="villages-lore-notice" ref={root}>
      <button
        type="button"
        className="villages-lore-chip"
        ref={trigger}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`Lorebooks, ${entries.length} ${entries.length === 1 ? "entry" : "entries"}`}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 7v14m0-14C9 4 5 4 2 5v15c3-1 7-1 10 1m0-14c3-3 7-3 10-2v15c-3-1-7-1-10 1" />
        </svg>
        {entries.length}
      </button>
      {open ? (
        <section id={id} className="villages-lore-popout" aria-label="Lorebooks used">
          <div className="villages-lore-head">
            <h2>Lorebooks used</h2>
            <button
              type="button"
              aria-label="Close Lorebooks used"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus({ preventScroll: true });
              }}
            >
              ×
            </button>
          </div>
          <ul>
            {entries.map((entry) => (
              <li key={JSON.stringify([entry.bookId, entry.id])}>{entry.name}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
