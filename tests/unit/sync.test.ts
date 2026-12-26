import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { newId, parseDatabase, type Database } from '../../src/data/schema';
import { MemoryKV, Store } from '../../src/data/store';
import { RemoteChangedError, resolveConflict, SyncNetworkError, syncOnce, threeWayMerge, type RemoteAdapter, type SyncState } from '../../src/sync/engine';
import { SyncManager, type Env } from '../../src/sync/manager';

const seed = () => parseDatabase(JSON.parse(readFileSync('public/data/base-initiale.json', 'utf8')), { strict: true }).db;

/** OneDrive simulé : un fichier, un eTag, écriture conditionnelle, pannes injectables. */
class FakeDrive implements RemoteAdapter {
  data: string | null = null;
  etag = 0;
  offline = false;
  writes = 0;
  /** modification concurrente injectée entre lecture et écriture */
  beforeWrite: (() => void) | null = null;
  async read() {
    if (this.offline) throw new SyncNetworkError();
    return { db: this.data ? parseDatabase(JSON.parse(this.data), { strict: true }).db : null, etag: this.data ? `"${this.etag}"` : null };
  }
  async write(db: Database, etag: string | null) {
    if (this.offline) throw new SyncNetworkError();
    const hook = this.beforeWrite; this.beforeWrite = null; hook?.();
    if ((etag ?? null) !== (this.data ? `"${this.etag}"` : null)) throw new RemoteChangedError();
    this.data = JSON.stringify(db);
    this.etag++;
    this.writes++;
    return { etag: `"${this.etag}"` };
  }
}

const empty = (): SyncState => ({ base: null, etag: null, conflicts: [] });
const tick = () => new Promise((r) => setTimeout(r, 2));

describe('fusion à trois voies', () => {
  it('modification d’un seul côté propagée ; des deux côtés → conflit sans écrasement', () => {
    const B = seed();
    const L = structuredClone(B); L.outings[0] = { ...L.outings[0], name: 'Local', updatedAt: '2030-01-01T00:00:00.000Z', revision: 2 };
    const R = structuredClone(B);
    let m = threeWayMerge(L, R, B);
    expect(m.remote.outings[0].name).toBe('Local');
    expect(m.conflicts).toHaveLength(0);
    R.outings[0] = { ...R.outings[0], name: 'Distant', updatedAt: '2030-01-02T00:00:00.000Z', revision: 2 };
    m = threeWayMerge(L, R, B);
    expect(m.conflicts).toHaveLength(1);
    expect(m.local.outings[0].name).toBe('Local');
    expect(m.remote.outings[0].name).toBe('Distant');
  });
  it('suppression propagée ; modification contre suppression → conflit', () => {
    const B = seed();
    const L = { ...structuredClone(B), outings: [] };
    expect(threeWayMerge(L, structuredClone(B), B).remote.outings).toHaveLength(0);
    const R = structuredClone(B); R.outings[0] = { ...R.outings[0], name: 'Modifiée ailleurs', revision: 5 };
    const m = threeWayMerge(L, R, B);
    expect(m.conflicts[0]).toMatchObject({ local: null });
    expect(m.remote.outings[0].name).toBe('Modifiée ailleurs');
  });
  it('premier appareil sans base commune : union, divergence → conflit', () => {
    const L = seed();
    const R = structuredClone(L); R.outings.push({ ...R.outings[0], id: 'distante-0001', name: 'D' });
    const m = threeWayMerge(L, R, null);
    expect(m.local.outings).toHaveLength(2);
  });
});

