import { it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { ValhallaClient } from '../../src/services/valhalla';
import { PROFILES } from '../../src/core/profiles';
import { encodePolyline } from '../../src/core/geo';
const c = new ValhallaClient({ baseUrl: 'https://valhalla1.openstreetmap.de' });
const cases: Array<[string, any[], keyof typeof PROFILES]> = [
  ['annecy-grenoble-rapide', [{ lat: 45.8992, lon: 6.1294 }, { lat: 45.1885, lon: 5.7245 }], 'rapide'],
  ['annecy-grenoble-sinueux', [{ lat: 45.8992, lon: 6.1294 }, { lat: 45.1885, lon: 5.7245 }], 'sinueux'],
  ['paris-versailles-compromis', [{ lat: 48.8566, lon: 2.3522 }, { lat: 48.8049, lon: 2.1204 }], 'compromis'],
  ['beauce-chartres-orleans-sinueux', [{ lat: 48.4469, lon: 1.4892 }, { lat: 47.9029, lon: 1.9093 }], 'sinueux'],
  ['col-de-la-colombiere', [{ lat: 45.9863, lon: 6.4636 }, { lat: 46.0337, lon: 6.4013 }], 'sinueux'],
  ['gorges-du-tarn', [{ lat: 44.3474, lon: 3.3214 }, { lat: 44.2236, lon: 3.2008 }], 'sinueux'],
];
it.skipIf(!process.env.RUN_FIXTURES)('fixtures', async () => {
  const out: Record<string, any> = {};
  for (const [name, pts, prof] of cases) {
    const [r] = await c.route({ locations: pts, costing: PROFILES[prof].costing });
    out[name] = { profile: prof, lengthKm: r.lengthKm, timeS: r.timeS, polyline6: encodePolyline(r.points) };
  }
  writeFileSync('tests/fixtures/routes-reelles.json', JSON.stringify(out, null, 1));
}, 120000);
