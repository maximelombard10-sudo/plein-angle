/**
 * Schéma de la base JSON Plein Angle (version 1) : types, validation stricte,
 * assainissement et migrations. Référence formelle : schema/plein-angle.schema.json
 *
 * Règles de sécurité appliquées à toute donnée externe (import, OneDrive) :
 *  - seules les propriétés connues sont recopiées (pas de pollution de prototype) ;
 *  - types, bornes et longueurs vérifiés ; chaînes nettoyées des caractères de contrôle ;
 *  - aucune donnée n'est jamais interprétée comme du HTML.
 */
import { isProfileId, type ProfileId } from '../core/profiles';

export const SCHEMA_ID = 'plein-angle/db';
export const SCHEMA_VERSION = 1;

export const LIMITS = {
  fileBytes: 10 * 1024 * 1024,
  outings: 2000,
  waypoints: 60,
  warnings: 30,
  name: 120,
  notes: 4000,
  label: 200,
  polyline: 2_000_000,
  tombstones: 10000,
} as const;

export type Mode = 'boucle' | 'itineraire';
export type WaypointRole = 'depart' | 'etape' | 'arrivee';

export interface Waypoint {
  id: string;
  role: WaypointRole;
  lat: number;
  lon: number;
  label: string;
  /** point ajouté automatiquement par l'algorithme (boucle, détour) */
  generated: boolean;
}

export interface StoredWarning {
  code: string;
  severity: 'info' | 'warn';
  message: string;
}

export interface StoredRoute {
  polyline6: string;
  distanceKm: number;
  durationMin: number;
  sinuosity: number;
  repeatedKm: number;
  warnings: StoredWarning[];
  computedAt: string;
  engine: string;
}

export interface Target {
  type: 'distance' | 'duration';
  value: number;
}

export interface Outing {
  id: string;
  name: string;
  notes: string;
  mode: Mode;
  profile: ProfileId;
  target: Target | null;
  returnToStart: boolean;
  /** cap préférentiel pour les boucles (degrés) ou null */
  heading: number | null;
  waypoints: Waypoint[];
  route: StoredRoute | null;
  createdAt: string;
  updatedAt: string;
  /** compteur incrémenté à chaque modification (détection de conflits) */
  revision: number;
}

export interface Settings {
  defaultProfile: ProfileId;
  defaultMode: Mode;
  updatedAt: string;
}

export interface Tombstone {
  id: string;
  deletedAt: string;
}

export interface Database {
  schema: typeof SCHEMA_ID;
  schemaVersion: number;
  settings: Settings;
  outings: Outing[];
  tombstones: Tombstone[];
}

export class ValidationError extends Error {
  constructor(public issues: string[]) {
    super(`Données invalides : ${issues.slice(0, 5).join(' ; ')}${issues.length > 5 ? ` (+${issues.length - 5})` : ''}`);
    this.name = 'ValidationError';
  }
}

/* ---------------------------------------------------------------- */

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
// eslint-disable-next-line no-control-regex
const CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function newId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export const nowIso = () => new Date().toISOString();

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

class Ctx {
  issues: string[] = [];
  err(path: string, msg: string) {
    if (this.issues.length < 200) this.issues.push(`${path} : ${msg}`);
  }
  str(o: Obj, k: string, path: string, max: number, def?: string): string {
    const v = o[k];
    if (v === undefined && def !== undefined) return def;
    if (typeof v !== 'string') { this.err(`${path}.${k}`, 'texte attendu'); return def ?? ''; }
    if (v.length > max) { this.err(`${path}.${k}`, `trop long (max ${max})`); return v.slice(0, max); }
    return v.replace(CTRL_RE, '');
  }
  num(o: Obj, k: string, path: string, min: number, max: number, def?: number): number {
    const v = o[k];
    if (v === undefined && def !== undefined) return def;
    if (typeof v !== 'number' || !Number.isFinite(v)) { this.err(`${path}.${k}`, 'nombre attendu'); return def ?? min; }
    if (v < min || v > max) { this.err(`${path}.${k}`, `hors limites [${min}, ${max}]`); return Math.min(max, Math.max(min, v)); }
    return v;
  }
  bool(o: Obj, k: string, path: string, def: boolean): boolean {
    const v = o[k];
    if (v === undefined) return def;
    if (typeof v !== 'boolean') { this.err(`${path}.${k}`, 'booléen attendu'); return def; }
    return v;
  }
  id(o: Obj, k: string, path: string): string {
    const v = o[k];
    if (typeof v !== 'string' || !ID_RE.test(v)) { this.err(`${path}.${k}`, 'identifiant invalide'); return newId(); }
    return v;
  }
  date(o: Obj, k: string, path: string, def?: string): string {
    const v = o[k];
    if (v === undefined && def !== undefined) return def;
    if (typeof v !== 'string' || !ISO_RE.test(v) || Number.isNaN(Date.parse(v))) {
      this.err(`${path}.${k}`, 'date ISO 8601 UTC attendue');
      return def ?? nowIso();
    }
    return v;
  }
  oneOf<T extends string>(o: Obj, k: string, path: string, values: readonly T[], def?: T): T {
    const v = o[k];
    if (v === undefined && def !== undefined) return def;
    if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) {
      this.err(`${path}.${k}`, `valeur attendue parmi ${values.join(', ')}`);
      return def ?? values[0];
    }
    return v as T;
  }
}

