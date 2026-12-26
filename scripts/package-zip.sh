#!/usr/bin/env bash
# Construit l'archive de livraison : sources + build statique prêt à déployer.
# Usage : npm run package   →  release/plein-angle-v<version>-<date>.zip
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
DATE=$(date +%Y-%m-%d)
NAME="plein-angle-v${VERSION}-${DATE}"
npm run build
rm -rf "release/${NAME}" && mkdir -p "release/${NAME}"
# fichiers suivis : sources, docs, tests, configuration, build (dist/)
for f in README.md CHANGELOG.md RAPPORT_TESTS.md package.json package-lock.json .npmrc .gitignore \
         tsconfig.json vite.config.ts vitest.config.ts playwright.config.ts index.html auth-redirect.html; do
  cp "$f" "release/${NAME}/"
done
for d in src public schema docs tests scripts .github dist; do cp -R "$d" "release/${NAME}/"; done
# contrôle : aucun secret ni dépendance embarquée
if grep -rIlE --exclude-dir=tests --exclude-dir=node_modules \
     -e '-----BEGIN [A-Z ]*PRIVATE KEY-----' -e 'client_secret["'"'"']?[[:space:]]*[:=][[:space:]]*["'"'"'][^"'"'"']{8,}' \
     -e '"refresh_token"[[:space:]]*:[[:space:]]*"[^"]{8,}' -e 'eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}' \
     "release/${NAME}"; then
  echo "ERREUR : secret potentiel détecté" >&2; exit 1
fi
(cd release && rm -f "${NAME}.zip" && zip -qr -X "${NAME}.zip" "${NAME}")
(cd release && sha256sum "${NAME}.zip" | tee "${NAME}.zip.sha256")
echo "Archive : release/${NAME}.zip"
