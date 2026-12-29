#!/usr/bin/env node
// Fail-closed pre-deploy public-claims gate for the DialectOS GitHub Pages site
// (fleet "5-Checkpoint Fleet Guardrails" SOP, item 8). Ported from
// simon/sandrunes-site scripts/check-claims.mjs with DialectOS paths and rules.
//
// Runs on the published docs/ tree before anything is uploaded or deployed, and
// exits 1 listing every violation it found:
//   1. Structure: the directory and the four artifacts the post-deploy smoke
//      test fetches (index.html, llms.txt, robots.txt, sitemap.xml) must exist.
//   2. Public-text discipline (public-claims law) over every published text
//      file: no internal audit narration, triage tags (P0/P1/P2 followed by a
//      dash or colon), handoff jargon, tracker/session ids, local home or
//      volume paths, tailnet hostnames, or placeholder slop. A line carrying
//      `<!-- public-claims-ignore -->` is exempt, for deliberate examples.
//   3. Front-door parity (index.html + llms.txt) against the repository's own
//      sources of truth, so the site cannot state a stale number or a package
//      that does not exist:
//        - "N dialects|variants"  == ALL_SPANISH_DIALECTS.length (packages/types)
//        - "N MCP tools"          == tool registrations       (packages/mcp)
//        - stated x.y.z version   == package.json#version
//      Historical plan and launch-kit documents under docs/ are not front-door
//      claims and are covered by rule 2 only.
//   4. When ~/.agents/bin/public-claims-gate.py exists on the host, its
//      --offline pass runs too. CI runners do not have it; that is reported as
//      a skip, never as a pass.
//
// Usage: node scripts/check-claims.mjs [--dir <path>]      default --dir docs
// Exit:   0 = the tree is safe to deploy, 1 = fail closed (do not deploy).

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IGNORE_MARKER = 'public-claims-ignore';

// Same four paths scripts/smoke-pages.mjs fetches after the deploy.
const REQUIRED_ARTIFACTS = ['index.html', 'llms.txt', 'robots.txt', 'sitemap.xml'];

// Files whose public claims are held to the repository's sources of truth.
const FRONT_DOOR_FILES = ['index.html', 'llms.txt'];

const TEXT_EXTENSIONS = new Set([
  '.html', '.htm', '.txt', '.md', '.markdown', '.js', '.mjs', '.cjs', '.css',
  '.json', '.xml', '.yml', '.yaml', '.svg', '.sh', '.ps1', '.py', '.toml', '.webmanifest',
]);
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.otf',
  '.eot', '.pdf', '.zip', '.gz', '.tgz', '.mp4', '.webm', '.wasm', '.avif', '.bmp',
]);

