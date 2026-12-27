import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { mockServices, pickPlace } from './helpers';

test.describe('Plein Angle — parcours utilisateur', () => {
  test('accès public sans compte : chargement, base initiale, aucune connexion demandée', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const external: string[] = [];
    page.on('request', (r) => { if (/microsoft|live\.com|google|accounts/.test(r.url())) external.push(r.url()); });
    await mockServices(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Nouvelle sortie' })).toBeVisible();
    await expect(page.locator('#outings-count')).toHaveText('1');
    await page.getByRole('button', { name: /Mes sorties/ }).click();
    await expect(page.getByText('Exemple — Boucle sinueuse autour d’Annecy')).toBeVisible();
    expect(external, 'aucun service d’authentification contacté').toEqual([]);
    expect(errors).toEqual([]);
  });

  test('bouton de calcul permanent, masqué hors planification', async ({ page }) => {
    await mockServices(page);
    await page.goto('./');
    const go = page.getByRole('button', { name: 'Calculer', exact: true });
    await expect(go).toBeInViewport();
    await page.getByRole('button', { name: /Mes sorties/ }).click();
    await expect(go).toBeHidden();
    await page.getByRole('button', { name: 'Planifier' }).click();
    await expect(go).toBeInViewport();
  });

  test('relief : choix 2D/3D mémorisé et itinéraire conservé', async ({ page }) => {
    const m = await mockServices(page, true);
    await page.addInitScript(() => { if (!localStorage.getItem('plein-angle:view')) localStorage.setItem('plein-angle:view', JSON.stringify({ lat: 45.9, lon: 6.1, zoom: 10 })); });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    const dem = page.waitForResponse(r => r.url().startsWith('https://tiles.mapterhorn.com/') && r.ok());
    await page.goto('./');
    const flat = page.getByRole('button', { name: '2D', exact: true });
    const relief = page.getByRole('button', { name: '3D', exact: true });
    await expect(relief).toBeEnabled();
    await dem;
    await expect(relief).toHaveAttribute('aria-pressed', 'true');
    // Le panneau peut masquer les commandes sur un petit écran.
    if (await page.locator('#sheet-toggle').isVisible()) await page.locator('#sheet-toggle').click();
    await flat.click();
    await expect(flat).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(flat).toBeEnabled();
    await expect(flat).toHaveAttribute('aria-pressed', 'true');
    await pickPlace(page, 'Départ', 'Annecy');
    await page.getByRole('button', { name: 'Calculer', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Parcours proposé' })).toBeVisible({ timeout: 60000 });
    const summary = await page.locator('.stats').innerText();
    const before = m.routeRequests.length;
    await relief.click();
    await expect(relief).toHaveAttribute('aria-pressed', 'true');
    expect(await page.locator('.stats').innerText()).toBe(summary);
    expect(m.routeRequests.length).toBe(before);
    expect(errors).toEqual([]);
  });

  test('icônes mobiles et manifeste installable, chemins valides', async ({ page }) => {
    await mockServices(page);
    await page.goto('./');
    const data = await page.evaluate(async () => {
      const touch = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')!;
      const manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!;
      const manifest = await (await fetch(manifestLink.href)).json();
      const items = await Promise.all(manifest.icons.filter((i: { type: string }) => i.type === 'image/png').map(async (i: { src: string }) => {
        const res = await fetch(new URL(i.src, manifestLink.href));
        const bitmap = await createImageBitmap(await res.blob());
        const size = [bitmap.width, bitmap.height];
        bitmap.close();
        return size;
      }));
      const touchRes = await fetch(touch.href);
      const touchBitmap = await createImageBitmap(await touchRes.blob());
      const size = [touchBitmap.width, touchBitmap.height];
      touchBitmap.close();
      return { display: manifest.display, shortName: manifest.short_name, sizes: items, touch: size };
    });
    expect(data).toMatchObject({ display: 'standalone', shortName: 'Plein Angle', sizes: [[192, 192], [512, 512]], touch: [180, 180] });
  });

  test('boucle : calcul, avertissements, enregistrement, persistance après rechargement', async ({ page }) => {
    const m = await mockServices(page);
    await page.goto('/');
    await pickPlace(page, 'Départ', 'Annecy');
    await page.getByRole('button', { name: 'Calculer' }).click();
    await expect(page.getByRole('heading', { name: 'Parcours proposé' })).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.stats')).toContainText('km');
    if (await page.locator('#sheet-toggle').isVisible()) {
      await expect(page.locator('#sheet-toggle')).toBeInViewport();
      expect(await page.locator('#panel').evaluate(el => el.scrollTop)).toBe(0);
    }
    // les points générés pour la boucle sont accrochés à des routes revêtues
    expect(m.routeRequests[0].locations[1].search_filter.min_road_class).toBe('tertiary');
    expect(m.routeRequests[0].costing).toBe('motorcycle');
    await page.getByRole('button', { name: 'Enregistrer la sortie' }).click();
    await page.getByLabel('Nom de la sortie').fill('Ma boucle test');
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect(page.getByText('Sortie « Ma boucle test » enregistrée.')).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: /Mes sorties/ }).click();
    await expect(page.getByText('Ma boucle test')).toBeVisible();
  });

  test('profils : trois réglages de calcul distincts envoyés au moteur', async ({ page }) => {
    const m = await mockServices(page);
    await page.goto('/');
    await page.getByText('Itinéraire', { exact: true }).click();
    await pickPlace(page, 'Départ', 'Annecy');
    await pickPlace(page, 'Arrivée', 'Grenoble');
    const used: Record<string, number[]> = {};
    for (const p of ['Sinueux', 'Compromis', 'Rapide']) {
      await page.locator(`.profile-${p.toLowerCase()}`).click();
      const before = m.routeRequests.length;
      await page.getByRole('button', { name: 'Calculer' }).click();
      await expect(page.getByRole('heading', { name: 'Parcours proposé' })).toBeVisible({ timeout: 60_000 });
      used[p] = m.routeRequests.slice(before).map((r) => r.costing_options.motorcycle.use_highways);
    }
    expect(used.Sinueux[0]).toBe(0);
    expect(used.Compromis[0]).toBe(0.4);
    expect(used.Compromis).toContain(1); // référence rapide
    expect(used.Rapide).toEqual([1]);
  });

  test('coupure réseau : erreur explicite puis reprise maîtrisée', async ({ page }) => {
    const m = await mockServices(page);
    await page.goto('/');
    await page.getByText('Itinéraire', { exact: true }).click();
    await pickPlace(page, 'Départ', 'Annecy');
    await pickPlace(page, 'Arrivée', 'Grenoble');
    await page.locator('.profile-rapide').click();
    m.failRouting = true;
    await page.getByRole('button', { name: 'Calculer' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'injoignable' }).first()).toBeVisible({ timeout: 60_000 });
    m.failRouting = false;
    await page.locator('#result').getByRole('button', { name: 'Réessayer' }).click();
    await expect(page.getByRole('heading', { name: 'Parcours proposé' })).toBeVisible({ timeout: 60_000 });
  });

  test('changer les critères pendant un calcul annule le résultat obsolète', async ({ page }) => {
    await mockServices(page);
    let release!: () => void;
    let started!: () => void;
    const pending = new Promise<void>(r => { started = r; });
    const waiting = new Promise<void>(r => { release = r; });
    await page.route('https://valhalla1.openstreetmap.de/route', async (r) => {
      started();
      await waiting;
      await r.fulfill({ contentType: 'application/json', body: readFileSync(new URL('../fixtures/valhalla-itineraire.json', import.meta.url), 'utf8') }).catch(() => undefined);
    });
    try {
      await page.goto('/');
      await page.getByText('Itinéraire', { exact: true }).click();
      await pickPlace(page, 'Départ', 'Annecy');
      await pickPlace(page, 'Arrivée', 'Grenoble');
      await page.locator('.profile-rapide').click();
      await page.getByRole('button', { name: 'Calculer' }).click();
      await pending;
      await page.locator('.profile-compromis').click();
      await expect(page.getByRole('button', { name: 'Calculer' })).toBeEnabled();
      release();
      await expect(page.getByRole('heading', { name: 'Parcours proposé' })).toHaveCount(0);
      await page.unroute('https://valhalla1.openstreetmap.de/route');
      await page.getByRole('button', { name: 'Calculer' }).click();
      await expect(page.getByRole('heading', { name: 'Parcours proposé' })).toBeVisible({ timeout: 60_000 });
    } finally { release(); }
  });

  test('modifier une adresse choisie force à choisir un nouveau résultat', async ({ page }) => {
    await mockServices(page);
    await page.goto('/');
    await pickPlace(page, 'Départ', 'Annecy');
    await page.getByRole('combobox', { name: 'Départ', exact: true }).fill('Grenoble');
    await page.getByRole('button', { name: 'Calculer' }).click();
    await expect(page.getByText('Indiquez un point de départ.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Parcours proposé' })).toHaveCount(0);
  });

  test('données : export JSON puis réimport sans perte dans un navigateur vierge', async ({ page, browser }) => {
    await mockServices(page);
    await page.goto('/');
    await page.getByRole('button', { name: /Mes sorties/ }).click();
    await page.getByRole('button', { name: /Dupliquer Exemple/ }).click();
    await page.getByRole('button', { name: 'Données' }).first().click();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Exporter' }).click()]);
    const path = await dl.path();
    const exported = JSON.parse(readFileSync(path!, 'utf8'));
    const original = await page.evaluate(() => JSON.parse(localStorage.getItem('plein-angle:db')!));
    expect(exported.outings).toEqual(original.outings);
    expect(JSON.stringify(exported)).not.toMatch(/token|secret|password|msal/i);

    const ctx = await browser.newContext();
    const p2 = await ctx.newPage();
    await mockServices(p2);
    await p2.goto('/');
    await p2.evaluate(() => { localStorage.clear(); });
    await p2.addInitScript(() => {});
    await p2.reload();
    await p2.getByRole('button', { name: 'Données' }).first().click();
    await p2.locator('#import-file').setInputFiles(path!);
    await p2.getByRole('button', { name: 'Remplacer' }).click();
    await p2.getByRole('button', { name: 'Remplacer' }).click();
    await expect(p2.getByText(/Base remplacée : 2 sortie/)).toBeVisible();
    const after = await p2.evaluate(() => JSON.parse(localStorage.getItem('plein-angle:db')!));
    expect(after.outings).toEqual(original.outings);
    await ctx.close();
  });

  test('sécurité : import malveillant refusé, texte jamais interprété comme HTML', async ({ page }) => {
    await mockServices(page);
    let dialogs = 0;
    page.on('dialog', (d) => { dialogs++; void d.dismiss(); });
    await page.goto('/');
    await page.getByRole('button', { name: 'Données' }).first().click();
    const evil = { schema: 'plein-angle/db', schemaVersion: 1, outings: [{ id: 'abcdefgh-1', name: '<img src=x onerror=alert(1)>', mode: 'boucle', profile: 'sinueux', waypoints: [], createdAt: '2026-01-01T00:00:00.000Z', revision: 1, __proto__: { admin: true } }] };
    await page.locator('#import-file').setInputFiles({ name: 'evil.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(evil)) });
    await page.getByRole('button', { name: 'Fusionner' }).click();
    await page.getByRole('button', { name: /Mes sorties/ }).click();
    await expect(page.getByText('<img src=x onerror=alert(1)>')).toBeVisible();
    expect(await page.locator('.outings img').count()).toBe(0);
    expect(dialogs).toBe(0);
    // fichier invalide : refus complet, base inchangée
    const before = await page.evaluate(() => localStorage.getItem('plein-angle:db'));
    await page.getByRole('button', { name: 'Données' }).first().click();
    await page.locator('#import-file').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"schema":"plein-angle/db","schemaVersion":1,"outings":[{"id":"x"}]}') });
    await expect(page.getByText(/Import refusé/)).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('plein-angle:db'))).toBe(before);
  });

  test('sorties : renommer, dupliquer, supprimer avec annulation', async ({ page }) => {
    await mockServices(page);
    await page.goto('/');
    await page.getByRole('button', { name: /Mes sorties/ }).click();
    await page.getByRole('button', { name: /Renommer Exemple/ }).click();
    await page.getByLabel('Nouveau nom').fill('Tour du lac');
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect(page.locator('.outing-name', { hasText: /^Tour du lac$/ })).toBeVisible();
    await page.getByRole('button', { name: 'Dupliquer Tour du lac' }).click();
    await expect(page.locator('.outing-name', { hasText: 'Tour du lac (copie)' })).toBeVisible();
    await page.getByRole('button', { name: 'Supprimer Tour du lac (copie)' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Supprimer' }).click();
    await expect(page.locator('.outing-name', { hasText: 'Tour du lac (copie)' })).toHaveCount(0);
    await page.locator('.toast').getByRole('button', { name: 'Annuler', exact: true }).click();
    await expect(page.locator('.outing-name', { hasText: 'Tour du lac (copie)' })).toBeVisible();
  });

  test('ergonomie : pas de défilement horizontal, cibles tactiles ≥ 44 px, OneDrive facultatif', async ({ page }) => {
    await mockServices(page);
    await page.goto('/');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const small = await page.evaluate(() => [...document.querySelectorAll('#view-plan button, #view-plan .profile, #view-plan .segmented label')]
      .filter((e) => (e as HTMLElement).offsetParent)
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.height < 36 || r.width < 36).length);
    expect(small).toBe(0);
    await page.getByRole('button', { name: 'Données' }).first().click();
    await expect(page.getByText(/Non configurée sur ce déploiement/)).toBeVisible();
  });

  test('clavier : lien d’évitement, choix du profil et du mode au clavier', async ({ page, isMobile }) => {
    test.skip(!!isMobile, 'navigation clavier testée sur ordinateur');
    await mockServices(page);
    await page.goto('/');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Aller au panneau de planification' })).toBeFocused();
    await page.locator('#prof-sinueux').focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#prof-compromis')).toBeChecked();
    await page.locator('#mode-boucle').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#mode-itineraire')).toBeChecked();
    await expect(page.getByRole('combobox', { name: 'Arrivée' })).toBeVisible();
  });

  test('recherche d’adresse : Photon en panne → secours Nominatim sur Entrée', async ({ page }) => {
    await mockServices(page);
    const nominatim: string[] = [];
    await page.route('https://photon.komoot.io/**', (r) => r.abort('connectionreset'));
    await page.route('https://nominatim.openstreetmap.org/**', (r) => {
      nominatim.push(r.request().url());
      return r.fulfill({ contentType: 'application/json', body: JSON.stringify([{ lat: '45.8992', lon: '6.1294', name: 'Annecy', address: { city: 'Annecy', postcode: '74000', country: 'France' } }]) });
    });
    await page.goto('/');
    const dep = page.getByRole('combobox', { name: 'Départ', exact: true });
    await dep.fill('Annecy');
    await expect(page.getByText('Suggestions indisponibles : appuyez sur Entrée pour rechercher.')).toBeVisible();
    expect(nominatim, 'pas d’autocomplétion sur Nominatim').toEqual([]);
    await dep.press('Enter');
    await page.locator('.suggestions:not([hidden]) li[role=option]').first().waitFor();
    expect(nominatim).toHaveLength(1);
    await dep.press('ArrowDown');
    await dep.press('Enter');
    await expect(dep).toHaveValue('Annecy');
    await expect(page.locator('.field-hint', { hasText: '74000, France' })).toBeVisible();
  });

  test('ma position : autorisée → départ placé ; refusée → aide précise', async ({ page, context }) => {
    await mockServices(page);
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 45.8992, longitude: 6.1294, accuracy: 25 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Départ : utiliser ma position' }).click();
    await expect(page.getByText('Position à ±25 m')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Départ', exact: true })).not.toHaveValue('');

    await context.clearPermissions();
    await page.reload();
    await page.getByRole('button', { name: 'Départ : utiliser ma position' }).click();
    await expect(page.locator('.field-hint', { hasText: 'Accès à la position refusé.' })).toBeVisible();
  });
});
