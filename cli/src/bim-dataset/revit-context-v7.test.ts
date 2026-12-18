import { buildChangePairs } from './change-pairs.js';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  thermalResistance: 'm2K/W', heatTransferCoefficient: 'W/m2K', thermalMass: 'J/m2K',
  coolingLoadDensity: 'W/m2', heatingLoadDensity: 'W/m2', airflowDensity: 'm3/s/m2',
};
const profile = (table: string) => (profiles as Record<string, any>)[table];
type Override = { owner: 'instance' | 'type'; key: string; kind: string; raw: number; value: number };
const overrides: Record<string, Record<string, Override[]>> = {
  space: {
    s1: [
      { owner: 'instance', key: 'ROOM_CALCULATED_COOLING_LOAD_PER_AREA_PARAM', kind: 'coolingLoadDensity', raw: 45, value: 45 },
      { owner: 'instance', key: 'ROOM_CALCULATED_HEATING_LOAD_PER_AREA_PARAM', kind: 'heatingLoadDensity', raw: 30, value: 30 },
      { owner: 'instance', key: 'ROOM_CALCULATED_SUPPLY_AIRFLOW_PER_AREA_PARAM', kind: 'airflowDensity', raw: 0.5, value: 0.5 * 0.3048 },
      { owner: 'instance', key: 'ROOM_PLENUM_LIGHTING_PARAM', kind: 'number', raw: 0.2, value: 0.2 },
    ],
  },
  wall: {
    w1: [
      { owner: 'type', key: 'ANALYTICAL_THERMAL_RESISTANCE', kind: 'thermalResistance', raw: 7.3435, value: 7.3435 },
      { owner: 'type', key: 'ANALYTICAL_HEAT_TRANSFER_COEFFICIENT', kind: 'heatTransferCoefficient', raw: 0.136, value: 0.136 },
      { owner: 'type', key: 'ANALYTICAL_THERMAL_MASS', kind: 'thermalMass', raw: 482573.5, value: 482573.5 },
      { owner: 'type', key: 'ANALYTICAL_ABSORPTANCE', kind: 'number', raw: 0.7, value: 0.7 },
    ],
  },
  window: {
    wn1: [
      { owner: 'type', key: 'ANALYTICAL_SOLAR_HEAT_GAIN_COEFFICIENT', kind: 'number', raw: 0.76, value: 0.76 },
      { owner: 'type', key: 'ANALYTICAL_VISUAL_LIGHT_TRANSMITTANCE', kind: 'number', raw: 0.81, value: 0.81 },
    ],
  },
  level: {},
};

function parameters(table: string, present: Override[], version: number, includeSince7: boolean) {
  const spec = profile(table);
  const entries: any[] = [];
  for (const owner of ['instance', 'type'] as const) {
    for (const key of spec[owner]) entries.push({ owner, key, status: 'absent', name: 'private-label', feet: null, metres: null });
    for (const [key, kind] of Object.entries((spec[owner === 'instance' ? 'typedInstance' : 'typedType'] ?? {}) as Record<string, string>))
      entries.push({ owner, key, kind, unit: units[kind], status: 'absent', name: 'private-label', raw: null, value: null });
    if (includeSince7) {
      for (const [key, kind] of Object.entries((spec[owner === 'instance' ? 'typedInstanceSince7' : 'typedTypeSince7'] ?? {}) as Record<string, string>))
        entries.push({ owner, key, kind, unit: units[kind], status: 'absent', name: 'private-label', raw: null, value: null });
    }
    if (version >= 4) {
      for (const key of Object.keys((spec[owner === 'instance' ? 'textInstance' : 'textType'] ?? {}) as Record<string, string>))
        entries.push({ owner, key, kind: 'text', unit: 'text', status: 'absent', name: 'private-label', raw: null, value: null });
    }
  }
  for (const value of present) {
    const entry = entries.find(e => e.owner === value.owner && e.key === value.key);
    if (!entry) throw new Error('fixture override missing: ' + value.key);
    if (entry.kind !== value.kind || entry.unit !== units[value.kind]) throw new Error('fixture override kind mismatch: ' + value.key);
    entry.status = 'present'; entry.raw = value.raw; entry.value = value.value;
  }
  return entries;
}

function fixture(change = '') {
  const root = mkdtempSync(join(tmpdir(), 'bim-context-v7-'));
  roots.push(root);
  const includeSince7 = change !== 'legacy-v6';
  const version = ['legacy-v6', 'since7-in-v6'].includes(change) ? 6 : 7;
  const revision = 'private-r1';
  const rows = [
    ['level', 'global', 'lv1', 'private-level'],
    ['space', 'lv1', 's1', 'private-space'],
    ['wall', 'lv1', 'w1', 'private-wall'],
    ['window', 'lv1', 'wn1', 'private-window'],
  ].map(([table, scope, id, uid]) => ({
    object: { scope, table, id }, revitUniqueId: uid, status: 'observed', origin: 'element',
    parameters: parameters(table, change === 'legacy-v6' ? [] : ((overrides[table] as any)[id] ?? []), version, includeSince7),
    relations: { instanceOf: 'private-type-' + table, hostedBy: null, belongsToLevel: table === 'level' ? null : 'private-level' },
  }));
  if (change === 'quality') {
    for (const row of rows.slice(1, 3)) row.parameters.push({
      owner: 'instance', key: 'shared:00000000-0000-0000-0000-000000000001', status: 'unset', feet: null, metres: null,
    });
  }
  const param = (uid: string, key: string) => rows.find(r => r.revitUniqueId === uid)!.parameters.find((p: any) => p.key === key)!;
  if (change === 'airflow-factor') param('private-space', 'ROOM_CALCULATED_SUPPLY_AIRFLOW_PER_AREA_PARAM').value = 0.25;
  if (change === 'resistance-factor') param('private-wall', 'ANALYTICAL_THERMAL_RESISTANCE').value = 7.2;
  if (change === 'hcoeff-factor') param('private-wall', 'ANALYTICAL_HEAT_TRANSFER_COEFFICIENT').value = 0.272;
  if (change === 'wrong-unit') param('private-space', 'ROOM_CALCULATED_COOLING_LOAD_PER_AREA_PARAM').unit = 'W';
  if (change === 'kind-mismatch') { const p = param('private-window', 'ANALYTICAL_VISUAL_LIGHT_TRANSMITTANCE'); p.kind = 'thermalMass'; p.unit = 'J/m2K'; }
  if (change === 'missing-typed') rows.find(r => r.revitUniqueId === 'private-wall')!.parameters = rows.find(r => r.revitUniqueId === 'private-wall')!.parameters.filter((p: any) => p.key !== 'ANALYTICAL_THERMAL_MASS');
  const statuses: Record<string, number> = {};
  for (const row of rows) for (const p of row.parameters) statuses[p.status] = (statuses[p.status] ?? 0) + 1;
  const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  const tables = rows.map(r => r.object.table).sort();
  const manifest = {
    version, modelRevision: revision, source: 'revit-host', trainingPermission: 'pending', tables, count: rows.length, failed: 0,
    statuses, priorWarnings: 0, objectsSha256: createHash('sha256').update(text).digest('hex'),
    coverage: { basis: 'synthetic', nativeRows: rows.length, derivedRows: 0, failedRows: 0, byDerivation: {},
      tables: Object.fromEntries(tables.map(table => [table, { examined: 1, emitted: 1, filtered: 0, failed: 0 }])), unprofiledTables: [] },
    linkedInstances: [],
  };
  const files: Record<string, string> = {
    'project_metadata.json': JSON.stringify({ engineering_revision: revision, units: 'm' }),
    '_IdMap.csv': 'id,uuid,directory\n' + rows.map(r => [r.object.id, r.revitUniqueId, r.object.scope].join(',')).join('\n'),
    'dataset_context/manifest.json': JSON.stringify(manifest), 'dataset_context/objects.jsonl': text,
  };
  for (const row of rows) files[`${row.object.scope}/${row.object.table}.csv`] = 'id\n' + row.object.id + '\n';
  for (const [name, value] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), value);
  }
  return { root };
}

