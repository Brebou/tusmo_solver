# Trouvabilité F(w | état) — critères « perspective humaine » (mesuré)

Tout ce qui précède (eatt, quad-proba, ERE) modélise le **FILTRAGE** : combien
de candidats survivent au feedback — une information que le jeu donne
gratuitement. Le goulot d'un humain est ailleurs : la **GÉNÉRATION** — quels
mots lui viennent à l'esprit depuis l'état courant. Ce document définit une
fonction de trouvabilité F, la branche dans trois critères de jeu, et mesure
contre la production (openers1-eatt) et le SOTA du banc (quad-proba).

## Le modèle F

`F(w | état) = exp( AF·z_fam + AW·z_wl + PROD·prod(w) − KC·comp(w | état) )`

composantes toutes calculées depuis les données du dépôt (aucune donnée
humaine, aucun calibrage manuel — poids constants documentés, tunables CLI) :

- **Familiarité** `z_fam` : z-score du log du count brut (fr_freq_complet)
  DANS le pool (k, lettre) de candidats — seuls les poids relatifs comptent.
- **Vraisemblance** `z_wl` : z-score du score de trigrammes positionnels
  (sentinelles ^ $), modèle construit sur les mêmes counts (chaque mot pèse
  son count) — le filtre « ça ressemble à un mot français », indépendant de la
  fréquence du lemme.
- **Productivité** `prod` : morphologie flexionnelle productive — table de
  suffixes (participes -é/-i/-u, pluriels -s, féminins -e, -ment) avec
  vérification du radical (radical existant, ou template verbal
  radical+er/ir/re/r). Un mot CONSTRUCTIBLE est trouvable même non stocké.
  NB tusmo : formes finies acceptées mais quasi jamais tirées (participes
  masc./fém. exceptés) — la table pondère en conséquence.
- **Compétition** `comp` (état-dépendant) : voisins à distance de Hamming 1
  encore compatibles — une grappe rend chaque membre plus dur à faire venir.
  Premier ordre : calculée sur l'état AVANT le coup, sautée au-delà de 2 000
  mots restants (coût O(|R|·k·25) plafonné).

Poids du prototype : AF=0.6, AW=0.4, PROD=0.5, KC=0.04.

Sanité du modèle (pool 8c, 3 728 candidats) : F max = chercher, contenir,
conduire, craindre… ; F min = crawliez, chlingua, caesiums, cerambyx… ;
43.8 % des candidats sont « productifs ». Le classement correspond à
l'intuition « quels mots viennent à l'esprit ».

## Les trois critères

Probabilités d'atterrissage OBJECTIVES (prior counts α=0.30, λ=0.965 — la loi
de tirage ne dépend pas du joueur) ; seule la difficulté de résolution passe
par F. Mêmes étages de sécurité que les critères du dépôt (garantie sur
effectifs bruts, scindeur anti-impasse, biais fréquence 0.01/0.032).

- **find-rank** : eatt humain — coût d'une classe = rang de génération MOYEN
  du secret dedans (les mots sont générés par F décroissant),
  f(rank) = 1 + log2(rank)/bits. Bonus victoire = croyance du modèle P_F(m).
- **find-quad** : `Σ_c P(c)·(M_c/ΣF)²` — la formulation quadratique demandée :
  coefficient de chaque terme = masse de trouvabilité de la classe.
- **find-quad1** : idem linéaire `Σ_c P(c)·M_c/ΣF` — l'analogue exact de
  quad-proba avec F au lieu de π.

## Benchmark — 2 252 tirages réels (stride 1/3 de tirages_collectes)

| algo | victoires | coups moy. | ≤2 | ≤3 | perdus | déc. méd | p95 |
|---|---|---|---|---|---|---|---|
| openers1-eatt (production) | 2251/2252 | 2.624 | 1015 | 2087 | 1 | 0.018 ms | 35 ms |
| quad-proba (SOTA) | 2251/2252 | 2.596 | 1080 | 2087 | 1 | 4.4 ms | 509 ms |
| find-rank | 2251/2252 | 2.657 | 1018 | 2034 | 1 | 7.9 ms | 893 ms |
| find-quad (quadratique) | 2251/2252 | 2.628 | 991 | 2104 | 1 | 5.5 ms | 681 ms |
| **find-quad1 (linéaire)** | 2251/2252 | **2.604** | 1049 | 2101 | 1 | 5.1 ms | 677 ms |

Comparaisons appariées (mêmes tirages, Δ = Σ coups) :

