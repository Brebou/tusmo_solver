import assert from 'node:assert/strict';
import { construireModelePositionnel, scorePositionnel, scoreFrequence, choisirCoupPositionnel } from './positionnel.mjs';

function mot(w) {
  return { w, codes: Uint8Array.from(w, c => c.charCodeAt(0) - 97) };
}

function feedbackCode(g, s, k) {
  const scratch = new Int32Array(26);
  let code = 0;
  let pow = 1;
  for (let i = 0; i < k; i++) {
    if (g[i] === s[i]) code += 2 * pow;
    else scratch[s[i]]++;
    pow *= 3;
  }
  pow = 1;
  for (let i = 0; i < k; i++) {
    if (g[i] !== s[i] && scratch[g[i]] > 0) {
      scratch[g[i]]--;
      code += pow;
    }
    pow *= 3;
  }
  return code;
}

const remaining = ['abcde', 'aeeee', 'abcfg'].map(mot);
const model = construireModelePositionnel(remaining, 5);
assert.equal(model.N, 3);
assert.equal(model.pos1[0 * 26], 3);
assert.equal(model.pos1[1 * 26 + 1], 2);
assert.equal(model.base[4], 2);
assert.equal(model.pos2[1 * 26 + 4], 1);
assert.equal(model.pos3[3 * 26 + 4], 1);
assert.equal(model.occ[1][2 * 26 + 4], 1);
assert.equal(model.occ[2][3 * 26 + 4], 1);

const secondModel = construireModelePositionnel([mot('zzzzz')], 5);
assert.equal(secondModel.pos1[0], 0);
assert.equal(secondModel.base[0], 0);
assert.equal(secondModel.pos1[25], 1);

const guess = mot('aeeee');
const d1 = scorePositionnel(guess, model, 'd1', { baseWeight: 0 });
const d2 = scorePositionnel(guess, model, 'occ2', { baseWeight: 0 });
const d3 = scorePositionnel(guess, model, 'occ3', { baseWeight: 0 });
assert.ok(Math.abs(d1 - 0.31666666666666665) < 1e-12);
assert.ok(Math.abs(d2 - 0.3) < 1e-12);
assert.ok(Math.abs(d3 - 0.31666666666666665) < 1e-12);
assert.throws(() => scorePositionnel(guess, model, 'invalid'), /degré positionnel inconnu/);

const repetitionModel = construireModelePositionnel([mot('aeecd')], 5);
const repeatedGuess = mot('eeabc');
for (const degree of ['d1', 'occ2', 'occ3', 'atleast2', 'atleast3']) {
  assert.equal(scorePositionnel(repeatedGuess, repetitionModel, degree, { baseWeight: 0 }), 0, degree);
  assert.ok(scorePositionnel(mot('aeecd'), repetitionModel, degree, { baseWeight: 0 }) > 0, degree);
}

const pool = ['abcde', 'abcef', 'abcfg', 'zzzzz'].map(mot);
const endRemaining = pool.slice(0, 2);
const endChoice = choisirCoupPositionnel({
  pool,
  remaining: endRemaining,
  k: 5,
  attemptsLeft: 2,
  maxPairs: 1000,
  mode: 'pos',
  degree: 'd1',
  config: { candidateBonus: 0 },
  outils: { feedbackCode, prefiltrer: p => p },
});
assert.ok(endRemaining.includes(endChoice));

const quadRemaining = pool.slice(0, 3);
const quadChoice = choisirCoupPositionnel({
  pool,
  remaining: quadRemaining,
  k: 5,
  attemptsLeft: 6,
  maxPairs: 1000,
  mode: 'quad',
  degree: 'd1',
  config: { posWeight: 0, candidateBonus: 0, feedbackWeight: 0, futureWeight: 0, tieEps: 0, priorMix: 0 },
  outils: { feedbackCode, prefiltrer: p => p, poidsPrior: () => 1, biaisDeFreq: () => 0 },
});
const quadScores = pool.map(m => {
  const classes = new Map();
  for (const s of quadRemaining) {
    const code = feedbackCode(m.codes, s.codes, 5);
    classes.set(code, (classes.get(code) || 0) + 1);
  }
  let q = 0;
  for (const [code, n] of classes) if (code !== 3 ** 5 - 1) q += (n / quadRemaining.length) ** 2;
  return { m, q };
});
const bestQuad = Math.min(...quadScores.map(x => x.q));
assert.equal(quadScores.find(x => x.m === quadChoice).q, bestQuad);

const afterOpeningChoice = choisirCoupPositionnel({
  pool,
  remaining: endRemaining,
  k: 5,
  attemptsLeft: 5,
  maxPairs: 1000,
  mode: 'pos',
  degree: 'd1',
  config: { candidateBonus: 0, candidateOnlyAfterFirst: true },
  outils: { feedbackCode, prefiltrer: p => p },
});
assert.ok(endRemaining.includes(afterOpeningChoice));

const frequent = mot('abcde');
const rare = mot('abcfg');
const counts = new Map([['abcde', 1000], ['abcfg', 1]]);
assert.ok(scoreFrequence(frequent, { countsMap: counts }, null, 3) > scoreFrequence(rare, { countsMap: counts }, null, 3));

console.log('tests positionnel: OK');
