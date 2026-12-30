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
**candidats-solutions** d'une liste restreinte aux formes non finies non
ambiguës (`tools/filtrer_conjugaisons.py`). Les homographes non verbaux sont
conservés et le dictionnaire complet sert de repli si aucun candidat ne reste.
Les chiffres de cette section sont historiques ; le filtre actuel peut retirer
des formes purement verbales observées comme solutions.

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

## Campagne de benchmark (870 mots réels + tirages aléatoires)

Banc : `tools/benchmark.mjs`, rejoue exactement les 870 solutions collectées
(`--solutions`), statistiques de vitesse moy/méd/écart-type/p95/max par
décision, échauffement JIT par algorithme. Tirage aléatoire de généralisation :
3 × 400 mots tirés de cœur-sol (graines 1–3).

### Phase 1 — algorithmes

| Algorithme | Victoires | Coups moy. | Décision moy | Méd | p95 | Max |
|---|---|---|---|---|---|---|
| **openers1-eatt** (production) | 760/760 | **2.707** | 5.3 ms | 0.014 ms | 27 ms | 221 ms |
| openers1only-eatt | 760/760 | 2.732 | 7.1 ms | 0.016 ms | 43 ms | 221 ms |
| eatt (from scratch) | 760/760 | 2.754 | 164 ms | 5.1 ms | 793 ms | 1.2 s |
| eatt-nocand (sans bonus candidat) | 500/500 | 2.800 | — | — | — | — |
| eatt-noguarantee | 500/500 | 2.758 | — | — | — | — |
| current (v6.5, heuristique+minimax) | 400/400 | 2.975 | 1.4 ms | 0.84 ms | 4.5 ms | 8 ms |
| entropy-all (avant fix) | 3/500 | 6.97 | — | — | — | — |

Lectures :
- La table d'ouvreurs économise ~0.05 coup vs eatt from scratch ET divise la
  médiane de décision par ~350 (0.014 ms vs 5 ms) : garder openers1-eatt.
- La table de classes du 2ᵉ coup (openers1 vs openers1only) vaut 0.025 coup.
- Le bonus candidat −1/N vaut ~0.04 coup : à garder.
- La garantie de victoire ne coûte quasiment rien en moyenne (2.754 vs 2.758,
  échantillons différents) et élimine les défaites : à garder absolument.
- Généralisation (3 × 400 aléatoires) : openers1-eatt 2.803–2.817 vs current
  2.900–2.923 → la production garde ~0.10 coup sur un tirage non biaisé.

### Phase 2 — biais de fréquence (sweep sur openers1-eatt, 870 réels)

Fixe : 0 → 2.725 · 0.025 → 2.717 · 0.05 → 2.707 · 0.15 → 2.705 · 0.2 → 2.705.
Dynamique : 0.01/0.1 → 2.707 · 0.025/0.15 → 2.705 · 0/0.15 → 2.705 · 0/0.2 →
2.705 · 0/0.05 → 2.707 · sans fréquence → 2.725.

Zone utile : biais du coup 2+ entre 0.1 et 0.2 (gain ~0.02 vs zéro biais) ;
le biais d'ouverture doit rester ≤ 0.025 (0.025/0.1 → 2.707, pas mieux).
Le programme dynamique actuel 0.01/0.1 est au niveau du meilleur — conservé.

### Phase 3 — bits du critère f(N) = 1 + log2(N)/bits

4 → 2.721 · 6 → 2.709 · 8 → 2.707 · **12 → 2.703** · 16 → 2.700 · 32 → 2.699.
Coût vitesse nul. **Adopté : bits = 12** (solveur, coach, défaut du banc).

### Phase 4 — prior bayésien de fréquence (openers1-prior)

α 0.25 → **2.697** · α 0.5 → 2.696 · α 0.75 → 2.701 · α 1.0 → 2.705.
Gain ~0.01 coup vs openers1-eatt, coût ~+1 ms/décision. Après le correctif
anti-impasse, l'écart prior/eatt tombe dans le bruit (2.713 vs 2.714 réels ;
2.811 vs 2.809 aléatoires). Non adopté en production pour l'instant (complexité
supplémentaire pour un gain marginal) — disponible dans le banc via
`--algos openers1-prior --prior-alpha 0.25`.

