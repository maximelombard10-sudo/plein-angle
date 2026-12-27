import { describe, expect, it } from 'vitest';
import { haversine } from '../../src/core/geo';
import { loopWaypoints, planItinerary, planLoop, score, evaluate } from '../../src/core/planner';
import { PROFILES } from '../../src/core/profiles';
import { RoutingError, routingError } from '../../src/services/valhalla';
import { densify, FakeRouter } from './fake-router';

const A = { lat: 45.8992, lon: 6.1294 };
const B = { lat: 45.1885, lon: 5.7245 };

describe('itinéraire A → B', () => {
  it('profil Rapide : une seule requête, options autoroute', async () => {
    const r = new FakeRouter();
    const res = await planItinerary(r, { points: [A, B], profile: 'rapide' });
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0].costing.use_highways).toBe(1);
    expect(res.best.route.lengthKm).toBeGreaterThan(80);
  });
  it('profil Sinueux : base + 4 variantes de détour avec accroche filtrée', async () => {
    const r = new FakeRouter();
    await planItinerary(r, { points: [A, B], profile: 'sinueux' });
    expect(r.calls).toHaveLength(5);
    expect(r.calls[0].costing.use_highways).toBe(0);
    const detour = r.calls[1].locations[1];
    expect(detour.type).toBe('through');
    expect(detour.filter?.min_road_class).toBe('tertiary');
  });
  it('profil Compromis : inclut une référence rapide', async () => {
    const r = new FakeRouter();
    await planItinerary(r, { points: [A, B], profile: 'compromis' });
    expect(r.calls.map((c) => c.costing.use_highways)).toEqual([0.4, 1, 0.4, 0.4]);
  });
  it('points imposés (exact) : ni alternative ni détour', async () => {
    const r = new FakeRouter();
    await planItinerary(r, { points: [A, { lat: 45.6, lon: 6.0 }, B], profile: 'sinueux', exact: true });
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0].alternates ?? 0).toBe(0);
  });
  it('objectif de distance : un détour dimensionné est proposé', async () => {
    const r = new FakeRouter();
    const res = await planItinerary(r, { points: [A, B], profile: 'rapide', target: { type: 'distance', value: 200 } });
    expect(r.calls.length).toBe(3);
    expect(Math.abs(res.best.route.lengthKm - 200) / 200).toBeLessThan(0.25);
  });
  it('objectif plus court que le trajet direct : avertissement', async () => {
    const res = await planItinerary(new FakeRouter(), { points: [A, B], profile: 'rapide', target: { type: 'distance', value: 20 } });
    expect(res.warnings.map((w) => w.code)).toContain('target_unreachable');
  });
  it('aucun itinéraire : erreur typée no_route', async () => {
    await expect(planItinerary(new FakeRouter({ fail: () => true }), { points: [A, B], profile: 'rapide' })).rejects.toMatchObject({ code: 'no_route' });
  });
  it('retour au départ sans étape : refusé avec message clair', async () => {
    await expect(planItinerary(new FakeRouter(), { points: [A, A], profile: 'rapide' })).rejects.toThrow(/étape/);
  });
});

describe('score par profil', () => {
  it('Sinueux préfère le tracé sinueux, Rapide le tracé rapide', () => {
    const straight = evaluate({ points: densify([A, B]), polyline6: '', lengthKm: 100, timeS: 3600, hasHighway: true, hasToll: false, hasFerry: false, hasTimeRestrictions: false, legs: [] }, [], 'droit');
    const wiggly = { ...straight, curv: { index: 90, curvyRatio: 0.8, turnDegPerKm: 200 }, route: { ...straight.route, timeS: 5400, hasHighway: false } };
    const ctx = { minTimeS: 3600, target: null };
    expect(score(wiggly, PROFILES.sinueux, ctx)).toBeGreaterThan(score(straight, PROFILES.sinueux, ctx));
    expect(score(straight, PROFILES.rapide, ctx)).toBeGreaterThan(score(wiggly, PROFILES.rapide, ctx));
  });
  it('tronçons répétés fortement pénalisés', () => {
    const e = evaluate({ points: densify([A, B]), polyline6: '', lengthKm: 100, timeS: 3600, hasHighway: false, hasToll: false, hasFerry: false, hasTimeRestrictions: false, legs: [] }, [], 'x');
    const rep = { ...e, ov: { ...e.ov, ratio: 0.1 } };
    expect(score(rep, PROFILES.sinueux, { minTimeS: 3600, target: null })).toBeLessThan(score(e, PROFILES.sinueux, { minTimeS: 3600, target: null }) - 0.9);
  });
});

