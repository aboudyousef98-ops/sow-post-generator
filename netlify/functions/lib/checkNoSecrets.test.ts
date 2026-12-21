// scripts/check-no-secrets.mjs: catches a planted token without printing it,
// ignores the legitimate sow_live_ strings, and passes on the real tree.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs module, no types
import { TOKEN_PATTERN, redact, scanDist, scanSource, scanText } from '../../../scripts/check-no-secrets.mjs';
import { TOKEN_PREFIX, generateTokenValue } from './botAuth';

const SCRIPT = join(process.cwd(), 'scripts', 'check-no-secrets.mjs');
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'nosecrets-'));
  dirs.push(d);
  return d;
}

describe('token pattern', () => {
  it('matches a real generated token', () => {
    for (let i = 0; i < 50; i++) expect(TOKEN_PATTERN.test(generateTokenValue())).toBe(true);
  });

  it('does not match the legitimate strings', () => {
    const ok = [
      TOKEN_PREFIX, // bare prefix
      'sow_live_…ab4c',
      'sow_live_…1234',
      'sow_live_[A-Za-z0-9_-]+',
      'sow_live_<token>',
      'sow_live_<32-byte',
      'sow_live_xxxx',
      'sow_live_not-a-real-token',
      'sow_live_NEVER-STORED-0123456789abcdef',
      'Authorization: Bearer <token>',
    ];
    for (const s of ok) expect(TOKEN_PATTERN.test(s), s).toBe(false);
  });

  it('redacts: never the whole value', () => {
    const t = TOKEN_PREFIX + 'A'.repeat(43);
    const shown = redact(t);
    expect(shown).not.toContain('AAAA');
    expect(shown).toContain(String(t.length));
  });
});

describe('scan', () => {
  it('finds a planted token in source and in dist, printing line + stub only', () => {
    const root = tmp();
    const token = generateTokenValue();
    mkdirSync(join(root, 'netlify'));
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'netlify', 'a.ts'), `// fine\nconst x = '${token}';\n`);
    writeFileSync(join(root, 'dist', 'app.js'), `var t="${token}"`);
    writeFileSync(join(root, 'README.md'), `use ${TOKEN_PREFIX}<token> or ${TOKEN_PREFIX}…ab4c`);

    const src = scanSource(root);
    expect(src).toHaveLength(1);
    expect(src[0].file).toBe(join(root, 'netlify', 'a.ts'));
    expect(src[0].line).toBe(2);
    expect(JSON.stringify(src)).not.toContain(token.slice(10, 30));

    const dist = scanDist(join(root, 'dist'));
    expect(dist).toHaveLength(1);
    expect(JSON.stringify(dist)).not.toContain(token.slice(10, 30));
  });

  it('scans root *.md, index.html and public/, skips node_modules', () => {
    const root = tmp();
    const token = generateTokenValue();
    mkdirSync(join(root, 'public'));
    mkdirSync(join(root, 'node_modules'));
    writeFileSync(join(root, 'NOTES.md'), token);
    writeFileSync(join(root, 'index.html'), token);
    writeFileSync(join(root, 'public', 'x.txt'), token);
    writeFileSync(join(root, 'node_modules', 'dep.js'), token);
    expect(scanSource(root).map((h: { file: string }) => h.file).sort()).toEqual(
      [join(root, 'NOTES.md'), join(root, 'index.html'), join(root, 'public', 'x.txt')].sort(),
    );
  });

  it('keeps the dist key patterns', () => {
    expect(scanText('const k="sk-abcdefghij";', [/sk-[A-Za-z0-9_-]{8,}/])).toHaveLength(1);
    const root = tmp();
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'dist', 'a.js'), 'x="sb_secret_abcdefghijkl"');
    expect(scanDist(join(root, 'dist'))).toHaveLength(1);
  });

  it('passes on the real repo tree', () => {
    expect(scanSource(process.cwd())).toEqual([]);
  });

  it('CLI: fails on a planted token without printing it; source-only run without dist', () => {
    const token = generateTokenValue();
    const root = tmp();
    // Run a copy of the script laid out as <root>/scripts/ so ROOT is the temp tree.
    mkdirSync(join(root, 'scripts'));
    mkdirSync(join(root, 'src'));
    const copy = join(root, 'scripts', 'check-no-secrets.mjs');
    writeFileSync(copy, execFileSync('cat', [SCRIPT]));
    // No dist/: the acceptance check FAILS (the bundle was not scanned) unless told --source-only.
    const noDist = spawnSync('node', [copy], { encoding: 'utf8' });
    expect(noDist.status).toBe(1);
    expect(noDist.stderr).toContain('dist/ not found');
    const clean = spawnSync('node', [copy, '--source-only'], { encoding: 'utf8' });
    expect(clean.status).toBe(0);
    expect(clean.stdout).toContain('source only');

    writeFileSync(join(root, 'src', 'leak.ts'), `const t = '${token}';`);
    const bad = spawnSync('node', [copy, '--source-only'], { encoding: 'utf8' });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('leak.ts:1');
    expect(bad.stderr + bad.stdout).not.toContain(token.slice(10, 30));
  });
});