### Phase 5 — budget maxPairs (liste étendue, 400 réels)

500k → 2.830 (10.4 ms) · 1M → 2.830 (12.1 ms) · 3M → 2.830 (12.2 ms) ·
10M → 2.830 (12.3 ms). Qualité identique : le préfiltre heuristique capture déjà
les bons mots. 500k–1M suffisent ; 3M conservé en production (marge).

### Bug corrigé : entropy-all bouclait (3/500 → 100/100)

Quand |restants| = 1, toutes les entropies valent 0 et le bonus candidat
(1e-6) était sous la zone d'égalité (0.02) : le départage fréquence retenait le
premier mot scanné, jamais le candidat restant → boucle jusqu'à l'échec.
Fix : coup forcé à N=1 + bonus candidat 0.03 > zone d'égalité.
Référence corrigée (300 réels) : 100/100, avg 2.780 — mais médiane 16 s/décision
(aucun early-exit) : entropy reste un benchmark, pas un candidat production.

### Bug corrigé : impasse garantie (défaite unique sur deraye)

Après `desira` → `dealer`, 5 candidats (grappe derade/derage/derape/derate/
deraye) pour 4 coups : aucun mot ne garantit maxLose ≤ 3, eatt retombait sur le
meilleur E « nu » (derade), qui enferme dans une classe de 4 → défaite.
Fix (solveur v7.6 + coach 1.2 + banc) : quand aucun coup garanti n'existe,
jouer le **meilleur scindeur** (pire cas minimal, puis E, puis fréquence) au
lieu du meilleur E. La ligne maudite gagne désormais en 5 (desira → dopage →
derade → derate → deraye) ; plus aucune défaite sur les 4 tirages de 400
aléatoires, coût moyen ~0.01 coup.

### Ouvreurs : le critère eatt testé et rejeté

`tools/openers.mjs` a été porté sur le critère eatt (garantie + bonus candidat +
biais + prior) pour régénérer la table : 96/130 ouvreurs changent (ex. 5a
« arise » → « alors »). Résultat sur 870 réels : 2.755–2.764, **moins bon** que
la table entropie (2.696–2.707). L'entropie max est le bon critère pour un
surrogate d'ouverture (l'eatt minimisant E[coups] sous-estime la valeur des
scindages fins) ; la table d'origine est conservée, l'outil reste sur l'entropie.

### Coach — revue contrefactuelle exacte (1.2-coach)

Pour chaque coup non gagnant : coût réel total (continuation du bot depuis TON
état) vs coût de la référence (continuation depuis le meilleur coup), en coups
exact et non plus en espérance ; bits d'information extraits vs optimal ;
chemin exact du bot depuis ton état quand le coup a coûté du retard ;
« coup le plus coûteux » ; % d'information globale ; bouton 📋 Copier revue.

### Sweep logarithmique du biais de fréquence (0.01 → 5, 16 points)

Protocole demandé : ouvreurs du tour 1 uniquement, puis eatt pondéré fréquence
dès le tour 2 (`openers1only-eatt`), 870 mots réels. Valeurs log-spacées de
0.01 à 5. Graphe : `docs/sweep_biais_freq.svg` (généré par
`tools/graphe_sweep_biais.py`).

| biais | 0.01 | 0.015 | 0.023 | 0.035 | **0.052** | 0.079 | 0.12 | 0.18 | 0.28–5 | 
|---|---|---|---|---|---|---|---|---|---|
| coups moy. | 2.732 | 2.725 | 2.721 | 2.711 | **2.709** | 2.720 | 2.722 | 2.721 | ~2.721 |

Lectures :
- Optimum plat à **~0.035–0.05** ; gain ~0.013 coup vs le biais 0.1 utilisé.
- Au-delà de ~0.08, **plateau total** jusqu'à 5 : le critère eatt domine, la
  fréquence ne départage que des quasi-égalités — pas de sur-pénalité mesurable
  des mots rares sur ces 870 mots, et aucune défaite à aucun biais.
- Zéro défaite sur toute la plage ; vitesse de décision constante
  (médiane ~20 µs, p95 ~37 ms).
