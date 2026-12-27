/**
 * Import / export JSON et export GPX.
 * L'export ne contient que la base (sorties, paramètres) : aucun jeton
 * d'authentification ni donnée de synchronisation n'y figure.
 */
import { decodePolyline } from '../core/geo';
import {
  newId, nowIso, parseDatabase, parseJsonText, sameOuting,
  type Database, type Outing,
} from './schema';

export const APP_VERSION = '1.0.3';

export function exportDocument(db: Database): string {
  const doc = {
    schema: db.schema,
    schemaVersion: db.schemaVersion,
    exportedAt: nowIso(),
    exportedBy: `Plein Angle ${APP_VERSION}`,
    settings: db.settings,
    outings: db.outings,
    tombstones: db.tombstones,
  };
  return JSON.stringify(doc, null, 2);
}

export interface ImportReport {
  added: number;
  updated: number;
  unchanged: number;
  /** sorties en conflit conservées en double (copie « importée ») */
  copies: number;
  migratedFrom: number;
}

/** Lit et valide strictement un fichier : aucune importation partielle. */
export function readImport(text: string): { db: Database; migratedFrom: number } {
  const { db, migratedFrom } = parseDatabase(parseJsonText(text), { strict: true });
  return { db, migratedFrom };
}

/**
 * Fusionne une base importée dans la base locale, sans perte :
 *  - sortie inconnue → ajoutée ;
 *  - identique → ignorée ;
 *  - version importée plus récente → remplace la locale (sauvegarde préalable par l'appelant) ;
 *  - version locale plus récente ou divergente → la version importée est ajoutée en copie.
 */
export function mergeImport(local: Database, incoming: Database, migratedFrom: number): { db: Database; report: ImportReport } {
  const report: ImportReport = { added: 0, updated: 0, unchanged: 0, copies: 0, migratedFrom };
  const byId = new Map(local.outings.map((o) => [o.id, o]));
  for (const inc of incoming.outings) {
    const cur = byId.get(inc.id);
    if (!cur) {
      byId.set(inc.id, inc);
      report.added++;
    } else if (sameOuting(cur, inc)) {
      report.unchanged++;
    } else if (inc.updatedAt > cur.updatedAt && inc.revision >= cur.revision) {
      byId.set(inc.id, inc);
      report.updated++;
    } else {
      const copy: Outing = {
        ...structuredClone(inc),
        id: newId(),
        name: `${inc.name} (importée)`.slice(0, 120),
        waypoints: inc.waypoints.map((w) => ({ ...w, id: newId() })),
      };
      byId.set(copy.id, copy);
      report.copies++;
    }
  }
  const ids = new Set(byId.keys());
  return {
    db: {
      ...local,
      outings: [...byId.values()],
      tombstones: local.tombstones.filter((t) => !ids.has(t.id)),
    },
    report,
  };
}

const xmlEscape = (s: string) =>
  s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);

/** GPX 1.1 : tracé (trk) + points de passage (wpt), lisible par la plupart des GPS moto. */
export function toGpx(o: Outing): string {
  const pts = o.route ? decodePolyline(o.route.polyline6, 6) : [];
  const wpts = o.waypoints
    .map((w) => `  <wpt lat="${w.lat.toFixed(6)}" lon="${w.lon.toFixed(6)}"><name>${xmlEscape(w.label || roleName(w.role))}</name></wpt>`)
    .join('\n');
  const trkpts = pts.map((p) => `      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"/>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Plein Angle ${APP_VERSION}" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${xmlEscape(o.name)}</name><time>${nowIso()}</time></metadata>
${wpts}
  <trk>
    <name>${xmlEscape(o.name)}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>
`;
}

function roleName(r: string) {
  return r === 'depart' ? 'Départ' : r === 'arrivee' ? 'Arrivée' : 'Étape';
}

export function safeFileName(name: string): string {
  return (name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'sortie');
}
