# Modèle humain-humain — spécification du banc

## Statut

Ce document décrit un prototype destiné à comparer des classements de coups avec une perspective humaine. Il ne modifie pas le reviewer de production et ne prétend pas que le modèle est calibré sur des humains.

Les références restent `openers1-eatt`, `quad-proba` et les critères `find-*` de [`trouvabilite.md`](trouvabilite.md). Le nouveau banc ajoute deux stratégies et des métriques optionnelles dans [`tools/benchmark_find.mjs`](../tools/benchmark_find.mjs). Le noyau pur est dans [`tools/humain.mjs`](../tools/humain.mjs).

## 1. Périmètre

Le modèle répond à trois questions différentes :

1. quels candidats le dictionnaire élimine après un coup ;
2. quels candidats un humain est capable de générer ou de retrouver ;
3. combien de contraintes le feedback laisse à maintenir en mémoire.

Le premier point reste mesuré exactement. Les deux autres sont des approximations explicites, avec des poids tunables. Le duel humain-humain n'est pas encore modélisé : il demanderait les règles de course, la visibilité des coups adverses et un modèle d'adversaire.

## 2. Croyance humaine bornée

À un état donné, soit `R` l'ensemble des solutions encore compatibles et `F(s)` la trouvabilité existante du dépôt. On trie `R` par `F` décroissant et on choisit un nombre maximal `K` de mots accessibles.

Pour les `K` premiers mots :

```text
h_s = F_s / Σ_R F
rank_s = position dans l'ordre de F
```

La masse non couverte par ces `K` mots est répartie uniformément sur la queue :

```text
masse_queue = max(0, 1 - Σ_topK h_s)
h_s = masse_queue / (|R| - K)              si s est dans la queue
rank_s = K + (|R| - K + 1) / 2             pour toute la queue
```

Ainsi, la croyance humaine `h` reste normalisée à 1, mais la queue n'est plus discriminée comme le serait un bot qui connaît tout le dictionnaire. `K = 0` donne une croyance uniforme et un rang moyen pour tous les candidats. Sans modèle `F`, le repli est également uniforme.

Pour un coup `g`, le feedback produit une classe `c` :

```text
H_c = Σ_{s ∈ c} h_s
rank_c = Σ_{s ∈ c} h_s rank_s / H_c
```

`H_c` mesure la masse humaine envoyée dans la branche, pas seulement son nombre de mots.

## 3. Charge d'un feedback

Pour un code de feedback, on compte :

- `Y` : nombre de positions jaunes ;
- `D_y` : nombre de lettres jaunes distinctes ;
- `D_g` : nombre de lettres grises distinctes ;
- `dup` : 1 si une lettre jaune ou grise apparaît plusieurs fois dans le mot proposé, 0 sinon.

La charge prototype est :

```text
L = Y + 0,25 × max(0, D_y - 1) + 0,10 × D_g + 0,50 × dup
```

Le feedback tout vert a une charge nulle, puisque la partie est gagnée. Les poids sont des hypothèses de travail, pas des mesures humaines. Ils sont regroupés dans `HUMAIN_DEFAUTS` et exposables par la CLI.

Une charge élevée ne rend pas automatiquement un coup mauvais : elle est multipliée par la difficulté de la branche dans les scores ci-dessous. Un jaune qui aboutit à une branche quasi résolue peut donc rester très bon.

## 4. Scores des nouvelles stratégies

### `human-eatt`

Le coût attendu utilise le rang humain au lieu du nombre brut de candidats :

```text
f(x) = 1                         si x ≤ 1
f(x) = 1 + log2(x) / 12          sinon

C_H(g) = 1
       + Σ_{c ≠ victoire} H_c × f(rank_c) × (1 + λ L_c)
       - γ × H_victoire × A_g
```

`λ` vaut 0,15 par défaut et `γ` vaut 1. `A_g` est une accessibilité heuristique du coup proposé, normalisée entre 0,05 et 1 à partir des occurrences du corpus. Elle ne doit pas être confondue avec la probabilité que le mot soit la solution.

### `human-quad`

La variante quadratique minimise la collision de masse humaine, avec la même pénalité de charge :

```text
Q_H(g) = Σ_{c ≠ victoire} H_c² × (1 + λ L_c)
```

Les deux stratégies conservent les compteurs bruts pour `maxLose`, la garantie de victoire et le scindeur anti-impasse. Le biais de fréquence et les départages existants restent actifs.

### Variantes avec ouvreurs

`openers1-human-eatt` et `openers1-human-quad` utilisent la table de production `data/ouvreurs.json` aux coups 1 et 2, puis le nouveau critère en live. Elles isolent donc l'effet des coups suivants sans régénérer de nouvelles tables d'ouvreurs.

## 5. Métriques optionnelles

`--human-metrics` ajoute les moyennes suivantes, globalement et par partie dans le JSON :

| Champ | Signification |
|---|---|
| `yellow` | nombre réel de positions jaunes du feedback obtenu |
| `yellowLoad` | charge `L` du feedback réellement obtenu |
| `yellow3Plus` | proportion de coups avec au moins trois jaunes |
| `humanExpectedLoad` | espérance de `L` sous la croyance humaine |
| `humanMass` | masse humaine affectée au secret |
| `humanRank` | rang effectif de génération du secret |
| `humanTopK` | 1 si le secret est dans les `K` mots accessibles |
| `humanClassMass` | masse humaine de la branche réellement prise |
| `humanClassRank` | rang moyen humain dans cette branche |
| `humanEffectiveN` | nombre effectif de candidats : `1 / Σ(h_s/H_c)²` |
| `humanQuad` | coût quadratique de la partition choisie |
| `humanCost` | coût EATT humain de la partition, avant bonus de victoire |

