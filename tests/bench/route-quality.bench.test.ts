/**
 * Banc d'essai sur le moteur réel (réseau requis). Non exécuté par `npm test`.
 * Lancement : npm run bench   (écrit tests/bench/resultats.json et .md)
 */
import { describe, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { ValhallaClient } from '../../src/services/valhalla';
import { planItinerary, planLoop, type PlanResult } from '../../src/core/planner';
import type { ProfileId } from '../../src/core/profiles';

const client = new ValhallaClient({ baseUrl: process.env.ROUTING_URL ?? 'https://valhalla1.openstreetmap.de' });
const rows: any[] = [];

function row(kind: string, place: string, profile: ProfileId, asked: string, r: PlanResult, stats: any, ms: number) {
  const b = r.best;
  const motorway = stats ? (stats.byRoadClass['motorway'] ?? 0) + (stats.byRoadClass['trunk'] ?? 0) : null;
  rows.push({
    kind, place, profile, asked,
    km: +b.route.lengthKm.toFixed(1),
    min: Math.round(b.route.timeS / 60),
    sinuosite: b.curv.index,
    degKm: b.curv.turnDegPerKm,
    repeteKm: +(b.ov.repeatedM / 1000).toFixed(2),
    repetePct: +(b.ov.ratio * 100).toFixed(2),
    departCommunM: Math.round(b.ov.nearStartM),
    voieRapideKm: motorway == null ? null : +motorway.toFixed(1),
    nonRevetuKm: stats ? +stats.unpavedKm.toFixed(2) : null,
    requetes: r.requests,
    secondes: +(ms / 1000).toFixed(1),
    alertes: r.warnings.map((w) => w.code).join(','),
  });
}

const loops: Array<[string, { lat: number; lon: number }, number, ProfileId[]]> = [
  ['Annecy', { lat: 45.8992, lon: 6.1294 }, 120, ['sinueux', 'compromis', 'rapide']],
  ['Clermont-Ferrand', { lat: 45.7772, lon: 3.087 }, 150, ['sinueux']],
  ['Brest', { lat: 48.3904, lon: -4.4861 }, 80, ['sinueux']],
  ['Paris', { lat: 48.8566, lon: 2.3522 }, 100, ['compromis']],
  ['Millau', { lat: 44.0983, lon: 3.0779 }, 60, ['sinueux']],
];

describe.skipIf(!process.env.RUN_BENCH)('banc réel', () => {
  for (const [place, start, km, profiles] of loops) {
    for (const profile of profiles) {
      it(`boucle ${place} ${km} km ${profile}`, async () => {
        const t = Date.now();
        const r = await planLoop(client, { start, target: { type: 'distance', value: km }, profile });
        const ms = Date.now() - t;
        const stats = await client.edgeStats(r.best.route.polyline6).catch(() => null);
        row('boucle', place, profile, `${km} km`, r, stats, ms);
      }, 180_000);
    }
  }
  for (const profile of ['sinueux', 'compromis', 'rapide'] as ProfileId[]) {
    it(`itinéraire Annecy→Grenoble ${profile}`, async () => {
      const t = Date.now();
      const r = await planItinerary(client, { points: [{ lat: 45.8992, lon: 6.1294 }, { lat: 45.1885, lon: 5.7245 }], profile });
      const ms = Date.now() - t;
      const stats = await client.edgeStats(r.best.route.polyline6).catch(() => null);
      row('itinéraire', 'Annecy→Grenoble', profile, '-', r, stats, ms);
    }, 180_000);
  }
  it('écriture des résultats', () => {
    writeFileSync('tests/bench/resultats.json', JSON.stringify(rows, null, 2));
    const cols = Object.keys(rows[0] ?? {});
    const md = ['| ' + cols.join(' | ') + ' |', '|' + cols.map(() => '---').join('|') + '|', ...rows.map((r) => '| ' + cols.map((c) => r[c] ?? '').join(' | ') + ' |')].join('\n');
    writeFileSync('tests/bench/resultats.md', md + '\n');
    console.log(md);
  });
});
