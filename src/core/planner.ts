/**
 * Planificateur d'itinéraires et générateur de boucles.
 *
 * Principe commun : produire plusieurs variantes via le moteur de routage,
 * mesurer chacune (sinuosité, tronçons répétés, temps, écart à l'objectif),
 * puis retenir la meilleure selon le profil. Toute exception aux critères
 * demandés est remontée sous forme d'avertissement.
 */
import {
  bearing, curvature, destination, encodePolyline, haversine, overlap,
  type CurvatureMetrics, type LatLng, type OverlapResult,
} from './geo';
import { PROFILES, type Profile, type ProfileId } from './profiles';
import { RoutingError, routingError, type RouteLocation, type RouteResult, type Router } from '../services/valhalla';

export interface PlanTarget {
  type: 'distance' | 'duration';
  /** km pour une distance, minutes pour une durée */
  value: number;
}

export type WarningCode =
  | 'distance_gap' | 'overlap' | 'overlap_start' | 'highway' | 'toll' | 'ferry'
  | 'time_restrictions' | 'unpaved' | 'target_unreachable' | 'partial_failure';

export interface PlanWarning {
  code: WarningCode;
  severity: 'info' | 'warn';
  message: string;
}

export interface Evaluated {
  route: RouteResult;
  curv: CurvatureMetrics;
  ov: OverlapResult;
  score: number;
  /** étapes intermédiaires effectivement utilisées (hors départ/arrivée) */
  vias: Array<LatLng & { generated: boolean }>;
  label: string;
}

export interface PlanResult {
  best: Evaluated;
  candidates: Evaluated[];
  warnings: PlanWarning[];
  requests: number;
  targetKm: number | null;
}

export type Progress = (done: number, total: number, message: string) => void;

const MAX_LOOP_KM = 600;
const MIN_LOOP_KM = 5;

export function targetToKm(target: PlanTarget, profile: Profile): number {
  return target.type === 'distance' ? target.value : (target.value / 60) * profile.avgSpeedKmh;
}

function targetAmount(r: RouteResult, target: PlanTarget): number {
  return target.type === 'distance' ? r.lengthKm : r.timeS / 60;
}

function targetError(r: RouteResult, target: PlanTarget | null): number {
  if (!target) return 0;
  return Math.abs(targetAmount(r, target) - target.value) / target.value;
}

export function evaluate(
  route: RouteResult,
  vias: Evaluated['vias'],
  label: string,
  startTolerance = 1500,
): Evaluated {
  route.polyline6 = route.polyline6 || encodePolyline(route.points, 6);
  return { route, curv: curvature(route.points), ov: overlap(route.points, { startTolerance }), score: 0, vias, label };
}

export function score(e: Evaluated, p: Profile, ctx: { minTimeS: number; target: PlanTarget | null }): number {
  const w = p.weights;
  const timeRatio = ctx.minTimeS > 0 ? e.route.timeS / ctx.minTimeS : 1;
  let s =
    w.curvature * (e.curv.index / 100) -
    w.time * (timeRatio - 1) -
    w.overlap * e.ov.ratio -
    w.highway * (e.route.hasHighway ? 1 : 0) -
    w.distance * targetError(e.route, ctx.target);
  if (!ctx.target && timeRatio > p.maxTimeRatio) s -= 5 + (timeRatio - p.maxTimeRatio) * 5;
  return Math.round(s * 1000) / 1000;
}

function rank(list: Evaluated[], p: Profile, target: PlanTarget | null): Evaluated[] {
  const minTimeS = Math.min(...list.map((e) => e.route.timeS));
  for (const e of list) e.score = score(e, p, { minTimeS, target });
  return [...list].sort((a, b) => b.score - a.score);
}

