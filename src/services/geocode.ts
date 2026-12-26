/**
 * Recherche d'adresses et de lieux (Photon, données OpenStreetMap).
 * Politique d'usage du service public : usage raisonnable ; on limite donc
 * les appels (saisie temporisée par l'interface, 3 caractères minimum,
 * annulation des requêtes obsolètes).
 */
import type { LatLng } from '../core/geo';

export interface Place extends LatLng {
  label: string;
  detail: string;
}

export class GeocodeError extends Error {}

export class Geocoder {
  constructor(private baseUrl: string, private fetchImpl: typeof fetch = (...a) => fetch(...a)) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async search(q: string, near?: LatLng, signal?: AbortSignal): Promise<Place[]> {
    const query = q.trim().slice(0, 200);
    if (query.length < 3) return [];
    const params = new URLSearchParams({ q: query, limit: '6', lang: 'fr' });
    if (near) {
      params.set('lat', near.lat.toFixed(4));
      params.set('lon', near.lon.toFixed(4));
    }
    return this.get(`/api/?${params}`, signal);
  }

  async reverse(p: LatLng, signal?: AbortSignal): Promise<Place | null> {
    const params = new URLSearchParams({ lat: p.lat.toFixed(6), lon: p.lon.toFixed(6), lang: 'fr', limit: '1' });
    const r = await this.get(`/reverse?${params}`, signal).catch(() => []);
    return r[0] ?? null;
  }

  private async get(path: string, signal?: AbortSignal): Promise<Place[]> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.baseUrl + path, { signal });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      throw new GeocodeError('Recherche d’adresse indisponible (réseau).');
    }
    if (!res.ok) throw new GeocodeError(`Recherche d’adresse indisponible (HTTP ${res.status}).`);
    const json = (await res.json()) as { features?: any[] };
    return (json.features ?? []).flatMap((f) => {
      const [lon, lat] = f?.geometry?.coordinates ?? [];
      if (typeof lat !== 'number' || typeof lon !== 'number') return [];
      const pr = f.properties ?? {};
      const label = String(pr.name ?? pr.street ?? pr.city ?? 'Lieu').slice(0, 120);
      const detail = [pr.housenumber && pr.street ? `${pr.housenumber} ${pr.street}` : pr.street, pr.postcode, pr.city !== pr.name ? pr.city : null, pr.state, pr.country]
        .filter(Boolean).map(String).join(', ').slice(0, 200);
      return [{ lat, lon, label, detail }];
    });
  }
}
