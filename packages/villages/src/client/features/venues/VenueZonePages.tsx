import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ELEMENT_TAG as P } from "../../shared/constants.js";
import { PagingArrow } from "../../shared/PagingArrow.js";
import type { VenueDisplayZone } from "./venue-view.js";

const rowHeight = 80;
const maxRows = 4;

export function useZonePages(
  profile: RefObject<HTMLElement | null>,
  placeId: string | undefined,
  zones: VenueDisplayZone[],
  mobile: boolean,
  visible: boolean,
) {
  const picker = useRef<HTMLElement>(null);
  const [rows, setRows] = useState(maxRows);
  const [anchor, setAnchor] = useState<{ placeId?: string; zoneId: string } | null>(null);

  useLayoutEffect(() => {
    const root = profile.current;
    const list = picker.current;
    const viewport = root?.closest<HTMLElement>(`.${P}-venue-arrival, .${P}-desk-document`);
    if (!mobile || !visible || !root || !list || !viewport) return;
    const measure = () => {
      const top = list.getBoundingClientRect().top - root.getBoundingClientRect().top;
      const space = viewport.clientHeight - top;
      // Keep room for the pager and a glimpse of the Entrance. On short phones prioritize two full rows.
      const slots = Math.floor((space - 52 - 74) / rowHeight);
      setRows(Math.min(maxRows, Math.max(space >= 2 * rowHeight + 64 ? 2 : 1, slots)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    const header = root.querySelector("header");
    if (header) observer.observe(header);
    return () => observer.disconnect();
  }, [profile, mobile, visible, placeId]);

  const remember = (zoneId: string) => setAnchor({ placeId, zoneId });

  const size = mobile ? rows : Math.max(1, zones.length);
  const index = zones.findIndex((zone) => anchor?.placeId === placeId && anchor?.zoneId === zone.id);
  const current = Math.floor(Math.max(0, index) / size);
  const total = Math.ceil(zones.length / size);
  const move = (delta: number) => {
    const first = zones[(current + delta) * size];
    if (first) remember(first.id);
  };
  return {
    picker,
    remember,
    zones: zones.slice(current * size, (current + 1) * size),
    height: total > 1 ? size * rowHeight : undefined,
    pager: total > 1 && (
      <nav className="villages-zone-pages" aria-label="Zone pages">
        <button type="button" aria-label="Previous page" disabled={current === 0} onClick={() => move(-1)}>
          <PagingArrow previous />
        </button>
        <span aria-live="polite">
          {current + 1} / {total}
        </span>
        <button type="button" aria-label="Next page" disabled={current + 1 === total} onClick={() => move(1)}>
          <PagingArrow />
        </button>
      </nav>
    ),
  };
}
