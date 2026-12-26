import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// base relative : l'application fonctionne à la racine d'un domaine comme
// dans un sous-dossier (ex. GitHub Pages https://compte.github.io/plein-angle/).
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        auth: resolve(import.meta.dirname, 'auth-redirect.html'),
      },
    },
  },
  server: { port: 5173 },
  preview: { port: 4173 },
});
