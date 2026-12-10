# Améliorations du solveur : qualité et vitesse

Données mesurées avec `tools/benchmark.mjs` (voir chiffres ci-dessous). Les
temps de décision sont mesurés sur Node (machine de banc) ; en page ils seront
du même ordre de grandeur.

## État des lieux (500 parties aléatoires, liste coeur, graine 42)

| algo | victoires | coups moy. (gagnés) | décision moy. | p95 | total |
|---|---|---|---|---|---|
| heuristic | 495/500 | 2.982 | 2 ms | 5 ms | 3.2 s |
| current (v6.5) | 500/500 | 2.986 | 1.4 ms | 4 ms | 2.2 s |
| current-pf | 500/500 | 2.986 | 1.4 ms | 4 ms | 2.3 s |
| entropy (h×2 puis entropie) | 500/500 | 2.976 | 11 ms | 76 ms | 16.5 s |
| entropy-all | 500/500 | **2.816** | 99 ms | 366 ms | 139.8 s |

Scénario dur (100 parties 9 lettres, liste etendu) : entropy-all **2.740** coups
moy. contre 2.980 pour current — ~0.24 coup gagné par partie, décision 191 ms
moy. / 454 ms p95.

Lecture : sur des parties faciles tout se vaut ; l'écart se creuse sur les
pools denses (9 lettres) et sur les listes larges. `entropy-all` gagne ~0.2
coup/partie mais coûte ~70× plus cher en temps de décision.

## Qualité (moins de coups par partie)

1. **Entropie attendue** (déjà implémentée côté banc, `entropyWord`) : choisir le
   mot qui maximise l'entropie de Shannon de la répartition des feedbacks, au lieu
   de la fréquence brute des lettres. Gain mesuré : −0.17 à −0.24 coup/partie.
2. **Bonus candidat** : en cas d'égalité d'entropie quasi parfaite, préférer un mot
   de la liste des candidats (implémenté : +1e-6).
3. **Ouverteurs précalculés** : la première décision est la plus chère et la plus
   générique. Précalculer hors ligne (avec le banc) les meilleurs ouvreurs par
   (longueur, lettre) et les figer dans une table → 1er coup instantané et optimal.
4. **Pondération par fréquence d'usage** : les mots à trouver en mode infini sont
   des mots courants ; pondérer l'entropie par la fréquence (Lexique383 ou une
   liste de fréquences embarquée) privilégie les solutions plausibles et réduit
   le nombre de coups sur le cas réel (à benchmarker).
5. **Fin de partie** : quand candidats ≤ coups restants, ne pas jouer n'importe
   quel candidat (heuristique actuelle) mais celui qui minimise le pire cas de
   collision de feedbacks (mini-minimax sur les candidats seulement, très rapide).

## Vitesse (temps de décision)

1. **Codage entier des feedbacks** (déjà implémenté côté banc) : base 3 au lieu de
   clés `string` + `Map` dans `exactMinimax`, comptage dans un `Int32Array(3^k)`.
   C'est le gros gain constant, sans changer la stratégie.
2. **Préfiltrage W** (`current-pf`, déjà implémenté) : si |W|×|S| dépasse un budget,
   ne garder que les N meilleurs mots de W selon le score heuristique. Qualité
   identique sur 500 parties, plafonne le pire cas (pool 9 lettres × nombreux
   candidats) qui sinon explose quadratiquement.
3. **Table de feedback réutilisable** : W ne change pas au cours d'une manche (même
   k, même lettre) ; cacher les lignes de feedback par mot de W pour les décisions
   suivantes (S ne fait que rétrécir) — à implémenter si le profilage le justifie.
4. **Réutiliser le précalcul de l'heuristique** : `computeProbs` + `score` sont
   recalculés à chaque `refresh()` (500 ms après chaque mutation du DOM) alors que
   la grille n'a pas changé — mémoriser sur une clé (k, lettre, essais).
5. **Élagage anticipé plus agressif** : le seuil `maxClassSize >= bestMaxClassSize`
   peut être remplacé par une borne inférieure (classe majoritaire restante) pour
   couper plus tôt la boucle sur S.

## Recommandation immédiate

- Suggest/pédagogique : `entropy-all` (0.4 s de réflexion acceptable pour un humain,
  −0.24 coup/partie en moyenne).
- Auto/boting : `current-pf` (qualité de current, pire cas plafonné).
- La suite logique : ouvreurs précalculés + fréquences d'usage, puis re-benchmark.

## Itération 2 — dictionnaires séparés, eatt, ouvreurs (mesuré)

Modélisation affinée : les **guesses** viennent du dictionnaire complet, les
**candidats-solutions** d'une liste restreinte aux formes non finies
(`tools/filtrer_conjugaisons.py`). Hypothèse vérifiée sur 122 tirages réels
tusmo.xyz (data/tirages_reels_tusmo.json) : jamais de forme finie. Filtre
conservatif par suffixes sans collision orthographique : −22 à −24 % de
candidats, 0 tirage réel attrapé.

