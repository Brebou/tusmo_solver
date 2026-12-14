#!/usr/bin/env node
// Vérification de data/arbre_collecte.json : rejoue N tirages aléatoires en
// suivant EXACTEMENT la décision du collecteur (arbre → live), et mesure :
//  - couverture de l'arbre : part des décisions réglées sans aucun calcul live,
//  - profondeur d'arbre utilisée (jusqu'où la marche pure suffit),
//  - victoires / coups moyens (l'arbre embarque la garantie de victoire).
//
// Usage : node tools/verifier_arbre.mjs [--n 2000] [--arbre data/arbre_collecte.json] [--seed 42]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { motEatt, plusFrequent, feedbackCode } from './arbre_collecte.mjs';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = { n: 2000, arbre: path.join(RACINE, 'data', 'arbre_collecte.json'), seed: 42 };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--n') args.n = parseInt(argv[++i], 10);
    else if (argv[i] === '--arbre') args.arbre = path.resolve(argv[++i]);
    else if (argv[i] === '--seed') args.seed = parseInt(argv[++i], 10);
  }
  return args;
}

function charger(chemin) {
  const brut = fs.readFileSync(chemin, 'utf8').split(/\r?\n/).map(w => w.trim().toLowerCase()).filter(Boolean);
  return [...new Set(brut)].map(w => ({ w, codes: Uint8Array.from(w, c => c.charCodeAt(0) - 97) }));
}

function chargerRangs() {
  const chemin = path.join(RACINE, 'data', 'fr_freq.txt');
  const rangs = new Map();
  if (!fs.existsSync(chemin)) return rangs;
  fs.readFileSync(chemin, 'utf8').split(/\r?\n/).forEach((ligne, i) => {
    const mot = ligne.split(' ')[0].trim().toLowerCase();
    if (mot && !rangs.has(mot)) rangs.set(mot, i + 1);
  });
  return rangs;
}

// Générateur pseudo-aléatoire déterministe (mulberry32).
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_ATTEMPTS = 6;

function main() {
  const args = parseArgs(process.argv);
  const arbre = JSON.parse(fs.readFileSync(args.arbre, 'utf8'));
  const freq = chargerRangs();
  const poolGlobal = charger(path.join(RACINE, 'data', 'mots_tusmo_etendu.txt'));
  const solsGlobal = charger(path.join(RACINE, 'data', 'mots_solutions_etendu.txt'));

  const cands = new Map();
  const poolSet = new Set(poolGlobal.map(m => m.w));
  for (const m of solsGlobal) {
    if (m.w.length < 5 || m.w.length > 9 || !poolSet.has(m.w)) continue;
    const cle = m.w.length + m.w[0];
    if (!cands.has(cle)) cands.set(cle, []);
    cands.get(cle).push(m);
  }

  const rand = rng(args.seed);
  const motDeArbre = (attempts, k, lettre, joues) => {
    let node = arbre[`${k}${lettre}`];
    if (!node || !node.w) return null;
    for (const a of attempts) {
      if (!node.n) return null;
      node = node.n[String(a.code)];
      if (!node || !node.w) return null;
    }
    return joues.has(node.w) ? null : node.w;
  };

  let gagnes = 0, coupsTotal = 0, decTotal = 0, decArbre = 0;
  const profArbre = new Array(MAX_ATTEMPTS + 1).fill(0);
  let maxProfondeur = 0;
  const pertes = [];

  for (let partie = 0; partie < args.n; partie++) {
    const clesCand = [...cands.keys()];
    const cle = clesCand[Math.floor(rand() * clesCand.length)];
    const k = parseInt(cle[0], 10);
    const lettre = cle[1];
    const candsCle = cands.get(cle);
    const solution = candsCle[Math.floor(rand() * candsCle.length)];
    const pool = poolGlobal.filter(m => m.w.length === k && m.w[0] === lettre);

    const attempts = [];
    const joues = new Set();
    let gagne = false;
    for (let coup = 0; coup < MAX_ATTEMPTS; coup++) {
      const attemptsLeft = MAX_ATTEMPTS - coup;
      const poolLive = pool.filter(m => !joues.has(m.w));
      const wArbre = motDeArbre(attempts, k, lettre, joues);
      let mot, source;
      if (wArbre) {
        mot = wArbre; source = 'arbre';
      } else {
        let remaining = candsCle.filter(m => !joues.has(m.w));
        for (const a of attempts) {
          remaining = remaining.filter(s => feedbackCode(
            Uint8Array.from(a.word, c => c.charCodeAt(0) - 97), s.codes, k) === a.code);
        }
        if (!remaining.length) remaining = poolLive;  // repli comme le collecteur
        if (!remaining.length) break;
        mot = remaining.length <= attemptsLeft
          ? plusFrequent(remaining, freq).w
          : motEatt(poolLive, remaining, k, attemptsLeft, freq, 3000000, 8).w;
        source = 'live';
      }
      decTotal++;
      if (source === 'arbre') { decArbre++; profArbre[joues.size]++; maxProfondeur = Math.max(maxProfondeur, joues.size); }
      joues.add(mot);
      const code = feedbackCode(Uint8Array.from(mot, c => c.charCodeAt(0) - 97), solution.codes, k);
      attempts.push({ word: mot, code });
      if (code === 3 ** k - 1) { gagne = true; break; }
    }
    if (gagne) { gagnes++; coupsTotal += attempts.length; }
    else pertes.push(`${cle} ${solution.w} (${attempts.map(a => a.word).join(' → ')})`);
  }

  console.log(`Parties : ${args.n} — victoires : ${gagnes} (${(100 * gagnes / args.n).toFixed(1)} %)`);
  if (gagnes) console.log(`Coups moyens (gagnés) : ${(coupsTotal / gagnes).toFixed(3)}`);
  console.log(`Décisions : ${decTotal} — depuis l'arbre : ${decArbre} (${(100 * decArbre / Math.max(1, decTotal)).toFixed(1)} %) — live : ${decTotal - decArbre}`);
  console.log(`Profondeur d'arbre max utilisée : ${maxProfondeur} — décisions par niveau : ${profArbre.map((c, i) => `${i}:${c}`).join(' ')}`);
  if (pertes.length) console.log(`Pertes (${pertes.length}) :\n  ` + pertes.slice(0, 10).join('\n  '));
}

main();
