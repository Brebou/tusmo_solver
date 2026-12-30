import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const scripts = [
  'tusmo_reviewer.user.js',
  'tusmo_reviewer_beta.user.js',
  'tusmo_suggestor.user.js',
];

const mots = items => Array.from(items, x => x.w);

for (const file of scripts) {
  const window = { addEventListener() {}, matchMedia() { return { matches: false }; } };
  const document = {
    readyState: 'loading',
    getElementById() { return null; },
    querySelector() { return null; },
    createElement() { return {}; },
    body: null,
    documentElement: null,
  };
  const context = {
    window,
    document,
    console,
    localStorage: { getItem() { return null; }, setItem() {} },
    setTimeout,
    clearTimeout,
    setInterval() { return 0; },
    clearInterval() {},
    fetch: async () => { throw new Error('network disabled'); },
    location: { href: '' },
    navigator: { userAgent: '' },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), context);
  const debug = window.__TR_DEBUG;
  const words = ['abcde', 'abcef', 'abcfg', 'zzzzz'];
  debug.injecter(words, ['abcde', 'abcef'], new Map(), new Map());

  const partie = {
    k: 5,
    lettre: 'a',
    solution: 'abcfg',
    attempts: [{ word: 'abcde', result: [1, 1, 1, 0, 0] }],
    signature: `fallback-${file}`,
    analyses: new Map(),
  };
  assert.deepEqual(mots(debug.remainingAvant(0, partie)), ['abcde', 'abcef']);
  assert.deepEqual(mots(debug.remainingAvant(1, partie)), ['abcfg']);

  debug.injecter(words, ['zzzzz'], new Map(), new Map());
  const sansCandidatFiltre = {
    k: 5,
    lettre: 'a',
    solution: 'abcfg',
    attempts: [],
    signature: `fallback-initial-${file}`,
    analyses: new Map(),
  };
  assert.deepEqual(
    mots(debug.remainingAvant(0, sansCandidatFiltre)),
    ['abcde', 'abcef', 'abcfg'],
  );
}

console.log('tests fallback: OK');
