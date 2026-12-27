/**
 * Contrôleur principal : état de la sortie en cours, actions utilisateur,
 * rendu des panneaux. Les modules métier (planner, store, sync) ne dépendent
 * pas de ce fichier.
 */
import { decodePolyline, haversine, simplify, encodePolyline, type LatLng } from './core/geo';
import { formatDuration, formatKm, planItinerary, planLoop, type PlanResult, type PlanTarget } from './core/planner';
import { PROFILE_IDS, PROFILES, type ProfileId } from './core/profiles';
import type { AppConfig } from './config';
import { exportDocument, mergeImport, readImport, safeFileName, toGpx, APP_VERSION } from './data/io';
import { newId, nowIso, ValidationError, type Mode, type Outing, type StoredRoute, type Waypoint } from './data/schema';
import { Store, StorageFullError } from './data/store';
import { Geocoder } from './services/geocode';
import { RoutingError, ValhallaClient } from './services/valhalla';
import type { SyncManager, SyncView } from './sync/manager';
import { $, announce, clear, confirmDialog, downloadFile, formatDate, h, icon, openDialog, promptDialog, toast } from './ui/dom';
import { MapView, type MapPoint } from './ui/map';
import { PlaceInput } from './ui/place-input';

type WP = Waypoint;
type View = 'plan' | 'outings' | 'data';

interface Draft {
  id: string | null;
  name: string;
  notes: string;
  mode: Mode;
  profile: ProfileId;
  targetType: 'distance' | 'duration';
  distanceKm: number;
  durationMin: number;
  useTarget: boolean;
  returnToStart: boolean;
  heading: number | null;
  start: WP | null;
  end: WP | null;
  vias: WP[];
  /** l'utilisateur a modifié les points générés : recalcul exact */
  locked: boolean;
  variant: number;
  route: StoredRoute | null;
  zones: LatLng[][];
  dirty: boolean;
}

const HEADINGS: Array<[string, number | null]> = [
  ['Toutes directions', null], ['Nord', 0], ['Nord-Est', 45], ['Est', 90], ['Sud-Est', 135],
  ['Sud', 180], ['Sud-Ouest', 225], ['Ouest', 270], ['Nord-Ouest', 315],
];

const VIEW_KEY = 'plein-angle:view';

export class App {
  private router: ValhallaClient;
  private geocoder: Geocoder;
  private map!: MapView;
  private draft: Draft;
  private view: View = 'plan';
  private busy: AbortController | null = null;
  private surfaceCheck: AbortController | null = null;
  private pickTarget: 'start' | 'end' | 'via' | null = null;
  private startInput!: PlaceInput;
  private endInput!: PlaceInput;
  private sync: SyncManager | null = null;

  constructor(private cfg: AppConfig, private store: Store, private persistent: boolean) {
    this.router = new ValhallaClient({ baseUrl: cfg.routingUrl });
    this.geocoder = new Geocoder(cfg.geocoderUrl, cfg.geocoderFallbackUrl);
    const s = store.settings;
    this.draft = this.emptyDraft(s.defaultMode, s.defaultProfile);
  }

  private emptyDraft(mode: Mode = 'boucle', profile: ProfileId = 'sinueux'): Draft {
    return {
      id: null, name: '', notes: '', mode, profile, targetType: 'distance', distanceKm: 120, durationMin: 150,
      useTarget: mode === 'boucle', returnToStart: false, heading: null, start: null, end: null, vias: [],
      locked: false, variant: 0, route: null, zones: [], dirty: false,
    };
  }

  /* ============================== Démarrage ============================== */

