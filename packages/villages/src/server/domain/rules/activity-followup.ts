import type { SceneFollowup } from "../models/resident-plans.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { VenueScene } from "../models/scene-model.js";
import type { VillageState } from "../models/world.js";
import { continuityActor } from "./continuity-actors.js";
import { actorEpisodeView, gmEpisodeView } from "./episodes.js";
import { episodeUnit } from "../decoding/episode-codec.js";
import { continuitySourceUnit, continuityGuidesHolder, sceneAppointmentOffer } from "./continuity.js";
import { agendaViews, recalledAppointment, appointmentTerms, availableProposalAppointment } from "./agenda-overview.js";
import { agendaDateKey } from "./agenda-week.js";
import { memoryHash } from "./memory-integrity.js";

function sharedExchanges(
  state: VillageState,
  activity: Pick<SceneFollowup, "resident" | "playerIncarnation" | "sceneId" | "purpose">,
) {
  const { sceneId } = activity;
  const resident = continuityActor(state, activity.resident.id);
  const player = continuityActor(state, "player");
  if (resident?.incarnation !== activity.resident.incarnation || player?.incarnation !== activity.playerIncarnation)
    return [];
  return state.episodes.records
    .filter(
      (episode) =>
        episode.sceneId === sceneId &&
        episode.submissionId !== "greeting" &&
        episode.actors.some(
          (actor) =>
            actor.id === resident.id &&
            episode.actors.some((other) => other.id === player.id && other.zoneId === actor.zoneId),
        ),
    )
    .slice(-12)
    .flatMap((episode) => {
      const theirView = actorEpisodeView(episode, state.continuity, { kind: "actor", ...resident }, state.episodes);
      const ourView = actorEpisodeView(episode, state.continuity, { kind: "actor", ...player }, state.episodes);
      const shared = gmEpisodeView(episode, state.continuity, [resident, player], state.episodes);
      if (!theirView || !ourView || !shared) return [];
      const input = activity.purpose
        ? []
        : theirView.input.filter(
            (excerpt) =>
              ["words", "sight"].includes(excerpt.channel) &&
              ourView.input.some((row) => row.id === excerpt.id && row.text === excerpt.text) &&
              shared.groundedInput.some((row) => row.id === excerpt.id && row.for === resident.id),
          );
      const segments = theirView.segments.filter(
        (segment) =>
          (segment.speakerId === resident.id || segment.kind === "narration") &&
          segment.channel !== "sound-only" &&
          segment.channel !== "private" &&
          ourView.segments.some(
            (row) => row.id === segment.id && row.text === segment.text && row.channel === segment.channel,
          ) &&
          shared.segments.some((row) => row.id === segment.id),
      );
      const moments = [
        ...input.flatMap((moment) => {
          const source = episode.grounding.find((row) => row.id === moment.id);
          return source
            ? [{ id: moment.id, text: moment.text.slice(0, 1200), unit: continuitySourceUnit(source) }]
            : [];
        }),
        ...segments.map((moment) => ({
          id: moment.id,
          text: moment.text.slice(0, 1200),
          unit: episodeUnit(episode, moment.id),
        })),
      ];
      return moments.length ? [{ episode, moments }] : [];
    });
}

export function activityMoments(state: VillageState, activity: Parameters<typeof sharedExchanges>[1]) {
  return sharedExchanges(state, activity)
    .flatMap(({ episode, moments }) => moments.map((moment) => ({ ...moment, at: episode.capturedAt })))
    .slice(-12);
}

// Only an actual part of this exchange can make it matter. Keep the version ID,
// never a copy of a private memory, and check the live view again before admission.
function sharedMatter(state: VillageState, activity: SceneFollowup, units: ReadonlySet<string>, at: string) {
  const resident = continuityActor(state, activity.resident.id);
  if (!resident || !units.size) return;
  const now = new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const relevant = (version: VillageState["continuity"]["versions"][number]) =>
    (!activity.basisVersion || version.id === activity.basisVersion) &&
    !version.closed &&
    (version.class === "commitment" || version.class === "open-matter") &&
    version.sources.some(
      (source) =>
        (source.actorId === "player" || source.actorId === resident.id) &&
        (units.has(continuitySourceUnit(source)) ||
          (sceneAppointmentOffer(source) &&
            state.episodes.records
              .find((e) => e.id === source.episodeId)
              ?.dependencies[source.unitId]?.some((unit) => units.has(unit)))),
    );
  if (!state.continuity.versions.some(relevant)) return;
  const views = agendaViews(state, resident, now);
  for (const view of views) {
    if (!view.current || view.repaired || !continuityGuidesHolder(view) || !relevant(view.version)) continue;
    if (view.offer) {
      if (
        !["accepted", "offered"].includes(view.offer.state) ||
        !view.offer.participants.some((p) => p.id === "player" && p.incarnation === activity.playerIncarnation)
      )
        continue;
      const terms = appointmentTerms(state, view.id)?.agenda;
      if (terms?.kind === "offer") {
        const booking = recalledAppointment(state, view, now);
        if (
          terms.actorId !== resident.id ||
          (!booking && !availableProposalAppointment(state, resident.id, terms.time, at))
        )
          continue;
        if (booking && booking.status !== "confirmed") continue;
        if (
          !agendaViews(state, continuityActor(state, "player")!, now).some(
            (other) =>
              other.id === view.id &&
              other.current &&
              !other.repaired &&
              !other.version.closed &&
              !!other.offer &&
              ["offered", "accepted"].includes(other.offer.state) &&
              (!booking || recalledAppointment(state, other, now)?.status === "confirmed"),
          )
        )
          continue;
      }
    } else if (
      !view.version.about.some(
        (person) => person.id === "player" && person.incarnation === activity.playerIncarnation,
      ) &&
      !view.version.sources.some((s) => s.actorId === "player" && units.has(continuitySourceUnit(s)))
    )
      continue;
    return view.version.id;
  }
}

