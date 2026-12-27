import { useState } from "react";
import type { SceneAction } from "../../../shared/contracts/village.js";
import { ModalDialog } from "../../shared/ModalDialog.js";

export function SceneActionDialog({
  residents,
  token,
  disabled,
  onClose,
  onSend,
}: {
  residents: { id: string; name: string }[];
  token: string;
  disabled: boolean;
  onClose: () => void;
  onSend: (action: SceneAction, message: string) => Promise<boolean | undefined>;
}) {
  const [actorId, setActorId] = useState(residents[0]?.id ?? "");
  return (
    <ModalDialog
      compact
      focusHeaderOnMobile
      title="Discuss appointment"
      onClose={onClose}
      className="villages-scene-appointment"
    >
      <form
        autoComplete="off"
        onSubmit={async (event) => {
          event.preventDefault();
          if (disabled || !actorId || !token) return;
          const message = String(new FormData(event.currentTarget).get("message") ?? "").trim();
          if (!message) return;
          if (await onSend({ kind: "offer", actorId, token }, message)) onClose();
        }}
      >
        <label>
          Resident
          <select autoComplete="off" value={actorId} onChange={(event) => setActorId(event.target.value)}>
            {residents.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          What do you say?
          <textarea autoComplete="off" name="message" maxLength={4000} required />
        </label>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" disabled={disabled}>
          Send
        </button>
      </form>
    </ModalDialog>
  );
}
