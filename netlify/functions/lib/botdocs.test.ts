// The public /api/docs page: the MCP section must describe the real tool list
// and limits (taken from the code, so the docs cannot drift), and the page must
// stay free of anything token-shaped.
import { describe, expect, it } from 'vitest';
import botdocs from '../botdocs.mts';
import { MAX_ANSWER_CHARS, WRITE_LIMIT_PER_DAY, WRITE_LIMIT_PER_MINUTE } from './mcpSafety';
import { TOOLS } from './mcpTools';

async function page(): Promise<string> {
  const res = await botdocs(new Request('https://example.test/api/docs'));
  expect(res.status).toBe(200);
  return res.text();
}

describe('/api/docs MCP section', () => {
  it('has the section, its nav entries and both URLs', async () => {
    const html = await page();
    expect(html).toContain('<h2 id="mcp">');
    for (const id of ['mcp-urls', 'mcp-auth', 'mcp-tools', 'mcp-safety', 'mcp-not', 'mcp-connect']) {
      expect(html).toContain(`id="${id}"`);
      expect(html).toContain(`href="#${id}"`);
    }
    expect(html).toContain('$SITE/api/mcp</code>');
    expect(html).toContain('$SITE/api/mcp/read</code>');
    expect(html).toContain('seat belt, not a lock');
  });

  it('lists all 16 tools from the real registry, with their kind', async () => {
    const html = await page();
    expect(TOOLS).toHaveLength(16);
    for (const t of TOOLS) {
      const row = new RegExp(`<tr><td><code>${t.name}</code></td><td>[^]*?</td><td>${t.kind}</td></tr>`);
      expect(html, t.name).toMatch(row);
    }
  });

  it('states the limits from the constants', async () => {
    const html = await page();
    expect(html).toContain(`<code>${WRITE_LIMIT_PER_MINUTE}</code> writes a minute`);
    expect(html).toContain(`<code>${WRITE_LIMIT_PER_DAY}</code> a day`);
    expect(html).toContain(`<code>${MAX_ANSWER_CHARS}</code> characters`);
  });

  it('says what is not supported and how to connect', async () => {
    const html = await page();
    expect(html).toContain('claude mcp add --transport http sow $SITE/api/mcp');
    expect(html).toContain('mcp-remote');
    expect(html).toContain('~/.cursor/mcp.json');
    expect(html).toMatch(/ChatGPT connectors, are not supported yet/);
    expect(html).toContain('OAuth');
  });

  it('wraps tables so they cannot widen the page, and contains no token-shaped string', async () => {
    const html = await page();
    expect(html).toContain('.tablewrap { overflow-x: auto');
    expect(html).not.toMatch(/sow_live_[A-Za-z0-9_-]{8,}/);
    expect(html).not.toMatch(/Bearer\s+(?!\$|&lt;|<)[A-Za-z0-9_-]{16,}/);
  });
});
