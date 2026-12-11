#!/usr/bin/env python3
"""Graphe récapitulatif du sweep du biais de fréquence (log-spacé 0.01 → 5).

Lit les rapports JSON produits par tools/benchmark.mjs
(/tmp/campagne/p11_mid_<biais>.json) et génère un SVG autonome :
  - courbe 1 : coups moyens (toutes parties, pertes comptées 7)
  - courbe 2 : temps de décision médian (échelle droite)
  - marqueurs : nombre de défaites
Usage : python3 tools/graphe_sweep_biais.py [--dossier /tmp/campagne]
        [--sortie docs/sweep_biais_freq.svg]
"""
import argparse
import json
import math
import os

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dossier', default='/tmp/campagne')
    ap.add_argument('--sortie', default=os.path.join(os.path.dirname(__file__), '..', 'docs', 'sweep_biais_freq.svg'))
    ap.add_argument('--prefixe', default='p11_mid_')
    args = ap.parse_args()

    points = []
    for f in sorted(os.listdir(args.dossier)):
        if not f.startswith(args.prefixe) or not f.endswith('.json'):
            continue
        biais = float(f[len(args.prefixe):-len('.json')])
        r = json.load(open(os.path.join(args.dossier, f)))['resultats']
        v = list(r.values())[0]
        points.append({
            'biais': biais,
            'avg': v['coupsMoyensTous'],
            'perdu': v['histogramme']['perdu'],
            'med': v['decisionMedMs'],
            'p95': v['decisionP95Ms'],
            'win': v['victoires'], 'n': v['parties'],
        })
    points.sort(key=lambda p: p['biais'])
    if len(points) < 2:
        raise SystemExit('Pas assez de points de sweep trouvés dans ' + args.dossier)

    W, H = 900, 560
    ML, MR, MT, MB = 70, 70, 40, 60
    PW, PH = W - ML - MR, H - MT - MB
    lx0, lx1 = math.log10(points[0]['biais']), math.log10(points[-1]['biais'])
    X = lambda b: ML + (math.log10(b) - lx0) / (lx1 - lx0) * PW

    ys = [p['avg'] for p in points]
    y0, y1 = min(min(ys) - 0.02, 2.65), max(ys) + 0.03
    Y = lambda v: MT + (y1 - v) / (y1 - y0) * PH
    ts = [p['med'] for p in points]
    t0, t1 = 0, max(ts) * 1.25 + 1e-9
    YT = lambda v: MT + (t1 - v) / (t1 - t0) * PH

    pBest = min(points, key=lambda p: p['avg'])

    s = []
    s.append(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" font-family="monospace" font-size="12">')
    s.append(f'<rect width="{W}" height="{H}" fill="#14161f"/>')
    s.append(f'<text x="{ML}" y="24" fill="#eafbef" font-size="15" font-weight="bold">Sweep du biais de fréquence — openers1only-eatt, 870 mots réels Tusmo</text>')
    # grille + axe X log
    for p in points:
        x = X(p['biais'])
        s.append(f'<line x1="{x:.1f}" y1="{MT}" x2="{x:.1f}" y2="{MT+PH}" stroke="#2a2e40" stroke-width="1"/>')
        lab = f'{p["biais"]:g}'
        s.append(f'<text x="{x:.1f}" y="{MT+PH+18}" fill="#9aa3b8" text-anchor="middle">{lab}</text>')
    s.append(f'<text x="{ML+PW/2:.0f}" y="{MT+PH+42}" fill="#9aa3b8" text-anchor="middle">biais de fréquence (coup 2+, échelle log)</text>')
    # axe Y gauche (coups)
    for i in range(5):
        v = y0 + (y1 - y0) * i / 4
        y = Y(v)
        s.append(f'<line x1="{ML}" y1="{y:.1f}" x2="{ML+PW}" y2="{y:.1f}" stroke="#2a2e40" stroke-width="1"/>')
        s.append(f'<text x="{ML-8}" y="{y+4:.1f}" fill="#9aa3b8" text-anchor="end">{v:.2f}</text>')
    s.append(f'<text x="18" y="{MT+PH/2:.0f}" fill="#eafbef" transform="rotate(-90 18 {MT+PH/2:.0f})" text-anchor="middle">coups moyens (pertes = 7)</text>')
    # axe Y droit (ms)
    for i in range(5):
        v = t0 + (t1 - t0) * i / 4
        y = YT(v)
        s.append(f'<text x="{W-MR+8}" y="{y+4:.1f}" fill="#7fb0d8">{v:.1f}</text>')
    s.append(f'<text x="{W-14}" y="{MT+PH/2:.0f}" fill="#7fb0d8" transform="rotate(90 {W-14} {MT+PH/2:.0f})" text-anchor="middle">décision médiane (ms)</text>')
    # courbe temps médian
    pts = ' '.join(f'{X(p["biais"]):.1f},{YT(p["med"]):.1f}' for p in points)
    s.append(f'<polyline points="{pts}" fill="none" stroke="#4d9fd8" stroke-width="2" stroke-dasharray="6 4"/>')
    for p in points:
        s.append(f'<circle cx="{X(p["biais"]):.1f}" cy="{YT(p["med"]):.1f}" r="3" fill="#4d9fd8"/>')
    # courbe coups moyens
    pts = ' '.join(f'{X(p["biais"]):.1f},{Y(p["avg"]):.1f}' for p in points)
    s.append(f'<polyline points="{pts}" fill="none" stroke="#7fe08a" stroke-width="2.5"/>')
    for p in points:
        col = '#ff6b6b' if p['perdu'] else '#7fe08a'
        s.append(f'<circle cx="{X(p["biais"]):.1f}" cy="{Y(p["avg"]):.1f}" r="4.5" fill="{col}"/>')
        if p['perdu']:
            s.append(f'<text x="{X(p["biais"]):.1f}" y="{Y(p["avg"])-12:.1f}" fill="#ff6b6b" text-anchor="middle" font-weight="bold">{p["perdu"]} défaite(s)</text>')
    # annotation meilleur point
    bx, by = X(pBest['biais']), Y(pBest['avg'])
    s.append(f'<line x1="{bx:.1f}" y1="{by:.1f}" x2="{bx:.1f}" y2="{MT}" stroke="#ffd166" stroke-width="1.5" stroke-dasharray="3 3"/>')
    s.append(f'<text x="{bx:.1f}" y="{MT-6:.1f}" fill="#ffd166" text-anchor="middle" font-weight="bold">meilleur : biais {pBest["biais"]:g} → {pBest["avg"]:.3f} coups ({pBest["win"]}/{pBest["n"]}, méd {pBest["med"]:.1f} ms)</text>')
    # légende
    s.append(f'<rect x="{ML}" y="{H-24}" width="14" height="4" fill="#7fe08a"/><text x="{ML+20}" y="{H-18}" fill="#eafbef">coups moyens</text>')
    s.append(f'<rect x="{ML+150}" y="{H-24}" width="14" height="4" fill="#4d9fd8"/><text x="{ML+170}" y="{H-18}" fill="#eafbef">décision médiane (droite)</text>')
    s.append(f'<circle cx="{ML+400}" cy="{H-22}" r="4.5" fill="#ff6b6b"/><text x="{ML+410}" y="{H-18}" fill="#eafbef">défaite(s)</text>')
    s.append('</svg>')
    open(args.sortie, 'w').write('\n'.join(s))
    print(f'SVG écrit : {os.path.abspath(args.sortie)}')
    print(f'{"biais":>8} {"coups":>7} {"défaites":>8} {"méd ms":>8} {"p95 ms":>8}')
    for p in points:
        print(f'{p["biais"]:>8g} {p["avg"]:>7.3f} {p["perdu"]:>8d} {p["med"]:>8.2f} {p["p95"]:>8.1f}')

if __name__ == '__main__':
    main()
