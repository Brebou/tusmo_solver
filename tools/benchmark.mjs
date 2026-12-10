#!/usr/bin/env node
// Banc d'essai Tusmo : simule des parties complètes (rétrospectivement, feedback
// oracle = même calcul que le serveur) pour comparer des stratégies de choix de
// mot, en qualité (taux de réussite, nombre de coups) et en vitesse (temps de décision).
//
// Usage :
//   node tools/benchmark.mjs --n 500 --algos heuristic,current,entropy
//   node tools/benchmark.mjs --list coeur --k 6 --letter a --n 200
//   node tools/benchmark.mjs --solutions solutions.txt --algos current,entropy
//
// Options principales :
//   --list coeur|etendu|<chemin>   liste de mots (défaut : coeur)
//   --n N                          nombre de mots à résoudre (défaut 200)
//   --solutions FICHIER            rejoue exactement ces mots (1 mot/ligne,
//                                  export des parties infinies réelles)
//   --algos a,b,c                  heuristic, current, current-pf, entropy, entropy-all
//   --k N --letter X               restreint à une longueur / lettre de départ
//   --max-pairs N                  budget |W|×|S| par décision pour les variantes
//                                  préfiltrées (défaut 3 000 000)
//   --seed N                       graine du générateur (défaut 42)
//   --out FICHIER                  rapport JSON

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_ATTEMPTS = 6;

// ==================== UTILS ====================
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseArgs(argv) {
  const args = { list: 'coeur', n: 200, algos: 'heuristic,current,entropy', seed: 42, maxPairs: 3000000, k: null, letter: null, solutions: null, out: null };
  for (let i = 2; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--list') args.list = argv[++i];
    else if (flag === '--n') args.n = parseInt(argv[++i], 10);
    else if (flag === '--algos') args.algos = argv[++i];
    else if (flag === '--seed') args.seed = parseInt(argv[++i], 10);
    else if (flag === '--max-pairs') args.maxPairs = parseInt(argv[++i], 10);
    else if (flag === '--k') args.k = parseInt(argv[++i], 10);
    else if (flag === '--letter') args.letter = argv[++i].toLowerCase();
    else if (flag === '--solutions') args.solutions = argv[++i];
    else if (flag === '--out') args.out = argv[++i];
    else { console.error(`Option inconnue : ${flag}`); process.exit(1); }
  }
  return args;
}

function cheminListe(nom) {
  if (nom === 'coeur') return path.join(RACINE, 'data', 'mots_tusmo_coeur.txt');
  if (nom === 'etendu') return path.join(RACINE, 'data', 'mots_tusmo_etendu.txt');
  return path.resolve(nom);
}

function chargerMots(chemin) {
  const brut = fs.readFileSync(chemin, 'utf8').split(/\r?\n/).map(w => w.trim().toLowerCase()).filter(Boolean);
  const uniques = [...new Set(brut)];
  return uniques.map(w => ({ w, codes: Uint8Array.from(w, c => c.charCodeAt(0) - 97) }));
}

// ==================== FEEDBACK (oracle, identique au serveur) ====================
// Code entier base 3 : 0 = absente, 1 = mal placée, 2 = bien placée.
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

function filtre(remaining, guess, code, k) {
  const g = guess.codes;
  const out = [];
  for (const item of remaining) {
    if (feedbackCode(g, item.codes, k) === code) out.push(item);
  }
  return out;
}

// ==================== STRATÉGIES ====================
const IDX = {}; for (let i = 0; i < 26; i++) IDX['abcdefghijklmnopqrstuvwxyz'[i]] = i;

// Portage fidèle de heuristicWord du userscript.
function heuristicWord(pool, remaining, k) {
  if (!pool.length) return null;
  if (!remaining.length) remaining = pool;
  const startLetter = remaining[0].w[0];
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
  let best = null, bestScore = -Infinity;
  for (const item of pool) {
    const w = item.w;
    if (w[0] !== startLetter) continue;
    let sc = 0;
    const seen = new Set();
    for (let i = 0; i < k; i++) {
      const c = w[i];
      if (!seen.has(c)) { sc += letterFreq[IDX[c]]; seen.add(c); }
    }
    for (let i = 0; i < k - 1; i++) sc += (bigramFreq[w.slice(i, i + 2)] || 0) * 0.5;
    if (sc > bestScore) { bestScore = sc; best = item; }
  }
  return best || pool[0];
}

// Portage fidèle de exactMinimax du userscript, avec code de feedback entier
// et comptage par Int32Array (au lieu de clés string + Map).
function exactMinimax(W, S, k) {
  if (!W.length || !S.length) return null;
  const nClasses = 3 ** k;
  const classes = new Int32Array(nClasses);
  let best = null, bestMax = Infinity;
  for (const m of W) {
    classes.fill(0);
    let maxClass = 0, skip = false;
    const mCodes = m.codes;
    for (const s of S) {
      const c = ++classes[feedbackCode(mCodes, s.codes, k)];
      if (c > maxClass) {
        maxClass = c;
        if (maxClass >= bestMax) { skip = true; break; }
      }
    }
    if (!skip && maxClass < bestMax) { bestMax = maxClass; best = m; }
  }
  return best;
}

