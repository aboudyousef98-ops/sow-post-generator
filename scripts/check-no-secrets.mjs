// Acceptance check (spec/09 + 10-project-board §0.6 + MCP plan §4): no secret
// may ship or be committed.
//
//  1. dist/ (the built browser bundle) must contain no OpenAI key and no
//     Supabase service-role key. The Supabase ANON key is allowed (public by
//     design; RLS protects the data) — the patterns below match only the
//     secret forms: `sb_secret_…` and a plaintext service-role env reference.
//  2. dist/ AND the committed source that could leak a token (netlify/, src/,
//     scripts/, public/, index.html, the root *.md files) must contain nothing
//     that looks like a real SOW API token: `sow_live_` followed by a body of
//     40+ token characters. Real tokens are `sow_live_` + base64url of 32
//     random bytes = 43 characters (lib/botAuth.ts generateTokenValue). The bare
//     prefix, display prefixes (`sow_live_…ab4c`), regex source
//     (`sow_live_[A-Za-z0-9_-]+`) and short placeholders (`sow_live_<token>`,
//     `sow_live_xxxx`) are not matched.
//
// A missing dist/ (no build yet) FAILS the check, as it always did: the
// acceptance check is about the built bundle (`npm run build && npm run
// check:nosecrets`). The source scan still runs first so its findings are
// shown. `--source-only` scans the source alone and passes without dist/.
// Found secrets are NEVER printed in full — only a short truncated stub.
//
// The scan logic is exported (scanDist, scanSource, scanText); the CLI part
// only runs when this file is executed directly.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Key-like strings that must never be in the built bundle (kept exactly). */
export const DIST_PATTERNS = [
  /sk-[A-Za-z0-9_-]{8,}/, // OpenAI key
  // Anthropic key (sk-ant-api03-…, sk-ant-admin…). The broad sk- pattern above
  // already matches these (checked: its class includes '-' and '_'), so this
  // line changes no outcome; it is here so the intent is explicit and survives
  // anyone narrowing the OpenAI pattern later.
  /sk-ant-[A-Za-z0-9_-]{8,}/,
  /sb_secret_[A-Za-z0-9_-]{8,}/, // Supabase secret API key (current format)
  // Catches plaintext references (env var name aside, nothing in the client
  // may mention the service role). A legacy service-role JWT is base64 and
  // would NOT match — SETUP.md says to use the sb_secret_ key, which does.
  /SUPABASE_SERVICE_ROLE_KEY\s*[:=]/,
];

/**
 * A real-looking SOW API token. Real ones have a 43-character body; 40+ leaves
 * a little slack and still clears every legitimate string in the repo.
 */
export const TOKEN_PATTERN = /sow_live_[A-Za-z0-9_-]{40,}/;

// The `sk-` pattern is NOT applied to source: it matches ordinary words such as
// "task-list-item-checkbox" and would false-positive on committed code.
const ALL_PATTERNS = [...DIST_PATTERNS, TOKEN_PATTERN];

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist']);
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|icns|pdf|woff2?|ttf|otf|eot|zip|gz|mp3|mp4|mov|wasm)$/i;

/** A short, safe description of a match: never the whole secret. */
export function redact(match) {
  if (match.startsWith('sow_live_')) return `sow_live_… (${match.length} chars)`;
  return `${match.slice(0, 12)}…`;
}

/** Scan one string; returns [{ line, shown }] for each pattern that hits (first hit per pattern). */
export function scanText(text, patterns) {
  const found = [];
  for (const pattern of patterns) {
    const m = text.match(pattern);
    if (!m) continue;
    const line = text.slice(0, m.index).split('\n').length;
    found.push({ line, shown: redact(m[0]) });
  }
  return found;
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

function scanFiles(files, patterns) {
  const hits = [];
  for (const file of files) {
    if (BINARY_EXT.test(file)) continue;
    const text = readFileSync(file, 'latin1');
    for (const f of scanText(text, patterns)) hits.push({ file, ...f });
  }
  return hits;
}

/** Every file in dist/ against every pattern. dist/ itself is never skipped. */
export function scanDist(distDir) {
  function* all(dir) {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) yield* all(p);
      else yield p;
    }
  }
  return scanFiles(all(distDir), ALL_PATTERNS);
}

/** The committed source that could leak a token, against the token pattern only. */
export function scanSource(root) {
  const files = [];
  for (const d of ['netlify', 'src', 'scripts', 'public', '_mockups', '_versions', 'company-launch']) {
    const p = join(root, d);
    if (existsSync(p)) files.push(...walk(p));
  }
  // Every text file at the repo root: docs, plans, proposals (*.md, *.html), index.html and the config files.
  for (const name of readdirSync(root)) {
    const p = join(root, name);
    if (/\.(md|html|toml|json|mjs|js|ts|txt|ya?ml)$/.test(name) && statSync(p).isFile()) files.push(p);
  }
  return scanFiles(files, [TOKEN_PATTERN]);
}

function main() {
  const dist = join(ROOT, 'dist');
  // The acceptance check is about the BUILT bundle, so a missing dist/ fails
  // (as it always did). `--source-only` is the explicit opt-out.
  const requireDist = !process.argv.includes('--source-only');
  let bad = 0;
  const report = (hits) => {
    for (const h of hits) {
      console.error(`FOUND key-like string in ${h.file}:${h.line}: ${h.shown}`);
      bad++;
    }
  };

  const haveDist = existsSync(dist);
  if (haveDist) report(scanDist(dist));
  report(scanSource(ROOT));

  if (!haveDist) {
    console.error('check:nosecrets WARNING — dist/ not found: the built bundle was NOT scanned (run `npm run build` first).');
    if (requireDist) {
      console.error('check:nosecrets FAILED — no dist/ to scan (pass --source-only to scan the source alone)');
      process.exit(1);
    }
  }
  if (bad) {
    console.error(`check:nosecrets FAILED (${bad} finding(s))`);
    process.exit(1);
  }
  console.log(
    haveDist
      ? 'check:nosecrets OK — no sk- / sk-ant- / sb_secret_ / service-role strings in dist/, no sow_live_ tokens in dist/ or source'
      : 'check:nosecrets OK (source only) — no sow_live_ tokens in source; dist/ not scanned',
  );
}

if (process.argv[1] && basename(process.argv[1]) === 'check-no-secrets.mjs' && fileURLToPath(import.meta.url) === process.argv[1]) main();
