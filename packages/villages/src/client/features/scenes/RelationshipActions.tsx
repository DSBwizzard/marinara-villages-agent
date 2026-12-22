import { personalTerms, type PersonalChoice, type RelationshipView } from "../../../shared/contracts/relationships.js";
import { request } from "../../shared/api.js";
import { useEffect, useState } from "react";

export function RelationshipActions({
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
  onSend: (proposal: PersonalChoice) => void;
}) {
  const [choices, setChoices] = useState<PersonalChoice[]>();
  const [otherDates, setOtherDates] = useState<{ exclusive: boolean; name: string }[]>([]);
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
  return (
    <div className="villages-scene-move-with" role="dialog" aria-label={"Relationship with " + name}>
      <h3>Relationship with {name}</h3>
      {otherDates.map((row) => (
        <p key={row.name}>
          {row.exclusive ? "You promised exclusivity to" : "You’re dating"} {row.name}.
        </p>
      ))}
      {!choices ? (
        <p>Loading relationship…</p>
      ) : !choices.length ? (
        <p>No changes available.</p>
      ) : (
        choices.map((choice) => (
          <p key={choice}>
            <button type="button" disabled={disabled} onClick={() => onSend(choice)}>
              {choice === "separate" ? "Break up" : personalTerms[choice]}
            </button>
          </p>
        ))
      )}
      <button type="button" onClick={onClose}>
        Cancel
      </button>
    </div>
  );
}
