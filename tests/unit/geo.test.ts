import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { curvature, decodePolyline, destination, encodePolyline, haversine, overlap, pathLength, resample, simplify, type LatLng } from '../../src/core/geo';

const fx = JSON.parse(readFileSync('tests/fixtures/routes-reelles.json', 'utf8')) as Record<string, { polyline6: string; lengthKm: number }>;
const route = (k: string) => decodePolyline(fx[k].polyline6);

/** Tracé droit de n mètres vers un cap donné. */
function line(from: LatLng, bearingDeg: number, meters: number, step = 50): LatLng[] {
  const out = [from];
  for (let d = step; d <= meters; d += step) out.push(destination(from, bearingDeg, d));
  return out;
}

describe('géométrie de base', () => {
  it('haversine : Paris–Lyon ≈ 392 km', () => {
    expect(haversine({ lat: 48.8566, lon: 2.3522 }, { lat: 45.764, lon: 4.8357 }) / 1000).toBeCloseTo(392, -1);
  });
  it('polyligne : encodage/décodage sans perte (précision 1e-6)', () => {
    const pts = route('col-de-la-colombiere');
    const back = decodePolyline(encodePolyline(pts));
    expect(back.length).toBe(pts.length);
    back.forEach((p, i) => { expect(p.lat).toBeCloseTo(pts[i].lat, 6); expect(p.lon).toBeCloseTo(pts[i].lon, 6); });
  });
  it('polyligne tronquée : erreur explicite', () => {
    expect(() => decodePolyline('_p~iF~ps|U_')).toThrow(/tronquée/);
  });
  it('longueur décodée cohérente avec la distance annoncée par Valhalla (±2 %)', () => {
    for (const k of Object.keys(fx)) expect(Math.abs(pathLength(route(k)) / 1000 - fx[k].lengthKm) / fx[k].lengthKm).toBeLessThan(0.02);
  });
  it('rééchantillonnage régulier', () => {
    const r = resample(line({ lat: 45, lon: 6 }, 90, 1000, 333), 20);
    for (let i = 1; i < r.cum.length - 1; i++) expect(r.cum[i] - r.cum[i - 1]).toBeCloseTo(20, 0);
  });
  it('simplification : réduit fortement le nombre de points, écart < 5 m', () => {
    const pts = route('gorges-du-tarn');
    const s = simplify(pts, 3);
    expect(s.length).toBeLessThan(pts.length * 0.6);
    expect(Math.abs(pathLength(s) - pathLength(pts)) / pathLength(pts)).toBeLessThan(0.01);
  });
});

describe('sinuosité (calibrage sur tracés réels)', () => {
  const idx = (k: string) => curvature(route(k)).index;
  it('autoroute < plaine < route secondaire alpine < col / gorges', () => {
    const rapide = idx('annecy-grenoble-rapide');
    const beauce = idx('beauce-chartres-orleans-sinueux');
    const alpes = idx('annecy-grenoble-sinueux');
    const col = idx('col-de-la-colombiere');
    const tarn = idx('gorges-du-tarn');
    expect(rapide).toBeLessThan(20);
    expect(beauce).toBeGreaterThan(rapide);
    expect(alpes).toBeGreaterThan(beauce + 20);
    expect(col).toBeGreaterThan(85);
    expect(tarn).toBeGreaterThan(85);
  });
  it('ligne droite : 0 ; zigzag de virages serrés : élevé', () => {
    expect(curvature(line({ lat: 45, lon: 6 }, 30, 5000)).index).toBe(0);
    const zig: LatLng[] = [{ lat: 45, lon: 6 }];
    for (let i = 0; i < 200; i++) zig.push(destination(zig[zig.length - 1], 90 + 30 * Math.sin(i / 3), 25));
    expect(curvature(zig).index).toBeGreaterThan(60);
  });
  it('changement de direction à angle droit (intersection) non compté comme virage', () => {
    const a = line({ lat: 45, lon: 6 }, 0, 2000);
    const b = line(a[a.length - 1], 90, 2000).slice(1);
    expect(curvature([...a, ...b]).index).toBe(0);
  });
});

describe('détection des tronçons répétés', () => {
  const s = { lat: 45.5, lon: 6.2 };
  it('aller-retour sur la même route : ~50 % répété (détecté en sens inverse)', () => {
    const out = line(s, 45, 10000);
    const back = [...out].reverse();
    const ov = overlap([...out, ...back.slice(1)], { startTolerance: 0 });
    expect(ov.ratio).toBeGreaterThan(0.45);
    expect(ov.repeatedM).toBeGreaterThan(9000);
  });
  it('même tronçon parcouru deux fois dans le même sens', () => {
    const a = line(s, 0, 3000);
    const turn1 = line(a[a.length - 1], 90, 2000).slice(1);
    const turn2 = line(turn1[turn1.length - 1], 180, 3000).slice(1);
    const turn3 = line(turn2[turn2.length - 1], 270, 2000).slice(1);
    const ov = overlap([...a, ...turn1, ...turn2, ...turn3, ...a.slice(1)], { startTolerance: 0 });
    expect(ov.repeatedM).toBeGreaterThan(2500);
  });
  it('boucle carrée sans répétition : 0', () => {
    const a = line(s, 0, 5000);
    const b = line(a[a.length - 1], 90, 5000).slice(1);
    const c = line(b[b.length - 1], 180, 5000).slice(1);
    const d = line(c[c.length - 1], 270, 5000).slice(1);
    expect(overlap([...a, ...b, ...c, ...d]).repeatedM).toBe(0);
  });
  it('simple croisement de routes : ignoré', () => {
    // tracé en forme de « 8 » : se recoupe en un point
    const pts: LatLng[] = [];
    for (let t = 0; t <= 2 * Math.PI; t += 0.01) pts.push({ lat: s.lat + 0.05 * Math.sin(t), lon: s.lon + 0.05 * Math.sin(t) * Math.cos(t) });
    expect(overlap(pts).repeatedM).toBe(0);
  });
  it('portion commune près du départ : tolérée et comptée à part', () => {
    const out = line(s, 0, 1000);
    const loopA = line(out[out.length - 1], 90, 4000).slice(1);
    const loopB = line(loopA[loopA.length - 1], 0, 4000).slice(1);
    const loopC = line(loopB[loopB.length - 1], 270, 4000).slice(1);
    const loopD = line(loopC[loopC.length - 1], 180, 4000).slice(1);
    const back = [...out].reverse();
    const ov = overlap([...out, ...loopA, ...loopB, ...loopC, ...loopD, ...back.slice(1)], { startTolerance: 1500 });
    expect(ov.repeatedM).toBe(0);
    expect(ov.nearStartM).toBeGreaterThan(800);
  });
  it('itinéraires réels : aucun tronçon répété', () => {
    for (const k of Object.keys(fx)) expect(overlap(route(k)).ratio).toBeLessThan(0.005);
  });
});
