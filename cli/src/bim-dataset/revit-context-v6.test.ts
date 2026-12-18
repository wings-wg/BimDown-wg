import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { buildProjectCandidates } from './project.js';
import { buildCandidateTrace } from './package.js';
import { buildPreferencePairs } from './preference.js';
import { verifiedReferencePlan } from './pal-tools.js';
import profiles from './revit-profile.json';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const units: Record<string, string> = {
  area: 'm2', volume: 'm3', angle: 'rad', number: '1', integer: 'count', boolean: 'bool', text: 'text',
  flow: 'm3/s', velocity: 'm/s', pressure: 'Pa', friction: 'Pa/m', roughness: 'm', power: 'W', powerDensity: 'W/m2',
};
const profile = (table: string) => (profiles as Record<string, any>)[table];

function fixture(change = '') {
  const root = mkdtempSync(join(tmpdir(), 'bim-context-v6-'));
  roots.push(root);
  const version = change === 'legacy-v5' ? 5 : 6;
  const spec = profile('level');
  const parameters: any[] = [];
  for (const owner of ['instance', 'type'] as const) {
    for (const key of spec[owner]) parameters.push({ owner, key, status: 'absent', name: 'private-label', feet: null, metres: null });
    for (const [key, kind] of Object.entries((spec[owner === 'instance' ? 'typedInstance' : 'typedType'] ?? {}) as Record<string, string>))
      parameters.push({ owner, key, kind, unit: units[kind], status: 'absent', name: 'private-label', raw: null, value: null });
    for (const key of Object.keys((spec[owner === 'instance' ? 'textInstance' : 'textType'] ?? {}) as Record<string, string>))
      parameters.push({ owner, key, kind: 'text', unit: 'text', status: 'absent', name: 'private-label', raw: null, value: null });
  }
  const rows: any[] = [{
    object: { scope: 'global', table: 'level', id: 'lv1' }, revitUniqueId: 'private-level', status: 'observed', origin: 'element',
    parameters, relations: { instanceOf: 'private-type-level', hostedBy: null, belongsToLevel: null },
  }];
  const links: any[] = [
    { revitUniqueId: 'private-link-a', typeUniqueId: 'private-linktype', documentTitle: 'Private Secret Title A',
      linkedFileStatus: 'Loaded', isLoaded: true,
      transform: { originM: [3, 4, 0], basisX: [1, 0, 0], basisY: [0, 1, 0], basisZ: [0, 0, 1] } },
    { revitUniqueId: 'private-link-b', typeUniqueId: 'private-linktype', documentTitle: 'Private Secret Title B',
      linkedFileStatus: 'Unloaded', isLoaded: false, transform: null },
  ];
  if (change === 'duplicate-link') links[1].revitUniqueId = 'private-link-a';
  if (change === 'uid-collision') links[1].revitUniqueId = 'private-level';
  if (change === 'self-type') links[0].typeUniqueId = 'private-link-a';
  if (change === 'bad-transform') links[0].transform.originM = [3, 4];
  const statuses: Record<string, number> = {};
  for (const p of parameters) statuses[p.status] = (statuses[p.status] ?? 0) + 1;
  const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  const manifest = {
    version, modelRevision: 'private-r1', source: 'revit-host', trainingPermission: 'pending', tables: ['level'],
    count: 1, failed: 0, statuses, priorWarnings: 0, objectsSha256: createHash('sha256').update(text).digest('hex'),
    coverage: { basis: 'synthetic', nativeRows: 1, derivedRows: 0, failedRows: 0, byDerivation: {},
      tables: { level: { examined: 1, emitted: 1, filtered: 0, failed: 0 } }, unprofiledTables: [] },
    linkedInstances: links,
  };
  const files: Record<string, string> = {
    'project_metadata.json': JSON.stringify({ engineering_revision: 'private-r1', units: 'm' }),
    '_IdMap.csv': 'id,uuid,directory\nlv1,private-level,global',
    'global/level.csv': 'id\nlv1\n',
    'dataset_context/manifest.json': JSON.stringify(manifest), 'dataset_context/objects.jsonl': text,
  };
  for (const [name, value] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), value);
  }
  return { root };
}