describe('synchronisation entre deux appareils (OneDrive simulé)', () => {
  it('une modification faite sur l’appareil A est récupérée sur l’appareil B', async () => {
    const drive = new FakeDrive();
    const A = seed();
    let sa = empty();
    const ra = await syncOnce(A, sa, drive); sa = ra.state;
    expect(ra.uploaded).toBe(true);
    // B : nouvel appareil, base initiale identique
    let sb = empty();
    const rb = await syncOnce(seed(), sb, drive); sb = rb.state;
    // A modifie et synchronise
    const A2 = structuredClone(ra.local); A2.outings[0] = { ...A2.outings[0], name: 'Modifiée sur A', updatedAt: '2030-01-01T00:00:00.000Z', revision: 2 };
    sa = (await syncOnce(A2, sa, drive)).state;
    // B récupère
    const rb2 = await syncOnce(rb.local, sb, drive);
    expect(rb2.local.outings[0].name).toBe('Modifiée sur A');
    expect(rb2.localChanges).toBe(1);
  });
  it('modification concurrente sur A et B : conflit explicite, aucune version écrasée, résolution « garder les deux »', async () => {
    const drive = new FakeDrive();
    const ra = await syncOnce(seed(), empty(), drive);
    const rb = await syncOnce(seed(), empty(), drive);
    const A = structuredClone(ra.local); A.outings[0] = { ...A.outings[0], name: 'Version A', revision: 2, updatedAt: '2030-01-01T00:00:00.000Z' };
    const B = structuredClone(rb.local); B.outings[0] = { ...B.outings[0], name: 'Version B', revision: 2, updatedAt: '2030-01-01T00:00:01.000Z' };
    await syncOnce(A, ra.state, drive);
    const rb2 = await syncOnce(B, rb.state, drive);
    expect(rb2.state.conflicts).toHaveLength(1);
    expect(rb2.local.outings[0].name).toBe('Version B');
    expect(JSON.parse(drive.data!).outings[0].name).toBe('Version A');
    // nouvelle synchro sans résolution : toujours pas d'écrasement
    const rb3 = await syncOnce(rb2.local, rb2.state, drive);
    expect(JSON.parse(drive.data!).outings[0].name).toBe('Version A');
    expect(rb3.state.conflicts).toHaveLength(1);
    const res = resolveConflict(rb3.local, rb3.state, rb3.state.conflicts[0].id, 'both', newId);
    const rb4 = await syncOnce(res.local, res.state, drive);
    const names = JSON.parse(drive.data!).outings.map((o: any) => o.name).sort();
    expect(names).toEqual(['Version A', 'Version B (cet appareil)']);
    expect(rb4.state.conflicts).toHaveLength(0);
  });
  it('résolution « garder cet appareil » : la version locale est propagée', async () => {
    const drive = new FakeDrive();
    const ra = await syncOnce(seed(), empty(), drive);
    const rb = await syncOnce(seed(), empty(), drive);
    const A = structuredClone(ra.local); A.outings[0] = { ...A.outings[0], name: 'A', revision: 2 };
    const B = structuredClone(rb.local); B.outings[0] = { ...B.outings[0], name: 'B', revision: 2 };
    await syncOnce(A, ra.state, drive);
    const rb2 = await syncOnce(B, rb.state, drive);
    const res = resolveConflict(rb2.local, rb2.state, rb2.state.conflicts[0].id, 'local', newId);
    await syncOnce(res.local, res.state, drive);
    expect(JSON.parse(drive.data!).outings[0].name).toBe('B');
  });
  it('fichier modifié entre lecture et écriture (412) : relecture et refusion, rien n’est perdu', async () => {
    const drive = new FakeDrive();
    const ra = await syncOnce(seed(), empty(), drive);
    const rb = await syncOnce(seed(), empty(), drive);
    const A = structuredClone(ra.local); A.outings.push({ ...A.outings[0], id: 'sortie-de-a-01', name: 'Nouvelle A' });
    drive.beforeWrite = () => {
      const remote = JSON.parse(drive.data!);
      remote.outings.push({ ...remote.outings[0], id: 'sortie-de-b-01', name: 'Nouvelle B' });
      drive.data = JSON.stringify(remote); drive.etag++;
    };
    const out = await syncOnce(A, ra.state, drive);
    const names = JSON.parse(drive.data!).outings.map((o: any) => o.name);
    expect(names).toEqual(expect.arrayContaining(['Nouvelle A', 'Nouvelle B']));
    expect(out.local.outings.map((o) => o.name)).toEqual(expect.arrayContaining(['Nouvelle A', 'Nouvelle B']));
    void rb;
  });
});

