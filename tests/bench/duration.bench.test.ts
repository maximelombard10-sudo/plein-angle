/** Vérification optionnelle en réseau réel : RUN_BENCH=1 NODE_USE_ENV_PROXY=1 npx vitest run tests/bench/duration */
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { planLoop } from '../../src/core/planner';
import { ValhallaClient } from '../../src/services/valhalla';
describe.skipIf(!process.env.RUN_BENCH)('objectif durée en réseau réel', () => {
  it('boucle de deux heures depuis Strasbourg, mode Sinueux', async () => {
    const router = new ValhallaClient({ baseUrl: process.env.ROUTING_URL ?? 'https://valhalla1.openstreetmap.de' });
    const t = Date.now();
    const res = await planLoop(router, { start: { lat: 48.58392, lon: 7.74553 }, target: { type: 'duration', value: 120 }, profile: 'sinueux' });
    const best = res.best;
    const summary = JSON.stringify({ km: best.route.lengthKm, min: best.route.timeS / 60, repeatPct: best.ov.ratio * 100, sinuosity: best.curv.index, requests: res.requests, seconds: (Date.now() - t) / 1000, warnings: res.warnings.map(x => x.code) });
    console.log(summary);
    if (process.env.BENCH_OUTPUT) writeFileSync(process.env.BENCH_OUTPUT, summary + '\n');
    expect(best.route.points.length).toBeGreaterThan(2);
    expect(best.route.timeS).toBeGreaterThan(0);
    expect(res.requests).toBeLessThanOrEqual(12);
    if (Math.abs(best.route.timeS / 60 - 120) / 120 > 0.15) expect(res.warnings.some(w => w.code === 'distance_gap')).toBe(true);
  }, 180000);
});
