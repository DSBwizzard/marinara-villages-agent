import { type CSSProperties, useState } from "react";
import { requestHost } from "../../shared/api.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import type {
  AvatarCrop,
  EngineCharacterSummary,
  EnginePersonaRow,
  Portrait,
  PortraitMap,
} from "../../shared/types.js";

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * The card's framing, or null when it has none and when it cannot be read.
 *
 * A description of a picture is not a thing to trust, and the two ways one can
 * be wrong both end in a stretched face: a rectangle that runs off the edge of
 * the picture, and numbers that are not numbers. Both are refused rather than
 * clamped, and a refused crop is not an error the player is told about — the
 * picture is then drawn whole, which is what a card with no crop gets, and which
 * is what the Engine's own panels do with the same bad value.
 *
 * Decoded twice at most, because a persona's copy of this travels as a string
 * inside a string. Anything still a string after that is not a crop.
 */
export function readAvatarCrop(value: unknown): AvatarCrop | null {
  let crop: unknown = value;
  for (let depth = 0; depth < 2 && typeof crop === "string"; depth += 1) {
    try {
      crop = JSON.parse(crop);
    } catch {
      return null;
    }
  }
  if (!crop || typeof crop !== "object" || Array.isArray(crop)) return null;
  const stored = crop as Record<string, unknown>;
  const { srcX, srcY, srcWidth, srcHeight } = stored;
  if (isFiniteNumber(srcX) && isFiniteNumber(srcY) && isFiniteNumber(srcWidth) && isFiniteNumber(srcHeight)) {
    if (srcWidth <= 0 || srcHeight <= 0 || srcX < 0 || srcY < 0) return null;
    // A hair of slack for a rectangle that was rounded as it was written, which
    // is the same slack the Engine's own reader allows.
    if (srcX + srcWidth > 1.001 || srcY + srcHeight > 1.001) return null;
    return { srcX, srcY, srcWidth, srcHeight };
  }
  const { zoom, offsetX, offsetY, fullImage } = stored;
  if (!isFiniteNumber(zoom) || zoom <= 0 || !isFiniteNumber(offsetX) || !isFiniteNumber(offsetY)) return null;
  if (fullImage !== undefined && typeof fullImage !== "boolean") return null;
  return fullImage === undefined
    ? { zoom, offsetX, offsetY }
    : { zoom, offsetX, offsetY, fullImage: fullImage as boolean };
}

/**
 * The card's framing, as the styles the picture is drawn with.
 *
 * A rectangle is drawn by making the picture's box the crop's inverse and moving
 * it by the crop's own negative offset: a crop a quarter of the picture across is
 * drawn four times the box's width and slid left by the share it was cut from.
 * `object-fit: fill` is what makes those two cancel out into a plain,
 * undistorted enlargement — the box and the picture inside it share a shape by
 * construction, which is what the arithmetic is doing.
 *
 * That construction is also why the box this is drawn into has to be SQUARE: it
 * is the same square the crop is. A rectangle chosen in the avatar editor is
 * square in the source picture's own pixels, so it lands undistorted on a square
 * frame and on a tall one as a stretched face.
 *
 * The older shape needs none of that arithmetic — a zoom and an offset are
 * already a transform, and the box clips whatever is moved out of it. `fullImage`
 * is the one that asks for the letterbox instead of the crop, and a zoom of one
 * or less with no `fullImage` asks for nothing at all, exactly as it does in the
 * Engine.
 *
 * No crop returns no styles, which leaves the picture filling its box the way it
 * always would — the ordinary case for a card nobody has re-framed, not a fault.
 */
function avatarCropStyle(crop: AvatarCrop | null): CSSProperties {
  if (!crop) return {};
  if ("zoom" in crop) {
    const transform = `scale(${crop.zoom}) translate(${crop.offsetX}%, ${crop.offsetY}%)`;
    if (crop.fullImage) return { objectFit: "contain", transform };
    return crop.zoom <= 1 ? {} : { transform };
  }
  return {
    position: "absolute",
    width: `${100 / crop.srcWidth}%`,
    height: `${100 / crop.srcHeight}%`,
    left: `${(-crop.srcX / crop.srcWidth) * 100}%`,
    top: `${(-crop.srcY / crop.srcHeight) * 100}%`,
    maxWidth: "none",
    maxHeight: "none",
    objectFit: "fill",
  };
}

/**
 * The portraits behind a list of character ids, in one call.
 *
 * Empty ids never leave the tab, because a request for nothing is a request the
 * Engine has to answer and a drawer that has no villagers in it has no pictures
 * to draw. A failure is swallowed by the caller rather than handled here: the
 * fallback is the initial that was already being drawn, so there is no error
 * state to reach — a villager whose picture could not be read is a villager
 * wearing their initial, which is exactly what they wore before this existed.
 */