| comparaison | mieux / pire | Δ |
|---|---|---|
| find-quad1 vs openers1-eatt | 318 / 273 | **−45 coups** (find gagne) |
| find-quad1 vs quad-proba | 151 / 171 | +19 (quasi ex æquo) |
| find-quad vs openers1-eatt | 356 / 366 | +8 (ex æquo) |
| find-quad vs quad-proba | 175 / 252 | +72 |
| find-rank vs openers1-eatt | 395 / 450 | +74 |
| find-rank vs quad-proba | 320 / 441 | +138 |

Ouvreurs joués : find-quad/find-quad1 tombent sur les mêmes ouvertures que
quad-proba (centiares, encartees, cantres…) — à l'ouverture, le tilde F ne
déplace pas le meilleur quad ; les différences vivent aux coups 2-3.

### Perspective trouvabilité (par coup)

| algo | coup | maxM | postM | fPct (percentile F du secret) |
|---|---|---|---|---|
| openers1-eatt | 2 | 0.472 | 0.395 | 0.543 |
| **find-rank** | 2 | **0.452** | 0.373 | 0.557 |
| **find-rank** | 3 | **0.807** | 0.770 | **0.202** |
| openers1-eatt | 3 | 0.855 | 0.826 | 0.164 |

maxM = part de la masse F concentrée dans la pire classe ; postM = part de
masse F restant dans la branche réellement prise ; fPct = percentile de
trouvabilité du secret parmi les compatibles (1 = le secret est parmi les plus
« pensables »). find-rank laisse le moins de masse pensable derrière lui et
place le secret plus haut dans l'ordre de génération — il fait exactement ce
qu'il promet, mais paie +0.05 coup en espérance. find-quad1 obtient un bon
compromis (maxM intermédiaire, espérance meilleure que la production).

### Ablations (564 tirages, stride 1/12, find-quad1)

| variante | coups moy. | fPct coup 3 |
|---|---|---|
| prototype (AF .6 / AW .4 / KC .04) | 2.590 | 0.160 |
| sans compétition (KC=0) | 2.585 | 0.159 |
| sans familiarité (AF=0) | 2.596 | **0.108** |

- La compétition est neutre sur les CHOIX du critère (dans ce prototype où le
  terme est sauté au-delà de 2 000 mots) — sa valeur est dans l'annotation des
  positions (grappes), pas dans la sélection du coup.
- La familiarité porte l'essentiel du lien entre F et la réalité : sans elle,
  le percentile de trouvabilité du secret s'effondre (0.16 → 0.11 au coup 3).
  La vraisemblance + productivité seules ne suffisent pas à ordonner les
  candidats comme le jeu les tire.

## Verdict

- **find-quad1 bat la production déployée sur tirages réels (−45 coups sur
  2 252 parties, apparié 318/273) tout en étant un critère « humain »** : il
  minimise la masse TROUVABLE laissée derrière chaque coup, pas seulement la
  masse de probabilité. Il rejoint le SOTA quad-proba (Δ +19, quasi ex æquo).
- find-quad (quadratique pure) = production. find-rank est le plus « humain »
  dans ses états résiduels mais paie son pire-cas en espérance.
- Coût de décision : médiane ~5 ms, p95 ~700 ms (pas de table d'ouvreurs pour
  les coups 1-2, calcul de F par décision). Sans objet pour la revue post-game
  (asynchrone) ; à précalculer si un jour un moteur de suggestion live adopte
  le critère.

## Benchmark étendu — 6 754 tirages réels (stride 1), ouvreurs F précalculés

L'écart vu sur 2 252 tirages étant dans la zone de bruit, les trois critères
find ont reçu leurs tables d'ouvreurs (tools/openers_find.mjs →
data/ouvreurs_find_{quad,quad1,rank}.json — coup 1 + 10 classes les plus
peuplées du coup 2, matrice de codes partagée entre critères et sous-classes,
86 s de génération) et le banc a été rejoué sur TOUTES les manches
collectées. Décisions avec tables : médiane 5.5-7.3 ms, p95 33-42 ms — le
calcul lourd de l'ouverture disparaît, les find jouent aussi vite que la
production.

| algo | victoires | coups moy. | ≤2 | ≤3 | perdus | déc. méd | p95 |
|---|---|---|---|---|---|---|---|
| quad-proba (SOTA) | 6753/6754 | **2.596** | 3227 | 6284 | 1 | 4.6 ms | 472 ms |
| openers1-eatt (production) | 6752/6754 | 2.610 | 3133 | 6267 | 2 | 0.017 ms | 36 ms |
| **openers1-find-quad1** | 6753/6754 | 2.618 | 3069 | 6298 | 1 | 5.5 ms | 34 ms |
| openers1-find-quad | 6753/6754 | 2.640 | 2918 | 6296 | 1 | 5.6 ms | 34 ms |
| openers1-find-rank | 6753/6754 | 2.662 | 2931 | 6133 | 1 | 7.3 ms | 42 ms |

