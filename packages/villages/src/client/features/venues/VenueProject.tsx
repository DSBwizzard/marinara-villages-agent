import { useState } from "react";
import type { PlaceProject } from "../../../shared/contracts/village.js";
import { messageFrom, request } from "../../shared/api.js";
import { ModalDialog } from "../../shared/ModalDialog.js";
import { ELEMENT_TAG as P } from "../../shared/constants.js";

type Draft = Omit<PlaceProject, "venueId" | "at">;

export function VenueProject({
  scope,
  venueId,
  project: current,
  epoch,
  onSaved,
}: {
  scope: string;
  venueId: string;
  project?: PlaceProject;
  epoch: number;
  onSaved: (saved: PlaceProject) => void;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const button = P + "-button";
  return (
    <section className={P + "-venue-project"} aria-label="Project at this Venue">
      {current && (
        <>
          <p>
            <strong>
              {current.finished ? "Finished" : "In progress"} — {current.goal}
            </strong>
            {current.together && (
              <>
                <br />
                {current.together}
              </>
            )}
          </p>
          {current.progress && <p>{current.progress}</p>}
          {!current.finished && current.next && (
            <p>
              <strong>Next</strong> — {current.next}
            </p>
          )}
        </>
      )}
      <button
        className={button}
        type="button"
        onClick={() => {
          setProblem("");
          setDraft(current ?? { revision: 0, goal: "", together: "", next: "", progress: "", finished: false });
        }}
      >
        {current ? "Update project" : "Start a project"}
      </button>
      {draft && (
        <ModalDialog
          title="Project at this Venue"
          scrollBody
          compact
          dismissible={!saving}
          showCloseButton={!saving}
          onClose={() => setDraft(undefined)}
        >
          <form
            inert={saving}
            autoComplete="off"
            className={P + "-project-form"}
            onSubmit={async (event) => {
              event.preventDefault();
              if (saving || !draft.goal.trim()) return;
              setSaving(true);
              setProblem("");
              try {
                const { goal, together, progress, next, finished } = draft;
                const saved = await request<PlaceProject>("/venues/" + encodeURIComponent(venueId) + "/project", {
                  method: "PUT",
                  body: JSON.stringify({
                    scope,
                    epoch,
                    expectedRevision: draft.revision,
                    note: { goal, together, progress, next, finished },
                  }),
                });
                onSaved(saved);
                setDraft(undefined);
              } catch (error) {
                setProblem(messageFrom(error, "Could not save the project. Keep your edits and try again."));
              } finally {
                setSaving(false);
              }
            }}
          >
            <p>
              Your notes stay with this Venue. Only you see them. Ask someone to help in a Scene. Use Do for changes to
              the room.
            </p>
            <label>
              Project
              <input
                required
                maxLength={160}
                value={draft.goal}
                onChange={(e) => setDraft({ ...draft, goal: e.target.value })}
              />
            </label>
            <label>
              Who helped
              <input
                maxLength={160}
                value={draft.together}
                onChange={(e) => setDraft({ ...draft, together: e.target.value })}
              />
            </label>
            <label>
              What changed
              <textarea
                rows={4}
                maxLength={2000}
                value={draft.progress}
                onChange={(e) => setDraft({ ...draft, progress: e.target.value })}
              />
            </label>
            <label>
              Next step
              <input
                maxLength={320}
                value={draft.next}
                onChange={(e) => setDraft({ ...draft, next: e.target.value })}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.finished}
                onChange={(e) => setDraft({ ...draft, finished: e.target.checked })}
              />{" "}
              Finished
            </label>
            {problem && <p role="alert">{problem}</p>}
            <button type="submit" disabled={saving || !draft.goal.trim()} className={button}>
              {saving ? "Saving…" : "Save project"}
            </button>
          </form>
        </ModalDialog>
      )}
    </section>
  );
}