function parseWaypoint(c: Ctx, v: unknown, path: string): Waypoint | null {
  if (!isObj(v)) { c.err(path, 'objet attendu'); return null; }
  return {
    id: c.id(v, 'id', path),
    role: c.oneOf(v, 'role', path, ['depart', 'etape', 'arrivee'] as const),
    lat: c.num(v, 'lat', path, -90, 90),
    lon: c.num(v, 'lon', path, -180, 180),
    label: c.str(v, 'label', path, LIMITS.label, ''),
    generated: c.bool(v, 'generated', path, false),
  };
}

function parseRoute(c: Ctx, v: unknown, path: string): StoredRoute | null {
  if (v === null || v === undefined) return null;
  if (!isObj(v)) { c.err(path, 'objet ou null attendu'); return null; }
  const poly = c.str(v, 'polyline6', path, LIMITS.polyline);
  if (/[^\x3f-\x7e]/.test(poly)) c.err(`${path}.polyline6`, 'caractères non autorisés');
  const warnings: StoredWarning[] = [];
  const ws = v.warnings ?? [];
  if (!Array.isArray(ws)) c.err(`${path}.warnings`, 'liste attendue');
  else ws.slice(0, LIMITS.warnings).forEach((w, i) => {
    const p = `${path}.warnings[${i}]`;
    if (!isObj(w)) { c.err(p, 'objet attendu'); return; }
    warnings.push({
      code: c.str(w, 'code', p, 40),
      severity: c.oneOf(w, 'severity', p, ['info', 'warn'] as const, 'info'),
      message: c.str(w, 'message', p, 500),
    });
  });
  return {
    polyline6: poly,
    distanceKm: c.num(v, 'distanceKm', path, 0, 100000),
    durationMin: c.num(v, 'durationMin', path, 0, 100000),
    sinuosity: c.num(v, 'sinuosity', path, 0, 100, 0),
    repeatedKm: c.num(v, 'repeatedKm', path, 0, 100000, 0),
    warnings,
    computedAt: c.date(v, 'computedAt', path),
    engine: c.str(v, 'engine', path, 60, 'valhalla'),
  };
}

function parseTarget(c: Ctx, v: unknown, path: string): Target | null {
  if (v === null || v === undefined) return null;
  if (!isObj(v)) { c.err(path, 'objet ou null attendu'); return null; }
  const type = c.oneOf(v, 'type', path, ['distance', 'duration'] as const);
  return { type, value: c.num(v, 'value', path, 1, type === 'distance' ? 2000 : 2000) };
}

export function parseOuting(c: Ctx, v: unknown, path: string): Outing | null {
  if (!isObj(v)) { c.err(path, 'objet attendu'); return null; }
  const createdAt = c.date(v, 'createdAt', path);
  const profile = isProfileId(v.profile) ? v.profile : (c.err(`${path}.profile`, 'profil inconnu'), 'sinueux');
  const wps = v.waypoints;
  const waypoints: Waypoint[] = [];
  if (!Array.isArray(wps)) c.err(`${path}.waypoints`, 'liste attendue');
  else {
    if (wps.length > LIMITS.waypoints) c.err(`${path}.waypoints`, `trop de points (max ${LIMITS.waypoints})`);
    wps.slice(0, LIMITS.waypoints).forEach((w, i) => {
      const p = parseWaypoint(c, w, `${path}.waypoints[${i}]`);
      if (p) waypoints.push(p);
    });
  }
  const heading = v.heading === null || v.heading === undefined ? null : c.num(v, 'heading', path, 0, 360);
  return {
    id: c.id(v, 'id', path),
    name: c.str(v, 'name', path, LIMITS.name).trim() || 'Sortie sans nom',
    notes: c.str(v, 'notes', path, LIMITS.notes, ''),
    mode: c.oneOf(v, 'mode', path, ['boucle', 'itineraire'] as const),
    profile,
    target: parseTarget(c, v.target, `${path}.target`),
    returnToStart: c.bool(v, 'returnToStart', path, false),
    heading,
    waypoints,
    route: parseRoute(c, v.route, `${path}.route`),
    createdAt,
    updatedAt: c.date(v, 'updatedAt', path, createdAt),
    revision: Math.round(c.num(v, 'revision', path, 0, Number.MAX_SAFE_INTEGER, 1)),
  };
}

export function defaultSettings(): Settings {
  return { defaultProfile: 'sinueux', defaultMode: 'boucle', updatedAt: nowIso() };
}

