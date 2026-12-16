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
type Override = { owner: 'instance' | 'type'; key: string; raw: number; value: number };

// Expected canonical values from the international foot definition and Revit's observed internal scales.
const ft3 = 0.028316846592;
const ft = 0.3048;
const btuFactor = 0.09290304;
const pressureFactor = 1 / ft;
const frictionFactor = 1 / btuFactor;
const overrides: Record<string, Record<string, Override[]>> = {
  space: {
    s1: [
      { owner: 'instance', key: 'ROOM_DESIGN_POWER_LOAD_PARAM', raw: 100, value: 100 * btuFactor },
      { owner: 'instance', key: 'ROOM_DESIGN_LIGHTING_LOAD_PARAM', raw: 0, value: 0 },
      { owner: 'instance', key: 'ROOM_PEOPLE_TOTAL_HEAT_GAIN_PER_PERSON_PARAM', raw: 200, value: 200 * btuFactor },
      { owner: 'instance', key: 'ROOM_DESIGN_POWER_LOAD_PER_AREA_PARAM', raw: 12.5, value: 12.5 },
    ],
  },
  duct: {
    du1: [
      { owner: 'instance', key: 'RBS_DUCT_FLOW_PARAM', raw: 40, value: 40 * ft3 },
      { owner: 'instance', key: 'RBS_VELOCITY', raw: 5, value: 5 * ft },
      { owner: 'instance', key: 'RBS_VELOCITY_PRESSURE', raw: 0.4, value: 0.4 * pressureFactor },
      { owner: 'instance', key: 'RBS_PRESSURE_DROP', raw: 0.01, value: 0.01 * pressureFactor },
      { owner: 'instance', key: 'RBS_FRICTION', raw: 0.02, value: 0.02 * frictionFactor },
      { owner: 'type', key: 'DUCT_ROUGHNESS', raw: 0.0003, value: 0.0003 * ft },
    ],
  },
  pipe: {
    pi1: [
      { owner: 'instance', key: 'RBS_PIPE_FLOW_PARAM', raw: 0.7, value: 0.7 * ft3 },
      { owner: 'instance', key: 'RBS_PIPE_VELOCITY_PARAM', raw: 60, value: 60 * ft },
      { owner: 'instance', key: 'PIPE_ROUGHNESS', raw: 0.00015, value: 0.00015 * ft },
    ],
  },
  level: {},
};

function parameters(table: string, present: Override[]) {
  const spec = profile(table);
  const entries: any[] = [];
  for (const owner of ['instance', 'type'] as const) {
    for (const key of spec[owner]) entries.push({ owner, key, status: 'absent', name: 'private-label', feet: null, metres: null });
    for (const [key, kind] of Object.entries((spec[owner === 'instance' ? 'typedInstance' : 'typedType'] ?? {}) as Record<string, string>))
      entries.push({ owner, key, kind, unit: units[kind], status: 'absent', name: 'private-label', raw: null, value: null });
    for (const key of Object.keys((spec[owner === 'instance' ? 'textInstance' : 'textType'] ?? {}) as Record<string, string>))
      entries.push({ owner, key, kind: 'text', unit: 'text', status: 'absent', name: 'private-label', raw: null, value: null });
  }
  for (const value of present) {
    const entry = entries.find(e => e.owner === value.owner && e.key === value.key);
    if (!entry) throw new Error('fixture override missing: ' + value.key);
    if (entry.kind === undefined || entry.kind === 'text' || entry.unit !== units[entry.kind]) throw new Error('fixture override kind mismatch: ' + value.key);
    entry.status = 'present'; entry.raw = value.raw; entry.value = value.value;
  }
  return entries;
}

