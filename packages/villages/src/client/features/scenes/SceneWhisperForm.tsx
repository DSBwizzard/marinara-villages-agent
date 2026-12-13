import { personalTerms, type PersonalChoice, type RelationshipView } from "../../../shared/contracts/relationships.js";
import { request } from "../../shared/api.js";
import { useEffect, useRef, useState } from "react";
import { SceneActionIcon } from "./SceneActionIcon.js";

export function SceneWhisperForm({
  actorId,
  name,
  disabled,
  onClose,
  onSend,
}: {
  actorId: string;
  name: string;
  disabled: boolean;
  onClose: () => void;
  onSend: (message: string, proposal?: PersonalChoice) => Promise<void>;
}) {
  const [message, setMessage] = useState("");
  const [choices, setChoices] = useState<PersonalChoice[]>([]);
  const [otherDates, setOtherDates] = useState<{ exclusive: boolean; name: string }[]>([]);
  const [proposal, setProposal] = useState<PersonalChoice>();
  useEffect(() => {
    const controller = new AbortController();
    void request<RelationshipView>("/relationships", { signal: controller.signal })
      .then((view) => {
        if (controller.signal.aborted) return;
        setOtherDates(
          (view.profiles ?? [])
            .filter((p) => p.characterId !== actorId && p.dating)
            .map((p) => ({ name: p.name, exclusive: p.dating === "exclusive" })),
        );
        setChoices(view.profiles?.find((p) => p.characterId === actorId)?.choices ?? []);
      })
      .catch(() => {
        if (!controller.signal.aborted) setChoices([]);
      });
    return () => controller.abort();
  }, [actorId]);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus({ preventScroll: true }), [proposal]);
  const title = "Whisper to " + name;
  const ready = !disabled && (!!proposal || !!message.trim());
  return (
    <form
      className="villages-scene-move-with"
      role="dialog"
      aria-label={title}
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void onSend(proposal ? personalTerms[proposal] : message, proposal);
      }}
    >
      <h3>
        <SceneActionIcon name="whisper" /> {title}
      </h3>
      <p>Only {name} can hear your words.</p>
      {!!choices.length && (
        <label>
          Private conversation
          <select
            disabled={disabled || !!message.trim()}
            value={proposal ?? ""}
            onChange={(e) => setProposal(choices.find((k) => k === e.target.value))}
          >
            <option value="">Whisper in your own words</option>
            {choices.map((k) => (
              <option key={k} value={k}>
                {personalTerms[k]}
              </option>
            ))}
          </select>
        </label>
      )}
      {(proposal === "date" || proposal === "exclusive") &&
        otherDates.some((d) => d.exclusive || proposal === "exclusive") && (
          <p role="alert">
            This conflicts with your current relationship with{" "}
            {otherDates
              .filter((d) => d.exclusive || proposal === "exclusive")
              .map((d) => d.name)
              .join(", ")}
            . Sending this keeps those commitments in place.
          </p>
        )}
      {proposal ? (
        <p>
          {proposal === "separate" || proposal === "stopSharing"
            ? "This ends the arrangement when sent."
            : "They can agree or decline. This changes only the selected arrangement."}
        </p>
      ) : (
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
      )}
      <footer>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" disabled={!ready}>
          {proposal ? personalTerms[proposal] : "Send whisper"}
        </button>
      </footer>
    </form>
  );
}
