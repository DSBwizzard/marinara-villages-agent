import type { VillageVenueImage } from "../../domain/models/world.js";
import { MAX_LOCATION_IMAGE_BASE64_LENGTH } from "../../domain/rules/image-limits.js";
import { badRequest } from "../../domain/rules/errors.js";
import { villageEngineBaseUrl, villageEngineJson } from "./engine-transport.js";
import { inspectVillageImage } from "./image-files.js";

type MediaInfo = { size: number; mimeType: string };
export interface EngineMedia {
  stat(url: string): Promise<MediaInfo | null>;
  read(url: string): Promise<(MediaInfo & { bytes: Uint8Array }) | null>;
}
const maxBytes = Math.floor((MAX_LOCATION_IMAGE_BASE64_LENGTH * 3) / 4);

/** References can only read an exact, registered Engine gallery file; never an arbitrary URL. */
export async function readZonePictureReference(
  image: VillageVenueImage,
  media?: EngineMedia,
): Promise<{ dataUrl: string; width: number; height: number }> {
  if (image.ref !== `global-gallery:${image.id}` || !/^\/api\/global-gallery\/file\/[\w.-]+$/.test(image.url))
    throw badRequest("This picture cannot be used as an editing reference.");
  const rows = await villageEngineJson<unknown>("/api/global-gallery");
  if (!Array.isArray(rows) || !rows.some((row) => row?.id === image.id && row?.url === image.url))
    throw badRequest("The original picture is no longer available.");
  const { bytes, mimeType } = media ? await readPicture(media, image.url) : await downloadPicture(image.url);
  const dataUrl = `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`;
  return { dataUrl, ...(await inspectVillageImage(dataUrl)) };
}

async function readPicture(media: EngineMedia, url: string) {
  const info = await media.stat(url);
  if (!info) throw badRequest("The original picture is unavailable.");
  if (info.size > maxBytes) throw badRequest("This picture is too large to edit.");
  const picture = await media.read(url);
  if (!picture) throw badRequest("The original picture is unavailable.");
  if (picture.bytes.byteLength > maxBytes) throw badRequest("This picture is too large to edit.");
  return picture;
}

// Older Engines serve registered pictures over their Gallery route.
async function downloadPicture(url: string) {
  const response = await fetch(new URL(url, villageEngineBaseUrl()), {
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok || !response.body) throw badRequest("The original picture is unavailable.");
  const reader = response.body.getReader(),
    parts: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.length;
      if (total > maxBytes) throw badRequest("This picture is too large to edit.");
      parts.push(chunk.value);
    }
  } finally {
    await reader.cancel();
  }
  return { mimeType: response.headers.get("content-type")?.split(";")[0] ?? "", bytes: Buffer.concat(parts) };
}
