#!/usr/bin/env node
// Ouvreurs EATT à composante fréquence : réplique tools/openers.mjs (pool cœur,
// entropie max, budget 3M, top-10 classes, bande de tie 0.02 nat + rang) en
// ajoutant une pénalité de fréquence A = H − β·(1 − rangBest/rang) sur le score
// ajusté. La matrice de codes est construite UNE fois par (k,lettre) : les
// entropies H (coup 1) et Hloc (coup 2, par classe) ne dépendent pas de β —
// chaque β de la grille ne coûte qu'un re-argmax sur les scores déjà calculés.
//
// Usage : node tools/openers_eatt_freq.mjs --betas 0,0.005,0.01,0.02,0.05,0.1,0.2 --dir tmp_eatt_tables

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = { budget: 3000000, classes: 10, dir: path.join(RACINE, 'tmp_eatt_tables'), betas: '0,0.005,0.01,0.02,0.05,0.1,0.2', bande: 0.02, freqFile: 'fr_freq.txt' };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--budget') args.budget = parseInt(argv[++i], 10);
    else if (argv[i] === '--classes') args.classes = parseInt(argv[++i], 10);
    else if (argv[i] === '--dir') args.dir = path.resolve(argv[++i]);
    else if (argv[i] === '--betas') args.betas = argv[++i];
    else if (argv[i] === '--bande') args.bande = parseFloat(argv[++i]);
    else if (argv[i] === '--freq-file') args.freqFile = argv[++i];
  }
  args.betas = args.betas.split(',').map(parseFloat).filter(b => b >= 0);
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

function statsFrequence(remaining, k) {
  const IDX = {}; for (let i = 0; i < 26; i++) IDX['abcdefghijklmnopqrstuvwxyz'[i]] = i;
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
  return { IDX, letterFreq, bigramFreq };
}

function scoreHeuristique(item, k, IDX, letterFreq, bigramFreq) {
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
  const { IDX, letterFreq, bigramFreq } = statsFrequence(remaining, k);
  const scored = pool.map(item => ({ item, sc: scoreHeuristique(item, k, IDX, letterFreq, bigramFreq) }));
  scored.sort((a, b) => b.sc - a.sc);
  return scored.slice(0, n).map(x => x.item);
}

function chargerFreq(chemin) {
  const freq = new Map();
  if (!fs.existsSync(chemin)) return freq;
  fs.readFileSync(chemin, 'utf8').split(/\r?\n/).forEach((ligne, i) => {
    const mot = (ligne.split(' ')[0] || '').trim().toLowerCase();
    if (mot && !freq.has(mot)) freq.set(mot, i + 1);
  });
  return freq;
}

function charger(chemin) {
  const brut = fs.readFileSync(chemin, 'utf8').split(/\r?\n/).map(w => w.trim().toLowerCase()).filter(Boolean);
  return [...new Set(brut)].map(w => ({ w, codes: Uint8Array.from(w, c => c.charCodeAt(0) - 97) }));
}

function entropie(counts, tot) {
  let H = 0;
  for (let i = 0; i < counts.length; i++) {
    if (!counts[i]) continue;
    const p = counts[i] / tot;
    H -= p * Math.log2(p);
  }
  return H;
}

