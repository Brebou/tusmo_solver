import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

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
vm.runInContext(fs.readFileSync(new URL('../tusmo_suggestor.user.js', import.meta.url), 'utf8'), context);
const debug = window.__TR_DEBUG;
const words = fs.readFileSync(new URL('../data/mots_tusmo_coeur.txt', import.meta.url), 'utf8')
  .split(/\r?\n/).map(x => x.trim()).filter(w => w.length === 5 && w[0] === 'a').slice(0, 80);
const solutions = words.slice(0, 40);
const freq = new Map(), counts = new Map();
for (const w of words) { freq.set(w, freq.size + 1); counts.set(w, 10 + freq.size); }
debug.injecter(words, solutions, freq, counts);
const pool = debug.poolPour(5, 'a');
const remaining = pool.filter(x => solutions.includes(x.w));
const uiRepetitionModel = debug.positionnelModeleUI([
  { w: 'aeecd', codes: Uint8Array.from('aeecd', c => c.charCodeAt(0) - 97) },
], 5);
const uiRepeatedGuess = { w: 'eeabc', codes: Uint8Array.from('eeabc', c => c.charCodeAt(0) - 97) };
const uiExactGuess = { w: 'aeecd', codes: Uint8Array.from('aeecd', c => c.charCodeAt(0) - 97) };
for (const degree of ['d1', 'occ2', 'occ3', 'atleast2', 'atleast3']) {
  assert.equal(debug.positionnelScoreUI(uiRepeatedGuess, uiRepetitionModel, degree, { baseWeight: 0 }), 0, degree);
  assert.ok(debug.positionnelScoreUI(uiExactGuess, uiRepetitionModel, degree, { baseWeight: 0 }) > 0, degree);
}
const criteria = [
  'pos-d1', 'pos-d2', 'pos-d3', 'pos-atleast', 'pos-d1-fb', 'pos-d1-future',
  'pos-d1-cand', 'pos-d1-fb-cand', 'pos-d1-freq', 'pos-d1-freq-cand', 'pos-d1-freq-fb-cand',
  'ensemble-4', 'ensemble-3', 'ensemble-35', 'ensemble-humain',
];
for (const crit of criteria) {
  debug.defCriterium(crit);
  const scan = debug.scanCriterium(crit, pool, remaining, 5, 6, 5, 0, remaining[0].w, true, null);
  assert.ok(scan?.top.length, crit);
  assert.equal(scan.crit, crit);
  assert.ok(scan.top.every(x => Number.isFinite(x.S)), crit);
}
for (const crit of ['pos-d1-freq-fb-cand', 'ensemble-4', 'ensemble-humain']) {
  debug.defCriterium(crit);
  const scan = debug.scanCriterium(crit, pool, remaining, 5, 5, 5, 0, remaining[0].w, true, null);
  assert.ok(scan?.top.length, crit);
  assert.ok(scan.top.every(x => x.cand), crit);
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
for (const crit of ['pos-d1', 'ensemble-4']) {
  debug.defCriterium(crit);
  const solution = solutions[1], played = solutions[0];
  const partie = {
    k: 5, lettre: solution[0], solution,
    attempts: [{ word: played, result: resultFor(played, solution) }],
    analyses: new Map(), signature: `test-positionnel-${crit}`,
  };
  const res = await debug.analyserCoup(0, partie, () => {});
  assert.ok(res, crit);
  assert.equal(res.crit, crit);
  assert.ok(Number.isFinite(res.delta) && res.delta >= 0, crit);
  assert.ok(res.alternatives.every(x => Number.isFinite(x.delta)), crit);
}
console.log('tests suggestor positionnel: OK');
