#!/usr/bin/env python3
"""Calibration du prior de fréquence : est-ce que Tusmo tire ses solutions
uniformément dans sa liste, ou avec une probabilité liée à la fréquence du
français ?

Méthode : on compare la distribution des « counts » de fréquence française
(data/fr_freq_complet.txt, mot count) des tirages réels collectés
(data/tirages_collectes.txt) à deux hypothèses simulées sur la même liste de
solutions candidates :
  H0 (uniforme)  : chaque solution a la même proba d'être tirée ;
  H1 (fréquence) : la proba est proportionnelle au count de fréquence.

On regarde la moyenne de log(1+count) observée vs les deux attentes, et un
test simple de corrélation rang / probabilité. Si l'observé colle à H0,
le prior de fréquence n'apportera (presque) rien ; s'il se rapproche de H1,
le prior a un potentiel.

Usage : python3 tools/calibrer_prior.py
"""
import json
import math
import sys
from collections import Counter
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent

def charger_counts():
    counts = {}
    chemin = RACINE / "data" / "fr_freq_complet.txt"
    with open(chemin, encoding="utf-8") as f:
        for ligne in f:
            parties = ligne.split()
            if len(parties) >= 2:
                mot = parties[0].strip().lower()
                try:
                    counts[mot] = float(parties[1])
                except ValueError:
                    pass
    return counts

def charger_tirages():
    chemin = RACINE / "data" / "tirages_collectes.txt"
    return [w.strip().lower() for w in chemin.read_text(encoding="utf-8").splitlines() if w.strip()]

def charger_reels():
    chemin = RACINE / "data" / "tirages_reels_tusmo.json"
    if not chemin.exists():
        return []
    return [e["solution"].strip().lower() for e in json.loads(chemin.read_text(encoding="utf-8"))]

def charger_solutions():
    mots = set()
    for nom in ("mots_solutions_coeur.txt", "mots_solutions_etendu.txt"):
        chemin = RACINE / "data" / nom
        if chemin.exists():
            mots.update(w.strip().lower() for w in chemin.read_text(encoding="utf-8").splitlines() if w.strip())
    return mots

def main():
    counts = charger_counts()
    tirages = charger_tirages() + charger_reels()
    # dédoublonnage pondéré par occurrences
    occ = Counter(tirages)
    sols = charger_solutions()

    def logc(mot):
        return math.log1p(counts.get(mot, 0.0))

    # Observé : moyenne de log(1+count) des tirages (pondérée par occurrences).
    obs = sum(occ[m] * logc(m) for m in occ) / sum(occ.values())

    # Candidats avec un count connu (ceux qui peuvent recevoir un prior non nul).
    cands = [s for s in sols if s in counts]
    sans = len(sols) - len(cands)
    # H0 : uniforme sur les candidats.
    h0 = sum(logc(s) for s in cands) / len(cands) if cands else 0
    # H1 : proportionnel au count.
    tot = sum(counts[s] for s in cands)
    h1 = sum(counts[s] * logc(s) for s in cands) / tot if tot else 0

    # Fraction des tirages dans le top-x % fréquent des candidats, comparée à
    # l'attendu uniforme (fraction des candidats dans ce top).
    cands_tries = sorted(cands, key=lambda s: -counts[s])
    def fraction_top(pct, echantillon):
        n = max(1, int(len(cands_tries) * pct))
        top = set(cands_tries[:n])
        if isinstance(echantillon, Counter):
            dans = sum(occ[m] for m in occ if m in top)
            tot_e = sum(occ.values())
        else:
            dans = sum(1 for s in echantillon if s in top)
            tot_e = len(echantillon)
        return dans / tot_e, n / len(cands_tries)

    print(f"Tirages collectés (uniques/total) : {len(occ)}/{sum(occ.values())}")
    print(f"Candidats solutions : {len(sols)} (avec count fréquence : {len(cands)}, sans : {sans})")
    print()
    print(f"Moyenne log(1+count) :")
    print(f"  observée (tirages)   : {obs:.2f}")
    print(f"  H0 uniforme          : {h0:.2f}")
    print(f"  H1 prop. fréquence   : {h1:.2f}")
    pos = (obs - h0) / (h1 - h0) if abs(h1 - h0) > 1e-9 else float("nan")
    print(f"  position observée sur l'axe H0→H1 : {pos:.2f} (0 = uniforme, 1 = fréquence)")
    print()
    for pct in (0.01, 0.05, 0.20):
        fo, fu = fraction_top(pct, occ)
        print(f"  tirages dans le top {int(pct*100)} % des candidats : {fo*100:5.1f} %  (attendu uniforme : {fu*100:.1f} %)")
    print()
    # Zipf check : p(tirage) vs rang — corrélation de Spearman simple.
    rang = {s: i + 1 for i, s in enumerate(cands_tries)}
    pairs = [(rang[m], occ[m]) for m in occ if m in rang]
    if len(pairs) > 10:
        # Spearman à la main
        rs = sorted(range(len(pairs)), key=lambda i: pairs[i][0])
        os_ = sorted(range(len(pairs)), key=lambda i: -pairs[i][1])
        r_rang = [0] * len(pairs); r_occ = [0] * len(pairs)
        for r, i in enumerate(rs): r_rang[i] = r
        for r, i in enumerate(os_): r_occ[i] = r
        n = len(pairs)
        mr = sum(r_rang) / n; mo = sum(r_occ) / n
        cov = sum((r_rang[i] - mr) * (r_occ[i] - mo) for i in range(n))
        vr = math.sqrt(sum((r_rang[i] - mr) ** 2 for i in range(n)))
        vo = math.sqrt(sum((r_occ[i] - mo) ** 2 for i in range(n)))
        rho = cov / (vr * vo) if vr and vo else float("nan")
        print(f"Spearman rang-fréquence × nb d'occurrences : {rho:.3f} (n={n} mots tirés)")
        print("  négatif = les mots fréquents (rang faible) sont sur-tirés → prior utile.")
    return 0

if __name__ == "__main__":
    sys.exit(main())
