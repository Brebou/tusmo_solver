#!/usr/bin/env node
// Arbre de décision de COLLECTE : pour chaque (longueur, lettre de départ),
// précalcule le mot à jouer pour les chemins de feedback les plus probables,
// sur plusieurs niveaux (ouverture, 2e coup, 3e coup…). En page, le collecteur
// ne calcule PLUS RIEN tant que le chemin réel reste dans l'arbre : il descend
// les codes de feedback successifs et rejoue le mot stocké au nœud — décision
// à coût nul, sans algorithme live.
//
// Différences avec tools/openers.mjs (arbre de jeu, pas simple table d'ouverture) :
//  - critère des nœuds profondeur >= 1 : EATT (E[coups] + bonus candidat + biais
//    fréquence FORT — un quasi ex æquo se résout en faveur du mot le plus
//    fréquent, car une part notable des mots de la liste étendue est refusée par
//    le serveur : jouer fréquent maximise la probabilité d'acceptation et
//    évite les manches à rallonge), mêmes tiers que eattWord (garantie de
//    victoire d'abord, meilleur scindeur ensuite, meilleur E en dernier repli) ;
//  - fin de partie encodée : si |classe| <= coups restants, jouer le candidat
//    le plus fréquent (victoire par épuisement garantie) ;
//  - récursion limitée : un nœud n'est déployé que si sa classe reste assez
//    grande (> --live-min) et la profondeur < --depth ; les classes rares ou
//    petites laissent des décisions live déjà quasi instantanées.
//
// Usage :
//   node tools/arbre_collecte.mjs [--depth 3] [--classes 6] [--live-min 40]
//        [--budget 3000000] [--budget-profond 400000]
//        [--out data/arbre_collecte.json] [--k 6] [--lettres aeioustrn] [--max-s 600]
//
// Listes : pool de guesses = mots_tusmo_etendu (celle du collecteur),
// candidats = mots_solutions_etendu. Fréquences : fr_freq.txt (rangs).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = {
    depth: 3, classes: 6, liveMin: 40, budget: 3000000, budgetProfond: 400000,
    bits: 8, out: path.join(RACINE, 'data', 'arbre_collecte.json'),
    k: null, lettres: null, maxS: 600, limitS: 1200,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--depth') args.depth = parseInt(argv[++i], 10);
    else if (a === '--classes') args.classes = parseInt(argv[++i], 10);
    else if (a === '--live-min') args.liveMin = parseInt(argv[++i], 10);
    else if (a === '--budget') args.budget = parseInt(argv[++i], 10);
    else if (a === '--budget-profond') args.budgetProfond = parseInt(argv[++i], 10);
    else if (a === '--bits') args.bits = parseInt(argv[++i], 10);
    else if (a === '--out') args.out = path.resolve(argv[++i]);
    else if (a === '--k') args.k = parseInt(argv[++i], 10);
    else if (a === '--lettres') args.lettres = argv[++i];
    else if (a === '--max-s') args.maxS = parseInt(argv[++i], 10);
    else if (a === '--limit-s') args.limitS = parseInt(argv[++i], 10);
  }
  return args;
}

const MAX_ATTEMPTS = 6;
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

const A = 'abcdefghijklmnopqrstuvwxyz';
const IDX = {}; for (let i = 0; i < 26; i++) IDX[A[i]] = i;

function charger(chemin) {
  const brut = fs.readFileSync(chemin, 'utf8').split(/\r?\n/).map(w => w.trim().toLowerCase()).filter(Boolean);
  return [...new Set(brut)].map(w => ({ w, codes: Uint8Array.from(w, c => c.charCodeAt(0) - 97) }));
}

function chargerRangs() {
  const chemin = path.join(RACINE, 'data', 'fr_freq.txt');
  if (!fs.existsSync(chemin)) return null;
  const rangs = new Map();
  fs.readFileSync(chemin, 'utf8').split(/\r?\n/).forEach((ligne, i) => {
    const mot = ligne.split(' ')[0].trim().toLowerCase();
    if (mot && !rangs.has(mot)) rangs.set(mot, i + 1);
  });
  return rangs;
}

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

// ---------- Critères de choix ----------

