/**
 * Carte interactive (MapLibre GL + fond vectoriel OpenFreeMap, sans clé).
 * Expose une interface réduite au reste de l'application ; si WebGL est
 * indisponible, l'application reste utilisable (saisie par recherche).
 */
import * as maplibregl from 'maplibre-gl';
import type { Map as MLMap, Marker, MapMouseEvent, GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre v6 charge son « worker » depuis un fichier séparé : Vite le copie
// tel quel dans dist/assets et on lui indique son URL.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

maplibregl.setWorkerUrl(workerUrl);
import { bbox, type LatLng } from '../core/geo';
import { h } from './dom';

export interface MapPoint extends LatLng {
  id: string;
  kind: 'depart' | 'etape' | 'arrivee';
  label: string;
  generated: boolean;
  index?: number;
}

export interface MapCallbacks {
  onMapClick(p: LatLng, screen: { x: number; y: number }): void;
  onPointMoved(id: string, p: LatLng): void;
  onPointClick(id: string): void;
}

const EMPTY = { type: 'FeatureCollection' as const, features: [] };

export class MapView {
  map: MLMap | null = null;
  private markers = new Map<string, Marker>();
  private ready: Promise<void>;
  private pendingRoute: { route: LatLng[]; zones: LatLng[][] } | null = null;
  readonly available: boolean;

  constructor(container: HTMLElement, styleUrl: string, center: { lat: number; lon: number; zoom: number }, private cb: MapCallbacks) {
    this.available = supportsWebGL();
    if (!this.available) {
      container.append(h('div', { class: 'map-fallback', role: 'note' },
        'La carte nécessite WebGL, indisponible sur ce navigateur. Vous pouvez tout de même saisir vos points par recherche d’adresse.'));
      this.ready = Promise.resolve();
      return;
    }
    const map = new maplibregl.Map({
      container,
      style: styleUrl,
      center: [center.lon, center.lat],
      zoom: center.zoom,
      attributionControl: { compact: true },
      cooperativeGestures: false,
      dragRotate: false,
      pitchWithRotate: false,
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
    this.map = map;
    this.ready = new Promise((resolve) => {
      const init = () => {
        if (map.getSource('route')) return resolve();
        map.addSource('route', { type: 'geojson', data: EMPTY });
        map.addSource('zones', { type: 'geojson', data: EMPTY });
        map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#140a05', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 5, 14, 11], 'line-opacity': 0.9 } });
        map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ff6a2b', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3, 14, 6] } });
        map.addLayer({ id: 'zones-line', type: 'line', source: 'zones', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ffd23f', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 4, 14, 9], 'line-dasharray': [1, 1.2] } });
        resolve();
        if (this.pendingRoute) this.setRoute(this.pendingRoute.route, this.pendingRoute.zones);
      };
      map.on('load', init);
      // si le style distant ne se charge pas, on installe quand même les couches
      map.on('error', (e) => console.warn('Carte :', (e as unknown as { error?: Error }).error?.message ?? 'erreur'));
    });
    map.on('click', (e: MapMouseEvent) => {
      const target = e.originalEvent?.target as HTMLElement | null;
      if (target?.closest('.pa-marker')) return;
      this.cb.onMapClick({ lat: e.lngLat.lat, lon: e.lngLat.lng }, { x: e.point.x, y: e.point.y });
    });
  }

  get center(): LatLng | undefined {
    const c = this.map?.getCenter();
    return c ? { lat: c.lat, lon: c.lng } : undefined;
  }

  get view() {
    const m = this.map;
    return m ? { lat: m.getCenter().lat, lon: m.getCenter().lng, zoom: m.getZoom() } : null;
  }

  onMoveEnd(fn: () => void) {
    this.map?.on('moveend', fn);
  }

  setRoute(route: LatLng[], zones: LatLng[][] = []) {
    if (!this.map) return;
    const src = this.map.getSource('route') as GeoJSONSource | undefined;
    if (!src) {
      this.pendingRoute = { route, zones };
      return;
    }
    this.pendingRoute = null;
    src.setData(route.length ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: route.map((p) => [p.lon, p.lat]) } } : EMPTY);
    (this.map.getSource('zones') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: zones.filter((z) => z.length > 1).map((z) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: z.map((p) => [p.lon, p.lat]) } })),
    });
  }

  setPoints(points: MapPoint[]) {
    if (!this.map) return;
    const keep = new Set(points.map((p) => p.id));
    for (const [id, m] of this.markers) if (!keep.has(id)) { m.remove(); this.markers.delete(id); }
    for (const p of points) {
      let m = this.markers.get(p.id);
      const el = markerElement(p);
      if (m) {
        m.setLngLat([p.lon, p.lat]);
        const old = m.getElement();
        old.className = el.className;
        old.textContent = el.textContent;
        old.setAttribute('aria-label', el.getAttribute('aria-label') ?? '');
        old.title = el.title;
      } else {
        const mk = new maplibregl.Marker({ element: el, draggable: true, anchor: 'center' }).setLngLat([p.lon, p.lat]).addTo(this.map);
        m = mk;
        mk.on('dragend', () => {
          const ll = mk.getLngLat();
          this.cb.onPointMoved(p.id, { lat: ll.lat, lon: ll.lng });
        });
        el.addEventListener('click', (ev) => { ev.stopPropagation(); this.cb.onPointClick(p.id); });
        el.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); this.cb.onPointClick(p.id); } });
        this.markers.set(p.id, mk);
      }
    }
  }

  fit(points: LatLng[]) {
    if (!this.map || !points.length) return;
    if (points.length === 1) {
      this.map.easeTo({ center: [points[0].lon, points[0].lat], zoom: Math.max(this.map.getZoom(), 11) });
      return;
    }
    const [a, b, c, d] = bbox(points);
    const mobile = window.matchMedia('(max-width: 760px)').matches;
    // La carte occupe déjà l'espace restant à droite sur ordinateur. Sur mobile
    // mesurer le panneau réel (ouvert, mi-hauteur ou réduit), pas un offset fixe.
    const height = this.map.getContainer().clientHeight;
    const sheet = document.getElementById('panel')?.getBoundingClientRect().height ?? 0;
    const bottom = Math.min(sheet + 16, Math.max(16, height - 90));
    this.map.fitBounds([[a, b], [c, d]], {
      padding: mobile ? { top: 24, bottom, left: 24, right: 24 } : { top: 52, bottom: 52, left: 52, right: 52 },
      duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600,
      maxZoom: 14,
    });
  }

  resize() {
    this.map?.resize();
  }

  whenReady() {
    return this.ready;
  }
}

function markerElement(p: MapPoint): HTMLElement {
  const text = p.kind === 'depart' ? 'D' : p.kind === 'arrivee' ? 'A' : String(p.index ?? '');
  const name = p.kind === 'depart' ? 'Départ' : p.kind === 'arrivee' ? 'Arrivée' : `Étape ${p.index ?? ''}`;
  return h('div', {
    class: `pa-marker pa-${p.kind}${p.generated ? ' pa-generated' : ''}`,
    role: 'button',
    tabindex: 0,
    'aria-label': `${name}${p.label ? ' : ' + p.label : ''}. Glisser pour déplacer, Entrée pour les options.`,
    title: `${name}${p.label ? ' — ' + p.label : ''}`,
  }, text);
}

function supportsWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}