- Validation sur la production complète (avec table du 2ᵉ coup) :
  biais 0.05 → **2.704**, biais 0.035 → 2.705, vs 2.714 à 0.1.
- **Adopté : biais du coup 2+ = 0.05** (solveur + coach). Le biais d'ouverture
  reste à 0.01 (déjà optimal, cf. Phase 2).

Correction au passage : la table console du banc affichait les temps de
décision ×1000 (le JSON était correct) ; le graphe lit le JSON.

### Sweep fin autour de l'optimum (0.02 → 0.12, 16 points log-spacés)

Même protocole (openers1only-eatt, 870 réels). Graphe : `docs/sweep_biais_fin.svg`.

| biais | 0.02 | 0.025 | 0.029 | **0.032** | 0.036–0.066 | 0.074 | ≥ 0.084 |
|---|---|---|---|---|---|---|---|
| coups moy. | 2.720 | 2.718 | 2.712 | **2.708** | 2.709–2.713 | 2.718 | 2.722 (saturation) |

L'optimum N'EST PAS plat : il y a un **bassin net 0.028–0.066** avec fond à
~0.032–0.052 (2.708–2.709), une remontée progressive en dessous de 0.028 et un
palier de saturation à 2.722 au-dessus de 0.08. Amplitude totale du bassin :
0.014 coup.

Validation croisée du fond (production complète openers1-eatt, avec table du
2ᵉ coup) :

| Tirage | biais 0.032 | biais 0.05 |
|---|---|---|
| 870 réels | **2.703** | 2.704 |
| Aléatoire seed 1 (400) | **2.804** | 2.810 |
| Aléatoire seed 2 (400) | **2.791** | 2.800 |
| Aléatoire seed 3 (400) | **2.804** | 2.807 |

0.032 gagne sur les 4 tirages — **adopté : biais du coup 2+ = 0.032**
(solveur + coach). Zéro défaite partout.

## Phase I — Eatt probabiliste (prior de fréquence dans l'espérance) : gain NUL sur tirages réels

**Idée.** Remplacer la probabilité uniforme 1/N par un prior π (mélange
uniforme + Zipf de fréquence française) dans le critère eatt : dans chaque
classe de feedback c on accumule la masse P_c = Σ π_s et la somme
Q_c = Σ π_s·log2(π_s), d'où l'entropie du prior DANS la classe
H_c = log2(P_c) − Q_c/P_c et un coût de résolution 1 + H_c/bits. Le bonus de
victoire immédiate devient −π_m. Cas uniforme : H_c = log2(N_c) → la formule
redonne EXACTEMENT l'eatt classique (sur-ensemble strict, vérifié : mix 0
reproduit l'histogramme de victoires à l'identique). Compteurs BRUTS conservés
pour maxLose/garantie. Coût O(|remaining|) par guess, zéro surcoût
asymptotique.

**Calibration du prior** (`tools/calibrer_prior.py`, 2017 tirages collectés +
122 réels) : Tusmo n'est PAS uniforme — 18,5 % des tirages dans le top 5 %
fréquent des candidats (5 % attendus), 59,4 % dans le top 20 % (20 % attendus) ;
position 0,22 sur l'axe uniforme → proportionnel-fréquence. Un signal existe,
mais bien plus faible que le Zipf pur.

**Implémentation** : `tools/benchmark.mjs` — stratégies `eatt-proba` et
`openers1-proba`, options `--prior-mix` (λ) et `--prior-alpha`. Le solveur de
production n'est PAS modifié (voir conclusion).

**Benchmarks** (1 841 tirages réels rejouables, production complète
openers1-*, zéro défaite partout) :

| Config | coups moy. | décision moy. |
|---|---|---|
| openers1-eatt (production actuelle, biais 0.032) | **2.638** | 5,4 ms |
| openers1-proba mix 0.25 α1 (+ biais) | 2.638 | 6,5 ms |
| openers1-proba mix 0.5 (+ biais) | 2.639 | 6,8 ms |
| openers1-proba mix 1.0 (+ biais) | 2.646 | 6,8 ms |
| openers1-proba α 0.5 / α 2 (mix 0.25) | 2.640 | ~6,9 ms |
| openers1-proba bits 8 / bits 16 | 2.638 | ~6,9 ms |
| openers1-eatt SANS biais multiplicatif | 2.669 | 4,8 ms |
| openers1-proba mix 0.5 SANS biais | 2.651 | 6,3 ms |
| openers1-proba mix 1.0 SANS biais (prior pur) | 2.657 | 7,0 ms |

