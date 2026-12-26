import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { OneDriveAdapter, FILE_NAME } from '../../src/sync/onedrive';
import { RemoteChangedError, SyncAuthError, SyncNetworkError } from '../../src/sync/engine';
import { parseDatabase, ValidationError } from '../../src/data/schema';

const seedText = readFileSync('public/data/base-initiale.json', 'utf8');
type Call = { url: string; init?: RequestInit };
function adapter(handler: (c: Call) => Response) {
  const calls: Call[] = [];
  const a = new OneDriveAdapter(async () => 'JETON-TEST', (async (url: string, init?: RequestInit) => { const c = { url, init }; calls.push(c); return handler(c); }) as unknown as typeof fetch);
  return { a, calls };
}

describe('adaptateur OneDrive (Microsoft Graph, simulé au niveau HTTP)', () => {
  it('fichier absent (404) : base distante vide', async () => {
    const { a, calls } = adapter(() => new Response('{}', { status: 404 }));
    expect(await a.read()).toEqual({ db: null, etag: null });
    expect(calls[0].url).toBe(`https://graph.microsoft.com/v1.0/me/drive/special/approot:/${FILE_NAME}`);
    expect((calls[0].init!.headers as Record<string, string>).Authorization).toBe('Bearer JETON-TEST');
  });
  it('lecture : métadonnées puis contenu par URL pré-authentifiée (sans jeton)', async () => {
    const { a, calls } = adapter((c) => c.url.startsWith('https://graph')
      ? new Response(JSON.stringify({ eTag: '"e1"', '@microsoft.graph.downloadUrl': 'https://public.dm.files.1drv.com/x' }))
      : new Response(seedText));
    const r = await a.read();
    expect(r.etag).toBe('"e1"');
    expect(r.db!.outings).toHaveLength(1);
    expect(calls[1].init?.headers).toBeUndefined();
  });
  it('contenu distant invalide : refus (aucune fusion, aucun écrasement)', async () => {
    const { a } = adapter((c) => c.url.startsWith('https://graph')
      ? new Response(JSON.stringify({ eTag: '"e1"', '@microsoft.graph.downloadUrl': 'https://dl' }))
      : new Response('{"schema":"plein-angle/db","schemaVersion":1,"outings":[{"id":"!"}]}'));
    await expect(a.read()).rejects.toBeInstanceOf(ValidationError);
  });
  it('écriture conditionnelle : If-Match si le fichier existe, conflictBehavior=fail sinon', async () => {
    const { a, calls } = adapter(() => new Response(JSON.stringify({ eTag: '"e2"' }), { status: 200 }));
    const db = parseDatabase(JSON.parse(seedText)).db;
    await a.write(db, '"e1"');
    await a.write(db, null);
    expect((calls[0].init!.headers as Record<string, string>)['If-Match']).toBe('"e1"');
    expect(calls[0].init!.method).toBe('PUT');
    expect(calls[1].url).toContain('conflictBehavior=fail');
  });
  it('412 / 409 → RemoteChangedError ; 401 → SyncAuthError ; réseau/503 → SyncNetworkError', async () => {
    const db = parseDatabase(JSON.parse(seedText)).db;
    await expect(adapter(() => new Response('', { status: 412 })).a.write(db, '"x"')).rejects.toBeInstanceOf(RemoteChangedError);
    await expect(adapter(() => new Response('', { status: 409 })).a.write(db, null)).rejects.toBeInstanceOf(RemoteChangedError);
    await expect(adapter(() => new Response('', { status: 401 })).a.read()).rejects.toBeInstanceOf(SyncAuthError);
    await expect(adapter(() => new Response('', { status: 503 })).a.read()).rejects.toBeInstanceOf(SyncNetworkError);
    await expect(adapter(() => { throw new TypeError('Failed to fetch'); }).a.read()).rejects.toBeInstanceOf(SyncNetworkError);
  });
});
