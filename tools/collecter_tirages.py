#!/usr/bin/env python3
"""Collecte Tusmo : tirages réels ET liste noire des mots refusés par le jeu.

Entrée : du texte quelconque contenant des mots (collage depuis le panneau du
collector, ligne, e-mail…). Les mots sont normalisés (minuscules, sans
accents), dédoublonnés et fusionnés avec le fichier existant.

- Mode par défaut  : ajoute les tirages à data/tirages_collectes.txt
- Mode --noirs     : ajoute les mots refusés à data/mots_noirs.txt
- Mode --acceptes  : ajoute les mots acceptés à data/mots_acceptes.txt
- Collage combiné  : un texte contenant des sections « ### TIRAGES ### »,
  « ### NOIRS ### » et « ### ACCEPTES ### » (bouton 📋 du bot) est routé
  automatiquement, quel que soit le mode. Tirages = mots effectivement à
  trouver (tout vert) ; acceptés = mots admis par le dictionnaire du jeu
  (toute soumission affichée dans la grille, sondes du checker comprises) —
  le jeu accepte plus qu'il ne tire (ex. verbes conjugués).
- Mode --purger    : retire TOUS les mots de la liste noire des 4 listes du
  dépôt (coeur, etendu + les 2 listes de solutions dérivées) — à faire après
  une sync du collector, puis à commit/push pour que tout le monde en profite.

Usage :
  python3 tools/collecter_tirages.py                  # tirages, collage + Ctrl-D
  python3 tools/collecter_tirages.py fichier.txt
  cat mots.txt | python3 tools/collecter_tirages.py -
  python3 tools/collecter_tirages.py --noirs          # mots refusés
  python3 tools/collecter_tirages.py --acceptes       # mots acceptés
  python3 tools/collecter_tirages.py --purger         # purge les listes
"""

import re
import sys
import unicodedata
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
FICHIER = RACINE / "data" / "tirages_collectes.txt"
FICHIER_NOIRS = RACINE / "data" / "mots_noirs.txt"
FICHIER_ACCEPTES = RACINE / "data" / "mots_acceptes.txt"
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


def collecter(texte: str) -> None:
    fusionner(FICHIER, extraire_mots(texte), "tirages")


def collecter_noirs(texte: str) -> None:
    fusionner(FICHIER_NOIRS, extraire_mots(texte), "mots refusés")


def collecter_acceptes(texte: str) -> None:
    fusionner(FICHIER_ACCEPTES, extraire_mots(texte), "mots acceptés")


MOTIF_SECTION = re.compile(
    r"^#{2,}\s*(TIRAGES|NOIRS|ACCEPTES)\s*#{2,}\s*$", re.MULTILINE | re.IGNORECASE
)


def collecter_combine(texte: str) -> bool:
    """Route les sections « ### TIRAGES ### / ### NOIRS ### » d'un collage combiné.

    Renvoie True si le texte était au format combiné (traité), False sinon.
    Un texte sans marqueur n'est pas touché : il suit le mode de la ligne de
    commande.
    """
    if not MOTIF_SECTION.search(texte):
        return False
    parties = {"TIRAGES": [], "NOIRS": [], "ACCEPTES": []}
    courant = None
    for ligne in texte.splitlines():
        m = re.match(r"^\s*#{2,}\s*(TIRAGES|NOIRS|ACCEPTES)\s*#{2,}\s*$", ligne, re.IGNORECASE)
        if m:
            courant = m.group(1).upper()
            continue
        if courant:
            parties[courant].append(ligne)
    if parties["TIRAGES"]:
        collecter("\n".join(parties["TIRAGES"]))
    if parties["NOIRS"]:
        collecter_noirs("\n".join(parties["NOIRS"]))
    if parties["ACCEPTES"]:
        collecter_acceptes("\n".join(parties["ACCEPTES"]))
    return True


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
    mode_acceptes = "--acceptes" in args
    args = [a for a in args if a != "--noirs" and a != "--acceptes"]
    if args and args[0] != "-":
        texte = Path(args[0]).read_text(encoding="utf-8")
    else:
        print("Coller les mots puis Ctrl-D (Ctrl-Z sous Windows) :")
        texte = sys.stdin.read()
    if collecter_combine(texte):
        return 0
    if mode_noirs:
        collecter_noirs(texte)
    elif mode_acceptes:
        collecter_acceptes(texte)
    else:
        collecter(texte)
    return 0


if __name__ == "__main__":
    sys.exit(main())
