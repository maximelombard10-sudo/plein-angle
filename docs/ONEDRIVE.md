# Synchronisation OneDrive

## Principe

- **Facultative** : l'application est entièrement utilisable sans compte. La connexion Microsoft n'est demandée que lorsque l'utilisateur clique sur « Se connecter et activer » (Données › Synchronisation OneDrive). MSAL n'est même pas téléchargé avant.
- **Isolée** : permission `Files.ReadWrite.AppFolder` uniquement. Les données sont dans `OneDrive › Applications › Plein Angle › plein-angle-donnees.json` ; l'application n'a accès à aucun autre fichier.
- **Multi-appareils** : Windows, macOS, iOS, Android — tout navigateur récent sur lequel l'utilisateur ouvre le même lien et se connecte au même compte Microsoft.

## Comportement

| Situation | Comportement |
|---|---|
| Modification locale | synchro 3 s après la dernière modification |
| Périodique | toutes les 2 min tant que l'onglet est ouvert, et au retour sur l'onglet |
| Coupure réseau | statut « Hors ligne », nouvel essai après 5 s, 15 s, 60 s puis toutes les 5 min ; immédiat au retour du réseau |
| Fichier modifié par un autre appareil entre lecture et écriture | écriture conditionnelle (`If-Match` eTag) → HTTP 412 → relecture, refusion, nouvel essai (3 fois) |
| Même sortie modifiée sur deux appareils | **conflit** : rien n'est écrasé ; la version locale reste sur l'appareil, la version distante reste sur OneDrive ; l'utilisateur choisit « Garder cet appareil », « Garder OneDrive » ou « Garder les deux » |
| Sortie modifiée d'un côté, supprimée de l'autre | conflit (même choix) |
| Fichier OneDrive invalide ou d'une version plus récente | refus explicite, aucune fusion, aucun écrasement |
| Session Microsoft expirée | statut « Reconnexion » et bouton « Se reconnecter » |

Indicateur d'état (en-tête) : Local · Synchro… · Synchronisé · Hors ligne · Erreur synchro · Conflit · Reconnexion.

Fusion : algorithme à trois voies par sortie (locale / distante / dernière version commune). Détails et preuves : `src/sync/engine.ts`, `tests/unit/sync.test.ts`.

## Prérequis : enregistrer l'application (une fois, par l'administrateur du déploiement)

Gratuit, sans secret. Nécessite un compte Microsoft.

1. Ouvrir le [centre d'administration Microsoft Entra](https://entra.microsoft.com) › **Identité › Applications › Inscriptions d'applications › Nouvelle inscription** ([documentation Microsoft](https://learn.microsoft.com/entra/identity-platform/scenario-spa-app-registration)).
2. Nom : `Plein Angle`. Types de comptes : **Comptes dans un annuaire organisationnel et comptes Microsoft personnels**.
3. URI de redirection : plateforme **Application monopage (SPA)**, valeur `https://VOTRE-DOMAINE/CHEMIN/auth-redirect.html`. Pour le développement, ajouter aussi `http://localhost:5173/auth-redirect.html` et `http://localhost:4173/auth-redirect.html`.
4. **Autorisations d'API** › Microsoft Graph › Autorisations déléguées : `Files.ReadWrite.AppFolder` et `User.Read` ([dossier d'application](https://learn.microsoft.com/graph/onedrive-sharepoint-appfolder)).
5. Ne créez **aucun** secret client (inutile et interdit pour une application monopage).
6. Copier l'**ID d'application (client)** dans `config.json` du site déployé :
   ```json
   "onedrive": { "clientId": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx", "authority": "https://login.microsoftonline.com/common" }
   ```
   L'identifiant d'application est public par nature (il apparaît dans l'URL de connexion) : ce n'est pas un secret.

## État de vérification (honnête)

| Élément | Vérifié | Comment |
|---|---|---|
| Fusion, conflits, absence d'écrasement, reprise réseau, modification pendant une synchro | ✅ | 11 tests automatisés avec un OneDrive simulé (deux appareils) — `tests/unit/sync.test.ts` |
| Appels Graph (URL, `If-Match`, `conflictBehavior=fail`, 404/409/412/401/503) | ✅ | 5 tests de l'adaptateur au niveau HTTP — `tests/unit/onedrive.test.ts` |
| Connexion Microsoft réelle et récupération depuis un second appareil réel | ❌ **non vérifié** | aucun identifiant d'application ni compte de test disponibles lors du développement |

À faire après configuration du `clientId` : appareil A → créer une sortie ; appareil B (autre navigateur) → se connecter → la sortie apparaît ; modifier la même sortie sur A et B hors ligne puis reconnecter → conflit affiché. Consigner le résultat dans RAPPORT_TESTS.md.

## Conservation des versions du projet dans OneDrive

Les **données utilisateur** (fichier ci-dessus, géré par l'application) et les **fichiers du projet logiciel** sont distincts :

- Ne placez jamais les sources dans `Applications/Plein Angle` : ce dossier appartient à l'application.
- Pour archiver le projet, utilisez un dossier séparé, par exemple `OneDrive/Projets/Plein Angle/versions/`, et déposez-y chaque archive livrée telle quelle : `plein-angle-v1.0.0-2026-12-08.zip` + `.sha256`. Ne synchronisez pas `node_modules/` (régénéré par `npm ci`).
- La référence reste un dépôt Git (historique, revue, déploiement automatique) ; les archives OneDrive en sont une copie de sécurité datée.
- OneDrive conserve en plus un historique des versions de chaque fichier (clic droit › Historique des versions), y compris pour `plein-angle-donnees.json` : utile en dernier recours après une mauvaise manipulation.
