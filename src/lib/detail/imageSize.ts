// Detail Library — the photo size the AI model reads WITHOUT resizing it.
// Shared by the server (reject a photo that does not fit) and the browser
// (downscale before upload). Pure, no DOM, no Node.
//
// Why it matters: the model's pixel coordinates are pixels on the image it
// actually saw. The API silently downscales an image over its limits, so the
// coordinates would come back shrunk while the prompt states the original
// size. Rule (Claude 4.7 and later, the high-resolution tier):
//   * an image costs ceil(w/28) * ceil(h/28) visual tokens, max 4784;
//   * each side, rounded UP to a multiple of 28, must be <= 2576 px.
// Either limit can decide; for ordinary photos the token limit does (a
// 2576 x 1932 photo is 92 x 69 = 6348 tokens and would be resized).
// Older (standard-tier) models allow only 1568 px / 1568 tokens; the default
// model here is claude-opus-5-5, so the high-resolution limits apply.

export const MODEL_PATCH_PX = 28;
export const MODEL_MAX_EDGE = 2576;
export const MODEL_MAX_VISUAL_TOKENS = 4784;
/**
 * fitModelImage aims this many tokens below the limit, so a browser canvas
 * that rounds a side up by a pixel still lands inside. (~1.5%.)
 */
export const FIT_TOKEN_MARGIN = 72;

export interface PixelSize {
  width: number;
  height: number;
}

const okDims = (w: number, h: number) => Number.isFinite(w) && Number.isFinite(h) && w >= 1 && h >= 1;

/** Visual tokens the model spends on a w x h image (before any resize). */
export function modelImageTokens(width: number, height: number): number {
  return Math.ceil(width / MODEL_PATCH_PX) * Math.ceil(height / MODEL_PATCH_PX);
}

function within(w: number, h: number, maxTokens: number): boolean {
  return (
    Math.ceil(w / MODEL_PATCH_PX) * MODEL_PATCH_PX <= MODEL_MAX_EDGE &&
    Math.ceil(h / MODEL_PATCH_PX) * MODEL_PATCH_PX <= MODEL_MAX_EDGE &&
    modelImageTokens(w, h) <= maxTokens
  );
}

/** True when the API will read a width x height image as is (no resize). */
export function fitsModelImage(width: number, height: number): boolean {
  if (!okDims(width, height)) return false;
  return within(Math.round(width), Math.round(height), MODEL_MAX_VISUAL_TOKENS);
}

/**
 * The size to downscale a width x height image to so the API will not resize
 * it: the input itself when it already fits, otherwise the largest whole-pixel
 * size with the same aspect ratio that fits with FIT_TOKEN_MARGIN to spare.
 * Never larger than the input. The result always satisfies fitsModelImage.
 */
export function fitModelImage(width: number, height: number): PixelSize {
  if (!okDims(width, height)) return { width: 1, height: 1 };
  const w0 = Math.round(width);
  const h0 = Math.round(height);
  if (within(w0, h0, MODEL_MAX_VISUAL_TOKENS)) return { width: w0, height: h0 };
  const budget = MODEL_MAX_VISUAL_TOKENS - FIT_TOKEN_MARGIN;
  // Search on the long side; the short side follows the aspect ratio.
  const landscape = w0 >= h0;
  const long = landscape ? w0 : h0;
  const short = landscape ? h0 : w0;
  const sizeFor = (l: number): PixelSize => {
    const s = Math.max(1, Math.round((l * short) / long));
    return landscape ? { width: l, height: s } : { width: s, height: l };
  };
  let lo = 1; // fits
  let hi = long; // does not fit (checked above)
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    const s = sizeFor(mid);
    if (within(s.width, s.height, budget)) lo = mid;
    else hi = mid;
  }
  return sizeFor(lo);
}
