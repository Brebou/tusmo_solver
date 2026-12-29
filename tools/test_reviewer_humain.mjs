import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { analyseFeedback, construireCroyanceHumaine } from './humain.mjs';

const window = { addEventListener() {}, matchMedia() { return { matches: false }; } };
const document = { readyState: 'loading', getElementById() { return null; }, querySelector() { return null; }, createElement() { return {}; }, body: null, documentElement: null };
const context = {
  window, document, console,
  localStorage: { getItem() { return null; }, setItem() {} },
  setTimeout, clearTimeout, setInterval() { return 0; }, clearInterval() {},
  fetch: async () => { throw new Error('network disabled'); },
  location: { href: '' }, navigator: { userAgent: '' },
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(new URL('../tusmo_reviewer_beta.user.js', import.meta.url), 'utf8'), context);
const debug = window.__TR_DEBUG;
const words = fs.readFileSync(new URL('../data/mots_tusmo_coeur.txt', import.meta.url), 'utf8')
  .split(/\r?\n/).map(x => x.trim()).filter(w => w.length === 5 && w[0] === 'a').slice(0, 80);
const solutions = words.slice(0, 40);
const freq = new Map(), counts = new Map();
for (const w of words) { freq.set(w, freq.size + 1); counts.set(w, 10 + freq.size); }
debug.injecter(words, solutions, freq, counts);
const pool = debug.poolPour(5, 'a');
const remaining = pool.filter(x => solutions.includes(x.w));
assert.ok(remaining.length > 2);
const F = new Map(remaining.map((x, i) => [x.w, (remaining.length - i) / remaining.length]));
const fsum = [...F.values()].reduce((a, b) => a + b, 0);
const actualBelief = debug.croyanceHumaine(remaining, { F, fsum }, 3);
const expectedBelief = construireCroyanceHumaine(remaining, { F, fsum }, 3);
assert.deepEqual(Array.from(actualBelief.h), Array.from(expectedBelief.h));
assert.deepEqual(Array.from(actualBelief.ranks), Array.from(expectedBelief.ranks));
const codes = Uint8Array.from([0, 1, 2]);
assert.equal(debug.analyseFeedbackHumain(codes, 13, 3).load, analyseFeedback(codes, 13, 3).load);
for (const crit of ['eatt', 'quad-proba', 'human-eatt', 'human-quad']) {
  debug.defCriterium(crit);
  const scan = debug.scanCriterium(crit, pool, remaining, 5, 6, 5, 0, remaining[0].w, true, null);
  assert.ok(scan?.top.length, crit);
  assert.ok(scan.top.every(x => Number.isFinite(x.S) || crit === 'eatt'), crit);
}
function resultFor(guess, solution) {
  const code = debug.feedbackCode(
    Uint8Array.from(guess, c => c.charCodeAt(0) - 97),
    Uint8Array.from(solution, c => c.charCodeAt(0) - 97), 5);
  const out = [];
  let x = code;
  for (let i = 0; i < 5; i++) { out.push(x % 3); x = Math.floor(x / 3); }
  return out;
}
for (const crit of ['eatt', 'human-eatt', 'human-quad']) {
  debug.defCriterium(crit);
  const solution = solutions[1], played = solutions[0];
  const partie = {
    k: 5, lettre: solution[0], solution,
    attempts: [{ word: played, result: resultFor(played, solution) }],
    analyses: new Map(), signature: `test-${crit}`,
  };
  const res = await debug.analyserCoup(0, partie, () => {});
  assert.ok(res, crit);
  assert.equal(res.crit, crit);
  assert.ok(Number.isFinite(res.delta) && res.delta >= 0, crit);
  assert.ok(res.alternatives.every(x => Number.isFinite(x.delta)), crit);
}
console.log('tests reviewer humain: OK');
