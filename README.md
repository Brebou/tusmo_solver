# Tusmo Solver

Solveur et bot pour le jeu Tusmo (tusmo.fr / tusmo.xyz).

- `tusmo_solver.user.js` : userscript v7.3 — détection de grille, modes read/suggest/auto/boting, bannissement persistant des mots refusés par le jeu, ouvreurs précalculés puis stratégie eatt avec garantie de victoire (fin de partie sans perte) et biais de fréquence dynamique (quasi nul à l'ouverture — 0.01× — car l'opening est trop déterminant, renforcé à partir du coup 2 — 0.1× — quand l'information récoltée oriente vers les mots plausibles ; `EATT_FREQ_BIAS_OUVERTURE`/`EATT_FREQ_BIAS` ajustables, banc `--freq-bias` pour fixer une valeur). Garde anti-popup : tant qu'une fenêtre contextuelle du jeu est ouverte, le bot ne lit plus, ne tape plus et ne bannit plus (reprise sur état frais à la fermeture, mot en vol abandonné sans bannissement ; un mot banni ne ressort plus du cache de choix et un changement de manche en cours d'envoi est détecté immédiatement). Un mot est banni dès l'un des trois signaux de refus : grille figée, 2 toasts « mot inconnu », ou 4 propositions (Entrée) sans validation — le compteur d'Entrée garantit la sortie de boucle même si la lecture de la grille est instable.
- `tusmo_coach.user.js` : bot pédagogique v1.0 — vous jouez, le coach note chaque coup (écart au meilleur coup eatt, information, pire cas, garantie), donne des indices progressifs (3 niveaux), un récap de fin de manche face au bot de référence et un score de session persistant.
- `tusmo_collector.user.js` : collecteur v7.7 — moteur de collecte de masse : **arbre de décision précalculé** (`data/arbre_collecte.json`, généré par `tools/arbre_collecte.mjs`) — tant que le chemin de feedbacks reste dans l'arbre, le mot suivant est une descente d'arbre à coût nul (~55 % des décisions d'une partie aléatoire, aucun algo live) ; repli table d'ouverture puis eatt live avec garantie de victoire et anti-impasse ; **anti-blocage** : si la manche devient insoluble en liste (solution hors dictionnaire), génération de mots compatibles avec toutes les couleurs observées et soumission un à un (un refus ne coûte rien, le bannissement purge les ratés) — plus aucune attente infinie ; bannissement après 4 propositions sans validation ; à quasi égalité d'information le mot le plus fréquent est joué (maximise la probabilité d'acceptation serveur) ; frappe synchrone en mode boting (un mot part en ~1 frame). Enregistre chaque mot trouvé en mode infini (stockage local du navigateur, copie via le bouton 📋 d'un collage combiné « ### TIRAGES ### … ### NOIRS ### » (tirages + liste noire, ingéré tel quel par `collecter_tirages.py` ou le notebook)), bouton ↻ Reset pour vider tirages collectés et liste noire, et même garde anti-popup.
- Les scripts chargent leurs listes depuis `data/` (branche `main`, via raw.githubusercontent.com).

## Données

| Fichier | Mots | Rôle |
|---|---|---|
| `data/mots_tusmo_coeur.txt` | 318 976 | Haute confiance : mots validés contre le dictionnaire réel de tusmo.xyz + mots vérifiés en jeu collectés par le collecteur (zéro mot connu comme refusé). Idéal pour suggérer des mots jouables à un humain. |
| `data/mots_tusmo_etendu.txt` | 563 462 | Rappel maximal : fusion de toutes les sources (dépôt, cœur, SUTOM, ODS, ODS6, dictionnaire du jeu extrait par [LP-D/MOTUS](https://github.com/LP-D/MOTUS), mots validés serveur, solutions révélées, tirages collectés) privée des seuls mots refusés **hors** dictionnaire du jeu. Couverture vérifiée : 0 mot du dictionnaire du jeu extrait manquant. |
| `data/mots_noirs.txt` | 56 | Liste noire : mots refusés par le jeu (4 propositions sans validation), assainie des mots que le dictionnaire du jeu extrait contient (faux refus spam/lag). Alimentée manuellement (export local du collecteur), purgée des listes par `collecter_tirages.py --purger`. |
| `data/mots_acceptes.txt` | — | Mots acceptés par le dictionnaire du jeu (toute soumission affichée dans la grille, sondes du checker comprises) — distinct des tirages : le jeu accepte plus qu'il ne tire (ex. verbes conjugués). Alimenté par la section `### ACCEPTES ###` du collage combiné. |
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
- **Étendu** : fusion de toutes les sources (cœur, `mots_fr_merged.txt`, SUTOM, ODS, ODS6,
  **dictionnaire du jeu extrait** `corpus_fr.txt` de [LP-D/MOTUS](https://github.com/LP-D/MOTUS) —
  vérité terrain de ce qui est typable, mots validés serveur, solutions révélées, tirages
  collectés). Ne sont soustraits que les mots refusés **hors** dictionnaire du jeu et hors
  tirages réels : 2 036 des 2 042 « refusés serveur » LP-D figurent dans le dictionnaire du
  jeu (faux refus spam/lag), de même que 20 des 76 noirs du collecteur — ces contradictions
  sont résolues en faveur du jeu. Couverture : 0 mot du dictionnaire du jeu extrait manquant.
- **Listes solutions** : listes de propositions filtrées des formes verbales finies non
  ambiguës par `tools/filtrer_conjugaisons.py`. Les listes de guesses restent complètes.
  Les homographes non verbaux sont conservés (`merguez`, `opéra`, `trait`, etc.). Les formes
  purement verbales sont retirées des candidats initiaux, même si elles ont été observées
  comme solutions ; si le filtrage ne laisse aucun candidat, le solveur, le reviewer et le
  suggestor rejouent le filtrage depuis la liste complète avec tout l'historique des coups.

### Régénérer / mettre à jour

```bash
python3 tools/curer_dictionnaire.py                      # listes de base + data/curation_rapport.md
python3 tools/etendre_dictionnaire.py                    # extension de l'étendu (toutes les sources)
python3 tools/filtrer_conjugaisons.py                    # régénère les listes solutions
python3 tools/curer_dictionnaire.py --interdits bans.txt # + mots interdits additionnels
python3 tools/collecter_tirages.py --purger              # retire les mots de data/mots_noirs.txt des 4 listes
python3 tools/collecter_tirages.py --acceptes            # mots acceptés (export checker)
```

La boucle d'amélioration : les mots bannis en jeu par le solveur (clé `tusmo_mots_interdits`,
bouton 🚫 du panneau) peuvent être exportés et passés à `--interdits` pour resserrer les listes.
Le collecteur bannit de son côté les mots refusés : détection par observation de la grille
(4 propositions successives sans aucune évolution de la grille = refus, les lectures de
grille ratées ne réinitialisent plus rien), bannis localement (même clé, purgeable via le
bouton ♻ Reset qui vide aussi les tirages collectés) ; `collecter_tirages.py --purger` les
retire ensuite des 4 listes.

Le checker (collecteur v8) fait l'inverse en coups gratuits : tant que la solution est
certaine (un seul candidat restant) et qu'il reste ≥ 2 essais, le bot soumet à la place du
coup gagnant les mots du corpus non encore testés (même 1re lettre, même longueur, les moins
probables d'abord : un refus coûte < 1 s et ne consomme pas d'essai — la queue rare carte
en premier la sortie de distribution du dictionnaire du jeu ; 291 891 des 466 710 mots de la
liste étendue n'ont pas de rang de fréquence et passent en dernier). Plafonds par manche :
12 sondes refusées, 2 acceptées (une acceptation brûle un essai gratuit). Tout mot affiché dans la grille — sonde ou recherche — est un mot
accepté par le dictionnaire du jeu : il alimente `### ACCEPTES ###` → `data/mots_acceptes.txt`
(dépendance future : bonus de probabilité pour les mots validés). Un mot déjà accepté ne
peut plus jamais être banni ; un refus de sonde est un refus vérifié.
Récupération anti-faux-bans : un mot banni localement n'est pas retiré de la liste des
solutions (un ban local ne prouve pas que le mot n'est pas le secret du jeu) — s'il reste
l'unique candidat, il est rejoué ; accepté, il est automatiquement réhabilité et retiré des
interdits. Les mots déjà acceptés ne sont jamais re-soumis comme sondes ni comme tests
(arbre, sondes d'info, solveur live), sauf s'ils restent des candidats solution viables.
Une cadence minimale
de 20 ms entre deux soumissions évite les faux refus dus au spam.

Depuis la v8.1, le checker exploite aussi les coups 2-3 des manches vite résolues : si la
position reste gagnable (pire classe ≤ coups restants − 1 après acceptation de la sonde),
le bot joue des mots NON candidats qui découpent le restant — jamais de fin de manche
prématurée. Sélection : découpe min-max (+1 de tolérance), puis mots non testés, puis les
moins fréquents ; 2 sondes acceptées / 4 refusées max par manche. Priorités : 1) ne jamais
perdre, 2) extraire un maximum d'information (validés, tirages, bannis).
