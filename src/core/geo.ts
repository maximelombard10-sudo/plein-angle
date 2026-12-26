/**
 * Outils géométriques purs (sans dépendance au navigateur).
 * Toutes les distances sont en mètres sauf mention contraire.
 */

export interface LatLng {
  lat: number;
  lon: number;
}

const R = 6371008.8; // rayon terrestre moyen (m)
const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

export function haversine(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Cap initial de a vers b, en degrés [0, 360). */
export function bearing(a: LatLng, b: LatLng): number {
  const φ1 = toRad(a.lat);
  const φ2 = toRad(b.lat);
  const Δλ = toRad(b.lon - a.lon);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Point atteint depuis p en suivant un cap (degrés) sur une distance (m). */
export function destination(p: LatLng, bearingDeg: number, dist: number): LatLng {
  const δ = dist / R;
  const θ = toRad(bearingDeg);
  const φ1 = toRad(p.lat);
  const λ1 = toRad(p.lon);
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 =
    λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return { lat: toDeg(φ2), lon: ((toDeg(λ2) + 540) % 360) - 180 };
}

/** Différence angulaire signée dans [-180, 180]. */
export function angleDiff(a: number, b: number): number {
  return ((b - a + 540) % 360) - 180;
}

/** Décode une polyligne encodée (format Google, précision 6 pour Valhalla). */
export function decodePolyline(str: string, precision = 6): LatLng[] {
  const factor = 10 ** precision;
  const out: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  while (index < str.length) {
    for (const which of [0, 1]) {
      let result = 0;
      let shift = 0;
      let byte: number;
      do {
        if (index >= str.length) throw new Error('Polyligne tronquée');
        byte = str.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lon += delta;
    }
    out.push({ lat: lat / factor, lon: lon / factor });
  }
  return out;
}

export function encodePolyline(points: LatLng[], precision = 6): string {
  const factor = 10 ** precision;
  let prevLat = 0;
  let prevLon = 0;
  let out = '';
  const enc = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (n >= 0x20) {
      s += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    return s + String.fromCharCode(n + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * factor);
    const lon = Math.round(p.lon * factor);
    out += enc(lat - prevLat) + enc(lon - prevLon);
    prevLat = lat;
    prevLon = lon;
  }
  return out;
}

export function pathLength(points: LatLng[]): number {
  let d = 0;
  for (let i = 1; i < points.length; i++) d += haversine(points[i - 1], points[i]);
  return d;
}

export interface Resampled {
  pts: LatLng[];
  /** distance cumulée le long du tracé (m) pour chaque point */
  cum: number[];
}

/** Rééchantillonne un tracé à pas régulier (m). */
export function resample(points: LatLng[], step: number): Resampled {
  if (points.length === 0) return { pts: [], cum: [] };
  const pts: LatLng[] = [points[0]];
  const cum: number[] = [0];
  let carried = 0; // distance parcourue depuis le dernier point émis
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const seg = haversine(a, b);
    if (seg === 0) continue;
    let pos = step - carried; // position du prochain point dans ce segment
    while (pos <= seg) {
      const t = pos / seg;
      pts.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
      cum.push(total + pos);
      pos += step;
    }
    carried = (carried + seg) % step;
    total += seg;
  }
  const last = points[points.length - 1];
  if (haversine(pts[pts.length - 1], last) > step / 4) {
    pts.push(last);
    cum.push(total);
  }
  return { pts, cum };
}

export interface CurvatureMetrics {
  /** degrés de virage cumulés par km (hors changements de direction aux intersections) */
  turnDegPerKm: number;
  /** part du tracé (0-1) située dans des portions sinueuses */
  curvyRatio: number;
  /** indice synthétique 0-100 */
  index: number;
}

/**
 * Mesure de la sinuosité d'un tracé.
 * - Rééchantillonnage tous les 25 m, calcul du changement de cap entre segments.
 * - Les virages > 40° sur 25 m sont considérés comme des changements de direction
 *   à une intersection ou un rond-point (pas un virage de route) : non comptés.
 * - Une portion est « sinueuse » si le virage cumulé sur une fenêtre glissante de
 *   400 m atteint 60°.
 * - Indice = 50 % part sinueuse (saturée à 80 %) + 50 % degrés/km (saturé à 250).
 * Calibrage sur tracés réels : voir tests/unit/geo.test.ts et RAPPORT_TESTS.md.
 */
export function curvature(points: LatLng[]): CurvatureMetrics {
  const STEP = 25;
  const JUNCTION = 40; // > 40° sur 25 m : changement de direction à une intersection
  const { pts } = resample(points, STEP);
  if (pts.length < 4) return { turnDegPerKm: 0, curvyRatio: 0, index: 0 };
  const headings: number[] = [];
  for (let i = 1; i < pts.length; i++) headings.push(bearing(pts[i - 1], pts[i]));
  const turns: number[] = [0];
  for (let i = 1; i < headings.length; i++) {
    const d = Math.abs(angleDiff(headings[i - 1], headings[i]));
    turns.push(d > JUNCTION ? 0 : d);
  }
  const W = 16; // 16 × 25 m = 400 m
  let windowSum = 0;
  let curvySegs = 0;
  let total = 0;
  const curvy = new Uint8Array(turns.length);
  for (let i = 0; i < turns.length; i++) {
    windowSum += turns[i];
    total += turns[i];
    if (i >= W) windowSum -= turns[i - W];
    if (windowSum >= 60) {
      for (let j = Math.max(0, i - W + 1); j <= i; j++) curvy[j] = 1;
    }
  }
  for (let i = 0; i < curvy.length; i++) curvySegs += curvy[i];
  const km = (turns.length * STEP) / 1000;
  const turnDegPerKm = total / Math.max(km, 0.001);
  const curvyRatio = curvySegs / turns.length;
  const index = Math.round(
    100 * (0.5 * Math.min(1, curvyRatio / 0.8) + 0.5 * Math.min(1, turnDegPerKm / 250)),
  );
  return { turnDegPerKm: Math.round(turnDegPerKm), curvyRatio, index };
}

export interface OverlapResult {
  /** longueur de route empruntée plusieurs fois (m), comptée une seule fois */
  repeatedM: number;
  /** repeatedM / longueur totale */
  ratio: number;
  /** portions répétées (pour affichage) */
  zones: LatLng[][];
  /** portion répétée localisée à moins de 300 m du départ (tolérée, signalée) */
  nearStartM: number;
}

/** Projection locale équirectangulaire (m) autour d'une origine. */
function projector(origin: LatLng) {
  const k = Math.cos(toRad(origin.lat));
  return (p: LatLng) => ({
    x: toRad(p.lon - origin.lon) * R * k,
    y: toRad(p.lat - origin.lat) * R,
  });
}

/**
 * Détecte les tronçons parcourus plusieurs fois, dans le même sens ou en sens
 * inverse. Principe : tracé rééchantillonné tous les 20 m, indexation spatiale
 * par grille ; un point est « répété » s'il existe un autre point du tracé à
 * moins de 22 m mais éloigné de plus de 250 m le long du parcours. Les séries
 * de moins de 120 m (croisements, ronds-points) sont ignorées.
 */
export function overlap(points: LatLng[], opts: { startTolerance?: number } = {}): OverlapResult {
  const STEP = 20;
  const NEAR = 22;
  const MIN_GAP = 250;
  const MIN_RUN = 120;
  const startTol = opts.startTolerance ?? 300;
  const { pts, cum } = resample(points, STEP);
  const total = cum.length ? cum[cum.length - 1] : 0;
  if (pts.length < 3 || total === 0) return { repeatedM: 0, ratio: 0, zones: [], nearStartM: 0 };
  const proj = projector(pts[0]);
  const xy = pts.map(proj);
  const CELL = 40;
  const grid = new Map<string, number[]>();
  const key = (cx: number, cy: number) => cx + ':' + cy;
  xy.forEach((p, i) => {
    const k = key(Math.floor(p.x / CELL), Math.floor(p.y / CELL));
    const arr = grid.get(k);
    if (arr) arr.push(i);
    else grid.set(k, [i]);
  });
  const rep = new Uint8Array(pts.length);
  for (let i = 0; i < xy.length; i++) {
    const p = xy[i];
    const cx = Math.floor(p.x / CELL);
    const cy = Math.floor(p.y / CELL);
    search: for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const arr = grid.get(key(cx + dx, cy + dy));
        if (!arr) continue;
        for (const j of arr) {
          if (Math.abs(cum[i] - cum[j]) < MIN_GAP) continue;
          const q = xy[j];
          if ((p.x - q.x) ** 2 + (p.y - q.y) ** 2 <= NEAR * NEAR) {
            rep[i] = 1;
            break search;
          }
        }
      }
    }
  }
  const zones: LatLng[][] = [];
  let repeatedAll = 0;
  let nearStart = 0;
  const start = pts[0];
  let i = 0;
  while (i < rep.length) {
    if (!rep[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < rep.length && rep[j + 1]) j++;
    const len = cum[j] - cum[i] + STEP;
    if (len >= MIN_RUN) {
      // Partage point par point : seule la partie à moins de startTol du
      // départ est tolérée (sortie / entrée de ville), le reste est compté.
      let zone: LatLng[] = [];
      for (let k = i; k <= j; k++) {
        if (haversine(pts[k], start) <= startTol) {
          nearStart += STEP;
          if (zone.length) { zones.push(zone); zone = []; }
        } else {
          repeatedAll += STEP;
          zone.push(pts[k]);
        }
      }
      if (zone.length) zones.push(zone);
    }
    i = j + 1;
  }
  // chaque portion répétée est vue lors des deux passages : on divise par 2
  const repeatedM = repeatedAll / 2;
  return { repeatedM, ratio: repeatedM / total, zones, nearStartM: nearStart / 2 };
}

/** Distance minimale (m) d'un point à un tracé (approximation par sommets rééchantillonnés). */
export function distanceToPath(p: LatLng, path: LatLng[]): number {
  let best = Infinity;
  for (const q of path) best = Math.min(best, haversine(p, q));
  return best;
}

export function bbox(points: LatLng[]): [number, number, number, number] {
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const p of points) {
    if (p.lon < minLon) minLon = p.lon;
    if (p.lat < minLat) minLat = p.lat;
    if (p.lon > maxLon) maxLon = p.lon;
    if (p.lat > maxLat) maxLat = p.lat;
  }
  return [minLon, minLat, maxLon, maxLat];
}

export function isValidLatLng(p: unknown): p is LatLng {
  if (!p || typeof p !== 'object') return false;
  const { lat, lon } = p as Record<string, unknown>;
  return (
    typeof lat === 'number' && typeof lon === 'number' &&
    Number.isFinite(lat) && Number.isFinite(lon) &&
    lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180
  );
}

/**
 * Simplification Douglas-Peucker (tolérance en mètres). Réduit la taille des
 * tracés enregistrés et synchronisés sans altération visible.
 */
export function simplify(points: LatLng[], tolerance = 4): LatLng[] {
  if (points.length < 3) return points.slice();
  const proj = projector(points[0]);
  const xy = points.map(proj);
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  const tol2 = tolerance * tolerance;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const A = xy[a];
    const B = xy[b];
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const len2 = dx * dx + dy * dy;
    let maxD = -1;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const P = xy[i];
      let t = len2 ? ((P.x - A.x) * dx + (P.y - A.y) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = A.x + t * dx - P.x;
      const ey = A.y + t * dy - P.y;
      const d = ex * ex + ey * ey;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol2 && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}
