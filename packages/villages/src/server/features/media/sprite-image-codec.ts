import { decodePixels, encodePng, imageProcessingAvailable } from "../../adapters/engine/image-codec.js";
import { badRequest } from "../../domain/rules/errors.js";
import { decodeVillageImageDataUrl } from "../../adapters/engine/image-files.js";
import type { SpritePixels } from "../../../shared/helpers/sprite-framing.js";

/** Bound dimensions before handing a sprite to the platform decoder. */
export function createSpriteImageDecoder(
  inspectVillageImage: (image: string) => Promise<{ width: number; height: number }>,
) {
  async function decodeSpriteImage(image: string): Promise<SpritePixels> {
    if (!imageProcessingAvailable) throw badRequest("This device cannot process sprite images. Try another device.");
    const decoded = decodeVillageImageDataUrl(image, { label: "sprite", maxBase64Length: 16_000_000 });
    if (!["image/png", "image/jpeg", "image/webp"].includes(decoded.mime))
      throw badRequest("Choose a PNG, WebP, or JPEG image.");
    const size = await inspectVillageImage(image);
    try {
      const { width, height, data } = await decodePixels(decoded);
      if (decoded.mime === "image/png" && (width !== size.width || height !== size.height))
        throw new Error("Image dimensions changed");
      return { width, height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
    } catch {
      throw badRequest("This image is corrupt or could not be decoded. Choose another PNG, WebP, or JPEG.");
    }
  }

  return decodeSpriteImage;
}

export async function spritePng(image: SpritePixels) {
  return "data:image/png;base64," + Buffer.from((await encodePng(image)).bytes).toString("base64");
}