export function buildWarnings(e: Evaluated, p: Profile, target: PlanTarget | null, isLoop: boolean): PlanWarning[] {
  const w: PlanWarning[] = [];
  const r = e.route;
  if (target) {
    const err = targetError(r, target);
    if (err > 0.15) {
      const got = target.type === 'distance' ? `${Math.round(r.lengthKm)} km` : formatDuration(r.timeS);
      const asked = target.type === 'distance' ? `${target.value} km` : formatDuration(target.value * 60);
      w.push({
        code: 'distance_gap', severity: 'warn',
        message: `Objectif non atteint : ${got} obtenus pour ${asked} demandés (écart ${Math.round(err * 100)} %). Le réseau routier autour du départ limite les possibilités.`,
      });
    }
  }
  if (e.ov.repeatedM >= 100) {
    w.push({
      code: 'overlap', severity: 'warn',
      message: `${formatKm(e.ov.repeatedM / 1000)} de route sont empruntés deux fois (zones signalées en jaune sur la carte). Aucune alternative sans répétition n’a été trouvée.`,
    });
  }
  if (isLoop && e.ov.nearStartM >= 100) {
    w.push({
      code: 'overlap_start', severity: 'info',
      message: `Le départ et le retour partagent ${formatKm(e.ov.nearStartM / 1000)} de route à proximité du point de départ.`,
    });
  }
  if (r.hasHighway && p.id === 'sinueux') {
    w.push({ code: 'highway', severity: 'warn', message: 'Une portion de voie rapide ou d’autoroute n’a pas pu être évitée.' });
  }
  if (r.hasToll && p.id !== 'rapide') {
    w.push({ code: 'toll', severity: 'info', message: 'Le parcours comporte une section à péage.' });
  }
  if (r.hasFerry) w.push({ code: 'ferry', severity: 'warn', message: 'Le parcours comporte une traversée en bac.' });
  if (r.hasTimeRestrictions) {
    w.push({ code: 'time_restrictions', severity: 'warn', message: 'Certaines routes du parcours ont des restrictions horaires de circulation : vérifiez la signalisation.' });
  }
  return w;
}

export function formatKm(km: number): string {
  return km < 10 ? `${km.toFixed(1).replace('.', ',')} km` : `${Math.round(km)} km`;
}

export function formatDuration(s: number): string {
  const m = Math.round(s / 60);
  const h = Math.floor(m / 60);
  return h ? `${h} h ${String(m % 60).padStart(2, '0')}` : `${m} min`;
}

async function tryRoute(
  router: Router,
  locations: RouteLocation[],
  p: Profile,
  extra: { alternates?: number; excludeLocations?: LatLng[] },
  signal?: AbortSignal,
): Promise<RouteResult[] | RoutingError> {
  try {
    return await router.route({ locations, costing: p.costing, ...extra }, signal);
  } catch (e) {
    if (e instanceof RoutingError) {
      if (e.code === 'aborted') throw e;
      return e;
    }
    throw e;
  }
}

/* ------------------------------------------------------------------ */
/* Itinéraire A → B (avec étapes facultatives)                          */
/* ------------------------------------------------------------------ */

export interface ItineraryInput {
  /** départ, étapes, arrivée (l'arrivée peut être égale au départ) */
  points: LatLng[];
  profile: ProfileId;
  target?: PlanTarget | null;
  /** points imposés par l'utilisateur : ni alternative ni détour automatique */
  exact?: boolean;
}