function main() {
  const args = parseArgs(process.argv);
  fs.mkdirSync(args.dir, { recursive: true });
  const freq = chargerFreq(path.join(RACINE, 'data', args.freqFile));
  const rang = m => freq.get(m.w) ?? 1000000;
  const guesses = charger(path.join(RACINE, 'data', 'mots_tusmo_coeur.txt'));
  const sols = new Set(charger(path.join(RACINE, 'data', 'mots_solutions_coeur.txt')).map(m => m.w));

  const pools = new Map(), cands = new Map();
  for (const m of guesses) {
    if (m.w.length < 5 || m.w.length > 9) continue;
    const cle = `${m.w.length}${m.w[0]}`;
    if (!pools.has(cle)) pools.set(cle, []);
    pools.get(cle).push(m);
  }
  for (const m of guesses) {
    if (m.w.length < 5 || m.w.length > 9 || !sols.has(m.w)) continue;
    const cle = `${m.w.length}${m.w[0]}`;
    if (!cands.has(cle)) cands.set(cle, []);
    cands.get(cle).push(m);
  }

  const tables = new Map();
  for (const b of args.betas) tables.set(b, {});

  let fait = 0;
  const t0 = performance.now();
  for (let k = 5; k <= 9; k++) {
    for (let li = 0; li < 26; li++) {
      const cle = `${k}${'abcdefghijklmnopqrstuvwxyz'[li]}`;
      const cand = cands.get(cle);
      const pool = pools.get(cle);
      if (!cand || cand.length < 2 || !pool) continue;
      const N = cand.length;
      const W = prefiltrer(pool, cand, k, args.budget);
      const R = W.length;
      const codes = new Uint16Array(R * N);
      for (let r = 0; r < R; r++) {
        const mC = W[r].codes, rowBase = r * N;
        for (let j = 0; j < N; j++) codes[rowBase + j] = feedbackCode(mC, cand[j].codes, k);
      }
      const counts = new Int32Array(3 ** k);
      const H = new Float64Array(R);
      for (let r = 0; r < R; r++) {
        counts.fill(0);
        const rowBase = r * N;
        for (let j = 0; j < N; j++) counts[codes[rowBase + j]]++;
        H[r] = entropie(counts, N);
      }
      let rangBestCand = Infinity;
      for (const s of cand) { const rr = rang(s); if (rr < rangBestCand) rangBestCand = rr; }

      // Coup 1 : pour chaque β, argmax de H − β(1 − rangBest/rang), bande 0.02.
      const w1De = new Map();
      for (const b of args.betas) {
        let best = -Infinity, bestR = Infinity, bestIdx = -1;
        for (let r = 0; r < R; r++) {
          const rk = rang(W[r]);
          const ratio = rk <= rangBestCand ? 1 : rangBestCand / rk;
          const A = H[r] - b * (1 - ratio);
          if (A > best + args.bande || (A > best - args.bande && rk < bestR)) {
            best = Math.max(best, A); bestR = rk; bestIdx = r;
          }
        }
        w1De.set(b, bestIdx);
      }

      // Coup 2 : classes après chaque w1β ; Hloc par (ligne, classe) calculé une
      // fois, les β ne font que re-argmax. rangBest = min rang des MEMBRES.
      const w2De = new Map();
      for (const b of args.betas) w2De.set(b, new Map());
      for (const [b, wi] of w1De) {
        const w1m = W[wi];
        const rowBase1 = wi * N;
        const groupes = new Map();
        for (let j = 0; j < N; j++) {
          const code = codes[rowBase1 + j];
          if (!groupes.has(code)) groupes.set(code, []);
          groupes.get(code).push(j);
        }
        const top = [...groupes.entries()].filter(([, g]) => g.length >= 2).sort((a, b2) => b2[1].length - a[1].length).slice(0, args.classes);
        let rangBestCls = Infinity;
        for (const [, g] of top) for (const j of g) { const rr = rang(cand[j]); if (rr < rangBestCls) rangBestCls = rr; }
        for (const [code, g] of top) {
          const gN = g.length;
          let best = -Infinity, bestR = Infinity, bestW = null;
          for (let r = 0; r < R; r++) {
            if (W[r].w === w1m.w) continue;
            counts.fill(0);
            const rowBase = r * N;
            for (const j of g) counts[codes[rowBase + j]]++;
            const Hl = entropie(counts, gN);
            const rk = rang(W[r]);
            const ratio = rk <= rangBestCls ? 1 : rangBestCls / rk;
            const A = Hl - b * (1 - ratio);
            if (A > best + args.bande || (A > best - args.bande && rk < bestR)) {
              best = Math.max(best, A); bestR = rk; bestW = W[r].w;
            }
          }
          if (bestW) w2De.get(b).set(code, bestW);
        }
      }

      for (const b of args.betas) {
        const e = { w1: W[w1De.get(b)].w };
        for (const [code, w2] of w2De.get(b)) e[String(code)] = w2;
        tables.get(b)[cle] = e;
      }
      fait++;
      if (fait % 20 === 0) console.error(`${fait}/130 (k,lettre) — ${((performance.now() - t0) / 1000).toFixed(0)}s`);
    }
  }

  for (const [b, table] of tables) {
    const out = path.join(args.dir, `ouvreurs_b${String(b).replace('.', '_')}.json`);
    fs.writeFileSync(out, JSON.stringify(table, null, 1));
    console.log(`${Object.keys(table).length} (k,lettre) β=${b} → ${out}`);
  }
  console.log(`Total : ${((performance.now() - t0) / 1000).toFixed(0)}s`);
}

main();