**Conclusion.** Sur tirages réels, l'eatt probabiliste **n'apporte rien**
(2.638 = 2.638) et coûte ~20 % de temps de décision. Le biais multiplicatif de
fréquence existant (0.032, cf. sweep Phase H) capture déjà tout le signal
disponible : le prior « honnête » n'en récupère que 58 % en solo (2.669 →
2.651 sur l'écart de 0.031). Sur solutions uniformes il est même légèrement
nocif (2.880 vs 2.860, n=200). Recalibrer EATT_BITS est sans effet (8/12/16
identiques). **Décision : ne pas activer en production** ; l'implémentation
reste disponible dans le banc (`--algos eatt-proba,openers1-proba`) pour
re-tester si la distribution des tirages évolue.

### Phase I-bis — Ouvreurs recalculés avec le prior : gain non significatif, régression sur uniforme

Suite logique : les ouvreurs de `data/ouvreurs.json` ont été précalculés avec
l'entropie UNIFORME. `tools/openers.mjs` accepte désormais `--prior-mix λ` /
`--prior-alpha` (entropie pondérée P_c = Σ π_s pour le 1er mot, prior
renormalisé dans la classe pour le 2ᵉ ; λ borné à [0,1]). Le banc accepte
`--openers <fichier>` pour tester une table alternative, et exporte le détail
par partie (comparaisons appariées).

Benchmarks (1 841 tirages réels, endgame inchangé) :

| Table d'ouverture | coups moy. |
|---|---|
| Production (uniforme) | 2.638 |
| Régénérée uniforme | 2.638 |
| mix 0.25 | 2.637 |
| mix 0.5 / 0.75 | 2.644 / 2.642 |
| **mix 1.0 (Zipf pur)** | **2.633** |

Comparaison appariée PROD vs mix 1.0 : **226 parties améliorées, 218
dégradées** (p ≈ 0,7, sign test) — différence de bruit. Le seul effet visible :
4 victoires en 1 coup (vs 1) grâce aux mots fréquents favorisés à
l'ouverture. Combiné ouvreurs-Zipf + endgame probabiliste : 2.632, même bruit.

MAIS sur solutions uniformes (n=400) : ouvreurs Zipf **2.913 vs 2.840** —
régression nette. La loi de tirage réelle de Tusmo n'étant connue que par
2 139 échantillons (biais fréquence réel incertain), échanger un gain non
significatif contre une régression démontrée sur l'hypothèse uniforme ne se
justifie pas. **Décision : data/ouvreurs.json inchangé** ; l'option reste
disponible dans l'outil.

### Phase I-ter — Prior sur COUNTS bruts (et non les rangs) : ouvreurs recalculés et ADOPTÉS

**Le point clé** : `fr_freq_complet.txt` contient les counts bruts (« etre
803855172 »), mais tout le pipeline n'en gardait que le RANG — et le prior
utilisait 1/rang^α, ce qui écrase l'information (deux mots voisins en rang
peuvent avoir des counts très différents ; la queue de distribution est
compressée).

**Fit par vraisemblance maximale** (`tools/fit_prior.py`, 2 139 tirages,
modèle P(s) = (1−λ)/N + λ·w_s/Σw) :