Sans `--human-metrics`, les calculs et les rapports des anciennes stratégies restent inchangés.

## 6. Rejouer le banc

Tests du noyau :

```bash
node tools/test_humain.mjs
node tools/test_reviewer_humain.mjs
node tools/test_suggestor_humain.mjs
```

Comparaison sur un échantillon de tirages collectés :

```bash
node tools/benchmark_find.mjs \
  --solutions data/tirages_collectes.txt --stride 20 \
  --algos openers1-eatt,quad-proba,find-quad1,human-eatt,human-quad,openers1-human-eatt,openers1-human-quad \
  --human-metrics --warmup 10 --max-pairs 3000000 \
  --out /tmp/humain_humain.json
```

Pour rejouer tous les tirages, utiliser `--stride 1`. Les stratégies live sans table sont plus coûteuses que les variantes avec ouvreurs.

Ablations utiles :

```bash
--human-top-k 0       # croyance uniforme
--human-top-k 8       # mémoire plus courte
--human-top-k 128     # mémoire plus longue
--human-load 0        # supprime la pénalité de charge dans le score
--human-guess 0       # supprime le bonus d'accessibilité du coup
--human-yellow 0      # ablate les jaunes dans la charge
--human-gray 0        # ablate les gris dans la charge
--human-duplicate 0   # ablate les doublons dans la charge
```

Les poids peuvent être combinés avec `--human-distinct-yellow`.

## 7. Validation requise

Les benchmarks bot mesurent des coups attendus et des victoires de bot ; ils ne prouvent pas un bénéfice humain. La prochaine étape est une comparaison appariée sur les mêmes tirages, avec une validation train/validation, puis des parties humaines A/B.

Les données à collecter sont notamment :

- nombre de coups et temps de chaque coup ;
- difficulté ressentie des jaunes et des doublons ;
- mots que le joueur a réellement envisagés ;
- préférences entre deux alternatives du reviewer ;
- victoires et avance en coups dans des duels.

Ces données permettront de calibrer `F`, `K`, `λ`, `γ` et les poids de charge. Tant qu'elles sont absentes, les résultats doivent être lus comme des proxies et non comme une vérité humaine.

## 8. Benchmark bot de référence

Comparaison appariée sur 1 027 tirages, avec les ouvreurs de production pour les variantes humaines :

| Moteur | Victoires | Coups moyens | Δ apparié vs `quad-proba` |
|---|---:|---:|---:|
| `openers1-eatt` | 1026/1027 | 2,618 | −0,010 |
| `quad-proba` | 1026/1027 | 2,628 | référence |
| `find-quad1` | 1026/1027 | 2,640 | +0,012 |
| `openers1-human-eatt` | 1026/1027 | 2,652 | +0,024 |
| `openers1-human-quad` | 1026/1027 | 2,658 | +0,030 |

Les cinq moteurs partagent la même unique défaite sur cet échantillon. Les proxies humains moyens par coup sont également meilleurs pour les nouvelles variantes que pour `quad-proba` :

| Moteur | Charge jaune | Charge attendue | Coût humain EATT | Nombre effectif |
|---|---:|---:|---:|---:|
| `quad-proba` | 1,441 | 1,597 | 2,375 | 4,590 |
| `openers1-human-eatt` | **1,407** | **1,500** | **2,346** | 4,514 |
| `openers1-human-quad` | 1,426 | 1,503 | **2,336** | **4,473** |

Un second banc live sur 207 tirages donne 207/207 victoires pour `openers1-eatt`, `quad-proba`, `human-eatt` et `human-quad`. `human-eatt` coûte seulement +0,010 coup apparié face à `quad-proba` ; `human-quad` coûte +0,068 mais améliore ses proxies de génération et de charge.

Ces résultats sont suffisants pour comparer les moteurs manuellement dans le reviewer bêta. Ils ne justifient pas de remplacer le SOTA bot et ne constituent pas une validation humaine.

Commandes de reproduction :

```bash
node tools/benchmark_find.mjs \
  --solutions data/tirages_collectes.txt --stride 8 \
  --algos openers1-eatt,quad-proba,find-quad1,openers1-human-eatt,openers1-human-quad \
  --human-metrics --warmup 5 --max-pairs 1000000 \
  --out /tmp/humain-vs-bot-1000.json

node tools/benchmark_find.mjs \
  --solutions data/tirages_collectes.txt --stride 40 \
  --algos openers1-eatt,quad-proba,human-eatt,human-quad \
  --human-metrics --warmup 5 --max-pairs 1000000 \
  --out /tmp/humain-live-vs-bot-207.json
```

## 9. Reviewer bêta

Le sélecteur de [`tusmo_reviewer_beta.user.js`](../tusmo_reviewer_beta.user.js) expose maintenant `human-eatt` et `human-quad`. Les variantes `openers1-human-*` restent des wrappers de benchmark : la revue analyse des états arbitraires et utilise donc les moteurs live exposés dans le sélecteur.

Pour chaque moteur :

- le top 5, les rangs et le meilleur coup suivent le score actif ;
- les verdicts et le delta suivent le même score actif ;
- les deltas quadratiques sont normalisés par le meilleur score pour rester lisibles avec les seuils existants ;
- E, ERE et les barres EATT restent affichés comme référence bot.

Le suggestor expose les mêmes deux moteurs dans sa version `0.2.0-suggestor`. Son panneau live affiche l'EATT et, pour les critères alternatifs, le score `S` du moteur actif à côté de chaque suggestion.

Le reviewer de production `tusmo_reviewer.user.js` n'est pas modifié.
