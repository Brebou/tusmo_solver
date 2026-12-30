// Banc « perspective humaine » — critères pondérés par la TROUVABILITÉ F
// (tools/findabilite.mjs) contre les références du dépôt :
//   - openers1-eatt  : production déployée (ouvreurs entropie + eatt live) ;
//   - quad-proba     : SOTA du banc (Σ P_c², masses de probabilité, prior counts).
// Nouveautés (la méthode F) : la masse d'une classe de feedback n'est plus sa
// taille ni sa masse de probabilité, mais sa MASSE DE TROUVABILITÉ — ce qu'un
// humain peut réellement faire venir à l'esprit depuis l'état courant. Trois
// critères sont comparés :
//   - find-rank  : eatt humain — le coût d'une classe est le RANG DE GÉNÉRATION
//                  attendu du secret dedans (les candidats sont générés par
//                  ordre F décroissant ; f(rank) = 1 + log2(rank)/bits) ;
//   - find-quad  : Σ_c P(c) · (M_c/ΣF)² — la formulation quadratique demandée,
//                  coefficient de chaque terme = masse de trouvabilité de la
//                  classe (pénalité raide sur les gros sous-espaces pensables) ;
//   - find-quad1 : idem linéaire — Σ_c P(c) · M_c/ΣF (l'analogue exact de
//                  quad-proba avec F au lieu de π).
// Les trois partagent les étages de sécurité des critères du dépôt (garantie
// de victoire sur effectifs BRUTS, scindeur anti-impasse, biais de fréquence).
//
// Usage :
//   node tools/benchmark_find.mjs --solutions data/tirages_collectes.txt --stride 3 \
//        --algos openers1-eatt,quad-proba,find-rank,find-quad,find-quad1 --out docs/find.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chargerCounts, construireTrigrammes, construireF, fMap, DEFAUTS } from './findabilite.mjs';
import { HUMAIN_DEFAUTS, analyseFeedback, accessibilitesCoups, construireCroyanceHumaine } from './humain.mjs';
import { choisirCoupPositionnel } from './positionnel.mjs';
import { choisirCoupEnsemble } from './ensemble.mjs';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_ATTEMPTS = 6;

// ==================== CLI ====================

function parseArgs(argv) {
  const args = { list: 'coeur', solList: null, n: 200, algos: 'openers1-eatt,quad-proba,find-rank,find-quad,find-quad1', seed: 42, maxPairs: 3000000, k: null, letter: null, solutions: null, stride: 1, out: null, bits: 12, freq: true, freqBias: null, biasOpen: 0.01, biasMid: 0.032, priorAlpha: 0.3, priorMix: 0.965, openers: null, warmup: 10, trace: false, findAf: DEFAUTS.af, findAw: DEFAUTS.aw, findProd: DEFAUTS.prod, findKc: DEFAUTS.kc, findCompMax: DEFAUTS.compMax, findBits: null, findFreqBeta: 0.1, findTieW: 0.05, tablesDir: null, humanTopK: HUMAIN_DEFAUTS.topK, humanLoad: HUMAIN_DEFAUTS.load, humanGuess: HUMAIN_DEFAUTS.guess, humanYellow: HUMAIN_DEFAUTS.yellow, humanDistinctYellow: HUMAIN_DEFAUTS.distinctYellow, humanGray: HUMAIN_DEFAUTS.gray, humanDuplicate: HUMAIN_DEFAUTS.duplicate, humanMetrics: false };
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
    else if (flag === '--stride') args.stride = Math.max(1, parseInt(argv[++i], 10));
    else if (flag === '--out') args.out = argv[++i];
    else if (flag === '--bits') args.bits = parseFloat(argv[++i]);
    else if (flag === '--no-freq') args.freq = false;
    else if (flag === '--freq-bias') args.freqBias = parseFloat(argv[++i]);
    else if (flag === '--bias-open') args.biasOpen = parseFloat(argv[++i]);
    else if (flag === '--bias-mid') args.biasMid = parseFloat(argv[++i]);
    else if (flag === '--ply2-first-only') args.ply2FirstOnly = true;
    else if (flag === '--prior-alpha') args.priorAlpha = parseFloat(argv[++i]);
    else if (flag === '--prior-mix') args.priorMix = parseFloat(argv[++i]);
    else if (flag === '--openers') args.openers = argv[++i];
    else if (flag === '--warmup') args.warmup = parseInt(argv[++i], 10);
    else if (flag === '--trace') args.trace = true;
    else if (flag === '--find-af') args.findAf = parseFloat(argv[++i]);
    else if (flag === '--find-aw') args.findAw = parseFloat(argv[++i]);
    else if (flag === '--find-prod') args.findProd = parseFloat(argv[++i]);
    else if (flag === '--find-kc') args.findKc = parseFloat(argv[++i]);
    else if (flag === '--find-comp-max') args.findCompMax = parseInt(argv[++i], 10);
    else if (flag === '--find-bits') args.findBits = parseFloat(argv[++i]); // bits du surrogate f(rank) (défaut : bits)
    else if (flag === '--find-freq-beta') args.findFreqBeta = parseFloat(argv[++i]);
    else if (flag === '--find-tie-w') args.findTieW = parseFloat(argv[++i]);
    else if (flag === '--tables-dir') args.tablesDir = argv[++i];
    else if (flag === '--human-top-k') args.humanTopK = parseInt(argv[++i], 10);
    else if (flag === '--human-load') args.humanLoad = parseFloat(argv[++i]);
    else if (flag === '--human-guess') args.humanGuess = parseFloat(argv[++i]);
    else if (flag === '--human-yellow') args.humanYellow = parseFloat(argv[++i]);
    else if (flag === '--human-distinct-yellow') args.humanDistinctYellow = parseFloat(argv[++i]);
    else if (flag === '--human-gray') args.humanGray = parseFloat(argv[++i]);
    else if (flag === '--human-duplicate') args.humanDuplicate = parseFloat(argv[++i]);
    else if (flag === '--human-metrics') args.humanMetrics = true;
    else { console.error(`Option inconnue : ${flag}`); process.exit(1); }
  }
  if (args.solList === null) args.solList = args.list === 'coeur' ? 'coeur-sol' : (args.list === 'etendu' ? 'etendu-sol' : 'none');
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

// Map mot → rang (1 = le plus fréquent) — départage des quasi-ex æquo.
function chargerFreq() {
  const chemin = path.join(RACINE, 'data', 'fr_freq_complet.txt');
  if (!fs.existsSync(chemin)) return null;
  const freq = new Map();
  fs.readFileSync(chemin, 'utf8').split(/\r?\n/).forEach((ligne, i) => {
    const mot = ligne.split(' ')[0].trim().toLowerCase();
    if (mot && !freq.has(mot)) freq.set(mot, i + 1);
  });
  return freq;
}

// ==================== FEEDBACK (oracle, identique au serveur) ====================

const scratch = new Int32Array(26);
const touches = new Int32Array(16); // lettres incrémentées dans scratch (≤ k distinctes)