| Modèle | (α*, λ*) | logL |
|---|---|---|
| Uniforme pur | — | −27 344 |
| Zipf RANG (l'ancien) | α=0.65, λ=1.0 | −25 585 |
| Zipf **COUNTS** | α=0.30, λ=0.935 | **−24 897** |

Le modèle counts bat le modèle rang de **688 nats** (+0.32 nat/tirage) — la
loi de tirage réelle est nettement mieux expliquée par les counts bruts, et
l'hypothèse uniforme est rejetée sans ambiguïté.

**Ouvreurs recalculés** (`openers.mjs --prior-mode counts --prior-alpha 0.25
--prior-mix 0.935 → data/ouvreurs.json`) : entropie pondérée P_c = Σ π_s pour
le 1er mot, prior renormalisé dans la classe pour le 2ᵉ. 109 entrées changent
(60 nouveaux mots d'ouverture, ex. 5b « baies » → « braie », 5f « faire » →
« fraie »). Le drift de régénération (18 entrées, table λ=0) est neutre
(2.638 = production) : le gain vient bien du prior.

| Table d'ouverture (counts) | coups moy. (1 841 réels) |
|---|---|
| α=0.05 / 0.1 / 0.15 | 2.625 / 2.621 / 2.621 |
| **α=0.25 λ=0.935 (adoptée)** | **2.619** |
| α=0.2 (λ 0.9 / 0.935 / 0.97) | 2.622 / 2.620 / 2.620 |
| α=0.3 / 0.4 | 2.626 / 2.638 |
| Production ancienne (uniforme) | 2.638 |

**Validation** : apparié 192 vs 159 parties (z = 1.76, p ≈ 0.08), cohérent
sur les deux moitiés du tirage (77-58 et 115-101) ; plateau stable α ∈
[0.1, 0.25] ; 3 victoires en 1 coup (vs 1) ; décisions plus rapides
(4.9 vs 5.3 ms). Contre-vérification : sur solutions uniformes l'ancienne
table reste meilleure (2.840 vs 2.900) — risque accepté car le fit MLE rejette
fortement l'uniformité (688 nats). Endgame inchangé (le mode counts en fin de
partie reste neutre : 2.640). **Le gain est ≈ 0.019 coup/manche, soit ~35
coups économisés sur 1 841 manches.**

## Collecte de masse — arbre de décision précalculé + anti-blocage (collector v7.7)

Objectif : maximiser le débit de collecte (mots réels pour calibrer pool et
distribution, cf. les sections prior/ERE plus haut). Trois leviers :

### 1. Arbre de décision (`tools/arbre_collecte.mjs` → `data/arbre_collecte.json`)

Pour chaque (longueur, lettre), précalcul récursif du mot à jouer pour les
chemins de feedback les plus probables, sur 3 niveaux : ouverture (entropie max,
départage fréquence), puis nœuds eatt (E[coups] + bonus candidat, garantie de
victoire, fin de partie = candidat le plus fréquent). Particularités collecte :

- **Départage fréquence absolu** (MARGE_FREQ = 0.2 coup) : à qualité
  d'information quasi égale, le mot le PLUS FRÉQUENT gagne — une part notable
  des mots de l'étendu est refusée par le serveur, jouer fréquent maximise la
  probabilité d'acceptation et évite les cycles refus/bannissement. Marge
  élargie (0.45) contre les mots totalement inconnus de fr_freq.
