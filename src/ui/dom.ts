/**
 * Utilitaires d'interface. Toutes les données sont insérées via textContent
 * ou des attributs : aucune chaîne n'est jamais interprétée comme du HTML.
 */
type Attrs = Record<string, string | number | boolean | null | undefined | EventListener>;
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export function clear(el: Element) {
  while (el.firstChild) el.firstChild.remove();
}

export function $(sel: string, root: ParentNode = document): HTMLElement {
  const el = root.querySelector(sel);
  if (!el) throw new Error(`Élément introuvable : ${sel}`);
  return el as HTMLElement;
}

/** Icônes SVG en ligne (tracées à la main, sans dépendance). */
const ICONS: Record<string, string> = {
  loop: 'M12 4a8 8 0 1 0 8 8h-2a6 6 0 1 1-1.76-4.24L14 10h6V4l-2.35 2.35A7.97 7.97 0 0 0 12 4z',
  route: 'M6 3a3 3 0 0 0-1 5.83V21h2v-5h6a5 5 0 0 0 0-10H9.83A3 3 0 0 0 6 3zm7 5a3 3 0 0 1 0 6H7V8.83c.36-.13.7-.32 1-.56V8h5z',
  pin: 'M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z',
  locate: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm9 3h-2.06A7 7 0 0 0 13 5.06V3h-2v2.06A7 7 0 0 0 5.06 11H3v2h2.06A7 7 0 0 0 11 18.94V21h2v-2.06A7 7 0 0 0 18.94 13H21v-2zm-9 6a5 5 0 1 1 0-10 5 5 0 0 1 0 10z',
  plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
  close: 'M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6z',
  up: 'M12 7l-6 6 1.4 1.4L12 9.8l4.6 4.6L18 13z',
  down: 'M12 17l6-6-1.4-1.4L12 14.2 7.4 9.6 6 11z',
  save: 'M5 3h11l3 3v15H5V3zm2 2v5h8V5H7zm5 8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  download: 'M11 4h2v8.2l3.3-3.3 1.4 1.4L12 16l-5.7-5.7 1.4-1.4 3.3 3.3V4zM5 18h14v2H5z',
  upload: 'M11 16h2V7.8l3.3 3.3 1.4-1.4L12 4 6.3 9.7l1.4 1.4L11 7.8V16zM5 18h14v2H5z',
  shuffle: 'M14 4h6v6l-2.3-2.3-4.3 4.3-1.4-1.4 4.3-4.3L14 4zM4 18.6 16.3 6.3l1.4 1.4L5.4 20 4 18.6zM14 20h6v-6l-2.3 2.3-3.1-3.1-1.4 1.4 3.1 3.1L14 20zM9.3 10.7 4 5.4 5.4 4l5.3 5.3-1.4 1.4z',
  list: 'M4 6h2v2H4V6zm4 0h12v2H8V6zm-4 5h2v2H4v-2zm4 0h12v2H8v-2zm-4 5h2v2H4v-2zm4 0h12v2H8v-2z',
  data: 'M12 3C7.6 3 4 4.3 4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6c0-1.7-3.6-3-8-3zm0 2c3.9 0 6 1.1 6 1s-2.1 1-6 1-6-.9-6-1 2.1-1 6-1zm6 13c0 .1-2.1 1-6 1s-6-.9-6-1v-2.6c1.5.7 3.6 1.1 6 1.1s4.5-.4 6-1.1V18zm0-5c0 .1-2.1 1-6 1s-6-.9-6-1v-2.6c1.5.7 3.6 1.1 6 1.1s4.5-.4 6-1.1V13z',
  cloud: 'M19.35 10.04A7.49 7.49 0 0 0 12 4a7.5 7.5 0 0 0-6.65 4.04A6 6 0 0 0 6 20h13a5 5 0 0 0 .35-9.96z',
  copy: 'M8 3h11v13h-2V5H8V3zM5 7h11v14H5V7zm2 2v10h7V9H7z',
  trash: 'M9 3h6l1 2h4v2H4V5h4l1-2zM6 8h12l-1 13H7L6 8z',
  edit: 'M4 17.2V20h2.8l8.3-8.3-2.8-2.8L4 17.2zM19.7 7.1a1 1 0 0 0 0-1.4l-1.4-1.4a1 1 0 0 0-1.4 0l-1.1 1.1 2.8 2.8 1.1-1.1z',
  warn: 'M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z',
  info: 'M11 7h2v2h-2V7zm0 4h2v6h-2v-6zm1-9a10 10 0 1 0 0 20 10 10 0 0 0 0-20z',
  menu: 'M3 6h18v2H3V6zm0 5h18v2H3v-2zm0 5h18v2H3v-2z',
  help: 'M11 18h2v-2h-2v2zm1-16a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0-14',
};