function feedbackCode(g, s, k) {
  // Mêmes codes que la définition de référence ; seul le nettoyage change :
  // on remet à zéro les cases touchées (≤ k) au lieu de fill(26) par paire —
  // l'invariant « scratch tout nul entre deux appels » est préservé.
  let code = 0, pow = 1, nT = 0;
  for (let i = 0; i < k; i++) {
    if (g[i] === s[i]) code += 2 * pow;
    else { const c = s[i]; if (scratch[c] === 0) touches[nT++] = c; scratch[c]++; }
    pow *= 3;
  }
  pow = 1;
  for (let i = 0; i < k; i++) {
    if (g[i] !== s[i] && scratch[g[i]] > 0) { scratch[g[i]]--; code += pow; }
    pow *= 3;
  }
  for (let x = 0; x < nT; x++) scratch[touches[x]] = 0;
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

// ==================== MATRICE DE CODES PARTAGÉE (speed-up) ====================
// Le code de feedback (guess, candidat) ne dépend que du (k, lettre) : il est
// calculé UNE fois par pool (WeakMap sur l'array du pool, construit
// paresseusement à la première décision de la clé) puis LU par les boucles
// internes des critères. Résultats identiques au bit près (mêmes entiers).
// Les états restreints (pool = remaining ≤ essais) produisent des
// micro-matrices triviales. Coût mémoire ≈ Σ 2·P² ≈ 350 Mo pour le coeur.
const matCache = new WeakMap();

function matriceDe(pool) {
  let c = matCache.get(pool);
  if (!c) {
    const P = pool.length;
    const idx = new Map();
    for (let i = 0; i < P; i++) idx.set(pool[i], i);
    const mat = new Uint16Array(P * P); // 3^9 − 1 = 19683 > 255 : Uint8 débordait
    for (let a = 0; a < P; a++) {
      const gC = pool[a].codes, base = a * P, kk = pool[a].w.length;
      for (let b = 0; b < P; b++) mat[base + b] = feedbackCode(gC, pool[b].codes, kk);
    }
    c = { idx, mat, P };
    matCache.set(pool, c);
  }
  return c;
}

// ==================== SCORING DE BASE (portage benchmark.mjs) ====================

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

function prefiltrer(pool, remaining, k, budget) {
  const n = Math.max(1, Math.floor(budget / Math.max(1, remaining.length)));
  if (pool.length <= n) return pool;
  const { letterFreq, bigramFreq } = statsFrequence(remaining, k);
  const scored = pool.map(item => ({ item, sc: scoreHeuristique(item, k, letterFreq, bigramFreq) }));
  scored.sort((a, b) => b.sc - a.sc);
  return scored.slice(0, n).map(x => x.item);
}

// ==================== BIAIS DE FRÉQUENCE & PRIOR ====================

let FREQ_BIAS = null;
let BIAS_OPEN = 0.01;
let BIAS_MID = 0.032;

function biaisDeFreq(attemptsLeft, nbRemaining) {
  const coup = MAX_ATTEMPTS - attemptsLeft;
  let b;
  if (FREQ_BIAS !== null) b = FREQ_BIAS;
  else b = coup <= 0 ? BIAS_OPEN : BIAS_MID;
  return b;
}

// Prior de fréquence OBJECTIF (loi de tirage) : w ∝ count^α, mix uniforme λ.
// Calibrage MLE du dépôt : α=0.30, λ=0.965 sur fr_freq_complet (fit_prior.py).
const RANG_INCONNU = 60000;
function poidsPrior(counts, mot, alpha) {
  if (!counts) return 1;
  const c = counts.get(mot) ?? 0;
  return Math.pow(c, alpha);
}

// ==================== EATT UNIFORME (portage de la production) ====================

function eattWord(pool, remaining, k, maxPairs, bits, freq, attemptsLeft = 99, cfg = {}) {
  if (!remaining.length) return null;
  const garantie = cfg.guarantee !== false;
  const candBonus = cfg.candBonus !== false;
  const W = prefiltrer(pool, remaining, k, maxPairs);
  const nClasses = 3 ** k;
  const classes = new Int32Array(nClasses);
  const toutVert = nClasses - 1;
  const N = remaining.length;
  const invN = 1 / N;
  const candidats = new Set(remaining.map(x => x.w));
  const f = (n) => (n <= 1 ? 1 : 1 + Math.log2(n) / bits);
  const biais = biaisDeFreq(attemptsLeft, N);
  let rangBest = Infinity;
  if (freq && biais > 0) {
    for (const s of remaining) {
      const r = freq.get(s.w);
      if (r !== undefined && r < rangBest) rangBest = r;
    }
  }
  let best = null, bestE = Infinity, bestRank = Infinity;
  let bestSafe = null, bestSafeE = Infinity, bestSafeRank = Infinity;
  let bestScindeur = null, bestScindeurLose = Infinity, bestScindeurE = Infinity, bestScindeurRank = Infinity;
  const EPS = 0.01;
  const { idx, mat, P: PL } = matriceDe(pool);
  const ridx = new Int32Array(N);
  for (let i = 0; i < N; i++) ridx[i] = idx.get(remaining[i]);
  const vus = [];
  for (const m of W) {
    const rowBase = idx.get(m) * PL;
    vus.length = 0;
    let E = 1, maxLose = 0;
    for (let i = 0; i < N; i++) {
      const code = mat[rowBase + ridx[i]];
      if (classes[code] === 0) vus.push(code);
      classes[code]++;
    }
    vus.sort((a, b) => a - b);
    for (let x = 0; x < vus.length; x++) {
      const cnt = classes[vus[x]];
      E += (cnt * invN) * f(cnt);
      if (vus[x] !== toutVert && cnt > maxLose) maxLose = cnt;
    }
    for (let x = 0; x < vus.length; x++) classes[vus[x]] = 0;
    if (candBonus && candidats.has(m.w)) E -= invN;
    const garanti = !garantie || maxLose <= attemptsLeft - 1;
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
    if (maxLose < bestScindeurLose || (maxLose === bestScindeurLose && (Eaj < bestScindeurE - EPS || (Eaj < bestScindeurE + EPS && rank < bestScindeurRank)))) {
      bestScindeurLose = maxLose; bestScindeurE = Eaj; bestScindeurRank = rank; bestScindeur = m;
    }
    if (best === null || Eaj < bestE - EPS) {
      bestE = Eaj; bestRank = rank; best = m;
    } else if (Eaj < bestE + EPS && rank < bestRank) {
      bestE = Math.min(bestE, Eaj); bestRank = rank; best = m;
    }
  }
  if (garantie && bestSafe !== null) return bestSafe;
  if (garantie && bestScindeur !== null) return bestScindeur;
  return best;
}

function eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, cfg) {
  if (remaining.length <= attemptsLeft) {
    if (remaining.length === 1) return remaining[0];
    return eattWord(remaining, remaining, k, maxPairs, bits, freq, attemptsLeft, cfg);
  }
  return eattWord(pool, remaining, k, maxPairs, bits, freq, attemptsLeft, cfg);
}

// ==================== QUAD-PROBA (portage du SOTA) ====================

function quadWord(pool, remaining, k, maxPairs, freq, attemptsLeft = 99, cfg = {}) {
  if (!remaining.length) return null;
  const garantie = cfg.guarantee !== false;
  const priorAlpha = cfg.priorAlpha ?? 0.3;
  const priorMix = cfg.priorMix ?? 0.965;
  const countsMap = cfg.countsMap;
  const W = prefiltrer(pool, remaining, k, maxPairs);
  const nClasses = 3 ** k;
  const classes = new Int32Array(nClasses);
  const toutVert = nClasses - 1;
  const N = remaining.length;
  const biais = biaisDeFreq(attemptsLeft, N);
  let rangBest = Infinity;
  if (freq && biais > 0) {
    for (const s of remaining) {
      const r = freq.get(s.w);
      if (r !== undefined && r < rangBest) rangBest = r;
    }
  }
  let best = null, bestS = Infinity, bestRank = Infinity, bestLose = 0;
  let bestSafe = null, bestSafeS = Infinity, bestSafeRank = Infinity;
  let bestScindeur = null, bestScindeurLose = Infinity, bestScindeurS = Infinity, bestScindeurRank = Infinity;
  const probaP = new Float64Array(nClasses);
  let pi = null;
  if (countsMap && priorMix > 0) {
    let somme = 0;
    for (const s of remaining) somme += poidsPrior(countsMap, s.w, priorAlpha);
    if (somme > 0) {
      pi = new Float64Array(remaining.length);
      for (let i = 0; i < remaining.length; i++) {
        const w = poidsPrior(countsMap, remaining[i].w, priorAlpha);
        pi[i] = (1 - priorMix) / N + priorMix * (w / somme);
      }
    }
  }
  const EPSREL = 0.005;
  const epsDe = s => Math.max(1e-12, EPSREL * Math.abs(s));
  const { idx, mat, P: PL } = matriceDe(pool);
  const ridx = new Int32Array(N);
  for (let i = 0; i < N; i++) ridx[i] = idx.get(remaining[i]);
  const vus = [];
  for (const m of W) {
    const rowBase = idx.get(m) * PL;
    vus.length = 0;
    let S, maxLose = 0;
    if (pi) {
      for (let i = 0; i < N; i++) {
        const code = mat[rowBase + ridx[i]];
        if (classes[code] === 0) vus.push(code);
        classes[code]++;
        probaP[code] += pi[i];
      }
      vus.sort((a, b) => a - b);
      S = 0;
      for (let x = 0; x < vus.length; x++) {
        const c = vus[x], cnt = classes[c];
        if (c === toutVert) continue;
        S += probaP[c] * probaP[c];
        if (cnt > maxLose) maxLose = cnt;
      }
      for (let x = 0; x < vus.length; x++) { classes[vus[x]] = 0; probaP[vus[x]] = 0; }
    } else {
      for (let i = 0; i < N; i++) {
        const code = mat[rowBase + ridx[i]];
        if (classes[code] === 0) vus.push(code);
        classes[code]++;
      }
      vus.sort((a, b) => a - b);
      let Q = 0;
      for (let x = 0; x < vus.length; x++) {
        const c = vus[x], cnt = classes[c];
        if (c !== toutVert) Q += cnt * cnt;
        if (cnt > maxLose) maxLose = cnt;
      }
      S = Q / (N * N);
      for (let x = 0; x < vus.length; x++) classes[vus[x]] = 0;
    }
    const garanti = !garantie || maxLose <= attemptsLeft - 1;
    const rank = freq ? (freq.get(m.w) ?? 1000000) : 0;
    let Saj = S;
    if (rangBest !== Infinity) {
      const ratio = rank <= rangBest ? 1 : rangBest / rank;
      Saj = S * (1 + biais * (1 - ratio));
    }
    if (garanti) {
      if (bestSafe === null || Saj < bestSafeS - epsDe(bestSafeS)) {
        bestSafeS = Saj; bestSafeRank = rank; bestSafe = m;
      } else if (Saj < bestSafeS + epsDe(bestSafeS) && rank < bestSafeRank) {
        bestSafeS = Math.min(bestSafeS, Saj); bestSafeRank = rank; bestSafe = m;
      }
    }
    if (maxLose < bestScindeurLose || (maxLose === bestScindeurLose && (Saj < bestScindeurS - epsDe(bestScindeurS) || (Saj < bestScindeurS + epsDe(bestScindeurS) && rank < bestScindeurRank)))) {
      bestScindeurLose = maxLose; bestScindeurS = Saj; bestScindeurRank = rank; bestScindeur = m;
    }
    if (best === null || Saj < bestS - epsDe(bestS)) {
      bestS = Saj; bestRank = rank; best = m; bestLose = maxLose;
    } else if (Saj < bestS + epsDe(bestS) && rank < bestRank) {
      bestS = Math.min(bestS, Saj); bestRank = rank; best = m; bestLose = maxLose;
    }
  }
  if (garantie && bestSafe !== null) return bestSafe;
  if (bestLose >= remaining.length - 1 && bestScindeur !== null && bestScindeurLose < bestLose) return bestScindeur;
  return best;
}

function quadGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, cfg) {
  if (remaining.length <= attemptsLeft) {
    if (remaining.length === 1) return remaining[0];
    return quadWord(remaining, remaining, k, maxPairs, freq, attemptsLeft, cfg);
  }
  return quadWord(pool, remaining, k, maxPairs, freq, attemptsLeft, cfg);
}

// ==================== QUAD-PROBA 2-PLY (prototype) ====================

