// Précalcul des ouvreurs TROUVABILITÉ : pour chaque (longueur, lettre), le
// meilleur coup 1 selon les critères find-quad / find-quad1 / find-rank
// (critères de tools/benchmark_find.mjs), puis pour les 10 classes de feedback
// les plus peuplées après ce coup, le meilleur second mot conditionné à la
// classe. Trois tables séparées, l'ouvreurs.json de production n'est jamais
// touché :
//   data/ouvreurs_find_quad.json   (find-quad, quadratique)
//   data/ouvreurs_find_quad1.json  (find-quad1, linéaire)
//   data/ouvreurs_find_rank.json   (find-rank, rang de génération)
//
// Le calcul lourd (codes de feedback guess×candidat) est fait UNE fois par
// (k, lettre) dans une matrice partagée par les trois critères ET par les
// sous-classes du coup 2 : les sous-classes ne dépendent que du plateau
// (k, lettre, feedback), pas du critère — un seul remplissage sert à tout.
//
// Écarts assumés avec le jeu live (documentés) : pas d'étage de garantie à la
// génération (à l'ouverture rien n'est garanti ; les 10 classes de coup 2 sont
// trop peuplées pour l'être — les classes rares, où la garantie compte,
// restent décidées live) ; compétition de grappe calculée DANS la classe pour
// le coup 2 (comme le live) et sur le pool au coup 1 (sautée au-delà de
// compMax, même règle que le live). Le critère est PRIMAIRE pour les trois
// tables (le scindeur ne sert que de garde-fou anti-blocage, cf. la correction
// des étages de quadWord).
//
// Usage : node tools/openers_find.mjs [--budget 12000000] [--classes 10]
//         [--find-af 0.6 --find-aw 0.4 --find-prod 0.5 --find-kc 0.04]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chargerCounts, construireTrigrammes, construireF, fMap, DEFAUTS } from './findabilite.mjs';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = { budget: 12000000, classes: 10, dir: path.join(RACINE, 'data'), priorAlpha: 0.3, priorMix: 0.965, findBits: 12, findAf: DEFAUTS.af, findAw: DEFAUTS.aw, findProd: DEFAUTS.prod, findKc: DEFAUTS.kc, findCompMax: DEFAUTS.compMax };
  for (let i = 2; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--budget') args.budget = parseInt(argv[++i], 10);
    else if (flag === '--classes') args.classes = parseInt(argv[++i], 10);
    else if (flag === '--dir') args.dir = path.resolve(argv[++i]);
    else if (flag === '--prior-alpha') args.priorAlpha = parseFloat(argv[++i]);
    else if (flag === '--prior-mix') args.priorMix = parseFloat(argv[++i]);
    else if (flag === '--find-bits') args.findBits = parseFloat(argv[++i]);
    else if (flag === '--find-af') args.findAf = parseFloat(argv[++i]);
    else if (flag === '--find-aw') args.findAw = parseFloat(argv[++i]);
    else if (flag === '--find-prod') args.findProd = parseFloat(argv[++i]);
    else if (flag === '--find-kc') args.findKc = parseFloat(argv[++i]);
    else if (flag === '--find-comp-max') args.findCompMax = parseInt(argv[++i], 10);
    else { console.error(`Option inconnue : ${flag}`); process.exit(1); }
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
  const chemin = path.join(RACINE, 'data', 'fr_freq_complet.txt');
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
  const counts = chargerCounts();
  if (!counts) { console.error('fr_freq_complet.txt absent — F indisponible.'); process.exit(1); }
  const t0 = performance.now();
  const { tri, total } = construireTrigrammes(counts);
  const dict = new Set(charger(path.join(RACINE, 'data', 'mots_tusmo_coeur.txt')).map(m => m.w));
  console.error(`Modèle F : ${counts.size} counts, ${tri.size} trigrammes (${((performance.now() - t0) / 1000).toFixed(1)}s)`);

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

  const CLES = [];
  for (let k = 5; k <= 9; k++) for (const l of 'abcdefghijklmnopqrstuvwxyz') CLES.push(`${k}${l}`);

  const nClassesMax = 3 ** 9;
  const P = new Float64Array(nClassesMax);
  const M = new Float64Array(nClassesMax);
  const cnt = new Int32Array(nClassesMax);
  const rankSum = new Float64Array(nClassesMax);
  const rankCnt = new Int32Array(nClassesMax);

  let fait = 0;
  const tables = { quad: {}, quad1: {}, rank: {} };

  for (const cle of CLES) {
    const k = +cle[0];
    const cand = cands.get(cle);
    const pool = pools.get(cle);
    if (!cand || cand.length < 2 || !pool) continue;
    const S = cand.length;
    const nClasses = 3 ** k;
    const toutVert = nClasses - 1;

    // F statique + dynamique sur le pool complet (compétition sautée si
    // |S| > compMax — même règle que le live, cf. findabilite.fMap).
    const fstat = construireF(cand, { ctx: { tri, total, counts, dict }, af: args.findAf, aw: args.findAw, prod: args.findProd });
    const fctxFull = fMap(fstat, cand, k, { kc: args.findKc, compMax: args.findCompMax });
    const FfullArr = cand.map(s => fctxFull.F.get(s.w) || 0);
    const fsum = fctxFull.fsum;
    // Ordre de génération (F décroissant) pour find-rank, aligné avec π.
    const ordre = cand.map((_, i) => i).sort((a, b) => FfullArr[b] - FfullArr[a]);
    const piOrdre = ordre.map(i => 0); // rempli plus bas (pi d'abord)
    let sommePi = 0;
    const brutPi = new Float64Array(S);
    for (let i = 0; i < S; i++) { brutPi[i] = Math.pow(counts.get(cand[i].w) || 0, args.priorAlpha); sommePi += brutPi[i]; }
    const pi = new Float64Array(S);
    for (let i = 0; i < S; i++) pi[i] = sommePi > 0 ? (1 - args.priorMix) / S + args.priorMix * (brutPi[i] / sommePi) : 1 / S;
    for (let x = 0; x < S; x++) piOrdre[x] = pi[ordre[x]];

    // Matrice de codes partagée : lignes = guesses préfiltrés (budget matrice,
    // plus large que le budget de décision pour couvrir les sous-classes du
    // coup 2), colonnes = candidats. Remplie UNE fois, servie aux 3 critères
    // et aux 10 sous-classes de chaque coup 2.
    const rows = prefiltrer(pool, cand, k, args.budget);
    const R = rows.length;
    const codes = new Uint8Array(R * S);
    for (let r = 0; r < R; r++) {
      const mC = rows[r].codes;
      const base = r * S;
      for (let j = 0; j < S; j++) codes[base + j] = feedbackCode(mC, cand[j].codes, k);
    }
    const rowIdx = new Map(rows.map((x, i) => [x, i]));

    const rangDe = (m) => freq ? (freq.get(m.w) ?? 1000000) : 0;

    // Score find-quad(p) d'une ligne : Σ_c P_c·(M_c/ΣF)^p hors victoire.
    // idxs = indices candidats (ordre naturel), Floc aligné sur idxs.
    // π globale (non renormalisée) : le score est homogène de degré 1 en π,
    // l'argmin est donc inchangé (invariance d'échelle).
    function scoreQuad(rowBase, idxs, Floc, fsumLoc, p) {
      P.fill(0, 0, nClasses); M.fill(0, 0, nClasses); cnt.fill(0, 0, nClasses);
      const n = idxs.length;
      for (let x = 0; x < n; x++) {
        const j = idxs[x];
        const code = codes[rowBase + j];
        cnt[code]++; P[code] += pi[j]; M[code] += Floc[x];
      }
      let Ssc = 0, maxLose = 0;
      for (let c = 0; c < nClasses; c++) {
        if (!cnt[c] || c === toutVert) continue;
        const share = M[c] / fsumLoc;
        Ssc += P[c] * (p === 2 ? share * share : share);
        if (cnt[c] > maxLose) maxLose = cnt[c];
      }
      return { sc: Ssc, maxLose };
    }

    // Score find-rank d'une ligne : E = 1 + Σ_c P_c·f(avgRank) − P_F(m).
    // jsOrd = indices candidats en ordre F DÉCROISSANT, piOrd aligné sur jsOrd
    // (le rang de génération se lit en une passe : compteur par classe).
    function scoreRank(rowBase, jsOrd, piOrd) {
      rankSum.fill(0, 0, nClasses); rankCnt.fill(0, 0, nClasses);
      P.fill(0, 0, nClasses); cnt.fill(0, 0, nClasses);
      const n = jsOrd.length;
      for (let x = 0; x < n; x++) {
        const j = jsOrd[x];
        const code = codes[rowBase + j];
        rankCnt[code]++; rankSum[code] += rankCnt[code];
        cnt[code]++; P[code] += piOrd[x];
      }
      let E = 1, maxLose = 0;
      for (let c = 0; c < nClasses; c++) {
        const n = cnt[c];
        if (!n) continue;
        const avg = rankSum[c] / n;
        E += P[c] * (avg <= 1 ? 1 : 1 + Math.log2(avg) / args.findBits);
        if (c !== toutVert && n > maxLose) maxLose = n;
      }
      return { sc: E, maxLose };
    }

    // Sélection générique : critère primaire + garde-fou anti-blocage (le
    // meilleur ne découpe rien → meilleur scindeur) + départage rang (bande
    // relative 0.5 % du meilleur courant, calque de quadWord).
    function choisir(evaluer, items, n) {
      let best = null, bestSc = Infinity, bestRank = Infinity, bestLose = 0;
      let scin = null, scinLose = Infinity, scinSc = Infinity;
      for (const it of items) {
        const { sc, maxLose } = evaluer(it);
        const rk = rangDe(it.item);
        const eps = Math.max(1e-12, 0.005 * Math.abs(bestSc));
        if (maxLose < scinLose || (maxLose === scinLose && sc < scinSc)) { scinLose = maxLose; scinSc = sc; scin = it.item; }
        if (best === null || sc < bestSc - eps) { bestSc = sc; bestRank = rk; best = it.item; bestLose = maxLose; }
        else if (sc < bestSc + eps && rk < bestRank) { bestSc = Math.min(bestSc, sc); bestRank = rk; best = it.item; bestLose = maxLose; }
      }
      if (bestLose >= n - 1 && scin && scinLose < bestLose) return scin;
      return best;
    }

    // ---- Coup 1 : les trois critères sur la matrice partagée ----
    const idxsAll = cand.map((_, i) => i);
    const w1 = {};
    w1.quad = choisir(
      it => scoreQuad(it.rowBase, idxsAll, FfullArr, fsum, 2),
      rows.map((item, r) => ({ item, rowBase: r * S })), S);
    w1.quad1 = choisir(
      it => scoreQuad(it.rowBase, idxsAll, FfullArr, fsum, 1),
      rows.map((item, r) => ({ item, rowBase: r * S })), S);
    w1.rank = choisir(
      it => scoreRank(it.rowBase, ordre, piOrdre),
      rows.map((item, r) => ({ item, rowBase: r * S })), S);

    // ---- Coup 2 : top classes les plus peuplées après chaque w1 ----
    // Les sous-classes ne dépendent que de (k, lettre, w1) : les codes sont
    // déjà dans la matrice (colonnes des membres), aucun re-calcul de feedback.
    const entrees = {};
    for (const crit of ['quad', 'quad1', 'rank']) {
      const w1m = w1[crit];
      const w1row = rowIdx.get(w1m) * S;
      const groupes = new Map();
      for (let j = 0; j < S; j++) {
        const code = codes[w1row + j];
        if (!groupes.has(code)) groupes.set(code, []);
        groupes.get(code).push(j);
      }
      const top = [...groupes.entries()].filter(([, g]) => g.length >= 2).sort((a, b) => b[1].length - a[1].length).slice(0, args.classes);
      const e = { w1: w1m.w };
      for (const [code, g] of top) {
        const membres = g.map(j => cand[j]);
        // F recalculé DANS la classe (compétition de la grappe, cf. live).
        const fctxC = fMap(fstat, membres, k, { kc: args.findKc, compMax: args.findCompMax });
        const Floc = g.map(j => fctxC.F.get(cand[j].w) || 0);
        // π renormalisée DANS la classe (le « 1 + » de find-rank casse
        // l'invariance d'échelle, contrairement au critère quad).
        let sommeC = 0;
        for (const j of g) sommeC += pi[j];
        const piC = g.map(j => pi[j] / (sommeC || 1));
        // Candidats coup 2 : lignes de la matrice privées de w1, préfiltrées
        // sur la classe (budget de décision 3M, comme le live).
        const rows2 = prefiltrer(rows.filter(x => x.w !== w1m.w), membres, k, 3000000);
        const items2 = rows2.map(item => ({ item, rowBase: rowIdx.get(item) * S }));
        let w2;
        if (crit === 'rank') {
          const ordreC = g.map((_, x) => x).sort((a, b) => Floc[b] - Floc[a]);
          const jsOrd = ordreC.map(x => g[x]);
          const piOrd = ordreC.map(x => piC[x]);
          w2 = choisir(it => scoreRank(it.rowBase, jsOrd, piOrd), items2, g.length);
        } else {
          const p = crit === 'quad' ? 2 : 1;
          w2 = choisir(it => scoreQuad(it.rowBase, g, Floc, fctxC.fsum, p), items2, g.length);
        }
        if (w2) e[String(code)] = w2.w;
      }
      entrees[crit] = e;
    }

    tables.quad[cle] = entrees.quad;
    tables.quad1[cle] = entrees.quad1;
    tables.rank[cle] = entrees.rank;
    fait++;
    if (fait % 10 === 0) console.error(`${fait}/130 (k,lettre) — ${((performance.now() - t0) / 1000).toFixed(0)}s`);
  }

  for (const [nom, table] of Object.entries(tables)) {
    const out = path.join(args.dir, `ouvreurs_find_${nom}.json`);
    fs.writeFileSync(out, JSON.stringify(table, null, 1));
    console.log(`${Object.keys(table).length} (k,lettre) → ${out}`);
  }
  console.log(`Total : ${((performance.now() - t0) / 1000).toFixed(0)}s`);
}

main();
