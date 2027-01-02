import type { VillageRoutes, VillageReply, VillageRequest } from "../../adapters/http/routes.js";
import { z } from "zod";
import { type CharacterParams, fail, readCharacterId } from "../../adapters/http/route-support.js";
import { badRequest } from "../../domain/rules/errors.js";
import { buildVillageAgendas, clearVillagerAgenda, rebuildResidentAgendas } from "../residents/resident-agendas.js";
import { buildVillageSnapshot } from "../world/snapshot.js";
import { mutateVillageState, readVillageState } from "../world/village-store.js";
import { offerVisitorLodging } from "../../domain/rules/visitors.js";
import {
  chooseStartingLore,
  clarifyRelationships,
  readRelationshipsInspect,
  readRelationshipsView,
} from "./relationships.js";
import { applyVillagerRefresh, previewVillagerRefresh } from "./resident-cards.js";
import { addVillager, editIdentityDescription, removeVillager, setVisitor } from "./resident-roster.js";
import { generateResidentSignature, readResidentSignature } from "./resident-signature.js";
import { socialMail } from "./social-mail.js";
import { continuityWishes } from "../../domain/rules/continuity-library.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import {
  playerAgenda,
  agendaWeek,
  cancelAgendaAppointment,
  confirmAgendaAppointment,
  mailPlanningOptions,
} from "../../domain/rules/agenda-overview.js";
import { readKeepsakes } from "../../domain/rules/mailbox-view.js";
import { villageWorldScope } from "../../domain/rules/village-identity.js";
import { keepsakeArt } from "./keepsake-art.js";
import { readNpcPeople } from "../../domain/rules/npc-encounters.js";