describe('boucles', () => {
  it('points générés répartis autour du départ, à distance cohérente', () => {
    const wps = loopWaypoints(A, { theta: 0, dir: 1, radius: 10000, n: 4, jitter: [0, 0, 0, 0], shifts: [0, 0, 0, 0], scales: [1, 1, 1, 1], removed: [false, false, false, false] });
    expect(wps).toHaveLength(4);
    const center = { lat: A.lat + 10000 / 111320, lon: A.lon };
    for (const w of wps) expect(Math.abs(haversine(center, w) - 10000)).toBeLessThan(150);
  });
  it('respecte la distance demandée (faux moteur) et le budget de requêtes', async () => {
    const r = new FakeRouter();
    const res = await planLoop(r, { start: A, target: { type: 'distance', value: 100 }, profile: 'sinueux' });
    expect(r.calls.length).toBeLessThanOrEqual(12);
    expect(Math.abs(res.best.route.lengthKm - 100) / 100).toBeLessThan(0.1);
    expect(res.best.ov.repeatedM).toBe(0);
    const req = r.calls[0];
    expect(req.locations[0]).toMatchObject({ lat: A.lat, lon: A.lon });
    expect(req.locations.at(-1)).toMatchObject({ lat: A.lat, lon: A.lon });
    expect(req.locations.slice(1, -1).every((l) => l.type === 'break_through' && l.filter?.min_road_class === 'tertiary')).toBe(true);
  });
  it('durée → distance cible via la vitesse moyenne du profil', async () => {
    const res = await planLoop(new FakeRouter(), { start: A, target: { type: 'duration', value: 120 }, profile: 'compromis' });
    expect(res.targetKm).toBeCloseTo(130, 0);
  });
  it('durée cible corrigée d’après le temps réel du moteur, même sur routes lentes', async () => {
    const r = new FakeRouter({ speedKmh: () => 35 });
    const res = await planLoop(r, { start: A, target: { type: 'duration', value: 120 }, profile: 'compromis' });
    expect(Math.abs(res.best.route.timeS / 60 - 120)).toBeLessThan(18);
    expect(res.warnings.some((w) => w.code === 'distance_gap')).toBe(false);
    expect(r.calls.length).toBeLessThanOrEqual(12);
  });
  it('une panne globale arrête l’exploration après la première requête épuisée', async () => {
    const r = new FakeRouter();
    r.route = async (req) => { r.calls.push(req); throw routingError('network'); };
    await expect(planLoop(r, { start: A, target: { type: 'distance', value: 100 }, profile: 'sinueux' })).rejects.toMatchObject({ code: 'network' });
    expect(r.calls).toHaveLength(1);
  });
  it('une panne après un premier résultat conserve le parcours déjà calculé', async () => {
    const r = new FakeRouter();
    const original = r.route.bind(r);
    r.route = async (req) => { if (!r.calls.length) return original(req); r.calls.push(req); throw routingError('rate_limit'); };
    const res = await planLoop(r, { start: A, target: { type: 'distance', value: 100 }, profile: 'sinueux' });
    expect(r.calls).toHaveLength(2);
    expect(res.best.route.lengthKm).toBeGreaterThan(0);
    expect(res.warnings.some(w => w.code === 'partial_failure' && w.message.includes('indisponible'))).toBe(true);
  });
  it('aller-retour (cul-de-sac) : réparation par suppression du point et exclusion ciblée', async () => {
    // Le faux moteur ajoute un aller-retour de 3 km au premier point généré tant qu'il existe.
    const r = new FakeRouter({
      shape: (req) => {
        const locs = req.locations;
        const out = densify(locs);
        const first = locs[1];
        const tooFar = haversine(first, A) > 1000 && (req.excludeLocations?.length ?? 0) === 0 && locs.length === 6;
        if (!tooFar) return out;
        const idx = out.findIndex((p) => haversine(p, first) < 120);
        const spur = densify([first, { lat: first.lat + 0.027, lon: first.lon }]);
        return [...out.slice(0, idx + 1), ...spur.slice(1), ...[...spur].reverse().slice(1), ...out.slice(idx + 1)];
      },
    });
    const res = await planLoop(r, { start: A, target: { type: 'distance', value: 100 }, profile: 'sinueux' });
    expect(res.best.ov.repeatedM).toBeLessThan(100);
    expect(r.calls.some((c) => c.locations.length === 5 || (c.excludeLocations?.length ?? 0) > 0)).toBe(true);
  });
  it('limites : boucle < 5 km ou > 600 km refusée', async () => {
    await expect(planLoop(new FakeRouter(), { start: A, target: { type: 'distance', value: 2 }, profile: 'sinueux' })).rejects.toBeInstanceOf(RoutingError);
    await expect(planLoop(new FakeRouter(), { start: A, target: { type: 'distance', value: 900 }, profile: 'sinueux' })).rejects.toThrow(/600/);
  });
  it('échecs partiels signalés ; échec total : erreur', async () => {
    const res = await planLoop(new FakeRouter({ fail: (_r, n) => n === 1 }), { start: A, target: { type: 'distance', value: 80 }, profile: 'rapide' });
    expect(res.warnings.map((w) => w.code)).toContain('partial_failure');
    await expect(planLoop(new FakeRouter({ fail: () => true }), { start: A, target: { type: 'distance', value: 80 }, profile: 'rapide' })).rejects.toMatchObject({ code: 'no_route' });
  });
  it('« Autre proposition » : variante différente', async () => {
    const a = await planLoop(new FakeRouter(), { start: A, target: { type: 'distance', value: 80 }, profile: 'sinueux', variant: 0 });
    const b = await planLoop(new FakeRouter(), { start: A, target: { type: 'distance', value: 80 }, profile: 'sinueux', variant: 1 });
    expect(a.best.vias[0].lat).not.toBeCloseTo(b.best.vias[0].lat, 3);
  });
});
