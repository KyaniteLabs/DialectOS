import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const script = 'scripts/check-claims.mjs';
// An empty HOME hides the optional host gate so these tests exercise the
// in-repo rules deterministically on every machine.
const isolatedHome = mkdtempSync(join(tmpdir(), 'dialectos-claims-home-'));

function run(...args) {
  const res = spawnSync('node', [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: isolatedHome },
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

function copiedSite() {
  const dir = join(mkdtempSync(join(tmpdir(), 'dialectos-claims-')), 'site');
  cpSync('docs', dir, { recursive: true });
  return dir;
}

test('check-claims passes on the committed docs/ site', () => {
  const res = run('--dir', 'docs');
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /PASS: public-claims gate verified \d+ text file\(s\) in docs against 7 public-text rules/);
  assert.match(res.stdout, /parity ok: \d+ dialects, \d+ MCP tools, v\d+\.\d+\.\d+/);
});

test('check-claims fails closed when the target directory does not exist', () => {
  const res = run('--dir', join(tmpdir(), 'dialectos-claims-does-not-exist'));
  assert.equal(res.code, 1);
  assert.match(res.stderr, /FAIL: public-claims gate found 1 problem/);
  assert.match(res.stderr, /not a directory \(nothing built to deploy\)/);
});

test('check-claims rejects an unknown argument', () => {
  const res = run('--bogus');
  assert.equal(res.code, 1);
  assert.match(res.stderr, /unknown argument: --bogus/);
});

test('check-claims requires the artifacts the smoke test fetches', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dialectos-claims-partial-'));
  writeFileSync(join(dir, 'index.html'), '<html><title>DialectOS</title></html>');
  const res = run('--dir', dir);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /missing required artifact: llms\.txt/);
  assert.match(res.stderr, /missing required artifact: robots\.txt/);
  assert.match(res.stderr, /missing required artifact: sitemap\.xml/);
});

test('check-claims flags internal narration, local paths and stale front-door claims', () => {
  const dir = copiedSite();
  appendFileSync(join(dir, 'index.html'), [
    '<p>truth-audit notes live at /home/simon/notes. P1: fix before launch.</p>',
    '<p>Now with 24 dialects and 19 MCP tools, release v0.3.1. npm install -g @dialectos/nope</p>',
  ].join('\n'));
  const res = run('--dir', dir);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /\[internal_audit_narration\]/);
  assert.match(res.stderr, /\[internal_priority_tag\]/);
  assert.match(res.stderr, /\[local_home_or_volume_path\]/);
  assert.match(res.stderr, /dialect claim "24 dialects" but the repository defines \d+/);
  assert.match(res.stderr, /MCP tool claim "19 MCP tools" but packages\/mcp registers \d+/);
  assert.match(res.stderr, /version "v0\.3\.1" but package\.json is \d+\.\d+\.\d+/);
  assert.match(res.stderr, /"@dialectos\/nope" is not a workspace package/);
});

test('check-claims reports file and line for each violation', () => {
  const dir = copiedSite();
  appendFileSync(join(dir, 'llms.txt'), '\nThe handoff says TBD before merge.\n');
  const res = run('--dir', dir);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /llms\.txt:\d+: \[internal_handoff_jargon\]/);
  assert.match(res.stderr, /llms\.txt:\d+: \[placeholder_slop\]/);
});

test('check-claims honors the public-claims-ignore marker on deliberate examples', () => {
  const dir = copiedSite();
  appendFileSync(join(dir, 'llms.txt'), '\nExample path for the on-prem guide: /home/simon/x <!-- public-claims-ignore -->\n');
  const res = run('--dir', dir);
  assert.equal(res.code, 0, res.stderr);
});

test('pages deploy workflow gates before upload and deploy and re-runs on gate-only changes', () => {
  const workflow = readFileSync('.github/workflows/pages.yml', 'utf8');
  const gate = workflow.indexOf('node scripts/check-claims.mjs --dir docs');
  const upload = workflow.indexOf('actions/upload-pages-artifact@');
  const deploy = workflow.indexOf('actions/deploy-pages@');
  assert.ok(gate > 0, 'gate step must call the claims script');
  assert.ok(gate < upload && upload < deploy, 'gate must run before the artifact upload and the deploy');
  assert.match(workflow, /- 'scripts\/check-claims\.mjs'/);
  const gateStep = workflow.slice(workflow.lastIndexOf('- name:', gate), gate);
  assert.match(gateStep, /set -eu/);
  assert.match(gateStep, /test -d docs/);
  assert.match(gateStep, /fail-closed/i);
});
