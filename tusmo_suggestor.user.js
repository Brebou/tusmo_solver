// ==UserScript==
// @name         Tusmo Suggestor
// @namespace    https://tusmo.fr/
// @version      0.3.1-suggestor
// @description  SUGGESTOR — aide de jeu LIVE : lit la grille pendant la manche (essais + couleurs), recalcule les candidats restants et affiche le top 5 des coups sous le critère choisi (eatt, quad-proba, find-*, human-*, pos-* positionnel, ensemble-*). AFFICHAGE SEUL : ne saisit jamais rien, ne joue jamais, ne triche pas à ta place — c'est TOI qui décides.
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

  // BALISE DE CHARGEMENT : preuve en console que LE script tourne (et sa
  // version exacte) — première piste quand « plus rien ne sort » : sans cette
  // ligne, le userscript n'est pas chargé (mauvaise version, install
  // périmée) ; avec cette ligne mais rien après, le DOM est illisible.
  try {
    const v = (typeof GM_info !== 'undefined' && GM_info && GM_info.script) ? GM_info.script.version : 'v0.3.1-suggestor';
    console.warn('[TS-SONDE] Suggestor ' + v + ' chargé — ' + (typeof location !== 'undefined' ? location.href : ''));
  } catch (e) {}

  // ==================== CONFIG ====================
  const DEBUG = true;
  const MAX_ATTEMPTS = 6;
  const DICO_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/mots_tusmo_coeur.txt';
  const SOLUTIONS_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/mots_solutions_coeur.txt';
  const FREQ_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/fr_freq_complet.txt';
  const FREQ_URL_REPLI = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/fr_freq.txt';
  const OUVREURS_URL = 'https://raw.githubusercontent.com/Brebou/tusmo_solver/main/data/ouvreurs.json';
  const MAX_PAIRS = 1000000;
  const EATT_BITS = 12;
  const BIAS_OPEN = 0.01;
  const BIAS_MID = 0.032;
  const EPS = 0.03;          // zone d'ex æquo du critère eatt (marge élargie)
  const QUASI = 0.03;        // « coups équivalents » autour du meilleur
  // Bonus ADDITIF de candidature, classement uniquement : un mot encore
  // candidat est avancé de BONUS_CAND dans le classement (jamais dans le score
  // affiché, qui reste E pur). Un non-candidat doit apporter ~0.15 coup de
  // moins en espérance pour passer devant — boost, pas punition.
  const BONUS_CAND = 0.15;
  // Fréquences des lettres du français (texte courant, % classiques, lettres
  // non accentuées) : éliminer un E ou un A est un gain massif, éliminer un
  // X, un W ou un Z ne retire presque rien. Normalisé à 1 dans le code.
  const FREQ_LETTRES = [8.13, 0.93, 3.38, 3.67, 16.06, 1.06, 0.97, 0.86, 7.56, 0.51, 0.29, 5.52,
    2.96, 7.36, 5.29, 2.92, 1.35, 6.68, 8.08, 7.22, 5.96, 1.31, 0.05, 0.04, 3.06, 0.39];
  // Départage structurel : à score égal, on regarde la masse de lettres
  // (pondérée fréquence) que le coup élimine en espérance. Calculé sur la tête
  // du classement seulement (coût borné).
  const TOP_ERE = 64;
  // Avance d'espérance sur le 2e choix à partir de laquelle un meilleur coup
  // mérite le « !! » brillant (il écrase largement tout le reste).
  const SEUIL_BRILLANT = 0.5;
  // Seuils de notation (delta de classement = R[joué] − R[meilleur])
  const SEUIL_BON = 0.15;
  const SEUIL_CORRECT = 0.4;
  const SEUIL_IMPRECISION = 0.8;

  const log = (...a) => { if (DEBUG) console.log('[TusmoSuggestor]', ...a); };
  const ACCENTS = /[\u0300-\u036f]/g;
  const sansDiacritiques = (m) => (m || '').toLowerCase().normalize('NFD').replace(ACCENTS, '');
  const A = 'abcdefghijklmnopqrstuvwxyz';
  const IDX = {}; for (let i = 0; i < 26; i++) IDX[A[i]] = i;

  // ==================== ÉTAT ====================
  let dico = null;          // [{w, codes}] mots proposables
  let solutionsSet = null;  // Set des solutions possibles
  let freq = null;          // Map mot -> rang (1 = le plus fréquent)
  let freqVal = null;       // Map mot -> valeur de fréquence brute (comptage du corpus)
  let tableOuvreurs = null; // ouvreurs précalculés du solveur (coup 1 du bot)
  let overlayOuvert = false;

  let revues = [];          // 10 dernières manches (0 = la plus récente)
  let revueIdx = 0;         // revue affichée dans l'overlay
  let partieFinie = null;   // alias de la revue affichée
  let analyses = new Map(); // cache d'analyse de la revue affichée
  let idxAffiche = 0;

  // Dernière manche vue, pour détecter la fin de partie
  let derniereCle = null;
  let dernierNbEssais = 0;
  // Mode duel : clé (k+lettre) → x0 du plateau du JOUEUR, mémorisé tant que
  // sa ligne active est visible (elle disparaît à la fin de la manche, exact
  // moment où il faut relire le bon plateau parmi les deux).
  let memoPlateaux = new Map();
  // Tampon de la manche en cours : essais capturés pendant le jeu, pour ne
  // rien perdre quand la vue change à la fin (écran de résultat du duel).
  let mancheBuf = null;
  // Fin de manche SANS ligne verte chez le joueur (perdue) vue une fois mais
  // pas encore confirmée au passage suivant — voir surveiller().
  let finEnAttente = null;

  // ==================== NOTATION (style échecs) ====================
  // Le badge est un glyphe stylé, comme sur les sites d'échecs.
  // ✓ et ✗ portent \uFE0E (text presentation) : sans lui, certains navigateurs
  // les rendent en emoji monochrome noir, invisible sur le fond sombre.
  function verdictDe(estMeilleur, delta, brillant) {
    if (brillant) return { glyph: '!!', label: 'Coup brillant !', cls: 'brillant' };
    if (estMeilleur) return { glyph: '★', label: 'Meilleur coup', cls: 'meilleur' };
    if (delta < SEUIL_BON) return { glyph: '\u2713\uFE0E', label: 'Bon coup', cls: 'bon' };
    if (delta < SEUIL_CORRECT) return { glyph: '👍', label: 'Coup correct', cls: 'correct' };
    if (delta < SEUIL_IMPRECISION) return { glyph: '?!', label: 'Imprécision', cls: 'imprecision' };
    return { glyph: '??', label: 'Gaffe…', cls: 'gaffe' };
  }

  // ==================== ESPACE RÉSIDUEL EFFECTIF (ERE) ====================
  // Nombre de mots encore CONSTRUCTIBLES avec les seules contraintes
  // structurelles des tentatives (indépendant du dictionnaire) : pour chaque
  // position i, l'ensemble des lettres encore permises L_i, et ERE = Π |L_i|.
  // On le manipule en bits : bitsERE = Σ log2 |L_i| (une position verte fixée
  // = 0 bit, une position libre = jusqu'à log2(26) ≈ 4.7 bits).
  function bitsEREAvant(i, partie) {
    const k = partie.k;
    const poss = Array.from({ length: k }, () => new Set(A));
    const verte = Array(k).fill(null);
    for (let t = 0; t < i; t++) {
      const a = partie.attempts[t];
      const mot = a.word;
      const compte = {};
      for (let j = 0; j < k; j++) {
        if (a.result[j] === 1) verte[j] = mot[j];
        else compte[mot[j]] = (compte[mot[j]] || 0) + 1;
      }
      // Jaunes : la lettre existe mais pas ici. Absentes : retirées de TOUTES
      // les positions non vertes. (Simplification de base : on ignore le quota
      // exact des lettres en doublon — un H « en trop » retire H partout.)
      for (let j = 0; j < k; j++) {
        if (verte[j]) { poss[j] = new Set([verte[j]]); continue; }
        if (a.result[j] === 2) poss[j].delete(mot[j]);
      }
      for (let j = 0; j < k; j++) {
        if (!verte[j]) for (const c in compte) poss[j].delete(c);
      }
    }
    let bits = 0;
    for (let j = 0; j < k; j++) if (poss[j].size > 1) bits += Math.log2(poss[j].size);
    return bits;
  }

  // ==================== ERE PONDERÉ (départage du classement) ====================
  // État structurel courant : pour chaque position, le masque des lettres
  // encore vues dans les candidats restants, et la masse de lettres associée
  // (somme des fréquences — 26·la masse ≈ le nombre de lettres « utiles »).
  function etatERE(remaining, k) {
    const f = FREQ_LETTRES;
    const sommef = f.reduce((a, b) => a + b, 0);
    const fw = f.map(v => v / sommef);
    const mask = new Int32Array(k);
    for (const s of remaining) for (let j = 0; j < k; j++) mask[j] |= 1 << s.codes[j];
    const mass = new Float64Array(k);
    for (let j = 0; j < k; j++) {
      let mj = 0, m = mask[j];
      while (m) { const b = m & -m; mj += fw[31 - Math.clz32(b)]; m ^= b; }
      mass[j] = mj;
    }
    return { mask, mass, fw };
  }

  // Gain structurel d'un coup : espérance (sur les classes de retour, via
  // l'histogramme déjà calculé) de la MASSE de lettres éliminée. Un vert
  // résout la position (masse restante = celle de la lettre seule), un jaune
  // retire la lettre de sa position, un absent la retire de toutes les
  // positions non vertes. Éliminer un E pèse ~400 fois plus qu'éliminer un X.
  function gainERE(codes, classes, invN, etat, k) {
    const { mask, mass, fw } = etat;
    const nClasses = 3 ** k;
    let gain = 0;
    for (let c = 0; c < nClasses; c++) {
      const cnt = classes[c];
      if (!cnt) continue;
      let absentMask = 0, cc = c;
      for (let j = 0; j < k; j++) {
        const d = cc % 3; cc = (cc - d) / 3 | 0;
        if (d === 0) absentMask |= 1 << codes[j];
      }
      let somme = 0; cc = c;
      for (let j = 0; j < k; j++) {
        const d = cc % 3; cc = (cc - d) / 3 | 0;
        if (d === 2) { somme += mass[j] - fw[codes[j]]; continue; }
        let am = absentMask & mask[j];
        while (am) { const b = am & -am; somme += fw[31 - Math.clz32(b)]; am ^= b; }
        if (d === 1) somme += fw[codes[j]];
      }
      gain += cnt * invN * somme;
    }
    return gain;
  }

  // Version autonome (debug/harnais) : histogramme recalculé pour un mot.
  function ereGainMot(mot, remaining, k) {
    const etat = etatERE(remaining, k);
    const nClasses = 3 ** k;
    const classes = new Int32Array(nClasses);
    const codes = Uint8Array.from(mot, c => c.charCodeAt(0) - 97);
    for (const s of remaining) classes[feedbackCode(codes, s.codes, k)]++;
    return gainERE(codes, classes, 1 / remaining.length, etat, k);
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

  // Chargement dédupliqué par promesse : l'auto-analyse et le rendu de la
  // carte peuvent démarrer en même temps, ils partagent le même téléchargement.
  let chargementPromesse = null;
  function chargerDonnees(maj) {
    if (!chargementPromesse) {
      chargementPromesse = (async () => {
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
            freq = new Map();
            freqVal = new Map();
            const remplirFreq = (txt) => txt.split(/\r?\n/).forEach((ligne, i) => {
              const mot = ligne.split(' ')[0].trim().toLowerCase();
              if (mot && !freq.has(mot)) freq.set(mot, i + 1);
              const val = Number(ligne.split(' ')[1]);
              if (mot && val > 0) freqVal.set(mot, val);
            });
            try { remplirFreq(await gmFetch(FREQ_URL)); }
            catch (e1) {
              log('⚠️ Dataset fréquences complet indisponible, repli sur fr_freq.txt:', e1 && e1.message);
              remplirFreq(await gmFetch(FREQ_URL_REPLI));
            }
          } catch (e) {
            freq = null;
            freqVal = null;
            log('⚠️ fréquences indisponibles', e);
          }
          log(`📚 ${dico.length} mots, ${solutionsSet.size} solutions, ${freq ? freq.size : 0} fréquences`);
          try {
            tableOuvreurs = JSON.parse(await gmFetch(OUVREURS_URL));
            log('🧮 Ouvreurs du solveur chargés pour la simulation bot');
          } catch (e) { tableOuvreurs = null; log('⚠️ Ouvreurs indisponibles — bot live:', e); }
        } catch (e) {
          log('❌ chargement:', e);
          maj('Erreur de chargement — réessaie.');
          chargementPromesse = null;
        }
      })();
    }
    return chargementPromesse;
  }

  const rangDe = (m) => (freq ? (freq.get(m) ?? 1000000) : 0);

  // ==================== MOTEUR EATT (miroir du solveur) ====================
  const FEEDBACK_SCRATCH = new Int32Array(26);

  // Codage base 3, un chiffre par position (2 bien placée, 1 mal placée,
  // 0 absente) — identique au benchmark et au solveur. Le reset de pow avant
  // la passe jaune est CRITIQUE : sans lui les codes dépassent 3^k et
  // l'histogramme des classes tronque toutes les classes avec du jaune.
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
  function eattTop(pool, remaining, k, attemptsLeft, topN, refEc, refMot, filtreOuverture, refAdv) {
    let W = prefiltrer(pool, remaining, k, MAX_PAIRS);
    // Le mot joué doit TOUJOURS être scoré : le préfiltre heuristique peut
    // l'éjecter du budget MAX_PAIRS, auquel cas findIndex le perd et son rang
    // tombait sur le fallback « #1 » absurde (mot hors top 5 affiché premier).
    // On le réinjecte dans la liste scorée avant le tri.
    if (refMot && !W.some(m => m.w === refMot)) {
      W = W.concat([{ w: refMot, codes: Uint8Array.from(refMot, c => c.charCodeAt(0) - 97) }]);
    }
    // Même traitement pour le coup adverse (comparaison) : il doit être scoré
    // par la MÊME chaîne (biais fréquence, départage ERE) pour que son rang
    // soit exactement comparable à celui du top 5 affiché.
    if (refAdv && !W.some(m => m.w === refAdv)) {
      W = W.concat([{ w: refAdv, codes: Uint8Array.from(refAdv, c => c.charCodeAt(0) - 97) }]);
    }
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
    let scores = [];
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
      const cand = candidats.has(m.w);
      if (cand) E -= invN;
      const r = rangDe(m.w);
      let Eaj = E;
      if (rangBest !== Infinity) {
        const ratio = r <= rangBest ? 1 : rangBest / r;
        Eaj = E * (1 + biais * (1 - ratio));
      }
      // Même philosophie que le biais fréquence : à l'ouverture (coup 0), le
      // classement reste PUR (meilleur informateur) — le bonus candidat ne
      // s'applique qu'à partir du coup 2.
      const bonusCand = coup > 0 ? BONUS_CAND : 0;
      const R = Eaj - (cand ? bonusCand : 0);
      scores.push({ mot: m, E, R, maxLose, cand });
    }
    scores.sort((a, b) => a.R - b.R || rangDe(a.mot.w) - rangDe(b.mot.w));
    // REVUE SEULEMENT (le bot ne passe pas ce filtre) : à l'ouverture, les mots
    // sans donnée de fréquence sont presque toujours des raretés que Tusmo ne
    // tire quasiment jamais — on les retire du classement pour qu'il corresponde
    // aux vraies probabilités du jeu, SAUF le mot joué par le joueur (il doit
    // voir son mot apparaître, fût-il rare). Les coups ≥ 2 gardent tout.
    if (coup === 0 && filtreOuverture && freq && refMot) {
      const visibles = scores.filter(s => freq.has(s.mot.w) || s.mot.w === refMot || s.mot.w === refAdv);
      if (visibles.length) scores = visibles;
    }
    // Départage lexicographique (à partir du coup 2, l'ouverture reste pure) :
    // parmi les ex æquo (R à QUASI près du meilleur, et autour du mot joué
    // pour classer son rang exactement), la masse de lettres FRÉQUENTES
    // éliminée en espérance départage — un mot qui retire un E ou un A passe
    // devant un mot au score identique qui ne retire rien.
    let groupe = null;
    if (coup > 0 && scores.length > 1) {
      const avecRef = refEc !== undefined && refEc !== null;
      const seuil = Math.max(scores[0].R + QUASI, avecRef ? refEc + EPS : -Infinity);
      // Cap adaptatif : en fin de partie (peu de candidats) on se paye tout
      // le groupe d'égalité ; en début de partie on borne le coût.
      const cap = remaining.length <= 300 ? 640 : TOP_ERE;
      groupe = scores.filter(s => s.R <= seuil).slice(0, cap);
      if (groupe.length > 1) {
        const etat = etatERE(remaining, k);
        for (const s of groupe) {
          classes.fill(0);
          for (const sol of remaining) classes[feedbackCode(s.mot.codes, sol.codes, k)]++;
          s.gainERE = gainERE(s.mot.codes, classes, invN, etat, k);
        }
        groupe.sort((a, b) => a.R - b.R || (b.gainERE || 0) - (a.gainERE || 0)
          || rangDe(a.mot.w) - rangDe(b.mot.w));
        for (let j = 0; j < groupe.length; j++) scores[j] = groupe[j];
      } else groupe = null;
    }
    let Ebest = null;
    if (scores.length) {
      Ebest = Infinity;
      for (const s of scores) if (s.R < Ebest) Ebest = s.R;
    }
    let nbQuasi = 0;
    if (Ebest !== null) for (const s of scores) if (s.R <= Ebest + QUASI) nbQuasi++;
    // Gain ERE du mot joué, calculé une seule fois (réutilisé par le rang et
    // exposé à l'interface pour remplacer le rang de fréquence).
    let refGain = null;
    if (refMot) {
      const dansGroupe = groupe ? groupe.find(s => s.mot.w === refMot) : null;
      if (dansGroupe) refGain = dansGroupe.gainERE;
      else {
        const etat = etatERE(remaining, k);
        const codesRef = Uint8Array.from(refMot, c => c.charCodeAt(0) - 97);
        classes.fill(0);
        for (const sol of remaining) classes[feedbackCode(codesRef, sol.codes, k)]++;
        refGain = gainERE(codesRef, classes, invN, etat, k);
      }
    }
    // Rang du mot joué = SA POSITION RÉELLE dans le tableau trié — exactement
    // celui dont le top 5 affiché est extrait (scores.slice(0, topN)). Un
    // comptage tolérant (EPS) indépendant donnait des numéros incohérents avec
    // la liste affichée (annoncé 2e alors qu'il est 4e dans le top 5) : un
    // seul ordre de classement, partout, pour une cohérence totale.
    let rangRef = null, infoRef = null;
    if (refMot) {
      const idx = scores.findIndex(s => s.mot.w === refMot);
      if (idx >= 0) { rangRef = idx + 1; infoRef = scores[idx]; }
    }
    let maxLoseBest = Infinity;
    for (const s of scores) if (s.maxLose < maxLoseBest) maxLoseBest = s.maxLose;
    // Rang et score du coup adverse, même tableau trié que le top 5 affiché.
    let rangAdv = null, infoAdv = null;
    if (refAdv) {
      const idxA = scores.findIndex(s => s.mot.w === refAdv);
      if (idxA >= 0) { rangAdv = idxA + 1; infoAdv = scores[idxA]; }
    }
    return { top: scores.slice(0, topN), Ebest, nbQuasi, total: scores.length, rangRef, maxLoseBest, gainEREJoue: refGain, rangAdv, infoAdv, infoRef, bestMot: scores.length ? scores[0].mot.w : null };
  }

  // E du mot joué, calculé indépendamment (même critère, sans biais relatif).
  // coup = indice du coup (0 = ouverture) : à l'ouverture, PAS de bonus
  // candidat dans R — le classement y reste pur, comme dans eattTop.
  function eDuMot(mot, remaining, k, coup = 1) {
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
    return { E, R: E - (candidat && coup > 0 ? BONUS_CAND : 0), maxLose, candidat };
  }

  // ==================== BÊTA : SÉLECTEUR D'ALGORITHME DE CLASSEMENT ====================
  // Copie de travail pour COMPARER les critères à l'œil sur une même partie :
  // E, ERE et les barres restent des références EATT ; le top 5, les rangs,
  // les verdicts et Δ suivent le critère actif. Les deltas quadratiques sont
  // normalisés par le meilleur score pour rester comparables aux seuils EATT.
  //   eatt        : moteur déployé (eattTop, inchangé)
  //   quad-proba  : SOTA du banc — perte quadratique de masse, prior π
  //   find-quad1  : trouvabilité F(w|état), masse linéaire — Σ P(c)·M_c/ΣF
  //   find-quad   : trouvabilité F, masse quadratique — Σ P(c)·(M_c/ΣF)²
  //   find-rank   : eatt humain — coût d'une classe = rang de génération moyen
  // Portage exact de tools/benchmark_find.mjs + tools/findabilite.mjs (mêmes
  // constantes, mêmes étages garantie/scindeur traduits en ordre de classement
  // « garanti d'abord, puis score croissant »). Les poids F sont ceux du
  // prototype non calibré du dépôt (aucune donnée humaine disponible).
  const CRITERES = {
    'eatt':       { label: 'eatt (déployé)' },
    'quad-proba': { label: 'quad-proba (SOTA)' },
    'find-quad1': { label: 'find-quad1 (trouvabilité)' },
    'find-quad':  { label: 'find-quad (trouvabilité)' },
    'find-rank':  { label: 'find-rank (trouvabilité)' },
    'find-quad1-freq': { label: 'find-quad1 +biais fréq' },
    'find-quad-freq':  { label: 'find-quad +biais fréq' },
    'find-rank-freq':  { label: 'find-rank +biais fréq' },
    'find-quad1-tie':  { label: 'find-quad1 éq→fréq' },
    'find-quad-tie':   { label: 'find-quad éq→fréq' },
    'find-rank-tie':   { label: 'find-rank éq→fréq' },
    'human-eatt':      { label: 'human-eatt (modèle humain)' },
    'human-quad':      { label: 'human-quad (modèle humain)' },
    'pos-d1':          { label: 'pos-d1 (positionnel)' },
    'pos-d2':          { label: 'pos-d2 (positionnel degré 2)' },
    'pos-d3':          { label: 'pos-d3 (positionnel degré 3)' },
    'pos-atleast':     { label: 'pos-atleast (positionnel occurrences)' },
    'pos-d1-fb':       { label: 'pos-d1 + vert/gris' },
    'pos-d1-future':   { label: 'pos-d1 + états suivants' },
    'pos-d1-cand':     { label: 'pos-d1 + candidat après ouverture' },
    'pos-d1-fb-cand':  { label: 'pos-d1 + vert/gris + candidat' },
    'pos-d1-freq':     { label: 'pos-d1 + fréquence' },
    'pos-d1-freq-cand': { label: 'pos-d1 + fréquence + candidat' },
    'pos-d1-freq-fb-cand': { label: 'pos-d1 + fréquence + vert/gris + candidat' },
    'ensemble-4':      { label: 'ensemble-4 (SOTA fusionné)' },
    'ensemble-3':      { label: 'ensemble-3 (3 moteurs)' },
    'ensemble-35':     { label: 'ensemble-35 (équilibré humain)' },
    'ensemble-humain': { label: 'ensemble-humain (poids humain)' },
  };
  const POSITIONNEL_UI = {
    'pos-d1': { degree: 'd1' },
    'pos-d2': { degree: 'occ2' },
    'pos-d3': { degree: 'occ3' },
    'pos-atleast': { degree: 'atleast3' },
    'pos-d1-fb': { degree: 'd1', feedbackWeight: 1 },
    'pos-d1-future': { degree: 'd1', futureWeight: 1 },
    'pos-d1-cand': { degree: 'd1', candidateOnlyAfterFirst: true },
    'pos-d1-fb-cand': { degree: 'd1', feedbackWeight: 1, candidateOnlyAfterFirst: true },
    'pos-d1-freq': { degree: 'd1', frequencyWeight: 0.5 },
    'pos-d1-freq-cand': { degree: 'd1', frequencyWeight: 0.5, candidateOnlyAfterFirst: true },
    'pos-d1-freq-fb-cand': { degree: 'd1', feedbackWeight: 1, frequencyWeight: 0.5, candidateOnlyAfterFirst: true },
  };
  const ENSEMBLE_UI = {
    'ensemble-4': { pos: 0.25, quad: 0.25, find: 0.25, human: 0.25 },
    'ensemble-3': { pos: 0.34, quad: 0.33, find: 0.33, human: 0 },
    'ensemble-35': { pos: 0.25, quad: 0.2, find: 0.2, human: 0.35 },
    'ensemble-humain': { pos: 0.2, quad: 0.15, find: 0.15, human: 0.5 },
  };
  const COMPOSANTS_ENSEMBLE_UI = { pos: 'pos-d1', quad: 'quad-proba', find: 'find-quad', human: 'human-eatt' };
  const CLE_CRITERE = 'tr-critere-beta';
  // Poids du modèle F (prototype, cf. tools/findabilite.mjs — DEFAUTS).
  const FIND_AF = 0.6, FIND_AW = 0.4, FIND_PROD = 0.5, FIND_KC = 0.04, FIND_COMPMAX = 2000;
  // Prior de fréquence objectif (calibrage MLE du dépôt, fit_prior.py).
  const PRIOR_ALPHA = 0.3, PRIOR_MIX = 0.965;
  // Variantes fréquence des critères find (demandé : mots plus « humains ») :
  //   -freq : biais multiplicatif, même forme que le biais de production
  //           (ratio rangBest/rang) — S' = S · (1 + FIND_FREQ_BETA · (1 − ratio)).
  //           β tuné sur 7054 tirages (sweep 0.1→1.5, docs/trouvabilite.md) :
  //           0.1 = E-neutre sur find-quad/quad1 (ΔE ≤ +0.002). Inutile sur
  //           find-rank : son écart top1→top2 à l'ouverture (~0.1 % relatif)
  //           est plus fin que tout ce que β>0 préserve → ne pas utiliser
  //           rank-freq, lui préférer rank-tie.
  //   -tie  : tie-break fréquence STRICT (W = 0.05) — parmi les coups
  //           garantis dont le score brut est à W du meilleur, la FRÉQUENCE
  //           décide (le score ne trie que hors fenêtre). NB échelles :
  //           W = 0.05 = ~3 % du score de find-rank (unités coups attendus)
  //           → ne départage que les vrais quasi-ex æquo, E-gratuit mesuré ;
  //           mais ~38 % (quad1) à ~230 % (quad) du score → sur ces critères
  //           la fenêtre efface la hiérarchie (ΔE +0.03 à +0.19) : -tie n'a
  //           de sens que sur find-rank.
  const FIND_FREQ_BETA = 0.1, FIND_TIE_W = 0.05;
  let critereActif = 'eatt';
  try {
    const cSauv = localStorage.getItem(CLE_CRITERE);
    if (cSauv && CRITERES[cSauv]) critereActif = cSauv;
  } catch (e) {}
  function defCriterium(c) {
    if (!CRITERES[c]) return;
    critereActif = c;
    try { localStorage.setItem(CLE_CRITERE, c); } catch (e) {}
  }
  function changerCriterium(c) {
    if (c === critereActif) return;
    defCriterium(c);
    log('🧭 critère de classement :', c);
    // Les analyses dépendent du critère : on invalide TOUT le cache et on
    // relance la revue à l'écran (botSim est critère-indépendant, il reste).
    for (const q of revues) { if (q.analyses) q.analyses.clear(); }
    if (overlayOuvert) { fermerOverlay(); ouvrirOverlay(); }
    else if (miniOuvert) { fermerMini(); basculerMini(); }
  }

  // ---- Prior de fréquence objectif π (loi de tirage, indépendante du joueur)
  function poidsPrior(mot) {
    const c = freqVal ? (freqVal.get(mot) ?? 0) : 0;
    return Math.pow(c, PRIOR_ALPHA);
  }
  function priorPi(remaining) {
    const N = remaining.length;
    if (!freqVal) return null;
    let somme = 0;
    const brut = new Float64Array(N);
    for (let i = 0; i < N; i++) { brut[i] = poidsPrior(remaining[i].w); somme += brut[i]; }
    if (somme <= 0) return null;
    const pi = new Float64Array(N);
    for (let i = 0; i < N; i++) pi[i] = (1 - PRIOR_MIX) / N + PRIOR_MIX * (brut[i] / somme);
    return pi;
  }

  // ---- Vraisemblance (trigrammes positionnels, sentinelles ^ $) — construite
  // UNE fois paresseusement depuis freqVal (le corpus de livres déjà chargé).
  let TRI = null, TRI_TOTAL = 0;
  function modeleTrigrammes() {
    if (TRI) return true;
    if (!freqVal || !freqVal.size) return false;
    TRI = new Map();
    let total = 0;
    for (const [mot, c] of freqVal) {
      if (mot.length < 2) continue;
      const p = '^' + mot + '$';
      for (let i = 0; i + 3 <= p.length; i++) {
        const g = p.slice(i, i + 3);
        TRI.set(g, (TRI.get(g) || 0) + c);
        total += c;
      }
    }
    TRI_TOTAL = total;
    log(`🔎 Modèle de trigrammes F : ${TRI.size} entrées`);
    return true;
  }
  function scoreTrigrammes(mot) {
    const p = '^' + mot + '$';
    let s = 0, n = 0;
    for (let i = 0; i + 3 <= p.length; i++) {
      const c = TRI.get(p.slice(i, i + 3)) || 0;
      s += Math.log10((c + 0.5) / (TRI_TOTAL + 0.5));
      n++;
    }
    return n ? s / n : -12;
  }

  // ---- Productivité morphologique (formes constructibles : participes,
  // pluriels, féminins, adverbes — table identique à tools/findabilite.mjs).
  const SUFFIXES_PROD = [
    { s: 'ement', p: 1.0 }, { s: 'ment', p: 1.0 },
    { s: 'ees', p: 1.0 }, { s: 'ee', p: 0.9 },
    { s: 'ues', p: 1.0 }, { s: 'ue', p: 0.9 },
    { s: 'ies', p: 0.9 }, { s: 'ie', p: 0.8 },
    { s: 'us', p: 0.9 }, { s: 'u', p: 0.7 },
    { s: 'es', p: 0.9 }, { s: 'is', p: 0.7 },
    { s: 'e', p: 0.8 }, { s: 's', p: 0.8 }, { s: 'i', p: 0.6 },
  ];
  function productivite(mot, dict) {
    if (mot.length < 4) return 0;
    for (const { s, p } of SUFFIXES_PROD) {
      if (!mot.endsWith(s)) continue;
      const stem = mot.slice(0, mot.length - s.length);
      if (stem.length < 2) continue;
      if (dict.has(stem) || dict.has(stem + 'er') || dict.has(stem + 'ir') || dict.has(stem + 're') || dict.has(stem + 'r')) return p;
    }
    return 0;
  }

  // ---- fstat par pool (k, lettre) de CANDIDATS : z-scores du pool, cache.
  const FSTAT_CACHE = new Map();
  function fstatDe(k, lettre) {
    const cle = k + lettre;
    let f = FSTAT_CACHE.get(cle);
    if (!f) {
      const candPool = poolPour(k, lettre).filter(m => solutionsSet.has(m.w));
      const n = candPool.length;
      const dict = dicoSet() || new Set();
      const fams = new Float64Array(n), wls = new Float64Array(n), prods = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const w = candPool[i].w;
        const c = freqVal ? (freqVal.get(w) || 0) : 0;
        fams[i] = Math.log10(c + 1);
        wls[i] = scoreTrigrammes(w);
        prods[i] = productivite(w, dict);
      }
      const z = (arr) => {
        let m = 0; for (const v of arr) m += v; m /= n;
        let v = 0; for (const x of arr) v += (x - m) * (x - m); v = Math.sqrt(v / n) || 1;
        return arr.map(x => (x - m) / v);
      };
      const zf = z(fams), zw = z(wls);
      f = new Map();
      for (let i = 0; i < n; i++) f.set(candPool[i].w, FIND_AF * zf[i] + FIND_AW * zw[i] + FIND_PROD * prods[i]);
      FSTAT_CACHE.set(cle, f);
    }
    return f;
  }
  // F dynamique sur l'état courant : F = exp(logFstat − KC·comp) — comp =
  // voisins à distance de Hamming 1 dans remaining (sauté au-delà de
  // FIND_COMPMAX mots restants). Portage exact de fMap (findabilite.mjs).
  function fMapDe(fstat, remaining, k) {
    const F = new Map();
    let fsum = 0;
    if (remaining.length > FIND_COMPMAX || FIND_KC <= 0) {
      for (const s of remaining) {
        const f = Math.exp(fstat.get(s.w) || 0);
        F.set(s.w, f); fsum += f;
      }
      return { F, fsum };
    }
    const set = new Set(remaining.map(x => x.w));
    for (const s of remaining) {
      const w = s.w;
      let c = 0;
      for (let j = 0; j < k; j++) {
        const orig = w[j];
        for (let a = 0; a < 26; a++) {
          const ch = A[a];
          if (ch !== orig && set.has(w.slice(0, j) + ch + w.slice(j + 1))) c++;
        }
      }
      const f = Math.exp((fstat.get(w) || 0) - FIND_KC * c);
      F.set(w, f); fsum += f;
    }
    return { F, fsum };
  }

  const HUMAN_DEFAUTS = { topK: 32, load: 0.15, guess: 1, yellow: 1, distinctYellow: 0.25, gray: 0.1, duplicate: 0.5 };

  function croyanceHumaine(remaining, fctx, topK = HUMAN_DEFAUTS.topK) {
    const n = remaining.length;
    const order = remaining.map((_, i) => i).sort((a, b) =>
      (fctx?.F?.get(remaining[b].w) || 0) - (fctx?.F?.get(remaining[a].w) || 0));
    const h = new Float64Array(n);
    const ranks = new Float64Array(n);
    if (!n) return { h, ranks, order, accessibleMass: 0, topK: 0 };
    const k = Math.max(0, Math.min(n, Math.floor(Number.isFinite(topK) ? topK : HUMAN_DEFAUTS.topK)));
    if (!fctx?.F || !(fctx.fsum > 0)) {
      for (let j = 0; j < n; j++) {
        const i = order[j];
        h[i] = 1 / n;
        ranks[i] = (n + 1) / 2;
      }
      return { h, ranks, order, accessibleMass: 1, topK: 0 };
    }
    let accessibleMass = 0;
    for (let j = 0; j < k; j++) {
      const i = order[j];
      h[i] = (fctx.F.get(remaining[i].w) || 0) / fctx.fsum;
      ranks[i] = j + 1;
      accessibleMass += h[i];
    }
    const tail = Math.max(0, 1 - accessibleMass);
    if (k < n) {
      for (let j = k; j < n; j++) {
        const i = order[j];
        h[i] = tail / (n - k);
        ranks[i] = k + (n - k + 1) / 2;
      }
    }
    return { h, ranks, order, accessibleMass, topK: k };
  }

  function analyseFeedbackHumain(codes, code, k, weights = {}) {
    const w = { ...HUMAN_DEFAUTS, ...weights };
    if (code === 3 ** k - 1) return { load: 0, yellow: 0, distinctYellow: 0, gray: 0, duplicate: 0 };
    let x = code;
    let yellow = 0;
    const yellowLetters = new Set();
    const grayLetters = new Set();
    const counts = new Int32Array(26);
    for (let j = 0; j < k; j++) {
      const d = x % 3;
      x = Math.floor(x / 3);
      const letter = codes[j];
      counts[letter]++;
      if (d === 1) {
        yellow++;
        yellowLetters.add(letter);
      } else if (d === 0) {
        grayLetters.add(letter);
      }
    }
    let duplicate = 0;
    for (const letter of yellowLetters) if (counts[letter] > 1) duplicate = 1;
    for (const letter of grayLetters) if (counts[letter] > 1) duplicate = 1;
    const load = yellow * w.yellow
      + Math.max(0, yellowLetters.size - 1) * w.distinctYellow
      + grayLetters.size * w.gray
      + duplicate * w.duplicate;
    return { load, yellow, distinctYellow: yellowLetters.size, gray: grayLetters.size, duplicate };
  }

  function accessibilitesCoups(mots, countsMap) {
    const values = new Map();
    let max = 0;
    for (const m of mots) {
      const value = Math.log10((countsMap?.get(m.w) || 0) + 1);
      values.set(m.w, value);
      if (value > max) max = value;
    }
    const out = new Map();
    for (const m of mots) out.set(m.w, max > 0 ? 0.05 + 0.95 * values.get(m.w) / max : 0.5);
    return out;
  }

  const POSITIONNEL_STATS_UI = new Map();
  const positionnelScorePositionsUI = Array.from({ length: 26 }, () => []);
  const positionnelScoreLettresUI = [];

  function positionnelModeleUI(remaining, k) {
    const N = remaining.length;
    const pos1 = new Int32Array(k * 26), pos2 = new Int32Array(k * 26), pos3 = new Int32Array(k * 26);
    const occ = [new Int32Array(k * 26), new Int32Array(k * 26), new Int32Array(k * 26)];
    const base = new Int32Array(26);
    const positions = Array.from({ length: 26 }, () => []);
    for (const s of remaining) {
      for (let c = 0; c < 26; c++) positions[c].length = 0;
      for (let i = 0; i < k; i++) {
        const c = s.codes[i];
        positions[c].push(i);
        pos1[i * 26 + c]++;
        const d = positions[c].length - 1;
        if (d < 3) occ[d][i * 26 + c]++;
      }
      for (let c = 0; c < 26; c++) {
        const ps = positions[c];
        if (!ps.length) continue;
        base[c]++;
        if (ps.length >= 2) for (const i of ps) pos2[i * 26 + c]++;
        if (ps.length >= 3) for (const i of ps) pos3[i * 26 + c]++;
      }
    }
    return { N, k, pos1, pos2, pos3, occ, base };
  }

  function positionnelScoreUI(m, model, degree, config) {
    const { N, k, pos1, pos2, pos3, occ, base } = model;
    if (!N || !k) return 0;
    const baseWeight = config.baseWeight ?? 0.05;
    const degree2Weight = config.degree2Weight ?? 0.5;
    const degree3Weight = config.degree3Weight ?? 0.25;
    for (const c of positionnelScoreLettresUI) positionnelScorePositionsUI[c].length = 0;
    positionnelScoreLettresUI.length = 0;
    for (let i = 0; i < k; i++) {
      const c = m.codes[i];
      if (!positionnelScorePositionsUI[c].length) positionnelScoreLettresUI.push(c);
      positionnelScorePositionsUI[c].push(i);
    }
    let raw = 0;
    const maxDegree = degree === 'occ2' || degree === 'atleast2' ? 2 : 3;
    const atLeast = degree.startsWith('atleast');
    if (degree !== 'd1' && !['occ2', 'occ3', 'atleast2', 'atleast3'].includes(degree)) throw new Error(`degré positionnel inconnu : ${degree}`);
    for (const c of positionnelScoreLettresUI) {
      const ps = positionnelScorePositionsUI[c];
      const i0 = ps[0];
      if (degree === 'd1' || atLeast) raw += pos1[i0 * 26 + c] / N;
      else raw += occ[0][i0 * 26 + c] / N;
      if (degree !== 'd1' && maxDegree >= 2) {
        raw += degree2Weight * (atLeast ? pos2 : occ[1])[i0 * 26 + c] / N;
      }
      if (degree !== 'd1' && maxDegree >= 3) {
        raw += degree3Weight * (atLeast ? pos3 : occ[2])[i0 * 26 + c] / N;
      }
      for (let d = 1; d < ps.length && d < maxDegree; d++) {
        const i = ps[d];
        raw += (d === 1 ? degree2Weight : degree3Weight) * occ[d][i * 26 + c] / N;
      }
    }
    for (const c of positionnelScoreLettresUI) raw += baseWeight * base[c] / N;
    return raw / k;
  }

  function positionnelStatsUI(k) {
    let stats = POSITIONNEL_STATS_UI.get(k);
    if (stats) return stats;
    const n = 3 ** k;
    const green = new Int32Array(n), yellow = new Int32Array(n), gray = new Int32Array(n);
    for (let code = 0; code < n; code++) {
      let x = code;
      for (let i = 0; i < k; i++) {
        const d = x % 3;
        x = Math.floor(x / 3);
        if (d === 2) green[code]++;
        else if (d === 1) yellow[code]++;
        else gray[code]++;
      }
    }
    stats = { green, yellow, gray };
    POSITIONNEL_STATS_UI.set(k, stats);
    return stats;
  }

  function frequenceBruteUI(mot) {
    if (freqVal) return Math.log10((freqVal.get(mot) || 0) + 1);
    if (freq) return 1 / Math.log2((freq.get(mot) ?? 1000000) + 1);
    return 0.5;
  }

  function finaliserScanUI(base, items, topN, refMot, refAdv) {
    const top = items.slice(0, topN);
    let rangRef = null, infoRef = null, rangAdv = null, infoAdv = null;
    if (refMot) {
      const idx = items.findIndex(x => x.mot.w === refMot);
      if (idx >= 0) { rangRef = idx + 1; infoRef = items[idx]; }
    }
    if (refAdv) {
      const idx = items.findIndex(x => x.mot.w === refAdv);
      if (idx >= 0) { rangAdv = idx + 1; infoAdv = items[idx]; }
    }
    const Ebest = top.length ? top[0].R : null;
    let nbQuasi = 0;
    if (Ebest !== null) for (const item of items) if (item.R <= Ebest + QUASI) nbQuasi++;
    let maxLoseBest = Infinity;
    for (const item of items) if (item.maxLose < maxLoseBest) maxLoseBest = item.maxLose;
    return { ...base, top, total: items.length, rangRef, infoRef, rangAdv, infoAdv, Ebest, nbQuasi, maxLoseBest, bestMot: top.length ? top[0].mot.w : null };
  }

  function positionnelTop(crit, pool, remaining, k, attemptsLeft, topN, refEc, refMot, filtreOuverture, refAdv) {
    const config = { candidateBonus: 0.15, baseWeight: 0.05, degree2Weight: 0.5, degree3Weight: 0.25, feedbackWeight: 0, futureWeight: 0, frequencyWeight: 0, greenWeight: 1, grayWeight: 0.5, yellowWeight: 0, ...POSITIONNEL_UI[crit] };
    const base = criteriumTop('quad-proba', pool, remaining, k, attemptsLeft, 1000000, refEc, refMot, filtreOuverture, refAdv);
    if (!base) return null;
    let items = base.top.map(item => ({ ...item }));
    if (config.candidateOnlyAfterFirst && attemptsLeft < MAX_ATTEMPTS) {
      const candidats = items.filter(item => item.cand);
      if (candidats.length) items = candidats;
    }
    const model = positionnelModeleUI(remaining, k);
    const nClasses = 3 ** k, toutVert = nClasses - 1, N = remaining.length;
    const stats = positionnelStatsUI(k);
    let F = null, fsum = 1;
    if (config.futureWeight > 0) {
      if (!modeleTrigrammes() || !remaining.length) return null;
      const fm = fMapDe(fstatDe(k, remaining[0].w[0]), remaining, k);
      F = fm.F; fsum = fm.fsum || 1;
    }
    let maxFrequence = 0;
    if (config.frequencyWeight > 0) for (const item of items) maxFrequence = Math.max(maxFrequence, frequenceBruteUI(item.mot.w));
    const cnt = new Int32Array(nClasses), massF = new Float64Array(nClasses);
    for (const item of items) {
      cnt.fill(0); if (F) massF.fill(0);
      for (const s of remaining) {
        const code = feedbackCode(item.mot.codes, s.codes, k);
        cnt[code]++;
        if (F) massF[code] += F.get(s.w) || 0;
      }
      let useful = 0, future = 0;
      for (let c = 0; c < nClasses; c++) {
        const n = cnt[c];
        if (!n || c === toutVert) continue;
        const p = n / N;
        useful += p * (config.greenWeight * stats.green[c] + config.grayWeight * stats.gray[c] + config.yellowWeight * stats.yellow[c]);
        if (F) future += p * ((massF[c] / fsum) / (1 + Math.log2(n)));
      }
      const pos = positionnelScoreUI(item.mot, model, config.degree, config);
      const frequency = config.frequencyWeight > 0 ? (maxFrequence > 0 ? frequenceBruteUI(item.mot.w) / maxFrequence : 0.5) : 0;
      item.primary = -pos;
      item.secondary = -(config.feedbackWeight * useful + config.futureWeight * future + config.frequencyWeight * frequency + config.candidateBonus * (item.cand ? 1 : 0));
      item.S = item.primary + item.secondary;
      item.garanti = item.maxLose <= attemptsLeft - 1;
    }
    items.sort((a, b) => (b.garanti - a.garanti) || (a.S - b.S) || rangDe(a.mot.w) - rangDe(b.mot.w));
    return finaliserScanUI(base, items, topN, refMot, refAdv);
  }

  function normaliserEnsembleUI(items, getter, lowerBetter, target) {
    let min = Infinity, max = -Infinity;
    for (const item of items) {
      const value = getter(item);
      if (value < min) min = value;
      if (value > max) max = value;
    }
    const range = max - min;
    for (const item of items) item[target] = range > 1e-12 ? (lowerBetter ? (max - getter(item)) / range : (getter(item) - min) / range) : 0.5;
  }

  function ensembleTop(crit, pool, remaining, k, attemptsLeft, topN, refEc, refMot, filtreOuverture, refAdv) {
    const weights = ENSEMBLE_UI[crit];
    const components = Object.entries(weights).filter(([, weight]) => weight > 0).map(([key, weight]) => ({ key, weight, crit: COMPOSANTS_ENSEMBLE_UI[key] }));
    const scans = components.map(component => ({ ...component, scan: criteriumTop(component.crit, pool, remaining, k, attemptsLeft, 1000000, refEc, refMot, filtreOuverture, refAdv) }));
    if (scans.some(x => !x.scan)) return null;
    const maps = scans.map(x => new Map(x.scan.top.map(item => [item.mot.w, item])));
    const words = scans[0].scan.top.map(x => x.mot.w).filter(w => maps.every(map => map.has(w)));
    let items = words.map(w => ({ ...maps[0].get(w), scores: scans.map((_, i) => maps[i].get(w).S) }));
    if (attemptsLeft < MAX_ATTEMPTS) {
      const candidats = items.filter(item => item.cand);
      if (candidats.length) items = candidats;
    }
    for (let j = 0; j < scans.length; j++) normaliserEnsembleUI(items, item => item.scores[j], true, `n${j}`);
    normaliserEnsembleUI(items, item => frequenceBruteUI(item.mot.w), false, 'n_frequency');
    const totalWeight = components.reduce((sum, component) => sum + component.weight, 0);
    for (const item of items) {
      item.primary = components.reduce((sum, component, j) => sum + component.weight * item[`n${j}`], 0) / totalWeight;
      item.secondary = 0.5 * item.n_frequency + 0.15 * (item.cand ? 1 : 0);
      item.S = 1 - (item.primary + item.secondary);
      item.garanti = item.maxLose <= attemptsLeft - 1;
    }
    items.sort((a, b) => (b.garanti - a.garanti) || (a.S - b.S) || rangDe(a.mot.w) - rangDe(b.mot.w));
    return finaliserScanUI(scans[0].scan, items, topN, refMot, refAdv);
  }

  // ---- Scan des critères alternatifs : même forme de sortie que eattTop
  // (top, Ebest, rangRef, infoAdv…). E et R restent les valeurs EATT pour
  // les barres de référence ; le champ S porte le score du critère actif,
  // qui pilote l'ordre, les verdicts et les deltas normalisés.
  // Ordre de classement : coups GARANTIS d'abord (maxLose ≤ essais restants,
  // cf. étage garantie du banc), puis score du critère croissant, puis rang
  // de fréquence — le top 1 est le coup que la stratégie jouerait.
  function criteriumTop(crit, pool, remaining, k, attemptsLeft, topN, refEc, refMot, filtreOuverture, refAdv) {
    if (POSITIONNEL_UI[crit]) return positionnelTop(crit, pool, remaining, k, attemptsLeft, topN, refEc, refMot, filtreOuverture, refAdv);
    if (ENSEMBLE_UI[crit]) return ensembleTop(crit, pool, remaining, k, attemptsLeft, topN, refEc, refMot, filtreOuverture, refAdv);
    let W = prefiltrer(pool, remaining, k, MAX_PAIRS);
    if (refMot && !W.some(m => m.w === refMot)) {
      W = W.concat([{ w: refMot, codes: Uint8Array.from(refMot, c => c.charCodeAt(0) - 97) }]);
    }
    if (refAdv && !W.some(m => m.w === refAdv)) {
      W = W.concat([{ w: refAdv, codes: Uint8Array.from(refAdv, c => c.charCodeAt(0) - 97) }]);
    }
    const nClasses = 3 ** k;
    const toutVert = nClasses - 1;
    const N = remaining.length;
    const invN = 1 / N;
    const candidats = new Set(remaining.map(s => s.w));
    const coup = MAX_ATTEMPTS - attemptsLeft;
    const biais = coup <= 0 ? BIAS_OPEN : BIAS_MID;
    const fEatt = (n) => (n <= 1 ? 1 : 1 + Math.log2(n) / EATT_BITS);
    let rangBest = Infinity;
    if (freq) {
      for (const s of remaining) {
        const r = freq.get(s.w);
        if (r !== undefined && r < rangBest) rangBest = r;
      }
    }
    const pi = priorPi(remaining);
    const base = crit.replace(/-(freq|tie)$/, '');
    const variante = crit !== base ? crit.slice(base.length + 1) : null;
    const findCrit = base !== 'quad-proba';
    const humanCrit = base === 'human-eatt' || base === 'human-quad';
    let F = null, fsum = 1, ordre = null;
    if (findCrit) {
      if (!modeleTrigrammes() || !remaining.length) return null;
      const fstat = fstatDe(k, remaining[0].w[0]);
      const fm = fMapDe(fstat, remaining, k);
      F = fm.F; fsum = fm.fsum || 1;
      if (base === 'find-rank') {
        ordre = remaining.map((_, i) => i);
        ordre.sort((a, b) => (F.get(remaining[b].w) || 0) - (F.get(remaining[a].w) || 0));
      }
    }
    let belief = null, access = null;
    if (humanCrit) {
      belief = croyanceHumaine(remaining, { F, fsum }, HUMAN_DEFAUTS.topK);
      access = accessibilitesCoups(W, freqVal);
    }
    const p = base === 'find-quad1' ? 1 : 2;
    const fRank = (x) => (x <= 1 ? 1 : 1 + Math.log2(x) / EATT_BITS);
    const cnt = new Int32Array(nClasses);
    const P = new Float64Array(nClasses);
    const masse = new Float64Array(nClasses);
    const rankSum = new Float64Array(nClasses);
    const rankCnt = new Int32Array(nClasses);
    let scores = [];
    for (const m of W) {
      cnt.fill(0); P.fill(0); masse.fill(0); rankSum.fill(0); rankCnt.fill(0);
      const mCodes = m.codes;
      if (humanCrit) {
        for (const i of belief.order) {
          const code = feedbackCode(mCodes, remaining[i].codes, k);
          cnt[code]++;
          masse[code] += belief.h[i];
          rankSum[code] += belief.h[i] * belief.ranks[i];
        }
      } else if (base === 'find-rank') {
        for (const i of ordre) {
          const s = remaining[i];
          const code = feedbackCode(mCodes, s.codes, k);
          rankCnt[code]++; rankSum[code] += rankCnt[code]; cnt[code]++;
          if (pi) P[code] += pi[i];
        }
      } else {
        for (let i = 0; i < N; i++) {
          const s = remaining[i];
          const code = feedbackCode(mCodes, s.codes, k);
          cnt[code]++;
          if (pi) P[code] += pi[i];
          if (F) masse[code] += (F.get(s.w) || 0);
        }
      }
      let S = 0, maxLose = 0;
      if (humanCrit) {
        const quadHuman = base === 'human-quad';
        S = quadHuman ? 0 : 1;
        let winMass = 0;
        for (let c = 0; c < nClasses; c++) {
          const n = cnt[c];
          if (!n) continue;
          if (c === toutVert) { winMass = masse[c]; continue; }
          const h = masse[c];
          const rank = h > 0 ? rankSum[c] / h : 1;
          const load = analyseFeedbackHumain(mCodes, c, k).load;
          const factor = 1 + HUMAN_DEFAUTS.load * load;
          if (quadHuman) S += h * h * factor;
          else S += h * fRank(rank) * factor;
          if (n > maxLose) maxLose = n;
        }
        if (!quadHuman) S -= HUMAN_DEFAUTS.guess * winMass * (access.get(m.w) || 0);
      } else if (base === 'find-rank') {
        S = 1;
        for (let c = 0; c < nClasses; c++) {
          const n = cnt[c];
          if (!n) continue;
          S += (pi ? P[c] : n * invN) * fRank(rankSum[c] / n);
          if (c !== toutVert && n > maxLose) maxLose = n;
        }
        S -= (F.get(m.w) || 0) / fsum;
      } else if (base === 'quad-proba') {
        if (pi) {
          for (let c = 0; c < nClasses; c++) {
            const n = cnt[c];
            if (!n || c === toutVert) continue;
            S += P[c] * P[c];
            if (n > maxLose) maxLose = n;
          }
        } else {
          let Q = 0;
          for (let c = 0; c < nClasses; c++) {
            const n = cnt[c];
            if (!n || c === toutVert) continue;
            Q += n * n;
            if (n > maxLose) maxLose = n;
          }
          S = Q / (N * N);
        }
      } else {
        for (let c = 0; c < nClasses; c++) {
          const n = cnt[c];
          if (!n || c === toutVert) continue;
          const share = masse[c] / fsum;
          S += (pi ? P[c] : n * invN) * (p === 2 ? share * share : share);
          if (n > maxLose) maxLose = n;
        }
      }
      // EATT de référence (inchangé) : affichage, verdicts, Δ.
      let E = 1;
      for (let c = 0; c < nClasses; c++) {
        const n = cnt[c];
        if (n) E += (n * invN) * fEatt(n);
      }
      const cand = candidats.has(m.w);
      if (cand) E -= invN;
      const r = rangDe(m.w);
      const ratio = (rangBest !== Infinity && r > 0) ? (r <= rangBest ? 1 : rangBest / r) : 1;
      const Eaj = E * (1 + biais * (1 - ratio));
      // Variantes fréquence (cf. constantes) : multiplicatif (-freq) ou
      // pénalité additive bornée (-tie). Sans données de fréquence, ratio = 1
      // → identique au critère de base.
      let Sfin = S;
      if (humanCrit && rangBest !== Infinity) Sfin = S * (1 + biais * (1 - ratio));
      else if (variante === 'freq') Sfin = S * (1 + FIND_FREQ_BETA * (1 - ratio));
      const R = Eaj - (cand && coup > 0 ? BONUS_CAND : 0);
      const garanti = maxLose <= attemptsLeft - 1;
      scores.push({ mot: m, S: Sfin, E, R, maxLose, cand, garanti });
    }
    scores.sort((a, b) => (b.garanti - a.garanti) || (a.S - b.S) || rangDe(a.mot.w) - rangDe(b.mot.w));
    // Variante -tie : la fenêtre d'équivalence est prise sur les coups
    // GARANTIS (le top 1 vient de là) — dans la fenêtre, la fréquence décide ;
    // hors fenêtre, le score brut garde la main.
    if (variante === 'tie') {
      const garantis = scores.filter(s => s.garanti);
      const ref = garantis.length ? garantis : scores;
      const fenetre = Math.min(...ref.map(s => s.S)) + FIND_TIE_W;
      const dansFen = (s) => s.garanti && s.S <= fenetre;
      scores.sort((a, b) => (b.garanti - a.garanti)
        || ((dansFen(b) ? 0 : 1) - (dansFen(a) ? 0 : 1))
        || (dansFen(a) && dansFen(b) ? rangDe(a.mot.w) - rangDe(b.mot.w) : a.S - b.S)
        || rangDe(a.mot.w) - rangDe(b.mot.w));
    }
    // Filtre d'ouverture identique à eattTop : à l'ouverture, les mots sans
    // donnée de fréquence sortent du classement (raretés que Tusmo ne tire
    // quasiment jamais), sauf le mot joué et le coup adverse.
    if (coup === 0 && filtreOuverture && freq && refMot) {
      const visibles = scores.filter(s => freq.has(s.mot.w) || s.mot.w === refMot || s.mot.w === refAdv);
      if (visibles.length) scores = visibles;
    }
    let Ebest = null;
    if (scores.length) Ebest = scores[0].R;
    let nbQuasi = 0;
    if (Ebest !== null) for (const s of scores) if (s.R <= Ebest + QUASI) nbQuasi++;
    let maxLoseBest = Infinity;
    for (const s of scores) if (s.maxLose < maxLoseBest) maxLoseBest = s.maxLose;
    let rangRef = null, infoRef = null;
    if (refMot) {
      const idx = scores.findIndex(s => s.mot.w === refMot);
      if (idx >= 0) { rangRef = idx + 1; infoRef = scores[idx]; }
    }
    let rangAdv = null, infoAdv = null;
    if (refAdv) {
      const idxA = scores.findIndex(s => s.mot.w === refAdv);
      if (idxA >= 0) { rangAdv = idxA + 1; infoAdv = scores[idxA]; }
    }
    return { top: scores.slice(0, topN), Ebest, nbQuasi, total: scores.length, rangRef, maxLoseBest, gainEREJoue: infoRef ? infoRef.gainERE : null, rangAdv, infoAdv, infoRef, bestMot: scores.length ? scores[0].mot.w : null };
  }

  function scanCriterium(crit, pool, remaining, k, attemptsLeft, topN, refEc, refMot, filtreOuverture, refAdv) {
    if (CRITERES[crit] && crit !== 'eatt') {
      try {
        const scan = criteriumTop(crit, pool, remaining, k, attemptsLeft, topN, refEc, refMot, filtreOuverture, refAdv);
        if (scan) {
          scan.crit = crit;
          scan.critLabel = CRITERES[crit].label;
          scan.Sbest = scan.top.length ? scan.top[0].S : null;
          return scan;
        }
      } catch (e) {
        log(`⚠️ critère ${crit} indisponible, repli sur eatt:`, e);
      }
      defCriterium('eatt');
    }
    const scan = eattTop(pool, remaining, k, attemptsLeft, topN, refEc, refMot, filtreOuverture, refAdv);
    scan.crit = 'eatt';
    scan.critLabel = CRITERES.eatt.label;
    scan.Sbest = null;
    scan.bestMot = scan.top.length ? scan.top[0].mot.w : null;
    return scan;
  }

  // ==================== LECTURE DE GRILLE (v7.6) ====================
  const STATE_CLASSES = {
    active: new Set(['bg-sky-600', 'guessing', 'active', 'current']),
    found:  new Set(['r', 'bg-blue-primary', 'correct', 'bien', 'cell__mark--correct']),
    wrong:  new Set(['y', 'present', 'mal', 'yellow', 'cell__mark--present']),
    absent: new Set(['-', 'absent', 'wrong', 'cell--absent'])
  };
  // Classes d'ÉTAT du récap classé tusmo.xyz (criblage v0.6.24 réel :
  // cell__mark--correct ×19, cell__mark--present ×6, cell--absent ×17 pour
  // 42 cellules = 6 rangées × 7 lettres) — cellState balaye la cellule ET
  // sa descendance, donc les jetons portés par .cell ou .cell__mark enfants
  // sont vus. Sans ces jetons, le récap tombait dans le fallback fond de
  // cellState (fonds transparents → -1) et aucune rangée n'était lisible.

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

  // `tout` = mode PLEIN DOCUMENT (extraction adverse sur l'écran de fin) :
  // sans lui, les plateaux du récap situés SOUS LA PLIE (r.top > innerHeight)
  // étaient filtrés — c'est exactement l'écran classé tusmo.xyz où la sonde
  // affichait « .cell-content=0 · grilles: [] » alors que les mots de
  // l'adversaire sont bien rendus plus bas (constat utilisateur : « les
  // lettres de l'adversaire sont plus bas »).
  function collectCells(tout) {
    const cells = [...document.querySelectorAll('.cell-content')];
    if (cells.length >= 8) {
      return cells.filter(c => {
        if (tout && estNoeudTR(c)) return false;
        const r = c.getBoundingClientRect();
        return tout || (r.width > 5 && r.top < window.innerHeight + 100 && r.bottom > -100);
      });
    }
    const cand = [];
    for (const el of document.querySelectorAll('div, span')) {
      const txt = (el.textContent || '').trim();
      if (txt.length > 2) continue;
      if (dansRecap(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 18 || r.width > 100 || r.height < 18 || r.height > 100) continue;
      if (!tout && (r.top > window.innerHeight + 100 || r.bottom < -100)) continue;
      if (Math.abs(r.width - r.height) > Math.max(14, r.width * 0.35)) continue;
      if (estNoeudTR(el)) continue;
      cand.push(el);
    }
    const set = new Set(cand);
    return cand.filter(el => !el.parentElement || !set.has(el.parentElement));
  }
  // Nos propres panneaux (lanceur, overlay, express) rendent aussi des
  // tuiles lettrées : en mode plein document il faut les EXCLURE, sinon le
  // lecteur peut prendre une carte de la revue pour un plateau de jeu.
  function estNoeudTR(el) {
    try {
      if (typeof el.closest !== 'function') return false;
      return !!(el.closest('[id^="ts-"]') || el.closest('[class^="ts-"]'));
    } catch (e) { return false; }
  }
  // Récap classé tusmo.xyz (criblage v0.6.24) : div.board-row > .cell >
  // SPAN.cell__letter, regroupés dans .recap__board / .board. Ce balisage
  // n'existe PAS pendant la partie — il n'apparaît qu'à l'écran de fin.
  // v0.6.26 — BUG « Et plus rien » : le balisage board-row/cell N'EST PAS
  // propre au récap de fin — la GRILLE LIVE de tusmo.xyz l'utilise aussi
  // (composants partagés ; preuve : tusmo.xyz n'a AUCUN .cell-content pendant
  // le jeu, la capture live passe donc par le scanner de repli, qui fonctionnait
  // en v0.6.24 et a été tué par l'exclusion .board-row ajoutée en v0.6.25).
  // L'exclusion ne doit viser que le RÉCAP de fin (conteneurs .recap__board) —
  // sinon plus aucune cellule n'est collectée : seules les 5 tuiles du logo
  // TUSMO (25×25) restaient lisibles, cells.length = 5 > 0 empêchait même le
  // diagnostic « aucune cellule lue » et le tampon ne se créait jamais.
  function dansRecap(el) {
    try {
      if (typeof el.closest !== 'function') return false;
      return !!el.closest('.recap__board');
    } catch (e) { return false; }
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
      // SCISSION VERTICALE (écrans de fin empilés : « les lettres de
      // l'adversaire sont plus bas ») : deux plateaux superposés au MÊME
      // bord gauche étaient fusionnés en un seul de 10+ lignes, rejeté par
      // le filtre rows ≤ 8 → grilles: [] dans la sonde. Un écart vertical
      // supérieur à 1,8 × hauteur de tuile sépare deux plateaux (l'interligne
      // réel d'une grille reste voisin de 1 × h).
      const last = boards.find(b =>
        b.k === seg.length &&
        Math.abs(b.x0 - x0) < w * 0.8 &&
        seg[0].y > b.rows[b.rows.length - 1][0].y - h * 0.5 &&
        seg[0].y - b.rows[b.rows.length - 1][0].y < h * 1.8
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

  function lireGrillePlateau(board) {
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
      // Ligne validée = toutes ses cellules COLORIÉES (aucune -1 ni -2) — un
      // essai tout gris en FIN de plateau n'a ni ligne suivante lettrée ni
      // couleur forte (vert/jaune) : l'ancienne heuristique le perdait, et
      // comme le récap de fin porte la même grille, le mot restait perdu dans
      // la revue — c'est le « mot manqué » du résumé en duel.
      const confirmee = states.every(s => s >= 0)
        || (suivante ? Boolean(suivante.word[0]) : states.slice(1).some(s => s === 1 || s === 2));
      if (!confirmee) { activeLine = word; continue; }
      attempts.push({ word, result: states.map(s => (s === -1 ? 0 : s)) });
    }
    // « lettre » duplique startLetter : le tampon de manche et le code de
    // capture lisent source.lettre — une source prise DIRECTEMENT sur la
    // lecture (tampon vide) n'avait donc pas de lettre (undefined) et la
    // ligne verte adverse (motVertAdversaire compare word[0] !== lettre)
    // ne pouvait JAMAIS être trouvée, ni la clé être comparée correctement.
    return { k, startLetter, lettre: startLetter, attempts, activeLine, lignes, board };
  }

  function boardActifs(board) {
    let active = 0, played = 0, letters = 0;
    for (const row of board.rows) {
      for (const c of row) {
        if ((c.el.textContent || '').trim()) letters++;
        const st = cellState(c.el);
        if (st === -2) active++;
        else if (st >= 0) played++;
      }
    }
    return { active, played, letters };
  }

  // Duel : deux plateaux côte à côte pour le MÊME mot. La ligne active
  // n'existe que sur le plateau du joueur et seulement pendant sa saisie —
  // on mémorise sa position horizontale pour savoir lequel relire à la fin
  // de la manche, quand il n'y a plus aucune ligne active nulle part.
  function choisirPlateauJoueur(boards, cle) {
    const actifs = boards.filter(b => boardActifs(b).active > 0);
    if (actifs.length === 1) {
      if (cle) memoPlateaux.set(cle, Math.round(actifs[0].x0));
      return actifs[0];
    }
    if (cle) {
      const x0 = memoPlateaux.get(cle);
      if (x0 !== undefined) {
        const memo = actifs.find(b => Math.abs(b.x0 - x0) < 60) ||
                     boards.find(b => Math.abs(b.x0 - x0) < 60);
        if (memo) return memo;
      }
    }
    // Le tampon connaît les mots du JOUEUR : le plateau qui les prolonge
    // (préfixe exact, mots dans le même ordre) est le sien — l'adversaire
    // n'a pas joué les mêmes mots. À l'écran de fin, aucune ligne active
    // n'existe nulle part et l'ancien heuristique « plateau le plus rempli »
    // prenait le plateau ADVERSE (souvent plus complet) → essais du joueur
    // remplacés par ceux de l'adversaire (« premier mot inventé »).
    if (mancheBuf && mancheBuf.attempts.length) {
      const candidats = boards.filter(b => {
        const g = lireGrillePlateau(b);
        return g.attempts.length && mancheBuf.attempts.every((a, i) =>
          g.attempts[i] && g.attempts[i].word === a.word);
      });
      if (candidats.length === 1) return candidats[0];
    }
    return pickPlayerBoard(boards);
  }

  // Lit la grille en gérant le mode duel : si plusieurs plateaux portent le
  // même mot (même longueur + même première lettre), on distingue le plateau
  // du joueur du plateau adverse.
  function lireGrilleDuel(boards) {
    if (!boards.length) return null;
    if (boards.length === 1) {
      const g = lireGrillePlateau(boards[0]);
      if (!g.startLetter) return null;
      return Object.assign(g, { adversaire: null });
    }
    const parCle = new Map();
    for (const b of boards) {
      const g = lireGrillePlateau(b);
      if (!g.startLetter) continue;
      const cle = g.k + g.startLetter;
      if (!parCle.has(cle)) parCle.set(cle, []);
      parCle.get(cle).push(g);
    }
    if (!parCle.size) return null;
    let groupe = null;
    for (const [cle, arr] of parCle) {
      const poids = arr.length * 1000 + arr.reduce((s, g) => s + g.attempts.length, 0);
      const poidsG = groupe ? groupe.arr.length * 1000 + groupe.arr.reduce((s, g) => s + g.attempts.length, 0) : -1;
      if (poids > poidsG) groupe = { cle, arr };
    }
    const boardJ = choisirPlateauJoueur(groupe.arr.map(g => g.board), groupe.cle);
    const gJ = groupe.arr.find(g => g.board === boardJ) || groupe.arr[0];
    const adv = groupe.arr.find(g => g.board !== boardJ);
    return Object.assign({}, gJ, { adversaire: adv ? adv.board : null, advAttempts: adv ? adv.attempts : null });
  }

  let dicoSetCache = null;
  function dicoSet() {
    if (!dicoSetCache && dico) dicoSetCache = new Set(dico.map(m => m.w));
    return dicoSetCache;
  }
  function motValide(w) {
    if (solutionsSet && solutionsSet.has(w)) return true;
    const ds = dicoSet();
    return ds ? ds.has(w) : false;
  }

  // Les mots Tusmo peuvent sortir du dictionnaire embarqué (« basse-cour »,
  // « blotti »…) : sans injection, les codes base 3 deviennent FAUX (un tiret
  // donne un code négatif qui pourrit l'histogramme), les pools n'ont pas le
  // mot et la simulation bot ne peut jamais trouver la solution — l'analyse
  // entière explose. Normalisation (traits d'union, apostrophes) puis
  // injection PONCTUELLE dans le dictionnaire et l'ensemble des solutions.
  function normaliserMot(w) {
    return (w || '').toLowerCase().normalize('NFD').replace(ACCENTS, '').replace(/[^a-z]/g, '');
  }
  function injecterSiAbsent(w, estSolution) {
    if (!w || !/^[a-z]+$/.test(w) || w.length < 4 || w.length > 12) return false;
    let ajoute = false;
    const ds = dicoSet();
    if (ds && !ds.has(w)) {
      ds.add(w);
      dico.push({ w, codes: Uint8Array.from(w, c => c.charCodeAt(0) - 97) });
      poolCache.clear();
      ajoute = true;
    }
    if (estSolution && solutionsSet && !solutionsSet.has(w)) {
      solutionsSet.add(w);
      ajoute = true;
    }
    return ajoute;
  }

  // Fin de manche perdue : l'adversaire a trouvé — sa ligne gagnante est
  // tout verte sur son plateau.
  function motVertAdversaire(board, k, lettre) {
    for (const row of board.rows) {
      const word = row.map(c => sansDiacritiques((c.el.textContent || '').trim())).join('');
      if (word.length !== k || !/^[a-z]+$/.test(word) || word[0] !== lettre) continue;
      const states = row.map(c => cellState(c.el));
      if (states.length === k && states.every(s => s === 1) && motValide(word)) return word;
    }
    return null;
  }

  // Sinon la solution est révélée dans la page (écran de fin de duel « Le mot
  // était X », popup de fin de manche, manche solo épuisée…). On scanne le
  // texte avec des formulations tolérantes, puis les éléments mis en valeur
  // (le mot est souvent en <strong>) — tout validé par longueur + première
  // lettre + dictionnaire, donc quasi aucun risque de faux positif.
  function trouverSolutionDOM(k, lettre) {
    let txt = '';
    const forts = [];
    try {
      txt = (document.body.innerText || '').toLowerCase();
      for (const el of document.querySelectorAll('strong, b, .end-word, .end-fallback, [class*="answer"]')) {
        const t = sansDiacritiques((el.textContent || '').trim().toLowerCase());
        if (t) forts.push(t);
      }
    } catch (e) { return null; }
    const essais = [];
    // Les réponses à trait d'union (« basse-cour ») sont capturées ENTIÈRES :
    // le groupe accepte les jonctions - et ', et un candidat composé est
    // accepté sans dictionnaire (le contexte « le mot était » / <strong> est
    // déjà une preuve forte, le dictionnaire ne le connaît pas).
    const rx = /(?:le\s+mot[^a-z\u00e0-\u00ff]{0,10}(?:était|etait)|(?:mot|myst[eè]re)\s*:|mot\s+(?:à|a)\s+trouver)[^a-z\u00e0-\u00ff]{0,14}([a-z\u00e0-\u00ff]+(?:[-'][a-z\u00e0-\u00ff]+)*)/g;
    let m;
    while ((m = rx.exec(txt)) !== null) {
      const w = normaliserMot(m[1]);
      if (w) essais.push({ w, brut: /[-']/.test(m[1]) });
    }
    for (const t of forts) {
      for (const mm of t.matchAll(/[a-z\u00e0-\u00ff]+(?:[-'][a-z\u00e0-\u00ff]+)*/g)) {
        const w = normaliserMot(mm[0]);
        if (w) essais.push({ w, brut: /[-']/.test(mm[0]) });
      }
    }
    for (const { w, brut } of essais) {
      if (w.length === k && w[0] === lettre && (motValide(w) || brut)) return w;
    }
    return null;
  }

  // Écran de fin : la page annonce-t-elle une VICTOIRE (sans mot de défaite) ?
  // Les deux à la fois (texte ambigu) ou ni l'un ni l'autre → pas de signal —
  // on ne reconstitue JAMAIS un dernier mot sur une supposition.
  const RE_VICTOIRE = /(victoire|bravo|bien jou[ée]|f[ée]licitation|tu as gagn[ée]|vous avez gagn[ée]|manche gagn[ée]|parfait)/i;
  const RE_DEFAITE = /(perdu|d[ée]faite|dommage|manche perdue|rat[ée]|plus rapide|plus lent|[\u00e9\u00e8]chec|[\u00e9\u00e8]puis|adversaire (?:a )?(?:gagn|trouv)|avant toi)/i;
  const RE_ADVERSE = /(adversaire|adverse|opposant)/i;
  // Victoire EXPLICITE (tutoyée/vouvoyée) : seul signal auquel on accepte
  // de FABRIQUER un essai en duel — « bravo », « bien joué » ou « victoire »
  // seuls sont empoisonnables (bannière de défaite en image, discussion,
  // statistiques) et ont déjà produit un faux essai sur une DÉFAITE.
  const RE_VICTOIRE_FORTE = /(tu as gagn|vous avez gagn|manche gagn[\u00e9e]e|tu remportes|vous remportez)/i;
  // Faux positif réel : « Tu as gagné 3 manches » (score CUMULATIF du duel,
  // affiché à l'écran de fin même quand LA manche vient d'être perdue) matche
  // « tu as gagn » → fabrication d'un essai tout vert sur une défaite. On
  // refuse toute victoire suivie d'un compteur (chiffre, « 2/5 », « une
  // manche », « une partie ») ; « tu as gagné la manche » reste valable.
  function victoireExpliciteDuel() {
    let txt = '';
    try { txt = (document.body.innerText || '').toLowerCase(); } catch (e) { return false; }
    if (RE_DEFAITE.test(txt)) return false;
    if (!RE_VICTOIRE_FORTE.test(txt)) return false;
    if (/(tu as gagn[\u00e9e]|vous avez gagn[\u00e9e])[^.!?\n]{0,15}(\d|une? (?:manche|partie)|[0-9]\s*\/)/i.test(txt)) return false;
    return true;
  }
  // ==================== VERDICT DUEL PAR SCORES ====================
  // Constats d'écran (captures utilisateur) : « Le mot était… » s'affiche
  // AUSSI sur les VICTOIRES, et « perdu/défaite » (bannière, LP, discussion)
  // coexiste avec « bravo/bien joué » sur un GAIN (defaite:true +
  // victoireFaible:true observés simultanément sur une manche GAGNÉE). Les
  // regex texte ne peuvent donc plus trancher : les lignes « PSEUDO - X/6 »
  // de l'écran de fin, comparées aux essais captés, deviennent la source
  // primaire du verdict.
  function lignesScoresFin() {
    const nbs = [];
    try {
      // matchAll par ligne : les deux scores (« LEBOUFFON : 4/6 » /
      // « IGUAZU : 6/6 ») peuvent se retrouver sur la MÊME ligne d'innerText
      // selon le rendu — un seul match par ligne les aurait amputés.
      for (const l of (document.body.innerText || '').split(/\n+/)) {
        for (const m of l.matchAll(/([1-6])\s*\/\s*6/g)) nbs.push(parseInt(m[1], 10));
      }
    } catch (e) {}
    return [...new Set(nbs)];
  }
  // Paires (nom, score) dans l'ORDRE DU DOM — « LeB0uff0N· 3/6 »,
  // « TOI - 3/6 », « IGUAZU : 6/6 ». C'est la clé de l'attribution sur
  // tusmo.xyz/ranked : l'écran de fin classé liste TOUJOURS le joueur en
  // premier (constat sonde ×4 : « LeB0uff0N· X/6 » avant l'adversaire, qu'il
  // gagne ou perde), alors que l'ancienne heuristique « le score égal à la
  // longueur du tampon est celui du joueur » prenait le score ADVERSE pour
  // celui du joueur dès que le tampon était incomplet (constat « puritain » :
  // tampon [partimes, piratant], scores 3/6 vs 2/6 → joueur=2 au lieu de 3,
  // le dernier mot — gagnant — n'était jamais reconstitué).
  function pairesScoresFin() {
    const paires = [];
    try {
      for (const m of (document.body.innerText || '').matchAll(
        /([A-Za-z0-9#'’_.\-]{2,24})\s*[·:\-]\s*([1-6])\s*\/\s*6/g)) {
        const q = { nom: m[1].trim(), nb: parseInt(m[2], 10) };
        const prec = paires[paires.length - 1];
        if (!(prec && prec.nom === q.nom && prec.nb === q.nb)) paires.push(q);
      }
    } catch (e) {}
    return paires;
  }
  // Mode DUEL confirmé par la page elle-même : tusmo.xyz expose le classé
  // sous /ranked, tusmo.fr sous /duel — l'URL ne ment jamais. C'est le
  // signal indispensable quand le plateau adverse reste INVISIBLE toute la
  // manche (constat sonde tusmo.xyz/ranked : adv:null, scores:[] à la fin,
  // mais deux timers « 0:44 » côte à côte) — sans lui, aucune lecture
  // adverse en direct n'arme le drapeau duel et le bouton « Comparer
  // l'adversaire » n'apparaît jamais.
  function estDuelPage() {
    try {
      const h = (typeof location !== 'undefined' && location && location.href) || '';
      return /ranked|duel/i.test(h);
    } catch (e) { return false; }
  }
  // Révélation EXPLICITE de l'écran de fin : « Le mot était X » (seule
  // formulation assez spécifique pour être fiable — « mot : » / <strong>
  // attrapent trop de bruit). Renvoie le mot NORMALISÉ ou null.
  function motRevelePage() {
    try {
      const txt = (document.body.innerText || '').toLowerCase();
      const m = /le\s+mot[^a-z\u00e0-\u00ff]{0,10}(?:é|e)tait[^a-z\u00e0-\u00ff]{0,14}([a-z\u00e0-\u00ff]+(?:[-'][a-z\u00e0-\u00ff]+)*)/.exec(txt);
      return m ? normaliserMot(m[1]) : null;
    } catch (e) { return null; }
  }
  // Verdict duel par scores : {gagne:true|false|null, joueur, adv, lignes}.
  // Attribution joueur/adversaire par priorité — (1) le score ÉGAL au
  // nombre d'essais adverses captés en direct est celui de l'adversaire ;
  // (2) le score égal à la longueur du tampon joueur (supposé complet) est
  // celui du joueur ; (3) un score STRICTEMENT inférieur au tampon joueur
  // ne peut être qu'adverse (le joueur a au moins autant d'essais que son
  // tampon). gagne=null quand l'attribution échoue (scores absents, en
  // triple, égaux…) — on retombe alors sur les signaux texte/lignes vertes.
  function verdictScores(nbEssaisJoueur, nbEssaisAdv) {
    const lignes = lignesScoresFin();
    if (lignes.length !== 2) return { gagne: null, joueur: null, adv: null, lignes };
    let joueur = null, adv = null;
    const paires = pairesScoresFin();
    const toi = paires.find(q => /^(?:toi|vous)\b/i.test(q.nom));
    if (toi && lignes.includes(toi.nb) && lignes.some(n => n !== toi.nb)) {
      // (0a) « TOI - X/6 » explicite (tusmo.fr) — ne ment jamais.
      joueur = toi.nb;
      adv = lignes.find(n => n !== toi.nb);
    } else if (paires.length >= 2 && paires[0].nb !== paires[1].nb
      && lignes.includes(paires[0].nb) && lignes.includes(paires[1].nb)) {
      // (0b) paires nommées ordonnées : joueur EN PREMIER (constat sonde ×4).
      joueur = paires[0].nb;
      adv = paires[1].nb;
    } else if (nbEssaisAdv > 0 && lignes.includes(nbEssaisAdv)) {
      adv = nbEssaisAdv;
      joueur = lignes.find(n => n !== adv);
    } else if (lignes.includes(nbEssaisJoueur)) {
      joueur = nbEssaisJoueur;
      adv = lignes.find(n => n !== joueur);
    } else {
      const petites = lignes.filter(n => n < nbEssaisJoueur);
      if (petites.length === 1) {
        adv = petites[0];
        joueur = lignes.find(n => n !== adv);
      }
    }
    if (joueur == null || adv == null) return { gagne: null, joueur, adv, lignes };
    return { gagne: joueur < adv, joueur, adv, lignes };
  }
  // Une ligne TOUTE VERTE termine-t-elle un plateau qui n'est PAS celui du
  // joueur ? Renvoie 1 (verte adverse lisible → le joueur a perdu même si
  // « le mot était… » s'affiche), 0 (grilles lues, AUCUNE verte adverse →
  // le trouveur ne peut être que le joueur) ou -1 (indéterminé : aucune
  // grille lisible à cette clé). C'est le contrepoids exact de la
  // révélation DOM, affichée sur les gains COMME sur les pertes.
  function advVertPresent(k, lettre, bufAttempts) {
    let luesAdv = 0;
    try {
      const cells = collectCells();
      const boards = cells.length ? buildBoards(cells) : [];
      for (const b of boards) {
        const g = lireGrillePlateau(b);
        if (!g || g.k !== k || g.startLetter !== lettre || !g.attempts.length) continue;
        const motsBuf = (bufAttempts || []).map(a => a.word);
        const estJoueur = !!(motsBuf.length && (
          (g.attempts.length <= motsBuf.length
            && g.attempts.every((a, i) => a.word === motsBuf[i]))
          || (g.attempts.length >= motsBuf.length
            && motsBuf.every((m, i) => m === g.attempts[i].word))
          || aligneFin(g.attempts, bufAttempts, true) >= 0));
        if (estJoueur) continue; // la verte éventuelle est celle du joueur
        luesAdv++;
        const d = g.attempts[g.attempts.length - 1];
        if (d.result.length && d.result.every(r => r === 1)) return 1;
      }
    } catch (e) { return -1; }
    // 0 SEULEMENT si un plateau ADVERSE a vraiment été lu : le plateau du
    // joueur seul (fin de duel où l'adversaire n'est pas à l'écran) ne prouve
    // rien — l'ancien calcul prenait « lues » tout court et autorisait la
    // fabrication du mot gagnant sur une DÉFAITE (régression harnais fg).
    return luesAdv ? 0 : -1;
  }
  function detecterVictoire() {
    let txt = '';
    try { txt = (document.body.innerText || '').toLowerCase(); } catch (e) { return false; }
    if (RE_DEFAITE.test(txt)) return false;
    // Faux « victoire » à bannir : la victoire DE L'ADVERSAIRE (« victoire de
    // l'adversaire ») ou sa rapidité — PAS une simple co-mention sur une
    // bannière combinée (« Toi : 4 essais — Adversaire : 6 », qui reste une
    // victoire du joueur).
    if (/(victoire|manche)\s+(?:de|du|des|pour)\s+[^.!?\n]{0,30}(adversaire|adverse|opposant)|(adversaire|adverse|opposant)[^.!?\n]{0,30}\b(?:a|est)\b[^.!?\n]{0,20}(gagn|victoire|rapide)/i.test(txt)) return false;
    // 1) voie stricte : une ligne porte le mot-victoire SANS aucun contexte
    //    adverse (élimine les statistiques « série de victoires »).
    if (txt.split(/\n+/).some(l => RE_VICTOIRE.test(l) && !RE_ADVERSE.test(l))) return true;
    // 2) voie tolérante : le mot-victoire existe mais chaque ligne qui le
    //    porte mentionne aussi l'adversaire (bannière combinée « toi vs
    //    adversaire », saut de ligne exotique…). Les écrans de DÉFAITE et les
    //    victoires ADVERSES sont déjà exclus plus haut.
    return RE_VICTOIRE.test(txt);
  }

  // Victoire détectée mais solution introuvable par les voies normales :
  // l'écran de fin l'affiche hors des tournures « le mot était… ». On scanne
  // les éléments mis en valeur (strong/b et classes de mots) — longueur +
  // première lettre + dictionnaire valident le candidat.
  function trouverSolutionLarge(k, lettre) {
    const vus = [];
    try {
      for (const el of document.querySelectorAll('strong, b, [class*="word"], [class*="answer"], [class*="solution"], [class*="mot"]')) {
        const t = sansDiacritiques((el.textContent || '').trim().toLowerCase());
        if (t && t.length <= 3 * k + 8) vus.push(t);
      }
    } catch (e) { return null; }
    for (const t of vus) {
      for (const mm of t.matchAll(/[a-zà-ÿ]+(?:[-'][a-zà-ÿ]+)*/g)) {
        const brut = /[-']/.test(mm[0]);
        const w = normaliserMot(mm[0]);
        if (w.length === k && w[0] === lettre && (motValide(w) || brut)) return w;
      }
    }
    return null;
  }

  // Ligne toute verte sur N'IMPORTE quel plateau visible (écran de fin de
  // duel : le récap « Moi » et « Adversaire » portent tous deux des lettres,
  // le gagnant y a sa ligne gagnante).
  function motVertQuelconque(k, lettre, motsJoueur) {
    let boards = [];
    try {
      const cells = collectCells();
      boards = cells.length ? buildBoards(cells) : [];
    } catch (e) { return null; }
    for (const b of boards) {
      const w = motVertAdversaire(b, k, lettre);
      if (!w) continue;
      // Le plateau qui porte la ligne verte est-il celui du JOUEUR ? Un
      // plateau qui ne prolonge pas ses essais connus appartient à
      // l'adversaire (récap de fin d'un duel PERDU) : sa ligne gagnante ne
      // doit JAMAIS être reconstituée comme un mot joué par le joueur.
      let adverse = false;
      if (motsJoueur && motsJoueur.length) {
        const g = lireGrillePlateau(b);
        // Comparaison par ALIGNEMENT sur la FIN : un récap tronqué OU
        // défilé (seules les dernières lignes sont visibles) reste celui
        // du joueur si ses mots coïncident avec la fin du tampon ; le
        // plateau adverse diverge. Un plateau illisible n'est pas puni.
        if (g && g.attempts.length) {
          // Plateau du joueur = segment terminal aligné OU préfixe STRICTE
          // du tampon OU tampon préfixe de la lecture (grille complète de
          // fin > tampon tronqué : aligneFin seul la classait ADVERSE et
          // bloquait la reconstitution de la victoire du joueur).
          const suf = aligneFin(g.attempts, motsJoueur.map(m => ({ word: m })), false) >= 0;
          const pref = motsJoueur.length > 0 && g.attempts.length >= motsJoueur.length
            && motsJoueur.every((m, i) => m === g.attempts[i].word);
          adverse = !suf && !pref;
        }
      }
      return { mot: w, adverse };
    }
    // RÉCAP CLASSÉ tusmo.xyz : planches structurelles (invisibles de
    // collectCells) — la ligne verte gagnante y est lisible par les classes
    // d'état. Sans elle, une défaite tusmo.xyz à tampon incomplet ne
    // trouvait JAMAIS sa solution (aucun plateau lisible, révélation absente
    // du texte) et la manche ne se finalisait pas. Plateau du joueur =
    // meilleur recouvrement (plateauJoueurRecap) ; tout autre plateau est
    // adverse — prudence : un vert adverse ne reconstitue JAMAIS un mot du
    // joueur (la récupération légitime passe par completerTampon, qui a la
    // garde score + préfixe strict).
    try {
      const recs = lireRecapXYZ();
      const pj = plateauJoueurRecap(recs, { k, attempts: (motsJoueur || []).map(m => ({ word: m })) });
      for (const g of recs) {
        for (const a of g.attempts) {
          if (!(a.result.length && a.result.every(r => r === 1))) continue;
          if (a.word[0] !== lettre) continue;
          if (motsJoueur && motsJoueur.includes(a.word)) continue;
          return { mot: a.word, adverse: pj ? g !== pj : true };
        }
      }
    } catch (e) {}
    return null;
  }

  // Dernier mot d'un duel râté par le polling : la partie se finit INSTANTANÉMENT
  // au dernier mot posé (victoire ou 6ᵉ essai), la vue bascule sur l'écran de
  // résultat avant le prochain passage (1500 ms) — le tampon garde alors n−1
  // essais. L'écran de fin (récap « Moi ») porte TOUTES les lignes validées,
  // lettres et couleurs comprises : on relit tous les plateaux visibles et on
  // garde celui qui prolonge le tampon sans le contredire (même préfixe
  // d'essais). Préférence : la ligne finale qui EST la solution, sinon le
  // plateau le plus long (l'adversaire gagnant en 3 a forcément moins de
  // lignes qu'un joueur allé au bout).
  // Aligne une lecture (segment TERMINAL d'une grille défilante : les
  // premières lignes ont défilé hors de l'écran) sur la fin d'une séquence
  // d'essais : renvoie l'offset o tel que suffix[j] corresponde à
  // seq[o + j] sur tout le recouvrement (≥ 1 ligne) et que la lecture
  // atteigne la fin de la séquence (o + suffix.length ≥ seq.length).
  // -1 si aucun alignement (plateau adverse, lecture parasite…).
  function aligneFin(suffix, seq, avecResultats) {
    if (!suffix || !suffix.length || !seq || !seq.length) return -1;
    for (let o = Math.max(0, seq.length - suffix.length); o < seq.length; o++) {
      const recouv = Math.min(suffix.length, seq.length - o);
      if (recouv < 1) continue;
      let ok = true;
      for (let j = 0; j < recouv; j++) {
        if (suffix[j].word !== seq[o + j].word
          || (avecResultats && suffix[j].result.join(',') !== seq[o + j].result.join(','))) { ok = false; break; }
      }
      if (ok && o + suffix.length >= seq.length) return o;
    }
    return -1;
  }

  // La source est-elle une relecture (égalité complète ou segment TERMINAL,
  // mots seulement — les couleurs relues d'une même grille sont identiques)
  // des essais de référence ? Sert à reconnaître l'écran de fin PRÉCÉDENT
  // (plateau du joueur ou de l'ADVERSAIRE) relu après finalisation.
  function relit(src, ref) {
    if (!ref || !ref.length || !src || !src.length) return false;
    if (src.length === ref.length && src.every((a, i) => a.word === ref[i].word)) return true;
    return aligneFin(src.map(a => ({ word: a.word })), ref, false) >= 0;
  }
  // relit avec EXIGENCE de recouvrement ≥ 2 lignes : un recouvrement d'une
  // seule ligne est une preuve trop faible (un mot partagé entre deux
  // plateaux — ouverture populaire rejouée — fabriquerait un fantôme avec
  // la garde élargie à toutes les revues). Un vrai plateau relu partage
  // TOUTES ses lignes lisibles (au moins 2 : une grille d'une ligne n'est
  // de toute façon pas lue par buildBoards).
  function relitLarge(src, ref) {
    if (!ref || !ref.length || !src || !src.length) return false;
    if (src.length === ref.length && src.every((a, i) => a.word === ref[i].word)) return true;
    const o = aligneFin(src.map(a => ({ word: a.word })), ref, false);
    if (o < 0) return false;
    // La source doit être un VRAI segment terminal de la référence : elle
    // s'arrête EXACTEMENT à la fin de ref. Une source PLUS LONGUE qui
    // PROLONGE les mots de la référence n'est pas une relecture mais une
    // NOUVELLE manche qui rejoue la même ouverture (piaule/podium… dans
    // l'ordre) — la bloquer jetait une revue légitime (constat harnais :
    // « revue finalisée (4 essais, rien perdu) » qui ne se créait jamais
    // parce qu'une vieille revue de 3 essais partageait le même début).
    if (o + src.length !== ref.length) return false;
    return src.length >= 2;
  }
  // Une « lecture » (essais lus sur un plateau affiché) complète-t-elle le
  // tampon ? CAS 1 — la lecture PROLONGE le tampon (le tampon est un PRÉFIXE
  // strict de la lecture) : l'écran de fin montre la grille COMPLÈTE du
  // joueur, dernière ligne gagnante comprise, alors que le polling n'a
  // JAMAIS vu les derniers essais (la vue bascule sur l'écran de fin dès
  // le mot gagnant posé). aligneFin ne reconnaît que des SEGMENTS
  // TERMINAUX (grille défilée) et renvoie -1 ici — c'est la cause racine
  // des revues amputées du dernier mot (« j'ai joué 3 mots, le bot n'en
  // a pris que 2 »). CAS 2 — la lecture est un segment TERMINAL du tampon
  // (grille 9 lettres défilée : le 1er essai n'est plus à l'écran) — on
  // aligne par la fin au lieu d'exiger un prolongement strict du préfixe.
  function examinerLectureTampon(lecture, bufAttempts, solution, best) {
    if (lecture.length > bufAttempts.length) {
      // Préfixe sur les MOTS SEULS : la relecture de l'écran de fin peut
      // restituer des couleurs différentes de la lecture en direct (rendu
      // du récap) — le critère mots+couleurs ratait alors la récupération.
      let pref = true;
      for (let i = 0; i < bufAttempts.length; i++) {
        if (bufAttempts[i].word !== lecture[i].word) { pref = false; break; }
      }
      if (pref) {
        const attempts = lecture.map(a => ({ word: a.word, result: a.result }));
        const dl = attempts[attempts.length - 1];
        const verte = !!(dl.result.length && dl.result.every(r => r === 1));
        // CAS 1 RESTREINT (anti-contamination adverse) : un simple préfixe
        // de mots partagés ne prouve PAS que le plateau lu est celui du
        // joueur — en duel, les ouvertures populaires coïncident souvent,
        // et le plateau ADVERSE qui « prolongeait » le tampon dévorait la
        // fin de la revue (« récupère les k derniers mots de l'adversaire
        // au lieu des nôtres »). On n'accepte donc que :
        //  - un prolongement finissant sur la LIGNE VERTE = solution
        //    (grille complète du joueur qui a TROUVÉ — usage principal) ;
        //  - ou un prolongement d'EXACTEMENT UN mot non vert (le « dernier
        //    essai non vu par le polling » : la vue bascule sur l'écran de
        //    fin dès le mot posé). Un plateau adverse a au minimum sa ligne
        //    gagnante verte s'il a provoqué la fin — jamais un unique mot
        //    gris de plus que le tampon du joueur.
        const ok = (verte && (!solution || dl.word === solution))
          || (!verte && (solution
            // DÉPASSEMENT DU « +1 » (mots perdus « des fois ») : un joueur
            // peut soumettre 2+ mots entre deux polls (1,5 s) — sur une
            // DÉFAITE son plateau ne finit JAMAIS sur la ligne verte,
            // l'ancien cap amputait la revue de tous les essais non vus.
            // Le plateau lu reste un vrai plateau affiché (aucun mot
            // inventé) ; sur un GAIN, la branche verte ci-dessus (déjà
            // sans cap de longueur) capture le dernier mot.
            ? attempts.length <= MAX_ATTEMPTS
            : attempts.length === bufAttempts.length + 1));
        if (ok && (!best || attempts.length > best.attempts.length
          || (attempts.length === best.attempts.length && solution
            && attempts[attempts.length - 1].word === solution
            && best.attempts[best.attempts.length - 1].word !== solution))) {
          return { attempts };
        }
        return best;
      }
    }
    const o = aligneFin(lecture, bufAttempts, true);
    if (o < 0) return best;
    const total = o + lecture.length;
    if (total <= bufAttempts.length) return best; // n'apporte rien
    const attempts = bufAttempts.slice(0, o).concat(lecture);
    if (!best || attempts.length > best.attempts.length
      || (attempts.length === best.attempts.length && solution
        && attempts[attempts.length - 1].word === solution
        && best.attempts[best.attempts.length - 1].word !== solution)) {
      return { attempts };
    }
    return best;
  }

  function completerTampon(k, lettre, bufAttempts, solution) {
    let boards = [];
    try {
      const cells = collectCells();
      boards = cells.length ? buildBoards(cells) : [];
    } catch (e) { return null; }
    const lectures = [];
    for (const b of boards) {
      const g = lireGrillePlateau(b);
      if (g.k !== k || g.startLetter !== lettre || !g.attempts.length) continue;
      lectures.push(g.attempts);
    }
    // RÉCAP CLASSÉ tusmo.xyz : ces planches sont exclues de collectCells
    // (elles n'ont ni .cell-content ni géométrie fiable — planches superposées
    // par onglets) — on les relit ici de façon STRUCTURELLE pour récupérer les
    // essais du joueur que le polling a ratés (« des fois, il perd des mots »).
    // GARDE ANTI-ADVERSAIRE : un plateau du récap qui dépasse le score du
    // JOUEUR (paires[0], ordre DOM validé sonde ×4) ne peut pas être le sien —
    // c'est le plateau adverse partageant l'ouverture, exactement le constat
    // « tu récupères les 4 derniers mots de l'adversaire à ma place ». Les
    // cas 1/2 ci-dessus exigent en plus un préfixe/segment STRICT du tampon :
    // deux barrières indépendantes.
    try {
      let nbJoueur = null;
      try {
        const paires = pairesScoresFin();
        if (paires.length) nbJoueur = paires[0].nb;
      } catch (e2) {}
      for (const g of lireRecapXYZ()) {
        if (g.k !== k || g.lettre !== lettre || !g.attempts.length) continue;
        if (nbJoueur && g.attempts.length > nbJoueur) continue;
        lectures.push(g.attempts);
      }
    } catch (e) {}
    let best = null;
    for (const at of lectures) {
      best = examinerLectureTampon(at, bufAttempts, solution, best);
    }
    return best;
  }

  // ==================== EXTRACTION ADVERSAIRE ====================
  // Les essais adverses (mots + COULEURS) sont captés en direct quand son
  // plateau est visible (lireGrilleDuel → advAttempts). À la fin, l'écran de
  // résultat les cache souvent : soit les deux plateaux restent lisibles
  // côte à côte (lecture directe), soit il faut cliquer un bouton/onglet
  // (« Adversaire », « Voir son plateau », « Son parcours »…). Pendant les
  // clics, surveiller se met en pause : ces lectures ne doivent ni nourrir
  // le tampon ni finaliser.
  let extractionAdv = false;
  let advAfficheJusqua = 0;
  // Diagnostics « plus rien ne capte » : compteur de polls sans aucune
  // cellule lisible — journalisé en console pour distinguer un DOM changé
  // (script vivant, grilles introuvables) d'un script mort.
  let pollsMorts = 0;
  let pollsVivants = 0;
  // Le plateau lu est-il celui du JOUEUR ? Égalité stricte, PRÉFIXE (grille
  // complète relue) ou SEGMENT TERMINAL (grille défilée, seul le bas reste
  // lisible en 9 lettres) des essais du joueur. L'ancien test (longueur
  // égale + mots égaux) laissait passer une relecture défilée du plateau du
  // joueur, prise à tort pour le plateau adverse → « résultats » faux.
  function estPlateauJoueur(attempts, p) {
    const motsP = p.attempts.map(a => a.word);
    if (attempts.length <= motsP.length
      && attempts.every((a, i) => a.word === motsP[i])) return true;
    return aligneFin(attempts.map(a => ({ word: a.word })), p.attempts, false) >= 0;
  }
  // ==================== LECTURE STRUCTURELLE DU RÉCAP CLASSÉ ====================
  // Constat v0.6.24 (criblage réel fourni par l'utilisateur, tusmo.xyz/ranked,
  // mot SUTURER) : l'écran de fin ne contient AUCUN .cell-content — le récap
  // utilise son propre balisage div.board-row > .cell > SPAN.cell__letter, les
  // états étant portés par les CLASSES de la cellule (cell__mark--correct =
  // bien placée, cell__mark--present = mal placée, cell--absent = absente).
  // L'ancienne lecture (collectCells → buildBoards) ne voyait donc RIEN
  // (".cell-content=0 · grilles: []") alors que les mots de l'adversaire sont
  // DANS le DOM. On lit ici la structure exacte, sans aucune géométrie : les
  // planches du récap se superposent (onglets recap__tab nommés par pseudo,
  // rangées de planches différentes aux mêmes x/y) — la position est menteuse,
  // le conteneur est la vérité.
  // Renvoie une liste de plateaux { k, lettre, attempts } — un par conteneur
  // .recap__board / .board porteur de rangées révélées cohérentes.
  function lireRecapXYZ() {
    const rangees = [];
    try {
      for (const r of document.querySelectorAll('.board-row')) {
        if (estNoeudTR(r)) continue;
        // v0.6.26 : n'accepter que les rangées DANS le récap de fin
        // (.recap__board) — la grille LIVE de tusmo.xyz partage le balisage
        // board-row/cell, la lire ici en ferait une fausse planche de récap
        // (polution de completerTampon / motVertQuelcomque pendant le jeu).
        if (!(typeof r.closest === 'function' && r.closest('.recap__board'))) continue;
        const cells = [...r.querySelectorAll('.cell')].filter(c => !estNoeudTR(c));
        if (cells.length < 4 || cells.length > 9) continue;
        const mot = cells.map(c => {
          const l = c.querySelector('.cell__letter');
          return sansDiacritiques(((l || c).textContent || '').trim());
        }).join('');
        if (!/^[a-z]+$/.test(mot)) continue;
        const etats = cells.map(c => cellState(c));
        const cont = (typeof r.closest === 'function')
          ? (r.closest('.recap__board') || r.closest('.board') || r.parentElement) : r.parentElement;
        rangees.push({ mot, etats, cont });
      }
    } catch (e) { return []; }
    if (!rangees.length) return [];
    const groupes = new Map();
    for (const rg of rangees) {
      const cle = rg.cont || null;
      if (!groupes.has(cle)) groupes.set(cle, []);
      groupes.get(cle).push(rg);
    }
    const plateaux = [];
    for (const [, rs] of groupes) {
      const k = rs[0].mot.length;
      if (k < 4 || k > 9 || !rs.every(rg => rg.mot.length === k)) continue;
      const attempts = [];
      for (const rg of rs) {
        // Rangée révélée = tous ses états connus (une cellule sans classe
        // d'état lisible laisserait -1 : rangée non encore révélée, on
        // s'arrête là — le récap n'affiche que les essais joués, mais un
        // onglet non encore animé peut transiter par cet état).
        if (!rg.etats.every(s => s >= 0)) break;
        attempts.push({ word: rg.mot, result: rg.etats });
      }
      if (attempts.length) plateaux.push({ k, lettre: attempts[0].word[0], attempts });
    }
    return plateaux;
  }
  // Identification du plateau du JOUEUR parmi les planches du récap : (1) le
  // plateau qui prolonge les essais du joueur (préfixe ou segment terminal —
  // le tampon live est la vérité sur CE QUE LE JOUEUR A JOUÉ, il ne doit
  // JAMAIS être remplacé par une relecture du récap) ; (2) repli : scores de
  // fin (paires[0] = joueur, ordre DOM validé sonde ×4) quand les deux
  // planches ont des longueurs distinctes. Sans identification, chaque
  // plateau est filtré individuellement par estPlateauJoueur dans
  // lireAdvDirect — un adversaire partageant l'ouverture du joueur reste
  // alors correctement exclu tant que les mots divergent ensuite.
  function plateauJoueurRecap(recs, p) {
    if (!recs || !recs.length) return null;
    const motsP = p.attempts.map(a => a.word);
    // Spécificité du recouvrement : EXACT (mots identiques) > préfixe >
    // segment terminal. Un adversaire dont le DERNIER mot suffit à créer un
    // segment terminal faible ([suturer] ⊂ [sucrees, suturer]) ne doit pas
    // gagner contre la planche du joueur qui matche exactement — c'est
    // l'inversion « tes mots remplacés par ceux de l'adversaire ».
    let best = null, bestScore = 0;
    for (const g of recs) {
      if (g.k !== p.k || !g.attempts.length) continue;
      const mots = g.attempts.map(a => a.word);
      let s = 0;
      if (motsP.length && mots.length === motsP.length && mots.every((w, i) => w === motsP[i])) s = 100;
      else if (motsP.length && mots.length < motsP.length && mots.every((w, i) => w === motsP[i])) s = 80 + mots.length;
      else if (aligneFin(g.attempts.map(a => ({ word: a.word })), p.attempts, false) >= 0) s = 40 + mots.length;
      else if (recs.length === 1 && motsP.length
        && mots.length > motsP.length && motsP.every((m, i) => m === mots[i])) s = 60;
      if (s > bestScore) { bestScore = s; best = g; }
    }
    if (best) return best;
    try {
      const paires = pairesScoresFin();
      if (recs.length === 2 && paires.length >= 2 && paires[0].nb !== paires[1].nb) {
        const j = recs.find(g => g.attempts.length === paires[0].nb);
        if (j) return j;
      }
    } catch (e) {}
    return null;
  }
  // Lecture directe des grilles affichées : le plateau qui n'est PAS celui
  // du joueur (ni son reflet tronqué) porte les essais adverses.
  function lireAdvDirect(p, tout) {
    // PRIORITÉ AU RÉCAP CLASSÉ (tusmo.xyz/ranked) : les planches y sont dans
    // le DOM sous leur propre balisage — lecture structurelle directe, SANS
    // défilement (fini le "Scrolle le récap…"). Le plateau identifié comme
    // celui du joueur est JAMAIS pris pour l'adversaire ; les autres portent
    // les essais adverses, avec le fact-check habituel (défaite ⇒ le plateau
    // adverse doit finir sur la solution toute verte).
    try {
      const recs = lireRecapXYZ();
      const pj = plateauJoueurRecap(recs, p);
      for (const g of recs) {
        if (g.k !== p.k || g.lettre !== p.lettre || !g.attempts.length) continue;
        if (pj ? g === pj : estPlateauJoueur(g.attempts, p)) continue;
        const der = g.attempts[g.attempts.length - 1];
        if (p.trouve === false && p.solution && tout
          && !(der.word === p.solution && der.result.every(r => r === 1))) {
          log('🧾 Fact-check adverse (récap) : ce plateau ne se termine pas sur la solution verte alors que la manche est perdue → rejet');
          continue;
        }
        const adv = g.attempts.map(a => ({ word: a.word, result: a.result }));
        if (!p.adv || adv.length > p.adv.length) {
          p.adv = adv;
          log(`🪞 Récap classé : essais de l'adversaire récupérés : ${p.adv.map(a => a.word).join(' · ')}`);
          return p.adv;
        }
        const f = fusionnerAdv(p.adv, adv);
        if (f && f.length > p.adv.length) {
          p.adv = f;
          log(`🧩 Lectures adverses du récap fusionnées : ${p.adv.map(a => a.word).join(' · ')}`);
          return p.adv;
        }
      }
    } catch (e) {}
    try {
      const cells = collectCells(tout);
      const boards = cells.length ? buildBoards(cells) : [];
      for (const b of boards) {
        const g = lireGrillePlateau(b);
        if (g.k !== p.k || g.startLetter !== p.lettre || !g.attempts.length) continue;
        if (estPlateauJoueur(g.attempts, p)) continue;
        // FACT-CHECK (demande utilisateur) : « est-ce que le dernier mot,
        // c'est le mot de la victoire ? » — si le joueur a PERDU, quelqu'un a
        // trouvé : l'adversaire. Un plateau qui ne se termine PAS sur la
        // solution toute verte ne peut donc pas être le sien (c'est le
        // plateau du joueur relu, ou une lecture corrompue) → rejet. Quand
        // le joueur a gagné, la distinction « lui ou moi » reste faite par
        // la comparaison de mots (estPlateauJoueur) plus haut.
        if (p.trouve === false && p.solution && tout
          && !(g.attempts[g.attempts.length - 1].word === p.solution
            && g.attempts[g.attempts.length - 1].result.every(r => r === 1))) {
          log('🧾 Fact-check adverse : ce plateau ne se termine pas sur la solution verte alors que la manche est perdue → plateau du joueur ou lecture corrompue, rejet');
          continue;
        }
        const adv = g.attempts.map(a => ({ word: a.word, result: a.result }));
        if (!p.adv || adv.length > p.adv.length) {
          p.adv = adv;
          log(`👤 Essais de l'adversaire récupérés : ${p.adv.map(a => a.word).join(' · ')}`);
        } else {
          // Segment terminal du récap qui RECOUPE la capture en direct
          // (fenêtre défilée) : ni égale ni plus longue, mais porte souvent le
          // MOT FINAL (ligne verte) que le direct n'a jamais vu — fusion.
          const f = fusionnerAdv(p.adv, adv);
          if (f && f.length > p.adv.length) {
            p.adv = f;
            log(`🧩 Lectures adverses partielles fusionnées : ${p.adv.map(a => a.word).join(' · ')}`);
          }
        }
        return p.adv;
      }
    } catch (e) {}
    // Seconde passe PLEIN DOCUMENT : l'écran de fin classé rend les mots de
    // l'adversaire sous la plie (exclus par les filtres viewport de
    // collectCells) — sans elle, l'extraction restait vide sans aucun
    // feedback (constat « Aucun parcours adverse accessible » ×3).
    if (!tout) return lireAdvDirect(p, true);
    return null;
  }
  // Le panneau adverse extrait semble-t-il COMPLET ? Sans ce test, une
  // lecture PARTIELLE (grille adverse DÉFILÉE : seules les 2 dernières
  // lignes visibles) gelait l'extraction à jamais — « ça load les deux
  // derniers et absolument pas les premiers ». Complet = ligne verte finale
  // (l'adversaire a trouvé), grille pleine (6 essais), ou score adverse lu
  // à l'écran de fin atteint par la lecture.
  function advComplet(p) {
    if (!p.adv || !p.adv.length) return false;
    if (p.adv.length >= 6) return true;
    // Scores de fin lisibles (« TOI - X/6 » / « ADVERSARY - Y/6 ») : la
    // lecture n'est complète que si elle atteint le score adverse. Une ligne
    // verte TERMINALE ne suffit PAS : une fenêtre défilée qui se termine par
    // la ligne gagnante adverse est précisément la lecture partielle du bug
    // (« les deux derniers et pas les premiers »).
    try {
      const lignes = lignesScoresFin();
      if (lignes.length === 2) return p.adv.length >= Math.max(lignes[0], lignes[1]);
    } catch (e) {}
    // Sans scores : seul indice disponible = ligne verte finale.
    const d = p.adv[p.adv.length - 1];
    return !!(d.result.length && d.result.every(r => r === 1));
  }
  // Fusion de deux lectures PARTIELLES d'un MÊME plateau adverse (grille
  // défilée : fenêtres de lignes différentes visibles selon l'onglet/écran).
  // Chaque lecture est une fenêtre contiguë [wi..wj] des essais adverses :
  // chevauchement suffixe-de-A = préfixe-de-B (ou l'inverse). Renvoie la
  // fusion STRICTEMENT plus longue que les deux entrées, null sinon
  // (lectures identiques, incompatibles ou simple prolongement déjà géré
  // par le « n'écrase que plus long » de lireAdvDirect).
  function fusionnerAdv(A, B) {
    if (!A || !A.length || !B || !B.length) return null;
    const copie = X => X.map(a => ({ word: a.word, result: a.result }));
    if (B.length >= A.length && A.every((a, i) => a.word === B[i].word)) return null;
    if (A.length > B.length && B.every((b, i) => b.word === A[i].word)) return null;
    // Suffixe de A = préfixe de B : A=[w2,w3], B=[w3,w4] → [w2,w3,w4].
    for (let i = Math.min(A.length, B.length) - 1; i >= 1; i--) {
      let ok = true;
      for (let j = 0; j < i; j++) {
        if (A[A.length - i + j].word !== B[j].word) { ok = false; break; }
      }
      if (ok) {
        const f = A.slice(0, A.length - i).concat(copie(B));
        return f.length > Math.max(A.length, B.length) ? f : null;
      }
    }
    // Préfixe de A = suffixe de B : A=[w3,w4], B=[w1,w2,w3] → [w1,w2,w3,w4].
    for (let i = Math.min(A.length, B.length) - 1; i >= 1; i--) {
      let ok = true;
      for (let j = 0; j < i; j++) {
        if (A[j].word !== B[B.length - i + j].word) { ok = false; break; }
      }
      if (ok) {
        const f = copie(B.slice(0, B.length - i)).concat(A);
        return f.length > Math.max(A.length, B.length) ? f : null;
      }
    }
    return null;
  }
  // CAPTURE PAR DÉFILEMENT (constat « quand je clique sur Comparer
  // l'adversaire, il compare toujours rien ») : sur l'écran de fin, les
  // grilles du récap (les nôtres en haut, celles de l'adversaire en bas) ne
  // deviennent lisibles qu'en entrant dans le viewport — la lecture plein
  // document ne voit rien tant que PERSONNE n'a défilé (rendu paresseux du
  // récap classé). On défile donc nous-mêmes par paliers (fenêtre
  // principale + conteneurs internes défilables), on lit à chaque palier
  // (fusion des lectures partielles via fusionnerAdv), puis on restaure la
  // position d'origine. Marche aussi quand l'utilisateur a déjà scrollé :
  // on repart de sa position et on la remet telle quelle.
  async function capterAdvParDefilement(p) {
    const cibles = [];
    try {
      const fen = document.scrollingElement || document.documentElement;
      if (fen && fen.scrollHeight > fen.clientHeight + 120) {
        cibles.push({ el: fen, fenetre: true });
      }
      const internes = [...document.querySelectorAll('div, main, section')]
        .filter(el => {
          if (estNoeudTR(el)) return false;
          try {
            if (!el.scrollHeight || !el.clientHeight || el.scrollHeight - el.clientHeight <= 120) return false;
            let ov = '';
            try { ov = getComputedStyle(el).overflowY || ''; } catch (e2) { ov = (el.style && el.style.overflowY) || ''; }
            return /^(auto|scroll|overlay)$/i.test(ov);
          } catch (e2) { return false; }
        });
      for (const el of internes.slice(0, 4)) cibles.push({ el, fenetre: false });
    } catch (e) { return; }
    if (!cibles.length) return;
    const sauves = [];
    for (const c of cibles) {
      try { sauves.push({ c, pos: c.fenetre ? (window.scrollY || 0) : c.el.scrollTop }); } catch (e) {}
    }
    for (const c of cibles) {
      let haut = 0, pas = 300, max = 0;
      try {
        haut = c.fenetre ? (window.scrollY || 0) : c.el.scrollTop;
        pas = Math.max(220, Math.round((c.fenetre ? (window.innerHeight || 800) : c.el.clientHeight) * 0.7));
        max = Math.max(0, c.el.scrollHeight - (c.fenetre ? (window.innerHeight || 800) : c.el.clientHeight));
      } catch (e) { continue; }
      for (let y = haut, n = 0; n < 14; n++, y += pas) {
        try { if (c.fenetre) window.scrollTo(0, y); else c.el.scrollTop = Math.min(y, max); } catch (e) { break; }
        await new Promise(r => setTimeout(r, 220));
        const avant = p.adv ? p.adv.map(a => ({ word: a.word, result: a.result })) : null;
        lireAdvDirect(p);
        if (p.adv && avant) {
          const f = fusionnerAdv(avant, p.adv);
          if (f && f.length > p.adv.length) p.adv = f;
        }
        if (advComplet(p)) break;
        let pos = 0;
        try { pos = c.fenetre ? (window.scrollY || 0) : c.el.scrollTop; } catch (e) { break; }
        if (pos >= max - 4) break;
      }
      try { if (c.fenetre) window.scrollTo(0, haut); else c.el.scrollTop = haut; } catch (e) {}
      if (advComplet(p)) break;
    }
    for (const { c, pos } of sauves) {
      try { if (c.fenetre) window.scrollTo(0, pos); else c.el.scrollTop = pos; } catch (e) {}
    }
  }

  // force=true (bouton « Comparer l'adversaire ») : on relance l'extraction
  // MÊME si p.adv existe et paraît complet — l'utilisateur sait parfois mieux
  // (lecture partielle passée inaperçue, changement de vue…). La fusion ne
  // remplace jamais par plus court : relancer est sans risque.
  async function extraireAdversaire(p, force) {
    // Lecture directe d'abord — elle n'écrase jamais p.adv par plus court.
    // On ne BAILLE plus sur p.adv existant : une lecture partielle antérieure
    // (grille défilée) ne doit pas geler l'extraction — on tente de la
    // compléter tant qu'elle ne paraît pas entière (advComplet).
    lireAdvDirect(p);
    if (!force && advComplet(p)) return p.adv;
    // PAUSE ANTI-LECTURE armée DÈS L'ENTRÉE : le défilement par paliers
    // AWAIT entre chaque palier — sans le drapeau, les polls intercalés
    // reliraient le récap de fin dans le tampon de manche (fantômes).
    extractionAdv = true;
    advAfficheJusqua = Date.now() + 6000;
    try {
      if (!advComplet(p)) {
        try { await capterAdvParDefilement(p); } catch (e) {}
      }
    } finally {
      extractionAdv = false;
    }
    if (!force && advComplet(p)) return p.adv;
    const boutons = [];
    try {
      for (const el of document.querySelectorAll('button, [role="button"], [role="tab"], [class*="btn"], [class*="tab"], a')) {
        const t = ((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '') + ' '
          + (el.getAttribute('title') || '')).trim();
        if (t && t.length < 60
          && /adversaire|advers|opponent|son plateau|sa grille|son parcours/i.test(t)) boutons.push(el);
      }
    } catch (e) { return p.adv; }
    if (!boutons.length) return p.adv;
    extractionAdv = true;
    try {
      for (const el of boutons.slice(0, 4)) {
        let bascule = false;
        try { el.click(); bascule = true; } catch (e) { continue; }
        try {
          // Le panneau adverse peut s'animer AVANT d'afficher toutes ses
          // lignes : on relit plusieurs fois et on FUSIONNE les lectures
          // partielles au lieu de retourner dès la première lecture réussie
          // (qui pouvait ne porter que les 2 dernières lignes d'une grille
          // défilée).
          for (let t = 0; t < 5; t++) {
            await new Promise(r => setTimeout(r, 300));
            const avant = p.adv ? p.adv.map(a => ({ word: a.word, result: a.result })) : null;
            const adv = lireAdvDirect(p);
            if (p.adv && avant) {
              const f = fusionnerAdv(avant, p.adv);
              if (f && f.length > p.adv.length) {
                p.adv = f;
                log(`🧩 Lectures adverses partielles fusionnées : ${p.adv.map(a => a.word).join(' · ')}`);
              }
            }
            if (adv && advComplet(p)) break;
          }
        } finally {
          // RECLIC systématique vers la vue du joueur, MÊME si la lecture a
          // échoué — sans lui, l'écran restait sur l'adversaire (demande
          // utilisateur explicite : « cliquer automatiquement sur
          // l'adversaire, puis recliquer sur nous »).
          if (bascule) { try { el.click(); } catch (e) {} }
        }
        if (!force && advComplet(p)) return p.adv;
      }
      return p.adv;
    } finally {
      extractionAdv = false;
    }
  }

  // ANALYSE COMPARATIVE À LA DEMANDE (bouton « Comparer l'adversaire ») : au
  // lieu de deviner QUAND extraire le plateau adverse (heuristique fragile :
  // l'écran de fin bouge, l'utilisateur switch manuellement, le panneau se
  // refermait…), l'utilisateur clique QUAND IL VEUT — en général une fois le
  // duel fini, pendant que l'écran de résultat affiche encore les grilles.
  // Le clic arme la pause anti-lecture (extractionAdv), force l'extraction
  // (fusion sans écrasement), puis ouvre/rafraîchit le panneau express avec
  // la comparaison. Le jeu de base (solo) reste inchangé.
  async function analyserComparative() {
    const p = partieFinie;
    if (!p || extractionAdv) return null;
    log('⚔ Analyse comparative : extraction du parcours de l\'adversaire…');
    const tgl = document.getElementById('ts-mini-toggle') || document.getElementById('ts-compar-toggle');
    const setTgl = (t) => { if (tgl) { const s = tgl.querySelector('span'); if (s) s.textContent = t; } };
    setTgl('Extraction…');
    let adv = null;
    try {
      adv = await extraireAdversaire(p, true);
    } finally {
      setTgl('Adversaire');
      majTogglesCompar();
      mettreAJourLanceur(true);
    }
    if (!adv || !adv.length) {
      advAfficheJusqua = Date.now() + 20000;
      let diag = '';
      try {
        const nCC = document.querySelectorAll('.cell-content').length;
        diag = ` · .cell-content=${nCC}`;
      } catch (e) {}
      log(`⚔ Aucun parcours adverse extrait${diag} — fenêtre sonde armée 20 s : fais défiler le récap, la capture se fera en direct`);
      // tusmo.xyz/ranked : l'écran de fin classé n'expose AUCUN onglet
      // adversaire (sonde : TUSMO, ?, 🙂+, 0 LP, 25, Rejouer, Revanche,
      // scores… seulement) — l'extraction ne peut rien donner. On le dit
      // au lieu de laisser croire que le bouton « ne fait rien ».
      log('⚔ Aucun parcours adverse accessible sur cet écran de fin (aucun onglet/bouton adversaire trouvé) — la comparaison restera vide');
      // BETA diagnostic : cribler l'écran ICI — c'est exactement le moment
      // où le récap est affiché et où la lecture échoue (.cell-content=0
      // constaté sur tusmo.xyz/ranked alors que les tuiles SONT visibles).
      criblageConsole("après clic « Comparer l'adversaire » (extraction vide)");
      if (tgl) {
        setTgl('Scrolle le récap…');
        setTimeout(() => { try { setTgl('Adversaire'); } catch (e) {} }, 4000);
      }
    }
    // Parcours adverse récupéré : les analyses en cache n'ont PAS le rang
    // adverse (calculé seulement quand partie.adv existe) → on invalide le
    // cache et on rafraîchit la revue ouverte.
    if (adv && adv.length) {
      p.analyses.clear();
      if (overlayOuvert) rendreTout();
    }
    // On montre le résultat TOUT DE SUITE : le panneau express s'ouvre (ou se
    // rafraîchit s'il était déjà ouvert) avec la comparaison à jour.
    if (!overlayOuvert) {
      if (miniOuvert && miniEl) rendreMini(++miniToken);
      else basculerMini();
    }
    return adv;
  }

  function readGrid() {
    const cells = collectCells();
    if (!cells.length) return null;
    const boards = buildBoards(cells);
    if (!boards.length) return null;
    const lu = lireGrilleDuel(boards);
    if (!lu) return null;
    return { k: lu.k, startLetter: lu.startLetter, attempts: lu.attempts, activeLine: lu.activeLine };
  }

  // ==================== DÉTECTION DE FIN DE MANCHE ====================
  function surveiller() {
    assurerCSS();
    creerLanceur();
    if (liveOuvert) { try { majLive(); } catch (e) {} }
    // SUGGESTOR : le pipeline post-game (tampon de manche, revues, duel,
    // écrans de fin) est neutralisé — ce script ne fait que suggérer
    // PENDANT la partie ; la revue reste le travail du reviewer.
    return;
    if (overlayOuvert) return;
    // Extraction des essais adverses en cours (clics sur l'écran de fin) ou
    // écran encore basculé sur le plateau adverse : ces lectures ne doivent
    // ni nourrir le tampon ni relancer une finalisation. Une vraie nouvelle
    // manche commence après (clé différente ou saisie visible).
    if (extractionAdv) return;
    if (Date.now() < advAfficheJusqua) {
      // SONDE POST-CLIC (constat « Comparer l'adversaire ne compare rien ») :
      // pendant la fenêtre d'extraction, toute grille visible qui n'est PAS
      // celle du joueur nourrit p.adv — l'utilisateur fait défiler le récap
      // (les grilles adverses n'apparaissent qu'une fois visibles), la
      // capture se complète en direct, sans toucher au tampon de manche.
      try {
        const pf = partieFinie;
        if (pf && pf.duel && !advComplet(pf)) {
          const avant = pf.adv ? pf.adv.length : 0;
          lireAdvDirect(pf);
          if (pf.adv && pf.adv.length > avant) {
            log(`⚔ Parcours adverse complété en direct : ${pf.adv.map(a => a.word).join(' · ')}`);
            if (miniOuvert && miniEl) { try { rendreMini(++miniToken); } catch (e) {} }
            mettreAJourLanceur(true);
          }
        }
      } catch (e) {}
      return;
    }
    let lu;
    try {
      const cells = collectCells();
      if (!cells.length) {
        pollsMorts++;
        if (pollsMorts === 4 || (pollsMorts > 4 && pollsMorts % 20 === 0)) {
          try {
            const nCC = document.querySelectorAll('.cell-content').length;
            const nBR = document.querySelectorAll('.board-row').length;
            const nRB = document.querySelectorAll('.recap__board').length;
            const nCell = document.querySelectorAll('.cell').length;
            const nBtn = document.querySelectorAll('button, [role="button"], a').length;
            console.warn('[TS-SONDE] aucune cellule lue (' + pollsMorts + ' polls) — .cell-content=' + nCC
              + ' · .board-row=' + nBR + ' · .recap__board=' + nRB + ' · .cell=' + nCell
              + ' · boutons=' + nBtn + ' · url=' + location.pathname);
          } catch (e) {}
        }
      } else {
        if (pollsMorts) {
          console.warn('[TS-SONDE] cellules de nouveau lues après ' + pollsMorts + ' poll(s) mort(s)');
          pollsMorts = 0;
        }
        // HEARTBEAT (bug « Et plus rien » v0.6.25 : capture morte silencieuse
        // car les 5 tuiles du logo masquaient le diagnostic dead-polls) — un
        // battement périodique prouve que la boucle tourne et dit CE qu'elle
        // lit : toute interruption future sera visible en console.
        if ((++pollsVivants) % 40 === 0) {
          try {
            console.warn('[TS-SONDE] capture vivante (poll ' + pollsVivants + ') — cellules=' + cells.length
              + ' · tampon=' + (mancheBuf && mancheBuf.attempts.length ? mancheBuf.attempts.length : 0)
              + ' · revues=' + revues.length + ' · url=' + location.pathname);
          } catch (e) {}
        }
      }
      lu = cells.length ? lireGrilleDuel(buildBoards(cells)) : null;
    } catch (e) { return; }
    // Tampon de manche : les essais sont capturés PENDANT le jeu, quand le
    // plateau du joueur est sans ambiguïté. En duel, à la fin, la vue change
    // (écran de résultat) et le plateau peut disparaître ou être remplacé —
    // le tampon garantit qu'on n'a pas perdu la partie jouée.
    if (lu && lu.startLetter && lu.attempts.length) {
      const cleLu = lu.k + lu.startLetter;
      if (!mancheBuf || mancheBuf.cle !== cleLu) {
        // PAS de fermerMini() ici non plus : après finalisation mancheBuf
        // est null, et le switch manuel de l'utilisateur vers la vue
        // adversaire (même clé k+lettre en duel) recrée un tampon — fermer
        // le panneau à ce moment fermait l'express PENDANT la lecture des
        // mots adverses (« le panneau se ferme tout seul dès qu'il lit les
        // mots de l'adversaire »). Le panneau ne se ferme plus que sur
        // action de l'utilisateur ; il est rafraîchi à chaque finalisation.
        mancheBuf = { cle: cleLu, k: lu.k, lettre: lu.startLetter, attempts: [] };
      }
      // Résistance aux lectures éphémères du MAUVAIS plateau (duel : entre
      // deux saisies aucune ligne active n'existe et le plateau adverse peut
      // être lu à la place) : une lecture qui contredit le tampon n'est JAMAIS
      // absorbée — le tampon du joueur est conservé tel quel. EXCEPTION : un
      // tampon qui reproduit le PRÉFIXE de la revue DÉJÀ finalisée (même clé,
      // mots ET couleurs) appartient à la manche PRÉCÉDENTE encore à l'écran
      // (écran de fin) — une lecture qui le contredit est donc le début d'une
      // NOUVELLE manche à clé identique (collision k+lettre fréquente en
      // duel) : on jette ce tampon périmé au lieu de bloquer la nouvelle
      // manche à jamais derrière le doublon. Le tampon d'une manche EN COURS
      // ne peut pas être ce préfixe, il reste donc intouchable.
      let coherent = lu.attempts.length >= mancheBuf.attempts.length;
      for (let i = 0; coherent && i < mancheBuf.attempts.length; i++) {
        if (mancheBuf.attempts[i].word !== lu.attempts[i].word
          || mancheBuf.attempts[i].result.join(',') !== lu.attempts[i].result.join(',')) coherent = false;
      }
      if (!coherent) {
        // Relecture partielle de la MÊME manche (grille DÉFILÉE : préfixe ou
        // segment terminal du tampon, mots ET couleurs) : ni tampon périmé ni
        // changement de vue — le tampon complet reste la référence (sans ce
        // filet, la branche « vue changée » jetait le tampon et la manche se
        // finalisait AMPUTÉE des essais défilés : le « 3e mot manqué »).
        const memeManche = aligneFin(lu.attempts, mancheBuf.attempts, true) >= 0
          || (lu.attempts.length <= mancheBuf.attempts.length
            && lu.attempts.every((a, i) => a.word === mancheBuf.attempts[i].word
              && a.result.length === mancheBuf.attempts[i].result.length
              && a.result.every((s, j) => s === mancheBuf.attempts[i].result[j])));
        const rp = revues.length ? revues[0] : null;
        // Périmé (JOUEUR) = préfixe EXACT de la revue déjà finalisée, OU
        // segment TERMINAL de celle-ci (écran de fin avec grille défilée : le
        // tampon reconstruit depuis la fin n'est plus un préfixe — sans ce
        // test il resterait collé et bloquerait la manche suivante à clé
        // identique).
        const perimeJoueur = !!rp && rp.k === lu.k && rp.lettre === lu.startLetter
          && ((rp.attempts.length >= mancheBuf.attempts.length
            && mancheBuf.attempts.every((a, i) =>
              a.word === rp.attempts[i].word
              && a.result.length === rp.attempts[i].result.length
              && a.result.every((s, j) => s === rp.attempts[i].result[j])))
            || aligneFin(mancheBuf.attempts, rp.attempts, true) >= 0);
        // Périmé (ADVERSAIRE) = le tampon est le plateau adverse de la manche
        // précédente relu après finalisation (même clé k+lettre : les deux
        // joueurs cherchent le même mot) → revue fantôme « premier mot
        // inventé » + ligne verte adverse prise pour la victoire du joueur.
        const perimeAdv = !!rp && rp.k === lu.k && rp.lettre === lu.startLetter
          && relit(mancheBuf.attempts, rp.adv);
        // Sans données adverses extraites : une ligne TOUTE VERTE égale à la
        // solution d'une manche PERDUE ne peut pas appartenir au joueur —
        // c'est la ligne gagnante adverse restée à l'écran.
        const derBuf = mancheBuf.attempts.length ? mancheBuf.attempts[mancheBuf.attempts.length - 1] : null;
        const perimeVerte = !!rp && rp.k === lu.k && rp.lettre === lu.startLetter
          && !rp.trouve && !mancheBuf.adv
          && !!derBuf && derBuf.result.length && derBuf.result.every(s => s === 1)
          && derBuf.word === rp.solution;
        if (memeManche) {
          // rien : le tampon complet reste la référence de la manche
        } else if (perimeJoueur || perimeAdv || perimeVerte) {
          mancheBuf.attempts = [];
          mancheBuf.adv = null;
          // PAS de fermerMini() ici : ce tampon jeté correspond souvent à la
          // relecture de l'écran de fin / du plateau adverse APRÈS
          // finalisation (switch manuel de l'utilisateur) — fermer le panneau
          // express à ce moment était le bug « le panneau se ferme tout seul
          // dès qu'il lit les mots de l'adversaire ». La revue affichée reste
          // valide, on la laisse à l'écran.
          // Le tampon jeté, la lecture COURANTE (lu) peut être le plateau
          // ADVERSE de la manche précédente : finaliser sur elle dès CE poll
          // fabrique une revue fantôme (« premier mot inventé », mot gagnant
          // adverse attribué au joueur). On attend le poll suivant — la
          // nouvelle manche se reconstruira depuis une lecture fraîche.
          return;
        } else if (finEnAttente && mancheBuf
          && finEnAttente.sig === cleLu + '|' + mancheBuf.attempts.map(a => a.word).join(',')) {
          // La fin de CETTE manche a déjà été vue (porte des deux polls armée
          // pour exactement ce tampon) et la vue a changé depuis : la lecture
          // contradictoire appartient à une AUTRE partie — le tampon est mort,
          // on le jette au lieu de le laisser contaminer la finalisation
          // suivante (reconstitution de victoire comprise).
          mancheBuf = null;
          // PAS de fermerMini() ici non plus : même cause — ce jet suit une
          // relecture de fin de manche déjà finalisée, pas une action de
          // l'utilisateur. Le panneau ouvert doit rester ouvert.
          // Même prudence : la lecture courante appartient à une AUTRE
          // partie, on ne finalise pas dessus dès ce poll.
          return;
        }
      }
      if (coherent) {
        // Drapeau duel PERSISTANT : à l'écran de fin les plateaux disparaissent
        // (lu.adversaire null, advAttempts vide) et l'ancien test enDuel
        // retombait sur la détection générique, empoisonnable par la
        // discussion. Une seule lecture duel pendant la manche suffit à
        // verrouiller le mode pour toute la finalisation.
        if (lu.adversaire || (lu.advAttempts && lu.advAttempts.length) || estDuelPage()) mancheBuf.duel = true;
        // Drapeau « manche jouée en direct » : le tampon a GROW au fil des
        // polls (essais absorbés progressivement) — c'est la preuve que la
        // source est le vrai plateau du joueur, pas une relecture fantôme
        // d'un vieil écran recréant un tampon d'un seul coup.
        if (mancheBuf.attempts.length > 0 && lu.attempts.length > mancheBuf.attempts.length) {
          mancheBuf.live = true;
        }
        mancheBuf.attempts = lu.attempts.map(a => ({ word: a.word, result: a.result }));
        if (lu.advAttempts && lu.advAttempts.length) {
          mancheBuf.adv = lu.advAttempts.map(a => ({ word: a.word, result: a.result }));
        }
      }
    }
    const buf = (mancheBuf && mancheBuf.attempts.length) ? mancheBuf : null;
    let source = buf ? buf : (lu && lu.attempts.length ? lu : null);
    if (!source) return;
    const cle = source.k + source.lettre;
    if (cle !== derniereCle || source.attempts.length < dernierNbEssais) {
      derniereCle = cle;
      dernierNbEssais = source.attempts.length;
      return;
    }
    dernierNbEssais = source.attempts.length;
    let derniere = source.attempts[source.attempts.length - 1];
    // Fin de manche : en duel le joueur peut PERDRE (adversaire plus rapide,
    // 6 essais épuisés, temps écoulé) — la dernière ligne n'est alors pas
    // toute verte et la solution se trouve ailleurs : ligne verte du plateau
    // adverse (preuve que la manche est finie, il a trouvé le mot), ligne
    // verte sur n'importe quel plateau du récap, ou révélation dans la page.
    let solution = null;
    let parAdversaire = false;
    if (derniere.result.every(r => r === 1)) solution = derniere.word;
    // CONTRADICTION « ligne verte » vs révélation « Le mot était X » (constat
    // sonde « fourneaux » : duel 9 lettres, l'écran de fin donnait la
    // dernière ligne jouée en VERT alors que le joueur n'avait PAS trouvé —
    // artefact de rendu du récap — et la page révélait le VRAI mot). La
    // révélation explicite d'un mot DIFFÉRENT de la ligne verte l'emporte :
    // la ligne verte est un artefact, le joueur n'a pas trouvé, la manche
    // est PERDUE (l'adversaire a trouvé avant). Sur un GAIN, la révélation
    // et la ligne verte portent le MÊME mot — aucune contradiction, aucun
    // changement.
    if (solution) {
      const rev = motRevelePage();
      if (rev && rev !== normaliserMot(solution)) {
        solution = rev;
        parAdversaire = true;
        log(`⚠️ Ligne « verte » « ${derniere.word} » contredite par la révélation « le mot était ${rev} » — artefact de l'écran de fin, manche perdue`);
      }
    }
    if (!solution && lu && lu.adversaire) {
      solution = motVertAdversaire(lu.adversaire, source.k, source.lettre);
      parAdversaire = !!solution;
    }
    const saisieEnCours = lu ? lu.activeLine : '';
    if (!solution && !saisieEnCours) {
      const mq = motVertQuelconque(source.k, source.lettre, source.attempts.map(a => a.word));
      if (mq) { solution = mq.mot; parAdversaire = mq.adverse; }
      if (!solution) solution = trouverSolutionDOM(source.k, source.lettre);
      // Victoire sans AUCUNE piste lisible : l'écran de fin affiche pourtant
      // la solution, hors des tournures « le mot était… » — dernier filet.
      if (!solution && detecterVictoire()) solution = trouverSolutionLarge(source.k, source.lettre);
      // Victoire ENCORE sans solution : l'onglet final montre le plateau du
      // joueur ENTIer (toutes ses lignes validées, couleurs comprises). Le
      // plateau qui prolonge le tampon sans le contredire est le sien — sa
      // dernière ligne gagnante (tout vert) PORTE la solution.
      if (!solution && buf && detecterVictoire()) {
        const complet = completerTampon(source.k, source.lettre, source.attempts, null);
        if (complet && complet.attempts.length > source.attempts.length) {
          const dC = complet.attempts[complet.attempts.length - 1];
          if (dC.result.every(r => r === 1)) solution = dC.word;
        }
      }
    }
    if (!solution) return;
    // Fin de duel instantanée : le dernier essai validé n'a peut-être jamais
    // été vu par le polling — l'écran de fin le porte, on complète le tampon.
    if (buf && derniere.word !== solution) {
      const complet = completerTampon(source.k, source.lettre, source.attempts, solution);
      if (complet) {
        mancheBuf.attempts = complet.attempts.map(a => ({ word: a.word, result: a.result }));
        source = mancheBuf;
        derniere = source.attempts[source.attempts.length - 1];
        log(`🧩 Dernier essai récupéré depuis l'écran de fin : « ${derniere.word} » (${source.attempts.length} essai(s))`);
      }
    }
    // VICTOIRE jamais vue par le polling : la vue bascule sur l'écran de fin
    // DÈS le dernier mot posé (aucun poll ne voit la ligne verte) et le récap
    // n'est pas toujours relisible par la lecture de grilles. Or une VICTOIRE
    // implique que le dernier mot ACCEPTÉ du joueur ÉTAIT la solution — on le
    // reconstitue comme essai final tout vert (résultat certain, pas une
    // supposition) : la revue garde son vrai nombre de coups et le statut
    // « trouvé » au lieu de finir amputée et notée « raté ». Jamais si la
    // solution vient d'une ligne verte ADVERSE (le joueur a perdu) ni si le
    // plateau est déjà plein (6 essais vus, aucun vert = défaite certaine).
    // En DUEL, l'écran de fin n'écrit presque jamais « victoire » en clair
    // (bannière en image) et la discussion peut contenir « bravo »/
    // « bien joué » qui empoisonnent la détection générique : fabriquer un
    // essai tout vert sur une DÉFAITE est le bug observé (« il a inventé un
    // mot »). On exige donc, en duel, une victoire EXPLICITE ; en solo
    // (pas de discussion), la détection générique reste valable.
    // VERDICT PAR SCORES : « PSEUDO - X/6 » de l'écran de fin — utile en
    // DÉPIT de tout (« Le mot était… » s'affiche AUSSI sur les gains, et
    // defaite:true + victoireFaible:true ont été observés SIMULTANÉMENT sur
    // une manche gagnée : bannière/LP/discussion empoisonnent les regex).
    // ⚠️ LIMITE DÉCISIVE (constat utilisateur sur la manche « fourneaux ») :
    // un score « X/6 » compte les mots JOUÉS, pas une victoire — 2 mots
    // joués et PERDUS donnent « 2/6 », face à « 4/6 » adverse qui GAGNE.
    // Les scores ne sont donc consultés QUE si le duel est CONFIRMÉ par des
    // lectures adverses en direct (enDuel) : sans elles, on retombe sur les
    // signaux texte/ligne verte + la contradiction verte/révélation (plus
    // haut), qui a sauvé la manche « fourneaux ». Et même en duel confirmé,
    // un verdict favorable par scores ne crée pas de victoire ex nihilo :
    // il n'autorise la reconstitution du dernier mot que faute de mieux
    // (grille illisible), jamais contre une ligne verte adverse lisible.
    const enDuel = !!(lu && lu.adversaire) || !!(mancheBuf && (mancheBuf.adv || mancheBuf.duel))
      || estDuelPage();
    const vScore = enDuel
      ? verdictScores(source.attempts.length, mancheBuf && mancheBuf.adv ? mancheBuf.adv.length : 0)
      : { gagne: null, joueur: null, adv: null, lignes: [] };
    // Ligne TOUTE VERTE terminale sur un plateau adverse lisible → le joueur
    // a perdu, même si une révélation « le mot était… » est présente (elle
    // s'affiche aussi sur les gains). AUCUNE verte adverse lisible (0) → le
    // trouvreur ne peut être que le joueur. Indéterminé (-1) → prudence.
    let advEtat = parAdversaire ? 1 : -1;
    if (enDuel && advEtat < 0) {
      try { advEtat = advVertPresent(source.k, source.lettre, source.attempts); } catch (e) { advEtat = -1; }
    }
    // VETO explicite : la page annonce la victoire DE L'ADVERSAIRE (ou qu'il
    // a trouvé avant) — aucun signal ne peut la contredire, même une absence
    // de ligne verte adverse (le récap ne montre pas toujours sa ligne
    // gagnante en vert).
    let victoireAdverseAnnoncee = false;
    try {
      victoireAdverseAnnoncee = /(victoire|manche)\s+(?:de|du|des|pour)\s+[^.!?\n]{0,30}(adversaire|adverse|opposant)|(adversaire|adverse|opposant)[^.!?\n]{0,30}\b(?:a|est)\b[^.!?\n]{0,20}(gagn|victoire|rapide)|adversaire[^.!?\n]{0,20}(?:a\s+)?trouv/i.test(document.body.innerText || '');
    } catch (e) {}
    let preuveVictoire = detecterVictoire();
    if (enDuel) {
      try { preuveVictoire = victoireExpliciteDuel(); } catch (e) { preuveVictoire = false; }
      // Le critère par scores n'exige plus gagne === true : un mot soumis
      // non pollé (score joueur = tampon + 1, exactement) signifie que la
      // manche s'est terminée SUR la soumission du joueur — c'est elle qui a
      // basculé l'écran vers le récap (si l'adversaire avait terminé, le
      // plateau du joueur serait resté visible et complet). Le verdict
      // gagné/perdu reste indépendant (« trouvé ≠ gagné »).
      // LIMITE « punie » (constat : poule, puree, puise joués, PERDU, scores
      // 3/6 vs 3/6, tampon 2) : un mot non pollé n'est pas forcément la
      // solution — l'adversaire peut terminer PENDANT la soumission. Mais
      // ses scores ÉGAUX se dédupliquent en une seule ligne → lignes.length
      // !== 2 → aucune attribution → le bras ne peut pas tirer : la dédupli-
      // cation protège déjà. Un veto par texte de défaite est IMPOSSIBLE :
      // des gains réels affichent « plus lent… TU as trouvé ! » sans aucun
      // mot de victoire (harnais Cas B) — seul le scénario théorique
      // « scores distincts + défaite texte + mot non pollé non-solution »
      // reste à risque ; le bloc « trouvé ≠ gagné » corrige alors au moins
      // le statut en PERDU.
      if (!preuveVictoire && !victoireAdverseAnnoncee
        && (advEtat === 0 || (vScore.joueur != null
          && vScore.joueur === source.attempts.length + 1 && advEtat !== 1))) {
        // Manche finie SANS aucune ligne verte adverse lisible et SANS
        // verdict de scores défavorable : le dernier essai du joueur (jamais
        // vu par le polling — la vue bascule sur l'écran de fin dès le mot
        // gagnant posé) ÉTAIT la solution. On autorise la reconstitution
        // même si la page dit aussi « défaite/perdu » ailleurs (coexistence
        // observée sur un GAIN). Le critère par scores n'est atteint qu'en
        // duel CONFIRMÉ (enDuel) — voir la limite « X/6 = mots joués » plus
        // haut : sans lectures adverses en direct, jamais. ET il exige un
        // mot INVISIBLE à reconstituer : si le score « TOI » ÉGALISE la
        // longueur du tampon, TOUS les mots joués sont déjà vus et aucun
        // n'est vert → le joueur n'a PAS trouvé (constat « declinees » :
        // tampon [derations, deneigees] + score TOI 2/6 face à 3/6 adverse
        // gagnant — l'ancien critère « 2 < 3 » fabriquait un « declinees »
        // tout vert sur une DÉFAITE). S'il est STRICTEMENT supérieur, un
        // dernier mot non vu par le polling existe bien (constat
        // « migrateur » : tampon 2, score TOI 3 → reconstitution légitime).
        preuveVictoire = true;
        log('🎯 Fin de manche sans ligne verte adverse : le dernier mot du joueur était la solution (reconstitution autorisée)'
          + (vScore.lignes.length ? ` — scores: ${JSON.stringify(vScore.lignes)}` : ''));
      }
    }
    if (!parAdversaire && source.attempts.length < MAX_ATTEMPTS
      && !derniere.result.every(r => r === 1) && derniere.word !== solution
      && preuveVictoire) {
      source.attempts.push({ word: solution, result: Array(source.k).fill(1) });
      derniere = source.attempts[source.attempts.length - 1];
      log(`🎯 Victoire détectée : dernier mot « ${derniere.word} » reconstitué (tout vert)`);
    }
    // COHÉRENCE SCORES ↔ TAMPON (constat « valdingue » du classé tusmo.xyz) :
    // le joueur gagne en 3 coups (velocites, vassalite, vallonnes), switch sur
    // le plateau adverse en fin de match, et le lecteur y lit les DERNIERS
    // mots adverse + la ligne verte de RÉVÉLATION de la solution (même
    // artefact que « fourneaux ») → le tampon [valdingue, vallonnes] passe
    // pour une manche du joueur et ÉCRASE la revue complète (« il m'a retiré
    // un mot »). Le garde-fantôme ne l'attrape pas : un seul mot commun
    // (recouvrement ≥ 2 exigé) et la revue antérieure était GAGNÉE. Or les
    // scores « · 3/6 / · 5/6 » (mots JOUÉS, cf. « fourneaux ») ne contiennent
    // AUCUNE valeur égale à la longueur du tampon : un plateau terminé par
    // une ligne verte et dont la longueur ne correspond à AUCUN score ne
    // peut pas être celui du joueur — une vraie fin de manche verte a
    // toujours score = nombre de mots joués (reconstitution « migrateur »
    // comprise : le boost aligne déjà le tampon sur le score avant ce test).
    // On ignore cet écran SANS toucher à la revue enregistrée ; si le joueur
    // revient sur son plateau, la relecture légitime se finalisera
    // normalement (scores cohérents cette fois).
    if (enDuel && vScore.lignes.length === 2
      && derniere.result.length && derniere.result.every(r => r === 1)
      && !vScore.lignes.includes(source.attempts.length)) {
      log(`⚔ Scores ${JSON.stringify(vScore.lignes)} incompatibles avec le plateau lu (${source.attempts.length} mot(s), fin verte) : plateau adverse relu au switch de fin de match — écran ignoré, revue conservée`);
      mancheBuf = null;
      return;
    }
    // Fin SANS ligne verte chez le joueur (manche perdue : ligne verte de
    // l'adversaire, révélation DOM, récap…) : la preuve n'est pas sur le
    // plateau du joueur, une lecture éphémère peut donc faire passer la
    // manche pour finie ALORS QU'ELLE SE JOUE ENCORE. On ne finalise que si
    // le MÊME état de fin (mêmes essais + même solution) est revu au passage
    // suivant ; une manche GAGNÉE (ligne verte du joueur) reste instantanée.
    if (!derniere.result.every(r => r === 1)) {
      const sigFin = cle + '|' + source.attempts.map(a => a.word).join(',');
      if (finEnAttente && finEnAttente.sig === sigFin && finEnAttente.sol === solution) {
        finEnAttente = null;
      } else {
        finEnAttente = { sig: sigFin, sol: solution };
        return;
      }
    }
    // Normalisation AVANT finalisation : « basse-cour » devient « bassescour »
    // (la grille n'a que des lettres) — tous les calculs en dépendent.
    solution = normaliserMot(solution);
    for (const a of source.attempts) a.word = normaliserMot(a.word);
    derniere = source.attempts[source.attempts.length - 1];
    const signature = cle + '|' + source.attempts.map(a => a.word).join(',');
    // Relecture de l'écran de fin : la grille défilée peut produire un
    // SEGMENT TERMINAL des essais déjà enregistrés (même clé, même solution)
    // — ce n'est pas une nouvelle manche, on n'écrase pas la revue complète
    // par la version amputée.
    const rp0 = revues.length ? revues[0] : null;
    if (rp0 && rp0.k === source.k && rp0.lettre === source.lettre && rp0.solution === solution
      && (rp0.signature === signature
        || aligneFin(source.attempts.map(a => ({ word: a.word, result: a.result })), rp0.attempts, true) >= 0)) {
      return;
    }
    // REVUE FANTÔME (le « premier mot inventé » + « mot gagnant ajouté alors
    // que j'ai perdu » + « ça load certains mots de l'adversaire et pas les
    // miens ») : la source est le PLATEAU (joueur OU adverse) d'une manche
    // DÉJÀ finalisée relu après coup — même clé (en duel, les deux joueurs
    // cherchent le même mot). On balaie TOUTES les revues récentes, pas
    // seulement la dernière : une nouvelle manche peut se finaliser pendant
    // que l'écran montre encore le plateau adverse d'une manche antérieure
    // (switch manuel de l'utilisateur en fin de match) — le garde restreint
    // à revues[0] laissait alors passer une revue fantôme complète.
    const mancheVivante = !!(buf && buf === source && buf.live);
    for (const rp of revues) {
      if (rp.k !== source.k || rp.lettre !== source.lettre) continue;
      const relitJoueur = relitLarge(source.attempts, rp.attempts);
      // Condition « verte == solution d'une manche perdue sans adv extraite »
      // : elle n'a de sens que pour une relecture d'un vieil écran — si le
      // tampon a grandi EN DIRECT pendant cette manche (mancheVivante), la
      // source est le vrai plateau du joueur et une victoire légitime avec le
      // même mot qu'une manche perdue antérieure ne doit PAS être bloquée.
      const fantome = relitLarge(source.attempts, rp.adv)
        || relitJoueur
        || (!mancheVivante && !rp.trouve && !rp.adv
          && derniere.result.length && derniere.result.every(r => r === 1)
          && derniere.word === rp.solution);
      if (fantome) {
        // Libellé clarifié : ce cas couvre la relecture NORMALE de l'écran
        // de fin (ou du plateau adverse au switch manuel) après
        // finalisation — comportement attendu, pas une anomalie.
        log('👻 Fin de manche déjà enregistrée — relecture de l\'écran de fin ignorée, revue conservée telle quelle');
        mancheBuf = null;
        return;
      }
    }
    // « TROUVÉ » ≠ « GAGNÉ » : en duel, le joueur peut poser la solution
    // APRÈS que l'adversaire l'a trouvée (plus vite, ou en moins de coups) —
    // sa dernière ligne est verte mais la page annonce « DÉFAITE »/« Le mot
    // était… ». Sans ce garde, la revue est notée « trouvée » sur une manche
    // PERDUE. On n'abaisse le statut que si la page annonce une défaite sans
    // AUCUNE trace de victoire (la discussion peut contenir « perdu »/
    // « bien joué » sans rapport avec le résultat).
    let trouve = derniere.word === solution;
    if (trouve && enDuel && advEtat === 1 && vScore.gagne === false) {
      // Ligne verte ADVERSE lisible (l'adversaire a trouvé) ET scores
      // défavorables : le joueur a trouvé aussi, mais en plus de coups —
      // « trouver ≠ gagner » (constat utilisateur explicite).
      trouve = false;
      log(`🏁 Scores de fin ${JSON.stringify(vScore.lignes)} : l'adversaire a trouvé en moins de coups — manche notée perdue`);
    } else if (trouve && !(enDuel && !victoireAdverseAnnoncee
        && (vScore.gagne === true || advEtat === 0))) {
      // « TROUVÉ » ≠ « GAGNÉ » sans verdict de scores : on n'abaisse le
      // statut que si la page annonce une défaite sans AUCUNE trace de
      // victoire. MAIS sur un gain, defaite:true peut coexister avec
      // victoireFaible:true — quand les scores (duel CONFIRMÉ seulement,
      // cf. « X/6 = mots joués » plus haut) disent GAGNÉ, on ignore ces
      // regex (source primaire = scores).
      try {
        const t = (document.body.innerText || '').toLowerCase();
        if (RE_DEFAITE.test(t) && !RE_VICTOIRE.test(t)) {
          trouve = false;
          log('🏁 Dernière ligne verte mais page de DÉFAITE : l\'adversaire a trouvé le mot avant — manche notée perdue');
        }
      } catch (e) {}
    }
    const nouvelle = {
      k: source.k, lettre: source.lettre,
      attempts: source.attempts.map(a => ({ word: a.word, result: a.result })),
      adv: mancheBuf && mancheBuf.adv ? mancheBuf.adv.map(a => ({ word: a.word, result: a.result })) : null,
      solution, signature, trouve, duel: enDuel, analyses: new Map()
    };
    if (!revues.some(r => r.signature === signature)) {
      revues.unshift(nouvelle);
      if (revues.length > 10) revues.pop();
    }
    mancheBuf = null;
    revueIdx = 0;
    partieFinie = revues[0];
    analyses = partieFinie.analyses;
    idxAffiche = 0;
    log(trouve
      ? `🏁 Manche terminée : « ${partieFinie.solution} » en ${partieFinie.attempts.length} coup(s) — prête pour la revue`
      : `🏁 Manche perdue : le mot était « ${partieFinie.solution} » (${partieFinie.attempts.length} coup(s)) — revue disponible`);
    try {
      const sig = signauxFin();
      console.warn(`[TS-SONDE] fin de manche — ${trouve ? 'victoire' : 'défaite'}`
        + ` · essais: ${JSON.stringify(source.attempts.map(a => a.word))}`
        + ` · adv: ${JSON.stringify(partieFinie.adv ? partieFinie.adv.map(a => a.word) : null)}`
        + ` · grilles: ${JSON.stringify(sig.grilles)}`
        + ` · scores: ${JSON.stringify(sig.scores)}`
        + ` · boutons: ${JSON.stringify(sig.boutons)}`
        + ` · innerText: ${JSON.stringify(sig.innerText)} · textContent: ${JSON.stringify(sig.textContent)}`);
    } catch (e) {}
    // BETA diagnostic : criblage complet de l'écran à CHAQUE fin de manche —
    // le balisage réel du récap (classes, tuiles, conteneurs, iframes) doit
    // sortir dans la console même si l'utilisateur ne clique pas sur
    // « Comparer l'adversaire ».
    try { criblageConsole('fin de manche');
    } catch (e) {}
    mettreAJourLanceur(true);
    // Panneau express OUVERT : on le RAFRAÎCHIT avec la revue à jour (verdict
    // duels compris) au lieu de le fermer — l'utilisateur le consultait
    // peut-être à l'instant ; le fermer était le bug « le panneau se ferme
    // tout seul ».
    if (miniOuvert && miniEl) { try { rendreMini(++miniToken); } catch (e) {} }
    // DRAFT adverse : aucun essai adverse capté en direct ? On tente
    // l'extraction sur l'écran de fin (bouton « Adversaire »), puis on
    // rafraîchit le panneau express s'il est ouvert pour la comparaison.
    if (!partieFinie.adv) {
      const tenterAdv = () => extraireAdversaire(partieFinie).then(adv => {
        if (adv && miniOuvert && miniEl) rendreMini(++miniToken);
      });
      tenterAdv();
      // L'écran de fin peut se poser APRÈS la finalisation (animation) :
      // une deuxième tentative rattrape la lecture directe ou le bouton.
      setTimeout(() => { if (partieFinie && !partieFinie.adv) tenterAdv(); }, 2500);
    }
  }

  // ==================== ANALYSE D'UN COUP ====================
  const poolCache = new Map();
  function poolPour(k, lettre) {
    const cle = k + lettre;
    let p = poolCache.get(cle);
    if (!p) {
      p = dico.filter(m => m.w.length === k && m.w[0] === lettre);
      poolCache.set(cle, p);
    }
    return p;
  }

  function repliGrille(pool, essais, k) {
    let rem = pool;
    for (const a of essais) {
      const item = { w: a.word, codes: Uint8Array.from(a.word, c => c.charCodeAt(0) - 97) };
      let code = 0, pow = 1;
      for (let i = 0; i < k; i++) {
        const d = a.result[i] === 1 ? 2 : (a.result[i] === 2 ? 1 : 0);
        code += d * pow;
        pow *= 3;
      }
      rem = filtreParCode(rem, item, code, k);
      if (!rem.length) break;
    }
    return rem;
  }

  function repliSequence(pool, seq, solution, nombreEssais) {
    let rem = pool;
    const codesSol = Uint8Array.from(solution, c => c.charCodeAt(0) - 97);
    for (let j = 0; j < nombreEssais; j++) {
      const mot = seq[j].word || seq[j].mot;
      const item = { w: mot, codes: Uint8Array.from(mot, c => c.charCodeAt(0) - 97) };
      rem = filtreParCode(rem, item, feedbackCode(item.codes, codesSol, pool[0]?.w.length || mot.length), mot.length);
      if (!rem.length) break;
    }
    return rem;
  }

  // Memo incrémental : remaining(i) se déduit de remaining(i-1) par un seul
  // filtre — évite de refiltrer tout le dictionnaire à chaque coup (O(n²) → O(n)).
  const restantsCache = new Map();
  function remainingAvant(i, partie) {
    let suite = restantsCache.get(partie.signature);
    if (!suite) {
      suite = [];
      restantsCache.set(partie.signature, suite);
      if (restantsCache.size > 6) {
        restantsCache.delete(restantsCache.keys().next().value);
      }
    }
    if (suite[i]) return suite[i];
    let rem;
    if (i === 0) {
      rem = poolPour(partie.k, partie.lettre).filter(m => solutionsSet.has(m.w));
    } else {
      rem = remainingAvant(i - 1, partie);
      if (rem.length) {
        const a = partie.attempts[i - 1];
        const item = { w: a.word, codes: Uint8Array.from(a.word, c => c.charCodeAt(0) - 97) };
        const code = feedbackCode(item.codes, Uint8Array.from(partie.solution, c => c.charCodeAt(0) - 97), partie.k);
        rem = filtreParCode(rem, item, code, partie.k);
      }
    }
    if (!rem.length) {
      rem = repliSequence(poolPour(partie.k, partie.lettre), partie.attempts, partie.solution, i);
    }
    suite[i] = rem;
    return rem;
  }

  function critQuadratique(crit) {
    return crit.includes('quad') && !crit.includes('rank');
  }

  function scoreActifBrut(scan, item) {
    return scan.crit === 'eatt' ? item.R : item.S;
  }

  function meilleurScoreActif(scan) {
    return scan.crit === 'eatt' ? scan.Ebest : scan.Sbest;
  }

  function echelleActif(scan) {
    if (!critQuadratique(scan.crit)) return 1;
    return Math.max(1e-9, Math.abs(meilleurScoreActif(scan) || 0));
  }

  function deltaActif(scan, item) {
    const best = meilleurScoreActif(scan);
    const raw = scoreActifBrut(scan, item);
    if (!Number.isFinite(best) || !Number.isFinite(raw)) return 0;
    return Math.max(0, (raw - best) / echelleActif(scan));
  }

  function avanceActive(scan) {
    if (scan.top.length < 2) return Infinity;
    const best = meilleurScoreActif(scan);
    const second = scoreActifBrut(scan, scan.top[1]);
    if (!Number.isFinite(best) || !Number.isFinite(second)) return Infinity;
    return Math.max(0, (second - best) / echelleActif(scan));
  }

  async function analyserCoup(i, partie, maj) {
    const cle = i;
    const cache = partie.analyses;
    if (cache.has(cle)) return cache.get(cle);
    await chargerDonnees(maj);
    if (!dico) return null;
    // Injection ponctuelle des mots hors dictionnaire AVANT tout calcul (codes,
    // pools, simulation bot) — sinon l'analyse du coup est fausse ou explose.
    const solNorm = normaliserMot(partie.solution);
    for (const a of partie.attempts) injecterSiAbsent(normaliserMot(a.word), false);
    if (partie.adv) for (const a of partie.adv) injecterSiAbsent(normaliserMot(a.word), false);
    injecterSiAbsent(solNorm, true);
    maj(`Analyse du coup ${i + 1}…`);
    await new Promise(r => setTimeout(r, 30)); // laisse le spinner s'afficher
    const pool = poolPour(partie.k, partie.lettre);
    const remaining = remainingAvant(i, partie);
    if (!remaining.length) return null;
    const motJoue = normaliserMot(partie.attempts[i].word);
    const joue = eDuMot(motJoue, remaining, partie.k, i);
    // Coup adverse du même rang (comparaison) : ignoré s'il est identique au
    // coup du joueur (même mot, même rang — la ligne serait un doublon).
    const advA = partie.adv && partie.adv[i];
    const motAdv = advA ? normaliserMot(advA.word) : null;
    const refAdv = (motAdv && motAdv.length === partie.k && motAdv !== motJoue) ? motAdv : null;
    const scan = scanCriterium(critereActif, pool, remaining, partie.k, MAX_ATTEMPTS - i, 5, joue.R, motJoue, true, refAdv);
    if (scan.Ebest === null) return null;
    // Gagné = le mot joué EST la solution (et non « dernier essai ») : en duel
    // une manche peut être PERDUE, le dernier essai n'est alors pas gagnant.
    const gagne = motJoue === partie.solution;
    // VERDICT : le delta est exprimé dans l'échelle normalisée du critère
    // actif. EPS reste le seuil d'équivalence ; le rang strict de l'ouverture
    // est celui du tableau trié, pas une cote EATT.
    const joueCrit = scan.infoRef || (scan.crit === 'eatt' ? joue : null);
    const delta = joueCrit ? deltaActif(scan, joueCrit) : 0;
    const estMeilleur = joueCrit ? (delta <= EPS || scan.bestMot === motJoue) : scan.bestMot === motJoue;
    const nbCandidats = remaining.length;
    const coupsApres = MAX_ATTEMPTS - i - 1;
    // La victoire n'est plus garantie : le coup brise une ligne gagnante qui
    // existait (le meilleur coup garantissait maxLose ≤ coups restants) —
    // gaffe « réelle », comme aux échecs. À l'ouverture, AUCUN coup ne garantit
    // encore la victoire (classes géantes) → pas de gaffe possible.
    const perdGagne = !gagne && joue.maxLose > coupsApres && scan.maxLoseBest <= coupsApres;
    // Avance normalisée du meilleur sur son dauphin dans le critère actif.
    const avance = avanceActive(scan);
    // Brillant = génie d'INFORMATION (avance écrasante sur le dauphin), pas la
    // chance de tomber sur le bon mot : un coup gagnant n'est jamais brillant
    // par lui-même (l'écran affiche déjà « coup gagnant 🎯 »). AUCUN critère
    // structurel (ERE) : le verdict est strictement lié à la partie — l'ERE
    // reste affiché à titre informatif dans le panneau du coup.
    const bitsERE = bitsEREAvant(i, partie);
    const brillantJoue = estMeilleur && !gagne && nbCandidats >= 2 && avance >= SEUIL_BRILLANT;
    const forcer = gagne && nbCandidats === 1;
    // Coup manqué : il ne restait qu'UN candidat (la solution) et ce n'est
    // pas lui qui a été joué — la victoire était là, on l'a laissée passer.
    const manque = !gagne && nbCandidats === 1;
    // Gaffe UNIQUEMENT si la victoire devient non garantie (sémantique échecs :
    // une gaffe est un coup qui perd la partie). Sinon, au pire imprécision.
    const GAFFE = { glyph: '??', label: 'Gaffe — la victoire n’est plus garantie', cls: 'gaffe' };
    const IMPR = { glyph: '?!', label: 'Imprécision', cls: 'imprecision' };
    const FORCE = { glyph: '🧩', label: 'Coup forcé — seul candidat possible, et tu l\'as trouvé', cls: 'correct' };
    const MANQUE = { glyph: '\u2717\uFE0E', label: 'Coup manqué — le seul candidat n’a pas été joué', cls: 'manque' };
    const GAGNANT = { glyph: '🎯', label: 'Coup gagnant', cls: 'meilleur' };
    let verdict = forcer ? FORCE
      : manque ? MANQUE
      : gagne ? GAGNANT
      : verdictDe(estMeilleur, delta, brillantJoue);
    // Gaffe : la victoire était garantie ET le coup la brise ET il perd déjà
    // nettement au classement. Sinon, au pire imprécision.
    if (perdGagne && !estMeilleur && !forcer && !manque && !gagne && delta >= SEUIL_CORRECT) verdict = GAFFE;
    const alternatives = scan.top.map((t, iTop) => {
      const dT = deltaActif(scan, t);
      const estBest = dT <= EPS || t.mot.w === scan.bestMot;
      const br = estBest && nbCandidats >= 2
        && (scan.top.length >= 2 ? (dT <= EPS && avance >= SEUIL_BRILLANT) : true);
      const perd = t.maxLose > coupsApres;
      let v;
      if (forcer && t.mot.w === motJoue) v = FORCE;
      else if (t.mot.w === motJoue && gagne) v = GAGNANT;
      else {
        const perdT = t.maxLose > coupsApres && scan.maxLoseBest <= coupsApres;
        v = verdictDe(estBest, dT, br);
        if (perdT && !estBest && dT >= SEUIL_CORRECT) v = GAFFE;
        else if (v.cls === 'gaffe') v = IMPR;
      }
      return {
        mot: t.mot.w,
        E: t.E,
        R: t.R,
        S: t.S,
        delta: dT,
        rang: iTop + 1,
        ere: t.gainERE !== undefined ? t.gainERE : ereGainMot(t.mot.w, remaining, partie.k),
        cand: t.cand,
        verdict: v,
        joue: t.mot.w === motJoue,
      };
    });
    const idxJoue = alternatives.findIndex(a => a.joue);
    if (idxJoue > 0 && alternatives[idxJoue].delta <= EPS) {
      alternatives.unshift(...alternatives.splice(idxJoue, 1));
    }
    // Classement du coup adverse sur le classement pur (même pipeline que le
    // top 5) : verdict cohérent (étoile s'il a joué le meilleur coup).
    let advCoup = null;
    if (motAdv && motAdv.length === partie.k) {
      const info = refAdv ? scan.infoAdv : null;
      const solo = info ? null : eDuMot(motAdv, remaining, partie.k, i);
      const Eadv = info ? info.E : solo.E;
      const Radv = info ? info.R : solo.R;
      const dAdv = info ? deltaActif(scan, info) : Math.max(0, Radv - scan.Ebest);
      advCoup = {
        mot: motAdv, E: Eadv,
        rang: info ? scan.rangAdv : null,
        cand: info ? info.cand : !!solo.candidat,
        verdict: (info && dAdv <= EPS)
          ? { glyph: '\u2605', label: 'Meilleur coup', cls: 'meilleur' }
          : verdictDe(false, dAdv, false),
      };
    }
    const res = {
      motJoue, E: joue.E, Ebest: scan.top.length ? scan.top[0].E : joue.E,
      bitsERE, delta, verdict, gagne, force: forcer, perdGagne,
      alternatives, nbCandidats,
      rangE: scan.rangRef ?? scan.total, nbAnalyses: scan.total,
      gainJoue: scan.gainEREJoue != null ? scan.gainEREJoue : ereGainMot(motJoue, remaining, partie.k),
      rang: rangDe(motJoue),
      meilleur: scan.top.length ? scan.top[0].mot.w : null,
      crit: scan.crit, critLabel: scan.critLabel,
      S: scan.infoRef ? scan.infoRef.S : null, Sbest: scan.Sbest,
      candJoue: joue.candidat,
      advCoup,
    };
    cache.set(cle, res);
    return res;
  }

  // ==================== SUGGESTOR : PANNEAU LIVE ====================
  // Aide de jeu : lit la grille PENDANT la manche (essais validés + leurs
  // couleurs via la lecture de plateau du reviewer), recalcule les candidats
  // restants (filtre par code de feedback observé, encodage identique au
  // solveur) et affiche le top 5 des coups sous le critère actif — le même
  // moteur et la même clé de critère que la revue bêta ('tr-critere-beta',
  // resynchronisée à chaque scan : changer de critère dans un panneau suit
  // dans l'autre au prochain calcul). AFFICHAGE SEUL : aucun clic, aucune
  // saisie, aucun acte de jeu — le mot joué reste le tien.
  let liveOuvert = false, liveEl = null, liveToken = 0;
  let liveDernierSig = null;

  // Le critère est partagé avec la revue bêta : relecture du storage à chaque
  // scan (même page, même origine — pas d'événement 'storage' intra-page).
  function critereSynchro() {
    try {
      const c = localStorage.getItem(CLE_CRITERE);
      if (c && CRITERES[c]) critereActif = c;
    } catch (e) {}
    return critereActif;
  }

  function fermerLive() {
    liveOuvert = false;
    liveToken++;
    if (liveEl) { liveEl.remove(); liveEl = null; }
  }

  async function basculerLive() {
    if (liveOuvert) { fermerLive(); return; }
    liveOuvert = true;
    const tok = ++liveToken;
    liveEl = document.createElement('div');
    liveEl.className = 'ts-mini';
    liveEl.id = 'ts-live';
    liveEl.innerHTML = `
      <div class="ts-mini-head">
        <div class="ts-mini-titre">${icoSVG('\uD83D\uDCA1', ' width="13" height="13" style="color:#f2c867;display:inline-flex;vertical-align:-2px"') || '<span style="color:#f2c867">💡</span>'} Suggestor</div>
        <select class="ts-critere" id="ts-live-critere" title="Algorithme de classement des suggestions">${Object.entries(CRITERES).map(([id, c]) => `<option value="${id}"${id === critereSynchro() ? ' selected' : ''}>${c.label}</option>`).join('')}</select>
        <button class="ts-mini-fermer" id="ts-live-close" title="Fermer">✕</button>
      </div>
      <div class="ts-live-statut" id="ts-live-statut">Chargement du dictionnaire…</div>
      <div class="ts-mini-corps" id="ts-live-corps"><div class="ts-live-vide">Lis une manche — les suggestions arrivent après ton premier essai (ou tout de suite à l'ouverture).</div></div>
    `;
    document.body.appendChild(liveEl);
    liveEl.querySelector('#ts-live-close').onclick = fermerLive;
    const sel = liveEl.querySelector('#ts-live-critere');
    if (sel) sel.onchange = () => { defCriterium(sel.value); liveDernierSig = null; majLive(); };
    try { await chargerDonnees((t) => { const st = liveEl && liveEl.querySelector('#ts-live-statut'); if (st && tok === liveToken) st.textContent = t; }); } catch (e) { log('⚠️ chargement live:', e); }
    if (tok !== liveToken) return;
    liveDernierSig = null;
    majLive();
  }

  async function majLive() {
    if (!liveOuvert || !liveEl) return;
    const tok = ++liveToken;
    const statut = liveEl.querySelector('#ts-live-statut');
    const corps = liveEl.querySelector('#ts-live-corps');
    if (!statut || !corps) return;
    let lu = null;
    try {
      const cells = collectCells(true);
      if (cells.length) {
        const board = pickPlayerBoard(buildBoards(cells));
        if (board) lu = lireGrillePlateau(board);
      }
    } catch (e) {}
    if (!lu || !lu.k || !lu.startLetter || lu.k < 5 || lu.k > 9) {
      liveDernierSig = null;
      statut.textContent = 'Grille introuvable — lance une manche.';
      corps.innerHTML = '';
      return;
    }
    const essais = lu.attempts;
    const sig = lu.k + lu.startLetter + '|' + essais.map(a => a.word + ':' + a.result.join('')).join('|');
    if (sig === liveDernierSig) return;
    liveDernierSig = sig;
    await chargerDonnees((t) => { if (liveEl && tok === liveToken) statut.textContent = t; });
    if (!dico || !solutionsSet || tok !== liveToken || !liveOuvert) return;
    const crit = critereSynchro();
    const sel = liveEl.querySelector('#ts-live-critere');
    if (sel && sel.value !== crit) sel.value = crit;
    const pool = poolPour(lu.k, lu.startLetter);
    let remaining = pool.filter(m => solutionsSet.has(m.w));
    if (!remaining.length) remaining = pool;
    for (const a of essais) {
      if (!remaining.length) break;
      const item = { w: a.word, codes: Uint8Array.from(a.word, c => c.charCodeAt(0) - 97) };
      // Re-encodage du pattern OBSERVÉ (1=vert, 2=jaune, 0=gris → digits
      // 2/1/0 du code base-3 du solveur) puis filtre exact des candidats.
      let code = 0, pow = 1;
      for (let i = 0; i < lu.k; i++) {
        const d = a.result[i] === 1 ? 2 : (a.result[i] === 2 ? 1 : 0);
        code += d * pow; pow *= 3;
      }
      remaining = filtreParCode(remaining, item, code, lu.k);
    }
    if (!remaining.length) remaining = repliGrille(pool, essais, lu.k);
    if (tok !== liveToken || !liveOuvert) return;
    if (!remaining.length) {
      statut.textContent = `Coup ${essais.length + 1}/${MAX_ATTEMPTS} · ${lu.k} lettres · ${lu.startLetter.toUpperCase()} —`;
      corps.innerHTML = '<div class="ts-live-vide">Aucun candidat ne colle aux couleurs lues — vérifie la grille (ou le mot est hors dictionnaire).</div>';
      return;
    }
    statut.textContent = `${remaining.length} candidat(s) · ${CRITERES[crit].label} — calcul…`;
    await new Promise(r => setTimeout(r, 30));
    if (tok !== liveToken || !liveOuvert) return;
    let scan = null;
    try {
      scan = scanCriterium(critereActif, pool, remaining, lu.k, MAX_ATTEMPTS - essais.length, 5, undefined, null, false, null);
    } catch (e) { log('⚠️ scan live:', e); }
    if (tok !== liveToken || !liveOuvert) return;
    if (!scan || !scan.top || !scan.top.length) {
      statut.textContent = `${remaining.length} candidat(s) — calcul indisponible`;
      corps.innerHTML = '<div class="ts-live-vide">Analyse indisponible pour cet état.</div>';
      return;
    }
    corps.innerHTML = scan.top.map((t, j) => `
      <div class="ts-sug${j === 0 ? ' top' : ''}">
        <span class="ts-sug-r">${j + 1}</span>
        <span class="ts-sug-w">${t.mot.w}</span>
        <span class="ts-sug-e" title="${scan.critLabel}">E ${t.E.toFixed(2)}${scan.crit !== 'eatt' && t.S != null ? ` · S ${fmtScoreCrit(t.S)}` : ''}</span>
        ${pastilleCand(t.cand)}
      </div>`).join('');
    statut.textContent = `${remaining.length} candidat(s) · ${scan.critLabel} · coup ${essais.length + 1}/${MAX_ATTEMPTS}${essais.length ? '' : ' · ouverture'}`;
  }

  // ==================== UI : THÈME ====================
  const CSS = `
  /* ============================================================
     SKIN « MOTUS » — palette et formes officielles de tusmo.xyz :
     fond pétrole #0f5261→#0a3d49, encre #04272f, tuiles rouge
     #d14848 / jaune #e5b953 / vert #3f9d3a, or #f2c867, cartes
     sombres à ombres DURES décalées (0 6px 0), radius 18px,
     typographie Nunito 800/900. Aucun dégradé néon, aucun glow.
     ============================================================ */
  .ts-lanceur{position:fixed;top:14px;right:14px;z-index:999990;display:flex;align-items:center;gap:9px;
    padding:9px 15px;border-radius:12px;border:none;cursor:pointer;
    background:#fff;color:#16505f;
    font:800 12.5px/1 'Nunito',system-ui,sans-serif;letter-spacing:.4px;user-select:none;touch-action:none;
    box-shadow:0 4px 0 #04272f73;transition:box-shadow .14s ease,transform .14s ease}
  .ts-lanceur:hover{transform:translateY(-3px);box-shadow:0 7px 0 #04272f73}
  .ts-lanceur:active{transform:translateY(1px);box-shadow:0 2px 0 #04272f73}
  .ts-lanceur .ts-ico{width:10px;height:10px;border-radius:50%;flex:none;background:#9fb7bd}
  .ts-lanceur .ts-pastille{min-width:18px;height:18px;padding:0 5px;border-radius:999px;
    background:#d14848;color:#fff;font:900 10.5px/18px 'Nunito',system-ui;text-align:center}
  .ts-lanceur.ts-pret .ts-ico{background:#d14848}
  .ts-lanceur.ts-pret{animation:ts-pulse 2.4s ease-in-out infinite}
  @keyframes ts-pulse{0%,100%{box-shadow:0 4px 0 #04272f73}50%{box-shadow:0 4px 0 #04272f73,0 0 0 3px #e5b95366}}

  .ts-overlay{position:fixed;inset:0;z-index:999999;background:linear-gradient(180deg,#0f5261 0%,#0a3d49 62%,#04272f 100%);
    color:#e8fff5;font:14px/1.5 'Nunito',system-ui,sans-serif;display:flex;flex-direction:column;overflow-y:auto;
    animation:ts-fade .25s ease}
  @keyframes ts-fade{from{opacity:0}to{opacity:1}}
  @keyframes ts-slide{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
  @keyframes ts-pop{0%{transform:scale(.6);opacity:0}70%{transform:scale(1.12)}100%{transform:scale(1);opacity:1}}
  @keyframes ts-spin{to{transform:rotate(360deg)}}

  .ts-head{display:flex;align-items:center;gap:14px;padding:18px 28px;border-bottom:1px solid #ffffff26;
    position:sticky;top:0;background:rgba(4,39,47,.72);backdrop-filter:blur(8px);z-index:5}
  .ts-titre{font-size:17px;font-weight:900;letter-spacing:.3px;display:flex;align-items:center;gap:9px}
  .ts-titre .ts-logo{width:22px;height:22px;flex:none;filter:drop-shadow(0 2px 0 #04272f73)}
  .ts-titre .ts-sol{color:#e5b953}
  .ts-sous{opacity:.75;font-size:12.5px;color:#9fcfc0}
  .ts-fermer{margin-left:auto;width:38px;height:38px;border-radius:12px;border:none;
    background:#ffffff29;color:#e8fff5;font-size:17px;cursor:pointer;box-shadow:0 3px 0 #04272f73;
    transition:background .15s,transform .15s}
  .ts-fermer:hover{background:#d14848;transform:translateY(-2px);box-shadow:0 5px 0 #04272f73}

  .ts-strip{display:flex;gap:10px;padding:16px 28px;flex-wrap:wrap}
  .ts-case{width:52px;height:60px;border-radius:10px;border:1px solid #17505f;cursor:pointer;
    background:#04272f;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;
    box-shadow:0 3px 0 #04272f73;transition:transform .14s,box-shadow .14s,border-color .14s}
  .ts-case:hover{transform:translateY(-3px)}
  .ts-case.active{border-color:#e5b953;box-shadow:0 3px 0 #04272f73,0 0 0 3px #e5b95359;transform:translateY(-3px)}
  .ts-case .ts-mot{font:700 11px/1 monospace;color:#9fcfc0}
  .ts-case .ts-glyph{font-size:19px;line-height:1.1;font-weight:900}
  .ts-case .ts-num{font:700 9px/1 'Nunito',system-ui;color:#6d8b93}

  .ts-corps{flex:1;display:flex;align-items:flex-start;justify-content:center;padding:6px 28px 40px}
  .ts-carte{width:min(760px,100%);background:#04272f;
    border-radius:18px;padding:26px 30px;animation:ts-slide .3s ease;
    box-shadow:0 6px 0 #021b21,inset 0 0 0 1.5px #17505f}
  .ts-nav{display:flex;align-items:center;gap:14px;justify-content:space-between;margin-bottom:18px}
  .ts-fleche{width:44px;height:44px;border-radius:12px;border:none;cursor:pointer;
    background:#fff;color:#16505f;font-size:19px;font-weight:900;box-shadow:0 3px 0 #04272f73;
    transition:background .15s,transform .15s;flex:none}
  .ts-fleche:hover:not(:disabled){background:#e5b953;transform:translateY(-2px);box-shadow:0 5px 0 #04272f73}
  .ts-fleche:disabled{opacity:.35;cursor:default}
  .ts-progress{flex:1;height:8px;border-radius:999px;background:rgba(4,39,47,.65);overflow:hidden;
    box-shadow:inset 0 2px #04272f59}
  .ts-progress i{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,#e5b953,#d14848);
    transition:width .45s cubic-bezier(.34,1.56,.64,1)}
  .ts-compte{font:800 12px/1 'Nunito',system-ui;color:#9fcfc0;white-space:nowrap}

  .ts-coup{display:flex;align-items:center;gap:16px;margin-bottom:6px}
  .ts-badge{width:58px;height:58px;border-radius:12px;display:flex;align-items:center;justify-content:center;
    font:900 22px/1 'Nunito',system-ui;flex:none;animation:ts-pop .35s cubic-bezier(.34,1.56,.64,1) ease;
    border:2.5px solid #fff;box-shadow:0 3px 0 #04272f73}
  .ts-badge svg{width:55%;height:55%}
  .ts-badge.brillant{background:#f2c867;color:#573408}
  .ts-badge.meilleur{background:#3f9d3a;color:#fff}
  .ts-badge.bon{background:#3f9d3a;color:#fff}
  .ts-badge.correct{background:#17505f;color:#e8fff5}
  .ts-badge.imprecision{background:#e5b953;color:#573408}
  .ts-badge.manque{background:#9fb7bd;color:#16505f}
  .ts-badge.gaffe{background:#263238;color:#fff}
  .ts-verdictlabel{font:700 13px/1 'Nunito',system-ui;color:#9fcfc0;margin-top:5px}

  .ts-bloc{margin-top:20px}
  .ts-barre-titre{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px}
  .ts-barre-titre b{font:900 10px/1 'Nunito',system-ui;letter-spacing:.18em;color:#9fcfc0;text-transform:uppercase}
  .ts-barre-titre span{font:700 12px/1 monospace;color:#e8fff5}
  .ts-piste{height:14px;border-radius:999px;background:rgba(255,255,255,.10);overflow:hidden;position:relative;
    box-shadow:inset 0 2px #04272f59}
  .ts-piste i{display:block;height:100%;border-radius:999px;width:0;
    transition:width .7s cubic-bezier(.34,1.56,.64,1)}
  .ts-piste .score{background:linear-gradient(90deg,#e5b953,#d14848)}
  .ts-piste .freq{background:#56bccb}

  .ts-alt-titre{margin:26px 0 10px;font:900 10px/1 'Nunito',system-ui;letter-spacing:.18em;color:#9fcfc0;text-transform:uppercase}
  .ts-alt{display:flex;align-items:center;gap:12px;padding:9px 12px;border-radius:12px;margin-bottom:7px;
    background:#031e25;border:1px solid #17505f;animation:ts-slide .3s ease both}
  .ts-alt:nth-child(2){animation-delay:.04s}.ts-alt:nth-child(3){animation-delay:.08s}
  .ts-alt:nth-child(4){animation-delay:.12s}.ts-alt:nth-child(5){animation-delay:.16s}.ts-alt:nth-child(6){animation-delay:.2s}
  .ts-alt.meilleur{border-color:#3f9d3a;background:#3f9d3a1f}
  .ts-alt.joue{border-color:#e5b953;background:#e5b9531a}
  .ts-badge.mini{width:34px;height:34px;border-radius:9px;font-size:14px;animation:none;flex:none}
  .ts-alt .ts-w{font:800 16px/1 monospace;width:120px;letter-spacing:1px;color:#e8fff5}
  .ts-alt .ts-w i{display:block;font:600 10px/1.4 'Nunito',system-ui;font-style:normal;color:#6d8b93;letter-spacing:0}
  .ts-mini-piste{flex:1;display:flex;flex-direction:column;gap:4px}
  .ts-mini-piste .ts-piste{height:8px}
  .ts-valeurs{font:700 11px/1.4 monospace;color:#9fcfc0;width:118px;text-align:right;white-space:nowrap}
  .ts-cand{flex:none;font:900 9.5px/1 'Nunito',system-ui;letter-spacing:.6px;padding:4px 7px;border-radius:999px;
    color:#fff;background:#3f9d3a;border:none}
  .ts-cand.nc{color:#9fb7bd;background:#263238}

  .ts-spinner{display:flex;flex-direction:column;align-items:center;gap:14px;padding:60px 0}
  .ts-spinner .ts-roue{width:44px;height:44px;border-radius:50%;border:3px solid #ffffff1f;
    border-top-color:#e5b953;border-right-color:#d14848;animation:ts-spin .8s linear infinite}
  .ts-note{color:#9fcfc0;font-size:12px;margin-top:18px;text-align:center;opacity:.9}
  .ts-note svg{width:12px;height:12px;vertical-align:-2px}
  .ts-erreur{padding:40px;text-align:center;opacity:.8}

  /* ---- v0.2 : résumé de partie, tuiles, lisibilité du strip ---- */
  .ts-case.brillant{border-color:#c9992f}
  .ts-case.meilleur{border-color:#3f9d3a}
  .ts-case.bon{border-color:#3f9d3a73}
  .ts-case.correct{border-color:#56bccb80}
  .ts-case.imprecision{border-color:#e5b953}
  .ts-case.manque{border-color:#9fb7bd}
  .ts-case.gaffe{border-color:#b73c3c}

  .ts-recap{display:flex;align-items:center;gap:22px;flex-wrap:wrap;padding:2px 28px 10px}
  .ts-precision{display:flex;align-items:center;gap:12px}
  .ts-precision .ts-val{font:900 30px/1 'Nunito',system-ui;letter-spacing:-1px;color:#e5b953}
  .ts-precision .ts-lib{font:900 10.5px/1.45 'Nunito',system-ui;color:#9fcfc0;text-transform:uppercase;letter-spacing:.18em}
  .ts-onglets{display:none;gap:8px;padding:6px 20px 0;flex-wrap:wrap}
  .ts-onglet{padding:5px 11px;border-radius:999px;border:none;
    background:#ffffff1f;font:800 11.5px/1 'Nunito',system-ui;color:#e8fff5;cursor:pointer;
    box-shadow:0 2px 0 #04272f73;transition:color .15s,background .15s,transform .15s}
  .ts-onglet:hover{background:#ffffff33;transform:translateY(-2px)}
  .ts-onglet.active{color:#16505f;background:#fff;font-weight:900}
  .ts-pire{margin-left:auto;font:700 12px/1.5 'Nunito',system-ui;color:#9fcfc0;text-align:right}
  .ts-pire b{color:#e57373}

  .ts-graphe{margin:0 28px 6px;padding:10px 14px 6px;border-radius:14px;
    background:#04272f;box-shadow:0 4px 0 #021b21,inset 0 0 0 1.5px #17505f}
  .ts-graphe-legende{display:flex;align-items:center;gap:16px;font:800 10.5px/1 'Nunito',system-ui;color:#9fcfc0;
    text-transform:uppercase;letter-spacing:.12em;padding:0 2px 6px}
  .ts-graphe-legende .ts-leg-joueur{color:#d14848}
  .ts-graphe-legende .ts-leg-bot{color:#f2c867}
  .ts-graphe-legende .ts-leg-ere{margin-left:auto;color:#6d8b93;text-transform:none;letter-spacing:0}
  .ts-graphe svg{display:block;width:100%;height:auto}
  .ts-graphe .ts-gemoji{font-size:13px;font-weight:900;animation:ts-pop .35s cubic-bezier(.34,1.56,.64,1) both;transform-box:fill-box;transform-origin:center}
  .ts-graphe .ts-gpulse{animation:ts-gpulse 1.2s ease-in-out infinite}
  @keyframes ts-gpulse{0%,100%{opacity:.35}50%{opacity:1}}
  .ts-graphe .ts-gligne{stroke-dasharray:600;stroke-dashoffset:600;animation:ts-draw .7s ease forwards}
  @keyframes ts-draw{to{stroke-dashoffset:0}}

  .ts-tuiles{display:flex;gap:6px;margin-bottom:4px}
  .ts-tuile{width:52px;height:52px;border-radius:4px;display:flex;align-items:center;justify-content:center;
    font:900 24px/1 'Nunito',system-ui;text-transform:uppercase;color:#fff;
    border:1px solid #ffffff40;animation:ts-pop .3s cubic-bezier(.34,1.56,.64,1) both;box-shadow:0 3px 0 #04272f73}
  .ts-tuile.ok{background:#d14848}
  .ts-tuile.pres{background:#e5b953;border-radius:999px;color:#573408}
  .ts-tuile.absent{background:#17505f;color:#ffffffbf}

  .ts-delta{margin-left:auto;font:900 13px/1 monospace;padding:7px 12px;border-radius:999px;flex:none;
    border:1px solid #ffffff26;color:#e8fff5;background:#ffffff14}
  .ts-delta.brillant,.ts-delta.meilleur{color:#f2c867;border-color:#f2c86780}
  .ts-delta.imprecision{color:#e5b953;border-color:#e5b95380}
  .ts-delta.manque{color:#9fb7bd;border-color:#9fb7bd80}
  .ts-delta.gaffe{color:#e57373;border-color:#b73c3c}

  .ts-rangligne{font:700 12.5px/1.5 'Nunito',system-ui;color:#9fcfc0;margin-top:14px}
  .ts-rangligne b{color:#e5b953}
  .ts-alt-titre span{font:700 11px/1 'Nunito',system-ui;color:#6d8b93;text-transform:none;letter-spacing:0;margin-left:8px}
  .ts-rangnum{font:900 10px/1 monospace;color:#6d8b93;width:26px;text-align:right;flex:none}
  .ts-gap{display:flex;align-items:center;gap:8px;color:#6d8b93;font:800 11.5px/1 'Nunito',system-ui;margin:6px 0 4px;padding-left:12px}

  .ts-badge.brillant{animation:ts-pop .35s cubic-bezier(.34,1.56,.64,1) ease, ts-lueur 2.2s ease-in-out .4s infinite}
  @keyframes ts-lueur{0%,100%{box-shadow:0 3px 0 #04272f73,0 0 0 2.5px #f2c86766}50%{box-shadow:0 3px 0 #04272f73,0 0 0 4px #f2c867b3}}

  /* ---- v0.3 : tout tient dans l'écran (Tusmo n'utilise que le haut de la page) ---- */
  .ts-overlay{overflow:hidden}
  .ts-corps{overflow-y:auto;min-height:0;padding:4px 20px 14px}
  .ts-head{padding:10px 20px}
  .ts-titre{font-size:15px}
  .ts-sous{font-size:12px}
  .ts-strip{padding:8px 20px 2px;gap:8px}
  .ts-case{width:46px;height:52px;border-radius:9px}
  .ts-case .ts-glyph{font-size:16px}
  .ts-case .ts-mot{font-size:9.5px}
  .ts-case .ts-num{font-size:8px}
  .ts-recap{padding:0 20px 2px;gap:18px}
  .ts-precision .ts-val{font-size:22px}
  .ts-precision .ts-lib{font-size:9.5px}
  .ts-pire{font-size:11px}
  .ts-carte{padding:14px 20px;border-radius:16px}
  .ts-nav{margin-bottom:10px;gap:10px}
  .ts-fleche{width:36px;height:36px;border-radius:10px;font-size:16px}
  .ts-coup{gap:12px}
  .ts-badge{width:46px;height:46px;border-radius:10px;font-size:17px}
  .ts-verdictlabel{font-size:12px;margin-top:3px}
  .ts-tuiles{gap:5px}
  .ts-tuile{width:42px;height:42px;font-size:19px}
  .ts-delta{font-size:12px;padding:6px 10px}
  .ts-bloc{margin-top:10px}
  .ts-piste{height:12px}
  .ts-alt-titre{margin:12px 0 7px;font-size:12px}
  .ts-alt{padding:5px 10px;margin-bottom:5px;gap:10px;border-radius:10px}
  .ts-badge.mini{width:27px;height:27px;border-radius:8px;font-size:11px}
  .ts-alt .ts-w{font-size:14px;width:104px}
  .ts-mini-piste{gap:3px}
  .ts-mini-piste .ts-piste{height:5px}
  .ts-valeurs{font-size:10px;width:108px}
  .ts-rangnum{width:22px}
  .ts-note{margin-top:8px;font-size:10.5px}
  .ts-rangligne{margin-top:8px;font-size:12px}

  /* ---- v0.6 : graphe compact ---- */
  .ts-graphe{margin:0 20px 4px;padding:7px 10px 4px;border-radius:12px}
  .ts-graphe-legende{gap:12px;padding:0 2px 3px;font-size:9.5px}

  /* ---- v0.6.1 : écran de chargement (le graphe n'est plus persistant) ---- */
  .ts-chargement{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;
    justify-content:center;padding:18px;transition:opacity .45s ease}
  .ts-chargement.ts-fadeout{opacity:0}
  .ts-charg-titre{font-size:14px;font-weight:900;letter-spacing:.4px;color:#e8fff5;margin-bottom:4px}
  .ts-charg-sol{font-size:12px;color:#9fcfc0;margin-bottom:12px}
  .ts-chargement .ts-graphe{width:min(760px,94%);margin:0;animation:ts-slide .3s ease}
  .ts-charg-statut{margin-top:12px;font-size:12px;color:#9fcfc0;
    animation:ts-gpulse 1.2s ease-in-out infinite}

  /* ---- v0.6.2 : blocs côte à côte — tout tient dans l'écran ---- */
  #ts-revue{flex:1;display:flex;flex-direction:column;min-height:0}
  .ts-principal{flex:1;display:flex;gap:14px;min-height:0;padding:10px 20px 14px}
  .ts-colonne{width:112px;flex:none;display:flex;flex-direction:column;gap:12px;min-height:0;overflow-y:auto}
  .ts-colonne .ts-strip{flex-direction:column;flex-wrap:nowrap;padding:0;gap:8px}
  .ts-colonne .ts-case{width:100%;height:50px}
  .ts-colonne .ts-case:hover{transform:none}
  .ts-colonne .ts-case.active{transform:none}
  .ts-recap{display:block;padding:2px 2px 8px;border-bottom:1px solid #17505f}
  .ts-precision{display:flex;flex-direction:column;gap:3px}
  .ts-precision .ts-val{font-size:20px}
  .ts-precision .ts-lib{font-size:9px}
  .ts-corps{flex:1;min-width:0;padding:0;align-items:stretch}
  .ts-carte{width:100%;max-width:none;padding:10px 16px}
  .ts-nav{margin-bottom:8px}
  .ts-fleche{width:36px;height:36px;font-size:16px}
  .ts-badge{width:40px;height:40px;border-radius:9px;font-size:15px}
  .ts-tuile{width:40px;height:40px;font-size:17px}
  .ts-bloc{margin-top:8px}
  .ts-piste{height:10px}
  .ts-alt-titre{margin:10px 0 6px}
  .ts-alt{padding:4px 8px;margin-bottom:4px}
  .ts-rangligne{margin-top:6px;font-size:11.5px}
  .ts-note{margin-top:6px;font-size:10px}

  /* ---- v0.6.9 : panneau latéral pleine hauteur — la revue complète, compressée ---- */
  .ts-lanceur-mini{margin-top:8px}
  .ts-lanceur-mini .ts-ico{background:#f2c867}
  .ts-mini{position:fixed;left:0;top:0;bottom:0;z-index:999998;width:min(470px,44vw);display:flex;flex-direction:column;
    background:#04272f;color:#e8fff5;
    font:13px/1.45 'Nunito',system-ui,sans-serif;border-radius:0;
    box-shadow:8px 0 0 #021b21;animation:ts-slide .28s ease;overflow:hidden}
  .ts-mini-head{display:flex;align-items:center;gap:9px;padding:11px 14px;flex:none;
    border-bottom:1px solid #17505f;background:#031e25}
  .ts-mini-titre{font-weight:900;font-size:13px;letter-spacing:.4px}
  .ts-mini-sol{font:800 12px/1.3 monospace;color:#e5b953}
  .ts-mini-fermer{margin-left:auto;width:26px;height:26px;border-radius:8px;border:none;
    background:#ffffff29;color:#e8fff5;font-size:13px;cursor:pointer;flex:none;transition:background .15s;box-shadow:0 2px 0 #04272f73}
  .ts-mini-fermer:hover{background:#d14848}
  .ts-mini-corps{overflow-y:auto;padding:10px 14px;flex:1;min-height:0}
  .ts-mini-meta{display:flex;align-items:center;gap:14px;padding:8px 10px;border-radius:12px;margin-bottom:10px;
    background:#031e25;border:1px solid #17505f}
  .ts-mini-meta .ts-precision{gap:10px}
  .ts-mini-meta .ts-val{font-size:22px}
  .ts-mini-meta .ts-lib{font-size:9px}
  .ts-mini-adv{font:700 11px/1.5 monospace;color:#e8fff5;word-break:break-all;margin-left:auto;text-align:right}
  .ts-mini-adv.gagne{color:#7fd96a}
  .ts-mini-strip{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}
  .ts-mini-strip .ts-case{width:42px;height:48px;border-radius:9px}
  .ts-mini-strip .ts-case .ts-glyph{font-size:14px}
  .ts-mini-strip .ts-case .ts-mot{font-size:8px}
  .ts-mini-strip .ts-case .ts-num{font-size:8px}
  .ts-mini .ts-carte{width:100%;padding:12px 14px;border-radius:14px;overflow-x:hidden}
  .ts-mini .ts-fleche{width:32px;height:32px}
  .ts-mini .ts-badge{width:40px;height:40px;font-size:19px}
  .ts-mini .ts-tuile{width:34px;height:34px;font-size:15px}
  .ts-mini .ts-verdictlabel{font-size:11px;margin-top:3px}
  .ts-mini .ts-delta{font-size:11px;padding:5px 9px}
  .ts-mini .ts-barre-titre b{font-size:10.5px}
  .ts-mini .ts-barre-titre span{font-size:10.5px}
  .ts-mini .ts-piste{height:8px}
  .ts-mini .ts-rangligne{margin-top:5px;font-size:10.5px}
  .ts-mini .ts-alt-titre{margin:9px 0 5px;font-size:11px}
  .ts-mini .ts-alt{padding:3px 8px;margin-bottom:3px}
  .ts-mini .ts-alt .ts-w{font-size:12px;width:92px}
  .ts-mini .ts-alt .ts-w i{font-size:8.5px}
  .ts-mini .ts-mini-piste{gap:3px}
  .ts-mini .ts-mini-piste .ts-piste{height:5px}
  .ts-mini .ts-valeurs{font-size:9px;width:92px}
  .ts-mini .ts-rangnum{width:22px}
  .ts-mini .ts-note{font-size:9px;margin-top:6px}
  .ts-mini-vide{padding:26px 10px;text-align:center;color:#9fcfc0;font-size:12.5px}
  .ts-mini-pied{flex:none;padding:10px 12px;border-top:1px solid #17505f}
  .ts-mini-btn{width:100%;padding:9px 0;border-radius:12px;border:none;cursor:pointer;
    background:#d14848;color:#fff;font:900 12.5px/1 'Nunito',system-ui;letter-spacing:.4px;
    box-shadow:0 4px 0 #04272f73;transition:box-shadow .14s,transform .14s}
  .ts-mini-btn:hover{transform:translateY(-2px);box-shadow:0 6px 0 #04272f73}
  .ts-mini-btn:active{transform:translateY(1px);box-shadow:0 2px 0 #04272f73}

  /* ---- v0.6.11 : courbe de chargement + comparaison adverse dans le panneau ---- */
  .ts-mini-charg{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;
    padding:12px;transition:opacity .45s ease}
  .ts-mini-charg.ts-fadeout{opacity:0}
  .ts-mini-charg .ts-graphe{width:100%;margin:0;padding:8px 10px 4px;animation:ts-slide .3s ease}
  .ts-mini-charg .ts-graphe-legende{gap:10px;font-size:8.5px;flex-wrap:wrap;padding-bottom:4px}
  .ts-mini-charg .ts-charg-statut{margin-top:6px;font-size:11px}
  .ts-cmp{margin:2px 0 10px;padding:8px 10px;border-radius:12px;background:#031e25;border:1px solid #17505f}
  .ts-cmp-titre{font:900 11px/1.4 'Nunito',system-ui;color:#e8fff5;display:flex;gap:8px;align-items:baseline;margin-bottom:5px;flex-wrap:wrap}
  .ts-cmp-titre span{font:700 9.5px/1.4 'Nunito',system-ui;color:#9fcfc0;text-transform:none;letter-spacing:0}
  .ts-cmp-l{display:block;padding:2.5px 0;border-bottom:1px solid #17505f73;font:700 11px/1.4 monospace;color:#e8fff5}
  .ts-cmp-l:last-of-type{border-bottom:none}
  .ts-cmp-h{display:flex;align-items:center;gap:7px;padding:1px 0}
  .ts-cmp-h:not(.top){opacity:.72}
  .ts-cmp-h i{font-style:normal;font-weight:900;width:12px;flex:none}
  .ts-cmp-h .av{color:#7fd96a}
  .ts-cmp-h .des{color:#e57373}
  .ts-cmp-h .egal{color:#6d8b93}
  .ts-cmp-qui{font:900 8px/1 'Nunito',system-ui;text-transform:uppercase;letter-spacing:.12em;color:#9fcfc0;width:26px;flex:none}
  .ts-cmp-h b{margin-left:auto;color:#9fcfc0;font-weight:700;flex:none}
  .ts-cmp-h .ts-mini-tuiles{margin:0}
  .ts-cmp-note{margin-top:4px;font:600 9px/1.4 'Nunito',system-ui;color:#6d8b93}
  .ts-mini-tuiles{display:inline-flex;gap:2px;vertical-align:middle}
  .ts-mini-tuiles i{font:900 9px/13px monospace;width:13px;height:13px;border-radius:3px;
    text-align:center;font-style:normal;text-transform:uppercase;color:#fff}
  .ts-mini-tuiles i.ok{background:#d14848}
  .ts-mini-tuiles i.pres{background:#e5b953;color:#573408}
  .ts-mini-tuiles i.absent{background:#17505f;color:#9fb7bd}
  #ts-compar{margin:2px 28px 0}
  #ts-compar .ts-cmp{max-width:760px;margin:0 auto 10px}

  /* ---- v0.6.12 : draft MOBILE — format portrait, aucun espace latéral.
       Le panneau express devient PLEIN ÉCRAN (c'est déjà son rôle), les
       boutons se compactent en haut à droite, la revue complète défile
       verticalement avec la colonne des coups empilée au-dessus. ---- */
  @media (max-width: 700px), (hover: none) and (pointer: coarse){
    .ts-lanceur{position:fixed !important;top:10px !important;right:10px !important;left:auto !important;
      display:flex !important;visibility:visible !important;opacity:1 !important;z-index:2147483000 !important;
      padding:9px 13px;gap:7px;font:800 12px/1 'Nunito',system-ui;max-width:calc(100vw - 20px);box-sizing:border-box;
      user-select:none;-webkit-user-select:none;touch-action:manipulation}
    .ts-lanceur .ts-txt{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ts-lanceur .ts-pastille{min-width:15px;height:15px;font-size:10px}
    .ts-mini{width:100vw;max-width:none;box-shadow:none}
    .ts-mini-head{padding:10px 12px}
    .ts-mini-corps{padding:8px 10px}
    .ts-mini-meta{gap:8px;flex-wrap:wrap;padding:7px 9px}
    .ts-mini-adv{margin-left:0;width:100%;text-align:left}
    .ts-mini-strip .ts-case{width:38px;height:44px}
    .ts-mini .ts-carte{padding:10px 11px}
    .ts-mini .ts-alt .ts-w{width:76px;font-size:11px}
    .ts-mini .ts-valeurs{width:80px;font-size:8.5px}
    .ts-overlay{overflow-y:auto}
    .ts-principal{flex-direction:column;padding:6px 12px 14px;gap:8px}
    .ts-colonne{width:100%;flex-direction:row;flex-wrap:wrap;overflow:visible}
    .ts-colonne .ts-recap{border-bottom:none;padding:4px 2px}
    .ts-colonne .ts-strip{flex-direction:row;flex-wrap:wrap;gap:6px}
    .ts-colonne .ts-case{width:42px;height:48px}
    .ts-corps{padding:0}
    .ts-carte{padding:12px 13px;border-radius:14px}
    .ts-tuile{width:36px;height:36px;font-size:16px}
    .ts-alt .ts-w{width:84px;font-size:12.5px}
    .ts-graphe{margin:0 12px 4px}
  }

  /* ---- v0.6.33 : mots longs — rien ne déborde du panneau ---- */
  .ts-coup-infos{min-width:0;flex:1 1 auto}
  .ts-tuiles{max-width:100%;justify-content:center}
  .ts-case .ts-mot{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .ts-cmp-qui{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  /* ---- v0.6.32 : légende repliée derrière un bouton info ---- */
  .ts-note-zone{margin-top:14px;text-align:center}
  .ts-info{width:28px;height:28px;border-radius:999px;border:none;cursor:pointer;
    background:#ffffff1f;color:#9fcfc0;display:inline-flex;align-items:center;justify-content:center;
    box-shadow:0 2px 0 #04272f73;transition:background .15s,transform .14s,color .15s}
  .ts-info:hover{background:#ffffff2e;transform:translateY(-2px);color:#e8fff5}
  .ts-info svg{width:15px;height:15px;display:block}
  /* ---- v0.6.31 : un seul lanceur sur mobile, bouton masqué panneau ouvert ---- */
  .ts-lanceur.ts-cache{display:none !important}
  /* ---- v0.6.31 : icônes du strip colorées comme les badges de verdict ---- */
  .ts-case.brillant .ts-glyph{color:#f2c867}
  .ts-case.meilleur .ts-glyph{color:#3f9d3a}
  .ts-case.bon .ts-glyph{color:#3f9d3a}
  .ts-case.correct .ts-glyph{color:#56bccb}
  .ts-case.imprecision .ts-glyph{color:#e5b953}
  .ts-case.manque .ts-glyph{color:#9fb7bd}
  .ts-case.gaffe .ts-glyph{color:#b73c3c}
  /* ---- v0.6.28 : bascule « Adversaire » dans les barres de menu ---- */
  .ts-toggle{display:inline-flex;align-items:center;gap:6px;padding:6px 11px;border-radius:999px;border:none;cursor:pointer;flex:none;
    background:#ffffff1f;color:#9fcfc0;font:800 11.5px/1 'Nunito',system-ui,sans-serif;letter-spacing:.3px;
    box-shadow:0 2px 0 #04272f73;transition:background .15s,transform .14s,color .15s}
  .ts-toggle:hover{transform:translateY(-2px)}
  .ts-toggle svg{width:12px;height:12px;display:block}
  .ts-toggle.on{background:#d14848;color:#fff}
  /* ---- bêta : sélecteur d'algorithme de classement ---- */
  .ts-critere{height:30px;border-radius:999px;border:1px solid #ffffff2e;background:#04272f;color:#e5b953;flex:none;
    font:800 11.5px/1 'Nunito',system-ui,sans-serif;letter-spacing:.3px;padding:0 12px;cursor:pointer;
    box-shadow:0 2px 0 #04272f73;transition:transform .14s,border-color .15s}
  .ts-critere:hover{transform:translateY(-2px);border-color:#e5b95388}
  .ts-critere option{background:#04272f;color:#e8fff5}
  /* ---- suggestor : panneau live ---- */
  #ts-live{left:auto;right:14px;top:64px;bottom:auto;width:min(330px,94vw);border-radius:14px;
    box-shadow:0 6px 0 #021b21;animation:ts-pop .25s ease}
  #ts-live .ts-mini-corps{display:block;padding:10px 12px;flex:none;overflow:visible}
  .ts-live-statut{font:800 11px/1.45 'Nunito',system-ui;color:#9fcfc0;padding:8px 12px;
    border-bottom:1px solid #17505f;background:#031e25;flex:none}
  .ts-sug{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;background:#031e25;
    border:1px solid #17505f;margin-bottom:6px;box-shadow:0 2px 0 #021b21}
  .ts-sug.top{border-color:#e5b953;box-shadow:0 2px 0 #021b21,0 0 0 2px #e5b95345}
  .ts-sug-r{font:900 11px/1 'Nunito',system-ui;color:#6d8b93;width:13px;flex:none}
  .ts-sug-w{font:900 15px/1 monospace;color:#e8fff5;flex:1;letter-spacing:1.5px;text-transform:uppercase}
  .ts-sug-e{font:700 11px/1 monospace;color:#9fcfc0;flex:none}
  .ts-live-vide{padding:14px 10px;text-align:center;color:#9fcfc0;font-size:12px}
  .ts-valeurs .ts-scrit{color:#e5b953}
  /* ---- v0.6.28 : icônes de verdict dans les strips de mots ---- */
  .ts-case .ts-glyph svg{width:19px;height:19px;display:block;margin:0 auto}
  .ts-mini-strip .ts-case .ts-glyph svg{width:15px;height:15px}
  /* ---- v0.6.28 : précision du panneau express sur une seule ligne ---- */
  .ts-mini-meta .ts-precision{flex-direction:row;align-items:baseline;gap:7px}
  .ts-mini-meta .ts-lib{font-size:9.5px;white-space:nowrap}
  /* ---- v0.6.28 : ligne adverse dans le classement d'un coup ---- */
  .ts-alt.adv{border-color:#f2c86766;background:#f2c8670d}
  .ts-alt.adv .ts-w i{color:#f2c867}
  `;

  // ==================== ICÔNES SVG (DA tusmo.xyz) ====================
  // Les emojis de verdict (👍 🧩 🎯) sont remplacés par de vraies icônes
  // vectorielles, dessinées dans la palette du jeu ; le rendu suit
  // currentColor, donc la couleur du badge qui les porte.
  const ICO_INNER = {
    pouce: '<path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>',
    cle: '<path d="m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4"/>',
    cible: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2.4"/><circle cx="12" cy="12" r="5" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/>',
    eclair: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z" fill="currentColor" stroke="none"/>',
    etoile: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="currentColor" stroke="none"/>',
    epees: '<polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"/><line x1="13" x2="19" y1="19" y2="13"/><line x1="16" x2="20" y1="16" y2="20"/><line x1="19" x2="21" y1="21" y2="19"/><polyline points="14.5 6.5 18 3 21 3 21 6 17.5 10"/><line x1="5" x2="9" y1="14" y2="18"/><line x1="7" x2="4" y1="17" y2="20"/><line x1="3" x2="5" y1="19" y2="21"/>',
    coche: '<polyline points="20 6 9 17 4 12"/>',
    croix: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    alerte: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    etincelles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'
  };
  // Réplique du favicon officiel de tusmo.xyz (carré rouge, rond jaune, T blanc).
  const ICO_LOGO = '<svg class="ts-logo" viewBox="0 0 64 64" aria-hidden="true"><rect x="2" y="2" width="60" height="60" rx="14" fill="#d14848"/><circle cx="46" cy="46" r="14" fill="#e5b953"/><text x="30" y="47" font-family="\'Nunito\',\'Arial Black\',sans-serif" font-size="40" font-weight="900" fill="#fff" text-anchor="middle">T</text></svg>';

  const ICO_GLYPHS = {
    '\ud83d\udc4d': 'pouce',
    '\ud83e\udde9': 'cle',
    '\ud83c\udfaf': 'cible',
    '\u26a1': 'eclair',
    '\u2694\uFE0F': 'epees',
    '\u2605': 'etoile',
    '\u2713\uFE0E': 'coche',
    '\u2717\uFE0E': 'croix',
    '??': 'alerte',
    '!!': 'etincelles',
    '\u24D8': 'info',
  };
  const ICO_PLEINS = new Set(['cible', 'eclair', 'etoile']);

  function icoSVG(g, attrs) {
    const nom = ICO_GLYPHS[g];
    if (!nom) return null;
    const traits = ICO_PLEINS.has(nom) ? '' : ' fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"';
    return `<svg viewBox="0 0 24 24"${attrs || ''}${traits}>${ICO_INNER[nom]}</svg>`;
  }

  function badgeHTML(v, mini) {
    const ico = icoSVG(v.glyph);
    return `<div class="ts-badge ${v.cls}${mini ? ' mini' : ''}" title="${v.label}">${ico || v.glyph}</div>`;
  }

  function barrePiste(valeur, cls) {
    return `<div class="ts-piste"><i class="${cls}" data-cible="${Math.round(valeur)}"></i></div>`;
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

  // Largeur de la barre de fréquence : valeur BRUTE du corpus quand elle
  // existe (échelle log 100 → 10^9), repli sur le rang sinon.
  function largeurFreqVal(mot, rang) {
    const v = freqVal ? freqVal.get(mot) : null;
    if (v) return Math.max(3, Math.min(100, 100 * (Math.log10(v) - 2) / 7));
    return largeurFreq(rang);
  }

  // ==================== BUILDERS DE CARTE (partagés revue / panneau latéral) ====================
  // La revue complète et le panneau express affichent EXACTEMENT la même
  // carte : un seul constructeur (htmlCarte), le panneau n'étant qu'une
  // version CSS compacte (.ts-mini) du même DOM.

  function altLigneAdv(av, res) {
    return `
      <div class="ts-alt adv">
        <div class="ts-rangnum">${av.rang != null ? '#' + av.rang.toLocaleString('fr-FR') : '—'}</div>
        ${badgeHTML(av.verdict, true)}
        <div class="ts-w">${av.mot}<i>← coup adverse</i></div>
        <div class="ts-mini-piste">
          ${barrePiste(largeurScore(av.E, res.Ebest), 'score')}
          ${barrePiste(largeurFreqVal(av.mot, rangDe(av.mot)), 'freq')}
        </div>
        <div class="ts-valeurs">E ${av.E.toFixed(2)}${av.rang != null ? ' · #' + av.rang.toLocaleString('fr-FR') : ''}</div>
        ${pastilleCand(av.cand)}
      </div>`;
  }

  function basculerNote(racine) {
    const note = racine.querySelector('#ts-note');
    if (note) note.style.display = note.style.display === 'none' ? 'block' : 'none';
  }

  // Mots longs (7 lettres et plus) : la rangée de tuiles ne doit jamais
  // déborder du panneau — on mesure le débordement réel et on rétrécit les
  // tuiles (et leur police) pour tenir sur une seule ligne, centrées.
  function ajusterTuiles(racine) {
    const l = racine.querySelector('.ts-tuiles');
    if (!l || l.children.length < 6 || l.scrollWidth <= l.clientWidth) return;
    const k = l.children.length;
    const gap = parseFloat(getComputedStyle(l).columnGap || getComputedStyle(l).gap) || 6;
    const w = Math.max(18, Math.floor((l.clientWidth - (k - 1) * gap) / k));
    for (const t of l.children) {
      t.style.width = w + 'px';
      t.style.height = w + 'px';
      t.style.fontSize = Math.max(9, Math.round(w * 0.44)) + 'px';
    }
  }

  function pastilleCand(c) {
    return `<div class="ts-cand${c ? '' : ' nc'}" title="${c ? 'Candidat possible à ce moment' : 'Pas candidat — ne peut pas être la solution ce coup'}">${c ? 'C' : 'NC'}</div>`;
  }

  function fmtScoreCrit(S) {
    if (S == null || !isFinite(S)) return '—';
    return Math.abs(S) >= 0.01 ? S.toFixed(3) : S.toExponential(1);
  }

  function altLigne(a, res) {
    const ereVal = a.ere != null ? a.ere : res.gainJoue;
    const sCrit = res.crit && res.crit !== 'eatt' && a.S != null
      ? ` · <span class="ts-scrit" title="Score ${res.critLabel} — plus bas = mieux">${res.crit} ${fmtScoreCrit(a.S)}</span>`
      : '';
    return `
      <div class="ts-alt${a.mot === res.meilleur ? ' meilleur' : ''}${a.joue ? ' joue' : ''}">
        <div class="ts-rangnum">#${a.rang}</div>
        ${badgeHTML(a.verdict, true)}
        <div class="ts-w">${a.mot}${a.joue ? '<i>← ton coup</i>' : (a.mot === res.meilleur ? '<i>le meilleur ici</i>' : '')}</div>
        <div class="ts-mini-piste">
          ${barrePiste(largeurScore(a.E, res.Ebest), 'score')}
          ${barrePiste(largeurFreqVal(a.mot, rangDe(a.mot)), 'freq')}
        </div>
        <div class="ts-valeurs">E ${a.E.toFixed(2)} · ERE ${ereVal != null ? ereVal.toFixed(2) : '—'}${sCrit}</div>
        ${pastilleCand(a.cand)}
      </div>`;
  }

  function htmlCarte(res, p, i, mini) {
    const n = p.attempts.length;
    const clsTuile = { 0: 'absent', 1: 'ok', 2: 'pres' };
    const tuiles = p.attempts[i].result.map((s, j) =>
      `<div class="ts-tuile ${clsTuile[s]}" style="animation-delay:${60 + j * 50}ms">${res.motJoue[j]}</div>`).join('');
    const dansTop = res.alternatives.some(a => a.joue);
    const altLignes = res.alternatives.map(a => altLigne(a, res)).join('') +
      (dansTop ? '' : `<div class="ts-gap">⋯ ton coup n'est pas dans le top 5</div>` +
        altLigne({ mot: res.motJoue, E: res.E, rang: res.rangE, verdict: res.verdict, cand: res.candJoue, S: res.S, joue: true }, res)) +
      (comparActif && res.advCoup ? altLigneAdv(res.advCoup, res) : '');
    return `
      <div class="ts-nav">
        <button class="ts-fleche" id="ts-prev" ${i === 0 ? 'disabled' : ''} title="Coup précédent (←)">‹</button>
        <div class="ts-progress"><i style="width:${Math.round(100 * (i + 1) / n)}%"></i></div>
        <div class="ts-compte">Coup ${i + 1} / ${n}</div>
        <button class="ts-fleche" id="ts-next" ${i === n - 1 ? 'disabled' : ''} title="Coup suivant (→)">›</button>
      </div>
      <div class="ts-coup">
        ${badgeHTML(res.verdict)}
        <div class="ts-coup-infos">
          <div class="ts-tuiles">${tuiles}</div>
          <div class="ts-verdictlabel">${res.verdict.label}${res.gagne ? ` · coup gagnant ${icoSVG('🎯', ' width="13" height="13" style="vertical-align:-2px"')}` : ''} · ${res.nbCandidats} candidat(s) possible(s) à ce moment${mini ? ` · <span title="Précision du coup : 100 % au top 1, étalée linéairement par écart au meilleur">${Math.round(precisionCoup(res.verdict.cls, res.delta))} %</span>` : ''}</div>
        </div>
        ${pastilleCand(res.candJoue)}${mini ? '' : `
        <div class="ts-delta ${res.verdict.cls}" title="Précision du coup : 100 % au top 1, étalée linéairement par écart au meilleur">Δ ${res.delta.toFixed(2)} · ${Math.round(precisionCoup(res.verdict.cls, res.delta))}%</div>`}
      </div>
      <div class="ts-bloc">
        <div class="ts-barre-titre"><b>Score eatt</b><span>${res.E.toFixed(2)} coups attendus (meilleur : ${res.Ebest.toFixed(2)})</span></div>
        ${barrePiste(largeurScore(res.E, res.Ebest), 'score')}
      </div>
      <div class="ts-bloc">
        <div class="ts-barre-titre"><b>Fréquence du mot</b><span title="Espace résiduel effectif — masse de lettres fréquentes éliminée en espérance par ton coup">ERE ${res.gainJoue != null ? res.gainJoue.toFixed(2) : '—'}</span></div>
        ${barrePiste(largeurFreqVal(res.motJoue, res.rang), 'freq')}
      </div>
      <div class="ts-rangligne">${res.rangE <= 1 ? "C'était la <b>meilleure option</b> du dictionnaire" : `<b>${res.rangE}<sup>e</sup> meilleure option</b> sur ${res.nbAnalyses.toLocaleString('fr-FR')} mots évalués`}${res.crit && res.crit !== 'eatt' ? ` <span title="Classement actif : ${res.critLabel}">— classement ${res.critLabel}</span>` : ''}</div>
      <div class="ts-alt-titre">${res.crit && res.crit !== 'eatt' ? `Top 5 — classement ${res.critLabel}` : 'Top 5 des meilleures options'} <span>sur ${res.nbAnalyses.toLocaleString('fr-FR')} mots évalués</span></div>
      ${altLignes || '<div class="ts-erreur">Analyse indisponible pour ce coup.</div>'}
      <div class="ts-note-zone">
        <button class="ts-info" id="ts-info" title="L\u00e9gende : verdicts, candidats, barres">${icoSVG('\u24D8')}</button>
        <div class="ts-note" id="ts-note" style="display:none">${icoSVG('!!')} brillant · ${icoSVG('★')} meilleur · ${icoSVG('✓︎')} bon · ${icoSVG('👍')} correct · ${icoSVG('🧩')} forcé (trouvé, seul candidat) · ${icoSVG('?!')} imprécision · ${icoSVG('✗︎')} coup manqué · ${icoSVG('??')} gaffe &nbsp;—&nbsp; <b style="color:#3f9d3a">C</b> candidat possible · <b style="color:#9fb7bd">NC</b> hors candidats (bonus de classement à partir du coup 2 seulement) &nbsp;—&nbsp; à score égal, départage par les lettres éliminées (pondérées fréquence) &nbsp;—&nbsp; barre haute : score eatt · barre basse : fréquence (log) · ← → pour naviguer</div>
      </div>
    `;
  }

  // ==================== UI : OVERLAY ====================
  // Bascule « Adversaire » (barre de menu de la revue ET du panneau express) :
  // ON = revue comparative (données adverse incluses, extraction lancée si
  // besoin), OFF = revue classique (le joueur seul). OFF par défaut : la
  // comparaison n'apparaît que sur clic volontaire sur la bascule.
  let comparActif = false;

  let overlayEl = null;

  function mettreAJourLanceur(pret) {
    const btn = document.getElementById('ts-lanceur');
    if (btn) {
      btn.classList.toggle('ts-pret', !!pret);
      const pastille = btn.querySelector('.ts-pastille');
      if (pastille) pastille.textContent = pret ? '1' : '·';
    }
    const mini = document.getElementById('ts-lanceur-mini');
    if (mini) mini.classList.toggle('ts-pret', !!pret);
    // Mobile : un seul lanceur (revue express) — la revue complète prend tout
    // l'écran, elle reste accessible depuis le panneau express. Le lanceur
    // express s'efface quand un panneau est ouvert (il chevaucherait la croix
    // et la bascule « Adversaire »).
    if (btn) btn.classList.toggle('ts-cache', estMobile());
    if (mini) mini.classList.toggle('ts-cache', overlayOuvert || miniOuvert);
    majTogglesCompar();
  }

  function ouvrirOverlay() {
    if (overlayEl) fermerOverlay();
    fermerMini();
    idxAffiche = 0;
    revueIdx = 0;
    if (revues.length) { partieFinie = revues[0]; analyses = partieFinie.analyses; }
    overlayOuvert = true;
    overlayEl = document.createElement('div');
    overlayEl.className = 'ts-overlay';
    overlayEl.innerHTML = `
      <div class="ts-head">
        <div>
          <div class="ts-titre">${ICO_LOGO} Revue de partie</div>
          <div class="ts-sous" id="ts-sous">Préparation…</div>
        </div>
        <select class="ts-critere" id="ts-critere" title="Algorithme de classement : le top 5, les rangs, le « ★ meilleur » et Δ suivent ce critère. E et les barres restent en coups attendus (eatt) pour comparer.">${Object.entries(CRITERES).map(([id, c]) => `<option value="${id}"${id === critereActif ? ' selected' : ''}>${c.label}</option>`).join('')}</select>
        <button class="ts-toggle" id="ts-compar-toggle" style="display:none" title="Afficher ou masquer la comparaison avec l'adversaire">${icoSVG('\u2694\uFE0F', ' width="12" height="12"')}<span>Adversaire</span></button>
        <button class="ts-fermer" id="ts-fermer" title="Fermer (Échap)">✕</button>
      </div>
      <div class="ts-chargement" id="ts-chargement">
        <div class="ts-charg-titre">Analyse de la manche en cours…</div>
        <div class="ts-charg-sol" id="ts-charg-sol"></div>
        <div class="ts-graphe" id="ts-graphe"></div>
        <div class="ts-charg-statut" id="ts-charg-statut">Préparation…</div>
      </div>
      <div id="ts-revue" style="display:none">
        <div class="ts-onglets" id="ts-onglets"></div>
        <div id="ts-compar" style="display:none"></div>
        <div class="ts-principal">
          <div class="ts-colonne">
            <div class="ts-recap" id="ts-recap"></div>
            <div class="ts-strip" id="ts-strip"></div>
          </div>
          <div class="ts-corps"><div class="ts-carte" id="ts-carte"></div></div>
        </div>
      </div>
    `;
    document.body.appendChild(overlayEl);
    overlayEl.querySelector('#ts-fermer').onclick = fermerOverlay;
    const selCrit = overlayEl.querySelector('#ts-critere');
    if (selCrit) selCrit.onchange = () => changerCriterium(selCrit.value);
    const tog = overlayEl.querySelector('#ts-compar-toggle');
    if (tog) tog.onclick = basculerCompar;
    majTogglesCompar();
    mettreAJourLanceur(!!partieFinie);
    document.addEventListener('keydown', touchesGlobales);
    const tok = ++analyseToken;
    analyseAuto(tok);
  }

  function fermerOverlay() {
    overlayOuvert = false;
    chargementEnCours = false;
    analyseToken++;
    if (overlayEl) { overlayEl.remove(); overlayEl = null; }
    document.removeEventListener('keydown', touchesGlobales);
    mettreAJourLanceur(!!partieFinie);
  }

  // ==================== UI : PANNEAU EXPRESS (DUEL) ====================
  // Revue concise qui s'affiche À GAUCHE de l'écran, entre les manches d'un
  // duel : le joueur consulte sans quitter la page. Jamais persistant —
  // uniquement sur clic du bouton sous le lanceur, et il se FERME dès qu'une
  // nouvelle manche commence (pas de distraction, pas de triche). À CHAQUE
  // ouverture, la courbe d'espérance (toi vs bot) s'anime coup par coup comme
  // pour la revue complète, tient 1,5 s une fois finie puis laisse place au
  // contenu ; ré-ouverture d'une manche déjà analysée : valeurs précalculées,
  // la courbe complète s'affiche aussitôt. Les analyses REUSENT le cache de
  // la revue complète : l'ouvrir ensuite est instantané.
  // ==================== COMPARAISON AVEC L'ADVERSAIRE (draft) ====================
  // Candidats restants après CHAQUE coup des deux camps (même solution, même
  // pool, feedbacks différents) : qui a resserré l'étau le plus vite.
  function fmtNb(n) {
    if (n >= 10000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(n);
  }
  // Mini-tuiles colorées d'un essai (résultat VRAI du plateau) : réutilise
  // le code couleur Tusmo des .ts-tuile (rouge = bien placé, orange = mal
  // placé, gris = absent) en format compact pour les lignes adverses.
  function htmlTuilesAdv(a) {
    const cls = { 0: 'absent', 1: 'ok', 2: 'pres' };
    const res = a.result || [];
    return `<span class="ts-mini-tuiles">${[...a.word].map((l, j) =>
      `<i class="${cls[res[j]] !== undefined ? cls[res[j]] : 'absent'}">${l}</i>`).join('')}</span>`;
  }
  function restantsApres(seq, p) {
    const pool = poolPour(p.k, p.lettre);
    const codesSol = Uint8Array.from(p.solution, c => c.charCodeAt(0) - 97);
    let rem = pool.filter(m => solutionsSet.has(m.w));
    const out = [];
    for (let i = 0; i < seq.length; i++) {
      if (!rem.length) rem = repliSequence(pool, seq, p.solution, i);
      if (!rem.length) { out.push(0); continue; }
      const a = seq[i];
      const item = { w: a.word, codes: Uint8Array.from(a.word, c => c.charCodeAt(0) - 97) };
      rem = filtreParCode(rem, item, feedbackCode(item.codes, codesSol, p.k), p.k);
      if (!rem.length) rem = repliSequence(pool, seq, p.solution, i + 1);
      out.push(rem.length);
    }
    return out;
  }
  function htmlCompar(p) {
    if (!p.adv || !p.adv.length || !dico || !solutionsSet) return '';
    try {
      const rJ = restantsApres(p.attempts, p);
      const rA = restantsApres(p.adv, p);
      const n = Math.max(p.attempts.length, p.adv.length);
      let toi = 0, lui = 0;
      const lignes = [];
      for (let i = 0; i < n; i++) {
        const j = p.attempts[i], a = p.adv[i];
        const ej = rJ[i], ea = rA[i];
        let fl = '';
        if (ej != null && ea != null) {
          if (ej < ea) { toi++; fl = '<i class="av">◀</i>'; }
          else if (ea < ej) { lui++; fl = '<i class="des">▶</i>'; }
          else fl = '<i class="egal">=</i>';
        }
        const demi = (qui, essai, reste, marque) => `<div class="ts-cmp-h${marque ? ' top' : ''}">${marque || ''}<span class="ts-cmp-qui">${qui}</span><span class="ts-cmp-t">${essai ? htmlTuilesAdv(essai) : '—'}</span><b>${reste != null ? fmtNb(reste) : ''}</b></div>`;
        const luiMeilleur = ej != null && ea != null && ea < ej;
        lignes.push('<div class="ts-cmp-l">' + (luiMeilleur
          ? demi('lui', a, ea, fl) + demi('toi', j, ej, '')
          : demi('toi', j, ej, fl) + demi('lui', a, ea, '')) + '</div>');
      }
      const bilan = toi === lui ? 'égalité' : (toi > lui ? 'avantage à toi' : 'avantage à lui');
      return `<div class="ts-cmp">
        <div class="ts-cmp-titre">Toi vs adversaire <span>${toi} × ◀ · ${lui} × ▶ — ${bilan}</span></div>
        ${lignes.join('')}
        <div class="ts-cmp-note">meilleur coup de l'échange en haut · chiffre = candidats restants après le coup</div>
      </div>`;
    } catch (e) { return ''; }
  }

  // Comparaison Toi vs adversaire dans la REVUE COMPLÈTE (jusqu'ici réservée
  // au panneau express) : section pleine largeur entre les onglets et le
  // corps, masquée hors duel ou sans données adverses.
  function majCompar() {
    if (!overlayEl || !partieFinie) return;
    const box = overlayEl.querySelector('#ts-compar');
    if (!box) return;
    const h = (comparActif && partieFinie.duel) ? htmlCompar(partieFinie) : '';
    box.innerHTML = h;
    box.style.display = h ? '' : 'none';
  }

  // Clic sur la bascule « Adversaire » : ON en duel sans données adverses
  // lance l'extraction (le toggle affiche l'état) ; sinon on rafraîchit la
  // section de comparaison et la carte affichée (ligne adverse à ajouter ou
  // retirer dans le classement du coup).
  function basculerCompar() {
    comparActif = !comparActif;
    majTogglesCompar();
    majCompar();
    majMiniCompar();
    const advSpan = miniEl && miniEl.querySelector('#ts-mini-adv');
    if (advSpan) advSpan.style.display = comparActif ? '' : 'none';
    if (comparActif && partieFinie && partieFinie.duel && !(partieFinie.adv && partieFinie.adv.length)) {
      analyserComparative();
      return;
    }
    if (overlayEl && !chargementEnCours) rendreCarte();
    if (miniOuvert && miniEl && !chargementMini) rendreMiniCarte(++miniToken);
  }

  function majTogglesCompar() {
    const duel = !!(partieFinie && partieFinie.duel);
    for (const id of ['ts-compar-toggle', 'ts-mini-toggle']) {
      const t = document.getElementById(id);
      if (!t) continue;
      t.style.display = duel ? '' : 'none';
      t.classList.toggle('on', comparActif);
    }
  }

  function majMiniCompar() {
    if (!miniEl || !partieFinie) return;
    const box = miniEl.querySelector('#ts-mini-compar');
    if (!box) return;
    const h = (comparActif && partieFinie.duel) ? htmlCompar(partieFinie) : '';
    box.innerHTML = h;
    box.style.display = h ? '' : 'none';
  }

  let miniEl = null;
  let miniOuvert = false;
  let miniToken = 0;
  let miniIdx = 0;
  let chargementMini = false;

  function fermerMini() {
    miniOuvert = false;
    chargementMini = false;
    miniToken++;
    if (miniEl) { miniEl.remove(); miniEl = null; }
    document.removeEventListener('keydown', touchesMini);
    mettreAJourLanceur(!!partieFinie);
  }

  function touchesMini(e) {
    if (e.key === 'Escape' && !overlayOuvert) fermerMini();
    else if (e.key === 'ArrowLeft' && !chargementMini) naviguerMini(-1);
    else if (e.key === 'ArrowRight' && !chargementMini) naviguerMini(1);
  }

  function basculerMini() {
    if (miniOuvert) { fermerMini(); return; }
    if (!partieFinie || overlayOuvert) return;
    miniOuvert = true;
    miniIdx = 0;
    const tok = ++miniToken;
    miniEl = document.createElement('div');
    miniEl.className = 'ts-mini';
    miniEl.id = 'ts-mini';
    document.body.appendChild(miniEl);
    document.addEventListener('keydown', touchesMini);
    rendreMini(tok);
    mettreAJourLanceur(!!partieFinie);
  }

  function naviguerMini(dir) {
    if (!miniEl || !partieFinie || chargementMini) return;
    const n = partieFinie.attempts.length;
    const cible = miniIdx + dir;
    if (cible < 0 || cible >= n) return;
    miniIdx = cible;
    majMiniStrip();
    rendreMiniCarte(++miniToken);
  }

  function majMiniStrip() {
    if (!miniEl || !partieFinie) return;
    const strip = miniEl.querySelector('#ts-mini-strip');
    if (!strip) return;
    strip.innerHTML = '';
    partieFinie.attempts.forEach((a, i) => {
      const cached = analyses.get(i);
      const div = document.createElement('div');
      div.className = 'ts-case' + (i === miniIdx ? ' active' : '') + (cached ? ' ' + cached.verdict.cls : '');
      div.innerHTML = `<div class="ts-glyph">${cached ? (icoSVG(cached.verdict.glyph) || cached.verdict.glyph) : '…'}</div>
        <div class="ts-mot">${a.word}</div><div class="ts-num">#${i + 1}</div>`;
      div.onclick = () => { if (miniIdx !== i) { miniIdx = i; majMiniStrip(); rendreMiniCarte(++miniToken); } };
      strip.appendChild(div);
    });
    majMiniMeta();
  }

  function majMiniMeta() {
    const el = miniEl && miniEl.querySelector('#ts-mini-precision');
    const lib = miniEl && miniEl.querySelector('#ts-mini-precision-lib');
    if (!el || !partieFinie) return;
    const n = partieFinie.attempts.length;
    let done = 0, sum = 0;
    for (let i = 0; i < n; i++) {
      const a = analyses.get(i);
      if (!a) continue;
      done++;
      sum += precisionCoup(a.verdict.cls, a.delta);
    }
    el.textContent = done ? Math.round(sum / done) + '%' : '…';
    if (lib) lib.innerHTML = `précision · ${done}/${n} coups`;
  }

  function rendreMini(tok) {
    if (!miniEl || tok !== miniToken || !partieFinie) return;
    const p = partieFinie;
    const adv = p.adv && p.adv.length ? p.adv : null;
    const gagneDuel = p.trouve && adv && p.attempts.length <= adv.length;
    miniEl.innerHTML = `
      <div class="ts-mini-head">
        <div>
          <div class="ts-mini-titre"><span style="color:#f2c867;display:inline-flex;vertical-align:-2px">${icoSVG('\u26a1', ' width="13" height="13"')}</span> Revue express</div>
          <div class="ts-mini-sol">« ${p.solution} » · ${p.trouve ? `trouvé en ${p.attempts.length} coup(s)` : `raté — ${p.attempts.length} coup(s)`}</div>
        </div>
        ${p.duel ? `<button class="ts-toggle" id="ts-mini-toggle" style="display:none" title="Afficher ou masquer la comparaison avec l'adversaire">${icoSVG('\u2694\uFE0F', ' width="12" height="12"')}<span>Adversaire</span></button>` : ''}
        <select class="ts-critere" id="ts-mini-critere" title="Algorithme de classement : le top 5, les rangs et les verdicts suivent ce critère.">${Object.entries(CRITERES).map(([id, c]) => `<option value="${id}"${id === critereActif ? ' selected' : ''}>${c.label}</option>`).join('')}</select>
        <button class="ts-mini-fermer" id="ts-mini-close" title="Fermer (Échap)">✕</button>
      </div>
      <div class="ts-mini-charg" id="ts-mini-charg">
        <div class="ts-charg-titre">Analyse de la manche…</div>
        <div class="ts-charg-sol">Solution « ${p.solution} »</div>
        <div class="ts-graphe" id="ts-mini-graphe"></div>
        <div class="ts-charg-statut" id="ts-mini-statut">Préparation…</div>
      </div>
      <div class="ts-mini-corps" id="ts-mini-corps" style="display:none">
        <div class="ts-mini-meta">
          <div class="ts-precision">
            <div class="ts-val" id="ts-mini-precision">…</div>
            <div class="ts-lib" id="ts-mini-precision-lib">précision</div>
          </div>
          ${adv ? `<span class="ts-mini-adv${gagneDuel ? ' gagne' : ''}" id="ts-mini-adv" style="display:${comparActif ? '' : 'none'}" title="Essais de l'adversaire">Adversaire : ${adv.map(a => htmlTuilesAdv(a)).join(' ')}</span>` : ''}
        </div>
        <div class="ts-mini-strip" id="ts-mini-strip"></div>
        <div id="ts-mini-compar" style="display:none"></div>
        <div class="ts-mini-carte" id="ts-mini-carte"></div>
      </div>
      <div class="ts-mini-pied"><button class="ts-mini-btn" id="ts-mini-full">🔎 Ouvrir la revue complète</button></div>
    `;
    miniEl.querySelector('#ts-mini-close').onclick = fermerMini;
    const selCritMini = miniEl.querySelector('#ts-mini-critere');
    if (selCritMini) selCritMini.onchange = () => changerCriterium(selCritMini.value);
    miniEl.querySelector('#ts-mini-full').onclick = () => { fermerMini(); ouvrirOverlay(); };
    const togMini = miniEl.querySelector('#ts-mini-toggle');
    if (togMini) togMini.onclick = basculerCompar;
    majTogglesCompar();
    demarrerMiniCharg(tok);
  }

  async function rendreMiniCarte(tok) {
    const box = miniEl && miniEl.querySelector('#ts-mini-carte');
    if (!box || !partieFinie || tok !== miniToken) return;
    const p = partieFinie;
    const i = miniIdx;
    box.innerHTML = `<div class="ts-spinner"><div class="ts-roue"></div><div id="ts-mini-maj">Analyse du coup ${i + 1}…</div></div>`;
    const majTxt = (txt) => { const el = box.querySelector('#ts-mini-maj'); if (el) el.textContent = txt; };
    let res = null;
    try { res = await analyserCoup(i, p, majTxt); } catch (e) { res = null; }
    if (!miniEl || tok !== miniToken || miniIdx !== i) return;
    if (!res) {
      box.innerHTML = '<div class="ts-erreur">Analyse indisponible pour ce coup (mot hors dictionnaire ?).</div>';
      return;
    }
    box.innerHTML = '<div class="ts-carte">' + htmlCarte(res, p, i, true) + '</div>';
    box.querySelector('#ts-prev').onclick = () => naviguerMini(-1);
    box.querySelector('#ts-next').onclick = () => naviguerMini(1);
    box.querySelector('#ts-info').onclick = () => basculerNote(box);
    ajusterTuiles(box);
    const animerPistes = () => {
      box.querySelectorAll('.ts-piste i').forEach(el => { el.style.width = el.dataset.cible + '%'; });
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(animerPistes); else animerPistes();
  }

  // Écran de chargement du panneau : la courbe se construit coup par coup à
  // CHAQUE ouverture (ré-ouverture d'une manche déjà analysée : valeurs
  // précalculées → courbe complète affichée aussitôt), tient 1,5 s une fois
  // terminée puis laisse place au contenu.
  async function demarrerMiniCharg(tok) {
    const p = partieFinie;
    const n = p.attempts.length;
    chargementMini = true;
    const majTxt = (t) => { const el = miniEl && miniEl.querySelector('#ts-mini-statut'); if (el) el.textContent = t; };
    try {
      const dejaPrete = p.analyses.size >= n && p.botSim && p.botSim.fini;
      if (!dejaPrete) {
        await chargerDonnees(majTxt);
        for (let i = 0; i < n; i++) {
          if (!miniEl || tok !== miniToken) return;
          majTxt(`Analyse du coup ${i + 1}/${n}…`);
          await Promise.all([analyserCoup(i, p, majTxt), avancerBot(p, 1)]);
          if (!miniEl || tok !== miniToken) return;
          majGrapheMini();
        }
        majTxt('Simulation du bot parfait…');
        await avancerBot(p, Infinity);
        if (!miniEl || tok !== miniToken) return;
        majGrapheMini();
      } else {
        majGrapheMini();
      }
      // Tenue 1,5 s APRÈS l'affichage effectif du graphe complet : on attend
      // le paint (double rAF) avant de démarrer le compte.
      await new Promise(r => typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => requestAnimationFrame(r)) : setTimeout(r, 30));
      if (!miniEl || tok !== miniToken) return;
      await new Promise(r => setTimeout(r, 1500));
    } catch (e) {
      // Une erreur ne doit JAMAIS laisser l'écran de chargement collé.
      log('❌ analyse mini:', e);
    }
    revelerMini(tok);
  }

  function revelerMini(tok) {
    chargementMini = false;
    if (!miniEl || tok !== miniToken) return;
    const ch = miniEl.querySelector('#ts-mini-charg');
    const corps = miniEl.querySelector('#ts-mini-corps');
    if (corps) corps.style.display = '';
    if (ch) {
      ch.classList.add('ts-fadeout');
      setTimeout(() => { if (ch.isConnected) ch.remove(); }, 480);
    }
    majMiniStrip();
    majMiniCompar();
    rendreMiniCarte(miniToken);
  }

  function touchesGlobales(e) {
    if (!overlayOuvert) return;
    if (e.key === 'Escape') fermerOverlay();
    else if (chargementEnCours) return; // pas de navigation pendant le chargement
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

  function majSous() {
    if (!overlayEl || !partieFinie) return;
    const p = partieFinie;
    const trouveTxt = (p.trouve === false)
      ? `non trouvée — ${p.attempts.length} coup(s)`
      : `trouvée en ${p.attempts.length} coup(s)`;
    overlayEl.querySelector('#ts-sous').innerHTML =
      `Solution <span class="ts-sol">« ${p.solution} »</span> · ${p.k} lettres, départ « ${p.lettre} » · ${trouveTxt}`;
    majOnglets();
  }

  function majOnglets() {
    if (!overlayEl) return;
    const el = overlayEl.querySelector('#ts-onglets');
    if (!el) return;
    if (revues.length <= 1) { el.style.display = 'none'; el.innerHTML = ''; return; }
    el.style.display = 'flex';
    el.innerHTML = revues.map((r, j) =>
      `<div class="ts-onglet${j === revueIdx ? ' active' : ''}" data-j="${j}">« ${r.solution} » · ${r.attempts.length} coup(s)</div>`).join('');
    el.querySelectorAll('.ts-onglet').forEach(o => {
      o.onclick = () => changerRevue(Number(o.dataset.j));
    });
  }

  function changerRevue(j) {
    if (j < 0 || j >= revues.length || j === revueIdx) return;
    revueIdx = j;
    partieFinie = revues[j];
    analyses = partieFinie.analyses;
    idxAffiche = 0;
    majSous();
    majStrip();
    majRecap();
    majCompar();
    majTogglesCompar();
    rendreCarte();
  }

  function rendreTout() {
    if (!overlayEl || !partieFinie) return;
    majSous();
    majStrip();
    majRecap();
    majCompar();
    majTogglesCompar();
    rendreCarte();
  }

  async function rendreCarte() {
    const carte = overlayEl.querySelector('#ts-carte');
    if (!carte || !partieFinie) return;
    const p = partieFinie;
    const i = idxAffiche;
    const n = p.attempts.length;
    const spinner = `<div class="ts-spinner"><div class="ts-roue"></div><div id="ts-maj">Préparation de l'analyse…</div></div>`;
    carte.innerHTML = `
      <div class="ts-nav">
        <button class="ts-fleche" id="ts-prev" ${i === 0 ? 'disabled' : ''} title="Coup précédent (←)">‹</button>
        <div class="ts-progress"><i style="width:${Math.round(100 * (i + 1) / n)}%"></i></div>
        <div class="ts-compte">Coup ${i + 1} / ${n}</div>
        <button class="ts-fleche" id="ts-next" ${i === n - 1 ? 'disabled' : ''} title="Coup suivant (→)">›</button>
      </div>
      ${spinner}
    `;
    carte.querySelector('#ts-prev').onclick = () => naviguer(-1);
    carte.querySelector('#ts-next').onclick = () => naviguer(1);

    const maj = (txt) => {
      const el = carte.querySelector('#ts-maj');
      if (el) el.textContent = txt;
    };
    const res = await analyserCoup(i, p, maj);
    // L'utilisateur a pu naviguer pendant le calcul : on abandonne le rendu.
    if (!overlayEl || idxAffiche !== i) return;
    if (!res) {
      carte.innerHTML = '<div class="ts-erreur">Analyse indisponible pour ce coup (mot hors dictionnaire ?).</div>';
      return;
    }

    carte.innerHTML = htmlCarte(res, p, i);

    carte.querySelector('#ts-prev').onclick = () => naviguer(-1);
    carte.querySelector('#ts-next').onclick = () => naviguer(1);
    carte.querySelector('#ts-info').onclick = () => basculerNote(carte);
    ajusterTuiles(carte);
    // Animation des barres : partir de 0 puis atteindre la cible.
    requestAnimationFrame(() => {
      carte.querySelectorAll('.ts-piste i').forEach(el => { el.style.width = el.dataset.cible + '%'; });
    });
    majStrip();
    majRecap();
  }

  function majStrip() {
    if (!overlayEl || !partieFinie) return;
    const strip = overlayEl.querySelector('#ts-strip');
    if (!strip) return;
    strip.innerHTML = '';
    partieFinie.attempts.forEach((a, i) => {
      const cached = analyses.get(i);
      const div = document.createElement('div');
      div.className = 'ts-case' + (i === idxAffiche ? ' active' : '') + (cached ? ' ' + cached.verdict.cls : '');
      div.innerHTML = `<div class="ts-glyph">${cached ? (icoSVG(cached.verdict.glyph) || cached.verdict.glyph) : '…'}</div>
        <div class="ts-mot">${a.word}</div><div class="ts-num">#${i + 1}</div>`;
      div.onclick = () => { idxAffiche = i; rendreTout(); };
      strip.appendChild(div);
    });
  }

  // Précision CONTINUE d'un coup, étalée par SCORE (delta au meilleur) et non
  // par classement : tous les mots au même delta reçoivent le même pourcentage.
  // Paliers alignés sur les cotes : top 1 = 100, meilleur 96–100, bon 85–95,
  // correct 70–85, imprécision 40–70 ; manqué et gaffe gardent un plancher.
  function precisionCoup(cls, delta) {
    if (cls === 'brillant') return 100;
    if (cls === 'manque') return 32;
    if (cls === 'gaffe') return 15;
    const d = Math.max(0, delta);
    const paliers = [
      { jusqu: EPS, haut: 100, bas: 96 },
      { jusqu: SEUIL_BON, haut: 95, bas: 85 },
      { jusqu: SEUIL_CORRECT, haut: 85, bas: 70 },
      { jusqu: SEUIL_IMPRECISION, haut: 70, bas: 40 },
    ];
    for (const p of paliers) {
      if (d <= p.jusqu) return p.haut - (p.haut - p.bas) * d / p.jusqu;
    }
    return 40;
  }

  function majRecap() {
    if (!overlayEl || !partieFinie) return;
    const box = overlayEl.querySelector('#ts-recap');
    if (!box) return;
    const n = partieFinie.attempts.length;
    let done = 0, sum = 0;
    for (let i = 0; i < n; i++) {
      const a = analyses.get(i);
      if (!a) continue;
      done++;
      sum += precisionCoup(a.verdict.cls, a.delta);
    }
    const precision = done ? Math.round(sum / done) : null;
    box.innerHTML = `
      <div class="ts-precision">
        <div class="ts-val">${precision === null ? '…' : precision + '%'}</div>
        <div class="ts-lib">précision<br>${done}/${n} coups analysés</div>
      </div>
    `;
  }

  // ==================== SIMULATION DU BOT PARFAIT ====================
  // Indépendante du chemin du joueur : elle ne dépend QUE de la solution
  // finale. Le bot rejoue sa propre partie — ouverture précalculée (même table
  // que le solveur) au coup 1, puis eatt optimal, avec la garantie de fin
  // (candidats seulement quand restants ≤ coups restants). Incrémental : chaque
  // appel avance d'au plus maxEtapes coups, et le graphe se met à jour au fil
  // de l'eau.
  async function avancerBot(p, maxEtapes) {
    if (!dico || !solutionsSet) await chargerDonnees(() => {});
    const solNorm = normaliserMot(p.solution);
    injecterSiAbsent(solNorm, true);
    if (solNorm) p.solution = solNorm;
    if (!p.botSim) p.botSim = { pts: [], rem: null, t: 0, fini: false };
    const sim = p.botSim;
    if (sim.fini) return;
    if (!sim.rem) sim.rem = poolPour(p.k, p.lettre).filter(m => solutionsSet.has(m.w));
    if (!sim.rem.length) sim.rem = repliSequence(poolPour(p.k, p.lettre), [], p.solution, 0);
    const codesSol = Uint8Array.from(p.solution, c => c.charCodeAt(0) - 97);
    let etapes = 0;
    while (!sim.fini && sim.t < MAX_ATTEMPTS && etapes < maxEtapes) {
      if (!sim.rem.length) break;
      const t = sim.t;
      const restants = MAX_ATTEMPTS - t;
      let choix = null;
      const ouverture = t === 0 && tableOuvreurs ? (tableOuvreurs[p.k + p.lettre] || {}).w1 : null;
      if (ouverture) choix = ouverture;
      else {
        const scan = eattTop(sim.rem.length <= restants ? sim.rem : poolPour(p.k, p.lettre), sim.rem, p.k, restants, 1);
        if (!scan.top.length) break;
        choix = scan.top[0].mot.w;
      }
      // Coup gagnant du bot : E = 1 exactement (partie finie) → point à 0.
      sim.pts.push({ E: choix === p.solution ? 1 : eDuMot(choix, sim.rem, p.k).E, mot: choix });
      if (choix === p.solution) { sim.fini = true; break; }
      const item = { w: choix, codes: Uint8Array.from(choix, c => c.charCodeAt(0) - 97) };
      sim.rem = filtreParCode(sim.rem, item, feedbackCode(item.codes, codesSol, p.k), p.k);
      if (!sim.rem.length) sim.rem = repliSequence(poolPour(p.k, p.lettre), sim.pts, p.solution, sim.pts.length);
      sim.t++;
      etapes++;
      if (revues[revueIdx] === p) majGraphe();
      if (miniOuvert && miniEl) majGrapheMini();
      await new Promise(r => setTimeout(r, 0));
    }
    if (sim.t >= MAX_ATTEMPTS || !sim.rem.length) sim.fini = true;
    // Simulation terminée : le pool de candidats (des dizaines de milliers
    // d'objets) ne sert plus — libéré, seuls les points de la courbe restent.
    if (sim.fini) sim.rem = null;
  }

  // ==================== GRAPHE LIVE : ESPÉRANCE COUP PAR COUP ====================
  // Deux courbes qui se construisent au fil de l'analyse : l'espérance de coups
  // RESTANTS (y compris le coup en cours) pour les mots du joueur, et pour le
  // bot parfait — simulé en autonomie sur la solution, sans tenir compte des
  // coups du joueur. Un coup qui n'a rien apporté se voit immédiatement
  // : la courbe du joueur stagne alors que celle du bot plonge.
  const COULEUR_VERDICT = { brillant: '#f2c867', meilleur: '#3f9d3a', bon: '#3f9d3a', correct: '#56bccb', imprecision: '#e5b953', manque: '#9fb7bd', gaffe: '#b73c3c' };
  // Dessin du graphe dans n'importe quel conteneur : l'overlay (720×150) et
  // le panneau express (470×150) partagent EXACTEMENT la même courbe.
  function dessinerGraphe(box, W, H) {
    if (!box || !partieFinie) return;
    const p = partieFinie;
    const n = p.attempts.length;
    const ML = 36, MR = 16, MT = 20, MB = 24;
    const PW = W - ML - MR, PH = H - MT - MB;
    // On trace E − 1 : les coups attendus APRÈS ce coup. Le coup qui trouve la
    // solution (E = 1) tombe alors exactement à 0 — la courbe « se termine »
    // visuellement quand le mot est trouvé, pour le joueur comme pour le bot.
    const jPts = [];
    for (let i = 0; i < n; i++) {
      const a = analyses.get(i);
      // Coup gagnant : E forcé à 1 (partie terminée) → la courbe touche 0 même
      // si le mot était tombé « par chance » parmi plusieurs candidats.
      if (a && isFinite(a.E)) jPts.push({ i, E: (a.gagne ? 1 : a.E) - 1, g: a.verdict.glyph, cls: a.verdict.cls });
    }
    const bPts = (p.botSim && p.botSim.pts || []).filter(t => isFinite(t.E)).map(t => ({ E: t.E - 1, mot: t.mot }));
    let inner = '';
    if (jPts.length || bPts.length) {
      const vals = [...jPts.map(t => t.E), ...bPts.map(t => t.E)].filter(isFinite);
      // Plancher à 0 : le point gagnant (E−1 = 0) touche la ligne du bas.
      let y0 = Math.max(0, Math.min(...vals) - 0.15), y1 = Math.max(...vals) + 0.25;
      if (y1 - y0 < 0.9) y1 = y0 + 0.9; // étire vers le HAUT seulement : le 0 reste le plancher
      const X = (i) => ML + (n === 1 ? PW / 2 : i / (n - 1) * PW);
      const Y = (v) => MT + (y1 - v) / (y1 - y0) * PH;
      const pas = (y1 - y0) <= 1 ? 0.25 : 0.5;
      for (let v = Math.ceil(y0 / pas) * pas; v <= y1 + 1e-9; v += pas) {
        inner += `<line x1="${ML}" y1="${Y(v).toFixed(1)}" x2="${ML + PW}" y2="${Y(v).toFixed(1)}" stroke="rgba(255,255,255,.07)"/>` +
          `<text x="${ML - 7}" y="${(Y(v) + 3.5).toFixed(1)}" fill="#6d8b93" font-size="9.5" text-anchor="end" font-family="monospace">${v.toFixed(pas < 0.5 ? 2 : 1)}</text>`;
      }
      // courbe du bot : simulation autonome sur la solution (peut finir avant
      // le joueur — dans ce cas annotation du nombre de coups du bot).
      if (bPts.length >= 2) {
        const db = bPts.map((t, j) => (j ? 'L' : 'M') + X(j).toFixed(1) + ',' + Y(t.E).toFixed(1)).join(' ');
        inner += `<path d="${db}" fill="none" stroke="#f2c867" stroke-width="1.6" stroke-dasharray="5 4" opacity=".8" class="ts-gligne"/>`;
      }
      for (let j = 0; j < bPts.length; j++) {
        inner += `<circle cx="${X(j).toFixed(1)}" cy="${Y(bPts[j].E).toFixed(1)}" r="2.4" fill="#f2c867" opacity=".9"/>`;
      }
      if (bPts.length) {
        const jf = bPts.length - 1;
        const finBot = p.botSim.fini ? `bot : ${bPts.length} coup(s)` : 'bot : simulation…';
        inner += `<text x="${Math.min(X(jf) + 8, ML + PW).toFixed(1)}" y="${(Y(bPts[jf].E) - 6).toFixed(1)}" fill="#f2c867" font-size="9.5" font-weight="700">${finBot}</text>`;
      }
      // aire sous la courbe du joueur (dégradé discret)
      if (jPts.length >= 2) {
        const aire = jPts.map((t, j) => (j ? 'L' : 'M') + X(t.i).toFixed(1) + ',' + Y(t.E).toFixed(1)).join(' ') +
          ` L${X(jPts[jPts.length - 1].i).toFixed(1)},${MT + PH} L${X(jPts[0].i).toFixed(1)},${MT + PH} Z`;
        inner += `<path d="${aire}" fill="url(#ts-grad-joueur)" stroke="none" opacity=".85"/>`;
      }
      // courbe du joueur, pleine cyan
      if (jPts.length >= 2) {
        const dj = jPts.map((t, j) => (j ? 'L' : 'M') + X(t.i).toFixed(1) + ',' + Y(t.E).toFixed(1)).join(' ');
        inner += `<path d="${dj}" fill="none" stroke="#d14848" stroke-width="2.4" class="ts-gligne"/>`;
      }
      for (const t of jPts) {
        const coul = COULEUR_VERDICT[t.cls] || '#e8fff5';
        const gico = icoSVG(t.g, ` x="${(X(t.i) - 8).toFixed(1)}" y="${(Y(t.E) - 21).toFixed(1)}" width="16" height="16"`);
        inner += `<circle cx="${X(t.i).toFixed(1)}" cy="${Y(t.E).toFixed(1)}" r="3.4" fill="#04272f" stroke="${coul}" stroke-width="2"/>` +
          (gico
            ? `<g class="ts-gemoji" color="${coul}">${gico}</g>`
            : `<text class="ts-gemoji" x="${X(t.i).toFixed(1)}" y="${(Y(t.E) - 7).toFixed(1)}" text-anchor="middle" fill="${coul}">${t.g}</text>`);
      }
      for (let i = 0; i < n; i++) {
        inner += `<text x="${X(i).toFixed(1)}" y="${H - 8}" fill="#6d8b93" font-size="9.5" text-anchor="middle" font-family="monospace">#${i + 1}</text>` +
          `<text x="${X(i).toFixed(1)}" y="${H - 17}" fill="#6d8b93" opacity=".75" font-size="7.5" text-anchor="middle" font-family="monospace">${p.attempts[i].word}</text>`;
      }
      const faits = jPts.length;
      if (faits < n || (p.botSim && !p.botSim.fini)) {
        inner += `<text class="ts-gpulse" x="${W - MR}" y="13" fill="#e5b953" font-size="10" text-anchor="end" font-weight="700">analyse ${faits}/${n}…</text>`;
      }
    } else {
      inner = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#9fcfc0" font-size="12" class="ts-gpulse">la courbe se construit ici, coup après coup…</text>`;
    }
    box.innerHTML = `
      <div class="ts-graphe-legende">
        <span class="ts-leg-joueur">— toi</span>
        <span class="ts-leg-bot">‥ bot parfait (simulation sur la solution)</span>
        <span class="ts-leg-ere">ordonnée : coups attendus après ce coup (0 = mot trouvé)</span>
      </div>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        <defs><linearGradient id="ts-grad-joueur" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#d14848" stop-opacity=".18"/>
          <stop offset="1" stop-color="#d14848" stop-opacity="0"/>
        </linearGradient></defs>
        ${inner}
      </svg>`;
  }

  function majGraphe() {
    dessinerGraphe(overlayEl && overlayEl.querySelector('#ts-graphe'), 720, 150);
  }

  function majGrapheMini() {
    dessinerGraphe(miniEl && miniEl.querySelector('#ts-mini-graphe'), 470, 150);
  }

  // Auto-analyse : écran de CHARGEMENT, pas un panneau persistant. Pendant la
  // préparation, on analyse les coups SÉQUENTIELLEMENT — coup du joueur et coup
  // du bot en parallèle (Promise.all) — et on trace chaque point dès que les
  // deux sont prêts : la courbe se construit en temps réel et fait passer le
  // temps. Une fois l'analyse complète, l'écran reste affiché ~1 seconde puis
  // disparaît en fondu : la vraie revue est après, le graphe n'est qu'un
  // écran d'attente. Re-ouverture d'une manche déjà analysée : révélation
  // immédiate, sans écran de chargement.
  let analyseToken = 0;
  let chargementEnCours = false;
  async function analyseAuto(tok) {
    const p = revues[revueIdx];
    if (p) {
      const n = p.attempts.length;
      const dejaPrete = p.analyses.size >= n && p.botSim && p.botSim.fini;
      if (dejaPrete) {
        revelerRevue();
      } else {
        chargementEnCours = true;
        const sol = overlayEl && overlayEl.querySelector('#ts-charg-sol');
        if (sol) sol.innerHTML = `Solution <span class="ts-sol">« ${p.solution} »</span>`;
        const statut = overlayEl && overlayEl.querySelector('#ts-charg-statut');
        const majCharg = (txt) => { if (statut && statut.isConnected) statut.textContent = txt; };
        try {
          // Données chargées AVANT la boucle : sinon avancerBot (lancé en
          // parallèle) lit dico/solutionsSet encore null au tout premier
          // lancement, lève une exception silencieuse et l'écran reste collé.
          await chargerDonnees(majCharg);
          for (let i = 0; i < n; i++) {
            if (tok !== analyseToken || !overlayEl) return;
            majCharg(`Analyse du coup ${i + 1}/${n}…`);
            await Promise.all([analyserCoup(i, p, majCharg), avancerBot(p, 1)]);
            if (tok !== analyseToken || !overlayEl) return;
            majGraphe();
          }
          majCharg('Simulation du bot parfait…');
          await avancerBot(p, Infinity);
          if (tok !== analyseToken || !overlayEl) return;
          majGraphe();
          // Tenue 1 seconde APRÈS l'affichage effectif du graphe complet :
          // on attend le paint (double rAF) avant de démarrer le compte.
          await new Promise(r => typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame(() => requestAnimationFrame(r)) : setTimeout(r, 30));
          if (tok !== analyseToken || !overlayEl) return;
          await new Promise(r => setTimeout(r, 1000));
          if (tok !== analyseToken || !overlayEl) return;
          revelerRevue();
        } catch (e) {
          // Une erreur ne doit JAMAIS laisser l'écran de chargement collé.
          log('❌ analyse auto:', e);
          majCharg('Erreur pendant l\'analyse — affichage de la revue quand même.');
          await new Promise(r => setTimeout(r, 1200));
          if (tok === analyseToken && overlayEl) revelerRevue();
        }
      }
    }
    // Arrière-plan : les AUTRES manches en mémoire, chacune dans SON cache —
    // un changement d'onglet ne corrompt plus les résultats.
    for (const q of revues) {
      if (q === revues[revueIdx]) continue;
      for (let i = 0; i < q.attempts.length; i++) {
        if (tok !== analyseToken || !overlayEl) return;
        if (!q.analyses.has(i)) await analyserCoup(i, q, () => {});
        if (tok !== analyseToken || !overlayEl) return;
        await avancerBot(q, 1);
      }
      await avancerBot(q, Infinity);
    }
  }

  // Fin du chargement : fondu de l'écran d'attente puis révélation de la revue.
  function revelerRevue() {
    chargementEnCours = false;
    if (!overlayEl) return;
    const ch = overlayEl.querySelector('#ts-chargement');
    const revue = overlayEl.querySelector('#ts-revue');
    if (revue) revue.style.display = '';
    if (ch) {
      ch.classList.add('ts-fadeout');
      setTimeout(() => { if (ch.isConnected) ch.remove(); }, 480);
    }
    rendreTout();
  }

  // ==================== SONDE INTÉGRÉE (diagnostic duel) ====================
  // La sonde userscript séparée dépend d'une mise à jour Tampermonkey et
  // restait muette chez l'utilisateur : les SIGNAUX de l'écran de fin sont
  // désormais calculés et journalisés PAR le reviewer (console.warn, visible
  // même avec les filtres console), et __SONDE() affiche un dump complet.
  function signauxFin() {
    const lit = (f) => {
      try { return f() || ''; } catch (e) { return ''; }
    };
    const txt = lit(() => (document.body.innerText || '').toLowerCase());
    const txc = lit(() => (document.body.textContent || '').toLowerCase());
    const analyse = (t) => ({
      victoireFaible: RE_VICTOIRE.test(t),
      victoireForte: RE_VICTOIRE_FORTE.test(t) && !/(tu as gagn[\u00e9e]|vous avez gagn[\u00e9e])[^.!?\n]{0,15}(\d|une? (?:manche|partie)|[0-9]\s*\/)/i.test(t),
      defaite: RE_DEFAITE.test(t),
      leMotEtait: /le mot [\u00e9e]tait/i.test(t),
    });
    let grilles = null;
    try {
      const cells = collectCells();
      const boards = cells.length ? buildBoards(cells) : [];
      grilles = boards.map(b => {
        const g = lireGrillePlateau(b);
        return { k: g.k, lettre: g.startLetter, essais: g.attempts.map(a => a.word), vert: !!(g.attempts.length && g.attempts[g.attempts.length - 1].result.length && g.attempts[g.attempts.length - 1].result.every(r => r === 1)) };
      });
    } catch (e) { grilles = ['erreur: ' + e]; }
    let boutons = [];
    try {
      for (const el of document.querySelectorAll('button, [role="button"], [role="tab"], [class*="btn"], [class*="tab"], a')) {
        const t = (el.textContent || '').trim();
        if (t && t.length < 40) boutons.push(t);
      }
    } catch (e) {}
    // Lignes de score brutes (« PSEUDO - 3/6 ») : nécessaires pour attribuer
    // chaque score à son joueur au prochain tour de diagnostic.
    let scores = [];
    try {
      for (const l of (document.body.innerText || '').split(/\n+/)) {
        const s = l.trim();
        if (s && s.length < 60 && /[1-6]\s*\/\s*6/.test(s)) scores.push(s);
      }
    } catch (e) {}
    return {
      horodatage: new Date().toISOString(),
      cellules: (() => { try { return document.querySelectorAll('.cell-content').length; } catch (e) { return -1; } })(),
      innerText: analyse(txt), textContent: analyse(txc),
      extraitInnerText: txt.slice(-400),
      grilles, boutons: boutons.slice(0, 12), scores,
      revues: revues.map(r => ({ cle: r.k + r.lettre, solution: r.solution, essais: r.attempts.map(a => a.word), adv: r.adv ? r.adv.map(a => a.word) : null })),
      tampon: mancheBuf ? { cle: mancheBuf.cle, duel: !!mancheBuf.duel, essais: mancheBuf.attempts.map(a => a.word), adv: mancheBuf.adv ? mancheBuf.adv.map(a => a.word) : null } : null,
    };
  }
  // ==================== CRIBLAGE (BETA diagnostic) ====================
  // Constat terrain (tusmo.xyz/ranked, manche « longer ») : le récap de fin
  // AFFICHE bien les tuiles (capture d'écran : LAMPES en haut, LONGER en
  // bas) mais .cell-content = 0 — le balisage du récap échappe totalement au
  // collecteur. Version BETA : au lieu de deviner le balisage, on CRIBLE
  // l'écran (compteurs par sélecteur, classes fréquentes, tuiles à une
  // lettre avec coordonnées/fonds, conteneurs de tuiles, iframes, shadow
  // roots, texte) — la prochaine version lira le récap sur DONNÉES RÉELLES.
  function clsDe(el) {
    try {
      const a = el.getAttribute ? el.getAttribute('class') : null;
      return (a != null && a !== '' ? a : (el.className || '')) + '';
    } catch (e) { return ''; }
  }
  function criblerEcran() {
    const out = { horodatage: new Date().toISOString() };
    try { out.url = String(location.href || ''); } catch (e) {}
    try {
      const sels = ['.cell-content', '[class*="cell"]', '[class*="tile"]',
        '[class*="letter"]', '[class*="lettre"]', '[class*="grid"]',
        '[class*="grille"]', '[class*="board"]', '[class*="plateau"]',
        '[class*="row"]', '[class*="ligne"]', '[class*="essai"]',
        '[class*="guess"]', '[class*="word"]', 'iframe', 'canvas', 'svg', 'img'];
      out.compteurs = {};
      for (const sel of sels) {
        try { out.compteurs[sel] = document.querySelectorAll(sel).length; } catch (e) { out.compteurs[sel] = 'err'; }
      }
    } catch (e) {}
    try {
      out.iframes = [...document.querySelectorAll('iframe')].slice(0, 6).map(f => {
        let w = -1;
        try { w = Math.round(f.getBoundingClientRect().width); } catch (e) {}
        return { src: (f.getAttribute && f.getAttribute('src')) || '', w };
      });
    } catch (e) {}
    try {
      let ombres = 0;
      for (const el of document.querySelectorAll('*')) if (el.shadowRoot) ombres++;
      out.shadowRootsOuverts = ombres;
    } catch (e) {}
    // Recensement des classes, les plus fréquentes d'abord : le balisage
    // réel du récap doit apparaître là s'il n'utilise pas .cell-content.
    try {
      const freqC = new Map();
      for (const el of document.querySelectorAll('*')) {
        const cn = clsDe(el);
        if (!cn) continue;
        for (const c of cn.split(/\s+/)) if (c) freqC.set(c, (freqC.get(c) || 0) + 1);
      }
      out.classes = [...freqC.entries()].sort((a, b) => b[1] - a[1]).slice(0, 70);
    } catch (e) {}
    // Tuiles candidates : éléments SANS enfant portant UNE lettre, taille
    // plausible (le récap rend visuellement des tuiles — capture d'écran).
    let tuples = [];
    try {
      for (const el of document.querySelectorAll('div, span, button, p, b, strong')) {
        let t = '';
        try { t = (el.textContent || '').trim(); } catch (e2) { continue; }
        if (t.length !== 1 || !/[a-z\u00e0-\u00ff]/i.test(t)) continue;
        if (el.children && el.children.length) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 12 || r.width > 140 || r.height < 12 || r.height > 140) continue;
        let bg = '';
        try { bg = getComputedStyle(el).backgroundColor || ''; } catch (e2) {}
        tuples.push({
          el, tag: el.tagName, cls: clsDe(el), l: t.toLowerCase(),
          x: Math.round(r.x + (typeof scrollX !== 'undefined' && scrollX || 0)),
          y: Math.round(r.y + (typeof scrollY !== 'undefined' && scrollY || 0)),
          w: Math.round(r.width), h: Math.round(r.height), bg,
        });
        if (tuples.length >= 140) break;
      }
    } catch (e) { tuples = []; out.erreurTuiles = String(e); }
    out.tuilesUneLettre = tuples.map(({ el, ...info }) => info);
    // Conteneurs de tuiles : parents regroupant ≥ 4 tuiles = grilles
    // candidates du récap, avec lettres, rect et fonds (états des coups).
    try {
      const parParent = new Map();
      for (const t of tuples) {
        const p = t.el.parentElement;
        if (!p) continue;
        if (!parParent.has(p)) parParent.set(p, []);
        parParent.get(p).push(t);
      }
      out.conteneursTuiles = [...parParent.entries()]
        .filter(([, v]) => v.length >= 4)
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 24)
        .map(([p, v]) => {
          const r = { x: -1, y: -1, w: -1, h: -1 };
          try {
            const b = p.getBoundingClientRect();
            r = {
              x: Math.round(b.x + (typeof scrollX !== 'undefined' && scrollX || 0)),
              y: Math.round(b.y + (typeof scrollY !== 'undefined' && scrollY || 0)),
              w: Math.round(b.width), h: Math.round(b.height),
            };
          } catch (e) {}
          return {
            tag: p.tagName, cls: clsDe(p), id: p.id || '', n: v.length,
            lettres: v.slice(0, 30).map(t => t.l).join(''), rect: r,
            fonds: v.slice(0, 10).map(t => t.bg),
          };
        });
    } catch (e) { out.conteneursTuiles = 'erreur: ' + e; }
    try { out.innerText = (document.body.innerText || '').slice(0, 2200); } catch (e) {}
    return out;
  }
  function criblageConsole(quand) {
    try {
      const c = criblerEcran();
      console.warn('[TS-SONDE] CRIBLAGE (' + quand + ') · url: ' + c.url
        + ' · compteurs: ' + JSON.stringify(c.compteurs || {})
        + ' · iframes: ' + JSON.stringify(c.iframes || [])
        + ' · shadowRoots: ' + c.shadowRootsOuverts);
      console.warn('[TS-SONDE] CRIBLAGE classes: ' + JSON.stringify(c.classes || []));
      console.warn('[TS-SONDE] CRIBLAGE tuiles(' + (Array.isArray(c.tuilesUneLettre) ? c.tuilesUneLettre.length : '?') + '): '
        + JSON.stringify(c.tuilesUneLettre || []));
      console.warn('[TS-SONDE] CRIBLAGE conteneurs: ' + JSON.stringify(c.conteneursTuiles || []));
      console.warn('[TS-SONDE] CRIBLAGE texte: ' + JSON.stringify(c.innerText || ''));
      return c;
    } catch (e) {
      try { console.warn('[TS-SONDE] CRIBLAGE erreur: ' + e); } catch (e2) {}
      return null;
    }
  }
  window.__SONDE = () => {
    const dump = JSON.stringify(signauxFin(), null, 2);
    try { console.warn('[TS-SONDE] dump :\n' + dump); } catch (e) {}
    try { console.log(dump); } catch (e) {}
    return dump;
  };
  // CRIBLAGE manuel : colle le diagnostic complet dans la console (à lancer
  // sur l'écran de fin, récap adverse visible puis copié-collé au dev).
  window.__TR_CRIBLAGE = () => criblageConsole('appel manuel');

  // Hook de debug/test (comme __TS_DEBUG du solveur) : permet de piloter le
  // moteur depuis la console ou depuis un harnais Node.
  window.__TR_DEBUG = {
    eattTop, eDuMot, criteriumTop, scanCriterium, defCriterium, feedbackCode, poolPour, remainingAvant, analyserCoup, bitsEREAvant, avancerBot,
    positionnelTop, ensembleTop, positionnelModeleUI, positionnelScoreUI,
    croyanceHumaine, analyseFeedbackHumain, accessibilitesCoups, deltaActif, avanceActive,
    etatERE, gainERE, ereGainMot, surveiller, revuesList: () => revues,
    aFreq: (w) => (freq ? freq.has(w) : false),
    precisionCoup,
    basculerMini, miniEtat: () => ({ ouvert: miniOuvert, chargement: chargementMini, idx: miniIdx }),
    extraireAdversaire, detecterVictoire, htmlCompar, htmlTuilesAdv, advComplet, fusionnerAdv, analyserComparative,
    estPlateauJoueur, lireAdvDirect, victoireExpliciteDuel, signauxFin, relit,
    criblerEcran, lireRecapXYZ,
    lireGrilleDuel, motVertAdversaire, trouverSolutionDOM, choisirPlateauJoueur, lireGrillePlateau, completerTampon,
    injecter(mots, sols, frq, frqVal) {
      dico = mots.map(w => ({ w, codes: Uint8Array.from(w, c => c.charCodeAt(0) - 97) }));
      solutionsSet = new Set(sols);
      freq = frq || null;
      freqVal = frqVal || null;
      chargementPromesse = Promise.resolve();
      dicoSetCache = null;
      poolCache.clear();
      FSTAT_CACHE.clear();
      TRI = null;
      TRI_TOTAL = 0;
    },
  };

  // ==================== INIT ====================
  // CSS et lanceur sont (ré)attachés à chaque passage de surveiller : une SPA
  // qui reconstruit le body/head les retirerait sinon, sans retour.
  function assurerCSS() {
    if (document.getElementById('ts-style')) return;
    const style = document.createElement('style');
    style.id = 'ts-style';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  let dragLanceur = null;
  let dernierDragFini = 0;
  let dragInstalle = false;

  // Draft mobile : en portrait on ne décale pas les boutons sous le panneau
  // solveur (il n'a pas de place à côté), tout vit en haut à droite.
  // DÉTECTION ROBUSTE : la largeur seule MENT sur les mobiles dont la page
  // n'a pas de meta viewport (layout ~980px) — on combine le user-agent, le
  // pointeur tactile (coarse sans survol) puis la largeur.
  function estMobile() {
    try {
      if (typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(navigator.userAgent || '')) return true;
      if (typeof window.matchMedia === 'function') {
        if (window.matchMedia('(hover: none) and (pointer: coarse)').matches) return true;
        if (window.matchMedia('(max-width: 700px)').matches) return true;
      }
    } catch (e) { /* navigateur exotique */ }
    return false;
  }

  // Haut droite par défaut ; juste sous le panneau du solveur s'il est présent.
  function positionnerLanceur(btn) {
    if (btn.dataset.place === 'manuel') return;
    if (estMobile()) {
      btn.style.top = '10px';
      btn.style.left = 'auto';
      btn.style.right = '10px';
      return;
    }
    const ts = document.getElementById('ts-state');
    const panneau = ts && ts.parentElement;
    let top = 14;
    if (panneau) {
      const r = panneau.getBoundingClientRect();
      if (r.width > 50 && r.height > 20 && r.bottom > 0) top = Math.round(r.bottom + 10);
    }
    // Cadrage automatique : le bouton reste TOUJOURS dans l'écran, même si le
    // panneau solveur est immense (portrait, petits écrans) — sinon il est
    // posé à plusieurs milliers de pixels et devient introuvable.
    top = Math.min(top, Math.max(10, Math.round((window.innerHeight || 800)) - 70));
    btn.style.top = top + 'px';
    btn.style.left = 'auto';
    btn.style.right = '14px';
  }

  // Le bouton du panneau express vit SOUS le bouton Revue et le suit (drag
  // compris) tant qu'il n'a pas été déplacé lui-même.
  function creerBoutonMini() {
    return; // SUGGESTOR : pas de panneau express post-game (le reviewer s'en charge)
    const lbl = estMobile() ? 'Express' : 'Panneau express';
    let b = document.getElementById('ts-lanceur-mini');
    if (!b) {
      b = document.createElement('div');
      b.className = 'ts-lanceur ts-lanceur-mini';
      b.id = 'ts-lanceur-mini';
      b.innerHTML = `<span class="ts-ico"></span><span class="ts-txt">${lbl}</span><span class="ts-pastille">·</span>`;
      b.onclick = () => {
        if (!partieFinie) {
          b.querySelector('.ts-txt').textContent = 'Termine une manche d\'abord 🙂';
          setTimeout(() => { const s = b.querySelector('.ts-txt'); if (s) s.textContent = lbl; }, 1800);
          return;
        }
        basculerMini();
      };
      document.body.appendChild(b);
    } else {
      const t = b.querySelector('.ts-txt');
      if (t && (t.textContent === 'Panneau express' || t.textContent === 'Express') && t.textContent !== lbl) t.textContent = lbl;
    }
    if (estMobile()) {
      b.style.top = '10px';
      b.style.left = 'auto';
      b.style.right = '10px';
      return;
    }
    const main = document.getElementById('ts-lanceur');
    if (!main) return;
    const r = main.getBoundingClientRect();
    if (r.width < 10) return;
    b.style.top = Math.round(r.bottom + 8) + 'px';
    b.style.left = 'auto';
    b.style.right = '14px';
  }

  function creerLanceur() {
    try {
      const existant = document.getElementById('ts-lanceur');
      if (existant) { positionnerLanceur(existant); creerBoutonMini(); return; }
      if (!document.body) return;
      const lanceur = document.createElement('div');
      lanceur.className = 'ts-lanceur';
      lanceur.id = 'ts-lanceur';
      lanceur.innerHTML = `<span class="ts-ico"></span><span class="ts-txt">Suggestor</span><span class="ts-pastille">·</span>`;
      lanceur.onclick = () => {
        if (Date.now() - dernierDragFini < 250) return;
        basculerLive();
      };
      lanceur.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const r = lanceur.getBoundingClientRect();
        dragLanceur = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, w: r.width, h: r.height, bouge: false };
        e.preventDefault();
      });
      document.body.appendChild(lanceur);
      positionnerLanceur(lanceur);
      creerBoutonMini();
      mettreAJourLanceur(!!partieFinie);
      log(`boutons créés (mobile=${estMobile()})`);
    } catch (e) { log('⚠️ création des boutons:', e); }
  }

  function installerGlisser() {
    if (dragInstalle) return;
    dragInstalle = true;
    window.addEventListener('pointermove', (e) => {
      if (!dragLanceur) return;
      const btn = document.getElementById('ts-lanceur');
      if (!btn) { dragLanceur = null; return; }
      const dx = e.clientX - dragLanceur.sx, dy = e.clientY - dragLanceur.sy;
      if (!dragLanceur.bouge && Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
      dragLanceur.bouge = true;
      const x = Math.min(Math.max(4, dragLanceur.ox + dx), window.innerWidth - dragLanceur.w - 4);
      const y = Math.min(Math.max(4, dragLanceur.oy + dy), window.innerHeight - dragLanceur.h - 4);
      btn.style.left = x + 'px';
      btn.style.top = y + 'px';
      btn.style.right = 'auto';
    });
    window.addEventListener('pointerup', () => {
      if (!dragLanceur) return;
      const btn = document.getElementById('ts-lanceur');
      if (dragLanceur.bouge && btn) {
        dernierDragFini = Date.now();
        btn.dataset.place = 'manuel';
      }
      dragLanceur = null;
    });
  }

  async function init() {
    try {
      assurerCSS();
      creerLanceur();
      installerGlisser();
      let timer = null;
      try {
        new MutationObserver(() => {
          clearTimeout(timer);
          timer = setTimeout(surveiller, 400);
        }).observe(document.body || document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
      } catch (e) { log('⚠️ observer indisponible — polling seul:', e); }
      setInterval(() => { try { surveiller(); } catch (e) { log('⚠️ surveiller:', e); } }, 1500);
      // PRÉCHARGEMENT (constat « une manche à se lancer ») : les données
      // (dictionnaire, solutions, fréquences, ouvreurs) n'étaient chargées
      // qu'à la PREMIÈRE revue — la 1ʳᵉ manche se terminait avant, sans
      // notation ni simulation bot possibles. On lance tout au boot :
      // la manche 1 est analysée comme les suivantes.
      chargerDonnees(() => {}).catch(() => {});
      log('Prêt — joue une manche, la revue arrivera à la fin 🎬');
    } catch (e) {
      log('❌ init:', e, '— nouvelle tentative dans 2 s');
      setTimeout(() => { try { init(); } catch (e2) { /* abandon silencieux */ } }, 2000);
    }
  }

  if (document.readyState !== 'loading') init();
  else window.addEventListener('DOMContentLoaded', init);
})();
