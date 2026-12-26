import { PNG } from "pngjs";
import type { DecodedVillageImage } from "./image-files.js";

export const imageProcessingAvailable = true;

type Pixels = { width: number; height: number; data: Uint8Array | Uint8ClampedArray };

export async function decodePixels(
  image: DecodedVillageImage,
): Promise<{ width: number; height: number; data: Uint8Array }> {
  const source = Buffer.from(image.bytes);
  if (image.mime === "image/png") {
    const { width, height, data } = PNG.sync.read(source);
    return { width, height, data };
  }
  const { default: sharp } = await import("sharp");
  const { data, info } = await sharp(source, { limitInputPixels: 16_000_000 })
    .rotate()
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

export async function encodePng(
  { width, height, data }: Pixels,
  fit?: { width: number; height: number },
): Promise<{ width: number; height: number; bytes: Uint8Array }> {
  if (!fit) return { width, height, bytes: PNG.sync.write({ width, height, data: Buffer.from(data) } as PNG) };
  const { default: sharp } = await import("sharp");
  const result = await sharp(data, { raw: { width, height, channels: 4 } })
    .resize(fit.width, fit.height, { fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { width: result.info.width, height: result.info.height, bytes: result.data };
}

export async function signaturePaper({ width, height, data }: Pixels): Promise<Uint8Array> {
  const { default: sharp } = await import("sharp");
  const paperSmall = await sharp(data, { raw: { width, height, channels: 4 } })
    .flatten({ background: "#fff" })
    .resize(256, 256, { fit: "inside", withoutEnlargement: true })
    .median(9)
    .png()
    .toBuffer();
  return sharp(paperSmall).resize(width, height).removeAlpha().raw().toBuffer();
}
