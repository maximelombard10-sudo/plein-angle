# Architecture technique

## Vue d'ensemble

Application **100 % statique** (HTML/JS/CSS) exécutée dans le navigateur. Aucun serveur applicatif, aucune base de données distante, aucun compte : toute personne disposant du lien l'utilise immédiatement. Les services externes sont appelés directement depuis le navigateur.

```
Navigateur ──► Valhalla FOSSGIS (routage moto)
          ├──► Photon (recherche d'adresses) ──secours──► Nominatim
          ├──► OpenFreeMap (tuiles et style de carte)
          └──► (facultatif) Microsoft identity + Graph (OneDrive, dossier d'application)
Stockage : localStorage du navigateur (base JSON) ; OneDrive si l'utilisateur l'active
```

## Choix techniques

| Domaine | Choix | Raison |
|---|---|---|
| Langage | TypeScript strict | typage, maintenance |
| Build | Vite 8 | standard, sortie statique, base relative (sous-dossier possible) |
| Carte | MapLibre GL JS 6 (BSD) + OpenFreeMap (style « dark ») | open source, sans clé ; CARTO exige désormais une clé |
| Routage | Valhalla, profil `motorcycle` | seul moteur public gratuit avec un profil moto natif |
| Géocodage | Photon (komoot) | autocomplétion autorisée, sans clé |
| Géocodage de secours | Nominatim (OSMF) | utilisé si Photon échoue : recherche explicite uniquement (touche Entrée) et 1 req/s, conformément à sa [politique](https://operations.osmfoundation.org/policies/nominatim/) ; Photon est réessayé après 5 min |
| Authentification | MSAL.js 5 (code + PKCE), chargé à la demande | bibliothèque officielle Microsoft, aucun secret client |
| Interface | DOM natif, sans framework | légèreté, pérennité, aucune dépendance d'interface |
| Tests | Vitest, Playwright, Ajv | unitaires, bout en bout multi-écrans, validation du schéma formel |

## Modules

| Module | Rôle | Dépend de |
|---|---|---|
| `core/geo.ts` | géométrie : distances, polylignes, rééchantillonnage, sinuosité, répétitions, simplification | — |
| `core/profiles.ts` | définition des 3 profils | — |
| `core/planner.ts` | itinéraires, boucles, score, avertissements | geo, profiles, interface `Router` |
| `services/valhalla.ts` | client HTTP : file 1 req/s, délais, reprises, erreurs typées | geo |
| `services/geocode.ts` | client Photon + secours Nominatim | `tests/unit/geocode.test.ts` |
| `data/schema.ts` | types, validation stricte, migrations | profiles |
| `data/store.ts` | persistance locale, sauvegardes, révisions | schema |
| `data/io.ts` | export/import JSON, fusion, GPX | schema |
| `sync/engine.ts` | fusion à trois voies, cycle de synchro (indépendant du fournisseur) | schema |
| `sync/onedrive.ts` | MSAL + Microsoft Graph (dossier d'application) | engine |
| `sync/manager.ts` | déclencheurs, reprise, statut, conflits persistants | engine, store |
| `ui/*`, `app.ts`, `main.ts` | interface | tout |

Les modules `core`, `data` et `sync/engine` sont purs (aucun accès au DOM) : ils sont testés directement sous Node.

## Configuration d'exécution

`public/config.json` est lu au démarrage (modifiable après déploiement sans recompiler) :

```json
{
  "routingUrl": "https://valhalla1.openstreetmap.de",
  "geocoderUrl": "https://photon.komoot.io",
  "geocoderFallbackUrl": "https://nominatim.openstreetmap.org",
  "mapStyleUrl": "https://tiles.openfreemap.org/styles/dark",
  "defaultCenter": { "lat": 46.6, "lon": 2.5, "zoom": 5.2 },
  "onedrive": { "clientId": "", "authority": "https://login.microsoftonline.com/common" }
}
```

Seules des URL HTTPS sont acceptées ; un `clientId` mal formé est ignoré. **Si vous changez un service, mettez à jour la directive `connect-src` de la CSP dans `index.html`.**

## Sécurité

| Exigence | Mise en œuvre |
|---|---|
| Validation des entrées | champs bornés (`min`/`max`/`maxlength`), coordonnées vérifiées, objectif de distance 5–600 km |
| Imports JSON sécurisés | taille ≤ 10 Mo, JSON strict, recopie des seules propriétés connues (pas de pollution de prototype), types/bornes/longueurs vérifiés, caractères de contrôle supprimés, identifiants uniques ; **refus complet** au moindre défaut (pas d'import partiel) ; sauvegarde avant toute écriture |
| Aucune injection HTML | tout le texte passe par `textContent` ; test automatique interdisant `innerHTML`, `eval`… dans `src/` ; GPX échappé |
| CSP | `script-src 'self'`, `object-src 'none'`, `connect-src` limité aux services listés, pas d'`unsafe-eval` |
| Isolation des données | stockage local au navigateur ; OneDrive limité au **dossier d'application** (`Files.ReadWrite.AppFolder`) : l'application ne voit aucun autre fichier |
| Protection des accès OneDrive | OAuth 2.0 code + PKCE (application publique, aucun secret), jetons gérés par MSAL, jamais copiés dans la base ni dans les exports ; déconnexion = effacement local des jetons |
| Aucun secret dans les sources | `config.json` livré avec `clientId` vide (un identifiant d'application n'est pas un secret) ; test automatique de recherche de motifs de secrets dans `src`, `public`, `docs`, `dist` ; contrôle dans le script d'archive |
| Erreurs réseau | erreurs typées et messages français, nouvelles tentatives bornées, bouton « Réessayer », annulation du calcul |
| Préservation lors des mises à jour | clé de stockage stable, schéma versionné, migrations testées, sauvegarde automatique avant migration ; base illisible mise de côté, jamais effacée |
| Dépendances | versions exactes (`save-exact`) + `package-lock.json` ; `npm audit` : 0 vulnérabilité au 08/12/2026 |

### Points d'attention

- Les jetons MSAL sont conservés dans `localStorage` (choix nécessaire pour la synchronisation automatique entre sessions). Une faille XSS permettrait de les lire ; la CSP stricte et l'absence d'`innerHTML` réduisent ce risque.
- La CSP est déclarée par balise `<meta>` : `frame-ancestors` doit être ajouté par en-tête HTTP chez l'hébergeur (fichier `public/_headers` fourni pour Netlify / Cloudflare Pages).
- Les requêtes de routage et de recherche transmettent les coordonnées aux services tiers (journalisées par FOSSGIS selon sa politique de confidentialité). À mentionner aux utilisateurs.
