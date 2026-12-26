# Algorithmes de routage et de boucles

Code : `src/core/geo.ts`, `src/core/profiles.ts`, `src/core/planner.ts`.

## 1. Moteur de routage

Le calcul de chemin est délégué à **Valhalla** (instance publique FOSSGIS), avec le modèle de coût `motorcycle`. Ce modèle tient compte des données OpenStreetMap d'accès (`motorcycle=no`, `motor_vehicle=no`, `access=no`, sens uniques, restrictions horaires…) : une route interdite aux motos n'est pas proposée si l'interdiction est renseignée dans OSM.

Valhalla ne mesure pas l'« intérêt motocycliste » d'une route. Plein Angle procède donc en deux étages :

1. **Orientation du moteur** par les options de coût propres à chaque profil ;
2. **Génération de plusieurs variantes**, mesure de chacune, puis **sélection** par une fonction de score propre au profil.

## 2. Profils

| Profil | `use_highways` | `use_tolls` | `use_trails` | Variantes testées (A → B) | Critère de choix |
|---|---|---|---|---|---|
| Sinueux | 0 | 0 | 0,2 | itinéraire + 2 alternatives + 4 détours latéraux (±18 %, ±32 % de l'étape) | sinuosité ×1,6, temps ×0,15, temps max. 1,8 × le plus rapide |
| Compromis | 0,4 | 0,3 | 0 | itinéraire + 2 alternatives + **référence rapide** + 2 détours (±12 %) | sinuosité ×1,0, temps ×0,8, temps max. 1,6 × le plus rapide |
| Rapide | 1 | 0,8 | 0 | itinéraire + 1 alternative | temps ×1,5, sinuosité ignorée |

Constat mesuré (voir RAPPORT_TESTS.md) : dans Valhalla, `use_highways` ≥ 0,5 bascule entièrement sur l'autoroute ; 0,4 donne un intermédiaire. C'est pourquoi le profil Compromis compare explicitement ses variantes à la référence rapide.

Toutes les variantes pénalisent les tronçons répétés (×10) et, si un objectif de distance/durée est fixé, l'écart à l'objectif (×3).

## 3. Mesure de la sinuosité (indice 0–100)

1. Tracé rééchantillonné tous les 25 m ; calcul du cap de chaque segment.
2. Changement de cap > 40° sur 25 m = intersection ou rond-point → **non compté**.
3. Portion « sinueuse » : virage cumulé ≥ 60° sur une fenêtre glissante de 400 m.
4. Indice = 50 % × (part sinueuse / 80 %, plafonné) + 50 % × (degrés/km / 250, plafonné).

Calibrage sur tracés réels (tests/unit/geo.test.ts) : autoroute 12, plaine de Beauce ≈ 25, route alpine secondaire ≈ 72, col de la Colombière et gorges du Tarn > 90.

Limite connue : les rues sinueuses en ville augmentent l'indice (≈ 45 en traversée urbaine).

## 4. Détection des tronçons répétés

Tracé rééchantillonné tous les 20 m et indexé dans une grille de 40 m. Un point est « répété » s'il existe un autre point du tracé à moins de 22 m **et** éloigné de plus de 250 m le long du parcours. Cette définition détecte les passages dans le même sens **et en sens inverse** (y compris sur chaussées séparées proches).

- Les séries de moins de 120 m sont ignorées (simples croisements, ronds-points).
- Pour une boucle, les portions à moins de 1,5 km du départ sont tolérées (sortie/entrée de ville souvent obligatoire) mais **signalées** à l'utilisateur comme exception.
- La longueur répétée est comptée une fois (divisée par deux).

## 5. Génération de boucles

Entrées : départ, distance (ou durée convertie initialement avec la vitesse moyenne du profil : 52 / 65 / 80 km/h), profil, direction facultative, numéro de proposition.

1. **Forme** : 3 points (boucle < 40 km) ou 4 points répartis sur un cercle passant par le départ. Rayon = distance / (tortuosité × périmètre du polygone), tortuosité 1,45 / 1,35 / 1,25 selon le profil. Légère variation aléatoire **déterministe** (graine = position + numéro de proposition).
2. **Accroche des points générés** limitée aux routes de classe ≥ « tertiaire » (`search_filter.min_road_class`) : écarte pistes, chemins de service et la plupart des culs-de-sac. Type `break_through` : demi-tour interdit au point.
3. **Exploration** : 4 directions (ou 3 autour de la direction demandée).
4. **Affinage itératif** du meilleur candidat non encore affiné :
   - écart à l’objectif > 6 % → rayon corrigé proportionnellement (km demandés, ou minutes réelles renvoyées par le moteur) ;
   - tronçon répété → suppression du point généré au contact de la portion répétée (cul-de-sac probable), sinon déplacement ; puis **exclusion ciblée** (`exclude_locations`, un point tous les ~250 m sur les portions répétées, 50 maximum — limite du serveur public), cumulée d'une itération à l'autre.
5. **Budget** : 12 propositions demandées au plus (hors nouvelles tentatives réseau et contrôle de revêtement). Si le service reste indisponible après ses tentatives, arrêter l’exploration et conserver la meilleure route déjà calculée. Sélection finale par le score du profil, avec écart réel à l’objectif.
6. **Avertissements** : écart de distance ou de durée > 15 %, tronçon répété restant, portion commune près du départ, voie rapide non évitée (Sinueux), péage, bac, restrictions horaires, échecs partiels, revêtement non goudronné détecté a posteriori.

« Autre proposition » incrémente le numéro de proposition : directions et variations différentes.

## 6. Contrôle du revêtement

Après sélection, une requête `trace_attributes` (recalage `walk_or_snap`) mesure les kilomètres de surface non revêtue selon OSM. Au-delà de 300 m, un avertissement est affiché. Ce contrôle est informatif (recalage approché).

## 7. Respect de la politique d'usage

Toutes les requêtes passent par une file unique espacée d'au moins 1,1 s ; nouvelles tentatives avec attente croissante (1 s, 2 s ; 3 s puis 6 s sur saturation 429).
