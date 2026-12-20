// Client-side image prep before /api/extract — spec/05 §A.
// Downscale to max 2000 px on the long edge, JPEG q≈0.85, payload < 1 MB target.

const MAX_EDGE = 2000;
const MAX_INPUT_BYTES = 6 * 1024 * 1024; // reject > 6 MB before doing any work

export class ImageTooLargeError extends Error {
  constructor() {
    super('Image is larger than 6 MB — please crop or re-capture it.');
  }
}

export async function fileToDataUrl(file: File | Blob): Promise<string> {
  if (file.size > MAX_INPUT_BYTES) throw new ImageTooLargeError();
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');
  // White background so transparent PNGs stay readable as JPEG.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.85);
}

// ---- Detail Library capture (photo -> CAD) ---------------------------------
// Bigger than the extract path on purpose: the model reads small labels, so it
// keeps up to 2576 px / ~3.75 MP. The server refuses > 4.5 MB (photo) and
// > 300 KB (thumb), so quality, then size, step down until it fits.

export const DETAIL_MAX_EDGE = 2576;
export const DETAIL_MAX_PIXELS = 3_750_000;
export const DETAIL_MAX_BYTES = 4_500_000;
export const DETAIL_THUMB_EDGE = 400;
const DETAIL_MAX_INPUT_BYTES = 40 * 1024 * 1024;

/** Decoded size of a base64 data URL, in bytes. */
export function dataUrlBytes(dataUrl: string): number {
  const i = dataUrl.indexOf(',');
  const b64 = dataUrl.slice(i + 1);
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - pad;
}

function drawJpeg(bitmap: ImageBitmap, scale: number, quality: number): string {
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', quality);
}

/** The photo (long edge <= 2576, <= ~3.75 MP, <= 4.5 MB) and a <= 400 px thumb, both JPEG data URLs. */
export async function prepareDetailPhoto(file: File | Blob): Promise<{ photoDataUrl: string; thumbDataUrl: string }> {
  if (file.size > DETAIL_MAX_INPUT_BYTES) throw new ImageTooLargeError();
  const bitmap = await createImageBitmap(file);
  try {
    const long = Math.max(bitmap.width, bitmap.height);
    let scale = Math.min(1, DETAIL_MAX_EDGE / long, Math.sqrt(DETAIL_MAX_PIXELS / (bitmap.width * bitmap.height)));
    let photo = '';
    for (let attempt = 0; attempt < 8; attempt++) {
      for (const q of [0.88, 0.8, 0.7, 0.6]) {
        photo = drawJpeg(bitmap, scale, q);
        if (dataUrlBytes(photo) <= DETAIL_MAX_BYTES) break;
      }
      if (dataUrlBytes(photo) <= DETAIL_MAX_BYTES) break;
      scale *= 0.85;
    }
    const thumb = drawJpeg(bitmap, Math.min(1, DETAIL_THUMB_EDGE / long), 0.7);
    return { photoDataUrl: photo, thumbDataUrl: thumb };
  } finally {
    bitmap.close();
  }
}
