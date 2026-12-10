#!/usr/bin/env python3
"""Ajoute des tirages Tusmo collectés à data/tirages_collectes.txt.

Entrée : du texte quelconque contenant des mots (collage depuis le panneau du
collector, ligne, e-mail…). Les mots sont normalisés (minuscules, sans
accents), dédoublonnés et fusionnés avec le fichier existant.

Usage :
  python3 tools/collecter_tirages.py            # colle le texte puis Ctrl-D
  python3 tools/collecter_tirages.py fichier.txt
  cat mots.txt | python3 tools/collecter_tirages.py -
"""

import re
import sys
import unicodedata
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
FICHIER = RACINE / "data" / "tirages_collectes.txt"


def sans_diacritiques(mot: str) -> str:
    nkd = unicodedata.normalize("NFD", mot)
    return "".join(c for c in nkd if not unicodedata.combining(c)).lower()


def extraire_mots(texte: str) -> set:
    bruts = re.findall(r"[A-Za-zÀ-ÿ\-']+", texte)
    return {
        sans_diacritiques(m).replace("-", "").replace("'", "")
        for m in bruts
    } - {""}


def collecter(texte: str) -> None:
    mots = extraire_mots(texte)
    existants = set(FICHIER.read_text(encoding="utf-8").split()) if FICHIER.exists() else set()
    fusion = sorted(existants | mots)
    FICHIER.write_text("\n".join(fusion) + "\n", encoding="utf-8")
    print(f"+{len(mots - existants)} tirages → {FICHIER.relative_to(RACINE)} ({len(fusion)} au total)")


def main() -> int:
    if len(sys.argv) > 1 and sys.argv[1] != "-":
        texte = Path(sys.argv[1]).read_text(encoding="utf-8")
    else:
        print("Coller les tirages puis Ctrl-D (Ctrl-Z sous Windows) :")
        texte = sys.stdin.read()
    collecter(texte)
    return 0


if __name__ == "__main__":
    sys.exit(main())
