/**
 * Client du moteur de routage Valhalla (instance publique FOSSGIS par défaut).
 * - File d'attente avec intervalle minimal entre requêtes (politique FOSSGIS :
 *   1 requête/s maximum).
 * - Délai d'expiration, nouvelles tentatives avec attente croissante sur
 *   erreurs réseau, 429 et 5xx.
 * - Erreurs typées et messages en français.
 */
import { decodePolyline, type LatLng } from '../core/geo';

export type RouteLocationType = 'break' | 'through' | 'via' | 'break_through';

export interface SearchFilter {
  min_road_class?: string;
  max_road_class?: string;
  exclude_ramp?: boolean;
  exclude_tunnel?: boolean;
}

export type RouteLocation = LatLng & { type?: RouteLocationType; filter?: SearchFilter };

export interface RouteRequest {
  locations: RouteLocation[];
  costing: Record<string, number | boolean>;
  alternates?: number;
  excludeLocations?: LatLng[];
}

export interface RouteResult {
  points: LatLng[];
  polyline6: string;
  lengthKm: number;
  timeS: number;
  hasHighway: boolean;
  hasToll: boolean;
  hasFerry: boolean;
  hasTimeRestrictions: boolean;
  legs: Array<{ lengthKm: number; timeS: number }>;
}

export interface EdgeStats {
  /** km par catégorie de revêtement / classe de route */
  unpavedKm: number;
  byRoadClass: Record<string, number>;
  totalKm: number;
}

export type RoutingErrorCode =
  | 'network' | 'timeout' | 'no_route' | 'rate_limit' | 'server' | 'bad_request' | 'aborted';

export class RoutingError extends Error {
  constructor(public code: RoutingErrorCode, message: string, public detail?: string) {
    super(message);
    this.name = 'RoutingError';
  }
}

export interface Router {
  route(req: RouteRequest, signal?: AbortSignal): Promise<RouteResult[]>;
  edgeStats?(polyline6: string, signal?: AbortSignal): Promise<EdgeStats | null>;
}

export interface ValhallaOptions {
  baseUrl: string;
  minIntervalMs?: number;
  timeoutMs?: number;
  retries?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const MESSAGES: Record<RoutingErrorCode, string> = {
  network: 'Le service de calcul d’itinéraire est injoignable. Vérifiez votre connexion internet.',
  timeout: 'Le service de calcul d’itinéraire ne répond pas (délai dépassé).',
  no_route: 'Aucun itinéraire praticable à moto n’a été trouvé entre ces points.',
  rate_limit: 'Le service de calcul est momentanément saturé. Réessayez dans quelques secondes.',
  server: 'Le service de calcul d’itinéraire rencontre une erreur. Réessayez plus tard.',
  bad_request: 'La demande d’itinéraire est invalide.',
  aborted: 'Calcul annulé.',
};

export function routingError(code: RoutingErrorCode, detail?: string): RoutingError {
  return new RoutingError(code, MESSAGES[code], detail);
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class ValhallaClient implements Router {
  private queue: Promise<unknown> = Promise.resolve();
  private last = -Infinity;
  private readonly o: Required<Omit<ValhallaOptions, 'fetchImpl'>> & { fetchImpl: typeof fetch };

  constructor(opts: ValhallaOptions) {
    this.o = {
      minIntervalMs: 1100,
      timeoutMs: 25000,
      retries: 2,
      sleep: defaultSleep,
      now: () => Date.now(),
      ...opts,
      fetchImpl: opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a)),
      baseUrl: opts.baseUrl.replace(/\/+$/, ''),
    };
  }