- **Anti-impasse candidat** : dernier coup = forcément un candidat (un
  surrogate ne peut jamais gagner) ; à pire cas égal le scindeur candidat est
  préféré (option d'épuisement). Corrige la seule perte observée sur 3 000
  parties de vérification (raver vs rager, 2 candidats pour 1 coup).
- Déploiement limité (classes top-40 par nœud, nœuds de classe ≤ 25 mots non
  déployés — la décision live y est déjà quasi instantanée) : 10 244 nœuds,
  227 Ko, 2 min de génération.

Vérification (`tools/verifier_arbre.mjs`, 3 000 tirages aléatoires) : 2 999
victoires (99.97 %), 2.892 coups moyens, **54.9 % des décisions réglées par
simple descente d'arbre** (100 % des ouvertures, 50.6 % des 2ᵉ coups), le reste
en live sur des pools déjà petits.

### 2. Anti-blocage (fini les attentes infinies)

Chaîne de repli complète dans le collecteur :

1. arbre → 2. table d'ouverture → 3. eatt live (+ garantie, anti-impasse) →
4. filtrage lettre à lettre sur l'étendu complet → 5. **génération** : mots
compatibles avec TOUTES les couleurs observées (vertes fixées, jaunes présents
ailleurs — gestion des doublons par quota, absentes éliminées), lettres les
plus fréquentes d'abord, soumis un à un. Un refus ne coûte rien : le
bannissement existant purge les ratés, la manche se poursuit jusqu'à trouver le
mot hors dictionnaire. File élargie une fois (branche complète, ×10) si
épuisée.

### 3. Vitesse

- REJECT_AFTER 5 → 4 (bannissement plus rapide des mots refusés).
- Mode boting : frappe SYNCHRONE (tous les keydown dispatchés d'affilée — les
  événements sont traités de façon synchrone par la page) : un mot part en
  ~1 frame au lieu de k × timeout clampé à 4 ms ; backspaces groupés ;
  stabilisation 250 → 120 ms ; budget d'attente validation 20×20 → 26×15 ms
  (sortie plus fine) ; inter-poll popup 50 → 20 ms ; inter-manches 15 → 5 ms.

## Critère quadratique (Σ Nc², Σ Pc²) — benchmark « perspective humaine » (mesuré, corrigé)

Hypothèse testée : pour un humain qui apprend (il ne connait pas la liste des
candidats, il mémorisera surtout le PREMIER mot), minimiser la somme quadratique
des sous-partitions borne le pire sous-espace résiduel mieux que l'espérance de
coups EATT, quitte à payer un peu d'espérance. Deux critères :

- **effectifs bruts** : Σ_c Nc² sur les classes hors victoire (gagner est
  gratuit), normalisé Σ (Nc/N)² = 2^(−H₂) — minimiser la somme quadratique =
  maximiser l'entropie de Rényi d'ordre 2 (probabilité de collision), là où
  EATT maximise une entropie de Shannon « lissée » par f(N) = 1 + log2(N)/bits ;
- **masses de probabilité** (variante `proba`) : Σ_c Pc² avec
  Pc = Σ_{s∈c} π_s (prior de fréquence, cf. section suivante). Même sémantique
  « pire sous-espace », mais vue par la loi de tirage : une classe pleine de
  mots rares pèse peu.

Implémentation (`tools/benchmark.mjs`, `quadWord`) : préfiltre 3M paires,
bande de quasi-égalité RELATIVE EPSREL = 0.005 (les scores quad vivent sur des
échelles ~0.005–0.01, une bande absolue y noierait le critère sous le
départage fréquence), départage fréquence (biais 0.032). Variantes testées :
`quad1-eatt` / `quad1-proba` (critère quad au coup 1, eatt ensuite) et
`quad-eatt` / `quad-proba` (critère quad à CHAQUE coup), plus `minmax1-*`
(min-max exact au coup 1) pour isoler le comportement réel de l'ancien code.

### Corriger les étages de `quadWord` (découverte importante)

La première version mesurée (2.648 / 2.915, chiffres INVALIDES) avait trois
défauts, découverts en confrontant les openers joués à ceux du min-max exact :

1. **Détournement d'étage** : `eattWord` (et le premier `quadWord`) retombe sur
   son étage scindeur (min-max) quand aucun mot ne garantit maxLose ≤ coups
   restants − 1 — ce qui est TOUJOURS le cas à l'ouverture (N ≈ 3 000 ≫ 6).
   Conséquence : un eatt LIVE à l'ouverture joue en réalité min-max, et
   l'« opener quad » mesuré alors était un opener min-max déguisé (mêmes mots :
   `coranisat` / `cariste` / `derations`). Correction : le critère quad est le
   critère PRIMAIRE ; `bestSafe` est conservé ; le scindeur ne sert que de
   garde-fou anti-blocage (le meilleur quad ne découpe rien : grappe de
   quasi-doublons, `bestLose ≥ restants − 1`).
2. **Bande EPS absolue** : 0.002 sur une échelle de score ~0.005–0.01 laissait
   le départage fréquence décider de presque tout → bande relative 0.5 % du
   meilleur score courant.