| algo (coeur, 500 parties) | victoires | coups moy. | décision moy. | p95 |
|---|---|---|---|---|
| current (v6.5) | 500/500 | 2.906 | 1.3 ms | 4 ms |
| current-safe (endgame minimax) | 500/500 | 2.892 | 1.4 ms | 4 ms |
| eatt | 500/500 | 2.792 | 89 ms | 415 ms |
| openers1-eatt | 500/500 | 2.820 | 7.3 ms | 42 ms |

Scénario dur (100 parties 9 lettres, etendu) :

| algo | victoires | coups moy. | décision moy. | p95 |
|---|---|---|---|---|
| current | 100/100 | 2.780 | 2.8 ms | 7 ms |
| openers1-eatt | 100/100 | **2.710** | 16 ms | 151 ms |

- **eatt** (tentatives attendues) : E[A|g] = 1 + Σ p(fb)·f(N_fb) − bonus victoire
  immédiate si g candidat. Le basculement surrogat→candidat est dynamique.
- **Garantie de victoire** : un guess qui laisse une classe de feedback plus
  grande que les coups restants n'est choisi que s'il n'existe aucune
  alternative sûre (cas des grappes type relayates/relatates/… : sans ça,
  jouer un candidat d'une grappe de 5 avec 4 coups = 20 % de perte).
- **Ouvreurs** (tools/openers.mjs → data/ouvreurs.json) : meilleur mot
  d'ouverture par (longueur, lettre) + mot précalculé pour les 10 classes de
  feedback les plus probables. Décision à coût nul ; classes rares = peu de
  candidats = décision live rapide. Paire fixe systématique = moins bon
  (le 2e mot doit s'adapter au feedback réel).
- **Fréquence** (data/fr_freq.txt, 50k rangs, corpus OpenSubtitles 2018 —
  HERMIT DAVE/FrequencyWords) : biais DYNAMIQUE — quasi nul à l'ouverture
  (0.01×, l'opening est trop déterminant), renforcé à partir du coup 2 (0.1×,
  l'information récoltée oriente vers les mots plausibles). Jamais prioritaire
  sur l'information : uniquement les quasi-ex æquo (EPS = 0.01). Mot absent de
  la liste = rang 1 000 000, i.e. traité comme le plus rare possible — pénalité
  plafonnée au biais max, ne peut jamais inverser un écart d'information.
  Affinage prévu avec la base de mots réels (rang empirique des inconnus).
- **tusmo_collector.user.js** : variante de collecte — auto rapide, endgame sans
  perte, minimax à codes entiers, liste coeur, enregistrement des solutions
  trouvées (bouton 📋 pour l'export vers `benchmark.mjs --solutions`), sync
  GitHub automatique de `data/tirages_collectes.txt`.

## Coach pédagogique (tusmo_coach.user.js)

Objectif : apprendre à mieux jouer. L'utilisateur joue, le coach observe.
- **Référence** : exactement la stratégie du solveur (openers1-eatt, garantie
  de victoire) — on apprend à jouer comme la machine.
- **Notation automatique de chaque coup** : reconstruction de l'état avant le
  coup (filtrage eatt des tentatives précédentes), puis E[coups] du mot joué
  vs E[coups] du meilleur coup → delta en coups attendus, information en bits,
  pire cas, garantie. Verdicts : ⭐ optimal (<0.05) / ✅ bon (<0.25) /
  🟡 discutable (<0.7) / 🔴 coûteux, avec une explication en une phrase
  (grappe dangereuse, bits d'info manqués, tentative directe peu informative…).
- **Indices progressifs** (bouton 💡, 3 niveaux) : nb candidats + profil du
  meilleur coup → lettres qu'il contient → révélation du mot. Zéro spoiler
  involontaire ; remis à zéro à chaque nouveau coup.
- **Récap de fin de manche** : vos coups vs la manche de référence du bot
  (simulée rétrospectivement sur la vraie solution), écart total en coups.
- **Score de session persistant** (localStorage) : % d'optimaux, écart moyen
  au meilleur par coup, séries, écart moyen au bot sur les manches.

## Piste suivante : arbre de décision précalculé (tractable)

## Piste suivante : arbre de décision précalculé (tractable)

L'arbre complet des parties est à portée : les feuilles sont les candidats
(chaque solution a un unique chemin de feedbacks), donc l'arbre est un trie des
préfixes de feedbacks — taille ≈ Σ (états distincts par niveau), bornée par
6 × nb_candidats par (longueur, lettre). Coût de construction estimé :
Σ_niveaux prefilter × Σ|restants| ≈ prefilter × nb_candidats × 6 feedbacks par
(k, lettre) ≈ 60M, soit ~10–30 min pour tout le dictionnaire. À l'exécution :
O(profondeur) en lookup pur, jeu parfait (espérance minimale exacte, y compris
le cas des grappes). À faire : DP exact par état (remplace f(N) heuristique de
eatt), pondération fréquence optionnelle, fallback solveur live si le mot stocké
a été banni.
