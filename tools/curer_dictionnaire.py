#!/usr/bin/env python3
"""Curation du dictionnaire Tusmo.

Construit deux listes à partir des sources brutes :

  - data/mots_tusmo_coeur.txt   : haute confiance. Mots validés contre le
    dictionnaire réel de tusmo.xyz (liste du bot abourtnik/tusmo-bot, égale à
    mots_fr.txt du dépôt à 2 mots près, sans les mots à tirets). Contient 0 des
    2042 mots connus comme refusés par le jeu.
  - data/mots_tusmo_etendu.txt  : rappel maximal. mots_fr_merged.txt (le superset
    du dépôt) privé des mots connus comme refusés par Tusmo. Aucun mot potentiellement
    valide n'est perdu ; les faux positifs restants sont nettoyés en jeu par le
    mécanisme de bannissement du solveur.

Sources externes (téléchargées et mises en cache) :
  - abourtnik/tusmo-bot          words.txt  (bot pour tusmo.xyz, élagué sur le jeu)
  - LP-D/MOTUS                   known_invalid_words.json (mots refusés par tusmo.xyz,
                                 vérifiés côté serveur)
  - BastLast/sutom               data/mots.txt (dictionnaire du jeu SUTOM)
  - shartiniquais/Tusmo-Solver   mots.txt (mots autorisés au Scrabble, ODS)
  - SwiTool/TusmoSolver          ods6.txt (ODS6)

Usage :
  python3 tools/curer_dictionnaire.py                # génère les listes + le rapport
  python3 tools/curer_dictionnaire.py --cache DIR    # répertoire de cache (défaut .cache_curation)
  python3 tools/curer_dictionnaire.py --interdits F  # fichier de mots interdits additionnels
                                                     # (un mot par ligne, ex: export du
                                                     #  bannissement du solveur)
"""

import argparse
import json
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

def sans_diacritiques(mot: str) -> str:
    nkd = unicodedata.normalize("NFD", mot)
    return "".join(c for c in nkd if not unicodedata.combining(c)).lower()


def charger_liste_texte(chemin: Path) -> set:
    return {
        sans_diacritiques(m.strip())
        for m in chemin.read_text(encoding="utf-8").splitlines()
        if m.strip() and "-" not in m
    }


def charger_interdits(chemin: Path) -> set:
    try:
        data = json.loads(chemin.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        data = [w.strip() for w in chemin.read_text(encoding="utf-8").splitlines()]
    return {sans_diacritiques(str(w).strip()) for w in data if str(w).strip() and "-" not in w}


def telecharger(nom: str, url: str, cache: Path) -> Path:
    cache.mkdir(parents=True, exist_ok=True)
    dest = cache / nom
    if not dest.exists():
        print(f"Téléchargement {nom} …")
        urllib.request.urlretrieve(url, dest)
    return dest


def ecrire_liste(mots: set, chemin: Path) -> None:
    with chemin.open("w", encoding="utf-8") as f:
        f.write("\n".join(sorted(mots)) + "\n")


def profils_alternatifs(merged, coeur, sutom, ods, ods6, interdits):
    """Tailles de profils plus stricts, pour décider plus tard."""
    profils = {
        "coeur ∪ (ODS ∩ SUTOM)": (coeur | (ods & sutom)) - interdits,
        "coeur ∪ ODS": (coeur | ods) - interdits,
        "coeur ∪ SUTOM": (coeur | sutom) - interdits,
        "coeur ∪ (ODS6 ∩ SUTOM)": (coeur | (ods6 & sutom)) - interdits,
    }
    return {nom: len(m - merged) for nom, m in profils.items()}, profils


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cache", default=str(RACINE / ".cache_curation"))
    parser.add_argument("--interdits", default=None,
                        help="fichier de mots interdits additionnels (1 par ligne)")
    args = parser.parse_args()

    cache = Path(args.cache)
    merged_path = RACINE / "mots_fr_merged.txt"
    if not merged_path.exists():
        print(f"Manque {merged_path}", file=sys.stderr)
        return 1

    merged = {w for w in charger_liste_texte(merged_path)}

    brut = {}
    for nom, (url, _) in SOURCES.items():
        brut[nom] = charger_liste_texte(telecharger(nom, url, cache))

    interdits = charger_interdits(telecharger("interdits_tusmo", SOURCES["interdits_tusmo"][0], cache))
    if args.interdits:
        chemin = Path(args.interdits)
        supp = {sans_diacritiques(w.strip()) for w in chemin.read_text(encoding="utf-8").splitlines() if w.strip()}
        interdits |= supp
        print(f"Interdits additionnels depuis {chemin} : {len(supp)}")

    coeur = brut["tusmo_bot"]
    etendu = (merged | coeur) - interdits

    ecrire_liste(coeur, RACINE / "data" / "mots_tusmo_coeur.txt")
    ecrire_liste(etendu, RACINE / "data" / "mots_tusmo_etendu.txt")

    stats = []
    stats.append(("merged (dépôt)", len(merged)))
    stats.append(("coeur (tusmo validé)", len(coeur)))
    stats.append(("etendu (merged - interdits)", len(etendu)))
    stats.append(("interdits connus retirés de merged", len(merged & interdits)))
    stats.append(("interdits connus présents dans coeur", len(coeur & interdits)))

    repartition = Counter()
    for w in merged - coeur:
        cle = ("O" if w in brut["ods"] else "") + ("S" if w in brut["sutom"] else "") or "aucune"
        repartition[cle] += 1

    tailles_coeur = Counter(len(w) for w in coeur if 4 <= len(w) <= 12)
    tailles_etendu = Counter(len(w) for w in etendu if 4 <= len(w) <= 12)

    lignes = []
    lignes.append("# Rapport de curation du dictionnaire Tusmo\n")
    lignes.append("| Liste | Mots |")
    lignes.append("|---|---|")
    for nom, n in stats:
        lignes.append(f"| {nom} | {n} |")
    lignes.append("\n## merged hors coeur, par source d'origine\n")
    lignes.append("| Présent dans | Mots |")
    lignes.append("|---|---|")
    for cle, n in repartition.most_common():
        lignes.append(f"| {cle} | {n} |")
    lignes.append("\n## Répartition par longueur (4–12 lettres)\n")
    lignes.append("| Longueur | coeur | etendu |")
    lignes.append("|---|---|---|")
    for l in range(4, 13):
        lignes.append(f"| {l} | {tailles_coeur[l]} | {tailles_etendu[l]} |")
    alt, _ = profils_alternatifs(merged, coeur, brut["sutom"], brut["ods"], brut["ods6"], interdits)
    lignes.append("\n## Profils alternatifs (hors merged, candidats à un futur resserage)\n")
    for nom, n in alt.items():
        lignes.append(f"- {nom} : {n} mots hors merged")
    (RACINE / "data" / "curation_rapport.md").write_text("\n".join(lignes) + "\n", encoding="utf-8")

    for nom, n in stats:
        print(f"{nom:45} {n}")
    print(f"\nÉcrit : data/mots_tusmo_coeur.txt, data/mots_tusmo_etendu.txt, data/curation_rapport.md")
    return 0


if __name__ == "__main__":
    sys.exit(main())
