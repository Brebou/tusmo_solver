// ==UserScript==
// @name         Tusmo Reviewer
// @namespace    https://tusmo.fr/
// @version      0.1-reviewer
// @description  Revue de partie Tusmo, post-game uniquement : notation style échecs de chaque coup (!! brillant, ★ meilleur, 👍 bon, ✓ correct, ?! imprécision, ?? gaffe), score eatt + fréquence, top 5 des alternatives. Zéro triche : n'agit jamais pendant la partie.
// @match        *://tusmo.analogue-prod.com/*
// @match        *://tusmo.xyz/*
// @match        *://*.tusmo.xyz/*
// @match        *://www.tusmo.fr/*
// @match        *://*.tusmo.fr/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @connect      raw.githubusercontent.com
// ==/UserScript==

(function () {
  'use strict';

  // ==================== CONFIG ====================
  const DEBUG = true;
  const MAX_ATTEMPTS = 6;
  const DICO_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/mots_tusmo_coeur.txt';
  const SOLUTIONS_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/mots_solutions_coeur.txt';
  const FREQ_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/fr_freq.txt';
  const MAX_PAIRS = 3000000;
  const EATT_BITS = 12;
  const BIAS_OPEN = 0.01;
  const BIAS_MID = 0.032;
  const EPS = 0.01;          // zone d'ex æquo du critère eatt
  const QUASI = 0.05;        // « coups équivalents » pour le badge brillant
  // Seuils de notation (delta = E[joué] − E[meilleur], en coups attendus)
  const SEUIL_BON = 0.15;
  const SEUIL_CORRECT = 0.4;
  const SEUIL_IMPRECISION = 0.8;

  const log = (...a) => { if (DEBUG) console.log('[TusmoReviewer]', ...a); };
  const ACCENTS = /[\u0300-\u036f]/g;
  const sansDiacritiques = (m) => (m || '').toLowerCase().normalize('NFD').replace(ACCENTS, '');
  const A = 'abcdefghijklmnopqrstuvwxyz';
  const IDX = {}; for (let i = 0; i < 26; i++) IDX[A[i]] = i;

  // ==================== ÉTAT ====================
  let dico = null;          // [{w, codes}] mots proposables
  let solutionsSet = null;  // Set des solutions possibles
  let freq = null;          // Map mot -> rang (1 = le plus fréquent)
  let chargementEnCours = false;
  let overlayOuvert = false;

  let partieFinie = null;   // {k, lettre, attempts:[{word,result}], solution}
  let analyses = new Map(); // indice -> résultat d'analyse (cache)
  let idxAffiche = 0;

  // Dernière manche vue, pour détecter la fin de partie
  let derniereCle = null;
  let dernierNbEssais = 0;

  // ==================== NOTATION (style échecs) ====================
  // Le badge est un glyphe stylé, comme sur les sites d'échecs.
  function verdictDe(estMeilleur, delta, unique) {
    if (estMeilleur) {
      if (unique) return { glyph: '!!', label: 'Coup brillant !', cls: 'brillant' };
      return { glyph: '★', label: 'Meilleur coup', cls: 'meilleur' };
    }
    if (delta < SEUIL_BON) return { glyph: '👍', label: 'Bon coup', cls: 'bon' };
    if (delta < SEUIL_CORRECT) return { glyph: '✓', label: 'Coup correct', cls: 'correct' };
    if (delta < SEUIL_IMPRECISION) return { glyph: '?!', label: 'Imprécision', cls: 'imprecision' };
    return { glyph: '??', label: 'Gaffe…', cls: 'gaffe' };
  }

  // ==================== CHARGEMENT DES DONNÉES ====================
  function gmFetch(url) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest === 'function') {
        GM_xmlhttpRequest({ method: 'GET', url, onload: (r) => resolve(r.responseText), onerror: reject });
      } else {
        fetch(url).then(r => r.text()).then(resolve, reject);
      }
    });
  }

  async function chargerDonnees(maj) {
    if (dico || chargementEnCours) return;
    chargementEnCours = true;
    try {
      maj('Chargement du dictionnaire…');
      const brut = await gmFetch(DICO_URL);
      dico = [...new Set(brut.split(/\r?\n/).map(w => w.trim().toLowerCase()).filter(Boolean))]
        .filter(w => /^[a-z]+$/.test(w) && w.length >= 5 && w.length <= 9)
        .map(w => ({ w, codes: Uint8Array.from(w, c => c.charCodeAt(0) - 97) }));
      maj('Chargement des solutions possibles…');
      const sols = await gmFetch(SOLUTIONS_URL);
      solutionsSet = new Set(sols.split(/\r?\n/).map(w => w.trim().toLowerCase()).filter(Boolean));
      maj('Chargement des fréquences…');
      try {
        const ftxt = await gmFetch(FREQ_URL);
        freq = new Map();
        ftxt.split(/\r?\n/).forEach((ligne, i) => {
          const mot = ligne.split(' ')[0].trim().toLowerCase();
          if (mot && !freq.has(mot)) freq.set(mot, i + 1);
        });
      } catch (e) {
        freq = null;
        log('⚠️ fréquences indisponibles', e);
      }
      log(`📚 ${dico.length} mots, ${solutionsSet.size} solutions, ${freq ? freq.size : 0} fréquences`);
    } catch (e) {
      log('❌ chargement:', e);
      maj('Erreur de chargement — réessaie.');
    }
    chargementEnCours = false;
  }

  const rangDe = (m) => (freq ? (freq.get(m) ?? 1000000) : 0);

  // ==================== MOTEUR EATT (miroir du solveur) ====================
  function feedbackCode(g, s, k) {
    const cnt = new Int8Array(26);
    let code = 0, pow = 1;
    for (let i = 0; i < k; i++) {
      if (g[i] === s[i]) code += 2 * pow;
      else cnt[s[i]]++;
      pow *= 3;
    }
    for (let i = 0; i < k; i++) {
      if (g[i] !== s[i] && cnt[g[i]] > 0) { code += pow; cnt[g[i]]--; }
      pow *= 3;
    }
    return code;
  }

  function filtreParCode(remaining, mot, code, k) {
    const g = mot.codes, out = [];
    for (const s of remaining) if (feedbackCode(g, s.codes, k) === code) out.push(s);
    return out;
  }

  function statsFrequence(remaining, k) {
    const letterFreq = new Float64Array(26);
    const bigramFreq = new Map();
    for (const s of remaining) {
      for (let i = 0; i < k; i++) letterFreq[s.codes[i]]++;
      for (let i = 0; i < k - 1; i++) {
        const bg = s.w.slice(i, i + 2);
        bigramFreq.set(bg, (bigramFreq.get(bg) || 0) + 1);
      }
    }
    return { letterFreq, bigramFreq };
  }

  function scoreHeuristique(item, k, lf, bf) {
    const vus = new Set();
    let sc = 0;
    for (let i = 0; i < k; i++) {
      const c = item.codes[i];
      if (!vus.has(c)) { sc += lf[c]; vus.add(c); }
    }
    for (let i = 0; i < k - 1; i++) sc += 0.5 * (bf.get(item.w.slice(i, i + 2)) || 0);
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

  // Scan eatt complet : renvoie le top N des coups triés par E croissant
  // (départage fréquence dans la zone EPS), + Ebest + nb de quasi-ex æquo.
  function eattTop(pool, remaining, k, attemptsLeft, topN) {
    const W = prefiltrer(pool, remaining, k, MAX_PAIRS);
    const nClasses = 3 ** k;
    const classes = new Int32Array(nClasses);
    const toutVert = nClasses - 1;
    const N = remaining.length;
    const invN = 1 / N;
    const candidats = new Set(remaining.map(s => s.w));
    const f = (n) => (n <= 1 ? 1 : 1 + Math.log2(n) / EATT_BITS);
    const coup = MAX_ATTEMPTS - attemptsLeft;
    const biais = coup <= 0 ? BIAS_OPEN : BIAS_MID;
    let rangBest = Infinity;
    if (freq && biais > 0) {
      for (const s of remaining) {
        const r = freq.get(s.w);
        if (r !== undefined && r < rangBest) rangBest = r;
      }
    }
    const scores = [];
    for (const m of W) {
      classes.fill(0);
      for (const s of remaining) classes[feedbackCode(m.codes, s.codes, k)]++;
      let E = 1, maxLose = 0;
      for (let c = 0; c < nClasses; c++) {
        const cnt = classes[c];
        if (!cnt) continue;
        E += (cnt * invN) * f(cnt);
        if (c !== toutVert && cnt > maxLose) maxLose = cnt;
      }
      if (candidats.has(m.w)) E -= invN;
      const r = rangDe(m.w);
      let Eaj = E;
      if (rangBest !== Infinity) {
        const ratio = r <= rangBest ? 1 : rangBest / r;
        Eaj = E * (1 + biais * (1 - ratio));
      }
      scores.push({ mot: m, E: Eaj, Ebrut: E, maxLose });
    }
    scores.sort((a, b) => a.E - b.E || rangDe(a.mot.w) - rangDe(b.mot.w));
    const Ebest = scores.length ? scores[0].E : null;
    let nbQuasi = 0;
    if (Ebest !== null) for (const s of scores) { if (s.E <= Ebest + QUASI) nbQuasi++; else break; }
    return { top: scores.slice(0, topN), Ebest, nbQuasi, total: scores.length };
  }

  // E du mot joué, calculé indépendamment (même critère, sans biais relatif).
  function eDuMot(mot, remaining, k) {
    const nClasses = 3 ** k;
    const classes = new Int32Array(nClasses);
    const toutVert = nClasses - 1;
    const N = remaining.length;
    const invN = 1 / N;
    const item = { w: mot, codes: Uint8Array.from(mot, c => c.charCodeAt(0) - 97) };
    for (const s of remaining) classes[feedbackCode(item.codes, s.codes, k)]++;
    let E = 1, maxLose = 0;
    for (let c = 0; c < nClasses; c++) {
      const cnt = classes[c];
      if (!cnt) continue;
      E += (cnt * invN) * (1 + Math.log2(cnt) / EATT_BITS);
      if (c !== toutVert && cnt > maxLose) maxLose = cnt;
    }
    const candidat = remaining.some(s => s.w === mot);
    if (candidat) E -= invN;
    return { E, maxLose, candidat };
  }

  // ==================== LECTURE DE GRILLE (v7.6) ====================
  const STATE_CLASSES = {
    active: new Set(['bg-sky-600', 'guessing', 'active', 'current']),
    found:  new Set(['r', 'bg-blue-primary', 'correct', 'bien']),
    wrong:  new Set(['y', 'present', 'mal', 'yellow']),
    absent: new Set(['-', 'absent', 'wrong'])
  };

  function cellClassTokens(el) {
    const cls = typeof el.className === 'string' ? el.className : '';
    return cls.toLowerCase().trim().split(/\s+/).filter(Boolean);
  }

  function cellState(cell) {
    const els = [cell, ...cell.querySelectorAll('*')];
    for (const el of els) {
      for (const c of cellClassTokens(el)) {
        if (STATE_CLASSES.active.has(c)) return -2;
        if (STATE_CLASSES.found.has(c)) return 1;
        if (STATE_CLASSES.wrong.has(c)) return 2;
        if (STATE_CLASSES.absent.has(c)) return 0;
      }
    }
    for (const el of els) {
      let bg;
      try { bg = getComputedStyle(el).backgroundColor; } catch (e) { continue; }
      if (!bg) continue;
      const m = bg.match(/[\d.]+/g);
      if (!m || m.length < 3) continue;
      if (m.length >= 4 && Number(m[3]) === 0) continue;
      const [r, g, b] = m.map(Number);
      if (r > 90 && g > 120 && b < 120) return 2;
      if (r > 120 && r > g + 40 && r > b + 40) return 1;
      if (r < 90 && g < 90 && b < 90) return 0;
      if (b > 130 && b > r + 40 && b > g + 20) return (g > 110) ? -2 : 1;
    }
    return -1;
  }

  function median(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  }

  function collectCells() {
    const cells = [...document.querySelectorAll('.cell-content')];
    if (cells.length >= 8) {
      return cells.filter(c => {
        const r = c.getBoundingClientRect();
        return r.width > 5 && r.top < window.innerHeight + 100 && r.bottom > -100;
      });
    }
    const cand = [];
    for (const el of document.querySelectorAll('div, span')) {
      const txt = (el.textContent || '').trim();
      if (txt.length > 2) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 18 || r.width > 100 || r.height < 18 || r.height > 100) continue;
      if (r.top > window.innerHeight + 100 || r.bottom < -100) continue;
      if (Math.abs(r.width - r.height) > Math.max(14, r.width * 0.35)) continue;
      cand.push(el);
    }
    const set = new Set(cand);
    return cand.filter(el => !el.parentElement || !set.has(el.parentElement));
  }

  function buildBoards(cells) {
    if (!cells.length) return [];
    const infos = cells.map(el => {
      const r = el.getBoundingClientRect();
      return { el, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    }).sort((a, b) => a.y - b.y || a.x - b.x);
    const w = median(infos.map(i => i.w)) || 40;
    const h = median(infos.map(i => i.h)) || 40;
    const lines = [];
    let line = [];
    for (const i of infos) {
      if (line.length && Math.abs(i.y - line[0].y) > h * 0.6) { lines.push(line); line = []; }
      line.push(i);
    }
    if (line.length) lines.push(line);
    const segs = [];
    for (const l of lines) {
      l.sort((a, b) => a.x - b.x);
      let seg = [];
      for (const i of l) {
        if (seg.length && i.x - seg[seg.length - 1].x > w * 1.8) { segs.push(seg); seg = []; }
        seg.push(i);
      }
      if (seg.length) segs.push(seg);
    }
    const boards = [];
    for (const seg of segs) {
      const x0 = seg[0].x - seg[0].w / 2;
      const last = boards.find(b =>
        b.k === seg.length &&
        Math.abs(b.x0 - x0) < w * 0.8 &&
        seg[0].y > b.rows[b.rows.length - 1][0].y - h * 0.5 &&
        Math.abs(seg[0].y - b.rows[b.rows.length - 1][0].y) < h * 3.2
      );
      if (last) last.rows.push(seg);
      else boards.push({ k: seg.length, x0, rows: [seg] });
    }
    return boards.filter(b => b.k >= 4 && b.k <= 9 && b.rows.length >= 2 && b.rows.length <= 8);
  }

  function pickPlayerBoard(boards) {
    let best = null, bestScore = -Infinity;
    for (const b of boards) {
      let active = 0, played = 0, letters = 0;
      for (const row of b.rows) {
        for (const c of row) {
          if ((c.el.textContent || '').trim()) letters++;
          const st = cellState(c.el);
          if (st === -2) active++;
          else if (st >= 0) played++;
        }
      }
      const score = active * 1000 + played * 10 + letters + b.rows.length;
      if (score > bestScore) { bestScore = score; best = b; }
    }
    return best;
  }

  function readGrid() {
    const cells = collectCells();
    if (!cells.length) return null;
    const boards = buildBoards(cells);
    if (!boards.length) return null;
    const board = pickPlayerBoard(boards);
    if (!board) return null;
    const k = board.k;
    const attempts = [];
    let startLetter = null;
    let activeLine = '';
    const lignes = [];
    for (const row of board.rows) {
      const letters = row.map(c => sansDiacritiques((c.el.textContent || '').trim()));
      if (!letters.some(Boolean)) { lignes.push(null); continue; }
      if (startLetter === null && letters[0]) startLetter = letters[0];
      lignes.push({ word: letters.join(''), states: row.map(c => cellState(c.el)) });
    }
    for (let i = 0; i < lignes.length; i++) {
      const l = lignes[i];
      if (!l) continue;
      const { word, states } = l;
      if (states.includes(-2) || (word.length > 1 && !states.some(s => s >= 0))) {
        activeLine = word;
        continue;
      }
      if (word.length !== k || !/^[a-z]+$/.test(word)) continue;
      const suivante = lignes[i + 1];
      const confirmee = suivante ? Boolean(suivante.word[0]) : states.slice(1).some(s => s === 1 || s === 2);
      if (!confirmee) { activeLine = word; continue; }
      attempts.push({ word, result: states.map(s => (s === -1 ? 0 : s)) });
    }
    return { k, startLetter, attempts, activeLine };
  }

  // ==================== DÉTECTION DE FIN DE MANCHE ====================
  function surveiller() {
    if (overlayOuvert) return;
    let grid;
    try { grid = readGrid(); } catch (e) { return; }
    if (!grid || grid.startLetter === null || !grid.attempts.length) return;
    const cle = grid.k + grid.startLetter;
    if (cle !== derniereCle || grid.attempts.length < dernierNbEssais) {
      derniereCle = cle;
      dernierNbEssais = grid.attempts.length;
      return;
    }
    dernierNbEssais = grid.attempts.length;
    const derniere = grid.attempts[grid.attempts.length - 1];
    if (!derniere.result.every(r => r === 1)) return;
    const signature = grid.k + grid.startLetter + '|' + grid.attempts.map(a => a.word).join(',');
    if (partieFinie && partieFinie.signature === signature) return;
    partieFinie = {
      k: grid.k, lettre: grid.startLetter,
      attempts: grid.attempts.map(a => ({ word: a.word, result: a.result })),
      solution: derniere.word, signature
    };
    analyses.clear();
    idxAffiche = 0;
    log(`🏁 Manche terminée : « ${partieFinie.solution} » en ${partieFinie.attempts.length} coup(s) — prête pour la revue`);
    mettreAJourLanceur(true);
  }

  // ==================== ANALYSE D'UN COUP ====================
  function remainingAvant(i, partie) {
    let rem = dico.filter(m => m.w.length === partie.k && m.w[0] === partie.lettre && solutionsSet.has(m.w));
    for (let j = 0; j < i; j++) {
      const a = partie.attempts[j];
      const item = { w: a.word, codes: Uint8Array.from(a.word, c => c.charCodeAt(0) - 97) };
      const code = feedbackCode(item.codes, Uint8Array.from(partie.solution, c => c.charCodeAt(0) - 97), partie.k);
      rem = filtreParCode(rem, item, code, partie.k);
      if (!rem.length) break;
    }
    return rem;
  }

  async function analyserCoup(i, partie, maj) {
    const cle = i;
    if (analyses.has(cle)) return analyses.get(cle);
    await chargerDonnees(maj);
    if (!dico) return null;
    maj(`Analyse du coup ${i + 1}…`);
    await new Promise(r => setTimeout(r, 30)); // laisse le spinner s'afficher
    const pool = dico.filter(m => m.w.length === partie.k && m.w[0] === partie.lettre);
    const remaining = remainingAvant(i, partie);
    if (!remaining.length) return null;
    const motJoue = partie.attempts[i].word;
    const scan = eattTop(pool, remaining, partie.k, MAX_ATTEMPTS - i, 5);
    if (scan.Ebest === null) return null;
    const joue = eDuMot(motJoue, remaining, partie.k);
    const gagne = i === partie.attempts.length - 1;
    const estMeilleur = joue.E <= scan.Ebest + EPS;
    const unique = scan.nbQuasi <= 1;
    const delta = Math.max(0, joue.E - scan.Ebest);
    const verdict = gagne && estMeilleur
      ? verdictDe(true, 0, unique)
      : verdictDe(estMeilleur, delta, unique);
    const alternatives = scan.top.map(t => {
      const estBest = t.E <= scan.Ebest + EPS;
      return {
        mot: t.mot.w,
        E: t.E,
        verdict: verdictDe(estBest, Math.max(0, t.E - scan.Ebest), scan.nbQuasi <= 1),
        joue: t.mot.w === motJoue,
      };
    });
    const res = {
      motJoue, E: joue.E, Ebest: scan.Ebest, delta, verdict, gagne,
      alternatives, nbCandidats: remaining.length,
      rang: rangDe(motJoue),
      meilleur: scan.top.length ? scan.top[0].mot.w : null,
    };
    analyses.set(cle, res);
    return res;
  }

  // ==================== UI : THÈME ====================
  const CSS = `
  .tr-lanceur{position:fixed;bottom:16px;right:16px;z-index:999990;display:flex;align-items:center;gap:8px;
    padding:10px 16px;border-radius:999px;border:1px solid rgba(139,92,246,.45);cursor:pointer;
    background:linear-gradient(135deg,#141a33,#1c1440);color:#eaf2ff;
    font:600 13px/1 system-ui,sans-serif;box-shadow:0 0 18px rgba(139,92,246,.35),0 4px 14px rgba(0,0,0,.5);
    transition:transform .15s ease, box-shadow .15s ease;user-select:none}
  .tr-lanceur:hover{transform:translateY(-2px);box-shadow:0 0 26px rgba(34,211,238,.5),0 6px 18px rgba(0,0,0,.55)}
  .tr-lanceur .tr-pastille{min-width:20px;height:20px;padding:0 5px;border-radius:999px;background:linear-gradient(135deg,#22d3ee,#8b5cf6);
    color:#08101f;font:800 11px/20px system-ui;text-align:center;box-shadow:0 0 10px rgba(34,211,238,.6)}
  .tr-lanceur.tr-pret{border-color:rgba(34,211,238,.6);box-shadow:0 0 22px rgba(34,211,238,.45),0 4px 14px rgba(0,0,0,.5)}

  .tr-overlay{position:fixed;inset:0;z-index:999999;background:radial-gradient(1200px 800px at 70% -10%,rgba(139,92,246,.16),transparent 60%),
    radial-gradient(900px 700px at 10% 110%,rgba(34,211,238,.12),transparent 60%),#0b0e1a;
    color:#eaf2ff;font:14px/1.5 system-ui,sans-serif;display:flex;flex-direction:column;overflow-y:auto;
    animation:tr-fade .25s ease}
  @keyframes tr-fade{from{opacity:0}to{opacity:1}}
  @keyframes tr-slide{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
  @keyframes tr-pop{0%{transform:scale(.6);opacity:0}70%{transform:scale(1.12)}100%{transform:scale(1);opacity:1}}
  @keyframes tr-spin{to{transform:rotate(360deg)}}

  .tr-head{display:flex;align-items:center;gap:14px;padding:18px 28px;border-bottom:1px solid rgba(255,255,255,.07);
    position:sticky;top:0;background:rgba(11,14,26,.82);backdrop-filter:blur(10px);z-index:5}
  .tr-titre{font-size:17px;font-weight:800;letter-spacing:.4px}
  .tr-titre .tr-sol{color:#22d3ee;text-shadow:0 0 14px rgba(34,211,238,.45)}
  .tr-sous{opacity:.65;font-size:12.5px}
  .tr-fermer{margin-left:auto;width:38px;height:38px;border-radius:12px;border:1px solid rgba(255,255,255,.12);
    background:rgba(255,255,255,.04);color:#eaf2ff;font-size:17px;cursor:pointer;transition:background .15s,transform .15s}
  .tr-fermer:hover{background:rgba(232,121,249,.15);transform:rotate(90deg)}

  .tr-strip{display:flex;gap:10px;padding:16px 28px;flex-wrap:wrap}
  .tr-case{width:52px;height:60px;border-radius:14px;border:1px solid rgba(255,255,255,.1);cursor:pointer;
    background:rgba(255,255,255,.035);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;
    transition:transform .15s,box-shadow .15s,border-color .15s}
  .tr-case:hover{transform:translateY(-3px)}
  .tr-case.active{border-color:rgba(34,211,238,.7);box-shadow:0 0 16px rgba(34,211,238,.35);transform:translateY(-3px)}
  .tr-case .tr-mot{font:700 11px/1 monospace;color:#9aa6c8}
  .tr-case .tr-glyph{font-size:19px;line-height:1.1}
  .tr-case .tr-num{font:600 9px/1 system-ui;color:#5b6584}

  .tr-corps{flex:1;display:flex;align-items:flex-start;justify-content:center;padding:6px 28px 40px}
  .tr-carte{width:min(760px,100%);background:linear-gradient(160deg,rgba(255,255,255,.045),rgba(255,255,255,.015));
    border:1px solid rgba(255,255,255,.09);border-radius:22px;padding:26px 30px;animation:tr-slide .3s ease;
    box-shadow:0 10px 40px rgba(0,0,0,.45)}
  .tr-nav{display:flex;align-items:center;gap:14px;justify-content:space-between;margin-bottom:18px}
  .tr-fleche{width:44px;height:44px;border-radius:14px;border:1px solid rgba(255,255,255,.12);cursor:pointer;
    background:rgba(255,255,255,.04);color:#eaf2ff;font-size:19px;transition:background .15s,transform .15s;flex:none}
  .tr-fleche:hover:not(:disabled){background:rgba(139,92,246,.2);transform:scale(1.06)}
  .tr-fleche:disabled{opacity:.25;cursor:default}
  .tr-progress{flex:1;height:6px;border-radius:999px;background:rgba(255,255,255,.07);overflow:hidden}
  .tr-progress i{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,#22d3ee,#8b5cf6,#e879f9);
    transition:width .45s cubic-bezier(.22,1,.36,1);box-shadow:0 0 10px rgba(139,92,246,.55)}
  .tr-compte{font:600 12px/1 system-ui;color:#9aa6c8;white-space:nowrap}

  .tr-coup{display:flex;align-items:center;gap:16px;margin-bottom:6px}
  .tr-badge{width:58px;height:58px;border-radius:16px;display:flex;align-items:center;justify-content:center;
    font:800 22px/1 system-ui;flex:none;animation:tr-pop .35s ease}
  .tr-badge.brillant{background:radial-gradient(circle at 30% 25%,rgba(34,211,238,.35),rgba(34,211,238,.08));color:#67e8f9;
    border:1.5px solid #22d3ee;box-shadow:0 0 20px rgba(34,211,238,.5);text-shadow:0 0 12px rgba(34,211,238,.8)}
  .tr-badge.meilleur{background:radial-gradient(circle at 30% 25%,rgba(52,211,153,.3),rgba(52,211,153,.06));color:#6ee7b7;
    border:1.5px solid #34d399;box-shadow:0 0 16px rgba(52,211,153,.4)}
  .tr-badge.bon{background:rgba(52,211,153,.12);color:#a7f3d0;border:1.5px solid rgba(52,211,153,.6)}
  .tr-badge.correct{background:rgba(34,211,238,.1);color:#a5f3fc;border:1.5px solid rgba(34,211,238,.5)}
  .tr-badge.imprecision{background:rgba(251,191,36,.12);color:#fcd34d;border:1.5px solid rgba(251,191,36,.55)}
  .tr-badge.gaffe{background:rgba(248,113,113,.12);color:#fca5a5;border:1.5px solid rgba(248,113,113,.6)}
  .tr-motgros{font:800 34px/1 monospace;letter-spacing:2px;text-transform:uppercase}
  .tr-verdictlabel{font:600 13px/1 system-ui;opacity:.8;margin-top:5px}

  .tr-bloc{margin-top:20px}
  .tr-barre-titre{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px}
  .tr-barre-titre b{font:700 12px/1 system-ui;letter-spacing:1px;color:#9aa6c8;text-transform:uppercase}
  .tr-barre-titre span{font:600 12px/1 monospace;color:#eaf2ff}
  .tr-piste{height:14px;border-radius:999px;background:rgba(255,255,255,.06);overflow:hidden;position:relative}
  .tr-piste i{display:block;height:100%;border-radius:999px;width:0;
    transition:width .7s cubic-bezier(.22,1,.36,1)}
  .tr-piste .score{background:linear-gradient(90deg,#22d3ee,#8b5cf6);box-shadow:0 0 12px rgba(34,211,238,.55)}
  .tr-piste .freq{background:linear-gradient(90deg,#e879f9,#fb7185);box-shadow:0 0 12px rgba(232,121,249,.5)}

  .tr-alt-titre{margin:26px 0 10px;font:700 13px/1 system-ui;letter-spacing:1px;color:#9aa6c8;text-transform:uppercase}
  .tr-alt{display:flex;align-items:center;gap:12px;padding:9px 12px;border-radius:14px;margin-bottom:7px;
    background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.06);animation:tr-slide .3s ease both}
  .tr-alt:nth-child(2){animation-delay:.04s}.tr-alt:nth-child(3){animation-delay:.08s}
  .tr-alt:nth-child(4){animation-delay:.12s}.tr-alt:nth-child(5){animation-delay:.16s}.tr-alt:nth-child(6){animation-delay:.2s}
  .tr-alt.meilleur{border-color:rgba(52,211,153,.45);background:rgba(52,211,153,.06)}
  .tr-alt.joue{border-color:rgba(232,121,249,.55);background:rgba(232,121,249,.07)}
  .tr-badge.mini{width:34px;height:34px;border-radius:10px;font-size:14px;animation:none;flex:none}
  .tr-alt .tr-w{font:700 16px/1 monospace;width:120px;letter-spacing:1px}
  .tr-alt .tr-w i{display:block;font:500 10px/1.4 system-ui;font-style:normal;color:#5b6584;letter-spacing:0}
  .tr-mini-piste{flex:1;display:flex;flex-direction:column;gap:4px}
  .tr-mini-piste .tr-piste{height:8px}
  .tr-valeurs{font:600 11px/1.4 monospace;color:#9aa6c8;width:118px;text-align:right;white-space:nowrap}

  .tr-spinner{display:flex;flex-direction:column;align-items:center;gap:14px;padding:60px 0}
  .tr-spinner .tr-roue{width:44px;height:44px;border-radius:50%;border:3px solid rgba(255,255,255,.1);
    border-top-color:#22d3ee;border-right-color:#8b5cf6;animation:tr-spin .8s linear infinite}
  .tr-note{opacity:.55;font-size:12px;margin-top:18px;text-align:center}
  .tr-erreur{padding:40px;text-align:center;opacity:.8}
  `;

  function badgeHTML(v, mini) {
    return `<div class="tr-badge ${v.cls}${mini ? ' mini' : ''}" title="${v.label}">${v.glyph}</div>`;
  }

  function barrePiste(valeur, cls) {
    return `<div class="tr-piste"><i class="${cls}" data-cible="${Math.round(valeur)}"></i></div>`;
  }

  function largeurScore(E, Ebest) {
    // Barre de qualité : 100 % pour le meilleur E, plus courte quand E s'éloigne.
    if (!isFinite(E) || E <= 0) return 0;
    return Math.max(6, Math.min(100, 100 * Ebest / E));
  }

  function largeurFreq(rang) {
    if (!rang) return 0;
    return Math.max(3, Math.min(100, 100 * (1 - Math.log10(rang) / 6)));
  }

  function texteRang(rang) {
    if (!rang) return 'fréquence indisponible';
    return rang >= 1000000 ? 'hors base fréquence' : `rang ${rang.toLocaleString('fr-FR')}`;
  }

  // ==================== UI : OVERLAY ====================
  let overlayEl = null;

  function mettreAJourLanceur(pret) {
    const btn = document.getElementById('tr-lanceur');
    if (!btn) return;
    btn.classList.toggle('tr-pret', !!pret);
    const pastille = btn.querySelector('.tr-pastille');
    if (pastille) pastille.textContent = pret ? '1' : '·';
  }

  function ouvrirOverlay() {
    if (overlayEl) fermerOverlay();
    analyses.clear();
    idxAffiche = 0;
    overlayOuvert = true;
    overlayEl = document.createElement('div');
    overlayEl.className = 'tr-overlay';
    overlayEl.innerHTML = `
      <style>${CSS}</style>
      <div class="tr-head">
        <div>
          <div class="tr-titre">🔍 Revue de partie</div>
          <div class="tr-sous" id="tr-sous">Préparation…</div>
        </div>
        <button class="tr-fermer" id="tr-fermer" title="Fermer (Échap)">✕</button>
      </div>
      <div class="tr-strip" id="tr-strip"></div>
      <div class="tr-corps"><div class="tr-carte" id="tr-carte"></div></div>
    `;
    document.body.appendChild(overlayEl);
    overlayEl.querySelector('#tr-fermer').onclick = fermerOverlay;
    document.addEventListener('keydown', touchesGlobales);
    rendreTout();
  }

  function fermerOverlay() {
    overlayOuvert = false;
    if (overlayEl) { overlayEl.remove(); overlayEl = null; }
    document.removeEventListener('keydown', touchesGlobales);
    mettreAJourLanceur(!!partieFinie);
  }

  function touchesGlobales(e) {
    if (!overlayOuvert) return;
    if (e.key === 'Escape') fermerOverlay();
    else if (e.key === 'ArrowLeft') naviguer(-1);
    else if (e.key === 'ArrowRight') naviguer(1);
  }

  function naviguer(dir) {
    if (!partieFinie) return;
    const n = partieFinie.attempts.length;
    const next = idxAffiche + dir;
    if (next < 0 || next >= n) return;
    idxAffiche = next;
    rendreTout();
  }

  function rendreTout() {
    if (!overlayEl || !partieFinie) return;
    const p = partieFinie;
    overlayEl.querySelector('#tr-sous').innerHTML =
      `Solution <span class="tr-sol">« ${p.solution} »</span> · ${p.k} lettres, départ « ${p.lettre} » · trouvée en ${p.attempts.length} coup(s)`;
    const strip = overlayEl.querySelector('#tr-strip');
    strip.innerHTML = '';
    p.attempts.forEach((a, i) => {
      const div = document.createElement('div');
      div.className = 'tr-case' + (i === idxAffiche ? ' active' : '');
      const cached = analyses.get(i);
      div.innerHTML = `<div class="tr-glyph">${cached ? cached.verdict.glyph : '…'}</div>
        <div class="tr-mot">${a.word}</div><div class="tr-num">#${i + 1}</div>`;
      div.onclick = () => { idxAffiche = i; rendreTout(); };
      strip.appendChild(div);
    });
    rendreCarte();
  }

  async function rendreCarte() {
    const carte = overlayEl.querySelector('#tr-carte');
    if (!carte || !partieFinie) return;
    const p = partieFinie;
    const i = idxAffiche;
    const n = p.attempts.length;
    const spinner = `<div class="tr-spinner"><div class="tr-roue"></div><div id="tr-maj">Préparation de l'analyse…</div></div>`;
    carte.innerHTML = `
      <div class="tr-nav">
        <button class="tr-fleche" id="tr-prev" ${i === 0 ? 'disabled' : ''} title="Coup précédent (←)">‹</button>
        <div class="tr-progress"><i style="width:${Math.round(100 * (i + 1) / n)}%"></i></div>
        <div class="tr-compte">Coup ${i + 1} / ${n}</div>
        <button class="tr-fleche" id="tr-next" ${i === n - 1 ? 'disabled' : ''} title="Coup suivant (→)">›</button>
      </div>
      ${spinner}
    `;
    carte.querySelector('#tr-prev').onclick = () => naviguer(-1);
    carte.querySelector('#tr-next').onclick = () => naviguer(1);

    const maj = (txt) => {
      const el = carte.querySelector('#tr-maj');
      if (el) el.textContent = txt;
    };
    const res = await analyserCoup(i, p, maj);
    // L'utilisateur a pu naviguer pendant le calcul : on abandonne le rendu.
    if (!overlayEl || idxAffiche !== i) return;
    if (!res) {
      carte.innerHTML = '<div class="tr-erreur">Analyse indisponible pour ce coup (mot hors dictionnaire ?).</div>';
      return;
    }

    const altLignes = res.alternatives.map(a => `
      <div class="tr-alt${a.mot === res.meilleur ? ' meilleur' : ''}${a.joue ? ' joue' : ''}">
        ${badgeHTML(a.verdict, true)}
        <div class="tr-w">${a.mot}${a.joue ? '<i>← ton coup</i>' : (a.mot === res.meilleur ? '<i>le meilleur ici</i>' : '')}</div>
        <div class="tr-mini-piste">
          ${barrePiste(largeurScore(a.E, res.Ebest), 'score')}
          ${barrePiste(largeurFreq(rangDe(a.mot)), 'freq')}
        </div>
        <div class="tr-valeurs">E ${a.E.toFixed(2)} · ${texteRang(rangDe(a.mot))}</div>
      </div>`).join('');

    carte.innerHTML = `
      <div class="tr-nav">
        <button class="tr-fleche" id="tr-prev" ${i === 0 ? 'disabled' : ''} title="Coup précédent (←)">‹</button>
        <div class="tr-progress"><i style="width:${Math.round(100 * (i + 1) / n)}%"></i></div>
        <div class="tr-compte">Coup ${i + 1} / ${n}</div>
        <button class="tr-fleche" id="tr-next" ${i === n - 1 ? 'disabled' : ''} title="Coup suivant (→)">›</button>
      </div>
      <div class="tr-coup">
        ${badgeHTML(res.verdict)}
        <div>
          <div class="tr-motgros">${res.motJoue}</div>
          <div class="tr-verdictlabel">${res.verdict.label}${res.gagne ? ' · coup gagnant 🎯' : ''} · ${res.nbCandidats} candidat(s) possible(s) à ce moment</div>
        </div>
      </div>
      <div class="tr-bloc">
        <div class="tr-barre-titre"><b>Score eatt</b><span>${res.E.toFixed(2)} coups attendus (meilleur : ${res.Ebest.toFixed(2)})</span></div>
        ${barrePiste(largeurScore(res.E, res.Ebest), 'score')}
      </div>
      <div class="tr-bloc">
        <div class="tr-barre-titre"><b>Fréquence du mot</b><span>${texteRang(res.rang)}</span></div>
        ${barrePiste(largeurFreq(res.rang), 'freq')}
      </div>
      <div class="tr-alt-titre">Les 5 meilleurs coups ici</div>
      ${altLignes || '<div class="tr-erreur">Analyse indisponible pour ce coup.</div>'}
      <div class="tr-note">Barre haute = score eatt (100 % = le meilleur coup) · barre basse = fréquence (log, 1 = mot le plus courant du français) · ← → pour naviguer</div>
    `;
    carte.querySelector('#tr-prev').onclick = () => naviguer(-1);
    carte.querySelector('#tr-next').onclick = () => naviguer(1);
    // Animation des barres : partir de 0 puis atteindre la cible.
    requestAnimationFrame(() => {
      carte.querySelectorAll('.tr-piste i').forEach(el => { el.style.width = el.dataset.cible + '%'; });
    });
    rendreStripApresAnalyse();
  }

  function rendreStripApresAnalyse() {
    if (!overlayEl || !partieFinie) return;
    const cases = overlayEl.querySelectorAll('.tr-case');
    partieFinie.attempts.forEach((a, i) => {
      const cached = analyses.get(i);
      const glyph = cases[i] && cases[i].querySelector('.tr-glyph');
      if (glyph && cached) glyph.textContent = cached.verdict.glyph;
    });
  }

  // ==================== INIT ====================
  async function init() {
    const lanceur = document.createElement('div');
    lanceur.className = 'tr-lanceur';
    lanceur.id = 'tr-lanceur';
    lanceur.innerHTML = `<span>🔍 Review</span><span class="tr-pastille">·</span>`;
    lanceur.onclick = async () => {
      if (!partieFinie) {
        lanceur.querySelector('span').textContent = 'Termine une manche d\'abord 🙂';
        setTimeout(() => { const s = lanceur.querySelector('span'); if (s) s.textContent = '🔍 Review'; }, 1800);
        return;
      }
      ouvrirOverlay();
    };
    document.body.appendChild(lanceur);

    let timer = null;
    new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(surveiller, 400);
    }).observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    setInterval(surveiller, 1500);
    log('Prêt — joue une manche, la revue arrivera à la fin 🎬');
  }

  if (document.readyState !== 'loading') init();
  else window.addEventListener('DOMContentLoaded', init);
})();
