// Client-side image prep before /api/extract — spec/05 §A.
// Downscale to max 2000 px on the long edge, JPEG q≈0.85, payload < 1 MB target.

import { fitModelImage } from './detail/imageSize';

const MAX_EDGE = 2000;
const MAX_INPUT_BYTES = 6 * 1024 * 1024; // reject > 6 MB before doing any work

export class ImageTooLargeError extends Error {
  constructor(message = 'Image is larger than 6 MB — please crop or re-capture it.') {
    super(message);
  }
}

/** The browser could not decode the file (HEIC where it is unsupported, a corrupt file, not an image). */
export class PhotoUnreadableError extends Error {
  constructor() {
    super('This photo could not be read. Use a JPEG or PNG.');
  }
}

/** Decode with the camera's rotation applied; an older browser that rejects the option gets one plain try. */
async function decodePhoto(file: File | Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    try {
      return await createImageBitmap(file);
    } catch {
      throw new PhotoUnreadableError();
    }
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
// Bigger than the extract path on purpose: the model reads small labels. The
// size is the largest the AI reads WITHOUT resizing it (fitModelImage: 2576 px
// edge AND 4784 visual tokens, src/lib/detail/imageSize.ts), because the
// server refuses anything the AI would resize (its pixel coordinates would be
// wrong). The server also refuses > 4.5 MB (photo) and > 300 KB (thumb), so
// quality, then size, step down until it fits; every step still fits the AI.

export const DETAIL_MAX_EDGE = 2576;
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

/**
 * Pixel size for a detail photo of width x height after `shrinks` byte-size
 * step-downs (x0.85 each): never larger than the source, always one the AI
 * reads as is (fitsModelImage).
 */
export function detailPhotoSize(width: number, height: number, shrinks = 0): { width: number; height: number } {
  const fit = fitModelImage(width, height);
  const k = Math.pow(0.85, shrinks);
  return { width: Math.max(1, Math.floor(fit.width * k)), height: Math.max(1, Math.floor(fit.height * k)) };
}

function drawJpeg(bitmap: ImageBitmap, w: number, h: number, quality: number): string {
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

/** The photo (a size the AI reads without resizing, <= 4.5 MB) and a <= 400 px thumb, both JPEG data URLs. */
export async function prepareDetailPhoto(file: File | Blob): Promise<{ photoDataUrl: string; thumbDataUrl: string }> {
  if (file.size > DETAIL_MAX_INPUT_BYTES) throw new ImageTooLargeError('This photo is larger than 40 MB. Choose a smaller one.');
  const bitmap = await decodePhoto(file);
  try {
    const long = Math.max(bitmap.width, bitmap.height);
    let photo = '';
    for (let attempt = 0; attempt < 8; attempt++) {
      const size = detailPhotoSize(bitmap.width, bitmap.height, attempt);
      for (const q of [0.88, 0.8, 0.7, 0.6]) {
        photo = drawJpeg(bitmap, size.width, size.height, q);
        if (dataUrlBytes(photo) <= DETAIL_MAX_BYTES) break;
      }
      if (dataUrlBytes(photo) <= DETAIL_MAX_BYTES) break;
    }
    const t = Math.min(1, DETAIL_THUMB_EDGE / long);
    const thumb = drawJpeg(bitmap, Math.max(1, Math.round(bitmap.width * t)), Math.max(1, Math.round(bitmap.height * t)), 0.7);
    return { photoDataUrl: photo, thumbDataUrl: thumb };
  } finally {
    bitmap.close();
  }
}
