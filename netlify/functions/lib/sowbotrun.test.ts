// Request/response-level tests for POST /api/<token>/sowbotrun (Aboud / SOW
// Bot, 2026-11-27). Lives in lib/ alongside the other netlify/functions test
// files, not beside sowbotrun.mts itself — netlify dev auto-discovers any
// top-level file in netlify/functions/ as a function candidate (see
// bot.test.ts's header for the same reason).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../sowbotrun.mts';

const SITE = 'https://sow-post-generator.netlify.app';
const ALLOWED_ORIGIN = 'https://sow-post-generator.netlify.app';
const PATH_TOKEN = 'test-token';

function req(body: unknown, { origin = ALLOWED_ORIGIN, method = 'POST' }: { origin?: string | null; method?: string } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (origin) headers.Origin = origin;
  return new Request(`${SITE}/api/${PATH_TOKEN}/sowbotrun`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv('ALLOWED_ORIGINS', ALLOWED_ORIGIN);
  vi.stubEnv('API_PATH_TOKEN', PATH_TOKEN);
  vi.stubEnv('SOW_BOT_WEBHOOK_URL', 'https://grok.example/hooks/abc');
  vi.stubEnv('SOW_BOT_WEBHOOK_AUTH', 'Bearer sow-bot-secret');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('POST /api/:token/sowbotrun', () => {
  it('forwards projectIds + requestedBy, with the auth header, never to the browser', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await handler(req({ projectIds: ['p1', 'p2'], requestedBy: 'Omar Rajab' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ queued: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string>; body: string }];
    expect(url).toBe('https://grok.example/hooks/abc');
    expect(init.headers.Authorization).toBe('Bearer sow-bot-secret');
    expect(JSON.parse(init.body)).toEqual({ projectIds: ['p1', 'p2'], requestedBy: 'Omar Rajab' });
  });

  it('with no projectIds, forwards an empty array — SOW Bot\'s own "all without a note" case', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await handler(req({ requestedBy: 'Omar Rajab' }));
    expect(res.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(JSON.parse(init.body)).toEqual({ projectIds: [], requestedBy: 'Omar Rajab' });
  });

  it('403s when the Origin is not on the allowlist', async () => {
    const res = await handler(req({ requestedBy: 'x' }, { origin: 'https://evil.example' }));
    expect(res.status).toBe(403);
  });

  it('405s for a non-POST method', async () => {
    const res = await handler(req(undefined, { method: 'GET' }));
    expect(res.status).toBe(405);
  });

  it('400s for a missing requestedBy', async () => {
    const res = await handler(req({ projectIds: ['p1'] }));
    expect(res.status).toBe(400);
  });

  it('400s for more than 40 project ids — SOW Bot\'s own stated cap', async () => {
    const res = await handler(req({ projectIds: Array.from({ length: 41 }, (_, i) => `p${i}`), requestedBy: 'x' }));
    expect(res.status).toBe(400);
  });

  it('503s, no crash, when the webhook env vars are not configured yet', async () => {
    vi.stubEnv('SOW_BOT_WEBHOOK_URL', '');
    const res = await handler(req({ requestedBy: 'x' }));
    expect(res.status).toBe(503);
  });

  it('502s when the webhook responds with a non-2xx', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    const res = await handler(req({ requestedBy: 'x' }));
    expect(res.status).toBe(502);
  });

  it('502s, no crash, when the webhook call throws (network error/timeout)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('timeout');
      }),
    );
    const res = await handler(req({ requestedBy: 'x' }));
    expect(res.status).toBe(502);
  });
});
