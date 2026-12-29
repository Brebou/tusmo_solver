import assert from 'node:assert/strict';
import { choisirCoupEnsemble } from './ensemble.mjs';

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

const pool = ['abcde', 'abcef', 'abcfg', 'zzzzz'].map(mot);
const remaining = pool.slice(0, 3);
const fctx = {
  F: new Map(remaining.map((s, i) => [s.w, 1 / (i + 1)])),
  fsum: 1 + 1 / 2 + 1 / 3,
};
const outils = { feedbackCode, prefiltrer: p => p, poidsPrior: () => 1, biaisDeFreq: () => 0 };

const choice = choisirCoupEnsemble({
  pool,
  remaining,
  k: 5,
  attemptsLeft: 6,
  maxPairs: 1000,
  fctx,
  outils,
});
assert.ok(pool.includes(choice));

const afterOpening = choisirCoupEnsemble({
  pool,
  remaining: pool.slice(0, 2),
  k: 5,
  attemptsLeft: 5,
  maxPairs: 1000,
  fctx,
  outils,
});
assert.ok(pool.slice(0, 2).includes(afterOpening));

const endgame = choisirCoupEnsemble({
  pool,
  remaining: pool.slice(0, 1),
  k: 5,
  attemptsLeft: 1,
  maxPairs: 1000,
  fctx,
  outils,
});
assert.equal(endgame, pool[0]);

console.log('tests ensemble: OK');
