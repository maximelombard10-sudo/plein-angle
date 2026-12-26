/**
 * Moteur de synchronisation indépendant du fournisseur (OneDrive ou autre).
 *
 * Fusion à trois voies, sortie par sortie, à partir de :
 *  - L : la base locale ;
 *  - R : le fichier distant ;
 *  - B : la « base commune », copie du distant lors de la dernière synchro réussie.
 *
 * Règles :
 *  - modifié d'un seul côté → la modification est appliquée de l'autre côté ;
 *  - modifié des deux côtés (ou modifié d'un côté et supprimé de l'autre) →
 *    CONFLIT : aucune version n'est écrasée, l'utilisateur choisit ;
 *  - un conflit en attente n'est jamais résolu automatiquement : la version
 *    locale reste en local, la version distante reste sur le serveur.
 *  - l'écriture distante est conditionnelle (eTag) : si le fichier a changé
 *    entre la lecture et l'écriture, la synchro recommence (pas d'écrasement).
 */
import { sameOuting, type Database, type Outing, type Tombstone } from '../data/schema';

export interface RemoteFile {
  db: Database | null;
  etag: string | null;
}

export interface RemoteAdapter {
  read(signal?: AbortSignal): Promise<RemoteFile>;
  /** Écrit si et seulement si l'eTag distant vaut `etag` (null : le fichier ne doit pas exister). */
  write(db: Database, etag: string | null, signal?: AbortSignal): Promise<{ etag: string }>;
}

/** Le fichier distant a changé depuis la lecture (HTTP 412 / 409). */
export class RemoteChangedError extends Error {
  constructor() { super('Le fichier distant a été modifié entre-temps.'); this.name = 'RemoteChangedError'; }
}
export class SyncNetworkError extends Error {
  constructor(msg = 'Connexion à OneDrive impossible (réseau indisponible).') { super(msg); this.name = 'SyncNetworkError'; }
}
export class SyncAuthError extends Error {
  constructor(msg = 'Session Microsoft expirée : reconnectez-vous.') { super(msg); this.name = 'SyncAuthError'; }
}

export interface Conflict {
  id: string;
  /** null : supprimée de ce côté */
  local: Outing | null;
  remote: Outing | null;
  detectedAt: string;
}

export interface MergeResult {
  local: Database;
  remote: Database;
  conflicts: Conflict[];
  /** nombre de sorties locales modifiées ou supprimées par la fusion */
  localChanges: number;
}

const tombMap = (ts: Tombstone[]) => new Map(ts.map((t) => [t.id, t]));

export function threeWayMerge(
  L: Database,
  R: Database,
  B: Database | null,
  pending: Set<string> = new Set(),
  now = new Date().toISOString(),
): MergeResult {
  const lm = new Map(L.outings.map((o) => [o.id, o]));
  const rm = new Map(R.outings.map((o) => [o.id, o]));
  const bm = new Map((B?.outings ?? []).map((o) => [o.id, o]));
  const lt = tombMap(L.tombstones);
  const rt = tombMap(R.tombstones);
  const ids = new Set([...lm.keys(), ...rm.keys(), ...bm.keys()]);
  const outL: Outing[] = [];
  const outR: Outing[] = [];
  const conflicts: Conflict[] = [];
  let localChanges = 0;
  const keepBoth = (l: Outing | undefined, r: Outing | undefined, id: string) => {
    if (l) outL.push(l);
    if (r) outR.push(r);
    conflicts.push({ id, local: l ?? null, remote: r ?? null, detectedAt: now });
  };

  for (const id of ids) {
    const l = lm.get(id);
    const r = rm.get(id);
    const b = bm.get(id);
    if (pending.has(id)) {
      if (l && r && sameOuting(l, r)) { outL.push(l); outR.push(r); continue; }
      keepBoth(l, r, id);
      continue;
    }
    if (l && r) {
      if (sameOuting(l, r)) { outL.push(l); outR.push(r); }
      else if (b && sameOuting(l, b)) { outL.push(r); outR.push(r); localChanges++; }
      else if (b && sameOuting(r, b)) { outL.push(l); outR.push(l); }
      else keepBoth(l, r, id);
    } else if (l && !r) {
      if (b) {
        // supprimée à distance
        if (sameOuting(l, b)) localChanges++; // suppression propagée
        else keepBoth(l, undefined, id);
      } else {
        const tomb = rt.get(id);
        if (tomb && tomb.deletedAt >= l.updatedAt) keepBoth(l, undefined, id);
        else { outL.push(l); outR.push(l); }
      }
    } else if (!l && r) {
      if (b) {
        // supprimée localement
        if (!sameOuting(r, b)) keepBoth(undefined, r, id);
        // sinon : suppression propagée au distant (on n'ajoute rien)
      } else {
        const tomb = lt.get(id);
        if (tomb && tomb.deletedAt >= r.updatedAt) { /* supprimée localement après création distante */ }
        else { outL.push(r); outR.push(r); localChanges++; }
      }
    }
  }

  const present = new Set([...outL, ...outR].map((o) => o.id));
  const tombs = new Map<string, Tombstone>();
  for (const t of [...L.tombstones, ...R.tombstones]) {
    if (present.has(t.id)) continue;
    const prev = tombs.get(t.id);
    if (!prev || t.deletedAt > prev.deletedAt) tombs.set(t.id, t);
  }
  // sorties supprimées par la fusion → pierre tombale pour les appareils sans base commune
  for (const id of ids) {
    if (!present.has(id) && !tombs.has(id)) tombs.set(id, { id, deletedAt: now });
  }
  const tombstones = [...tombs.values()].slice(-5000);
  const settings = L.settings.updatedAt >= R.settings.updatedAt ? L.settings : R.settings;
  if (settings !== L.settings) localChanges++;
  return {
    local: { ...L, settings, outings: outL, tombstones },
    remote: { ...R, schema: L.schema, schemaVersion: L.schemaVersion, settings, outings: outR, tombstones },
    conflicts,
    localChanges,
  };
}

