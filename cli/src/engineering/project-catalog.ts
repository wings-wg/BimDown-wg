import { createHash } from 'node:crypto';
import { diagnoseDoorFireProjectText } from './door-fire-preflight.js';
import { parseCsvText } from '../utils/csv-text.js';
import { openProjectText } from '../utils/project-package.js';
import { evidenceEnvelopeStatus, objectId, readModelCatalog, type ObjectRef } from './model-catalog.js';
import type { ScalarEvidenceSet } from './rule-set.js';
import type { WindowAirtightnessScope } from './window-airtightness.js';

const METADATA = 'project_metadata.json';
const EVIDENCE = 'engineering_evidence.json';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

export function diagnoseDoorFireProject(project: string) {
  return diagnoseDoorFireProjectText(openProjectText(project));
}

export async function captureWindowAirtightnessProject(project: string, scope: WindowAirtightnessScope[]) {
  const result = await captureExportedObservations(project, scope.map(row => row.object.scope), 'window');
  return { revision: result.revision, document: result.document, windowKeys: result.objectKeys };
}

export async function captureExportedObservations(project: string, scope: string[], table: string | string[]) {
  const read = openProjectText(project);
  const capture = new Map<string, string | null>();
  const readFile = async (path: string) => {
    const value = read(path) ?? null;
    capture.set(path, value);
    return value;
  };
  const scopes = [...new Set(scope)].map(id => ({ id, name: id }));
  const [metadata, evidence, catalog] = await Promise.all([readFile(METADATA), readFile(EVIDENCE),
    readModelCatalog(readFile, scopes, typeof table === 'string' ? [table] : [...new Set(table)], text => parseCsvText(text).rows)]);
  for (const [path, value] of capture) {
    if ((read(path) ?? null) !== value) throw new Error(`Project changed during capture: ${path}`);
  }
  return { revision: JSON.parse(metadata ?? 'null')?.engineering_revision, document: JSON.parse(evidence ?? 'null'),
    objectKeys: [...catalog.objects.keys(), ...catalog.ambiguous] };
}

/** Capture the requested object tables and the evidence envelope as a reproducible catalog. */
export async function inspectEngineeringProject(project: string, scopes: readonly string[], tables: readonly string[]) {
  if (!scopes.length || !tables.length) throw new Error('Select at least one scope and table');
  const read = openProjectText(project);
  const files = new Map<string, string | null>();
  async function capture(path: string) {
    const text = read(path) ?? null;
    files.set(path, text);
    return text;
  }
  const [metadataText, evidenceText, catalog] = await Promise.all([
    capture(METADATA),
    capture(EVIDENCE),
    readModelCatalog(capture, [...new Set(scopes)].sort().map(id => ({ id, name: id })),
      [...new Set(tables)].sort(), text => parseCsvText(text).rows),
  ]);
  for (const [path, text] of files) {
    if ((read(path) ?? null) !== text) throw new Error(`Project changed during catalog capture: ${path}`);
  }

  const metadata = metadataText === null ? null : JSON.parse(metadataText);
  const modelRevision = typeof metadata?.engineering_revision === 'string' ? metadata.engineering_revision : null;
  const units = typeof metadata?.units === 'string' ? metadata.units : null;
  const selectedTables = new Set(catalog.sources.map(({ level, table }) => JSON.stringify([level.id, table])));
  function describeEvidence(text: string | null) {
    if (text === null) return { status: 'missing' as const, references: [] };
    let document;
    try { document = JSON.parse(text); }
    catch { return { status: 'invalid' as const, references: [] }; }
    const status = evidenceEnvelopeStatus(document, modelRevision);
    if (status !== 'current') return { status, references: [] };
    const sections = ['observations', 'measurements', 'applicability'] as const;
    return { status, references: sections.flatMap(section => {
      const items = Array.isArray(document[section]) ? document[section] as { object?: ObjectRef }[] : [];
      return items.map((entry, index) => {
        const object = entry?.object;
        const pointer = { file: EVIDENCE, section, index };
        if (!object || ![object.id, object.scope, object.table].every(value => typeof value === 'string' && value.trim()))
          return { ...pointer, binding: 'invalid-object' as const };
        const key = objectId(object);
        const binding = !selectedTables.has(JSON.stringify([object.scope, object.table])) ? 'outside-selection'
          : catalog.ambiguous.has(key) ? 'ambiguous-object' : catalog.objects.has(key) ? 'bound' : 'missing-object';
        return { ...pointer, object, binding };
      });
    }) };
  }
  const inputs = [...files].sort(([left], [right]) => left < right ? -1 : left === right ? 0 : 1)
    .map(([path, text]) => ({ path, digest: text === null ? null : digest(text) }));
  return {
    version: 1 as const, modelRevision, units,
    inputDigest: digest(JSON.stringify(inputs)), inputs,
    objects: [...catalog.objects].filter(([key]) => !catalog.ambiguous.has(key)).map(([, entry]) => entry.object),
    ambiguous: [...catalog.ambiguous], missingIds: [...catalog.missingIds],
    evidence: describeEvidence(evidenceText),
  };
}

/** Check that an independently reviewed scalar inventory refers to unique objects in this export. */
export async function verifyScalarProjectInventory(project: string, evidence: ScalarEvidenceSet) {
  if (!Array.isArray(evidence?.targets) || !evidence.targets.length ||
      evidence.targets.some(target => !target?.object ||
        ![target.object.scope, target.object.table, target.object.id].every(value => typeof value === 'string' && value.trim())))
    throw new Error('Project-backed checks require a non-empty inventory of scoped targets');
  const targets = evidence.targets.map(target => target.object);
  const catalog = await inspectEngineeringProject(project, targets.map(object => object.scope), targets.map(object => object.table));
  if (!catalog.modelRevision?.trim() || catalog.modelRevision !== evidence.modelVersion)
    throw new Error('Scalar evidence model version does not match the BIMDown project revision');
  const uniqueObjects = new Set(catalog.objects.map(objectId));
  const unbound = targets.find(object => !uniqueObjects.has(objectId(object)));
  if (unbound) throw new Error(`Scalar target is absent or ambiguous in the BIMDown project: ${objectId(unbound)}`);
  return { modelRevision: catalog.modelRevision, inputDigest: catalog.inputDigest };
}
