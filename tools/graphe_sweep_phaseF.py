#!/usr/bin/env python3
"""Graphe du sweep des biais constants, ouvreurs du coup 1 fixés.

Lit les rapports JSON produits par tools/benchmark.mjs (/tmp/sweep/h-c*.json,
phase H sur le dataset fr_freq_complet.txt) et génère un SVG autonome :
coups moyens en fonction du biais de fréquence constant appliqué à partir du
coup 2 (échelle log), avec le programme dynamique (0.01/0.032) en référence.

Usage : python3 tools/graphe_sweep_phaseF.py [--dossier /tmp/sweep]
        [--sortie docs/sweep_phaseH.svg] [--prefixe h-c]
"""
import argparse
import json
import math
import os

VALEURS = {
    'c000': 0.0, 'c001': 0.01, 'c002': 0.02, 'c0032': 0.032,
    'c005': 0.05, 'c0075': 0.075, 'c010': 0.1, 'c015': 0.15,
    'c025': 0.25, 'c050': 0.5, 'c075': 0.75, 'c100': 1.0,
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dossier', default='/tmp/sweep')
    ap.add_argument('--sortie', default=os.path.join(os.path.dirname(__file__), '..', 'docs', 'sweep_phaseH.svg'))
    ap.add_argument('--prefixe', default='h-')
    ap.add_argument('--ref', default='/tmp/sweep/g-freqnew.json')
    args = ap.parse_args()

    points = []
    for nom, biais in VALEURS.items():
        f = os.path.join(args.dossier, args.prefixe + nom + '.json')
        if not os.path.exists(f):
            continue
        v = list(json.load(open(f))['resultats'].values())[0]
        points.append({'biais': biais, 'avg': v['coupsMoyensTous'], 'win': v['victoires'], 'n': v['parties']})
    points.sort(key=lambda p: p['biais'])
    if len(points) < 2:
        raise SystemExit('Pas assez de points de sweep (' + args.prefixe + '*) dans ' + args.dossier)

    ref = None
    if os.path.exists(args.ref):
        v = list(json.load(open(args.ref))['resultats'].values())[0]
        ref = {'biais': 0.032, 'avg': v['coupsMoyensTous'], 'label': 'dynamique (0.01/0.032)'}

    W, H = 900, 560
    ML, MR, MT, MB = 70, 70, 40, 60
    PW, PH = W - ML - MR, H - MT - MB
    nz = [p['biais'] for p in points if p['biais'] > 0]
    lx0, lx1 = math.log10(nz[0]), math.log10(nz[-1])
    X = lambda b: ML + ((math.log10(b) - lx0) / (lx1 - lx0) * PW if b > 0 else 0)
    X0 = ML - 18

    ys = [p['avg'] for p in points] + ([ref['avg']] if ref else [])
    y0, y1 = min(ys) - 0.006, max(ys) + 0.006
    Y = lambda a: MT + (y1 - a) / (y1 - y0) * PH

    s = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" font-family="monospace">']
    s.append(f'<rect width="{W}" height="{H}" fill="#12121a"/>')
    s.append(f'<text x="{W/2}" y="24" fill="#e0e0e8" font-size="15" text-anchor="middle">Sweep biais constant (coup 2+, ouvreurs fixes, fr_freq_complet) — 1841 tirages 6-9 lettres</text>')
    for gv in range(int(y0 * 1000), int(y1 * 1000) + 1, 2):
        g = gv / 1000
        if y0 <= g <= y1:
            s.append(f'<line x1="{ML}" y1="{Y(g):.1f}" x2="{ML+PW}" y2="{Y(g):.1f}" stroke="#2a2a38" stroke-width="1"/>')
            s.append(f'<text x="{ML-8}" y="{Y(g)+4:.1f}" fill="#8888a0" font-size="11" text-anchor="end">{g:.3f}</text>')
    s.append(f'<line x1="{X0}" y1="{MT}" x2="{X0}" y2="{MT+PH}" stroke="#4a4a5e"/>')
    s.append(f'<line x1="{ML-18}" y1="{MT+PH}" x2="{ML+PW}" y2="{MT+PH}" stroke="#4a4a5e"/>')
    for p in points:
        x = X(p['biais']) if p['biais'] > 0 else X0
        s.append(f'<text x="{x}" y="{MT+PH+20}" fill="#8888a0" font-size="10" text-anchor="middle">{p["biais"]}</text>')
    d = ' '.join(('M' if i == 0 else 'L') + f'{(X(p["biais"]) if p["biais"]>0 else X0):.1f},{Y(p["avg"]):.1f}' for i, p in enumerate(points))
    s.append(f'<path d="{d}" fill="none" stroke="#5dd6c0" stroke-width="2.5"/>')
    for p in points:
        x = X(p['biais']) if p['biais'] > 0 else X0
        s.append(f'<circle cx="{x:.1f}" cy="{Y(p["avg"]):.1f}" r="4" fill="#5dd6c0"/>')
        s.append(f'<text x="{x:.1f}" y="{Y(p["avg"])-10:.1f}" fill="#bdbdd4" font-size="10" text-anchor="middle">{p["avg"]:.4f}</text>')
    if ref:
        x = X(0.032)
        s.append(f'<line x1="{x}" y1="{Y(ref["avg"])}" x2="{x}" y2="{MT+PH}" stroke="#ff8f6b" stroke-dasharray="4 3"/>')
        s.append(f'<circle cx="{x}" cy="{Y(ref["avg"])}" r="5" fill="none" stroke="#ff8f6b" stroke-width="2"/>')
        s.append(f'<text x="{x+8}" y="{Y(ref["avg"])-16}" fill="#ff8f6b" font-size="11">{ref["label"]} = {ref["avg"]:.4f}</text>')
    s.append(f'<text x="{ML+PW/2}" y="{H-12}" fill="#8888a0" font-size="12" text-anchor="middle">biais de fréquence (E × (1 + biais × écart de rang relatif))</text>')
    s.append(f'<text x="{W/2}" y="{H-28}" fill="#666" font-size="10" text-anchor="middle">{points[0]["n"]} parties, {points[0]["win"]}/{points[0]["n"]} victoires partout — échelle log (0 placé à gauche)</text>')
    s.append('</svg>')
    with open(args.sortie, 'w') as f:
        f.write('\n'.join(s))
    print('Écrit', args.sortie)


if __name__ == '__main__':
    main()
