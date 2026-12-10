#!/usr/bin/env python3
"""Collecte Tusmo : tirages réels ET liste noire des mots refusés par le jeu.

Entrée : du texte quelconque contenant des mots (collage depuis le panneau du
collector, ligne, e-mail…). Les mots sont normalisés (minuscules, sans
accents), dédoublonnés et fusionnés avec le fichier existant.

- Mode par défaut  : ajoute les tirages à data/tirages_collectes.txt
- Mode --noirs     : ajoute les mots refusés à data/mots_noirs.txt
- Mode --purger    : retire TOUS les mots de la liste noire des 4 listes du
  dépôt (coeur, etendu + les 2 listes de solutions dérivées) — à faire après
  une sync du collector, puis à commit/push pour que tout le monde en profite.

Format combiné : si le texte collé contient les marqueurs `### TIRAGES ###`
et/ou `### NOIRS ###` (format produit par le bouton 📋 du collector), les
sections sont routées automatiquement vers les bons fichiers, quel que soit
le mode. Un seul collage suffit pour mettre à jour les deux listes.

Usage :
  python3 tools/collecter_tirages.py                  # tirages, collage + Ctrl-D
  python3 tools/collecter_tirages.py fichier.txt
  cat mots.txt | python3 tools/collecter_tirages.py -
  python3 tools/collecter_tirages.py --noirs          # mots refusés
  python3 tools/collecter_tirages.py --purger         # purge les listes
"""

import re
import sys
import unicodedata
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
FICHIER = RACINE / "data" / "tirages_collectes.txt"
FICHIER_NOIRS = RACINE / "data" / "mots_noirs.txt"
LISTES = [
    RACINE / "data" / "mots_tusmo_coeur.txt",
    RACINE / "data" / "mots_tusmo_etendu.txt",
    RACINE / "data" / "mots_solutions_coeur.txt",
    RACINE / "data" / "mots_solutions_etendu.txt",
]


def sans_diacritiques(mot: str) -> str:
    nkd = unicodedata.normalize("NFD", mot)
    return "".join(c for c in nkd if not unicodedata.combining(c)).lower()


def extraire_mots(texte: str) -> set:
    bruts = re.findall(r"[A-Za-zÀ-ÿ\-']+", texte)
    return {
        sans_diacritiques(m).replace("-", "").replace("'", "")
        for m in bruts
    } - {""}


def fusionner(fichier: Path, mots: set, etiquette: str) -> None:
    existants = set(fichier.read_text(encoding="utf-8").split()) if fichier.exists() else set()
    nouveaux = mots - existants
    fusion = sorted(existants | mots)
    fichier.write_text("\n".join(fusion) + "\n", encoding="utf-8")
    print(f"+{len(nouveaux)} {etiquette} → {fichier.relative_to(RACINE)} ({len(fusion)} au total)")


MOTIF_SECTION = re.compile(r"^#{2,}\s*(TIRAGES|NOIRS)\s*#{2,}\s*$", re.MULTILINE | re.IGNORECASE)


def collecter(texte: str) -> None:
    fusionner(FICHIER, extraire_mots(texte), "tirages")


def collecter_combine(texte: str) -> int:
    """Route les sections ### TIRAGES ### / ### NOIRS ### vers les bons fichiers.

    Renvoie le nombre de sections reconnues (0 si aucun marqueur).
    """
    morceaux = MOTIF_SECTION.split(texte)
    sections = {}
    for i in range(1, len(morceaux) - 1, 2):
        sections[morceaux[i].upper()] = sections.get(morceaux[i].upper(), "") + morceaux[i + 1]
    if "TIRAGES" in sections:
        fusionner(FICHIER, extraire_mots(sections["TIRAGES"]), "tirages")
    if "NOIRS" in sections:
        fusionner(FICHIER_NOIRS, extraire_mots(sections["NOIRS"]), "mots refusés")
    return len(sections)


def collecter_noirs(texte: str) -> None:
    fusionner(FICHIER_NOIRS, extraire_mots(texte), "mots refusés")


def purger_noirs() -> int:
    if not FICHIER_NOIRS.exists():
        print("Aucune liste noire (data/mots_noirs.txt absent).")
        return 0
    noirs = {m for m in FICHIER_NOIRS.read_text(encoding="utf-8").split() if m}
    if not noirs:
        print("Liste noire vide, rien à purger.")
        return 0
    total = 0
    for liste in LISTES:
        if not liste.exists():
            print(f"⚠️ {liste.relative_to(RACINE)} absent, ignoré")
            continue
        lignes = liste.read_text(encoding="utf-8").splitlines()
        gardes = [m for m in lignes if m not in noirs]
        retires = len(lignes) - len(gardes)
        if retires:
            liste.write_text("\n".join(gardes) + "\n", encoding="utf-8")
            print(f"{liste.relative_to(RACINE)} : −{retires}")
        else:
            print(f"{liste.relative_to(RACINE)} : rien à retirer")
        total += retires
    print(f"{total} retrait(s) au total. Committer et pousser pour propager.")
    return 0


def main() -> int:
    args = sys.argv[1:]
    if "--purger" in args:
        return purger_noirs()
    mode_noirs = "--noirs" in args
    args = [a for a in args if a != "--noirs"]
    if args and args[0] != "-":
        texte = Path(args[0]).read_text(encoding="utf-8")
    else:
        print("Coller les mots puis Ctrl-D (Ctrl-Z sous Windows) :")
        texte = sys.stdin.read()
    if collecter_combine(texte):
        return 0
    if mode_noirs:
        collecter_noirs(texte)
    else:
        collecter(texte)
    return 0


if __name__ == "__main__":
    sys.exit(main())
