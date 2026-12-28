# Rapport de tests — Plein Angle 1.0.1 (2026-12-26)

Version publique : **https://maximelombard10-sudo.github.io/plein-angle/** (GitHub Pages, déployée automatiquement à chaque modification de `main`).

Environnement : Linux, Node.js 22, Chromium (Playwright 1.63), moteur Valhalla FOSSGIS réel pour les bancs d'essai.

## 1. Tests exécutés

| Suite | Commande | Résultat |
|---|---|---|
| Typage strict | `npm run typecheck` | ✅ 0 erreur |
| Unitaires (9 fichiers) | `npm test` | ✅ **90/90** |
| Construction | `npm run build` | ✅ |
| Bout en bout, services simulés, 3 formats (ordinateur 1366×860, tablette iPad Mini, smartphone Pixel 7) | `npm run test:e2e` | ✅ **28 réussis**, 5 ignorés volontairement (2 tests clavier hors tactile, 3 tests réseau réel désactivés par défaut) |
| Bout en bout sur services réels (Valhalla, Photon, OpenFreeMap) | `RESEAU_REEL=1 npx playwright test reel --project=ordinateur` | ✅ 1/1 (18,6 s) |
| Banc d'essai qualité d'itinéraire (moteur réel) | `npm run bench` | ✅ 11/11, tableau ci-dessous |
| Dépendances | `npm audit` | ✅ 0 vulnérabilité |
| Extraction neuve de l'archive | voir §5 | ✅ |
| **Site public**, services réels, 3 formats d'écran | `BASE_URL=https://maximelombard10-sudo.github.io/plein-angle/ RESEAU_REEL=1 npx playwright test reel` | ✅ **3/3** (2026-12-26) ; Photon injoignable ce jour-là depuis l'environnement de test → recherche faite par le secours Nominatim |
| Contrôles GitHub Actions (typage, unitaires, build, e2e) | workflow `ci.yml` | ✅ |

Répartition unitaires : géocodage avec secours 6, géométrie 15, planificateur 17, client Valhalla 7, schéma/JSON Schema 12, stockage/import/export 11, synchronisation 11, adaptateur OneDrive 5, sécurité 6.

## 2. Banc d'essai sur moteur réel (`tests/bench/resultats.md`)

| Type | Lieu | Profil | Demandé | km | min | Sinuosité | Répété | Voie rapide km | Non revêtu km | Requêtes | s |
|---|---|---|---|---|---|---|---|---|---|---|---|
| boucle | Annecy | sinueux | 120 km | 131,1 | 192 | 89 | 0 % | 1,8 | 0 | 12 | 12,4 |
| boucle | Annecy | compromis | 120 km | 127,8 | 179 | 81 | 0,41 % ⚠ | 5,5 | 0 | 12 | 12,9 |
| boucle | Annecy | rapide | 120 km | 107,0 | 122 | 51 | 0 % | 41,1 | 0,01 | 12 | 12,9 |
| boucle | Clermont-Fd | sinueux | 150 km | 150,8 | 231 | 64 | 0 % (240 m tronc commun au départ, signalé) | 0 | 0 | 12 | 13,0 |
| boucle | Brest | sinueux | 80 km | 75,6 | 120 | 54 | 0 % | 0 | 0 | 12 | 12,8 |
| boucle | Paris | compromis | 100 km | 105,4 | 142 | 24 | 0,32 % ⚠ | 77,9 | 0 | 12 | 13,1 |
| boucle | Millau | sinueux | 60 km | 56,8 | 84 | 87 | 3,45 % ⚠ | 0 | 0 | 12 | 12,8 |
| itinéraire | Annecy→Grenoble | sinueux | — | 115,3 | 167 | 73 | 0 | 0 | 0 | 5 | 5,5 |
| itinéraire | Annecy→Grenoble | compromis | — | 109,7 | 119 | 52 | 0 | 51,8 | 0 | 4 | 4,1 |
| itinéraire | Annecy→Grenoble | rapide | — | 107,4 | 84 | 12 | 0 | 100,6 | 0 | 1 | 1,0 |