// Deux niveaux du critère quad-proba. Le score 1-ply d'un guess g est
// S(g) = Σ_c P_c² (masse de prior résiduelle après g). Le 2-ply remplace, pour
// les grosses classes, la masse P_c² par la masse RÉALISABLE après le meilleur
// deuxième guess h dans c : min_h Σ_d P_d²(h) (Bellman d'un niveau, même
// fonctionnelle). Un guess est donc jugé sur ce qui RESTERA après le coup
// suivant optimal, pas sur ce qui reste immédiatement. Coût maîtrisé : seuls
// les ply2Top meilleurs guess 1-ply sont évalués en profondeur, seules les
// ply2Classes classes les plus massives (n ≥ 3) sont raffinées, et h est
// cherché parmi les ply2Guesses meilleurs 1-ply + ply2Membres membres de la
// classe. Sans prior (π absent) : repli sur quadWord.
function quad2plyWord(pool, remaining, k, maxPairs, freq, attemptsLeft = 99, cfg = {}) {
  if (!remaining.length) return null;
  if (remaining.length <= 3) return quadWord(pool, remaining, k, maxPairs, freq, attemptsLeft, cfg);
  if (cfg.ply2FirstOnly && attemptsLeft !== 6) return quadWord(pool, remaining, k, maxPairs, freq, attemptsLeft, cfg);
  const garantie = cfg.guarantee !== false;
  const priorAlpha = cfg.priorAlpha ?? 0.3;
  const priorMix = cfg.priorMix ?? 0.965;
  const countsMap = cfg.countsMap;
  const TOPK = cfg.ply2Top ?? 25;
  const NCLSMAX = cfg.ply2Classes ?? 6;
  const NH = cfg.ply2Guesses ?? 25;
  const NMEM = cfg.ply2Membres ?? 15;
  const W = prefiltrer(pool, remaining, k, maxPairs);
  const nClasses = 3 ** k;
  const classes = new Int32Array(nClasses);
  const probaP = new Float64Array(nClasses);
  const toutVert = nClasses - 1;
  const N = remaining.length;
  const biais = biaisDeFreq(attemptsLeft, N);
  let rangBest = Infinity;
  if (freq && biais > 0) {
    for (const s of remaining) {
      const r = freq.get(s.w);
      if (r !== undefined && r < rangBest) rangBest = r;
    }
  }
  let somme = 0;
  for (const s of remaining) somme += poidsPrior(countsMap, s.w, priorAlpha);
  if (!(somme > 0)) return quadWord(pool, remaining, k, maxPairs, freq, attemptsLeft, cfg);
  const pi = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const w = poidsPrior(countsMap, remaining[i].w, priorAlpha);
    pi[i] = (1 - priorMix) / N + priorMix * (w / somme);
  }
  const EPSREL = 0.005;
  const epsDe = s => Math.max(1e-12, EPSREL * Math.abs(s));
  const { idx, mat, P: PL } = matriceDe(pool);
  const ridx = new Int32Array(N);
  for (let i = 0; i < N; i++) ridx[i] = idx.get(remaining[i]);

  // Passe 1 : score 1-ply (Σ P_c²) de tous les rows préfiltrés, top-K gardé.
  const scores = [];
  const vus = [];
  for (let r = 0; r < W.length; r++) {
    const m = W[r];
    const rowBase = idx.get(m) * PL;
    vus.length = 0;
    let S = 0, maxLose = 0;
    for (let i = 0; i < N; i++) {
      const code = mat[rowBase + ridx[i]];
      if (classes[code] === 0) vus.push(code);
      classes[code]++;
      probaP[code] += pi[i];
    }
    vus.sort((a, b) => a - b);
    for (let x = 0; x < vus.length; x++) {
      const c = vus[x];
      if (c === toutVert) continue;
      S += probaP[c] * probaP[c];
      if (classes[c] > maxLose) maxLose = classes[c];
    }
    for (let x = 0; x < vus.length; x++) { classes[vus[x]] = 0; probaP[vus[x]] = 0; }
    scores.push({ r, m, S, maxLose });
  }
  scores.sort((a, b) => a.S - b.S);
  const top = scores.slice(0, TOPK);
  const hRows = top.map(t => t.r).slice(0, NH);

  // Passe 2 : pour chaque guess du top-K, masse résiduelle après le meilleur
  // 2e guess dans chaque classe massive.
  const Pbuf = new Float64Array(nClasses);
  const touched = [];
  const evalues = [];
  for (const t of top) {
    const rowG = idx.get(t.m) * PL;
    const cls = new Map();
    for (let i = 0; i < N; i++) {
      const code = mat[rowG + ridx[i]];
      if (code === toutVert) continue;
      let c = cls.get(code);
      if (!c) { c = { P: 0, mem: [] }; cls.set(code, c); }
      c.P += pi[i];
      c.mem.push(i);
    }
    const grosses = [...cls.values()].filter(c => c.mem.length >= 3).sort((a, b) => b.P - a.P).slice(0, NCLSMAX);
    let A = 0;
    for (const c of cls.values()) {
      if (c.mem.length < 3 || grosses.indexOf(c) === -1) { A += c.P * c.P; continue; }
      let best = Infinity;
      const nH = hRows.length + Math.min(NMEM, c.mem.length);
      for (let hi = 0; hi < nH; hi++) {
        const rowH = hi < hRows.length ? idx.get(W[hRows[hi]]) * PL : ridx[c.mem[hi - hRows.length]] * PL;
        touched.length = 0;
        let sum = 0;
        for (const i of c.mem) {
          const code = mat[rowH + ridx[i]];
          if (Pbuf[code] === 0) touched.push(code);
          Pbuf[code] += pi[i];
        }
        for (const code of touched) {
          if (code !== toutVert) sum += Pbuf[code] * Pbuf[code];
          Pbuf[code] = 0;
        }
        if (sum < best) best = sum;
      }
      A += best;
    }
    const rank = freq ? (freq.get(t.m.w) ?? 1000000) : 0;
    let Aaj = A;
    if (rangBest !== Infinity) {
      const ratio = rank <= rangBest ? 1 : rangBest / rank;
      Aaj = A * (1 + biais * (1 - ratio));
    }
    evalues.push({ m: t.m, A: Aaj, maxLose: t.maxLose, rank });
  }

  let best = null, bestS = Infinity, bestRank = Infinity, bestLose = 0;
  let bestSafe = null, bestSafeS = Infinity, bestSafeRank = Infinity;
  let bestScindeur = null, bestScindeurLose = Infinity, bestScindeurS = Infinity, bestScindeurRank = Infinity;
  for (const e of evalues) {
    const garanti = !garantie || e.maxLose <= attemptsLeft - 1;
    if (garanti) {
      if (bestSafe === null || e.A < bestSafeS - epsDe(bestSafeS)) {
        bestSafeS = e.A; bestSafeRank = e.rank; bestSafe = e.m;
      } else if (e.A < bestSafeS + epsDe(bestSafeS) && e.rank < bestSafeRank) {
        bestSafeS = Math.min(bestSafeS, e.A); bestSafeRank = e.rank; bestSafe = e.m;
      }
    }
    if (e.maxLose < bestScindeurLose || (e.maxLose === bestScindeurLose && (e.A < bestScindeurS - epsDe(bestScindeurS) || (e.A < bestScindeurS + epsDe(bestScindeurS) && e.rank < bestScindeurRank)))) {
      bestScindeurLose = e.maxLose; bestScindeurS = e.A; bestScindeurRank = e.rank; bestScindeur = e.m;
    }
    if (best === null || e.A < bestS - epsDe(bestS)) {
      bestS = e.A; bestRank = e.rank; best = e.m; bestLose = e.maxLose;
    } else if (e.A < bestS + epsDe(bestS) && e.rank < bestRank) {
      bestS = Math.min(bestS, e.A); bestRank = e.rank; best = e.m; bestLose = e.maxLose;
    }
  }
  if (garantie && bestSafe !== null) return bestSafe;
  if (bestLose >= remaining.length - 1 && bestScindeur !== null && bestScindeurLose < bestLose) return bestScindeur;
  return best;
}

function quad2plyGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, cfg) {
  if (remaining.length <= attemptsLeft) {
    if (remaining.length === 1) return remaining[0];
    return quad2plyWord(remaining, remaining, k, maxPairs, freq, attemptsLeft, cfg);
  }
  return quad2plyWord(pool, remaining, k, maxPairs, freq, attemptsLeft, cfg);
}

// ==================== CRITÈRES TROUVABILITÉ (la méthode F) ====================
// fctx = { F: Map w → F, fsum } calculé par simuler() sur l'état AVANT le coup
// (cf. findabilite.mjs). Les probabilités d'atterrissage restent OBJECTIVES
// (prior de fréquence π — la loi de tirage ne dépend pas du joueur) ; seule la
// DIFFICULTÉ de résolution d'une classe passe par F. Étages de sécurité
// identiques aux critères du dépôt : garantie sur effectifs BRUTS + scindeur.

// Ordre de génération : indices de remaining triés par F décroissant (une
// seule fois par décision — le rang de génération d'un mot dans sa classe se
// lit ensuite en une passe par guess).
function ordreGeneration(remaining, F) {
  const idx = remaining.map((_, i) => i);
  idx.sort((a, b) => (F.get(remaining[b].w) || 0) - (F.get(remaining[a].w) || 0));
  return idx;
}

