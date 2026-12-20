// Detail Library — image helpers for the server. Pure (Node Buffer only).
//
// A photo arrives as a data URL. The declared type in the URL is NOT trusted:
// the bytes must start with the matching magic number, and the pixel size is
// read from the file itself (the AI prompt states it, so it has to be right).

export type ImageType = 'image/jpeg' | 'image/png';

export interface ParsedImage {
  bytes: Buffer;
  type: ImageType;
  width: number;
  height: number;
}

/** Longest edge the model reads without resizing it. Not enough on its own: the visual-token limit usually decides first, so callers also check fitsModelImage (src/lib/detail/imageSize.ts). */
export const MAX_PHOTO_EDGE = 2576;
/** Raw bytes. Below the model's 5 MB image limit and the 6 MB request cap (base64 adds a third). */
export const MAX_PHOTO_BYTES = 4_500_000;
export const MAX_THUMB_BYTES = 300_000;
export const MAX_THUMB_EDGE = 800;

const DATA_URL = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/;

/** What the bytes really are, from their first bytes. null = neither JPEG nor PNG. */
export function sniffImageType(b: Uint8Array): ImageType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (
    b.length >= 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  )
    return 'image/png';
  return null;
}

/** Pixel size from the file header, or null when it cannot be read. */
export function imageSize(b: Buffer, type: ImageType): { width: number; height: number } | null {
  if (type === 'image/png') {
    if (b.length < 24 || b.toString('latin1', 12, 16) !== 'IHDR') return null;
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  // JPEG: walk the marker segments to the first start-of-frame.
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = b.readUInt16BE(i + 2);
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

export type ImageCheck = { ok: true; image: ParsedImage } | { ok: false; error: string };

/**
 * Validates a JPEG/PNG data URL: shape, declared type == real type, size in
 * bytes, readable dimensions, edge limit.
 */
export function parseImageDataUrl(
  dataUrl: unknown,
  opts: { maxBytes: number; maxEdge: number; what: string },
): ImageCheck {
  const { what } = opts;
  if (typeof dataUrl !== 'string') return { ok: false, error: `${what} is missing` };
  const m = DATA_URL.exec(dataUrl);
  if (!m) return { ok: false, error: `${what} must be a JPEG or PNG image` };
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length === 0) return { ok: false, error: `${what} is empty` };
  if (bytes.length > opts.maxBytes) return { ok: false, error: `${what} is too large` };
  const real = sniffImageType(bytes);
  const declared: ImageType = m[1] === 'png' ? 'image/png' : 'image/jpeg';
  if (!real || real !== declared) return { ok: false, error: `${what} is not a real ${m[1].toUpperCase()} image` };
  const size = imageSize(bytes, real);
  if (!size || size.width < 1 || size.height < 1) return { ok: false, error: `${what} size could not be read` };
  if (Math.max(size.width, size.height) > opts.maxEdge) {
    return { ok: false, error: `${what} is too big: the longest side must be ${opts.maxEdge} px or less` };
  }
  return { ok: true, image: { bytes, type: real, width: size.width, height: size.height } };
}
