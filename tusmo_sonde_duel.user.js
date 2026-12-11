// ==UserScript==
// @name         Tusmo Sonde Duel (diagnostic)
// @namespace    https://tusmo.fr/
// @version      0.1.0-sonde
// @description  Sonde de diagnostic pour la capture du mode DUEL : reproduit exactement la lecture du Reviewer (cellules, plateaux géométriques, couleurs, popups) et loggue tout dans la console. Sans effet sur le jeu. En fin de partie, taper __SONDE() dans la console : le dump complet est copié dans le presse-papiers (et affiché), à coller tel quel.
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
    if (!unFois) setTimeout(() => sonder(false), 1000);
  }

  function log(msg) {
    try { console.log(PREFIX + ' ' + msg); } catch (e) { /* ignore */ }
  }

  // Dump complet : __SONDE() dans la console → copié + affiché.
  window.__SONDE = function () {
    const dump = JSON.stringify({
      note: 'dump sonde duel — à coller tel quel au développeur',
      instant: new Date().toISOString(),
      saisieEnCours: saisie,
      evenements: evenements,
      historique: historique,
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
    return 'dump ' + dump.length + ' caractères (historique ' + historique.length + ', événements ' + evenements.length + ')';
  };

  log('sonde active — joue normalement ; à la fin du duel, tape __SONDE() dans la console et colle le dump');
  installerClavier();
  sonder(false);
})();
