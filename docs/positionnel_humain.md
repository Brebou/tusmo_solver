# Algorithme positionnel pour les coups humains

## Objectif

Ce banc teste des coups choisis pour leur utilité humaine, pas pour battre le bot de référence. Le nombre de coups du bot reste un garde-fou : une dégradation modeste est acceptable si les proxies humains s'améliorent nettement.

Les proxies suivants sont calculés par `tools/benchmark_find.mjs --human-metrics` :

- nombre de jaunes et charge jaune ;
- charge attendue du feedback ;
- coût humain EATT et rang de trouvabilité du secret ;
- nombre effectif de candidats dans la croyance humaine.

Ce ne sont pas des mesures de parties humaines réelles.

## Stratégies

Les stratégies sont enregistrées dans `tools/benchmark_find.mjs` et implémentées dans `tools/positionnel.mjs` :

- `pos-d1` : probabilité de la première occurrence lettre/position, avec un petit bonus de présence et un bonus candidat ; les occurrences suivantes utilisent leurs tables d'occurrence exactes ;
- `pos-d2`, `pos-d3` : occurrences de degré 2 ou 3, sans réutiliser la probabilité de la première occurrence pour les suivantes ;
- `pos-atleast` : bonus « au moins deux/trois occurrences » pour la première occurrence, puis tables d'occurrence exactes pour les suivantes ;
- `pos-d1-fb` : `pos-d1` avec un score vert/gris ; vert vaut 1, gris 0,5, jaune 0 ;
- `pos-d1-future` : `pos-d1` avec l'espérance de trouvabilité des états suivants, calculée à partir de la masse F de chaque classe de feedback ;
- `pos-quad-*` : `quad-proba` comme critère principal et score positionnel comme départage dans une fenêtre de 0,5 %.

Le score positionnel est normalisé par la longueur du mot. Le bonus candidat vaut 0,15 pour les variantes pures et 0,1 pour les variantes quadratiques. Le bonus de présence de lettre vaut 0,05 par défaut.

Pour chaque lettre répétée, seule la première occurrence reçoit le score de base. La deuxième occurrence utilise exclusivement `occ[1]` (deuxième occurrence dans les mots restants), la troisième utilise `occ[2]`, avec les poids `degree2Weight` et `degree3Weight`. Les tables agrégées `pos1`, `pos2` et `pos3` ne sont pas réutilisées pour ces occurrences suivantes ; au-delà du degré configuré, elles n'apportent aucun score positionnel supplémentaire. Cela évite qu'un mot remplit de lettres fréquentes cumule plusieurs fois le même score de première occurrence.

Les nouvelles variantes `pos-d1-cand`, `pos-d1-fb-cand`, `pos-d1-freq-cand` et `pos-d1-freq-fb-cand` imposent un mot candidat après le premier coup. `pos-d1-freq*` ajoute aussi un score de fréquence basé sur le logarithme des occurrences du corpus, normalisé sur les coups évalués et utilisé comme départage avec un poids de 0,5.

## Ce que fait exactement `find-quad`

`find-quad` ne remplace pas la probabilité des mots par les probabilités positionnelles de degrés 1–3. Il combine deux grandeurs distinctes pour chaque mot secret encore possible `s` :

- `π_s` : une probabilité objective dérivée des fréquences du corpus, avec `count(s)^0.3` mélangé à une distribution uniforme ;
- `F_s` : la trouvabilité du mot, calculée à partir des n-grammes et du modèle de familiarité.

Pour un coup et une classe de feedback `c`, on calcule `P_c = Σ π_s` et `M_c = Σ F_s`. Le score est :

- `find-quad` : `Σ_c P_c × (M_c / ΣF)²` ;
- `find-quad1` : `Σ_c P_c × (M_c / ΣF)`.

