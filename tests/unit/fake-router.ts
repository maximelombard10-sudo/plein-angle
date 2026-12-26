import { destination, haversine, type LatLng } from '../../src/core/geo';
import { routingError, type RouteRequest, type RouteResult, type Router } from '../../src/services/valhalla';

/**
 * Faux moteur déterministe : relie les points par des segments droits
 * (longueur × 1,3). Permet de tester la logique de sélection sans réseau.
 */
export class FakeRouter implements Router {
  calls: RouteRequest[] = [];
  constructor(public opts: { fail?: (req: RouteRequest, n: number) => boolean; shape?: (req: RouteRequest) => LatLng[]; speedKmh?: (req: RouteRequest) => number } = {}) {}
  async route(req: RouteRequest): Promise<RouteResult[]> {
    this.calls.push(req);
    if (this.opts.fail?.(req, this.calls.length)) throw routingError('no_route');
    const pts = this.opts.shape?.(req) ?? densify(req.locations);
    const len = (pts.reduce((a, p, i) => (i ? a + haversine(pts[i - 1], p) : 0), 0) / 1000) * 1.3;
    const speed = this.opts.speedKmh?.(req) ?? (Number(req.costing.use_highways) >= 0.5 ? 100 : 60);
    return [{ points: pts, polyline6: '', lengthKm: len, timeS: (len / speed) * 3600, hasHighway: Number(req.costing.use_highways) >= 0.5, hasToll: false, hasFerry: false, hasTimeRestrictions: false, legs: [{ lengthKm: len, timeS: (len / speed) * 3600 }] }];
  }
}

export function densify(locs: LatLng[], step = 200): LatLng[] {
  const out: LatLng[] = [locs[0]];
  for (let i = 1; i < locs.length; i++) {
    const a = locs[i - 1], b = locs[i];
    const d = haversine(a, b);
    const n = Math.max(1, Math.floor(d / step));
    for (let k = 1; k <= n; k++) out.push({ lat: a.lat + ((b.lat - a.lat) * k) / n, lon: a.lon + ((b.lon - a.lon) * k) / n });
  }
  return out;
}

export { destination };
