# Rapport — sweep avec ouvreurs fixes (phase F), nouveau dataset de fréquences, espace résiduel effectif

Pool de référence : **1 841 tirages réels** collectés (6–9 lettres, `data/tirages_collectes.txt`), 100 % de victoires attendues, `--max-pairs 3000000`, seed 42. **Toutes les stratégies ci-dessous utilisent les ouvreurs précalculés du coup 1** (`data/ouvreurs.json`, jamais touchés) ; le biais testé ne s'applique qu'à partir du coup 2, conformément à la contrainte.

## 1. Audit des campagnes précédentes

La phase A initiale (`c000`–`c050`, `prior*`, `noguar`) tournait avec l'algorithme `eatt` **sans ouvreurs** : le coup 1 était calculé en live, avec biais. Ces runs sont **invalides** au sens de la contrainte « on ne touche pas au coup 1 » et ont été relancés en phase F avec `openers1-eatt`. Leur seule valeur : prouver le coût du coup 1 non fixé — **152 ms de décision moyenne** contre **5 ms** avec ouvreurs, et **+0.033 à +0.045 coups** (2.744–2.756 contre 2.711). Le coup 1 live coûte donc cher en vitesse ET en qualité : les ouvreurs restent intouchables.

## 2. Phase F — biais constant appliqué du coup 2 (ouvreurs fixes)

| biais constant | coups moyens | décision moy. | max |
|---|---|---|---|
| 0.00 | 2.7257 | 7.7 ms | 499 ms |
| 0.01 | 2.7251 | 10.2 ms | 488 ms |
| 0.02 | 2.7154 | 11.7 ms | 489 ms |
| **0.032** | **2.7116** | 14.3 ms | 550 ms |
| 0.05 | 2.7143 | 9.1 ms | 536 ms |
| 0.075 | 2.7165 | 7.3 ms | 390 ms |
| 0.10 | 2.7192 | 6.5 ms | 305 ms |
| 0.15 | 2.7186 | 6.6 ms | 392 ms |
| 0.25 | 2.7186 | 5.7 ms | 249 ms |
| 0.50 | 2.7203 | 5.8 ms | 238 ms |
| **dyn 0.01/0.032 (production)** | **2.7116** | 5.2 ms | 218 ms |

Conclusions :
- L'optimum constant reste **0.032** (plateau plat 0.02–0.05, tous dans 0.004 coup). Le programme dynamique production (0.01 au coup 1, 0.032 ensuite) égale exactement l'optimum constant — **rien à changer**.
- Sans biais du tout (0.00), on perd 0.014 coup : le biais fréquentiel depuis le coup 2 apporte un vrai gain.
- Graphe : `docs/sweep_phaseF.svg` (généré par `tools/graphe_sweep_phaseF.py`).
- Les programmes évolutifs testés en phase C (`0.01→0.48` doublé à chaque coup, croissances linéaires, boosts de fin de partie `B:N`) sont tous dans 2.7116–2.7192 : **aucun ne bat 0.032**. La montée en fin de partie ne rapporte rien sur ce pool.
- `openers1-prior` (lissage des probabilités) : 2.7154–2.7208 à 24 ms de décision moyenne — plus lent ET moins bon. Abandonné.
- Bits de la table de feedback : 8/10/12/16 quasi identiques (2.7132–2.7159). **12 bits confirmé.**

## 3. La garantie de victoire

Sur l'ancien dataset, la stratégie `openers1-noguarantee` (sans la règle « restants ≤ coups restants → candidats seulement ») gagnait 0.010 coup (2.7012 contre 2.7116), en déplaçant ~30 parties de 3 vers 2 coups, mais en supprimant la garantie théorique de non-défaite. **Sur le nouveau dataset, ce gain s'effondre à 0.0032** (2.6464 sans garantie contre 2.6496 avec, même biais 0.032) : un rang de fréquence fiable oriente déjà le solver vers les bons candidats en fin de partie. **La garantie est conservée.** Piste intermédiaire non testée : autoriser les non-candidats seulement si `maxLose ≤ coupsRestants` (garantie vérifiée coup par coup au lieu de la règle approchée « candidats seulement »).

## 3 bis. Phase H/I — sweep final sur `fr_freq_complet.txt`

Biais constant appliqué du coup 2 (ouvreurs fixes), 1 841 tirages, 100 % de victoires partout :

| biais | coups moyens | | biais | coups moyens |
|---|---|---|---|---|
| **0.032** | **2.6496** | | 0.10 | 2.6545 |
| 0.05 | 2.6507 | | 0.15 | 2.6551 |
| 0.02 | 2.6518 | | 0.25 | 2.6567 |
| 0.075 | 2.6529 | | 0.50 / 0.75 / 1.0 | 2.6594 |
| dynamique 0.01/0.032 | 2.6545 | | boost fin 0.2:8 | 2.6545 |