// Ouverture (profondeur 0) : entropie max — même critère validé par le banc
// (l'eatt sous-estime la valeur des scindages fins avant toute information),
// départage fréquence sur une fenêtre large (mots acceptés d'abord).
function motOuverture(pool, cand, k, freq, budget, fenetre) {
  const W = prefiltrer(pool, cand, k, budget);
  const classes = new Int32Array(3 ** k);
  const inv = 1 / cand.length;
  const rang = (m) => freq ? (freq.get(m.w) ?? 1000000) : 0;
  let best = null, hBest = -Infinity, rBest = Infinity;
  for (const m of W) {
    classes.fill(0);
    for (const s of cand) classes[feedbackCode(m.codes, s.codes, k)]++;
    let H = 0;
    for (let c = 0; c < classes.length; c++) {
      const p = classes[c] * inv;
      if (p > 0) H -= p * Math.log2(p);
    }
    const r = rang(m);
    if (H > hBest + fenetre || (H > hBest - fenetre && r < rBest)) { hBest = Math.max(hBest, H); rBest = r; best = m; }
  }
  return best;
}

// Nœuds profondeur >= 1 : EATT avec départage fréquence FORT et mêmes tiers
// que eattWord du collecteur (garanti > scindeur > E). Départage : MARGE coups
// (pas un biais multiplicatif) — une part notable des mots de la liste étendue
// est refusée par le serveur, donc à qualité d'information quasi égale on joue
// le mot le PLUS FRÉQUENT encore possible : maximise la probabilité
// d'acceptation et évite les manches à rallonge. attemptsLeft déduit de la
// profondeur : le nœud de profondeur d se joue avec MAX_ATTEMPTS - d coups.
const MARGE_FREQ = 0.2;
// Seconde chance : un mot TOTALEMENT inconnu de la liste de fréquence est un
// candidat au rejet serveur (coût : plusieurs Entrées + bannissement). On
// l'accepte seulement si aucun mot connu n'est dans une marge élargie.
const MARGE_KNOWN = 0.45;
const RANG_INCONNU = 1000000;
function motEatt(pool, g, k, attemptsLeft, freq, budget, bits) {
  const W = prefiltrer(pool, g, k, budget);
  const nClasses = 3 ** k;
  const classes = new Int32Array(nClasses);
  const toutVert = nClasses - 1;
  const N = g.length;
  const invN = 1 / N;
  const candidats = new Set(g.map(s => s.w));
  const f = (n) => (n <= 1 ? 1 : 1 + Math.log2(n) / bits);
  const rang = (m) => freq ? (freq.get(m.w) ?? 1000000) : 0;
  let rangBest = Infinity;
  for (const s of g) {
    const r = freq ? freq.get(s.w) : undefined;
    if (r !== undefined && r < rangBest) rangBest = r;
  }
  // Score brut E de chaque mot, puis sélection par tiers avec départage
  // fréquence absolue : dans chaque tier, tout mot à MARGE_FREQ coups du
  // meilleur est « raisonnablement équivalent » → le plus fréquent gagne.
  const scored = [];
  for (const m of W) {
    classes.fill(0);
    for (const s of g) classes[feedbackCode(m.codes, s.codes, k)]++;
    let E = 1, maxLose = 0;
    for (let c = 0; c < nClasses; c++) {
      const cnt = classes[c];
      if (!cnt) continue;
      E += (cnt * invN) * f(cnt);
      if (c !== toutVert && cnt > maxLose) maxLose = cnt;
    }
    if (candidats.has(m.w)) E -= invN;
    scored.push({ m, E, maxLose, r: rang(m) });
  }
  const auPlusFrequent = (liste) => liste.reduce((a, b) => (b.r < a.r ? b : a));
  const eviteInconnu = (choix, liste) => {
    if (choix.r < RANG_INCONNU) return choix;
    const connus = liste.filter(s => s.E <= choix.E + MARGE_KNOWN && s.r < RANG_INCONNU);
    return connus.length ? auPlusFrequent(connus) : choix;
  };

  const safe = scored.filter(s => s.maxLose <= attemptsLeft - 1);
  if (safe.length) {
    const eMin = Math.min(...safe.map(s => s.E));
    const groupe = safe.filter(s => s.E <= eMin + MARGE_FREQ);
    return eviteInconnu(auPlusFrequent(groupe), safe).m;
  }
  // Dernier coup : un surrogate ne peut JAMAIS gagner (il reste des coups à
  // jouer après son feedback) — jouer un candidat, le plus fréquent possible.
  if (attemptsLeft <= 1) {
    const cands = scored.filter(s => candidats.has(s.m.w));
    if (cands.length) return auPlusFrequent(cands).m;
  }
  // Aucun coup garanti : meilleur scindeur (pire cas minimal), en préférant un
  // CANDIDAT à pire cas égal — chaque candidat joué et perdu s'élimine
  // lui-même (option d'épuisement), puis fréquence.
  const loseMin = Math.min(...scored.map(s => s.maxLose));
  const scindeurs = scored.filter(s => s.maxLose === loseMin);
  const eMinS = Math.min(...scindeurs.map(s => s.E));
  const bassin = scindeurs.filter(s => s.E <= eMinS + MARGE_FREQ);
  const candBassin = bassin.filter(s => candidats.has(s.m.w));
  if (candBassin.length) return auPlusFrequent(candBassin).m;
  return eviteInconnu(auPlusFrequent(bassin), scindeurs).m;
}

