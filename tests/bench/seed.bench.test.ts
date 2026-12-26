/** Génère public/data/base-initiale.json à partir d'un calcul réel (npm run seed). */
import { it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { ValhallaClient } from '../../src/services/valhalla';
import { planLoop } from '../../src/core/planner';
import { encodePolyline, simplify } from '../../src/core/geo';
import { parseDatabase, SCHEMA_ID } from '../../src/data/schema';

it.skipIf(!process.env.RUN_SEED)('base initiale', async () => {
  const c = new ValhallaClient({ baseUrl: 'https://valhalla1.openstreetmap.de' });
  const start = { lat: 45.8992, lon: 6.1294 };
  const r = await planLoop(c, { start, target: { type: 'distance', value: 120 }, profile: 'sinueux' });
  const b = r.best;
  const t = '2026-12-08T12:00:00.000Z';
  const db = {
    schema: SCHEMA_ID, schemaVersion: 1,
    settings: { defaultProfile: 'sinueux', defaultMode: 'boucle', updatedAt: t },
    outings: [{
      id: 'exemple-boucle-annecy-0001', name: 'Exemple — Boucle sinueuse autour d’Annecy',
      notes: 'Sortie d’exemple fournie avec l’application. Vous pouvez la modifier ou la supprimer.',
      mode: 'boucle', profile: 'sinueux', target: { type: 'distance', value: 120 }, returnToStart: false, heading: null,
      waypoints: [
        { id: 'exemple-wp-depart-0001', role: 'depart', lat: start.lat, lon: start.lon, label: 'Annecy', generated: false },
        ...b.vias.map((v, i) => ({ id: `exemple-wp-etape-000${i + 1}`, role: 'etape', lat: +v.lat.toFixed(6), lon: +v.lon.toFixed(6), label: '', generated: true })),
      ],
      route: {
        polyline6: encodePolyline(simplify(b.route.points, 3)), distanceKm: Math.round(b.route.lengthKm * 10) / 10,
        durationMin: Math.round(b.route.timeS / 60), sinuosity: b.curv.index, repeatedKm: Math.round(b.ov.repeatedM / 100) / 10,
        warnings: r.warnings.map((w) => ({ code: w.code, severity: w.severity, message: w.message })), computedAt: t, engine: 'valhalla-motorcycle',
      },
      createdAt: t, updatedAt: t, revision: 1,
    }],
    tombstones: [],
  };
  parseDatabase(db, { strict: true });
  writeFileSync('public/data/base-initiale.json', JSON.stringify(db, null, 2) + '\n');
}, 120000);
