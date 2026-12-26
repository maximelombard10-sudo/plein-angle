# Installation et déploiement

## Prérequis

- Node.js **≥ 20.19** (testé : 22.23) et npm (testé : 10.9).
- Pour les tests de bout en bout : Chromium via Playwright (`npx playwright install --with-deps chromium`).

## Depuis l'archive ZIP

```bash
sha256sum -c plein-angle-v1.0.0-2026-12-08.zip.sha256   # facultatif : vérifie l'intégrité
unzip plein-angle-v1.0.0-2026-12-08.zip
cd plein-angle-v1.0.0-2026-12-08
npm ci
npm run build
npm run preview      # http://localhost:4173
```

L'archive contient aussi `dist/` déjà construit : pour déployer sans Node.js, copiez simplement le contenu de `dist/` sur un hébergement statique.

## Hébergement public (statique, HTTPS obligatoire)

Le site ne nécessite aucun serveur applicatif. Il fonctionne à la racine d'un domaine comme dans un sous-dossier (base relative).

### GitHub Pages (recommandé, gratuit)

1. Créer un dépôt GitHub et y pousser le projet (branche `main`).
2. Dépôt › Settings › Pages › Source : **GitHub Actions**.
3. Le workflow `.github/workflows/deploy-pages.yml` teste, construit et publie à chaque `push`. Adresse : `https://COMPTE.github.io/DEPOT/`.
4. Le workflow `.github/workflows/ci.yml` exécute toutes les vérifications (types, unitaires, build, e2e).

### Netlify / Cloudflare Pages

Commande de build : `npm run build` ; dossier publié : `dist`. Le fichier `public/_headers` ajoute les en-têtes de sécurité.

### Serveur web classique (Nginx, Apache…)

Copier `dist/` dans la racine web. Ajouter de préférence les en-têtes de `public/_headers` et `Content-Security-Policy: frame-ancestors 'none'`.

## Après déploiement

1. Ouvrir l'adresse publique en **navigation privée** : la page doit être utilisable immédiatement, sans connexion.
2. Lancer le test sur services réels contre l'adresse publique :
   ```bash
   BASE_URL=https://COMPTE.github.io/DEPOT/ RESEAU_REEL=1 npx playwright test reel --project=ordinateur --trace off
   ```
3. (Facultatif) OneDrive : voir [ONEDRIVE.md](ONEDRIVE.md), puis modifier `dist/config.json` (ou `public/config.json` avant build).

## Mise à jour sans perte de données

Les données restent dans le navigateur de chaque utilisateur (clé `plein-angle:db`) et, le cas échéant, sur son OneDrive. Déployer une nouvelle version ne les touche pas ; si le format change, la migration est automatique et précédée d'une sauvegarde (voir [DONNEES.md](DONNEES.md)). **Conserver le même domaine et le même chemin** : le stockage du navigateur est lié à l'origine du site.

## Coûts, quotas et limites

| Service | Coût | Quota / limite | Risque | Alternative |
|---|---|---|---|---|
| Hébergement GitHub Pages | 0 € | 100 Go de bande passante/mois (indicatif) | faible | Netlify, Cloudflare Pages |
| Valhalla FOSSGIS | 0 € | **1 requête/s**, sans garantie de disponibilité, service bénévole ; les conditions recommandent de ne pas coder l'URL en dur | **moyen** : une forte audience dépasserait la tolérance du service | auto-héberger Valhalla (Docker `ghcr.io/valhalla/valhalla`, extrait OSM Geofabrik), puis changer `routingUrl` |
| Photon komoot | 0 € | usage raisonnable, limitation ou blocage possible | moyen — **atténué** : bascule automatique sur Nominatim (recherche sur Entrée) | auto-héberger Photon |
| Nominatim OSMF (secours) | 0 € | 1 req/s, autocomplétion interdite ([politique](https://operations.osmfoundation.org/policies/nominatim/)) | faible (usage de secours seulement) | `geocoderFallbackUrl: ""` pour le désactiver |
| OpenFreeMap | 0 € | pas de limite annoncée, sans garantie | faible | auto-héberger (projet libre) ou autre style MapLibre |
| Microsoft Graph / Entra | 0 € | limites de débit Graph standard | faible | — |

Sources : [conditions FOSSGIS](https://fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen), [wiki Photon](https://github.com/komoot/photon/wiki), [OpenFreeMap](https://openfreemap.org).

Une boucle consomme jusqu'à 12 requêtes de routage (≈ 13 s), un itinéraire 1 à 6. Pour un usage public important, l'auto-hébergement de Valhalla est **nécessaire** : changer `routingUrl` dans `config.json` **et** la directive `connect-src` de `index.html`.

## Régénérer la base initiale et le banc d'essai

```bash
npm run seed    # recalcule public/data/base-initiale.json sur le moteur réel
npm run bench   # écrit tests/bench/resultats.md
```
(Derrière un proxy d'entreprise, `NODE_USE_ENV_PROXY=1` est déjà positionné par ces scripts.)

## Créer l'archive de livraison

```bash
npm run package   # → release/plein-angle-v<version>-<date>.zip + .sha256
```
