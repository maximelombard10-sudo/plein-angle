/**
 * Orchestration de la synchronisation dans le navigateur :
 * déclenchements (modification locale, retour du réseau, retour sur l'onglet,
 * minuterie), reprise avec attente croissante, état persistant, conflits.
 */
import { newId, parseDatabase, type Database } from '../data/schema';
import type { KV, Store } from '../data/store';
import {
  resolveConflict, syncOnce, threeWayMerge, SyncAuthError, SyncNetworkError,
  type Conflict, type RemoteAdapter, type Resolution, type SyncState,
} from './engine';

export type SyncStatus =
  | 'off' | 'unconfigured' | 'idle' | 'syncing' | 'offline' | 'error' | 'conflict' | 'auth';

export interface SyncView {
  status: SyncStatus;
  message: string;
  lastSyncAt: string | null;
  account: string | null;
  conflicts: Conflict[];
  nextRetryAt: number | null;
}

const STATE_KEY = 'plein-angle:sync';
const BACKOFF = [5_000, 15_000, 60_000, 300_000];
const PERIOD = 120_000;

interface Persisted extends SyncState {
  enabled: boolean;
  lastSyncAt: string | null;
}

export interface Env {
  online(): boolean;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  now(): number;
}

export const browserEnv: Env = {
  online: () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as number),
  now: () => Date.now(),
};

export class SyncManager {
  private p: Persisted;
  private view: SyncView;
  private listeners = new Set<(v: SyncView) => void>();
  private timer: unknown = null;
  private running: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private generation = 0;
  private applying = false;

  constructor(
    private store: Store,
    private kv: KV,
    private adapter: () => Promise<RemoteAdapter | null>,
    private accountName: () => string | null,
    private env: Env = browserEnv,
  ) {
    this.p = this.loadState();
    this.view = { status: this.p.enabled ? 'idle' : 'off', message: '', lastSyncAt: this.p.lastSyncAt, account: null, conflicts: this.p.conflicts, nextRetryAt: null };
    store.subscribe((_db, origin) => {
      if (this.applying) return;
      this.generation++;
      if (origin === 'local' && this.p.enabled) this.schedule(3000);
    });
  }

  private loadState(): Persisted {
    const def: Persisted = { enabled: false, base: null, etag: null, conflicts: [], lastSyncAt: null };
    try {
      const raw = this.kv.getItem(STATE_KEY);
      if (!raw) return def;
      const j = JSON.parse(raw);
      const base = j.base ? parseDatabase(j.base, { strict: true }).db : null;
      const check = (o: unknown) => (o ? parseDatabase({ schema: 'plein-angle/db', schemaVersion: 1, outings: [o] }, { strict: true }).db.outings[0] : null);
      const conflicts: Conflict[] = Array.isArray(j.conflicts)
        ? j.conflicts.map((c: Conflict) => ({ id: String(c.id), local: check(c.local), remote: check(c.remote), detectedAt: String(c.detectedAt) }))
        : [];
      return { enabled: !!j.enabled, base, etag: typeof j.etag === 'string' ? j.etag : null, conflicts, lastSyncAt: typeof j.lastSyncAt === 'string' ? j.lastSyncAt : null };
    } catch {
      // état illisible : la synchro repartira sans base commune (fusion prudente, conflits explicites)
      return def;
    }
  }

  private saveState() {
    try {
      this.kv.setItem(STATE_KEY, JSON.stringify(this.p));
    } catch {
      /* stockage saturé : l'état sera reconstruit à la prochaine synchro */
    }
  }

  get enabled() { return this.p.enabled; }
  get state(): SyncView { return { ...this.view, conflicts: [...this.p.conflicts] }; }

  subscribe(fn: (v: SyncView) => void) {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<SyncView>) {
    this.view = { ...this.view, ...patch, account: this.accountName(), conflicts: [...this.p.conflicts] };
    for (const l of this.listeners) l(this.state);
  }

  enable() {
    this.p.enabled = true;
    this.saveState();
    this.failures = 0;
    this.set({ status: 'idle', message: 'Synchronisation activée.' });
    this.syncNow();
  }

