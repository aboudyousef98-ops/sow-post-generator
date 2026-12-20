// @vitest-environment jsdom
// prepareDetailPhoto with the BROWSER APIs stubbed (createImageBitmap, canvas),
// not the function itself: size limits, decode failures, orientation option.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImageTooLargeError, PhotoUnreadableError, dataUrlBytes, prepareDetailPhoto } from './image';

const realCreate = document.createElement.bind(document);

function stubCanvas(sizes: [number, number][] = [], bytesFor: (w: number, h: number, q: number) => number = () => 10) {
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    if (tag !== 'canvas') return realCreate(tag);
    const c = {
      width: 0,
      height: 0,
      getContext: () => ({ fillStyle: '', fillRect() {}, drawImage() {} }),
      toDataURL: (_type: string, q: number) => {
        sizes.push([c.width, c.height]);
        return `data:image/jpeg;base64,${'A'.repeat(Math.ceil((bytesFor(c.width, c.height, q) * 4) / 3))}`;
      },
    };
    return c;
  }) as typeof document.createElement);
  return sizes;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('prepareDetailPhoto (browser APIs stubbed)', () => {
  it('decodes with the camera rotation applied and returns a photo and a thumb of the same picture', async () => {
    const close = vi.fn();
    const create = vi.fn(async () => ({ width: 3000, height: 2000, close }));
    vi.stubGlobal('createImageBitmap', create);
    const sizes = stubCanvas();
    const r = await prepareDetailPhoto(new Blob(['x']));
    expect(create).toHaveBeenCalledWith(expect.anything(), { imageOrientation: 'from-image' });
    expect(r.photoDataUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(r.thumbDataUrl).toMatch(/^data:image\/jpeg;base64,/);
    const [photo, thumb] = sizes;
    expect(Math.max(...photo)).toBeLessThanOrEqual(2576);
    expect(photo[0] / photo[1]).toBeCloseTo(1.5, 1);
    expect(Math.max(...thumb)).toBe(400);
    expect(thumb[0] / thumb[1]).toBeCloseTo(1.5, 1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('steps quality then size down until the photo is under 4.5 MB', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 3000, height: 2000, close() {} }));
    const sizes = stubCanvas([], (w, h, q) => (w * h * q) / 0.3);
    const r = await prepareDetailPhoto(new Blob(['x']));
    expect(dataUrlBytes(r.photoDataUrl)).toBeLessThanOrEqual(4_500_000);
    expect(sizes.length).toBeGreaterThan(5); // several qualities and at least one size step
  });

  it('a file over 40 MB is refused with a 40 MB message (not the 6 MB one) before any decoding', async () => {
    const create = vi.fn();
    vi.stubGlobal('createImageBitmap', create);
    const big = { size: 41 * 1024 * 1024 } as unknown as Blob;
    const err = await prepareDetailPhoto(big).catch((e) => e);
    expect(err).toBeInstanceOf(ImageTooLargeError);
    expect(err.message).toContain('40 MB');
    expect(err.message).not.toContain('6 MB');
    expect(create).not.toHaveBeenCalled();
  });

  it('an undecodable file (HEIC on a browser without it, corrupt) says to use a JPEG or PNG, not a raw DOMException', async () => {
    vi.stubGlobal('createImageBitmap', async () => {
      throw new DOMException('The source image could not be decoded.', 'InvalidStateError');
    });
    stubCanvas();
    const err = await prepareDetailPhoto(new Blob(['not an image'])).catch((e) => e);
    expect(err).toBeInstanceOf(PhotoUnreadableError);
    expect(err).not.toBeInstanceOf(DOMException);
    expect(err.message).toBe('This photo could not be read. Use a JPEG or PNG.');
  });

  it('a browser that rejects the orientation option still decodes the photo with a plain call', async () => {
    const create = vi.fn(async (_f: Blob, opts?: unknown) => {
      if (opts) throw new TypeError('bad imageOrientation');
      return { width: 800, height: 600, close() {} };
    });
    vi.stubGlobal('createImageBitmap', create);
    stubCanvas();
    const r = await prepareDetailPhoto(new Blob(['x']));
    expect(r.photoDataUrl).toMatch(/^data:image\/jpeg/);
    expect(create).toHaveBeenCalledTimes(2);
  });
});
