import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseConfig } from '../../src/config';

function files(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) files(p, out); else out.push(p);
  }
  return out;
}

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./, // JWT
  /client_secret\s*[:=]\s*["'][^"']{8,}/i,
  /\bsk-[A-Za-z0-9]{20,}/,
];

describe('sécurité', () => {
  it('aucun secret ni jeton dans les sources, la configuration et le build', () => {
    const all = [...files('src'), ...files('public'), ...files('schema'), ...files('docs'), ...files('dist').filter((f) => /\.(js|html|json|css)$/.test(f)), 'index.html', 'auth-redirect.html', 'package.json'];
    const hits = all.flatMap((f) => SECRET_PATTERNS.filter((re) => re.test(readFileSync(f, 'utf8'))).map((re) => `${f} ${re}`));
    expect(hits).toEqual([]);
  });
  it('config.json livrée sans identifiant ni secret', () => {
    const cfg = JSON.parse(readFileSync('public/config.json', 'utf8'));
    expect(cfg.onedrive.clientId).toBe('');
    expect(Object.keys(cfg.onedrive).sort()).toEqual(['authority', 'clientId']);
  });
  it('aucune injection HTML : pas d’innerHTML / insertAdjacentHTML / eval dans le code', () => {
    const offenders = files('src').filter((f) => /\.(ts)$/.test(f) && /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
  it('politique de sécurité du contenu (CSP) présente et restrictive', () => {
    const html = readFileSync('index.html', 'utf8');
    expect(html).toMatch(/Content-Security-Policy/);
    expect(html).toMatch(/script-src 'self';/);
    expect(html).toMatch(/object-src 'none'/);
    expect(html).not.toMatch(/unsafe-eval/);
  });
  it('configuration : URL non HTTPS, schémas dangereux et identifiants mal formés ignorés', () => {
    const c = parseConfig({ routingUrl: 'javascript:alert(1)', geocoderUrl: 'http://evil.example', onedrive: { clientId: 'pas-un-guid', authority: 'https://evil.example/' } });
    expect(c.routingUrl).toBe('https://valhalla1.openstreetmap.de');
    expect(c.geocoderUrl).toBe('https://photon.komoot.io');
    expect(c.onedrive.clientId).toBe('');
    expect(c.onedrive.authority).toBe('https://login.microsoftonline.com/common');
    expect(parseConfig({ onedrive: { clientId: '11111111-2222-3333-4444-555555555555' } }).onedrive.clientId).toHaveLength(36);
  });
  it('.gitignore exclut les fichiers d’environnement et les dépendances', () => {
    const gi = readFileSync('.gitignore', 'utf8');
    for (const p of ['node_modules', '.env', 'dist']) expect(gi).toContain(p);
  });
});
