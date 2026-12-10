#!/usr/bin/env node
// Banc d'essai Tusmo : simule des parties complètes (rétrospectivement, feedback
// oracle = même calcul que le serveur) pour comparer des stratégies de choix de
// mot, en qualité (taux de réussite, nombre de coups) et en vitesse (temps de décision).
//
// Modélisation : les GUESSES sont tirés du dictionnaire complet (--list), les
// CANDIDATS-SOLUTIONS d'une liste restreinte aux formes non finies (--sol-list,
// cf. tools/filtrer_conjugaisons.py) — la solution n'est jamais un verbe conjugué
// (vérifié sur 122 tirages réels, data/tirages_reels_tusmo.json).
//
// Usage :
//   node tools/benchmark.mjs --n 500 --algos current,eatt,openers2-eatt
//   node tools/benchmark.mjs --solutions solutions.txt --algos current,eatt
//
// Options principales :
//   --list coeur|etendu|<chemin>   dictionnaire des mots proposables (défaut coeur)
//   --sol-list coeur-sol|etendu-sol|none|<chemin>  liste des solutions possibles
//                                  (défaut : coeur-sol / etendu-sol selon --list)
//   --n N                          nombre de mots à résoudre (défaut 200)
//   --solutions FICHIER            rejoue exactement ces mots (1 mot/ligne)
//   --algos a,b,c                  heuristic, current, current-safe, entropy-all,
//                                  eatt, openers2-eatt
//   --k N --letter X               restreint à une longueur / lettre de départ
//   --max-pairs N                  budget |W|×|S| par décision (défaut 3 000 000)
//   --bits N                       bits d'information supposés par coup pour le
//                                  critère eatt (défaut 8)
//   --no-freq                      désactive le départage par fréquence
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
  const args = { list: 'coeur', solList: null, n: 200, algos: 'current,eatt,openers1-eatt', seed: 42, maxPairs: 3000000, k: null, letter: null, solutions: null, out: null, bits: 8, freq: true, trace: false, freqBias: null };
  for (let i = 2; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--list') args.list = argv[++i];
    else if (flag === '--sol-list') args.solList = argv[++i];
    else if (flag === '--n') args.n = parseInt(argv[++i], 10);
    else if (flag === '--algos') args.algos = argv[++i];
    else if (flag === '--seed') args.seed = parseInt(argv[++i], 10);
    else if (flag === '--max-pairs') args.maxPairs = parseInt(argv[++i], 10);
    else if (flag === '--k') args.k = parseInt(argv[++i], 10);
    else if (flag === '--letter') args.letter = argv[++i].toLowerCase();
    else if (flag === '--solutions') args.solutions = argv[++i];
    else if (flag === '--out') args.out = argv[++i];
    else if (flag === '--bits') args.bits = parseFloat(argv[++i]);
    else if (flag === '--no-freq') args.freq = false;
    else if (flag === '--freq-bias') args.freqBias = parseFloat(argv[++i]); // null = programme dynamique
    else if (flag === '--trace') args.trace = true;
    else { console.error(`Option inconnue : ${flag}`); process.exit(1); }
  }
  if (args.solList === null) {
    args.solList = args.list === 'coeur' ? 'coeur-sol' : (args.list === 'etendu' ? 'etendu-sol' : 'none');
  }
  return args;
}

function cheminListe(nom) {
  if (nom === 'coeur') return path.join(RACINE, 'data', 'mots_tusmo_coeur.txt');
  if (nom === 'etendu') return path.join(RACINE, 'data', 'mots_tusmo_etendu.txt');
  if (nom === 'coeur-sol') return path.join(RACINE, 'data', 'mots_solutions_coeur.txt');
  if (nom === 'etendu-sol') return path.join(RACINE, 'data', 'mots_solutions_etendu.txt');
  if (nom === 'none') return null;
  return path.resolve(nom);
}

function chargerMots(chemin) {
  const brut = fs.readFileSync(chemin, 'utf8').split(/\r?\n/).map(w => w.trim().toLowerCase()).filter(Boolean);
  const uniques = [...new Set(brut)];
  return uniques.map(w => ({ w, codes: Uint8Array.from(w, c => c.charCodeAt(0) - 97) }));
}

