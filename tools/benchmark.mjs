#!/usr/bin/env node
// Banc d'essai Tusmo : simule des parties complètes (rétrospectivement, feedback
// oracle = même calcul que le serveur) pour comparer des stratégies de choix de
// mot, en qualité (taux de réussite, nombre de coups) et en vitesse (temps de décision).
//
// Modélisation : les GUESSES sont tirés du dictionnaire complet (--list), les
// CANDIDATS-SOLUTIONS d'une liste restreinte aux formes non finies non ambiguës
// (--sol-list, cf. tools/filtrer_conjugaisons.py), avec repli sur le dictionnaire
// complet lorsque le filtrage ne laisse aucun candidat.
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
//                                  eatt, openers1-eatt, quad1-eatt, quad-eatt
//   --k N --letter X               restreint à une longueur / lettre de départ
//   --max-pairs N                  budget |W|×|S| par décision (défaut 3 000 000)
//   --bits N                       bits d'information supposés par coup pour le
//                                  critère eatt (défaut 8)
//   --no-freq                      désactive le départage par fréquence
//   --freq-bias X                  biais de fréquence FIXE (défaut : dynamique)
//   --bias-open X --bias-mid Y     programme dynamique personnalisé (coup 1 / coups 2+)
//   --prior-alpha X                force du prior bayésien de fréquence (eatt-prior)
//   --warmup N                     parties d'échauffement non chronométrées par algo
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
  const args = { list: 'coeur', solList: null, n: 200, algos: 'current,eatt,openers1-eatt', seed: 42, maxPairs: 3000000, k: null, letter: null, solutions: null, out: null, bits: 12, freq: true, trace: false, freqBias: null, biasOpen: 0.01, biasMid: 0.1, biasSched: null, biasEnd: null, priorAlpha: 0.5, priorMix: 0.5, priorMode: 'rank', openers: null, warmup: 15 };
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
    else if (flag === '--freq-file') args.freqFile = argv[++i]; // data/fr_freq_complet.txt par défaut
    else if (flag === '--freq-bias') args.freqBias = parseFloat(argv[++i]); // null = programme dynamique
    else if (flag === '--bias-open') args.biasOpen = parseFloat(argv[++i]);
    else if (flag === '--bias-mid') args.biasMid = parseFloat(argv[++i]);
    else if (flag === '--bias-sched') args.biasSched = argv[++i]; // "b1,b2,b3,b4,b5,b6" par coup
    else if (flag === '--bias-end') args.biasEnd = argv[++i];     // "B:N" — biais B quand restants <= N
    else if (flag === '--prior-alpha') args.priorAlpha = parseFloat(argv[++i]);
    else if (flag === '--prior-mix') args.priorMix = parseFloat(argv[++i]); // λ du prior probabiliste (0 = uniforme)
    else if (flag === '--prior-mode') args.priorMode = argv[++i]; // 'rank' (défaut) | 'counts' — cf. tools/fit_prior.py
    else if (flag === '--openers') args.openers = argv[++i]; // table d'ouvreurs alternative (défaut data/ouvreurs.json)
    else if (flag === '--warmup') args.warmup = parseInt(argv[++i], 10);
    else if (flag === '--limit') args.limit = parseInt(argv[++i], 10); // sous-ensemble du fichier --solutions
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

