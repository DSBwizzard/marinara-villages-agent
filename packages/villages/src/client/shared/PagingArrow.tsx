export function PagingArrow({ previous = false }: { previous?: boolean }) {
  return (
    <span aria-hidden="true">
      <svg
        className="mari-rgb-static-icon"
        viewBox="0 0 24 24"
        width="22"
        height="22"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
      >
        <path d="M3.5 12h17M14 6l6.5 6-6.5 6" transform={previous ? "rotate(180 12 12)" : undefined} />
      </svg>
    </span>
  );
}
