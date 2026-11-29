import { CapabilityFrame } from "./CapabilityFrame.js";
import { ELEMENT_TAG } from "../shared/constants.js";
import { syncVillagesStyles } from "./styles.js";
import { VillagesView } from "../shell/VillagesApp.js";
import { ErrorNotice } from "../shared/ErrorNotice.js";
import { Component, type ReactNode, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

type VillagesCapabilityElement = HTMLElement & {
  capabilityProps?: Record<string, unknown>;
  capabilityRuntimeError?: string | null;
  __root?: Root | null;
};

class VillagesClientErrorBoundary extends Component<
  { element: VillagesCapabilityElement; children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    const message = "Couldn’t display this screen.";
    this.props.element.capabilityRuntimeError = message;
    this.props.element.dispatchEvent(
      new CustomEvent("marinara-capability-runtime-error", {
        detail: { message },
        bubbles: true,
      }),
    );
    console.error("Villages client capability stopped", error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className={`${ELEMENT_TAG}-root`}>
        <section className={`${ELEMENT_TAG}-panel`}>
          <ErrorNotice
            action="render"
            className={`${ELEMENT_TAG}-error`}
            message="Couldn’t display this screen. Reload the page or try again."
            diagnostic={{ code: "UNEXPECTED_CLIENT_ERROR" }}
            outcome="renderFailed"
          />
          <button
            type="button"
            className={`${ELEMENT_TAG}-button`}
            onClick={() => {
              this.props.element.capabilityRuntimeError = null;
              this.setState({ error: null });
            }}
          >
            Try again
          </button>
        </section>
      </div>
    );
  }
}

class MarinaraVillagesElement extends HTMLElement {
  declare __root: VillagesCapabilityElement["__root"];

  connectedCallback() {
    syncVillagesStyles();
    this.__root ??= createRoot(this);
    this.__root.render(
      <VillagesClientErrorBoundary element={this}>
        <CapabilityRoot element={this} />
      </VillagesClientErrorBoundary>,
    );
  }

  disconnectedCallback() {
    queueMicrotask(() => {
      if (!this.isConnected && this.__root) {
        this.__root.unmount();
        this.__root = null;
      }
      syncVillagesStyles();
    });
  }
}

/** Keep the home surface current when the host republishes capability props. */
function CapabilityRoot({ element }: { element: VillagesCapabilityElement }) {
  const [, redraw] = useState(0);
  useEffect(() => {
    const update = () => redraw((value) => value + 1);
    element.addEventListener("marinara-capability-props", update);
    return () => element.removeEventListener("marinara-capability-props", update);
  }, [element]);
  return (
    <CapabilityFrame>
      <VillagesView element={element} />
    </CapabilityFrame>
  );
}

if (!customElements.get(ELEMENT_TAG)) customElements.define(ELEMENT_TAG, MarinaraVillagesElement);