function chargerFreq(actif, fichier) {
  if (!actif) return null;
  const chemin = fichier ? path.resolve(RACINE, fichier) : path.join(RACINE, 'data', 'fr_freq_complet.txt');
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
  if (remaining.length === 1) return remaining[0];
  const W = prefiltrer(pool, remaining, k, maxPairs);
  const nClasses = 3 ** k;
  const classes = new Int32Array(nClasses);
  const candidats = new Set(remaining.map(x => x.w));
  const tie = departageFreq(freq);
  let best = null, bestScore = -Infinity;
  for (const m of W) {
    // Bonus candidat 0.03 > zone d'égalité 0.02 : à entropie égale, un candidat
    // gagne toujours (sinon le départage peut retenir un mot hors candidats —
    // et à N faible tous les H valent 0 → boucle sur un mot non-candidat).
    const H = entropie(m, remaining, k, classes) + (candidats.has(m.w) ? 0.03 : 0);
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
// Biais de fréquence : null = programme dynamique (biasOpen à l'ouverture,
// biasMid à partir du coup 2) ; --freq-bias X fixe une valeur.
let FREQ_BIAS = null;
let BIAS_OPEN = 0.01;
let BIAS_MID = 0.1;
let BIAS_SCHED = null; // programme par coup : [b1..b6] (coup 1 = ouverture)
let BIAS_END = null;   // boost fin de partie : { b, n } — biais b quand |restants| <= n

function biaisDeFreq(attemptsLeft, nbRemaining) {
  const coup = MAX_ATTEMPTS - attemptsLeft;
  let b;
  if (BIAS_SCHED) b = BIAS_SCHED[Math.min(coup, BIAS_SCHED.length - 1)];
  else if (FREQ_BIAS !== null) b = FREQ_BIAS;
  else b = coup <= 0 ? BIAS_OPEN : BIAS_MID;
  if (BIAS_END && nbRemaining !== undefined && nbRemaining <= BIAS_END.n) b = BIAS_END.b;
  return b;
}

// Prior bayésien de fréquence : poids d'une solution de rang r (1 = la plus
// fréquente). w ∝ 1 / (r ^ alpha) — alpha = 0 → uniforme (eatt classique) ;
// alpha = 1 → Zipf pur. Mots absents de la liste : rang de substitution.
const RANG_INCONNU = 60000;

// Poids du prior : mode 'rank' (1/rang^α — écrase l'information, deux mots
// voisins en rang peuvent avoir des counts très différents) ou 'counts'
// (count BRUT^α — le fit MLE sur 2139 tirages réels donne α≈0.3, λ≈0.94 et
// bat le modèle rang de 688 nats, cf. tools/fit_prior.py).
function poidsPrior(freq, mot, alpha, mode) {
  if (!freq) return 1;
  if (mode === 'counts') {
    const c = freq.get(mot) ?? 0;
    return Math.pow(c, alpha); // c = 0 → poids nul (le mix uniforme couvre)
  }
  const r = freq.get(mot) ?? RANG_INCONNU;
  return 1 / Math.pow(r, alpha);
}

// Map mot → count brut (fr_freq_complet.txt « mot count »).
function chargerCounts() {
  const chemin = path.join(RACINE, 'data', 'fr_freq_complet.txt');
  if (!fs.existsSync(chemin)) return null;
  const counts = new Map();
  fs.readFileSync(chemin, 'utf8').split(/\r?\n/).forEach(ligne => {
    const p = ligne.split(' ');
    if (p.length >= 2 && p[0] && !counts.has(p[0])) {
      const c = parseFloat(p[1]);
      if (!Number.isNaN(c)) counts.set(p[0], c);
    }
  });
  return counts;
}

function eattWord(pool, remaining, k, maxPairs, bits, freq, attemptsLeft = 99, cfg = {}) {
  if (!remaining.length) return null;
  const garantie = cfg.guarantee !== false;
  const candBonus = cfg.candBonus !== false;
  const priorAlpha = cfg.prior ? cfg.priorAlpha : 0;
  // ---- Mode probabiliste (eatt-proba) ----
  // Remplace la proba uniforme 1/N par un prior π (mélange uniforme + Zipf de
  // fréquence) : dans chaque classe de feedback on accumule la MASSE P_c = Σ π_s
  // et la somme Q_c = Σ π_s·log2(π_s), d'où l'entropie du prior DANS la classe
  // H_c = log2(P_c) − Q_c/P_c et un coût de résolution 1 + H_c/bits (au lieu de
  // 1 + log2(N_c)/bits). Cas uniforme : H_c = log2(N_c) → formule identique à
  // l'eatt classique (le mode est un sur-ensemble strict). Compteurs BRUTS
  // conservés pour maxLose/garantie (sémantique pire-cas des 6 essais).
  //   priorMix = λ ∈ [0,1] : π_s = (1−λ)/N + λ·w_s/Σw — 0 redonne l'uniforme.
  const priorMix = cfg.priorProba ? (cfg.priorMix ?? 1) : 0;
  const alphaProba = cfg.priorProba ? (cfg.priorAlpha ?? 1) : 0;
  const modeProba = cfg.priorMode === 'counts' ? 'counts' : 'rank';
  const mapProba = modeProba === 'counts' && cfg.countsMap ? cfg.countsMap : freq;
  const useProba = cfg.priorProba && mapProba && priorMix > 0;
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
  const biais = biaisDeFreq(attemptsLeft, N);
  let rangBest = Infinity;
  if (freq && biais > 0) {
    for (const s of remaining) {
      const r = freq.get(s.w);
      if (r !== undefined && r < rangBest) rangBest = r;
    }
  }
  // Prior bayésien : poids par solution, somme totale pour normaliser.
  let sommePoids = 0;
  let poidsGuess = null;
  if (priorAlpha > 0) {
    poidsGuess = new Map();
    for (const s of remaining) {
      const w = poidsPrior(freq, s.w, priorAlpha);
      poidsGuess.set(s.w, w);
      sommePoids += w;
    }
  }
  let best = null, bestE = Infinity, bestRank = Infinity;
  let bestSafe = null, bestSafeE = Infinity, bestSafeRank = Infinity;
  // Fallback anti-impasse : si AUCUN mot ne garantit maxLose ≤ coups restants,
  // jouer le mot qui MINIMISE le pire cas (meilleur scindeur), pas celui qui
  // minimise E. Cas typique : grappes de quasi-doublons (derade/derage/derape/
  // derate/deraye) où le meilleur E est un candidat de la grappe qui laisse
  // une classe de N-1 → défaite évitable.
  let bestScindeur = null, bestScindeurLose = Infinity, bestScindeurE = Infinity, bestScindeurRank = Infinity;
  // Tampons réutilisés entre guesses (zéro allocation dans la boucle chaude).
  const probaP = new Float64Array(nClasses);
  const probaQ = new Float64Array(nClasses);
  // Précalcul par mise à jour de remaining : π_s et a_s = π_s·log2(π_s), indexés
  // par position (évite les Map.get dans la boucle chaude |W'|×|S|). piMot sert
  // au bonus de victoire immédiate −π_m.
  let pi = null, aPi = null, piMot = null;
  if (useProba) {
    let somme = 0;
    for (const s of remaining) somme += poidsPrior(mapProba, s.w, alphaProba, modeProba);
    if (somme <= 0) {
      pi = null; // map inexploitable → repli silencieux sur l'uniforme
    } else {
      pi = new Float64Array(remaining.length);
      aPi = new Float64Array(remaining.length);
      piMot = new Map();
      for (let i = 0; i < remaining.length; i++) {
        const w = poidsPrior(mapProba, remaining[i].w, alphaProba, modeProba);
        const p = (1 - priorMix) / N + priorMix * (w / somme);
        pi[i] = p;
        aPi[i] = p > 0 ? p * Math.log2(p) : 0;
        piMot.set(remaining[i].w, p);
      }
    }
  }
  const EPS = 0.01;
  for (const m of W) {
    classes.fill(0);
    const mCodes = m.codes;
    let E = 1;
    let maxLose = 0;
    if (pi) {
      // UNE seule passe : comptage des classes + accumulation P_c/Q_c.
      const P = probaP, Q = probaQ;
      P.fill(0); Q.fill(0);
      for (let i = 0; i < remaining.length; i++) {
        const code = feedbackCode(mCodes, remaining[i].codes, k);
        classes[code]++;
        P[code] += pi[i];
        Q[code] += aPi[i];
      }
      for (let c = 0; c < nClasses; c++) {
        const cnt = classes[c];
        if (!cnt) continue;
        const Pc = P[c];
        const Hc = Math.log2(Pc) - Q[c] / Pc; // entropie du prior dans la classe
        E += Pc * (1 + Hc / bits);
        if (c !== toutVert && cnt > maxLose) maxLose = cnt;
      }
      // Bonus victoire immédiate pondéré par le prior : −π_m (au lieu de −1/N).
      if (candBonus) E -= piMot.get(m.w) ?? 0;
    } else {
      for (const s of remaining) classes[feedbackCode(mCodes, s.codes, k)]++;
      if (priorAlpha > 0) {
        // E pondéré : les tailles effectives de classes et la proba de victoire
        // sont pondérées par le prior ; maxLose reste en effectif BRUT (pire cas
        // réel) pour ne jamais casser la garantie de victoire.
        // NB : classes est DÉJÀ compté par la boucle ci-dessus — pas de recomptage
        // (l'ancien code recomptait → maxLose doublé → garantie faussement stricte).
        const poidsClasse = new Float64Array(nClasses);
        for (const s of remaining) {
          poidsClasse[feedbackCode(mCodes, s.codes, k)] += poidsGuess.get(s.w);
        }
        for (let c = 0; c < nClasses; c++) {
          const cnt = classes[c];
          if (!cnt) continue;
          const effN = poidsClasse[c] * (N / sommePoids); // taille effective
          E += (poidsClasse[c] / sommePoids) * f(effN);
          if (c !== toutVert && cnt > maxLose) maxLose = cnt;
        }
        if (candidats.has(m.w)) E -= poidsGuess.get(m.w) / sommePoids;
      } else {
        for (let c = 0; c < nClasses; c++) {
          const cnt = classes[c];
          if (!cnt) continue;
          E += (cnt * invN) * f(cnt);
          if (c !== toutVert && cnt > maxLose) maxLose = cnt;
        }
        if (candBonus && candidats.has(m.w)) E -= invN;
      }
    }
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

// Critère quadratique : minimiser Σ_c N_c² sur les classes de feedback HORS
// victoire (gagner est gratuit, aucune classe à résoudre derrière). Normalisé,
// Σ (N_c/N)² = 2^(−H₂) : minimiser la somme quadratique = maximiser l'entropie
// de Rényi d'ordre 2 (probabilité de collision). Motivation « perspective
// humaine » : borner la taille du pire sous-espace résiduel plutôt que
// l'espérance de coups — un humain ne connait pas la liste des candidats et
// doit savoir re-résoudre à la main chaque classe laissée ouverte. Mêmes
// étages de sécurité que eatt (bestSafe, scindeur anti-impasse), seul le
// critère de rangement change.
// Variante probabiliste du critère quadratique : au lieu des EFFECTIFS, on
// somme les MASSES DE PROBABILITÉ π_s des solutions de chaque classe (prior de
// fréquence, cf. eattWord mode priorProba et tools/fit_prior.py) et on
// minimise Σ_c P_c², P_c = Σ_{s∈c} π_s. Même sémantique « pire sous-espace »
// mais vu par la loi de tirage : une classe pleine de mots rares pesera peu.
// maxLose reste en effectif BRUT (sémantique pire-cas de la garantie).
// PAS de bonus candidat −π_m / −1/N ici (contrairement à eattWord) : sur
// l'échelle du critère quadratique (~0.005–0.01 à l'ouverture) ce bonus est
// 10–100× plus grand qu'en eatt et écrase le critère (l'ouvreur dégénère en
// « candidat le plus fréquent avec découpe correcte »). Le retrait de la
// classe de victoire suffit à récompenser les candidats probables : deviner x
// retire π_x de la somme, et l'étage bestSafe garantit de finir sur un
// candidat quand restants ≤ coups disponibles.
function quadWord(pool, remaining, k, maxPairs, freq, attemptsLeft = 99, cfg = {}) {
  if (!remaining.length) return null;
  const garantie = cfg.guarantee !== false;
  const priorMix = cfg.priorProba ? (cfg.priorMix ?? 1) : 0;
  const alphaProba = cfg.priorProba ? (cfg.priorAlpha ?? 1) : 0;
  const modeProba = cfg.priorMode === 'counts' ? 'counts' : 'rank';
  const mapProba = modeProba === 'counts' && cfg.countsMap ? cfg.countsMap : freq;
  const useProba = cfg.priorProba && mapProba && priorMix > 0;
  const W = prefiltrer(pool, remaining, k, maxPairs);
  const nClasses = 3 ** k;
  const classes = new Int32Array(nClasses);
  const toutVert = nClasses - 1;
  const N = remaining.length;
  const invN2 = 1 / (N * N);
  const biais = biaisDeFreq(attemptsLeft, N);
  let rangBest = Infinity;
  if (freq && biais > 0) {
    for (const s of remaining) {
      const r = freq.get(s.w);
      if (r !== undefined && r < rangBest) rangBest = r;
    }
  }
  // NB de conception : contrairement à eattWord, le critère quadratique est
  // ici le critère PRIMAIRE dès l'ouverture. eattWord retombe sur son étage
  // scindeur (min-max) quand aucun mot ne garantit maxLose ≤ coups restants
  // − 1 — ce qui est TOUJOURS le cas à l'ouverture (N ≈ 3 000 ≫ 6) : un
  // eatt live y joue en réalité le scindeur min-max. Ici on ne garde du
  // scindeur qu'un garde-fou anti-blocage (le meilleur quad ne découpe
  // RIEN — grappe de quasi-doublons), sinon le meilleur quad gagne.
  let best = null, bestS = Infinity, bestRank = Infinity, bestLose = 0;
  let bestSafe = null, bestSafeS = Infinity, bestSafeRank = Infinity;
  let bestScindeur = null, bestScindeurLose = Infinity, bestScindeurS = Infinity, bestScindeurRank = Infinity;
  // Tampon réutilisé entre guesses (zéro allocation dans la boucle chaude).
  const probaP = new Float64Array(nClasses);
  // Précalcul par mise à jour de remaining : π_s indexé par position.
  let pi = null;
  if (useProba) {
    let somme = 0;
    for (const s of remaining) somme += poidsPrior(mapProba, s.w, alphaProba, modeProba);
    if (somme > 0) {
      pi = new Float64Array(remaining.length);
      for (let i = 0; i < remaining.length; i++) {
        const w = poidsPrior(mapProba, remaining[i].w, alphaProba, modeProba);
        pi[i] = (1 - priorMix) / N + priorMix * (w / somme);
      }
    }
  }
  // Bande de quasi-égalité RELATIVE (0.5 % du meilleur score courant) : les
  // scores quad vivent sur des échelles bien plus petites que E de eatt
  // (Σ (Nc/N)² ≈ 0.005–0.01 à l'ouverture, Σ Pc² de même), une bande absolue
  // y noierait le critère sous le départage fréquence. 0.5 % calque la bande
  // relative de eatt (EPS 0.01 sur E ≈ 2.7 à l'ouverture).
  const EPSREL = 0.005;
  const epsDe = s => Math.max(1e-12, EPSREL * Math.abs(s));
  for (const m of W) {
    classes.fill(0);
    const mCodes = m.codes;
    let S, maxLose = 0;
    if (pi) {
      const P = probaP;
      P.fill(0);
      for (let i = 0; i < remaining.length; i++) {
        const code = feedbackCode(mCodes, remaining[i].codes, k);
        classes[code]++;
        P[code] += pi[i];
      }
      S = 0;
      for (let c = 0; c < nClasses; c++) {
        const cnt = classes[c];
        if (!cnt || c === toutVert) continue;
        S += P[c] * P[c];
        if (cnt > maxLose) maxLose = cnt;
      }
    } else {
      for (const s of remaining) classes[feedbackCode(mCodes, s.codes, k)]++;
      let Q = 0;
      for (let c = 0; c < nClasses; c++) {
        const cnt = classes[c];
        if (!cnt || c === toutVert) continue;
        Q += cnt * cnt;
        if (cnt > maxLose) maxLose = cnt;
      }
      S = Q * invN2;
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

// Ouvreurs précalculés (tools/openers.mjs) : le 1er et 2e mot sont des
// surrogatesmaximisant l'information conjointe, coût de décision nul.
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

const STRATEGIES = {
  'quad1-proba': {
    // Coup 1 : critère quadratique sur les MASSES DE PROBABILITÉ (prior de
    // fréquence). Coups 2+ : eatt probabiliste live (l'algorithme de base de
    // la famille proba, cf. eatt-proba / openers1-proba).
    cfg: { priorProba: true },
    pick: ({ pool, remaining, attempts, attemptsLeft, k, maxPairs, bits, freq, algoCfg, priorAlpha, priorMix, priorMode, countsMap }) => {
      const cfgP = { ...algoCfg, priorAlpha, priorMix, priorMode, countsMap };
      if (attempts.length === 0) return quadGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, cfgP);
      return eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, cfgP);
    },
  },
  'quad-proba': {
    // Critère quadratique probabiliste à CHAQUE coup.
    cfg: { priorProba: true },
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, freq, algoCfg, priorAlpha, priorMix, priorMode, countsMap }) =>
      quadGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, { ...algoCfg, priorAlpha, priorMix, priorMode, countsMap }),
  },
  'minmax1-eatt': {
    // Coup 1 : scindeur min-max exact (l'étage vers lequel eattWord live
    // retombe à l'ouverture) — isole ce que valait l'« opener » mesuré avant
    // la correction des étages de quadWord. Coups 2+ : eatt live.
    cfg: {},
    pick: ({ pool, remaining, attempts, attemptsLeft, k, maxPairs, bits, freq, algoCfg }) => {
      if (attempts.length === 0) {
        if (remaining.length === 1) return remaining[0];
        return exactMinimax(prefiltrer(pool, remaining, k, maxPairs), remaining, k) || heuristicWord(pool, remaining, k);
      }
      return eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, algoCfg);
    },
  },
  'minmax1-proba': {
    // Coup 1 : min-max exact. Coups 2+ : eatt probabiliste live.
    cfg: { priorProba: true },
    pick: ({ pool, remaining, attempts, attemptsLeft, k, maxPairs, bits, freq, algoCfg, priorAlpha, priorMix, priorMode, countsMap }) => {
      if (attempts.length === 0) {
        if (remaining.length === 1) return remaining[0];
        return exactMinimax(prefiltrer(pool, remaining, k, maxPairs), remaining, k) || heuristicWord(pool, remaining, k);
      }
      return eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, { ...algoCfg, priorAlpha, priorMix, priorMode, countsMap });
    },
  },
  'quad1-eatt': {
    // Coup 1 : critère quadratique (opener « perspective humaine »). Coups 2+ :
    // eatt live (la table de classes des ouvreurs dépend de w1, invalide ici).
    cfg: {},
    pick: ({ pool, remaining, attempts, attemptsLeft, k, maxPairs, bits, freq, algoCfg }) => {
      if (attempts.length === 0) return quadGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, algoCfg);
      return eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, algoCfg);
    },
  },
  'quad-eatt': {
    // Critère quadratique à CHAQUE coup (mêmes étages de sécurité que eatt).
    cfg: {},
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, freq, algoCfg }) =>
      quadGarantie(pool, remaining, k, attemptsLeft, maxPairs, freq, algoCfg),
  },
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
    cfg: {},
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, bits, freq, algoCfg }) => eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, algoCfg),
  },
  'eatt-noguarantee': {
    // eatt SANS la restriction de fin de partie (isole son coût/bénéfice).
    cfg: { guarantee: false },
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, bits, freq, algoCfg }) => eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, algoCfg),
  },
  'eatt-nocand': {
    // eatt SANS le bonus -1/N de victoire immédiate (isole son apport).
    cfg: { candBonus: false },
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, bits, freq, algoCfg }) => eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, algoCfg),
  },
  'eatt-proba': {
    // eatt PROBABILISTE : espérance pondérée par le prior de fréquence
    // E = 1 + Σ_c P_c·(1 + H_c/bits) − π_m, avec H_c = entropie du prior dans
    // la classe c (cf. eattWord). priorMix = λ (part du prior, 0 = uniforme).
    cfg: { priorProba: true },
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, bits, freq, algoCfg, priorAlpha, priorMix, priorMode, countsMap }) =>
      eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, { ...algoCfg, priorAlpha, priorMix, priorMode, countsMap }),
  },
  'eatt-prior': {
    // eatt avec prior bayésien de fréquence sur les candidats restants.
    cfg: { prior: true },
    pick: ({ pool, remaining, attemptsLeft, k, maxPairs, bits, freq, algoCfg, priorAlpha }) =>
      eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, { ...algoCfg, priorAlpha }),
  },
  'openers1-prior': {
    // Production + prior bayésien : ouvreurs aux coups 1-2, eatt pondéré ensuite.
    cfg: { prior: true },
    pick: ({ pool, remaining, attempts, attemptsLeft, k, maxPairs, bits, freq, algoCfg, lettre, dernierCode, priorAlpha }) => {
      if (attempts.length === 0) {
        const w1 = motDeTable(TABLE_OUVREURS, k, lettre, pool);
        if (w1) return w1;
        // Fallback rapide : pas de table → heuristique, jamais une décision eatt
        // live sur tout l'espace de solutions (~1 s et cap de paires atteint).
        return heuristicWord(pool, remaining, k);
      }
      if (attempts.length === 1 && dernierCode !== null) {
        const w2 = motDeClasse(TABLE_OUVREURS, k, lettre, dernierCode, pool);
        if (w2) return w2;
      }
      return eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, { ...algoCfg, priorAlpha });
    },
  },
  'openers1-proba': {
    // PRODUCTION candidate : ouvreurs précalculés aux coups 1-2, eatt
    // probabiliste ensuite (cf. eatt-proba).
    cfg: { priorProba: true },
    pick: ({ pool, remaining, attempts, attemptsLeft, k, maxPairs, bits, freq, algoCfg, lettre, dernierCode, priorAlpha, priorMix, priorMode, countsMap }) => {
      if (attempts.length === 0) {
        const w1 = motDeTable(TABLE_OUVREURS, k, lettre, pool);
        if (w1) return w1;
        return heuristicWord(pool, remaining, k);
      }
      if (attempts.length === 1 && dernierCode !== null) {
        const w2 = motDeClasse(TABLE_OUVREURS, k, lettre, dernierCode, pool);
        if (w2) return w2;
      }
      return eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, { ...algoCfg, priorAlpha, priorMix, priorMode, countsMap });
    },
  },
  'openers1only-eatt': {
    // Ouvreur précalculé au coup 1 seulement, décision live dès le coup 2
    // (isole l'apport de la table de classes du 2e coup).
    cfg: {},
    pick: ({ pool, remaining, attempts, attemptsLeft, k, maxPairs, bits, freq, algoCfg, lettre }) => {
      if (attempts.length === 0) {
        const w1 = motDeTable(TABLE_OUVREURS, k, lettre, pool);
        if (w1) return w1;
        return heuristicWord(pool, remaining, k);
      }
      return eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, algoCfg);
    },
  },
  'openers1-noguarantee': {
    // Comme openers1-eatt mais sans la restriction de garantie (isole son apport,
    // ouvreurs fixes au coup 1 comme en production).
    cfg: { guarantee: false },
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
  'openers1-eatt': {
    // 1er coup : ouverture précalculée (coût nul). 2e coup : mot précalculé si la
    // classe de feedback est une des 10 plus probables (décision à coût nul),
    // sinon décision live (classes rares = peu de candidats = rapide). Puis eatt.
    cfg: {},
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
};

let TABLE_OUVREURS = null;

// Garantie de victoire : si candidats restants ≤ coups disponibles, ne jouer que
// des candidats — chaque candidat joué et perdu s'élimine lui-même, donc la
// solution est trouvée au plus tard au dernier coup disponible.
function eattGarantie(pool, remaining, k, attemptsLeft, maxPairs, bits, freq, cfg) {
  if (remaining.length <= attemptsLeft) {
    if (remaining.length === 1) return remaining[0];
    return eattWord(remaining, remaining, k, maxPairs, bits, freq, attemptsLeft, cfg);
  }
  return eattWord(pool, remaining, k, maxPairs, bits, freq, attemptsLeft, cfg);
}

// ==================== MÉTRIQUES PERSPECTIVE HUMAINE ====================
// Profil de la partition induite par un guess sur le pool restant : taille du
// sous-espace, plus grande classe de feedback hors victoire, somme quadratique
// normalisée (2^−H₂), entropie de Shannon, nombre de classes non vides.
// Calculé APRÈS le choix (une passe O(|remaining|)) — coût négligeable devant
// la décision elle-même (|W'|×|S| paires).
function metriquesPartition(choix, remaining, k, poids) {
  const nClasses = 3 ** k;
  const classes = new Int32Array(nClasses);
  const mCodes = choix.codes;
  for (const s of remaining) classes[feedbackCode(mCodes, s.codes, k)]++;
  const toutVert = nClasses - 1;
  const N = remaining.length;
  let maxClass = 0, quad = 0, nCl = 0, H = 0, pmax = 0, quadP = 0;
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
    // Vue probabiliste : masse P_c = Σ π_s par classe (hors victoire).
    const masses = new Float64Array(nClasses);
    for (const s of remaining) masses[feedbackCode(mCodes, s.codes, k)] += (poids.get(s.w) ?? 0);
    for (let c = 0; c < nClasses; c++) {
      if (!classes[c] || c === toutVert) continue;
      if (masses[c] > pmax) pmax = masses[c];
      quadP += masses[c] * masses[c];
    }
  }
  return { N, maxClass, quadN: quad / (N * N), H, nCl, pmax, quadP };
}

