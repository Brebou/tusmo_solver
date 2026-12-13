#!/usr/bin/env python3
"""Fit par vraisemblance maximale de la loi de tirage des solutions Tusmo.

Modèle : P(s) = (1−λ)/N + λ·w_s(α)/Σ w(α)  (mélange uniforme + poids)
  - mode 'counts' : w_s = count_s^α  (count BRUT de fr_freq_complet.txt)
  - mode 'rank'   : w_s = 1/rang_s^α (Zipf sur rangs — l'ancien modèle)

On compare la vraisemblance des tirages collectés (2139 occurrences) sous :
uniforme pur, meilleur Zipf-rang, meilleur Zipf-count, et on affiche les (λ,α)
optimaux. Si le modèle counts gagne nettement, le prior doit utiliser les
counts bruts et non les rangs.

Usage : python3 tools/fit_prior.py
"""
import json
import math
import sys
from collections import Counter
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent

def charger_counts():
    counts = {}
    with open(RACINE / "data" / "fr_freq_complet.txt", encoding="utf-8") as f:
        for ligne in f:
            p = ligne.split()
            if len(p) >= 2:
                try:
                    counts[p[0].strip().lower()] = float(p[1])
                except ValueError:
                    pass
    return counts

def charger_tirages():
    tir = [w.strip().lower() for w in (RACINE / "data" / "tirages_collectes.txt").read_text(encoding="utf-8").splitlines() if w.strip()]
    try:
        tir += [e["solution"].strip().lower() for e in json.loads((RACINE / "data" / "tirages_reels_tusmo.json").read_text(encoding="utf-8"))]
    except FileNotFoundError:
        pass
    return tir

def charger_candidats():
    mots = set()
    for nom in ("mots_solutions_coeur.txt", "mots_solutions_etendu.txt"):
        p = RACINE / "data" / nom
        if p.exists():
            mots.update(w.strip().lower() for w in p.read_text(encoding="utf-8").splitlines() if w.strip())
    return sorted(mots)

def main():
    counts = charger_counts()
    tirages = charger_tirages()
    occ = Counter(tirages)
    cands = charger_candidats()
    N = len(cands)
    couverts = sum(1 for s in cands if counts.get(s, 0.0) > 0)
    print(f"Tirages : {len(tirages)} occurrences, {len(occ)} uniques")
    print(f"Candidats : {N} (avec count : {couverts}, count=0 : {N - couverts})")

    ens = set(cands)
    hors = [w for w in occ if w not in ens]
    print(f"Tirages HORS liste candidats (ignorés du fit) : {sum(occ[w] for w in hors)} occurrences, {len(hors)} uniques")
    tir_val = [w for w in tirages if w in ens]
    idx = {s: i for i, s in enumerate(cands)}

    alphas = [round(a * 0.05, 2) for a in range(1, 41)]  # 0.05 → 2
    logN = math.log(N)
    tir_idx = [idx[w] for w in tir_val]

    def eval_modele(poids, nom):
        S = sum(poids)
        if S <= 0:
            return None
        v = [w / S for w in poids]
        best = (-1e18, None)
        for i in range(201):
            l = i / 200
            u = (1 - l) / N
            ll = 0.0
            for j in tir_idx:
                p = u + l * v[j]
                ll += math.log(p) if p > 0 else -1e18
            if ll > best[0]:
                best = (ll, l)
        ll, l = best
        print(f"  {nom:22s}: logL = {ll:10.2f}  λ* = {l:.3f}")
        return l, ll

    print(f"\nFit par vraisemblance maximale ({len(tir_val)} tirages valides) :")
    ll0 = -len(tir_val) * logN
    print(f"  {'uniforme pur':22s}: logL = {ll0:10.2f}  (référence)")

    print("  -- modèle RANG (1/rang^α) --")
    rangs = {}
    for r, s in enumerate(sorted(cands, key=lambda s: -counts.get(s, 0.0)), 1):
        rangs[s] = r
    best_r = (-1e18, None, None)
    for a in alphas:
        poids = [1.0 / (rangs[s] ** a) for s in cands]
        res = eval_modele(poids, f"rang α={a}")
        if res and res[1] > best_r[0]:
            best_r = (res[1], a, res[0])
    print(f"  >>> meilleur RANG : α={best_r[1]} λ={best_r[2]:.3f} logL={best_r[0]:.2f}")

    print("  -- modèle COUNT (count^α) --")
    best_c = (-1e18, None, None)
    for a in alphas:
        poids = [max(counts.get(s, 0.0), 0.0) ** a for s in cands]
        res = eval_modele(poids, f"count α={a}")
        if res and res[1] > best_c[0]:
            best_c = (res[1], a, res[0])
    print(f"  >>> meilleur COUNT : α={best_c[1]} λ={best_c[2]:.3f} logL={best_c[0]:.2f}")

    print(f"\nΔ logL (count − rang) = {best_c[0] - best_r[0]:+.2f}  "
          f"(Δ par tirage = {(best_c[0] - best_r[0]) / len(tir_val):+.4f} nat)")
    return 0

if __name__ == "__main__":
    sys.exit(main())