export async function planItinerary(
  router: Router,
  input: ItineraryInput,
  onProgress: Progress = () => {},
  signal?: AbortSignal,
): Promise<PlanResult> {
  const p = PROFILES[input.profile];
  const target = input.target ?? null;
  const pts = input.points;
  if (pts.length < 2) throw new RoutingError('bad_request', 'Indiquez au moins un départ et une arrivée.');
  const isLoop = haversine(pts[0], pts[pts.length - 1]) < 50;
  if (isLoop && pts.length < 3) {
    throw new RoutingError('bad_request', 'Pour revenir au départ, ajoutez au moins une étape ou utilisez le mode Boucle.');
  }
  const tol = isLoop ? 1500 : 0;
  const userVias = pts.slice(1, -1).map((v) => ({ ...v, generated: false }));
  const baseLocs: RouteLocation[] = pts.map((x) => ({ ...x, type: 'break' }));
  let requests = 0;
  const exact = !!input.exact;
  const useFast = p.fastReference && !exact;
  let planned = exact ? 1 : 1 + (useFast ? 1 : 0) + p.detours.length + (target ? 2 : 0);
  onProgress(0, planned, 'Calcul de l’itinéraire de base…');

  const base = await tryRoute(router, baseLocs, p, { alternates: !exact && pts.length === 2 ? (p.id === 'rapide' ? 1 : 2) : 0 }, signal);
  requests++;
  if (base instanceof RoutingError) throw base;
  const candidates: Evaluated[] = base.map((r, i) => evaluate(r, userVias, i === 0 ? 'Principal' : `Alternative ${i}`, tol));
  const warnings: PlanWarning[] = [];
  if (useFast) {
    onProgress(requests, planned, 'Calcul du trajet de référence rapide…');
    const fast = await tryRoute(router, baseLocs, PROFILES.rapide, { alternates: pts.length === 2 ? 1 : 0 }, signal);
    requests++;
    if (!(fast instanceof RoutingError)) {
      fast.forEach((r, i) => candidates.push(evaluate(r, userVias, i === 0 ? 'Référence rapide' : 'Alternative rapide', tol)));
    }
  }

  // Choix de l'étape la plus longue à vol d'oiseau pour y insérer un détour.
  let leg = 0;
  let legCrow = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = haversine(pts[i], pts[i + 1]);
    if (d > legCrow) { legCrow = d; leg = i; }
  }
  const detours: number[] = exact ? [] : [...p.detours];
  const L0 = candidates[0].route;
  if (target && !exact && legCrow > 500) {
    const want = target.type === 'distance' ? target.value : (target.value / 60) * (L0.lengthKm / Math.max(L0.timeS / 3600, 0.01));
    if (want < L0.lengthKm * 0.9) {
      warnings.push({ code: 'target_unreachable', severity: 'warn', message: `L’objectif demandé est inférieur au trajet le plus direct (${formatKm(L0.lengthKm)}).` });
    } else if (want > L0.lengthKm * 1.1) {
      const legLenM = (L0.legs[leg]?.lengthKm ?? L0.lengthKm) * 1000;
      const tort = Math.max(1.1, legLenM / legCrow);
      const desired = legLenM + (want - L0.lengthKm) * 1000;
      const h = Math.sqrt(Math.max(0, (desired / (2 * tort)) ** 2 - (legCrow / 2) ** 2));
      detours.unshift(h / legCrow, -h / legCrow);
    }
  }
  planned = exact ? 1 : 1 + (useFast ? 1 : 0) + detours.length;
  const a = pts[leg];
  const b = pts[leg + 1];
  const mid = destination(a, bearing(a, b), legCrow / 2);
  let failures = 0;
  for (const f of detours) {
    if (legCrow < 2000) break; // étape trop courte pour un détour pertinent
    onProgress(requests, planned, 'Recherche de variantes…');
    const off = destination(mid, (bearing(a, b) + (f > 0 ? 90 : 270)) % 360, Math.abs(f) * legCrow);
    const locs = [...baseLocs];
    locs.splice(leg + 1, 0, { ...off, type: 'through', filter: p.waypointFilter });
    const res = await tryRoute(router, locs, p, {}, signal);
    requests++;
    if (res instanceof RoutingError) { failures++; continue; }
    const vias = [...userVias];
    vias.splice(leg, 0, { ...off, generated: true });
    candidates.push(evaluate(res[0], vias, `Variante ${f > 0 ? 'droite' : 'gauche'} ${Math.round(Math.abs(f) * 100)} %`, tol));
  }
  if (failures) {
    warnings.push({ code: 'partial_failure', severity: 'info', message: `${failures} variante(s) n’ont pas pu être calculées.` });
  }
  const ranked = rank(candidates, p, target);
  const best = ranked[0];
  onProgress(planned, planned, 'Terminé');
  return { best, candidates: ranked, warnings: [...buildWarnings(best, p, target, isLoop), ...warnings], requests, targetKm: target ? targetToKm(target, p) : null };
}

/* ------------------------------------------------------------------ */
/* Boucles                                                              */
/* ------------------------------------------------------------------ */

