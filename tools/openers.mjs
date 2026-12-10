#!/usr/bin/env node
// Précalcul des ouvreurs Tusmo : pour chaque (longueur, lettre de départ),
// le meilleur mot d'ouverture (entropie max sur les candidats-solutions), puis
// pour les 10 classes de feedback les PLUS PROBABLES après ce mot, le meilleur
// second mot conditionné à la classe. Les classes rares laissent peu de
// candidats : la décision live y est déjà rapide, pas besoin de table (et on
// évite d'exploser la mémoire). Ce sont des surrogates : l'objectif est
// l'information, pas d'être la solution. Résultat : data/ouvreurs.json.
//
// Usage : node tools/openers.mjs [--budget 3000000] [--classes 10] [--out data/ouvreurs.json]
//
// Les ouvreurs sont calculés sur la liste coeur (mots garantis acceptés par le
// jeu), donc utilisables quel que soit le mode du solveur.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = { budget: 3000000, classes: 10, out: path.join(RACINE, 'data', 'ouvreurs.json') };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--budget') args.budget = parseInt(argv[++i], 10);
    else if (argv[i] === '--classes') args.classes = parseInt(argv[++i], 10);
    else if (argv[i] === '--out') args.out = path.resolve(argv[++i]);
  }
  return args;
}

const scratch = new Int32Array(26);

function feedbackCode(g, s, k) {
  scratch.fill(0);
  let code = 0, pow = 1;
  for (let i = 0; i < k; i++) {
    if (g[i] === s[i]) code += 2 * pow;
    else scratch[s[i]]++;
    pow *= 3;
  }
  pow = 1;
  for (let i = 0; i < k; i++) {
    if (g[i] !== s[i] && scratch[g[i]] > 0) { scratch[g[i]]--; code += pow; }
    pow *= 3;
  }
  return code;
}

const IDX = {}; for (let i = 0; i < 26; i++) IDX['abcdefghijklmnopqrstuvwxyz'[i]] = i;

function statsFrequence(remaining, k) {
  const letterFreq = new Array(26).fill(0);
  const bigramFreq = {};
  for (const item of remaining) {
    const s = item.w;
    for (let i = 0; i < k; i++) letterFreq[IDX[s[i]]]++;
    for (let i = 0; i < k - 1; i++) {
      const bg = s.slice(i, i + 2);
      bigramFreq[bg] = (bigramFreq[bg] || 0) + 1;
    }
  }
  return { letterFreq, bigramFreq };
}

function scoreHeuristique(item, k, letterFreq, bigramFreq) {
  const w = item.w;
  let sc = 0;
  const seen = new Set();
  for (let i = 0; i < k; i++) {
    const c = w[i];
    if (!seen.has(c)) { sc += letterFreq[IDX[c]]; seen.add(c); }
  }
  for (let i = 0; i < k - 1; i++) sc += (bigramFreq[w.slice(i, i + 2)] || 0) * 0.5;
  return sc;
}

function prefiltrer(pool, remaining, k, budget) {
  const n = Math.max(1, Math.floor(budget / Math.max(1, remaining.length)));
  if (pool.length <= n) return pool;
  const { letterFreq, bigramFreq } = statsFrequence(remaining, k);
  const scored = pool.map(item => ({ item, sc: scoreHeuristique(item, k, letterFreq, bigramFreq) }));
  scored.sort((a, b) => b.sc - a.sc);
  return scored.slice(0, n).map(x => x.item);
}

function chargerFreq() {
  const chemin = path.join(RACINE, 'data', 'fr_freq.txt');
  if (!fs.existsSync(chemin)) return null;
  const freq = new Map();
  fs.readFileSync(chemin, 'utf8').split(/\r?\n/).forEach((ligne, i) => {
    const mot = ligne.split(' ')[0].trim().toLowerCase();
    if (mot && !freq.has(mot)) freq.set(mot, i + 1);
  });
  return freq;
}

function charger(chemin) {
  const brut = fs.readFileSync(chemin, 'utf8').split(/\r?\n/).map(w => w.trim().toLowerCase()).filter(Boolean);
  return [...new Set(brut)].map(w => ({ w, codes: Uint8Array.from(w, c => c.charCodeAt(0) - 97) }));
}