Tests du signe appariés (z = (mieux−n/2)/√(n/4), mêmes tirages) :

| comparaison | mieux / pire | Δ coups | z | conclusion |
|---|---|---|---|---|
| quad-proba vs openers1-eatt | 953 / 847 | −95 | **+2.50** | SOTA > production (confirmé) |
| find-quad1 vs openers1-eatt | 918 / 970 | +50 | −1.20 | **ex æquo** (le gain stride-3 était du bruit) |
| find-quad vs openers1-eatt | 933 / 1129 | +197 | −4.32 | find-quad < production |
| find-rank vs openers1-eatt | 1101 / 1403 | +351 | −6.04 | find-rank < production |
| find-quad1 vs quad-proba | 672 / 828 | +145 | −4.03 | find-quad1 < SOTA |

Ouvreurs joués (top 1 par table) : production `coltinees`, quad-proba
`centiares`, find-quad/quad1 `certaines`, **find-rank `connaitre`** — les
ouvreurs find-rank sont remarquablement « humains » (connaitre, entrainer,
certaine, escalier), le critère de rang de génération sélectionne des mots
qu'un joueur sortirait réellement.

Perspective trouvabilité (coup 3) : find-rank reste le meilleur (maxM 0.823,
fPct 0.190), find-quad1 intermédiaire (0.866/0.145), production 0.856/0.163.

### Verdict étendu

1. **La crainte du bruit était fondée** : sur 6 754 tirages, find-quad1 est EX
   ÆQUO avec la production (z = −1.20), et significativement sous le SOTA
   quad-proba. Le « −45 coups » du stride 1/3 ne se généralisait pas.
2. **Le hiérarchie des critères bot tient** : quad-proba > openers1-eatt ≥
   find-quad1 > find-quad > find-rank en espérance de coups.
3. **Ce que F achète réellement** : un profil d'états résiduels plus
   « pensables » (maxM et fPct meilleurs pour find-rank au coup 3) et des
   ouvreurs lexicalement humains — au prix de 0.01-0.05 coup. C'est un
   compromis, pas un gain gratuit : pour la REVUE (post-game, où l'espérance
   pure n'est pas l'objectif) le profil F reste la bonne lecture ; pour un
   solveur, les critères bot restent supérieurs.
4. Les tables d'ouvreurs find rendent les critères find aussi rapides que la
   production (médiane ~5 ms) — utilisables en live si besoin.

## Benchmark des variantes fréquence — 6 754 tirages réels (stride 1)

> ⚠️ **Chiffres ci-dessous obsolètes** : les tables d'ouvreurs de l'époque
> stockaient les codes de feedback dans des `Uint8Array`, qui débordait
> (wrapping) dès k ≥ 6 (3⁶ − 1 = 728 > 255) — toutes les tables k ≥ 6 étaient
> faussées.
> Tables et bench refaits en `Uint16Array` + pool étendu (cœur ∪ acceptés,
> 8 656 tirages) : voir la section « Tuning » qui suit. La hiérarchie
> qualitative (quad-freq E-neutre, rank-freq désastreux, rank-tie ~neutre)
> reste valable, les ΔE exacts changent.
> Tables et bench refaits en `Uint16Array` + pool étendu (cœur ∪ acceptés,
> 8 656 tirages) : voir la section « Tuning » qui suit. La hiérarchie
> qualitative (quad-freq E-neutre, rank-freq désastreux, rank-tie ~neutre)
> reste valable, les ΔE exacts changent.

