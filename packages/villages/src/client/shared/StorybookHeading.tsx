import type { ReactNode, Ref } from "react";
import { ELEMENT_TAG as P } from "./constants.js";

export function StorybookHeading({
  as: Heading = "h1",
  children,
  ref,
  tabIndex,
}: {
  as?: "h1" | "h2";
  children: ReactNode;
  ref?: Ref<HTMLHeadingElement>;
  tabIndex?: number;
}) {
  return (
    <Heading className={`${P}-storybook-heading`} ref={ref} tabIndex={tabIndex}>
      {children}
    </Heading>
  );
}

export function StorybookSearchIcon() {
  return (
    <svg
      className={`${P}-storybook-search-icon mari-rgb-static-icon`}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="10" cy="10" r="7" />
      <path d="m15 15 6 6" />
    </svg>
  );
}
