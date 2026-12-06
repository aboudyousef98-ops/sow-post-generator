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
  .map((f) => f.replace(/\.(mts|ts)$/, ''));

// Reached by a different route than /api/:token/<name>, on purpose:
//   bot     -> /api/bot/*   (splat, bearer lane)
//   botdocs -> /api/docs    (public docs page)
const SPECIAL: Record<string, string> = {
  bot: '/api/bot/*',
  botdocs: '/api/docs',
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

  for (const name of functions) {
    it(`has a redirect for the "${name}" function`, () => {
      const block = blockFor(name);
      expect(block, `no [[redirects]] block routes to /.netlify/functions/${name}`).not.toBeNull();
      expect(block!.from).toBe(SPECIAL[name] ?? `/api/:token/${name}`);
    });
  }

  it('keeps the SPA fallback last', () => {
    const all = [...toml.matchAll(/from\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(all[all.length - 1]).toBe('/*');
  });
});
