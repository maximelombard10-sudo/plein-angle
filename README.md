# Plein Angle — itinéraires et boucles moto

Application web de planification de sorties moto : boucles et itinéraires optimisés pour le plaisir de conduite, utilisable **sans compte, sans clé API, sans installation**.

Version **1.1.0** — 28 décembre 2026.

## Fonctionnalités

| Fonction | État | Preuve |
|---|---|---|
| Itinéraire A → B avec étapes facultatives, retour au départ possible | Opérationnel | tests e2e + banc réel |
| Boucle autour d'un départ, à la distance **ou** à la durée souhaitée, direction privilégiée | Opérationnel | banc réel (7 boucles, 5 régions) |
| 3 profils réellement distincts : Sinueux / Compromis / Rapide | Opérationnel | Annecy → Grenoble : 2 h 47 / 1 h 59 / 1 h 24, sinuosité 73 / 52 / 12 |
| Détection des tronçons répétés (même sens et sens inverse), réparation automatique, signalement des exceptions | Opérationnel | tests unitaires + banc réel |
| Restrictions de circulation moto, routes interdites, pistes non revêtues | Délégué au moteur Valhalla (profil `motorcycle`) + contrôle a posteriori du revêtement | voir limites |
| Vue 3D : perspective, données de relief réelles, ombrage topographique, retour 2D et préférence locale | Opérationnel | test navigateur et données DEM réelles |
| Carte interactive : ajout, déplacement (glisser), suppression, réordonnancement des étapes, recalcul automatique | Opérationnel | tests e2e |
| Sorties : enregistrer, modifier, renommer, dupliquer, supprimer (avec annulation), consulter | Opérationnel | tests e2e |
| Export GPX (GPS moto) | Opérationnel | test unitaire |
| Base JSON versionnée, schéma formel, import / export, migrations, sauvegardes automatiques | Opérationnel | tests unitaires + e2e |
| Synchronisation OneDrive facultative (multi-appareils, conflits explicites, reprise réseau) | Code complet et testé avec un OneDrive simulé ; **nécessite un identifiant d'application Microsoft** (non fourni) | voir [docs/ONEDRIVE.md](docs/ONEDRIVE.md) |
| Ordinateur, tablette, smartphone ; clavier ; lecteurs d'écran | Opérationnel | tests e2e sur 3 formats |

## Relief et navigation

La carte s’affiche en perspective 3D ; le relief réel se charge à partir du zoom 7, pour limiter les ressources au démarrage. Utilisez **2D / 3D** à droite pour revenir à une carte à plat ou afficher le relief : le choix est conservé sur cet appareil, sans modifier la sortie. Les données de relief sont fournies par [Mapterhorn](https://mapterhorn.com/attribution), avec une source DEM séparée de l’ombrage à résolution plus basse. Le calcul reste indépendant du relief et de la présentation ; en cas de problème de relief, choisir 2D. Le fond vectoriel reste [OpenFreeMap](https://openfreemap.org/). Les informations cartographiques sont indicatives ; vérifier les panneaux et conditions réelles.

## Sur mobile

Ouvrir [Plein Angle](https://maximelombard10-sudo.github.io/plein-angle/) dans Safari (iPhone) ou Chrome (Android). Sur iPhone : Partager → Ajouter à l’écran d’accueil. Sur Android : menu → Ajouter à l’écran d’accueil ou Installer l’application si proposé. Icône dédiée et affichage autonome ; le calcul et la carte nécessitent une connexion internet.

## Démarrage rapide

Prérequis : **Node.js ≥ 20.19** (testé avec 22.23) et npm.

```bash
npm ci            # installe les dépendances verrouillées (package-lock.json)
npm run dev       # serveur de développement : http://localhost:5173
```

Build de production (site statique dans `dist/`) :

```bash
npm run build
npm run preview   # http://localhost:4173
```

Le dossier `dist/` (également fourni dans l'archive) peut être déposé tel quel sur n'importe quel hébergement statique HTTPS. Voir [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md).

## Tests

```bash
npm run typecheck   # TypeScript strict
npm test            # 97 tests unitaires (Vitest)
npm run test:e2e    # 16 scénarios × 3 formats d'écran (selon appareil) (Playwright, services simulés)
npm run check       # tout ce qui précède
npm run bench       # banc d'essai sur le moteur RÉEL (réseau requis, ~2 min)
RESEAU_REEL=1 npx playwright test reel --project=ordinateur   # parcours complet sur les services réels
```

Résultats détaillés et anomalies corrigées : [RAPPORT_TESTS.md](RAPPORT_TESTS.md).

## Services externes (gratuits, sans clé)

| Service | Usage | Conditions |
|---|---|---|
| [Valhalla — FOSSGIS](https://valhalla1.openstreetmap.de) | calcul d'itinéraires (profil moto) | 1 requête/s max, sans garantie de disponibilité ([conditions FOSSGIS](https://fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen)) |
| [Photon — komoot](https://photon.komoot.io) | recherche d'adresses | usage raisonnable, limitable sans préavis ([wiki](https://github.com/komoot/photon/wiki)) |
| [Nominatim — OSMF](https://nominatim.openstreetmap.org) | secours si Photon est indisponible (recherche sur Entrée) | 1 req/s, pas d'autocomplétion ([politique](https://operations.osmfoundation.org/policies/nominatim/)) |
| [OpenFreeMap](https://openfreemap.org) | fond de carte vectoriel sombre | gratuit, sans limite ni clé annoncées |
| Microsoft Graph (facultatif) | synchronisation OneDrive | gratuit, compte Microsoft de l'utilisateur |

Coûts, quotas et alternatives auto-hébergées : [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md#coûts-quotas-et-limites).

## Documentation

- [Guide utilisateur](docs/GUIDE_UTILISATEUR.md)
- [Architecture technique et sécurité](docs/ARCHITECTURE.md)
- [Algorithmes de routage et de boucles](docs/ALGORITHMES.md)
- [Données JSON : schéma, versions, import/export](docs/DONNEES.md)
- [Synchronisation OneDrive](docs/ONEDRIVE.md)
- [Installation et déploiement](docs/DEPLOIEMENT.md)
- [Journal des versions](CHANGELOG.md) · [Rapport de tests](RAPPORT_TESTS.md)

## Arborescence

```
src/core/        algorithmes purs (géométrie, sinuosité, répétitions, planificateur, profils)
src/services/    clients Valhalla, Photon et Nominatim (secours)
src/data/        schéma, validation, migrations, stockage local, import/export, GPX
src/sync/        moteur de synchronisation, OneDrive (Graph + MSAL), orchestration
src/ui/          carte, composants d'interface
src/app.ts       contrôleur de l'interface ; src/main.ts point d'entrée
public/          config.json (sans secret), base initiale, icônes
schema/          schéma JSON formel (draft 2020-12)
tests/           unit/ (Vitest), e2e/ (Playwright), bench/ (moteur réel), fixtures/
docs/            documentation technique et utilisateur
```

## Licences

Code de l'application : licence à définir par le propriétaire du projet (`UNLICENSED` par défaut). Dépendances : MapLibre GL JS (BSD-3-Clause), MSAL.js (MIT), police Barlow Semi Condensed (SIL OFL 1.1). Données cartographiques © contributeurs [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL).

> Les itinéraires sont indicatifs. Respectez toujours la signalisation et le code de la route.