function main() {
  const args = parseArgs(process.argv);
  const freq = chargerFreq();
  const guesses = charger(path.join(RACINE, 'data', 'mots_tusmo_coeur.txt'));
  const sols = new Set(charger(path.join(RACINE, 'data', 'mots_solutions_coeur.txt')).map(m => m.w));

  const pools = new Map(), cands = new Map();
  for (const m of guesses) {
    if (m.w.length < 6 || m.w.length > 9) continue;
    const cle = `${m.w.length}${m.w[0]}`;
    if (!pools.has(cle)) pools.set(cle, []);
    pools.get(cle).push(m);
  }
  for (const m of guesses) {
    if (m.w.length < 6 || m.w.length > 9 || !sols.has(m.w)) continue;
    const cle = `${m.w.length}${m.w[0]}`;
    if (!cands.has(cle)) cands.set(cle, []);
    cands.get(cle).push(m);
  }

  const table = {};
  let fait = 0;
  const t0 = performance.now();
  for (let k = 6; k <= 9; k++) {
    for (let li = 0; li < 26; li++) {
      const cle = `${k}abcdefghijklmnopqrstuvwxyz`[0] + 'abcdefghijklmnopqrstuvwxyz'[li];
      const cand = cands.get(cle);
      const pool = pools.get(cle);
      if (!cand || cand.length < 2 || !pool) continue;

      const W1 = prefiltrer(pool, cand, k, args.budget);
      const classes = new Int32Array(3 ** k);
      const tie = freq ? (m) => freq.get(m.w) ?? 1000000 : () => 0;

      // Ouverture 1 : entropie max, départage fréquence
      let w1 = null, h1 = -Infinity, r1 = Infinity;
      for (const m of W1) {
        classes.fill(0);
        const mC = m.codes;
        for (const s of cand) classes[feedbackCode(mC, s.codes, k)]++;
        let H = 0;
        const inv = 1 / cand.length;
        for (let c = 0; c < classes.length; c++) {
          const cnt = classes[c];
          if (cnt) { const p = cnt * inv; H -= p * Math.log2(p); }
        }
        const r = tie(m);
        if (H > h1 + 0.02 || (H > h1 - 0.02 && r < r1)) { h1 = Math.max(h1, H); r1 = r; w1 = m; }
      }

      // Ouverture 2 : pour les N classes les plus probables après w1, le meilleur
      // second mot conditionné à la classe (entropie locale max, départage fréquence).
      const groupes = new Map();
      for (const s of cand) {
        const fb = feedbackCode(w1.codes, s.codes, k);
        if (!groupes.has(fb)) groupes.set(fb, []);
        groupes.get(fb).push(s);
      }
      const H1 = -[...groupes.values()].reduce((a, g) => { const p = g.length / cand.length; return a + p * Math.log2(p); }, 0);

      const topClasses = [...groupes.entries()]
        .filter(([, g]) => g.length >= 2)
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, args.classes);

      const entrees = { w1: w1.w };
      for (const [fb, g] of topClasses) {
        const W2 = prefiltrer(pool.filter(m => m.w !== w1.w), g, k, args.budget);
        let w2 = null, h2 = -Infinity, r2 = Infinity;
        for (const m of W2) {
          const loc = new Map();
          const mC = m.codes;
          for (const s of g) {
            const f2 = feedbackCode(mC, s.codes, k);
            loc.set(f2, (loc.get(f2) || 0) + 1);
          }
          let Hloc = 0;
          for (const cnt of loc.values()) { const q = cnt / g.length; Hloc -= q * Math.log2(q); }
          const r = tie(m);
          if (Hloc > h2 + 0.02 || (Hloc > h2 - 0.02 && r < r2)) { h2 = Math.max(h2, Hloc); r2 = r; w2 = m; }
        }
        if (w2) entrees[String(fb)] = w2.w;
      }

      table[cle] = entrees;
      fait++;
      if (fait % 20 === 0) console.error(`${fait} (k,lettre) fait — ${((performance.now() - t0) / 1000).toFixed(0)}s`);
    }
  }

  fs.writeFileSync(args.out, JSON.stringify(table, null, 1));
  console.log(`${fait} (k,lettre) → ${args.out} (${((performance.now() - t0) / 1000).toFixed(0)}s)`);
}

main();
