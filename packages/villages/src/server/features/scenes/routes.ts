import { sceneRoomActionOptions } from "../../domain/rules/narration-circumstance.js";
import { sceneActionInput } from "../../domain/decoding/narration-submission.js";
import { trespassReactionIdPattern } from "../../domain/models/scene-model.js";
import { validSceneComposition, validSceneSayLength } from "../../../shared/helpers/scene-composer.js";
import { villagesDebugAgentsEnabled } from "../../adapters/engine/runtime-host.js";
import {
  fail,
  readChatId,
  readMessage,
  readPlaceId,
  readSceneRevision,
  readSubmissionId,
  type VenueTurnBody,
} from "../../adapters/http/route-support.js";
import { operationSummary } from "../../adapters/operations/operation-context.js";

import { badRequest, notFound } from "../../domain/rules/errors.js";
import { readMovementCompanions } from "../../domain/rules/scene-trespass.js";
import { publicSceneChanges } from "../../domain/rules/scene-public.js";
import { readVenueOperation } from "../../jobs/venue-coordinator.js";
import { assertFoundedVillageReady } from "../founding/preparation.js";
import {
  closeVenueSessionWithReceipts,
  continueVenueWithoutGreeting,
  discardVenueVisitDebug,
  dismissFailedTurn,
  enterVenue,
  greetVenue,
  leaveVenueSession,
  moveVenueZone,
  reactToTrespass,
  retryReply,
  sendVenueTurn,
  travelVenue,
} from "./venue-session.js";
import { dismissSceneNotice, readSceneChanges, readSceneErrorDetails, replaySceneChanges } from "./changes.js";
import { activeVenueSession, requireLiveVenueSession, touchVenueSession } from "./live-session.js";
import { readVillageState, mutateVillageState } from "../world/village-store.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import { acceptSceneAccess, sceneOfferChoices } from "../../domain/rules/scene-offers.js";
import { scenePlan } from "../../domain/decoding/agenda-codec.js";
import { sceneAccessRequest } from "../../domain/decoding/narration-submission.js";
import { contactPosition } from "../../domain/rules/venue-contact.js";
import { agendaDateKey } from "../../domain/rules/agenda-week.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import {
  sceneAgendaPlaces,
  sceneAppointmentChoices,
  suggestedPlanning,
  suggestedMeetingTimes,
  playerTimes,
} from "../../domain/rules/agenda-overview.js";
import { readVenueVisit } from "./archive.js";
import { sceneQueries } from "./services.js";
import type { FastifyInstance } from "fastify";

function readPlayerOperationId(value: unknown) {
  const id = readSubmissionId(value);
  if (trespassReactionIdPattern.test(id)) throw badRequest("This request ID belongs to a Scene encounter.");
  return id;
}