export interface LoopInput {
  start: LatLng;
  target: PlanTarget;
  profile: ProfileId;
  /** cap préférentiel en degrés (0 = nord) ou null pour tester toutes les directions */
  heading?: number | null;
  /** numéro de proposition (0, 1, 2…) pour obtenir d'autres boucles */
  variant?: number;
  /** nombre maximal de requêtes au moteur (par défaut 12, soit ~13 s à 1 requête/s) */
  budget?: number;
}

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface LoopShape {
  theta: number;
  dir: 1 | -1;
  radius: number;
  n: number;
  jitter: number[];
  /** décalages angulaires (deg) appliqués aux points lors des réparations */
  shifts: number[];
  /** facteurs de rayon individuels */
  scales: number[];
  /** points supprimés (culs-de-sac) */
  removed: boolean[];
}

/** Périmètre d'un polygone régulier de k côtés inscrit dans un cercle de rayon 1. */
const polyPerimeter = (k: number) => 2 * k * Math.sin(Math.PI / k);

export function loopWaypoints(start: LatLng, s: LoopShape): LatLng[] {
  const center = destination(start, s.theta, s.radius);
  const startAngle = (s.theta + 180) % 360;
  const out: LatLng[] = [];
  for (let k = 1; k <= s.n; k++) {
    if (s.removed[k - 1]) continue;
    const ang = startAngle + s.dir * (k * 360) / (s.n + 1) + s.jitter[k - 1] + s.shifts[k - 1];
    out.push(destination(center, ((ang % 360) + 360) % 360, s.radius * s.scales[k - 1]));
  }
  return out;
}

function waypointAt(start: LatLng, s: LoopShape, k: number): LatLng {
  const only = { ...s, removed: s.removed.map((_, i) => i !== k) };
  return loopWaypoints(start, only)[0];
}

