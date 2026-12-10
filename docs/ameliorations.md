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
