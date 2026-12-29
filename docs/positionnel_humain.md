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

- `pos-d1` : probabilités lettre/position de degré 1, avec un petit bonus de présence et un bonus candidat ;
- `pos-d2`, `pos-d3` : occurrences de degré 2 ou 3, sans réutiliser la probabilité de la première occurrence pour les suivantes ;
- `pos-atleast` : variante utilisant les probabilités « au moins deux/trois occurrences » ;
- `pos-d1-fb` : `pos-d1` avec un score vert/gris ; vert vaut 1, gris 0,5, jaune 0 ;
- `pos-d1-future` : `pos-d1` avec l'espérance de trouvabilité des états suivants, calculée à partir de la masse F de chaque classe de feedback ;
- `pos-quad-*` : `quad-proba` comme critère principal et score positionnel comme départage dans une fenêtre de 0,5 %.

Le score positionnel est normalisé par la longueur du mot. Le bonus candidat vaut 0,15 pour les variantes pures et 0,1 pour les variantes quadratiques. Le bonus de présence de lettre vaut 0,05 par défaut.

## Résultats sur 1 027 tirages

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

Les temps de décision du prototype sont d'environ 45–54 ms en moyenne sur ce banc, contre 22 ms pour `quad-proba`. Les variantes avec ouvreurs restent plus rapides. Aucun userscript n'est modifié par cette piste pour l'instant.

## Reproduction

```bash
node tools/test_positionnel.mjs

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

## Validation humaine requise

Les résultats ci-dessus justifient une comparaison expérimentale, pas un déploiement automatique. La prochaine validation doit mesurer avec de vrais joueurs :

- les jaunes et doublons réellement difficiles à exploiter ;
- le temps et le nombre de coups pour trouver le mot ;
- la facilité des mots suivants à imaginer ;
- la préférence entre deux coups proposé par deux moteurs.
