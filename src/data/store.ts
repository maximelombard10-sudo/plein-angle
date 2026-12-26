/**
 * Stockage local persistant (localStorage) de la base JSON.
 * - Clé versionnée ; sauvegarde automatique avant toute migration ou
 *   remplacement complet (3 sauvegardes conservées).
 * - Toute écriture est validée ; une base locale corrompue n'est jamais
 *   écrasée silencieusement : elle est mise de côté sous une clé de secours.
 * - Synchronisation entre onglets via l'événement « storage ».
 */
import {
  emptyDatabase, newId, nowIso, parseDatabase, SCHEMA_VERSION,
  type Database, type Outing, type Settings,
} from './schema';

export const DB_KEY = 'plein-angle:db';
export const BACKUP_PREFIX = 'plein-angle:backup:';
const MAX_BACKUPS = 3;

export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
  key(i: number): string | null;
  readonly length: number;
}

/** Stockage mémoire de repli (navigation privée stricte, stockage désactivé). */
export class MemoryKV implements KV {
  private m = new Map<string, string>();
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  removeItem(k: string) { this.m.delete(k); }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  get length() { return this.m.size; }
}

export function pickStorage(): { kv: KV; persistent: boolean } {
  try {
    const ls = globalThis.localStorage;
    const t = '__pa_test__';
    ls.setItem(t, '1');
    ls.removeItem(t);
    return { kv: ls, persistent: true };
  } catch {
    return { kv: new MemoryKV(), persistent: false };
  }
}

export class StorageFullError extends Error {
  constructor() {
    super('Espace de stockage du navigateur saturé : exportez vos sorties puis supprimez-en quelques-unes.');
  }
}

type Listener = (db: Database, origin: 'local' | 'external') => void;

export class Store {
  private db: Database;
  private listeners = new Set<Listener>();
  /** message à afficher au démarrage (récupération, migration…) */
  startupNotice: string | null = null;

  constructor(private kv: KV, seed?: () => Database | null) {
    this.db = this.load(seed);
  }

  private load(seed?: () => Database | null): Database {
    const raw = this.kv.getItem(DB_KEY);
    if (!raw) {
      const initial = seed?.() ?? emptyDatabase();
      this.write(initial);
      return initial;
    }
    try {
      const { db, migratedFrom, issues } = parseDatabase(JSON.parse(raw));
      if (migratedFrom !== SCHEMA_VERSION) {
        this.backup(raw, `migration-v${migratedFrom}`);
        this.write(db);
        this.startupNotice = `Vos données ont été mises à jour vers le format v${SCHEMA_VERSION} (sauvegarde conservée).`;
      } else if (issues.length) {
        this.backup(raw, 'reparation');
        this.write(db);
        this.startupNotice = `${issues.length} anomalie(s) corrigée(s) dans vos données locales (sauvegarde conservée).`;
      }
      return db;
    } catch (e) {
      // Base illisible : on la conserve à part et on repart d'une base vide.
      this.backup(raw, 'illisible');
      const fresh = emptyDatabase();
      this.write(fresh);
      this.startupNotice = `Vos données locales étaient illisibles (${(e as Error).message}). Elles ont été mises de côté ; utilisez Données › Sauvegardes pour les récupérer.`;
      return fresh;
    }
  }

  private write(db: Database) {
    try {
      this.kv.setItem(DB_KEY, JSON.stringify(db));
    } catch (e) {
      if (e instanceof DOMException && /quota/i.test(e.name + e.message)) throw new StorageFullError();
      throw e;
    }
  }