Lecture :
- Écart à l'objectif : −6 % à +9 % (tolérance affichée ±15 % ; au-delà, avertissement).
- Profils réellement distincts : A→B 167 / 119 / 84 min, sinuosité 73 / 52 / 12.
- Portions répétées : nulles sur 4 boucles sur 7. Les autres sont **toujours signalées** (⚠) et surlignées en jaune ; Millau (vallée encaissée, peu de routes) reste à 3,45 %.

## 3. Tableau de validation

| Critère | Statut | Preuve |
|---|---|---|
| Accès public | ✅ | URL publique ci-dessus, testée sans compte sur services réels |
| Profils routiers | ✅ | e2e « profils » (paramètres `use_highways` 0 / 0,4 / 1) + banc |
| Boucles | ✅ avec limites signalées | banc §2, e2e réel |
| Itinéraires | ✅ | banc §2, e2e réel, unitaires planificateur |
| Interface | ✅ | e2e 3 formats, ergonomie (pas de défilement horizontal, cibles ≥ 44 px), clavier |
| Données JSON | ✅ | unitaires schéma/migrations/stockage, e2e export/réimport sans perte |
| OneDrive | ⚠ logique vérifiée, connexion réelle **non vérifiée** | unitaires avec OneDrive simulé ; aucun identifiant d'application Microsoft disponible |
| Conflits | ⚠ idem | tests à deux appareils simulés : aucun écrasement, choix explicite |
| Interruption réseau | ✅ | e2e « coupure réseau », unitaires reprise avec temporisation |
| Sécurité | ✅ | e2e import malveillant/XSS, unitaires (recherche de secrets, absence d'`innerHTML`, CSP, config), `npm audit` |
| Déploiement depuis extraction neuve | ✅ | §5 |

## 4. Journal des anomalies

| ID | Gravité | Reproduction | Attendu | Observé | Correction |
|---|---|---|---|---|---|
| BUG-01 | Majeure | Boucle sinueuse autour de Millau | Routes goudronnées | Points générés accrochés à des pistes ; jusqu'à 7 km non revêtus, `exclude_unpaved` sans effet | `search_filter.min_road_class: tertiary` sur les points générés : 1,84 km → 0 km non revêtu |
| BUG-02 | Majeure | Boucles Annecy et Millau | Aucune portion répétée | 9,6 % et 9 % répétés | Suppression des points en cul-de-sac + exclusions ciblées cumulées + affinage sur tout le classement |
| BUG-03 | Mineure | Comparer sinuosité Sinueux / Rapide | Valeurs différenciées | ≈ 95 partout | Recalibrage de l'indice (seuils 40° / 60°) |
| BUG-04 | Majeure | Annecy→Grenoble Compromis | Différent de Sinueux | Tracé identique | `use_highways` 0,4 + candidat de référence rapide |
| BUG-05 | Mineure | Boucle Clermont | Seul le tronc commun au départ toléré | 3,5 km répétés classés « départ » | Classement point par point |
| BUG-06 | Bloquante | Ouvrir la page construite | Carte affichée | « Worker failed to load » | `setWorkerUrl` avec import `?url` |
| BUG-07 | Bloquante | Ouvrir la page | Carte visible | Hauteur 0 (CSS MapLibre) | Correction de spécificité CSS |
| BUG-08 | Mineure | Champ Départ rempli, écran étroit | Bouton d'effacement visible | Débordement | Champ flexible, boutons 40 px |
| BUG-09 | Majeure | Mode Itinéraire après une boucle | Trajet direct | Objectif 120 km conservé → détours non demandés | Objectif lié au mode (trouvé par e2e) |
| BUG-10 | Mineure | Statistiques d'une boucle | Statistiques calculées | Échec `edge_walk` sur boucle | `walk_or_snap` |
| BUG-11 | Majeure (UX) | Calcul sur smartphone | Résultat visible | Résultat hors écran, panneau replié tronqué | État « mi-hauteur », défilement vers le résultat, ligne de résumé |

| BUG-13 | Majeure | Photon refuse la connexion (constaté le 2026-12-26) | Recherche d'adresse possible | « Recherche d'adresse indisponible », aucun moyen de saisir un départ autrement que par la carte | Secours Nominatim sur Entrée (politique OSMF respectée) ; tests unitaires + e2e « Photon en panne » |
| BUG-14 | Mineure (outillage) | `BASE_URL=… npx playwright test reel` | Test du site déployé | Variable ignorée : test lancé contre localhost | `playwright.config.ts` lit `BASE_URL` et ne démarre pas de serveur local |

Aucune anomalie connue ouverte.

## 5. Extraction neuve

Archive `plein-angle-v1.0.0-2026-12-08.zip` (somme SHA-256 vérifiée) décompressée dans un dossier vide :

| Étape | Résultat |
|---|---|
| `npm ci` | ✅ 0 vulnérabilité |
| `npm run typecheck` | ✅ code de sortie 0 |
| `npm test` | ✅ 84/84 |
| `npm run build` | ✅ |
| `npm run preview` + requêtes HTTP (`/`, `/config.json`, `/data/base-initiale.json`) | ✅ 200 |
| `npx playwright test --project=ordinateur` | ✅ 9 réussis, 1 ignoré (réseau réel) |

Contrôle de secrets de l'archive (clés privées, `client_secret`, jetons JWT, `refresh_token`) : aucun trouvé ; efficacité du contrôle vérifiée sur un faux jeton injecté.

## 6. Risques, limites et points restant à vérifier

1. **Dépendance à des services gratuits** : si Photon est indisponible, les suggestions pendant la frappe disparaissent (recherche sur Entrée seulement) ; vérification sur un vrai iPhone/Safari non faite par l'outillage (émulation Chromium).
2. **OneDrive réel non testé** : nécessite l'enregistrement d'une application Microsoft (gratuit, ≈ 10 min, voir docs/ONEDRIVE.md) puis le scénario manuel décrit.
3. **Services gratuits tiers** (Valhalla FOSSGIS 1 req/s, Photon) : aucune garantie de disponibilité ; une audience importante impose l'auto-hébergement (docs/DEPLOIEMENT.md).
4. Boucles en zone peu maillée (vallées, presqu'îles) : portions répétées possibles, toujours signalées.
5. Les durées sont des estimations du moteur, non des temps réels de conduite moto.
6. Tests réalisés sur Chromium uniquement (Safari / Firefox non testés automatiquement).

## Annexe — anomalie de l'outillage

| ID | Gravité | Reproduction | Attendu | Observé | Correction |
|---|---|---|---|---|---|
| BUG-12 | Majeure (sécurité livraison) | `npm run package` | Recherche de secrets effective | `--` placé avant `--exclude-dir` : option lue comme fichier, contrôle inopérant | Options réordonnées, motifs élargis (JWT, refresh_token), test par injection d'un faux jeton |

## Complément — version 1.0.2 (26 décembre 2026)

La version 1.0.1 ci-dessus correspond au précédent déploiement. Résultats effectivement obtenus sur la copie Git de 1.0.2 :

| Vérification | Résultat |
|---|---|
| Installation des dépendances et types Node explicites ; typage strict | Réussie |
| Tests unitaires (9 fichiers) | 97/97 |
| Construction Vite de production | Réussie |
| Scénarios de navigateur, services simulés, ordinateur/tablette/smartphone | 34 réussis, 5 ignorés (clavier hors écran concerné, réseaux réels opt-in) |
| Icônes, manifeste et chemins relatifs (3 formats d'écran) | 3/3 |
| Banc réel Valhalla : boucle sinueuse de 120 min à Strasbourg | 75,6 km ; 125,1 min (+4,2 %) ; 0 % répété hors tolérance de départ ; indice de sinuosité 64/100 ; 12 requêtes ; 15,0 s ; aucun avertissement |

Chromium local 158 (Playwright, exécutable de remplacement : le téléchargement du navigateur Playwright standard était bloqué). Les scénarios réels ci-dessus pour la version 1.0.1 sont historiques. Le banc Strasbourg 1.0.2 a utilisé le véritable moteur FOSSGIS et le test navigateur utilise des réponses enregistrées. Safari sur iPhone physique, OneDrive réel et déploiement de cette nouvelle version ne sont pas attestés par les tests locaux.

Corrections vérifiées : durée route réelle plutôt que distance initiale, arrêt sur panne globale au lieu de multiplier les requêtes, annulation des demandes obsolètes et de l'attente de reprise, délai de réception du corps JSON, invalidation des anciennes adresses et contrôle du débit des demandes Nominatim. Une panne simulée du moteur interrompt l'exploration dès la première demande épuisée ; une variante déjà reçue reste disponible avec avertissement. Les icônes sont rendues en 180, 192 et 512 px, PNG opaques, avec un SVG source et un manifeste conservant le sous-chemin GitHub Pages.

## Version candidate 1.0.3 — refonte de l'interface et intégration du correctif GPS (26 décembre 2026)

- Conservation du nouveau correctif « Ma position » de main (aeeb7c4), avec deuxième essai de localisation et aide iPhone.
- Nouvelle identité graphique, logo intégré, panneau et profils restylés, chiffres du parcours mis en valeur, calcul accessible en permanence dans le panneau, carte cadrée selon la place réellement disponible (sans doubler la marge du panneau desktop).
- Le build final et le typage strict passent, 97/97 tests unitaires.
- 43 scénarios Playwright de l'application réussis et 5 ignorés volontairement (clavier hors écran concerné, réseaux réels opt-in). Trois captures de planification et trois captures de résultat réalisées via trois scénarios visuels supplémentaires, réussis. Total de la session finale : 46 réussis, 5 ignorés. Les captures utilisent le fond cartographique et le routage simulés ; la connectivité réelle au moteur est attestée par le banc Strasbourg ci-dessus, pas par ces captures.
- Test dédié : bouton de calcul visible dans les trois formats, masqué dans Mes sorties et Données, réapparaît à la planification. Test GPS autorisé/refusé réussi sur trois formats. Test des icônes iOS/Android et du manifeste réussi sur trois formats.
- Aucun déploiement public de 1.0.3 au moment de ce rapport. CI distante et vérification de l'URL publique après déploiement à contrôler avant de déclarer la mise en ligne.


## Version candidate 1.1.0 — Plein Angle 3D (27 décembre 2026)

- Reprise exacte du main 46119019439335c109d71d8d9853f84a22ead034 (version publiée 1.0.3). Code métier et stockage inchangés.
- TypeScript strict, build de production, 97/97 tests unitaires réussis.
- Session locale avant les derniers ajustements visuels : 46 tests navigateur réussis et 5 ignorés (clavier hors écran concerné, réseaux réels opt-in).
- Nouveau test 2D/3D : chargement du DEM simulé, persistance du choix, maintien du résultat et absence de nouveau calcul lors de la bascule. Les autres scénarios utilisent la vue 2D pour éviter le coût du rendu logiciel.
- Test de bout en bout avec services réels, navigateur mobile en émulation iPhone (sur build local avant les derniers ajustements visuels) : Annecy, boucle Sinueux, cible 120 min ; 63 km et 1 h 59, indice 93/100. 13 réponses moteur HTTP 200 (12 variantes et contrôle de surface), 34 réponses cartographiques HTTP 200, 19 réponses Mapterhorn HTTP 200, aucune erreur JavaScript. Le trajet signale 1,3 km de répétition, 1,6 km partagé près du départ et environ 1,2 km de revêtement non goudronné selon les données disponibles ; ce ne sont pas des garanties de circulation.
- La cartographie et le relief utilisent un fournisseur public sans clé, [Mapterhorn](https://mapterhorn.com/data-access/). Licence et sources [détaillées](https://mapterhorn.com/attribution/), attribution présente sur la carte ; aucune donnée d'altitude inventée. Le relief est un affichage complémentaire, pas une modification du calcul de route.
- Les tests navigateur sont réalisés sous Chromium ou émulation mobile ; iPhone Safari physique et vrai OneDrive non testés. Ne pas annoncer la publication tant que GitHub Actions et le site public ne sont pas vérifiés.