function chargerFreq(actif) {
  if (!actif) return null;
  const chemin = path.join(RACINE, 'data', 'fr_freq.txt');
  if (!fs.existsSync(chemin)) return null;
  const freq = new Map();
  fs.readFileSync(chemin, 'utf8').split(/\r?\n/).forEach((ligne, i) => {
    const mot = ligne.split(' ')[0].trim().toLowerCase();
    if (mot && !freq.has(mot)) freq.set(mot, i + 1);
  });
  return freq;
}

// Départage par fréquence : parmi les choix quasi ex æquo, préférer le mot le
// plus courant (rang le plus bas). Ne JAMAIS prendre le pas sur l'information.
function departageFreq(freq) {
  if (!freq) return (a, b) => a;
  return (candidats) => {
    let best = candidats[0], bestRank = freq.get(best.w) ?? 1000000;
    for (const c of candidats.slice(1)) {
      const r = freq.get(c.w) ?? 1000000;
      if (r < bestRank) { bestRank = r; best = c; }
    }
    return best;
  };
}

// ==================== FEEDBACK (oracle, identique au serveur) ====================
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

// ==================== SCORING DE BASE ====================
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

// Portage fidèle de heuristicWord du userscript.
function heuristicWord(pool, remaining, k) {
  if (!pool.length) return null;
  if (!remaining.length) remaining = pool;
  const startLetter = remaining[0].w[0];
  const { letterFreq, bigramFreq } = statsFrequence(remaining, k);
  let best = null, bestScore = -Infinity;
  for (const item of pool) {
    if (item.w[0] !== startLetter) continue;
    const sc = scoreHeuristique(item, k, letterFreq, bigramFreq);
    if (sc > bestScore) { bestScore = sc; best = item; }
  }
  return best || pool[0];
}

// Préfiltrage : garde les N meilleurs mots de W selon le score heuristique,
// de sorte que |W'|×|S| <= budget.
function prefiltrer(pool, remaining, k, budget) {
  const n = Math.max(1, Math.floor(budget / Math.max(1, remaining.length)));
  if (pool.length <= n) return pool;
  const { letterFreq, bigramFreq } = statsFrequence(remaining, k);
  const scored = pool.map(item => ({ item, sc: scoreHeuristique(item, k, letterFreq, bigramFreq) }));
  scored.sort((a, b) => b.sc - a.sc);
  return scored.slice(0, n).map(x => x.item);
}

// Entropie attendue d'un guess (sur la répartition des feedbacks des candidats).
function entropie(m, remaining, k, classes) {
  classes.fill(0);
  const mCodes = m.codes;
  for (const s of remaining) classes[feedbackCode(mCodes, s.codes, k)]++;
  let H = 0;
  const inv = 1 / remaining.length;
  for (let c = 0; c < classes.length; c++) {
    const cnt = classes[c];
    if (cnt) { const p = cnt * inv; H -= p * Math.log2(p); }
  }
  return H;
}

// ==================== STRATÉGIES ====================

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

function entropyWord(pool, remaining, k, maxPairs, freq) {
  if (!remaining.length) return null;
  const W = prefiltrer(pool, remaining, k, maxPairs);
  const nClasses = 3 ** k;
  const classes = new Int32Array(nClasses);
  const candidats = new Set(remaining.map(x => x.w));
  const tie = departageFreq(freq);
  let best = null, bestScore = -Infinity;
  for (const m of W) {
    const H = entropie(m, remaining, k, classes) + (candidats.has(m.w) ? 1e-6 : 0);
    if (H > bestScore + 0.02) { bestScore = H; best = m; }
    else if (H > bestScore - 0.02) {
      const choix = tie([best || m, m]);
      if (choix === m && H >= bestScore - 0.02) { bestScore = Math.max(bestScore, H); best = m; }
    }
  }
  return best;
}