it('projects v6 linked instances into the graph with status and translation-length facts only', () => {
  const result = buildProjectCandidates(fixture().root, 'private-group');
  const json = JSON.stringify(result);
  expect(json).not.toMatch(/private|Secret Title|private-linktype/);
  expect(result.manifest).toMatchObject({ version: 4, contextVersion: 6, count: 1, edgeCount: 3, resolvedEdges: 0 });
  if (result.manifest.source !== 'revit-host') throw Error('Expected Revit fixture');
  expect(result.manifest.linkedInstances).toEqual({ total: 2, loaded: 1, withNonIdentityTransform: 1 });
  expect(result.manifest.byKind).toEqual({ relation: 3, 'link-status': 2, 'link-offset': 1, count: 2 });
  expect(result.manifest.linkNodes).toEqual([
    { object: 'E3', category: '链接模型', type: 'E4', fileStatus: 'Loaded', isLoaded: true, hasTransform: true, nonIdentityTransform: true, offsetM: 5 },
    { object: 'E5', category: '链接模型', type: 'E4', fileStatus: 'Unloaded', isLoaded: false, hasTransform: false, nonIdentityTransform: null, offsetM: null },
  ]);
  expect(result.graph).toEqual([
    { object: 'E1', category: '楼层', edges: { instanceOf: 'E2' } },
    { object: 'E3', category: '链接模型', edges: { instanceOf: 'E4' } },
    { object: 'E5', category: '链接模型', edges: { instanceOf: 'E4' } },
  ]);
  const status = result.candidates.filter(c => c.kind === 'link-status');
  expect(status.map(c => c.answer).sort()).toEqual(['Loaded', 'Unloaded']);
  for (const c of status) expect(c.evidence).not.toHaveProperty('documentTitle');
  const offset = result.candidates.find(c => c.kind === 'link-offset')!;
  expect(offset).toMatchObject({ answer: 5, evidence: { object: 'E3', translationM: [3, 4, 0] } });
  expect(offset.question).toContain('米');
  const count = result.candidates.find(c => c.kind === 'count' && (c.evidence as any).category === '链接模型')!;
  expect(count).toMatchObject({ answer: 2, evidence: { objects: ['E3', 'E5'] } });
  expect(result.candidates.filter(c => c.kind === 'relation' && (c.evidence as any).category === '链接模型')
    .map(c => c.answer)).toEqual(['E4', 'E4']);
});

it('keeps v5 exports on their frozen candidate projection without link nodes', () => {
  const result = buildProjectCandidates(fixture('legacy-v5').root, 'group');
  expect(result.manifest).toMatchObject({ contextVersion: 5, linkedInstances: { total: 2, loaded: 1, withNonIdentityTransform: 1 } });
  expect(result.manifest.byKind).toEqual({ relation: 1, count: 1 });
  expect(result.manifest).not.toHaveProperty('linkNodes');
  expect(result.graph).toHaveLength(1);
  expect(JSON.stringify(result)).not.toContain('链接模型');
});

it.each(['duplicate-link', 'uid-collision', 'self-type', 'bad-transform'])('rejects invalid v6 link evidence: %s', change => {
  expect(() => buildProjectCandidates(fixture(change).root, 'group')).toThrow();
});

it('verifies link status and vector-length tracks and their controlled preference pairs', () => {
  const result = buildProjectCandidates(fixture().root, 'group');
  for (const candidate of result.candidates.filter(c => c.kind === 'link-status' || c.kind === 'link-offset')) {
    const { plan, execution } = verifiedReferencePlan(candidate);
    expect(execution.status).toBe('executed');
    if (candidate.kind === 'link-status') {
      expect(plan).toEqual([{ tool: 'read_link_status@1', inputs: { status: '/status' } }]);
      if (execution.status === 'executed') expect(execution.result).toBe(candidate.answer);
    } else {
      expect(plan).toEqual([{ tool: 'vector_length_m@1', inputs: { vector: '/translationM' } }]);
      if (execution.status === 'executed') expect(execution.result).toBe(5);
    }
    const trace = buildCandidateTrace(candidate);
    expect(trace.rationale.length).toBeGreaterThan(0);
    const pairs = buildPreferencePairs(candidate, trace);
    expect(pairs.map(p => p.view).sort()).toEqual(['pal-qra', 'text-qra']);
    expect(pairs.every(p => p.chosenReward === 1 && p.rejectedReward !== 1)).toBe(true);
    const text = pairs.find(p => p.view === 'text-qra')!;
    expect(text.perturbation).toBe(candidate.kind === 'link-status' ? 'wrong-link-status' : 'wrong-vector-length');
    expect(text.rejectedReward).toBe(0);
    const pal = pairs.find(p => p.view === 'pal-qra')!;
    expect(pal.perturbation).toBe(candidate.kind === 'link-status' ? 'wrong-evidence-pointer' : 'unregistered-tool-version');
  }
});
