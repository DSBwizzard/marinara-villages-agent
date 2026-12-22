import { readPlayerIdentity } from "./player-identity.js";
import type { VillageState } from "../models/world.js";
import type { RepairRecord, RepairRequest } from "../../../shared/contracts/repair.js";
import { cardCharacters } from "./visitors.js";
import { continuityActor } from "./continuity-actors.js";
import { isPerspective, latestPerspectives, relationshipKey } from "./continuity.js";
import { badRequest, conflict } from "./errors.js";

export function relationshipRepairRecords(state: VillageState, personId?: string): RepairRecord[] {
  const people = [
    { id: "player", name: readPlayerIdentity(state).name || "You" },
    ...cardCharacters(state).map((p) => ({ id: p.characterId, name: p.cardSnapshot.name })),
  ];
  const perspectives = latestPerspectives(state.continuity);
  return cardCharacters(state).flatMap((owner) =>
    people.flatMap((subject) => {
      if (
        subject.id === owner.characterId ||
        (personId && owner.characterId !== personId && !(personId === "player" && subject.id === "player"))
      )
        return [];
      const actor = continuityActor(state, owner.characterId)!,
        target = continuityActor(state, subject.id)!,
        key = relationshipKey(actor, target);
      return [
        {
          id: JSON.stringify(["relationship", owner.characterId, subject.id]),
          topic: "people",
          title: `${owner.cardSnapshot.name} → ${subject.name}`,
          summary: "Private Perspective",
          source: [],
          actions: [{ id: "correct", label: "Modify" }],
          related: [],
          revision: perspectives.get(key)?.createdRevision ?? 0,
          fields: [
            {
              key: "perspective",
              label: "Perspective",
              type: "text",
              multiline: true,
              value: perspectives.get(key)?.text ?? "",
            },
          ],
        } satisfies RepairRecord,
      ];
    }),
  );
}

export function applyRelationshipRepair(
  state: VillageState,
  ownerId: string,
  subjectId: string,
  request: RepairRequest,
  at: string,
) {
  const owner = cardCharacters(state).find((p) => p.characterId === ownerId),
    actor = owner && continuityActor(state, ownerId),
    subject = continuityActor(state, subjectId);
  if (
    !actor ||
    !subject ||
    ownerId === subjectId ||
    !["player", ...cardCharacters(state).map((p) => p.characterId)].includes(subjectId)
  )
    throw conflict("Choose a supported relationship direction.");
  const text = request.values.perspective;
  if (text !== "" && !isPerspective(text))
    throw badRequest("Use a short private Perspective or leave it empty to clear it.");
  const key = relationshipKey(actor, subject),
    baselines = state.continuity.relationshipBaselines ?? {};
  const revision = state.continuity.revision + 1;
  const relationshipBaselines = {
    ...baselines,
    [key]: {
      owner: { id: actor.id, incarnation: actor.incarnation },
      subject: { id: subject.id, incarnation: subject.incarnation },
      operationId: request.operationId,
      at,
      createdRevision: revision,
      text,
    },
  };
  state.continuity = { ...state.continuity, revision, relationshipBaselines };
}
