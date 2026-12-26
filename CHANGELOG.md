# Journal des modifications

Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/), versions [SemVer](https://semver.org/lang/fr/).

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
