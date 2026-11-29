// Outgoing webhook — signing, gating, and the delivery log (Aboud 2026-11-30).
// This path had NO test coverage before, which is exactly how the wrong
// signature header (X-SOW-Signature instead of X-Hub-Signature-256) shipped
// unnoticed: nobody asserted what header name or hash the real request
// carried. These tests do.

import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDeliveries, sendTestWebhook, sendWebhook } from './webhook';
import type { BotConfig } from '../botconfig.mts';

class FakeStore {
  data = new Map<string, unknown>();
  async get(key: string) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  async getWithMetadata(key: string) {
    return this.data.has(key) ? { data: this.data.get(key), etag: `etag-${key}-${JSON.stringify(this.data.get(key)).length}` } : null;
  }
  async setJSON(key: string, value: unknown) {
    this.data.set(key, value);
    return { modified: true };
  }
}

const store = new FakeStore();
const NOW = '2026-11-30T17:23:00.000Z';

function seedConfig(over: Partial<BotConfig> = {}) {
  const cfg: BotConfig = {
    enabled: true,
    webhookUrl: 'https://bot.example.com/hooks/sow',
    webhookSecret: 'shh-its-a-secret',
    events: ['project.created', 'project.status_changed'],
    updatedAt: NOW,
    updatedBy: 'Aboud Yousef',
    ...over,
  };
  store.data.set('botconfig', cfg);
  return cfg;
}

beforeEach(() => {
  store.data.clear();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('sendWebhook — signing', () => {
  it('signs with GitHub-style X-Hub-Signature-256, HMAC-SHA256 hex of the raw body', async () => {
    const cfg = seedConfig();
    let capturedUrl = '';
    let capturedInit: RequestInit = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        capturedUrl = url;
        capturedInit = init;
        return new Response('ok', { status: 200 });
      }),
    );

    await sendWebhook(store as never, 'project.status_changed', { project: { id: 'p1' } });

    expect(capturedUrl).toBe(cfg.webhookUrl);
    const headers = capturedInit.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['X-Hub-Signature-256']).toMatch(/^sha256=[0-9a-f]{64}$/);
    // Never the OLD, non-standard header SOW Bot's endpoint never recognized.
    expect(headers).not.toHaveProperty('X-SOW-Signature');

    const expectedSig = 'sha256=' + createHmac('sha256', cfg.webhookSecret).update(capturedInit.body as string).digest('hex');
    expect(headers['X-Hub-Signature-256']).toBe(expectedSig);
  });

  it('omits the signature header entirely when no secret is configured', async () => {
    seedConfig({ webhookSecret: '' });
    let capturedInit: RequestInit = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        capturedInit = init;
        return new Response('ok', { status: 200 });
      }),
    );
    await sendWebhook(store as never, 'project.created', {});
    expect((capturedInit.headers as Record<string, string>)['X-Hub-Signature-256']).toBeUndefined();
  });

  it('never includes the secret itself anywhere in the request', async () => {
    const cfg = seedConfig();
    let capturedInit: RequestInit = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        capturedInit = init;
        return new Response('ok', { status: 200 });
      }),
    );
    await sendWebhook(store as never, 'project.created', {});
    const raw = JSON.stringify(capturedInit);
    expect(raw).not.toContain(cfg.webhookSecret);
  });
});

describe('sendWebhook — gating (not every call is a delivery attempt)', () => {
  it('does not call fetch, and logs nothing, when disabled', async () => {
    seedConfig({ enabled: false });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await sendWebhook(store as never, 'project.created', {});
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await getDeliveries(store as never)).toEqual([]);
  });

  it('does not call fetch when the event is not in the subscribed list', async () => {
    seedConfig({ events: ['project.created'] });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await sendWebhook(store as never, 'project.status_changed', {});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not call fetch when no webhookUrl is saved', async () => {
    seedConfig({ webhookUrl: '' });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await sendWebhook(store as never, 'project.created', {});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does nothing, without throwing, when no config has ever been saved', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(sendWebhook(store as never, 'project.created', {})).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('sendWebhook — delivery log (answers "did it attempt, what status came back")', () => {
  it('logs a successful delivery with the real status code', async () => {
    seedConfig();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await sendWebhook(store as never, 'project.status_changed', {});
    const log = await getDeliveries(store as never);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ event: 'project.status_changed', status: 200, ok: true, at: NOW });
  });

  it('logs a failed delivery with the real non-2xx status, ok:false', async () => {
    seedConfig();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    await sendWebhook(store as never, 'project.created', {});
    const log = await getDeliveries(store as never);
    expect(log[0]).toMatchObject({ status: 500, ok: false });
  });

  it('logs status 0 / ok:false on a network error or timeout — never throws up to the caller', async () => {
    seedConfig();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    await expect(sendWebhook(store as never, 'project.created', {})).resolves.toBeUndefined();
    const log = await getDeliveries(store as never);
    expect(log[0]).toMatchObject({ status: 0, ok: false });
  });

  it('caps the log at 30 entries, dropping the oldest', async () => {
    seedConfig();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    for (let i = 0; i < 32; i++) {
      vi.setSystemTime(new Date(Date.parse(NOW) + i * 1000));
      await sendWebhook(store as never, 'project.created', {});
    }
    const log = await getDeliveries(store as never);
    expect(log).toHaveLength(30);
  });
});

describe('sendTestWebhook', () => {
  it('bypasses enabled=false and the events whitelist, still fires', async () => {
    seedConfig({ enabled: false, events: [] });
    // A 204 response must have a null body (the Fetch spec throws otherwise).
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    const result = await sendTestWebhook(store as never);
    expect('error' in result).toBe(false);
    if (!('error' in result)) expect(result).toMatchObject({ event: 'test', status: 204, ok: true });
  });

  it('returns an error, and never calls fetch, when no webhook URL is saved', async () => {
    seedConfig({ webhookUrl: '' });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await sendTestWebhook(store as never);
    expect(result).toEqual({ error: 'no webhook URL saved yet' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('persists the test delivery to the same log real events use', async () => {
    seedConfig();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await sendTestWebhook(store as never);
    const log = await getDeliveries(store as never);
    expect(log).toHaveLength(1);
    expect(log[0].event).toBe('test');
  });
});