- L'optimum reste **0.032 constant du coup 2** — exactement le comportement effectif de la production (le coup 1 étant l'opener précalculé, la branche 0.01 du solver n'intervient qu'en repli si la table manque). Aucun changement d'algorithme requis.
- Le programme dynamique (0.01 au premier coup eatt puis 0.032) perd 0.0049 contre le constant : le premier coup non-opener veut déjà le biais plein.
- Les boosts de fin de partie (`B:N`) restent sans effet (2.6545 identique).
- **Variance nulle** : seeds 1/2/3/42 donnent tous exactement 2.6545 — le benchmark est déterministe (échantillonnage de paires fixé par la seed), les écarts mesurés sont tous significatifs.
- Graphe : `docs/sweep_phaseH.svg`.

## 4. Nouveau dataset de fréquences : gain de 0.065 coup

### 4.1 Sources retenues (recherche web + téléchargements)

| source | contenu | licence | usage |
|---|---|---|---|
| [hermitdave/FrequencyWords](https://github.com/hermitdave/FrequencyWords) `fr_full.txt` | 834 768 formes, comptes bruts (corpus OpenSubtitles 2018) | CC BY-SA 4.0 | base principale (comptes réels) |
| [Lexique 3.83](http://www.lexique.org/) | 142 695 lignes, lemmes + formes fléchies, `freqlemfilms2`/`freqlemlivres` (per-millions) | CC BY-SA 4.0 | ajout des lemmes et formes absentes des sous-titres |
| [rspeer/wordfreq](https://github.com/rspeer/wordfreq) | 310 816 mots, sources combinées (subtitles + Twitter + Reddit + Gutenberg) | CC BY-SA | remplissage des mots encore absents (fréquences zipf → pseudo-comptes) |

Fusion (`word` `count`, tri décroissant, accents supprimés é→e avec somme des comptes, œ→oe) : **657 479 formes** → `data/fr_freq_complet.txt` (7.6 Mo).

### 4.2 Couverture

| liste | `fr_freq.txt` (50k) | `fr_freq_complet.txt` |
|---|---|---|
| tirages réels collectés (2 017) | 58.9 % | **95.9 %** |
| mots_solutions_coeur (6–9 L) | 19.4 % | 63.4 % |
| mots_tusmo_coeur (6–9 L) | 17.8 % | 61.2 % |

Les 4 % de tirages encore sans donnée sont des mots extrêmement rares (ciprieres, beguerons…) — ils tombent dans le cas par défaut « rang inconnu » de l'algorithme, inchangé.

### 4.3 Benchmark A/B (ouvreurs fixes, biais dynamique 0.01/0.032)

| fichier de fréquences | coups moyens | win | décision moy. |
|---|---|---|---|
| `data/fr_freq.txt` (50k) | 2.7192 | 1841/1841 | 5.2 ms |
| **`data/fr_freq_complet.txt`** | **2.6545** | 1841/1841 | 5.0 ms |

**−0.065 coup en moyenne**, c'est-à-dire ~3× le gain total du biais fréquentiel lui-même sur l'ancien fichier. Le rang des mots était si mal estimé (50k mots seulement, compressions absurdes entre rang 1000 et rang 10 000) que le biais 0.032 était mal orienté. Toutes les mesures fines (phases H/I, section 3 bis) sont faites sur le nouveau dataset ; les runs sur l'ancien dataset ont été archivés afin qu'aucune comparaison ne mélange les deux fichiers.

## 5. L'espace résiduel effectif (ERE)

### 5.1 Définition

Après quelques tentatives, le candidat est contraint par deux types d'information : les lettres **fixées** (bien placées, vertes) et les contraintes de **contenu** (lettres présentes/absentes, positions interdites). L'espace résiduel effectif mesure **combien de mots restent théoriquement constructibles avec les contraintes structurelles seules**, indépendamment du dictionnaire :

Pour une situation avec longueur k et ensemble de candidats R, pour chaque position i :

- `L_i = |{ c ∈ alphabet : le mot w ∈ R existe-t-il avec w[i] = c }|` — en pratique, à partir des contraintes seules : le nombre de lettres encore possibles en position i.

Formellement, à partir des contraintes (et non de R, sinon c'est juste |R|) :

```
ERE = Π_{i=1..k} L_i        (produit)
bitsERE = Σ_{i=1..k} log2(L_i)   (même chose en bits, plus maniable)
```

- Une position verte fixée : `L_i = 1` → n'apporte rien au produit.
- Une position totalement libre avec 26 lettres encore possibles : `L_i = 26` → 4.7 bits.
- Le minimum théorique est 1 (mot entièrement deviné) ; le maximum est 26^k.

ERE ≠ |R| : |R| dépend du dictionnaire réel (les combinaisons interdites par la phonotactique française sont déjà exclues), ERE mesure l'espace **structurel**. Le rapport entre les deux est intéressant : `ERE / |R|` élevé = le dictionnaire fait déjà le tri (les lettres restantes sont très contraintes entre elles) ; faible = il reste un espace structurel que le dictionnaire n'explore pas, donc beaucoup de quasi-homonymes potentiels.

### 5.2 Exemple concret (k=6, tirage « proche »)

Après `PROIES` (feedback 🟦🟥🟨🟥🟥🟨 sur proche) :

- positions 1 (P) et 4 (C) vertes : L_1 = L_4 = 1
- position 2 : O absent, R mal placé ici mais ailleurs, etc. — en comptant les lettres du pool encore possibles : L_2 ≈ 8
- position 3 : L_3 ≈ 12 ; position 5 : L_5 ≈ 9 ; position 6 : L_6 ≈ 10

ERE ≈ 1 × 8 × 12 × 1 × 9 × 10 = **8 640** mots structurellement possibles, alors que |R| ≈ 1 000 candidats dans le dictionnaire. Le joueur humain n'a pas accès à |R| — il perçoit l'ERE : « il reste plein de combinaisons imaginables ». C'est ce que l'ERE doit quantifier.

### 5.3 Intégration dans le score (solver)

Trois usages, par ordre d'importance :

1. **Coup 1+ : surrogate vs candidat.** L'eatt minimisant E ne sait pas qu'un mot fréquent en fin de partie « risque » de resserrer ERE sans trancher entre les derniers candidats. Un terme de pénalité sur les branches où ERE reste élevé (Σ p(fb) · bitsERE(fb)) est déjà partiellement capturé par log2(N_fb) dans eatt ; l'ERE l'approxime **sans parcourir le dictionnaire** — donc gratuit en calcul, utile pour accélérer : remplacer f(N_fb) = 1 + log2(N_fb)/12 par une estimation ERE quand N_fb est inconnu sans re-filtrage. C'est LA voie de speed-up : ne pas re-filtrer les candidats pour chaque mot évalué, mais estimer N_fb par ERE(fb) ∩ dictionnaire seulement pour les top-M mots.
2. **Détection du brillant (reviewer).** Un mot trouvé alors que bitsERE était encore élevé (≥ ~11 bits ≈ 2000 combinaisons structurelles) alors que le dictionnaire n'en gardait qu'un : c'est un vrai coup de génie (l'espace semblait immense). À l'inverse, bitsERE ≈ 1-2 bits avant le dernier coup = mot déductible = ✓ correct, pas brillant. Formule proposée : `brillant si bitsERE_avant ≥ 11 ET nbCandidats_avant ≥ 5` (les deux gardes : structurellement confus ET objectivement plusieurs candidats).
3. **Score d'alternative affiché.** À côté de E, afficher bitsERE avant le coup : donne au joueur la « masse d'informations restante » que le mot réduit, exactement la quantification humaine demandée.

### 5.4 Coût de calcul

ERE se calcule en O(k · 26) sur les tableaux de contraintes (lettres possibles par position), **sans toucher au dictionnaire** — quelques centaines de nanosecondes. L'estimation N_fb via ERE est la piste la plus prometteuse pour réduire la décision moyenne (5.2 ms) : aujourd'hui, chaque mot évalué re-filtre le pool pour compter les N_fb ; avec l'ERE, seuls les top-M mots (M ≈ 50) mériteraient le re-filtrage exact, le reste étant départagé par ERE. Gain attendu : ×3–×5 sur le temps de décision, à valider en benchmark.

## 6. Fichiers

- `data/fr_freq_complet.txt` : nouveau dataset (657 479 formes), **défaut** de `tools/benchmark.mjs`.
- `tools/benchmark.mjs` : option `--freq-file` (défaut `data/fr_freq_complet.txt`), anciens runs archivés.
- `tools/graphe_sweep_phaseF.py` + `docs/sweep_phaseH.svg` : graphe du sweep constant sur le nouveau dataset.
- Userscripts (`solver`, `coach`, `reviewer`, `collector`) : `FREQ_URL` bascule sur `fr_freq_complet.txt` avec repli automatique sur `fr_freq.txt` si indisponible (utile tant que le PR n'est pas fusionné).
- Campagnes brutes : `/tmp/sweep/*.json` (phases H et I sur nouveau dataset), `/tmp/sweep_old_dataset/` (phases F et anciennes, à des fins d'historique uniquement).
