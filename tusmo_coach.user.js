// ==UserScript==
// @name         Tusmo Coach
// @namespace    https://tusmo.fr/
// @version      1.2-coach
// @description  Bot pédagogique Tusmo : vous jouez, le coach note chaque coup (écart au meilleur coup eatt), donne des indices progressifs et un récap de fin de manche
// @match        *://tusmo.analogue-prod.com/*
// @match        *://tusmo.xyz/*
// @match        *://*.tusmo.xyz/*
// @match        *://www.tusmo.fr/*
// @match        *://*.tusmo.fr/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @connect      raw.githubusercontent.com
// ==/UserScript==

(function () {
  'use strict';

  // ==================== CONFIG ====================
  const DEBUG = true;
  const MAX_ATTEMPTS = 6;
  // Listes coeur (precision) : le coach enseigne sur le vocabulaire validé Tusmo.
  const WORDS_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/mots_tusmo_coeur.txt';
  const SOLUTIONS_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/mots_solutions_coeur.txt';
  const OUVREURS_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/ouvreurs.json';
  const FREQ_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/fr_freq_complet.txt';
  const FREQ_URL_REPLI = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/fr_freq.txt';
  const MAX_PAIRS = 3000000;
  const EATT_BITS = 12;
  // Biais de fréquence DYNAMIQUE (même sélection que eattWord du solveur) :
  // quasi nul à l'ouverture, renforcé à partir du coup 2.
  const EATT_FREQ_BIAS_OUVERTURE = 0.01;  // coup 1
  const EATT_FREQ_BIAS = 0.032;           // coups 2+ (optimum du sweep fin, valide sur 4 tirages)
  // Seuils de notation : delta = E[coups|ton mot] − E[coups|meilleur mot]
  const SEUIL_BON = 0.25;
  const SEUIL_DISCUTABLE = 0.7;
  const STATS_KEY = 'tusmo_coach_stats';
  const MODE_KEY = 'tusmo_coach_mode';

  // ==================== GLOBAL STATE ====================
  let tousLesMots = [];
  let motsSolutions = [];
  let codesMots = new Map();
  let TABLE_OUVREURS = null;
  let FREQ = null;
  let currentStartLetter = null;
  let currentWordLength = 0;
  let lastAttemptCount = -1;
  // Partie en cours : { k, lettre, solution, notes: [{mot, delta, verdict, ...}] }
  let partie = null;
  let dernierAnalyse = null;   // dernière note affichée (carte)
  let dernierRecap = null;     // récap de la dernière manche terminée
  let derniereRevue = null;    // revue détaillée de la dernière manche (mode revue)
  let niveauIndice = 0;        // 0 = aucun, 1..3 = indices progressifs
  // Modes : 'live' (notes et indices pendant la manche) ou 'revue' (silence
  // pendant la manche, analyse complète une fois le mot trouvé).
  let modeCoach = 'live';
  try { modeCoach = localStorage.getItem(MODE_KEY) === 'revue' ? 'revue' : 'live'; } catch (e) {}

  // ==================== UTILS ====================
  const log = (...a) => { if (DEBUG) console.log('[TusmoCoach]', ...a); };
  const ACCENTS = /[\u0300-\u036f]/g;
  const sansDiacritiques = (m) => (m || '').toLowerCase().normalize('NFD').replace(ACCENTS, '');
  const A = 'abcdefghijklmnopqrstuvwxyz';
  const IDX = {}; for (let i = 0; i < 26; i++) IDX[A[i]] = i;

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

  async function chargerDonnees() {
    try {
      const txt = await gmFetch(WORDS_URL);
      tousLesMots = txt.split(/\r?\n/)
        .map(w => w.trim().toLowerCase())
        .filter(Boolean)
        .filter(m => /^[a-z]+$/.test(m))
        .sort();
      log(`📚 Mots (guesses) chargés: ${tousLesMots.length}`);
      try {
        const solTxt = await gmFetch(SOLUTIONS_URL);
        motsSolutions = solTxt.split(/\r?\n/)
          .map(w => w.trim().toLowerCase())
          .filter(Boolean)
          .filter(m => /^[a-z]+$/.test(m))
          .sort();
        log(`📚 Candidats solutions: ${motsSolutions.length}`);
      } catch (e) {
        log('⚠️ Liste des solutions indisponible:', e);
        motsSolutions = [];
      }
      try { TABLE_OUVREURS = JSON.parse(await gmFetch(OUVREURS_URL)); }
      catch (e) { log('⚠️ Ouvreurs précalculés indisponibles:', e); }
      try {
        FREQ = new Map();
        const remplirFreq = (txt) => txt.split(/\r?\n/).forEach((ligne, i) => {
          const mot = ligne.split(' ')[0].trim().toLowerCase();
          if (mot && !FREQ.has(mot)) FREQ.set(mot, i + 1);
        });
        try { remplirFreq(await gmFetch(FREQ_URL)); }
        catch (e1) {
          log('⚠️ Dataset fréquences complet indisponible, repli sur fr_freq.txt:', e1 && e1.message);
          remplirFreq(await gmFetch(FREQ_URL_REPLI));
        }
        log(`📖 Fréquences chargées: ${FREQ.size}`);
      } catch (e) { log('⚠️ Fréquences indisponibles:', e); }
    } catch (e) {
      log(`❌ Échec chargement des mots:`, e);
    }
  }


  // ============================================================
  // ==================== GRID READING (v6.4) ===================
  // ============================================================

    const STATE_CLASSES = {
    active: new Set(['bg-sky-600', 'guessing', 'active', 'current']), // ligne en cours de saisie
    found:  new Set(['r', 'bg-blue-primary', 'correct', 'bien']),     // bien placée
    wrong:  new Set(['y', 'present', 'mal', 'yellow']),               // mal placée
    absent: new Set(['-', 'absent', 'wrong'])                         // absente
  };

  function cellClassTokens(el) {
    const cls = typeof el.className === 'string' ? el.className : '';
    return cls.toLowerCase().trim().split(/\s+/).filter(Boolean);
  }

  function cellState(cell) {
    const els = [cell, ...cell.querySelectorAll('*')];

    // 1) Par classes (fiable quel que soit le thème / la palette)
    for (const el of els) {
      for (const c of cellClassTokens(el)) {
        if (STATE_CLASSES.active.has(c)) return -2;   // saisie en cours → PAS une tentative
        if (STATE_CLASSES.found.has(c)) return 1;
        if (STATE_CLASSES.wrong.has(c)) return 2;
        if (STATE_CLASSES.absent.has(c)) return 0;
      }
    }

    // 2) Fallback RGB — palette actuelle Tusmo : rouge = bien placée,
    //    jaune = mal placée, gris très foncé = absente, bleu clair = ligne active
    for (const el of els) {
      let bg;
      try { bg = getComputedStyle(el).backgroundColor; } catch (e) { continue; }
      const m = bg && bg.match(/[\d.]+/g);
      if (!m || m.length < 3) continue;
      const [r, g, b] = m.map(Number);
      if (r > 90 && g > 120 && b < 120) return 2;         // jaune / ocre
      if (r > 120 && r > g + 40 && r > b + 40) return 1;   // rouge (bien placée)
      if (r < 90 && g < 90 && b < 90) return 0;            // gris très foncé (absente)
      if (b > 130 && b > r + 40 && b > g + 20) {
        return (g > 110) ? -2 : 1;  // bleu clair = ligne active ; bleu = ancienne palette
      }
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
    // 2) Fallback générique : petits blocs quasi carrés contenant 0 à 2 caractères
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
    // si le parent d'une candidate est aussi candidate, garder le parent (dé-doublonnage)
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

    // 1) lignes visuelles (même hauteur à l'écran)
    const lines = [];
    let line = [];
    for (const i of infos) {
      if (line.length && Math.abs(i.y - line[0].y) > h * 0.6) { lines.push(line); line = []; }
      line.push(i);
    }
    if (line.length) lines.push(line);

    // 2) une ligne visuelle peut contenir plusieurs plateaux côte à côte
    //    → découpe sur les grands écarts horizontaux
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

    // 3) regrouper les segments en plateaux : même longueur, même x de départ, empilés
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

    // plateaux plausibles : 4 à 9 lettres (Tusmo = 6..9), 2 à 8 lignes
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
      // Le plateau du joueur : ligne de saisie active en priorité,
      // sinon le plateau avec le plus de cases colorées / de lettres.
      const score = active * 1000 + played * 10 + letters + b.rows.length;
      log(`🧩 Plateau ${b.k}×${b.rows.length} → actif:${active} joué:${played} lettres:${letters}`);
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
    let activeLine = '';  // lettres restées dans la ligne de saisie (ex: mot refusé)

    for (const row of board.rows) {
      const letters = row.map(c => sansDiacritiques((c.el.textContent || '').trim()));
      if (!letters.some(Boolean)) continue;
      if (startLetter === null && letters[0]) startLetter = letters[0];
      const word = letters.join('');
      const states = row.map(c => cellState(c.el));
      if (states.includes(-2)) {
        // ligne de saisie en cours → pas une tentative, mais on mémorise
        // son contenu (lettres restées après un refus de Tusmo)
        activeLine = word;
        continue;
      }
      if (word.length !== k || !/^[a-z]+$/.test(word)) continue;
      if (states.includes(-1)) continue;  // ligne sans couleur (ex: lettre offerte seule)
      attempts.push({ word, result: states });
    }

    return { k, startLetter, attempts, activeLine };
  }

  // Debug console : __TS_DEBUG() pour voir ce que le script détecte
  window.__TS_DEBUG = () => {
    const cells = collectCells();
    const boards = buildBoards(cells);
    return {
      nbCases: cells.length,
      plateaux: boards.map(b => ({ k: b.k, lignes: b.rows.length, x0: Math.round(b.x0) })),
      lu: readGrid()
    };
  };


  // ============================================================
  // ============ MOTEUR EATT (référence du coach) ==============
  // ============================================================
  // Codage entier du feedback (0 absente, 1 mal placée, 2 bien placée) —
  // identique au solveur et au serveur.
  const FEEDBACK_SCRATCH = new Int32Array(26);

  function codeDe(mot) {
    let c = codesMots.get(mot);
    if (!c) {
      c = Uint8Array.from(mot, ch => ch.charCodeAt(0) - 97);
      codesMots.set(mot, c);
    }
    return c;
  }

  function feedbackCode(g, s, k) {
    FEEDBACK_SCRATCH.fill(0);
    let code = 0, pow = 1;
    for (let i = 0; i < k; i++) {
      if (g[i] === s[i]) code += 2 * pow;
      else FEEDBACK_SCRATCH[s[i]]++;
      pow *= 3;
    }
    pow = 1;
    for (let i = 0; i < k; i++) {
      if (g[i] !== s[i] && FEEDBACK_SCRATCH[g[i]] > 0) { FEEDBACK_SCRATCH[g[i]]--; code += pow; }
      pow *= 3;
    }
    return code;
  }

  function codeDeTentative(attempt) {
    let code = 0, pow = 1;
    for (let i = 0; i < attempt.word.length; i++) {
      const st = attempt.result[i];
      code += (st === 1 ? 2 : st === 2 ? 1 : 0) * pow;
      pow *= 3;
    }
    return code;
  }

  function filtreParCode(remaining, guess, code, k) {
    const g = codeDe(guess);
    const out = [];
    for (const m of remaining) {
      if (feedbackCode(g, codeDe(m), k) === code) out.push(m);
    }
    return out;
  }

  function statsFrequence(remaining, k) {
    const letterFreq = new Array(26).fill(0);
    const bigramFreq = Object.create(null);
    for (const s of remaining) {
      for (let i = 0; i < k; i++) letterFreq[IDX[s[i]]]++;
      for (let i = 0; i < k - 1; i++) {
        const bg = s.slice(i, i + 2);
        bigramFreq[bg] = (bigramFreq[bg] || 0) + 1;
      }
    }
    return { letterFreq, bigramFreq };
  }

  function scoreHeuristique(w, k, letterFreq, bigramFreq) {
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
    const scored = pool.map(w => ({ w, sc: scoreHeuristique(w, k, letterFreq, bigramFreq) }));
    scored.sort((a, b) => b.sc - a.sc);
    return scored.slice(0, n).map(x => x.w);
  }

  // Statistiques pédagogiques d'un coup : coût attendu en coups, pire cas,
  // information en bits, garantie de victoire. Même critère que le solveur :
  // E[A|g] = 1 + Σ p(fb)·f(N_fb) − (g candidat ? 1/N : 0), f(N) = 1 + log2(N)/bits.
  function statsDuCoup(mot, remaining, k, attemptsLeft) {
    const nClasses = 3 ** k;
    const classes = new Int32Array(nClasses);
    const toutVert = nClasses - 1;
    const N = remaining.length;
    const invN = 1 / N;
    const g = codeDe(mot);
    for (const s of remaining) classes[feedbackCode(g, codeDe(s), k)]++;
    const f = (n) => (n <= 1 ? 1 : 1 + Math.log2(n) / EATT_BITS);
    let E = 1, maxLose = 0, H = 0;
    for (let c = 0; c < nClasses; c++) {
      const cnt = classes[c];
      if (!cnt) continue;
      const p = cnt * invN;
      E += p * f(cnt);
      H -= p * Math.log2(p);
      if (c !== toutVert && cnt > maxLose) maxLose = cnt;
    }
    const candidat = remaining.includes(mot);
    if (candidat) E -= invN;
    return {
      mot, E, H, maxLose, candidat,
      garanti: maxLose <= attemptsLeft - 1
    };
  }

  // Meilleur coup selon la stratégie du solveur (openers1-eatt) : même
  // sélection que eattWord (sécurité d'abord, puis E minimal, départage
  // fréquence) et même restriction de fin de partie (ne jouer que des
  // candidats quand candidats ≤ coups restants).
  function meilleurCoup(pool, remaining, k, attemptsLeft) {
    if (!remaining.length) return null;
    const base = (remaining.length <= attemptsLeft) ? remaining : pool;
    const W = prefiltrer(base, remaining, k, MAX_PAIRS);
    const nClasses = 3 ** k;
    const classes = new Int32Array(nClasses);
    const toutVert = nClasses - 1;
    const N = remaining.length;
    const invN = 1 / N;
    const candidats = new Set(remaining);
    const f = (n) => (n <= 1 ? 1 : 1 + Math.log2(n) / EATT_BITS);
    const rang = (m) => FREQ ? (FREQ.get(m) ?? 1000000) : 0;
    // Coup courant : 0 = ouverture (biais quasi nul), ≥ 1 = biais renforcé.
    const coup = MAX_ATTEMPTS - attemptsLeft;
    const biais = coup <= 0 ? EATT_FREQ_BIAS_OUVERTURE : EATT_FREQ_BIAS;
    // Rang du mot le plus fréquent encore possible : référence du biais.
    let rangBest = Infinity;
    if (FREQ && biais > 0) {
      for (const s of remaining) {
        const r = FREQ.get(s);
        if (r !== undefined && r < rangBest) rangBest = r;
      }
    }
    const EPS = 0.01;
    let best = null, bestE = Infinity, bestRang = Infinity;
    let bestSafe = null, bestSafeE = Infinity, bestSafeRang = Infinity;
    let bestScindeur = null, bestScindeurLose = Infinity, bestScindeurE = Infinity, bestScindeurRang = Infinity;
    for (const m of W) {
      classes.fill(0);
      const g = codeDe(m);
      for (const s of remaining) classes[feedbackCode(g, codeDe(s), k)]++;
      let E = 1, maxLose = 0;
      for (let c = 0; c < nClasses; c++) {
        const cnt = classes[c];
        if (!cnt) continue;
        E += (cnt * invN) * f(cnt);
        if (c !== toutVert && cnt > maxLose) maxLose = cnt;
      }
      const garanti = maxLose <= attemptsLeft - 1;
      if (candidats.has(m)) E -= invN;
      const r = rang(m);
      let Eaj = E;
      if (rangBest !== Infinity) {
        const ratio = r <= rangBest ? 1 : rangBest / r;
        Eaj = E * (1 + biais * (1 - ratio));
      }
      if (garanti) {
        if (bestSafe === null || Eaj < bestSafeE - EPS) { bestSafeE = Eaj; bestSafeRang = r; bestSafe = m; }
        else if (Eaj < bestSafeE + EPS && r < bestSafeRang) { bestSafeE = Math.min(bestSafeE, Eaj); bestSafeRang = r; bestSafe = m; }
      }
      if (maxLose < bestScindeurLose || (maxLose === bestScindeurLose && (Eaj < bestScindeurE - EPS || (Eaj < bestScindeurE + EPS && r < bestScindeurRang)))) { bestScindeurLose = maxLose; bestScindeurE = Eaj; bestScindeurRang = r; bestScindeur = m; }
      if (best === null || Eaj < bestE - EPS) { bestE = Eaj; bestRang = r; best = m; }
      else if (Eaj < bestE + EPS && r < bestRang) { bestE = Math.min(bestE, Eaj); bestRang = r; best = m; }
    }
    const mot = bestSafe !== null ? bestSafe : (bestScindeur !== null ? bestScindeur : best);
    return mot ? statsDuCoup(mot, remaining, k, attemptsLeft) : null;
  }

  function motDeTable(k, lettre) {
    if (!TABLE_OUVREURS) return null;
    const paire = TABLE_OUVREURS[`${k}${lettre}`];
    return (paire && paire.w1) || null;
  }

  function motDeClasse(k, lettre, code) {
    if (!TABLE_OUVREURS) return null;
    const paire = TABLE_OUVREURS[`${k}${lettre}`];
    return (paire && paire[String(code)]) || null;
  }

  function poolDe(k, lettre, joues) {
    return tousLesMots.filter(m => m.length === k && m[0] === lettre && !(joues && joues.has(m)));
  }

  // Le coup que jouerait le solveur dans cet état (référence de notation).
  function coupDuBot(attempts, codes, pool, remaining, k, lettre) {
    if (attempts.length === 0) {
      const w1 = motDeTable(k, lettre);
      if (w1 && pool.includes(w1)) return w1;
    }
    if (attempts.length === 1) {
      const w2 = motDeClasse(k, lettre, codes[0]);
      if (w2 && pool.includes(w2)) return w2;
    }
    const mc = meilleurCoup(pool, remaining, k, MAX_ATTEMPTS - attempts.length);
    return mc ? mc.mot : null;
  }

  // ============================================================
  // ================== PÉDAGOGIE : NOTATION ====================
  // ============================================================

  function verdictDe(delta) {
    if (delta < 0.05) return { emoji: '⭐', label: 'optimal', cle: 'optimal' };
    if (delta < SEUIL_BON) return { emoji: '✅', label: 'bon', cle: 'bon' };
    if (delta < SEUIL_DISCUTABLE) return { emoji: '🟡', label: 'discutable', cle: 'discutable' };
    return { emoji: '🔴', label: 'coûteux', cle: 'couteux' };
  }

  function fmtCoups(x) {
    return (x >= 1.95 ? `${x.toFixed(1)} coups` : `${x.toFixed(2)} coup`);
  }

  function texteRaison(u, ref, delta, N) {
    const morceaux = [];
    if (!u.garanti && ref.garanti) {
      morceaux.push(`⚠️ ton mot peut mener à une perte évitable (grappe de ${u.maxLose} mots quasi identiques) : « ${ref.mot} » garantit la victoire`);
    } else if (u.maxLose > ref.maxLose + N * 0.15 && u.maxLose > 1) {
      morceaux.push(`au pire, ${u.maxLose} candidats resteraient en jeu (contre ${ref.maxLose} avec « ${ref.mot} »)`);
    }
    if (u.H < ref.H - 0.3) {
      morceaux.push(`ton mot apporte ${u.H.toFixed(1)} bits d'information, « ${ref.mot} » en apporte ${ref.H.toFixed(1)}`);
    }
    if (u.candidat && delta >= SEUIL_BON) {
      morceaux.push(`tentative directe (1 chance sur ${N} de gagner tout de suite) mais peu informative en cas d'échec`);
    }
    if (!u.candidat && ref.candidat && ref.E <= u.E) {
      morceaux.push(`« ${ref.mot} » est un candidat possible : il informe ET peut gagner immédiatement`);
    }
    if (!morceaux.length) {
      if (delta < 0.05) morceaux.push('✨ information et sécurité au niveau du meilleur coup');
      else morceaux.push(`coût estimé : +${fmtCoups(delta)} par rapport au meilleur`);
    }
    return morceaux.join(' · ');
  }

  // Note un coup : état avant = candidats cohérents avec les tentatives
  // précédentes ; référence = meilleur coup du solveur dans le même état.
  function evaluerCoup(motUser, avant, pool, k, attemptsLeft) {
    const N = avant.length;
    const u = statsDuCoup(motUser, avant, k, attemptsLeft);
    const ref = meilleurCoup(pool, avant, k, attemptsLeft);
    if (!ref) return null;
    const delta = Math.max(0, u.E - ref.E);
    const verdict = verdictDe(delta);
    return {
      mot: motUser, delta, verdict,
      E: u.E, H: u.H, maxLose: u.maxLose, candidat: u.candidat, garanti: u.garanti,
      refMot: ref.mot, refE: ref.E, refH: ref.H, refMaxLose: ref.maxLose,
      N, raison: texteRaison(u, ref, delta, N)
    };
  }

  // Manche de référence du bot contre la vraie solution (pour le récap) :
  // renvoie { coups, chemin } ou null en cas d'échec.
  function simulerBot(solution) {
    const k = solution.length;
    const lettre = solution[0];
    let remaining = motsSolutions.filter(m => m.length === k && m[0] === lettre);
    return simulerBotDepuis(solution, remaining, new Set(), k, lettre, 0);
  }

  // Continuation du bot depuis un état ARBITRAIRE (contre-factuel de la revue) :
  // candidats restants, mots déjà joués, essais déjà consommés. Renvoie le
  // nombre TOTAL de coups (essaisDeja + continuation) ou null en cas d'échec.
  function simulerBotDepuis(solution, remaining, joues, k, lettre, essaisDeja) {
    const codes = [];
    for (let t = essaisDeja + 1; t <= MAX_ATTEMPTS; t++) {
      const pool = poolDe(k, lettre, joues);
      const mot = coupDuBot(codes, codes.map(c => c.code), pool, remaining, k, lettre);
      if (!mot) return null;
      joues.add(mot);
      const code = feedbackCode(codeDe(mot), codeDe(solution), k);
      codes.push({ mot, code });
      if (code === 3 ** k - 1) return { coups: t, chemin: codes.map(c => c.mot) };
      remaining = filtreParCode(remaining, mot, code, k);
      if (!remaining.length) return null;
    }
    return null;
  }

  function candidatsDe(grid, nbEssais) {
    let rem = motsSolutions.filter(m => m.length === grid.k && m[0] === grid.startLetter);
    for (let i = 0; i < nbEssais; i++) {
      rem = filtreParCode(rem, grid.attempts[i].word, codeDeTentative(grid.attempts[i]), grid.k);
      if (!rem.length) break;
    }
    return rem;
  }

  // ==================== STATS DE SESSION ====================
  function statsVierges() {
    return { coups: 0, sommeDelta: 0, verdicts: { optimal: 0, bon: 0, discutable: 0, couteux: 0 }, serieActuelle: 0, serieMax: 0, parties: [] };
  }

  function chargerStats() {
    try { return Object.assign(statsVierges(), JSON.parse(localStorage.getItem(STATS_KEY) || 'null') || {}); }
    catch (e) { return statsVierges(); }
  }

  function sauverStats(s) {
    try { localStorage.setItem(STATS_KEY, JSON.stringify(s)); } catch (e) { log('⚠️ stats:', e); }
  }

  function enregistrerNote(note) {
    const s = chargerStats();
    s.coups++;
    s.sommeDelta += note.delta;
    s.verdicts[note.verdict.cle]++;
    s.serieActuelle = note.verdict.cle === 'optimal' ? s.serieActuelle + 1 : 0;
    if (s.serieActuelle > s.serieMax) s.serieMax = s.serieActuelle;
    sauverStats(s);
  }

  function enregistrerPartie(recap) {
    const s = chargerStats();
    s.parties.push({ k: recap.k, joueur: recap.joueur, bot: recap.bot, delta: recap.deltaTotal });
    if (s.parties.length > 50) s.parties = s.parties.slice(-50);
    sauverStats(s);
  }

  function texteStats() {
    const s = chargerStats();
    if (!s.coups && !s.parties.length) return 'Aucun coup noté pour le moment. Joue une manche !';
    const pct = s.coups ? Math.round(100 * s.verdicts.optimal / s.coups) : 0;
    const moy = s.coups ? s.sommeDelta / s.coups : 0;
    let txt = `Coups notés : ${s.coups} — ⭐ ${pct}% optimaux\n`;
    txt += `Écart moyen au meilleur : +${moy.toFixed(2)} coup/coup (total +${s.sommeDelta.toFixed(1)})\n`;
    txt += `⭐ ${s.verdicts.optimal} · ✅ ${s.verdicts.bon} · 🟡 ${s.verdicts.discutable} · 🔴 ${s.verdicts.couteux}\n`;
    txt += `Série d'optimaux en cours : ${s.serieActuelle} (record ${s.serieMax})\n`;
    if (s.parties.length) {
      const ecarts = s.parties.map(p => (p.bot !== null ? p.joueur - p.bot : null)).filter(x => x !== null);
      const moyEcart = ecarts.length ? ecarts.reduce((a, b) => a + b, 0) / ecarts.length : 0;
      txt += `Manches : ${s.parties.length} — écart moyen au bot : ${moyEcart >= 0 ? '+' : ''}${moyEcart.toFixed(2)} coup`;
    }
    return txt;
  }

  // ============================================================
  // ==================== SUIVI DE LA PARTIE ====================
  // ============================================================
  function nouvellePartie(grid) {
    partie = { k: grid.k, lettre: grid.startLetter, solution: null, notes: [] };
    niveauIndice = 0;
    log(`🆕 Partie suivie : ${grid.k} lettres, départ « ${grid.startLetter} »`);
  }

  function cloturerPartie() {
    if (!partie || !partie.notes.length) { partie = null; return; }
    const emojis = partie.notes.map(n => n.verdict.emoji).join('');
    const deltaTotal = partie.notes.reduce((a, n) => a + n.delta, 0);
    if (partie.solution) {
      if (partie.revue) {
        dernierRecap = {
          k: partie.k, joueur: partie.revue.joueur, bot: partie.revue.bot,
          deltaTotal: partie.revue.deltaTotal, solution: partie.solution, emojis
        };
      } else {
        const sim = simulerBot(partie.solution);
        dernierRecap = {
          k: partie.k, joueur: partie.notes.length, bot: sim ? sim.coups : null,
          deltaTotal, solution: partie.solution, emojis
        };
      }
      enregistrerPartie(dernierRecap);
    } else {
      dernierRecap = { k: partie.k, joueur: partie.notes.length, bot: null, deltaTotal, solution: null, emojis };
    }
    partie = null;
  }

  // Revue rétrospective de la manche gagnée : pour CHAQUE tentative, la même
  // qualification qu'en live, plus ce que le coup a VRAIMENT apporté sur le
  // mot à trouver — et surtout le CONTRE-FACTUEL EXACT : on simule la
  // continuation du bot de référence depuis l'état réel après le coup du
  // joueur ET depuis l'état qu'aurait laissé le meilleur coup. Différence =
  // le coût RÉEL du coup sur ce mot précis (pas une espérance).
  function construireRevue(grid) {
    if (!partie || !partie.solution) return null;
    const solution = partie.solution;
    const n = grid.attempts.length;
    const coups = [];
    const cacheContinuations = new Map();
    const continuationDe = (remaining, joues, essaisDeja) => {
      if (!remaining.length) return null;
      const cle = remaining.length + '|' + [...joues].join(',') + '|' + essaisDeja;
      if (cacheContinuations.has(cle)) return cacheContinuations.get(cle);
      const r = simulerBotDepuis(solution, remaining, joues, grid.k, grid.startLetter, essaisDeja);
      cacheContinuations.set(cle, r);
      return r;
    };
    let bitsJoueur = 0, bitsRef = 0;
    for (let i = 0; i < n; i++) {
      let cheminRefApres = null;
      const avant = candidatsDe(grid, i);
      const mot = grid.attempts[i].word;
      const gagne = i === n - 1;
      if (!avant.length) {
        coups.push({ mot, emoji: '❔', label: 'indéterminable', delta: null, apres: null, refMot: null, refApres: null, gagne, totalJoueur: null, totalRef: null, bitsJoueur: null, bitsRef: null });
        continue;
      }
      const note = evaluerCoup(mot, avant, poolDe(grid.k, grid.startLetter), grid.k, MAX_ATTEMPTS - i);
      const codeReel = feedbackCode(codeDe(mot), codeDe(solution), grid.k);
      const apresListe = filtreParCode(avant, mot, codeReel, grid.k);
      const apres = apresListe.length;
      const bitsJ = (note && note.H !== null && note.H !== undefined) ? note.H : null;
      if (bitsJ !== null) bitsJoueur += bitsJ;
      let refApres = null, apresRefListe = null;
      let totalJoueur = null, totalRef = null, bitsR = null;
      if (note && note.refMot) {
        const codeRefReel = feedbackCode(codeDe(note.refMot), codeDe(solution), grid.k);
        apresRefListe = filtreParCode(avant, note.refMot, codeRefReel, grid.k);
        refApres = apresRefListe.length;
        bitsR = (note.refH !== null && note.refH !== undefined) ? note.refH : null;
        if (bitsR !== null) bitsRef += bitsR;
        if (gagne) {
          totalJoueur = n; totalRef = n;
        } else {
          // Contre-factuel : continuation du bot après TON coup vs après le
          // meilleur coup. Si le meilleur coup trouvait directement le mot
          // (feedback tout vert), la référence s'arrête à ce coup.
          const jouesJ = new Set(grid.attempts.slice(0, i + 1).map(a => a.word));
          const contJ = (codeReel === 3 ** grid.k - 1)
            ? { coups: i + 1, chemin: [] }
            : continuationDe(apresListe, jouesJ, i + 1);
          const jouesR = new Set(grid.attempts.slice(0, i).map(a => a.word));
          jouesR.add(note.refMot);
          const contR = (codeRefReel === 3 ** grid.k - 1)
            ? { coups: i + 1, chemin: [] }
            : continuationDe(apresRefListe, jouesR, i + 1);
          cheminRefApres = (contR && codeRefReel !== 3 ** grid.k - 1) ? contR.chemin : null;
          totalJoueur = contJ ? contJ.coups : null;
          totalRef = contR ? contR.coups : null;
        }
      }
      coups.push({
        mot, emoji: note ? note.verdict.emoji : '❔', label: note ? note.verdict.label : 'indéterminable',
        delta: note ? note.delta : null, apres, refMot: note ? note.refMot : null, refApres,
        gagne, totalJoueur, totalRef, bitsJoueur: bitsJ, bitsRef: bitsR,
        cheminRef: cheminRefApres,
        raison: note ? note.raison : null
      });
    }
    const sim = simulerBot(solution);
    const deltaTotal = coups.reduce((a, c) => a + (c.delta || 0), 0);
    // Premier coup non gagnant = point de comparaison du coût réel total.
    const premier = coups.find(c => !c.gagne && c.totalJoueur !== null) || null;
    const pire = coups.reduce((a, c) => (c.delta !== null && (a === null || c.delta > a.delta)) ? c : a, null);
    const infoPct = bitsRef > 0 ? Math.round(100 * bitsJoueur / bitsRef) : null;
    derniereRevue = {
      solution, k: grid.k, coups, joueur: n,
      bot: sim ? sim.coups : null, cheminBot: sim ? sim.chemin : null, deltaTotal,
      totalJoueur: premier ? premier.totalJoueur : null,
      totalRef: premier ? premier.totalRef : null,
      pireMot: pire ? pire.mot : null, pireDelta: pire ? pire.delta : null,
      infoPct
    };
    partie.revue = derniereRevue;
    return derniereRevue;
  }

  function copierTexte(txt) {
    try { if (typeof GM_setClipboard === 'function') { GM_setClipboard(txt); return; } } catch (e) {}
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).catch(() => {
        const ta = document.createElement('textarea');
        ta.value = txt; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); } catch (e) {}
        document.body.removeChild(ta);
      });
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = txt; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }

  function texteRevue(r) {
    const lignes = [];
    let entete = `🔍 Revue — « ${r.solution} » en ${r.joueur} coup(s)`;
    if (r.totalJoueur !== null && r.totalRef !== null) {
      const ecart = r.totalJoueur - r.totalRef;
      entete += `\n💡 Coût réel : ${r.totalJoueur} coups — le bot de référence, à ta place, trouvait en ${r.totalRef}`;
      if (ecart > 0) entete += ` (+${ecart} coup(s) de retard)`;
      else if (ecart === 0) entete += ' (même coût)';
      else entete += ` (${r.totalJoueur} < ${r.totalRef} : tu as eu de la chance !)`;
      entete += `\n📊 Information extraite : ${r.infoPct !== null ? r.infoPct + "% de l'optimal" : '?'}`;
    } else if (r.bot !== null) {
      entete += ` (bot de référence : ${r.bot})`;
    }
    lignes.push(entete);
    r.coups.forEach((c, i) => {
      if (c.delta === null && c.apres === null) {
        lignes.push(`${i + 1}. ❔ ${c.mot} — état indéterminable (mot hors dictionnaire ?)`);
        return;
      }
      const titre = c.gagne ? '🎯 trouvé' : `${c.emoji} ${c.label}`;
      const delta = c.delta === null ? '' : ` (${c.delta >= 0 ? '+' : ''}${c.delta.toFixed(2)})`;
      let ligne = `${i + 1}. ${titre} — ${c.mot}${delta}`;
      if (c.gagne) { lignes.push(ligne); return; }
      ligne += ` · réel : ${c.apres} candidat(s) resté(s)`;
      if (c.totalJoueur !== null && c.totalRef !== null) {
        const e = c.totalJoueur - c.totalRef;
        ligne += `\n   💡 au total ${c.totalJoueur} coup(s) — la référence « ${c.refMot} » donnait ${c.totalRef}`;
        if (e > 0) {
          ligne += ` (+${e} : ce coup t'a coûté cher)`;
          if (c.cheminRef && c.cheminRef.length) {
            ligne += `\n   🤖 à ta place, le bot terminait : ${c.cheminRef.join(' → ')}`;
          }
        }
        else if (e === 0) ligne += ' (égal)';
        else ligne += ` (${c.totalJoueur} < ${c.totalRef} : ce coup a PAYÉ sur ce mot — de la chance !)`;
      } else if (c.refApres !== null) {
        if (c.refApres < c.apres) {
          const ratio = Math.max(1, Math.round(c.apres / Math.max(1, c.refApres)));
          ligne += ` — le meilleur « ${c.refMot} » n'en laissait que ${c.refApres} (${ratio}× moins)`;
        } else if (c.refApres === c.apres) {
          ligne += ` — comme le meilleur coup`;
        } else {
          ligne += ` — mieux que le meilleur coup sur CE mot (${c.refApres})`;
        }
      }
      if (c.bitsJoueur !== null && c.bitsRef !== null) {
        ligne += `\n   📊 information ${c.bitsJoueur.toFixed(2)} bits vs optimal ${c.bitsRef.toFixed(2)}`;
      }
      lignes.push(ligne);
    });
    lignes.push(`Écart total au meilleur : +${r.deltaTotal.toFixed(2)} coup(s)`);
    if (r.pireMot && r.pireDelta > 0) lignes.push(`🔴 Coup le plus coûteux : « ${r.pireMot} » (+${r.pireDelta.toFixed(2)})`);
    if (r.cheminBot) lignes.push(`Bot : ${r.cheminBot.join(' → ')} (${r.bot} coups)`);
    return lignes.join('\n');
  }

  // Noter les nouvelles tentatives apparues dans la grille.
  function noterNouvellesTentatives(grid) {
    if (!partie) nouvellePartie(grid);
    const pool = poolDe(grid.k, grid.startLetter);
    while (partie.notes.length < grid.attempts.length) {
      const i = partie.notes.length;
      const avant = candidatsDe(grid, i);
      const attempt = grid.attempts[i];
      if (!avant.length) {
        partie.notes.push({ mot: attempt.word, verdict: { emoji: '❔', label: 'indéterminable', cle: 'bon' }, delta: 0, raison: 'candidats introuvables (mot hors dictionnaire ?)', N: 0, H: 0, maxLose: 0, refMot: null });
        break;
      }
      const note = evaluerCoup(attempt.word, avant, pool, grid.k, MAX_ATTEMPTS - i);
      if (!note) break;
      partie.notes.push(note);
      enregistrerNote(note);
      dernierAnalyse = note;
      niveauIndice = 0;
      log(`📝 Coup ${i + 1} « ${attempt.word} » : ${note.verdict.label} (+${note.delta.toFixed(2)})`);
    }
    const derniere = grid.attempts[grid.attempts.length - 1];
    if (derniere && derniere.result.every(r => r === 1)) {
      partie.solution = derniere.word;
      construireRevue(grid);
      cloturerPartie();
    }
  }

  // ==================== INDICES PROGRESSIFS ====================
  function texteIndice(grid) {
    if (!niveauIndice) return null;
    if (modeCoach === 'revue') return '🔇 Indices désactivés en mode revue.';
    const remaining = candidatsDe(grid, grid.attempts.length);
    if (!remaining.length) return 'Candidats introuvables — le mot n\'est pas dans le dictionnaire du coach.';
    const pool = poolDe(grid.k, grid.startLetter);
    const attemptsLeft = MAX_ATTEMPTS - grid.attempts.length;
    const ref = meilleurCoup(pool, remaining, grid.k, attemptsLeft);
    if (!ref) return null;
    const N = remaining.length;
    if (niveauIndice === 1) {
      const type = ref.candidat ? 'un candidat possible (il peut gagner tout de suite)' : 'un surrogat (mot d\'information, pas la solution)';
      return `💡 ${N} candidat(s) restant(s). Le meilleur coup élimine ${Math.round(100 * (1 - ref.maxLose / N))}% d'entre eux au pire — c'est ${type}.`;
    }
    if (niveauIndice === 2) {
      const lettres = [...new Set(ref.mot.split(''))].join(' · ');
      const secu = ref.garanti ? ' Situation gagnante assurée si tu suis jusqu\'au bout.' : '';
      return `💡 Le meilleur coup contient les lettres : ${lettres}.${secu}`;
    }
    return `💡 Le meilleur coup est : « ${ref.mot} »`;
  }

  // ============================================================
  // ==================== UI PANNEAU DU COACH ===================
  // ============================================================
  let afficherStats = false;

  function fmtDelta(x) {
    return `+${x.toFixed(2)}`;
  }

  function texteNote(note) {
    const lignes = [];
    lignes.push(`${note.verdict.emoji} ${note.verdict.label} — « ${note.mot} » (${fmtDelta(note.delta)} vs meilleur)`);
    if (note.refMot) {
      lignes.push(`   info ${note.H.toFixed(1)} bits (meilleur : ${note.refH.toFixed(1)}) · pire cas : ${note.maxLose} candidat(s)`);
      lignes.push(`   Le bot jouerait : « ${note.refMot} »`);
    }
    lignes.push(`   ${note.raison}`);
    return lignes.join('\n');
  }

  function texteRecap(r) {
    const lignes = [];
    if (r.solution) {
      lignes.push(`🏁 Manche terminée — « ${r.solution} » en ${r.joueur} coup(s)` +
        (r.bot !== null ? ` (bot de référence : ${r.bot})` : ''));
    } else {
      lignes.push(`🏁 Manche terminée (${r.joueur} coup(s) notés)`);
    }
    lignes.push(`   ${r.emojis} — écart total : +${r.deltaTotal.toFixed(2)} coup(s)`);
    if (r.bot !== null && r.joueur > r.bot) lignes.push(`   📚 Leçon : rejoue cette manche en visant les ⭐ pour coller au bot.`);
    if (r.bot !== null && r.joueur <= r.bot) lignes.push(`   🎉 Au niveau du bot — excellent !`);
    return lignes.join('\n');
  }

  function updatePanneau() {
    const el = document.getElementById('tc-state');
    if (!el) return;
    if (!tousLesMots.length) {
      el.textContent = 'Chargement des dictionnaires…';
      return;
    }
    if (afficherStats) {
      el.textContent = '📊 Session\n' + texteStats() + '\n\n(🔄 Revenir aux notes)';
      return;
    }
    const grid = readGrid();
    const lignes = [];
    if (derniereRevue) lignes.push(texteRevue(derniereRevue) + '\n');
    else if (dernierRecap) lignes.push(texteRecap(dernierRecap) + '\n');
    if (!grid || grid.startLetter === null) {
      lignes.push('Grille non détectée');
      el.textContent = lignes.join('\n');
      return;
    }
    // Mode revue : le coach se tait PENDANT la manche — aucune info de
    // candidats, de note ou d'indice tant que le mot n'est pas trouvé.
    if (modeCoach === 'revue' && partie) {
      lignes.push(`🔇 Mode revue — le coach se tait pendant la manche.`);
      lignes.push(`🎯 ${grid.k} lettres — départ « ${grid.startLetter} » — tentative ${grid.attempts.length}/${MAX_ATTEMPTS}`);
      for (const a of grid.attempts) {
        const ico = { 1: '🟦', 2: '🟨', 0: '🟥' };
        lignes.push(a.word.split('').map((l, i) => ico[a.result[i]]).join('') + ' ' + a.word);
      }
      el.textContent = lignes.join('\n');
      return;
    }
    lignes.push(`🎯 ${grid.k} lettres — départ « ${grid.startLetter} » — tentative ${grid.attempts.length}/${MAX_ATTEMPTS}`);
    const remaining = candidatsDe(grid, grid.attempts.length);
    lignes.push(`📉 ${remaining.length} candidat(s) restant(s)`);
    for (const a of grid.attempts) {
      const ico = { 1: '🟦', 2: '🟨', 0: '🟥' };
      lignes.push(a.word.split('').map((l, i) => ico[a.result[i]]).join('') + ' ' + a.word);
    }
    const ind = texteIndice(grid);
    if (ind) lignes.push('\n' + ind);
    if (dernierAnalyse && !derniereRevue) lignes.push('\n' + texteNote(dernierAnalyse));
    el.textContent = lignes.join('\n');
  }

  function buildPanel() {
    const panel = document.createElement('div');
    panel.style.cssText = `position:fixed;top:10px;right:10px;z-index:99999;background:#14342b;color:#eafbef;padding:10px 14px;border-radius:10px;font:13px/1.5 monospace;max-width:380px;box-shadow:0 4px 14px rgba(0,0,0,.4)`;

    const title = document.createElement('div');
    title.textContent = '🧑‍🏫 Tusmo Coach v1.0';
    title.style.cssText = 'font-weight:bold;margin-bottom:6px;cursor:move';

    const state = document.createElement('div');
    state.id = 'tc-state';
    state.style.cssText = 'white-space:pre-wrap;opacity:.95;max-height:65vh;overflow-y:auto';

    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;gap:6px;margin-top:8px';

    const mkBtn = (label, fn, bg = '#2e7d54') => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = `flex:1;padding:4px 6px;border:0;border-radius:6px;background:${bg};color:#fff;cursor:pointer;font-size:12px`;
      b.onclick = fn;
      return b;
    };

    btnRow.appendChild(mkBtn('💡 Indice', () => {
      niveauIndice = (niveauIndice + 1) % 4;
      afficherStats = false;
      updatePanneau();
    }, '#f39c12'));

    const modeBtn = mkBtn(modeCoach === 'live' ? '📣 Live' : '🔇 Revue', () => {
      modeCoach = modeCoach === 'live' ? 'revue' : 'live';
      try { localStorage.setItem(MODE_KEY, modeCoach); } catch (e) {}
      modeBtn.textContent = modeCoach === 'live' ? '📣 Live' : '🔇 Revue';
      afficherStats = false;
      niveauIndice = 0;
      updatePanneau();
    }, '#8e44ad');
    btnRow.appendChild(modeBtn);

    btnRow.appendChild(mkBtn('📊 Session', () => {
      afficherStats = !afficherStats;
      updatePanneau();
    }, '#3a3f5c'));

    btnRow.appendChild(mkBtn('📋 Copier revue', () => {
      if (!derniereRevue) { alert('Aucune revue disponible — trouve d\'abord un mot.'); return; }
      copierTexte(texteRevue(derniereRevue));
    }, '#2e86c1'));

    btnRow.appendChild(mkBtn('🧹 RàZ stats', () => {
      if (confirm('Remettre les statistiques de session à zéro ?')) {
        localStorage.removeItem(STATS_KEY);
        afficherStats = false;
        updatePanneau();
      }
    }, '#c0392b'));

    panel.appendChild(title);
    panel.appendChild(state);
    panel.appendChild(btnRow);
    document.body.appendChild(panel);

    let drag = null;
    title.addEventListener('mousedown', e => {
      drag = { x: e.clientX, y: e.clientY, l: panel.offsetLeft, t: panel.offsetTop };
    });
    window.addEventListener('mousemove', e => {
      if (!drag) return;
      panel.style.left = (drag.l + e.clientX - drag.x) + 'px';
      panel.style.top = (drag.t + e.clientY - drag.y) + 'px';
      panel.style.right = 'auto';
    });
    window.addEventListener('mouseup', () => drag = null);
  }

  // ==================== BOUCLE DE RAFRAÎCHISSEMENT ====================
  function maj() {
    const grid = readGrid();
    if (!grid || grid.startLetter === null) { updatePanneau(); return; }
    const newWord = grid.startLetter !== currentStartLetter || grid.k !== currentWordLength;
    const newRound = grid.attempts.length === 0 && lastAttemptCount > 0;
    const reduced = grid.attempts.length < lastAttemptCount && lastAttemptCount >= 0;
    if (newWord || newRound || reduced) {
      cloturerPartie();
      currentStartLetter = grid.startLetter;
      currentWordLength = grid.k;
      lastAttemptCount = grid.attempts.length;
      niveauIndice = 0;
      if (newWord) log(`🆕 Nouveau mot : ${grid.k} lettres, départ « ${grid.startLetter} »`);
    }
    if (grid.attempts.length && (!partie || partie.notes.length < grid.attempts.length)) {
      noterNouvellesTentatives(grid);
    }
    lastAttemptCount = grid.attempts.length;
    updatePanneau();
  }

  // Debug console : __TC_DEBUG()
  window.__TC_DEBUG = () => {
    const cells = collectCells();
    const boards = buildBoards(cells);
    return { nbCases: cells.length, plateaux: boards.map(b => ({ k: b.k, lignes: b.rows.length })), lu: readGrid() };
  };

  // ==================== INIT ====================
  async function init() {
    buildPanel();
    updatePanneau();
    await chargerDonnees();
    updatePanneau();
    let timer = null;
    new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(maj, 400);
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true
    });
    log('Coach prêt. Mots:', tousLesMots.length, '| Solutions:', motsSolutions.length);
  }

  if (document.readyState !== 'loading') init();
  else window.addEventListener('DOMContentLoaded', init);
})();
