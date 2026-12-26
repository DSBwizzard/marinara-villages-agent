// Engine runs the phone server in a worker. Release full-size backing stores after each operation.
import type * as Desktop from "./image-codec.js";

// Some web views can run the core but cannot draw or encode in its worker.
export const imageProcessingAvailable = canProcessImages();

function canProcessImages() {
  if (
    typeof createImageBitmap !== "function" ||
    typeof ImageData !== "function" ||
    typeof OffscreenCanvas !== "function" ||
    typeof OffscreenCanvas.prototype.convertToBlob !== "function"
  )
    return false;
  try {
    const probe = surface(1, 1);
    probe.canvas.width = 0;
    return true;
  } catch {
    return false;
  }
}

function surface(width: number, height: number) {
  const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Image processing is unavailable on this device.");
  return context;
}

function fitInside(width: number, height: number, maxWidth: number, maxHeight: number) {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return surface(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
}

function rgba(data: Uint8Array | Uint8ClampedArray) {
  return data.buffer instanceof ArrayBuffer
    ? new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8ClampedArray(data);
}

export const decodePixels: typeof Desktop.decodePixels = async ({ bytes, mime }) => {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: mime }));
  const { width, height } = bitmap;
  let ctx;
  try {
    try {
      if (width > 8192 || height > 8192 || width * height > 16_000_000)
        throw new Error("Image dimensions exceed the limit.");
      ctx = surface(width, height);
      ctx.drawImage(bitmap, 0, 0);
    } finally {
      bitmap.close();
    }
    return { width, height, data: new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer) };
  } finally {
    if (ctx) ctx.canvas.width = 0;
  }
};

export const encodePng: typeof Desktop.encodePng = async ({ width, height, data }, fit) => {
  const source = surface(width, height);
  let output = source;
  try {
    if (fit) output = fitInside(width, height, fit.width, fit.height);
    source.putImageData(new ImageData(rgba(data), width, height), 0, 0);
    const canvas = output.canvas;
    if (fit) output.drawImage(source.canvas, 0, 0, canvas.width, canvas.height);
    const png = await canvas.convertToBlob({ type: "image/png" });
    return { width: canvas.width, height: canvas.height, bytes: new Uint8Array(await png.arrayBuffer()) };
  } finally {
    source.canvas.width = 0;
    if (fit && output !== source) output.canvas.width = 0;
  }
};

// Match the desktop 9x9 median on the reduced paper image. Slide each channel's histogram across the row.
function median(image: ImageData) {
  const { width, height, data } = image;
  const original = data.slice();
  const bins = new Uint8Array(256);
  for (let y = 0; y < height; y++) {
    for (let channel = 0; channel < 3; channel++) {
      bins.fill(0);
      const column = (x: number, change: number) => {
        const offset = Math.max(0, Math.min(width - 1, x)) * 4 + channel;
        for (let row = y - 4; row <= y + 4; row++) {
          bins[original[Math.max(0, Math.min(height - 1, row)) * width * 4 + offset]] += change;
        }
      };
      for (let x = -4; x < 4; x++) column(x, 1);
      for (let x = 0; x < width; x++) {
        column(x + 4, 1);
        let value = 0,
          count = bins[0];
        while (count < 41) count += bins[++value];
        data[(y * width + x) * 4 + channel] = value;
        column(x - 4, -1);
      }
    }
  }
}

export const signaturePaper: typeof Desktop.signaturePaper = async ({ width, height, data }) => {
  const full = surface(width, height);
  let small;
  try {
    small = fitInside(width, height, 256, 256);
    full.putImageData(new ImageData(rgba(data), width, height), 0, 0);
    const { width: w, height: h } = small.canvas;
    small.fillStyle = "white";
    small.fillRect(0, 0, w, h);
    small.drawImage(full.canvas, 0, 0, w, h);
    const reduced = small.getImageData(0, 0, w, h);
    median(reduced);
    small.putImageData(reduced, 0, 0);
    full.drawImage(small.canvas, 0, 0, width, height);
    const paper = full.getImageData(0, 0, width, height).data;
    // Pack forward in the readback buffer so a large signature needs no second RGB allocation.
    const rgb = new Uint8Array(paper.buffer, paper.byteOffset, width * height * 3);
    for (let i = 0; i < width * height; i++) {
      for (let c = 0; c < 3; c++) rgb[3 * i + c] = paper[4 * i + c];
    }
    return rgb;
  } finally {
    full.canvas.width = 0;
    if (small) small.canvas.width = 0;
  }
};
