import { describe, expect, it } from 'vitest';
import { Geocoder, GeocodeError } from '../../src/services/geocode';

const photonOk = { features: [{ geometry: { coordinates: [6.13, 45.9] }, properties: { name: 'Annecy', postcode: '74000', country: 'France' } }] };
const nominatimOk = [{ lat: '45.8992', lon: '6.1294', name: 'Annecy', address: { city: 'Annecy', postcode: '74000', country: 'France' } }];

function setup(photon: 'ok' | 'down') {
  const calls: string[] = [];
  let t = 0;
  const fetchImpl = (async (url: string) => {
    calls.push(url);
    if (url.startsWith('https://photon')) {
      if (photon === 'down') throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify(photonOk));
    }
    if (url.includes('/reverse')) return new Response(JSON.stringify({ ...nominatimOk[0], name: 'Talloires' }));
    return new Response(JSON.stringify(nominatimOk));
  }) as typeof fetch;
  const g = new Geocoder('https://photon.example/', 'https://nominatim.example/', fetchImpl, () => t, async (ms) => { t += ms; });
  return { g, calls, advance: (ms: number) => { t += ms; } };
}

describe('géocodage avec secours', () => {
  it('utilise Photon quand il répond, sans toucher au secours', async () => {
    const { g, calls } = setup('ok');
    const r = await g.search('Annecy');
    expect(r[0]).toMatchObject({ label: 'Annecy', lat: 45.9, lon: 6.13 });
    expect(calls.every((u) => u.startsWith('https://photon'))).toBe(true);
  });

  it('Photon en panne : pas de Nominatim pendant la frappe (politique d’usage), message explicite', async () => {
    const { g, calls } = setup('down');
    const e = await g.search('Annecy').catch((x) => x);
    expect(e).toBeInstanceOf(GeocodeError);
    expect(e.explicitSearchAvailable).toBe(true);
    expect(calls.some((u) => u.includes('nominatim'))).toBe(false);
    expect(g.degraded).toBe(true);
    // pendant la panne, plus aucun appel Photon à chaque frappe
    await g.search('Annec').catch(() => null);
    expect(calls.filter((u) => u.includes('photon')).length).toBe(1);
  });

  it('Photon en panne : la recherche explicite passe par Nominatim, 1 requête/s max', async () => {
    const { g, calls } = setup('down');
    const r = await g.search('Annecy', { explicit: true });
    expect(r[0]).toMatchObject({ label: 'Annecy', detail: '74000, France' });
    expect(r[0]!.lat).toBeCloseTo(45.8992);
    await g.search('Thônes', { explicit: true });
    const nom = calls.filter((u) => u.includes('nominatim'));
    expect(nom.length).toBe(2);
    expect(nom[0]).toContain('format=jsonv2');
  });

  it('géocodage inverse : bascule sur Nominatim', async () => {
    const { g } = setup('down');
    const r = await g.reverse({ lat: 45.84, lon: 6.21 });
    expect(r?.label).toBe('Talloires');
  });

  it('Photon de retour après la période de repos', async () => {
    const { g, advance } = setup('down');
    await g.search('Annecy').catch(() => null);
    advance(5 * 60_000 + 1);
    expect(g.degraded).toBe(false);
  });

  it('coordonnées invalides du secours ignorées', async () => {
    const fetchImpl = (async (url: string) => url.includes('photon') ? Promise.reject(new TypeError('x'))
      : new Response(JSON.stringify([{ lat: 'abc', lon: '1' }, { lat: '91', lon: '0' }]))) as typeof fetch;
    const g = new Geocoder('https://photon.example', 'https://nominatim.example', fetchImpl);
    expect(await g.search('Nulle part', { explicit: true })).toEqual([]);
  });
  it('recherches de secours concurrentes strictement espacées de 1,1 s', async () => {
    let time = 0;
    const fallbackTimes: number[] = [];
    const g = new Geocoder('https://photon.example', 'https://nominatim.example', (async (url: string) => {
      if (url.includes('photon')) throw new TypeError('network');
      fallbackTimes.push(time);
      return new Response(JSON.stringify(nominatimOk));
    }) as typeof fetch, () => time, async ms => { time += ms; });
    await Promise.all(['Annecy', 'Grenoble', 'Chambéry'].map(q => g.search(q, { explicit: true })));
    expect(fallbackTimes).toEqual([0, 1100, 2200]);
  });

});
