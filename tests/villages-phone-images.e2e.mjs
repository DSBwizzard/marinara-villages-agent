import assert from "node:assert/strict";
import sharp from "sharp";
import { build } from "../scripts/esbuild.mjs";
import { chromium, withBrowser } from "./fixtures/browser-diagnostics.mjs";

const worker = await build({
  entryPoints: ["./packages/villages/src/server/adapters/engine/image-codec.phone.ts"],
  format: "iife",
  globalName: "codec",
  bundle: true,
  platform: "browser",
  write: false,
  footer: {
    js: `
  self.onmessage = async ({data: images}) => {
    try {
      if (!codec.imageProcessingAvailable) return self.postMessage({available:false});
      const [png,jpeg,webp] = await Promise.all(images.map(image => codec.decodePixels(image)));
      const paper = await codec.signaturePaper(png);
      const full = await codec.encodePng(png);
      const copy = await codec.decodePixels({...full,mime:"image/png"});
      const fit = await codec.encodePng(jpeg,{width:16,height:16});
      const corrupt = await codec.decodePixels({bytes:[1,2,3],mime:"image/png"}).then(()=>false,()=>true);
      self.postMessage({alpha:[copy.data[3],copy.data[4*16+3]], paper:[...paper.slice(48,51)],
        sizes:[copy.width,copy.height,fit.width,fit.height,webp.width,webp.height],corrupt});
    } catch (error) { self.postMessage({error:String(error)}); }
  };`,
  },
});
const image = sharp({
  create: { width: 32, height: 16, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
}).composite([{ input: { create: { width: 1, height: 16, channels: 4, background: "blue" } }, left: 16, top: 0 }]);
const images = await Promise.all(
  ["png", "jpeg", "webp"].map(async (format) => ({
    bytes: [...(await image.clone().toFormat(format).toBuffer())],
    mime: "image/" + format,
  })),
);
const browser = await chromium.launch({ headless: true });
await withBrowser(browser, async () => {
  const page = await browser.newPage();
  const run = (script) =>
    page.evaluate(
      ({ script, images }) =>
        new Promise((resolve, reject) => {
          const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
          const thread = new Worker(url);
          const close = () => {
            thread.terminate();
            URL.revokeObjectURL(url);
          };
          thread.onerror = (event) => {
            close();
            reject(Error(event.message));
          };
          thread.onmessage = (event) => {
            close();
            resolve(event.data);
          };
          thread.postMessage(images);
        }),
      { script, images },
    );
  const script = worker.outputFiles[0].text;
  assert.deepEqual(await run("const OffscreenCanvas = undefined;\n" + script), { available: false });
  const noContext = "class OffscreenCanvas { convertToBlob() {} getContext() { return null; } }\n";
  assert.deepEqual(await run(noContext + script), { available: false });
  assert.deepEqual(await run(script), {
    alpha: [0, 255],
    paper: [255, 255, 255],
    sizes: [32, 16, 16, 8, 32, 16],
    corrupt: true,
  });
});
