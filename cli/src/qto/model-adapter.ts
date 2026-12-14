import { createHash } from 'node:crypto';
import { parseCsvText } from '../utils/csv-text.js';
import { openProjectText } from '../utils/project-package.js';
import {
  buildQtoSnapshotFromFiles,
  QTO_ELEMENT_TABLES,
  QTO_OPENING_TABLES,
  QTO_TYPE_FILES,
} from './snapshot-builder.js';
import type { QtoModelSnapshot } from './types.js';

/**
 * Load a BIMDown directory or ZIP archive into a normalised QtoModelSnapshot.
 * Delegates all inheritance, GeoJSON offset, type_layer, and cut_length derivation
 * to the shared pure `buildQtoSnapshotFromFiles`.
 */
export function loadQtoModelSnapshot(projectPath: string): QtoModelSnapshot {
  const readRaw = openProjectText(projectPath);
  const files = new Map<string, string>();
  const capture = (path: string): string | undefined => {
    const text = readRaw(path);
    if (text !== undefined) files.set(path, text);
    return text;
  };

  capture('project_metadata.json');
  capture('engineering_evidence.json');
  const levelText = capture('global/level.csv');
  for (const typePath of QTO_TYPE_FILES) capture(typePath);

  const scopes = levelText
    ? parseCsvText(levelText)
        .rows.map(r => r.id?.trim())
        .filter((id): id is string => Boolean(id))
    : [];

  for (const scope of new Set([...scopes, 'global'])) {
    for (const table of [...QTO_ELEMENT_TABLES, ...QTO_OPENING_TABLES]) {
      const csv = capture(`${scope}/${table}.csv`);
      if (csv !== undefined) capture(`${scope}/${table}.geojson`);
    }
  }

  const hash = createHash('sha256');
  for (const path of [...files.keys()].sort()) {
    hash.update(path).update('\0').update(files.get(path)!).update('\0');
  }

  return buildQtoSnapshotFromFiles(files, hash.digest('hex'));
}