// Préfiltrage : garde les N meilleurs mots de W selon le score heuristique,
// de sorte que |W'|×|S| <= budget.
function prefiltrer(pool, remaining, k, budget) {
  const n = Math.max(1, Math.floor(budget / Math.max(1, remaining.length)));
  if (pool.length <= n) return pool;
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
  const scored = pool.map(item => {
    const w = item.w;
    let sc = 0;
    const seen = new Set();
    for (let i = 0; i < k; i++) {
      const c = w[i];
      if (!seen.has(c)) { sc += letterFreq[IDX[c]]; seen.add(c); }
    }
    for (let i = 0; i < k - 1; i++) sc += (bigramFreq[w.slice(i, i + 2)] || 0) * 0.5;
    return { item, sc };
  });
  scored.sort((a, b) => b.sc - a.sc);
  return scored.slice(0, n).map(x => x.item);
}

function entropyWord(pool, remaining, k, maxPairs) {
  if (!remaining.length) return null;
  const W = prefiltrer(pool, remaining, k, maxPairs);
  const nClasses = 3 ** k;
  const classes = new Int32Array(nClasses);
  const candidats = new Set(remaining.map(x => x.w));
  const inv = 1 / remaining.length;
  let best = null, bestScore = -Infinity;
  for (const m of W) {
    classes.fill(0);
    const mCodes = m.codes;
    for (const s of remaining) classes[feedbackCode(mCodes, s.codes, k)]++;
    let H = 0;
    for (let c = 0; c < nClasses; c++) {
      const cnt = classes[c];
      if (cnt) { const p = cnt * inv; H -= p * Math.log2(p); }
    }
    if (candidats.has(m.w)) H += 1e-6;
    if (H > bestScore) { bestScore = H; best = m; }
  }
  return best;
}

function prefiltrerMinimax(pool, remaining, k, maxPairs) {
  const W = prefiltrer(pool, remaining, k, maxPairs);
  return exactMinimax(W, remaining, k);
}

// Stratégies. pick({pool, remaining, attempts, attemptsLeft, k}) -> item ou null.
const STRATEGIES = {
  heuristic: {
    pick: ({ pool, remaining, k }) => heuristicWord(pool, remaining, k),
  },
  current: {
    // Comportement exact du userscript v6.5 : heuristique sur les 2 premiers
    // coups, puis minimax exact (sans préfiltrage) si candidats > coups restants.
    pick: ({ pool, remaining, attempts, attemptsLeft, k }) => {
      if (attempts.length < 2) return heuristicWord(pool, remaining, k);
      if (remaining.length > attemptsLeft && attemptsLeft > 0) return exactMinimax(pool, remaining, k);
      return heuristicWord(remaining, remaining, k);
    },
  },
  'current-pf': {
    // current mais avec préfiltrage de W pour le minimax.
    pick: ({ pool, remaining, attempts, attemptsLeft, k, maxPairs }) => {
      if (attempts.length < 2) return heuristicWord(pool, remaining, k);
      if (remaining.length > attemptsLeft && attemptsLeft > 0) return prefiltrerMinimax(pool, remaining, k, maxPairs);
      return heuristicWord(remaining, remaining, k);
    },
  },
  entropy: {
    // heuristique sur les 2 premiers coups, puis entropie attendue préfiltrée.
    pick: ({ pool, remaining, attempts, k, maxPairs }) => {
      if (attempts.length < 2) return heuristicWord(pool, remaining, k);
      return entropyWord(pool, remaining, k, maxPairs);
    },
  },
  'entropy-all': {
    // entropie attendue préfiltrée dès le premier coup.
    pick: ({ pool, remaining, k, maxPairs }) => entropyWord(pool, remaining, k, maxPairs),
  },
};

// ==================== SIMULATION D'UNE PARTIE ====================
function simuler(itemSolution, pool, k, pickFn, maxPairs) {
  let remaining = pool;
  const attempts = [];
  const decisions = [];
  for (let t = 1; t <= MAX_ATTEMPTS; t++) {
    const t0 = performance.now();
    const choix = pickFn({ pool, remaining, attempts, attemptsLeft: MAX_ATTEMPTS - attempts.length, k, maxPairs });
    decisions.push(performance.now() - t0);
    if (!choix) return { win: false, attempts: t, decisions, raison: 'blocage' };
    if (choix.w === itemSolution.w) return { win: true, attempts: t, decisions, raison: null };
    const code = feedbackCode(choix.codes, itemSolution.codes, k);
    remaining = filtre(remaining, choix, code, k);
    attempts.push({ w: choix.w, code });
    if (!remaining.length) return { win: false, attempts: t, decisions, raison: 'hors_liste' };
  }
  return { win: false, attempts: MAX_ATTEMPTS, decisions, raison: 'echec' };
}