Les variantes `-freq` ajoutent un biais multiplicatif basé sur le rang de fréquence du coup proposé. Les variantes `-tie` utilisent la fréquence seulement dans la fenêtre d’équivalence. Ce n’est donc pas le même mécanisme que le score positionnel ou que le nouveau score de fréquence normalisé.

## Ensemble pondéré

`tools/ensemble.mjs` évalue les mêmes coups avec quatre scores :

- score positionnel, à maximiser ;
- score quadratique de type `quad-proba`, à minimiser ;
- score `find-quad`, à minimiser ;
- coût du modèle humain, à minimiser.

Chaque score est normalisé entre 0 et 1 sur les coups évalués par min-max (0,5 si tous les coups ont le même score), puis les quatre scores sont additionnés avec leurs poids. `ensemble-4` utilise des poids égaux, `ensemble-3` exclude le modèle humain et `ensemble-35` utilise `0,25 / 0,20 / 0,20 / 0,35`. `ensemble-humain` donne un poids de 0,5 au modèle humain. La fréquence normalisée et le bonus candidat restent des départages secondaires ; les ensembles imposent aussi un candidat après l’ouverture.

## Résultats historiques sur 1 027 tirages (avant correction des répétitions)

Protocole commun : `data/tirages_collectes.txt`, `--stride 8`, `--max-pairs 1000000`, `--human-metrics`, `--warmup 0`.

| Moteur | Victoires | Coups moyens | Jaunes/coup | Charge attendue | Coût humain proxy |
|---|---:|---:|---:|---:|---:|
| `quad-proba` | 1026/1027 | **2,628** | 0,981 | 1,597 | 2,375 |
| `openers1-human-eatt` | 1026/1027 | 2,652 | 0,966 | 1,500 | 2,346 |
| `openers1-human-quad` | 1026/1027 | 2,658 | 0,981 | 1,503 | 2,336 |
| `pos-d1` | **1027/1027** | 2,885 | **0,841** | **1,323** | 2,284 |
| `pos-d1-fb` | **1027/1027** | **2,903** | **0,821** | **1,297** | 2,283 |
| `pos-d1-future` | 1026/1027 | 3,132 | **0,804** | **1,254** | **2,254** |

Par rapport à `quad-proba`, le surcoût apparié est de +265 coups au total pour `pos-d1`, +283 pour `pos-d1-fb` et +518 pour `pos-d1-future`.

`pos-d1-fb` est le meilleur compromis actuel : toutes les parties sont gagnées, la moyenne reste sous 3 coups et les proxies humains sont meilleurs que ceux des moteurs humains existants. `pos-d1-future` améliore encore les proxies, mais dépasse 3 coups et perd une partie ; il reste donc expérimental.

Les temps de décision du prototype sont d'environ 45–54 ms en moyenne sur ce banc, contre 22 ms pour `quad-proba`. Les variantes avec ouvreurs restent plus rapides.

## Suggestor pour les tests humains

Le suggestor `0.3.1-suggestor` expose dans son sélecteur les variantes positionnelles pures (`pos-d1`, `pos-d2`, `pos-d3`, `pos-atleast`, `pos-d1-fb`, `pos-d1-future`, `pos-d1-cand`, `pos-d1-fb-cand`, `pos-d1-freq`, `pos-d1-freq-cand`, `pos-d1-freq-fb-cand`) et les ensembles (`ensemble-4`, `ensemble-3`, `ensemble-35`, `ensemble-humain`). `ensemble-4` est présenté comme le SOTA fusionné pour la comparaison.

Les panneaux live affichent le top 5, les scores et les verdicts du moteur choisi. Les moteurs `pos-quad-*` restent disponibles uniquement dans le benchmark. Le reviewer de production et le reviewer bêta ne sont pas modifiés.

Pour vérifier l'intégration :

```bash
node tools/test_suggestor_positionnel.mjs
```

## Reproduction