3. **Bonus candidat** : le −π_m (homologue du −1/N d'eatt) est 10–100× plus
   grand relativement au critère quad qu'à E → l'ouvreur dégénérait en
   « candidat le plus fréquent avec découpe correcte ». Supprimé : le retrait
   de la classe de victoire suffit à récompenser les candidats probables
   (deviner x retire π_x de la somme), et `bestSafe` garantit de finir sur un
   candidat quand restants ≤ coups disponibles.

### Tableau corrigé — 8 algorithmes, 766 tirages réels 6–9 lettres

(échantillon stridé 1/3 de `data/tirages_collectes.txt`, 2 583 tirages ;
bits 12, biais fréquence 0.032, prior counts α=0.30 λ=0.965 sur
`data/fr_freq_complet.txt`)

```
algo               coups.moy  ≤2      ≤3      4+   déc.méd    p95
openers1-eatt      2.581      45.8 %  96.0 %  31   0.027 ms   72 ms
openers1-proba     2.590      46.2 %  95.0 %  38   0.031 ms   98 ms
minmax1-eatt       2.650      43.1 %  92.3 %  59   12.2 ms    275 ms
minmax1-proba      2.653      43.3 %  92.0 %  61   13.5 ms    202 ms
quad1-eatt         2.590      47.1 %  94.0 %  46   17.0 ms    541 ms
quad1-proba        2.607      46.5 %  93.5 %  50   17.5 ms    514 ms
quad-eatt          2.685      35.5 %  95.8 %  32   8.1 ms     548 ms
quad-proba         2.574      46.7 %  95.7 %  33   11.4 ms    530 ms
```

Openers joués (top 3) : production `coltinees`/`cantres`/`decornais` ;
min-max `coranisat`/`cariste`/`derations` ; quad-eatt
`courtines`/`cariste`/`decintras` ; **quad-proba `centiares`/`canuler`/`decornais`**.

### Métriques « perspective humaine » au coup 1 (766 parties, pool moyen 2 748)

`maxC` = pire classe en EFFECTIFS (ce qu'un humain doit re-résoudre s'il tombe
dedans) ; `Pmax` = pire classe en MASSE DE PROBABILITÉ (chance de tomber
dedans × difficulté).

```
algo             maxC moy   p90   max  |  Pmax moy  Pmax p90 | restants ≤10
openers1-eatt    55.8       102   105  |  0.0354    0.0785   | 68 %
minmax1-eatt     43.7        69    89  |  0.0404    0.0783   | 58 %
quad1-eatt       49.3        77   113  |  0.0390    0.0860   | 61 %
quad1-proba      60.3       105   147  |  0.0304    0.0559   | 64 %
```

Après le coup 2 et au-delà, tous convergent (maxClasse moyenne 2.0–2.2,
restants ≤ 3 en médiane) : le sous-espace résiduel n'est plus le goulot.

Comparaisons appariées (mêmes tirages ; Δ = écart total de coups) :

- quad1-eatt vs openers1-eatt : mieux 100 / pire 98, Δ +7 (équivalent) ;
- minmax1-eatt vs openers1-eatt : mieux 150 / pire 104, mais Δ +53 — le min-max
  pur PAIE son pire cas en espérance (plus de parties à 4+ : 59 vs 31) ;
- quad-proba vs quad1-proba : mieux 18 / pire 38, Δ −25 (le quad chaque coup
  rapporte face au mixte) ;
- quad-eatt vs quad1-eatt : Δ +73 (le quad sur effectifs chaque coup coûte).

### Verdict

- **quad-proba (Σ Pc² à chaque coup) est le meilleur algorithme du banc** :
  meilleure espérance (2.574 vs 2.581 en production), meilleur taux ≤2 (46.7 %),
  peu de parties à 4+ (33), ET le meilleur profil de masse de probabilité
  (Pmax 0.0304/0.0559 vs 0.0354/0.0785 en production, −22 %/−29 %).
- **La variante probabiliste est LA bonne formulation du critère quad** : la
  version sur effectifs bruts (quad-eatt 2.685) under-gamble et domine mal ;
  la version min-max sur effectifs (minmax1 2.650) optimise le mauvais pire cas
  (effectifs au lieu de probabilités). Minimiser la masse de probabilité du
  pire sous-espace aligne le critère avec ce qu'un humain risque réellement.
- Le compromis quad-proba : pire classe en EFFECTIFS plus grande (60.3/147 vs
  55.8/105) — elle accepte des classes contenant beaucoup de mots rares, que
  le prior juge improbables. Pour un humain qui veut borner la TAILLE de ce
  qu'il doit dénumérer, quad1-eatt (2.590, maxC 49.3) reste l'alternative
  « pire cas de dénombrement ».
- **Coût pratique** : quad live coûte ~11–17 ms médiane, p95 ~530 ms (vs
  0.03 ms pour la table d'ouvreurs). Si adoption revoyeur/solveur : précalculer
  une table d'ouvreurs quad-proba (même format que `data/ouvreurs.json`),
  l'eatt live restant suffisant ensuite.
- Piste graduation des verdicts revoyeur : noter la partie sur le profil de
  partition (masse de la classe dans laquelle le joueur vient de tomber) plutôt
  que sur la seule espérance.

## Sources du prior de fréquence — counts bruts vs rangs vs tirages (validation croisée)

Objectif : ne plus reconstruire les probabilités depuis des RANGS (le rang
écrase les vraies probabilités — top étalé, queue orders de grandeur sous la
médiane) mais utiliser des COUNTS BRUTS, et déterminer la meilleure source.

Modèle : P(s) = (1−λ)/N + λ·w_s/Σw, w_s = count_s^α
(`tools/fit_prior.py [counts.txt] [--cv]`). Trois sources de counts :

- `data/fr_freq_complet.txt` : corpus de LIVRES, counts bruts (657 479 formes,
  `etre 803855172`) — couvre 53.2 % des 356 152 candidats 6–9, 96.4 % des
  tirages réels uniques ;
- OpenSubtitles 2018 fr (`hermitdave/FrequencyWords`, `fr_full.txt`, counts
  bruts filtrés alpha : 612 940 formes) — couvre 36.8 % des candidats, 82.9 %
  des tirages. Fichier NON committé (strictement dominé) ; reconstitution :
  `git sparse clone hermitdave/FrequencyWords` puis filtrer
  `^[a-zàâäçéèêëîïôöùûüœ]+$` ;
- `data/fr_freq.txt` : rangs OpenSubtitles 50k (ANCIEN format, supplanté).

Fusion empirique testée : counts_livres + κ·K·occurrences(tirages train),
K = Σ counts_livres / nb tirages train.

### Validation croisée (fit sur tirages[0::2], logL sur tirages[1::2], 1 308 each)

```
source                          α*     λ*     logL train  logL held-out
uniforme pur                    –      0      −16695      −16695
livres (fr_freq_complet)        0.30   0.965  −15117      −15041  ← MEILLEUR
OpenSubtitles 2018              0.25   0.775  −15585      −15516
livres + 0.1·K·empirique        0.65   0.995  −11779      −16146
livres + 1·K·empirique          0.80   0.995  −10371      −17819
livres + 10·K·empirique         0.95   0.985  −9758       −20115
empirique pur (tirages train)   0.05   0.975  −9668       −21275
```

(Les valeurs κ plus grandes montaient à logL train −10240 etc. : sweep
CONTAMINÉ — fusion construite sur TOUS les tirages y compris held-out,
mémorisation pure. Chiffres invalides, remplacés par le sweep honnête ci-dessus.)

### Conclusion

- **Le boost empirique ne généralise PAS** : 2 705 occurrences de tirages →
  2 583 uniques (moitié train : 1 292 occurrences → 1 292 uniques, ZÉRO
  répétition). Nourrir le prior avec les tirages observés revient à les
  mémoriser : le logL train s'améliore monotone avec κ (−15117 → −9668) tandis
  que le held-out se dégrade monotone (−15041 → −21275). Overfitting prouvé.
- **Les vraies probabilités Tusmo viendront de la campagne de collecte de
  masse** (collector v7.7), mais seulement quand les tirages commenceront à SE
  RÉPÉTER (dizaines de milliers de tirages collectés). D'ici là, pas de gain à
  fusionner les tirages dans le prior.
- **Le prior adopté reste le corpus de livres en counts bruts** (α=0.30,
  λ=0.965) : il bat OpenSubtitles en held-out ET couvre mieux les candidats.
  Le format counts (et non rangs) est déjà en production (phase I-ter).
- Garde-fou : garder λ ≤ 0.99 en pratique — λ=1.0 (cap du fit) donnerait
  probabilité NULLE à tout mot non couvert par le corpus, donc un logL infini
  sur le premier tirage hors corpus.
