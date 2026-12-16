// Trouvabilité F(w | état) — à quel point un humain RETROUVE ou GÉNÈRE un mot
// compatible avec l'état courant de la manche. Le point de rupture avec les
// critères existants (eatt, quad-proba) : ils modélisent le FILTRAGE (combien
// de candidats survivent au feedback, information que le jeu donne
// gratuitement) alors que le goulot d'un humain est la GÉNÉRATION (quels mots
// lui viennent à l'esprit). F pondère donc chaque solution par sa facilité de
// rappel mental, pour alimenter des critères « perspective humaine ».
//
// Composantes, toutes calculées depuis les données du dépôt (aucune donnée
// humaine, aucune intervention manuelle) :
//   - Familiarité    : log du count brut du corpus de livres
//                      (data/fr_freq_complet.txt). Nécessaire mais
//                      insuffisante — des mots rares mais connus existent.
//   - Vraisemblance  : score de trigrammes positionnels (avec sentinelles ^ $)
//                      pondéré par les counts — le filtre « ça RESSEMBLE à un
//                      mot français ». Approximation de la phonotactique :
//                      atrases sonne impossible, mangeront sonne évident,
//                      indépendamment de la fréquence du lemme.
//   - Productivité   : morphologie flexionnelle productive — un mot
//                      CONSTRUCTIBLE à partir d'un radical connu est trouvable
//                      même sans être stocké (participes -é/-i/-u, pluriels
//                      -s, féminins -e, adverbes -ment). NB tusmo : les formes
//                      finies de verbes sont acceptées par le jeu mais ne sont
//                      quasiment jamais tirées (les participes masc./fém. si) ;
//                      la productivité sert donc surtout aux participes et aux
//                      formes nominales, ce que la table reflète.
//   - Compétition    (dépend de l'état) : nombre de voisins à distance de
//                      Hamming 1 encore compatibles. Une grappe
//                      (derade/derate/derage/…) rend chacun de ses membres
//                      plus dur à faire venir — le tip-of-the-tongue est
//                      mesuré, pas deviné. Calculée sur l'état AVANT le coup
//                      (approximation du premier ordre : la compétition qui
//                      compte est celle des mots vivants maintenant).
//
// F(w | état) = exp( AF·z_fam + AW·z_wl + PROD·prod(w) − KC·comp(w | état) )
// où z_fam / z_wl sont les z-scores DANS le pool (k, lettre) des candidats :
// seules les poids RELATIFS comptent dans les masses de classe, la
// normalisation par pool rend donc AF / AW comparables entre manches.
//
// Sortie du module :
//   chargerCounts(chemin)            → Map mot → count brut
//   construireTrigrammes(counts)     → { tri: Map, total }
//   construireF(pool, opts)          → { fstat: Map w → log F statique,
//                                        fMap(remaining) → { F: Map, fsum } }
// Les poids AF/AW/PROD/KC sont des constantes documentées (prototype non
// calibré — pas de données de rappel humain disponibles), tunables en CLI
// depuis tools/benchmark_find.mjs.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz';

// Poids par défaut du prototype (unités de log, tunables en CLI).
export const DEFAUTS = { af: 0.6, aw: 0.4, prod: 0.5, kc: 0.04, compMax: 2000 };

// ==================== FAMILIARITÉ ====================

// Map mot → count brut (« etre 803855172 »).
export function chargerCounts(cheminArg) {
  const chemin = cheminArg || path.join(RACINE, 'data', 'fr_freq_complet.txt');
  if (!fs.existsSync(chemin)) return null;
  const counts = new Map();
  fs.readFileSync(chemin, 'utf8').split(/\r?\n/).forEach(ligne => {
    const p = ligne.split(' ');
    if (p.length >= 2 && p[0] && !counts.has(p[0])) {
      const c = parseFloat(p[1]);
      if (!Number.isNaN(c) && /^[a-z]+$/.test(p[0])) counts.set(p[0], c);
    }
  });
  return counts;
}

// ==================== VRAISENBLANCE (trigrammes) ====================

// Modèle de trigrammes du français courant : construit depuis les MÊMES counts
// (chaque mot pèse son count — le modèle apprend la langue que l'on lit et
// entend, pas l'inventaire du dictionnaire). Sentinelles ^ $ pour les bords.
export function construireTrigrammes(counts) {
  const tri = new Map();
  let total = 0;
  for (const [mot, c] of counts) {
    if (mot.length < 2) continue;
    const p = '^' + mot + '$';
    for (let i = 0; i + 3 <= p.length; i++) {
      const g = p.slice(i, i + 3);
      tri.set(g, (tri.get(g) || 0) + c);
      total += c;
    }
  }
  return { tri, total };
}

// Score moyen de vraisemblance : log10 p(trigramme), moyenné sur le mot.
export function scoreTrigrammes(tri, total, mot) {
  const p = '^' + mot + '$';
  let s = 0, n = 0;
  for (let i = 0; i + 3 <= p.length; i++) {
    const c = tri.get(p.slice(i, i + 3)) || 0;
    s += Math.log10((c + 0.5) / (total + 0.5));
    n++;
  }
  return n ? s / n : -12;
}

