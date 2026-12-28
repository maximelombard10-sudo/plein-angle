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

const TERRAIN_ID = 'pa-terrain';
const SHADE_ID = 'pa-shade';
const PERSPECTIVE_KEY = 'plein-angle:map-3d';
const PITCH_3D = 48;
const TERRAIN_MIN_ZOOM = 7;
const motionDuration = (ms: number) => matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ms;

const EMPTY = { type: 'FeatureCollection' as const, features: [] };

export class MapView {
  map: MLMap | null = null;
  private markers = new Map<string, Marker>();
  private ready: Promise<void>;
  private pendingRoute: { route: LatLng[]; zones: LatLng[][] } | null = null;
  readonly available: boolean;
  private perspective = true;
  private terrainReady = false;
  private terrainErrors = 0;
  private mapModeControl: HTMLElement | null = null;
  private lastFit: LatLng[] = [];
  private controlsReady = false;

  constructor(container: HTMLElement, styleUrl: string, center: { lat: number; lon: number; zoom: number }, private cb: MapCallbacks) {
    this.available = supportsWebGL();
    if (!this.available) {
      container.append(h('div', { class: 'map-fallback', role: 'note' },
        'La carte nécessite WebGL, indisponible sur ce navigateur. Vous pouvez tout de même saisir vos points par recherche d’adresse.'));
      this.ready = Promise.resolve();
      return;
    }
    try { this.perspective = localStorage.getItem(PERSPECTIVE_KEY) !== 'false'; } catch { /* preference facultative */ }
    const map = new maplibregl.Map({
      container,
      style: styleUrl,
      center: [center.lon, center.lat],
      zoom: center.zoom,
      attributionControl: { compact: true },
      cooperativeGestures: false,
      pitch: this.perspective ? PITCH_3D : 0,
      maxPitch: 60,
      dragRotate: true,
      pitchWithRotate: true,
    });
    // Les gestes de rotation restent accessibles en relief ; la boussole remet le nord.
    if (!this.perspective) { map.touchZoomRotate.disableRotation(); map.touchPitch.disable(); map.dragRotate.disable(); }
    map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: false }), 'top-right');
    const mode = h('div', { class: 'pa-map-modes maplibregl-ctrl', role: 'group', 'aria-label': 'Vue de la carte' },
      h('button', { type: 'button', class: 'pa-mode', 'data-perspective': '2d', 'aria-pressed': 'false', title: 'Carte à plat' }, '2D'),
      h('button', { type: 'button', class: 'pa-mode', 'data-perspective': '3d', 'aria-pressed': 'true', title: 'Carte en relief 3D' }, '3D'));
    this.mapModeControl = mode;
    this.refreshModeControl();
    mode.querySelectorAll<HTMLButtonElement>('button').forEach(b => {
      b.disabled = true;
      b.addEventListener('click', () => this.setPerspective(b.dataset.perspective === '3d'));
    });
    map.addControl({ onAdd: () => mode, onRemove: () => mode.remove() }, 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
    this.map = map;
    this.ready = new Promise((resolve) => {
      const init = () => {
        if (map.getSource('route')) return resolve();
        this.styleBasemap();
        map.addSource('route', { type: 'geojson', data: EMPTY });
        map.addSource('zones', { type: 'geojson', data: EMPTY });
        map.addLayer({ id: 'route-glow', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ff762e', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 6, 14, 17], 'line-opacity': 0.18, 'line-blur': 5 } });
        map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#140a05', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 5, 14, 11], 'line-opacity': 0.9 } });
        map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ff6a2b', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3, 14, 6] } });
        map.addLayer({ id: 'zones-line', type: 'line', source: 'zones', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ffd23f', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 4, 14, 9], 'line-dasharray': [1, 1.2] } });
        this.controlsReady = true;
        this.mapModeControl?.querySelectorAll<HTMLButtonElement>('button').forEach(b => b.disabled = false);
        this.syncTerrain();
        resolve();
        if (this.pendingRoute) this.setRoute(this.pendingRoute.route, this.pendingRoute.zones);
      };
      map.on('load', init);
      map.on('zoomend', () => this.syncTerrain());
      map.on('sourcedata', e => {
        if (e.sourceId === TERRAIN_ID && e.sourceDataType === 'content' && e.tile) this.terrainReady = true;
      });
      map.on('error', e => {
        const error = e as unknown as { sourceId?: string; error?: Error };
        // En cas d'échec du service relief, revenir à la perspective simple ; le
        // calcul d'itinéraire et la carte vectorielle restent disponibles.
        if (error.sourceId === TERRAIN_ID && !this.terrainReady && ++this.terrainErrors >= 3) {
          this.disableTerrain();
          this.mapModeControl?.classList.add('terrain-offline');
          this.refreshModeControl();
        }
        console.warn('Carte :', error.error?.message ?? 'erreur');
      });
    });
    map.on('click', (e: MapMouseEvent) => {
      const target = e.originalEvent?.target as HTMLElement | null;
      if (target?.closest('.pa-marker')) return;
      this.cb.onMapClick({ lat: e.lngLat.lat, lon: e.lngLat.lng }, { x: e.point.x, y: e.point.y });
    });
  }

  /** Palette lisible sur une carte sombre, sans modifier la géométrie des données. */
  private styleBasemap() {
    const m = this.map;
    if (!m) return;
    const set = (id: string, key: 'background-color' | 'fill-color' | 'line-color', val: string) => {
      if (m.getLayer(id)) m.setPaintProperty(id, key, val);
    };
    set('background', 'background-color', '#1b2428');
    set('water', 'fill-color', '#253f4c');
    set('waterway', 'line-color', '#345664');
    set('landuse_park', 'fill-color', '#283a32');
    set('landuse_residential', 'fill-color', '#323a3e');
    set('highway_path', 'line-color', '#3b4548');
    set('highway_minor', 'line-color', '#3b4649');
    set('highway_major_inner', 'line-color', '#56636a');
    set('highway_major_subtle', 'line-color', '#4b575d');
    set('highway_motorway_subtle', 'line-color', '#49555b');
    for (const layer of m.getStyle().layers ?? []) {
      if (layer.type === 'symbol' && layer.layout?.['text-field']) {
        m.setPaintProperty(layer.id, 'text-color', '#b6c1c5');
        m.setPaintProperty(layer.id, 'text-halo-color', '#162024');
        m.setPaintProperty(layer.id, 'text-halo-width', 1);
      }
    }
  }

  private refreshModeControl() {
    this.mapModeControl?.querySelectorAll<HTMLButtonElement>('button').forEach(b => {
      const active = (b.dataset.perspective === '3d') === this.perspective;
      b.setAttribute('aria-pressed', String(active));
      if (b.dataset.perspective === '3d') b.title = this.mapModeControl?.classList.contains('terrain-offline')
        ? 'Perspective 3D — relief indisponible temporairement' : 'Carte en relief 3D';
    });
  }

  private syncTerrain() {
    const m = this.map;
    if (!m || !this.controlsReady) return;
    if (this.perspective && m.getZoom() >= TERRAIN_MIN_ZOOM && !this.mapModeControl?.classList.contains('terrain-offline')) this.enableTerrain();
    else if (m.getZoom() < TERRAIN_MIN_ZOOM || !this.perspective) this.disableTerrain();
  }

  private enableTerrain() {
    const m = this.map;
    if (!m || m.getTerrain()) return;
    try {
      if (!m.getSource(TERRAIN_ID)) {
        m.addSource(TERRAIN_ID, {
          type: 'raster-dem', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'],
          tileSize: 512, maxzoom: 12, encoding: 'terrarium',
          attribution: '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener noreferrer">© Mapterhorn</a>',
        });
      }
      this.terrainErrors = 0;
      this.terrainReady = false;
      m.setTerrain({ source: TERRAIN_ID, exaggeration: 1 });
      // Une source plus légère séparée pour les ombres, sous les routes et noms.
      if (!m.getSource(SHADE_ID)) {
        m.addSource(SHADE_ID, { type: 'raster-dem', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'], tileSize: 512, maxzoom: 10, encoding: 'terrarium' });
        const before = m.getLayer('waterway') ? 'waterway' : 'route-glow';
        m.addLayer({ id: SHADE_ID, type: 'hillshade', source: SHADE_ID, paint: {
          'hillshade-exaggeration': .45, 'hillshade-shadow-color': '#080d10',
          'hillshade-highlight-color': '#c4d2d4', 'hillshade-accent-color': '#304740',
        } }, before);
      }
      this.mapModeControl?.classList.remove('terrain-offline');
    } catch { this.mapModeControl?.classList.add('terrain-offline'); }
  }

  private disableTerrain() {
    const m = this.map;
    try {
      if (m?.getTerrain()) m.setTerrain(null);
      if (m?.getLayer(SHADE_ID)) m.removeLayer(SHADE_ID);
      if (m?.getSource(SHADE_ID)) m.removeSource(SHADE_ID);
      if (m?.getSource(TERRAIN_ID)) m.removeSource(TERRAIN_ID);
    } catch { /* carte prête ou arrêt en cours */ }
  }

  private setPerspective(enabled: boolean) {
    const m = this.map;
    if (!m || !this.controlsReady) return;
    if (this.perspective === enabled && !this.mapModeControl?.classList.contains('terrain-offline')) return;
    this.perspective = enabled;
    try { localStorage.setItem(PERSPECTIVE_KEY, String(enabled)); } catch { /* preference facultative */ }
    if (enabled) {
      this.mapModeControl?.classList.remove('terrain-offline');
      this.syncTerrain();
      m.touchZoomRotate.enableRotation(); m.touchPitch.enable(); m.dragRotate.enable();
    } else {
      this.disableTerrain();
      m.touchZoomRotate.disableRotation(); m.touchPitch.disable(); m.dragRotate.disable();
    }
    this.refreshModeControl();
    if (this.lastFit.length > 1) this.fit(this.lastFit);
    else m.easeTo({ pitch: enabled ? PITCH_3D : 0, bearing: 0, duration: motionDuration(450) });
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
    if (!route.length) this.lastFit = [];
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
    this.lastFit = points;
    if (points.length === 1) {
      this.map.easeTo({ center: [points[0].lon, points[0].lat], zoom: Math.max(this.map.getZoom(), 11), pitch: this.perspective ? PITCH_3D : 0, duration: motionDuration(450) });
      return;
    }
    const [a, b, c, d] = bbox(points);
    const mobile = window.matchMedia('(max-width: 760px)').matches;
    // Le panneau flotte au-dessus de la carte. Cadrer dans l'espace réellement visible.
    const height = this.map.getContainer().clientHeight;
    const panel = document.getElementById('panel')?.getBoundingClientRect();
    const sheet = panel?.height ?? 0;
    const bottom = Math.min(sheet + 24, Math.max(24, height - 112));
    const left = Math.min((panel?.right ?? 0) + 32, Math.max(32, this.map.getContainer().clientWidth - 180));
    this.map.fitBounds([[a, b], [c, d]], {
      padding: mobile ? { top: 24, bottom, left: 20, right: 82 } : { top: 52, bottom: 52, left, right: 64 },
      pitch: this.perspective ? PITCH_3D : 0, bearing: 0,
      duration: motionDuration(600),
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