// ==================== BATCH ====================
function percentile(times, p) {
  if (!times.length) return 0;
  const s = [...times].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

async function main() {
  const args = parseArgs(process.argv);
  const chemin = cheminListe(args.list);
  let mots = chargerMots(chemin);
  const jouables = mots.filter(m => m.w.length >= 6 && m.w.length <= 9);
  console.error(`Liste : ${chemin} (${mots.length} mots, ${jouables.length} jouables 6-9)`);

  let solutions;
  if (args.solutions) {
    solutions = fs.readFileSync(args.solutions, 'utf8').split(/\r?\n/).map(w => w.trim().toLowerCase()).filter(Boolean);
    const dict = new Map(mots.map(m => [m.w, m]));
    solutions = [...new Set(solutions)].map(w => dict.get(w)).filter(Boolean);
    console.error(`Solutions rejouées : ${solutions.length}/${new Set(fs.readFileSync(args.solutions, 'utf8').split(/\r?\n/).filter(Boolean)).size} trouvées dans la liste`);
  } else {
    let candidates = jouables;
    if (args.k) candidates = candidates.filter(m => m.w.length === args.k);
    if (args.letter) candidates = candidates.filter(m => m.w[0] === args.letter);
    const rng = mulberry32(args.seed);
    solutions = [];
    for (let i = 0; i < args.n; i++) solutions.push(candidates[Math.floor(rng() * candidates.length)]);
  }
  if (!solutions.length) { console.error('Aucune solution à jouer.'); process.exit(1); }

  // Index des pools par (longueur, première lettre)
  const pools = new Map();
  for (const m of mots) {
    if (m.w.length < 6 || m.w.length > 9) continue;
    const cle = `${m.w.length}${m.w[0]}`;
    if (!pools.has(cle)) pools.set(cle, []);
    pools.get(cle).push(m);
  }

  const algoNoms = args.algos.split(',').map(s => s.trim()).filter(Boolean);
  const inconnus = algoNoms.filter(a => !STRATEGIES[a]);
  if (inconnus.length) { console.error(`Stratégie(s) inconnue(s) : ${inconnus.join(', ')}`); process.exit(1); }

  const resultats = {};
  for (const algo of algoNoms) resultats[algo] = { parties: [], decisionsMs: [] };

  const tGlobal0 = performance.now();
  for (const algo of algoNoms) {
    const pickFn = STRATEGIES[algo].pick;
    const r = resultats[algo];
    const t0 = performance.now();
    for (const sol of solutions) {
      const pool = pools.get(`${sol.w.length}${sol.w[0]}`);
      const partie = simuler(sol, pool, sol.w.length, pickFn, args.maxPairs);
      r.parties.push(partie);
      r.decisionsMs.push(...partie.decisions);
    }
    r.tempsTotalMs = performance.now() - t0;
  }
  const tGlobal = performance.now() - tGlobal0;

  const rapport = { parametres: args, liste: chemin, nbSolutions: solutions.length, resultats: {} };
  console.log(`\n${solutions.length} mots à résoudre${args.solutions ? ' (rejoués)' : ` (graine ${args.seed})`} — liste ${path.basename(chemin)}\n`);
  console.log('algo          victoires  coups.moy(gagnés)  1 coup  ≤2  ≤3  perdus  décision.moy  p95     total');
  console.log('-------------- ---------- ------------------ ------- --- --- ------- ------------- ------- --------');
  for (const algo of algoNoms) {
    const parties = resultats[algo].parties;
    const wins = parties.filter(p => p.win);
    const avgWin = wins.length ? wins.reduce((a, p) => a + p.attempts, 0) / wins.length : 0;
    const hist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, perdu: 0 };
    for (const p of parties) {
      if (p.win) hist[p.attempts]++;
      else hist.perdu++;
    }
    const d = resultats[algo].decisionsMs;
    const moy = d.reduce((a, b) => a + b, 0) / (d.length || 1);
    const ligne = {
      parties: parties.length,
      victoires: wins.length,
      tauxVictoire: wins.length / parties.length,
      coupsMoyensGagnants: avgWin,
      histogramme: hist,
      horsListe: parties.filter(p => p.raison === 'hors_liste').length,
      decisions: d.length,
      decisionMoyMs: moy,
      decisionP95Ms: percentile(d, 95),
      decisionMaxMs: percentile(d, 100),
      tempsTotalMs: resultats[algo].tempsTotalMs,
    };
    rapport.resultats[algo] = ligne;
    console.log(
      algo.padEnd(13) +
      String(wins.length).padStart(6) + '/' + String(parties.length).padEnd(4) +
      avgWin.toFixed(3).padStart(13) + '   ' +
      String(hist[1]).padStart(6) + String(hist[1] + hist[2]).padStart(4) + String(hist[1] + hist[2] + hist[3]).padStart(4) +
      String(hist.perdu).padStart(8) +
      (moy * 1000).toFixed(0).padStart(9) + 'µs' +
      (percentile(d, 95) * 1000).toFixed(0).padStart(6) + 'µs' +
      (resultats[algo].tempsTotalMs / 1000).toFixed(1).padStart(7) + 's'
    );
  }
  console.log(`\nTemps total du banc : ${(tGlobal / 1000).toFixed(1)}s`);

  if (args.out) {
    fs.writeFileSync(args.out, JSON.stringify(rapport, null, 2));
    console.error(`Rapport JSON : ${args.out}`);
  }
}

main();