function plusFrequent(g, freq) {
  let best = null, r = Infinity;
  for (const s of g) {
    const rr = freq ? (freq.get(s.w) ?? 1000000) : 0;
    if (rr < r || (rr === r && best === null)) { r = rr; best = s; }
  }
  return best || g[0];
}

// ---------- Construction récursive de l'arbre ----------

function construireNoeud(pool, g, k, depth, joues, args, freq, stats) {
  const attemptsLeft = MAX_ATTEMPTS - depth;
  const jouesNiveau = new Set(joues);
  let mot;
  if (g.length <= attemptsLeft) {
    mot = plusFrequent(g, freq);
  } else {
    const poolFiltre = pool.filter(m => !jouesNiveau.has(m.w));
    mot = depth === 0
      ? motOuverture(poolFiltre.length ? poolFiltre : pool, g, k, freq, args.budget, 0.05)
      : motEatt(poolFiltre.length ? poolFiltre : pool, g, k, attemptsLeft, freq,
          depth === 1 ? args.budget : args.budgetProfond, args.bits);
  }
  if (!mot) return null;
  jouesNiveau.add(mot.w);
  stats.noeuds++;

  const noeud = { w: mot.w };
  if (depth < args.depth && g.length > args.liveMin && attemptsLeft > 1) {
    const groupes = new Map();
    for (const s of g) {
      const fb = feedbackCode(mot.codes, s.codes, k);
      if (!groupes.has(fb)) groupes.set(fb, []);
      groupes.get(fb).push(s);
    }
    const top = [...groupes.entries()]
      .filter(([, gr]) => gr.length >= 2)
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, args.classes);
    const n = {};
    for (const [fb, gr] of top) {
      const enfant = construireNoeud(pool, gr, k, depth + 1, jouesNiveau, args, freq, stats);
      if (enfant) n[String(fb)] = enfant;
    }
    if (Object.keys(n).length) noeud.n = n;
  }
  return noeud;
}

export { motEatt, motOuverture, plusFrequent, prefiltrer, feedbackCode, MARGE_FREQ };

function main() {
  if (process.argv[1] && !process.argv[1].endsWith('arbre_collecte.mjs')) return;
  const args = parseArgs(process.argv);
  const freq = chargerRangs();
  if (!freq) { console.error('data/fr_freq.txt introuvable'); process.exit(1); }
  const poolGlobal = charger(path.join(RACINE, 'data', 'mots_tusmo_etendu.txt'));
  const sols = new Set(charger(path.join(RACINE, 'data', 'mots_solutions_etendu.txt')).map(m => m.w));

  const pools = new Map(), cands = new Map();
  for (const m of poolGlobal) {
    if (m.w.length < 5 || m.w.length > 9) continue;
    const cle = m.w.length + m.w[0];
    if (!pools.has(cle)) pools.set(cle, []);
    pools.get(cle).push(m);
    if (sols.has(m.w)) {
      if (!cands.has(cle)) cands.set(cle, []);
      cands.get(cle).push(m);
    }
  }

  const table = {};
  const stats = { noeuds: 0 };
  const t0 = performance.now();
  let fait = 0, total = 0;
  const cles = [];
  for (let k = 5; k <= 9; k++) {
    for (const li of A) {
      if (args.k && k !== args.k) continue;
      if (args.lettres && !args.lettres.includes(li)) continue;
      cles.push(k + li);
    }
  }
  total = cles.length;

  for (const cle of cles) {
    const cand = cands.get(cle);
    const pool = pools.get(cle);
    if (!cand || cand.length < 2 || !pool) continue;
    const avant = stats.noeuds;
    const noeud = construireNoeud(pool, cand, parseInt(cle[0], 10), 0, new Set(), args, freq, stats);
    if (noeud) table[cle] = noeud;
    fait++;
    if (fait % 10 === 0 || fait === total) {
      const s = ((performance.now() - t0) / 1000).toFixed(0);
      console.error(`${fait}/${total} (${cle}) — ${stats.noeuds - avant} nœuds, ${stats.noeuds} total — ${s}s`);
    }
  }

  fs.writeFileSync(args.out, JSON.stringify(table));
  const ko = (fs.statSync(args.out).size / 1024).toFixed(0);
  console.log(`${fait} (k,lettre) → ${args.out} — ${stats.noeuds} nœuds, ${ko} Ko, ${((performance.now() - t0) / 1000).toFixed(0)}s`);
}

main();
