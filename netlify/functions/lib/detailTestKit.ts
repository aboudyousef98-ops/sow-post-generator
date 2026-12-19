// Test-only helpers for the Detail Library: an in-memory Blobs store with etag
// compare-and-swap, and tiny but structurally real JPEG/PNG files. Not a test
// file and not a function, so neither run as a suite nor deployed.

import type { BlobStoreLike } from './detailStore';

interface Slot {
  value: unknown;
  etag: string;
}

export class FakeBlobStore implements BlobStoreLike {
  data = new Map<string, Slot>();
  /** Every key any call touched — lets tests prove nothing outside `details/` (or `users`) was read or written. */
  touched: string[] = [];
  writes = 0;
  /** Make the next N conditional writes lose the race (modified:false). */
  failConditionalWrites = 0;
  private n = 0;

  private slot(key: string) {
    this.touched.push(key);
    return this.data.get(key);
  }
  async get(key: string, opts?: { type?: string }) {
    const s = this.slot(key);
    if (!s) return null;
    if (opts?.type === 'arrayBuffer') {
      const v = s.value as ArrayBuffer;
      return v.slice(0);
    }
    return structuredClone(s.value);
  }
  async getWithMetadata(key: string) {
    const s = this.slot(key);
    return s ? { data: structuredClone(s.value), etag: s.etag } : null;
  }
  async set(key: string, value: string | ArrayBuffer) {
    this.touched.push(key);
    this.writes++;
    this.data.set(key, { value: typeof value === 'string' ? value : value.slice(0), etag: `e${++this.n}` });
  }
  async setJSON(key: string, value: unknown, opts?: { onlyIfMatch?: string; onlyIfNew?: boolean }) {
    this.touched.push(key);
    const cur = this.data.get(key);
    const conditional = !!(opts?.onlyIfMatch || opts?.onlyIfNew);
    if (conditional && this.failConditionalWrites > 0) {
      this.failConditionalWrites--;
      return { modified: false };
    }
    if (opts?.onlyIfNew && cur) return { modified: false };
    if (opts?.onlyIfMatch && (!cur || cur.etag !== opts.onlyIfMatch)) return { modified: false };
    this.writes++;
    const etag = `e${++this.n}`;
    this.data.set(key, { value: structuredClone(value), etag });
    return { modified: true, etag };
  }
  async delete(key: string) {
    this.touched.push(key);
    this.data.delete(key);
  }
  json<T>(key: string): T | undefined {
    return this.data.get(key)?.value as T | undefined;
  }
}

/** A PNG whose header says width x height (enough for our reader; not a decodable picture). */
export function makePng(width: number, height: number): Buffer {
  const b = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

/** A JPEG with a JFIF header and a SOF0 segment carrying width x height. */
export function makeJpeg(width: number, height: number): Buffer {
  const b = Buffer.alloc(64);
  let i = 0;
  b[i++] = 0xff;
  b[i++] = 0xd8;
  b[i++] = 0xff;
  b[i++] = 0xe0;
  b.writeUInt16BE(16, i);
  i += 2;
  b.write('JFIF\0', i, 'latin1');
  i += 14;
  b[i++] = 0xff;
  b[i++] = 0xc0;
  b.writeUInt16BE(17, i);
  i += 2;
  b[i++] = 8;
  b.writeUInt16BE(height, i);
  i += 2;
  b.writeUInt16BE(width, i);
  return b;
}

export const jpegUrl = (w = 1200, h = 800) => `data:image/jpeg;base64,${makeJpeg(w, h).toString('base64')}`;
export const pngUrl = (w = 1200, h = 800) => `data:image/png;base64,${makePng(w, h).toString('base64')}`;