export async function readPortraits(ids: readonly string[], signal?: AbortSignal): Promise<PortraitMap> {
  if (ids.length === 0) return {};
  const rows = await requestHost<EngineCharacterSummary[]>("/api/characters/summaries", {
    method: "POST",
    body: JSON.stringify({ ids }),
    signal,
  });
  const portraits: PortraitMap = {};
  if (!Array.isArray(rows)) return portraits;
  for (const row of rows) {
    const id = typeof row?.id === "string" ? row.id : "";
    const url = typeof row?.avatarUrl === "string" ? row.avatarUrl.trim() : "";
    // The framing is read beside the picture rather than instead of it: a card
    // with a crop and no picture has nothing to frame, and a row with neither
    // leaves the villager in the initial they were already wearing.
    if (id.length > 0 && url.length > 0) portraits[id] = { url, crop: readAvatarCrop(row.avatarCrop) };
  }
  return portraits;
}

/**
 * The picture of the Persona the player is being in this village, if there is one.
 *
 * Read one at a time rather than as a list, and read by id, because the question
 * is about exactly one Persona: the one this village is written against. A list
 * would be the whole library crossing the wire — names, descriptions, galleries —
 * to find a single address in it.
 *
 * Null is the ordinary answer for a player who is being nobody: a village can be
 * played as the name and description the wizard took, with no Persona behind it
 * at all, and that player has no picture and is not missing one. A Persona whose
 * portrait was never given one answers with an empty path and lands here too — the
 * two are the same thing to the card, which draws the Engine's own person mark for
 * both. So does a Persona the player has since deleted: the Engine answers 404,
 * the caller drops it, and the card wears the mark.
 */
export async function readPersonaPortrait(personaId: string, signal?: AbortSignal): Promise<Portrait | null> {
  const id = personaId.trim();
  if (id.length === 0) return null;
  const row = await requestHost<EnginePersonaRow>(`/api/characters/personas/${encodeURIComponent(id)}`, { signal });
  const url = typeof row?.avatarPath === "string" ? row.avatarPath.trim() : "";
  if (url.length === 0) return null;
  return { url, crop: readAvatarCrop(row.avatarCrop) };
}

/**
 * A face, in one of the frames this tab draws faces in.
 *
 * The circle is the frame and the picture gives up its own shape to it — and now
 * gives up the part of itself the card was told to show, which is the one thing a
 * stored avatar is for. `overflow: hidden` on the frame plus the crop's own
 * styles is the whole of it: a crop is drawn by enlarging the picture inside the
 * box and pushing the rest of it out, so a frame that did not clip would be a
 * frame with the whole photograph still around it.
 *
 * A villager the Engine has no picture for wears their initial, which is not a
 * placeholder for a missing picture: it is what is drawn when there is no
 * picture, and it is the same frame either way.
 *
 * The player is the one face in this drawer that is nobody in the library, which
 * is what `glyph` is for. See it for why their missing picture is not an initial.
 */
export function AvatarFace({
  portrait,
  name,
  className,
  fullResolution = false,
  eager = false,
  glyph = "initial",
}: {
  portrait: Portrait | undefined;
  name: string;
  /** The frame this face is drawn in: the list's circle, or the drawer's own box. */
  className: string;
  fullResolution?: boolean;
  eager?: boolean;
  /**
   * What to draw when there is no picture to draw.
   *
   * `initial` is the villager's, whose name the player has just read off the map
   * and whose missing portrait the village says nothing more about. `person` is
   * the player's: they are the Persona they are being, the village may have been
   * told nothing about their face at all, and their name here can be several
   * words long — an initial off the front of it would be a letter from a name
   * nobody chose to be called by. So the Engine's own person mark is drawn
   * instead, which is the same glyph the Engine puts on the player's own turns in
   * its chats, and is the truer answer to which of the two is speaking.
   */
  glyph?: "initial" | "person";
}) {
  const [failedUrl, setFailedUrl] = useState("");
  let imageUrl = portrait?.url;
  if (!fullResolution && imageUrl?.startsWith("/api/avatars/file/")) {
    const thumbnail = new URL(imageUrl, window.location.origin);
    thumbnail.searchParams.set("w", "320");
    imageUrl = thumbnail.pathname + thumbnail.search + thumbnail.hash;
  }
  return (
    <span aria-hidden="true" className={className}>
      {portrait && portrait.url !== failedUrl ? (
        <img
          src={imageUrl}
          alt=""
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          style={avatarCropStyle(portrait.crop)}
          onError={() => setFailedUrl(portrait.url)}
        />
      ) : glyph === "person" ? (
        <svg
          className={`${ELEMENT_TAG}-person mari-rgb-static-icon`}
          viewBox="0 0 24 24"
          aria-hidden="true"
          focusable="false"
        >
          <path
            d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle
            cx="12"
            cy="7"
            r="4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : (
        name.slice(0, 1).toUpperCase()
      )}
    </span>
  );
}