// Critère des tentatives attendues : E[A|g] = 1 + Σ p(fb)·f(N_fb) − (g candidat ? 1/N : 0)
// avec f(N) ≈ 1 + log2(N)/bits. Le terme −1/N récompense la victoire immédiate :
// le basculement surrogat → candidat est DYNAMIQUE (pas de seuil codé en dur).
//
// Garantie de victoire conservée : un guess n'est choisi (s'il existe) que si le
// pire de ses classes de feedboack hors victoire laisse remaining' ≤ coups
// restants après ce coup — sinon la ligne risque une perte évitable (cas des
// grappes de mots quasi identiques, cf. relayates/relatates/…).
const TOUT_VERT = null; // calculé par appel selon k
// Biais de fréquence : null = programme dynamique (0.01 à l'ouverture, 0.1 à
// partir du coup 2, comme le solveur) ; --freq-bias X fixe une valeur.
let FREQ_BIAS = null;

function biaisDeFreq(attemptsLeft) {
  if (FREQ_BIAS !== null) return FREQ_BIAS;
  const coup = MAX_ATTEMPTS - attemptsLeft;
  return coup <= 0 ? 0.01 : 0.1;
}

function eattWord(pool, remaining, k, maxPairs, bits, freq, attemptsLeft = 99) {
  if (!remaining.length) return null;
  const W = prefiltrer(pool, remaining, k, maxPairs);
  const nClasses = 3 ** k;
  const classes = new Int32Array(nClasses);
  const toutVert = nClasses - 1; // code où tous les chiffres valent 2
  const N = remaining.length;
  const invN = 1 / N;
  const candidats = new Set(remaining.map(x => x.w));
  const f = (n) => (n <= 1 ? 1 : 1 + Math.log2(n) / bits);
  const tie = departageFreq(freq);
  // Biais de fréquence : le score (E, minimisé) des mots rares est majoré
  // jusqu'à (1 + biais) ×, celui du mot le plus fréquent encore possible
  // reste à 1 × — les mots fréquents sont favorisés sans changer l'ordre des
  // écarts d'information dominants.
  const biais = biaisDeFreq(attemptsLeft);
  let rangBest = Infinity;
  if (freq && biais > 0) {
    for (const s of remaining) {
      const r = freq.get(s.w);
      if (r !== undefined && r < rangBest) rangBest = r;
    }
  }
  let best = null, bestE = Infinity, bestRank = Infinity;
  let bestSafe = null, bestSafeE = Infinity, bestSafeRank = Infinity;
  const EPS = 0.01;
  for (const m of W) {
    classes.fill(0);
    const mCodes = m.codes;
    for (const s of remaining) classes[feedbackCode(mCodes, s.codes, k)]++;
    let E = 1;
    let maxLose = 0;
    for (let c = 0; c < nClasses; c++) {
      const cnt = classes[c];
      if (!cnt) continue;
      E += (cnt * invN) * f(cnt);
      if (c !== toutVert && cnt > maxLose) maxLose = cnt;
    }
    const garanti = maxLose <= attemptsLeft - 1;
    if (candidats.has(m.w)) E -= invN;
    const rank = freq ? (freq.get(m.w) ?? 1000000) : 0;
    let Eaj = E;
    if (rangBest !== Infinity) {
      const ratio = rank <= rangBest ? 1 : rangBest / rank;
      Eaj = E * (1 + biais * (1 - ratio));
    }
    if (garanti) {
      if (bestSafe === null || Eaj < bestSafeE - EPS) {
        bestSafeE = Eaj; bestSafeRank = rank; bestSafe = m;
      } else if (Eaj < bestSafeE + EPS && rank < bestSafeRank) {
        bestSafeE = Math.min(bestSafeE, Eaj); bestSafeRank = rank; bestSafe = m;
      }
    }
    if (best === null || Eaj < bestE - EPS) {
      bestE = Eaj; bestRank = rank; best = m;
    } else if (Eaj < bestE + EPS && rank < bestRank) {
      bestE = Math.min(bestE, Eaj); bestRank = rank; best = m;
    }
  }
  return bestSafe !== null ? bestSafe : best;
}

// Ouvreurs précalculés (tools/openers.mjs) : le 1er et 2e mot sont des
// surrogatesmaximisant l'information conjointe, coût de décision nul.
function chargerOuvreurs() {
  const chemin = path.join(RACINE, 'data', 'ouvreurs.json');
  if (!fs.existsSync(chemin)) return null;
  return JSON.parse(fs.readFileSync(chemin, 'utf8'));
}

function motDeTable(table, k, lettre, pool) {
  if (!table) return null;
  const paire = table[`${k}${lettre}`];
  if (!paire || !paire.w1) return null;
  return pool.find(m => m.w === paire.w1) || null;
}