describe('gestionnaire de synchronisation (états, reprise réseau)', () => {
  function env(): Env & { online_: boolean; timers: Array<{ fn: () => void; ms: number }> } {
    const e = { online_: true, timers: [] as Array<{ fn: () => void; ms: number }>, online() { return e.online_; }, setTimeout(fn: () => void, ms: number) { e.timers.push({ fn, ms }); return e.timers.length; }, clearTimeout() {}, now: () => Date.now() };
    return e;
  }
  it('hors ligne → statut explicite, nouvel essai programmé, reprise au retour du réseau', async () => {
    const drive = new FakeDrive();
    const kv = new MemoryKV();
    const store = new Store(kv, seed);
    const e = env();
    const mgr = new SyncManager(store, kv, async () => drive, () => 'test@example.com', e);
    const states: string[] = [];
    mgr.subscribe((v) => states.push(v.status));
    drive.offline = true;
    mgr.enable();
    await tick(); await mgr.syncNow();
    expect(mgr.state.status).toBe('error');
    expect(mgr.state.message).toMatch(/Nouvel essai dans \d+ s/);
    // attente croissante : 5 s puis 15 s
    expect(e.timers.map((t) => t.ms).filter((ms) => ms < 100000)).toEqual([5000, 15000]);
    drive.offline = false;
    mgr.onOnline();
    await tick(); await mgr.syncNow();
    expect(mgr.state.status).toBe('idle');
    expect(drive.writes).toBe(1);
    expect(states).toContain('syncing');
  });
  it('navigateur hors ligne : aucune requête, statut « offline »', async () => {
    const kv = new MemoryKV();
    const e = env(); e.online_ = false;
    const mgr = new SyncManager(new Store(kv, seed), kv, async () => new FakeDrive(), () => null, e);
    mgr.enable(); await mgr.syncNow();
    expect(mgr.state.status).toBe('offline');
  });
  it('conflit persistant : statut « conflict », résolution depuis l’interface', async () => {
    const drive = new FakeDrive();
    await syncOnce(seed(), empty(), drive);
    const remote = JSON.parse(drive.data!); remote.outings[0].name = 'Distante'; remote.outings[0].revision = 9; drive.data = JSON.stringify(remote); drive.etag++;
    const kv = new MemoryKV();
    const store = new Store(kv, seed);
    store.save({ ...store.outings[0], name: 'Locale' });
    const mgr = new SyncManager(store, kv, async () => drive, () => null, env());
    mgr.enable(); await tick(); await mgr.syncNow();
    expect(mgr.state.status).toBe('conflict');
    expect(store.outings[0].name).toBe('Locale');
    // l'état de conflit survit à un rechargement
    const mgr2 = new SyncManager(store, kv, async () => drive, () => null, env());
    expect(mgr2.state.conflicts).toHaveLength(1);
    mgr2.resolve(mgr2.state.conflicts[0].id, 'remote');
    await tick(); await mgr2.syncNow();
    expect(store.outings[0].name).toBe('Distante');
    expect(mgr2.state.status).toBe('idle');
  });
  it('modification locale pendant une synchro : conservée et envoyée ensuite', async () => {
    const drive = new FakeDrive();
    const kv = new MemoryKV();
    const store = new Store(kv, seed);
    let release!: () => void;
    const slow: RemoteAdapter = {
      read: async () => { await new Promise<void>((r) => (release = r)); return drive.read(); },
      write: (db, etag) => drive.write(db, etag),
    };
    let first = true;
    const mgr = new SyncManager(store, kv, async () => (first ? ((first = false), slow) : drive), () => null, env());
    mgr.enable();
    await tick();
    store.save({ ...store.outings[0], name: 'Modifiée pendant la synchro' });
    release();
    await mgr.syncNow(); await tick(); await mgr.syncNow();
    expect(store.outings[0].name).toBe('Modifiée pendant la synchro');
    expect(JSON.parse(drive.data!).outings[0].name).toBe('Modifiée pendant la synchro');
  });
});