Les six variantes `-freq` (β = 0.5) et `-tie` (W = 0.05, hyperparamètres de
l'UI bêta) ont reçu leurs tables d'ouvreurs (tools/openers_find.mjs
`--variantes-seules` → data/ouvreurs_find_{quad,quad1,rank}_{freq,tie}.json,
138 s, matrice de codes partagée ; w1 d'une table -tie = w1 de la table de
base par construction, w1 -freq diffère sur 20/130 clés) et ont été benchées
sur les mêmes tirages que les autres (openers précalculés coups 1-2, décisions
live ensuite — la live implémente les mêmes variantes, `--find-freq-beta` /
`--find-tie-w`) :

| algo | E (coups) | Δ vs base | z apparié | verdict |
|---|---|---|---|---|
| quad-proba (SOTA) | **2.596** | | | référence |
| openers1-eatt (production) | 2.610 | | | référence |
| openers1-find-quad | 2.640 | | | |
| **openers1-find-quad-freq** | 2.639 | −0.001 | +0.29 | **E-neutre** |
| openers1-find-quad-tie | 2.732 | +0.092 | −19.3 | très cher |
| openers1-find-quad1 | 2.618 | | | |
| openers1-find-quad1-freq | 2.641 | +0.023 | −4.00 | coût modéré |
| openers1-find-quad1-tie | 2.653 | +0.035 | −8.56 | cher |
| openers1-find-rank | 2.662 | | | |
| **openers1-find-rank-tie** | 2.666 | +0.004 | −1.14 | **E-neutre (n.s.)** |
| openers1-find-rank-freq | 2.820 | +0.158 | −17.0 | désastre |

Histogrammes ≤2 / ≤3 / perdus : quad-freq 2911/3322/1, quad-tie 2543/3474/1,
quad1-freq 2920/3252/2, quad1-tie 2923/3223/1, rank-freq 2193/3467/3,
rank-tie 2896/3149/1. Temps de décision : identiques aux bases (médiane
~16-18 µs, p95 33-68 ms — la live -tie/-freq coûte le même précalcul).

### Ce que ça dit

1. **Le prix du « top plus humain » dépend de la dispersion des scores du
   critère**, pas de la variante en soi :
   - find-quad a des écarts de score ≪ W = 0.05 → la fenêtre `-tie` déclare
     tout « équivalent » et bascule la décision sur le plus fréquent des coups
     garantis : l'information du critère est jetée, +0.09 coup (le pire cas
     prédit dans la doc bêta, confirmé). À l'inverse son biais `-freq`
     multiplicatif RELATIF respecte la hiérarchie des scores → **E-neutre**
     (Δ −4 coups sur 6 754 parties, z +0.29).
   - find-rank a des écarts de score larges → la fenêtre `-tie` ne départage
     que les vrais quasi-ex æquo → **E-neutre** (z −1.14). Mais β = 0.5
     multiplicatif écrase le critère de rang (qui EST l'information) →
     +0.16 coup, le pire résultat du banc.
   - find-quad1 est intermédiaire partout (+0.02 à +0.04 coup, significatif).
2. **Effet sur les ouvreurs** : `-freq` tire les w1 vers le lexique courant —
   find-rank `chatier` → `changer`, find-quad1 `certaines` → `connaitre` ;
   find-quad garde `certaines` (son w1 est déjà fréquent).
3. **Recommandation pratique** (top plus fréquent à coût E nul) :
   **find-quad-freq** et **find-rank-tie** — statistiquement indiscernables de
   leur base. Les quatre autres variantes coûtent de +0.02 à +0.16 coup : à
   réserver à la REVUE (où l'espérance n'est pas l'objectif), pas à un
   solveur. Le couple variante × critère n'est PAS séparable : une variante
   gratuite sur un critère peut être destructrice sur un autre.

## Tuning des hyperparamètres fréquence — sweep, explication, validation (8 656 tirages)

Nouvelles données (+1 602 tirages → 8 656), bug Uint8 corrigé, banc accéléré
(×3.4, résultats bit-à-bit identiques : matrice de codes partagée `Uint16Array`,
boucles indexées, remise à zéro des classes touchées dans l'ordre croissant).
Protocole train/validation sans fuite :

- **train** = 7 054 tirages déjà testés (7 054 ∩ pool, stride 4 → 1 711 pour
  le sweep) ; **validation** = les 1 601 nouveaux tirages, jamais vus ;
- sweep : 3 critères × {β ∈ 0.1…1.5, W ∈ 0.005…0.2} = 36 configs, tables
  régénérées par config (`openers_find --variantes-seules --seuls`),
  bench opener-backed, ΔE et z appariés par tirage vs la table de base du
  même critère (`docs/trouvabilite_bench_tune.json` pour le bench final) ;
- unSpeed-up important : opener-backed ≈ 0.7 ms/décision (vs ~27 ms live),
  bench complet 8 algos × 8 656 tirages ≈ 15 min au lieu de ~1 h 30.

### Pourquoi find-rank-tie est gratuit et find-rank-freq désastreux (mesures)

Le facteur n'est PAS la variante mais **l'échelle du score du critère** :

| critère | score top-1 médian (t ≥ 2) | W = 0.05 en % du score |
|---|---|---|
| find-rank | ~1.47 (unités « coups attendus ») | **~3 %** |
| find-quad1 | ~0.13 | ~38 % |
| find-quad | ~0.022 | **~230 %** |

- **-tie sur find-rank** : la fenêtre ne capture que les vrais quasi-ex æquo
  (0.1 % des guesses dans la fenêtre en médiane). Elle ne change que ~7 % des
  décisions (N médian 21), et uniquement des coups dont l'écart de score avec
  le meilleur est < 3 % : la perte d'E est bornée par W et s'avère nulle
  (z −0.65). Le gain est purement humain : parmi deux splitteurs
  statistiquement identiques, le coup choisi a un rang de fréquence bien
  meilleur.
- **-tie sur find-quad/quad1** : la fenêtre est 38-230 % du score → tout est
  « équivalent », le critère est jeté, la décision devient « le plus fréquent
  des garantis » : +0.03 à +0.19 coup (mesuré, significatif).
- **-freq sur find-rank** : à l'ouverture, l'écart top1→top2 du critère rank
  est **~0.1 % relatif** (2.2 × 10⁻³ absolu sur un score de 2.18) — le
  multiplicateur (1 + β·(1 − rangBest/rang)) écrase cette hiérarchie fine :
  β = 0.1 suffit déjà à changer le top-1 dans **92 % des ouvertures** (β = 0.5
  sature au même point). Le choix devient « le plus fréquent des
  quasi-ex æquo » au lieu du meilleur splitteur : +0.16 à +0.20 coup, à TOUT
  β > 0. Le critère de rang EST son ordre — le biais multiplicatif le détruit.
- **-freq sur find-quad/quad1** : hiérarchie relative épaisse (top-1 changé
  dans 4 % des états à β = 0.1) → le biais respecte l'essentiel du
  classement : E-neutre aux petits β.

En résumé : **-freq et -tie sont deux façons de départager des ex æquo, mais
seule -tie est stricte** ; elle n'est E-gratuite que sur le critère dont les
ex æquo sont réels (find-rank). Et le biais multiplicatif n'est E-gratuit que
sur les critères dont la hiérarchie est épaisse (find-quad/quad1).

### Sweep (train, 1 711 tirages, ΔE vs base du critère, z apparié)

| config | E | ΔE | z | | config | E | ΔE | z |
|---|---|---|---|---|---|---|---|---|
| quad-freq β=0.1 | 2.6400 | +0.0012 | −0.53 | | quad-tie W=0.005 | 2.6739 | +0.0351 | −5.36 |
| quad-freq β=0.5 | 2.6411 | +0.0023 | −0.35 | | quad-tie W=0.05 | 2.7493 | +0.1105 | −10.61 |
| quad-freq β=1.5 | 2.6482 | +0.0094 | −0.95 | | quad-tie W=0.2 | 2.7949 | +0.1560 | −12.67 |
| quad1-freq β=0.1 | **2.6078** | **+0.0000** | +0.38 | | quad1-tie W=0.005 | 2.6300 | +0.0222 | −4.04 |
| quad1-freq β=0.25 | 2.6096 | +0.0018 | −0.11 | | quad1-tie W=0.05 | 2.6575 | +0.0497 | −5.66 |
| quad1-freq β=0.5 | 2.6242 | +0.0164 | −1.68 | | quad1-tie W=0.2 | 2.7393 | +0.1315 | −11.66 |
| rank-freq β=0.1 | 2.7937 | +0.1619 | −8.98 | | rank-tie W=0.02 | 2.6365 | +0.0047 | −0.82 |
| rank-freq β=0.25 | 2.8065 | +0.1748 | −9.41 | | rank-tie W=0.05 | 2.6365 | +0.0047 | −0.65 |
| rank-freq β=1.5 | 2.8334 | +0.2016 | −10.69 | | rank-tie W=0.2 | 2.6692 | +0.0374 | −3.83 |

Bases (train) : openers1-eatt 2.6283, quad-proba 2.6037, find-quad 2.6388,
find-quad1 2.6078, find-rank 2.6318. Lecture :

- **quad1-freq β=0.1 est pile sa base** (ΔE = 0.0000, 15W/13L) : la
  préférence fréquence y est gratuite, alors que le défaut β=0.5 coûtait
  +0.016 (z −1.68) ;
- quad-freq : E-neutre pour tout β ≤ 1.5 (pire +0.012) ;
- rank-freq : **aucun β ne le sauve** (+0.16 dès β=0.1) ;
- rank-tie : gratuit pour W ≤ 0.1, se dégrade à W=0.2 ;
- quad-tie / quad1-tie : cherchent tous, aucun W ne les rend neutres ;
- **W=0.05 confirmé** pour -tie (palier 0.005-0.1), **β=0.1 retenu** pour
  -freq (constant par défaut, UI et outils).

### Validation (1 601 tirages jamais vus)

| algo | E | Δ vs base | z apparié | verdict |
|---|---|---|---|---|
| quad-proba (SOTA) | **2.6871** | | | référence |
| openers1-eatt (production) | 2.7033 | | | référence |
| openers1-find-quad1 | 2.6971 | | | |
| **openers1-find-quad1-freq β=0.1** | **2.6927** | **−0.0044** | **+1.40** | **neutre → tendance gain** |
| openers1-find-quad1-freq β=0.5 (défaut) | 2.7071 | +0.0100 | −1.51 | coût |
| openers1-find-quad | 2.7058 | | | |
| openers1-find-quad-freq β=0.1 | 2.7089 | +0.0031 | −1.39 | neutre (n.s.) |
| openers1-find-quad-freq β=0.5 (défaut) | 2.7183 | +0.0125 | −2.01 | coût |
| openers1-find-rank | 2.7021 | | | |
| openers1-find-rank-tie W=0.05 | 2.7071 | +0.0050 | −0.55 | neutre (n.s.) |

Le tuning **transfère** : β=0.1 bat β=0.5 hors échantillon (quad1-freq
z +2.10, quad-freq z +1.54 tuné vs défaut), et ne sur-ajuste pas (ΔE vs base
de signe identique ou meilleur qu'en train). β=0.1 est la nouvelle constante
`FIND_FREQ_BETA` des userscripts bêta/suggestor ; les tables
data/ouvreurs_find_*_freq.json sont régénérées à β=0.1.

### Verdict tuning

1. **find-quad1-freq (β=0.1)** est la meilleure variante fréquence : E
   statistiquement identique à sa base en train (ΔE = 0.0000) et tendance
   positive en validation (−0.004, z +1.4) — le « top plus humain » n'y coûte
   rien. find-quad-freq (β=0.1) : pareil, légèrement moins tranché.
2. **find-rank-tie (W=0.05)** : gratuit aussi (z −0.55 en validation) ; c'est
   LA variante de find-rank, celle qui humanise sans casser le critère.
3. **find-rank-freq : à ne jamais utiliser** (+0.16 coup à tout β).
4. quad-tie / quad1-tie : chers à tout W — réserver à la revue.
5. Aucune variante ne bat quad-proba (2.687 en validation) : le gain du
   tuning est de **supprimer le coût** des variantes fréquence, pas de
   battre le SOTA.

Bench final sur les 8 656 tirages (train + validation, tables Uint16,
config tunée, `docs/trouvabilite_bench_tune.json`) :

| algo | E | z apparié vs base |
|---|---|---|
| quad-proba (SOTA) | **2.6147** | |
| openers1-eatt (production) | 2.6334 | |
| openers1-find-quad1 | 2.6220 | |
| **openers1-find-quad1-freq β=0.1** | 2.6225 | **−0.16 (neutre)** |
| openers1-find-quad | 2.6440 | |
| **openers1-find-quad-freq β=0.1** | 2.6443 | **−0.39 (neutre)** |
| openers1-find-rank | 2.6433 | |
| openers1-find-rank-tie W=0.05 | 2.6506 | −2.43 (coût +0.007) |

Sur le jeu complet, les deux -freq tunées sont E-neutres (z −0.16 / −0.39) ;
rank-tie montre un coût résiduel +0.007 coup (z −2.43) — négligeable en
pratique (1 coup tous les ~140 parties) mais plus visible qu'en validation
seule : la gratuité de -tie est « quasi », pas absolue.

## Tuning de la production EATT — composante fréquence (résultat négatif)

Même protocole train (1 711) / validation (1 601 jamais vus), deux phases :

1. **Ouvreurs** (coup 1-2) : tables EATT régénérées avec une pénalité de
   fréquence A = H − β·(1 − rangBest/rang) sur l'entropie (grille β ∈ 0…0.5,
   matrice de codes calculée une fois par clé — 10 tables en ~70 s,
   `tools/openers_eatt_freq.mjs`). Résultat : **plateau** — de β = 0 à 0.2,
   tous les ΔE vs la table de production sont dans ±0.003 coup (z −0.9 à
   −1.0, n.s.) ; β ≥ 0.3 dégrade. La composante fréquence n'améliore rien :
   l'ouverture est dominée par l'information, la fréquence y est déjà
   (bande de tie 0.02 nat) et n'ajoute rien mesurable.
2. **Coups suivants** (biais live `--bias-mid`, défaut 0.032) : léger pic en
   train à 0.1 (−0.004, z +1.1 n.s.), mais **inversion en validation**
   (2.7114 vs 2.7033, z −1.25) et la combinaison ouvreurs β=0.1 + mid=0.1 est
   pire encore (2.7233, z −1.67 vs prod). Le gain de train ne transfère pas :
   artefact d'échantillon, pas un vrai effet.

**Verdict** : la production EATT est déjà à son optimum local — biais 0.01/0.032,
ouvreurs entropie + bande de tie, candBonus. L'écart au SOTA (+0.019 en
validation, z −3.28) est **structurel** (critère sans prior π, pas un problème
de paramètres) : aucun réglage de fréquence ne le comble. Pour gagner sur ce
terrain, le levier serait de changer le critère du coup 3+ (quad-proba), pas
de retuner l'EATT.

## Table de référence validation-seule + pourquoi les E diffèrent entre échantillons

Les valeurs absolues d'E dépendent de l'échantillon de tirages (déterministe
à tirages identiques, jamais comparé entre tables différentes) :

| échantillon | E eatt | E quad-proba | rang fréq. médian des solutions |
|---|---|---|---|
| train 7 054 (sous-échantillon 1 711) | 2.6283 | 2.6037 | 20 322 |
| **validation 1 601 (jamais vus)** | **2.7033** | **2.6871** | **26 165** |
| global 8 656 | 2.6334 | 2.6147 | — |

La validation est **objectivement plus dure** : mots plus rares (rang médian
26 165 vs 20 322) et plus longs (8-9 lettres surreprésentés). Le décalage
+0.07 frappe tous les algorithmes — aucune incohérence.

Table de référence **validation seule** (1 601 tirages identiques, Δ apparié) :

| algo | E | vs quad-proba | vs production |
|---|---|---|---|
| quad-proba | 2.6871 | — | −0.016 (z +0.95) |
| find-quad1 | 2.6971 | +0.010 (z −0.82) | −0.006 (z +0.39) |
| **find-quad1-freq β=0.1** | **2.6927** | **+0.006 (z −0.48)** | −0.011 (z +0.64) |
| openers1-eatt (production) | 2.7033 | +0.016 (z −0.95) | — |
| find-rank | 2.7021 | +0.015 (z −0.95) | −0.001 (z −0.09) |
| find-quad | 2.7058 | +0.019 (z −1.72) | +0.003 (z −0.61) |
| find-quad-freq β=0.1 | 2.7089 | +0.022 (z −1.98) | +0.006 (z −0.79) |
| find-rank-tie W=0.05 | 2.7071 | +0.020 (z −1.04) | +0.004 (z −0.43) |

À n = 1 601, **aucune différence n'est statistiquement tranchée** (tout
|z| < 2) : sur mots rares, l'avantage du prior π de quad-proba se réduit (le
prior est à plat sur les mots rares), et les écarts entre critères fondent
dans le bruit. Les écarts significatifs ne apparaissent qu'à n = 8 656
(quad-proba vs eatt : z −3.28).

