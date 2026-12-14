#!/usr/bin/env python3
"""Fit par vraisemblance maximale de la loi de tirage des solutions Tusmo.

Modèle : P(s) = (1−λ)/N + λ·w_s(α)/Σ w(α)  (mélange uniforme + poids)
  - mode 'counts' : w_s = count_s^α  (count BRUT de fr_freq_complet.txt)
  - mode 'rank'   : w_s = 1/rang_s^α (Zipf sur rangs — l'ancien modèle)

On compare la vraisemblance des tirages collectés (2139 occurrences) sous :
uniforme pur, meilleur Zipf-rang, meilleur Zipf-count, et on affiche les (λ,α)
optimaux. Si le modèle counts gagne nettement, le prior doit utiliser les
counts bruts et non les rangs.

Usage : python3 tools/fit_prior.py [counts.txt] [--cv]
  counts.txt : fichier « mot count » (défaut data/fr_freq_complet.txt)
  --cv       : fit (λ, α) sur la moitié des tirages, logL rapporté aussi sur
               l'autre moitié (comparaison honnête entre sources / mélanges
               empiriques — sans ça, un prior nourri des tirages eux-mêmes
               surapprend).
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

def charger_counts_fichier(chemin):
    counts = {}
    with open(chemin, encoding="utf-8") as f:
        for ligne in f:
            p = ligne.split()
            if len(p) >= 2:
                try:
                    counts[p[0].strip().lower()] = float(p[1])
                except ValueError:
                    pass
    return counts

def main():
    args = [a for a in sys.argv[1:]]
    cv = "--cv" in args
    fichier = next((a for a in args if not a.startswith("--")), None)
    chemin = Path(fichier) if fichier else RACINE / "data" / "fr_freq_complet.txt"
    counts = charger_counts_fichier(chemin)
    tirages = charger_tirages()
    if cv:
        tir_train, tir_held = tirages[0::2], tirages[1::2]
    else:
        tir_train, tir_held = tirages, []
    occ = Counter(tir_train)
    cands = charger_candidats()
    N = len(cands)
    couverts = sum(1 for s in cands if counts.get(s, 0.0) > 0)
    print(f"Tirages : {len(tirages)} occurrences, {len(occ)} uniques")
    print(f"Candidats : {N} (avec count : {couverts}, count=0 : {N - couverts})")

    ens = set(cands)
    hors = [w for w in occ if w not in ens]
    print(f"Tirages HORS liste candidats (ignorés du fit) : {sum(occ[w] for w in hors)} occurrences, {len(hors)} uniques")
    tir_val = [w for w in tir_train if w in ens]
    tir_held_val = [w for w in tir_held if w in ens]
    idx = {s: i for i, s in enumerate(cands)}

    alphas = [round(a * 0.05, 2) for a in range(1, 41)]  # 0.05 → 2
    logN = math.log(N)
    tir_idx = [idx[w] for w in tir_val]
    held_idx = [idx[w] for w in tir_held_val]

    def eval_modele(poids, nom):
        S = sum(poids)
        if S <= 0:
            return None
        v = [w / S for w in poids]
        best = (-1e18, None, None)
        for i in range(201):
            l = i / 200
            u = (1 - l) / N
            ll = 0.0
            for j in tir_idx:
                p = u + l * v[j]
                ll += math.log(p) if p > 0 else -1e18
            if ll > best[0]:
                best = (ll, l, None)
        ll, l, _ = best
        ll_held = None
        if held_idx:
            u = (1 - l) / N
            ll_held = sum(math.log(u + l * v[j]) if (u + l * v[j]) > 0 else -1e18 for j in held_idx)
        return l, ll, ll_held

    print(f"\nSource : {chemin.name}\nFit par vraisemblance maximale ({len(tir_val)} tirages valides) :")
    ll0 = -len(tir_val) * logN
    print(f"  {'uniforme pur':22s}: logL = {ll0:10.2f}  (référence)")

    print("  -- modèle COUNT (count^α) --")
    best_c = (-1e18, None, None, None)
    for a in alphas:
        poids = [max(counts.get(s, 0.0), 0.0) ** a for s in cands]
        res = eval_modele(poids, f"count α={a}")
        if res and res[1] > best_c[0]:
            best_c = (res[1], a, res[0], res[2])
    suffixe = f"  logL held-out = {best_c[3]:.2f} ({len(tir_held_val)} tirages)" if held_idx else ""
    print(f"  >>> meilleur COUNT : α={best_c[1]} λ={best_c[2]:.3f} logL={best_c[0]:.2f}{suffixe}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
