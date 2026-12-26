/**
 * Recherche d'adresses et de lieux (données OpenStreetMap).
 *
 * - Service principal : Photon (autocomplétion). Usage raisonnable : saisie
 *   temporisée par l'interface, 3 caractères minimum, annulation des requêtes
 *   obsolètes.
 * - Secours : Nominatim, utilisé seulement si Photon est indisponible.
 *   Sa politique d'usage interdit l'autocomplétion et limite à 1 requête/s :
 *   il n'est donc appelé que sur une recherche explicite (touche Entrée,
 *   bouton) ou un clic sur la carte, jamais pendant la frappe.
 *   https://operations.osmfoundation.org/policies/nominatim/
 */
import type { LatLng } from '../core/geo';

export interface Place extends LatLng {
  label: string;
  detail: string;
}

export class GeocodeError extends Error {
  /** vrai si une recherche explicite (Entrée) peut aboutir via le service de secours */
  constructor(message: string, readonly explicitSearchAvailable = false) { super(message); }
}

export interface SearchOptions { near?: LatLng; signal?: AbortSignal; explicit?: boolean }

const PRIMARY_COOLDOWN_MS = 5 * 60_000;
const FALLBACK_MIN_INTERVAL_MS = 1100;

export class Geocoder {
  private primaryDownUntil = 0;
  private lastFallbackAt = 0;
  private baseUrl: string;
  private fallbackUrl: string;

  constructor(
    baseUrl: string,
    fallbackUrl = '',
    private fetchImpl: typeof fetch = (...a) => fetch(...a),
    private now: () => number = () => Date.now(),
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.fallbackUrl = fallbackUrl.replace(/\/+$/, '');
  }

  /** Photon a échoué récemment : la saisie n'interroge plus que sur demande explicite. */
  get degraded() { return this.now() < this.primaryDownUntil; }

  async search(q: string, opts: SearchOptions = {}): Promise<Place[]> {
    const query = q.trim().slice(0, 200);
    if (query.length < 3) return [];
    if (!this.degraded) {
      const params = new URLSearchParams({ q: query, limit: '6', lang: 'fr' });
      if (opts.near) {
        params.set('lat', opts.near.lat.toFixed(4));
        params.set('lon', opts.near.lon.toFixed(4));
      }
      try {
        return await this.photon(`/api/?${params}`, opts.signal);
      } catch (e) {
        if (!(e instanceof GeocodeError) || !this.fallbackUrl) throw e;
        this.primaryDownUntil = this.now() + PRIMARY_COOLDOWN_MS;
      }
    }
    if (!this.fallbackUrl) throw new GeocodeError('Recherche d’adresse indisponible (réseau).');
    if (!opts.explicit) throw new GeocodeError('Suggestions indisponibles : appuyez sur Entrée pour rechercher.', true);
    const params = new URLSearchParams({ q: query, format: 'jsonv2', limit: '6', addressdetails: '1', 'accept-language': 'fr' });
    return this.nominatim(`/search?${params}`, opts.signal);
  }

  async reverse(p: LatLng, signal?: AbortSignal): Promise<Place | null> {
    if (!this.degraded) {
      const params = new URLSearchParams({ lat: p.lat.toFixed(6), lon: p.lon.toFixed(6), lang: 'fr', limit: '1' });
      try {
        return (await this.photon(`/reverse?${params}`, signal))[0] ?? null;
      } catch (e) {
        if (!(e instanceof GeocodeError) || !this.fallbackUrl) return null;
        this.primaryDownUntil = this.now() + PRIMARY_COOLDOWN_MS;
      }
    }
    if (!this.fallbackUrl) return null;
    const params = new URLSearchParams({ lat: p.lat.toFixed(6), lon: p.lon.toFixed(6), format: 'jsonv2', addressdetails: '1', zoom: '16', 'accept-language': 'fr' });
    try {
      const r = await this.nominatim(`/reverse?${params}`, signal);
      return r[0] ?? null;
    } catch {
      return null;
    }
  }

  private async fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, { signal });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      throw new GeocodeError('Recherche d’adresse indisponible (réseau).');
    }
    if (!res.ok) throw new GeocodeError(`Recherche d’adresse indisponible (HTTP ${res.status}).`);
    try {
      return await res.json();
    } catch {
      throw new GeocodeError('Recherche d’adresse indisponible (réponse invalide).');
    }
  }

  private async photon(path: string, signal?: AbortSignal): Promise<Place[]> {
    const json = (await this.fetchJson(this.baseUrl + path, signal)) as { features?: any[] };
    return (json?.features ?? []).flatMap((f) => {
      const [lon, lat] = f?.geometry?.coordinates ?? [];
      if (typeof lat !== 'number' || typeof lon !== 'number') return [];
      const pr = f.properties ?? {};
      const label = String(pr.name ?? pr.street ?? pr.city ?? 'Lieu').slice(0, 120);
      const detail = [pr.housenumber && pr.street ? `${pr.housenumber} ${pr.street}` : pr.street, pr.postcode, pr.city !== pr.name ? pr.city : null, pr.state, pr.country]
        .filter(Boolean).map(String).join(', ').slice(0, 200);
      return [{ lat, lon, label, detail }];
    });
  }

  private async nominatim(path: string, signal?: AbortSignal): Promise<Place[]> {
    const wait = this.lastFallbackAt + FALLBACK_MIN_INTERVAL_MS - this.now();
    if (wait > 0) await this.sleep(wait);
    this.lastFallbackAt = this.now();
    const json = await this.fetchJson(this.fallbackUrl + path, signal);
    const items = Array.isArray(json) ? json : json && typeof json === 'object' && !('error' in json) ? [json] : [];
    return items.flatMap((it: any) => {
      const lat = Number(it?.lat), lon = Number(it?.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return [];
      const a = it.address ?? {};
      const city = a.city ?? a.town ?? a.village ?? a.municipality;
      const label = String(it.name || (a.road ? [a.house_number, a.road].filter(Boolean).join(' ') : '') || city || 'Lieu').slice(0, 120);
      const detail = [a.road && it.name ? a.road : null, a.postcode, city !== label ? city : null, a.state, a.country]
        .filter(Boolean).map(String).join(', ').slice(0, 200);
      return [{ lat, lon, label, detail }];
    });
  }
}
