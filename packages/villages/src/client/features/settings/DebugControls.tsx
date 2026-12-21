import type { ReactNode } from "react";
const symbols = {
  tick: (
    <>
      <path d="m5 12 4 4L19 6" />
    </>
  ),
  done: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  play: (
    <>
      <path d="M6.5 4a1.1 1.1 0 0 1 1.6-1l12 8a1.1 1.1 0 0 1 0 2l-12 8a1.1 1.1 0 0 1-1.6-1z" />
    </>
  ),
  pause: (
    <>
      <path d="M8 5v14M16 5v14" strokeWidth="3.4" />
    </>
  ),
  arrow: (
    <>
      <path d="M3.5 12h17m-7-7 7 7-7 7" />
    </>
  ),
  right: (
    <>
      <path d="m9 5 7 7-7 7" />
    </>
  ),
  back: (
    <>
      <path d="M20 12H4m7-7-7 7 7 7" />
    </>
  ),
  loop: (
    <path d="M16 2l3.5 3.5L16 9M19 5.5H7.5A4.5 4.5 0 0 0 3 10v1m5 11-3.5-3.5L8 15M5 18.5h11.5A4.5 4.5 0 0 0 21 14v-1" />
  ),
  return: (
    <>
      <path d="M3 10a9 9 0 1 1 2 8M3 4v6h6M12 7v5l3 2" />
    </>
  ),
  moon: (
    <>
      <path d="M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2.5" />
      <path d="M3 10h18M8 3v4m8-4v4M7.5 14H8m3.7 0h.5m3.7 0h.5M7.5 17.5H8m3.7 0h.5" />
    </>
  ),
  booking: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2.5" />
      <path d="M3 10h18M8 3v4m8-4v4M8.5 15.5 11 18l4.5-5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 6.5V12l3.5 2" />
    </>
  ),
  message: (
    <>
      <path d="M14 3.5H6a3.5 3.5 0 0 0-3.5 3.5v5a3.5 3.5 0 0 0 3.5 3.5v3L10 15.5h4a3.5 3.5 0 0 0 3.5-3.5V7A3.5 3.5 0 0 0 14 3.5ZM6.5 8h7m-7 3h4M20.5 9.5a3 3 0 0 1 1 2.5v4a3 3 0 0 1-2.5 3v2.5L15 19h-4" />
    </>
  ),
  leaf: (
    <>
      <path d="M6 18C1 9 12 5 20 3c1 10-3 20-14 15ZM3 21l12-12" />
    </>
  ),
  mail: (
    <>
      <rect x="2.5" y="5" width="19" height="14" rx="2" />
      <path d="m3 6 9 7 9-7" />
    </>
  ),
  pin: (
    <>
      <path d="M19 10c0 5-7 12-7 12S5 15 5 10a7 7 0 1 1 14 0Z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  village: (
    <>
      <path d="M2 11 12 3l10 8M5 9.5V21h14V9.5M10 21v-7h4v7" />
    </>
  ),
  save: (
    <>
      <path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8 3v6h8V3M7 21v-8h10v8" />
    </>
  ),
  add: (
    <>
      <path d="M4 12h16M12 4v16" />
    </>
  ),
  tools: (
    <>
      <path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10" />
      <circle cx="9" cy="6" r="2" />
      <circle cx="15" cy="12" r="2" />
      <circle cx="9" cy="18" r="2" />
    </>
  ),
};
type SymbolName = keyof typeof symbols;
export function Icon({ name, size = 22 }: { name: SymbolName; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {symbols[name]}
    </svg>
  );
}
export function Action({
  name,
  children,
  onClick,
  disabled,
  style = "txt",
  end = false,
}: {
  name?: SymbolName;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  style?: "txt" | "go" | "outline";
  end?: boolean;
}) {
  return (
    <button type="button" className={style} onClick={onClick} disabled={disabled}>
      {name && !end && <Icon name={name} />}
      {children}
      {name && end && <Icon name={name} size={19} />}
    </button>
  );
}
export function Choice({
  children,
  detail,
  selected,
  choose,
  disabled,
}: {
  children: ReactNode;
  detail?: ReactNode;
  selected: boolean;
  choose: () => void;
  disabled?: boolean;
}) {
  return (
    <button type="button" className="option" disabled={disabled} aria-pressed={selected} onClick={choose}>
      <strong>
        {selected && <Icon name="tick" size={19} />}
        {children}
      </strong>
      {detail && <span>{detail}</span>}
    </button>
  );
}
export function ActionLine({
  name,
  title,
  detail,
  disabled,
  onClick,
}: {
  name: SymbolName;
  title: string;
  detail?: string;
  disabled?: boolean;
  onClick?: () => void;
}) {
  const contents = (
    <>
      <span className="round">
        <Icon name={name} />
      </span>
      <span className="actionwords">
        <strong>{title}</strong>
        {detail && <span>{detail}</span>}
      </span>
      <Icon name="right" size={18} />
    </>
  );
  return onClick ? (
    <button type="button" className="actionline" disabled={disabled} onClick={onClick}>
      {contents}
    </button>
  ) : (
    <summary className="actionline">{contents}</summary>
  );
}
export function Total({ icon, value, label }: { icon: SymbolName; value: number; label: string }) {
  return (
    <div>
      <span className="round">
        <Icon name={icon} size={29} />
      </span>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}
