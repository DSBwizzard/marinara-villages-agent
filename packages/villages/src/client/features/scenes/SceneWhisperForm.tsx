import { useEffect, useRef, useState } from "react";
import { SceneActionIcon } from "./SceneActionIcon.js";

export function SceneWhisperForm({
  name,
  disabled,
  onClose,
  onSend,
}: {
  name: string;
  disabled: boolean;
  onClose: () => void;
  onSend: (message: string) => Promise<void>;
}) {
  const [message, setMessage] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus({ preventScroll: true }), []);
  const title = "Whisper to " + name;
  const ready = !disabled && !!message.trim();
  return (
    <form
      className="villages-scene-move-with"
      role="dialog"
      aria-label={title}
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void onSend(message);
      }}
    >
      <h3>
        <SceneActionIcon name="whisper" /> {title}
      </h3>
      <p>Only {name} can hear your words.</p>
      <label>
        What do you say?
        <textarea
          autoComplete="off"
          ref={field}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          maxLength={4000}
          disabled={disabled}
        />
      </label>
      <footer>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" disabled={!ready}>
          Send whisper
        </button>
      </footer>
    </form>
  );
}