// find-rank : eatt humain. E = 1 + Σ_c P(c)·f(avgRank_c) − P_F(m), où
// avgRank_c = rang de génération MOYEN du secret dans la classe c (les mots
// sont générés par F décroissant) et f(x) = 1 + log2(x)/findBits — le
// surrogate exact de eatt (f(N) = 1 + log2(N)/bits) avec N remplacé par « à
// combien de mots pensable je devrais dire non avant le bon ».
function findRankWord(pool, remaining, k, maxPairs, findBits, freq, attemptsLeft, fctx, cfg = {}) {
  if (!remaining.length) return null;
  const garantie = cfg.guarantee !== false;
  const { F, fsum } = fctx;
  const N = remaining.length;
  const W = prefiltrer(pool, remaining, k, maxPairs);
  const nClasses = 3 ** k;
  const toutVert = nClasses - 1;
  const countsMap = cfg.countsMap, priorAlpha = cfg.priorAlpha ?? 0.3, priorMix = cfg.priorMix ?? 0.965;
  // π objective par position.
  let sommePi = 0;
  const brut = new Float64Array(N);
  if (countsMap && priorMix > 0) {
    for (let i = 0; i < N; i++) { brut[i] = poidsPrior(countsMap, remaining[i].w, priorAlpha); sommePi += brut[i]; }
  }
  const pi = new Float64Array(N);
  for (let i = 0; i < N; i++) pi[i] = sommePi > 0 ? (1 - priorMix) / N + priorMix * (brut[i] / sommePi) : 1 / N;
  const ordre = ordreGeneration(remaining, F);
  const cnt = new Int32Array(nClasses);
  const P = new Float64Array(nClasses);
  const rankSum = new Float64Array(nClasses);
  const rankCnt = new Int32Array(nClasses);
  // Variantes fréquence (cf. UI bêta) : -freq remplace le petit biais par
  // β = findFreqBeta sur le score brut ; -tie garde le score BRUT (pas de
  // biais) et décide à la fenêtre parmi les coups garantis.
  const variante = cfg.variante || null;
  const biais = variante ? 0 : biaisDeFreq(attemptsLeft, N);
  let rangBest = Infinity;
  if (freq && (biais > 0 || variante === 'freq')) {
    for (const s of remaining) {
      const r = freq.get(s.w);
      if (r !== undefined && r < rangBest) rangBest = r;
    }
  }
  const f = (x) => (x <= 1 ? 1 : 1 + Math.log2(x) / findBits);
  const EPS = 0.01;
  // Variante -tie : coups garantis collectés (score BRUT), fenêtre stricte
  // min + findTieW appliquée après la boucle, le rang décide dedans.
  const fenList = variante === 'tie' && garantie ? [] : null;
  let best = null, bestE = Infinity, bestRank = Infinity;
  let bestSafe = null, bestSafeE = Infinity, bestSafeRank = Infinity;
  let bestScindeur = null, bestScindeurLose = Infinity, bestScindeurE = Infinity, bestScindeurRank = Infinity;
  const { idx, mat, P: PL } = matriceDe(pool);
  const ridx = new Int32Array(N);
  for (let i = 0; i < N; i++) ridx[i] = idx.get(remaining[i]);
  const vus = [];
  for (const m of W) {
    const rowBase = idx.get(m) * PL;
    vus.length = 0;
    for (const i of ordre) {
      const code = mat[rowBase + ridx[i]];
      if (cnt[code] === 0) vus.push(code);
      rankCnt[code]++;
      rankSum[code] += rankCnt[code];
      cnt[code]++;
      P[code] += pi[i];
    }
    vus.sort((a, b) => a - b);
    let E = 1, maxLose = 0;
    for (let x = 0; x < vus.length; x++) {
      const c = vus[x], n = cnt[c];
      E += P[c] * f(rankSum[c] / n);
      if (c !== toutVert && n > maxLose) maxLose = n;
    }
    for (let x = 0; x < vus.length; x++) { const c = vus[x]; cnt[c] = 0; P[c] = 0; rankSum[c] = 0; rankCnt[c] = 0; }
    // Bonus victoire immédiate : la CROYANCE du modèle humain (P_F(m)) — il
    // tente d'abord ce qui lui vient à l'esprit, pas ce qui est objectivement
    // probable.
    E -= (F.get(m.w) || 0) / fsum;
    const garanti = !garantie || maxLose <= attemptsLeft - 1;
    const rank = freq ? (freq.get(m.w) ?? 1000000) : 0;
    let Eaj = E;
    if (rangBest !== Infinity) {
      const ratio = rank <= rangBest ? 1 : rangBest / rank;
      Eaj = E * (1 + (variante === 'freq' ? cfg.findFreqBeta : biais) * (1 - ratio));
    }
    if (fenList && garanti) fenList.push({ m, E: Eaj, rank });
    if (garanti) {
      if (bestSafe === null || Eaj < bestSafeE - EPS) {
        bestSafeE = Eaj; bestSafeRank = rank; bestSafe = m;
      } else if (Eaj < bestSafeE + EPS && rank < bestSafeRank) {
        bestSafeE = Math.min(bestSafeE, Eaj); bestSafeRank = rank; bestSafe = m;
      }
    }
    if (maxLose < bestScindeurLose || (maxLose === bestScindeurLose && (Eaj < bestScindeurE - EPS || (Eaj < bestScindeurE + EPS && rank < bestScindeurRank)))) {
      bestScindeurLose = maxLose; bestScindeurE = Eaj; bestScindeurRank = rank; bestScindeur = m;
    }
    if (best === null || Eaj < bestE - EPS) {
      bestE = Eaj; bestRank = rank; best = m;
    } else if (Eaj < bestE + EPS && rank < bestRank) {
      bestE = Math.min(bestE, Eaj); bestRank = rank; best = m;
    }
  }
  if (fenList && fenList.length) {
    let minRaw = Infinity;
    for (const g of fenList) if (g.E < minRaw) minRaw = g.E;
    const fenetre = minRaw + cfg.findTieW;
    let fenPick = null, fenRank = Infinity;
    for (const g of fenList) if (g.E <= fenetre && g.rank < fenRank) { fenRank = g.rank; fenPick = g.m; }
    if (fenPick) return fenPick;
  }
  if (garantie && bestSafe !== null) return bestSafe;
  if (garantie && bestScindeur !== null) return bestScindeur;
  return best;
}

// find-quad / find-quad1 : critère quadratique sur les masses de trouvabilité.
// score = Σ_c P(c) · (M_c/ΣF)^p avec p = 2 (quadratique demandé) ou p = 1
// (analogue exact de quad-proba). M_c/ΣF = part de la masse « pensable »
// laissée dans la classe c — l'unité est directe : 0.3 = « il resterait 30 %
// de ce qui est trouvable à re-trouver ».
function findQuadWord(pool, remaining, k, maxPairs, freq, attemptsLeft, fctx, cfg = {}) {
  if (!remaining.length) return null;
  const garantie = cfg.guarantee !== false;
  const p = cfg.findPow ?? 2;
  const { F, fsum } = fctx;
  const N = remaining.length;
  const W = prefiltrer(pool, remaining, k, maxPairs);
  const nClasses = 3 ** k;
  const toutVert = nClasses - 1;
  const countsMap = cfg.countsMap, priorAlpha = cfg.priorAlpha ?? 0.3, priorMix = cfg.priorMix ?? 0.965;
  let sommePi = 0;
  const brut = new Float64Array(N);
  if (countsMap && priorMix > 0) {
    for (let i = 0; i < N; i++) { brut[i] = poidsPrior(countsMap, remaining[i].w, priorAlpha); sommePi += brut[i]; }
  }
  const pi = new Float64Array(N);
  for (let i = 0; i < N; i++) pi[i] = sommePi > 0 ? (1 - priorMix) / N + priorMix * (brut[i] / sommePi) : 1 / N;
  const masse = new Float64Array(nClasses);
  const P = new Float64Array(nClasses);
  const cnt = new Int32Array(nClasses);
  // Variantes fréquence (cf. UI bêta) : -freq remplace le petit biais par
  // β = findFreqBeta sur le score brut ; -tie garde le score BRUT (pas de
  // biais) et décide à la fenêtre parmi les coups garantis.
  const variante = cfg.variante || null;
  const biais = variante ? 0 : biaisDeFreq(attemptsLeft, N);
  let rangBest = Infinity;
  if (freq && (biais > 0 || variante === 'freq')) {
    for (const s of remaining) {
      const r = freq.get(s.w);
      if (r !== undefined && r < rangBest) rangBest = r;
    }
  }
  const EPSREL = 0.005;
  const epsDe = s => Math.max(1e-12, EPSREL * Math.abs(s));
  // Variante -tie : coups garantis collectés (score BRUT), fenêtre stricte
  // min + findTieW appliquée après la boucle, le rang décide dedans.
  const fenList = variante === 'tie' && garantie ? [] : null;
  let best = null, bestS = Infinity, bestRank = Infinity, bestLose = 0;
  let bestSafe = null, bestSafeS = Infinity, bestSafeRank = Infinity;
  let bestScindeur = null, bestScindeurLose = Infinity, bestScindeurS = Infinity, bestScindeurRank = Infinity;
  const { idx, mat, P: PL } = matriceDe(pool);
  const ridx = new Int32Array(N);
  const Fv = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    ridx[i] = idx.get(remaining[i]);
    Fv[i] = F.get(remaining[i].w) || 0;
  }
  const vus = [];
  for (const m of W) {
    const rowBase = idx.get(m) * PL;
    vus.length = 0;
    for (let i = 0; i < N; i++) {
      const code = mat[rowBase + ridx[i]];
      if (cnt[code] === 0) vus.push(code);
      cnt[code]++;
      P[code] += pi[i];
      masse[code] += Fv[i];
    }
    vus.sort((a, b) => a - b);
    // P(c)·(M_c/ΣF)^p : produit de la probabilité d'atterrissage et de la
    // part de masse pensable laissée dans la classe (les deux accumulés
    // séparément — π_c·M_c ≠ Σ π_s·F_s).
    let S = 0, maxLose = 0;
    for (let x = 0; x < vus.length; x++) {
      const c = vus[x];
      if (c === toutVert) continue;
      const share = masse[c] / fsum;
      S += P[c] * (p === 2 ? share * share : share);
      if (cnt[c] > maxLose) maxLose = cnt[c];
    }
    for (let x = 0; x < vus.length; x++) { const c = vus[x]; cnt[c] = 0; P[c] = 0; masse[c] = 0; }
    const garanti = !garantie || maxLose <= attemptsLeft - 1;
    const rank = freq ? (freq.get(m.w) ?? 1000000) : 0;
    let Saj = S;
    if (rangBest !== Infinity) {
      const ratio = rank <= rangBest ? 1 : rangBest / rank;
      Saj = S * (1 + (variante === 'freq' ? cfg.findFreqBeta : biais) * (1 - ratio));
    }
    if (fenList && garanti) fenList.push({ m, S: Saj, rank });
    if (garanti) {
      if (bestSafe === null || Saj < bestSafeS - epsDe(bestSafeS)) {
        bestSafeS = Saj; bestSafeRank = rank; bestSafe = m;
      } else if (Saj < bestSafeS + epsDe(bestSafeS) && rank < bestSafeRank) {
        bestSafeS = Math.min(bestSafeS, Saj); bestSafeRank = rank; bestSafe = m;
      }
    }
    if (maxLose < bestScindeurLose || (maxLose === bestScindeurLose && (Saj < bestScindeurS - epsDe(bestScindeurS) || (Saj < bestScindeurS + epsDe(bestScindeurS) && rank < bestScindeurRank)))) {
      bestScindeurLose = maxLose; bestScindeurS = Saj; bestScindeurRank = rank; bestScindeur = m;
    }
    if (best === null || Saj < bestS - epsDe(bestS)) {
      bestS = Saj; bestRank = rank; best = m; bestLose = maxLose;
    } else if (Saj < bestS + epsDe(bestS) && rank < bestRank) {
      bestS = Math.min(bestS, Saj); bestRank = rank; best = m; bestLose = maxLose;
    }
  }
  if (fenList && fenList.length) {
    let minRaw = Infinity;
    for (const g of fenList) if (g.S < minRaw) minRaw = g.S;
    const fenetre = minRaw + cfg.findTieW;
    let fenPick = null, fenRank = Infinity;
    for (const g of fenList) if (g.S <= fenetre && g.rank < fenRank) { fenRank = g.rank; fenPick = g.m; }
    if (fenPick) return fenPick;
  }
  if (garantie && bestSafe !== null) return bestSafe;
  if (bestLose >= remaining.length - 1 && bestScindeur !== null && bestScindeurLose < bestLose) return bestScindeur;
  return best;
}

function findGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, fctx, cfg) {
  if (remaining.length <= attemptsLeft) {
    if (remaining.length === 1) return remaining[0];
    return findQuadWord(remaining, remaining, k, maxPairs, freq, attemptsLeft, fctx, cfg);
  }
  return cfg.findRank ? findRankWord(pool, remaining, k, maxPairs, cfg.findBits, freq, attemptsLeft, fctx, cfg)
    : findQuadWord(pool, remaining, k, maxPairs, freq, attemptsLeft, fctx, cfg);
}

function humanWord(pool, remaining, k, maxPairs, freq, attemptsLeft, fctx, cfg) {
  if (!remaining.length) return null;
  const garantie = cfg.guarantee !== false;
  const quad = cfg.humanMode === 'quad';
  const W = prefiltrer(pool, remaining, k, maxPairs);
  const nClasses = 3 ** k;
  const toutVert = nClasses - 1;
  const N = remaining.length;
  const belief = construireCroyanceHumaine(remaining, fctx, cfg.humanTopK ?? HUMAIN_DEFAUTS.topK);
  const access = accessibilitesCoups(W, cfg.countsMap);
  const cnt = new Int32Array(nClasses);
  const H = new Float64Array(nClasses);
  const rankSum = new Float64Array(nClasses);
  const biais = biaisDeFreq(attemptsLeft, N);
  let rangBest = Infinity;
  if (freq && biais > 0) {
    for (const s of remaining) {
      const r = freq.get(s.w);
      if (r !== undefined && r < rangBest) rangBest = r;
    }
  }
  const findBits = cfg.findBits ?? 12;
  const f = x => x <= 1 ? 1 : 1 + Math.log2(x) / findBits;
  const loadWeight = cfg.humanLoad ?? HUMAIN_DEFAUTS.load;
  const guessWeight = cfg.humanGuess ?? HUMAIN_DEFAUTS.guess;
  const feedbackWeights = {
    yellow: cfg.humanYellow ?? HUMAIN_DEFAUTS.yellow,
    distinctYellow: cfg.humanDistinctYellow ?? HUMAIN_DEFAUTS.distinctYellow,
    gray: cfg.humanGray ?? HUMAIN_DEFAUTS.gray,
    duplicate: cfg.humanDuplicate ?? HUMAIN_DEFAUTS.duplicate,
  };
  const epsDe = quad ? s => Math.max(1e-12, 0.005 * Math.abs(s)) : () => 0.01;
  let best = null, bestS = Infinity, bestRank = Infinity, bestLose = 0;
  let bestSafe = null, bestSafeS = Infinity, bestSafeRank = Infinity;
  let bestScindeur = null, bestScindeurLose = Infinity, bestScindeurS = Infinity, bestScindeurRank = Infinity;
  const { idx, mat, P: PL } = matriceDe(pool);
  const ridx = new Int32Array(N);
  for (let i = 0; i < N; i++) ridx[i] = idx.get(remaining[i]);
  const vus = [];
  for (const m of W) {
    const rowBase = idx.get(m) * PL;
    vus.length = 0;
    for (const i of belief.order) {
      const code = mat[rowBase + ridx[i]];
      if (cnt[code] === 0) vus.push(code);
      cnt[code]++;
      H[code] += belief.h[i];
      rankSum[code] += belief.h[i] * belief.ranks[i];
    }
    vus.sort((a, b) => a - b);
    let S = quad ? 0 : 1, maxLose = 0, winMass = 0;
    for (const c of vus) {
      const n = cnt[c];
      if (c === toutVert) {
        winMass = H[c];
        continue;
      }
      const h = H[c] || 0;
      const rank = h > 0 ? rankSum[c] / h : 1;
      const load = analyseFeedback(m.codes, c, k, feedbackWeights).load;
      const factor = 1 + loadWeight * load;
      if (quad) S += h * h * factor;
      else S += h * f(rank) * factor;
      if (n > maxLose) maxLose = n;
    }
    if (!quad && guessWeight) S -= guessWeight * winMass * (access.get(m.w) || 0);
    for (const c of vus) { cnt[c] = 0; H[c] = 0; rankSum[c] = 0; }
    const garanti = !garantie || maxLose <= attemptsLeft - 1;
    const rank = freq ? (freq.get(m.w) ?? 1000000) : 0;
    let Saj = S;
    if (rangBest !== Infinity) {
      const ratio = rank <= rangBest ? 1 : rangBest / rank;
      Saj = S * (1 + biais * (1 - ratio));
    }
    if (garanti) {
      if (bestSafe === null || Saj < bestSafeS - epsDe(bestSafeS)) {
        bestSafeS = Saj; bestSafeRank = rank; bestSafe = m;
      } else if (Saj < bestSafeS + epsDe(bestSafeS) && rank < bestSafeRank) {
        bestSafeS = Math.min(bestSafeS, Saj); bestSafeRank = rank; bestSafe = m;
      }
    }
    if (maxLose < bestScindeurLose || (maxLose === bestScindeurLose && (Saj < bestScindeurS - epsDe(bestScindeurS) || (Saj < bestScindeurS + epsDe(bestScindeurS) && rank < bestScindeurRank)))) {
      bestScindeurLose = maxLose; bestScindeurS = Saj; bestScindeurRank = rank; bestScindeur = m;
    }
    if (best === null || Saj < bestS - epsDe(bestS)) {
      bestS = Saj; bestRank = rank; best = m; bestLose = maxLose;
    } else if (Saj < bestS + epsDe(bestS) && rank < bestRank) {
      bestS = Math.min(bestS, Saj); bestRank = rank; best = m; bestLose = maxLose;
    }
  }
  if (garantie && bestSafe !== null) return bestSafe;
  if (garantie && !quad && bestScindeur !== null) return bestScindeur;
  if (quad && bestLose >= remaining.length - 1 && bestScindeur !== null && bestScindeurLose < bestLose) return bestScindeur;
  return best;
}

function humanGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, fctx, cfg) {
  if (remaining.length <= attemptsLeft) {
    if (remaining.length === 1) return remaining[0];
    return humanWord(remaining, remaining, k, maxPairs, freq, attemptsLeft, fctx, cfg);
  }
  return humanWord(pool, remaining, k, maxPairs, freq, attemptsLeft, fctx, cfg);
}

// ==================== OUVREURS ====================

function chargerOuvreurs(cheminArg) {
  const chemin = cheminArg ? path.resolve(RACINE, cheminArg) : path.join(RACINE, 'data', 'ouvreurs.json');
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

// ==================== STRATÉGIES ====================

let TABLE_OUVREURS = null;

const STRATEGIES = {
  'openers1-eatt': {
    pick: ({ pool, remaining, attempts, attemptsLeft, k, maxPairs, bits, freq, algoCfg, lettre, dernierCode }) => {
      if (attempts.length === 0) {
        const w1 = motDeTable(TABLE_OUVREURS, k, lettre, pool);
        if (w1) return w1;
        return heuristicWord(pool, remaining, k);
      }
      if (attempts.length === 1 && dernierCode !== null) {
        const w2 = motDeClasse(TABLE_OUVREURS, k, lettre, dernierCode, pool);
        if (w2) return w2;
      }
      return eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, algoCfg);
    },
  },
  'quad-proba': {
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, freq, algoCfg }) =>
      quadGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, algoCfg),
  },
  'quad-proba-2ply': {
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, freq, algoCfg }) =>
      quad2plyGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, algoCfg),
  },
  'find-rank': {
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, freq, algoCfg, fctx }) =>
      findGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, fctx, { ...algoCfg, findRank: true }),
  },
  'find-quad': {
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, freq, algoCfg, fctx }) =>
      findGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, fctx, algoCfg),
  },
  'find-quad1': {
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, freq, algoCfg, fctx }) =>
      findGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, fctx, { ...algoCfg, findPow: 1 }),
  },
  // Ouvreurs TROUVABILITÉ précalculés (tools/openers_find.mjs) aux coups 1-2,
  // décisions live ensuite — l'analogue find de openers1-eatt. Chaque
  // stratégie lit SA table (cfg.openersFile), jamais l'ouvreurs.json de
  // production.
  'openers1-find-quad': {
    cfg: { openersFile: 'data/ouvreurs_find_quad.json' },
    pick: ouvreursFindPick('find-quad'),
  },
  'openers1-find-quad1': {
    cfg: { openersFile: 'data/ouvreurs_find_quad1.json' },
    pick: ouvreursFindPick('find-quad1'),
  },
  'openers1-find-rank': {
    cfg: { openersFile: 'data/ouvreurs_find_rank.json' },
    pick: ouvreursFindPick('find-rank'),
  },
  'human-eatt': {
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, freq, algoCfg, fctx }) =>
      humanGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, fctx, { ...algoCfg, humanMode: 'eatt' }),
  },
  'human-quad': {
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, freq, algoCfg, fctx }) =>
      humanGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, fctx, { ...algoCfg, humanMode: 'quad' }),
  },
  'openers1-human-eatt': {
    cfg: { openersFile: 'data/ouvreurs.json' },
    pick: ouvreursHumanPick('eatt'),
  },
  'openers1-human-quad': {
    cfg: { openersFile: 'data/ouvreurs.json' },
    pick: ouvreursHumanPick('quad'),
  },
};

// Fabrique le pick des stratégies find avec table d'ouvreurs : coup 1 = w1 de
// la table, coup 2 = w2 de la classe de feedback (si précalculée), sinon
// décision live (classes rares = peu de candidats = rapide).
function ouvreursFindPick(crit) {
  const base = crit.replace(/-(freq|tie)$/, '');
  const variante = crit !== base ? crit.slice(base.length + 1) : null;
  return ({ pool, remaining, attempts, attemptsLeft, k, maxPairs, freq, algoCfg, fctx, lettre, dernierCode, table }) => {
    if (attempts.length === 0) {
      const w1 = motDeTable(table, k, lettre, pool);
      if (w1) return w1;
      return heuristicWord(pool, remaining, k);
    }
    if (attempts.length === 1 && dernierCode !== null) {
      const w2 = motDeClasse(table, k, lettre, dernierCode, pool);
      if (w2) return w2;
    }
    return findGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, fctx, { ...algoCfg, findRank: base === 'find-rank', findPow: base === 'find-quad1' ? 1 : 2, variante });
  };
}

