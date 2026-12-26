import '@fontsource/barlow-semi-condensed/400.css';
import '@fontsource/barlow-semi-condensed/600.css';
import '@fontsource/barlow-semi-condensed/700.css';
import './styles.css';
import { App } from './app';
import { loadConfig } from './config';
import { parseDatabase, type Database } from './data/schema';
import { DB_KEY, pickStorage, Store } from './data/store';
import { SyncManager } from './sync/manager';
import type { OneDriveAuth } from './sync/onedrive';
import { toast } from './ui/dom';

async function loadSeed(kv: { getItem(k: string): string | null }): Promise<Database | null> {
  if (kv.getItem(DB_KEY)) return null; // base déjà présente : la base initiale n'est jamais réappliquée
  try {
    const res = await fetch(new URL('data/base-initiale.json', document.baseURI));
    if (!res.ok) return null;
    return parseDatabase(await res.json(), { strict: true }).db;
  } catch {
    return null;
  }
}

async function start() {
  const cfg = await loadConfig();
  const { kv, persistent } = pickStorage();
  const seed = await loadSeed(kv);
  const store = new Store(kv, () => seed);
  const app = new App(cfg, store, persistent);
  app.mount();

  // Synchronisation OneDrive (facultative, MSAL chargé à la demande)
  let auth: OneDriveAuth | null = null;
  const getAuth = async () => {
    if (!cfg.onedrive.clientId) return null;
    if (!auth) {
      const { OneDriveAuth } = await import('./sync/onedrive');
      auth = new OneDriveAuth({ clientId: cfg.onedrive.clientId, authority: cfg.onedrive.authority, redirectUri: new URL('auth-redirect.html', document.baseURI).href });
    }
    return auth;
  };
  const sync = new SyncManager(store, kv, async () => {
    const a = await getAuth();
    if (!a) return null;
    const account = await a.init();
    if (!account) return null;
    const { OneDriveAdapter } = await import('./sync/onedrive');
    return new OneDriveAdapter(() => a.token());
  }, () => auth?.username ?? null);
  app.attachSync(sync);
  app.enableSyncHandler = async () => {
    const a = await getAuth();
    if (!a) throw new Error('OneDrive non configuré');
    await a.login();
    sync.enable();
    toast('Synchronisation OneDrive activée.', 'ok');
  };
  app.disableSyncHandler = async () => {
    sync.disable();
    await auth?.logout().catch(() => undefined);
  };
  window.addEventListener('online', () => sync.onOnline());
  window.addEventListener('offline', () => sync.onOffline());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync.onVisible(); });
  window.addEventListener('storage', (e) => { if (e.key === DB_KEY) store.reloadFromStorage(); });
  if (sync.enabled) void sync.syncNow();

  // accès de test (Playwright) sans exposer de données sensibles
  (window as unknown as { __pleinAngle?: unknown }).__pleinAngle = { ready: true };
}

start().catch((e) => {
  console.error(e);
  const el = document.getElementById('fatal');
  if (el) { el.hidden = false; el.textContent = `Plein Angle n’a pas pu démarrer : ${(e as Error).message}. Rechargez la page.`; }
});
