/**
 * Accès OneDrive via Microsoft Graph.
 *
 * - Authentification MSAL (OAuth 2.0 code + PKCE, application publique SPA) :
 *   aucun secret côté client ; seul l'identifiant d'application (public) est
 *   configuré dans config.json.
 * - Permission minimale « Files.ReadWrite.AppFolder » : l'application ne voit
 *   QUE son dossier dédié (OneDrive › Applications › Plein Angle), jamais le
 *   reste des fichiers de l'utilisateur.
 * - Écriture conditionnelle par eTag (If-Match) : aucun écrasement silencieux.
 * - MSAL est chargé à la demande (import dynamique) : rien n'est téléchargé
 *   tant que l'utilisateur n'active pas la synchronisation.
 */
import type { AccountInfo, PublicClientApplication } from '@azure/msal-browser';
import { parseDatabase, parseJsonText, type Database } from '../data/schema';
import { RemoteChangedError, SyncAuthError, SyncNetworkError, type RemoteAdapter, type RemoteFile } from './engine';

export const SCOPES = ['Files.ReadWrite.AppFolder', 'User.Read'];
export const FILE_NAME = 'plein-angle-donnees.json';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const MAX_SIMPLE_UPLOAD = 4 * 1024 * 1024;

export interface OneDriveConfig {
  clientId: string;
  authority: string;
  /** URL absolue de la page pont de redirection (auth-redirect.html) */
  redirectUri: string;
}

export class OneDriveAuth {
  private pca: PublicClientApplication | null = null;
  private account: AccountInfo | null = null;

  constructor(private cfg: OneDriveConfig) {}

  async init(): Promise<AccountInfo | null> {
    if (this.pca) return this.account;
    const msal = await import('@azure/msal-browser');
    const pca = new msal.PublicClientApplication({
      auth: { clientId: this.cfg.clientId, authority: this.cfg.authority, redirectUri: this.cfg.redirectUri },
      cache: { cacheLocation: 'localStorage' },
    });
    await pca.initialize();
    const res = await pca.handleRedirectPromise().catch(() => null);
    this.pca = pca;
    this.account = res?.account ?? pca.getAllAccounts()[0] ?? null;
    if (this.account) pca.setActiveAccount(this.account);
    return this.account;
  }

  get username(): string | null {
    return this.account?.username ?? null;
  }

  /** Connexion interactive : à n'appeler que sur action explicite de l'utilisateur. */
  async login(): Promise<AccountInfo> {
    await this.init();
    const pca = this.pca!;
    try {
      const res = await pca.loginPopup({ scopes: SCOPES, prompt: 'select_account' });
      this.account = res.account;
    } catch (e) {
      const code = (e as { errorCode?: string }).errorCode ?? '';
      if (code === 'popup_window_error' || code === 'empty_window_error') {
        // fenêtres surgissantes bloquées : bascule en redirection pleine page
        await pca.loginRedirect({ scopes: SCOPES, prompt: 'select_account' });
      }
      throw e;
    }
    pca.setActiveAccount(this.account);
    return this.account!;
  }

  async logout(): Promise<void> {
    await this.init();
    const acc = this.account;
    this.account = null;
    if (acc) {
      // suppression locale des jetons, sans quitter la session Microsoft globale
      await this.pca!.clearCache({ account: acc });
    }
  }

  async token(): Promise<string> {
    await this.init();
    if (!this.account) throw new SyncAuthError('Non connecté à Microsoft.');
    try {
      const r = await this.pca!.acquireTokenSilent({ scopes: SCOPES, account: this.account });
      return r.accessToken;
    } catch (e) {
      const name = (e as Error).name ?? '';
      if (/InteractionRequired/i.test(name) || /interaction_required|login_required|consent_required/i.test(String((e as { errorCode?: string }).errorCode))) {
        throw new SyncAuthError();
      }
      if (e instanceof TypeError) throw new SyncNetworkError();
      throw new SyncAuthError(`Authentification impossible : ${(e as Error).message}`);
    }
  }
}

export class OneDriveAdapter implements RemoteAdapter {
  constructor(private getToken: () => Promise<string>, private fetchImpl: typeof fetch = (...a) => fetch(...a)) {}

  private async call(url: string, init: RequestInit = {}, signal?: AbortSignal): Promise<Response> {
    const token = await this.getToken();
    let res: Response;
    try {
      res = await this.fetchImpl(url, { ...init, signal, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } });
    } catch {
      throw new SyncNetworkError();
    }
    if (res.status === 401) throw new SyncAuthError();
    if (res.status === 429 || res.status >= 500) throw new SyncNetworkError(`OneDrive indisponible (HTTP ${res.status}), nouvel essai automatique.`);
    return res;
  }

  async read(signal?: AbortSignal): Promise<RemoteFile> {
    const res = await this.call(`${GRAPH}/me/drive/special/approot:/${FILE_NAME}`, {}, signal);
    if (res.status === 404) return { db: null, etag: null };
    if (!res.ok) throw new SyncNetworkError(`Lecture OneDrive impossible (HTTP ${res.status}).`);
    const meta = (await res.json()) as { eTag?: string; ['@microsoft.graph.downloadUrl']?: string };
    const url = meta['@microsoft.graph.downloadUrl'];
    if (!url || !meta.eTag) throw new SyncNetworkError('Réponse OneDrive incomplète.');
    let text: string;
    try {
      // URL pré-authentifiée et temporaire : aucun jeton n'est envoyé
      const dl = await this.fetchImpl(url, { signal });
      if (!dl.ok) throw new Error(String(dl.status));
      text = await dl.text();
    } catch {
      throw new SyncNetworkError('Téléchargement du fichier OneDrive impossible.');
    }
    // Validation stricte : un fichier distant invalide n'est jamais fusionné ni écrasé
    const { db } = parseDatabase(parseJsonText(text), { strict: true });
    return { db, etag: meta.eTag };
  }

  async write(db: Database, etag: string | null, signal?: AbortSignal): Promise<{ etag: string }> {
    const body = JSON.stringify(db);
    if (new Blob([body]).size > MAX_SIMPLE_UPLOAD) {
      throw new SyncNetworkError('Base trop volumineuse pour la synchronisation (4 Mo max) : exportez puis supprimez d’anciennes sorties.');
    }
    const url = `${GRAPH}/me/drive/special/approot:/${FILE_NAME}:/content` + (etag ? '' : '?@microsoft.graph.conflictBehavior=fail');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (etag) headers['If-Match'] = etag;
    const res = await this.call(url, { method: 'PUT', headers, body }, signal);
    if (res.status === 412 || res.status === 409) throw new RemoteChangedError();
    if (!res.ok) throw new SyncNetworkError(`Écriture OneDrive impossible (HTTP ${res.status}).`);
    const item = (await res.json()) as { eTag?: string };
    if (!item.eTag) throw new SyncNetworkError('Réponse OneDrive incomplète.');
    return { etag: item.eTag };
  }
}
