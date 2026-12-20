import { describe, expect, it } from 'vitest';
import { FIT_TOKEN_MARGIN, MODEL_MAX_VISUAL_TOKENS, fitModelImage, fitsModelImage, modelImageTokens } from './imageSize';

describe('fitsModelImage: the API resize rule (2576 px edge, 4784 visual tokens of 28 px)', () => {
  it('token boundary: 4784 tokens fits, 4785 does not', () => {
    // 92 x 52 = 4784 patches exactly
    expect(modelImageTokens(92 * 28, 52 * 28)).toBe(4784);
    expect(fitsModelImage(92 * 28, 52 * 28)).toBe(true);
    // one more pixel of height opens a 53rd row: 92 x 53 = 4876
    expect(fitsModelImage(92 * 28, 52 * 28 + 1)).toBe(false);
    // 1 x 1 patch counts as a whole patch
    expect(modelImageTokens(1, 1)).toBe(1);
  });
  it('edge boundary: 2576 fits, 2577 does not, even when tokens are few', () => {
    expect(fitsModelImage(2576, 28)).toBe(true);
    expect(fitsModelImage(2577, 28)).toBe(false);
    expect(fitsModelImage(28, 2577)).toBe(false);
  });
  it('the auditor case: a 2576 x 1932 photo would be resized', () => {
    expect(modelImageTokens(2576, 1932)).toBe(6348);
    expect(fitsModelImage(2576, 1932)).toBe(false);
    expect(fitsModelImage(1932, 2576)).toBe(false);
  });
  it('typical sizes', () => {
    expect(fitsModelImage(1920, 1080)).toBe(true); // 69 x 39 = 2691
    expect(fitsModelImage(2576, 1000)).toBe(true); // 92 x 36 = 3312
    expect(fitsModelImage(4032, 3024)).toBe(false);
  });
  it('junk is never "fits"', () => {
    expect(fitsModelImage(0, 10)).toBe(false);
    expect(fitsModelImage(NaN, 10)).toBe(false);
    expect(fitsModelImage(10, Infinity)).toBe(false);
  });
});

describe('fitModelImage: largest same-aspect size the API will not resize', () => {
  it('returns the input unchanged when it already fits', () => {
    expect(fitModelImage(1920, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(fitModelImage(92 * 28, 52 * 28)).toEqual({ width: 2576, height: 1456 });
  });
  for (const [w, h] of [
    [2576, 1932],
    [1932, 2576],
    [4032, 3024],
    [3024, 4032],
    [6000, 4000],
    [8000, 600],
    [600, 8000],
    [3000, 3000],
    [2577, 10],
  ] as const) {
    it(`${w} x ${h}: fits, keeps the aspect, has the margin, and is (nearly) the largest`, () => {
      const r = fitModelImage(w, h);
      expect(fitsModelImage(r.width, r.height)).toBe(true);
      expect(r.width).toBeLessThanOrEqual(w);
      expect(r.height).toBeLessThanOrEqual(h);
      expect(Math.abs(r.width / r.height - w / h)).toBeLessThan(0.02 * (w / h) + 1 / Math.min(r.width, r.height));
      expect(modelImageTokens(r.width, r.height)).toBeLessThanOrEqual(MODEL_MAX_VISUAL_TOKENS - FIT_TOKEN_MARGIN);
      // Largest: one more pixel on the long side no longer fits the margin budget
      // (or the edge), so we are not throwing resolution away.
      const longer = w >= h ? { width: r.width + 1, height: Math.max(1, Math.round(((r.width + 1) * h) / w)) } : { width: Math.max(1, Math.round(((r.height + 1) * w) / h)), height: r.height + 1 };
      const nextTokens = modelImageTokens(longer.width, longer.height);
      const nextEdge = Math.max(Math.ceil(longer.width / 28), Math.ceil(longer.height / 28)) * 28;
      expect(nextTokens > MODEL_MAX_VISUAL_TOKENS - FIT_TOKEN_MARGIN || nextEdge > 2576).toBe(true);
    });
  }
  it('2576 x 1932 comes out around 2230 x 1672 (not 2576 wide)', () => {
    const r = fitModelImage(2576, 1932);
    expect(r.width).toBeGreaterThan(2150);
    expect(r.width).toBeLessThan(2300);
  });
  it('junk input gives a 1 x 1 placeholder, never NaN', () => {
    expect(fitModelImage(0, 0)).toEqual({ width: 1, height: 1 });
  });
});