  /** Annule l'attente côté appelant sans laisser de rejet non géré. */
  private abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    return new Promise<T>((resolve, reject) => {
      const abort = () => { cleanup(); reject(routingError('aborted')); };
      const cleanup = () => signal.removeEventListener('abort', abort);
      signal.addEventListener('abort', abort, { once: true });
      promise.then((value) => { cleanup(); resolve(value); }, (err) => { cleanup(); reject(err); });
      if (signal.aborted) abort();
    });
  }

  /** Exécute fn en respectant l'intervalle minimal entre requêtes réellement envoyées. */
  private schedule<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const run = async () => {
      if (signal?.aborted) throw routingError('aborted');
      const wait = this.last + this.o.minIntervalMs - this.o.now();
      if (wait > 0) await this.abortable(this.o.sleep(wait), signal);
      if (signal?.aborted) throw routingError('aborted');
      this.last = this.o.now();
      return fn();
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return this.abortable(p, signal);
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<any> {
    let attempt = 0;
    for (;;) {
      if (signal?.aborted) throw routingError('aborted');
      try {
        return await this.schedule(() => this.postOnce(path, body, signal), signal);
      } catch (e) {
        const err = e instanceof RoutingError ? e : routingError('network', String(e));
        const retriable = err.code === 'network' || err.code === 'timeout' || err.code === 'rate_limit' || err.code === 'server';
        if (!retriable || attempt >= this.o.retries) throw err;
        attempt++;
        await this.abortable(this.o.sleep(err.code === 'rate_limit' ? 3000 * attempt : 1000 * attempt), signal);
      }
    }
  }

  private async postOnce(path: string, body: unknown, signal?: AbortSignal): Promise<any> {
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onAbort);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, this.o.timeoutMs);
    let res: Response;
    let json: any = null;
    try {
      if (signal?.aborted) throw routingError('aborted');
      res = await this.o.fetchImpl(this.o.baseUrl + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      // Le délai couvre aussi la réception du corps, pas seulement les en-têtes.
      try {
        json = await res.json();
      } catch (e) {
        if (ctrl.signal.aborted) throw e;
        if (res.ok) throw routingError('server', 'Réponse non JSON');
      }
      if (ctrl.signal.aborted) throw routingError(timedOut ? 'timeout' : 'aborted');
    } catch (e) {
      if (signal?.aborted) throw routingError('aborted');
      if (timedOut) throw routingError('timeout');
      if (e instanceof RoutingError) throw e;
      throw routingError('network', String(e));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    if (res.ok) return json;
    if (res.status === 429) throw routingError('rate_limit');
    if (res.status >= 500) throw routingError('server', `HTTP ${res.status}`);
    // Valhalla : 442 = aucun chemin, 171 = aucun tronçon proche, 170/154 = distance excessive
    const code = json?.error_code;
    if ([442, 443, 171, 172].includes(code)) throw routingError('no_route', json?.error);
    if (code === 154 || code === 150) {
      throw new RoutingError('bad_request', 'Distance trop importante pour le service de calcul public.', json?.error);
    }
    throw routingError('bad_request', json?.error ?? `HTTP ${res.status}`);
  }

  async route(req: RouteRequest, signal?: AbortSignal): Promise<RouteResult[]> {
    const body: Record<string, unknown> = {
      locations: req.locations.map((l) => ({
        lat: round6(l.lat),
        lon: round6(l.lon),
        type: l.type ?? 'break',
        ...(l.filter ? { search_filter: l.filter } : {}),
      })),
      costing: 'motorcycle',
      costing_options: { motorcycle: req.costing },
      units: 'kilometers',
      directions_type: 'none',
      language: 'fr-FR',
    };
    if (req.alternates && req.locations.length === 2) body.alternates = req.alternates;
    if (req.excludeLocations?.length) {
      body.exclude_locations = req.excludeLocations.map((p) => ({ lat: round6(p.lat), lon: round6(p.lon) }));
    }
    const json = await this.post('/route', body, signal);
    const trips = [json?.trip, ...((json?.alternates ?? []) as any[]).map((a) => a?.trip)].filter(Boolean);
    if (!trips.length) throw routingError('no_route');
    return trips.map(parseTrip);
  }

  /** Statistiques de revêtement et de classes de route (trace_attributes). */
  async edgeStats(polyline6: string, signal?: AbortSignal): Promise<EdgeStats | null> {
    const json = await this.post(
      '/trace_attributes',
      {
        encoded_polyline: polyline6,
        shape_match: 'walk_or_snap',
        costing: 'motorcycle',
        filters: { attributes: ['edge.length', 'edge.surface', 'edge.road_class', 'edge.unpaved'], action: 'include' },
      },
      signal,
    );
    const edges: any[] = json?.edges ?? [];
    if (!edges.length) return null;
    const stats: EdgeStats = { unpavedKm: 0, byRoadClass: {}, totalKm: 0 };
    for (const e of edges) {
      const len = Number(e.length) || 0;
      stats.totalKm += len;
      if (e.unpaved === true || ['dirt', 'gravel', 'path', 'impassable'].includes(e.surface)) stats.unpavedKm += len;
      const rc = String(e.road_class ?? 'inconnue');
      stats.byRoadClass[rc] = (stats.byRoadClass[rc] ?? 0) + len;
    }
    return stats;
  }
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

export function parseTrip(trip: any): RouteResult {
  const legs: any[] = trip?.legs ?? [];
  if (!legs.length) throw routingError('no_route');
  const points: LatLng[] = [];
  for (const leg of legs) {
    const pts = decodePolyline(String(leg.shape ?? ''), 6);
    if (points.length && pts.length) pts.shift();
    points.push(...pts);
  }
  const s = trip.summary ?? {};
  return {
    points,
    polyline6: '', // rempli à la demande (encodage du tracé complet)
    lengthKm: Number(s.length) || 0,
    timeS: Number(s.time) || 0,
    hasHighway: !!s.has_highway,
    hasToll: !!s.has_toll,
    hasFerry: !!s.has_ferry,
    hasTimeRestrictions: !!s.has_time_restrictions,
    legs: legs.map((l) => ({ lengthKm: Number(l.summary?.length) || 0, timeS: Number(l.summary?.time) || 0 })),
  };
}