function motDeClasse(table, k, lettre, code, pool) {
  if (!table) return null;
  const paire = table[`${k}${lettre}`];
  if (!paire) return null;
  const mot = paire[String(code)];
  if (!mot) return null;
  return pool.find(m => m.w === mot) || null;
}

const STRATEGIES = {
  heuristic: {
    pick: ({ pool, remaining, k }) => heuristicWord(pool, remaining, k),
  },
  current: {
    // Comportement exact du userscript v6.5 (endgame = heuristique sur candidats).
    pick: ({ pool, remaining, attempts, attemptsLeft, k }) => {
      if (attempts.length < 2) return heuristicWord(pool, remaining, k);
      if (remaining.length > attemptsLeft && attemptsLeft > 0) return exactMinimax(pool, remaining, k);
      return heuristicWord(remaining, remaining, k);
    },
  },
  'current-safe': {
    // current mais l'endgame joue le candidat qui minimise le pire cas de collision
    // (le mot à trouver n'est jamais éliminé : minimax sur les candidats seulement).
    pick: ({ pool, remaining, attempts, attemptsLeft, k }) => {
      if (attempts.length < 2) return heuristicWord(pool, remaining, k);
      if (remaining.length > attemptsLeft && attemptsLeft > 0) return exactMinimax(pool, remaining, k);
      if (remaining.length === 1) return remaining[0];
      return exactMinimax(remaining, remaining, k);
    },
  },
  'entropy-all': {
    pick: ({ pool, remaining, k, maxPairs, freq }) => entropyWord(pool, remaining, k, maxPairs, freq),
  },
  eatt: {
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, bits, freq }) => eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq),
  },
  'openers1-eatt': {
    // 1er coup : ouverture précalculée (coût nul). 2e coup : mot précalculé si la
    // classe de feedback est une des 10 plus probables (décision à coût nul),
    // sinon décision live (classes rares = peu de candidats = rapide). Puis eatt.
    pick: ({ pool, remaining, attempts, attemptsLeft, k, maxPairs, bits, freq, lettre, dernierCode }) => {
      if (attempts.length === 0) {
        const w1 = motDeTable(TABLE_OUVREURS, k, lettre, pool);
        if (w1) return w1;
      }
      if (attempts.length === 1 && dernierCode !== null) {
        const w2 = motDeClasse(TABLE_OUVREURS, k, lettre, dernierCode, pool);
        if (w2) return w2;
      }
      return eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq);
    },
  },
};

let TABLE_OUVREURS = null;

// Garantie de victoire : si candidats restants ≤ coups disponibles, ne jouer que
// des candidats — chaque candidat joué et perdu s'élimine lui-même, donc la
// solution est trouvée au plus tard au dernier coup disponible.
function eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq) {
  if (remaining.length <= attemptsLeft) {
    if (remaining.length === 1) return remaining[0];
    return eattWord(remaining, remaining, k, maxPairs, bits, freq, attemptsLeft);
  }
  return eattWord(pool, remaining, k, maxPairs, bits, freq, attemptsLeft);
}