  /** Désactive la synchro. Les données locales sont conservées ; l'état de synchro est effacé. */
  disable() {
    this.p = { enabled: false, base: null, etag: null, conflicts: [], lastSyncAt: null };
    this.saveState();
    if (this.timer) this.env.clearTimeout(this.timer);
    this.set({ status: 'off', message: 'Synchronisation désactivée. Vos sorties restent sur cet appareil.', nextRetryAt: null });
  }

  private schedule(ms: number) {
    if (!this.p.enabled) return;
    if (this.timer) this.env.clearTimeout(this.timer);
    this.timer = this.env.setTimeout(() => { this.timer = null; void this.syncNow(); }, ms);
  }

  /** Déclencheurs externes : retour réseau, onglet visible. */
  onOnline() { if (this.p.enabled) { this.failures = 0; void this.syncNow(); } }
  onOffline() { if (this.p.enabled) this.set({ status: 'offline', message: 'Hors ligne : les modifications seront envoyées au retour du réseau.' }); }
  onVisible() { if (this.p.enabled && this.view.status !== 'syncing') void this.syncNow(); }

  syncNow(): Promise<void> {
    if (!this.p.enabled) return Promise.resolve();
    if (this.running) { this.again = true; return this.running; }
    this.running = this.run().finally(() => {
      this.running = null;
      if (this.again) { this.again = false; void this.syncNow(); }
    });
    return this.running;
  }

  private async run() {
    if (!this.env.online()) {
      this.set({ status: 'offline', message: 'Hors ligne : synchronisation en attente du réseau.' });
      return;
    }
    const adapter = await this.adapter().catch(() => null);
    if (!adapter) {
      this.set({ status: 'auth', message: 'Connectez-vous à Microsoft pour synchroniser.' });
      return;
    }
    this.set({ status: 'syncing', message: 'Synchronisation en cours…', nextRetryAt: null });
    const snapshot = this.store.snapshot();
    const gen = this.generation;
    try {
      const out = await syncOnce(snapshot, this.p, adapter);
      let local = out.local;
      let conflicts = out.state.conflicts;
      if (this.generation !== gen) {
        // Modifications locales pendant la synchro : fusion avec l'état courant,
        // la base commune étant l'instantané de départ.
        const m = threeWayMerge(this.store.snapshot(), out.local, snapshot, new Set(conflicts.map((c) => c.id)));
        local = m.local;
        conflicts = [...conflicts.filter((c) => !m.conflicts.some((x) => x.id === c.id)), ...m.conflicts];
        this.again = true;
      }
      this.applyLocal(local, out.localChanges > 0);
      this.p = { ...this.p, base: out.state.base, etag: out.state.etag, conflicts, lastSyncAt: new Date(this.env.now()).toISOString() };
      this.saveState();
      this.failures = 0;
      this.set(
        conflicts.length
          ? { status: 'conflict', message: `${conflicts.length} conflit(s) à résoudre : aucune version n’a été écrasée.`, lastSyncAt: this.p.lastSyncAt }
          : { status: 'idle', message: 'Données synchronisées.', lastSyncAt: this.p.lastSyncAt },
      );
      this.schedule(PERIOD);
    } catch (e) {
      if (e instanceof SyncAuthError) {
        this.set({ status: 'auth', message: e.message });
        return;
      }
      const delay = BACKOFF[Math.min(this.failures, BACKOFF.length - 1)];
      this.failures++;
      const offline = e instanceof SyncNetworkError && !this.env.online();
      this.set({
        status: offline ? 'offline' : 'error',
        message: `${(e as Error).message} Nouvel essai dans ${Math.round(delay / 1000)} s.`,
        nextRetryAt: this.env.now() + delay,
      });
      this.schedule(delay);
    }
  }

  private applyLocal(db: Database, backup: boolean) {
    this.applying = true;
    try {
      this.store.replace(db, 'external', backup ? 'avant-synchro' : undefined);
    } finally {
      this.applying = false;
    }
  }

  resolve(id: string, choice: Resolution) {
    const r = resolveConflict(this.store.snapshot(), this.p, id, choice, newId);
    this.applyLocal(r.local, choice !== 'local');
    this.p = { ...this.p, ...r.state };
    this.saveState();
    this.set({ status: this.p.conflicts.length ? 'conflict' : 'idle', message: this.p.conflicts.length ? `${this.p.conflicts.length} conflit(s) restant(s).` : 'Conflit résolu.' });
    void this.syncNow();
  }
}