export function registerSceneEntryRoutes(engine: FastifyInstance) {
  const app = engine;
  app.get<{ Params: { id: string }; Querystring: { actorId?: string } }>(
    "/rooms/:id/planning",
    async (request, reply) => {
      try {
        const scene = await requireLiveVenueSession(readChatId(request.params.id));
        const world = await readVillageState({ memories: true });
        const now = villageNow(world.clock?.advanceMs ?? 0);
        const actorId = request.query.actorId;
        const residents = world.villagers
          .filter(
            (v) =>
              v.agenda &&
              (!actorId || v.characterId === actorId) &&
              scene.activeIds.includes(v.characterId) &&
              contactPosition(scene, v.characterId) === scene.zoneId,
          )
          .map((v) => ({ id: v.characterId, name: v.cardSnapshot.name }));
        const places = sceneAgendaPlaces(
          world,
          scene,
          actorId ? residents.map(({ id }) => id) : ["player"],
          Object.values(world.worldPlaces.places),
          now,
        )
          .map(({ id, name, zones }) => ({
            id,
            name,
            zones: zones.filter((z) => z.speakers.includes(actorId ?? "player")).map(({ id, name }) => ({ id, name })),
          }))
          .filter((place) => place.zones.length);
        return {
          residents,
          places,
          ...(actorId &&
            residents.length && { suggestions: suggestedMeetingTimes(world, scene, actorId, now, places) }),
          myTimes: playerTimes(world, now),
          timeZone: world.timeZone,
          minute: ((d) => d.getHours() * 60 + d.getMinutes())(
            new ZonedDate(now, world.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
          ),
          today: agendaDateKey(new ZonedDate(now, world.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone)),
        };
      } catch (error) {
        return fail(reply, error, "reading Scene planning options");
      }
    },
  );
  app.get<{ Params: { id: string } }>("/rooms/:id/room-actions", async (request, reply) => {
    try {
      const scene = await requireLiveVenueSession(readChatId(request.params.id));
      const world = await readVillageState({ memories: true });
      const at = villageNow(world.clock?.advanceMs ?? 0).toISOString();
      const options = sceneRoomActionOptions(world, scene, at);
      return {
        details: options.details.map(({ token, text }) => ({ id: token, text })),
        repairs: options.repairs.map(({ token, text }) => ({ id: token, text })),
      };
    } catch (error) {
      return fail(reply, error, "reading local Room actions");
    }
  });
  app.get<{ Params: { id: string } }>("/rooms/:id/offers", async (request, reply) => {
    try {
      const scene = await requireLiveVenueSession(readChatId(request.params.id));
      const world = await readVillageState({ memories: true });
      const now = villageNow(world.clock?.advanceMs ?? 0);
      return {
        offers: sceneOfferChoices(world, scene, now.toISOString()),
        residents: world.villagers
          .filter(
            (row) =>
              scene.activeIds.includes(row.characterId) && contactPosition(scene, row.characterId) === scene.zoneId,
          )
          .map((row) => ({
            id: row.characterId,
            name: row.cardSnapshot.name,
            ...(suggestedPlanning(world, scene, row.characterId) && { suggestsPlan: true }),
          })),
        appointments: sceneAppointmentChoices(world, scene, now),
        today: agendaDateKey(new ZonedDate(now, world.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone)),
        myTimes: playerTimes(world, now),
      };
    } catch (error) {
      return fail(reply, error, "reading Scene offers");
    }
  });
  app.post<{ Params: { id: string }; Body: { token?: unknown; act?: unknown } }>(
    "/rooms/:id/offers",
    async (request, reply) => {
      try {
        const { token, act } = request.body ?? {};
        if (typeof token !== "string" || !/^[a-f0-9]{64}$/u.test(token) || act !== "accept")
          throw badRequest("Choose a current permission.");
        const sceneId = readChatId(request.params.id);
        return await sceneQueries().withSceneDecision(sceneId, async (scene) => {
          const world = await mutateVillageState(
            (world) => {
              acceptSceneAccess(world, scene, token, villageNow(world.clock?.advanceMs ?? 0).toISOString());
            },
            { memories: true },
          );
          return { offers: sceneOfferChoices(world, scene, villageNow(world.clock?.advanceMs ?? 0).toISOString()) };
        });
      } catch (error) {
        return fail(reply, error, "accepting access");
      }
    },
  );
  app.get<{ Params: { id: string }; Querystring: unknown }>("/rooms/:id/playback", async (request, reply) => {
    try {
      return await sceneQueries().readPlaybackPage(readChatId(request.params.id), request.query);
    } catch (error) {
      return fail(reply, error, "reading Scene playback");
    }
  });
  app.get<{ Params: { id: string }; Querystring: unknown }>("/rooms/:id/history", async (request, reply) => {
    try {
      return await sceneQueries().readHistoryPage(readChatId(request.params.id), request.query);
    } catch (error) {
      return fail(reply, error, "reading Scene history");
    }
  });
  app.get<{ Params: { id: string }; Querystring: unknown }>("/rooms/:id/turn-report", async (request, reply) => {
    try {
      return await sceneQueries().readTurnReport(readChatId(request.params.id), request.query);
    } catch (error) {
      return fail(reply, error, "reading the Scene turn report");
    }
  });
  app.get("/progress/debug", async (_request, reply) => {
    try {
      if (!villagesDebugAgentsEnabled()) throw notFound("Progress debugging is unavailable.");
      return { backlog: await sceneQueries().progressBacklog() };
    } catch (error) {
      return fail(reply, error, "reading progress diagnostics");
    }
  });
  app.get("/rooms/active", async (_request, reply) => {
    try {
      const session = await activeVenueSession();
      return {
        session,
        operation: operationSummary(session?.operation),
        debugDiscardEnabled: villagesDebugAgentsEnabled(),
      };
    } catch (error) {
      return fail(reply, error, "reading the active venue");
    }
  });
  app.post<{
    Body: {
      venueId?: unknown;
      zoneId?: unknown;
      expectedSceneRevision?: unknown;
      travel?: { sourceId?: unknown; offerId?: unknown; venueId?: unknown; companions?: unknown };
      follow?: unknown;
    };
  }>("/rooms", async (request, reply) => {
    try {
      await assertFoundedVillageReady();
      if (request.body?.travel)
        return {
          session: await travelVenue(
            readChatId(request.body.travel.sourceId),
            request.body.travel.venueId === undefined ? readSubmissionId(request.body.travel.offerId) : undefined,
            readSceneRevision(request.body.expectedSceneRevision),
            request.body.travel.venueId === undefined
              ? undefined
              : {
                  venueId: readPlaceId(request.body.travel.venueId),
                  companions: readMovementCompanions(request.body.travel.companions),
                },
          ),
        };
      return {
        session: await enterVenue(
          readPlaceId(request.body?.venueId),
          request.body?.zoneId === undefined ? undefined : readPlaceId(request.body.zoneId),
          request.body?.expectedSceneRevision === undefined
            ? undefined
            : readSceneRevision(request.body.expectedSceneRevision),
          request.body?.follow === true,
        ),
      };
    } catch (error) {
      return fail(reply, error, "entering a venue");
    }
  });
  app.post<{
    Body: {
      sessionId?: unknown;
      zoneId?: unknown;
      expectedSceneRevision?: unknown;
      retryOfAttemptId?: string;
      operationId?: unknown;
      trespass?: unknown;
      companions?: unknown;
      follow?: unknown;
    };
  }>("/rooms/zone", async (request, reply) => {
    try {
      return {
        session: await moveVenueZone(
          readChatId(request.body?.sessionId),
          readPlaceId(request.body?.zoneId),
          readSceneRevision(request.body?.expectedSceneRevision),
          request.body?.retryOfAttemptId,
          request.body?.operationId === undefined ? undefined : readPlayerOperationId(request.body.operationId),
          request.body?.trespass === true,
          readMovementCompanions(request.body?.companions),
          request.body?.follow === true,
        ),
      };
    } catch (error) {
      return fail(reply, error, "moving between zones");
    }
  });
}
export function registerSceneOperationRoutes(engine: FastifyInstance) {
  const app = engine;
  app.post<{
    Body: { sessionId?: unknown; reactionId?: unknown; expectedSceneRevision?: unknown; retryOfAttemptId?: string };
  }>("/rooms/react", async (request, reply) => {
    try {
      return await reactToTrespass(
        readChatId(request.body?.sessionId),
        readSubmissionId(request.body?.reactionId),
        readSceneRevision(request.body?.expectedSceneRevision),
        request.body?.retryOfAttemptId,
      );
    } catch (error) {
      return fail(reply, error, "reacting to trespassing");
    }
  });
  app.get<{ Params: { id: string } }>("/rooms/:id/error-details", async (request, reply) => {
    try {
      return await readSceneErrorDetails(readChatId(request.params.id));
    } catch (error) {
      return fail(reply, error, "reading Scene error details");
    }
  });
  app.post<{ Body: { sessionId?: unknown; retryOfAttemptId?: string; recovery?: boolean } }>(
    "/rooms/greet",
    async (request, reply) => {
      try {
        await assertFoundedVillageReady();
        return {
          session: await greetVenue(
            readChatId(request.body?.sessionId),
            request.body?.retryOfAttemptId,
            request.body?.recovery === true,
          ),
        };
      } catch (error) {
        return fail(reply, error, "opening a venue scene");
      }
    },
  );
  app.post<{ Body: { sessionId?: unknown; requestId?: unknown; token?: unknown } }>(
    "/rooms/retry",
    async (request, reply) => {
      try {
        await assertFoundedVillageReady();
        const token = request.body?.token;
        if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) throw badRequest("Invalid Retry target.");
        return await retryReply(readChatId(request.body?.sessionId), readSubmissionId(request.body?.requestId), token);
      } catch (error) {
        return fail(reply, error, "retrying a Scene reply");
      }
    },
  );

  app.post<{ Body: { sessionId?: unknown } }>("/rooms/continue", async (request, reply) => {
    try {
      await assertFoundedVillageReady();
      return { session: await continueVenueWithoutGreeting(readChatId(request.body?.sessionId)) };
    } catch (error) {
      return fail(reply, error, "continuing a venue without an opening");
    }
  });
  app.post<{ Body: { sessionId?: unknown } }>("/rooms/activity", async (request, reply) => {
    try {
      return { session: await touchVenueSession(readChatId(request.body?.sessionId)) };
    } catch (error) {
      return fail(reply, error, "updating venue activity");
    }
  });
  app.post<{ Body: { sessionId?: unknown } }>("/rooms/debug/discard", async (request, reply) => {
    try {
      await discardVenueVisitDebug(readChatId(request.body?.sessionId));
      return { discarded: true };
    } catch (error) {
      return fail(reply, error, "discarding a debug Scene");
    }
  });
  app.get<{ Params: { id: string }; Querystring: { cursor?: string; limit?: string; shownWishes?: string } }>(
    "/rooms/:id/changes",
    async (request, reply) => {
      try {
        return publicSceneChanges(
          await readSceneChanges(
            readChatId(request.params.id),
            request.query?.cursor,
            Number(request.query?.limit ?? 20),
            request.query?.shownWishes,
          ),
        );
      } catch (error) {
        return fail(reply, error, "reading saved Scene changes");
      }
    },
  );
  app.get<{ Params: { id: string }; Querystring: { cursor?: string; limit?: string } }>(
    "/rooms/:id/changes/diagnostics",
    async (request, reply) => {
      try {
        return await readSceneChanges(
          readChatId(request.params.id),
          request.query?.cursor,
          Number(request.query?.limit ?? 10),
        );
      } catch (error) {
        return fail(reply, error, "reading owner Scene diagnostics");
      }
    },
  );
  app.get<{ Params: { id: string } }>("/rooms/:id/operation", async (request, reply) => {
    try {
      return { operation: await readVenueOperation(readChatId(request.params.id)) };
    } catch (error) {
      return fail(reply, error, "reading scene operation");
    }
  });
  app.post<{ Params: { id: string }; Body: { noticeId?: unknown } }>(
    "/rooms/:id/notices/dismiss",
    { bodyLimit: 2048 },
    async (request, reply) => {
      try {
        const noticeId = request.body?.noticeId;
        if (typeof noticeId !== "string" || !noticeId.trim() || noticeId.length > 1024)
          throw badRequest("A notice id must be between 1 and 1024 characters.");
        return await dismissSceneNotice(readChatId(request.params.id), noticeId.trim());
      } catch (error) {
        return fail(reply, error, "saving notice dismissal");
      }
    },
  );
  app.post<{ Params: { id: string } }>("/rooms/:id/changes/replay", async (request, reply) => {
    try {
      return publicSceneChanges(await replaySceneChanges(readChatId(request.params.id)));
    } catch (error) {
      return fail(reply, error, "replaying saved changes without model requests");
    }
  });
  app.get<{ Params: { id: string; operationId: string } }>(
    "/rooms/:id/operations/:operationId",
    async (request, reply) => {
      try {
        return {
          operation: await readVenueOperation(
            readChatId(request.params.id),
            readSubmissionId(request.params.operationId),
          ),
        };
      } catch (error) {
        return fail(reply, error, "reading scene operation");
      }
    },
  );
  app.post<{
    Params: { id: string; operationId: string };
    Body: { attemptId?: unknown; expectedSceneRevision?: unknown };
  }>("/rooms/:id/operations/:operationId/dismiss", async (request, reply) => {
    try {
      return await sceneQueries().projectSceneResponse(
        await dismissFailedTurn(
          readChatId(request.params.id),
          readSubmissionId(request.params.operationId),
          readSubmissionId(request.body?.attemptId),
          readSceneRevision(request.body?.expectedSceneRevision),
        ),
      );
    } catch (error) {
      return fail(reply, error, "clearing a failed Scene reply");
    }
  });
  app.post<{ Body: VenueTurnBody }>("/rooms/turn", async (request, reply) => {
    try {
      await assertFoundedVillageReady();
      const mode = request.body?.mode;
      if (mode !== "chat" && mode !== "contact") throw badRequest("Unsupported Scene action.");
      if (mode === "contact" && request.body?.contact?.delivery === "device")
        throw badRequest("Device links are not supported by Contact.");
      if (request.body?.rememberFor !== undefined) throw badRequest("Use the Scene composer to send this turn.");
      const message = readMessage(request.body?.message);
      const sayLength = request.body?.sayLength;
      const composition = request.body?.composition;
      const plan = request.body?.plan === undefined ? undefined : scenePlan.safeParse(request.body.plan);
      if (plan && (!plan.success || mode !== "chat" || plan.data.actorId !== request.body.targetId))
        throw badRequest("Choose a resident, activity, place and a valid time interval.");
      const access =
        request.body?.accessRequest === undefined
          ? undefined
          : sceneAccessRequest.safeParse(request.body.accessRequest);
      if (
        access &&
        (!access.success ||
          mode !== "chat" ||
          access.data.actorId !== request.body.targetId ||
          !!plan ||
          request.body.moveWithZoneId !== undefined)
      )
        throw badRequest("Choose one resident, known destination and permission.");
      const action =
        request.body.sceneAction === undefined ? undefined : sceneActionInput.safeParse(request.body.sceneAction);
      if (
        action &&
        (!action.success ||
          mode !== "chat" ||
          plan ||
          access ||
          request.body.moveWithZoneId !== undefined ||
          (action.data.kind === "address" || action.data.kind === "call"
            ? composition === undefined && sayLength === undefined
            : action.data.kind !== "whisper" &&
              action.data.kind !== "availability" &&
              (composition !== undefined || sayLength !== undefined)) ||
          ("actorId" in action.data ? action.data.actorId : "") !== request.body.targetId)
      )
        throw badRequest("Choose one Scene action.");
      const moveWithZoneId =
        request.body?.moveWithZoneId === undefined ? undefined : readPlaceId(request.body.moveWithZoneId);
      if (
        moveWithZoneId &&
        (mode !== "chat" || plan || !request.body?.targetId || typeof request.body.targetId !== "string")
      )
        throw badRequest("Choose one character and a destination for your invitation.");
      if (
        mode === "chat" &&
        !moveWithZoneId &&
        !plan?.success &&
        !access?.success &&
        !action?.success &&
        composition === undefined &&
        sayLength === undefined
      )
        throw badRequest("Choose Say or Do before sending.");
      if (sayLength !== undefined && (mode !== "chat" || !validSceneSayLength(message, sayLength)))
        throw badRequest("The Scene draft has an invalid Say or Do section.");
      if (
        composition !== undefined &&
        (mode !== "chat" || sayLength !== undefined || !validSceneComposition(message, composition))
      )
        throw badRequest("The Scene draft has invalid Say or Do parts.");
      return await sendVenueTurn({
        sessionId: readChatId(request.body?.sessionId),
        message,
        mode,
        targetId: typeof request.body?.targetId === "string" ? request.body.targetId : "",
        ...(plan?.success && { plan: plan.data }),
        ...(moveWithZoneId && { moveWithZoneId }),
        ...(access?.success && { accessRequest: access.data }),
        ...(action?.success && { sceneAction: action.data }),
        ...(typeof sayLength === "number" ? { sayLength } : {}),
        ...(Array.isArray(composition) ? { composition: composition.map(({ kind, end }) => ({ kind, end })) } : {}),
        ...(mode === "contact"
          ? {
              contact: {
                // Preserve saved Contact request fingerprints, including requests that omitted kind.
                kind: request.body?.contact?.kind === "call" ? ("call" as const) : ("knock" as const),
                boundaryZoneId:
                  typeof request.body?.contact?.boundaryZoneId === "string" ? request.body.contact.boundaryZoneId : "",
                targetId: typeof request.body?.targetId === "string" ? request.body.targetId : "",
                quote: readMessage(request.body?.message),
                ...(request.body?.contact?.delivery === "loud" ? { delivery: "loud" as const } : {}),
              },
            }
          : {}),
        submissionId: readPlayerOperationId(request.body?.submissionId),
        expectedSceneRevision: readSceneRevision(request.body?.expectedSceneRevision),
        retryOfAttemptId: request.body?.retryOfAttemptId,
        replaceOfOperationId:
          request.body?.replaceOfOperationId === undefined
            ? undefined
            : readSubmissionId(request.body.replaceOfOperationId),
      });
    } catch (error) {
      return fail(reply, error, "sending a venue turn");
    }
  });
  app.post<{
    Body: {
      sessionId?: unknown;
      submissionId?: unknown;
      message?: unknown;
      expectedSceneRevision?: unknown;
      retryOfAttemptId?: string;
      replaceOfOperationId?: unknown;
    };
  }>("/rooms/leave", async (request, reply) => {
    try {
      return await leaveVenueSession(
        readChatId(request.body?.sessionId),
        readPlayerOperationId(request.body?.submissionId),
        typeof request.body?.message === "string" ? request.body.message : "",
        readSceneRevision(request.body?.expectedSceneRevision),
        request.body?.retryOfAttemptId,
        request.body?.replaceOfOperationId === undefined
          ? undefined
          : readSubmissionId(request.body.replaceOfOperationId),
      );
    } catch (error) {
      return fail(reply, error, "leaving a venue naturally");
    }
  });
  app.post<{
    Body: {
      sessionId?: unknown;
      expectedSceneRevision?: unknown;
      retryOfAttemptId?: string;
      abandonOperationId?: unknown;
    };
  }>("/rooms/end", async (request, reply) => {
    try {
      return await closeVenueSessionWithReceipts(
        readChatId(request.body?.sessionId),
        readSceneRevision(request.body?.expectedSceneRevision),
        request.body?.retryOfAttemptId,
        request.body?.abandonOperationId === undefined ? undefined : readSubmissionId(request.body.abandonOperationId),
      );
    } catch (error) {
      return fail(reply, error, "ending a Scene");
    }
  });
  app.get<{ Params: { id: string } }>("/rooms/:id/recovery", async (request, reply) => {
    try {
      return { visit: await readVenueVisit(request.params.id) };
    } catch (error) {
      return fail(reply, error, "reading a Scene");
    }
  });
}