// ==================== SIMULATION D'UNE PARTIE ====================
function simuler(itemSolution, pool, cand, k, pickFn, opts) {
  let remaining = cand && cand.length ? cand : pool;
  let dernierCode = null;
  const attempts = [];
  const decisions = [];
  const metriques = [];
  for (let t = 1; t <= MAX_ATTEMPTS; t++) {
    const t0 = performance.now();
    const choix = pickFn({ pool, cand, remaining, attempts, attemptsLeft: MAX_ATTEMPTS - attempts.length, k, lettre: itemSolution.w[0], dernierCode, ...opts });
    decisions.push(performance.now() - t0);
    if (!choix) return { win: false, attempts: t, decisions, coups: attempts.map(a => a.w), metriques, raison: 'blocage' };
    let poids = null;
    if (opts.countsMap && (opts.priorMix ?? 0) > 0) {
      const N = remaining.length;
      let somme = 0;
      const brut = remaining.map(s => poidsPrior(opts.countsMap, s.w, opts.priorAlpha ?? 1, opts.priorMode === 'counts' ? 'counts' : 'rank'));
      for (const b of brut) somme += b;
      if (somme > 0) {
        poids = new Map();
        for (let i = 0; i < remaining.length; i++) poids.set(remaining[i].w, (1 - opts.priorMix) / N + opts.priorMix * (brut[i] / somme));
      }
    }
    metriques.push({ t, ...metriquesPartition(choix, remaining, k, poids) });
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
    const dict = new Map(jouables.map(m => [m.w, m]));
    const bruts = fs.readFileSync(args.solutions, 'utf8').split(/\r?\n/).map(w => w.trim().toLowerCase()).filter(Boolean);
    solutions = [...new Set(bruts)].map(w => dict.get(w)).filter(Boolean);
    if (args.limit) solutions = solutions.slice(0, args.limit);
    console.error(`Solutions rejouées : ${solutions.length}/${new Set(bruts).size} dans le dictionnaire des guesses`);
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

  TABLE_OUVREURS = chargerOuvreurs(args.openers);
  if (TABLE_OUVREURS) console.error(`Ouvreurs précalculés : ${Object.keys(TABLE_OUVREURS).length} (k,lettre)`);
  else if (args.algos.includes('openers2')) console.error('⚠️ data/ouvreurs.json absent → openers2 retombera sur entropy');

  const freq = chargerFreq(args.freq, args.freqFile);
  if (freq) console.error(`Fréquences : ${freq.size} mots (départage des quasi-ex æquo)`);
  const countsMap = chargerCounts();
  const opts = { maxPairs: args.maxPairs, bits: args.bits, freq, priorAlpha: args.priorAlpha, priorMix: args.priorMix, priorMode: args.priorMode, countsMap };
  FREQ_BIAS = args.freqBias;
  BIAS_OPEN = args.biasOpen;
  BIAS_MID = args.biasMid;
  BIAS_SCHED = args.biasSched ? args.biasSched.split(',').map(parseFloat) : null;
  BIAS_END = args.biasEnd ? (() => { const i = args.biasEnd.indexOf(':'); return { b: parseFloat(args.biasEnd.slice(0, i)), n: parseFloat(args.biasEnd.slice(i + 1)) }; })() : null;

  const algoNoms = args.algos.split(',').map(s => s.trim()).filter(Boolean);
  const inconnus = algoNoms.filter(a => !STRATEGIES[a]);
  if (inconnus.length) { console.error(`Stratégie(s) inconnue(s) : ${inconnus.join(', ')}`); process.exit(1); }

  const resultats = {};
  for (const algo of algoNoms) resultats[algo] = { parties: [], decisionsMs: [] };

  const tGlobal0 = performance.now();
  for (const algo of algoNoms) {
    const pickFn = STRATEGIES[algo].pick;
    const r = resultats[algo];
    // Échauffement JIT : les premières décisions du premier algo paieraient
    // sinon la compilation à chaud (biais d'ordre entre algorithmes).
    if (args.warmup > 0) {
      const warmSols = solutions.slice(0, Math.min(args.warmup, solutions.length));
      for (const sol of warmSols) {
        const cle = `${sol.w.length}${sol.w[0]}`;
        simuler(sol, pools.get(cle), cands.get(cle), sol.w.length, pickFn, { ...opts, algoCfg: STRATEGIES[algo].cfg || {} });
      }
    }
    const t0 = performance.now();
    for (const sol of solutions) {
      const cle = `${sol.w.length}${sol.w[0]}`;
      const pool = pools.get(cle);
      const cand = cands.get(cle);
      const partie = simuler(sol, pool, cand, sol.w.length, pickFn, { ...opts, algoCfg: STRATEGIES[algo].cfg || {} });
      r.parties.push(partie);
      r.decisionsMs.push(...partie.decisions);
      if (args.trace && !partie.win) {
        console.error(`❌ ${algo} : ${sol.w} (${sol.w.length}${sol.w[0]}) — ${partie.raison} — coups: ${partie.coups.join(', ')}`);
      }
    }
    r.tempsTotalMs = performance.now() - t0;
  }
  const tGlobal = performance.now() - tGlobal0;

  if (args.freq) args.freqFile = args.freqFile || path.join('data', 'fr_freq_complet.txt');
  const rapport = { parametres: args, liste: chemin, solListe: cheminSol, nbSolutions: solutions.length, resultats: {} };
  console.log(`\n${solutions.length} mots à résoudre${args.solutions ? ' (rejoués)' : ` (graine ${args.seed})`} — guesses ${path.basename(chemin)}${cheminSol ? ` / candidats ${path.basename(cheminSol)}` : ''}\n`);
  const lignesTableau = [];
  for (const algo of algoNoms) {
    const parties = resultats[algo].parties;
    const wins = parties.filter(p => p.win);
    const avgWin = wins.length ? wins.reduce((a, p) => a + p.attempts, 0) / wins.length : 0;
    // Moyenne sur TOUTES les parties : une perte coûte MAX_ATTEMPTS+1 coups.
    const avgTous = parties.reduce((a, p) => a + (p.win ? p.attempts : MAX_ATTEMPTS + 1), 0) / parties.length;
    const hist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, perdu: 0 };
    for (const p of parties) {
      if (p.win) hist[p.attempts]++;
      else hist.perdu++;
    }
    const d = resultats[algo].decisionsMs;
    const st = statsTemps(d);
    const ligne = {
      parties: parties.length,
      victoires: wins.length,
      tauxVictoire: wins.length / parties.length,
      coupsMoyensGagnants: avgWin,
      coupsMoyensTous: avgTous,
      histogramme: hist,
      horsListe: parties.filter(p => p.raison === 'hors_liste').length,
      decisions: d.length,
      decisionMoyMs: st.moy,
      decisionMedMs: st.med,
      decisionStdMs: st.std,
      decisionP95Ms: st.p95,
      decisionMaxMs: st.max,
      tempsTotalMs: resultats[algo].tempsTotalMs,
    };
    rapport.resultats[algo] = ligne;
    // Détail par partie (comparaisons appariées entre algorithmes).
    ligne.partiesDetail = parties.map(p => ({ win: p.win, n: p.attempts, coups: p.coups }));
    // Métriques « perspective humaine » agrégées par coup : taille du sous-espace
    // avant/après le coup (N / postN), plus grande classe de feedback, somme
    // quadratique normalisée, entropie, nombre de classes.
    const parCoup = {};
    for (const p of parties) {
      for (const m of p.metriques || []) (parCoup[m.t] = parCoup[m.t] || []).push(m);
    }
    ligne.metriquesParCoup = {};
    for (const t of Object.keys(parCoup).map(Number).sort((a, b) => a - b)) {
      const arr = parCoup[t];
      const n = arr.length;
      const moy = f => arr.reduce((a, x) => a + f(x), 0) / n;
      const maxC = arr.map(x => x.maxClass).sort((a, b) => a - b);
      const postNs = arr.map(x => x.postN ?? 0).sort((a, b) => a - b);
      ligne.metriquesParCoup[t] = {
        n,
        Nmoy: moy(x => x.N),
        Np90: percentile(arr.map(x => x.N), 90),
        Nmax: Math.max(...arr.map(x => x.N)),
        postNmoy: moy(x => x.postN ?? 0),
        postNp90: percentile(postNs, 90),
        postNmax: postNs[postNs.length - 1],
        maxClassMoy: moy(x => x.maxClass),
        maxClassP90: percentile(maxC, 90),
        maxClassMax: maxC[maxC.length - 1],
        quadNmoy: moy(x => x.quadN),
        HMoy: moy(x => x.H),
        classesMoy: moy(x => x.nCl),
        pmaxMoy: moy(x => x.pmax || 0),
        pmaxP90: percentile(arr.map(x => x.pmax || 0), 90),
        quadPmoy: moy(x => x.quadP || 0),
        partPostN10: arr.filter(x => (x.postN ?? 0) <= 10).length / n,
        partPostN50: arr.filter(x => (x.postN ?? 0) <= 50).length / n,
        partPostN200: arr.filter(x => (x.postN ?? 0) <= 200).length / n,
      };
    }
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
      ecart: st.std.toFixed(2),
      p95: st.p95.toFixed(1),
      max: st.max.toFixed(0),
    });
  }
  // Largeurs dynamiques : aucune colonne ne déborde, quelles que soient les valeurs.
  const entetes = ['algo', 'victoires', 'coups.g', 'coups.tous', '1coup', '≤2', '≤3', 'perdus', 'moy', 'méd', 'écart', 'p95', 'max'];
  const cles = ['algo', 'vict', 'cg', 'ct', 'h1', 'h2', 'h3', 'perdus', 'moy', 'med', 'ecart', 'p95', 'max'];
  const droites = new Set(['victoires', 'coups.g', 'coups.tous', '1coup', '≤2', '≤3', 'perdus', 'moy', 'méd', 'écart', 'p95', 'max']);
  const largeur = {};
  cles.forEach((c, i) => {
    largeur[c] = Math.max(entetes[i].length, ...lignesTableau.map(l => l[c].length));
  });
  const fmt = (txt, c) => droites.has(c) ? txt.padStart(largeur[c]) : txt.padEnd(largeur[c]);
  const sep = cles.map(c => '-'.repeat(largeur[c])).join('  ');
  console.log(cles.map((c, i) => fmt(entetes[i], c)).join('  '));
  console.log(sep);
  for (const l of lignesTableau) console.log(cles.map(c => fmt(l[c], c)).join('  '));

  // Table « perspective humaine » : après chaque coup, quel sous-espace reste-
  // t-il à résoudre ? maxClass = plus grande classe de feedback hors victoire
  // (le pire sous-espace qu'un humain devra re-traiter à la main), postN =
  // candidats restants, quadN = Σ (N_c/N)² = 2^−H₂ (probabilité de collision),
  // H = entropie de Shannon de la partition.
  const entetesM = ['algo', 'coup', 'n', 'N moy', 'N p90', 'postN moy', 'postN p90', 'maxC moy', 'maxC p90', 'maxC max', 'quadN', 'H', '≤10', '≤50', '≤200'];
  const lignesM = [];
  for (const algo of algoNoms) {
    const mpc = rapport.resultats[algo].metriquesParCoup || {};
    for (const t of Object.keys(mpc)) {
      if (Number(t) > 4) continue;
      const m = mpc[t];
      lignesM.push({
        algo, coup: t, n: String(m.n),
        nm: m.Nmoy.toFixed(1), np: m.Np90.toFixed(0),
        pm: m.postNmoy.toFixed(1), pp: m.postNp90.toFixed(0),
        mm: m.maxClassMoy.toFixed(1), mp: m.maxClassP90.toFixed(0), mx: String(m.maxClassMax),
        q: m.quadNmoy.toFixed(4), h: m.HMoy.toFixed(2),
        s10: (100 * m.partPostN10).toFixed(0) + '%',
        s50: (100 * m.partPostN50).toFixed(0) + '%',
        s200: (100 * m.partPostN200).toFixed(0) + '%',
      });
    }
  }
  if (lignesM.length) {
    console.log('\nPerspective humaine — sous-espaces résiduels par coup (postN = candidats restants après le coup ; ≤k = % des coups laissant ≤k candidats)');
    const clesM = ['algo', 'coup', 'n', 'nm', 'np', 'pm', 'pp', 'mm', 'mp', 'mx', 'q', 'h', 's10', 's50', 's200'];
    const droitesM = new Set(['coup', 'n', 'nm', 'np', 'pm', 'pp', 'mm', 'mp', 'mx', 'q', 'h', 's10', 's50', 's200']);
    const largeurM = {};
    clesM.forEach((c, i) => { largeurM[c] = Math.max(entetesM[i].length, ...lignesM.map(l => String(l[c]).length)); });
    const fmtM = (txt, c) => droitesM.has(c) ? String(txt).padStart(largeurM[c]) : String(txt).padEnd(largeurM[c]);
    console.log(clesM.map((c, i) => fmtM(entetesM[i], c)).join('  '));
    console.log(clesM.map(c => '-'.repeat(largeurM[c])).join('  '));
    for (const l of lignesM) console.log(clesM.map(c => fmtM(l[c], c)).join('  '));
  }

  console.log(`\nTemps total du banc : ${(tGlobal / 1000).toFixed(1)}s`);

  if (args.out) {
    fs.writeFileSync(args.out, JSON.stringify(rapport, null, 2));
    console.error(`Rapport JSON : ${args.out}`);
  }
}

main();
