import { useEffect, useRef, useState } from "react";
import { useAgendaWaiting } from "../../shared/agenda-access.js";
import { useMenuDaylight } from "../../shared/useVillageLighting.js";
import type { RoomOperation, SceneView } from "../../../shared/contracts/village.js";
import { createVillagesClientId } from "../../shared/request-id.js";
import { request } from "../../shared/api.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { playerDisplayName, venueEntranceArtwork, venuePictureOf } from "../../shared/presentation.js";
import { recordTurnTiming } from "../../shared/turn-timing.js";
import type { SceneErrorItem } from "./scene-errors.js";
import { rememberSceneRecipient } from "./turn-recovery.js";
import { sceneErrorCause } from "./scene-error-message.js";
import { sceneFailure } from "./scene-error-report.js";
import { currentRoom, RoomPanel, sceneZoneLabel } from "./ScenePanel.js";
import type { SceneScreenController } from "./screen-contracts.js";
import { hasPublishedRoomSubmission } from "./villages-room-reading.js";
import { zoneAccessLabel } from "../../shared/zone-access.js";
import type { PlaceDetail } from "../../../shared/contracts/places.js";
import type { SceneComposition } from "../../../shared/helpers/scene-composer.js";

const requestErrorIds = new Set(["room", "operation", "greeting"]);