// ==================== PRODUCTIVITÉ ====================

// Table flexionnelle productive. Pour chaque suffixe : poids (unités de log)
// et vérification du radical — le radical existe tel quel, ou bien un
// template verbal le génère (radical+er / +ir / +re / +r). Premier suffixe
// qui matche (ordre = spécifique → générique). Poids élevé = forme qu'un
// joueur construit mécaniquement (participes), poids modéré = pluriel /
// féminin mécanique.
const SUFFIXES = [
  { s: 'ement', p: 1.0 }, { s: 'ment', p: 1.0 },
  { s: 'ees', p: 1.0 }, { s: 'ee', p: 0.9 },
  { s: 'ues', p: 1.0 }, { s: 'ue', p: 0.9 },
  { s: 'ies', p: 0.9 }, { s: 'ie', p: 0.8 },
  { s: 'us', p: 0.9 }, { s: 'u', p: 0.7 },
  { s: 'es', p: 0.9 }, { s: 'is', p: 0.7 },
  { s: 'e', p: 0.8 }, { s: 's', p: 0.8 }, { s: 'i', p: 0.6 },
];

// Bonus de productivité d'un mot : poids du premier template productive, 0 si
// aucune (le mot doit être « connu tel quel » pour venir à l'esprit).
export function productivite(mot, dict) {
  if (mot.length < 4) return 0;
  for (const { s, p } of SUFFIXES) {
    if (!mot.endsWith(s)) continue;
    const stem = mot.slice(0, mot.length - s.length);
    if (stem.length < 2) continue;
    if (dict.has(stem) || dict.has(stem + 'er') || dict.has(stem + 'ir') || dict.has(stem + 're') || dict.has(stem + 'r')) return p;
  }
  return 0;
}

// ==================== COMPOSITION ====================

// Précalcul statique par pool (k, lettre) de CANDIDATS (les solutions
// possibles — F ne s'applique qu'à ce qui peut être le secret).
//   fstat : Map mot → log F statique (familiarité + vraisemblance + prod)
export function construireF(pool, opts = {}) {
  const { af = DEFAUTS.af, aw = DEFAUTS.aw, prod = DEFAUTS.prod } = opts;
  const { tri, total, counts, dict } = opts.ctx;
  const n = pool.length;
  const fams = new Float64Array(n), wls = new Float64Array(n), prods = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = pool[i].w;
    const c = counts.get(w) || 0;
    fams[i] = Math.log10(c + 1);
    wls[i] = scoreTrigrammes(tri, total, w);
    prods[i] = productivite(w, dict);
  }
  // z-scores DANS le pool (les poids relatifs sont tout ce qui compte).
  const z = (arr) => {
    let m = 0; for (const v of arr) m += v; m /= n;
    let v = 0; for (const x of arr) v += (x - m) * (x - m); v = Math.sqrt(v / n) || 1;
    return arr.map(x => (x - m) / v);
  };
  const zf = z(fams), zw = z(wls);
  const fstat = new Map();
  for (let i = 0; i < n; i++) fstat.set(pool[i].w, af * zf[i] + aw * zw[i] + prod * prods[i]);
  return fstat;
}

// F dynamique sur l'état courant : F = exp(logFstat − KC·comp), où comp =
// nombre de voisins à distance de Hamming 1 dans remaining. Au-delà de
// compMax mots restants la compétition est saturée (tout concurremment avec
// tout) et le terme est sauté — c'est aussi le cap de coût O(|R|·k·25).
//
// La recherche de voisins est exactement la même qu'avec des strings, mais
// les mots sont empaquetés en base 32 (5 bits/lettre, ≤ 12 lettres = 60 bits
// → on borne à 2^53, exact en double) : Set.has(numérique) évite de
// reconstruire 26 slices par position. Résultats identiques au bit près.
const P32 = new Float64Array(14); P32[0] = 1; for (let i = 1; i < 14; i++) P32[i] = P32[i - 1] * 32;

export function fMap(fstat, remaining, k, opts = {}) {
  const { kc = DEFAUTS.kc, compMax = DEFAUTS.compMax } = opts;
  const F = new Map();
  let fsum = 0;
  if (remaining.length > compMax || kc <= 0) {
    for (const s of remaining) {
      const f = Math.exp(fstat.get(s.w) || 0);
      F.set(s.w, f); fsum += f;
    }
    return { F, fsum, comp: null };
  }
  const set = new Set();
  for (const x of remaining) {
    const w = x.w;
    let p = 0;
    for (let j = 0; j < w.length; j++) p += (w.charCodeAt(j) - 97) * P32[j];
    set.add(p);
  }
  for (const s of remaining) {
    const w = s.w;
    let base = 0, c = 0;
    for (let j = 0; j < k; j++) base += (w.charCodeAt(j) - 97) * P32[j];
    for (let j = 0; j < k; j++) {
      const co = w.charCodeAt(j) - 97, o = co * P32[j];
      for (let a = 0; a < 26; a++) {
        if (a !== co && set.has(base - o + a * P32[j])) c++;
      }
    }
    const f = Math.exp((fstat.get(w) || 0) - kc * c);
    F.set(w, f); fsum += f;
  }
  return { F, fsum, comp: set };
}