export function icon(name: keyof typeof ICONS | string, size = 20): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[name] ?? ICONS.info);
  path.setAttribute('fill', 'currentColor');
  svg.append(path);
  return svg;
}

/* ----------------------------- Annonces ----------------------------- */

export function announce(msg: string) {
  const live = document.getElementById('live');
  if (!live) return;
  live.textContent = '';
  // léger délai pour forcer la relecture par les lecteurs d'écran
  setTimeout(() => (live.textContent = msg), 30);
}

export type ToastKind = 'ok' | 'info' | 'warn' | 'error';

export function toast(msg: string, kind: ToastKind = 'info', action?: { label: string; run: () => void }, ms = 5000) {
  const host = document.getElementById('toasts');
  if (!host) return;
  const el = h('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' }, h('span', {}, msg));
  if (action) {
    el.append(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { action.run(); el.remove(); } }, action.label));
  }
  el.append(h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fermer la notification', onclick: () => el.remove() }, icon('close', 16)));
  host.append(el);
  setTimeout(() => el.remove(), action ? Math.max(ms, 8000) : ms);
}

/* ----------------------------- Dialogues ---------------------------- */

/** Ouvre un <dialog> modal natif (focus piégé, Échap pour fermer). */
export function openDialog(title: string, body: Node, buttons: Array<{ label: string; kind?: 'primary' | 'danger' | 'ghost'; value: string }>): Promise<string> {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dialog', 'aria-labelledby': 'dlg-title' }) as HTMLDialogElement;
    const form = h('form', { method: 'dialog' });
    form.append(h('h2', { id: 'dlg-title' }, title), body);
    const bar = h('div', { class: 'dialog-actions' });
    for (const b of buttons) {
      bar.append(h('button', { class: `btn btn-${b.kind ?? 'ghost'}`, value: b.value, type: 'submit' }, b.label));
    }
    form.append(bar);
    dlg.append(form);
    document.body.append(dlg);
    dlg.addEventListener('close', () => {
      resolve(dlg.returnValue || 'cancel');
      dlg.remove();
    });
    dlg.showModal();
  });
}

export async function confirmDialog(title: string, message: string, confirmLabel: string, danger = false): Promise<boolean> {
  const r = await openDialog(title, h('p', {}, message), [
    { label: 'Annuler', value: 'cancel' },
    { label: confirmLabel, value: 'ok', kind: danger ? 'danger' : 'primary' },
  ]);
  return r === 'ok';
}

export async function promptDialog(title: string, label: string, value: string, max = 120): Promise<string | null> {
  const input = h('input', { type: 'text', value, maxlength: max, required: true, class: 'input', id: 'prompt-input', autocomplete: 'off' }) as HTMLInputElement;
  const body = h('div', { class: 'field' }, h('label', { for: 'prompt-input' }, label), input);
  setTimeout(() => input.select(), 50);
  const r = await openDialog(title, body, [
    { label: 'Annuler', value: 'cancel' },
    { label: 'Valider', value: 'ok', kind: 'primary' },
  ]);
  const v = input.value.trim();
  return r === 'ok' && v ? v.slice(0, max) : null;
}

/** Téléchargement d'un fichier généré localement. */
export function downloadFile(name: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return iso;
  }
}
