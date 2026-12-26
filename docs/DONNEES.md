# Données JSON

## Format

- Schéma formel : [`schema/plein-angle.schema.json`](../schema/plein-angle.schema.json) (JSON Schema 2020-12).
- Implémentation de référence (validation stricte, migrations) : `src/data/schema.ts`.
- Base initiale : `public/data/base-initiale.json` (une sortie d'exemple calculée sur le moteur réel). Appliquée **uniquement au premier lancement** ; jamais réappliquée ensuite, même si l'utilisateur supprime l'exemple.

```jsonc
{
  "schema": "plein-angle/db",       // identifie un fichier Plein Angle
  "schemaVersion": 1,               // version du format
  "settings": { "defaultProfile": "sinueux", "defaultMode": "boucle", "updatedAt": "…Z" },
  "outings": [{
    "id": "uuid",                   // identifiant unique et stable (jamais réutilisé)
    "name": "…", "notes": "…",
    "mode": "boucle | itineraire",
    "profile": "sinueux | compromis | rapide",
    "target": { "type": "distance | duration", "value": 120 } ,   // ou null
    "returnToStart": false, "heading": null,
    "waypoints": [{ "id": "uuid", "role": "depart | etape | arrivee", "lat": 45.9, "lon": 6.1, "label": "…", "generated": false }],
    "route": { "polyline6": "…", "distanceKm": 120.4, "durationMin": 182, "sinuosity": 73, "repeatedKm": 0, "warnings": [], "computedAt": "…Z", "engine": "valhalla-motorcycle" },
    "createdAt": "…Z", "updatedAt": "…Z",
    "revision": 3                   // +1 à chaque modification (détection de conflits)
  }],
  "tombstones": [{ "id": "uuid", "deletedAt": "…Z" }]   // suppressions, pour la synchronisation
}
```

Le tracé est stocké encodé (algorithme « polyline », précision 10⁻⁶) après simplification à 3 m : environ 8 Ko pour 130 km.

## Stockage local

| Clé `localStorage` | Contenu | Synchronisée |
|---|---|---|
| `plein-angle:db` | la base JSON ci-dessus | oui (OneDrive) |
| `plein-angle:backup:<date>:<motif>` | 3 dernières sauvegardes automatiques | non |
| `plein-angle:sync` | état de synchro (base commune, eTag, conflits) | non |
| `plein-angle:view` | dernière position de la carte | non |
| clés `msal.*` | jetons Microsoft (gérés par MSAL) | non, jamais exportées |

Sauvegarde automatique avant : migration, réparation, import, remplacement, synchronisation modifiant la base. Elles sont téléchargeables depuis **Données › Sauvegardes automatiques**.

Si le stockage local est indisponible (navigation privée stricte), l'application fonctionne en mémoire et prévient l'utilisateur d'exporter ses données.

## Import / export

- **Exporter** : fichier `plein-angle-sorties-AAAA-MM-JJ.json` (base complète, sans jeton ni état de synchro).
- **Importer › Fusionner** : sortie inconnue ajoutée ; identique ignorée ; version importée plus récente (date **et** révision) → remplace ; sinon la version importée est **ajoutée en copie** « (importée) ». Aucune perte.
- **Importer › Remplacer** : confirmation, sauvegarde automatique, puis remplacement (les sorties retirées reçoivent une pierre tombale pour la synchronisation).
- Validation **stricte** : au moindre défaut, l'import est refusé en totalité avec la liste des anomalies.

## Versions et compatibilité

| Version | Changement | Migration |
|---|---|---|
| 0 | prototype : liste `sorties`, sans en-tête | `0 → 1` automatique |
| 1 | format actuel | — |

Un fichier d'une version **plus récente** que l'application est refusé avec un message explicite (aucune perte silencieuse).

Procédure pour une future version 2 : incrémenter `SCHEMA_VERSION`, ajouter `MIGRATIONS[1]`, mettre à jour le schéma JSON, ajouter un test de migration dans `tests/unit/schema.test.ts`. Les données existantes sont migrées au premier lancement, après sauvegarde.

## Données utilisateur ≠ fichiers du projet

| | Données utilisateur | Fichiers sources du projet |
|---|---|---|
| Contenu | sorties, paramètres | code, docs, tests, configuration |
| Emplacement | navigateur ; OneDrive › Applications › Plein Angle › `plein-angle-donnees.json` | dépôt Git / archive ZIP |
| Version | `schemaVersion` | `package.json` › `version`, CHANGELOG |

Ne placez pas les sources du projet dans le dossier d'application OneDrive. Voir [ONEDRIVE.md](ONEDRIVE.md#conservation-des-versions-du-projet).
