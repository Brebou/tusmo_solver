#!/usr/bin/env python3
"""Retire les formes verbales finies non ambiguës des listes de solutions."""

import json
import re
import sys
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent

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

HOMOGRAPHES_PROTEGES = frozenset({
    "avocates",
    "assez",
    "brai",
    "dames",
    "different",
    "fez",
    "grasse",
    "merguez",
    "chez",
    "nez",
    "opera",
    "operas",
    "passions",
    "tasse",
    "trait",
})


def est_forme_finie(mot: str) -> bool:
    mot = mot.strip().lower()
    return mot not in HOMOGRAPHES_PROTEGES and any(
        re.search(suffixe, mot) for suffixe in SUFFIXES_FINIS
    )


def main() -> int:
    tirages = json.loads(
        (RACINE / "data" / "tirages_reels_tusmo.json").read_text(encoding="utf-8")
    )
    observes = {t["solution"].lower() for t in tirages}
    observes |= {
        w.strip().lower()
        for w in (RACINE / "data" / "tirages_collectes.txt").read_text(encoding="utf-8").splitlines()
        if w.strip()
    }

    for source, dest in [
        ("data/mots_tusmo_coeur.txt", "data/mots_solutions_coeur.txt"),
        ("data/mots_tusmo_etendu.txt", "data/mots_solutions_etendu.txt"),
    ]:
        mots = [
            w.strip()
            for w in (RACINE / source).read_text(encoding="utf-8").splitlines()
            if w.strip()
        ]
        solutions = [w for w in mots if not est_forme_finie(w)]
        retires = sorted(observes & (set(mots) - set(solutions)))
        (RACINE / dest).write_text("\n".join(solutions) + "\n", encoding="utf-8")
        print(
            f"{source} : {len(mots)} -> {len(solutions)} "
            f"({len(mots) - len(solutions)} formes finies retirées)"
        )
        if retires:
            print(f"  Formes finies filtrées parmi les solutions observées : {retires}")

    print("Les listes de guesses restent intactes ; le repli utilise le dictionnaire complet.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
