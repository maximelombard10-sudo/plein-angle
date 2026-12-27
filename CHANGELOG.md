# Journal des modifications

Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/), versions [SemVer](https://semver.org/lang/fr/).

## [1.1.0] — 2026-12-28

### Ajouté
- Carte en perspective 3D réelle : terrain Mapterhorn (échelle d'altitude 1:1), ombrage, palette topographique, geste de rotation et bouton 2D/3D mémorisé.
- Terrain chargé à partir du zoom 7 seulement ; sources retirées en vue 2D. Aucun compte ou clé API supplémentaire.
- Cockpit épuré, panneau flottant, profils plus compacts, options secondaires repliables, actions de résultat immédiatement accessibles.

### Préservé
- Calcul et qualité des itinéraires, trois modes, GPS, stockage local, format de données, icône iOS/Android, GPX/JSON et OneDrive facultatif.
- Le mode 2D ne recalcule pas l'itinéraire, et le mode 3D est une aide visuelle, pas une nouvelle donnée de routage.

## [1.0.3] — 2026-12-26

### Ajouté
- Interface responsive graphite, orange et signalétique de tableau de bord : navigation, profils, résultats et carte plus lisibles ; bouton de calcul toujours visible dans le panneau.
- Nouvelle icône route sinueuse en graphite et orange, favicon vectoriel, PNG 180/192/512 et métadonnées d’écran d’accueil iOS/Android. Test des chemins et dimensions.

### Corrigé
- Boucles à durée cible : classement et affinage utilisent la durée réelle du moteur, et non la distance théorique du profil.
- Annulation des calculs et des contrôles de revêtement obsolètes lors d'un changement de critères ou de sortie ; aucun résultat ancien ne doit écraser le nouveau.
- Une adresse modifiée invalide l'ancienne sélection et les suggestions périmées.
- La réception du corps de réponse et les attentes de nouvelle tentative respectent l'annulation ; le calcul s'arrête sur panne globale après les tentatives du client, en affichant la meilleure variante disponible.
- Géocodage borné à 8 s par appel et file d'attente Nominatim strictement séquentielle.
- Dépendances de typage Node explicites pour le build neuf et GitHub Actions.

### Tests
- Sept tests unitaires supplémentaires et deux scénarios de navigateur sur trois formats d'écran.
- Banc optionnel sur une durée de 120 min à Strasbourg.

## [1.0.2] — 2026-12-26

### Corrigé
- « Ma position » : si la mesure précise échoue (délai, signal GPS faible à l'intérieur), nouvel essai automatique en précision normale.
- Refus d'accès à la position : l'aide indique le réglage exact à modifier (sur iPhone : Réglages › Confidentialité et sécurité › Service de localisation › Sites Safari).
- Test de bout en bout « ma position » (autorisée / refusée) sur les 3 formats d'écran.

## [1.0.1] — 2026-12-26

### Ajouté
- Recherche d'adresse de secours (Nominatim) quand Photon est indisponible : déclenchée par la touche Entrée, 1 requête/s, sans autocomplétion (politique d'usage OSMF). Photon est réessayé après 5 minutes.
- Tests : 6 tests unitaires du géocodage, 1 test de bout en bout « Photon en panne » (×3 formats d'écran).

### Corrigé
- `BASE_URL` est désormais pris en compte par la configuration Playwright (test d'un site déployé), comme annoncé dans la documentation.
- Le test sur réseau réel bascule sur le secours si Photon ne répond pas.

## [1.0.0] — 2026-12-08

### Ajouté
- Boucles moto (départ, distance ou durée, direction, variantes) : génération polygonale, affinage itératif, exclusion ciblée des portions répétées.
- Itinéraires A→B, aller-retour, étapes intermédiaires (ajout, déplacement par glisser, suppression, réordonnancement), objectif facultatif.
- Trois profils distincts : Sinueux, Compromis, Rapide (moteur Valhalla, profil `motorcycle`).
- Indice de sinuosité, détection des portions répétées (affichées en jaune), avertissements systématiques (objectif, péage, bac, voie rapide, non revêtu, restrictions).
- Carte interactive MapLibre (fond OpenFreeMap sombre), géocodage Photon avec autocomplétion accessible.
- Sorties enregistrées : enregistrer, renommer, dupliquer, supprimer (avec annulation), export GPX.
- Base JSON versionnée (schéma v1, JSON Schema 2020-12), migrations, sauvegardes automatiques, import fusion/remplacement sécurisé, export.
- Synchronisation OneDrive facultative (dossier d'application, fusion à trois voies, conflits explicites, reprise réseau).
- Interface sombre responsive (ordinateur, tablette, mobile avec panneau coulissant), clavier, lecteurs d'écran.
- Tests unitaires, de bout en bout (3 formats d'écran), banc d'essai sur moteur réel ; CI et déploiement GitHub Pages ; archive de livraison.
