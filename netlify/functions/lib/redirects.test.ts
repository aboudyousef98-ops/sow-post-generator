// Guard against the failure that has now happened twice (`activityquery`, then
// `run-sow-bot`): a function ships, but netlify.toml has no redirect for it, so the
// path the browser calls falls through to the SPA fallback and answers 200/404
// with index.html. There is no catch-all, so every function needs its own block.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..');
const toml = readFileSync(join(ROOT, 'netlify.toml'), 'utf8');
const functions = readdirSync(join(ROOT, 'netlify', 'functions'))
  .filter((f) => f.endsWith('.mts') || f.endsWith('.ts'))
  .map((f) => ({ name: f.replace(/\.(mts|ts)$/, ''), file: f }));

// A scheduled function is invoked by Netlify on a cron, never over HTTP — it
// has no public URL, so it must NOT have a redirect either. Detected from the
// source rather than listed by name, so the next one is handled on its own.
// (push-flush, 11b, was the first.)
const isScheduled = (file: string): boolean =>
  /export\s+const\s+config\s*=\s*\{[^}]*\bschedule\b/.test(readFileSync(join(ROOT, 'netlify', 'functions', file), 'utf8'));

// A Netlify BACKGROUND function (name ends in "-background": 202 at once, up to
// 15 min of run time) is reachable at /.netlify/functions/<name> whatever we do,
// so a browser redirect would only add a second public door. The ones here are
// called server-to-server and must carry their own unforgeable check instead:
// no redirect, AND the source must call verifyTrigger(...) (an HMAC the
// admin-guarded details.mts mints). A new background function without that
// call fails this test, so it cannot ship as an open, credit-burning endpoint.
const isBackground = (name: string): boolean => name.endsWith('-background');
const verifiesTrigger = (file: string): boolean =>
  /\bverifyTrigger\s*\(/.test(readFileSync(join(ROOT, 'netlify', 'functions', file), 'utf8'));

// Reached by a different route than /api/:token/<name>, on purpose:
//   bot     -> /api/bot/*   (splat, bearer lane)
//   botdocs -> /api/docs    (public docs page)
//   mcp     -> /api/mcp     (MCP server, bearer lane; /api/mcp/read is its second block)
const SPECIAL: Record<string, string> = {
  bot: '/api/bot/*',
  botdocs: '/api/docs',
  mcp: '/api/mcp',
};

function blockFor(name: string): { from: string } | null {
  const re = new RegExp(`\\[\\[redirects\\]\\]\\s*\\n\\s*from\\s*=\\s*"([^"]+)"\\s*\\n\\s*to\\s*=\\s*"/\\.netlify/functions/${name}"`);
  const m = toml.match(re);
  return m ? { from: m[1] } : null;
}

describe('netlify.toml redirects', () => {
  it('found the functions directory', () => {
    expect(functions.length).toBeGreaterThan(10);
  });

  for (const { name, file } of functions) {
    if (isScheduled(file)) {
      it(`"${name}" is scheduled, so it has no redirect`, () => {
        expect(blockFor(name), `scheduled function ${name} must not be reachable over HTTP`).toBeNull();
      });
      continue;
    }
    if (isBackground(name)) {
      it(`"${name}" is a background function: no public redirect, and it verifies a signed trigger`, () => {
        expect(blockFor(name), `background function ${name} must not be reachable through /api`).toBeNull();
        expect(verifiesTrigger(file), `${file} must call verifyTrigger() before doing any work`).toBe(true);
      });
      continue;
    }
    it(`has a redirect for the "${name}" function`, () => {
      const block = blockFor(name);
      expect(block, `no [[redirects]] block routes to /.netlify/functions/${name}`).not.toBeNull();
      expect(block!.from).toBe(SPECIAL[name] ?? `/api/:token/${name}`);
    });
  }

  it('routes both MCP URLs to the mcp function', () => {
    for (const from of ['/api/mcp', '/api/mcp/read']) {
      const re = new RegExp(`from\\s*=\\s*"${from}"\\s*\\n\\s*to\\s*=\\s*"/\\.netlify/functions/mcp"`);
      expect(re.test(toml), `no redirect from ${from}`).toBe(true);
    }
  });

  it('keeps the SPA fallback last', () => {
    const all = [...toml.matchAll(/from\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(all[all.length - 1]).toBe('/*');
  });
});