export function SceneScreen({ controller }: { controller: SceneScreenController }) {
  const agendaWaiting = useAgendaWaiting();
  const daylight = useMenuDaylight(controller.snapshot);
  const displayedSubmissionId = controller.room?.latestTurn?.published ? controller.room.latestTurn.id : undefined;
  useEffect(() => {
    if (displayedSubmissionId && controller.room?.id)
      recordTurnTiming(controller.room.id, displayedSubmissionId, "displayed");
  }, [controller.room?.id, displayedSubmissionId]);
  const sceneId = controller.room?.id;
  const sceneLifetime = useRef<string | undefined>(sceneId);
  const { roomCompletionRef } = controller;
  const [contactReviewBusy, setContactReviewBusy] = useState(false);
  const contactReviewPending = useRef(false);
  const contactReviewGeneration = useRef(0);
  const heldRecovery = useRef(controller.contactRecovery);
  heldRecovery.current = controller.contactRecovery;
  useEffect(() => {
    sceneLifetime.current = sceneId;
    contactReviewPending.current = false;
    contactReviewGeneration.current++;
    setContactReviewBusy(false);
    return () => {
      sceneLifetime.current = undefined;
    };
  }, [sceneId]);
  const sceneVenues =
    controller.snapshot?.sceneVenue && controller.snapshot.sceneVenue.sceneId === sceneId
      ? [controller.snapshot.sceneVenue.venue]
      : controller.room?.capturedContext
        ? []
        : (controller.snapshot?.settings.venues ?? []);
  const {
    closeRoom,
    composerEditVersionRef,
    continueRoomWithoutGreeting,
    dismissRoomNotice,
    goHome,
    greetRoom,
    loadSnapshot,
    mobile,
    moveRoom,
    openMenu,
    openPerson,
    openRoom,
    personaPortrait,
    portraits,
    retrySavedScene,
    sceneReading,
    room,
    roomBusy,
    roomDraft,
    roomDraftParts,
    roomEnded,
    roomError,
    roomErrorTrace,
    roomGreetingError,
    roomGreetingNotice,
    contactRecovery,
    setContactRecovery,
    roomNotices,
    roomOpen,
    roomSubmissionIdRef,
    roomUnresolvedChanges,
    sendRoom,
    setMailboxOpen,
    setRoom,
    setRoomBusy,
    setRoomDraft,
    setRoomError,
    openVenue,
    snapshot,
  } = controller;
  const currentDraftComposition = () => {
    const parts = roomDraftParts.current;
    return parts?.sceneId === sceneId && parts?.text === roomDraft ? parts.composition : roomDraft.length;
  };
  const composition = currentDraftComposition();
  const parts = roomDraftParts.current;
  const [, refreshRequest] = useState(0);
  const attachment = parts?.sceneId === sceneId && parts?.text === roomDraft ? parts.attachment : undefined;
  const [privateMode, setPrivateMode] = useState<{
    sceneId: string;
    recipient?: Extract<import("../../../shared/contracts/village.js").SceneAction, { kind: "whisper" }>;
  }>();
  const recipient =
    (parts?.sceneId === sceneId && parts?.text === roomDraft ? parts.recipient : undefined) ??
    (privateMode && privateMode.sceneId === sceneId ? privateMode.recipient : undefined);
  const sameFailedTurn =
    room?.operation?.kind === "turn" &&
    roomErrorTrace?.submissionId === room.operation.id &&
    (room.operation.stage === "draft" ||
      room.operation.status === "interrupted" ||
      (room.operation.status === "complete" && !!room.operation.error));
  const liveVenue = snapshot?.settings.venues.find((venue) => venue.id === room?.placeId);
  async function retryLatest(original: SceneView) {
    if (!original.retryReply || roomCompletionRef.current || roomBusy || sceneLifetime.current !== original.id) return;
    const requestId = original.retryReply.resumeRequestId ?? createVillagesClientId();
    const claim = { roomId: original.id, submissionId: requestId };
    const current = () => sceneLifetime.current === original.id && roomCompletionRef.current === claim;
    roomCompletionRef.current = claim;
    setRoomBusy(true);
    setRoomError("");
    try {
      const result = await request<{ saved: boolean; replacedNoticeIds: string[] }>("/rooms/retry", {
        method: "POST",
        body: JSON.stringify({ sessionId: original.id, requestId, token: original.retryReply.token }),
      });
      if (current() && !result.saved) setRoomError("The original reply is still in place.");
      if (current() && result.saved) {
        controller.setRoomNotices((events) => events.filter((event) => !result.replacedNoticeIds.includes(event.id)));
        sceneReading.enterAtEnd.current = false;
        void loadSnapshot();
      }
    } catch (cause) {
      if (current()) setRoomError(sceneFailure(cause, "Could not retry the reply.", "retry"));
    }
    try {
      const { session } = await request<{ session: SceneView | null }>("/rooms/active", {
        signal: AbortSignal.timeout(5000),
      });
      if (current() && session?.id === original.id) setRoom(session);
    } catch (cause) {
      if (current()) setRoomError(sceneFailure(cause, "Could not refresh the reply.", "read"));
    } finally {
      if (roomCompletionRef.current === claim) {
        roomCompletionRef.current = null;
        setRoomBusy(false);
      }
    }
  }
  const mapId = (liveVenue ?? sceneVenues.find((venue) => venue.id === room?.placeId))?.presentation.mapId;
  const mapName = snapshot?.settings.maps.find((map) => map.id === mapId)?.name;
  const mapVenues = new Map(snapshot?.settings.venues.map((venue) => [venue.id, venue]));
  const cardCharacters = [...(snapshot?.villagers ?? []), ...(snapshot?.visitors ?? [])];

  return (
    <div
      className={`${ELEMENT_TAG}-root ${ELEMENT_TAG}-room-screen`}
      data-mobile={mobile ? "true" : "false"}
      data-reader-theme={daylight ? "day" : "night"}
    >
      {room ? (
        <RoomPanel
          room={room}
          worldScope={snapshot?.worldScope ?? ""}
          sceneErrors={[
            ...[
              {
                id: "operation",
                trace:
                  sameFailedTurn ||
                  (roomErrorTrace &&
                    room.operation?.error &&
                    sceneErrorCause(roomError) === sceneErrorCause(room.operation.error))
                    ? roomErrorTrace
                    : room.operation?.kind === "greet" &&
                        roomGreetingError?.sessionId === room.id &&
                        sceneErrorCause(roomGreetingError.message) === sceneErrorCause(room.operation.error ?? "")
                      ? roomGreetingError.trace
                      : undefined,
                title:
                  room.operation?.stage === "draft" || room.operation?.status === "interrupted"
                    ? room.operation.kind === "turn"
                      ? "Message failed"
                      : "Saved request interrupted"
                    : "Saved request failed",
                message:
                  (room.operation?.stage === "draft"
                    ? (sameFailedTurn && roomError) || "Your message was not sent. Your draft is ready to edit or send."
                    : room.operation?.error) ||
                  (room.operation?.status === "interrupted"
                    ? room.operation.kind === "turn"
                      ? "Your message was interrupted."
                      : "The saved request was interrupted. Retry it when you are ready."
                    : ""),
                actions:
                  room.operation?.status !== "running" &&
                  room.operation &&
                  (room.operation.status === "interrupted" || !!room.operation.error) &&
                  (room.operation.kind !== "turn" || (!contactRecovery && room.operation.recoverable)) &&
                  room.status !== "opening" &&
                  room.operation.kind !== "retry" ? (
                    <button
                      type="button"
                      disabled={roomBusy || contactReviewBusy || agendaWaiting}
                      onClick={() => void retrySavedScene()}
                    >
                      {room.operation.kind === "turn" ? "Recover saved reply" : "Retry"}
                    </button>
                  ) : undefined,
              },
              {
                id: "room",
                trace: roomErrorTrace,
                title: room.status === "opening" ? "Scene opening failed" : "Scene request failed",
                message: sameFailedTurn ? "" : roomError,
              },
              {
                id: "greeting",
                trace: roomGreetingError?.sessionId === room.id ? roomGreetingError.trace : undefined,
                title: "Scene opening failed",
                message: roomGreetingError?.sessionId === room.id ? roomGreetingError.message : "",
              },
            ]
              .filter(
                (entry, index, all) =>
                  !!entry.message &&
                  (!requestErrorIds.has(entry.id) ||
                    all.findIndex(
                      (other) =>
                        requestErrorIds.has(other.id) &&
                        other.message &&
                        sceneErrorCause(other.message) === sceneErrorCause(entry.message!),
                    ) === index),
              )
              .map((entry): SceneErrorItem => ({ ...entry, message: entry.message! })),
          ]}
          turnRecovery={controller.turnRecovery}
          sceneReading={sceneReading}
          mobile={mobile}
          nameColors={
            snapshot?.settings.characterSpeechColors
              ? Object.fromEntries(cardCharacters.map((villager) => [villager.characterId, villager.nameColor]))
              : {}
          }
          speechColors={
            snapshot?.settings.characterSpeechColors
              ? Object.fromEntries(cardCharacters.map((villager) => [villager.characterId, villager.dialogueColor]))
              : {}
          }
          picture={venuePictureOf(room.status === "closed" ? sceneVenues : (snapshot?.settings.venues ?? []), room)}
          draft={roomDraft}
          draftComposition={composition}
          draftRecipient={recipient}
          attachment={attachment}
          setAttachment={(value) => {
            if (!value && !attachment) return;
            composerEditVersionRef.current++;
            roomDraftParts.current = { sceneId: room.id, text: roomDraft, composition, recipient, attachment: value };
            rememberSceneRecipient(
              snapshot?.worldScope ?? "",
              room.id,
              roomDraft,
              composerEditVersionRef.current,
              recipient,
              value,
            );
            refreshRequest((n) => n + 1);
          }}
          onRecipient={(choice) => {
            composerEditVersionRef.current++;
            const current = roomDraftParts.current;
            setPrivateMode({
              sceneId: room.id,
              recipient: choice?.kind === "whisper" ? { kind: "whisper", actorId: choice.actorId } : undefined,
            });
            if (current?.sceneId === room.id && current.text === roomDraft) current.recipient = choice;
            else roomDraftParts.current = { sceneId: room.id, text: roomDraft, composition, recipient: choice };
            rememberSceneRecipient(
              snapshot?.worldScope ?? "",
              room.id,
              roomDraft,
              composerEditVersionRef.current,
              choice,
            );
          }}
          contactRecovery={contactRecovery?.sceneId === room.id ? contactRecovery : null}
          recoveryDestination={(() => {
            const input = contactRecovery?.sceneId === room.id ? contactRecovery.operation.input : undefined;
            const recipient = input?.targetId
              ? (room.participants.find((person) => person.characterId === input.targetId)?.name ?? "saved recipient")
              : "";
            if (!input) return recipient || "saved recipient";
            const zone = sceneVenues
              .find((venue) => venue.id === room.placeId)
              ?.zones?.find((entry) => entry.id === input.contact?.boundaryZoneId);
            return [zone ? sceneZoneLabel(zone) : "saved Zone", recipient].filter(Boolean).join(" · ");
          })()}
          onRetryContact={() => {
            if (contactRecovery?.sceneId === room.id) void retrySavedScene(contactRecovery);
          }}
          onReplaceContact={() => {
            if (contactRecovery?.sceneId === room.id) void sendRoom(contactRecovery, currentDraftComposition());
          }}
          onReviewContact={() => {
            if (contactReviewPending.current || roomBusy || !contactRecovery) return;
            const id = room.id;
            const held = contactRecovery;
            contactReviewPending.current = true;
            const generation = ++contactReviewGeneration.current;
            setContactReviewBusy(true);
            void (async () => {
              try {
                const { session } = await request<{ session: SceneView | null }>("/rooms/active");
                if (
                  sceneLifetime.current !== id ||
                  heldRecovery.current !== held ||
                  contactReviewGeneration.current !== generation
                )
                  return;
                if (!session || session.id !== id) throw new Error("This Scene changed. Reopen it before continuing.");
                const summary = session.operation;
                if (summary?.status === "running")
                  throw new Error("The saved action is still processing. Check again before continuing.");
                let latest: RoomOperation | null = null;
                if (
                  summary &&
                  (summary.status === "interrupted" || summary.error) &&
                  !hasPublishedRoomSubmission(session, summary.id)
                ) {
                  latest = (
                    await request<{ operation: RoomOperation | null }>(
                      `/rooms/${encodeURIComponent(id)}/operations/${encodeURIComponent(summary.id)}`,
                    )
                  ).operation;
                  if (
                    sceneLifetime.current !== id ||
                    heldRecovery.current !== held ||
                    contactReviewGeneration.current !== generation
                  )
                    return;
                  if (
                    !latest ||
                    latest.id !== summary.id ||
                    latest.attemptId !== summary.attemptId ||
                    latest.status !== summary.status
                  )
                    throw new Error("The saved action changed again. Review it before continuing.");
                }
                if (latest && latest.input?.mode !== "contact")
                  throw new Error(
                    "A different saved action needs attention. Review its Scene error before continuing.",
                  );
                setRoom(currentRoom(session));
                setContactRecovery(
                  latest && latest.input?.mode === "contact" ? { sceneId: id, operation: latest } : null,
                );
                setRoomError("");
              } catch (cause) {
                if (
                  sceneLifetime.current === id &&
                  heldRecovery.current === held &&
                  contactReviewGeneration.current === generation
                )
                  setRoomError(sceneFailure(cause, "The saved action could not be checked.", "review"));
              } finally {
                if (contactReviewGeneration.current === generation) {
                  contactReviewPending.current = false;
                  if (sceneLifetime.current === id) setContactReviewBusy(false);
                }
              }
            })();
          }}
          movementZones={(() => {
            const venue = sceneVenues.find((entry) => entry.id === room.placeId);
            if (!venue) return [];
            return (venue.zones ?? []).map((zone) => ({
              id: zone.id,
              label: sceneZoneLabel(zone),
              callable: !zone.closed && (zone.seen || zone.kind === "public" || zone.kind === "exterior"),
              connectedTo: zone.connectedTo ?? [],
              image: ((!daylight && zone.dayNight ? zone.nightImage : null) ?? zone.image)?.url,
              allowed:
                !zone.closed && zone.accessView?.decision.allowed === true && zone.accessView.reachable !== false,
              status: zoneAccessLabel(zone, venue, true),
              canTrespass: !!zone.accessView?.canTrespass,
              companions: zone.accessView?.companions?.map((person) => ({
                ...person,
                name: room.participants.find((p) => p.characterId === person.id)?.name ?? person.name,
              })),
            }));
          })()}
          movementPositions={liveVenue?.zoneLayout}
          movementLighting={daylight ? "day" : "night"}
          movementMapName={mapName}
          movementDestinations={room.outingVenues?.flatMap((destination) => {
            const venue = mapVenues.get(destination.id);
            if (mapId && venue && venue.presentation.mapId !== mapId) return [];
            return [{ ...destination, image: venue && venueEntranceArtwork(venue, !daylight)?.url }];
          })}
          onMovementTarget={(zoneId, trespass, companions) => void moveRoom(zoneId, trespass, companions)}
          onAccess={async () => {
            const { session } = await request<{ session: SceneView | null }>("/rooms/active");
            if (session && session.id === room.id && sceneLifetime.current === room.id) {
              setRoom((previous) =>
                previous?.id === room.id && (previous.sceneRevision ?? 0) <= (session.sceneRevision ?? 0)
                  ? currentRoom(session)
                  : previous,
              );
              void loadSnapshot();
            }
          }}
          onTravel={(choice) => {
            if (roomBusy || contactReviewPending.current || sceneLifetime.current !== room.id) return;
            const source = room.id;
            contactReviewPending.current = true;
            setRoomBusy(true);
            setRoomError("");
            void request<{ session: SceneView }>("/rooms", {
              method: "POST",
              body: JSON.stringify({
                travel: { sourceId: source, ...choice },
                expectedSceneRevision: room.sceneRevision ?? 0,
              }),
              signal: AbortSignal.timeout(20000),
            })
              .then(({ session }) => {
                if (sceneLifetime.current !== source) return;
                roomSubmissionIdRef.current = null;
                contactReviewPending.current = false;
                setRoomBusy(false);
                setRoom(currentRoom(session));
                void loadSnapshot();
              })
              .catch((cause) => {
                if (sceneLifetime.current === source)
                  setRoomError(sceneFailure(cause, "Could not travel to this Venue.", "open"));
              })
              .finally(() => {
                if (sceneLifetime.current !== source) return;
                contactReviewPending.current = false;
                setRoomBusy(false);
              });
          }}
          currentZoneLabel={sceneZoneLabel(
            sceneVenues.find((venue) => venue.id === room.placeId)?.zones?.find((zone) => zone.id === room.zoneId),
          )}
          busy={roomBusy || contactReviewBusy || room.operation?.status === "running"}
          error={
            roomError ||
            room.operation?.error ||
            (room.status === "opening" && roomGreetingError?.sessionId === room.id ? roomGreetingError.message : "")
          }
          greetingNotice={roomGreetingNotice}
          open={roomOpen}
          ended={roomEnded}
          playerName={room.playerName ?? playerDisplayName(snapshot)}
          playerPortrait={personaPortrait ?? undefined}
          portraits={portraits}
          sprites={Object.fromEntries(cardCharacters.map((villager) => [villager.characterId, villager.sprite]))}
          onDraft={(value, next: SceneComposition) => {
            composerEditVersionRef.current++;
            roomSubmissionIdRef.current = null;
            roomDraftParts.current = {
              sceneId: room.id,
              text: value,
              composition: next,
              recipient,
              attachment,
            };
            setRoomDraft(value);
          }}
          sendOnEnter={snapshot?.settings.sendOnEnter === true}
          onRetryReply={() => void retryLatest(room)}
          onSend={async (addressedId) => {
            await sendRoom(undefined, currentDraftComposition(), undefined, addressedId);
          }}
          onSceneAction={(sceneAction, message) =>
            sendRoom(undefined, sceneAction.kind === "availability" ? currentDraftComposition() : undefined, {
              sceneAction,
              message,
            })
          }
          onPlan={(plan, message) => sendRoom(undefined, currentDraftComposition(), { plan, message })}
          onMoveWith={(moveWith, message) => sendRoom(undefined, currentDraftComposition(), { moveWith, message })}
          onAskAccess={(accessRequest, message) =>
            sendRoom(undefined, currentDraftComposition(), { accessRequest, message })
          }
          onViewVenue={() => {
            const place =
              snapshot?.settings.venues.find((place) => place.id === room.placeId) ??
              sceneVenues.find((place) => place.id === room.placeId);
            if (place) openVenue(place);
            else
              void request<PlaceDetail | { promoted: true; id: string }>("/places/" + encodeURIComponent(room.placeId))
                .then((detail) => {
                  if (sceneLifetime.current !== room.id) return;
                  if ("promoted" in detail) throw new Error("This location changed. Open it from Locations.");
                  openVenue(detail.location);
                })
                .catch((cause) => {
                  if (sceneLifetime.current === room.id)
                    setRoomError(sceneFailure(cause, "Could not read this location.", "open"));
                });
            void loadSnapshot();
          }}
          onEnd={() => void closeRoom()}
          notices={roomNotices}
          onDismissNotice={dismissRoomNotice}
          onOpenWish={(actorId, wishId) => {
            openPerson({ actorId, wishId, section: "wishes", returnTo: "room" });
          }}
          unresolvedChanges={roomUnresolvedChanges}
          onRetryGreeting={() => {
            if (
              room.id &&
              (room.operation?.status === "interrupted" ||
                (room.operation?.kind === "greet" && room.operation.status === "complete" && room.operation.error))
            )
              void retrySavedScene();
            else if (room.id) void greetRoom(room.id);
            else {
              const place = snapshot?.settings.venues.find((candidate) => candidate.id === room.placeId);
              if (place) void openRoom(place);
              else
                void request<PlaceDetail>("/places/" + encodeURIComponent(room.placeId))
                  .then((detail) => {
                    if (sceneLifetime.current === room.id) void openRoom(detail.location);
                  })
                  .catch((cause) => setRoomError(sceneFailure(cause, "Could not reopen this location.", "open")));
            }
          }}
          onContinueWithoutGreeting={() => {
            if (room.id) void continueRoomWithoutGreeting(room.id);
          }}
          onConnections={() => openMenu("general")}
          onUseMailbox={() => setMailboxOpen(true)}
          onMap={goHome}
          onSettings={() => openMenu("general")}
          spriteCardFlipEnabled={snapshot?.settings.spriteCardFlipEnabled !== false}
        />
      ) : (
        <button type="button" className={`${ELEMENT_TAG}-button`} onClick={goHome}>
          Back to village
        </button>
      )}
    </div>
  );
}