export function registerRelationshipRoutes(engine: VillageRoutes) {
  const scopeQuery = z.object({ scope: z.string().regex(/^[a-f0-9]{64}$/) });
  engine.get("/keepsakes", async (request, reply) => {
    try {
      const { scope } = scopeQuery.parse(request.query);
      const state = await readVillageState({ memories: true });
      if (villageWorldScope(state) !== scope) throw badRequest("The Village changed. Open Keepsakes again.");
      return { keepsakes: readKeepsakes(state) };
    } catch (error) {
      return fail(reply, error, "read Keepsakes");
    }
  });
  async function illustration(request: VillageRequest<{ Params: { id: string } }>, reply: VillageReply) {
    try {
      const { scope } = scopeQuery.parse(request.query);
      return await keepsakeArt(scope, z.string().min(1).max(160).parse(request.params.id), request.method === "POST");
    } catch (error) {
      return fail(reply, error, "open Keepsake illustration");
    }
  }
  engine.get("/keepsakes/:id/illustration", illustration);
  engine.post("/keepsakes/:id/illustration", illustration);
  engine.get<{ Params: { characterId: string } }>("/villagers/:characterId/wishes", async (request, reply) => {
    try {
      const state = await readVillageState({ memories: true });
      if (!state.villagers.some((resident) => resident.characterId === request.params.characterId))
        throw badRequest("Choose a resident.");
      return {
        wishes: continuityWishes(state, request.params.characterId, false, villageNow().toISOString(), "journal"),
      };
    } catch (error) {
      return fail(reply, error, "read known Wishes");
    }
  });
  engine.get<{ Params: { characterId: string } }>("/villagers/:characterId/wishes/inspect", async (request, reply) => {
    try {
      const state = await readVillageState({ memories: true });
      const resident = state.villagers.find((r) => r.characterId === request.params.characterId);
      if (!resident) throw badRequest("Choose a resident.");
      return { wishes: continuityWishes(state, resident.characterId, true, villageNow().toISOString()) };
    } catch (error) {
      return fail(reply, error, "inspect Wishes");
    }
  });
  engine.get<{ Querystring: { scope: string; actorId: string } }>("/mailbox/planning", async (request, reply) => {
    try {
      reply.header("Cache-Control", "no-store");
      const world = await readVillageState({ memories: true });
      if (villageWorldScope(world) !== request.query.scope) throw badRequest("Open this Village’s mailbox.");
      return mailPlanningOptions(
        world,
        readCharacterId(request.query.actorId),
        villageNow(world.clock?.advanceMs ?? 0),
      );
    } catch (error) {
      return fail(reply, error, "reading meeting places");
    }
  });
  engine.get("/mailbox", async (request, reply) => {
    try {
      return await socialMail().readMailbox(request.query);
    } catch (error) {
      return fail(reply, error, "read Mailbox");
    }
  });
  engine.post("/mailbox/threads", async (request, reply) => {
    try {
      return await socialMail().send(request.body);
    } catch (error) {
      return fail(reply, error, "send personal mail");
    }
  });
  engine.get<{ Params: { threadId: string; messageId: string }; Querystring: { scope?: string; token?: string } }>(
    "/mailbox/threads/:threadId/messages/:messageId",
    async (request, reply) => {
      try {
        const { scope, token } = z
          .object({ scope: z.string().regex(/^[a-f0-9]{64}$/), token: z.string().regex(/^[a-f0-9]{64}$/) })
          .parse(request.query);
        return await socialMail().getLetter(request.params.threadId, request.params.messageId, scope, token);
      } catch (error) {
        return fail(reply, error, "read personal letter");
      }
    },
  );
  engine.post<{ Params: { threadId: string } }>("/mailbox/threads/:threadId/messages", async (request, reply) => {
    try {
      return await socialMail().send(request.body, request.params.threadId);
    } catch (error) {
      return fail(reply, error, "reply to personal mail");
    }
  });
  engine.post<{ Params: { threadId: string } }>("/mailbox/threads/:threadId/read", async (request, reply) => {
    try {
      const { messageId, scope, token } = z
        .object({
          messageId: z.string().min(1),
          scope: z.string().regex(/^[a-f0-9]{64}$/),
          token: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .parse(request.body);
      return await socialMail().readLetter(request.params.threadId, messageId, scope, token);
    } catch (error) {
      return fail(reply, error, "read personal thread");
    }
  });
  engine.post<{ Params: { threadId: string; messageId: string } }>(
    "/mailbox/threads/:threadId/messages/:messageId/retry",
    async (request, reply) => {
      try {
        const digest = z.string().regex(/^[a-f0-9]{64}$/u);
        // A stop body has no requestId, so even older retry handlers must reject it.
        const body = z
          .union([
            z.object({ scope: digest, token: digest, requestId: z.string() }).strict(),
            z.object({ scope: digest, token: digest, cancel: digest }).strict(),
          ])
          .parse(request.body);
        return await socialMail().retry(
          request.params.threadId,
          request.params.messageId,
          "requestId" in body ? body.requestId : "stop",
          body.scope,
          body.token,
          "cancel" in body ? body.cancel : undefined,
        );
      } catch (error) {
        return fail(reply, error, "retry personal mail");
      }
    },
  );
  engine.post("/relationships/starting-lore", async (request, reply) => {
    try {
      return await chooseStartingLore(request.body);
    } catch (error) {
      return fail(reply, error, "prepare starting lore");
    }
  });
  engine.post("/relationships/clarifications", async (request, reply) => {
    try {
      return await clarifyRelationships(request.body);
    } catch (error) {
      return fail(reply, error, "clarify starting history");
    }
  });
  engine.get("/relationships", async (_request, reply) => {
    try {
      return await readRelationshipsView();
    } catch (error) {
      return fail(reply, error, "read relationships");
    }
  });

  engine.get("/relationships/inspect", async (_request, reply) => {
    try {
      return await readRelationshipsInspect();
    } catch (error) {
      return fail(reply, error, "inspect relationships");
    }
  });
}
export function registerResidentRoutes(engine: VillageRoutes) {
  const app = engine;
  const scopeId = z.string().regex(/^[a-f0-9]{64}$/);
  const npcQuery = z
    .object({
      scope: scopeId,
      query: z.string().max(200).optional(),
      cursor: z
        .string()
        .regex(/^[a-f0-9]{64}:\d{1,12}$/)
        .optional(),
    })
    .strict();
  app.get("/npcs", async (request, reply) => {
    try {
      return readNpcPeople(await readVillageState({ memories: true }), npcQuery.parse(request.query));
    } catch (error) {
      return fail(reply, error, "reading people met");
    }
  });
  app.put<{ Params: CharacterParams }>("/visitors/:characterId", async (request, reply) => {
    try {
      const { scope, enabled } = z.object({ scope: scopeId, enabled: z.boolean() }).strict().parse(request.body);
      await setVisitor(readCharacterId(request.params.characterId), scope, enabled);
      return await buildVillageSnapshot();
    } catch (error) {
      return fail(reply, error, "updating visits");
    }
  });
  app.post<{ Params: CharacterParams }>("/visitors/:characterId/move-in", async (request, reply) => {
    try {
      const { scope } = z.object({ scope: scopeId }).strict().parse(request.body);
      await addVillager(readCharacterId(request.params.characterId), undefined, undefined, { kind: "visitor", scope });
      return await buildVillageSnapshot();
    } catch (error) {
      return fail(reply, error, "moving a Visitor in");
    }
  });
  app.post<{ Params: CharacterParams }>("/visitors/:characterId/host", async (request, reply) => {
    try {
      const id = readCharacterId(request.params.characterId);
      const { scope, trip } = z.object({ scope: scopeId, trip: z.string().datetime() }).strict().parse(request.body);
      await mutateVillageState(
        (state) => {
          if (villageWorldScope(state) !== scope) throw badRequest("The Village changed. Refresh People.");
          offerVisitorLodging(state, id, trip, villageNow(state.clock?.advanceMs ?? 0));
        },
        { memories: true },
      );
      return await buildVillageSnapshot();
    } catch (error) {
      return fail(reply, error, "offering overnight lodging");
    }
  });
  app.patch<{ Params: CharacterParams; Body: unknown }>(
    "/villagers/:characterId/description",
    async (request, reply) => {
      try {
        await editIdentityDescription(readCharacterId(request.params.characterId), request.body);
        return await buildVillageSnapshot();
      } catch (error) {
        return fail(reply, error, "editing a Villager description");
      }
    },
  );
  app.post<{ Body: { characterId?: unknown; admission?: unknown; spriteSetupRevision?: number; scope?: unknown } }>(
    "/villagers",
    async (request, reply) => {
      try {
        const scope = scopeId.safeParse(request.body?.scope);
        if (!scope.success) throw badRequest("Reopen People in the current Village.");
        await addVillager(
          readCharacterId(request.body?.characterId),
          request.body?.spriteSetupRevision,
          request.body?.admission,
          { kind: "library", scope: scope.data },
        );
        return await buildVillageSnapshot();
      } catch (error) {
        return fail(reply, error, "adding a villager");
      }
    },
  );
  app.get<{ Params: CharacterParams }>("/villagers/:characterId/refresh", async (request, reply) => {
    try {
      return await previewVillagerRefresh(readCharacterId(request.params.characterId));
    } catch (error) {
      return fail(reply, error, "previewing a villager refresh");
    }
  });
  app.get<{ Params: CharacterParams }>("/villagers/:characterId/signature", async (request, reply) => {
    try {
      return await readResidentSignature(readCharacterId(request.params.characterId));
    } catch (error) {
      return fail(reply, error, "reading a Villager signature");
    }
  });
  app.post<{ Params: CharacterParams; Body: unknown }>("/villagers/:characterId/signature", async (request, reply) => {
    try {
      return await generateResidentSignature(readCharacterId(request.params.characterId), request.body);
    } catch (error) {
      return fail(reply, error, "generating a Villager signature");
    }
  });
  app.post<{ Params: CharacterParams }>("/villagers/:characterId/refresh", async (request, reply) => {
    try {
      return await applyVillagerRefresh(readCharacterId(request.params.characterId));
    } catch (error) {
      return fail(reply, error, "refreshing a villager snapshot");
    }
  });
  app.delete<{ Params: CharacterParams }>("/villagers/:characterId", async (request, reply) => {
    try {
      await removeVillager(readCharacterId(request.params.characterId));
      return await buildVillageSnapshot();
    } catch (error) {
      return fail(reply, error, "removing a villager");
    }
  });
}
export function registerAgendaRoutes(engine: VillageRoutes) {
  const app = engine;

  app.get<{ Querystring: { characterId?: string; inspect?: string; player?: string } }>(
    "/agendas",
    async (request, reply) => {
      try {
        if (request.query.player === "true" || request.query.characterId !== undefined) {
          reply.header("Cache-Control", "no-store");
          const state = await readVillageState({ memories: true });
          const now = villageNow(state.clock?.advanceMs ?? 0);
          if (request.query.player === "true") return playerAgenda(state, now);
          return agendaWeek(state, readCharacterId(request.query.characterId), now, request.query.inspect === "true");
        }
        return { villagers: await buildVillageAgendas() };
      } catch (error) {
        return fail(reply, error, "reading Agendas");
      }
    },
  );
  app.post<{ Params: CharacterParams }>("/agendas/:characterId/appointments", async (request, reply) => {
    try {
      const id = readCharacterId(request.params.characterId);
      const command = z
        .object({ token: z.string().regex(/^[a-f0-9]{64}$/u), cancel: z.literal(true).optional() })
        .strict()
        .safeParse(request.body);
      if (!command.success) throw badRequest("Choose an appointment from the Agenda.");
      const { token, cancel } = command.data;
      const state = await mutateVillageState(
        (world) => {
          const now = villageNow(world.clock?.advanceMs ?? 0);
          if (cancel) cancelAgendaAppointment(world, id, token, now);
          else confirmAgendaAppointment(world, id, token, now);
        },
        { memories: true },
      );
      return agendaWeek(state, id, villageNow(state.clock?.advanceMs ?? 0), false);
    } catch (error) {
      return fail(reply, error, "confirming an appointment");
    }
  });
  app.post<{ Params: CharacterParams; Body: { actionId?: unknown; rebuild?: unknown; characterIds?: unknown } }>(
    "/agendas/:characterId/regenerate",
    async (request, reply) => {
      try {
        if (typeof request.body?.actionId !== "string" || !/^[a-zA-Z0-9-]{1,100}$/.test(request.body.actionId))
          throw badRequest("Choose an agenda request identity.");
        const id = readCharacterId(request.params.characterId);
        if (request.body.rebuild === true) {
          const scope = request.body.characterIds;
          if (!Array.isArray(scope) || scope.length > 12)
            throw badRequest("Choose distinct residents whose Agendas should be rebuilt.");
          const ids = scope.map(readCharacterId);
          if (!ids.includes(id) || new Set(ids).size !== ids.length)
            throw badRequest("Choose distinct residents whose Agendas should be rebuilt.");
          await rebuildResidentAgendas(ids, request.body.actionId);
          return reply.code(202).send({ actionId: request.body.actionId });
        }
        await clearVillagerAgenda(id, request.body.actionId);
        return { villagers: await buildVillageAgendas() };
      } catch (error) {
        return fail(reply, error, "regenerating a villager's agenda");
      }
    },
  );
}