// Public-text rules of the public-claims law, ported from agent-policy
// ops/public-claims-gate.py (_PUBLIC_TEXT_RULES). The bare "P0/P1/P2" form is
// deliberately NOT used: docs/plans/*.md publish headings such as
// "### P0 correctness gates" that are legitimate public content.
const PUBLIC_TEXT_RULES = [
  ['internal_audit_narration', /\b(?:adversarial\s+)?truth[- ]audit\b|\bcaught in the wild\b/i,
    'internal audit narration on a public page'],
  ['internal_priority_tag', /\bP[012]\s*(?:\u2014|--|-|:|\band\b\s*P[012])/,
    'internal priority tag (P0/P1/P2 with a dash or colon)'],
  ['internal_handoff_jargon', /\bthe handoff\b|\bhandoff (?:doc(?:ument)?|file)\b|\bworld\s+[ab]\b/i,
    'internal handoff jargon'],
  ['internal_tracker_or_session_id', /\b(?:td-[0-9a-f]{6}|sess_[0-9a-f]{8,})\b/,
    'internal tracker or session id'],
  ['local_home_or_volume_path', /(?:\/Users\/[A-Za-z0-9_.-]+|\/home\/[A-Za-z0-9_.-]+|\/Volumes\/[A-Za-z0-9_.-]+)/,
    'local home or volume path'],
  ['tailnet_hostname', /(?<![A-Za-z0-9.-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+ts\.net\b/i,
    'tailnet hostname'],
  ['placeholder_slop', /\b(?:TODO:\s*fill\s+in|TBD\s+before\s+merge|Lorem\s+ipsum)\b/i,
    'placeholder slop'],
];

function parseArgs(argv) {
  let dir = join(ROOT, 'docs');
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dir' || arg.startsWith('--dir=')) {
      const value = arg === '--dir' ? argv[i + 1] : arg.slice('--dir='.length);
      if (!value) throw new Error('--dir needs a path');
      if (arg === '--dir') i += 1;
      dir = resolve(value);
    } else {
      throw new Error(`unknown argument: ${arg} (usage: check-claims.mjs [--dir <path>])`);
    }
  }
  return { dir };
}

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir).sort()) {
    if (entry === '.git' || entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function isTextFile(file) {
  const dot = file.lastIndexOf('.');
  const ext = dot === -1 ? '' : file.slice(dot).toLowerCase();
  if (TEXT_EXTENSIONS.has(ext)) return true;
  if (BINARY_EXTENSIONS.has(ext)) return false;
  // Unknown extension: treat as text unless the first bytes contain NUL.
  return !readFileSync(file).subarray(0, 8000).includes(0);
}

// --- repository sources of truth for the front-door parity rules -------------

function countDialects() {
  const src = readFileSync(join(ROOT, 'packages/types/src/index.ts'), 'utf8');
  const block = /export const ALL_SPANISH_DIALECTS[^=]*=\s*\[([\s\S]*?)\];/.exec(src);
  if (!block) throw new Error('could not read ALL_SPANISH_DIALECTS from packages/types/src/index.ts');
  const count = (block[1].match(/"[a-z]{2}-[A-Z]{2}"/g) ?? []).length;
  if (count === 0) throw new Error('ALL_SPANISH_DIALECTS parsed to 0 entries');
  return count;
}

function countMcpTools() {
  const base = join(ROOT, 'packages/mcp/src');
  if (!existsSync(base)) throw new Error('packages/mcp/src is missing');
  const names = new Set();
  const registration = /(?:registerScoredTool\(\s*server\s*,\s*|server\.tool\(\s*)"([a-z_]+)"/g;
  for (const file of walkFiles(base)) {
    if (!file.endsWith('.ts') || file.split(sep).includes('__tests__')) continue;
    for (const m of readFileSync(file, 'utf8').matchAll(registration)) names.add(m[1]);
  }
  if (names.size === 0) throw new Error('no MCP tool registrations found under packages/mcp/src');
  return names.size;
}

function readTruth() {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+/.test(version)) {
    throw new Error('package.json has no x.y.z version');
  }
  const packages = new Set();
  for (const entry of readdirSync(join(ROOT, 'packages')).sort()) {
    const manifest = join(ROOT, 'packages', entry, 'package.json');
    if (!existsSync(manifest)) continue;
    const { name } = JSON.parse(readFileSync(manifest, 'utf8'));
    if (typeof name === 'string') packages.add(name);
  }
  if (packages.size === 0) throw new Error('no packages/*/package.json names found');
  return { dialects: countDialects(), mcpTools: countMcpTools(), version, packages };
}

// --- checks -------------------------------------------------------------------

function checkLine(line, where, truth, errors) {
  if (line.includes(IGNORE_MARKER)) return;
  for (const [rule, pattern, reason] of PUBLIC_TEXT_RULES) {
    const m = pattern.exec(line);
    if (m) errors.push(`${where}: [${rule}] ${reason}: "${m[0].slice(0, 80)}"`);
  }
  if (!truth) return; // parity applies to front-door files only (truth passed per file)
  for (const m of line.matchAll(/\b(\d+)\s+(?:Spanish\s+)?(?:regional\s+)?(?:dialects|variants)\b/gi)) {
    if (Number(m[1]) !== truth.dialects) {
      errors.push(`${where}: dialect claim "${m[0]}" but the repository defines ${truth.dialects}`);
    }
  }
  for (const m of line.matchAll(/\b(\d+)\s+MCP tools\b/gi)) {
    if (Number(m[1]) !== truth.mcpTools) {
      errors.push(`${where}: MCP tool claim "${m[0]}" but packages/mcp registers ${truth.mcpTools}`);
    }
  }
  // x.y.z as its own token: not glued to a word, not a 4-part build number; a
  // sentence period after it ("release v0.3.1.") must not hide it.
  for (const m of line.matchAll(/(?<![\w.-])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)(?!\w|\.\d)/g)) {
    if (m[1] !== truth.version) {
      errors.push(`${where}: version "${m[0]}" but package.json is ${truth.version}`);
    }
  }
  for (const m of line.matchAll(/@dialectos\/[a-z0-9-]+/g)) {
    if (!truth.packages.has(m[0])) {
      errors.push(`${where}: advertised package "${m[0]}" is not a workspace package`);
    }
  }
}

function runHostGate(errors) {
  const gate = join(homedir(), '.agents/bin/public-claims-gate.py');
  if (!existsSync(gate)) {
    console.log(`SKIP: host public-claims gate not installed at ${gate} (the in-repo rules above are the gate)`);
    return;
  }
  const res = spawnSync('python3', [gate, '--repo', ROOT, '--offline'], { encoding: 'utf8' });
  const tail = `${res.stdout}${res.stderr}`.trim().split('\n').slice(-3).join(' | ');
  if (res.error || res.status !== 0) {
    errors.push(`host public-claims gate failed (exit ${res.status ?? res.error?.message}): ${tail}`);
    return;
  }
  console.log(`PASS: host public-claims gate --offline: ${tail}`);
}

function finish(errors, summary, displayDir) {
  if (errors.length > 0) {
    console.error(`FAIL: public-claims gate found ${errors.length} problem(s) in ${displayDir}:`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exitCode = 1;
    return;
  }
  console.log(`PASS: public-claims gate verified ${summary}`);
}

function main() {
  const { dir } = parseArgs(process.argv.slice(2));
  const errors = [];
  const relDir = relative(process.cwd(), dir);
  const displayDir = relDir && !relDir.startsWith('..') ? relDir : dir;

  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    errors.push(`${displayDir}: not a directory (nothing built to deploy)`);
    finish(errors, '', displayDir);
    return;
  }
  for (const artifact of REQUIRED_ARTIFACTS) {
    if (!existsSync(join(dir, artifact))) errors.push(`${displayDir}: missing required artifact: ${artifact}`);
  }

  let truth = null;
  try {
    truth = readTruth();
  } catch (e) {
    errors.push(`could not read the repository's sources of truth for parity: ${e.message}`);
  }

  let scanned = 0;
  for (const file of walkFiles(dir)) {
    if (!isTextFile(file)) continue;
    scanned += 1;
    const rel = relative(dir, file);
    const where = join(displayDir, rel);
    const lines = readFileSync(file, 'utf8').split('\n');
    const lineTruth = FRONT_DOOR_FILES.includes(rel) ? truth : null;
    lines.forEach((line, index) => checkLine(line, `${where}:${index + 1}`, lineTruth, errors));
  }

  runHostGate(errors);
  const parity = truth
    ? `; parity ok: ${truth.dialects} dialects, ${truth.mcpTools} MCP tools, v${truth.version}`
    : '';
  finish(errors, `${scanned} text file(s) in ${displayDir} against ${PUBLIC_TEXT_RULES.length} public-text rules${parity}`, displayDir);
}

try {
  main();
} catch (e) {
  console.error(`FAIL: ${e.message}`);
  process.exitCode = 1;
}
