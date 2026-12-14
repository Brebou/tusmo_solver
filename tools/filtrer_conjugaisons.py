#!/usr/bin/env python3
"""Listes SOLUTION = listes complètes — plus aucun filtrage des formes finies.

Hypothèse initiale (« la solution n'est jamais une forme finie », vérifiée sur
122 tirages LP-D) RÉFUTÉE par la suite :

  - « different »  : solution réelle enregistrée par le collecteur (tout vert) ;
  - « avaient », « etaient », « etiez » : solutions révélées (LP-D/MOTUS).

Le jeu peut donc choisir n'importe quel mot de son dictionnaire, formes finies
comprises (~0,07 % des tirages observés — rare mais réel). Le filtrage par
suffixes fabriquait des trous fatals : une solution absente de la liste rend
la certitude impossible (gagnantCertain) et le dernier coup potentiellement
faux — une manche perdue. Or un mot en trop ne coûte que le temps de le
tester en jeu. Principe retenu : rappel maximal, aucune soustraction des
listes SOLUTION.

Génère :
  - data/mots_solutions_coeur.txt   (copie intégrale du cœur)
  - data/mots_solutions_etendu.txt  (copie intégrale de l'étendu)
Garde-fou : tous les tirages réels observés restent présents.

Usage : python3 tools/filtrer_conjugaisons.py
"""

import json
import sys
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent


def main() -> int:
    secrets = {t["solution"].lower() for t in json.loads(
        (RACINE / "data" / "tirages_reels_tusmo.json").read_text(encoding="utf-8"))}
    secrets |= {w.strip().lower() for w in
                (RACINE / "data" / "tirages_collectes.txt").read_text(encoding="utf-8").splitlines()
                if w.strip()}

    for source, dest in [
        ("data/mots_tusmo_coeur.txt", "data/mots_solutions_coeur.txt"),
        ("data/mots_tusmo_etendu.txt", "data/mots_solutions_etendu.txt"),
    ]:
        mots = [w.strip() for w in (RACINE / source).read_text(encoding="utf-8").splitlines() if w.strip()]
        (RACINE / dest).write_text("\n".join(mots) + "\n", encoding="utf-8")
        print(f"{source} : {len(mots)} mots → {dest} (copie intégrale, 0 filtrage)")

    # Garde-fou sur l'étendu uniquement : le cœur est une liste curée plus
    # petite (tous les tirages ne peuvent pas y figurer).
    presents = {w.strip() for w in (RACINE / "data" / "mots_solutions_etendu.txt").read_text(encoding="utf-8").splitlines() if w.strip()}
    manquants = sorted(secrets - presents)
    if manquants:
        print(f"❌ GARDE-FOU : tirages réels absents de l'étendu : {manquants}", file=sys.stderr)
        return 1
    print(f"Garde-fou : les {len(secrets)} solutions réelles observées restent présentes.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
