/**
 * Profils routiers. Chaque profil combine :
 *  1. des options de coût Valhalla (« motorcycle ») qui orientent le moteur ;
 *  2. une fonction de score appliquée aux variantes calculées, qui sélectionne
 *     la meilleure selon l'objectif du profil.
 * Les deux étages sont nécessaires : Valhalla ne connaît pas la notion de
 * « virage », la sinuosité est donc mesurée a posteriori sur la géométrie.
 */

export type ProfileId = 'sinueux' | 'compromis' | 'rapide';

export interface Profile {
  id: ProfileId;
  label: string;
  description: string;
  /** options transmises à costing_options.motorcycle */
  costing: Record<string, number | boolean>;
  /** vitesse moyenne utilisée pour convertir une durée en distance cible (km/h) */
  avgSpeedKmh: number;
  /** facteur de tortuosité attendu : longueur routière / distance à vol d'oiseau */
  tortuosity: number;
  /** poids du score */
  weights: { curvature: number; time: number; distance: number; overlap: number; highway: number };
  /** au-delà de ce rapport au temps de la variante la plus rapide, une variante est écartée */
  maxTimeRatio: number;
  /** variantes de détour à tester pour un itinéraire A→B (écart latéral / longueur d'étape) */
  detours: number[];
  /** calculer aussi le trajet du profil Rapide comme référence de temps et candidat */
  fastReference: boolean;
  /**
   * Filtre d'accroche des points générés automatiquement (boucles, détours).
   * Sémantique Valhalla : min_road_class = classe la plus basse acceptée.
   * « tertiary » écarte pistes, chemins de service et la plupart des culs-de-sac.
   */
  waypointFilter: { min_road_class: string; max_road_class: string; exclude_ramp: boolean };
}

export const PROFILES: Record<ProfileId, Profile> = {
  sinueux: {
    id: 'sinueux',
    label: 'Sinueux',
    description: 'Virages, routes secondaires et techniques. Évite autoroutes et voies rapides.',
    costing: {
      use_highways: 0,
      use_tolls: 0,
      use_trails: 0.2,
      use_ferry: 0.2,
      use_living_streets: 0,
      exclude_unpaved: true,
    },
    avgSpeedKmh: 52,
    tortuosity: 1.45,
    weights: { curvature: 1.6, time: 0.15, distance: 3, overlap: 10, highway: 0.4 },
    maxTimeRatio: 1.8,
    detours: [0.18, -0.18, 0.32, -0.32],
    fastReference: false,
    waypointFilter: { min_road_class: 'tertiary', max_road_class: 'primary', exclude_ramp: true },
  },
  compromis: {
    id: 'compromis',
    label: 'Compromis',
    description: 'Équilibre entre plaisir de conduite, routes agréables et temps de trajet.',
    costing: {
      use_highways: 0.4,
      use_tolls: 0.3,
      use_trails: 0,
      use_ferry: 0.4,
      use_living_streets: 0.1,
      exclude_unpaved: true,
    },
    avgSpeedKmh: 65,
    tortuosity: 1.35,
    weights: { curvature: 1.0, time: 0.8, distance: 3, overlap: 10, highway: 0.05 },
    maxTimeRatio: 1.6,
    detours: [0.12, -0.12],
    fastReference: true,
    waypointFilter: { min_road_class: 'tertiary', max_road_class: 'trunk', exclude_ramp: true },
  },
  rapide: {
    id: 'rapide',
    label: 'Rapide',
    description: 'Le trajet le plus efficace : voies rapides et autoroutes autorisées.',
    costing: {
      use_highways: 1,
      use_tolls: 0.8,
      use_trails: 0,
      use_ferry: 0.5,
      use_living_streets: 0,
      exclude_unpaved: true,
    },
    avgSpeedKmh: 80,
    tortuosity: 1.25,
    weights: { curvature: 0, time: 1.5, distance: 3, overlap: 10, highway: 0 },
    maxTimeRatio: 1.05,
    detours: [],
    fastReference: false,
    waypointFilter: { min_road_class: 'tertiary', max_road_class: 'motorway', exclude_ramp: false },
  },
};

export const PROFILE_IDS: ProfileId[] = ['sinueux', 'compromis', 'rapide'];

export function isProfileId(v: unknown): v is ProfileId {
  return typeof v === 'string' && (PROFILE_IDS as string[]).includes(v);
}
