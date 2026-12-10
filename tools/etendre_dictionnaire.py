#!/usr/bin/env python3
"""Extension de l'étendu : fusion de TOUTES les sources disponibles.

Pourquoi : des mots acceptés par le jeu manquaient à toutes les listes
(cliquée : participe féminin de « cliquer », absent de tusmo_bot, SUTOM et
mots_fr_merged ; gobage et futons n'étaient que dans SUTOM/ODS). Le cœur
(validé tusmo.xyz) est volontairement épargné par ce biais — il ne reçoit que
des mots vérifiés en jeu — mais l'étendu (rappel maximal) fusionne désormais
toutes les sources, moins les mots connus comme refusés :

  - data/mots_tusmo_coeur.txt   (inchangé ici, + mots validés manuellement)
  - abourtnik/tusmo-bot         words.txt  (liste tusmo.xyz élaguée)
  - BastLast/sutom              data/mots.txt
  - shartiniquais/Tusmo-Solver  mots.txt (ODS)
  - SwiTool/TusmoSolver         ods6.txt
  - mots_fr_merged.txt          (superset historique du dépôt)

moins :
  - LP-D/MOTUS known_invalid_words.json (mots refusés, vérifiés serveur)
  - data/mots_noirs.txt (liste noire du collecteur, mots refusés en jeu)

Les formes finies sont retirées des listes SOLUTION à part, par
filtrer_conjugaisons.py (à lancer juste après).

Garde-fou : chaque tirage de data/tirages_collectes.txt doit rester présent.

Usage :
  python3 tools/etendre_dictionnaire.py                # met à jour l'étendu
  python3 tools/etendre_dictionnaire.py --cache DIR    # cache (défaut .cache_curation)
"""

import argparse
import json
import re
import sys
import unicodedata
import urllib.request
from collections import Counter
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent

SOURCES = {
    "tusmo_bot": (
        "https://raw.githubusercontent.com/abourtnik/tusmo-bot/main/words.txt",
        "bot tusmo.xyz élagué contre le jeu",
    ),
    "interdits_tusmo": (
        "https://raw.githubusercontent.com/LP-D/MOTUS/main/data/known_invalid_words.json",
        "mots refusés par tusmo.xyz (vérification serveur)",
    ),
    "sutom": (
        "https://raw.githubusercontent.com/BastLast/sutom/main/data/mots.txt",
        "dictionnaire du jeu SUTOM",
    ),
    "ods": (
        "https://raw.githubusercontent.com/shartiniquais/Tusmo-Solver/main/mots.txt",
        "mots autorisés au Scrabble (ODS)",
    ),
    "ods6": (
        "https://raw.githubusercontent.com/SwiTool/TusmoSolver/main/ods6.txt",
        "ODS6",
    ),
}

ASCII = re.compile(r"^[a-z]+$")


def sans_diacritiques(mot: str) -> str:
    nkd = unicodedata.normalize("NFD", mot)
    return "".join(c for c in nkd if not unicodedata.combining(c)).lower()


def charger_liste_texte(chemin: Path) -> set:
    return {
        sans_diacritiques(m.strip())
        for m in chemin.read_text(encoding="utf-8").splitlines()
        if m.strip() and "-" not in m
    }


def telecharger(nom: str, url: str, cache: Path) -> Path:
    cache.mkdir(parents=True, exist_ok=True)
    dest = cache / nom
    if not dest.exists():
        print(f"Téléchargement {nom} …")
        urllib.request.urlretrieve(url, dest)
    return dest


def propre(mots: set) -> set:
    return {w for w in mots if ASCII.match(w)}


def ecrire_liste(mots: set, chemin: Path) -> None:
    with chemin.open("w", encoding="utf-8") as f:
        f.write("\n".join(sorted(mots)) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cache", default=str(RACINE / ".cache_curation"))
    args = parser.parse_args()
    cache = Path(args.cache)

    coeur = propre(charger_liste_texte(RACINE / "data" / "mots_tusmo_coeur.txt"))
    etendu_avant = propre(charger_liste_texte(RACINE / "data" / "mots_tusmo_etendu.txt"))

    brut = {}
    for nom, (url, _) in SOURCES.items():
        brut[nom] = propre(charger_liste_texte(telecharger(nom, url, cache)))
    if (RACINE / "mots_fr_merged.txt").exists():
        brut["merged"] = propre(charger_liste_texte(RACINE / "mots_fr_merged.txt"))

    interdits = brut["interdits_tusmo"]
    noirs = RACINE / "data" / "mots_noirs.txt"
    if noirs.exists():
        supp = propre(charger_liste_texte(noirs))
        interdits |= supp
        if supp:
            print(f"Liste noire du collecteur : {len(supp)} mot(s) retiré(s)")

    fusion = set(etendu_avant) | set(coeur)
    for nom, mots in brut.items():
        fusion |= mots
    etendu_apres = fusion - interdits

    delta = etendu_apres - etendu_avant
    perdus = etendu_avant - etendu_apres
    provenance = Counter()
    for w in delta:
        clés = "aucune"
        if w in brut["ods6"]:
            clés = "O6"
        if w in brut["ods"]:
            clés = "ODS" + ("+O6" if "O6" in clés else "")
        if w in brut["sutom"]:
            clés += "+S"
        provenance[clés] += 1

    tirages = [
        w.strip()
        for w in (RACINE / "data" / "tirages_collectes.txt").read_text(encoding="utf-8").splitlines()
        if w.strip()
    ]
    manquants = [t for t in tirages if t not in etendu_apres]
    if manquants:
        print(f"❌ GARDE-FOU : tirages réels absents de la nouvelle étendu : {manquants}", file=sys.stderr)
        return 1

    ecrire_liste(etendu_apres, RACINE / "data" / "mots_tusmo_etendu.txt")

    print(f"Étendu : {len(etendu_avant)} -> {len(etendu_apres)} (+{len(delta)}, −{len(perdus) if perdus else 0})")
    print("Provenance des ajouts :")
    for cle, n in provenance.most_common():
        print(f"  {cle:8s} {n}")
    print(f"Garde-fou : les {len(tirages)} tirages collectés restent présents.")
    print("Puis : python3 tools/filtrer_conjugaisons.py")
    return 0


if __name__ == "__main__":
    sys.exit(main())