function ouvreursHumanPick(mode) {
  return ({ pool, remaining, attempts, attemptsLeft, k, maxPairs, freq, algoCfg, fctx, lettre, dernierCode, table }) => {
    if (attempts.length === 0) {
      const w1 = motDeTable(table, k, lettre, pool);
      if (w1) return w1;
      return heuristicWord(pool, remaining, k);
    }
    if (attempts.length === 1 && dernierCode !== null) {
      const w2 = motDeClasse(table, k, lettre, dernierCode, pool);
      if (w2) return w2;
    }
    return humanGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, fctx, { ...algoCfg, humanMode: mode });
  };
}

const outilsPositionnel = { feedbackCode, prefiltrer, poidsPrior, biaisDeFreq };

function strategiePositionnelle(mode, degree, config = {}) {
  return {
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, freq, algoCfg = {}, fctx }) =>
      choisirCoupPositionnel({
        pool, remaining, k, attemptsLeft, maxPairs, freq, mode, degree, fctx,
        config: { ...algoCfg, ...config },
        outils: outilsPositionnel,
      }),
  };
}

Object.assign(STRATEGIES, {
  'pos-d1': strategiePositionnelle('pos', 'd1', { candidateBonus: 0.15 }),
  'pos-d2': strategiePositionnelle('pos', 'occ2', { candidateBonus: 0.15 }),
  'pos-d3': strategiePositionnelle('pos', 'occ3', { candidateBonus: 0.15 }),
  'pos-atleast': strategiePositionnelle('pos', 'atleast3', { candidateBonus: 0.15 }),
  'pos-d1-fb': strategiePositionnelle('pos', 'd1', { candidateBonus: 0.15, feedbackWeight: 1 }),
  'pos-d1-future': strategiePositionnelle('pos', 'd1', { candidateBonus: 0.15, futureWeight: 1 }),
  'pos-d1-cand': strategiePositionnelle('pos', 'd1', { candidateBonus: 0.15, candidateOnlyAfterFirst: true }),
  'pos-d1-fb-cand': strategiePositionnelle('pos', 'd1', { candidateBonus: 0.15, feedbackWeight: 1, candidateOnlyAfterFirst: true }),
  'pos-d1-freq': strategiePositionnelle('pos', 'd1', { candidateBonus: 0.15, frequencyWeight: 0.5 }),
  'pos-d1-freq-cand': strategiePositionnelle('pos', 'd1', { candidateBonus: 0.15, frequencyWeight: 0.5, candidateOnlyAfterFirst: true }),
  'pos-d1-freq-fb-cand': strategiePositionnelle('pos', 'd1', { candidateBonus: 0.15, feedbackWeight: 1, frequencyWeight: 0.5, candidateOnlyAfterFirst: true }),
  'pos-quad': strategiePositionnelle('quad', 'occ3', { candidateBonus: 0.1 }),
  'pos-quad-d1': strategiePositionnelle('quad', 'd1', { candidateBonus: 0.1 }),
  'pos-quad-d2': strategiePositionnelle('quad', 'occ2', { candidateBonus: 0.1 }),
  'pos-quad-d3': strategiePositionnelle('quad', 'occ3', { candidateBonus: 0.1 }),
  'pos-quad-atleast': strategiePositionnelle('quad', 'atleast3', { candidateBonus: 0.1 }),
  'pos-quad-d1-fb': strategiePositionnelle('quad', 'd1', { candidateBonus: 0.1, feedbackWeight: 1 }),
  'pos-quad-d1-future': strategiePositionnelle('quad', 'd1', { candidateBonus: 0.1, futureWeight: 1 }),
});

function strategieEnsemble(config = {}) {
  return {
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, freq, algoCfg = {}, fctx }) =>
      choisirCoupEnsemble({
        pool, remaining, k, attemptsLeft, maxPairs, freq, fctx,
        config: { ...algoCfg, ...config },
        outils: outilsPositionnel,
      }),
  };
}

Object.assign(STRATEGIES, {
  'ensemble-4': strategieEnsemble(),
  'ensemble-3': strategieEnsemble({ weights: { pos: 0.34, quad: 0.33, find: 0.33, human: 0 } }),
  'ensemble-humain': strategieEnsemble({ weights: { pos: 0.2, quad: 0.15, find: 0.15, human: 0.5 } }),
  'ensemble-35': strategieEnsemble({ weights: { pos: 0.25, quad: 0.2, find: 0.2, human: 0.35 } }),
});

// Variantes fréquence des critères find (mêmes hyperparamètres que l'UI bêta,
// --find-freq-beta / --find-tie-w) : décisions live + tables d'ouvreurs
// dédiées (data/ouvreurs_find_<base>_<variante>.json, cf. openers_find.mjs).
for (const base of ['find-quad', 'find-quad1', 'find-rank']) {
  for (const v of ['freq', 'tie']) {
    const nom = `${base}-${v}`;
    STRATEGIES[nom] = {
      pick: ({ pool, remaining, attemptsLeft, k, maxPairs, freq, algoCfg, fctx }) =>
        findGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, fctx, { ...algoCfg, findRank: base === 'find-rank', findPow: base === 'find-quad1' ? 1 : 2, variante: v }),
    };
    STRATEGIES[`openers1-${nom}`] = {
      cfg: { openersFile: `data/ouvreurs_find_${base.slice(5)}_${v}.json` },
      pick: ouvreursFindPick(nom),
    };
  }
}

// ==================== MÉTRIQUES ====================

function metriquesPartition(choix, remaining, k, poids) {
  const nClasses = 3 ** k;
  const classes = new Int32Array(nClasses);
  const mCodes = choix.codes;
  for (const s of remaining) classes[feedbackCode(mCodes, s.codes, k)]++;
  const toutVert = nClasses - 1;
  const N = remaining.length;
  let maxClass = 0, quad = 0, nCl = 0, H = 0, pmax = 0;
  for (let c = 0; c < nClasses; c++) {
    const cnt = classes[c];
    if (!cnt) continue;
    nCl++;
    if (c !== toutVert) {
      if (cnt > maxClass) maxClass = cnt;
      quad += cnt * cnt;
    }
    const p = cnt / N;
    H -= p * Math.log2(p);
  }
  if (poids) {
    const masses = new Float64Array(nClasses);
    for (const s of remaining) masses[feedbackCode(mCodes, s.codes, k)] += (poids.get(s.w) ?? 0);
    for (let c = 0; c < nClasses; c++) {
      if (!classes[c] || c === toutVert) continue;
      if (masses[c] > pmax) pmax = masses[c];
    }
  }
  return { N, maxClass, quadN: quad / (N * N), H, nCl, pmax };
}

// Perspective TROUVABILITÉ : part de la masse F concentrée dans la pire classe
// (maxM — ce que l'humain devra encore « faire venir »), part de masse F qui
// survit dans la branche RÉELLEMENT prise (postM — masse pensable restant à
// traiter dans la classe où la solution est tombée), percentile de
// trouvabilité du secret.
function metriquesFind(choix, remaining, k, fctx, solution) {
  const { F, fsum } = fctx;
  if (!fsum) return null;
  const nClasses = 3 ** k;
  const mCodes = choix.codes;
  const masses = new Float64Array(nClasses);
  let codeSecret = 0;
  for (const s of remaining) {
    const code = feedbackCode(mCodes, s.codes, k);
    masses[code] += (F.get(s.w) || 0);
    if (s.w === solution.w) codeSecret = code;
  }
  let maxM = 0;
  for (let c = 0; c < nClasses; c++) {
    const share = masses[c] / fsum;
    if (share > maxM) maxM = share;
  }
  const fSec = F.get(solution.w) || 0;
  let below = 0;
  for (const s of remaining) if ((F.get(s.w) || 0) < fSec) below++;
  return { maxM, postM: masses[codeSecret] / fsum, fPct: below / remaining.length };
}

function metriquesHumaines(choix, remaining, k, fctx, solution, opts) {
  const belief = construireCroyanceHumaine(remaining, fctx, opts.humanTopK ?? HUMAIN_DEFAUTS.topK);
  const nClasses = 3 ** k;
  const toutVert = nClasses - 1;
  const masses = new Float64Array(nClasses);
  const rankMass = new Float64Array(nClasses);
  const codes = new Int32Array(remaining.length);
  let secretIndex = -1, codeSecret = 0;
  for (let i = 0; i < remaining.length; i++) {
    const code = feedbackCode(choix.codes, remaining[i].codes, k);
    codes[i] = code;
    masses[code] += belief.h[i];
    rankMass[code] += belief.h[i] * belief.ranks[i];
    if (remaining[i].w === solution.w) { secretIndex = i; codeSecret = code; }
  }
  if (secretIndex < 0) return null;
  const loadWeight = opts.humanLoad ?? HUMAIN_DEFAUTS.load;
  const feedbackWeights = {
    yellow: opts.humanYellow ?? HUMAIN_DEFAUTS.yellow,
    distinctYellow: opts.humanDistinctYellow ?? HUMAIN_DEFAUTS.distinctYellow,
    gray: opts.humanGray ?? HUMAIN_DEFAUTS.gray,
    duplicate: opts.humanDuplicate ?? HUMAIN_DEFAUTS.duplicate,
  };
  const actual = analyseFeedback(choix.codes, codeSecret, k, feedbackWeights);
  const findBits = opts.findBits ?? 12;
  const f = x => x <= 1 ? 1 : 1 + Math.log2(x) / findBits;
  let expectedLoad = 0, quad = 0, cost = 1;
  for (let c = 0; c < nClasses; c++) {
    const h = masses[c];
    if (h <= 0 || c === toutVert) continue;
    const load = analyseFeedback(choix.codes, c, k, feedbackWeights).load;
    const factor = 1 + loadWeight * load;
    expectedLoad += h * load;
    quad += h * h * factor;
    cost += h * f(rankMass[c] / h) * factor;
  }
  let effectiveN = 0;
  if (masses[codeSecret] > 0) {
    let sumSq = 0;
    for (let i = 0; i < remaining.length; i++) {
      if (codes[i] !== codeSecret) continue;
      const p = belief.h[i] / masses[codeSecret];
      sumSq += p * p;
    }
    effectiveN = sumSq > 0 ? 1 / sumSq : 0;
  }
  const classMass = masses[codeSecret];
  return {
    humanMass: belief.h[secretIndex],
    humanRank: belief.ranks[secretIndex],
    humanTopK: belief.topK > 0 && belief.ranks[secretIndex] <= belief.topK ? 1 : 0,
    humanClassMass: classMass,
    humanClassRank: classMass > 0 ? rankMass[codeSecret] / classMass : belief.ranks[secretIndex],
    humanEffectiveN: effectiveN,
    yellow: actual.yellow,
    yellowLoad: actual.load,
    humanExpectedLoad: expectedLoad,
    humanQuad: quad,
    humanCost: cost,
  };
}

