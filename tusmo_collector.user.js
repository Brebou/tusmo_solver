// ==UserScript==
// @name         Tusmo Collector v8.2
// @namespace    https://tusmo.fr/
// @version      8.2.5-recuperation-faux-bans
// @description  Collecteur + checker Tusmo : résout sans jamais perdre (arbre de décision précalculé, repli live, puis génération anti-blocage), enregistre les mots à trouver (tirages), sonde le dictionnaire du jeu en coups gratuits (mots acceptés) et tient la liste noire
// @match        *://tusmo.analogue-prod.com/*
// @match        *://*.tusmo.analogue-prod.com/*
// @match        *://tusmo.xyz/*
// @match        *://*.tusmo.xyz/*
// @match        *://tusmo.fr/*
// @match        *://www.tusmo.fr/*
// @match        *://*.tusmo.fr/*
// @run-at       document-idle
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      raw.githubusercontent.com
// ==/UserScript==

(function () {
  'use strict';

  // ==================== CONFIG ====================
  let MODE = 'auto';
  const DEBUG = true;
  const WORDS_URL_COEUR = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/mots_tusmo_coeur.txt';
  const WORDS_URL_ETENDU = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/mots_tusmo_etendu.txt';
  // Collecteur : liste ETENDUE (rappel max, déjà privée des mots vérifiés comme
  // refusés par le serveur). La liste coeur a échoué sur des tirages réels rares
  // (gobage, futons) absents d'elle → manche impossible à résoudre. La qualité
  // des données reste garantie : seuls les mots acceptés par le jeu (ligne tout
  // vert) sont enregistrés, et un éventuel mot invalide est banni après
  // REJECT_AFTER propositions par le mécanisme existant.
  const urlListe = () => WORDS_URL_ETENDU;
  const SOLUTIONS_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/mots_solutions_etendu.txt';
  const OUVREURS_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/ouvreurs.json';
  // Arbre de décision précalculé (tools/arbre_collecte.mjs → data/arbre_collecte.json) :
  // tant que le chemin de feedbacks reste dans l'arbre, le choix du mot est une
  // descente d'arbre à coût nul — aucun calcul live. Sans arbre (chargement
  // raté), repli transparent sur la table d'ouverture puis le calcul live.
  const ARBRE_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/arbre_collecte.json';
  const FREQ_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/fr_freq_complet.txt';
  const FREQ_URL_REPLI = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/fr_freq.txt';
  // Détection mobile (tôt, car elle conditionne aussi les budgets de calcul) :
  // écran tactile ou viewport étroit. Tout le comportement mobile est derrière
  // ce drapeau — la version PC garde exactement le même comportement.
  const MOBILE = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || window.innerWidth < 700;
  // Budget de paires pool×restant pour le calcul live : sur téléphone, 3 M
  // d'évaluations de feedback bloquent le fil principal plusieurs secondes
  // (freeze perçu comme un crash) — surtout en 5 lettres où le restant est
  // le plus gros (8043 solutions). 600 k reste rapide et largement suffisant
  // pour la qualité de décision à ce stade de partie.
  const MAX_PAIRS = MOBILE ? 600000 : 3000000;
  const EATT_BITS = 8;
  // Biais de fréquence DYNAMIQUE : le score (E, minimisé) d'un mot rare est
  // majoré jusqu'à (1 + biais) ×, celui du mot le plus fréquent encore possible
  // reste à 1 ×. À l'ouverture (coup 1) le biais est quasi nul — l'ouverture
  // est trop déterminante pour sacrifier de l'information au « mot probable » ;
  // à partir du coup 2 l'information déjà récoltée oriente vers les mots
  // plausibles, on peut donc renforcer le biais. Sans casser la garantie.
  const EATT_FREQ_BIAS_OUVERTURE = 0.01;  // coup 1
  const EATT_FREQ_BIAS = 0.1;             // coups 2+
  const SOLUTIONS_KEY = 'tusmo_solutions_infini';
  const CANDIDATE_BONUS = 1.2;
  const MAX_ATTEMPTS = 6;
  let DELAY_MIN = 200;
  let DELAY_MAX = 800;
  // Bannissement : un mot est compté "proposé" à CHAQUE appui sur Entrée.
  // Rejeté 4 fois de suite (4 propositions sans jamais apparaître — seuil
  // abaissé de 5 pour la collecte de masse : un refus coûte des Entrées, pas
  // de coup) → Tusmo le refuse → liste noire locale (persistée dans le
  // navigateur, consultable/purgeable via les boutons du panneau).
  const REJECT_AFTER = 4;
  // Repli robuste : 4 propositions successives SANS AUCUNE évolution de la
  // grille (tentatives + ligne de saisie) = le mot est refusé par le jeu.
  const SANS_EVOLUTION_MAX = 4;
  // Clé de persistance de la liste des mots interdits
  const FORBIDDEN_KEY = 'tusmo_mots_interdits';
  // Clé de persistance des mots acceptés par le jeu (checker : sondes + recherche)
  const ACCEPTES_KEY = 'tusmo_mots_acceptes';
  // Checker : sonder le dictionnaire du jeu avec les coups gratuits (solution
  // certaine + ≥ 2 coups restants). Toggle ☑ du panneau.
  let CHECKER = true;

  // ==================== GLOBAL STATE ====================
  let tousLesMots = [];
  let motsCandidats = [];
  let motsSolutions = [];         // candidats "solutions" (jamais de verbe conjugué)
  let codesMots = new Map();      // mot -> Uint8Array (lettres codées 0..25)
  let TABLE_OUVREURS = null;      // openers précalculés (data/ouvreurs.json)
  let TABLE_ARBRE = null;         // arbre de décision précalculé (data/arbre_collecte.json)
  let FREQ = null;                // rang de fréquence (départage des quasi ex æquo)
  let motsInterdits = new Set();  // mots refusés par Tusmo, persistés entre les sessions
  let motsAcceptes = new Set();   // mots acceptés par le dictionnaire du jeu (sondes comprises)
  let autoBusy = false;
  let autoPaused = false;
  let lastAttemptCount = -1;
  let stagnationCount = 0;
  let autoPlayTimeout = null;
  let seenWords = new Set();
  let rejectedWords = new Set();
  let currentStartLetter = null;
  let currentWordLength = 0;
  let lastSentWord = null;
  let proposalCount = 0;  // nombre de fois que lastSentWord a été proposé (Entrée pressée)
  let essaisSansEvolution = 0;   // propositions consécutives sans évolution de la grille
  let signatureReference = null; // signature de la grille lors de la précédente proposition
  let motEnTest = null;          // mot suivi par le compteur sans évolution
  let rejetsToast = 0;           // toasts « mot inconnu » détectés depuis le début de la manche
  let toastAvantEnvoi = 0;       // valeur de rejetsToast au moment de l'envoi du mot courant
  let dernierToast = 0;          // anti-doublon (le toast peut rester visible à l'écran)
  let ligneStable = null;        // signature de la dernière ligne validée lue (anti-animation)
  let attenteStabilisation = 0;      // plafond de ré-lectures si la ligne ne se stabilise pas
  let popupPrecedente = false;
  let lettreEnvoi = null;        // 1re lettre de la manche pour laquelle le mot en vol a été calculé
  let kEnvoi = 0;                // longueur de la manche pour laquelle le mot en vol a été calculé   // état popup au poll précédent (reprise à froid après fermeture)
  let feedbackCache = new Map();
  let motVuEnSaisie = false;     // le mot en vol a été vu dans la ligne de saisie du plateau lu
  let desyncConsecutifs = 0;     // abandons consécutifs « mot jamais vu en saisie » (garde anti-ban aveugle)
  // Plateau fidèle : identité (k, x0) du plateau où NOS soumissions atterrissent
  // réellement. Sur mobile plusieurs plateaux coexistent (jeux affichés côte à
  // côte / empilés) et le choix au score peut basculer d'un poll à l'autre vers
  // un autre plateau → 1re lettre et longueur périmées → candidats du mauvais
  // mot en boucle. Une fois verrouillé, ce plateau gagne le choix tant qu'il
  // existe ; le verrou saute si le plateau disparaît ou en cas de désynchronisation.
  let plateauFidele = null;

  // ==================== UTILS ====================
  const log = (...a) => { if (DEBUG) console.log('[TusmoSolver]', ...a); };
  const ACCENTS = /[\u0300-\u036f]/g;
  const sansDiacritiques = (m) => (m || '').toLowerCase().normalize('NFD').replace(ACCENTS, '');
  const A = 'abcdefghijklmnopqrstuvwxyz';
  const IDX = {}; for (let i = 0; i < 26; i++) IDX[A[i]] = i;

  // ==================== LOAD WORDS ====================
  function gmFetch(url) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest === 'function') {
        GM_xmlhttpRequest({ method: 'GET', url, onload: (r) => resolve(r.responseText), onerror: reject });
      } else {
        fetch(url).then(r => r.text()).then(resolve, reject);
      }
    });
  }

  async function chargerMots() {
    try {
      // Charger d'abord les mots interdits : ils sont retirés de la liste au loading
      motsInterdits = chargerInterdits();
      if (motsInterdits.size) log(`🚫 ${motsInterdits.size} mot(s) interdit(s) chargé(s)`);
      // Puis les mots acceptés (checker) : ils ne sont PAS retirés des listes,
      // ils orientent les sondes (un mot accepté n'a plus besoin d'être testé).
      motsAcceptes = chargerAcceptes();
      if (motsAcceptes.size) log(`✅ ${motsAcceptes.size} mot(s) accepté(s) chargé(s)`);

      const txt = await gmFetch(urlListe());
      tousLesMots = txt.split(/\r?\n/)
        .map(w => w.trim().toLowerCase())
        .filter(Boolean)
        .filter(m => /^[a-z]+$/.test(m))
        .filter(m => !motsInterdits.has(m))
        .sort();
      motsCandidats = [...tousLesMots];
      codesMots = new Map();
      log(`📚 Total mots chargés: ${tousLesMots.length}`);

      // Dictionnaires de la stratégie eatt. En cas d'échec le solveur retombe
      // sur l'ancienne stratégie (heuristique + minimax).
      // NB : contrairement à tousLesMots, la liste solutions GARDE les mots
      // interdits locaux — un ban local ne prouve pas que le mot n'est pas le
      // secret du jeu (faux bans observés), et l'oublier fabrique une fausse
      // certitude (« un seul candidat » alors que le vrai était banni).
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
      TABLE_OUVREURS = null;
      try { TABLE_OUVREURS = JSON.parse(await gmFetch(OUVREURS_URL)); }
      catch (e) { log('⚠️ Ouvreurs précalculés indisponibles:', e); }
      TABLE_ARBRE = null;
      try {
        TABLE_ARBRE = JSON.parse(await gmFetch(ARBRE_URL));
        log('🌳 Arbre de décision chargé: ' + Object.keys(TABLE_ARBRE).length + ' (k,lettre)');
      }
      catch (e) { log('⚠️ Arbre de décision indisponible, repli table ouvreurs + live:', e); }
      FREQ = null;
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

  // ---- Liste persistante des mots interdits ----
  function chargerInterdits() {
    try {
      let raw = null;
      if (typeof GM_getValue === 'function') raw = GM_getValue(FORBIDDEN_KEY, null);
      if (raw === null || raw === undefined) raw = localStorage.getItem(FORBIDDEN_KEY);
      const arr = JSON.parse(raw || '[]');
      return new Set(arr.map(w => (w || '').toLowerCase()).filter(Boolean));
    } catch (e) {
      log('⚠️ Impossible de lire les mots interdits:', e);
      return new Set();
    }
  }

  function sauvegarderInterdits() {
    try {
      const arr = JSON.stringify([...motsInterdits]);
      if (typeof GM_setValue === 'function') GM_setValue(FORBIDDEN_KEY, arr);
      localStorage.setItem(FORBIDDEN_KEY, arr);
    } catch (e) {
      log('⚠️ Impossible de sauvegarder les mots interdits:', e);
    }
  }

  // ---- Liste persistante des mots acceptés par le jeu (checker) ----
  function chargerAcceptes() {
    try {
      let raw = null;
      if (typeof GM_getValue === 'function') raw = GM_getValue(ACCEPTES_KEY, null);
      if (raw === null || raw === undefined) raw = localStorage.getItem(ACCEPTES_KEY);
      const arr = JSON.parse(raw || '[]');
      return new Set(arr.map(w => (w || '').toLowerCase()).filter(Boolean));
    } catch (e) {
      log('⚠️ Impossible de lire les mots acceptés:', e);
      return new Set();
    }
  }

  // Sauvegarde throttlée : les sondes peuvent ajouter des centaines de mots à
  // la minute — sérialiser 10⁵ mots à chaque acceptation serait O(n²).
  let sauvegardeAcceptesTimer = null;
  function sauvegarderAcceptes() {
    if (sauvegardeAcceptesTimer) return;
    sauvegardeAcceptesTimer = setTimeout(() => {
      sauvegardeAcceptesTimer = null;
      try {
        const arr = JSON.stringify([...motsAcceptes]);
        if (typeof GM_setValue === 'function') GM_setValue(ACCEPTES_KEY, arr);
        localStorage.setItem(ACCEPTES_KEY, arr);
      } catch (e) {
        log('⚠️ Impossible de sauvegarder les mots acceptés:', e);
      }
    }, 2000);
  }

  // Le jeu a affiché le mot dans la grille = il est dans son dictionnaire.
  // Vérité serveur : réhabilite un mot banni par erreur (faux noirs observés).
  function marquerAccepte(word) {
    if (!word) return;
    const w = word.toLowerCase();
    if (!motsAcceptes.has(w)) {
      motsAcceptes.add(w);
      sauvegarderAcceptes();
      updateSolBtn();
    }
    if (motsInterdits.delete(w) || rejectedWords.delete(w)) {
      sauvegarderInterdits();
      log(`♻️ ${w} accepté par le jeu alors qu'il était banni → réhabilité`);
    }
  }

  // Bannir un mot refusé par Tusmo : persisté, retiré immédiatement des listes
  function bannirMot(word) {
    if (!word) return;
    const w = word.toLowerCase();
    // Contradiction : le jeu a déjà accepté ce mot (sonde ou recherche) — un
    // « refus » ultérieur est un artefact (lag, spam) → jamais de ban, on
    // l'écarte juste localement pour cette manche.
    if (motsAcceptes.has(w)) {
      log(`⛔ ${w} déjà accepté par le jeu → bannissement ignoré (faux refus)`);
      rejectedWords.add(w);
      return;
    }
    if (!motsInterdits.has(w)) {
      motsInterdits.add(w);
      sauvegarderInterdits();
      log(`🚫 Mot interdit (refusé ${REJECT_AFTER}× par Tusmo): ${w} — retiré des listes et sauvegardé`);
    }
    rejectedWords.add(w);
    seenWords.add(w);
    tousLesMots = tousLesMots.filter(m => m !== w);
    motsCandidats = motsCandidats.filter(m => m !== w);
    // Invalider le cache de choix : sans ça, le mot banni ressortait du cache
    // (clé = grille inchangée par le refus) et restait proposé en boucle.
    cacheGuess = { cle: null, mot: null };
    updateBanBtn();
  }

  // Mots solutions trouvés en mode infini : exportables pour le banc d'essai
  // (tools/benchmark.mjs --solutions) et l'ingestion locale (collecter_tirages.py).
  function enregistrerSolution(word) {
    try {
      const arr = JSON.parse(localStorage.getItem(SOLUTIONS_KEY) || '[]');
      if (!arr.includes(word)) {
        arr.push(word);
        localStorage.setItem(SOLUTIONS_KEY, JSON.stringify(arr.slice(-5000)));
        updateSolBtn();
      }
    } catch (e) { log('⚠️ Impossible d\'enregistrer la solution:', e); }
  }

  function solutionsEnregistrees() {
    try { return JSON.parse(localStorage.getItem(SOLUTIONS_KEY) || '[]'); }
    catch (e) { return []; }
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
      if (m.length >= 4 && Number(m[3]) === 0) continue;  // fond transparent = aucun état (ligne de saisie non colorée)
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

  // Fenêtres contextuelles du jeu (modales, lexique, stats…) : tant qu'une
  // popup est ouverte, le clavier peut être avalé et la popup peut contenir
  // ses propres grilles/cellules → lecture faussée, refus fantômes, bannissements
  // de mots pourtant valides. On les détecte et on ne lit plus ni n'agit.
  const SELECTEUR_POPUP = 'dialog[open], [role="dialog"], [class*="modal" i], [class*="popup" i], [class*="overlay" i]';

  function popupVisible(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return false;
    // Une vraie popup bloquante est grande ; le toast « mot inconnu » est un
    // petit bandeau qui matchait le sélecteur et faisait basculer
    // popupOuverte() à chaque refus → « Popup fermée » → compteurs remis à
    // zéro → reproposition du même mot en boucle infinie.
    // Le seuil de surface est détendu sur petit écran (mobile) : min(40000,
    // 5 % du viewport) — sur desktop 5 % du viewport dépasse 40000 donc rien
    // ne change, sur un téléphone une modale bloquante peut être plus petite.
    if (r.height < 100 || r.width * r.height < Math.min(40000, window.innerWidth * window.innerHeight * 0.05)) return false;
    let cs;
    try { cs = getComputedStyle(el); } catch (e) { return false; }
    return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0.05;
  }

  function popupOuverte() {
    for (const el of document.querySelectorAll(SELECTEUR_POPUP)) {
      if (popupVisible(el)) return true;
    }
    return false;
  }

  function horsPopup(el) {
    return !el.closest(SELECTEUR_POPUP);
  }

  function collectCells() {

      const cells = [...document.querySelectorAll('.cell-content')];
    if (cells.length >= 8) {
      return cells.filter(c => {
        if (!horsPopup(c)) return false;
        const r = c.getBoundingClientRect();
        // Fenêtre verticale large : sur mobile le nouveau plateau peut être
        // SOUS la ligne de flottaison (il faut scroller) — le collectionner
        // quand même, sinon on ne voit que l'ancien plateau terminé.
        return r.width > 5 && r.top < window.innerHeight + 3000 && r.bottom > -100;
      });
    }
    // 2) Fallback générique : petits blocs quasi carrés contenant 0 à 2 caractères
    const cand = [];
    for (const el of document.querySelectorAll('div, span')) {
      const txt = (el.textContent || '').trim();
      if (txt.length > 2) continue;
      if (!horsPopup(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 18 || r.width > 100 || r.height < 18 || r.height > 100) continue;
      if (r.top > window.innerHeight + 3000 || r.bottom < -100) continue;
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
      let active = 0, played = 0, letters = 0, vides = 0;
      for (const row of b.rows) {
        let contenu = false;
        for (const c of row) {
          if ((c.el.textContent || '').trim()) { letters++; contenu = true; }
          const st = cellState(c.el);
          if (st === -2) { active++; contenu = true; }
          else if (st >= 0) { played++; contenu = true; }
        }
        if (!contenu) vides++;
      }
      // Le plateau du joueur : ligne de saisie active en priorité, puis le
      // plateau avec de l'espace jouable (lignes vides), sinon le plus coloré.
      // Un plateau TERMINÉ (tout coloré, rien à jouer) reste souvent visible
      // à l'écran (mobile surtout : le nouveau plateau est dessous, hors
      // écran) — il ne doit JAMAIS gagner, sinon le bot relit l'ANCIEN mot
      // (ancienne 1re lettre) et soumet des candidats pour le mauvais mot.
      const terminee = vides === 0 && active === 0 && played > 0;
      let score = active * 10000 + vides * 100 + played * 10 + letters + b.rows.length
        - (terminee ? 100000 : 0);
      if (plateauFidele && b.k === plateauFidele.k && Math.abs(b.x0 - plateauFidele.x0) < 80) score += 1000000;
      log(`🧩 Plateau ${b.k}×${b.rows.length} → actif:${active} joué:${played} lettres:${letters} vides:${vides}${terminee ? ' TERMINÉ' : ''}`);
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

    // Les lettres absentes n'ont pas de fond (transparent) : une tentative
    // validée et la ligne de saisie coincée après un refus se lisent
    // identiquement case par case ([rouge, transparent, …]). Le seul
    // discriminateur fiable : la lettre imposée (rouge) apparaît sur la
    // ligne du dessous ⇔ le curseur est descendu ⇔ le mot a été validé.
    const lignes = [];
    for (const row of board.rows) {
      const letters = row.map(c => sansDiacritiques((c.el.textContent || '').trim()));
      if (!letters.some(Boolean)) { lignes.push(null); continue; }
      if (startLetter === null && letters[0]) startLetter = letters[0];
      lignes.push({
        word: letters.join(''),
        states: row.map(c => cellState(c.el)),
      });
    }

    for (let i = 0; i < lignes.length; i++) {
      const l = lignes[i];
      if (!l) continue;
      const { word, states } = l;
      if (states.includes(-2) || (word.length > 1 && !states.some(s => s >= 0))) {
        // Ligne de saisie (curseur actif, ou lettres sans aucun état coloré)
        activeLine = word;
        continue;
      }
      if (word.length !== k || !/^[a-z]+$/.test(word)) continue;
      const suivante = lignes[i + 1];
      // Dernière ligne du plateau : pas de ligne du dessous → on se rabat sur
      // un fond rouge/jaune au-delà de la 1re lettre (une validation
      // entièrement « absent » y est indiscernable d'un refus : on ne conclut
      // pas, le changement de manche tranchera sans corrompre les candidats).
      const confirmee = suivante
        ? Boolean(suivante.word[0])
        : states.slice(1).some(s => s === 1 || s === 2);
      if (!confirmee) {
        // Lettres encore dans la ligne de saisie (mot refusé ou en cours) :
        // jamais une tentative, on ne filtre PAS les candidats avec.
        activeLine = word;
        continue;
      }
      // Ligne validée : les cases sans fond sont des lettres absentes.
      attempts.push({ word, result: states.map(s => (s === -1 ? 0 : s)) });
    }

    return { k, startLetter, attempts, activeLine, x0: board.x0 };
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

  // ==================== FILTERING ALGO ====================
  function lessThanKLetterC(c, maxAllowed, word) {
    let count = 0;
    for (const letter of word) {
      if (letter === c) count++;
      if (count > maxAllowed) return false;
    }
    return true;
  }

  function filtrerCandidats(candidats, grid) {
    if (!Array.isArray(candidats)) {
      log('Erreur: candidats doit être un tableau');
      return { mots: [], fixed: [] };
    }
    if (!grid || typeof grid.k !== 'number') {
      log('Erreur: grid doit avoir une propriété k');
      return { mots: [], fixed: [] };
    }

    const k = grid.k;
    let fixed = Array(k).fill(null);
    let mots = [...candidats];
    let confirmedLetters = {};
    let forbiddenPositions = {};

    for (let i = 0; i < 26; i++) {
      const letter = A[i];
      forbiddenPositions[letter] = new Set();
    }

    for (const { word: testedWord, result } of grid.attempts) {
      const currentConfirmed = {};
      for (let i = 0; i < testedWord.length; i++) {
        if (result[i] > 0) {
          const c = testedWord[i];
          currentConfirmed[c] = (currentConfirmed[c] || 0) + 1;
        }
      }

      for (let i = 0; i < testedWord.length; i++) {
        const c = testedWord[i];
        const state = result[i];

        if (state === 0) {
          const isConfirmed = confirmedLetters[c] > 0 ||
                              currentConfirmed[c] > 0 ||
                              fixed.includes(c);
          if (isConfirmed) {
            forbiddenPositions[c].add(i);
            let totalAllowed = (confirmedLetters[c] || 0) + (currentConfirmed[c] || 0);
            for (const pos of fixed) if (pos === c) totalAllowed++;
            mots = mots.filter(m => lessThanKLetterC(c, totalAllowed, m));
          } else {
            mots = mots.filter(m => !m.includes(c));
          }
        }
        else if (state === 1) {
          mots = mots.filter(m => m[i] === c);
          fixed[i] = c;
          forbiddenPositions[c].delete(i);
        }
        else if (state === 2) {
          mots = mots.filter(m => m.includes(c) && m[i] !== c);
          forbiddenPositions[c].add(i);
        }
      }

      for (const [c, count] of Object.entries(currentConfirmed)) {
        confirmedLetters[c] = (confirmedLetters[c] || 0) + count;
      }
    }

    for (const [c, positions] of Object.entries(forbiddenPositions)) {
      if (positions.size > 0) {
        mots = mots.filter(m => {
          for (const pos of positions) {
            if (m[pos] === c) return false;
          }
          return true;
        });
      }
    }

    return { mots, fixed };
  }

  // ==================== SCORING ====================
  function computeProbs(mots) {
    if (!mots.length) return { p1: null, p2: null };
    const k = mots[0].length;
    const p1 = Array.from({ length: 26 }, () => new Float64Array(k));
    const p2 = Array.from({ length: 26 }, () => new Float64Array(k));
    let total = 0;

    for (const m of mots) {
      const seen = new Set();
      for (let i = 0; i < m.length; i++) {
        const c = IDX[m[i]];
        p1[c][i]++; total++;
        if (seen.has(m[i])) p2[c][i]++;
        seen.add(m[i]);
      }
    }

    for (let c = 0; c < 26; c++) {
      for (let i = 0; i < k; i++) {
        p1[c][i] /= total;
        p2[c][i] /= total;
      }
    }
    return { p1, p2 };
  }

  function score(word, probs, candidatsSet) {
    const { p1, p2 } = probs;
    const raw1 = p1.map(v => Array.from(v).reduce((a, b) => a + b, 0));
    const raw2 = p2.map(v => Array.from(v).reduce((a, b) => a + b, 0));
    let info = 0;
    const seen = {};

    for (let i = 0; i < word.length; i++) {
      const c = IDX[word[i]];
      if (!(word[i] in seen)) {
        info += p1[c][i] + 0.75 * raw1[c];
        seen[word[i]] = 1;
      }
      else if (seen[word[i]] === 1) {
        info += p2[c][i] + 0.75 * raw2[c];
        seen[word[i]]++;
      }
    }

    if (candidatsSet.has(word)) info *= CANDIDATE_BONUS;
    return info;
  }

  // ==================== HEURISTIC WORD ====================
  function heuristicWord(pool, remaining, k) {
    if (!pool.length) return null;
    if (!remaining.length) remaining = pool;
    const startLetter = remaining[0][0];

    const letterFreq = new Array(26).fill(0);
    const bigramFreq = {};

    for (const s of remaining) {
      for (let i = 0; i < k; i++) {
        const c = s[i];
        letterFreq[IDX[c]]++;
      }
      for (let i = 0; i < k - 1; i++) {
        const bg = s.slice(i, i + 2);
        bigramFreq[bg] = (bigramFreq[bg] || 0) + 1;
      }
    }

    let bestWord = null;
    let bestScore = -Infinity;

    for (const w of pool) {
      if (w[0] !== startLetter) continue;

      let score = 0;
      const seenLetters = new Set();

      for (let i = 0; i < k; i++) {
        const c = w[i];
        if (!seenLetters.has(c)) {
          score += letterFreq[IDX[c]];
          seenLetters.add(c);
        }
      }

      for (let i = 0; i < k - 1; i++) {
        const bg = w.slice(i, i + 2);
        score += (bigramFreq[bg] || 0) * 0.5;
      }

      if (score > bestScore) {
        bestScore = score;
        bestWord = w;
      }
    }

    return bestWord || pool[0];
  }

  // ==================== EXACT MINIMAX ====================
  function computeFeedback(guess, solution, k) {
    const feedback = Array(k).fill(0);
    const guessCounts = {};
    const solutionCounts = {};

    for (let i = 0; i < k; i++) {
      guessCounts[guess[i]] = (guessCounts[guess[i]] || 0) + 1;
      solutionCounts[solution[i]] = (solutionCounts[solution[i]] || 0) + 1;
    }

    for (let i = 0; i < k; i++) {
      if (guess[i] === solution[i]) {
        feedback[i] = 1;
        guessCounts[guess[i]]--;
        solutionCounts[solution[i]]--;
      }
    }

    for (let i = 0; i < k; i++) {
      if (feedback[i] !== 1 && solutionCounts[guess[i]] > 0) {
        feedback[i] = 2;
        solutionCounts[guess[i]]--;
      }
    }

    return feedback;
  }

  function getFeedback(guess, solution, k) {
    const key = `${guess}|${solution}`;
    if (feedbackCache.has(key)) return feedbackCache.get(key);
    const feedback = computeFeedback(guess, solution, k);
    feedbackCache.set(key, feedback);
    if (feedbackCache.size > 50000) feedbackCache.clear();
    return feedback;
  }

  // Version rapide : feedback codé en entier (base 3), comptage dans un Int32Array
  // — même sémantique que l'ancienne (clés string + Map), mais ~10× plus rapide.
  function exactMinimax(W, S, k) {
    if (!W.length || !S.length) return null;

    const nClasses = Math.pow(3, k);
    const classes = new Int32Array(nClasses);
    const toutVert = nClasses - 1;
    let bestWord = null;
    let bestMaxClassSize = Infinity;

    for (const m of W) {
      classes.fill(0);
      let maxClassSize = 0;
      let skipWord = false;

      for (const s of S) {
        const code = feedbackCode(m, s, k);
        const newCount = ++classes[code];

        if (code !== toutVert && newCount > maxClassSize) {
          maxClassSize = newCount;
          if (maxClassSize >= bestMaxClassSize) {
            skipWord = true;
            break;
          }
        }
      }

      if (!skipWord) {
        if (maxClassSize < bestMaxClassSize) {
          bestMaxClassSize = maxClassSize;
          bestWord = m;
        }
      }
    }

    return bestWord;
  }

  // Feedback codé en entier base 3 : 0 = absente, 1 = mal placée, 2 = bien placée
  function feedbackCode(guess, solution, k) {
    const compte = FEEDBACK_SCRATCH;
    compte.fill(0);
    let code = 0;
    let pow = 1;
    for (let i = 0; i < k; i++) {
      const g = guess[i], s = solution[i];
      if (g === s) code += 2 * pow;
      else compte[IDX[s]]++;
      pow *= 3;
    }
    pow = 1;
    for (let i = 0; i < k; i++) {
      const g = guess[i];
      if (g !== solution[i] && compte[IDX[g]] > 0) { compte[IDX[g]]--; code += pow; }
      pow *= 3;
    }
    return code;
  }
  const FEEDBACK_SCRATCH = new Int32Array(26);

  // ============================================================
  // ========= MOTEUR EATT (portage fidèle du benchmark) ========
  // ============================================================
  function codeDe(mot) {
    let c = codesMots.get(mot);
    if (!c) {
      c = Uint8Array.from(mot, ch => ch.charCodeAt(0) - 97);
      codesMots.set(mot, c);
    }
    return c;
  }

  // Variante Uint8Array (lettres codées 0..25) pour le moteur eatt ;
  // feedbackCode ci-dessus reste sur les strings pour exactMinimax.
  function feedbackCodeBinaire(g, s, k) {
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

  // Code d'une tentative lue dans la grille (états userscript : 1 bien placée,
  // 2 mal placée, 0 absente) → chiffres base 3 (2, 1, 0).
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
      if (feedbackCodeBinaire(g, codeDe(m), k) === code) out.push(m);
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

  // Préfiltrage : garde les N meilleurs mots de W selon le score heuristique,
  // de sorte que |W'|×|S| <= MAX_PAIRS.
  function prefiltrer(pool, remaining, k, budget) {
    const n = Math.max(1, Math.floor(budget / Math.max(1, remaining.length)));
    if (pool.length <= n) return pool;
    const { letterFreq, bigramFreq } = statsFrequence(remaining, k);
    const scored = pool.map(w => ({ w, sc: scoreHeuristique(w, k, letterFreq, bigramFreq) }));
    scored.sort((a, b) => b.sc - a.sc);
    return scored.slice(0, n).map(x => x.w);
  }

  // Critère des tentatives attendues : E[A|g] = 1 + Σ p(fb)·f(N_fb) − (g candidat ? 1/N : 0)
  // avec f(N) ≈ 1 + log2(N)/EATT_BITS. Le terme −1/N récompense la victoire
  // immédiate : la bascule surrogat → candidat est DYNAMIQUE (pas de seuil codé
  // en dur). Garantie de victoire : un guess n'est retenu (s'il existe) que si le
  // pire de ses classes de feedback hors victoire tient dans les coups restants —
  // sinon la ligne risque une perte évitable (grappes type relayates/relatates).
  function eattWord(pool, remaining, k, attemptsLeft) {
    const W = prefiltrer(pool, remaining, k, MAX_PAIRS);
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
    // Repli anti-impasse (cf. solveur v7.6, grappes type derade/derage) : si
    // aucun coup garanti n'existe, jouer le meilleur scindeur (pire cas
    // minimal) au lieu du meilleur E — sinon une grappe de quasi-doublons
    // enferme dans une classe trop grande pour les coups restants. À pire cas
    // égal, préférence pour un CANDIDAT : joué et perdu, il s'élimine
    // lui-même (option d'épuisement jusqu'au dernier coup).
    let bestScindeur = null, bestScindeurLose = Infinity, bestScindeurE = Infinity, bestScindeurRang = Infinity, bestScindeurCand = false;
    for (const m of W) {
      classes.fill(0);
      const g = codeDe(m);
      for (const s of remaining) classes[feedbackCodeBinaire(g, codeDe(s), k)]++;
      let E = 1;
      let maxLose = 0;
      for (let c = 0; c < nClasses; c++) {
        const cnt = classes[c];
        if (!cnt) continue;
        E += (cnt * invN) * f(cnt);
        if (c !== toutVert && cnt > maxLose) maxLose = cnt;
      }
      const garanti = maxLose <= attemptsLeft - 1;
      if (candidats.has(m)) E -= invN;
      const r = rang(m);
      // Score ajusté : pénalité croissante avec la rareté relative au mot le
      // plus fréquent encore possible (facteur 1 × pour lui, jusqu'à (1 + biais) ×).
      let Eaj = E;
      if (rangBest !== Infinity) {
        const ratio = r <= rangBest ? 1 : rangBest / r;
        Eaj = E * (1 + biais * (1 - ratio));
      }
      if (garanti) {
        if (bestSafe === null || Eaj < bestSafeE - EPS) { bestSafeE = Eaj; bestSafeRang = r; bestSafe = m; }
        else if (Eaj < bestSafeE + EPS && r < bestSafeRang) { bestSafeE = Math.min(bestSafeE, Eaj); bestSafeRang = r; bestSafe = m; }
      }
      const estCand = candidats.has(m);
      if (maxLose < bestScindeurLose ||
          (maxLose === bestScindeurLose && estCand && !bestScindeurCand) ||
          (maxLose === bestScindeurLose && estCand === bestScindeurCand &&
           (Eaj < bestScindeurE - EPS || (Eaj < bestScindeurE + EPS && r < bestScindeurRang)))) {
        bestScindeurLose = maxLose; bestScindeurE = Eaj; bestScindeurRang = r; bestScindeur = m; bestScindeurCand = estCand;
      }
      if (best === null || Eaj < bestE - EPS) { bestE = Eaj; bestRang = r; best = m; }
      else if (Eaj < bestE + EPS && r < bestRang) { bestE = Math.min(bestE, Eaj); bestRang = r; best = m; }
    }
    if (bestSafe !== null) return bestSafe;
    if (bestScindeur !== null) return bestScindeur;
    return best;
  }

  // Fin de partie garantie : si candidats ≤ coups disponibles, ne jouer que des
  // candidats — chaque candidat joué et perdu s'élimine lui-même, donc la
  // solution est trouvée au plus tard au dernier coup disponible. Sinon
  // surrogat maximisant l'information attendue.
  function eattGarantie(pool, remaining, k, attemptsLeft) {
    if (remaining.length <= attemptsLeft) {
      if (remaining.length === 1) return remaining[0];
      return eattWord(remaining, remaining, k, attemptsLeft);
    }
    return eattWord(pool, remaining, k, attemptsLeft);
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

  // Descente de l'arbre de décision : chaque tentative consommée descend d'un
  // niveau (clé = code de feedback base 3 de la tentative, même convention que
  // la génération). Le mot du nœud courant est le coup à jouer — coût nul.
  // Retourne null si le chemin sort de l'arbre (classe rare/non précalculée) ou
  // si le mot stocké est banni/absent du pool : la décision repasse alors en
  // live (table d'ouverture puis eatt), qui reste rapide à ce stade de partie.
  function motDeArbre(k, lettre, attempts, pool) {
    if (!TABLE_ARBRE) return null;
    let node = TABLE_ARBRE[`${k}${lettre}`];
    if (!node || !node.w) return null;
    for (const a of attempts) {
      if (!node.n) return null;
      node = node.n[String(codeDeTentative(a))];
      if (!node || !node.w) return null;
    }
    // Jamais rejouer un mot déjà soumis cette manche, ni un mot déjà validé
    // (il n'a plus rien à apprendre — priorité aux mots non testés).
    if (seenWords.has(node.w) || motsAcceptes.has(node.w)) return null;
    return pool.includes(node.w) ? node.w : null;
  }

  // ==================== CORE SOLVER LOGIC ====================
  let cacheGuess = { cle: null, mot: null };

  function getNextGuess(grid, excludedWords) {
      const { k, startLetter, attempts } = grid;
      const allExcluded = new Set([...excludedWords, ...rejectedWords]);
      const cle = `${k}|${startLetter}|${attempts.map(a => a.word + codeDeTentative(a)).join(',')}`;
      if (cacheGuess.cle === cle && !motsInterdits.has(cacheGuess.mot)) return cacheGuess.mot;
      const attemptsLeft = MAX_ATTEMPTS - attempts.length;
      let remaining = motsSolutions.filter(m => m.length === k && m[0] === startLetter && !allExcluded.has(m));
      for (const a of attempts) {
        remaining = filtreParCode(remaining, a.word, codeDeTentative(a), k);
        if (!remaining.length) break;
      }
      const restantSet = remaining.length ? new Set(remaining) : null;
      // Un mot déjà ACCEPTÉ n'a plus rien à nous apprendre sur le dictionnaire
      // (priorité aux mots non testés) — on ne le re-soumet que s'il reste un
      // candidat solution viable (auquel cas c'est un vrai pari, pas un test).
      let pool = motsCandidats.filter(m => m.length === k && m[0] === startLetter && !allExcluded.has(m) &&
        (!motsAcceptes.has(m) || (restantSet && restantSet.has(m))));
      if (!pool.length) pool = motsCandidats.filter(m => m.length === k && m[0] === startLetter && !allExcluded.has(m));
      if (!pool.length) return null;
      // La vraie solution n'est pas dans le dictionnaire solutions (mot hors
      // liste) → repli sur l'ancien filtrage lettre à lettre.
      if (!remaining.length) {
          const { mots } = filtrerCandidats(pool, grid);
          remaining = mots;
      }
      if (!remaining.length) return null;
      const mot = choisirMot(pool, remaining, attempts, attemptsLeft, k, startLetter);
      cacheGuess = { cle, mot };
      return mot;
  }

  // === STRATÉGIE (portage de openers1-eatt, cf. tools/benchmark.mjs) ===
  // 1er coup : ouverture précalculée (décision à coût nul).
  // 2e coup : mot précalculé pour les 10 classes de feedback les plus probables
  //           (coût nul), décision live sinon (classe rare = peu de candidats =
  //           rapide). Ensuite : eatt avec garantie de victoire, bascule
  //           surrogat/candidat dynamique selon l'état de la partie.
  function choisirMot(pool, remaining, attempts, attemptsLeft, k, startLetter) {
      // L'arbre suppose que les tentatives sont SES propres mots : dès qu'une
      // sonde (checker ou info) est dans la manche, descente interdite.
      const wArbre = arbreValide ? motDeArbre(k, startLetter, attempts, pool) : null;
      if (wArbre) return wArbre;
      if (attempts.length === 0) {
          const w1 = motDeTable(k, startLetter);
          if (w1 && pool.includes(w1)) return w1;
          return heuristicWord(pool, remaining, k);
      }
      if (attempts.length === 1) {
          const w2 = motDeClasse(k, startLetter, codeDeTentative(attempts[0]));
          if (w2 && pool.includes(w2)) return w2;
      }
      if (motsSolutions.length) return eattGarantie(pool, remaining, k, attemptsLeft);
      // Repli si le dictionnaire solutions n'a pas pu être chargé
      if (remaining.length > attemptsLeft && attemptsLeft > 0) return exactMinimax(pool, remaining, k);
      return heuristicWord(remaining, remaining, k);
  }

  // ==================== ANTI-BLOCAGE : GÉNÉRATION DE MOTS ====================
  // Si plus AUCUN mot des listes ne colle aux contraintes (la vraie solution
  // est hors dictionnaire : manche insoluble en liste), on génère des mots
  // compatibles avec TOUTES les couleurs observées (vertes fixées, jaunes
  // présents ailleurs, absentes éliminées) et on les soumet un à un. Tusmo ne
  // punit pas un mot refusé : il l'écarte — le mécanisme de bannissement
  // existant purge les ratés tout seul. Ordre : lettres les plus fréquentes
  // d'abord, pour trouver le mot manquant en quelques propositions.
  // Fréquences des lettres du français (texte courant, % classiques) — même
  // table que le reviewer : éliminer un E pèse ~400× plus qu'un X.
  const FREQ_LETTRES = [8.13, 0.93, 3.38, 3.67, 16.06, 1.06, 0.97, 0.86, 7.56, 0.51, 0.29, 5.52,
    2.96, 7.36, 5.29, 2.92, 1.35, 6.68, 8.08, 7.22, 5.96, 1.31, 0.05, 0.04, 3.06, 0.39];

  function contraintesGrille(grid) {
    const k = grid.k;
    const verte = Array(k).fill(null);
    const poss = Array.from({ length: k }, () => new Set(A));
    // Deux passes par tentative : d'abord les jaunes (lettre PRÉSENTE, au moins
    // une occurrence), puis les absentes — une lettre grise quelque part mais
    // jaune ailleurs (cas de doublons) n'est PAS absente, elle a juste un quota.
    const jaunesGlobal = new Set(), absentesGlobal = new Set();
    for (const a of grid.attempts) {
      for (let j = 0; j < k; j++) {
        if (a.result[j] === 1) verte[j] = a.word[j];
        else if (a.result[j] === 2) jaunesGlobal.add(a.word[j]);
      }
    }
    for (const a of grid.attempts) {
      for (let j = 0; j < k; j++) {
        if (a.result[j] === 0 && !jaunesGlobal.has(a.word[j])) absentesGlobal.add(a.word[j]);
      }
    }
    for (const a of grid.attempts) {
      for (let j = 0; j < k; j++) {
        if (verte[j]) { poss[j] = new Set([verte[j]]); continue; }
        if (a.result[j] === 2) poss[j].delete(a.word[j]);
        else if (a.result[j] === 0) poss[j].delete(a.word[j]);
      }
    }
    for (let j = 0; j < k; j++) {
      if (verte[j]) continue;
      for (const c of absentesGlobal) poss[j].delete(c);
    }
    // Une lettre jaune puis VERTE plus tard (ou l'inverse) a son quota couvert
    // par le vert : l'exiger à nouveau écarterait des mots valides.
    const verteSet = new Set(verte.filter(Boolean));
    const requises = [...jaunesGlobal].filter(c => !verteSet.has(c));
    if (!verte[0] && grid.startLetter) verte[0] = grid.startLetter;
    return { k, verte, poss, requises };
  }

  function genererMots(grid, largeur, capacite) {
    const { k, verte, poss, requises } = contraintesGrille(grid);
    const libres = [];
    for (let j = 0; j < k; j++) if (!verte[j]) libres.push(j);
    if (!libres.length) return [];
    const opts = new Map();
    for (const j of libres) {
      const lettres = [...poss[j]].sort((a, b) => FREQ_LETTRES[IDX[b]] - FREQ_LETTRES[IDX[a]]);
      const requisesIci = new Set(requises.filter(c => lettres.includes(c)));
      const tri = [...requisesIci, ...lettres.filter(c => !requisesIci.has(c))]
        .slice(0, Math.max(largeur, requisesIci.size));
      opts.set(j, tri);
    }
    const sortie = [];
    const mot = Array(k).fill(null);
    for (let j = 0; j < k; j++) if (verte[j]) mot[j] = verte[j];
    const reste = [...requises];
    (function dfs(i) {
      if (sortie.length >= capacite) return;
      if (i >= libres.length) { if (!reste.length) sortie.push(mot.join('')); return; }
      if (reste.length > libres.length - i) return;
      const j = libres[i];
      for (const c of opts.get(j)) {
        const pos = reste.indexOf(c);
        if (pos >= 0) {
          reste.splice(pos, 1);
          mot[j] = c; dfs(i + 1); mot[j] = null;
          reste.splice(pos, 0, c);
        } else {
          mot[j] = c; dfs(i + 1); mot[j] = null;
        }
        if (sortie.length >= capacite) return;
      }
    })(0);
    return sortie;
  }

  // Récupération anti-faux-ban : quand plus AUCUN candidat n'existe (pool
  // vidé par les filtres), le vrai mot a peut-être été banni À TORT (faux
  // refus observés quand le script spammait trop vite pour le serveur).
  // Reproposer les mots interdits/rejetés compatibles avec toutes les
  // couleurs : si le ban était faux, le jeu accepte → victoire ET
  // réhabilitation automatique (marquerAccepte) ; s'il était vrai, le refus
  // ne coûte rien (< 1 s, aucun essai consommé). Les plus fréquents d'abord
  // (le dictionnaire du jeu penche vers les mots fréquents). Exclus : les
  // mots déjà soumis cette manche (pas de boucle sur un refus de la manche).
  function sondeInterdits(grid) {
    const { k, startLetter, attempts } = grid;
    let restants = [...new Set([...motsInterdits, ...rejectedWords])]
      .filter(m => m.length === k && m[0] === startLetter && !seenWords.has(m));
    for (const a of attempts) {
      restants = filtreParCode(restants, a.word, codeDeTentative(a), k);
      if (!restants.length) return null;
    }
    if (!restants.length) return null;
    if (FREQ) restants.sort((a, b) => (FREQ.get(a) ?? Infinity) - (FREQ.get(b) ?? Infinity));
    return restants[0];
  }

  // File de spam pour la manche courante : régénérée à chaque évolution de la
  // grille, élargie une fois (branche complète, capacité ×10) si épuisée.
  let etatSpam = { cle: null, file: [], idx: 0, largeur: 10, capacite: 400 };

  function prochainSpam(grid) {
    const cle = `${grid.k}|${grid.startLetter}|${grid.attempts.map(a => a.word + a.result.join('')).join(',')}`;
    if (etatSpam.cle !== cle) {
      etatSpam = { cle, file: genererMots(grid, 10, 400), idx: 0, largeur: 10, capacite: 400 };
      log(`🧪 Aucun candidat des listes — génération anti-blocage : ${etatSpam.file.length} mots compatibles`);
    }
    while (etatSpam.idx < etatSpam.file.length) {
      const mot = etatSpam.file[etatSpam.idx++];
      if (motsInterdits.has(mot) || rejectedWords.has(mot) || seenWords.has(mot)) continue;
      return mot;
    }
    if (etatSpam.largeur < 26) {
      etatSpam.largeur = 26; etatSpam.capacite = 4000;
      etatSpam.file = genererMots(grid, etatSpam.largeur, etatSpam.capacite);
      etatSpam.idx = 0;
      log(`🧪 Génération élargie : ${etatSpam.file.length} mots compatibles`);
      return prochainSpam(grid);
    }
    return null;
  }

  // ==================== CHECKER : SONDES DE DICTIONNAIRE ====================
  // Le dictionnaire du jeu (mots ACCEPTÉS) est bien plus grand que la liste des
  // mots À TROUVER : un verbe conjugué se soumet mais n'est presque jamais
  // tiré. Toute tentative affichée dans la grille (sonde ou mot de recherche)
  // est donc un mot accepté → ensemble « acceptés » (### ACCEPTES ###) ; un
  // mot refusé 4× va en liste noire comme avant (pour une sonde, c'est un
  // refus VÉRIFIÉ). Les manches servent de banc d'essai : quand la solution
  // est CERTAINE (un seul candidat solutions restant) et qu'il reste ≥ 2
  // coups, on soumet à la place du coup gagnant des mots du corpus non encore
  // testés (même 1re lettre, même longueur). Ordre : les MOINS probables
  // d'abord — un refus coûte < 1 s et ne consomme AUCUN essai, donc balayer
  // la queue rare carte d'abord la sortie de distribution du dictionnaire du
  // jeu : chaque refus est un noir vérifié, la première acceptation marque la
  // frontière, et les mots hors corpus de fréquences (pas de rang connu) ne
  // passent qu'après toute la queue classée.
  // Garantie de ne jamais perdre : une sonde refusée ne consomme pas de coup,
  // une sonde acceptée en consomme un — on ne sonde donc que s'il reste ≥ 2
  // coups, et le dernier coup reste toujours la solution.
  // Plafond de traînée : 12 sondes REFUSÉES par manche maximum. Sans plafond,
  // un dictionnaire de jeu restrictif (ou une lettre rare) transforme la
  // manche en balayage sans fin : des centaines de refus × 4 soumissions,
  // le mot certain n'arrive qu'au bout de longues minutes. 12 refus ≈ 1 min
  // max, et la manche suivante repart avec une nouvelle lettre.
  // La solution survit
  // au feedback de toute sonde acceptée (un mot est toujours compatible avec
  // son propre feedback) → le filtrage la conserve quoi qu'il arrive.
  let etatSonde = { cle: null, gagnant: null };

  // Solution certaine : un seul candidat « solutions » survit aux feedbacks.
  // Les mots INTERDITS en local ne sont PAS éliminés ici : un faux ban local
  // (spam, lag) ne doit jamais bloquer la victoire — soumettre un mot banni
  // refusé pour de vrai ne coûte rien (aucun essai, aucun code), et accepté
  // pour de vrai gagne la manche et réhabilite le mot. Seule exclusion : les
  // mots déjà soumis cette manche (pas de boucle sur un refus). Si la
  // solution est hors liste solutions, on n'a aucune certitude et on ne
  // sonde pas.
  function gagnantCertain(grid) {
    if (!motsSolutions.length) return null;
    const { k, startLetter, attempts } = grid;
    let remaining = motsSolutions.filter(m => m.length === k && m[0] === startLetter && !seenWords.has(m));
    for (const a of attempts) {
      remaining = filtreParCode(remaining, a.word, codeDeTentative(a), k);
      if (!remaining.length) return null;
    }
    return remaining.length === 1 ? remaining[0] : null;
  }

  // Meilleure sonde : mot du corpus non testé, même 1re lettre et même
  // longueur, le plus fréquent d'abord. Exclus : gagnant, déjà acceptés,
  // interdits, rejetés, déjà soumis cette manche.
  function motSonde(grid, gagnant) {
    const { k, startLetter } = grid;
    let meilleur = null, rangPire = -Infinity;
    for (const m of tousLesMots) {
      if (m.length !== k || m[0] !== startLetter) continue;
      if (m === gagnant || motsAcceptes.has(m) || motsInterdits.has(m) ||
          rejectedWords.has(m) || seenWords.has(m)) continue;
      // Rang élevé = mot rare ; hors corpus = -1 (testé en dernier, après
      // toute la queue classée — ce sont des mots sans priorité connue).
      const r = FREQ ? (FREQ.get(m) ?? -1) : 0;
      if (r > rangPire) {
        rangPire = r;
        meilleur = m;
      }
    }
    return meilleur;
  }

  // Choix checker : sonde si la solution est certaine et qu'il reste ≥ 2
  // coups, sinon la solution elle-même. null = solution non certaine → flux
  // normal (arbre/table/eatt). Le cache par signature de grille évite de
  // recalculer le gagnant à chaque poll ; une sonde acceptée change la
  // signature → recompute (la solution y survit, cf. garantie plus haut).
  let sondesJouees = 0;        // sondes checker acceptées cette manche
  let sondesRefusees = 0;      // sondes checker refusées cette manche
  let derniereSonde = null;
  const MAX_SONDES_REFUSEES = 12;

  function choixSonde(grid) {
    // Comptabiliser le sort de la sonde précédente (même mécanisme que les
    // sondes d'info : acceptée = présente dans les tentatives, refusée =
    // bannie/rejetée depuis).
    if (derniereSonde) {
      if (grid.attempts.some(a => a.word === derniereSonde)) sondesJouees++;
      else if (motsInterdits.has(derniereSonde) || rejectedWords.has(derniereSonde)) sondesRefusees++;
      derniereSonde = null;
    }
    const cle = grid.k + '|' + grid.startLetter + '|' +
      grid.attempts.map(a => a.word + codeDeTentative(a)).join(',');
    // Le gagnant certain dépend aussi de seenWords (un refus du gagnant le
    // retire) : ne pas se fier au cache si la grille n'a pas changé mais que
    // le gagnant en cache a été soumis entre-temps.
    if (etatSonde.cle !== cle ||
        (etatSonde.gagnant && seenWords.has(etatSonde.gagnant))) {
      etatSonde = { cle, gagnant: gagnantCertain(grid) };
    }
    if (!etatSonde.gagnant) return null;
    const attemptsLeft = MAX_ATTEMPTS - grid.attempts.length;
    if (attemptsLeft < 2) return etatSonde.gagnant;   // dernier coup : on gagne
    // Plafonds : 12 refusées (traînée), 2 acceptées (chaque acceptation brûle
    // un essai gratuit — avec un dictionnaire de jeu permissif, des sondes
    // acceptées à répétition pouvaient consommer toute la manche).
    if (sondesRefusees >= MAX_SONDES_REFUSEES || sondesJouees >= 2) return etatSonde.gagnant;
    const sonde = motSonde(grid, etatSonde.gagnant);
    if (sonde) { derniereSonde = sonde; return sonde; }
    return etatSonde.gagnant;
  }

  // ==================== SONDES D'INFORMATION (coups 2-3) ====================
  // Le solveur trouve souvent la solution en 2-4 coups : la manche se termine
  // avant d'avoir exploité les 6 essais. Tant que la position est CONFORTEABLE,
  // on joue aux coups 2 et 3 des mots NON candidats (absents du restant — ils
  // ne PEUVENT PAS être la solution, donc jamais de fin de manche prématurée)
  // qui découpent le restant : une sonde acceptée consomme un essai mais donne
  // du feedback ; une sonde refusée ne consomme RIEN. Garantie intacte : on ne
  // sonde que si la pire classe après acceptation reste ≤ coups restants − 1
  // (victoire assurée même au pire feedback) — les positions « délicates »
  // (restant trop gros) ne déclenchent pas de sonde et suivent le flux normal.
  // Sélection : découpe min-max d'abord (tolérance +1), puis mots non encore
  // testés, puis les moins fréquents (les sondes-certaines du checker couvrent
  // déjà le haut du classement ; celles-ci balayent le milieu de distribution).
  // Plafonds par manche : 2 acceptées (« two words »), 4 refusées (temps).
  let etatInfoSonde = { cle: null, file: [], idx: 0 };
  let arbreValide = true;        // faux dès qu'un mot hors parcours d'arbre est joué
  let sondesInfoJouees = 0;      // acceptées cette manche
  let sondesInfoRefusees = 0;    // refusées cette manche
  let derniereSondeInfo = null;

  function choixSondeInfo(grid) {
    // Comptabiliser le sort de la sonde précédente : acceptée = présente dans
    // les tentatives ; refusée = bannie/rejetée depuis.
    if (derniereSondeInfo) {
      if (grid.attempts.some(a => a.word === derniereSondeInfo)) sondesInfoJouees++;
      else if (motsInterdits.has(derniereSondeInfo) || rejectedWords.has(derniereSondeInfo)) sondesInfoRefusees++;
      derniereSondeInfo = null;
    }
    if (sondesInfoJouees >= 2 || sondesInfoRefusees >= 4) return null;
    const cle = grid.k + '|' + grid.startLetter + '|' +
      grid.attempts.map(a => a.word + codeDeTentative(a)).join(',');
    if (etatInfoSonde.cle !== cle) etatInfoSonde = { cle, file: construireSondeInfo(grid), idx: 0 };
    while (etatInfoSonde.idx < etatInfoSonde.file.length) {
      const m = etatInfoSonde.file[etatInfoSonde.idx++];
      if (motsInterdits.has(m) || rejectedWords.has(m) || seenWords.has(m)) continue;
      arbreValide = false;   // le parcours d'arbre suppose ses propres mots
      derniereSondeInfo = m;
      return m;
    }
    return null;
  }

  function construireSondeInfo(grid) {
    const { k, startLetter, attempts } = grid;
    const attemptsLeft = MAX_ATTEMPTS - attempts.length;
    // Après l'ouverture uniquement, et il faut garder de la marge pour finir.
    if (attempts.length < 1 || attemptsLeft < 3 || !motsSolutions.length) return [];
    let remaining = motsSolutions.filter(m => m.length === k && m[0] === startLetter && !motsInterdits.has(m));
    for (const a of attempts) {
      remaining = filtreParCode(remaining, a.word, codeDeTentative(a), k);
      if (!remaining.length) return [];
    }
    // Au-delà, même une découpe parfaite ne passe pas le test de garantie :
    // inutile de payer le calcul. (Plafond réduit sur mobile : le coût est
    // candidats × restant évaluations de feedback — rester sous ~1 M pour ne
    // pas bloquer le fil principal du téléphone.)
    const PLAFOND_RESTANT = MOBILE ? 400 : 800;
    if (remaining.length < 2 || remaining.length > PLAFOND_RESTANT) return [];
    const remainingSet = new Set(remaining);
    const nClasses = 3 ** k;
    const classes = new Int32Array(nClasses);
    const safe = [];
    let vus = 0;
    for (const m of tousLesMots) {
      if (m.length !== k || m[0] !== startLetter) continue;
      if (remainingSet.has(m) || motsInterdits.has(m) || rejectedWords.has(m) || seenWords.has(m) || motsAcceptes.has(m)) continue;
      if (++vus > (MOBILE ? 3000 : 8000)) break;
      classes.fill(0);
      const mCodes = codeDe(m);
      for (const s of remaining) classes[feedbackCodeBinaire(mCodes, codeDe(s), k)]++;
      let maxLose = 0;
      for (let c = 0; c < nClasses; c++) if (classes[c] > maxLose) maxLose = classes[c];
      if (maxLose <= attemptsLeft - 1) safe.push([m, maxLose]);
    }
    if (!safe.length) return [];
    let min = Infinity;
    for (const [, L] of safe) if (L < min) min = L;
    const rangDe = (m) => FREQ ? (FREQ.get(m) ?? 0) : 0;   // 0 = hors corpus
    const elus = safe.filter(([, L]) => L <= min + 1);
    elus.sort((a, b) => {
      const ua = motsAcceptes.has(a[0]) ? 1 : 0, ub = motsAcceptes.has(b[0]) ? 1 : 0;
      if (ua !== ub) return ua - ub;                       // non testés d'abord
      const ra = rangDe(a[0]), rb = rangDe(b[0]);
      if ((ra > 0) !== (rb > 0)) return ra > 0 ? -1 : 1;   // corpus classé d'abord
      if (ra !== rb) return rb - ra;                       // rares d'abord
      return a[0] < b[0] ? -1 : 1;
    });
    return elus.map(x => x[0]);
  }

  function solverState(grid, excludedWords = new Set()) {
    const { k, startLetter } = grid;
    const allExcluded = new Set([...excludedWords, ...rejectedWords]);

    const pool = tousLesMots.filter(m => m.length === k && m[0] === startLetter && !allExcluded.has(m));
    let candidats = motsCandidats.filter(m => m.length === k && m[0] === startLetter && !allExcluded.has(m));
    if (!candidats.length) candidats = pool;

    const { mots } = filtrerCandidats(candidats, grid);
    const probs = computeProbs(mots.length ? mots : pool);
    const best = getNextGuess(grid, excludedWords);

    const scored = pool.filter(w => !allExcluded.has(w)).map(w => ({
      w, s: score(w, probs, new Set(mots))
    })).sort((a, b) => b.s - a.s);

    return {
      k, startLetter,
      remaining: mots,
      best: best,
      top: scored.slice(0, 8).map(x => x.w),
      poolSize: pool.length
    };
  }

  // ==================== NEW WORD DETECTION ====================
  function resetForNewWord(grid) {
      const newWordDetected = grid.startLetter !== currentStartLetter || grid.k !== currentWordLength;
      // Nouveau tour = la grille est repartie de zéro après avoir contenu des
      // essais. (lastAttemptCount > 0, sinon "attempts 0 / lastAttemptCount 0"
      // se déclenchait en boucle à chaque poll en début de manche)
      const newRoundDetected = grid.attempts.length === 0 && lastAttemptCount > 0;
      const attemptsReduced = grid.attempts.length < lastAttemptCount && lastAttemptCount >= 0;
      if (newWordDetected || newRoundDetected || attemptsReduced) {
          if (lastSentWord && !grid.attempts.some(a => a.word === lastSentWord)) {
              rejectedWords.add(lastSentWord);
              seenWords.add(lastSentWord);
              log(`⚠️ Mot rejeté: ${lastSentWord}`);
          }
          seenWords.clear();
          currentStartLetter = grid.startLetter;
          currentWordLength = grid.k;
          lastAttemptCount = grid.attempts.length;
          stagnationCount = 0;
          lastSentWord = null;
          proposalCount = 0;
          essaisSansEvolution = 0;
          signatureReference = null;
          motEnTest = null;
          rejetsToast = 0;
          toastAvantEnvoi = 0;
          ligneStable = null;
          feedbackCache.clear();
          motVuEnSaisie = false;
          arbreValide = true;
          sondesInfoJouees = 0;
          sondesInfoRefusees = 0;
          derniereSondeInfo = null;
          sondesJouees = 0;
          sondesRefusees = 0;
          derniereSonde = null;
          if (newWordDetected) {
              log(`🆕 Nouveau mot détecté: ${grid.k} lettres, départ "${grid.startLetter}"`);
          } else if (newRoundDetected) {
              log('🔄 Nouveau tour détecté');
          } else {
              log('🔄 Grille réinitialisée (nouveau mot)');
          }
          return true;
      }
      return false;
  }

  // ==================== TIMING & INPUT ====================
  const rand = (min, max) => min + Math.random() * (max - min);
  function getTiming() {
    return {
      betweenKeys: () => rand(40, 100),
      beforeEnter: () => rand(200, 500),
      betweenRounds: () => rand(DELAY_MIN, DELAY_MAX),
      initialPause: () => rand(500, 1500)
    };
  }

  const BOTING = {
    betweenKeys: () => 1,
    beforeEnter: () => 1,
    betweenRounds: () => 5,
    initialPause: () => 1
  };

  function getCurrentTiming() {
    return MODE === 'boting' ? BOTING : getTiming();
  }

  function pressKey(key) {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
  }

  // Cadence anti-spam : le serveur a besoin de quelques dizaines de ms pour
  // enregistrer une soumission — deux Entrées trop rapprochées peuvent faire
  // passer un mot valide pour refusé (origine probable des faux noirs). On
  // impose un délai minimal entre deux soumissions, tous chemins confondus
  // (recherche, sondes, repropositions).
  const DELAI_MIN_ENVOIS = 20;
  let tempsDerniereSoumission = 0;
  async function attendreDelaiEnvoi() {
    const ecoule = Date.now() - tempsDerniereSoumission;
    if (tempsDerniereSoumission > 0 && ecoule < DELAI_MIN_ENVOIS) {
      await new Promise(r => setTimeout(r, DELAI_MIN_ENVOIS - ecoule));
    }
  }

  function typeWord(word) {
    const timing = getCurrentTiming();
    return async () => {
      if (MODE === 'boting') {
        // Boting : tous les keydown sont dispatchés d'affilée (les événements
        // sont traités de façon synchrone par la page) — un mot part en ~1
        // frame au lieu de k × timeout clampé.
        for (const l of word.toUpperCase()) pressKey(l);
        await new Promise(r => setTimeout(r, 0));
        pressKey('Enter');
        tempsDerniereSoumission = Date.now();
        return;
      }
      for (const l of word.toUpperCase()) {
        pressKey(l);
        await new Promise(r => setTimeout(r, timing.betweenKeys()));
      }
      await new Promise(r => setTimeout(r, timing.beforeEnter()));
      pressKey('Enter');
      tempsDerniereSoumission = Date.now();
    };
  }

  async function clearCurrentLine() {
    const timing = getCurrentTiming();
    if (MODE === 'boting') {
      for (let i = 0; i < 15; i++) pressKey('Backspace');
      await new Promise(r => setTimeout(r, 10));
      return;
    }
    for (let i = 0; i < 15; i++) {
      pressKey('Backspace');
      await new Promise(r => setTimeout(r, timing.betweenKeys()));
    }
    await new Promise(r => setTimeout(r, 10));
  }

  // ==================== AUTO-PLAY LOOP ====================
  function startAutoPlayLoop() {
    stopAutoPlay();
    autoBusy = false;
    autoPlayStep();
  }

  function stopAutoPlay() {
    autoBusy = true;
    if (autoPlayTimeout) clearTimeout(autoPlayTimeout);
    autoPlayTimeout = null;
  }

  function toggleAutoPlay() {
    autoPaused = !autoPaused;
    if (!autoPaused && (MODE === 'auto' || MODE === 'boting')) {
      startAutoPlayLoop();
    } else {
      stopAutoPlay();
    }
  }

  // Signature de l'état de la grille : tentatives colorées UNIQUEMENT. La ligne
  // de saisie est volontairement exclue : le cycle d'un mot refusé (effacer →
  // retaper → refus) la fait passer de « mot » à '' puis revenir, ce qui
  // oscillait la signature et remettait le compteur « sans évolution » à 1 en
  // boucle → reproposition infinie sans jamais bannir.
  function signatureGrille(g) {
    if (!g) return null;
    return g.attempts.map(a => a.word + a.result.join('')).join(',');
  }

  // Deadline horloge murale : un mot en vol non validé après REFUS_DELAI_MAX
  // est banni sans condition. Immunisé contre TOUT reset de compteur (lecture
  // oscillante, toast avalé, reproposition ratée) — c'est la sortie garantie.
  const REFUS_DELAI_MAX = 12000;
  let tempsEnvoiMot = 0;

  async function autoPlayStep() {
    if (autoPaused || autoBusy) return;
    autoBusy = true;

    try {
      // Popup ouverte → on ne lit pas, on ne tape pas, on ne conclut RIEN
      // (ni refus, ni stagnation, ni bannissement) : les lectures seraient
      // faussées par le contenu de la popup et le clavier peut être avalé.
      const popup = popupOuverte();
      if (popup !== popupPrecedente) {
        popupPrecedente = popup;
        if (!popup) {
          // Fermeture : on repart d'un état frais, sans bannir sur la foi de
          // lectures faites pendant l'ouverture.
          stagnationCount = 0;
          essaisSansEvolution = 0;
          signatureReference = null;
          motEnTest = null;
          lastAttemptCount = -1;
          // Le mot en vol est CONSERVÉ (ainsi que lettreEnvoi/kEnvoi) : le
          // reset intégral remettait lastSentWord/proposalCount à zéro et, si
          // l'élément détecté n'était qu'un toast de refus qui clignote,
          // reproposait le même mot en boucle. Le changement de manche reste
          // couvert par la vérification lettreEnvoi/kEnvoi, et la deadline
          // horloge murale garantit la sortie même si les compteurs sont
          // perturbés.
          toastAvantEnvoi = rejetsToast;
          ligneStable = null;
          attenteStabilisation = 0;
          log('🔄 Popup fermée : reprise sur un état frais');
        }
      }
      if (popup) {
        autoBusy = false;
        autoPlayTimeout = setTimeout(autoPlayStep, MODE === 'boting' ? 20 : 200);
        return;
      }

      let grid = readGrid();
      if (!grid || grid.startLetter === null) {
        autoBusy = false;
        autoPlayTimeout = setTimeout(autoPlayStep, MODE === 'boting' ? 5 : 100);
        return;
      }

      // Toute tentative affichée dans la grille = mot accepté par le dictionnaire
      // du jeu (sondes du checker comprises). Vérité serveur, enregistrée pour
      // l'export ### ACCEPTES ### — et réhabilitation d'un éventuel faux bannissement.
      for (const a of grid.attempts) marquerAccepte(a.word);

      // Verrou « plateau fidèle » : ce plateau est celui où NOS mots atterrissent
      // (tentative validée ou ligne de saisie) — il doit gagner le choix tant
      // qu'il existe, même si un autre plateau semble plus attractif au score.
      if (lastSentWord && (grid.attempts.some(a => a.word === lastSentWord) ||
          (grid.activeLine && grid.activeLine.includes(lastSentWord)))) {
        plateauFidele = { k: grid.k, x0: grid.x0 };
      }

      // ⚠️ D'ABORD le mot en attente — AVANT la détection de nouveau tour.
      // Avant, resetForNewWord tournait avant ce bloc : si le mot refusé était
      // sur la 1re ligne d'une manche (attempts = 0, lastAttemptCount = 0),
      // "newRoundDetected" se déclenchait à CHAQUE poll, remettait lastSentWord
      // et proposalCount à zéro → le mot n'était jamais banni, juste rejeté
      // en mémoire → resoumis à la manche suivante → spam sans fin.
      if (lastSentWord) {
        // Le mot en vol a été calculé pour une AUTRE manche (la grille montre
        // déjà le nouveau mot) → abandon immédiat sans bannissement : il n'a
        // jamais été soumis à la manche courante.
        if (lettreEnvoi !== null && (grid.startLetter !== lettreEnvoi || grid.k !== kEnvoi)) {
          log(`🔄 Manche changée pendant l'envoi de ${lastSentWord}, abandon sans bannissement`);
          lastSentWord = null;
          proposalCount = 0;
          essaisSansEvolution = 0;
          signatureReference = null;
          motEnTest = null;
          autoBusy = false;
          autoPlayTimeout = setTimeout(autoPlayStep, MODE === 'boting' ? 10 : 200);
          return;
        }
        const wordInAttempts = grid.attempts.some(a => a.word === lastSentWord);
        // Les lettres sont toujours dans la ligne de saisie → le mot n'est
        // PAS validé (il ne doit ni être traité comme tel, ni filtrer les
        // candidats) : on passe par le chemin refus/reproposition.
        const encoreEnSaisie = grid.activeLine === lastSentWord ||
          (grid.activeLine && grid.activeLine.includes(lastSentWord));
        if (encoreEnSaisie) motVuEnSaisie = true;
        if (!wordInAttempts || encoreEnSaisie) {
          // Le mot envoyé n'est pas (encore) validé. Détection du refus par
          // OBSERVATION de la grille, pas par un compteur d'Entrée (celui-ci
          // était remis à zéro par la moindre lecture ratée → boucle de rejet
          // infinie). Grille identique à la proposition précédente = le mot
          // n'a rien changé = Tusmo le refuse.
          const sig = signatureGrille(grid);
          if (motEnTest === lastSentWord && sig === signatureReference) {
            essaisSansEvolution++;
          } else {
            motEnTest = lastSentWord;
            signatureReference = sig;
            essaisSansEvolution = 1;
          }
          const toastsMot = rejetsToast - toastAvantEnvoi;
          // 2 toasts pour le même mot = refus serveur définitif (le toast
          // « mot inconnu » n'apparaît que sur un rejet) ; le compteur
          // « sans évolution » reste le filet de secours.
          // 3 signaux de refus, il suffit d'un seul : grille figée, toasts
          // « mot inconnu », ou REJECT_AFTER propositions (Entrée) sans
          // validation — ce dernier compteur est immunisé contre une lecture
          // de grille instable (signature qui oscille = compteur d'essais
          // réinitialisé en boucle = jamais de ban = reproposition infinie).
          // Bannissement exige une PREUVE : toast serveur (« mot inconnu »),
          // ou signaux de grille figée SEULEMENT si le mot a été vu dans la
          // ligne de saisie du plateau lu. Sans cette garde, une lecture du
          // MAUVAIS plateau (mobile : ancien plateau terminé encore visible)
          // ou une saisie ratée ressemblait à un refus → bannissement en masse
          // de mots pourtant valides.
          const signauxRefus = essaisSansEvolution >= SANS_EVOLUTION_MAX || proposalCount >= REJECT_AFTER ||
              (tempsEnvoiMot && Date.now() - tempsEnvoiMot > REFUS_DELAI_MAX);
          if (toastsMot >= 2 || (signauxRefus && motVuEnSaisie)) {
            bannirMot(lastSentWord);
            await clearCurrentLine();
            lastSentWord = null;
            proposalCount = 0;
            essaisSansEvolution = 0;
            signatureReference = null;
            motEnTest = null;
            // Réarmer le compteur de stagnation : le mot refusé n'est jamais
            // devenu une tentative, la grille n'a donc pas changé — sans ce
            // réarmement, la boucle « effacement forcé » tournait en rond
            // et le bot ne reproposait plus jamais rien (bloqué après chaque
            // bannissement).
            lastAttemptCount = -1;
            desyncConsecutifs = 0;
          } else if (signauxRefus && !motVuEnSaisie) {
            // Signaux de refus mais le mot n'a JAMAIS été vu dans la ligne de
            // saisie du plateau lu → on ne sait PAS où il a atterri (mauvais
            // plateau relu, saisie avalee…). Aucun ban (donnée invérifiable) :
            // on abandonne et on repart sur une lecture fraîche. Après 5
            // abandons consécutifs, pause : mieux vaut s'arrêter que de
            // bannir en aveugle des mots peut valides.
            desyncConsecutifs++;
            log(`⚠️ ${lastSentWord} jamais vu en saisie (plateau lu ≠ plateau joué ?) — abandon sans ban (${desyncConsecutifs}/5)`);
            await clearCurrentLine();
            lastSentWord = null;
            proposalCount = 0;
            essaisSansEvolution = 0;
            signatureReference = null;
            motEnTest = null;
            motVuEnSaisie = false;
            lastAttemptCount = -1;
            // L'identité du plateau lu est suspecte (nos mots n'y atterrissent
            // pas) → relâcher le verrou pour permettre une re-sélection.
            plateauFidele = null;
            if (desyncConsecutifs >= 5) {
              autoPaused = true;
              log('⏸️ PAUSE auto : saisie/lecture désynchronisée — vérifier la grille puis relancer.');
            }
          } else {
            // On laisse le temps à la validation en scrutant la grille toutes
            // les 20 ms (au lieu d'attendre une durée fixe) : on repart dès
            // que le mot apparaît, et on ne REPROPOSE qu'après écoulement du
            // budget complet — rapide quand le serveur répond vite, sûr quand
            // il est lent (une reproposition prématurée gaspillerait un coup).
            // Toast déjà vu pour ce mot = refus certain : inutile d'attendre
            // la validation, on repropose tout de suite.
            const BUDGET = toastsMot >= 1 ? 1 : (MODE === 'boting' ? 26 : 40);  // 15 ms × N = 390 / 800 ms
            let g2 = null;
            for (let i = 0; i < BUDGET; i++) {
              await new Promise(r => setTimeout(r, MODE === 'boting' ? 15 : 20));
              g2 = readGrid();
              const tour = !g2 || g2.startLetter === null ||
                g2.startLetter !== grid.startLetter || g2.k !== grid.k ||
                g2.attempts.length < grid.attempts.length;
              if (tour || (g2 && g2.attempts.some(a => a.word === lastSentWord))) break;
            }
            // Lecture ratée (g2 null) ≠ manche terminée : on ne conclut rien,
            // les compteurs de refus restent intacts.
            const tourChange = !!g2 && (g2.startLetter === null ||
              g2.startLetter !== grid.startLetter || g2.k !== grid.k ||
              g2.attempts.length < grid.attempts.length);
            if (tourChange) {
              // La manche a changé pendant l'envoi : on ne peut pas conclure à
              // un refus → on abandonne ce mot SANS le bannir
              log(`🔄 Manche terminée pendant l'envoi de ${lastSentWord}, pas de bannissement`);
              lastSentWord = null;
              proposalCount = 0;
            } else if (g2 && g2.attempts.some(a => a.word === lastSentWord)) {
              log(`✅ ${lastSentWord} validé entre-temps`);
            } else if (!g2) {
              // Lecture ratée (animation, transition) : on ne conclut rien et
              // on ne repropose PAS — reproposer à l'aveugle injectait le mot
              // dans la manche suivante (décalage d'un mot → bannissement à tort).
              log('⏳ Lecture de grille ratée, décision reportée au prochain tour');
            } else {
              log(`↩️ Reproposition de ${lastSentWord} (${proposalCount + 1}/${REJECT_AFTER})`);
              await clearCurrentLine();
              await attendreDelaiEnvoi();
              await typeWord(lastSentWord)();
              proposalCount++;  // Entrée pressée → une proposition de plus
            }
          }
          autoBusy = false;
          autoPlayTimeout = setTimeout(autoPlayStep, MODE === 'boting' ? 5 : 200);
          return;
        }

        // Mot validé par Tusmo
        proposalCount = 0;
        essaisSansEvolution = 0;
        signatureReference = null;
        const monEssai = grid.attempts.find(a => a.word === lastSentWord);
        if (!monEssai) {
          autoBusy = false;
          autoPlayTimeout = setTimeout(autoPlayStep, MODE === 'boting' ? 5 : 100);
          return;
        }
        // L'animation de coloration dure quelques centaines de ms et les
        // cases « absent » n'ont pas de fond : on n'intègre le retour qu'une
        // fois la ligne stable (deux lectures identiques à cet intervalle).
        const ligne = monEssai.word + monEssai.result.join('');
        if (ligne !== ligneStable && attenteStabilisation < 8) {
          ligneStable = ligne;
          attenteStabilisation++;
          await new Promise(r => setTimeout(r, MODE === 'boting' ? 120 : 500));
          autoBusy = false;
          autoPlayTimeout = setTimeout(autoPlayStep, MODE === 'boting' ? 5 : 100);
          return;
        }
        if (monEssai.result.every(r => r === 1)) enregistrerSolution(monEssai.word);
        lastSentWord = null;
      }

      const isNewWord = resetForNewWord(grid);
      if (isNewWord) {
        await clearCurrentLine();
        await new Promise(r => setTimeout(r, MODE === 'boting' ? 5 : 500));
        grid = readGrid();
        if (!grid || grid.startLetter === null) {
          autoBusy = false;
          autoPlayTimeout = setTimeout(autoPlayStep, MODE === 'boting' ? 5 : 200);
          return;
        }
      }

      if (grid.attempts.length === lastAttemptCount) {
        stagnationCount++;
        if (stagnationCount >= 3) {
          log('⚠️ Stagnation détectée, effacement forcé...');
          await clearCurrentLine();
          stagnationCount = 0;
          autoBusy = false;
          autoPlayTimeout = setTimeout(autoPlayStep, MODE === 'boting' ? 30 : 200);
          return;
        }
      } else {
        stagnationCount = 0;
        lastAttemptCount = grid.attempts.length;
      }

      // Manche déjà terminée (tout-vert présent, ou 6 essais) → ne RIEN soumettre :
      // un mot calculé sur une manche finie atterrirait dans la manche suivante
      // (refus — ou pire, accepté et corrupteur si la lettre imposée coïncide).
      if (grid.attempts.length >= MAX_ATTEMPTS ||
          grid.attempts.some(a => a.result.every(r => r === 1))) {
        autoBusy = false;
        autoPlayTimeout = setTimeout(autoPlayStep, MODE === 'boting' ? 10 : 200);
        return;
      }

      let nextGuess = null;
      // Checker : sonde le dictionnaire avec les coups gratuits (solution
      // certaine), puis sondes d'information aux coups 2-3 (position confortable,
      // mots non candidats — pas de fin de manche prématurée). null → flux normal.
      if (CHECKER) nextGuess = choixSonde(grid);
      if (!nextGuess && CHECKER) nextGuess = choixSondeInfo(grid);
      if (!nextGuess) nextGuess = getNextGuess(grid, seenWords);
      if (!nextGuess) {
        // Manche insoluble en liste (solution hors dictionnaire, ou pire :
        // vraie solution éliminée par un faux ban local) : d'abord reproposer
        // les bannis compatibles (réhabilitation gratuite, victoire si le ban
        // était faux), sinon mode spam — mots générés compatibles avec toutes
        // les couleurs, un refus ne coûte rien et le bannissement purge les
        // ratés.
        nextGuess = sondeInterdits(grid);
      }
      if (!nextGuess) {
        const motSpam = prochainSpam(grid);
        if (motSpam) {
          log('🧪 Mot généré (hors listes) : ' + motSpam);
          nextGuess = motSpam;
        }
      }
      if (!nextGuess) {
        log('❌ Plus de mots valides, attente d\'une mise à jour...');
        autoBusy = false;
        autoPlayTimeout = setTimeout(autoPlayStep, MODE === 'boting' ? 50 : 1000);
        return;
      }

      // Effacer les lettres restées dans la ligne active (mot refusé par Tusmo)
      // AVANT de taper le mot suivant, sinon les lettres s'empilent → refus en cascade.
      // En mode boting on efface toujours (rapide et sans risque).
      if (MODE === 'boting' || (grid.activeLine && grid.activeLine.length > 1)) {
        await clearCurrentLine();
        const g2 = readGrid();
        if (g2) grid = g2;
      }

      // Dernière vérification avant soumission : la manche peut avoir changé
      // pendant le calcul du choix (nouveau mot apparu, essai validé,
      // transition de fin de manche) — un mot calculé pour l'ancienne grille
      // ne doit JAMAIS partir.
      const gAvant = readGrid();
      if (!gAvant || gAvant.k !== grid.k || gAvant.startLetter !== grid.startLetter ||
          gAvant.attempts.length !== grid.attempts.length) {
        log('⏳ Manche changée pendant le choix, soumission annulée');
        autoBusy = false;
        autoPlayTimeout = setTimeout(autoPlayStep, MODE === 'boting' ? 5 : 100);
        return;
      }

      seenWords.add(nextGuess);
      toastAvantEnvoi = rejetsToast;
      ligneStable = null;
      attenteStabilisation = 0;
      motVuEnSaisie = false;
      lastSentWord = nextGuess;
      lettreEnvoi = grid.startLetter;
      kEnvoi = grid.k;
      log(`✅ Je joue: ${nextGuess} (proposition 1/${REJECT_AFTER})`);
      await attendreDelaiEnvoi();
      tempsEnvoiMot = Date.now();
      await typeWord(nextGuess)();
      proposalCount = 1;  // Entrée pressée → 1re proposition

      autoBusy = false;
      autoPlayTimeout = setTimeout(autoPlayStep, MODE === 'boting' ? 30 : 200);

    } catch (e) {
      log('❌ Erreur:', e);
      autoBusy = false;
      autoPlayTimeout = setTimeout(autoPlayStep, 1000);
    }
  }

  // ==================== UI PANEL ====================
  let autoBtn, pauseBtn, banBtn, solBtn;

  function updateSolBtn() {
    if (solBtn) solBtn.textContent = `📋 ${solutionsEnregistrees().length} · ✅ ${motsAcceptes.size} · 🚫 ${motsInterdits.size}`;
  }

  // Ligne d'état de la collecte, affichée en tête du panneau.
  function etatCollecte() {
    const n = solutionsEnregistrees().length;
    return `📋 ${n} tirage(s) · ✅ ${motsAcceptes.size} accepté(s) · 🚫 ${motsInterdits.size} interdit(s) (local)`;
  }

  function updateBanBtn() {
    if (banBtn) banBtn.textContent = `🚫 ${motsInterdits.size} interdit(s)`;
  }

  // (Détection mobile : voir MOBILE en tête de script — elle conditionne aussi
  // les budgets de calcul.)
  const PANNEAU_REPLIE_KEY = 'tusmo_panneau_replie';

  function buildPanel() {
    const panel = document.createElement('div');
    panel.style.cssText = `position:fixed;top:10px;right:10px;z-index:99999;background:#1e1e2e;color:#fff;padding:10px 14px;border-radius:10px;font:13px/1.5 monospace;max-width:350px;box-shadow:0 4px 14px rgba(0,0,0,.4)`;
    if (MOBILE) {
      // Mobile : le panneau 350 px en haut à droite couvre quasiment tout un
      // écran de téléphone et bloque la grille. Il devient un panneau bas,
      // pleine largeur, hauteur limitée et défilable.
      panel.style.cssText = `position:fixed;left:8px;right:8px;bottom:8px;top:auto;z-index:99999;background:#1e1e2e;color:#fff;padding:10px 12px;border-radius:10px;font:13px/1.5 monospace;max-width:none;max-height:45vh;overflow-y:auto;-webkit-overflow-scrolling:touch;box-shadow:0 4px 14px rgba(0,0,0,.4)`;
    }

    const title = document.createElement('div');
    title.textContent = 'Tusmo Collector v8.2.5';
    title.style.cssText = 'font-weight:bold;margin-bottom:6px;cursor:move';

    const state = document.createElement('div');
    state.id = 'ts-state';
    state.style.cssText = 'white-space:pre-wrap;opacity:.95';

    const btnRow1 = document.createElement('div');
    btnRow1.style.cssText = 'display:flex;gap:6px;margin-top:8px' + (MOBILE ? ';flex-wrap:wrap' : '');

    const btnRow2 = document.createElement('div');
    btnRow2.style.cssText = 'display:flex;gap:6px;margin-top:6px' + (MOBILE ? ';flex-wrap:wrap' : '');

    const delayRow = document.createElement('div');
    delayRow.style.cssText = 'display:flex;gap:6px;margin-top:6px;align-items:center' + (MOBILE ? ';flex-wrap:wrap' : '');

    const mkBtn = (label, fn, bg = '#5b6cff') => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = `flex:1;padding:${MOBILE ? '9px 10px' : '4px 6px'};border:0;border-radius:6px;background:${bg};color:#fff;cursor:pointer;font-size:${MOBILE ? '13px' : '12px'};min-height:${MOBILE ? '38px' : '0'}`;
      b.onclick = fn;
      return b;
    };

    const mkInput = (value, min, max, onChange, label = '') => {
      const container = document.createElement('div');
      container.style.cssText = 'display:flex;align-items:center;gap:4px';
      if (label) {
        const labelEl = document.createElement('span');
        labelEl.textContent = label;
        labelEl.style.cssText = 'font-size:12px';
        container.appendChild(labelEl);
      }
      const input = document.createElement('input');
      input.type = 'number';
      input.value = value;
      input.min = min;
      input.max = max;
      input.style.cssText = 'width:60px;padding:2px 4px;border:0;border-radius:4px;background:#3a3f5c;color:#fff;font-size:12px';
      input.onchange = onChange;
      container.appendChild(input);
      return { container, input };
    };

    btnRow1.appendChild(mkBtn('Lire', refresh));
    btnRow1.appendChild(mkBtn('Copier JSON', () => {
      const g = readGrid();
      if (g) GM_setClipboard(JSON.stringify(g, null, 2));
    }));

    // Bouton liste des mots interdits : clic = purge (utile si un mot valide
    // a été banni par erreur à cause d'un lag)
    banBtn = mkBtn(`🚫 ${motsInterdits.size} interdit(s)`, () => {
      if (!motsInterdits.size) return;
      const apercu = [...motsInterdits].slice(0, 20).join(', ') + (motsInterdits.size > 20 ? '…' : '');
      if (confirm(`Supprimer les ${motsInterdits.size} mot(s) interdit(s) ?\n\n${apercu}`)) {
        motsInterdits.clear();
        sauvegarderInterdits();
        updateBanBtn();
        chargerMots().then(refresh);
      }
    }, '#c0392b');
    btnRow1.appendChild(banBtn);

    // Export combiné : un seul collage avec les tirages (mots à trouver), les
    // mots acceptés par le jeu (sondes comprises) et la liste noire, routés
    // automatiquement par tools/collecter_tirages.py / le notebook.
    solBtn = mkBtn(`📋 ${solutionsEnregistrees().length} · ✅ ${motsAcceptes.size} · 🚫 ${motsInterdits.size}`, () => {
      const tirages = solutionsEnregistrees();
      const noirs = [...motsInterdits];
      const acceptes = [...motsAcceptes];
      if (!tirages.length && !noirs.length && !acceptes.length) return;
      let texte = '';
      if (tirages.length) texte += '### TIRAGES ###\n' + tirages.join('\n') + '\n';
      if (noirs.length) texte += '### NOIRS ###\n' + noirs.join('\n') + '\n';
      if (acceptes.length) texte += '### ACCEPTES ###\n' + acceptes.join('\n') + '\n';
      texte = texte.replace(/\n$/, '');
      if (typeof GM_setClipboard === 'function') GM_setClipboard(texte);
      else navigator.clipboard.writeText(texte);
      log(`📋 ${tirages.length} tirage(s) · ✅ ${acceptes.length} accepté(s) · 🚫 ${noirs.length} interdit(s) copiés`);
    }, '#2e9e4f');
    btnRow1.appendChild(solBtn);

    // Reset local : vide les tirages collectés ET la liste noire si le bot
    // a enregistré/banni un mot par erreur. Redémarre proprement une collecte.
    const resetBtn = mkBtn('♻ Reset', () => {
      const nSol = solutionsEnregistrees().length;
      const nNoirs = motsInterdits.size;
      const nAcc = motsAcceptes.size;
      if (!nSol && !nNoirs && !nAcc) return;
      const apercuNoirs = [...motsInterdits].slice(0, 10).join(', ') + (nNoirs > 10 ? '…' : '');
      if (confirm(
        'Vider les listes locales ?\n\n' +
        `• ${nSol} tirage(s) collecté(s)\n` +
        `• ${nAcc} mot(s) accepté(s) (sondes)\n` +
        `• ${nNoirs} mot(s) interdit(s) (liste noire)\n${apercuNoirs}\n\n` +
        'Cette action est définitive (les listes du dépôt ne sont pas touchées).'
      )) {
        localStorage.removeItem(SOLUTIONS_KEY);
        if (typeof GM_setValue === 'function') {
          GM_setValue(FORBIDDEN_KEY, null);
          GM_setValue(ACCEPTES_KEY, null);
        }
        localStorage.removeItem(FORBIDDEN_KEY);
        localStorage.removeItem(ACCEPTES_KEY);
        motsInterdits.clear();
        rejectedWords.clear();
        motsAcceptes.clear();
        updateSolBtn();
        updateBanBtn();
        chargerMots().then(refresh);
        log('♻ Listes locales réinitialisées');
      }
    }, '#8e44ad');
    btnRow1.appendChild(resetBtn);

    const modeBtn = mkBtn(`Mode: ${MODE}`, () => {
      MODE = MODE === 'read' ? 'suggest' : (MODE === 'suggest' ? 'auto' : (MODE === 'auto' ? 'boting' : 'read'));
      modeBtn.textContent = `Mode: ${MODE}`;
      autoBtn.textContent = MODE === 'boting' ? '▶ Boting' : '▶ Auto';
      autoBtn.style.background = MODE === 'boting' ? '#e74c3c' : '#2e9e4f';
      autoBtn.style.display = (MODE === 'auto' || MODE === 'boting') ? 'block' : 'none';
      pauseBtn.style.display = (MODE === 'auto' || MODE === 'boting') ? 'block' : 'none';
      delayRow.style.display = (MODE === 'auto') ? 'flex' : 'none';
      if (MODE === 'auto' || MODE === 'boting') {
        if (!autoPaused) startAutoPlayLoop();
      } else {
        stopAutoPlay();
      }
      chargerMots().then(refresh);
    }, '#3a3f5c');

    autoBtn = mkBtn(MODE === 'boting' ? '▶ Boting' : '▶ Auto', () => {
      autoPaused = false;
      pauseBtn.textContent = '⏸ Pause';
      startAutoPlayLoop();
    });
    autoBtn.style.background = MODE === 'boting' ? '#e74c3c' : '#2e9e4f';
    autoBtn.style.display = (MODE === 'auto' || MODE === 'boting') ? 'block' : 'none';

    pauseBtn = mkBtn('⏸ Pause', () => {
      toggleAutoPlay();
      pauseBtn.textContent = autoPaused ? '▶ Reprendre' : '⏸ Pause';
    }, '#f39c12');
    pauseBtn.style.display = (MODE === 'auto' || MODE === 'boting') ? 'block' : 'none';

    const minDelay = mkInput(DELAY_MIN, 0, 10000, (e) => {
      DELAY_MIN = Math.max(0, parseInt(e.target.value) || 0);
    }, 'Min:');
    const maxDelay = mkInput(DELAY_MAX, 0, 10000, (e) => {
      DELAY_MAX = Math.max(0, parseInt(e.target.value) || 0);
    }, 'Max:');
    delayRow.appendChild(minDelay.container);
    delayRow.appendChild(maxDelay.container);
    delayRow.appendChild(document.createTextNode('ms'));
    delayRow.style.display = (MODE === 'auto') ? 'flex' : 'none';

    btnRow2.appendChild(modeBtn);
    btnRow2.appendChild(autoBtn);
    btnRow2.appendChild(pauseBtn);

    // Checker : sondes de dictionnaire avec les coups gratuits (solution
    // certaine + ≥ 2 coups restants) → alimente l'ensemble « acceptés ».
    const checkBtn = mkBtn(`☑ Sondes: ${CHECKER ? 'ON' : 'OFF'}`, () => {
      CHECKER = !CHECKER;
      checkBtn.textContent = `☑ Sondes: ${CHECKER ? 'ON' : 'OFF'}`;
      log(`☑ Sondes de dictionnaire ${CHECKER ? 'activées' : 'désactivées'}`);
    }, '#16a085');
    btnRow2.appendChild(checkBtn);

    panel.appendChild(title);
    panel.appendChild(state);
    panel.appendChild(btnRow1);
    panel.appendChild(btnRow2);
    panel.appendChild(delayRow);
    document.body.appendChild(panel);

    // ---- Mobile : repli du panneau en pastille + glisser tactile ----
    // La pastille repliée laisse la grille entièrement utilisable ; un appui
    // sur le bouton de la barre de titre rouvre le panneau. L'état replié est
    // mémorisé. Côté PC : aucun changement (aucun bouton ajouté, style intact).
    if (MOBILE) {
      panel.id = 'ts-panel';
      title.classList.add('ts-titre');
      const styleTag = document.createElement('style');
      styleTag.textContent = '#ts-panel.replie > div:not(.ts-titre){display:none!important}';
      document.head.appendChild(styleTag);

      let replie = true;
      try { replie = localStorage.getItem(PANNEAU_REPLIE_KEY) !== '0'; } catch (e) {}

      const basculeBtn = document.createElement('button');
      basculeBtn.style.cssText = 'flex:none;padding:4px 14px;min-height:34px;border:0;border-radius:6px;background:#3a3f5c;color:#fff;font-size:14px;cursor:pointer';
      const appliquerRepli = () => {
        panel.classList.toggle('replie', replie);
        basculeBtn.textContent = replie ? '▲' : '▼';
        if (replie) {
          panel.style.maxHeight = 'none';
          panel.style.overflowY = 'visible';
          panel.style.right = 'auto';
          panel.style.width = 'auto';
        } else {
          panel.style.maxHeight = '45vh';
          panel.style.overflowY = 'auto';
          panel.style.right = '8px';
          panel.style.width = 'auto';
          panel.scrollTop = 0;
        }
        try { localStorage.setItem(PANNEAU_REPLIE_KEY, replie ? '1' : '0'); } catch (e) {}
      };
      basculeBtn.onclick = () => { replie = !replie; appliquerRepli(); };
      title.textContent = '';
      const titreTxt = document.createElement('span');
      titreTxt.textContent = 'Tusmo Collector v8.2.5';
      title.style.cssText = 'font-weight:bold;margin-bottom:6px;cursor:move;display:flex;align-items:center;justify-content:space-between;gap:10px';
      title.appendChild(titreTxt);
      title.appendChild(basculeBtn);
      appliquerRepli();

      // Glisser de la pastille repliée au doigt (le glisser du panneau ouvert
      // resterait en conflit avec le défilement tactile).
      let touchDrag = null;
      title.addEventListener('touchstart', e => {
        if (!replie) return;
        const t = e.touches[0];
        touchDrag = { x: t.clientX, y: t.clientY, l: panel.offsetLeft, t: panel.offsetTop };
      }, { passive: true });
      title.addEventListener('touchmove', e => {
        if (!touchDrag) return;
        e.preventDefault();
        const t = e.touches[0];
        panel.style.left = Math.max(0, Math.min(window.innerWidth - 60, touchDrag.l + t.clientX - touchDrag.x)) + 'px';
        panel.style.top = Math.max(0, Math.min(window.innerHeight - 50, touchDrag.t + t.clientY - touchDrag.y)) + 'px';
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
      }, { passive: false });
      title.addEventListener('touchend', () => { touchDrag = null; });
    }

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

  function refresh() {
    const el = document.getElementById('ts-state');
    if (!el) return;
    const collecte = etatCollecte() + '\n';
    if (!tousLesMots.length) {
      el.textContent = collecte + 'Chargement de la liste de mots…';
      return;
    }
    const grid = readGrid();
    if (!grid || grid.startLetter === null) {
      el.textContent = collecte + 'Grille non détectée';
      return;
    }
    const ico = { 1: '🟦', 2: '🟨', 0: '🟥' };
    let txt = collecte + `Mode: ${MODE} · ${grid.k} lettres — départ « ${grid.startLetter} »\n`;
    if (autoPaused) txt = `⏸ PAUSE\n${txt}`;
    if (MODE === 'auto') txt = `Délai: ${DELAY_MIN}-${DELAY_MAX}ms\n${txt}`;
    if (!grid.attempts.length) txt += '(aucun essai)\n';

    for (const a of grid.attempts) {
      txt += a.word.split('').map((l, i) => ico[a.result[i]]).join('') + '  ' + a.word + '\n';
    }

    if (MODE !== 'read') {
      const st = solverState(grid);
      txt += `\n${st.remaining.length} candidat(s) restants\n`;
      if (st.remaining.length && st.remaining.length <= 10) {
        txt += st.remaining.join(' · ') + '\n';
      }
      txt += `Meilleur: ${st.best || '?'}\nTop: ${(st.top || []).slice(0, 6).join(' · ')}`;
      if (rejectedWords.size > 0) {
        txt += `\nMots rejetés: ${Array.from(rejectedWords).slice(0, 3).join(', ')}...`;
      }
    }
    el.textContent = txt;
  }

  // Bandeau d'erreur de dernier recours : si quoi que ce soit échoue au
  // démarrage, quelque chose de VISIBLE s'affiche quand même (sinon un crash
  // silencieux est indiscernable d'une injection ratée du userscript).
  function afficherBandeauErreur(e) {
    try {
      const cible = document.body || document.documentElement;
      const b = document.createElement('div');
      b.textContent = '⚠️ Tusmo Collector : erreur au démarrage — ' + (e && e.message ? e.message : e);
      b.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#c0392b;color:#fff;padding:8px 10px;font:12px/1.4 monospace';
      cible.appendChild(b);
    } catch (e2) { try { console.error('[TusmoSolver] init:', e); } catch (e3) {} }
  }

  // ==================== INIT ====================
  async function init() {
    try {
      // Certains gestionnaires de userscripts mobiles déclenchent document-idle
      // alors que <body> n'est pas encore là — attendre, sinon appendChild échoue.
      if (!document.body) {
        await new Promise(r => document.addEventListener('DOMContentLoaded', r, { once: true }));
      }
      buildPanel();
      refresh();
      await chargerMots();
      refresh();
    let timer = null;
    new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 500);
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true
    });
    // Toast de refus : petit bandeau jaune « mot inconnu » (aucun flash dans
    // la grille) — signal serveur définitif, plus fiable que la grille.
    new MutationObserver((muts) => {
      for (const m of muts) {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          const t = (n.textContent || '').trim().toLowerCase();
          if (!t || t.length > 40 || !t.includes('inconnu')) continue;
          const now = Date.now();
          if (now - dernierToast < 500) continue;
          dernierToast = now;
          rejetsToast++;
          if (lastSentWord) log(`🟡 « ${t} » → ${lastSentWord} refusé par le serveur`);
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
    log('Prêt. Mode:', MODE, '| Mots:', tousLesMots.length);
    } catch (e) {
      log('❌ Erreur init:', e);
      afficherBandeauErreur(e);
    }
  }

  const demarrer = () => { init().catch(e => { log('❌ Erreur init:', e); afficherBandeauErreur(e); }); };
  if (document.readyState !== 'loading') demarrer();
  else window.addEventListener('DOMContentLoaded', demarrer);
})();
