import { useEffect, useRef, useState } from "react";
import { SceneActionIcon } from "./SceneActionIcon.js";

export function SceneMoveWithForm({
  name,
  access = false,
  zones,
  disabled,
  onClose,
  onDiscuss,
  onAsk,
}: {
  name: string;
  access?: boolean;
  zones: { id: string; label: string }[];
  disabled: boolean;
  onClose: () => void;
  onDiscuss?: (message: string) => void;
  onAsk: (zoneId: string, message: string) => Promise<void>;
}) {
  const [zoneId, setZoneId] = useState("");
  const [message, setMessage] = useState("");
  const destination = useRef<HTMLSelectElement>(null);
  useEffect(() => destination.current?.focus({ preventScroll: true }), []);
  const title = access ? "Ask " + name + " for access" : "Move with " + name;
  const destinationName = zones.find(({ id }) => id === zoneId)?.label;
  const request = (access ? "Request entry during visitor hours" : "Move together now") + " — " + destinationName;
  const ready = !disabled && !!destinationName && !message.trim();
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
      <label>
        Discuss in Say (optional)
        <textarea
          autoComplete="off"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          maxLength={4000}
          disabled={disabled}
        />
      </label>
      {zoneId && <p>{request}</p>}
      {message.trim() && <p>Discuss these words in Say. Clear them to ask for the selected terms.</p>}
      <footer>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          disabled={disabled || !message.trim() || !onDiscuss}
          title={onDiscuss ? "Move these words to Say" : "Finish your current draft first"}
          onClick={() => onDiscuss?.(message)}
        >
          Discuss instead
        </button>
        <button type="submit" disabled={!ready}>
          Ask {name}
        </button>
      </footer>
    </form>
  );
}
