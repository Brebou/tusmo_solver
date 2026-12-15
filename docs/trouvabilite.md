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

Rejouer : `node tools/benchmark_find.mjs --solutions data/tirages_collectes.txt
--stride 3 --algos openers1-eatt,quad-proba,find-rank,find-quad,find-quad1
--out docs/trouvabilite_bench.json` (rapport complet joint :
[trouvabilite_bench.json](trouvabilite_bench.json)).
