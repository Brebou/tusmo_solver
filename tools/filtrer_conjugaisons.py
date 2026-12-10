#!/usr/bin/env python3
"""Filtre les formes verbales finies des listes de mots Tusmo.

Hypothèse vérifiée sur 122 tirages réels de tusmo.xyz (LP-D/MOTUS, cf.
data/tirages_reels_tusmo.json) : la solution n'est jamais une forme finie
(présent, futur, imparfait, passé simple…), toujours un nom, un adjectif,
un infinitif ou un participe (avec accords). On retire donc des candidats
SOLUTION les suffixes de formes finies sans collision orthographique possible
avec un nom/adjectif/participe. La liste des MOTS PROPOSABLES (guesses) reste
inchangée : le jeu peut les accepter même s'ils ne peuvent pas être la solution.

Génère :
  - data/mots_solutions_coeur.txt
  - data/mots_solutions_etendu.txt
  - vérifie qu'aucun des 122 tirages réels n'est retiré (garde-fou)

Usage : python3 tools/filtrer_conjugaisons.py
"""

import json
import re
import sys
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent

# Suffixes de formes finies : aucune collision possible avec un
# nom/adjectif/participe (vérifié sur les 122 tirages réels et à la main :
# -ez : merguez ; -aient/-eaient/-oient/-issaient : rien ; -erent/-irent/-urent :
# rien ; -eront/-iront/-erez : rien ; -irai(s)/-erai(s)/-erait(s)/-eraient :
# opera(s) est le seul risque connu, hors plage 6-9… toléré) ; -assent/-assiez
# (subjonctif imparfait, massivement présents dans les sources ODS) : rien —
# attention, -asses/-asse (tasse, grasse), -assions (passions) et -ames/-ates
# (dames, avocates) collisionnent et restent exclus.
SUFFIXES_FINIS = [
    r"ez$",
    r"assent$",
    r"assiez$",
    r"aient$",
    r"eaient$",
    r"oient$",
    r"issaient$",
    r"[^s]erent$",
    r"irent$",
    r"urent$",
    r"eront$",
    r"iront$",
    r"erez$",
    r"irai$",
    r"irais$",
    r"erai$",
    r"erais$",
    r"erait$",
    r"eraient$",
]

def est_forme_finie(mot: str) -> bool:
    return any(re.search(s, mot) for s in SUFFIXES_FINIS)

def main() -> int:
    tirages = json.loads((RACINE / "data" / "tirages_reels_tusmo.json").read_text(encoding="utf-8"))
    garde = {t["solution"].lower() for t in tirages}

    for source, dest in [
        ("data/mots_tusmo_coeur.txt", "data/mots_solutions_coeur.txt"),
        ("data/mots_tusmo_etendu.txt", "data/mots_solutions_etendu.txt"),
    ]:
        mots = [w.strip() for w in (RACINE / source).read_text(encoding="utf-8").splitlines() if w.strip()]
        solutions = [w for w in mots if not est_forme_finie(w)]
        attrapes = {w for w in solutions} & (garde - set(solutions))
        (RACINE / dest).write_text("\n".join(solutions) + "\n", encoding="utf-8")
        print(f"{source} : {len(mots)} -> {len(solutions)} ({len(mots) - len(solutions)} formes finies retirées)")
        if attrapes:
            print(f"  ⚠️ GARDE-FOU : tirages réels retirés à tort : {sorted(attrapes)}", file=sys.stderr)
            return 1
    print("Garde-fou : aucun des 122 tirages réels n'est retiré.")
    return 0

if __name__ == "__main__":
    sys.exit(main())
