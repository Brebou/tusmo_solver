# Tusmo Solver

Solveur et bot pour le jeu Tusmo (tusmo.fr / tusmo.xyz).

- `tusmo_solver.user.js` : userscript v6.6 — détection de grille, modes read/suggest/auto/boting, bannissement persistant des mots refusés par le jeu, ouvreurs précalculés puis stratégie eatt avec garantie de victoire (fin de partie sans perte).
- `tusmo_coach.user.js` : bot pédagogique v1.0 — vous jouez, le coach note chaque coup (écart au meilleur coup eatt, information, pire cas, garantie), donne des indices progressifs (3 niveaux), un récap de fin de manche face au bot de référence et un score de session persistant.
- `tusmo_collector.user.js` : collecteur v6.6 — solveur rapide sans perte qui enregistre chaque mot trouvé en mode infini et le pousse sur GitHub (`data/tirages_collectes.txt`) pour le banc d'essai.
- Les scripts chargent leurs listes depuis `data/` (branche `main`, via raw.githubusercontent.com).

## Données

| Fichier | Mots | Rôle |
|---|---|---|
| `data/mots_tusmo_coeur.txt` | 318 885 | Haute confiance : mots validés contre le dictionnaire réel de tusmo.xyz (zéro mot connu comme refusé). Idéal pour suggérer des mots jouables à un humain. |
| `data/mots_tusmo_etendu.txt` | 422 510 | Rappel maximal : superset du dépôt (`mots_fr_merged.txt`) privé des mots connus comme refusés par le jeu. Aucun mot potentiellement valide n'est perdu ; les rares faux positifs sont bannis en jeu par le solveur. |
| `mots_fr.txt` | 318 883 | Liste historique, identique au cœur à 2 mots près. |
| `mots_fr_filtres.txt` | 274 268 | Liste historique filtrée. |
| `mots_fr_merged.txt` | 422 666 | Superset historique (contient 156 mots refusés par tusmo.xyz). |

### Méthode de curation

Le dictionnaire de validation de Tusmo est côté serveur et non extractible directement.
La curation s'appuie donc sur du recoupement de sources (voir
[`data/curation_rapport.md`](data/curation_rapport.md) pour les chiffres complets) :

- **Cœur** : liste du bot [abourtnik/tusmo-bot](https://github.com/abourtnik/tusmo-bot)
  (mots à tirets exclus, injouables au clavier), élaguée contre le jeu — elle ne contient
  **aucun** des 2 042 mots refusés documentés par
  [LP-D/MOTUS](https://github.com/LP-D/MOTUS) (`known_invalid_words.json`, vérifiés côté
  serveur sur tusmo.xyz), contre 207 pour la liste Scrabble ODS et 156 pour `mots_fr_merged.txt`.
- **Étendu** : cœur + `mots_fr_merged.txt`, moins les mots refusés connus. Chaque mot du
  merged est adossé à au moins une vraie source (SUTOM, ODS, cœur tusmo).

### Régénérer / mettre à jour

```bash
python3 tools/curer_dictionnaire.py                      # listes + data/curation_rapport.md
python3 tools/curer_dictionnaire.py --interdits bans.txt # + mots interdits additionnels
```

La boucle d'amélioration : les mots bannis en jeu par le solveur (clé `tusmo_mots_interdits`,
bouton 🚫 du panneau) peuvent être exportés et passés à `--interdits` pour resserrer les listes.
