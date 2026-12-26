import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { AvatarFace } from "../residents/ResidentPanels.js";
import type { Portrait } from "../../shared/types.js";
import { ELEMENT_TAG as P } from "../../shared/constants.js";
import { PagingArrow } from "../../shared/PagingArrow.js";
import { VillageIcon } from "../../shared/VillageIcon.js";

export function VenueManageHeading({
  title,
  back = "Manage",
  onBack,
  disabled = false,
  backRef,
  children,
}: {
  title: string;
  back?: string;
  onBack(): void;
  disabled?: boolean;
  backRef?: Ref<HTMLButtonElement>;
  children?: ReactNode;
}) {
  return (
    <div className={`${P}-venue-zone-toolbar villages-manage-heading`}>
      <button ref={backRef} type="button" className={`${P}-venue-back`} disabled={disabled} onClick={onBack}>
        ← {back}
      </button>
      <div className="villages-manage-title-row">
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export type VenuePerson = { id: string; name: string; portrait?: Portrait };

export function VenuePeoplePicker({
  title,
  heading,
  back,
  onBack,
  people,
  onSelect,
  onAdd,
  addLabel,
  disabled = false,
  selectedIds,
  initialPersonId,
  children,
}: {
  title: string;
  heading?: string;
  back?: string;
  onBack?(): void;
  people: readonly VenuePerson[];
  onSelect(id: string): void;
  onAdd?: () => void;
  addLabel?: string;
  disabled?: boolean;
  selectedIds?: readonly string[];
  initialPersonId?: string;
  children?: ReactNode;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [first, setFirst] = useState(initialPersonId);
  const [size, setSize] = useState(4);
  const index = Math.max(
    0,
    people.findIndex((person) => person.id === first),
  );
  const current = Math.floor(index / size);
  const count = Math.ceil(people.length / size);
  const setPage = (page: number) => setFirst(people[page * size]?.id);

  // Only live Venue rosters use rows. Manager choices and Founding use two-column tiles.
  useLayoutEffect(() => {
    const list = grid.current;
    const roster = list?.closest(".villages-venue-roster");
    const profile = roster?.closest<HTMLElement>("." + P + "-venue-profile");
    const viewport = profile?.closest<HTMLElement>("." + P + "-venue-arrival, ." + P + "-desk-document");
    if (!list || !roster || !profile || !viewport) return;
    const measure = () => {
      if (!viewport.clientHeight) return;
      const top = list.getBoundingClientRect().top - profile.getBoundingClientRect().top;
      const height = viewport.clientHeight - top;
      const buttons = people.length * 76 + 10 <= height ? 0 : 54;
      setSize(viewport.clientWidth > 704 ? 4 : Math.min(4, Math.max(1, Math.floor((height - buttons - 8) / 76))));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(roster);
    const header = profile.querySelector("header");
    if (header) observer.observe(header);
    measure();
    return () => observer.disconnect();
  }, [people.length]);
  return (
    <section className={`${P}-directory-root villages-manage-people`} aria-label={title}>
      {heading && onBack ? (
        <VenueManageHeading title={heading} back={back} onBack={onBack} disabled={disabled}>
          {onAdd && (
            <button type="button" disabled={disabled} onClick={onAdd}>
              {addLabel}
            </button>
          )}
        </VenueManageHeading>
      ) : onAdd ? (
        <div className="villages-people-actions">
          <button type="button" disabled={disabled} onClick={onAdd}>
            {addLabel}
          </button>
        </div>
      ) : null}
      {children}
      {people.length ? (
        <div
          className={`${P}-directory-grid`}
          ref={grid}
          style={count > 1 ? { minHeight: "calc(var(--roster-row-height,0px) * " + size + ")" } : undefined}
        >
          {people.slice(current * size, (current + 1) * size).map((person) => (
            <button
              type="button"
              key={person.id}
              className={`${P}-directory-card`}
              disabled={disabled}
              aria-pressed={selectedIds?.includes(person.id)}
              onClick={() => onSelect(person.id)}
            >
              {selectedIds && (
                <span className="villages-person-selected" aria-hidden="true">
                  {selectedIds.includes(person.id) ? "✓" : ""}
                </span>
              )}
              <span aria-hidden="true">
                {person.portrait ? (
                  <AvatarFace name={person.name} portrait={person.portrait} className={`${P}-avatar`} />
                ) : (
                  <span className={`${P}-avatar villages-profile-fallback`}>
                    <VillageIcon name="people" />
                  </span>
                )}
              </span>
              <span className={`${P}-directory-text`}>
                <strong>{person.name}</strong>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="villages-manage-empty">None yet.</p>
      )}
      {count > 1 && (
        <nav className={`${P}-directory-pagination`} aria-label={`${title} pages`}>
          <button
            type="button"
            aria-label={`Previous ${title.toLowerCase()} page`}
            disabled={disabled || current === 0}
            onClick={() => setPage(current - 1)}
          >
            <PagingArrow previous />
          </button>
          <span role="status">
            {current + 1} / {count}
          </span>
          <button
            type="button"
            aria-label={`Next ${title.toLowerCase()} page`}
            disabled={disabled || current + 1 === count}
            onClick={() => setPage(current + 1)}
          >
            <PagingArrow />
          </button>
        </nav>
      )}
    </section>
  );
}
