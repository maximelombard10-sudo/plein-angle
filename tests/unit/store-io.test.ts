import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDatabase, type Database } from '../../src/data/schema';
import { BACKUP_PREFIX, DB_KEY, MemoryKV, Store } from '../../src/data/store';
import { exportDocument, mergeImport, readImport, toGpx } from '../../src/data/io';

const seed = () => parseDatabase(JSON.parse(readFileSync('public/data/base-initiale.json', 'utf8')), { strict: true }).db;

describe('stockage local', () => {
  it('base initiale appliquée au premier lancement uniquement', () => {
    const kv = new MemoryKV();
    const s1 = new Store(kv, seed);
    expect(s1.outings).toHaveLength(1);
    s1.remove(s1.outings[0].id);
    const s2 = new Store(kv, seed);
    expect(s2.outings).toHaveLength(0); // la suppression est respectée
  });
  it('création, modification (révision + date), duplication, suppression, restauration', async () => {
    const s = new Store(new MemoryKV(), seed);
    const o = s.outings[0];
    await new Promise((r) => setTimeout(r, 5));
    const upd = s.save({ ...o, name: 'Renommée' });
    expect(upd.revision).toBe(o.revision + 1);
    expect(upd.updatedAt > o.updatedAt).toBe(true);
    expect(upd.createdAt).toBe(o.createdAt);
    const copy = s.duplicate(o.id)!;
    expect(copy.id).not.toBe(o.id);
    expect(copy.waypoints[0].id).not.toBe(o.waypoints[0].id);
    const removed = s.remove(copy.id)!;
    expect(s.snapshot().tombstones.map((t) => t.id)).toContain(copy.id);
    s.restore(removed);
    expect(s.get(copy.id)?.name).toBe(copy.name);
    expect(s.snapshot().tombstones.map((t) => t.id)).not.toContain(copy.id);
  });
  it('données persistées après « redémarrage »', () => {
    const kv = new MemoryKV();
    new Store(kv, seed).save({ ...seed().outings[0], id: 'nouvelle-sortie-01', name: 'Persistante' });
    expect(new Store(kv).get('nouvelle-sortie-01')?.name).toBe('Persistante');
  });
  it('base locale corrompue : mise de côté (jamais perdue) et avertissement', () => {
    const kv = new MemoryKV();
    kv.setItem(DB_KEY, '{ corrompu');
    const s = new Store(kv);
    expect(s.startupNotice).toMatch(/illisibles/);
    const backups = s.backupKeys();
    expect(backups).toHaveLength(1);
    expect(s.readBackup(backups[0])).toBe('{ corrompu');
  });
  it('migration au démarrage avec sauvegarde de l’original', () => {
    const kv = new MemoryKV();
    kv.setItem(DB_KEY, JSON.stringify({ sorties: seed().outings }));
    const s = new Store(kv);
    expect(s.outings).toHaveLength(1);
    expect(s.startupNotice).toMatch(/format v1/);
    expect(s.backupKeys()[0]).toMatch(/migration-v0$/);
  });
  it('3 sauvegardes maximum conservées', () => {
    const kv = new MemoryKV();
    const s = new Store(kv, seed);
    for (let i = 0; i < 6; i++) s.backup('{}', `t${i}`);
    expect(s.backupKeys().length).toBeLessThanOrEqual(3);
    expect(s.backupKeys().every((k) => k.startsWith(BACKUP_PREFIX))).toBe(true);
  });
  it('écriture invalide refusée (validation systématique)', () => {
    const s = new Store(new MemoryKV(), seed);
    expect(() => s.save({ ...s.outings[0], waypoints: [{ id: 'abcdefgh', role: 'depart', lat: 500, lon: 0, label: '', generated: false }] })).toThrow();
    expect(s.outings[0].waypoints[0].lat).toBeLessThan(90);
  });
});

describe('import / export', () => {
  it('export puis réimport : aucune perte (égalité stricte)', () => {
    const db = seed();
    const back = readImport(exportDocument(db));
    expect(back.db.outings).toEqual(db.outings);
    expect(back.db.settings).toEqual(db.settings);
  });
  it('l’export ne contient aucun jeton ni donnée de synchronisation', () => {
    const txt = exportDocument(seed());
    expect(txt).not.toMatch(/token|secret|password|msal|etag|accessToken/i);
  });
  it('fusion : ajout, identique, mise à jour, divergence conservée en copie', () => {
    const local = seed();
    const base = local.outings[0];
    const inc: Database = structuredClone(local);
    inc.outings[0] = { ...base, name: 'Plus récente', updatedAt: '2030-01-01T00:00:00.000Z', revision: base.revision + 1 };
    inc.outings.push({ ...base, id: 'autre-sortie-0001', name: 'Nouvelle' });
    let r = mergeImport(local, inc, 1);
    expect(r.report).toMatchObject({ added: 1, updated: 1, copies: 0 });
    expect(r.db.outings.find((o) => o.id === base.id)!.name).toBe('Plus récente');
    // divergence : version locale plus récente → l'importée est ajoutée en copie, rien n'est écrasé
    const local2 = structuredClone(r.db);
    const inc2 = structuredClone(local);
    inc2.outings[0] = { ...base, name: 'Ancienne divergente' };
    r = mergeImport(local2, inc2, 1);
    expect(r.report.copies).toBe(1);
    expect(r.db.outings.find((o) => o.id === base.id)!.name).toBe('Plus récente');
    expect(r.db.outings.some((o) => o.name === 'Ancienne divergente (importée)')).toBe(true);
  });
  it('GPX : XML échappé, tracé et points présents', () => {
    const o = { ...seed().outings[0], name: 'A & B <test> "x"' };
    const gpx = toGpx(o);
    expect(gpx).toContain('<name>A &amp; B &lt;test&gt; &quot;x&quot;</name>');
    expect((gpx.match(/<trkpt /g) ?? []).length).toBeGreaterThan(100);
    expect((gpx.match(/<wpt /g) ?? []).length).toBe(o.waypoints.length);
  });
});