  backup(raw: string, reason: string) {
    const key = `${BACKUP_PREFIX}${nowIso()}:${reason}`;
    try {
      this.kv.setItem(key, raw);
    } catch {
      /* espace insuffisant pour la sauvegarde : on n'interrompt pas */
    }
    const keys = this.backupKeys();
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_BACKUPS))) this.kv.removeItem(k);
  }

  backupKeys(): string[] {
    const out: string[] = [];
    for (let i = 0; i < this.kv.length; i++) {
      const k = this.kv.key(i);
      if (k?.startsWith(BACKUP_PREFIX)) out.push(k);
    }
    return out.sort();
  }

  readBackup(key: string): string | null {
    return key.startsWith(BACKUP_PREFIX) ? this.kv.getItem(key) : null;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(origin: 'local' | 'external') {
    for (const l of this.listeners) l(this.db, origin);
  }

  /** Copie profonde : les appelants ne peuvent pas modifier l'état interne. */
  snapshot(): Database {
    return structuredClone(this.db);
  }

  get outings(): Outing[] {
    return [...this.db.outings].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  get settings(): Settings {
    return { ...this.db.settings };
  }

  get(id: string): Outing | undefined {
    const o = this.db.outings.find((x) => x.id === id);
    return o ? structuredClone(o) : undefined;
  }

  private commit(next: Database, origin: 'local' | 'external' = 'local') {
    // validation systématique avant écriture
    const { db } = parseDatabase(JSON.parse(JSON.stringify(next)), { strict: true });
    this.write(db);
    this.db = db;
    this.emit(origin);
  }

  /** Crée ou met à jour une sortie (révision et date de modification gérées ici). */
  save(o: Omit<Outing, 'createdAt' | 'updatedAt' | 'revision'> & Partial<Pick<Outing, 'createdAt'>>): Outing {
    const now = nowIso();
    const prev = this.db.outings.find((x) => x.id === o.id);
    const saved: Outing = {
      ...structuredClone(o),
      createdAt: prev?.createdAt ?? o.createdAt ?? now,
      updatedAt: now,
      revision: (prev?.revision ?? 0) + 1,
    } as Outing;
    const outings = prev ? this.db.outings.map((x) => (x.id === o.id ? saved : x)) : [...this.db.outings, saved];
    this.commit({ ...this.db, outings, tombstones: this.db.tombstones.filter((t) => t.id !== o.id) });
    return structuredClone(saved);
  }

  duplicate(id: string): Outing | null {
    const src = this.db.outings.find((x) => x.id === id);
    if (!src) return null;
    const copy = structuredClone(src);
    copy.id = newId();
    copy.name = `${src.name} (copie)`.slice(0, 120);
    copy.waypoints = copy.waypoints.map((w) => ({ ...w, id: newId() }));
    delete (copy as Partial<Outing>).createdAt;
    return this.save(copy);
  }

  remove(id: string): Outing | null {
    const prev = this.db.outings.find((x) => x.id === id);
    if (!prev) return null;
    this.commit({
      ...this.db,
      outings: this.db.outings.filter((x) => x.id !== id),
      tombstones: [...this.db.tombstones.filter((t) => t.id !== id), { id, deletedAt: nowIso() }],
    });
    return structuredClone(prev);
  }

  /** Restaure une sortie supprimée (annulation) avec son identifiant d'origine. */
  restore(o: Outing) {
    this.commit({
      ...this.db,
      outings: [...this.db.outings.filter((x) => x.id !== o.id), o],
      tombstones: this.db.tombstones.filter((t) => t.id !== o.id),
    });
  }

  updateSettings(patch: Partial<Omit<Settings, 'updatedAt'>>) {
    this.commit({ ...this.db, settings: { ...this.db.settings, ...patch, updatedAt: nowIso() } });
  }

  /** Remplace la base (import « remplacer », synchronisation) après sauvegarde. */
  replace(db: Database, origin: 'local' | 'external' = 'local', backupReason?: string) {
    if (backupReason) this.backup(JSON.stringify(this.db), backupReason);
    this.commit(db, origin);
  }

  /** Recharge depuis le stockage (modification faite dans un autre onglet). */
  reloadFromStorage() {
    const raw = this.kv.getItem(DB_KEY);
    if (!raw) return;
    try {
      this.db = parseDatabase(JSON.parse(raw)).db;
      this.emit('external');
    } catch {
      /* ignoré : l'autre onglet a écrit une donnée invalide, on garde l'état courant */
    }
  }
}