export interface SyncState {
  base: Database | null;
  etag: string | null;
  conflicts: Conflict[];
}

export interface SyncOutcome {
  local: Database;
  state: SyncState;
  uploaded: boolean;
  localChanges: number;
}

const sig = (db: Database) => JSON.stringify({ o: [...db.outings].sort((a, b) => a.id.localeCompare(b.id)), s: db.settings, t: db.tombstones.length });

/**
 * Un cycle complet : lecture, fusion, écriture conditionnelle.
 * Recommence (3 fois max) si le fichier distant change pendant le cycle.
 */
export async function syncOnce(
  local: Database,
  state: SyncState,
  remote: RemoteAdapter,
  signal?: AbortSignal,
): Promise<SyncOutcome> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const file = await remote.read(signal);
    const remoteDb: Database = file.db ?? { ...local, outings: [], tombstones: [], settings: { ...local.settings, updatedAt: '1970-01-01T00:00:00.000Z' } };
    // Sans fichier distant, la base commune n'a plus de sens (fichier supprimé) : on repart de zéro.
    const base = file.db ? state.base : null;
    const pending = new Set(state.conflicts.map((c) => c.id));
    const m = threeWayMerge(local, remoteDb, base, pending);
    let etag = file.etag;
    let uploaded = false;
    if (!file.db || sig(m.remote) !== sig(remoteDb)) {
      try {
        etag = (await remote.write(m.remote, file.db ? file.etag : null, signal)).etag;
        uploaded = true;
      } catch (e) {
        if (e instanceof RemoteChangedError) continue; // relire et refusionner
        throw e;
      }
    }
    return {
      local: m.local,
      state: { base: m.remote, etag, conflicts: m.conflicts },
      uploaded,
      localChanges: m.localChanges,
    };
  }
  throw new RemoteChangedError();
}

export type Resolution = 'local' | 'remote' | 'both';

/**
 * Applique le choix de l'utilisateur sur la base locale. La synchro suivante
 * propage le résultat (la base commune vaut la version distante).
 */
export function resolveConflict(local: Database, state: SyncState, id: string, choice: Resolution, newId: () => string, now = new Date().toISOString()): { local: Database; state: SyncState } {
  const c = state.conflicts.find((x) => x.id === id);
  if (!c) return { local, state };
  let outings = local.outings.filter((o) => o.id !== id);
  const bump = (o: Outing): Outing => ({ ...o, updatedAt: now, revision: o.revision + 1 });
  if (choice === 'local') {
    if (c.local) outings.push(bump(c.local));
  } else if (choice === 'remote') {
    if (c.remote) outings.push(c.remote);
  } else {
    if (c.remote) outings.push(c.remote);
    if (c.local) {
      const copy = bump({ ...structuredClone(c.local), id: newId(), name: `${c.local.name} (cet appareil)`.slice(0, 120) });
      copy.waypoints = copy.waypoints.map((w) => ({ ...w, id: newId() }));
      outings.push(copy);
    }
  }
  const tombstones = local.tombstones.filter((t) => t.id !== id);
  if (!outings.some((o) => o.id === id)) tombstones.push({ id, deletedAt: now });
  outings = [...outings];
  // La base commune est alignée sur le distant pour cet identifiant :
  // garder la version locale = modification locale à propager.
  const base = state.base ? { ...state.base } : null;
  if (base) {
    base.outings = base.outings.filter((o) => o.id !== id);
    if (c.remote) base.outings.push(c.remote);
  }
  return {
    local: { ...local, outings, tombstones },
    state: { ...state, base, conflicts: state.conflicts.filter((x) => x.id !== id) },
  };
}