export async function planLoop(
  router: Router,
  input: LoopInput,
  onProgress: Progress = () => {},
  signal?: AbortSignal,
): Promise<PlanResult> {
  const p = PROFILES[input.profile];
  const targetKm = targetToKm(input.target, p);
  if (!(targetKm >= MIN_LOOP_KM)) throw new RoutingError('bad_request', `Une boucle doit faire au moins ${MIN_LOOP_KM} km.`);
  if (targetKm > MAX_LOOP_KM) throw new RoutingError('bad_request', `Une boucle est limitée à ${MAX_LOOP_KM} km (environ ${Math.round(MAX_LOOP_KM / p.avgSpeedKmh)} h).`);
  const variant = input.variant ?? 0;
  const rnd = mulberry32(variant * 7919 + Math.round(input.start.lat * 1000) + Math.round(input.start.lon * 1000) * 31);
  const budget = Math.min(12, Math.max(1, Math.floor(input.budget ?? 12)));
  const n = targetKm < 40 ? 3 : 4;
  const radius = (targetKm * 1000) / (p.tortuosity * polyPerimeter(n + 1));
  const thetas: number[] =
    input.heading == null
      ? [0, 90, 180, 270].map((t) => (t + variant * 37 + rnd() * 20) % 360)
      : [-30, 0, 30].map((d) => (((input.heading as number) + d + variant * 13) % 360 + 360) % 360);
  const shapes: LoopShape[] = thetas.map((theta, i) => ({
    theta,
    dir: ((i + variant) % 2 === 0 ? 1 : -1) as 1 | -1,
    radius,
    n,
    jitter: Array.from({ length: n }, () => (rnd() - 0.5) * 24),
    shifts: Array(n).fill(0),
    scales: Array.from({ length: n }, () => 0.9 + rnd() * 0.2),
    removed: Array(n).fill(false),
  }));

  let requests = 0;
  let failures = 0;
  let lastError: RoutingError | null = null;
  let serviceUnavailable = false;
  interface Entry { e: Evaluated; shape: LoopShape; exclude: LatLng[]; refined: boolean }
  const all: Entry[] = [];
  const runShape = async (shape: LoopShape, label: string, exclude: LatLng[] = []) => {
    if (requests >= budget || serviceUnavailable) return null;
    onProgress(requests, budget, label);
    const wps = loopWaypoints(input.start, shape);
    const locs: RouteLocation[] = [
      { ...input.start, type: 'break' },
      ...wps.map((w): RouteLocation => ({ ...w, type: 'break_through', filter: p.waypointFilter })),
      { ...input.start, type: 'break' },
    ];
    const res = await tryRoute(router, locs, p, exclude.length ? { excludeLocations: exclude } : {}, signal);
    requests++;
    if (res instanceof RoutingError) {
      failures++;
      lastError = res;
      // Après les tentatives du client, une panne globale ne sera pas résolue
      // en envoyant les mêmes requêtes pour les autres directions.
      if (['network', 'timeout', 'rate_limit', 'server'].includes(res.code)) serviceUnavailable = true;
      return null;
    }
    const e = evaluate(res[0], wps.map((w) => ({ ...w, generated: true })), label);
    all.push({ e, shape, exclude, refined: false });
    return e;
  };

  // Tour 1 : exploration de plusieurs directions.
  for (const [i, s] of shapes.entries()) await runShape(s, `Exploration ${i + 1}/${shapes.length}…`);
  if (!all.length) {
    throw lastError ?? routingError('no_route');
  }
  // Tour 2 : affinage itératif du meilleur candidat non encore affiné
  // (correction de distance, suppression des points en cul-de-sac,
  // exclusion ciblée des routes empruntées deux fois).
  // Les km estimés servent uniquement à initialiser la géométrie.
  // Pour une demande en minutes, optimiser la durée renvoyée par le moteur.
  const rankAll = () => rank(all.map((x) => x.e), p, input.target);
  const needsWork = (e: Evaluated) => targetError(e.route, input.target) > 0.06 || e.ov.ratio > 0.003;
  while (requests < budget && !serviceUnavailable) {
    const ranked = rankAll();
    const entry = ranked
      .map((e) => all.find((x) => x.e === e)!)
      .find((x) => !x.refined && needsWork(x.e));
    if (!entry) break;
    entry.refined = true;
    const { e, shape } = entry;
    const next: LoopShape = { ...shape, shifts: [...shape.shifts], scales: [...shape.scales], jitter: [...shape.jitter], removed: [...shape.removed] };
    if (targetError(e.route, input.target) > 0.06) {
      next.radius = shape.radius * Math.min(1.6, Math.max(0.6, input.target.value / Math.max(targetAmount(e.route, input.target), 0.01)));
    }
    let exclude = entry.exclude;
    if (e.ov.zones.length) {
      // Un point généré au contact d'une portion répétée provoque presque
      // toujours un aller-retour (cul-de-sac, vallée sans issue) : on le
      // supprime s'il reste au moins 2 points, sinon on le déplace.
      const active = shape.removed.filter((r) => !r).length;
      let removedNow = 0;
      for (let k = 0; k < shape.n; k++) {
        if (shape.removed[k]) continue;
        const w = waypointAt(input.start, shape, k);
        if (!e.ov.zones.some((z) => z.some((q) => haversine(q, w) < 1500))) continue;
        if (active - removedNow > 2) {
          next.removed[k] = true;
          removedNow++;
        } else {
          next.shifts[k] += (rnd() < 0.5 ? -1 : 1) * (20 + rnd() * 15);
          next.scales[k] *= 0.75;
        }
      }
      if (removedNow) next.radius *= 1 + 0.12 * removedNow; // compense la distance perdue
      // Exclusion des routes répétées : un point tous les ~250 m (max. 50, limite du service).
      const kept = loopWaypoints(input.start, next);
      const add: LatLng[] = [];
      for (const z of e.ov.zones) {
        for (let i = Math.min(6, z.length - 1); i < z.length; i += 12) {
          const q = z[i];
          if (haversine(q, input.start) < 1500) continue;
          if (kept.some((w) => haversine(w, q) < 400)) continue;
          add.push(q);
        }
      }
      exclude = [...entry.exclude, ...add].slice(0, 50);
    }
    await runShape(next, 'Affinage de la boucle…', exclude);
  }
  const ranked = rankAll();
  const best = ranked[0];
  const warnings = buildWarnings(best, p, input.target, true);
  if (failures) {
    warnings.push({ code: 'partial_failure', severity: 'info', message: serviceUnavailable ? 'Recherche interrompue : le service de routage est momentanément indisponible. Meilleure proposition déjà calculée affichée.' : `${failures} proposition(s) n’ont pas pu être calculées (zone sans route praticable).` });
  }
  onProgress(budget, budget, 'Terminé');
  return { best, candidates: ranked, warnings, requests, targetKm };
}