function fixture(change = '') {
  const root = mkdtempSync(join(tmpdir(), 'bim-context-v5-'));
  roots.push(root);
  const version = change === 'new-kind-in-v4' ? 4 : 5;
  const revision = 'private-r1';
  const rows = [
    ['level', 'global', 'lv1', 'private-level'],
    ['space', 'lv1', 's1', 'private-space'],
    ['duct', 'lv1', 'du1', 'private-duct'],
    ['pipe', 'lv1', 'pi1', 'private-pipe'],
  ].map(([table, scope, id, uid]) => ({
    object: { scope, table, id }, revitUniqueId: uid, status: 'observed', origin: 'element',
    parameters: parameters(table, (overrides[table] as any)[id] ?? []),
    relations: { instanceOf: 'private-type-' + table, hostedBy: null, belongsToLevel: table === 'level' ? null : 'private-level' },
  }));
  const find = (uid: string) => rows.find(r => r.revitUniqueId === uid)!;
  const param = (uid: string, key: string, owner = 'instance') => find(uid).parameters.find((p: any) => p.key === key && p.owner === owner)!;
  if (change === 'flow-factor') param('private-duct', 'RBS_DUCT_FLOW_PARAM').value = 40 * ft3 * 2;
  if (change === 'pressure-factor') param('private-duct', 'RBS_VELOCITY_PRESSURE').value = 0.4 * ft;
  if (change === 'friction-factor') param('private-duct', 'RBS_FRICTION').value = 0.02 * btuFactor;
  if (change === 'power-factor') param('private-space', 'ROOM_DESIGN_POWER_LOAD_PARAM').value = 100;
  if (change === 'density-factor') param('private-space', 'ROOM_DESIGN_POWER_LOAD_PER_AREA_PARAM').value = 13.5;
  if (change === 'wrong-unit') param('private-pipe', 'RBS_PIPE_FLOW_PARAM').unit = 'm3';
  if (change === 'kind-mismatch') { const p = param('private-pipe', 'PIPE_ROUGHNESS'); p.kind = 'velocity'; p.unit = 'm/s'; }
  if (change === 'missing-typed') find('private-duct').parameters = find('private-duct').parameters.filter((p: any) => p.key !== 'RBS_FRICTION');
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

it('reads v5 engineering quantities in canonical SI units and keeps explicit zero', () => {
  const result = buildProjectCandidates(fixture().root, 'private-group');
  expect(result.manifest).toMatchObject({ version: 4, contextVersion: 5, count: 4, statuses: { present: 13 } });
  expect(result.manifest.byKind).toEqual({ attribute: 13, relation: 7, count: 4 });
  const typed = result.candidates.filter(c => c.kind === 'attribute');
  const quantity = (name: string) => typed.filter(c => (c.evidence as any).quantity === name);
  expect(Object.fromEntries(['flow', 'velocity', 'pressure', 'friction', 'roughness', 'power', 'powerDensity']
    .map(name => [name, quantity(name).length]))).toEqual({
    flow: 2, velocity: 2, pressure: 2, friction: 1, roughness: 2, power: 3, powerDensity: 1,
  });
  const find = (key: string, owner = 'instance') => typed.find(c => (c.evidence as any).key === key && (c.evidence as any).owner === owner)!;
  const near = (actual: unknown, expected: number) => expect(actual as number).toBeCloseTo(expected, 12);
  near(find('RBS_DUCT_FLOW_PARAM').answer, 40 * ft3);
  expect(find('RBS_DUCT_FLOW_PARAM').evidence).toMatchObject({ quantity: 'flow', unit: 'm3/s' });
  near(find('RBS_PIPE_FLOW_PARAM').answer, 0.7 * ft3);
  near(find('RBS_VELOCITY').answer, 1.524);
  near(find('RBS_PIPE_VELOCITY_PARAM').answer, 18.288);
  expect(find('RBS_VELOCITY').evidence).toMatchObject({ quantity: 'velocity', unit: 'm/s' });
  near(find('RBS_VELOCITY_PRESSURE').answer, 0.4 * pressureFactor);
  near(find('RBS_PRESSURE_DROP').answer, 0.01 * pressureFactor);
  expect(find('RBS_VELOCITY_PRESSURE').evidence).toMatchObject({ quantity: 'pressure', unit: 'Pa' });
  near(find('RBS_FRICTION').answer, 0.02 * frictionFactor);
  expect(find('RBS_FRICTION').evidence).toMatchObject({ quantity: 'friction', unit: 'Pa/m' });
  near(find('DUCT_ROUGHNESS', 'type').answer, 0.0003 * ft);
  near(find('PIPE_ROUGHNESS').answer, 0.00015 * ft);
  expect(find('DUCT_ROUGHNESS', 'type').evidence).toMatchObject({ quantity: 'roughness', unit: 'm' });
  near(find('ROOM_DESIGN_POWER_LOAD_PARAM').answer, 100 * btuFactor);
  near(find('ROOM_PEOPLE_TOTAL_HEAT_GAIN_PER_PERSON_PARAM').answer, 200 * btuFactor);
  expect(find('ROOM_DESIGN_POWER_LOAD_PARAM').evidence).toMatchObject({ quantity: 'power', unit: 'W' });
  near(find('ROOM_DESIGN_POWER_LOAD_PER_AREA_PARAM').answer, 12.5);
  expect(find('ROOM_DESIGN_POWER_LOAD_PER_AREA_PARAM').evidence).toMatchObject({ quantity: 'powerDensity', unit: 'W/m2' });
  const zero = find('ROOM_DESIGN_LIGHTING_LOAD_PARAM');
  expect(zero.answer).toBe(0);
  expect(zero.evidence).toMatchObject({ quantity: 'power', value: 0 });
  expect(find('ROOM_DESIGN_POWER_LOAD_PARAM').question).toContain('W');
  expect(JSON.stringify(result)).not.toContain('private');
});

it.each(['flow-factor', 'pressure-factor', 'friction-factor', 'power-factor', 'density-factor', 'wrong-unit',
  'kind-mismatch', 'missing-typed', 'new-kind-in-v4'])('rejects invalid or version-mismatched engineering quantity: %s', change => {
  expect(() => buildProjectCandidates(fixture(change).root, 'group')).toThrow();
});

it('verifies engineering quantity plans and unit-confusion preference pairs', () => {
  const result = buildProjectCandidates(fixture().root, 'group');
  for (const candidate of result.candidates.filter(c => c.kind === 'attribute')) {
    const { plan, execution } = verifiedReferencePlan(candidate);
    expect(plan).toEqual([{ tool: 'read_quantity@1', inputs: { value: '/value' } }]);
    expect(execution.status).toBe('executed');
    const trace = buildCandidateTrace(candidate);
    expect(trace.rationale).toContain((candidate.evidence as any).unit);
    const pairs = buildPreferencePairs(candidate, trace);
    const zero = candidate.answer === 0;
    expect(pairs.map(p => p.view).sort()).toEqual(zero ? ['pal-qra'] : ['pal-qra', 'text-qra']);
    expect(pairs.every(p => p.chosenReward === 1 && p.rejectedReward !== 1)).toBe(true);
    if (!zero) {
      const text = pairs.find(p => p.view === 'text-qra')!;
      expect(text.perturbation).toBe('unit-confusion');
      if ((candidate.evidence as any).quantity !== 'powerDensity') expect(text.rejectedReward).toBe(0);
    }
  }
});