function parseSettings(c: Ctx, v: unknown): Settings {
  if (v === undefined) return defaultSettings();
  if (!isObj(v)) { c.err('settings', 'objet attendu'); return defaultSettings(); }
  return {
    defaultProfile: isProfileId(v.defaultProfile) ? v.defaultProfile : 'sinueux',
    defaultMode: c.oneOf(v, 'defaultMode', 'settings', ['boucle', 'itineraire'] as const, 'boucle'),
    updatedAt: c.date(v, 'updatedAt', 'settings', nowIso()),
  };
}

export function emptyDatabase(): Database {
  return { schema: SCHEMA_ID, schemaVersion: SCHEMA_VERSION, settings: defaultSettings(), outings: [], tombstones: [] };
}

/* --------------------------- Migrations --------------------------- */

/**
 * Chaque migration transforme un document de la version N vers N+1.
 * Pour ajouter une version : incrémenter SCHEMA_VERSION, ajouter la fonction
 * ici, mettre à jour le schéma JSON et les tests (tests/unit/schema.test.ts).
 */
export const MIGRATIONS: Record<number, (doc: Obj) => Obj> = {
  // 0 → 1 : documents « prototype » sans en-tête, avec une liste `sorties`.
  0: (doc) => ({
    schema: SCHEMA_ID,
    schemaVersion: 1,
    settings: doc.settings,
    outings: Array.isArray(doc.outings) ? doc.outings : Array.isArray(doc.sorties) ? doc.sorties : [],
    tombstones: [],
  }),
};

export function migrate(doc: Obj): { doc: Obj; from: number } {
  let version = typeof doc.schemaVersion === 'number' ? doc.schemaVersion : 0;
  const from = version;
  if (!Number.isInteger(version) || version < 0) throw new ValidationError(['schemaVersion : valeur invalide']);
  if (version > SCHEMA_VERSION) {
    throw new ValidationError([
      `schemaVersion ${version} : fichier créé par une version plus récente de Plein Angle (version prise en charge : ${SCHEMA_VERSION}). Mettez l’application à jour.`,
    ]);
  }
  let cur = doc;
  while (version < SCHEMA_VERSION) {
    const m = MIGRATIONS[version];
    if (!m) throw new ValidationError([`aucune migration depuis la version ${version}`]);
    cur = m(cur);
    version++;
  }
  return { doc: cur, from };
}

/**
 * Valide et normalise un document. En mode strict (import, OneDrive), toute
 * anomalie lève une ValidationError : rien n'est importé partiellement.
 */
export function parseDatabase(raw: unknown, opts: { strict?: boolean } = {}): { db: Database; migratedFrom: number; issues: string[] } {
  if (!isObj(raw)) throw new ValidationError(['racine : objet JSON attendu']);
  if (raw.schema !== undefined && raw.schema !== SCHEMA_ID) throw new ValidationError([`schema : « ${String(raw.schema).slice(0, 40)} » n’est pas un fichier Plein Angle`]);
  const { doc, from } = migrate(raw);
  const c = new Ctx();
  const settings = parseSettings(c, doc.settings);
  const outings: Outing[] = [];
  const list = doc.outings;
  if (!Array.isArray(list)) c.err('outings', 'liste attendue');
  else {
    if (list.length > LIMITS.outings) c.err('outings', `trop de sorties (max ${LIMITS.outings})`);
    const seen = new Set<string>();
    list.slice(0, LIMITS.outings).forEach((o, i) => {
      const out = parseOuting(c, o, `outings[${i}]`);
      if (!out) return;
      if (seen.has(out.id)) { c.err(`outings[${i}].id`, 'identifiant en double'); return; }
      seen.add(out.id);
      outings.push(out);
    });
  }
  const tombstones: Tombstone[] = [];
  if (Array.isArray(doc.tombstones)) {
    doc.tombstones.slice(0, LIMITS.tombstones).forEach((t, i) => {
      if (!isObj(t)) return c.err(`tombstones[${i}]`, 'objet attendu');
      tombstones.push({ id: c.id(t, 'id', `tombstones[${i}]`), deletedAt: c.date(t, 'deletedAt', `tombstones[${i}]`) });
    });
  }
  if (opts.strict && c.issues.length) throw new ValidationError(c.issues);
  return {
    db: { schema: SCHEMA_ID, schemaVersion: SCHEMA_VERSION, settings, outings, tombstones },
    migratedFrom: from,
    issues: c.issues,
  };
}

/** Parse un texte JSON externe avec contrôle de taille. */
export function parseJsonText(text: string): unknown {
  if (text.length > LIMITS.fileBytes) throw new ValidationError([`fichier trop volumineux (max ${LIMITS.fileBytes / 1024 / 1024} Mo)`]);
  try {
    return JSON.parse(text);
  } catch {
    throw new ValidationError(['le fichier n’est pas un JSON valide']);
  }
}

/** Sérialisation stable (clés triées) pour comparer deux versions d'une sortie. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  if (isObj(v)) return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
  return JSON.stringify(v);
}

export function sameOuting(a: Outing, b: Outing): boolean {
  return stableStringify(a) === stableStringify(b);
}