function percentile(times, p) {
  if (!times.length) return 0;
  const s = [...times].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

function statsTemps(d) {
  if (!d.length) return { moy: 0, med: 0, std: 0, p95: 0, max: 0 };
  const moy = d.reduce((a, b) => a + b, 0) / d.length;
  const varr = d.reduce((a, b) => a + (b - moy) * (b - moy), 0) / d.length;
  return { moy, med: percentile(d, 50), std: Math.sqrt(varr), p95: percentile(d, 95), max: percentile(d, 100) };
}

function resumeHumain(metriques) {
  const ms = metriques.filter(m => m.humanRank !== undefined);
  if (!ms.length) return null;
  const moy = key => ms.reduce((sum, m) => sum + (m[key] || 0), 0) / ms.length;
  return {
    n: ms.length,
    yellow: moy('yellow'),
    yellowLoad: moy('yellowLoad'),
    yellow3Plus: ms.filter(m => m.yellow >= 3).length / ms.length,
    humanExpectedLoad: moy('humanExpectedLoad'),
    humanMass: moy('humanMass'),
    humanRank: moy('humanRank'),
    humanTopK: moy('humanTopK'),
    humanClassMass: moy('humanClassMass'),
    humanClassRank: moy('humanClassRank'),
    humanEffectiveN: moy('humanEffectiveN'),
    humanQuad: moy('humanQuad'),
    humanCost: moy('humanCost'),
  };
}

// ==================== SIMULATION D'UNE PARTIE ====================

function simuler(itemSolution, pool, cand, k, pickFn, opts) {
  let remaining = cand && cand.length ? cand : pool;
  let dernierCode = null;
  const attempts = [];
  const decisions = [];
  const metriques = [];
  for (let t = 1; t <= MAX_ATTEMPTS; t++) {
    // fctx : F sur l'état AVANT le coup (calculé une fois par décision, servi
    // aux stratégies find ET aux métriques).
    const fctx = fMap(opts.fstat, remaining, k, { kc: opts.findKc, compMax: opts.findCompMax });
    const t0 = performance.now();
    const choix = pickFn({ pool, cand, remaining, attempts, attemptsLeft: MAX_ATTEMPTS - attempts.length, k, lettre: itemSolution.w[0], dernierCode, fctx, ...opts });
    decisions.push(performance.now() - t0);
    if (!choix) return { win: false, attempts: t, decisions, coups: attempts.map(a => a.w), metriques, raison: 'blocage' };
    const mf = metriquesFind(choix, remaining, k, fctx, itemSolution);
    const mh = opts.humanMetrics ? metriquesHumaines(choix, remaining, k, fctx, itemSolution, opts) : null;
    metriques.push({ t, ...metriquesPartition(choix, remaining, k, opts.poids), ...(mf || {}), ...(mh || {}) });
    if (choix.w === itemSolution.w) {
      metriques[metriques.length - 1].postN = 0;
      return { win: true, attempts: t, decisions, coups: attempts.map(a => a.w), metriques, raison: null };
    }
    const code = feedbackCode(choix.codes, itemSolution.codes, k);
    attempts.push({ w: choix.w, codes: choix.codes, code });
    remaining = filtre(remaining, choix, code, k);
    if (!remaining.length) {
      remaining = pool;
      for (const a of attempts) remaining = filtre(remaining, a, a.code, k);
    }
    metriques[metriques.length - 1].postN = remaining.length;
    dernierCode = code;
    if (!remaining.length) return { win: false, attempts: t, decisions, coups: attempts.map(a => a.w), metriques, raison: 'hors_liste' };
  }
  return { win: false, attempts: MAX_ATTEMPTS, decisions, coups: attempts.map(a => a.w), metriques, raison: 'echec' };
}

// ==================== BATCH ====================

async function main() {
  const args = parseArgs(process.argv);
  const chemin = cheminListe(args.list);
  const mots = chargerMots(chemin);
  const jouables = mots.filter(m => m.w.length >= (args.k || 5) && m.w.length <= 9);
  console.error(`Guesses : ${chemin} (${mots.length} mots, ${jouables.length} jouables)`);

  const cheminSol = cheminListe(args.solList);
  let candList = jouables;
  if (cheminSol) {
    const solMots = new Set(chargerMots(cheminSol).map(m => m.w));
    candList = jouables.filter(m => solMots.has(m.w));
    console.error(`Candidats solutions : ${candList.length}`);
  }

  let solutions;
  if (args.solutions) {
    const dict = new Map(jouables.map(m => [m.w, m]));
    const bruts = fs.readFileSync(args.solutions, 'utf8').split(/\r?\n/).map(w => w.trim().toLowerCase()).filter(Boolean);
    const uniques = [...new Set(bruts)];
    solutions = uniques.filter((_, i) => i % args.stride === 0).map(w => dict.get(w)).filter(Boolean);
    console.error(`Solutions rejouées : ${solutions.length}/${uniques.length} (stride ${args.stride})`);
  } else {
    let candidates = candList;
    if (args.k) candidates = candidates.filter(m => m.w.length === args.k);
    if (args.letter) candidates = candidates.filter(m => m.w[0] === args.letter);
    let s = args.seed >>> 0;
    const rng = () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    solutions = [];
    for (let i = 0; i < args.n; i++) solutions.push(candidates[Math.floor(rng() * candidates.length)]);
  }
  if (!solutions.length) { console.error('Aucune solution à jouer.'); process.exit(1); }

  const pools = new Map(), cands = new Map();
  const kmin = Math.min(5, args.k || 5);
  for (const m of mots) {
    if (m.w.length < kmin || m.w.length > 9) continue;
    const cle = `${m.w.length}${m.w[0]}`;
    if (!pools.has(cle)) pools.set(cle, []);
    pools.get(cle).push(m);
  }
  for (const m of candList) {
    const cle = `${m.w.length}${m.w[0]}`;
    if (!cands.has(cle)) cands.set(cle, []);
    cands.get(cle).push(m);
  }

  // Modèle de trouvabilité : counts + trigrammes + dictionnaire des radicaux.
  const tModel0 = performance.now();
  const counts = chargerCounts();
  if (!counts) { console.error('fr_freq_complet.txt absent — F indisponible.'); process.exit(1); }
  const { tri, total } = construireTrigrammes(counts);
  const dict = new Set(mots.map(m => m.w));
  console.error(`Modèle F : ${counts.size} counts, ${tri.size} trigrammes (${((performance.now() - tModel0) / 1000).toFixed(1)}s)`);
  // fstat par pool (k, lettre) de candidats — construit paresseusement.
  const fstatCache = new Map();
  const fstatDe = (cle, candPool) => {
    let f = fstatCache.get(cle);
    if (!f) {
      const base = candPool && candPool.length ? candPool : (pools.get(cle) || []);
      f = construireF(base, { ctx: { tri, total, counts, dict }, af: args.findAf, aw: args.findAw, prod: args.findProd });
      fstatCache.set(cle, f);
    }
    return f;
  };

  TABLE_OUVREURS = chargerOuvreurs(args.openers);
  if (TABLE_OUVREURS) console.error(`Ouvreurs précalculés : ${Object.keys(TABLE_OUVREURS).length} (k,lettre)`);

  const freq = args.freq ? chargerFreq() : null;
  if (freq) console.error(`Fréquences (départage) : ${freq.size} mots`);
  FREQ_BIAS = args.freqBias;
  BIAS_OPEN = args.biasOpen;
  BIAS_MID = args.biasMid;

  const findBits = args.findBits ?? args.bits;
  const algoNoms = args.algos.split(',').map(s => s.trim()).filter(Boolean);
  const inconnus = algoNoms.filter(a => !STRATEGIES[a]);
  if (inconnus.length) { console.error(`Stratégie(s) inconnue(s) : ${inconnus.join(', ')}`); process.exit(1); }

  // Tables d'ouvreurs TROUVABILITÉ : une par stratégie (cfg.openersFile).
  const tablesAlgo = new Map();
  for (const a of algoNoms) {
    const f = STRATEGIES[a].cfg && STRATEGIES[a].cfg.openersFile;
    if (!f) continue;
    // --tables-dir : répertoire de tables de rechange (sweeps d'hyperparamètres
    // — chaque config a SES tables, sans toucher à data/).
    const chemin = args.tablesDir ? path.join(RACINE, args.tablesDir, path.basename(f)) : path.resolve(RACINE, f);
    if (!fs.existsSync(chemin)) { console.error(`⚠️ Table absente : ${chemin} — ${a} retombera sur le live aux coups 1-2`); continue; }
    tablesAlgo.set(a, JSON.parse(fs.readFileSync(chemin, 'utf8')));
    console.error(`Table ${a} : ${path.basename(chemin)}`);
  }

  const baseCfg = { priorAlpha: args.priorAlpha, priorMix: args.priorMix, countsMap: counts, findBits, findFreqBeta: args.findFreqBeta, findTieW: args.findTieW, ply2FirstOnly: args.ply2FirstOnly, humanTopK: args.humanTopK, humanLoad: args.humanLoad, humanGuess: args.humanGuess, humanYellow: args.humanYellow, humanDistinctYellow: args.humanDistinctYellow, humanGray: args.humanGray, humanDuplicate: args.humanDuplicate };
  const optsCommuns = { maxPairs: args.maxPairs, bits: args.bits, freq, findKc: args.findKc, findCompMax: args.findCompMax, tablesAlgo, humanTopK: args.humanTopK, humanLoad: args.humanLoad, humanGuess: args.humanGuess, humanYellow: args.humanYellow, humanDistinctYellow: args.humanDistinctYellow, humanGray: args.humanGray, humanDuplicate: args.humanDuplicate, humanMetrics: args.humanMetrics, findBits, countsMap: counts };

  const resultats = {};
  for (const algo of algoNoms) resultats[algo] = { parties: [], decisionsMs: [], ouvreurs: new Map() };

  const tGlobal0 = performance.now();
  for (const algo of algoNoms) {
    const pickFn = STRATEGIES[algo].pick;
    const algoCfg = { ...baseCfg, ...(STRATEGIES[algo].cfg || {}) };
    const r = resultats[algo];
    const optsAlgo = { ...optsCommuns, algoCfg, table: tablesAlgo.get(algo) || null };
    if (args.warmup > 0) {
      for (const sol of solutions.slice(0, Math.min(args.warmup, solutions.length))) {
        const cle = `${sol.w.length}${sol.w[0]}`;
        simuler(sol, pools.get(cle), cands.get(cle), sol.w.length, pickFn, { ...optsAlgo, fstat: fstatDe(cle, cands.get(cle)) });
      }
    }
    const t0 = performance.now();
    for (const sol of solutions) {
      const cle = `${sol.w.length}${sol.w[0]}`;
      const partie = simuler(sol, pools.get(cle), cands.get(cle), sol.w.length, pickFn, { ...optsAlgo, fstat: fstatDe(cle, cands.get(cle)) });
      r.parties.push(partie);
      r.decisionsMs.push(...partie.decisions);
      if (partie.coups.length) r.ouvreurs.set(partie.coups[0], (r.ouvreurs.get(partie.coups[0]) || 0) + 1);
      if (args.trace && !partie.win) {
        console.error(`❌ ${algo} : ${sol.w} (${sol.w.length}${sol.w[0]}) — ${partie.raison} — coups: ${partie.coups.join(', ')}`);
      }
    }
    r.tempsTotalMs = performance.now() - t0;
  }
  const tGlobal = performance.now() - tGlobal0;

  const rapport = { parametres: { ...args, findBits }, nbSolutions: solutions.length, resultats: {} };
  console.log(`\n${solutions.length} mots à résoudre — critères trouvabilité vs références\n`);
  const lignesTableau = [];
  for (const algo of algoNoms) {
    const parties = resultats[algo].parties;
    const wins = parties.filter(p => p.win);
    const avgWin = wins.length ? wins.reduce((a, p) => a + p.attempts, 0) / wins.length : 0;
    const avgTous = parties.reduce((a, p) => a + (p.win ? p.attempts : MAX_ATTEMPTS + 1), 0) / parties.length;
    const hist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, perdu: 0 };
    for (const p of parties) {
      if (p.win) hist[p.attempts]++;
      else hist.perdu++;
    }
    const d = resultats[algo].decisionsMs;
    const st = statsTemps(d);
    rapport.resultats[algo] = {
      parties: parties.length,
      victoires: wins.length,
      coupsMoyensGagnants: avgWin,
      coupsMoyensTous: avgTous,
      histogramme: hist,
      decisions: { ...st, totalMs: resultats[algo].tempsTotalMs },
      ...(args.humanMetrics ? { humain: resumeHumain(parties.flatMap(p => p.metriques)) } : {}),
      // Détail par partie (comparaisons appariées entre algorithmes — les
      // simulations sont déterministes, l'appariement par index est exact).
      partiesDetail: parties.map(p => ({ win: p.win, n: p.attempts, ...(args.humanMetrics ? { humain: resumeHumain(p.metriques) } : {}) })),
    };
    lignesTableau.push({
      algo,
      vict: `${wins.length}/${parties.length}`,
      cg: avgWin.toFixed(3),
      ct: avgTous.toFixed(3),
      h1: String(hist[1]),
      h2: String(hist[1] + hist[2]),
      h3: String(hist[1] + hist[2] + hist[3]),
      perdus: String(hist.perdu),
      moy: st.moy.toFixed(2),
      med: st.med.toFixed(3),
      p95: st.p95.toFixed(1),
      max: st.max.toFixed(0),
    });
  }
  const entetes = ['algo', 'victoires', 'coups.g', 'coups.tous', '1coup', '≤2', '≤3', 'perdus', 'moy', 'méd', 'p95', 'max'];
  const cles = ['algo', 'vict', 'cg', 'ct', 'h1', 'h2', 'h3', 'perdus', 'moy', 'med', 'p95', 'max'];
  const droites = new Set(cles.slice(1));
  const largeur = {};
  cles.forEach((c, i) => { largeur[c] = Math.max(entetes[i].length, ...lignesTableau.map(l => l[c].length)); });
  const fmt = (txt, c) => droites.has(c) ? String(txt).padStart(largeur[c]) : String(txt).padEnd(largeur[c]);
  console.log(cles.map((c, i) => fmt(entetes[i], c)).join('  '));
  console.log(cles.map(c => '-'.repeat(largeur[c])).join('  '));
  for (const l of lignesTableau) console.log(cles.map(c => fmt(l[c], c)).join('  '));

  // Ouvreurs joués (top 5 par algorithme).
  console.log('\nOuvreurs joués (top 5) :');
  for (const algo of algoNoms) {
    const top = [...resultats[algo].ouvreurs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    console.log(`  ${algo.padEnd(14)} ${top.map(([w, n]) => `${w} (${n})`).join(' · ')}`);
  }

  // Perspective trouvabilité : après chaque coup, quelle part de la masse F
  // reste-t-elle à faire venir, et où se concentre-t-elle ?
  const parCoup = {};
  for (const algo of algoNoms) {
    const acc = {};
    for (const p of resultats[algo].parties) {
      for (const m of p.metriques || []) {
        if (m.maxM === undefined) continue;
        (acc[m.t] = acc[m.t] || []).push(m);
      }
    }
    parCoup[algo] = acc;
  }
  const lignesM = [];
  for (const algo of algoNoms) {
    for (const t of Object.keys(parCoup[algo]).map(Number).sort((a, b) => a - b)) {
      if (t > 3) continue;
      const arr = parCoup[algo][t];
      const n = arr.length;
      const moy = f => arr.reduce((a, x) => a + (x[f] || 0), 0) / n;
      lignesM.push({
        algo, coup: t, n: String(n),
        maxM: moy('maxM').toFixed(3),
        maxMp90: percentile(arr.map(x => x.maxM || 0), 90).toFixed(3),
        postM: moy('postM').toFixed(3),
        fPct: moy('fPct').toFixed(3),
      });
    }
  }
  if (lignesM.length) {
    console.log('\nPerspective trouvabilité (maxM = part de la masse F dans la pire classe ; postM = part de masse F restante après le coup ; fPct = percentile de trouvabilité du secret) :');
    const entetesM = ['algo', 'coup', 'n', 'maxM', 'maxM p90', 'postM', 'fPct'];
    const clesM = ['algo', 'coup', 'n', 'maxM', 'maxMp90', 'postM', 'fPct'];
    const droitesM = new Set(clesM.slice(1));
    const largeurM = {};
    clesM.forEach((c, i) => { largeurM[c] = Math.max(entetesM[i].length, ...lignesM.map(l => String(l[c]).length)); });
    const fmtM = (txt, c) => droitesM.has(c) ? String(txt).padStart(largeurM[c]) : String(txt).padEnd(largeurM[c]);
    console.log(clesM.map((c, i) => fmtM(entetesM[i], c)).join('  '));
    console.log(clesM.map(c => '-'.repeat(largeurM[c])).join('  '));
    for (const l of lignesM) console.log(clesM.map(c => fmtM(l[c], c)).join('  '));
  }

  if (args.humanMetrics) {
    const rows = [];
    for (const algo of algoNoms) {
      const byCoup = new Map();
      for (const p of resultats[algo].parties) {
        for (const m of p.metriques) {
          if (m.humanRank === undefined || m.t > 3) continue;
          if (!byCoup.has(m.t)) byCoup.set(m.t, []);
          byCoup.get(m.t).push(m);
        }
      }
      for (const [coup, ms] of [...byCoup.entries()].sort((a, b) => a[0] - b[0])) {
        const moy = key => ms.reduce((sum, m) => sum + (m[key] || 0), 0) / ms.length;
        rows.push({
          algo, coup, n: ms.length,
          jaunes: +moy('yellow').toFixed(3),
          charge: +moy('yellowLoad').toFixed(3),
          chargeAtt: +moy('humanExpectedLoad').toFixed(3),
          rang: +moy('humanRank').toFixed(2),
          topK: +moy('humanTopK').toFixed(3),
          masse: +moy('humanClassMass').toFixed(3),
          effN: +moy('humanEffectiveN').toFixed(2),
        });
      }
    }
    if (rows.length) {
      console.log('\nPerspective humaine (moyennes par coup) :');
      console.table(rows);
    }
  }

  // Comparaisons appariées : chaque critère find contre chaque référence.
  const refs = algoNoms.filter(a => !a.includes('find') && !a.includes('human'));
  const finds = algoNoms.filter(a => a.includes('find') || a.includes('human'));
  if (refs.length && finds.length) {
    console.log('\nComparaisons appariées (Δ = Σ coups, signe + = le critère find coûte plus cher) :');
    for (const f of finds) {
      for (const r of refs) {
        const A = resultats[f].parties, B = resultats[r].parties;
        let mieux = 0, pire = 0, delta = 0;
        for (let i = 0; i < Math.min(A.length, B.length); i++) {
          const a = A[i].win ? A[i].attempts : MAX_ATTEMPTS + 1;
          const b = B[i].win ? B[i].attempts : MAX_ATTEMPTS + 1;
          if (a < b) mieux++; else if (a > b) pire++;
          delta += a - b;
        }
        console.log(`  ${f.padEnd(12)} vs ${r.padEnd(14)} mieux ${String(mieux).padStart(4)} / pire ${String(pire).padStart(4)} · Δ ${delta >= 0 ? '+' : ''}${delta} coups`);
      }
    }
  }

  console.log(`\nTemps total du banc : ${(tGlobal / 1000).toFixed(1)}s`);
  if (args.out) {
    fs.writeFileSync(args.out, JSON.stringify(rapport, null, 2));
    console.error(`Rapport JSON : ${args.out}`);
  }
}

main();
