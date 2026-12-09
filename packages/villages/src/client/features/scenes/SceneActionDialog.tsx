import { useEffect, useState } from "react";
import type { SceneAction } from "../../../shared/contracts/village.js";
import { messageFrom, request } from "../../shared/api.js";
import { ModalDialog } from "../../shared/ModalDialog.js";

type RoomChoice = { id: string; text: string };
type RoomActions = { details: RoomChoice[]; repairs: RoomChoice[] };

export function SceneActionDialog({
  sceneId,
  kind,
  residents = [],
  token,
  disabled,
  onClose,
  onSend,
}: {
  sceneId: string;
  kind: "offer" | "room" | "approach";
  residents?: { id: string; name: string }[];
  token?: string;
  disabled: boolean;
  onClose: () => void;
  onSend: (action: SceneAction, message: string) => Promise<boolean | undefined>;
}) {
  const [options, setOptions] = useState<RoomActions>();
  const [error, setError] = useState("");
  const [target, setTarget] = useState("");
  const [operation, setOperation] = useState<"change" | "repair">("change");
  const [actorId, setActorId] = useState(residents[0]?.id ?? "");
  const title =
    kind === "offer"
      ? token
        ? "Discuss offer"
        : "Ask about an offer"
      : kind === "room"
        ? "Change this place"
        : "Approach someone";
  useEffect(() => {
    if (kind !== "room") return;
    const abort = new AbortController();
    void request<RoomActions>("/rooms/" + encodeURIComponent(sceneId) + "/room-actions", { signal: abort.signal })
      .then((result) => {
        if (!abort.signal.aborted) setOptions(result);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(messageFrom(cause, "Unable to load Room actions."));
      });
    return () => abort.abort();
  }, [kind, sceneId]);
  return (
    <ModalDialog compact focusHeaderOnMobile title={title} onClose={onClose} className="villages-scene-appointment">
      <form
        autoComplete="off"
        onSubmit={async (event) => {
          event.preventDefault();
          if (
            disabled ||
            (kind === "room" && (!options || (operation === "repair" && !target))) ||
            (kind === "offer" && !actorId)
          )
            return;
          const message = String(new FormData(event.currentTarget).get("message") ?? "").trim();
          if (!message) return;
          const action: SceneAction =
            kind === "offer"
              ? { kind, actorId, ...(token ? { token } : {}) }
              : kind === "room"
                ? { kind, operation, ...(target ? { target } : {}) }
                : { kind };
          if (await onSend(action, message)) onClose();
        }}
      >
        {error && <p role="alert">{error}</p>}
        {kind === "offer" && (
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
        )}
        {kind === "room" &&
          (options ? (
            <>
              <label>
                Action
                <select
                  autoComplete="off"
                  value={operation}
                  onChange={(event) => {
                    setOperation(event.target.value === "repair" ? "repair" : "change");
                    setTarget("");
                  }}
                >
                  <option value="change">Change a detail</option>
                  {options.repairs.length > 0 && <option value="repair">Repair damage</option>}
                </select>
              </label>
              <label>
                Target
                <select autoComplete="off" value={target} onChange={(event) => setTarget(event.target.value)}>
                  <option value="">{operation === "repair" ? "Choose damage" : "New detail"}</option>
                  {(operation === "repair" ? options.repairs : options.details).map(({ id, text }) => (
                    <option key={id} value={id}>
                      {text}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            !error && <p role="status">Loading Room actions…</p>
          ))}
        <label>
          {kind === "offer" ? "What do you say?" : "What do you try?"}
          <textarea autoComplete="off" name="message" maxLength={4000} required />
        </label>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" disabled={disabled || (kind === "room" && !options)}>
          Send
        </button>
      </form>
    </ModalDialog>
  );
}
