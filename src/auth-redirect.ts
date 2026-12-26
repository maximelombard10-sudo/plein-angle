// Page « pont » exigée par MSAL v5 : transmet la réponse d'authentification
// à la fenêtre principale (popup) ou revient à l'application (redirection).
import { broadcastResponseToMainFrame } from '@azure/msal-browser/redirect-bridge';
broadcastResponseToMainFrame().catch(() => {
  document.body.textContent = 'Connexion interrompue. Vous pouvez fermer cette fenêtre et réessayer.';
});
