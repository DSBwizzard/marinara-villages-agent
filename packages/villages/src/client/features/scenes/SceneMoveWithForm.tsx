import { useEffect, useRef, useState } from "react";
import { SceneActionIcon } from "./SceneActionIcon.js";

export function SceneMoveWithForm({
  name,
  access = false,
  zones,
  disabled,
  onClose,
  onAsk,
}: {
  name: string;
  access?: boolean;
  zones: { id: string; label: string }[];
  disabled: boolean;
  onClose: () => void;
  onAsk: (zoneId: string, message: string) => Promise<void>;
}) {
  const [zoneId, setZoneId] = useState("");
  const destination = useRef<HTMLSelectElement>(null);
  useEffect(() => destination.current?.focus({ preventScroll: true }), []);
  const title = access ? "Ask " + name + " for access" : "Move with " + name;
  const destinationName = zones.find(({ id }) => id === zoneId)?.label;
  const request = (access ? "Request entry during visitor hours" : "Move together now") + " — " + destinationName;
  const ready = !disabled && !!destinationName;
  return (
    <form
      autoComplete="off"
      className="villages-scene-move-with"
      role="dialog"
      aria-label={title}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void onAsk(zoneId, request);
      }}
    >
      <h3>
        <SceneActionIcon name={access ? "access" : "move"} /> {title}
      </h3>
      <label>
        Destination
        <select
          autoComplete="off"
          ref={destination}
          value={zoneId}
          onChange={(event) => setZoneId(event.target.value)}
          disabled={disabled}
        >
          <option value="">Choose a destination</option>
          {zones.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {zoneId && <p>{request}</p>}
      <footer>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" disabled={!ready}>
          Continue in Say
        </button>
      </footer>
    </form>
  );
}