it('reads v7 thermal and room load-density parameters in canonical units', () => {
  const result = buildProjectCandidates(fixture().root, 'private-group');
  expect(result.manifest).toMatchObject({ version: 4, contextVersion: 7, count: 4, statuses: { present: 10 } });
  expect(result.manifest.byKind).toEqual({ attribute: 10, relation: 7, count: 4 });
  const typed = result.candidates.filter(c => c.kind === 'attribute');
  const find = (key: string, owner = 'instance') => typed.find(c => (c.evidence as any).key === key && (c.evidence as any).owner === owner)!;
  const near = (actual: unknown, expected: number) => expect(actual as number).toBeCloseTo(expected, 12);
  near(find('ROOM_CALCULATED_SUPPLY_AIRFLOW_PER_AREA_PARAM').answer, 0.1524);
  expect(find('ROOM_CALCULATED_SUPPLY_AIRFLOW_PER_AREA_PARAM').evidence).toMatchObject({ quantity: 'airflowDensity', unit: 'm3/s/m2' });
  near(find('ROOM_CALCULATED_COOLING_LOAD_PER_AREA_PARAM').answer, 45);
  expect(find('ROOM_CALCULATED_COOLING_LOAD_PER_AREA_PARAM').evidence).toMatchObject({ quantity: 'coolingLoadDensity', unit: 'W/m2' });
  near(find('ROOM_CALCULATED_HEATING_LOAD_PER_AREA_PARAM').answer, 30);
  expect(find('ROOM_CALCULATED_HEATING_LOAD_PER_AREA_PARAM').evidence).toMatchObject({ quantity: 'heatingLoadDensity', unit: 'W/m2' });
  near(find('ROOM_PLENUM_LIGHTING_PARAM').answer, 0.2);
  expect(find('ROOM_PLENUM_LIGHTING_PARAM').evidence).toMatchObject({ quantity: 'number', unit: '1' });
  near(find('ANALYTICAL_THERMAL_RESISTANCE', 'type').answer, 7.3435);
  expect(find('ANALYTICAL_THERMAL_RESISTANCE', 'type').evidence).toMatchObject({ quantity: 'thermalResistance', unit: 'm2K/W' });
  near(find('ANALYTICAL_HEAT_TRANSFER_COEFFICIENT', 'type').answer, 0.136);
  expect(find('ANALYTICAL_HEAT_TRANSFER_COEFFICIENT', 'type').evidence).toMatchObject({ quantity: 'heatTransferCoefficient', unit: 'W/m2K' });
  near(find('ANALYTICAL_THERMAL_MASS', 'type').answer, 482573.5);
  expect(find('ANALYTICAL_THERMAL_MASS', 'type').evidence).toMatchObject({ quantity: 'thermalMass', unit: 'J/m2K' });
  near(find('ANALYTICAL_ABSORPTANCE', 'type').answer, 0.7);
  near(find('ANALYTICAL_SOLAR_HEAT_GAIN_COEFFICIENT', 'type').answer, 0.76);
  near(find('ANALYTICAL_VISUAL_LIGHT_TRANSMITTANCE', 'type').answer, 0.81);
  expect(find('ANALYTICAL_SOLAR_HEAT_GAIN_COEFFICIENT', 'type').question).toContain('无量纲');
  expect(JSON.stringify(result)).not.toContain('private');
});

it('keeps v6 exports gated from v7 profile fields', () => {
  const legacy = buildProjectCandidates(fixture('legacy-v6').root, 'group');
  expect(legacy.manifest).toMatchObject({ contextVersion: 6, statuses: { absent: expect.any(Number) } });
  expect(legacy.manifest.statuses).not.toHaveProperty('present');
  expect(legacy.manifest.byKind).toEqual({ relation: 7, count: 4 });
  expect(JSON.stringify(legacy)).not.toContain('thermalResistance');
});

it.each(['airflow-factor', 'resistance-factor', 'hcoeff-factor', 'wrong-unit', 'kind-mismatch', 'missing-typed',
  'since7-in-v6'])('rejects invalid or version-mismatched v7 parameter: %s', change => {
  expect(() => buildProjectCandidates(fixture(change).root, 'group')).toThrow();
});

it('verifies v7 quantity plans and controlled preference pairs', () => {
  const result = buildProjectCandidates(fixture().root, 'group');
  for (const candidate of result.candidates.filter(c => c.kind === 'attribute')) {
    const { plan, execution } = verifiedReferencePlan(candidate);
    expect(plan).toEqual([{ tool: 'read_quantity@1', inputs: { value: '/value' } }]);
    expect(execution.status).toBe('executed');
    const trace = buildCandidateTrace(candidate);
    expect(trace.rationale).toContain((candidate.evidence as any).unit === '1' ? '1' : (candidate.evidence as any).unit);
    const pairs = buildPreferencePairs(candidate, trace);
    expect(pairs.map(p => p.view).sort()).toEqual(['pal-qra', 'text-qra']);
    expect(pairs.every(p => p.chosenReward === 1 && p.rejectedReward !== 1)).toBe(true);
    const text = pairs.find(p => p.view === 'text-qra')!;
    expect(text.perturbation).toBe('unit-confusion');
    if ((candidate.evidence as any).quantity === 'airflowDensity') {
      expect((candidate.evidence as any).unit).toBe('m3/s/m2');
      expect(JSON.parse(text.rejected).answer).toBeCloseTo(0.5, 9);
    }
  }
});


