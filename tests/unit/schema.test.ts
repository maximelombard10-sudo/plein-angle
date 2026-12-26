import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { emptyDatabase, migrate, parseDatabase, parseJsonText, SCHEMA_VERSION, ValidationError } from '../../src/data/schema';
import { exportDocument } from '../../src/data/io';

const seed = JSON.parse(readFileSync('public/data/base-initiale.json', 'utf8'));
const jsonSchema = JSON.parse(readFileSync('schema/plein-angle.schema.json', 'utf8'));
const ajv = new (Ajv2020 as any)({ allErrors: true, strict: false });
const validate = ajv.compile(jsonSchema);

describe('schéma et validation', () => {
  it('la base initiale est valide (validateur applicatif strict ET schéma JSON formel)', () => {
    expect(() => parseDatabase(seed, { strict: true })).not.toThrow();
    expect(validate(seed), JSON.stringify(validate.errors)).toBe(true);
  });
  it('un export est conforme au schéma JSON formel', () => {
    const doc = JSON.parse(exportDocument(parseDatabase(seed).db));
    expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
  });
  it('types et bornes vérifiés (mode strict : rien n’est importé partiellement)', () => {
    const bad = structuredClone(seed);
    bad.outings[0].waypoints[0].lat = 120;
    bad.outings[0].profile = 'piste';
    expect(() => parseDatabase(bad, { strict: true })).toThrow(ValidationError);
    try { parseDatabase(bad, { strict: true }); } catch (e) { expect((e as ValidationError).issues.join()).toMatch(/lat.*hors limites/); }
  });
  it('identifiants en double refusés', () => {
    const bad = structuredClone(seed);
    bad.outings.push(structuredClone(bad.outings[0]));
    expect(() => parseDatabase(bad, { strict: true })).toThrow(/double/);
  });
  it('fichier d’une autre application refusé', () => {
    expect(() => parseDatabase({ schema: 'autre/app', outings: [] })).toThrow(/n’est pas un fichier Plein Angle/);
  });
  it('version future refusée avec message explicite (pas de perte silencieuse)', () => {
    expect(() => parseDatabase({ ...seed, schemaVersion: SCHEMA_VERSION + 1 })).toThrow(/plus récente/);
  });
  it('migration v0 → v1 (anciens fichiers « sorties »)', () => {
    const v0 = { sorties: [seed.outings[0]] };
    const { doc, from } = migrate(v0);
    expect(from).toBe(0);
    const { db, migratedFrom } = parseDatabase(v0, { strict: true });
    expect(migratedFrom).toBe(0);
    expect(doc.schemaVersion).toBe(1);
    expect(db.outings[0].id).toBe(seed.outings[0].id);
  });
  it('pollution de prototype impossible : propriétés inconnues ignorées', () => {
    const evil = JSON.parse('{"schema":"plein-angle/db","schemaVersion":1,"outings":[],"__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}}}');
    const { db } = parseDatabase(evil);
    expect(({} as any).polluted).toBeUndefined();
    expect(Object.keys(db)).toEqual(['schema', 'schemaVersion', 'settings', 'outings', 'tombstones']);
  });
  it('caractères de contrôle retirés des textes', () => {
    const d = structuredClone(seed);
    d.outings[0].name = 'Sortie\u0000\u0007 test';
    expect(parseDatabase(d).db.outings[0].name).toBe('Sortie test');
  });
  it('polyligne contenant des caractères hors alphabet refusée', () => {
    const d = structuredClone(seed);
    d.outings[0].route.polyline6 = 'abc<script>';
    expect(() => parseDatabase(d, { strict: true })).toThrow(/caractères non autorisés/);
  });
  it('JSON invalide et fichier trop volumineux refusés', () => {
    expect(() => parseJsonText('{ pas du json')).toThrow(/JSON valide/);
    expect(() => parseJsonText(' '.repeat(10 * 1024 * 1024 + 1))).toThrow(/volumineux/);
  });
  it('base vide valide', () => {
    expect(validate(emptyDatabase())).toBe(true);
  });
});
