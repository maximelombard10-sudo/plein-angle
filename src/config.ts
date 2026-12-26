/**
 * Configuration d'exécution, lue dans /config.json au démarrage (modifiable
 * après déploiement sans recompiler). Ne doit contenir AUCUN secret : seul
 * l'identifiant public d'application Microsoft peut y figurer.
 */
export interface AppConfig {
  routingUrl: string;
  geocoderUrl: string;
  /** secours si geocoderUrl est indisponible (Nominatim : recherche explicite uniquement) ; vide = aucun */
  geocoderFallbackUrl: string;
  mapStyleUrl: string;
  defaultCenter: { lat: number; lon: number; zoom: number };
  onedrive: { clientId: string; authority: string };
}

export const DEFAULT_CONFIG: AppConfig = {
  routingUrl: 'https://valhalla1.openstreetmap.de',
  geocoderUrl: 'https://photon.komoot.io',
  geocoderFallbackUrl: 'https://nominatim.openstreetmap.org',
  mapStyleUrl: 'https://tiles.openfreemap.org/styles/dark',
  defaultCenter: { lat: 46.6, lon: 2.5, zoom: 5.2 },
  onedrive: { clientId: '', authority: 'https://login.microsoftonline.com/common' },
};

const httpsUrl = (v: unknown): v is string => {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === 'localhost');
  } catch {
    return false;
  }
};

export function parseConfig(raw: unknown): AppConfig {
  const c = structuredClone(DEFAULT_CONFIG);
  if (!raw || typeof raw !== 'object') return c;
  const r = raw as Record<string, any>;
  if (httpsUrl(r.routingUrl)) c.routingUrl = r.routingUrl;
  if (httpsUrl(r.geocoderUrl)) c.geocoderUrl = r.geocoderUrl;
  if (r.geocoderFallbackUrl === '' || httpsUrl(r.geocoderFallbackUrl)) c.geocoderFallbackUrl = r.geocoderFallbackUrl;
  if (httpsUrl(r.mapStyleUrl)) c.mapStyleUrl = r.mapStyleUrl;
  const d = r.defaultCenter;
  if (d && [d.lat, d.lon, d.zoom].every((x) => typeof x === 'number' && Number.isFinite(x))) c.defaultCenter = { lat: d.lat, lon: d.lon, zoom: d.zoom };
  const od = r.onedrive;
  if (od && typeof od.clientId === 'string' && /^[0-9a-f-]{36}$/i.test(od.clientId)) c.onedrive.clientId = od.clientId;
  if (od && httpsUrl(od.authority) && new URL(od.authority).hostname === 'login.microsoftonline.com') c.onedrive.authority = od.authority;
  return c;
}

export async function loadConfig(): Promise<AppConfig> {
  try {
    const res = await fetch(new URL('config.json', document.baseURI), { cache: 'no-cache' });
    if (!res.ok) return DEFAULT_CONFIG;
    return parseConfig(await res.json());
  } catch {
    return DEFAULT_CONFIG;
  }
}