// Upgrade the same thermal fixture so v8 diagnostics cannot change its numeric answers.
function qualityFixture(mutate?: (manifest: any) => void) {
  const { root } = fixture('quality');
  const path = join(root, 'dataset_context', 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.version = 8;
  manifest.coverage.requestedTables = [...manifest.tables, 'grid', 'door', 'other'];
  const complete = { requested: true, profiled: true, state: 'completed', rawRows: 1, contextRows: 1 };
  manifest.coverage.execution = {
    ...Object.fromEntries(manifest.tables.map((t: string) => [t, { ...complete }])),
    grid: { ...complete, state: 'empty', rawRows: 0, contextRows: 0 },
    door: { ...complete, state: 'failed', rawRows: null, contextRows: 0 },
    other: { ...complete, state: 'not-run', profiled: false, rawRows: null, contextRows: 0 },
  };
  manifest.tables.push('grid');
  manifest.coverage.tables.grid = { examined: 0, emitted: 0, filtered: 0, failed: 0 };
  manifest.coverage.sharedParameters = { examined: 6, recorded: 2, unsupportedSpec: 2, unsupportedStorage: 1, classificationFailed: 1 };
  manifest.linkedInstances = [
    { revitUniqueId: 'private-a', linkedFileStatus: 'Loaded', isLoaded: true, transformStatus: 'extraction-failed', transform: null },
    { revitUniqueId: 'private-b', linkedFileStatus: 'extraction-failed', isLoaded: null, transformStatus: 'unavailable', transform: null },
  ];
  mutate?.(manifest);
  writeFileSync(path, JSON.stringify(manifest));
  return root;
}

it('v8 distinguishes empty, failed and unrun tables and keeps independent link observations', () => {
  const result = buildProjectCandidates(qualityFixture(), 'group');
  expect(result.manifest).toMatchObject({
    contextVersion: 8, sharedKeys: 1, linkedInstances: { total: 2, loaded: 1, unknownLoad: 1 },
    coverage: { execution: { grid: { state: 'empty' }, door: { state: 'failed' }, other: { state: 'not-run' } } },
  });
  expect(result.candidates.filter(c => c.kind === 'link-status').map(c => c.answer)).toEqual(['Loaded']);
  expect(result.candidates.some(c => c.kind === 'link-offset')).toBe(false);
});

it.each([
  ['missing table', (m: any) => { delete m.coverage.execution.door; }],
  ['wrong count', (m: any) => { m.coverage.execution.window.contextRows = 0; }],
  ['failed as zero', (m: any) => { m.coverage.execution.door.rawRows = 0; }],
  ['survey sum', (m: any) => { m.coverage.sharedParameters.examined++; }],
  ['fabricated reading', (m: any) => { m.coverage.sharedParameters.recorded++; m.coverage.sharedParameters.examined++; }],
  ['missing transform', (m: any) => { m.linkedInstances[0].transformStatus = 'observed'; }],
] as const)('v8 rejects inconsistent diagnostics for %s', (_, mutate) => {
  expect(() => buildProjectCandidates(qualityFixture(mutate), 'group')).toThrow(/统计|清单/);
});


function linkedFixture(change = '') {
  const root = qualityFixture();
  const file = 'dataset_context/manifest.json';
  const documents = join(root, 'dataset_context/documents');
  const update = (folder: string, links: any[]) => {
    const manifest = JSON.parse(readFileSync(join(folder, file), 'utf8'));
    const text = JSON.stringify({ ...manifest, version: 9, linkedInstances: links });
    writeFileSync(join(folder, file), text);
    return createHash('sha256').update(text).digest('hex');
  };
  const link = (uid: string, id: string, digest: string, x: number) => ({
    revitUniqueId: uid, isLoaded: true, linkedFileStatus: 'Loaded', transformStatus: 'observed',
    transform: { originM: [x, 0, 0], basisX: [0, 1, 0], basisY: [-1, 0, 0], basisZ: [0, 0, 1] },
    content: { state: 'exported', documentId: id, manifestSha256: digest, warnings: 0,
      sourceRevision: { versionGuid: null, numberOfSaves: null, hadUnsavedChanges: false } },
  });
  for (const id of ['D1', 'D2']) cpSync(qualityFixture(), join(documents, id), { recursive: true });
  const leaf = update(join(documents, 'D2'), []);
  const nested = link('private-nested', change === 'cycle' ? 'D1' : 'D2', leaf, 4);
  const digest = update(join(documents, 'D1'), [nested]);
  const first = link('private-first', change === 'path' ? '../D1' : 'D1', digest, 3);
  if (change === 'unloaded') first.isLoaded = false;
  if (change === 'shear') first.transform.basisX = [1, 1, 0];
  if (change === 'tampered') writeFileSync(join(documents, 'D2', file), '{}');
  update(root, [first, link('private-second', 'D1', change === 'digest' ? leaf : digest, 0)]);
  return root;
}

it('v9 scopes repeated placements and composes nested rotations without exporting private identifiers', () => {
  const result = buildProjectCandidates(linkedFixture(), 'group');
  expect(result.manifest).toMatchObject({ linkedDocuments: 2, placements: [
    { hostOffsetM: 3 }, { hostOffsetM: 0 }, { hostOffsetM: 5 }, { hostOffsetM: 4 },
  ] });
  expect(new Set(result.graph.map(n => n.object)).size).toBe(result.graph.length);
  const walls = result.graph.filter(n => n.category === '墙');
  expect(walls).toHaveLength(5);
  expect(new Set(walls.map(n => n.edges.belongsToLevel)).size).toBe(5);
  expect(new Set(walls.map(n => n.edges.inLink)).size).toBe(5);
  expect(JSON.stringify(result)).not.toContain('private-');
  for (const candidate of result.candidates) verifiedReferencePlan(candidate);
});

it.each(['cycle', 'path', 'unloaded', 'digest', 'shear', 'tampered'])('v9 rejects invalid linked content %s', change => {
  expect(() => buildProjectCandidates(linkedFixture(change), 'group')).toThrow(/链接/);
});

function referenceFixture(change = '') {
  const root = qualityFixture();
  const context = join(root, 'dataset_context');
  const path = join(context, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  const file = join(context, 'objects.jsonl');
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  manifest.version = change === 'old' ? 8 : 10;
  manifest.linksEnabled = false;
  manifest.sharedDefinitions = {};
  const reference = { owner: 'instance', kind: 'reference', status: 'present', reason: 'resolved',
    elementId: '9007199254740993', target: 'private-material', targetKind: 'material' };
  const missing = { ...reference, status: 'unset', reason: 'no-value', elementId: null, target: null, targetKind: null };
  const params: any[] = [reference, missing,
    { ...missing, status: 'unsupported', reason: 'special-id', elementId: '-3' },
    { ...missing, reason: 'invalid-id', elementId: '-1' },
    { ...missing, status: 'extraction-failed', reason: 'unresolved', elementId: '42' },
    { ...missing, status: 'extraction-failed', reason: 'read-error' },
    { owner: 'instance', kind: 'current', raw: 6, value: 6, status: 'present', unit: 'A' },
    { owner: 'instance', kind: 'frequency', raw: 50, value: 50, status: 'present', unit: 'Hz' }];
  if (change === 'target') params[1].target = 'private-material';
  if (change === 'overflow') params[0].elementId = '9223372036854775808';
  if (change === 'conflict') params.push({ ...reference, target: 'private-other' });
  if (change === 'unit') params[6].unit = 'Hz';
  if (change === 'factor') params[7].value = 5;
  for (const row of rows) row.parameters = row.parameters.filter((p: any) => !p.key.startsWith('shared:'));
  params.forEach((p, index) => {
    p.key = 'shared:00000000-0000-0000-0000-00000000000' + index;
    manifest.sharedDefinitions[p.key] = { name: 'private-definition', kind: p.kind, spec: 'synthetic',
      storage: p.kind === 'reference' ? 'ElementId' : 'Double', binding: change === 'binding' ? 'type' : 'instance' };
  });
  rows[1].parameters.push(...params);
  manifest.statuses = {};
  for (const row of rows) for (const p of row.parameters)
    manifest.statuses[p.status] = (manifest.statuses[p.status] ?? 0) + 1;
  Object.assign(manifest.coverage.sharedParameters, { examined: params.length + 4, recorded: params.length });
  const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  manifest.objectsSha256 = createHash('sha256').update(text).digest('hex');
  writeFileSync(file, text);
  writeFileSync(path, JSON.stringify(manifest));
  return root;
}

it('v10 projects only resolved targets and keeps definition metadata and exact IDs private', () => {
  const result = buildProjectCandidates(referenceFixture(), 'group');
  expect(result.manifest).toMatchObject({ referenceReasons: { resolved: 1, 'no-value': 1, 'invalid-id': 1,
    'special-id': 1, unresolved: 1, 'read-error': 1 } });
  expect(result.candidates.filter(c => c.question.includes('引用目标'))).toHaveLength(1);
  expect(JSON.stringify(result)).not.toMatch(/private-|9007199254740993|shared:/);
  for (const c of result.candidates) verifiedReferencePlan(c);
});

it.each(['old', 'target', 'overflow', 'conflict', 'unit', 'factor', 'binding'])('v10 rejects %s', change => {
  expect(() => buildProjectCandidates(referenceFixture(change), 'group')).toThrow(/共享|参数/);
});

function materialFixture(change = '') {
  const root = referenceFixture();
  const dir = join(root, 'dataset_context');
  const path = join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.version = 11;
  const file = join(dir, 'objects.jsonl');
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  for (const row of rows) {
    const wall = row.object.table === 'wall';
    row.materialUse = {
      assembly: wall ? row.relations.instanceOf : null,
      body: { status: 'observed', rows: wall ? [{ material: 'private-material', areaM2: 0, volumeM3: null }] : [] },
      paint: { status: 'observed', rows: wall ? [{ material: 'private-material', areaM2: 4, volumeM3: change === 'paint' ? 1 : null }] : [] },
    };
  }
  const layers = [1, 2].map((feet, index) => ({
    index, core: index === 0, variable: change === 'variable', deck: false, function: 'Structure', byCategory: false,
    material: change === 'dangling' ? 'absent' : 'private-material', widthFeet: feet, widthM: feet * 0.3048,
  }));
  if (change === 'order') layers.reverse();
  if (change === 'unit') layers[0].widthM = 1;
  const catalog = JSON.stringify({
    materials: { 'private-material': { name: 'private-name', thermal: { status: 'observed', asset: 'private-asset',
      medium: 'Solid', behavior: 'Isotropic', conductivityWmK: change === 'missing' ? null : 0.5,
      densityKgM3: 800, specificHeatJKgK: 1100 } } },
    assemblies: { 'private-type-wall': { status: 'observed', vertical: change === 'vertical',
      widthM: change === 'width' ? 0.1 : 0.9144, layers } },
  });
  const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  manifest.objectsSha256 = createHash('sha256').update(text).digest('hex');
  manifest.materialsSha256 = createHash('sha256').update(catalog).digest('hex');
  writeFileSync(file, text);
  writeFileSync(join(dir, 'materials.json'), catalog + (change === 'digest' ? ' ' : ''));
  writeFileSync(path, JSON.stringify(manifest));
  return root;
}

it('v11 separates paint from body and recomputes fixed layer resistance without raw names', () => {
  const result = buildProjectCandidates(materialFixture(), 'group');
  expect(result.manifest).toMatchObject({ materialSummary: { layers: 2, seriesCalculations: 1, missingMeasures: 1 } });
  expect(result.candidates.find(c => (c.evidence as any).quantity === 'seriesResistance')?.answer).toBe(1.8288);
  expect(result.candidates.filter(c => (c.evidence as any).part).map(c => c.answer)).toEqual([0, 4]);
  expect(JSON.stringify(result)).not.toContain('private-');
  for (const c of result.candidates) {
    verifiedReferencePlan(c);
    if ((c.evidence as any).materialObservation || (c.evidence as any).quantity === 'seriesResistance')
      expect(JSON.stringify(buildCandidateTrace(c))).not.toContain('undefined');
  }
});
it.each(['variable', 'vertical', 'missing'])('v11 blocks series resistance for %s', change => {
  expect(buildProjectCandidates(materialFixture(change), 'group').manifest).toMatchObject({ materialSummary: { seriesCalculations: 0 } });
});
it.each(['paint', 'dangling', 'digest', 'unit', 'order', 'width'])('v11 rejects invalid %s', change => {
  expect(() => buildProjectCandidates(materialFixture(change), 'group')).toThrow(/材料|构造/);
});

function lifecycleFixture(change = '') {
  const root = materialFixture();
  const context = join(root, 'dataset_context');
  const path = join(context, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.version = 12;
  const file = join(context, 'objects.jsonl');
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const phase = (uid = 'private-phase-new', name = 'New Construction') => ({ status: 'observed', revitUniqueId: uid, name });
  for (const row of rows) {
    const table = row.object.table;
    row.lifecycle = {
      phaseCreated: phase(),
      phaseDemolished: table === 'space' || table === 'wall' ? phase('private-phase-old', 'Existing') : { status: 'none' },
      designOption: table === 'wall' || table === 'window' ? { status: 'observed', revitUniqueId: 'private-option-a', name: 'Option A' } : { status: 'none' },
      workset: table === 'space' || table === 'wall' ? { status: 'observed', id: 7, name: 'Workset Architecture', kind: 'User', isOpen: true, isEditable: false }
        : table === 'window' ? { status: 'observed', id: 8, name: 'Workset MEP', kind: 'User', isOpen: true, isEditable: true }
          : { status: 'not-workshared' },
    };
    if (row.object.id === 's1') row.lifecycle = { ...row.lifecycle, phaseCreated: phase('private-phase-new', change === 'phase-name' ? 'Other Name' : 'New Construction') };
    if (row.object.id === 'w1' && change === 'workset-name') row.lifecycle.workset.name = 'Renamed Workset';
    if (row.object.id === 'wn1' && change === 'self-option') row.lifecycle.designOption.revitUniqueId = row.revitUniqueId;
    if (row.object.id === 'lv1' && change === 'bad-status') row.lifecycle.phaseCreated.status = 'future';
    if (row.object.id === 'lv1' && change === 'none-with-id') row.lifecycle.phaseDemolished = { status: 'none', revitUniqueId: 'private-phase-x', name: 'Ghost' };
    if (change === 'missing') delete rows[1].lifecycle;
    if (row.object.id === 's1' && change === 'bad-workset') delete row.lifecycle.workset.isEditable;
    if (row.object.id === 'w1' && change === 'missing-name') delete row.lifecycle.phaseCreated.name;
  }
  if (change === 'no-phase-name') rows[0].lifecycle.phaseCreated = { status: 'observed', revitUniqueId: 'private-phase-new' };
  const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  manifest.objectsSha256 = createHash('sha256').update(text).digest('hex');
  writeFileSync(file, text);
  writeFileSync(path, JSON.stringify(manifest));
  return root;
}

it('v12 projects phases, design options and worksets as local codes without leaking names or IDs', () => {
  const baseline = buildProjectCandidates(materialFixture(), 'group');
  expect(baseline.manifest).not.toHaveProperty('coordination');
  expect(JSON.stringify(baseline)).not.toContain('phaseCreated');
  const result = buildProjectCandidates(lifecycleFixture(), 'group');
  expect(result.manifest).toMatchObject({ contextVersion: 12, coordination: { phases: 2, designOptions: 1, worksets: 2 } });
  expect(result.manifest.byKind.relation).toBe(baseline.manifest.byKind.relation + 11);
  const json = JSON.stringify(result);
  expect(json).not.toMatch(/private-phase|private-option|Workset Architecture|Workset MEP|New Construction|Option A/);
  const node = (category: string) => result.graph.find(item => item.category === category)!;
  expect(node('楼层').edges).toMatchObject({ phaseCreated: 'P1' });
  expect(node('楼层').edges).not.toHaveProperty('phaseDemolished');
  expect(node('房间').edges).toMatchObject({ phaseCreated: 'P1', phaseDemolished: 'P2', workset: 'W1' });
  expect(node('房间').edges).not.toHaveProperty('designOption');
  expect(node('墙').edges).toMatchObject({ phaseCreated: 'P1', phaseDemolished: 'P2', designOption: 'O1', workset: 'W1' });
  expect(node('窗').edges).toMatchObject({ phaseCreated: 'P1', designOption: 'O1', workset: 'W2' });
  expect(node('窗').edges).not.toHaveProperty('phaseDemolished');
  const lifecycleCandidates = result.candidates.filter(c => c.kind === 'relation' &&
    /的(创建阶段|拆除阶段|设计选项|工作集)标识是什么？/.test(c.question));
  expect(lifecycleCandidates).toHaveLength(11);
  expect(lifecycleCandidates.map(c => c.answer).sort()).toEqual(['O1', 'O1', 'P1', 'P1', 'P1', 'P1', 'P2', 'P2', 'W1', 'W1', 'W2'].sort());
  for (const candidate of lifecycleCandidates) {
    const key = { 创建阶段: 'phaseCreated', 拆除阶段: 'phaseDemolished', 设计选项: 'designOption', 工作集: 'workset' }
      [candidate.question.match(/的(创建阶段|拆除阶段|设计选项|工作集)标识/)![1] as '创建阶段' | '拆除阶段' | '设计选项' | '工作集'];
    const ev = candidate.evidence as any;
    expect(ev.edges[key]).toBe(candidate.answer);
    expect(ev).not.toHaveProperty('name');
    expect(verifiedReferencePlan(candidate).plan).toEqual([{ tool: 'read_edge@1', inputs: { target: '/edges/' + key } }]);
    expect(JSON.stringify(buildCandidateTrace(candidate))).not.toContain('undefined');
  }
  for (const candidate of result.candidates) verifiedReferencePlan(candidate);
});

it.each(['missing', 'phase-name', 'workset-name', 'self-option', 'bad-status', 'none-with-id', 'bad-workset',
  'missing-name', 'no-phase-name'])('v12 rejects invalid lifecycle evidence: %s', change => {
  expect(() => buildProjectCandidates(lifecycleFixture(change), 'group')).toThrow(/生命周期|设计选项|工作集|协作|阶段/);
});

function membershipFixture(change = '') {
  const root = lifecycleFixture();
  const context = join(root, 'dataset_context');
  const path = join(context, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.version = 13;
  const file = join(context, 'objects.jsonl');
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  for (const row of rows) {
    const table = row.object.table;
    row.membership = {
      group: table === 'space' || table === 'wall' ? { status: 'observed', revitUniqueId: 'private-group-1', name: 'Room Group' }
        : table === 'window' ? { status: 'observed', revitUniqueId: 'private-group-2', name: 'Window Detail Group' }
          : { status: 'none' },
      assembly: table === 'wall' || table === 'window' ? { status: 'observed', revitUniqueId: 'private-assembly-1', name: 'Wall Assembly', memberCount: 3 }
        : { status: 'none' },
    };
    if (row.object.id === 'w1' && change === 'group-name') row.membership.group.name = 'Other Group';
    if (row.object.id === 'wn1' && change === 'assembly-name') row.membership.assembly.name = 'Other Assembly';
    if (row.object.id === 'wn1' && change === 'assembly-members') row.membership.assembly.memberCount = 4;
    if (row.object.id === 'w1' && change === 'self-group') row.membership.group.revitUniqueId = row.revitUniqueId;
    if (row.object.id === 'wn1' && change === 'self-assembly') row.membership.assembly.revitUniqueId = row.revitUniqueId;
    if (row.object.id === 'lv1' && change === 'none-with-id') row.membership.group = { status: 'none', revitUniqueId: 'private-group-x', name: 'Ghost' };
    if (row.object.id === 'lv1' && change === 'bad-group-status') row.membership.group.status = 'maybe';
    if (row.object.id === 'wn1' && change === 'bad-member-count') row.membership.assembly.memberCount = 0;
    if (row.object.id === 'w1' && change === 'missing-name') delete row.membership.group.name;
    if (change === 'missing' && row.object.id === 's1') delete row.membership;
  }
  const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  manifest.objectsSha256 = createHash('sha256').update(text).digest('hex');
  writeFileSync(file, text);
  writeFileSync(path, JSON.stringify(manifest));
  return root;
}

it('v13 projects group and assembly membership as local codes while retaining v12 coordination', () => {
  const baseline = buildProjectCandidates(lifecycleFixture(), 'group');
  expect(baseline.manifest).not.toHaveProperty('membership');
  expect(JSON.stringify(baseline)).not.toContain('private-group');
  const result = buildProjectCandidates(membershipFixture(), 'group');
  expect(result.manifest).toMatchObject({ contextVersion: 13,
    coordination: { phases: 2, designOptions: 1, worksets: 2 }, membership: { groups: 2, assemblies: 1 } });
  expect(result.manifest.byKind.relation).toBe(baseline.manifest.byKind.relation + 5);
  const json = JSON.stringify(result);
  expect(json).not.toMatch(/private-group|private-assembly|Room Group|Window Detail Group|Wall Assembly|Group Room/);
  const node = (category: string) => result.graph.find(item => item.category === category)!;
  expect(node('楼层').edges).not.toHaveProperty('group');
  expect(node('楼层').edges).not.toHaveProperty('assembly');
  expect(node('房间').edges).toMatchObject({ group: 'G1', phaseCreated: 'P1', workset: 'W1' });
  expect(node('房间').edges).not.toHaveProperty('assembly');
  expect(node('墙').edges).toMatchObject({ group: 'G1', assembly: 'A1', designOption: 'O1', workset: 'W1' });
  expect(node('窗').edges).toMatchObject({ group: 'G2', assembly: 'A1', designOption: 'O1', workset: 'W2' });
  const membershipCandidates = result.candidates.filter(c => c.kind === 'relation' && /的(分组|装配)标识是什么？/.test(c.question));
  expect(membershipCandidates).toHaveLength(5);
  expect(membershipCandidates.map(c => c.answer).sort()).toEqual(['A1', 'A1', 'G1', 'G1', 'G2']);
  for (const candidate of membershipCandidates) {
    const key = candidate.question.includes('的分组标识') ? 'group' : 'assembly';
    expect((candidate.evidence as any).edges[key]).toBe(candidate.answer);
    expect(candidate.evidence).not.toHaveProperty('name');
    expect(verifiedReferencePlan(candidate).plan).toEqual([{ tool: 'read_edge@1', inputs: { target: '/edges/' + key } }]);
    expect(JSON.stringify(buildCandidateTrace(candidate))).not.toContain('undefined');
  }
  for (const candidate of result.candidates) verifiedReferencePlan(candidate);
});

it.each(['missing', 'group-name', 'assembly-name', 'assembly-members', 'self-group', 'self-assembly',
  'none-with-id', 'bad-group-status', 'bad-member-count', 'missing-name'])(
  'v13 rejects invalid group or assembly evidence: %s', change => {
    expect(() => buildProjectCandidates(membershipFixture(change), 'group')).toThrow(/分组|装配|协作/);
  });

function typeFixture(change = '') {
  const root = membershipFixture();
  const context = join(root, 'dataset_context');
  const path = join(context, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.version = 14;
  const file = join(context, 'objects.jsonl');
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  for (const row of rows) {
    const table = row.object.table;
    const typeUid = row.relations.instanceOf;
    const sharedFamily = { status: 'observed', revitUniqueId: 'private-family-shared', name: 'Shared Loadable Family' };
    row.typeIdentity = {
      status: 'observed', revitUniqueId: typeUid, name: 'Private Type ' + table,
      family: table === 'level' || table === 'window' ? { ...sharedFamily }
        : table === 'space' ? { status: 'observed', revitUniqueId: 'private-family-space', name: 'System Space Family' }
          : { status: 'name-only', name: 'Basic Wall Family' },
    };
    if (row.object.id === 'lv1' && change === 'bad-status') row.typeIdentity.status = 'future';
    if (row.object.id === 'lv1' && change === 'none-with-id') row.typeIdentity = { status: 'unavailable', revitUniqueId: 'private-type-x' };
    if (row.object.id === 'w1' && change === 'missing-name') delete row.typeIdentity.name;
    if (row.object.id === 'w1' && change === 'name-only-id') row.typeIdentity.family.revitUniqueId = 'private-family-x';
    if (row.object.id === 'w1' && change === 'bad-family-status') row.typeIdentity.family.status = 'maybe';
    if (row.object.id === 's1' && change === 'mismatch') row.typeIdentity.revitUniqueId = 'private-other-type';
    if (row.object.id === 'wn1' && change === 'self-type') row.typeIdentity.revitUniqueId = row.revitUniqueId;
    if (row.object.id === 'wn1' && change === 'family-self-type') row.typeIdentity.family.revitUniqueId = row.typeIdentity.revitUniqueId;
    if (row.object.id === 'wn1' && change === 'family-self-object') row.typeIdentity.family.revitUniqueId = row.revitUniqueId;
    if (row.object.id === 'wn1' && change === 'family-missing-name') delete row.typeIdentity.family.name;
    if (row.object.id === 'wn1' && change === 'missing-family') delete row.typeIdentity.family;
    if (row.object.id === 'lv1' && change === 'none-with-name') row.typeIdentity.family = { status: 'none', name: 'Ghost Family' };
    if (change === 'missing' && row.object.id === 's1') delete row.typeIdentity;
  }
  const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  manifest.objectsSha256 = createHash('sha256').update(text).digest('hex');
  writeFileSync(file, text);
  writeFileSync(path, JSON.stringify(manifest));
  return root;
}

it('v14 materializes type and family nodes from type identity without exposing raw names', () => {
  const baseline = buildProjectCandidates(membershipFixture(), 'group');
  expect(baseline.manifest).not.toHaveProperty('typeSummary');
  expect(JSON.stringify(baseline)).not.toContain('private-type-');
  const result = buildProjectCandidates(typeFixture(), 'group');
  expect(result.manifest).toMatchObject({ contextVersion: 14, typeSummary: { types: 4, families: 3 },
    coordination: { phases: 2, designOptions: 1, worksets: 2 }, membership: { groups: 2, assemblies: 1 } });
  expect(result.manifest.byKind.relation).toBe(baseline.manifest.byKind.relation + 4);
  expect(result.manifest.byKind.count).toBe(baseline.manifest.byKind.count + 2);
  expect(result.manifest.resolvedEdges).toBe(baseline.manifest.resolvedEdges + 8);
  const json = JSON.stringify(result);
  expect(json).not.toMatch(/private-type-|private-family|Shared Loadable Family|System Space Family|Basic Wall Family|Private Type/);
  const types = result.graph.filter(node => node.category === '构件类型');
  const families = result.graph.filter(node => node.category === '族');
  expect(types).toHaveLength(4);
  expect(families).toHaveLength(3);
  const familyIds = new Set(families.map(node => node.object));
  for (const type of types) expect(familyIds.has(type.edges.belongsToFamily)).toBe(true);
  expect(new Set(types.map(node => node.edges.belongsToFamily)).size).toBe(3);
  const natives = result.graph.filter(node => !['构件类型', '族', '链接模型'].includes(node.category));
  for (const native of natives) expect(types.some(type => type.object === native.edges.instanceOf)).toBe(true);
  const familyQuestions = result.candidates.filter(c => c.kind === 'relation' && c.question.includes('的所属族标识是什么？'));
  expect(familyQuestions).toHaveLength(4);
  for (const candidate of familyQuestions) {
    const ev = candidate.evidence as any;
    expect(ev.category).toBe('构件类型');
    expect(ev.edges.belongsToFamily).toBe(candidate.answer);
    expect(ev).not.toHaveProperty('name');
    expect(verifiedReferencePlan(candidate).plan).toEqual([{ tool: 'read_edge@1', inputs: { target: '/edges/belongsToFamily' } }]);
    expect(JSON.stringify(buildCandidateTrace(candidate))).not.toContain('undefined');
  }
  expect(result.candidates.some(c => c.kind === 'count' && (c.evidence as any).category === '构件类型' && c.answer === 4)).toBe(true);
  expect(result.candidates.some(c => c.kind === 'count' && (c.evidence as any).category === '族' && c.answer === 3)).toBe(true);
  for (const candidate of result.candidates) verifiedReferencePlan(candidate);
});

it.each(['missing', 'bad-status', 'none-with-id', 'missing-name', 'name-only-id', 'bad-family-status', 'mismatch',
  'self-type', 'family-self-type', 'family-self-object', 'family-missing-name', 'missing-family', 'none-with-name'])(
  'v14 rejects invalid type or family identity evidence: %s', change => {
    expect(() => buildProjectCandidates(typeFixture(change), 'group')).toThrow(/类型|族/);
  });

it('v14 shares one name-only system family when the same type is exported under two tables', () => {
  const root = typeFixture();
  const path = join(root, 'dataset_context', 'manifest.json');
  const file = join(root, 'dataset_context', 'objects.jsonl');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const wall = rows.find(row => row.object.id === 'w1');
  const window = rows.find(row => row.object.id === 'wn1');
  window.typeIdentity.family = { status: 'name-only', name: 'Shared System Family' };
  wall.relations.instanceOf = window.typeIdentity.revitUniqueId;
  wall.typeIdentity = { ...window.typeIdentity, family: { ...window.typeIdentity.family } };
  wall.materialUse = JSON.parse(JSON.stringify(window.materialUse));
  const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  manifest.objectsSha256 = createHash('sha256').update(text).digest('hex');
  writeFileSync(file, text);
  writeFileSync(path, JSON.stringify(manifest));
  const result = buildProjectCandidates(root, 'group');
  expect(result.manifest).toMatchObject({ typeSummary: { types: 3, families: 3 } });
  const wallNode = result.graph.find(node => node.category === '墙')!;
  const windowNode = result.graph.find(node => node.category === '窗')!;
  expect(wallNode.edges.instanceOf).toBe(windowNode.edges.instanceOf);
  const typeNode = result.graph.find(node => node.object === wallNode.edges.instanceOf)!;
  expect(typeNode.category).toBe('构件类型');
  const familyNode = result.graph.find(node => node.object === typeNode.edges.belongsToFamily)!;
  expect(familyNode.category).toBe('族');
  expect(result.candidates.filter(c => c.kind === 'relation' && c.question.includes('的所属族标识是什么？'))).toHaveLength(3);
  for (const candidate of result.candidates) verifiedReferencePlan(candidate);
});

function containmentFixture(change = '') {
  const root = typeFixture();
  const context = join(root, 'dataset_context');
  const path = join(context, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.version = 15;
  const file = join(context, 'objects.jsonl');
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  for (const row of rows) {
    if (row.object.table !== 'window') { row.containment = { status: 'not-applicable' }; continue; }
    row.containment = {
      status: 'evaluated', phase: { status: 'observed', revitUniqueId: 'private-phase-new' },
      room: { status: 'observed', revitUniqueId: 'private-room-a', name: 'Private Room A' },
      fromRoom: { status: 'observed', revitUniqueId: 'private-space', name: 'Private Exported Room' },
      toRoom: { status: 'observed', revitUniqueId: 'private-room-b', name: 'Private Room B' },
      space: { status: 'observed', revitUniqueId: 'private-mep-space', name: 'Private MEP Space' },
    };
    const c = row.containment;
    if (row.object.id === 'lv1') row.containment = { status: 'not-applicable' };
    if (change === 'missing' && row.object.id === 'wn1') delete row.containment;
    if (change === 'eval-missing-phase' && row.object.id === 'wn1') delete c.phase;
    if (change === 'phase-none-id' && row.object.id === 'wn1') c.phase = { status: 'unavailable', revitUniqueId: 'private-phase-x' };
    if (change === 'phase-self' && row.object.id === 'wn1') c.phase.revitUniqueId = row.revitUniqueId;
    if (change === 'phase-name' && row.object.id === 'wn1') c.phase.name = 'Private Phase Name';
    if (change === 'ref-bad-status' && row.object.id === 'wn1') c.room.status = 'maybe';
    if (change === 'ref-missing-id' && row.object.id === 'wn1') delete c.room.revitUniqueId;
    if (change === 'ref-self' && row.object.id === 'wn1') c.room.revitUniqueId = row.revitUniqueId;
    if (change === 'ref-missing-name' && row.object.id === 'wn1') delete c.room.name;
    if (change === 'ref-none-id' && row.object.id === 'wn1') c.fromRoom = { status: 'none', revitUniqueId: 'private-room-x' };
    if (change === 'space-self' && row.object.id === 'wn1') c.space.revitUniqueId = row.revitUniqueId;
    if (change === 'eval-missing-ref' && row.object.id === 'wn1') delete c.toRoom;
    if (change === 'extraction-with-name' && row.object.id === 'wn1') c.room = { status: 'extraction-failed', name: 'Ghost' };
  }
  const lv1 = rows.find(row => row.object.id === 'lv1');
  if (change === 'bad-status') lv1.containment.status = 'future';
  if (change === 'na-with-ref') lv1.containment.room = { status: 'none' };
  const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  manifest.objectsSha256 = createHash('sha256').update(text).digest('hex');
  writeFileSync(file, text);
  writeFileSync(path, JSON.stringify(manifest));
  return root;
}

it('v15 projects phase-specific room and space references without exposing private names', () => {
  const baseline = buildProjectCandidates(typeFixture(), 'group');
  expect(baseline.manifest).not.toHaveProperty('containment');
  expect(JSON.stringify(baseline)).not.toContain('private-room-');
  const result = buildProjectCandidates(containmentFixture(), 'group');
  expect(result.manifest).toMatchObject({ contextVersion: 15, containment: { rooms: 3, spaces: 1 },
    typeSummary: { types: 4, families: 3 }, membership: { groups: 2, assemblies: 1 },
    coordination: { phases: 2, designOptions: 1, worksets: 2 } });
  expect(result.manifest.byKind.relation).toBe(baseline.manifest.byKind.relation + 4);
  expect(result.manifest.edgeCount).toBe(baseline.manifest.edgeCount + 4);
  expect(result.manifest.resolvedEdges).toBe(baseline.manifest.resolvedEdges + 1);
  const json = JSON.stringify(result);
  expect(json).not.toMatch(/private-room|private-mep-space|Private Room|Private MEP Space|Private Exported Room/);
  const windowNode = result.graph.find(node => node.category === '窗')!;
  const roomNode = result.graph.find(node => node.category === '房间')!;
  expect(windowNode.edges.fromRoom).toBe(roomNode.object);
  expect(windowNode.edges.room).toMatch(/^E\d+$/);
  expect(windowNode.edges.toRoom).toMatch(/^E\d+$/);
  expect(windowNode.edges.space).toMatch(/^E\d+$/);
  expect(new Set([windowNode.edges.room, windowNode.edges.fromRoom, windowNode.edges.toRoom]).size).toBe(3);
  const questions = result.candidates.filter(c => c.kind === 'relation' &&
    /的(所属房间|起始房间|终止房间|所属空间)标识是什么？/.test(c.question));
  expect(questions).toHaveLength(4);
  const labels: Record<string, string> = { 所属房间: 'room', 起始房间: 'fromRoom', 终止房间: 'toRoom', 所属空间: 'space' };
  for (const candidate of questions) {
    const label = candidate.question.match(/的(所属房间|起始房间|终止房间|所属空间)标识/)![1];
    const key = labels[label];
    expect((candidate.evidence as any).edges[key]).toBe(candidate.answer);
    expect(candidate.answer).toBe(windowNode.edges[key]);
    expect(candidate.evidence).not.toHaveProperty('name');
    expect(verifiedReferencePlan(candidate).plan).toEqual([{ tool: 'read_edge@1', inputs: { target: '/edges/' + key } }]);
    expect(JSON.stringify(buildCandidateTrace(candidate))).not.toContain('undefined');
  }
  expect(roomNode.edges).not.toHaveProperty('room');
  for (const candidate of result.candidates) verifiedReferencePlan(candidate);
});

it.each(['missing', 'bad-status', 'na-with-ref', 'eval-missing-phase', 'phase-none-id', 'phase-self', 'phase-name',
  'ref-bad-status', 'ref-missing-id', 'ref-self', 'ref-missing-name', 'ref-none-id', 'space-self',
  'eval-missing-ref', 'extraction-with-name'])('v15 rejects invalid containment evidence: %s', change => {
    expect(() => buildProjectCandidates(containmentFixture(change), 'group')).toThrow(/房间|空间|归属|引用/);
  });


function metadataRevision(edit: (row: any) => void) {
  const root = containmentFixture();
  const dir = join(root, 'dataset_context');
  const manifestPath = join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const file = join(dir, 'objects.jsonl');
  const text = readFileSync(file, 'utf8').trim().split('\n').map(line => {
    const row = JSON.parse(line);
    if (row.object.table === 'window') edit(row);
    row.mep = null;
    return JSON.stringify(row);
  }).join('\n') + '\n';
  manifest.version = 16;
  manifest.modelRevision = 'private-next';
  manifest.objectsSha256 = createHash('sha256').update(text).digest('hex');
  writeFileSync(file, text);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  writeFileSync(join(root, 'project_metadata.json'), JSON.stringify({ engineering_revision: manifest.modelRevision, units: 'm' }));
  return root;
}

it('rejects evaluated containment evidence with unavailable or conflicting creation phase', () => {
  for (const phase of [{ status: 'unavailable' }, { status: 'observed', revitUniqueId: 'private-other' }])
    expect(() => buildProjectCandidates(metadataRevision(row => { row.containment.phase = phase; }), 'group')).toThrow(/阶段/);
});

it('compares observed coordination identities while suppressing failed or cross-phase room comparisons', () => {
  const before = containmentFixture();
  const after = metadataRevision(row => {
    row.containment.room = { status: 'none' };
    row.containment.space = { status: 'extraction-failed' };
    row.lifecycle.designOption = { status: 'none' };
    row.membership.assembly = { status: 'none' };
    row.typeIdentity.revitUniqueId = row.relations.instanceOf = 'private-type-changed';
  });
  const diff = buildChangePairs(before, after, 'group');
  expect(diff.manifest).toMatchObject({ skippedMetadata: { space: 1 } });
  expect(diff.events.flatMap(e => e.changedFields.map(d => d.field)).sort()).toEqual(['assembly', 'designOption', 'instanceOf', 'room']);
  expect(JSON.stringify(diff)).not.toContain('private-');
  const next = metadataRevision(row => {
    row.containment.phase.revitUniqueId = row.lifecycle.phaseCreated.revitUniqueId = 'private-other-phase';
    row.containment.room = { status: 'none' };
  });
  expect(buildChangePairs(before, next, 'group').events.flatMap(e => e.changedFields.map(d => d.field))).toEqual(['phaseCreated']);
});

it.each(['room', 'group', 'type', 'phase', 'space', 'assembly'])('rejects contradictory native identity: %s', change => {
  const root = metadataRevision(row => {
    if (change === 'room') row.containment.room.revitUniqueId = 'private-wall';
    if (change === 'space') row.containment.space.revitUniqueId = 'private-space';
    if (change === 'group') row.membership.group = { status: 'observed', name: 'bad', revitUniqueId: 'private-wall' };
    if (change === 'assembly') row.membership.assembly.revitUniqueId = 'private-wall';
    if (change === 'type') row.relations.instanceOf = row.typeIdentity.revitUniqueId = 'private-wall';
    if (change === 'phase') row.lifecycle.phaseCreated = { status: 'none' };
  });
  expect(() => buildProjectCandidates(root, 'group')).toThrow(/身份|阶段/);
  expect(() => buildChangePairs(containmentFixture(), root, 'group')).toThrow(/身份|阶段/);
});

it.each(['failed', 'not-selected', 'partial', 'empty'])('uses table coverage for missing objects: %s', change => {
  const before = containmentFixture(), after = metadataRevision(() => {});
  const dir = join(after, 'dataset_context');
  const path = join(dir, 'manifest.json');
  const m = JSON.parse(readFileSync(path, 'utf8'));
  const file = join(dir, 'objects.jsonl');
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const w = rows.find(r => r.object.table === 'window');
  if (change === 'failed') {
    w.status = 'extraction-failed';
    m.failed++;
    m.coverage.failedRows++;
  } else {
    rows.splice(rows.indexOf(w), 1);
    m.count--;
    if (change === 'not-selected') {
      delete m.coverage.execution.window;
      delete m.coverage.tables.window;
      m.tables = m.tables.filter((t: string) => t !== 'window');
    } else {
      m.coverage.execution.window = { requested: true, profiled: true, state: 'empty', rawRows: 0, contextRows: 0 };
      m.coverage.tables.window = { examined: change === 'empty' ? 0 : 1, emitted: 0, filtered: 0, failed: change === 'empty' ? 0 : 1 };
    }
  }
  m.coverage.nativeRows--;
  const text = rows.map(r => JSON.stringify(r)).join('\n') + '\n';
  m.objectsSha256 = createHash('sha256').update(text).digest('hex');
  writeFileSync(path, JSON.stringify(m));
  writeFileSync(file, text);
  for (const [a, b] of [[before, after], [after, before]]) {
    const diff = buildChangePairs(a, b, 'group');
    expect(diff.events).toHaveLength(change === 'empty' ? 1 : 0);
    if (change !== 'empty') expect(diff.manifest).toHaveProperty('indeterminateObjects', 1);
  }
});

it('checks v17 chronology and membership plus v18 spatial targets', () => {
  const root = metadataRevision(() => {});
  const dir = join(root, 'dataset_context');
  const path = join(dir, 'manifest.json');
  const m = JSON.parse(readFileSync(path, 'utf8'));
  const file = join(dir, 'objects.jsonl');
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  m.version = 17;
  m.phaseOrder = ['private-phase-new', 'private-phase-old'];
  m.members = {};
  for (const row of rows) for (const ref of [row.membership.group, row.membership.assembly])
    if (ref.status === 'observed') (m.members[ref.revitUniqueId] ??= []).push(row.revitUniqueId);
  for (const row of rows) for (const ref of [row.membership.group, row.membership.assembly])
    if (ref.status === 'observed') ref.memberCount = m.members[ref.revitUniqueId].length;
  const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  writeFileSync(file, text);
  m.objectsSha256 = createHash('sha256').update(text).digest('hex');
  const read = () => {
    writeFileSync(path, JSON.stringify(m));
    return buildProjectCandidates(root, 'group');
  };
  expect(read().manifest).toMatchObject({ identityChecks: { phaseOrderVerified: true,
    verifiedContainers: Object.keys(m.members).length } });
  m.version = 18;
  expect(read).toThrow(/空间目标/);
  m.spatialTargets = {};
  for (const row of rows) for (const field of ['room', 'fromRoom', 'toRoom', 'space']) {
    const ref = row.containment[field];
    if (ref?.status === 'observed')
      m.spatialTargets[ref.revitUniqueId] = { kind: field === 'space' ? 'mep-space' : 'room', name: ref.name };
  }
  expect(read().manifest).toMatchObject({ identityChecks: { verifiedSpatialTargets: 4, unresolvedSpatialTargets: 0 } });
  const window = rows.find(row => row.object.table === 'window');
  const { room, fromRoom, toRoom, space: mepSpace } = window.containment;
  const refs = { room, fromRoom, toRoom, space: mepSpace };
  const [first, last] = m.phaseOrder;
  const checkTimeline = () => {
    const data = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
    writeFileSync(file, data);
    m.objectsSha256 = createHash('sha256').update(data).digest('hex');
    return read();
  };
  m.version = 19;
  expect(checkTimeline).toThrow(/阶段/);
  const samples = window.containment.phases = [
    { phaseId: first, status: 'New', ...refs },
    { phaseId: last, status: 'Existing', ...refs, room: { status: 'none' } },
  ];
  expect(checkTimeline().manifest).toMatchObject({ identityChecks: { phaseChecks: { active: 2, failed: 0 } } });
  m.version = 20;
  expect(checkTimeline).toThrow(/点位/);
  const inside = { xyzFeet: [1, 2, 3], inside: true };
  const outside = { ...inside, inside: false };
  room.pointCheck = { status: 'observed', source: 'calculation', samples: [outside] };
  fromRoom.pointCheck = { status: 'observed', source: 'paired', samples: [inside, outside] };
  toRoom.pointCheck = { status: 'unavailable' };
  mepSpace.pointCheck = { status: 'extraction-failed' };
  expect(checkTimeline().manifest).toMatchObject({ identityChecks: { pointChecks: {
    paired: { anyInside: 2 }, calculation: { allOutside: 1 }, unavailable: 2, failed: 2,
  } } });
  fromRoom.pointCheck.source = 'wallOffset';
  expect(checkTimeline().manifest).toMatchObject({ identityChecks: { pointChecks: { wallOffset: { anyInside: 2 } } } });
  room.pointCheck.source = 'insertion';
  expect(checkTimeline).toThrow(/点位/);
  room.pointCheck.source = 'calculation';
  fromRoom.pointCheck.samples.pop();
  expect(checkTimeline).toThrow(/点位/);
  fromRoom.pointCheck.samples.push(outside);
  inside.xyzFeet.pop();
  expect(checkTimeline).toThrow(/点位/);
  inside.xyzFeet.push(3);
  samples[0].room = { ...room, pointCheck: { status: 'unavailable' } };
  expect(checkTimeline).toThrow(/创建阶段点位/);
  samples[0].room = room;
  for (const ref of Object.values(refs)) delete ref.pointCheck;
  m.version = 19;
  samples.reverse();
  expect(checkTimeline).toThrow(/阶段/);
  samples.reverse();
  samples[0].room = { status: 'none' };
  expect(checkTimeline).toThrow(/创建阶段/);
  samples[0].room = room;
  window.lifecycle.phaseDemolished = { status: 'observed', revitUniqueId: last, name: 'Existing' };
  expect(checkTimeline).toThrow(/生命周期/);
  window.containment.phases = [samples[0], { phaseId: last, status: 'not-applicable' }];
  expect(checkTimeline().manifest).toMatchObject({ identityChecks: { phaseChecks: { active: 1, inactive: 1 } } });
  window.lifecycle.phaseDemolished = window.lifecycle.phaseCreated;
  samples[0].status = 'Temporary';
  expect(checkTimeline().manifest).toMatchObject({ identityChecks: { phaseChecks: { active: 1 } } });
  window.lifecycle.phaseDemolished = { status: 'none' };
  delete window.containment.phases;
  m.version = 18;
  checkTimeline();
  const space = m.spatialTargets['private-mep-space'];
  space.kind = 'room';
  expect(read).toThrow(/身份/);
  space.kind = 'mep-space';
  space.name = 'other';
  expect(read).toThrow(/空间目标/);
  delete m.spatialTargets['private-mep-space'];
  expect(read).toThrow(/空间目标/);
  m.version = 17;
  delete m.spatialTargets;
  m.phaseOrder.reverse();
  expect(read).toThrow(/阶段/);
  m.phaseOrder.reverse();
  const owner = Object.keys(m.members)[0];
  m.members[owner][0] = 'unrelated';
  expect(read).toThrow(/成员/);
  m.members[owner].push('unrelated');
  expect(read).toThrow(/成员/);
  delete m.members[owner];
  expect(read).toThrow(/成员/);
});