  mount() {
    let view = this.cfg.defaultCenter;
    try {
      const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null');
      if (v && [v.lat, v.lon, v.zoom].every((x: unknown) => typeof x === 'number' && Number.isFinite(x))) view = v;
    } catch { /* vue par défaut */ }
    this.map = new MapView($('#map'), this.cfg.mapStyleUrl, view, {
      onMapClick: (p, screen) => this.onMapClick(p, screen),
      onPointMoved: (id, p) => this.onPointMoved(id, p),
      onPointClick: (id) => this.onPointClick(id),
    });
    this.map.onMoveEnd(() => {
      const v = this.map.view;
      try { if (v) localStorage.setItem(VIEW_KEY, JSON.stringify(v)); } catch { /* ignoré */ }
    });
    document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) =>
      b.addEventListener('click', () => this.show(b.dataset.view as View)));
    $('#sheet-toggle').addEventListener('click', () => this.toggleSheet());
    this.buildPlanView();
    this.renderOutings();
    this.store.subscribe(() => { this.renderOutings(); this.updateCount(); if (this.view === 'data') this.renderData(); });
    this.updateCount();
    this.updateSummary();
    if (!this.persistent) toast('Stockage local indisponible (navigation privée stricte ?) : vos sorties ne seront pas conservées après fermeture. Pensez à exporter.', 'warn', undefined, 12000);
    if (this.store.startupNotice) toast(this.store.startupNotice, 'info', undefined, 10000);
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.closeMapMenu(); });
    window.addEventListener('beforeunload', (e) => { if (this.draft.dirty && this.draft.route) e.preventDefault(); });
  }

  attachSync(sync: SyncManager) {
    this.sync = sync;
    sync.subscribe((v) => this.renderSyncBadge(v));
  }

  private show(view: View) {
    this.view = view;
    for (const v of ['plan', 'outings', 'data'] as View[]) {
      $(`#view-${v}`).hidden = v !== view;
      document.querySelector(`[data-view="${v}"]`)?.setAttribute('aria-current', v === view ? 'page' : 'false');
    }
    $('#plan-footer').hidden = view !== 'plan';
    if (view === 'data') this.renderData();
    if (this.isMobile()) this.setSheet('open');
    $(`#view-${view}`).querySelector<HTMLElement>('h2')?.focus();
  }

  private isMobile() {
    return window.matchMedia('(max-width: 760px)').matches;
  }

  /** Panneau mobile : ouvert pour la saisie, mi-hauteur pour les résultats, réduit pour la carte. */
  private setSheet(state: 'open' | 'mid' | 'closed') {
    const b = document.body.classList;
    b.toggle('sheet-open', state === 'open');
    b.toggle('sheet-mid', state === 'mid');
    $('#sheet-toggle').setAttribute('aria-expanded', String(state !== 'closed'));
    setTimeout(() => this.map.resize(), 260);
  }

  private scrollPanelTo(el: HTMLElement, block: 'start' | 'nearest' = 'start') {
    const body = $('#panel-body');
    const outer = body.getBoundingClientRect();
    const inner = el.getBoundingClientRect();
    const delta = block === 'start' || inner.top < outer.top ? inner.top - outer.top
      : Math.max(0, inner.bottom - outer.bottom);
    body.scrollTo({ top: body.scrollTop + delta, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  private toggleSheet() {
    const b = document.body.classList;
    this.setSheet(b.contains('sheet-open') || b.contains('sheet-mid') ? 'closed' : 'open');
  }

  private updateSummary() {
    const r = this.draft.route;
    $('#sheet-summary').textContent = r
      ? `${formatKm(r.distanceKm)} · ${formatDuration(r.durationMin * 60)} · sinuosité ${r.sinuosity} — ouvrir`
      : 'Ouvrir le panneau de planification';
  }

  private updateCount() {
    const n = this.store.outings.length;
    $('#outings-count').textContent = n ? String(n) : '';
  }

  /* ============================ Planification ============================ */

  private buildPlanView() {
    const root = $('#view-plan');
    clear(root);
    const d = this.draft;
    const near = () => this.map.center;

    this.startInput = new PlaceInput({
      label: 'Départ', placeholder: 'Ville, adresse, lieu…', geocoder: this.geocoder, near,
      onPick: (p) => this.setPoint('start', p, p.label),
      onClear: () => { this.draft.start = null; this.invalidate(); },
      onLocate: () => this.locate(),
      onPickOnMap: () => this.armPick('start'),
    });
    this.endInput = new PlaceInput({
      label: 'Arrivée', placeholder: 'Destination…', geocoder: this.geocoder, near,
      onPick: (p) => this.setPoint('end', p, p.label),
      onClear: () => { this.draft.end = null; this.invalidate(); },
      onPickOnMap: () => this.armPick('end'),
    });
    if (d.start) this.startInput.value = d.start.label;
    if (d.end) this.endInput.value = d.end.label;

    const modeGroup = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Type de sortie' });
    for (const [m, label, ic] of [['boucle', 'Boucle', 'loop'], ['itineraire', 'Itinéraire', 'route']] as const) {
      const id = `mode-${m}`;
      const input = h('input', { type: 'radio', name: 'mode', id, value: m, checked: d.mode === m }) as HTMLInputElement;
      input.addEventListener('change', () => { this.draft.mode = m; this.draft.useTarget = m === 'boucle'; this.draft.vias = this.draft.vias.filter((v) => !v.generated); this.draft.locked = false; this.invalidate(); this.buildPlanView(); });
      modeGroup.append(input, h('label', { for: id }, icon(ic, 18), label));
    }

    const endBlock = h('div', { class: 'end-block', hidden: d.mode !== 'itineraire' });
    const rts = h('input', { type: 'checkbox', id: 'rts', checked: d.returnToStart }) as HTMLInputElement;
    rts.addEventListener('change', () => { this.draft.returnToStart = rts.checked; this.endInput.el.hidden = rts.checked; this.invalidate(); });
    this.endInput.el.hidden = d.returnToStart;
    endBlock.append(h('div', { class: 'check' }, rts, h('label', { for: 'rts' }, 'Retour au point de départ')), this.endInput.el);

    // Étapes
    const viasBox = h('div', { id: 'vias', class: 'vias' });
    const addVia = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', id: 'add-via' }, icon('plus', 16), 'Ajouter une étape');
    addVia.addEventListener('click', () => this.addViaSearch());

    // Objectif
    const targetBox = this.buildTarget();

    // Direction (boucle)
    const headingSel = h('select', { id: 'heading', class: 'input' }) as HTMLSelectElement;
    for (const [label, v] of HEADINGS) headingSel.append(h('option', { value: v === null ? '' : String(v), selected: d.heading === v }, label));
    headingSel.addEventListener('change', () => { this.draft.heading = headingSel.value === '' ? null : Number(headingSel.value); this.draft.variant = 0; this.invalidate(); });
    const headingField = h('div', { class: 'field', hidden: d.mode !== 'boucle' }, h('label', { for: 'heading' }, 'Direction privilégiée'), headingSel);

    // Profils
    const prof = h('fieldset', { class: 'profiles' }, h('legend', {}, 'Type de route'));
    for (const id of PROFILE_IDS) {
      const p = PROFILES[id];
      const input = h('input', { type: 'radio', name: 'profile', id: `prof-${id}`, value: id, checked: d.profile === id }) as HTMLInputElement;
      input.addEventListener('change', () => { this.draft.profile = id; this.draft.variant = 0; if (!this.draft.locked) this.draft.vias = this.draft.vias.filter((v) => !v.generated); this.invalidate(); this.store.updateSettings({ defaultProfile: id }); });
      prof.append(input, h('label', { for: `prof-${id}`, class: `profile profile-${id}` },
        h('span', { class: 'profile-name' }, p.label), h('span', { class: 'profile-desc', title: p.description }, ({ sinueux: 'Plus de virages', compromis: 'Plaisir & temps', rapide: 'Le plus direct' })[id])));
    }

    const go = h('button', { type: 'button', class: 'btn btn-primary btn-lg', id: 'compute' }, 'Calculer');
    go.addEventListener('click', () => this.compute(false));
    const cancel = h('button', { type: 'button', class: 'btn btn-ghost', id: 'cancel', hidden: true }, 'Annuler');
    cancel.addEventListener('click', () => this.busy?.abort());
    const progress = h('div', { id: 'progress', class: 'progress', hidden: true, role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0, 'aria-label': 'Avancement du calcul' }, h('div', { class: 'progress-bar' }), h('span', { class: 'progress-text' }));

    root.append(
      h('div', { class: 'plan-heading' }, h('span', { class: 'eyebrow' }, 'PLANIFICATEUR MOTO'),
        h('h2', { tabindex: -1, class: 'panel-title' }, d.id ? `Sortie : ${d.name}` : 'Nouvelle sortie')),
      modeGroup,
      this.startInput.el,
      endBlock,
      h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Étapes'), viasBox, addVia),
      targetBox,
      prof,
      h('details', { class: 'advanced-options', hidden: d.mode !== 'boucle', open: d.heading !== null }, h('summary', {}, 'Options de la boucle'), headingField),
      h('section', { id: 'result', class: 'result', 'aria-live': 'polite' }),
    );
    const footer = $('#plan-footer');
    clear(footer);
    footer.hidden = this.view !== 'plan';
    footer.append(progress, h('div', { class: 'actions' }, go, cancel));
    this.renderVias();
    this.renderResult(null);
  }

  private buildTarget(): HTMLElement {
    const d = this.draft;
    const box = h('fieldset', { class: 'target' }, h('legend', {}, d.mode === 'boucle' ? 'Longueur souhaitée' : 'Allonger le trajet (facultatif)'));
    const use = h('input', { type: 'checkbox', id: 'use-target', checked: d.useTarget }) as HTMLInputElement;
    if (d.mode === 'itineraire') box.append(h('div', { class: 'check' }, use, h('label', { for: 'use-target' }, 'Viser une distance ou une durée')));
    const type = h('select', { id: 'target-type', class: 'input', 'aria-label': 'Type d’objectif' },
      h('option', { value: 'distance', selected: d.targetType === 'distance' }, 'Distance (km)'),
      h('option', { value: 'duration', selected: d.targetType === 'duration' }, 'Durée (min)')) as HTMLSelectElement;
    const num = h('input', { id: 'target-value', class: 'input input-num', type: 'number', inputmode: 'numeric', min: 5, max: 600, step: 5, 'aria-label': 'Valeur de l’objectif' }) as HTMLInputElement;
    const range = h('input', { id: 'target-range', type: 'range', min: 10, max: 400, step: 5, 'aria-label': 'Ajuster l’objectif' }) as HTMLInputElement;
    const sync = () => {
      const isDist = type.value === 'distance';
      num.min = range.min = isDist ? '5' : '15';
      num.max = range.max = isDist ? '600' : '600';
      const v = isDist ? d.distanceKm : d.durationMin;
      num.value = range.value = String(v);
    };
    sync();
    const apply = (v: number) => {
      if (!Number.isFinite(v)) return;
      const bounded = Math.min(Number(num.max), Math.max(Number(num.min), Math.round(v)));
      if (type.value === 'distance') d.distanceKm = bounded; else d.durationMin = bounded;
      this.invalidate();
    };
    type.addEventListener('change', () => { d.targetType = type.value as Draft['targetType']; sync(); this.invalidate(); });
    num.addEventListener('change', () => { apply(Number(num.value)); sync(); });
    range.addEventListener('input', () => { num.value = range.value; apply(Number(range.value)); });
    const row = h('div', { class: 'target-row', hidden: d.mode === 'itineraire' && !d.useTarget }, type, num, range);
    use.addEventListener('change', () => { d.useTarget = use.checked; row.hidden = !use.checked; this.invalidate(); });
    box.append(row);
    return box;
  }

  private renderVias() {
    const box = document.getElementById('vias');
    if (!box) return;
    clear(box);
    const vias = this.draft.vias;
    if (!vias.length) {
      box.append(h('p', { class: 'muted small' }, this.draft.mode === 'boucle' ? 'Facultatif : les points de passage sont générés automatiquement. Touchez la carte pour en ajouter.' : 'Aucune étape. Touchez la carte ou utilisez « Ajouter une étape ».'));
      return;
    }
    const ol = h('ol', { class: 'via-list' });
    vias.forEach((v, i) => {
      const li = h('li', { class: v.generated ? 'generated' : '' },
        h('span', { class: 'via-num', 'aria-hidden': 'true' }, String(i + 1)),
        h('span', { class: 'via-label' }, v.label || `${v.lat.toFixed(4)}, ${v.lon.toFixed(4)}`, v.generated ? h('span', { class: 'tag' }, 'auto') : null),
        h('span', { class: 'via-tools' },
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Monter l’étape ${i + 1}`, disabled: i === 0, onclick: () => this.moveVia(i, -1) }, icon('up', 16)),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Descendre l’étape ${i + 1}`, disabled: i === vias.length - 1, onclick: () => this.moveVia(i, 1) }, icon('down', 16)),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Supprimer l’étape ${i + 1}`, onclick: () => this.removeVia(v.id) }, icon('close', 16))),
      );
      ol.append(li);
    });
    box.append(ol);
  }

  private addViaSearch() {
    const box = document.getElementById('vias');
    if (!box || box.querySelector('.via-search')) return;
    const pi = new PlaceInput({
      label: 'Nouvelle étape', placeholder: 'Rechercher un lieu de passage…', geocoder: this.geocoder, near: () => this.map.center,
      onPick: (p) => { this.addVia({ lat: p.lat, lon: p.lon }, p.label); },
      onPickOnMap: () => this.armPick('via'),
    });
    pi.el.classList.add('via-search');
    box.append(pi.el);
    pi.focus();
  }

  private moveVia(i: number, d: number) {
    const v = this.draft.vias;
    const j = i + d;
    if (j < 0 || j >= v.length) return;
    [v[i], v[j]] = [v[j], v[i]];
    this.draft.locked = true;
    this.afterPointsChanged();
  }

  private removeVia(id: string) {
    this.draft.vias = this.draft.vias.filter((v) => v.id !== id);
    this.draft.locked = this.draft.vias.length > 0;
    this.afterPointsChanged();
  }

  private addVia(p: LatLng, label = '') {
    const wp: WP = { id: newId(), role: 'etape', lat: p.lat, lon: p.lon, label, generated: false };
    // insertion à l'endroit le plus logique : là où le détour est minimal
    const seq = this.sequence();
    const vias = this.draft.vias;
    if (seq.length >= 2 && vias.length) {
      let best = vias.length;
      let bestCost = Infinity;
      for (let i = 0; i <= vias.length; i++) {
        const a = i === 0 ? seq[0] : vias[i - 1];
        const b = i === vias.length ? seq[seq.length - 1] : vias[i];
        const cost = haversine(a, p) + haversine(p, b) - haversine(a, b);
        if (cost < bestCost) { bestCost = cost; best = i; }
      }
      vias.splice(best, 0, wp);
    } else vias.push(wp);
    this.draft.locked = true;
    if (!label) void this.geocoder.reverse(p).then((r) => { if (r) { wp.label = r.label; this.renderVias(); this.renderMapPoints(); } });
    this.afterPointsChanged();
  }

  /** Départ, étapes, arrivée (ou départ si boucle/retour). */
  private sequence(): LatLng[] {
    const d = this.draft;
    if (!d.start) return [];
    const end = d.mode === 'boucle' || d.returnToStart ? d.start : d.end;
    return end ? [d.start, ...d.vias, end] : [d.start, ...d.vias];
  }

  private setPoint(which: 'start' | 'end', p: LatLng, label: string) {
    const wp: WP = { id: newId(), role: which === 'start' ? 'depart' : 'arrivee', lat: p.lat, lon: p.lon, label, generated: false };
    this.draft[which] = wp;
    (which === 'start' ? this.startInput : this.endInput).value = label || `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
    if (!label) {
      void this.geocoder.reverse(p).then((r) => {
        if (r && this.draft[which]?.id === wp.id) { wp.label = r.label; (which === 'start' ? this.startInput : this.endInput).value = r.label; this.renderMapPoints(); }
      });
    }
    // un nouveau départ invalide les points générés
    if (which === 'start') { this.draft.vias = this.draft.vias.filter((v) => !v.generated); this.draft.locked = this.draft.vias.length > 0; }
    this.renderVias();
    this.afterPointsChanged();
    if (!this.draft.route) this.map.fit(this.sequence());
  }

  private afterPointsChanged() {
    this.renderVias();
    this.renderMapPoints();
    const d = this.draft;
    // recalcul automatique si un parcours était affiché
    const recompute = !!d.route && this.canCompute();
    this.invalidate();
    if (recompute) void this.compute(false);
  }

  private cancelPending() {
    const running = this.busy;
    this.busy = null;
    running?.abort();
    this.surfaceCheck?.abort();
    this.surfaceCheck = null;
    if (running) this.setBusy(false);
  }

  private invalidate() {
    this.cancelPending();
    this.draft.dirty = true;
    if (this.draft.route) {
      this.draft.route = null;
      this.draft.zones = [];
      this.map.setRoute([]);
      this.renderResult(null);
    }
    this.updateSummary();
    this.renderMapPoints();
  }

  private renderMapPoints() {
    const d = this.draft;
    const pts: MapPoint[] = [];
    if (d.start) pts.push({ ...d.start, kind: 'depart' });
    d.vias.forEach((v, i) => pts.push({ ...v, kind: 'etape', index: i + 1 }));
    if (d.mode === 'itineraire' && !d.returnToStart && d.end) pts.push({ ...d.end, kind: 'arrivee' });
    this.map.setPoints(pts);
  }

  /* ---------------------------- Interactions carte ---------------------------- */

  private armPick(which: 'start' | 'end' | 'via') {
    this.pickTarget = which;
    document.body.classList.add('picking');
    const name = which === 'start' ? 'le départ' : which === 'end' ? 'l’arrivée' : 'l’étape';
    toast(`Touchez la carte pour placer ${name}.`, 'info');
    announce(`Mode sélection : touchez la carte pour placer ${name}.`);
    if (this.isMobile()) this.setSheet('closed');
  }

  private onMapClick(p: LatLng, screen: { x: number; y: number }) {
    if (this.pickTarget) {
      const t = this.pickTarget;
      this.pickTarget = null;
      document.body.classList.remove('picking');
      if (t === 'via') this.addVia(p);
      else this.setPoint(t, p, '');
      return;
    }
    this.openMapMenu(p, screen);
  }

  private openMapMenu(p: LatLng, screen: { x: number; y: number }) {
    const menu = $('#map-menu');
    clear(menu);
    const d = this.draft;
    const act = (label: string, fn: () => void) => h('button', { type: 'button', role: 'menuitem', class: 'menu-item', onclick: () => { this.closeMapMenu(); fn(); } }, label);
    menu.append(act('Départ ici', () => this.setPoint('start', p, '')));
    if (d.start) menu.append(act('Ajouter une étape ici', () => this.addVia(p)));
    if (d.mode === 'itineraire') menu.append(act('Arrivée ici', () => { this.draft.returnToStart = false; this.setPoint('end', p, ''); this.buildPlanView(); }));
    menu.append(act('Annuler', () => {}));
    const r = $('#map').getBoundingClientRect();
    menu.style.left = `${Math.min(r.left + screen.x, window.innerWidth - 200)}px`;
    menu.style.top = `${Math.min(r.top + screen.y, window.innerHeight - 180)}px`;
    menu.hidden = false;
    menu.querySelector<HTMLElement>('button')?.focus();
  }

  private closeMapMenu() {
    const m = document.getElementById('map-menu');
    if (m) m.hidden = true;
  }

  private onPointMoved(id: string, p: LatLng) {
    const d = this.draft;
    const relabel = (w: WP) => {
      w.lat = p.lat; w.lon = p.lon; w.label = ''; w.generated = false;
      void this.geocoder.reverse(p).then((r) => {
        if (!r || this.draft !== d || w.lat !== p.lat || w.lon !== p.lon) return;
        if (w !== d.start && w !== d.end && !d.vias.includes(w)) return;
        w.label = r.label;
        this.renderVias();
        if (w === d.start) this.startInput.value = r.label;
        if (w === d.end) this.endInput.value = r.label;
      });
    };
    if (d.start?.id === id) { relabel(d.start); this.startInput.value = '…'; }
    else if (d.end?.id === id) { relabel(d.end); this.endInput.value = '…'; }
    else {
      const v = d.vias.find((x) => x.id === id);
      if (!v) return;
      relabel(v);
      d.locked = true;
    }
    this.afterPointsChanged();
  }

  private async onPointClick(id: string) {
    const d = this.draft;
    if (d.start?.id === id || d.end?.id === id) {
      toast('Glissez le point pour le déplacer, ou modifiez-le dans le panneau.', 'info');
      return;
    }
    const v = d.vias.find((x) => x.id === id);
    if (!v) return;
    const ok = await confirmDialog('Étape', `Supprimer l’étape « ${v.label || 'sans nom'} » ?`, 'Supprimer', true);
    if (ok) this.removeVia(id);
  }

  private locate() {
    if (!('geolocation' in navigator) || !window.isSecureContext) {
      toast('Position indisponible ici (le site doit être ouvert en https). Saisissez une adresse.', 'warn');
      return;
    }
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    this.startInput.setHint('Localisation en cours…');
    const ok = (pos: GeolocationPosition) => {
      this.setPoint('start', { lat: pos.coords.latitude, lon: pos.coords.longitude }, '');
      this.startInput.setHint(`Position à ±${Math.round(pos.coords.accuracy)} m`);
    };
    const fail = (err: GeolocationPositionError) => {
      this.startInput.setHint('');
      if (err.code === err.PERMISSION_DENIED) {
        const how = ios
          ? 'Sur iPhone : Réglages › Confidentialité et sécurité › Service de localisation (activé) › Sites Safari › « Lorsque l’app est active », puis rechargez la page.'
          : 'Autorisez la position pour ce site dans les réglages du navigateur, puis réessayez.';
        this.startInput.setHint(`Accès à la position refusé. ${how}`);
        toast('Accès à la position refusé : voir l’aide sous le champ Départ.', 'warn');
      } else {
        this.startInput.setHint('Position introuvable (signal GPS faible ?). Réessayez à l’extérieur ou saisissez une adresse.');
        toast('Position indisponible. Saisissez une adresse.', 'warn');
      }
    };
    // 1er essai précis ; en cas d'échec hors refus (délai, signal), 2e essai en précision normale (Wi-Fi / antennes).
    navigator.geolocation.getCurrentPosition(ok, (err) => {
      if (err.code === err.PERMISSION_DENIED) return fail(err);
      this.startInput.setHint('Localisation en cours (précision réduite)…');
      navigator.geolocation.getCurrentPosition(ok, fail, { enableHighAccuracy: false, timeout: 20000, maximumAge: 300000 });
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  }

  /* -------------------------------- Calcul -------------------------------- */

  private canCompute(): boolean {
    const d = this.draft;
    if (!d.start) return false;
    if (d.mode === 'itineraire' && !d.returnToStart && !d.end) return false;
    if (d.mode === 'itineraire' && d.returnToStart && !d.vias.length) return false;
    return true;
  }

  private target(): PlanTarget | null {
    const d = this.draft;
    if (d.mode === 'itineraire' && !d.useTarget) return null;
    return d.targetType === 'distance' ? { type: 'distance', value: d.distanceKm } : { type: 'duration', value: d.durationMin };
  }

  async compute(newVariant: boolean) {
    const d = this.draft;
    if (!d.start) { toast('Indiquez un point de départ.', 'warn'); this.startInput.focus(); return; }
    if (d.mode === 'itineraire' && !d.returnToStart && !d.end) { toast('Indiquez une arrivée, ou cochez « Retour au point de départ ».', 'warn'); this.endInput.focus(); return; }
    if (d.mode === 'itineraire' && d.returnToStart && !d.vias.length) { toast('Pour revenir au départ, ajoutez au moins une étape ou choisissez le mode Boucle.', 'warn'); return; }
    this.cancelPending();
    if (newVariant) {
      d.variant++; d.vias = d.vias.filter((v) => !v.generated); d.locked = false;
      this.invalidate(); this.renderVias();
    }
    const ctrl = new AbortController();
    this.busy = ctrl;
    this.setBusy(true);
    const progress = (done: number, total: number, msg: string) => {
      if (this.busy === ctrl && !ctrl.signal.aborted) this.setProgress(done / Math.max(total, 1), msg);
    };
    try {
      let r: PlanResult;
      const target = this.target();
      if (d.mode === 'boucle' && !d.locked) {
        r = await planLoop(this.router, { start: d.start, target: target!, profile: d.profile, heading: d.heading, variant: d.variant }, progress, ctrl.signal);
      } else {
        r = await planItinerary(this.router, {
          points: this.sequence(),
          profile: d.profile,
          target: d.locked ? null : target,
          exact: d.locked,
        }, progress, ctrl.signal);
      }
      if (ctrl.signal.aborted || this.busy !== ctrl || this.draft !== d) return;
      this.applyResult(r);
      const surface = new AbortController();
      this.surfaceCheck = surface;
      void this.checkSurface(r, d.route!, surface);
    } catch (e) {
      if (this.busy !== ctrl || this.draft !== d) return;
      if (e instanceof RoutingError && e.code === 'aborted') { toast('Calcul annulé.', 'info'); return; }
      const msg = e instanceof Error ? e.message : String(e);
      this.renderError(msg);
      toast(msg, 'error');
    } finally {
      if (this.busy === ctrl) { this.busy = null; this.setBusy(false); }
    }
  }

  private applyResult(r: PlanResult) {
    const d = this.draft;
    const b = r.best;
    // les points générés deviennent des étapes visibles (modifiables)
    if (!d.locked) {
      const user = d.vias.filter((v) => !v.generated);
      const gen = b.vias.filter((v) => v.generated).map((v) => ({ id: newId(), role: 'etape' as const, lat: v.lat, lon: v.lon, label: '', generated: true }));
      d.vias = d.mode === 'boucle' ? [...user, ...gen] : b.vias.map((v) => (v.generated ? { id: newId(), role: 'etape' as const, lat: v.lat, lon: v.lon, label: '', generated: true } : user.find((u) => u.lat === v.lat && u.lon === v.lon) ?? { id: newId(), role: 'etape' as const, lat: v.lat, lon: v.lon, label: '', generated: false }));
    }
    const simplified = simplify(b.route.points, 3);
    d.route = {
      polyline6: encodePolyline(simplified, 6),
      distanceKm: Math.round(b.route.lengthKm * 10) / 10,
      durationMin: Math.round(b.route.timeS / 60),
      sinuosity: b.curv.index,
      repeatedKm: Math.round(b.ov.repeatedM / 100) / 10,
      warnings: r.warnings.map((w) => ({ code: w.code, severity: w.severity, message: w.message })),
      computedAt: nowIso(),
      engine: 'valhalla-motorcycle',
    };
    d.zones = b.ov.zones;
    d.dirty = true;
    this.map.setRoute(simplified, b.ov.zones);
    this.renderMapPoints();
    this.renderVias();
    this.renderResult(r);
    this.updateSummary();
    if (this.isMobile()) this.setSheet('mid');
    this.scrollPanelTo($('#result'));
    const displayedRoute = d.route;
    setTimeout(() => { if (this.draft.route === displayedRoute) this.map.fit(simplified); }, this.isMobile() ? 280 : 0);
    announce(`Parcours calculé : ${formatKm(b.route.lengthKm)}, ${formatDuration(b.route.timeS)}.${r.warnings.length ? ` ${r.warnings.length} avertissement(s).` : ''}`);
  }

  private async checkSurface(r: PlanResult, route: StoredRoute, controller: AbortController) {
    const signal = controller.signal;
    try {
      const st = await this.router.edgeStats(r.best.route.polyline6, signal);
      if (!st || signal.aborted || this.draft.route !== route) return;
      if (st.unpavedKm >= 0.3) {
        const w = { code: 'unpaved', severity: 'warn' as const, message: `Environ ${formatKm(st.unpavedKm)} de revêtement non goudronné selon OpenStreetMap (souvent à proximité d’un point que vous avez placé).` };
        route.warnings.push(w);
        this.renderResult(r, true);
      }
    } catch { /* contrôle facultatif */ }
    finally { if (this.surfaceCheck === controller) this.surfaceCheck = null; }
  }

  private setBusy(on: boolean) {
    $('#compute').toggleAttribute('disabled', on);
    $('#compute').textContent = on ? 'Calcul en cours…' : 'Calculer';
    $('#cancel').hidden = !on;
    $('#progress').hidden = !on;
    document.querySelectorAll<HTMLButtonElement>('#result button').forEach((b) => (b.disabled = on));
    if (on) this.setProgress(0, 'Préparation…');
  }

  private setProgress(f: number, msg: string) {
    const p = $('#progress');
    const pct = Math.round(Math.min(1, Math.max(0, f)) * 100);
    p.setAttribute('aria-valuenow', String(pct));
    ($('.progress-bar', p)).style.width = `${pct}%`;
    $('.progress-text', p).textContent = msg;
  }

  private renderError(msg: string) {
    const box = document.getElementById('result');
    if (!box) return;
    clear(box);
    box.append(h('div', { class: 'alert alert-error', role: 'alert' }, icon('warn', 18), h('div', {},
      h('p', {}, msg),
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => this.compute(false) }, 'Réessayer'))));
  }

  private renderResult(r: PlanResult | null, keep = false) {
    const box = document.getElementById('result');
    if (!box) return;
    if (!keep) clear(box); else clear(box);
    const route = this.draft.route;
    if (!route) return;
    const d = this.draft;
    const sinu = route.sinuosity;
    const stats = h('dl', { class: 'stats' },
      h('div', {}, h('dt', {}, 'Distance'), h('dd', {}, formatKm(route.distanceKm))),
      h('div', {}, h('dt', {}, 'Durée estimée'), h('dd', {}, formatDuration(route.durationMin * 60))),
      h('div', {}, h('dt', {}, 'Sinuosité'), h('dd', {}, `${sinu}`, h('small', {}, '/100'))),
    );
    const meter = h('div', { class: 'meter', role: 'img', 'aria-label': `Indice de sinuosité ${sinu} sur 100` }, h('span', { style: `width:${sinu}%` }));
    const warns = h('ul', { class: 'warnings', id: 'route-warnings' });
    for (const w of route.warnings) warns.append(h('li', { class: `w-${w.severity}` }, icon(w.severity === 'warn' ? 'warn' : 'info', 16), h('span', {}, w.message)));
    if (!route.warnings.length) warns.append(h('li', { class: 'w-ok' }, icon('info', 16), h('span', {}, d.mode === 'boucle' ? 'Aucun tronçon emprunté deux fois. Critères respectés.' : 'Critères respectés.')));
    const actions = h('div', { class: 'result-actions' },
      h('button', { type: 'button', class: 'btn btn-primary', id: 'save', onclick: () => this.saveDraft() }, icon('save', 18), d.id ? 'Enregistrer' : 'Enregistrer la sortie'),
      d.mode === 'boucle' ? h('button', { type: 'button', class: 'btn btn-ghost', id: 'another', onclick: () => this.compute(true) }, icon('shuffle', 18), 'Autre proposition') : null,
      h('button', { type: 'button', class: 'btn btn-ghost', id: 'gpx', onclick: () => this.exportGpx() }, icon('download', 18), 'GPX'),
    );
    const meta = r ? h('p', { class: 'muted small' }, `${r.candidates.length} variante(s) comparée(s) · ${r.requests} calcul(s) · profil ${PROFILES[d.profile].label}`) : null;
    const warningCount = route.warnings.filter(w => w.severity === 'warn').length;
    const warningShortcut = warningCount ? h('button', { type: 'button', class: 'warning-shortcut', 'aria-controls': 'route-warnings', onclick: () => this.scrollPanelTo(warns, 'nearest') }, icon('warn', 15), `${warningCount} point${warningCount > 1 ? 's' : ''} à vérifier`, h('span', { class: 'muted' }, 'Voir')) : null;
    box.append(h('h3', {}, 'Parcours proposé'), stats, meter);
    if (warningShortcut) box.append(warningShortcut);
    box.append(actions, warns);
    if (meta) box.append(meta);
  }

  /* ---------------------------- Enregistrement ---------------------------- */

  private toOuting(name: string): Omit<Outing, 'createdAt' | 'updatedAt' | 'revision'> {
    const d = this.draft;
    const wps: Waypoint[] = [];
    if (d.start) wps.push({ ...d.start, role: 'depart' });
    d.vias.forEach((v) => wps.push({ ...v, role: 'etape' }));
    if (d.mode === 'itineraire' && !d.returnToStart && d.end) wps.push({ ...d.end, role: 'arrivee' });
    return {
      id: d.id ?? newId(),
      name,
      notes: d.notes,
      mode: d.mode,
      profile: d.profile,
      target: this.target(),
      returnToStart: d.returnToStart,
      heading: d.heading,
      waypoints: wps,
      route: d.route,
    };
  }

  private defaultName(): string {
    const d = this.draft;
    const from = d.start?.label || 'Départ';
    if (d.mode === 'boucle') return `Boucle ${PROFILES[d.profile].label.toLowerCase()} depuis ${from}`.slice(0, 120);
    const to = d.returnToStart ? from : d.end?.label || 'Arrivée';
    return `${from} → ${to}`.slice(0, 120);
  }

  private async saveDraft() {
    const d = this.draft;
    const name = d.id ? d.name : await promptDialog('Enregistrer la sortie', 'Nom de la sortie', this.defaultName());
    if (!name) return;
    try {
      const saved = this.store.save(this.toOuting(name));
      d.id = saved.id;
      d.name = saved.name;
      d.dirty = false;
      toast(`Sortie « ${saved.name} » enregistrée.`, 'ok');
      const title = document.querySelector('#view-plan .panel-title');
      if (title) title.textContent = `Sortie : ${saved.name}`;
    } catch (e) {
      toast(e instanceof StorageFullError ? e.message : `Enregistrement impossible : ${(e as Error).message}`, 'error');
    }
  }

  private exportGpx(o?: Outing) {
    const out = o ?? ({ ...this.toOuting(this.draft.name || this.defaultName()), createdAt: nowIso(), updatedAt: nowIso(), revision: 0 } as Outing);
    if (!out.route) { toast('Calculez d’abord un parcours.', 'warn'); return; }
    downloadFile(`${safeFileName(out.name)}.gpx`, toGpx(out), 'application/gpx+xml');
    toast('Fichier GPX téléchargé.', 'ok');
  }

  /** Ouvre une sortie enregistrée dans le planificateur. */
  openOuting(o: Outing) {
    this.cancelPending();
    const d = this.emptyDraft(o.mode, o.profile);
    d.id = o.id;
    d.name = o.name;
    d.notes = o.notes;
    d.returnToStart = o.returnToStart;
    d.heading = o.heading;
    if (o.target) {
      d.useTarget = true;
      d.targetType = o.target.type;
      if (o.target.type === 'distance') d.distanceKm = o.target.value; else d.durationMin = o.target.value;
    } else d.useTarget = o.mode === 'boucle';
    d.start = o.waypoints.find((w) => w.role === 'depart') ?? null;
    d.end = o.waypoints.find((w) => w.role === 'arrivee') ?? null;
    d.vias = o.waypoints.filter((w) => w.role === 'etape');
    d.locked = d.vias.length > 0;
    d.route = o.route;
    d.dirty = false;
    this.draft = d;
    this.buildPlanView();
    this.renderMapPoints();
    const pts = o.route ? decodePolyline(o.route.polyline6, 6) : [];
    this.map.setRoute(pts, []);
    this.renderResult(null);
    this.show('plan');
    this.map.fit(pts.length ? pts : o.waypoints);
  }

  newOuting() {
    this.cancelPending();
    const s = this.store.settings;
    this.draft = this.emptyDraft(s.defaultMode, s.defaultProfile);
    this.map.setRoute([]);
    this.buildPlanView();
    this.renderMapPoints();
    this.show('plan');
  }

  /* ----------------------------- Mes sorties ----------------------------- */

  private renderOutings() {
    const root = $('#view-outings');
    const q = (root.querySelector<HTMLInputElement>('#search-outings')?.value ?? '').toLowerCase();
    clear(root);
    const list = this.store.outings;
    const search = h('input', { id: 'search-outings', class: 'input', type: 'search', placeholder: 'Filtrer par nom…', value: q, 'aria-label': 'Filtrer les sorties' }) as HTMLInputElement;
    search.addEventListener('input', () => { this.renderOutings(); const s = document.getElementById('search-outings') as HTMLInputElement; s.focus(); s.setSelectionRange(s.value.length, s.value.length); });
    root.append(
      h('div', { class: 'panel-head' }, h('h2', { tabindex: -1, class: 'panel-title' }, 'Mes sorties'),
        h('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: () => this.newOuting() }, icon('plus', 16), 'Nouvelle')),
      list.length > 4 ? search : '',
    );
    const filtered = list.filter((o) => !q || o.name.toLowerCase().includes(q));
    if (!list.length) {
      root.append(h('div', { class: 'empty' }, h('p', {}, 'Aucune sortie enregistrée.'), h('p', { class: 'muted small' }, 'Calculez une boucle ou un itinéraire, puis « Enregistrer la sortie ». Vos sorties restent sur cet appareil (et sur OneDrive si vous activez la synchronisation).')));
      return;
    }
    const ul = h('ul', { class: 'outings' });
    for (const o of filtered) {
      const r = o.route;
      const facts = [o.mode === 'boucle' ? 'Boucle' : 'Itinéraire', PROFILES[o.profile].label, r ? formatKm(r.distanceKm) : 'non calculée', r ? formatDuration(r.durationMin * 60) : ''].filter(Boolean).join(' · ');
      ul.append(h('li', { class: 'outing' },
        h('button', { type: 'button', class: 'outing-open', onclick: () => this.openOuting(this.store.get(o.id)!) },
          h('span', { class: 'outing-name' }, o.name), h('span', { class: 'outing-facts' }, facts), h('span', { class: 'outing-date' }, `Modifiée le ${formatDate(o.updatedAt)}`)),
        h('div', { class: 'outing-tools' },
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Renommer ${o.name}`, title: 'Renommer', onclick: () => this.rename(o.id) }, icon('edit', 18)),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Dupliquer ${o.name}`, title: 'Dupliquer', onclick: () => this.duplicate(o.id) }, icon('copy', 18)),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Exporter ${o.name} en GPX`, title: 'GPX', onclick: () => this.exportGpx(this.store.get(o.id)) }, icon('download', 18)),
          h('button', { type: 'button', class: 'icon-btn danger', 'aria-label': `Supprimer ${o.name}`, title: 'Supprimer', onclick: () => this.remove(o.id) }, icon('trash', 18)),
        )));
    }
    root.append(ul);
    if (!filtered.length) root.append(h('p', { class: 'muted' }, 'Aucune sortie ne correspond au filtre.'));
  }

  private async rename(id: string) {
    const o = this.store.get(id);
    if (!o) return;
    const name = await promptDialog('Renommer', 'Nouveau nom', o.name);
    if (!name || name === o.name) return;
    this.store.save({ ...o, name });
    if (this.draft.id === id) this.draft.name = name;
    toast('Sortie renommée.', 'ok');
  }

  private duplicate(id: string) {
    const c = this.store.duplicate(id);
    if (c) toast(`Copie créée : « ${c.name} ».`, 'ok');
  }

  private async remove(id: string) {
    const o = this.store.get(id);
    if (!o) return;
    if (!(await confirmDialog('Supprimer la sortie', `Supprimer définitivement « ${o.name} » ?`, 'Supprimer', true))) return;
    const removed = this.store.remove(id);
    if (this.draft.id === id) this.draft.id = null;
    if (removed) toast('Sortie supprimée.', 'info', { label: 'Annuler', run: () => { this.store.restore(removed); toast('Suppression annulée.', 'ok'); } });
  }

  /* ------------------------------- Données ------------------------------- */

  private renderData() {
    const root = $('#view-data');
    clear(root);
    const db = this.store.snapshot();
    const fileInput = h('input', { type: 'file', accept: 'application/json,.json', id: 'import-file', class: 'sr-only' }) as HTMLInputElement;
    fileInput.addEventListener('change', () => { const f = fileInput.files?.[0]; fileInput.value = ''; if (f) void this.importFile(f); });
    root.append(
      h('h2', { tabindex: -1, class: 'panel-title' }, 'Données'),
      h('section', { class: 'card' },
        h('h3', {}, 'Sauvegarde JSON'),
        h('p', { class: 'muted small' }, `${db.outings.length} sortie(s) · format ${db.schema} v${db.schemaVersion} · stockage ${this.persistent ? 'local persistant' : 'temporaire (non persistant)'}.`),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn btn-ghost', id: 'export-json', onclick: () => this.exportJson() }, icon('download', 18), 'Exporter'),
          h('label', { for: 'import-file', class: 'btn btn-ghost', tabindex: 0, role: 'button', onkeydown: (e: Event) => { const k = (e as KeyboardEvent).key; if (k === 'Enter' || k === ' ') { e.preventDefault(); fileInput.click(); } } }, icon('upload', 18), 'Importer…'),
          fileInput),
        h('p', { class: 'muted small' }, 'L’export contient vos sorties et paramètres, jamais vos identifiants de connexion.'),
      ),
      this.syncCard(),
      this.backupsCard(),
      h('section', { class: 'card' }, h('h3', {}, 'À propos'),
        h('p', { class: 'small' }, `Plein Angle ${APP_VERSION}. Itinéraires : Valhalla (FOSSGIS) · Recherche : Photon (komoot) · Carte : OpenFreeMap · Données © contributeurs OpenStreetMap.`),
        h('p', { class: 'muted small' }, 'Les itinéraires sont indicatifs : respectez toujours la signalisation et le code de la route.')),
    );
  }

  private exportJson() {
    const date = new Date().toISOString().slice(0, 10);
    downloadFile(`plein-angle-sorties-${date}.json`, exportDocument(this.store.snapshot()), 'application/json');
    toast('Export JSON téléchargé.', 'ok');
  }

  private async importFile(f: File) {
    try {
      if (f.size > 10 * 1024 * 1024) throw new ValidationError(['fichier trop volumineux (max 10 Mo)']);
      const { db: incoming, migratedFrom } = readImport(await f.text());
      const choice = await openDialog('Importer des sorties', h('div', {},
        h('p', {}, `Le fichier contient ${incoming.outings.length} sortie(s)${migratedFrom < incoming.schemaVersion ? ` (format v${migratedFrom} converti)` : ''}.`),
        h('p', { class: 'muted small' }, 'Fusionner : ajoute les nouvelles sorties et met à jour les plus récentes ; en cas de divergence, les deux versions sont conservées. Remplacer : votre base actuelle est sauvegardée puis remplacée.')),
        [{ label: 'Annuler', value: 'cancel' }, { label: 'Remplacer', value: 'replace', kind: 'danger' }, { label: 'Fusionner', value: 'merge', kind: 'primary' }]);
      if (choice === 'merge') {
        const { db, report } = mergeImport(this.store.snapshot(), incoming, migratedFrom);
        this.store.replace(db, 'local', 'avant-import');
        toast(`Import : ${report.added} ajoutée(s), ${report.updated} mise(s) à jour, ${report.unchanged} inchangée(s), ${report.copies} copie(s) en cas de divergence.`, 'ok', undefined, 9000);
      } else if (choice === 'replace') {
        if (!(await confirmDialog('Remplacer la base', 'Toutes vos sorties actuelles seront remplacées (une sauvegarde automatique est conservée). Continuer ?', 'Remplacer', true))) return;
        this.store.replace({ ...incoming, tombstones: [...incoming.tombstones, ...this.store.snapshot().outings.filter((o) => !incoming.outings.some((x) => x.id === o.id)).map((o) => ({ id: o.id, deletedAt: nowIso() }))] }, 'local', 'avant-remplacement');
        toast(`Base remplacée : ${incoming.outings.length} sortie(s).`, 'ok');
      }
    } catch (e) {
      toast(e instanceof ValidationError ? `Import refusé. ${e.message}` : `Import impossible : ${(e as Error).message}`, 'error', undefined, 12000);
    }
  }

  private backupsCard(): HTMLElement {
    const keys = this.store.backupKeys();
    const card = h('section', { class: 'card' }, h('h3', {}, 'Sauvegardes automatiques'));
    if (!keys.length) { card.append(h('p', { class: 'muted small' }, 'Aucune. Une sauvegarde est créée avant chaque import, remplacement, migration ou synchronisation modifiant vos données.')); return card; }
    const ul = h('ul', { class: 'backups' });
    for (const k of keys.reverse()) {
      const [, iso, reason] = /^plein-angle:backup:(.+Z):(.+)$/.exec(k) ?? [null, '', k];
      ul.append(h('li', {}, h('span', {}, `${formatDate(iso)} — ${reason}`),
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => { const raw = this.store.readBackup(k); if (raw) downloadFile(`plein-angle-sauvegarde-${(iso || 'x').slice(0, 10)}.json`, raw, 'application/json'); } }, 'Télécharger')));
    }
    card.append(ul, h('p', { class: 'muted small' }, 'Pour restaurer : téléchargez la sauvegarde puis importez-la.'));
    return card;
  }

  /* ------------------------------ OneDrive ------------------------------ */

  private syncCard(): HTMLElement {
    const card = h('section', { class: 'card', id: 'sync-card' }, h('h3', {}, icon('cloud', 18), ' Synchronisation OneDrive'));
    if (!this.cfg.onedrive.clientId) {
      card.append(h('p', { class: 'muted small' }, 'Non configurée sur ce déploiement : l’administrateur doit renseigner un identifiant d’application Microsoft dans config.json (voir docs/ONEDRIVE.md). L’application fonctionne entièrement sans.'));
      return card;
    }
    const v = this.sync?.state;
    card.append(h('p', { class: 'small' }, 'Facultatif. Retrouvez vos sorties sur vos autres appareils (Windows, macOS, iOS, Android). Les données sont stockées dans OneDrive › Applications › Plein Angle ; l’application n’a accès à aucun autre fichier.'));
    if (!this.sync?.enabled) {
      card.append(h('button', { type: 'button', class: 'btn btn-primary', id: 'sync-enable', onclick: () => this.enableSync() }, 'Se connecter et activer'));
      return card;
    }
    card.append(
      h('p', { class: 'small', id: 'sync-status' }, v?.message || '—'),
      h('p', { class: 'muted small' }, `Compte : ${v?.account ?? 'non connecté'} · Dernière synchro : ${v?.lastSyncAt ? formatDate(v.lastSyncAt) : 'jamais'}`),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => this.sync?.syncNow() }, 'Synchroniser maintenant'),
        v?.status === 'auth' ? h('button', { type: 'button', class: 'btn btn-primary', onclick: () => this.enableSync() }, 'Se reconnecter') : null,
        h('button', { type: 'button', class: 'btn btn-ghost danger', onclick: () => this.disableSync() }, 'Désactiver')),
    );
    for (const c of v?.conflicts ?? []) card.append(this.conflictBox(c));
    return card;
  }

  private conflictBox(c: SyncView['conflicts'][number]): HTMLElement {
    const desc = (o: Outing | null) => (o ? `« ${o.name} » modifiée le ${formatDate(o.updatedAt)}${o.route ? `, ${formatKm(o.route.distanceKm)}` : ''}` : 'supprimée');
    return h('div', { class: 'alert alert-warn conflict' },
      h('p', {}, h('strong', {}, 'Conflit : '), 'cette sortie a été modifiée sur deux appareils.'),
      h('p', { class: 'small' }, `Cet appareil : ${desc(c.local)}`),
      h('p', { class: 'small' }, `OneDrive : ${desc(c.remote)}`),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => this.sync?.resolve(c.id, 'local') }, 'Garder cet appareil'),
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => this.sync?.resolve(c.id, 'remote') }, 'Garder OneDrive'),
        c.local && c.remote ? h('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: () => this.sync?.resolve(c.id, 'both') }, 'Garder les deux') : null));
  }

  enableSyncHandler: (() => Promise<void>) | null = null;
  disableSyncHandler: (() => Promise<void>) | null = null;

  private async enableSync() {
    try {
      await this.enableSyncHandler?.();
      this.renderData();
    } catch (e) {
      toast(`Connexion Microsoft impossible : ${(e as Error).message}`, 'error', undefined, 10000);
    }
  }

  private async disableSync() {
    if (!(await confirmDialog('Désactiver la synchronisation', 'Vos sorties restent sur cet appareil et sur OneDrive, mais ne seront plus synchronisées. Continuer ?', 'Désactiver'))) return;
    await this.disableSyncHandler?.();
    this.renderData();
  }

  private renderSyncBadge(v: SyncView) {
    const b = $('#sync-badge');
    const labels: Record<string, string> = { off: 'Local', unconfigured: 'Local', idle: 'Synchronisé', syncing: 'Synchro…', offline: 'Hors ligne', error: 'Erreur synchro', conflict: 'Conflit', auth: 'Reconnexion' };
    b.dataset.status = v.status;
    $('.sync-label', b).textContent = labels[v.status] ?? v.status;
    b.title = v.message || (v.status === 'off' ? 'Données stockées sur cet appareil uniquement' : '');
    b.setAttribute('aria-label', `État de la synchronisation : ${labels[v.status]}. ${v.message}`);
    if (this.view === 'data') {
      const s = document.getElementById('sync-status');
      if (s && v.status !== 'conflict') s.textContent = v.message;
      else this.renderData();
    }
  }
}
