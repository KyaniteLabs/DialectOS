// Contract between the two engines a reader can meet:
//   - the browser client engine shipped in docs/dialectos-engine.js, which the
//     GitHub Pages demo runs when /api/translate is absent, and
//   - the shared lexical engine in packages/providers (applyLexicalSubstitution),
//     which the CLI, the MCP server and the Desktop app run.
// On the shipped demo presets the browser output must agree with the shared
// engine on the article in front of every noun, and must never pair an article
// with a swapped noun of the other gender.
//
// Audit ledger row 40 (2026-11-07): the client engine replaced words with bare
// regexes, so "el ordenador está en el autobús" (es-PR) came out as
// "el computadora está en el guagua" and the es-MX preset began
// "El computadora", while the shared engine returned
// "la computadora / la guagua / La computadora".
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ensurePackageBuilt } from '../../scripts/lib/ensure-built.mjs';

// The contract compares built artifacts, so both packages must be built.
ensurePackageBuilt('types');
ensurePackageBuilt('providers');

const { applyLexicalSubstitution } = await import(
  '../../packages/providers/dist/lexical-substitution.js'
);
const { articleMatchesNoun, resolveNounGender } = await import(
  '../../packages/types/dist/index.js'
);

const html = readFileSync('docs/index.html', 'utf8');
const PRESETS = Object.fromEntries(
  [...html.matchAll(/'([^']+)':\s*\{\s*text:\s*'([^']*)',\s*target:\s*'([^']*)'\s*\}/gu)].map(
    ([, key, text, target]) => [key, { key, text, target }]
  )
);

function loadClientEngine() {
  const window = {};
  const source = readFileSync('docs/dialectos-engine.js', 'utf8');
  runInContext(source, createContext({ window }), { filename: 'docs/dialectos-engine.js' });
  return window;
}

const engine = loadClientEngine();
// The page's adaptation entry point. `applyAdaptations` is the bare-table pass
// the audit-time page called; `adaptForDialect` is the shared-engine pipeline
// that replaced it. Either way the output is what a visitor would read.
const adapt = engine.adaptForDialect ?? engine.applyAdaptations;
assert.equal(typeof adapt, 'function', 'docs/dialectos-engine.js exports no adaptation entry point');
const runPreset = (preset) => adapt(preset.text, preset.target);
const sharedPreset = (preset) => applyLexicalSubstitution(preset.text, preset.target);

// The articles the shared engine rewrites when a swap changes gender
// (fixArticleGender): [masculine, feminine], then the contractions.
const ARTICLE_PAIRS = [
  ['el', 'la'],
  ['un', 'una'],
  ['los', 'las'],
  ['este', 'esta'],
  ['ese', 'esa'],
  ['aquel', 'aquella'],
  ['ningún', 'ninguna'],
  ['algún', 'alguna'],
];
const ARTICLE_PATTERN = [
  'del',
  'al',
  'de\\s+la',
  'a\\s+la',
  ...ARTICLE_PAIRS.flat().sort((a, b) => b.length - a.length),
].join('|');

// Every "<article> <noun>" pair in a text. Boundaries match the shared engine's
// own article patterns: an article starts after a non-letter and the noun ends
// at a non-letter. The article is lower-cased with single spaces, so "de la"
// and "a la" compare as the contractions they are.
const ARTICLE_RE = new RegExp(
  `(^|[^\\p{L}\\p{N}])(${ARTICLE_PATTERN})(\\s+)(\\p{L}+)(?=[^\\p{L}\\p{N}]|$)`,
  'giu'
);

function articleNounPairs(text) {
  return [...text.matchAll(ARTICLE_RE)].map((match) => ({
    article: match[2].replace(/\s+/gu, ' ').toLowerCase(),
    noun: match[4],
  }));
}

// A word the client engine introduced: absent from the preset's source text.
const introduced = (preset, word) =>
  !new RegExp(`(^|[^\\p{L}\\p{N}])${word}(?=[^\\p{L}\\p{N}]|$)`, 'iu').test(preset.text);

// Article agreement only: wherever both engines put an article in front of the
// same noun, it must be the same article. A noun the browser engine left as a
// different word is a vocabulary difference, not an agreement one.
function assertAgreesWithSharedEngine(preset, browserOut, sharedOut) {
  const browserPairs = articleNounPairs(browserOut);
  for (const { article, noun } of articleNounPairs(sharedOut)) {
    const browserPair = browserPairs.find((pair) => pair.noun.toLowerCase() === noun.toLowerCase());
    if (!browserPair) continue;
    assert.equal(
      browserPair.article,
      article,
      `${preset.key}: the browser engine says "${browserPair.article} ${browserPair.noun}" where the shared engine says "${article} ${noun}": "${browserOut}"`
    );
  }
}

test('the browser engine matches the shared engine article agreement on the audited es-PR / es-MX presets', () => {
  // Audit ledger row 40, the shipped fixtures as worded in the ledger.
  const puertoRico = PRESETS['es-pr-orange'];
  const mexico = PRESETS['es-mx-file'];
  assert.ok(puertoRico, 'the shipped es-PR preset es-pr-orange is missing from docs/index.html');
  assert.ok(mexico, 'the shipped es-MX preset es-mx-file is missing from docs/index.html');

  const browserPR = runPreset(puertoRico);
  assert.match(browserPR, /la computadora/u, `es-PR: ${browserPR}`);
  assert.match(browserPR, /la guagua/u, `es-PR: ${browserPR}`);
  assert.doesNotMatch(browserPR, /el computadora/iu, `es-PR: ${browserPR}`);
  assert.doesNotMatch(browserPR, /el guagua/iu, `es-PR: ${browserPR}`);

  const browserMX = runPreset(mexico);
  assert.match(browserMX, /^La computadora/u, `es-MX: ${browserMX}`);
  assert.doesNotMatch(browserMX, /^El computadora/u, `es-MX: ${browserMX}`);

  assertAgreesWithSharedEngine(puertoRico, browserPR, sharedPreset(puertoRico));
  assertAgreesWithSharedEngine(mexico, browserMX, sharedPreset(mexico));
});

test('every article the shared engine settles on survives the browser engine on every shipped preset', () => {
  assert.ok(Object.keys(PRESETS).length > 0, 'no presets found in docs/index.html');
  for (const preset of Object.values(PRESETS)) {
    assertAgreesWithSharedEngine(preset, runPreset(preset), sharedPreset(preset));
  }
});

test('the browser engine never pairs an article with a swapped noun of the other gender', () => {
  for (const preset of Object.values(PRESETS)) {
    const browserOut = runPreset(preset);
    for (const { article, noun } of articleNounPairs(browserOut)) {
      if (!introduced(preset, noun)) continue;
      const gender = resolveNounGender(noun);
      assert.notEqual(
        articleMatchesNoun(article, noun),
        false,
        `${preset.key}: the browser engine output has "${article} ${noun}" but "${noun}" is ${
          gender === 'f' ? 'feminine' : 'masculine'
        }: "${browserOut}"`
      );
    }
  }
});