export function followupInWindow(activity: SceneFollowup, at: Date) {
  const age = at.getTime() - Date.parse(activity.endedAt);
  return age >= 0 && (!!activity.basisVersion || age <= 86_400_000);
}

/** The visit has its own follow-up. Don't spend another opportunity writing
 * about arranging it. Check only before admission, never on a retry or gift. */
export function followupMoments(state: VillageState, activity: SceneFollowup, at: string) {
  const attended = new Set<string>();
  for (const e of state.episodes.records) {
    if (
      e.attended?.actorId === activity.resident.id &&
      e.sceneId !== activity.sceneId &&
      e.capturedAt <= at &&
      e.acceptedAt <= at &&
      e.actors.some((a) => a.id === activity.resident.id && a.incarnation === activity.resident.incarnation) &&
      e.actors.some((a) => a.id === "player" && a.incarnation === activity.playerIncarnation)
    )
      attended.add(e.attended.booking);
  }
  if (attended.size) {
    const sourceIds = new Set(state.episodes.records.filter((e) => e.sceneId === activity.sceneId).map((e) => e.id));
    if (
      state.continuity.versions.some(
        (v) =>
          attended.has(v.rootId) &&
          v.agenda?.kind === "offer" &&
          v.agenda.actorId === activity.resident.id &&
          v.sources.some((s) => sourceIds.has(s.episodeId)),
      )
    )
      return [];
  }
  const moments = activityMoments(state, activity);
  if (activity.basisVersion && !sharedMatter(state, activity, new Set(moments.map((m) => m.unit)), at)) return [];
  return moments;
}

export function recordSceneFollowup(state: VillageState, scene: VenueScene) {
  if (
    scene.status !== "closed" ||
    !["player", "scene"].includes(scene.endReason) ||
    scene.villageSeed !== state.seed ||
    !scene.endedAt ||
    Object.values(state.residentPlans.activities ?? {}).some((row) => row.sceneId === scene.id)
  )
    return;
  const settled = new Set(
    scene.submissions.flatMap((turn) =>
      turn.mode === "chat" && turn.id !== "greeting" && turn.acceptance.status === "applied" && turn.episodeId
        ? [turn.episodeId]
        : [],
    ),
  );
  if (!settled.size) return;
  const player = continuityActor(state, "player")!;
  const cast = new Map(state.villagers.map((resident) => [resident.characterId, resident.incarnation]));
  const candidates = new Map<string, SceneFollowup>();
  for (const episode of state.episodes.records) {
    if (!settled.has(episode.id) || episode.sceneId !== scene.id) continue;
    const witness = episode.actors.find((actor) => actor.id === "player" && actor.incarnation === player.incarnation);
    if (!witness) continue;
    for (const { id, incarnation, zoneId } of episode.actors) {
      if (zoneId !== witness.zoneId || cast.get(id) !== incarnation) continue;
      candidates.set(id, {
        id: "scene-followup-" + memoryHash([state.seed, scene.id]).slice(0, 32),
        resident: { id, incarnation },
        playerIncarnation: player.incarnation,
        sceneId: scene.id,
        endedAt: scene.endedAt,
        outcome: "pending",
      });
    }
  }
  const picked = [...candidates.values()]
    .flatMap((row) => {
      // Count witnessed, settled turns, never lines within one answer.
      const turns = sharedExchanges(state, row).filter(({ episode }) => settled.has(episode.id));
      if (!turns.length) return [];
      const attended = turns.some(({ episode }) => episode.attended?.actorId === row.resident.id);
      const moments = turns.flatMap((turn) => turn.moments).slice(-12);
      const basisVersion = sharedMatter(state, row, new Set(moments.map((m) => m.unit)), row.endedAt);
      if (turns.length < 2 && !attended && !basisVersion) return [];
      const previous = Object.values(state.residentPlans.activities ?? {}).findLast(
        (other) => other.resident.id === row.resident.id && other.resident.incarnation === row.resident.incarnation,
      );
      return [
        {
          row: basisVersion && !attended ? { ...row, basisVersion } : row,
          important: Number(attended || !!basisVersion),
          last: previous?.endedAt ?? "",
          turns: turns.length,
        },
      ];
    })
    .sort((a, b) => b.important - a.important || a.last.localeCompare(b.last) || b.turns - a.turns)[0]?.row;
  if (picked) state.residentPlans.activities = { ...state.residentPlans.activities, [picked.id]: picked };
}

export function keepsakeAvailable(state: VillageState, activity: SceneFollowup, at: string) {
  const zone = state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const localDay = (instant: string) => Date.parse(agendaDateKey(new ZonedDate(instant, zone)));
  const today = localDay(at);
  return !Object.values(state.residentPlans.activities ?? {}).some((row) => {
    if (
      !row.keepsake ||
      row.resident.id !== activity.resident.id ||
      row.resident.incarnation !== activity.resident.incarnation ||
      row.playerIncarnation !== activity.playerIncarnation
    )
      return false;
    const letter = state.mailbox.messages[row.keepsake.letterId];
    return letter?.status === "delivered" && today - localDay(letter.deliveredAt ?? letter.at) < 3 * 86_400_000;
  });
}
