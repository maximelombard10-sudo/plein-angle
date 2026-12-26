/**
 * Test sur les services RÉELS (Valhalla, Photon, OpenFreeMap). Ignoré par défaut.
 * Lancement : RESEAU_REEL=1 npx playwright test reel --project=ordinateur --trace off
 * Contre un déploiement public : BASE_URL=https://exemple.org/plein-angle/ RESEAU_REEL=1 …
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

/** Attend les suggestions ; si Photon est indisponible, lance la recherche explicite (secours Nominatim). */
async function suggestions(page: Page, input: Locator) {
  const list = page.locator('.suggestions:not([hidden]) li').first();
  const degraded = page.getByText('Suggestions indisponibles : appuyez sur Entrée pour rechercher.');
  await expect(list.or(degraded).first()).toBeVisible({ timeout: 20_000 });
  if (!(await list.isVisible())) {
    test.info().annotations.push({ type: 'secours', description: 'Photon indisponible : recherche via Nominatim' });
    await input.press('Enter');
  }
  await list.waitFor({ timeout: 20_000 });
}

test.skip(!process.env.RESEAU_REEL, 'définir RESEAU_REEL=1 pour exécuter');
test.use({
  baseURL: process.env.BASE_URL ?? 'http://localhost:4173',
  ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' }, ignoreHTTPSErrors: true } : {}),
});

test('réel : boucle sinueuse de 80 km depuis Annecy, puis itinéraire rapide Annecy → Grenoble', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
  const dep = page.getByRole('combobox', { name: 'Départ', exact: true });
  await dep.fill('Annecy');
  await suggestions(page, dep);
  await dep.press('ArrowDown'); await dep.press('Enter');
  await page.locator('#target-value').fill('80');
  await page.locator('#target-value').press('Tab');
  await page.getByRole('button', { name: 'Calculer' }).click();
  await expect(page.getByRole('heading', { name: 'Parcours proposé' })).toBeVisible({ timeout: 90_000 });
  const km = Number((await page.locator('.stats dd').first().innerText()).replace(/[^\d]/g, ''));
  expect(km).toBeGreaterThan(55);
  expect(km).toBeLessThan(110);
  await page.getByText('Itinéraire', { exact: true }).click();
  const arr = page.getByRole('combobox', { name: 'Arrivée', exact: true });
  await arr.fill('Grenoble');
  await suggestions(page, arr);
  await arr.press('ArrowDown'); await arr.press('Enter');
  await page.locator('.profile-rapide').click();
  await page.getByRole('button', { name: 'Calculer' }).click();
  await expect(page.getByRole('heading', { name: 'Parcours proposé' })).toBeVisible({ timeout: 90_000 });
  expect(errors).toEqual([]);
});