**Le prior π est déjà optimal** : sweep (α, λ) ∈ {0.15, 0.3, 0.5, 0.7} ×
{0.9, 0.965, 0.99} sur le train — le couple ajusté par MLE (0.3, 0.965) est
le meilleur (α=0.3/λ=0.99 équivalent, tout le reste dégrade, α=0.7
catastrophique +0.10). Ce n'est pas « un bête algo qui sépare les classes » :
c'est LE calcul de fréquence bien posé — le prior porte sur les SOLUTIONS
(quelle solution est probable), pas sur les mots de recherche. Les variantes
« humaines » placent la fréquence sur les guesses (le mauvais variable) et
payent +0.006 à +0.022 — c'est-à-dire presque rien : **find-quad1-freq,
le plus humain des bons, est statistiquement indiscernable du SOTA sur la
validation** (z −0.48) et à +0.008 seulement sur 8 656 (z −1.96).

## Revue bêta — comparaison des critères à l'œil

`tusmo_reviewer_beta.user.js` est une copie de travail du reviewer (le
reviewer de production n'est PAS touché) qui ajoute un sélecteur
d'algorithme de classement dans le bandeau de la revue :

- `eatt (déployé)` — moteur de production, comportement identique ;
- `quad-proba (SOTA)` — perte quadratique de masse, prior π (portage du banc) ;
- `find-quad1` / `find-quad` / `find-rank` — critères F(w|état) du présent doc ;
- variantes fréquence des find (demandé : top plus « humain ») :
  - `-freq` : biais multiplicatif fort S' = S·(1 + β·(1 − rangBest/rang)), β = 0.5 —
    les quasi-équivalents basculent vers le fréquent, un vrai scindeur reste
    gagnant ; même forme que le biais de production, mais β 15× plus fort ;
  - `-tie` : tie-break fréquence STRICT, fenêtre W = 0.05 — parmi les coups
    garantis dont le score brut est à W du meilleur, la fréquence décide (le
    score ne trie que hors fenêtre). Sur find-quad (écarts ~10⁻³ ≪ W) tout est
    « équivalent » → « le plus fréquent des coups garantis » ; sur find-rank la
    fenêtre ne départage que les vrais quasi-ex æquo. Constantes tunables :
    `FIND_FREQ_BETA`, `FIND_TIE_W` (dans les deux userscripts).
    Mesure sur un état réel (7c, ouvreur couiner → 72 candidats) : rang de
    fréquence MOYEN du top 5 — base find-quad1 635 648 → -freq 449 806 →
    -tie 72 010 (le -tie ne peut jamais choisir un mot plus rare que le
    meilleur de la fenêtre, qui contient le top 1 de la base). **Benchées sur
    E depuis** (section précédente) : find-quad-freq et find-rank-tie sont
    E-neutres ; les quatre autres coûtent +0.02 à +0.16 coup.

L'affichage (barres, E, ERE, verdicts en « coups attendus ») reste celui de la
production : seul l'ORDRE change (top 5, rangs, « ★ meilleur », Δ), ce qui
permet de comparer les critères sur une même partie. La ligne `E · ERE` de
chaque alternative affiche en plus le score du critère actif (en or).
Le choix est persisté (`localStorage['tr-critere-beta']`) et le changement
relance l'analyse à chaud. Ordre de classement des critères non-eatt : coups
garantis d'abord (maxLose ≤ essais restants), puis score croissant, puis rang
de fréquence — le top 1 est le coup que la stratégie du banc jouerait.
Portage validé bit-à-bit contre `tools/findabilite.mjs` (fstat et fMap,
écart 0.00e+00) ; poids F = prototype non calibré (AF .6, AW .4, PROD .5,
KC .04, compMax 2 000), prior π = α .30 / λ .965 (fit_prior.py).

## 2-ply (lookahead) — résultat négatif

Test de planification à 2 coups sur quad-proba : remplacer la masse résiduelle
1-ply Σ_c π_c² par min_h Σ_d π_d²(h) (minimisation de la pire masse résiduelle
après la réponse la plus défavorable de la grille), pour les K=25 meilleurs
guesses 1-ply et les ≤6 classes les plus massives (`quad-proba-2ply`,
knobs `ply2Top/ply2Classes/ply2Guesses/ply2Membres`).

| variante | n | E | Δ vs 1-ply | z apparié | W/L/T |
|---|---|---|---|---|---|
| quad-proba (1-ply) | 8445 | 2.6147 | — | — | — |
| 2-ply partout | 200 | 2.7814 vs 2.7395 | +0.042 | −0.71 | 33/39/128 |
| 2-ply coup 1 seul (`--ply2-first-only`) | 8445 | 2.6184 vs 2.6147 | +0.0037 | +0.59 | 1093/1128/6224 |

Constat : minimiser Σπ² à 2 niveaux déforme le compromis — le gain de
planification ne compense jamais la perte de séparation immédiate, et au coup 1
seul l'effet est un tie statistique (6224 parties identiques sur 8445 : le coup 1
ne change que rarement). Le 1-ply greedy à prior MLE est un optimum local solide.
Pistes restantes (non tentées) : solveur exact de fin de partie (remaining ≤ 4-5,
gain potentiel ~0.005 E) ou fonction de valeur apprise — rapport coût/bénéfice
faible dans les deux cas.

