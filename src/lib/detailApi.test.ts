// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UNAUTHORIZED_EVENT } from './api';
import {
  createDetail,
  detailPhotoUrl,
  detailThumbUrl,
  getDetail,
  getDetailConfig,
  listDetails,
  regenerateDetail,
  removeDetail,
  updateDetail,
} from './detailApi';

function res(body: unknown, status = 200): Response {
  const text = JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: async () => text } as unknown as Response;
}

describe('detailApi', () => {
  const f = vi.fn();
  beforeEach(() => {
    f.mockReset();
    vi.stubGlobal('fetch', f);
  });
  afterEach(() => vi.unstubAllGlobals());
  const lastUrl = () => String(f.mock.calls[f.mock.calls.length - 1][0]);
  const lastInit = () => f.mock.calls[f.mock.calls.length - 1][1] as RequestInit | undefined;

  it('lists, reads and configures with tokenized GETs', async () => {
    f.mockResolvedValueOnce(res({ entries: [{ id: 'd_1' }] }));
    expect(await listDetails()).toEqual([{ id: 'd_1' }]);
    expect(lastUrl()).toMatch(/^\/api\/[^/]+\/details$/);
    f.mockResolvedValueOnce(res({ entry: { id: 'd_1' }, spec: null }));
    expect((await getDetail('d_1')).spec).toBeNull();
    expect(lastUrl()).toMatch(/\/details\/d_1$/);
    f.mockResolvedValueOnce(res({ ai: 'mock', dailyCap: 40, usedToday: 1 }));
    expect((await getDetailConfig()).ai).toBe('mock');
    expect(lastUrl()).toMatch(/\/details\/config$/);
  });

  it('create POSTs the body and unwraps the entry', async () => {
    f.mockResolvedValue(res({ entry: { id: 'd_9', status: 'generating' } }, 201));
    const e = await createDetail({ photoDataUrl: 'data:image/jpeg;base64,AAAA', knownDimension: 'x' });
    expect(e.status).toBe('generating');
    expect(lastInit()?.method).toBe('POST');
    expect(JSON.parse(lastInit()?.body as string)).toEqual({ photoDataUrl: 'data:image/jpeg;base64,AAAA', knownDimension: 'x' });
  });

  it('update PUTs, regenerate POSTs (omitting an unset dimension), remove DELETEs', async () => {
    f.mockResolvedValue(res({ entry: { id: 'd_1' }, spec: null }));
    await updateDetail('d_1', { rev: 3, title: 'T' });
    expect(lastInit()?.method).toBe('PUT');
    expect(JSON.parse(lastInit()?.body as string)).toEqual({ rev: 3, title: 'T' });
    await regenerateDetail('d_1');
    expect(lastUrl()).toMatch(/\/d_1\/regenerate$/);
    expect(JSON.parse(lastInit()?.body as string)).toEqual({});
    await regenerateDetail('d_1', '');
    expect(JSON.parse(lastInit()?.body as string)).toEqual({ knownDimension: '' });
    await regenerateDetail('d_1', 'a', 'Panel lugs');
    expect(JSON.parse(lastInit()?.body as string)).toEqual({ knownDimension: 'a', description: 'Panel lugs' });
    f.mockResolvedValue(res({ ok: true }));
    await removeDetail('d_1');
    expect(lastInit()?.method).toBe('DELETE');
  });

  it('errors carry status, message, code and the server entry (409)', async () => {
    f.mockResolvedValue(res({ error: 'Someone else changed this detail.', code: 'rev-conflict', entry: { id: 'd_1', rev: 5 } }, 409));
    await expect(updateDetail('d_1', { rev: 1 })).rejects.toMatchObject({ status: 409, code: 'rev-conflict', entry: { rev: 5 } });
    f.mockResolvedValue(res({ error: 'AI not configured' }, 503));
    await expect(createDetail({ photoDataUrl: 'x' })).rejects.toMatchObject({ status: 503, message: 'AI not configured' });
  });

  it('a 401 fires the sign-in event', async () => {
    const seen = vi.fn();
    window.addEventListener(UNAUTHORIZED_EVENT, seen);
    f.mockResolvedValue(res({ error: 'not signed in' }, 401));
    await expect(listDetails()).rejects.toMatchObject({ status: 401 });
    expect(seen).toHaveBeenCalled();
    window.removeEventListener(UNAUTHORIZED_EVENT, seen);
  });

  it('photo and thumb urls are tokenized and the id is encoded', () => {
    expect(detailPhotoUrl('d_1')).toMatch(/^\/api\/[^/]+\/details\/d_1\/photo$/);
    expect(detailThumbUrl('d_1')).toMatch(/\/d_1\/thumb$/);
    expect(detailPhotoUrl('a/b')).toContain('a%2Fb');
  });
});