// ==================== SIMULATION D'UNE PARTIE ====================
function simuler(itemSolution, pool, cand, k, pickFn, opts) {
  let remaining = cand;
  let dernierCode = null;
  const attempts = [];
  const decisions = [];
  for (let t = 1; t <= MAX_ATTEMPTS; t++) {
    const t0 = performance.now();
    const choix = pickFn({ pool, cand, remaining, attempts, attemptsLeft: MAX_ATTEMPTS - attempts.length, k, lettre: itemSolution.w[0], dernierCode, ...opts });
    decisions.push(performance.now() - t0);
    if (!choix) return { win: false, attempts: t, decisions, coups: attempts.map(a => a.w), raison: 'blocage' };
    if (choix.w === itemSolution.w) return { win: true, attempts: t, decisions, coups: attempts.map(a => a.w), raison: null };
    const code = feedbackCode(choix.codes, itemSolution.codes, k);
    remaining = filtre(remaining, choix, code, k);
    dernierCode = code;
    attempts.push({ w: choix.w, code });
    if (!remaining.length) return { win: false, attempts: t, decisions, coups: attempts.map(a => a.w), raison: 'hors_liste' };
  }
  return { win: false, attempts: MAX_ATTEMPTS, decisions, coups: attempts.map(a => a.w), raison: 'echec' };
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
  const mots = chargerMots(chemin);
  const jouables = mots.filter(m => m.w.length >= (args.k || 6) && m.w.length <= 9);
  console.error(`Guesses : ${chemin} (${mots.length} mots, ${jouables.length} jouables 6-9)`);

  const cheminSol = cheminListe(args.solList);
  let candList = jouables;
  if (cheminSol) {
    const solMots = new Set(chargerMots(cheminSol).map(m => m.w));
    candList = jouables.filter(m => solMots.has(m.w));
    console.error(`Solutions possibles : ${cheminSol} (${candList.length} candidats 6-9)`);
  } else {
    console.error(`Solutions possibles : aucune restriction (${candList.length} candidats 6-9)`);
  }

  let solutions;
  if (args.solutions) {
    const dict = new Map(candList.map(m => [m.w, m]));
    const bruts = fs.readFileSync(args.solutions, 'utf8').split(/\r?\n/).map(w => w.trim().toLowerCase()).filter(Boolean);
    solutions = [...new Set(bruts)].map(w => dict.get(w)).filter(Boolean);
    console.error(`Solutions rejouées : ${solutions.length}/${new Set(bruts).size} dans la liste des candidats`);
  } else {
    let candidates = candList;
    if (args.k) candidates = candidates.filter(m => m.w.length === args.k);
    if (args.letter) candidates = candidates.filter(m => m.w[0] === args.letter);
    const rng = mulberry32(args.seed);
    solutions = [];
    for (let i = 0; i < args.n; i++) solutions.push(candidates[Math.floor(rng() * candidates.length)]);
  }
  if (!solutions.length) { console.error('Aucune solution à jouer.'); process.exit(1); }

  // Pools par (longueur, première lettre)
  const pools = new Map(), cands = new Map();
  for (const m of mots) {
    if (m.w.length < Math.min(6, args.k || 6) || m.w.length > 9) continue;
    const cle = `${m.w.length}${m.w[0]}`;
    if (!pools.has(cle)) pools.set(cle, []);
    pools.get(cle).push(m);
  }
  const candSet = new Set(candList.map(m => m.w));
  for (const m of candList) {
    const cle = `${m.w.length}${m.w[0]}`;
    if (!cands.has(cle)) cands.set(cle, []);
    cands.get(cle).push(m);
  }

  TABLE_OUVREURS = chargerOuvreurs();
  if (TABLE_OUVREURS) console.error(`Ouvreurs précalculés : ${Object.keys(TABLE_OUVREURS).length} (k,lettre)`);
  else if (args.algos.includes('openers2')) console.error('⚠️ data/ouvreurs.json absent → openers2 retombera sur entropy');

  const freq = chargerFreq(args.freq);
  if (freq) console.error(`Fréquences : ${freq.size} mots (départage des quasi-ex æquo)`);
  const opts = { maxPairs: args.maxPairs, bits: args.bits, freq };
  FREQ_BIAS = args.freqBias;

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
      const cle = `${sol.w.length}${sol.w[0]}`;
      const pool = pools.get(cle);
      const cand = cands.get(cle);
      const partie = simuler(sol, pool, cand, sol.w.length, pickFn, opts);
      r.parties.push(partie);
      r.decisionsMs.push(...partie.decisions);
      if (args.trace && !partie.win) {
        console.error(`❌ ${algo} : ${sol.w} (${sol.w.length}${sol.w[0]}) — ${partie.raison} — coups: ${partie.coups.join(', ')}`);
      }
    }
    r.tempsTotalMs = performance.now() - t0;
  }
  const tGlobal = performance.now() - tGlobal0;

  const rapport = { parametres: args, liste: chemin, solListe: cheminSol, nbSolutions: solutions.length, resultats: {} };
  console.log(`\n${solutions.length} mots à résoudre${args.solutions ? ' (rejoués)' : ` (graine ${args.seed})`} — guesses ${path.basename(chemin)}${cheminSol ? ` / candidats ${path.basename(cheminSol)}` : ''}\n`);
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
