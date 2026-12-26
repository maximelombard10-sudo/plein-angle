/**
 * Champ de recherche d'adresse accessible (motif ARIA « combobox » + liste).
 * Temporisation 350 ms, 3 caractères minimum, annulation des requêtes obsolètes.
 * Entrée lance une recherche explicite (seule permise sur le service de secours).
 */
import type { LatLng } from '../core/geo';
import { GeocodeError, type Geocoder, type Place } from '../services/geocode';
import { clear, h, icon } from './dom';

let seq = 0;

export interface PlaceInputOptions {
  label: string;
  placeholder: string;
  geocoder: Geocoder;
  near: () => LatLng | undefined;
  onPick: (p: Place) => void;
  onClear?: () => void;
  onLocate?: () => void;
  onPickOnMap?: () => void;
}

export class PlaceInput {
  readonly el: HTMLElement;
  private input: HTMLInputElement;
  private list: HTMLUListElement;
  private status: HTMLElement;
  private results: Place[] = [];
  private active = -1;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ctrl: AbortController | null = null;
  private selected = false;

  constructor(private o: PlaceInputOptions) {
    const id = `place-${++seq}`;
    this.input = h('input', {
      id, class: 'input', type: 'text', autocomplete: 'off', spellcheck: 'false',
      placeholder: o.placeholder, role: 'combobox', enterkeyhint: 'search', 'aria-autocomplete': 'list',
      'aria-expanded': 'false', 'aria-controls': `${id}-list`, maxlength: 200,
    }) as HTMLInputElement;
    this.list = h('ul', { id: `${id}-list`, class: 'suggestions', role: 'listbox', hidden: true, 'aria-label': `Suggestions pour ${o.label}` }) as HTMLUListElement;
    this.status = h('div', { id: `${id}-status`, class: 'field-hint', 'aria-live': 'polite' });
    const tools = h('div', { class: 'place-tools' });
    if (o.onLocate) tools.append(h('button', { type: 'button', class: 'icon-btn', title: 'Utiliser ma position', 'aria-label': `${o.label} : utiliser ma position`, onclick: () => o.onLocate!() }, icon('locate', 18)));
    if (o.onPickOnMap) tools.append(h('button', { type: 'button', class: 'icon-btn', title: 'Choisir sur la carte', 'aria-label': `${o.label} : choisir sur la carte`, onclick: () => o.onPickOnMap!() }, icon('pin', 18)));
    if (o.onClear) tools.append(h('button', { type: 'button', class: 'icon-btn', title: 'Effacer', 'aria-label': `Effacer ${o.label}`, onclick: () => { this.value = ''; o.onClear!(); } }, icon('close', 18)));
    this.el = h('div', { class: 'field place' },
      h('label', { for: id }, o.label),
      h('div', { class: 'place-row' }, this.input, tools),
      this.list,
      this.status,
    );
    this.input.addEventListener('input', () => this.onInput());
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    this.input.addEventListener('blur', () => setTimeout(() => this.close(), 150));
  }

  set value(v: string) { this.resetSearch(); this.input.value = v; this.selected = !!v; }
  get value() { return this.input.value; }
  focus() { this.input.focus(); }

  private resetSearch() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.ctrl?.abort();
    this.ctrl = null;
    this.results = [];
    this.active = -1;
    this.close();
  }

  private onInput() {
    this.resetSearch();
    if (this.selected) { this.selected = false; this.o.onClear?.(); }
    const q = this.input.value.trim();
    if (q.length < 3) { this.close(); this.status.textContent = ''; return; }
    this.timer = setTimeout(() => { this.timer = null; if (this.el.isConnected) void this.search(q, false); }, 350);
  }

  private async search(q: string, explicit: boolean) {
    this.ctrl?.abort();
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    this.status.textContent = 'Recherche…';
    try {
      const r = await this.o.geocoder.search(q, { near: this.o.near(), signal: ctrl.signal, explicit });
      if (ctrl.signal.aborted || this.ctrl !== ctrl || !this.el.isConnected || this.input.value.trim() !== q) return;
      this.results = r;
      this.status.textContent = r.length ? `${r.length} résultat(s)` : 'Aucun lieu trouvé.';
      this.render();
    } catch (e) {
      if (ctrl.signal.aborted || this.ctrl !== ctrl || !this.el.isConnected || (e as Error).name === 'AbortError') return;
      this.status.textContent = (e as Error).message;
      this.results = [];
      this.close();
      if (explicit && e instanceof GeocodeError) this.status.textContent = `${e.message} Réessayez dans un instant, ou touchez la carte.`;
    }
  }

  private render() {
    clear(this.list);
    this.active = -1;
    this.results.forEach((p, i) => {
      const li = h('li', { role: 'option', id: `${this.input.id}-opt-${i}`, 'aria-selected': 'false' },
        h('span', { class: 'sugg-label' }, p.label), h('span', { class: 'sugg-detail' }, p.detail));
      li.addEventListener('mousedown', (e) => { e.preventDefault(); this.pick(i); });
      this.list.append(li);
    });
    const open = this.results.length > 0;
    this.list.hidden = !open;
    this.input.setAttribute('aria-expanded', String(open));
  }

  private close() {
    this.list.hidden = true;
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
  }

  private move(d: number) {
    if (!this.results.length) return;
    this.active = (this.active + d + this.results.length) % this.results.length;
    [...this.list.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === this.active)));
    this.input.setAttribute('aria-activedescendant', `${this.input.id}-opt-${this.active}`);
  }

  private onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (this.list.hidden && this.results.length) this.render(); this.move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); this.move(-1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (!this.list.hidden && this.results.length) this.pick(this.active >= 0 ? this.active : 0);
      else if (this.input.value.trim().length >= 3) {
        if (this.timer) clearTimeout(this.timer);
        void this.search(this.input.value.trim(), true);
      }
    } else if (e.key === 'Escape') this.close();
  }

  private pick(i: number) {
    const p = this.results[i];
    if (!p) return;
    this.resetSearch();
    this.selected = true;
    this.input.value = p.label;
    this.status.textContent = p.detail;
    this.close();
    this.o.onPick(p);
  }

  setHint(text: string) { this.status.textContent = text; }
}
