import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ValhallaClient } from '../../src/services/valhalla';

const okBody = readFileSync('tests/fixtures/valhalla-itineraire.json', 'utf8');
function client(responses: Array<() => Response | Promise<Response>>, extra: Partial<ConstructorParameters<typeof ValhallaClient>[0]> = {}) {
  const calls: Array<{ url: string; body: any; at: number }> = [];
  let t = 0;
  const sleeps: number[] = [];
  const c = new ValhallaClient({
    baseUrl: 'https://routage.test/',
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), at: t });
      const next = responses.shift();
      if (!next) throw new Error('plus de réponse');
      return next();
    }) as unknown as typeof fetch,
    sleep: async (ms) => { sleeps.push(ms); t += ms; },
    now: () => t,
    ...extra,
  });
  return { c, calls, sleeps };
}
const ok = () => new Response(okBody, { status: 200 });

describe('client Valhalla', () => {
  it('requête moto conforme : costing, filtre d’accroche, exclusions', async () => {
    const { c, calls } = client([ok]);
    const r = await c.route({
      locations: [{ lat: 45.9, lon: 6.1 }, { lat: 45.5, lon: 6.0, type: 'break_through', filter: { min_road_class: 'tertiary' } }, { lat: 45.2, lon: 5.7 }],
      costing: { use_highways: 0 },
      excludeLocations: [{ lat: 45.4, lon: 6 }],
    });
    expect(calls[0].url).toBe('https://routage.test/route');
    expect(calls[0].body.costing).toBe('motorcycle');
    expect(calls[0].body.costing_options.motorcycle.use_highways).toBe(0);
    expect(calls[0].body.locations[1]).toMatchObject({ type: 'break_through', search_filter: { min_road_class: 'tertiary' } });
    expect(calls[0].body.exclude_locations).toHaveLength(1);
    expect(r[0].points.length).toBeGreaterThan(100);
    expect(r[0].lengthKm).toBeGreaterThan(100);
  });
  it('limite de débit : au moins 1,1 s entre deux requêtes (politique FOSSGIS)', async () => {
    const { c, calls } = client([ok, ok, ok]);
    await Promise.all([1, 2, 3].map(() => c.route({ locations: [{ lat: 45, lon: 6 }, { lat: 45.1, lon: 6.1 }], costing: {} })));
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(1100);
    expect(calls[2].at - calls[1].at).toBeGreaterThanOrEqual(1100);
  });
  it('nouvelles tentatives sur 429, 5xx et coupure réseau', async () => {
    const { c, calls } = client([() => new Response('{}', { status: 429 }), () => { throw new TypeError('Failed to fetch'); }, ok]);
    await c.route({ locations: [{ lat: 45, lon: 6 }, { lat: 45.1, lon: 6.1 }], costing: {} });
    expect(calls).toHaveLength(3);
  });
  it('échec réseau persistant : erreur « network » en français', async () => {
    const fail = () => { throw new TypeError('Failed to fetch'); };
    const { c } = client([fail, fail, fail]);
    await expect(c.route({ locations: [{ lat: 45, lon: 6 }, { lat: 45.1, lon: 6.1 }], costing: {} })).rejects.toMatchObject({ code: 'network', message: expect.stringMatching(/injoignable/) });
  });
  it('aucun chemin (442) : erreur no_route sans nouvelle tentative', async () => {
    const { c, calls } = client([() => new Response(JSON.stringify({ error_code: 442, error: 'No path could be found for input' }), { status: 400 })]);
    await expect(c.route({ locations: [{ lat: 45, lon: 6 }, { lat: 45.1, lon: 6.1 }], costing: {} })).rejects.toMatchObject({ code: 'no_route' });
    expect(calls).toHaveLength(1);
  });
  it('délai dépassé : erreur timeout', async () => {
    const hang = () => new Promise<Response>(() => {});
    const c = new ValhallaClient({ baseUrl: 'https://x', timeoutMs: 20, retries: 0, minIntervalMs: 0, fetchImpl: ((_u: string, init: RequestInit) => new Promise((_r, rej) => init.signal!.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))))) as unknown as typeof fetch });
    void hang;
    await expect(c.route({ locations: [{ lat: 45, lon: 6 }, { lat: 45.1, lon: 6.1 }], costing: {} })).rejects.toMatchObject({ code: 'timeout' });
  });
  it('annulation par l’utilisateur', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const { c } = client([ok]);
    await expect(c.route({ locations: [{ lat: 45, lon: 6 }, { lat: 45.1, lon: 6.1 }], costing: {} }, ctrl.signal)).rejects.toMatchObject({ code: 'aborted' });
  });
  it('une requête annulée dans la file ne contacte pas le serveur', async () => {
    let release!: (r: Response) => void;
    const { c, calls } = client([() => new Promise<Response>(r => { release = r; }), ok]);
    const req = { locations: [{ lat: 45, lon: 6 }, { lat: 45.1, lon: 6.1 }], costing: {} };
    const first = c.route(req);
    await Promise.resolve();
    const ctrl = new AbortController();
    const waiting = c.route(req, ctrl.signal);
    await Promise.resolve();
    ctrl.abort();
    await expect(waiting).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toHaveLength(1);
    release(ok());
    await first;
    await c.route(req);
    expect(calls).toHaveLength(2);
  });
  it('annulation immédiate pendant le délai de nouvelle tentative', async () => {
    let entered!: () => void;
    const started = new Promise<void>(r => { entered = r; });
    const { c, calls } = client([() => new Response('{}', { status: 429 }), ok], {
      minIntervalMs: 0, sleep: () => { entered(); return new Promise<void>(() => {}); },
    });
    const ctrl = new AbortController();
    const pending = c.route({ locations: [{ lat: 45, lon: 6 }, { lat: 45.1, lon: 6.1 }], costing: {} }, ctrl.signal);
    await started;
    ctrl.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toHaveLength(1);
  });
  it('délai de réception du corps JSON également borné', async () => {
    const c = new ValhallaClient({ baseUrl: 'https://x', timeoutMs: 25, retries: 0, minIntervalMs: 0,
      fetchImpl: (async (_url: string, init: RequestInit) => new Response(new ReadableStream({
        start(controller) { init.signal!.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError'))); },
      }))) as unknown as typeof fetch,
    });
    await expect(c.route({ locations: [{ lat: 45, lon: 6 }, { lat: 45.1, lon: 6.1 }], costing: {} })).rejects.toMatchObject({ code: 'timeout' });
  });

});
