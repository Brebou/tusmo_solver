// ==UserScript==
// @name         Tusmo Sonde Duel (diagnostic)
// @namespace    https://tusmo.fr/
// @version      0.3.0-sonde
// @description  Sonde de diagnostic pour la capture du mode DUEL : reproduit la lecture du Reviewer (cellules, plateaux géométriques, couleurs, popups) ET sonde l'ÉCRAN DE FIN (onglet final : squelette DOM filtré, boutons, texte complet) à chaque changement. Sans effet sur le jeu. En fin de partie, taper __SONDE() dans la console : le dump est copié dans le presse-papiers (et affiché), à coller tel quel. Clique les onglets « Moi » / « Adversaire » avant __SONDE() pour capturer chaque vue.
// @match        *://tusmo.analogue-prod.com/*
// @match        *://tusmo.xyz/*
// @match        *://*.tusmo.xyz/*
// @match        *://www.tusmo.fr/*
// @match        *://*.tusmo.fr/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const PREFIX = '[SONDE]';
  const HISTO_MAX = 40;

  // ==================== LECTURE DE GRILLE (copie fidèle du Reviewer v7.6) ====================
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

  const SYM = { '-2': '*', '-1': '.' };

  function etatLigne(row) {
    return row.map(c => {
      const s = cellState(c.el);
      return SYM[s] !== undefined ? SYM[s] : String(s);
    }).join('');
  }

  // Révélation DOM « le mot était X » (regexes tolérantes du Reviewer).
  function sonderSolution() {
    const trouvailles = [];
    try {
      const txt = (document.body.innerText || '').toLowerCase();
      const rx = /(?:le\s+mot[^a-z\u00e0-\u00ff]{0,10}(?:\u00e9tait|etait)|(?:mot|myst[e\u00e8]re)\s*:|mot\s+(?:\u00e0|a)\s+trouver)[^a-z\u00e0-\u00ff]{0,14}([a-z\u00e0-\u00ff]+(?:[-'][a-z\u00e0-\u00ff]+)*)/g;
      let m;
      while ((m = rx.exec(txt)) !== null && trouvailles.length < 5) {
        trouvailles.push(m[1]);
      }
      for (const el of document.querySelectorAll('strong, b, .end-word, .end-fallback, [class*="answer"]')) {
        const t = (el.textContent || '').trim().toLowerCase();
        if (t && t.length <= 14 && trouvailles.length < 8) trouvailles.push('fort:' + t);
      }
    } catch (e) { /* page pas prête */ }
    return trouvailles;
  }

  function popups() {
    const out = [];
    try {
      for (const el of document.querySelectorAll('[role="dialog"], [class*="modal"], [class*="dialog"], [class*="popup"], [class*="overlay"], [class*="result"]')) {
        const r = el.getBoundingClientRect();
        if (!r.width && !r.height) continue;
        out.push({
          cls: (el.className || '').toString().replace(/\s+/g, ' ').slice(0, 120),
          txt: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 160),
        });
        if (out.length >= 8) break;
      }
    } catch (e) { /* ignore */ }
    return out;
  }

  // ==================== SONDE ÉCRAN DE FIN (onglet final) ====================
  // C'est lÀ que tout se joue : la vue bascule sur l'écran de résultat dès le
  // dernier mot posé, et il porte mots + couleurs des DEUX joueurs (souvent
  // derrière un onglet « Moi » / « Adversaire »). On décrit sa STRUCTURE :
  // squelette DOM filtré (classes intéressantes : tiles, mots, grilles, tabs,
  // récap, boutons…) + liste des boutons + texte complet de la page.
  const RX_INTERET = /cell|lett|case|tile|word|mot|row|ligne|board|grille|grid|plateau|tab|onglet|recap|r\u00e9cap|result|end|fin|victoir|defait|defeat|advers|opponent|duel|btn|button|score|lp|rank|modal|dialog|card|panel|overlay/i;

  function squelette(el, depth, maxDepth, out) {
    if (!el || out.length >= 260) return;
    let cls = '';
    try { cls = (typeof el.className === 'string' ? el.className : '').trim(); } catch (e) {}
    const txt = (el.textContent || '').trim().replace(/\s+/g, ' ');
    if (RX_INTERET.test(cls) || (el.id && RX_INTERET.test(el.id))) {
      let rect = null;
      try { rect = el.getBoundingClientRect(); } catch (e) {}
      out.push({
        d: depth,
        tag: el.tagName ? el.tagName.toLowerCase() : '?',
        id: el.id || undefined,
        cls: cls ? cls.replace(/\s+/g, ' ').slice(0, 110) : undefined,
        rect: rect ? [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)] : undefined,
        txt: txt ? txt.slice(0, 80) : undefined,
      });
    }
    if (depth >= maxDepth) return;
    for (const c of el.children) squelette(c, depth + 1, maxDepth, out);
  }

  function ecranFin() {
    let txt = '';
    try { txt = (document.body.innerText || '').toLowerCase(); } catch (e) { return false; }
    return /(victoire|d[\u00e9e]faite|le mot (?:[\u00e9e]tait|etait)|bravo|bien jou[\u00e9e])/.test(txt);
  }

  function sondeFin() {
    if (!ecranFin()) return null;
    const skel = [];
    try { squelette(document.body, 0, 14, skel); } catch (e) { skel.push({ erreur: e && e.message }); }
    const boutons = [];
    try {
      for (const el of document.querySelectorAll('button, [role="button"], [class*="btn"], a')) {
        const t = (el.textContent || '').trim().replace(/\s+/g, ' ');
        if (!t) continue;
        let r = null;
        try { r = el.getBoundingClientRect(); } catch (e) {}
        boutons.push({
          t: t.slice(0, 40),
          cls: ((el.className || '') + '').replace(/\s+/g, ' ').slice(0, 80),
          visible: !!r && r.width > 0,
        });
        if (boutons.length >= 30) break;
      }
    } catch (e) { /* ignore */ }
    let texte = '';
    let texteCache = '';
    try { texte = (document.body.innerText || '').slice(0, 1500); } catch (e) {}
    try { texteCache = (document.body.textContent || '').slice(0, 4000); } catch (e) {}
    // Diagnostic des signaux victoire/défaite (innerText = texte VISIBLE,
    // textContent = y compris texte masqué) — pour comprendre pourquoi
    // detecterVictoire() du Reviewer s'est trompée.
    const signaux = {
      innerText: {
        victoireFaible: /(victoire|bravo|bien jou[\u00e9e]|f[\u00e9e]licitation|parfait)/i.test(texte),
        victoireForte: /(tu as gagn|vous avez gagn|manche gagn[\u00e9e]e|tu remportes|vous remportez)/i.test(texte),
        defaite: /(perdu|d[\u00e9e]faite|dommage|manche perdue|rat[\u00e9e]|plus rapide|plus lent|[\u00e9\u00e8]chec|[\u00e9\u00e8]puis|avant toi)/i.test(texte),
        leMotEtait: /le mot (?:[\u00e9e]tait|etait)/i.test(texte),
      },
      textContent: {
        victoireFaible: /(victoire|bravo|bien jou[\u00e9e]|f[\u00e9e]licitation|parfait)/i.test(texteCache),
        victoireForte: /(tu as gagn|vous avez gagn|manche gagn[\u00e9e]e|tu remportes|vous remportez)/i.test(texteCache),
        defaite: /(perdu|d[\u00e9e]faite|dommage|manche perdue|rat[\u00e9e]|plus rapide|plus lent|[\u00e9\u00e8]chec|[\u00e9\u00e8]puis|avant toi)/i.test(texteCache),
        leMotEtait: /le mot (?:[\u00e9e]tait|etait)/i.test(texteCache),
      },
    };
    return { squelette: skel, boutons, texte, signaux };
  }

  const fins = [];
  let derniereSigFin = '';

  // ==================== CAPTURE DES TOUCHES (« capter les inputs ») ====================
  let saisie = '';
  const evenements = [];

  function installerClavier() {
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[a-zA-Z\u00c0-\u00ff]$/.test(e.key)) {
        saisie += e.key.toLowerCase();
        if (saisie.length > 15) saisie = saisie.slice(-15);
      } else if (e.key === 'Backspace') {
        saisie = saisie.slice(0, -1);
      } else if (e.key === 'Enter') {
        if (saisie) {
          evenements.push({ t: new Date().toISOString(), type: 'entree', mot: saisie });
          log('⏎ mot saisi « ' + saisie + ' »');
        }
        saisie = '';
      }
    }, true);
  }

  // ==================== SNAPSHOTS + HISTORIQUE ====================
  function snapshot() {
    const cells = collectCells();
    const boards = buildBoards(cells);
    return {
      t: new Date().toISOString(),
      url: location.href,
      cellulesBrutes: document.querySelectorAll('.cell-content').length,
      cellules: cells.length,
      plateaux: boards.map(b => ({
        k: b.k,
        x0: Math.round(b.x0),
        lignes: b.rows.length,
        grille: b.rows.map(row => row.map(c => (c.el.textContent || '').trim().toLowerCase() || '.').join('')),
        etats: b.rows.map(etatLigne),
        classes: [...new Set(b.rows.flat().map(c => (c.el.className || '').toString().trim()))].slice(0, 12),
      })),
      solutionDOM: sonderSolution(),
      popups: popups(),
    };
  }

  function resume(s) {
    const pl = s.plateaux.map(b =>
      `k=${b.k} x0=${b.x0} l=${b.lignes} [${b.grille.map((g, i) => g + ':' + b.etats[i]).join(' | ')}]`
    ).join('  ‖  ');
    const sol = s.solutionDOM.length ? ' SOL≈' + s.solutionDOM.slice(0, 3).join(',') : '';
    const pop = s.popups.length ? ` POPUP×${s.popups.length}` : '';
    return `cellules=${s.cellules}/${s.cellulesBrutes} plateaux=[${s.plateaux.length}] ${pl || '—'}${sol}${pop}`;
  }

  const historique = [];
  let derniereSignature = '';
  let derniereTouches = '';

  function sonder(unFois) {
    let s;
    try { s = snapshot(); } catch (e) { log('ERREUR snapshot : ' + (e && e.message)); return; }
    const sig = JSON.stringify([s.plateaux.map(p => [p.k, p.x0, p.lignes, p.etats]), s.solutionDOM, s.popups.map(p => p.cls), s.cellules]);
    if (sig !== derniereSignature) {
      derniereSignature = sig;
      historique.push(s);
      if (historique.length > HISTO_MAX) historique.shift();
      log(resume(s));
    }
    // Écran de fin : chaque NOUVELLE structure est capturée (change d'onglet
    // « Moi » / « Adversaire » pendant que la sonde tourne : chaque vue est
    // gardée séparément dans le dump __SONDE()).
    try {
      const fin = sondeFin();
      if (fin) {
        const sigFin = JSON.stringify([fin.squelette.map(n => [n.tag, n.cls, n.txt]), fin.boutons.map(b => b.t), fin.texte.length]);
        if (sigFin !== derniereSigFin) {
          derniereSigFin = sigFin;
          fins.push({ t: new Date().toISOString(), ...fin });
          if (fins.length > 6) fins.shift();
          log('\ud83c\udfc6 ÉCRAN DE FIN capturé (squelette ' + fin.squelette.length + ' nœuds, ' + fin.boutons.length + ' boutons) — clique chaque onglet (Moi / Adversaire) pour tout capturer, puis __SONDE()');
          log('signaux de fin : ' + JSON.stringify(fin.signaux));
        }
      } else if (derniereSigFin) {
        derniereSigFin = '';
      }
    } catch (e) { log('ERREUR sondeFin : ' + (e && e.message)); }
    if (!unFois) setTimeout(() => sonder(false), 1000);
  }

  function log(msg) {
    try { console.log('%c' + PREFIX, 'background:#c62828;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold', msg); } catch (e) { /* ignore */ }
    try { console.warn(PREFIX + ' ' + msg); } catch (e) { /* ignore */ }
  }

  // Dump complet : __SONDE() dans la console → copié + affiché.
  window.__SONDE = function () {
    const dump = JSON.stringify({
      note: 'dump sonde duel — à coller tel quel au développeur',
      instant: new Date().toISOString(),
      saisieEnCours: saisie,
      evenements: evenements,
      historique: historique,
      ecransFin: fins,
      courant: snapshot(),
    }, null, 1);
    log('DUMP ' + dump.length + ' caractères — copie presse-papiers…');
    try {
      navigator.clipboard.writeText(dump).then(
        () => log('✅ dump copié dans le presse-papiers — colle-le tel quel'),
        () => log('⚠️ copie refusée — sélectionne et copie le texte affiché ci-dessous')
      );
    } catch (e) {
      log('⚠️ presse-papiers indisponible — copie le texte ci-dessous');
    }
    console.log(dump);
    return 'dump ' + dump.length + ' caractères (historique ' + historique.length + ', écrans de fin ' + fins.length + ', événements ' + evenements.length + ')';
  };

  log('sonde v0.3.0 ACTIVE — joue normalement ; à la fin du duel, tape __SONDE() dans la console et colle le dump');
  installerClavier();
  sonder(false);
  // Heartbeat : preuve de vie toutes les 20 s (compteurs + rappel).
  setInterval(() => {
    log('vive — ' + historique.length + ' snapshot(s), ' + fins.length + 'écran(s) de fin, ' + evenements.length + ' saisie(s) — tape __SONDE() pour le dump');
  }, 20000);
})();
