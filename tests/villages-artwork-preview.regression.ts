import assert from "node:assert/strict";
import { readZonePictureReference } from "../packages/villages/src/server/adapters/engine/zone-picture-reference.js";
import { galleryArtworkVariant } from "../packages/villages/src/shared/helpers/gallery-artwork.js";

const original = "/api/global-gallery/file/scenery.png";
assert.equal(galleryArtworkVariant(original, 320), original + "?w=320");
assert.equal(galleryArtworkVariant(original, 1024), original + "?w=1024");
for (const other of [
  original + "?v=1",
  original + "/more",
  original.replace("scenery", "..%2Fsecret"),
  "https://example.org" + original,
  "data:image/png;base64,AAAA",
  "/api/global-gallery/file/scene.gif",
]) {
  assert.equal(galleryArtworkVariant(other, 320), undefined, other);
}

const image = { ref: "global-gallery:scenery", id: "scenery", url: original };
const bytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
  "base64",
);
const info = { size: bytes.length, mimeType: "image/png" };
const fetchOriginal = globalThis.fetch;
let reads = 0;
let downloads = 0;
let registered = true;
const media = {
  async stat(url: string) {
    assert.equal(url, original);
    return info;
  },
  async read(url: string) {
    assert.equal(url, original);
    reads++;
    return { ...info, bytes };
  },
};
globalThis.fetch = async (input) => {
  const path = new URL(String(input)).pathname;
  if (path === "/api/global-gallery") return Response.json(registered ? [image] : []);
  downloads++;
  assert.equal(path, original);
  return new Response(bytes, { headers: { "content-type": info.mimeType } });
};
try {
  const result = await readZonePictureReference(image, media);
  assert.deepEqual(result, { width: 1, height: 1, dataUrl: "data:image/png;base64," + bytes.toString("base64") });
  await assert.rejects(
    readZonePictureReference(image, { ...media, stat: async () => ({ ...info, size: 50_000_000 }) }),
    /too large/,
  );
  await assert.rejects(readZonePictureReference(image, { ...media, read: async () => null }), /unavailable/);
  assert.equal(downloads, 0, "A host media refusal cannot fall through to a download");
  assert.deepEqual(await readZonePictureReference(image), result);
  registered = false;
  await assert.rejects(readZonePictureReference(image, media), /no longer available/);
  assert.equal(reads, 1);
  assert.equal(downloads, 1);
} finally {
  globalThis.fetch = fetchOriginal;
}