## Limites et suite

1. Poids F non calibrés (prototype documenté, aucune donnée humaine — voulu).
   Sweep AF/AW/PROD/KC à lancer (le banc les expose en CLI).
2. Compétition au premier ordre + coupure à 2 000 : à affiner si l'annotation
   des grappes devient un usage réel.
3. Suite logique : table d'ouvreurs find-quad1 précalculée (le coup 1 est déjà
   identique à quad-proba), puis intégration des verdicts dans un BETAREVIEUR
   séparé (le reviewer de production n'a PAS été touché) : noter un coup manqué
   selon F du candidat raté, annoter les grappes, graduer les verdicts sur la
   masse trouvabile résiduelle.
4. Un instrument de rappel chronométré (post-game, opt-in) permettrait de
   calibrer F sur de vrais humains — non requis pour la chaîne actuelle.

Rejouer :
```
node tools/openers_find.mjs                                    # ~90 s, les 3 tables
node tools/openers_find.mjs --variantes-seules                 # ~140 s, les 6 tables variantes
node tools/benchmark_find.mjs --solutions data/tirages_collectes.txt \
  --algos openers1-eatt,quad-proba,openers1-find-quad,openers1-find-quad1,openers1-find-rank \
  --out docs/trouvabilite_bench_etendu.json                    # ~40 min
node tools/benchmark_find.mjs --solutions data/tirages_collectes.txt \
  --algos openers1-eatt,quad-proba,openers1-find-quad,openers1-find-quad1,openers1-find-rank,openers1-find-quad-freq,openers1-find-quad1-freq,openers1-find-rank-freq,openers1-find-quad-tie,openers1-find-quad1-tie,openers1-find-rank-tie \
  --out docs/trouvabilite_bench_freq.json                      # ~55 min
```
Rapports joints : [trouvabilite_bench.json](trouvabilite_bench.json) (stride
1/3, live), [trouvabilite_bench_etendu.json](trouvabilite_bench_etendu.json)
(stride 1, ouvreurs précalculés, détail par partie pour les tests appariés) et
[trouvabilite_bench_freq.json](trouvabilite_bench_freq.json) (idem + les 6
variantes fréquence).