```bash
node tools/test_positionnel.mjs
node tools/test_ensemble.mjs
node tools/test_suggestor_positionnel.mjs

node tools/benchmark_find.mjs \
  --solutions data/tirages_collectes.txt --stride 8 \
  --algos pos-d1-freq-fb-cand,ensemble-4,ensemble-35,ensemble-humain,quad-proba \
  --human-metrics --warmup 0 --max-pairs 1000000 \
  --out /tmp/positionnel-ensemble.json

node tools/benchmark_find.mjs \
  --solutions data/tirages_collectes.txt --stride 8 \
  --algos pos-d1,pos-d1-fb,pos-d1-future,quad-proba \
  --human-metrics --warmup 0 --max-pairs 1000000 \
  --out /tmp/positionnel-humain.json

node tools/benchmark_find.mjs \
  --solutions data/tirages_collectes.txt --stride 8 \
  --algos openers1-human-eatt,openers1-human-quad \
  --human-metrics --warmup 0 --max-pairs 1000000 \
  --out /tmp/positionnel-refs-humaines.json
```

Pour un échantillon rapide :

```bash
node tools/benchmark_find.mjs \
  --solutions data/tirages_collectes.txt --stride 40 \
  --algos pos-d1,pos-d1-fb,pos-d1-future,quad-proba \
  --human-metrics --warmup 0 --max-pairs 1000000
```

## Résultats historiques des corrections candidat/fréquence et des ensembles (avant correction des répétitions)

Mêmes 1 027 tirages et mêmes proxies que ci-dessus.

| Moteur | Victoires | Coups moyens | Jaunes/coup | Charge attendue | Coût humain proxy |
|---|---:|---:|---:|---:|---:|
| `pos-d1-freq-fb-cand` | 1026/1027 | **2,896** | 0,814 | 1,293 | 2,282 |
| `ensemble-4` | 1026/1027 | **2,731** | 0,813 | 1,265 | 2,293 |
| `ensemble-35` | 1026/1027 | 2,765 | 0,802 | 1,240 | 2,293 |
| `ensemble-humain` | 1026/1027 | 2,817 | **0,777** | **1,197** | **2,285** |

`ensemble-4` est le meilleur compromis en nombre de coups. `ensemble-35` améliore légèrement les jaunes, la charge attendue et le rang humain. `ensemble-humain` est la variante la plus aggressive pour réduire les jaunes et la charge attendue, au prix d’un nombre effectif de candidats plus élevé et de 2,817 coups en moyenne.

Le filtre candidat supprime aussi le symptôme signalé : sur un contrôle instrumenté de 42 tirages, l’ancien `pos-d1` produisait 3 coups non candidats après l’ouverture, contre 0 pour `pos-d1-freq-fb-cand` et `ensemble-4`.

## Contrôle après correction des répétitions

Sur 207 tirages (`--stride 40 --max-pairs 1000000 --human-metrics --warmup 0`), tous les moteurs terminent les parties :

| Moteur | Victoires | Coups moyens |
|---|---:|---:|
| `pos-d1` | 207/207 | 2,981 |
| `pos-d2` | 207/207 | 2,961 |
| `pos-d3` | 207/207 | 2,966 |
| `pos-atleast` | 207/207 | 2,952 |
| `ensemble-4` | 207/207 | 2,715 |
| `ensemble-35` | 207/207 | 2,763 |
| `ensemble-humain` | 207/207 | 2,758 |
| `quad-proba` | 207/207 | 2,638 |

Ce contrôle bot est un garde-fou, pas une validation humaine.

## Validation humaine requise

Les résultats ci-dessus justifient une comparaison expérimentale, pas un déploiement automatique. La prochaine validation doit mesurer avec de vrais joueurs :

- les jaunes et doublons réellement difficiles à exploiter ;
- le temps et le nombre de coups pour trouver le mot ;
- la facilité des mots suivants à imaginer ;
- la préférence entre deux coups proposé par deux moteurs.
