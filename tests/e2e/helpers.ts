import type { Page, Request } from '@playwright/test';
import { readFileSync } from 'node:fs';

const fx = (n: string) => readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8');
export const MIN_STYLE = JSON.stringify({ version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#111316' } }] });

export interface Mocks { routeRequests: any[]; failRouting: boolean }

/** Simule les services externes à partir de réponses réelles enregistrées. */
export async function mockServices(page: Page, terrain = false): Promise<Mocks> {
  if (!terrain) await page.addInitScript(() => { if (localStorage.getItem('plein-angle:map-3d') === null) localStorage.setItem('plein-angle:map-3d', 'false'); });
  const m: Mocks = { routeRequests: [], failRouting: false };
  // aucun autre accès externe n'est autorisé pendant les tests
  // (déclaré en premier : Playwright donne priorité aux routes déclarées en dernier)
  await page.route(/^https:\/\//, (r) => r.abort());
  await page.route('https://tiles.openfreemap.org/**', (r) =>
    r.request().url().includes('/styles/') ? r.fulfill({ contentType: 'application/json', body: MIN_STYLE }) : r.abort());
  await page.route('https://tiles.mapterhorn.com/**', (r) => r.fulfill({ contentType: 'image/webp', body: readFileSync(new URL('../fixtures/terrain-flat.webp', import.meta.url)) }));
  await page.route('https://valhalla1.openstreetmap.de/**', async (r) => {
    const req: Request = r.request();
    if (m.failRouting) return r.abort('internetdisconnected');
    if (req.url().endsWith('/trace_attributes')) return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ edges: [] }) });
    const body = JSON.parse(req.postData() ?? '{}');
    m.routeRequests.push(body);
    const locs = body.locations ?? [];
    const loop = locs.length > 2 && locs[0].lat === locs[locs.length - 1].lat;
    return r.fulfill({ contentType: 'application/json', body: fx(loop ? 'valhalla-boucle.json' : 'valhalla-itineraire.json') });
  });
  await page.route('https://photon.komoot.io/**', (r) => {
    const u = r.request().url();
    if (u.includes('/reverse')) return r.fulfill({ contentType: 'application/json', body: fx('photon-reverse.json') });
    return r.fulfill({ contentType: 'application/json', body: fx(/grenoble/i.test(u) ? 'photon-grenoble.json' : 'photon-annecy.json') });
  });
  return m;
}

export async function pickPlace(page: Page, label: string, query: string) {
  const input = page.getByRole('combobox', { name: label, exact: true });
  await input.fill(query);
  await page.locator('.suggestions:not([hidden]) li[role=option]').first().waitFor();
  await input.press('ArrowDown');
  await input.press('Enter');
}

export async function openPanelIfMobile(page: Page) {
  const handle = page.locator('#sheet-toggle');
  if (await handle.isVisible() && (await handle.getAttribute('aria-expanded')) === 'false') await handle.click();
}
